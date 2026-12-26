import { describe, expect, it } from 'vitest';
import { Arena } from '../../src/core/arena.js';

describe('Arena', () => {
    it('hands out increasing slots and returns the stored values', () => {
        const arena = new Arena<string>();

        expect(arena.insert('a')).toBe(0);
        expect(arena.insert('b')).toBe(1);
        expect(arena.get(0)).toBe('a');
        expect(arena.get(1)).toBe('b');
    });

    it('reuses a removed slot', () => {
        const arena = new Arena<string>();
        arena.insert('a');
        arena.insert('b');

        expect(arena.remove(0)).toBe('a');
        expect(arena.get(0)).toBeNull();
        expect(arena.insert('c')).toBe(0);
        expect(arena.get(0)).toBe('c');
    });

    it('removing the same slot twice returns null the second time', () => {
        const arena = new Arena<string>();
        arena.insert('a');

        expect(arena.remove(0)).toBe('a');
        expect(arena.remove(0)).toBeNull();
        expect(arena.insert('b')).toBe(0);
        expect(arena.insert('c')).toBe(1);
    });

    it('values skips removed slots', () => {
        const arena = new Arena<string>();
        arena.insert('a');
        arena.insert('b');
        arena.insert('c');
        arena.remove(1);

        expect([...arena.values()]).toEqual(['a', 'c']);
    });

    it('truncate drops slots and forgets unused ones beyond the new length', () => {
        const arena = new Arena<string>();
        arena.insert('a');
        arena.insert('b');
        arena.insert('c');
        arena.remove(2);
        arena.truncate(1);

        expect([...arena.values()]).toEqual(['a']);
        expect(arena.insert('d')).toBe(1);
    });
});
