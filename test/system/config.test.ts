import { describe, expect, it } from 'vitest';
import { Config, DEFAULT_FLOAT_RULES } from '../../src/system/config.js';

// sync_to_disk() only reaches the GNOME stubs here, so nothing is written.
describe('Config', () => {
    it('remove_user_exception removes every matching rule', () => {
        const conf = new Config();
        conf.float = [
            { class: 'a' },
            { class: 'b' },
            { class: 'a' },
            { class: 'a' },
        ];

        conf.remove_user_exception('a', undefined);

        expect(conf.float).toEqual([{ class: 'b' }]);
        expect(conf.window_shall_float('a', 'title')).toBe(false);
    });

    it('disabling a built-in rule does not change the built-in list', () => {
        const conf = new Config();
        const rule = DEFAULT_FLOAT_RULES.find(r => r.class === 'Guake')!;

        conf.toggle_system_exception('Guake', undefined, true);

        expect(rule.disabled).toBeUndefined();
        expect(conf.rule_disabled({ class: 'Guake' })).toBe(true);

        conf.toggle_system_exception('Guake', undefined, false);

        expect(conf.rule_disabled({ class: 'Guake' })).toBe(false);
        expect(conf.float).toEqual([]);
    });
});
