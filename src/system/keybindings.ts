/**
 * Registers the extension's keyboard shortcuts with GNOME Shell.
 *
 * If a shortcut is already used by a GNOME system binding, the system binding
 * is removed while the extension's binding is active, and put back on
 * disable. The removed bindings are also saved in a setting, so they can be
 * restored after a crash or logout where `disable()` did not run.
 */

import type { Ext } from '../extension.js';

import { wm } from 'resource:///org/gnome/shell/ui/main.js';
import Shell from 'gi://Shell';
import Meta from 'gi://Meta';
import Gio from 'gi://Gio';
import * as log from '../utils/log.js';

/** System schemas that are checked for conflicting shortcuts. */
const SYSTEM_KEYBINDING_SCHEMAS = [
    'org.gnome.desktop.wm.keybindings',
    'org.gnome.shell.keybindings',
    'org.gnome.mutter.keybindings',
    'org.gnome.mutter.wayland.keybindings',
];

/**
 * A system shortcut removed to resolve a conflict. `expected` is the value
 * the setting had after the removal; if the user changed it since, the
 * shortcut is not restored.
 */
interface ClearedBinding {
    schema_id: string;
    key: string;
    accelerator: string;
    expected?: string[];
}

/** Spellings of modifier names mapped to one canonical form. */
const MODIFIER_ALIASES: Record<string, string> = {
    primary: '<Control>',
    control: '<Control>',
    ctrl: '<Control>',
    ctl: '<Control>',
    shift: '<Shift>',
    shft: '<Shift>',
    alt: '<Alt>',
    mod1: '<Alt>',
    mod2: '<Mod2>',
    mod3: '<Mod3>',
    mod4: '<Mod4>',
    mod5: '<Mod5>',
    meta: '<Meta>',
    hyper: '<Hyper>',
    super: '<Super>',
};

/**
 * Brings an accelerator like `<Ctrl><Super>h` into a canonical form so two
 * spellings of the same shortcut compare equal. Returns `null` if there is no key.
 */
function normalize_accelerator(accelerator: string): string | null {
    if (!accelerator) return null;

    const modifiers: string[] = [];

    const modifier_pattern = /<[^<>]+>/g;
    let match: RegExpExecArray | null;
    while ((match = modifier_pattern.exec(accelerator)) !== null) {
        const token = MODIFIER_ALIASES[match[0].slice(1, -1).toLowerCase()] ?? match[0];
        modifiers.push(token);
    }
    const rest = accelerator.replace(modifier_pattern, '');

    if (!rest) return null;

    const key = rest.length === 1 ? rest.toLowerCase() : rest;

    modifiers.sort();
    return `${modifiers.join('')}${key}`;
}

/** True if both lists contain the same shortcuts, in any order and spelling. */
function accelerators_equal(left: string[], right: string[] | undefined): boolean {
    if (!Array.isArray(right) || left.length !== right.length) return false;

    const normalized = (values: string[]) =>
        values.map((value) => normalize_accelerator(value) ?? value).sort();
    const normalized_right = normalized(right);
    return normalized(left).every((value, index) => value === normalized_right[index]);
}

/**
 * Shortcut groups and their activation. Owned by `Ext` as `ext.keybindings`.
 *
 * - `global`: always active (enter management mode),
 * - `window_focus`: normal mode; swapped out while management mode is active,
 * - `workspace_numbers`: switch to or move to workspace 1–9.
 */
export class Keybindings {
    global: object;
    window_focus: object;
    workspace_numbers: object;

    private ext: Ext;
    private active: Set<string> = new Set();

    private cleared_system_bindings: Map<string, ClearedBinding[]> = new Map();
    private system_settings: Map<string, Gio.Settings> = new Map();

    /** Opens a system keybinding schema, cached; `null` if it is not installed. */
    private get_system_settings(schema_id: string): Gio.Settings | null {
        let settings = this.system_settings.get(schema_id);
        if (settings) return settings;

        const source = Gio.SettingsSchemaSource.get_default();
        if (!source || !source.lookup(schema_id, true)) return null;

        settings = new Gio.Settings({ schema_id });
        this.system_settings.set(schema_id, settings);
        return settings;
    }

