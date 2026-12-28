/**
 * The calculator of the menu page's search: + - * / ^ (also × ÷), parentheses
 * and decimal numbers with a point or a comma. A hand-written parser, because
 * extensions.gnome.org rejects eval.
 */

/**
 * The result of `text` as text, with the decimal separator the input used, or
 * null when `text` is no calculation: not a valid expression, a lone number,
 * or a result that is not finite (e.g. a division by zero).
 */
export function calculate(text: string): string | null {
    const input = text.replace(/\s/g, '').replace(/,/g, '.').replace(/×/g, '*').replace(/÷/g, '/');
    // A lone number, even with a sign, is no calculation.
    if (!/[-+*/^]/.test(input.replace(/^[-+]/, ''))) return null;

    // Recursive descent. A syntax error yields NaN, which carries through to the result.
    let pos = 0;
    const expr = (): number => {
        let value = term();
        while (input[pos] === '+' || input[pos] === '-') value = input[pos++] === '+' ? value + term() : value - term();
        return value;
    };
    const term = (): number => {
        let value = unary();
        while (input[pos] === '*' || input[pos] === '/') value = input[pos++] === '*' ? value * unary() : value / unary();
        return value;
    };
    // The power binds tighter than a sign and to the right: -2^2 = -4, 2^3^2 = 2^9.
    const unary = (): number => {
        if (input[pos] === '-') {
            pos++;
            return -unary();
        }
        if (input[pos] === '+') {
            pos++;
            return unary();
        }
        const base = primary();
        if (input[pos] !== '^') return base;
        pos++;
        return base ** unary();
    };
    const primary = (): number => {
        if (input[pos] === '(') {
            pos++;
            const value = expr();
            return input[pos++] === ')' ? value : NaN;
        }
        const number = /^(\d+(\.\d*)?|\.\d+)/.exec(input.slice(pos));
        if (!number) return NaN;
        pos += number[0].length;
        return parseFloat(number[0]);
    };

    const value = expr();
    if (pos !== input.length || !Number.isFinite(value)) return null;
    // Twelve significant digits hide floating-point noise: 0.1 + 0.2 gives 0.3.
    const result = String(parseFloat(value.toPrecision(12)));
    return text.includes(',') ? result.replace('.', ',') : result;
}
