/**
 * Floating exception rules, stored in `~/.config/lattice/config.json`.
 *
 * A rule matches windows by WM class and/or title (regular expressions, case
 * insensitive). Matching windows float instead of being tiled. User rules are
 * checked before the built-in defaults, and a user rule with `disabled: true`
 * turns a default rule off.
 *
 * The exceptions dialog (`src/floating_exceptions/main.ts`) runs as a separate
 * process and imports this file too, so it must not import extension code.
 */

import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import * as log from '../utils/log.js';


const CONF_DIR: string = GLib.get_user_config_dir() + '/lattice';
export let CONF_FILE: string = CONF_DIR + '/config.json';

/** A floating exception: windows whose class and title match float. A missing field matches everything. */
export interface FloatRule {
    class?: string;
    title?: string;
    disabled?: boolean;
}

/** Local result type for file operations; `tag` 0 is success. */
interface Ok<T> {
    tag: 0;
    value: T;
}

interface Error {
    tag: 1;
    why: string;
}

type Result<T> = Ok<T> | Error;

/** Built-in floating exceptions for windows that do not work well tiled. */
export const DEFAULT_FLOAT_RULES: Array<FloatRule> = [
    { class: 'Authy Desktop' },
    { class: 'Com.github.amezin.ddterm' },
    { class: 'Com.github.donadigo.eddy' },
    { class: 'Conky' },
    { title: 'Discord Updater' },
    { class: 'Enpass', title: 'Enpass Assistant' },
    // The exceptions dialog: its WM class on X11, and its application ID on Wayland.
    { class: 'lattice-exceptions' },
    { class: 'io.github.kaikuhn.lattice.floating_exceptions' },
    { class: 'Gjs', title: 'Settings' },
    { class: 'Gnome-initial-setup' },
    { class: 'Gnome-terminal', title: 'Preferences – General' },
    { class: 'Guake' },
    { class: 'Io.elementary.sideload' },
    { title: 'JavaEmbeddedFrame' },
    { class: 'KotatogramDesktop', title: 'Media viewer' },
    { class: 'Mozilla VPN' },
    { class: 'update-manager', title: 'Software Updater' },
    { class: 'Solaar' },
    { class: 'Steam', title: '^((?!Steam).)*$' },
    { class: 'Steam', title: '^.*(Guard|Login).*' },
    { class: 'TelegramDesktop', title: 'Media viewer' },
    { class: 'Zotero', title: 'Quick Format Citation' },
    { class: 'firefox', title: '^(?!.*Mozilla Firefox).*$' },
    // Gecko forks inherit Firefox's PIP behavior (title != normal window title), Chromium always titles it "Picture in picture"
    { class: '^zen', title: '^(?!.*Zen Browser).*$' },
    { class: 'librewolf', title: '^(?!.*LibreWolf).*$' },
    { class: 'Brave-browser', title: 'Picture.in.picture' },
    { class: 'Microsoft-edge', title: 'Picture.in.picture' },
    { class: 'Google-chrome', title: 'Picture.in.picture' },
    { class: 'Chromium', title: 'Picture.in.picture' },
    { class: 'Vivaldi-stable', title: 'Picture.in.picture' },
    { class: 'gnome-screenshot' },
    { class: 'ibus-.*' },
    { class: 'jetbrains-toolbox' },
    { class: 'jetbrains-webstorm', title: 'Customize WebStorm' },
    { class: 'jetbrains-webstorm', title: 'License Activation' },
    { class: 'jetbrains-webstorm', title: 'Welcome to WebStorm' },
    { class: 'krunner' },
    { class: 'pritunl' },
    { class: 're.sonny.Junction' },
    { class: 'system76-driver' },
    { class: 'tilda' },
    { class: 'zoom' },
    { class: '^.*action=join.*$' },
    { class: 'gjs' },
    { class: 'io.github.bugaevc.wl-clipboard' },
    { class: 'wofi' },
    { class: 'walker' },
];

/** A rule that matches windows by class and title. */
export interface WindowRule {
    class?: string;
    title?: string;
    disabled?: boolean;
}

/** These windows will skip showing in Overview, Thumbnails or SwitcherList And any rule here should be added on the DEFAULT_RULES above */
export const SKIPTASKBAR_EXCEPTIONS: Array<WindowRule> = [
    { class: 'Conky' },
    { class: 'gjs' },
    { class: 'Guake' },
    { class: 'Com.github.amezin.ddterm' },
    { class: 'plank' },
];



