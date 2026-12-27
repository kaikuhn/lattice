import { describe, expect, it } from 'vitest';
import { calculate, Movement } from '../../src/window/movement.js';

const rect = (x: number, y: number, width: number, height: number) => ({ x, y, width, height });

describe('Movement.calculate', () => {
    const from = rect(0, 0, 800, 600);

    it('reports no change for an identical rectangle', () => {
        expect(calculate(from, rect(0, 0, 800, 600))).toBe(Movement.NONE);
    });

    it('detects the bottom edge moving', () => {
        expect(calculate(from, rect(0, 0, 800, 700))).toBe(Movement.GROW | Movement.DOWN);
        expect(calculate(from, rect(0, 0, 800, 500))).toBe(Movement.SHRINK | Movement.UP);
    });

    it('detects a height change of a square window', () => {
        expect(calculate(rect(0, 0, 800, 800), rect(0, 0, 800, 900))).toBe(Movement.GROW | Movement.DOWN);
    });

    it('detects the right and left edges moving', () => {
        expect(calculate(from, rect(0, 0, 900, 600))).toBe(Movement.GROW | Movement.RIGHT);
        expect(calculate(from, rect(-100, 0, 900, 600))).toBe(Movement.GROW | Movement.LEFT);
    });

    it('reports a move when both coordinates change', () => {
        expect(calculate(from, rect(10, 10, 800, 600))).toBe(Movement.MOVED);
    });
});
