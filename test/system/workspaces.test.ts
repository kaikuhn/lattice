import { describe, expect, it, vi } from 'vitest';
import { Workspaces } from '../../src/system/workspaces.js';
import type { Entity } from '../../src/core/ecs.js';

// workspaces.ts imports the panel indicator from extension.ts, which would load the whole extension.
vi.mock('../../src/extension.js', () => ({ indicator: null }));

// A window on workspace `ws`; moving it to another workspace updates `ws`, like Mutter.
function fake_window(ws: number) {
    const window = {
        ws,
        known_workspace: ws,
        actor_exists: () => true,
        workspace_id: () => window.ws,
        meta: {
            is_on_all_workspaces: () => false,
            change_workspace_by_index: (index: number) => { window.ws = index; },
        },
    };
    return window;
}

// Only the fields on_workspace_modify() reads. `tiled` windows are in the trees and
// moved by renumber_workspaces(); the others are untiled, e.g. floating.
function fake_ext(windows: Map<Entity, ReturnType<typeof fake_window>>, tiled: Entity[]): any {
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
        auto_tiler: {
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
                        const ws = windows.get(e)!.ws;
                        if (condition(ws)) on_window(e, modify(ws));
                    }
                },
            },
        },
    };
}

describe('Workspaces.on_workspace_modify', () => {
    it('moves tiled and floating windows once when a workspace is inserted', () => {
        const tiled: Entity = [1, 0];
        const floating: Entity = [2, 0];
        const before: Entity = [3, 0];
        const windows = new Map([
            [tiled, fake_window(1)],
            [floating, fake_window(2)],
            [before, fake_window(0)],
        ]);
        const workspaces = new Workspaces(fake_ext(windows, [tiled]));

        workspaces.on_workspace_modify((ws) => ws >= 1, (ws) => ws + 1, true);

        expect(windows.get(tiled)!.ws).toBe(2);
        expect(windows.get(floating)!.ws).toBe(3);
        expect(windows.get(before)!.ws).toBe(0);
    });
});