/** Compiled rule with pre-built RegExp for hot-path matching. */
interface CompiledRule {
    classRe: RegExp | null;
    titleRe: RegExp | null;
    disabled?: boolean;
}

/** Turns rules into regular expressions once, so matching does not rebuild them per window. */
function compile_rules(rules: Array<FloatRule | WindowRule>): CompiledRule[] {
    return rules.map(rule => ({
        classRe: rule.class ? new RegExp(rule.class, 'i') : null,
        titleRe: rule.title ? new RegExp(rule.title, 'i') : null,
        disabled: rule.disabled,
    }));
}

/** The user's floating exceptions and debug options. Owned by `Ext` as `ext.conf`. */
export class Config {
    /** List of windows that should float, regardless of their WM hints */
    float: Array<FloatRule> = [];

    /** List of Windows with skip taskbar true but still hidden in Overview, Switchers, Workspace Thumbnails */
    skiptaskbarhidden: Array<WindowRule> = [];

    /** Logs window details on focus of window */
    log_on_focus: boolean = false;

    /** Pre-compiled float rules for hot-path matching */
    private _compiled_float: CompiledRule[] = compile_rules(DEFAULT_FLOAT_RULES);
    /** Pre-compiled skip-taskbar rules for hot-path matching */
    private _compiled_skip: CompiledRule[] = compile_rules(SKIPTASKBAR_EXCEPTIONS);

    /** Rebuild compiled rule caches after any mutation */
    private _rebuild_caches() {
        this._compiled_float = compile_rules(this.float.concat(DEFAULT_FLOAT_RULES));
        this._compiled_skip = compile_rules(this.skiptaskbarhidden.concat(SKIPTASKBAR_EXCEPTIONS));
    }

    /** Add a floating exception which matches by wm_class */
    add_app_exception(wmclass: string) {
        for (const r of this.float) {
            if (r.class === wmclass && r.title === undefined) return;
        }

        this.float.push({ class: wmclass });
        this._rebuild_caches();
        this.sync_to_disk();
    }

    /** Add a floating exception which matches by wm_title */
    add_window_exception(wmclass: string, title: string) {
        for (const r of this.float) {
            if (r.class === wmclass && r.title === title) return;
        }

        this.float.push({ class: wmclass, title });
        this._rebuild_caches();
        this.sync_to_disk();
    }

    /** True if the first rule that matches the window floats it. */
    window_shall_float(wclass: string, title: string): boolean {
        for (const rule of this._compiled_float) {
            if (rule.classRe) {
                if (!rule.classRe.test(wclass)) {
                    continue;
                }
            }

            if (rule.titleRe) {
                if (!rule.titleRe.test(title)) {
                    continue;
                }
            }

            return rule.disabled ? false : true;
        }

        return false;
    }

    /** True if a skip-taskbar window matches a rule that keeps it hidden from the overview and switchers. */
    skiptaskbar_shall_hide(meta_window: any) {
        const wmclass = meta_window.get_wm_class();
        const wmtitle = meta_window.get_title();

        const isSkip = typeof meta_window.is_skip_taskbar === 'function' ? meta_window.is_skip_taskbar() : !!meta_window.skip_taskbar;
        if (!isSkip) return false;

        for (const rule of this._compiled_skip) {
            if (rule.classRe) {
                if (!rule.classRe.test(wmclass)) {
                    continue;
                }
            }

            if (rule.titleRe) {
                if (!rule.titleRe.test(wmtitle)) {
                    continue;
                }
            }

            return rule.disabled ? false : true;
        }

        return false;
    }

    /** Reloads the rules from disk, e.g. after the exceptions dialog changed them. */
    async reload() {
        const conf = await Config.from_config();

        if (conf.tag === 0) {
            const c = conf.value;
            this.float = c.float;
            this.log_on_focus = c.log_on_focus;
        } else {
            log.error(`error loading conf: ${conf.why}`);
        }


        this._rebuild_caches();
    }

    /** True if the user disabled this built-in rule. */
    rule_disabled(rule: FloatRule): boolean {
        for (const value of this.float.values()) {
            if (value.disabled && rule.class === value.class && value.title === rule.title) {
                return true;
            }
        }

        return false;
    }

