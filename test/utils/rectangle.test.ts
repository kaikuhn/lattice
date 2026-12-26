import { describe, expect, it } from 'vitest';
import { Rectangle } from '../../src/utils/rectangle.js';

describe('Rectangle', () => {
    it('exposes the array through x, y, width and height', () => {
        const r = new Rectangle([1, 2, 3, 4]);
        expect([r.x, r.y, r.width, r.height]).toEqual([1, 2, 3, 4]);

        r.x = 10;
        r.height = 40;
        expect(r.array).toEqual([10, 2, 3, 40]);
    });

    it('clone returns an independent copy', () => {
        const a = new Rectangle([0, 0, 100, 100]);
        const b = a.clone();
        b.width = 50;

        expect(a.width).toBe(100);
        expect(b.eq(a)).toBe(false);
    });

    it('contains checks that the other rectangle lies fully inside', () => {
        const outer = new Rectangle([0, 0, 100, 100]);

        expect(outer.contains({ x: 10, y: 10, width: 50, height: 50 })).toBe(true);
        expect(outer.contains({ x: 0, y: 0, width: 100, height: 100 })).toBe(true);
        expect(outer.contains({ x: 60, y: 60, width: 50, height: 50 })).toBe(false);
    });

    it('intersects is false for rectangles that only touch', () => {
        const a = new Rectangle([0, 0, 100, 100]);

        expect(a.intersects({ x: 50, y: 50, width: 100, height: 100 })).toBe(true);
        expect(a.intersects({ x: 100, y: 0, width: 50, height: 50 })).toBe(false);
    });

    it('clamp keeps the rectangle inside the other one', () => {
        const r = new Rectangle([-10, 20, 200, 200]);
        r.clamp({ x: 0, y: 0, width: 100, height: 100 });

        expect(r.array).toEqual([0, 20, 100, 80]);
    });

    it('diff and apply are inverse', () => {
        const a = new Rectangle([0, 0, 100, 100]);
        const b = new Rectangle([10, 20, 50, 60]);

        expect(a.diff(b).array).toEqual([10, 20, -50, -40]);
        expect(a.clone().apply(a.diff(b)).eq(b)).toBe(true);
    });
});
