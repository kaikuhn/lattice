import { describe, expect, it, vi } from 'vitest';
import type { Entity } from '../../src/core/ecs.js';
import Meta from 'gi://Meta';

// workspaces.ts imports the panel indicator from extension.ts, which would load the whole extension.
vi.mock('../../src/extension.js', () => ({ indicator: null }));

// The enum values the tests compare; the stub would return a new object on every access.
vi.mock('gi://Meta', async (original) => {
    const directions: Record<PropertyKey, unknown> = {
        DisplayDirection: { UP: 0, DOWN: 1 },
        MotionDirection: { UP: -1, DOWN: -2 },
        WindowType: { NORMAL: 0, DIALOG: 1, MODAL_DIALOG: 2, SPLASHSCREEN: 3 },
    };
    const stub = ((await original()) as any).default;
    return { default: new Proxy(stub, { get: (t, p) => directions[p] ?? Reflect.get(t, p) }) };
});

// Mutter's workspace list, read by workspaces.ts when it is loaded.
const wom = vi.hoisted(() => {
    const wom = {
        list: [] as any[],
        active: 0,
        get_n_workspaces: () => wom.list.length,
        get_workspace_by_index: (i: number) => wom.list[i],
        get_active_workspace_index: () => wom.active,
        remove_workspace: (ws: any) => { wom.list = wom.list.filter((w) => w !== ws); },
    };
    const stub = (globalThis as any).global;
    (globalThis as any).global = new Proxy(stub, { get: (t, p) => (p === 'workspace_manager' ? wom : Reflect.get(t, p)) });
    return wom;
});

const { Workspaces } = await import('../../src/system/workspaces.js');

// A stand-in for Meta.Workspace whose index is its position in Mutter's list.
function workspace(): any {
    const ws = { index: () => wom.list.indexOf(ws) };
    return ws;
}

// Only the fields the workspace handlers read; `saved` receives the persisted JSON.
function fake_ext(saved: string[]): any {
    return {
        workspace_active: new Map<any, Entity | null>(),
        windows: { iter: () => [][Symbol.iterator](), values: () => [] },
        delete_entity: () => {},
        auto_tiler: null,
        settings: { set_disabled_workspaces_raw: (json: string) => saved.push(json) },
    };
}

describe('Workspaces', () => {
    it('saves the new indexes of workspaces with tiling off after a reorder', () => {
        const [a, b, c] = [workspace(), workspace(), workspace()];
        wom.list = [a, b, c];
        const saved: string[] = [];
        const workspaces = new Workspaces(fake_ext(saved));
        workspaces.disabled_workspaces = new Set([b]);

        // A workspace inserted at 0.
        const inserted = workspace();
        wom.list = [inserted, a, b, c];
        workspaces._on_workspaces_reordered();

        expect(saved.at(-1)).toBe('[2]');
    });

    it('forgets a removed workspace and saves the shifted indexes', () => {
        const [a, b, c] = [workspace(), workspace(), workspace()];
        wom.list = [a, b, c];
        const saved: string[] = [];
        const ext = fake_ext(saved);
        const workspaces = new Workspaces(ext);
        workspaces.disabled_workspaces = new Set([a, c]);
        ext.workspace_active.set(a, [1, 0]);
        ext.workspace_active.set(c, [2, 0]);

        wom.list = [b, c];
        workspaces.on_workspace_removed();

        expect([...workspaces.disabled_workspaces]).toEqual([c]);
        expect([...ext.workspace_active.keys()]).toEqual([c]);
        expect(saved.at(-1)).toBe('[1]');
    });
});

describe('Workspaces.move_workspace', () => {
    // A stand-in for Meta.Workspace with `n` windows, recording a switch to it.
    function occupied(n: number): any {
        const ws = { n_windows: n, index: () => wom.list.indexOf(ws), activated: false, activate_with_focus: () => { ws.activated = true; } };
        return ws;
    }

    // The focused window on `ws`; moving it changes its workspace.
    function move(ws: any, direction: number): any {
        const win = {
            activate_after_move: false,
            meta: {
                workspace: ws,
                get_workspace: () => win.meta.workspace,
                get_monitor: () => 0,
                get_work_area_for_monitor: () => null,
                change_workspace_by_index: (i: number) => { win.meta.workspace = wom.list[i]; },
            },
        };
        const ext = {
            ...fake_ext([]),
            focus_window: () => win,
            size_signals_block: () => {},
            size_signals_unblock: () => {},
            settings: { dynamic_workspaces: () => true },
        };
        new Workspaces(ext).move_workspace(direction);
        return win.meta.workspace;
    }

    it('moves a window down to the next workspace', () => {
        const [a, b, c, empty] = [occupied(1), occupied(1), occupied(1), occupied(0)];
        wom.list = [a, b, c, empty];

        expect(move(b, Meta.DisplayDirection.DOWN)).toBe(c);
        expect(wom.list.length).toBe(4);
    });

    it('moves a window up to the previous workspace', () => {
        const [a, b, c, empty] = [occupied(1), occupied(1), occupied(1), occupied(0)];
        wom.list = [a, b, c, empty];

        expect(move(c, Meta.DisplayDirection.UP)).toBe(b);
    });

    it('keeps the only window of the last occupied workspace where it is', () => {
        const [a, b, empty] = [occupied(1), occupied(1), occupied(0)];
        wom.list = [a, b, empty];

        expect(move(b, Meta.DisplayDirection.DOWN)).toBe(b);
    });
});

describe('Workspaces.leave_if_empty', () => {
    // A stand-in for Meta.Workspace with `n` windows; activating it makes it the active one.
    function workspace_with(n: number): any {
        const ws = {
            list_windows: () => Array.from({ length: n }, () => ({ is_on_all_workspaces: () => false })),
            activate: () => { wom.active = wom.list.indexOf(ws); },
        };
        return ws;
    }

    function leave() {
        new Workspaces({ settings: { dynamic_workspaces: () => true } } as any).leave_if_empty(Meta.WindowType.NORMAL);
    }

    it('removes an emptied workspace right above the active trailing one', () => {
        const [a, emptied, trailing] = [workspace_with(1), workspace_with(0), workspace_with(0)];
        wom.list = [a, emptied, trailing];
        wom.active = 2;

        leave();

        expect(wom.list).toEqual([a, trailing]);
    });

    it('stays on the trailing workspace when the one above is occupied', () => {
        const [a, b, trailing] = [workspace_with(1), workspace_with(1), workspace_with(0)];
        wom.list = [a, b, trailing];
        wom.active = 2;

        leave();

        expect(wom.list).toEqual([a, b, trailing]);
        expect(wom.active).toBe(2);
    });

    it('switches to the left neighbour when the active workspace was emptied', () => {
        const [a, emptied, trailing] = [workspace_with(1), workspace_with(0), workspace_with(0)];
        wom.list = [a, emptied, trailing];
        wom.active = 1;

        leave();

        expect(wom.active).toBe(0);
        expect(wom.list.length).toBe(3);
    });
});