    /** Serializes the config for writing to disk. */
    to_json(): string {
        return JSON.stringify(this, set_to_json, 2);
    }

    /**
     * Disables a built-in rule by adding a disabled copy to the user rules, or
     * enables it again by removing that copy. Saves the result.
     */
    toggle_system_exception(wmclass: string | undefined, wmtitle: string | undefined, disabled: boolean) {
        if (disabled) {
            for (const value of DEFAULT_FLOAT_RULES) {
                if (value.class === wmclass && value.title === wmtitle) {
                    this.float.push({ ...value, disabled: true });
                    this._rebuild_caches();
                    this.sync_to_disk();
                    return;
                }
            }
        }

        let index = 0;
        let found = false;
        for (const value of this.float) {
            if (value.class === wmclass && value.title === wmtitle) {
                found = true;
                break;
            }
            index += 1;
        }

        if (found) swap_remove(this.float, index);

        this._rebuild_caches();
        this.sync_to_disk();
    }

    /** Removes all user rules with this class and title and saves the result. */
    remove_user_exception(wmclass: string | undefined, wmtitle: string | undefined) {
        const remaining = this.float.filter(value => value.class !== wmclass || value.title !== wmtitle);

        if (remaining.length !== this.float.length) {
            this.float = remaining;

            this._rebuild_caches();
            this.sync_to_disk();
        }
    }

    /** Parses a config. On invalid JSON it logs the error and returns an empty config. */
    static from_json(json: string): Config {
        try {
            return JSON.parse(json);
        } catch (error) {
            log.error(`failed to parse config JSON: ${error}`);
            return new Config();
        }
    }

    private static async from_config(): Promise<Result<Config>> {
        const stream = await Config.read();
        if (stream.tag === 1) return stream;
        const value = Config.from_json(stream.value);
        return { tag: 0, value };
    }

    /** Returns the config file, creating it with an example rule if it does not exist. */
    private static gio_file(): Result<any> {
        try {
            const conf = Gio.File.new_for_path(CONF_FILE);

            if (!conf.query_exists(null)) {
                const dir = Gio.File.new_for_path(CONF_DIR);
                if (!dir.query_exists(null) && !dir.make_directory(null)) {
                    return { tag: 1, why: 'failed to create lattice config directory' };
                }

                const example = new Config();
                example.float.push({ class: 'lattice-example', title: 'lattice-example' });

                conf.create(Gio.FileCreateFlags.NONE, null).write_all(JSON.stringify(example, undefined, 2), null);
            }

            return { tag: 0, value: conf };
        } catch (why) {
            return { tag: 1, why: `Gio.File I/O error: ${why}` };
        }
    }

    /** Reads the config file asynchronously. */
    private static async read(): Promise<Result<string>> {
        try {
            const file = Config.gio_file();
            if (file.tag === 1) return file;

            return new Promise((resolve) => {
                file.value.load_contents_async(null, (obj: any, res: any) => {
                    try {
                        const [, buffer] = obj.load_contents_finish(res);
                        resolve({ tag: 0, value: new TextDecoder().decode(buffer) });
                    } catch (e) {
                        resolve({ tag: 1, why: `failed to read config: ${e}` });
                    }
                });
            });
        } catch (why) {
            return { tag: 1, why: `failed to read lattice config: ${why}` };
        }
    }

    /** Replaces the config file's contents. */
    private static write(data: string): Result<null> {
        try {
            const file = Config.gio_file();
            if (file.tag === 1) return file;

            file.value.replace_contents(data, null, false, Gio.FileCreateFlags.NONE, null);

            return { tag: 0, value: file.value };
        } catch (why) {
            return { tag: 1, why: `failed to write to config: ${why}` };
        }
    }

    /** Writes the current config to disk. */
    sync_to_disk() {
        Config.write(this.to_json());
    }
}

/** JSON replacer that writes `Set` values as arrays. */
function set_to_json(_key: string, value: any) {
    if (typeof value === 'object' && value instanceof Set) {
        return [...value];
    }
    return value;
}

/** Removes an element in O(1) by moving the last element into its place. Does not keep order. */
function swap_remove<T>(array: Array<T>, index: number): T | undefined {
    array[index] = array[array.length - 1];
    return array.pop();
}