    /** Saves the removed system shortcuts to GSettings, so they survive a shell restart. */
    private persist_cleared_bindings() {
        try {
            const obj: Record<string, ClearedBinding[]> = {};
            for (const [name, entries] of this.cleared_system_bindings) {
                obj[name] = entries;
            }
            this.ext.settings.set_cleared_system_bindings_raw(JSON.stringify(obj));
        } catch (e) {
            // best-effort, never block keybinding enable/disable
            log.error(`failed to persist cleared system bindings: ${e}`);
        }
    }

    /** Loads the removed system shortcuts saved by `persist_cleared_bindings`. */
    private load_persisted_cleared_bindings(): Map<string, ClearedBinding[]> {
        try {
            const raw = this.ext.settings.cleared_system_bindings_raw();
            const parsed = raw ? JSON.parse(raw) : {};
            return new Map(Object.entries(parsed));
        } catch (e) {
            log.error(`failed to parse persisted cleared system bindings: ${e}`);
            return new Map();
        }
    }

    /**
     * Updates the `expected` value of stored entries after the extension itself
     * changed a system setting, so its own writes are not mistaken for user changes.
     */
    private record_system_write(schema_id: string, key: string, before: string[], after: string[]) {
        for (const entries of this.cleared_system_bindings.values()) {
            for (const entry of entries) {
                if (entry.schema_id === schema_id && entry.key === key) {
                    entry.expected = accelerators_equal(before, entry.expected) ? [...after] : undefined;
                }
            }
        }
    }

    // Restore bindings left cleared by an unclean shutdown (reboot/logout/crash).
    // No-op after a clean disable(), since restore_conflicts() empties the store.
    private restore_orphaned_bindings() {
        const persisted = this.load_persisted_cleared_bindings();
        if (persisted.size === 0) return;

        this.cleared_system_bindings = persisted;
        for (const name of [...persisted.keys()]) this.restore_conflicts(name);
    }

    /** Removes `accelerators` from all system bindings and remembers what was removed under `name`. */
    private resolve_conflicts(name: string, accelerators: string[]) {
        for (const accel of accelerators) {
            const target = normalize_accelerator(accel);
            if (!target) continue;

            for (const schema_id of SYSTEM_KEYBINDING_SCHEMAS) {
                const settings = this.get_system_settings(schema_id);
                if (!settings) continue;

                for (const key of settings.settings_schema.list_keys()) {
                    const schema_key = settings.settings_schema.get_key(key);
                    if (schema_key.get_value_type().dup_string() !== 'as') continue;

                    const current: string[] = settings.get_strv(key);
                    if (current.length === 0) continue;

                    const remaining = current.filter((existing) => normalize_accelerator(existing) !== target);
                    if (remaining.length === current.length) continue;

                    settings.set_strv(key, remaining);
                    this.record_system_write(schema_id, key, current, remaining);

                    const removed = current.filter((existing) => normalize_accelerator(existing) === target);
                    const entries = this.cleared_system_bindings.get(name) ?? [];
                    for (const removed_accel of removed) {
                        entries.push({ schema_id, key, accelerator: removed_accel, expected: [...remaining] });
                    }
                    this.cleared_system_bindings.set(name, entries);
                    this.persist_cleared_bindings();
                }
            }
        }
    }

    /**
     * Puts back the system shortcuts removed for `name`, unless the user changed
     * those settings in the meantime.
     */
    private restore_conflicts(name: string) {
        const entries = this.cleared_system_bindings.get(name);
        if (!entries) return;

        const settings_to_restore = new Map<string, ClearedBinding[]>();
        for (const entry of entries) {
            const id = `${entry.schema_id}\0${entry.key}`;
            const grouped = settings_to_restore.get(id) ?? [];
            grouped.push(entry);
            settings_to_restore.set(id, grouped);
        }

        for (const grouped of settings_to_restore.values()) {
            const [{ schema_id, key }] = grouped;
            const settings = this.get_system_settings(schema_id);
            if (!settings) continue;

            const current: string[] = settings.get_strv(key);
            const restorable = grouped.filter(({ expected }) => accelerators_equal(current, expected));
            if (restorable.length === 0) continue;

            const restored = [...current];
            for (const { accelerator } of restorable) {
                const target = normalize_accelerator(accelerator);
                if (restored.some((value) => normalize_accelerator(value) === target)) continue;
                restored.push(accelerator);
            }
            settings.set_strv(key, restored);
            this.record_system_write(schema_id, key, current, restored);
        }

        this.cleared_system_bindings.delete(name);
        this.persist_cleared_bindings();
    }

