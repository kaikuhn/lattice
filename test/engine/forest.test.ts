import { beforeEach, describe, expect, it } from 'vitest';
import { Forest } from '../../src/engine/forest.js';
import { Rectangle } from '../../src/utils/rectangle.js';
import { Orientation } from '../../src/utils/lib.js';
import type { Entity } from '../../src/core/ecs.js';
import type { Fork } from '../../src/engine/fork.js';

// Only the fields that Fork.measure() and Fork.area_of_*() read from the extension.
function fake_ext(gap = 0): any {
    return {
        gap_inner_half: gap,
        column_size: 64,
        row_size: 64,
        grab_op: null,
        tiler: { resizing_window: false },
        auto_tiler: null,
        dpi: 1,
    };
}

const MONITOR = 0;
const WORKSPACE = 0;

describe('Forest', () => {
    let forest: Forest;
    let ext: any;
    // Window -> fork it is attached to, kept up to date like AutoTiler.attached.
    let attached: Map<Entity, Entity>;
    let A: Entity, B: Entity, C: Entity;

    beforeEach(() => {
        forest = new Forest();
        ext = fake_ext();
        attached = new Map();
        forest.connect_on_attach((fork, window) => attached.set(window, fork));
        forest.connect_on_detach((window) => attached.delete(window));
        A = [100, 0];
        B = [101, 0];
        C = [102, 0];
    });

    function toplevel(window: Entity, area: [number, number, number, number]): Fork {
        const [entity, fork] = forest.create_toplevel(window, new Rectangle(area), [MONITOR, WORKSPACE]);
        attached.set(window, entity);
        return fork;
    }

    function layout(fork: Fork): Map<Entity, number[]> {
        forest.measure(ext, fork, fork.area);
        const result = new Map<Entity, number[]>();
        for (const [entity, request] of forest.requested) result.set(entity, request.rect.array);
        forest.requested.clear();
        return result;
    }

    function detach(window: Entity) {
        return forest.detach(ext, attached.get(window)!, window);
    }

    it('a single window fills the whole area', () => {
        const fork = toplevel(A, [0, 0, 1000, 500]);

        expect(layout(fork).get(A)).toEqual([0, 0, 1000, 500]);
    });

    it('registers the toplevel for its monitor and workspace', () => {
        toplevel(A, [0, 0, 1000, 500]);

        expect(forest.find_toplevel([MONITOR, WORKSPACE])).toEqual(attached.get(A));
        expect(forest.find_toplevel([MONITOR, WORKSPACE + 1])).toBeNull();
    });

    it('a second window splits a wide area side by side', () => {
        const fork = toplevel(A, [0, 0, 1000, 500]);
        forest.attach_window(ext, A, B, { auto: 0 }, true);

        const rects = layout(fork);
        expect(fork.orientation).toBe(Orientation.HORIZONTAL);
        expect(rects.get(A)).toEqual([0, 0, 500, 500]);
        expect(rects.get(B)).toEqual([500, 0, 500, 500]);
    });

    it('a second window splits a tall area top and bottom', () => {
        const fork = toplevel(A, [0, 0, 500, 1000]);
        forest.attach_window(ext, A, B, { auto: 0 }, true);

        const rects = layout(fork);
        expect(fork.orientation).toBe(Orientation.VERTICAL);
        expect(rects.get(A)).toEqual([0, 0, 500, 500]);
        expect(rects.get(B)).toEqual([0, 500, 500, 500]);
    });

    it('leaves the inner gap between two windows', () => {
        ext = fake_ext(4);
        const fork = toplevel(A, [0, 0, 1000, 500]);
        forest.attach_window(ext, A, B, { auto: 0 }, true);

        const rects = layout(fork);
        expect(rects.get(A)).toEqual([0, 0, 496, 500]);
        expect(rects.get(B)).toEqual([504, 0, 496, 500]);
    });

    it('a third window splits the window it is attached to', () => {
        const fork = toplevel(A, [0, 0, 1000, 500]);
        forest.attach_window(ext, A, B, { auto: 0 }, true);
        forest.attach_window(ext, A, C, { auto: 0 }, true);

        const rects = layout(fork);
        expect(rects.get(A)).toEqual([0, 0, 500, 250]);
        expect(rects.get(C)).toEqual([0, 250, 500, 250]);
        expect(rects.get(B)).toEqual([500, 0, 500, 500]);
        expect(attached.get(A)).toEqual(attached.get(C));
        expect(attached.get(A)).not.toEqual(attached.get(B));
    });

    it('detaching a window gives its space back to its sibling', () => {
        const fork = toplevel(A, [0, 0, 1000, 500]);
        forest.attach_window(ext, A, B, { auto: 0 }, true);
        forest.attach_window(ext, A, C, { auto: 0 }, true);

        detach(C);

        const rects = layout(fork);
        expect(rects.get(A)).toEqual([0, 0, 500, 500]);
        expect(rects.get(B)).toEqual([500, 0, 500, 500]);
        expect(rects.has(C)).toBe(false);
        expect(attached.has(C)).toBe(false);
        expect(attached.get(A)).toEqual(attached.get(B));
    });

    it('detaching the last window removes the toplevel', () => {
        toplevel(A, [0, 0, 1000, 500]);

        detach(A);

        expect(forest.find_toplevel([MONITOR, WORKSPACE])).toBeNull();
        expect(forest.toplevel.size).toBe(0);
    });
});

