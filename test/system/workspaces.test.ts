import { describe, expect, it, vi } from 'vitest';
import { Workspaces } from '../../src/system/workspaces.js';
import type { Entity } from '../../src/core/ecs.js';

// workspaces.ts imports the panel indicator from extension.ts, which would load the whole extension.
vi.mock('../../src/extension.js', () => ({ indicator: null }));

// A window on workspace `ws`, which Mutter has already shifted; `known` is the index
// Lattice stored before. Moving it would update `ws` and is counted in `moves`.
function fake_window(ws: number, known: number) {
    const window = {
        ws,
        known_workspace: known,
        moves: 0,
        actor_exists: () => true,
        workspace_id: () => window.ws,
        meta: {
            is_on_all_workspaces: () => false,
            change_workspace_by_index: (index: number) => { window.ws = index; window.moves++; },
        },
    };
    return window;
}

// Only the fields on_workspace_modify() reads. `tiled` windows are in the trees, which
// still store the old index; renumber_workspaces() reports them with the new one.
function fake_ext(windows: Map<Entity, ReturnType<typeof fake_window>>, tiled: Entity[], auto_tiler = true): any {
    return {
        windows: {
            get: (e: Entity) => windows.get(e),
            iter: () => windows.entries(),
            values: () => windows.values(),
        },
        monitors: { get: () => undefined },
        size_signals_block: () => {},
        size_signals_unblock: () => {},
        should_ignore_workspace: () => false,
        delete_entity: () => {},
        auto_tiler: auto_tiler && {
            attached: { contains: (e: Entity) => tiled.includes(e) },
            detach_window: () => {},
            forest: {
                renumber_workspaces: (
                    condition: (ws: number) => boolean,
                    modify: (ws: number) => number,
                    _skip: unknown,
                    on_window: (e: Entity, ws: number) => void,
                ) => {
                    for (const e of tiled) {
                        const ws = windows.get(e)!.known_workspace;
                        if (condition(ws)) on_window(e, modify(ws));
                    }
                },
            },
        },
    };
}

describe('Workspaces.on_workspace_modify', () => {
    // A workspace was inserted at 1: the windows from 1 on are already one further.
    it('renumbers the trees without moving any window', () => {
        const tiled: Entity = [1, 0];
        const before: Entity = [2, 0];
        const windows = new Map([
            [tiled, fake_window(2, 1)],
            [before, fake_window(0, 0)],
        ]);
        const workspaces = new Workspaces(fake_ext(windows, [tiled, before]));

        workspaces.on_workspace_modify((ws) => ws >= 1, (ws) => ws + 1);

        expect(windows.get(tiled)!.known_workspace).toBe(2);
        expect(windows.get(before)!.known_workspace).toBe(0);
        for (const window of windows.values()) expect(window.moves).toBe(0);
    });

    it('takes the current index without auto-tiling, instead of shifting it once more', () => {
        const after: Entity = [1, 0];
        const windows = new Map([[after, fake_window(2, 1)]]);
        const workspaces = new Workspaces(fake_ext(windows, [], false));

        workspaces.on_workspace_modify((ws) => ws >= 1, (ws) => ws + 1);

        expect(windows.get(after)!.known_workspace).toBe(2);
        expect(windows.get(after)!.moves).toBe(0);
    });
});
