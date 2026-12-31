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
// Stand-ins for Meta.Workspace objects: trees are keyed by the workspace itself.
const WORKSPACE: any = {};
const OTHER_WORKSPACE: any = {};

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
        expect(forest.find_toplevel([MONITOR, OTHER_WORKSPACE])).toBeNull();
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

describe('Fork', () => {
    let forest: Forest;

    beforeEach(() => {
        forest = new Forest();
    });

    it('set_ratio keeps at least 10% for each side', () => {
        const [, fork] = forest.create_toplevel([1, 0], new Rectangle([0, 0, 1000, 500]), [MONITOR, WORKSPACE]);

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
        const [, fork] = forest.create_toplevel(left, new Rectangle([0, 0, 1000, 500]), [MONITOR, WORKSPACE]);
        forest.attach_window(fake_ext(), left, right, { auto: 0 }, true);

        fork.toggle_orientation();
        expect(fork.orientation).toBe(Orientation.VERTICAL);
        expect(fork.left.is_window(left)).toBe(true);

        fork.toggle_orientation();
        expect(fork.orientation).toBe(Orientation.HORIZONTAL);
        expect(fork.left.is_window(right)).toBe(true);
    });
});