    /** Defines the shortcut groups and restores system shortcuts left over from an unclean shutdown. */
    constructor(ext: Ext) {
        this.ext = ext;

        // Recover accelerators left cleared by a previous unclean shutdown.
        this.restore_orphaned_bindings();

        this.global = {
            'tile-enter': () => ext.tiler.enter(ext),

            'toggle-workspace-view': () => ext.workspace_view?.toggle(),
        };

        this.window_focus = {
            'focus-left': () => ext.focus_left(),

            'focus-down': () => ext.focus_down(),

            'focus-up': () => ext.focus_up(),

            'focus-right': () => ext.focus_right(),

            'tile-orientation': () => {
                const win = ext.focus_window();
                if (win && ext.auto_tiler) {
                    ext.auto_tiler.toggle_orientation(ext, win);
                    ext.register_fn(() => win.activate(true));
                }
            },

            'toggle-floating': () => ext.auto_tiler?.toggle_floating(ext),

            'toggle-tiling': () => ext.toggle_tiling(),

            'toggle-stacking-global': () => ext.auto_tiler?.toggle_stacking(ext),

            'tile-move-left-global': () => ext.tiler.move_left(ext, ext.focus_window()?.entity),

            'tile-move-down-global': () => ext.tiler.move_down(ext, ext.focus_window()?.entity),

            'tile-move-up-global': () => ext.tiler.move_up(ext, ext.focus_window()?.entity),

            'tile-move-right-global': () => ext.tiler.move_right(ext, ext.focus_window()?.entity),

            'pop-monitor-left': () => ext.workspaces.move_monitor(Meta.DisplayDirection.LEFT),

            'pop-monitor-right': () => ext.workspaces.move_monitor(Meta.DisplayDirection.RIGHT),

            'pop-monitor-up': () => ext.workspaces.move_monitor(Meta.DisplayDirection.UP),

            'pop-monitor-down': () => ext.workspaces.move_monitor(Meta.DisplayDirection.DOWN),

            'pop-workspace-up': () => ext.workspaces.move_workspace(Meta.DisplayDirection.UP),

            'pop-workspace-down': () => ext.workspaces.move_workspace(Meta.DisplayDirection.DOWN),
        };

        const workspace_numbers: Record<string, () => void> = {};
        for (let n = 1; n <= 9; n++) {
            workspace_numbers[`workspace-switch-${n}`] = () => ext.workspaces.switch_to_workspace_index(n - 1);
            workspace_numbers[`workspace-move-to-${n}`] = () => ext.workspaces.move_to_workspace_index(n - 1);
        }
        this.workspace_numbers = workspace_numbers;
    }

    /** Registers a group of shortcuts, removing conflicting system shortcuts first. */
    enable(keybindings: any) {
        for (const name in keybindings) {
            if (this.active.has(name)) {
                continue;
            }

            const accelerators: string[] = this.ext.settings.ext.get_strv(name);
            this.resolve_conflicts(name, accelerators);

            // The workspace miniatures open in popup mode; their shortcut has to work
            // there too, to close them. Not in overview mode, the menu page's mode,
            // which shows the miniatures itself.
            const modes = name === 'toggle-workspace-view'
                ? Shell.ActionMode.NORMAL | Shell.ActionMode.POPUP
                : Shell.ActionMode.NORMAL;

            wm.addKeybinding(
                name,
                this.ext.settings.ext,
                Meta.KeyBindingFlags.NONE,
                modes,
                keybindings[name],
            );

            this.active.add(name);
        }

        return this;
    }

    /** Unregisters a group of shortcuts and restores the system shortcuts they replaced. */
    disable(keybindings: object) {
        for (const name in keybindings) {
            if (!this.active.has(name)) continue;

            wm.removeKeybinding(name);
            this.restore_conflicts(name);
            this.active.delete(name);
        }

        return this;
    }
}