describe('Forest.renumber_workspaces', () => {
    let forest: Forest;
    const ext = fake_ext();
    const A: Entity = [100, 0], B: Entity = [101, 0], C: Entity = [102, 0], D: Entity = [103, 0];

    // WS0: A | WS1: (B / F) | C | WS2: D, all on monitor 0, plus E on monitor 1.
    const E: Entity = [104, 0], F: Entity = [105, 0];

    beforeEach(() => {
        forest = new Forest();
        forest.create_toplevel(A, new Rectangle([0, 0, 1000, 500]), [0, 0]);
        forest.create_toplevel(B, new Rectangle([0, 0, 1000, 500]), [0, 1]);
        forest.attach_window(ext, B, C, { auto: 0 }, true);
        forest.attach_window(ext, B, F, { auto: 0 }, true);
        forest.create_toplevel(D, new Rectangle([0, 0, 1000, 500]), [0, 2]);
        forest.create_toplevel(E, new Rectangle([1000, 0, 1000, 500]), [1, 0]);
    });

    function workspace_of(window: Entity): number | undefined {
        for (const [entity, [, ws]] of forest.toplevel.values()) {
            for (const node of forest.iter(entity)) {
                if (node.is_window(window)) return ws;
            }
            if (forest.forks.get(entity)?.left.is_window(window)) return ws;
        }
        return undefined;
    }

    it('removing workspace 0 shifts every later tree down exactly once', () => {
        forest.renumber_workspaces((ws) => ws > 0, (ws) => ws - 1, () => false, () => {});

        expect(workspace_of(B)).toBe(0);
        expect(workspace_of(C)).toBe(0);
        expect(workspace_of(D)).toBe(1);
        expect(workspace_of(A)).toBe(0);
    });

    it('inserting a workspace at 1 shifts trees from 1 on up by one', () => {
        forest.renumber_workspaces((ws) => ws >= 1, (ws) => ws + 1, () => false, () => {});

        expect(workspace_of(A)).toBe(0);
        expect(workspace_of(B)).toBe(2);
        expect(workspace_of(D)).toBe(3);
        expect(forest.find_toplevel([0, 1])).toBeNull();
    });

    it('updates the workspace of nested forks too', () => {
        const toplevel = forest.find_toplevel([0, 1])!;
        const nested = [...forest.iter(toplevel)].filter((n) => n.inner.kind === 1);
        expect(nested.length).toBeGreaterThan(0);

        forest.renumber_workspaces((ws) => ws >= 1, (ws) => ws + 1, () => false, () => {});

        expect(forest.forks.get(toplevel)!.workspace).toBe(2);
        for (const node of nested) {
            expect(forest.forks.get((node.inner as any).entity)!.workspace).toBe(2);
        }
    });

    it('reports every window of a moved tree', () => {
        const seen = new Map<Entity, number>();
        forest.renumber_workspaces((ws) => ws >= 1, (ws) => ws + 1, () => false, (w, ws) => seen.set(w, ws));

        expect(seen.get(B)).toBe(2);
        expect(seen.get(C)).toBe(2);
        expect(seen.get(F)).toBe(2);
        expect(seen.get(D)).toBe(3);
        expect(seen.has(A)).toBe(false);
    });

    it('skips trees on monitors that ignore workspaces', () => {
        forest.renumber_workspaces((ws) => ws >= 0, (ws) => ws + 1, (monitor) => monitor === 1, () => {});

        expect(workspace_of(E)).toBe(0);
        expect(workspace_of(A)).toBe(1);
    });

    it('keeps the layout of a moved tree', () => {
        const fork_of_b = forest.forks.get(forest.find_toplevel([0, 1])!)!;
        const before = (forest.measure(ext, fork_of_b, fork_of_b.area), new Map(forest.requested));
        forest.requested.clear();

        forest.renumber_workspaces((ws) => ws >= 1, (ws) => ws + 1, () => false, () => {});

        const moved = forest.forks.get(forest.find_toplevel([0, 2])!)!;
        expect(moved).toBe(fork_of_b);
        forest.measure(ext, moved, moved.area);
        for (const [window, request] of before) {
            expect(forest.requested.get(window)?.rect.array).toEqual(request.rect.array);
        }
    });
});

describe('Fork', () => {
    let forest: Forest;

    beforeEach(() => {
        forest = new Forest();
    });

    it('set_ratio keeps at least 10% for each side', () => {
        const [, fork] = forest.create_toplevel([1, 0], new Rectangle([0, 0, 1000, 500]), [0, 0]);

        fork.set_ratio(20);
        expect(fork.length_left).toBe(100);

        fork.set_ratio(990);
        expect(fork.length_left).toBe(900);

        fork.set_ratio(300);
        expect(fork.length_left).toBe(300);
    });

    it('toggling the orientation twice also swaps the branches', () => {
        const left: Entity = [1, 0];
        const right: Entity = [2, 0];
        const [, fork] = forest.create_toplevel(left, new Rectangle([0, 0, 1000, 500]), [0, 0]);
        forest.attach_window(fake_ext(), left, right, { auto: 0 }, true);

        fork.toggle_orientation();
        expect(fork.orientation).toBe(Orientation.VERTICAL);
        expect(fork.left.is_window(left)).toBe(true);

        fork.toggle_orientation();
        expect(fork.orientation).toBe(Orientation.HORIZONTAL);
        expect(fork.left.is_window(right)).toBe(true);
    });
});
