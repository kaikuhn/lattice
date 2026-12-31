import { describe, expect, it, vi } from 'vitest';
import type { Entity } from '../../src/core/ecs.js';

// workspaces.ts imports the panel indicator from extension.ts, which would load the whole extension.
vi.mock('../../src/extension.js', () => ({ indicator: null }));

// Mutter's workspace list, read by workspaces.ts when it is loaded.
const wom = vi.hoisted(() => {
    const wom = { list: [] as any[], get_n_workspaces: () => wom.list.length, get_workspace_by_index: (i: number) => wom.list[i] };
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
