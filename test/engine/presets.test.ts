import { describe, expect, it } from 'vitest';
import { Forest } from '../../src/engine/forest.js';
import { build_topology, PresetType } from '../../src/engine/presets.js';
import { Rectangle } from '../../src/utils/rectangle.js';
import type { Entity } from '../../src/core/ecs.js';

function windows_in_tree(forest: Forest, root: Entity): number[] {
    const found: number[] = [];
    for (const node of forest.iter(root)) {
        if (node.inner.kind === 2) found.push(node.inner.entity[0]);
    }
    return found.sort((a, b) => a - b);
}

describe('build_topology', () => {
    for (const preset of Object.values(PresetType)) {
        it(`${preset} places every window exactly once, for 2 to 9 windows`, () => {
            for (let n = 2; n <= 9; n++) {
                const forest = new Forest();
                const entities: Entity[] = Array.from({ length: n }, (_, i) => [100 + i, 0]);
                const [root] = build_topology(forest, preset, entities, new Rectangle([0, 0, 1200, 800]), 0, 0);

                expect(windows_in_tree(forest, root)).toEqual(entities.map(e => e[0]));
            }
        });
    }

    it('grid splits windows into two columns', () => {
        const forest = new Forest();
        const entities: Entity[] = Array.from({ length: 7 }, (_, i) => [100 + i, 0]);
        const [, fork] = build_topology(forest, PresetType.GRID, entities, new Rectangle([0, 0, 1200, 800]), 0, 0);

        expect(windows_in_tree(forest, fork.left.inner.entity)).toEqual([100, 101, 102]);
        expect(windows_in_tree(forest, fork.right!.inner.entity)).toEqual([103, 104, 105, 106]);
    });
});
