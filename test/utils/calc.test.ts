import { describe, expect, it } from 'vitest';
import { calculate } from '../../src/utils/calc.js';

describe('calculate', () => {
    it('follows operator precedence and parentheses', () => {
        expect(calculate('1 + 2 * 3')).toBe('7');
        expect(calculate('(1 + 2) * 3')).toBe('9');
        expect(calculate('10 - 4 - 3')).toBe('3');
        expect(calculate('12 / 4 / 3')).toBe('1');
    });

    it('binds powers to the right and tighter than a sign', () => {
        expect(calculate('2^3^2')).toBe('512');
        expect(calculate('-2^2')).toBe('-4');
        expect(calculate('2^-1')).toBe('0.5');
    });

    it('accepts signs, × and ÷', () => {
        expect(calculate('-3 * -2')).toBe('6');
        expect(calculate('3 × 4 ÷ 2')).toBe('6');
    });

    it('hides floating-point noise', () => {
        expect(calculate('0.1 + 0.2')).toBe('0.3');
    });

    it('answers with the decimal separator of the input', () => {
        expect(calculate('1,5 * 3')).toBe('4,5');
        expect(calculate('1.5 * 3')).toBe('4.5');
    });

    it('is no calculation for text, lone numbers and invalid input', () => {
        expect(calculate('firefox')).toBeNull();
        expect(calculate('42')).toBeNull();
        expect(calculate('-42')).toBeNull();
        expect(calculate('2 +')).toBeNull();
        expect(calculate('(1 + 2')).toBeNull();
        expect(calculate('1 + 2)')).toBeNull();
        expect(calculate('2 * x')).toBeNull();
        expect(calculate('gnome-shell')).toBeNull();
    });

    it('is no calculation when the result is not finite', () => {
        expect(calculate('1 / 0')).toBeNull();
        expect(calculate('0 / 0')).toBeNull();
    });
});
