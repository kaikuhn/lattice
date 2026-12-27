import { describe, expect, it } from 'vitest';
import { Storage } from '../../src/core/ecs.js';

describe('Storage', () => {
    it('handles an entity far beyond the current length', () => {
        const storage = new Storage<string>();
        expect(storage.is_empty()).toBe(true);

        storage.insert([5, 0], 'five');

        expect(storage.get([5, 0])).toBe('five');
        expect(storage.contains([2, 0])).toBe(false);
        expect([...storage.iter()]).toEqual([[[5, 0], 'five']]);
        expect(storage.is_empty()).toBe(false);
    });

    it('ignores a component stored for an older generation', () => {
        const storage = new Storage<string>();
        storage.insert([1, 0], 'old');

        expect(storage.get([1, 1])).toBe(null);
    });
});
