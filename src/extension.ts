/**
 * Entry point of the extension.
 *
 * `LatticeExtension` is the class GNOME Shell loads; its `enable()` and
 * `disable()` create and destroy one `Ext` instance plus the panel widgets.
 * `Ext` is the central object: it owns the window storages, the event loop, the
 * settings, the auto-tiler and all feature handlers. Most other modules receive
 * it as their first argument.
 */

import * as Config from './system/config.js';
import * as Forest from './engine/forest.js';
import * as Ecs from './core/ecs.js';
import * as Events from './core/events.js';
import * as Focus from './window/focus.js';
import * as GrabOp from './window/grab_op.js';
import * as Keybindings from './system/keybindings.js';
import * as Lib from './utils/lib.js';
import * as log from './utils/log.js';
import * as PanelSettings from './ui/panel_settings.js';
import * as Rect from './utils/rectangle.js';
import * as Settings from './system/settings.js';
import * as Tiling from './engine/tiling.js';
import * as Window from './window/window.js';
import * as auto_tiler from './engine/auto_tiler.js';
import * as reconstruct from './engine/reconstruct.js';
import * as node from './engine/node.js';
import * as utils from './utils/utils.js';
import * as Executor from './system/executor.js';
import * as movement from './window/movement.js';
import * as stack from './engine/stack.js';
import { WindowButtonsManager } from './system/window_buttons.js';

import * as dbus_service from './system/dbus_service.js';
import * as scheduler from './system/scheduler.js';
import * as SkipTaskbar from './ui/skip_taskbar.js';
import * as WindowAttention from './ui/window_attention.js';
import { Workspaces } from './system/workspaces.js';
import { Gaps } from './system/gaps.js';
import { Drag } from './window/drag.js';
import { DisplayConfig } from './system/display_config.js';
import { Borders } from './window/borders.js';
import { Exceptions } from './system/exceptions.js';
import { Extension } from 'resource:///org/gnome/shell/extensions/extension.js';
import type { Entity } from './core/ecs.js';
import type { ExtEvent } from './core/events.js';
import { Rectangle } from './utils/rectangle.js';
import type { Indicator } from './ui/panel_settings.js';
import type { WorkspaceNumberIndicator } from './ui/panel_settings.js';
import { WorkspaceSwitcherStyle, isGnome50 } from './ui/workspace_switcher_style.js';
import { WorkspaceAnimationManager } from './ui/workspace_animation.js';
import type { AnimationStyle } from './ui/workspace_animation.js';
import { WindowAnimationManager } from './ui/window_animation.js';
import type { WindowAnimationStyle } from './ui/window_animation.js';
import { ThemeConsistencyManager } from './ui/theme_consistency/index.js';
import { PanelTransparencyManager } from './ui/panel_transparency.js';
import { OverviewLayoutManager } from './ui/overview_layout.js';
import { WorkspaceView } from './ui/workspace_view.js';
import { Menu } from './ui/menu.js';
import { applyThemeConsistency, restoreGtkDefaults } from './ui/theme_consistency/apply.js';

const display = (global as any).display;
const wim = (global as any).window_manager;
const wom = (global as any).workspace_manager;

const Movement = movement.Movement;

import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import St from 'gi://St';
import Clutter from 'gi://Clutter';
import Meta from 'gi://Meta';
import GObject from 'gi://GObject';
// Mtk is available since GNOME 45, so every supported version has it
import Mtk from 'gi://Mtk';
const { GlobalEvent, WindowEvent } = Events;

/**
 * Tiling state that survives the screen lock. GNOME disables extensions while
 * the session is locked, so `disable()` saves this and the next `auto_tile_on`
 * restores it. Windows are identified by their stable sequence number, because
 * entities do not survive the restart.
 */
interface LockState {
    floating: number[];
    forceTiled: number[];
    stacks: { ids: number[]; active: number }[];
    prevRects: Map<number, Rectangle>;
    workspaceActive: [number, number][];
    wasAttachedTo: { id: number; anchor: number; side: boolean | null }[];
}

let lock_state: LockState | null = null;
let lock_soft_disabled = false;

export let ext: Ext | null = null;
export let indicator: Indicator | null = null;
export let workspace_number_indicator: WorkspaceNumberIndicator | null = null;
export let quick_settings_indicator: any = null;

const { cursor_rect } = Lib;
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
const {
    layoutManager,
    overview,
    sessionMode,
} = Main;

import { PACKAGE_VERSION } from 'resource:///org/gnome/shell/misc/config.js';
import * as WorkspaceAnimation from 'resource:///org/gnome/shell/ui/workspaceAnimation.js';
import * as Tags from './utils/tags.js';
import { get_current_path } from './utils/paths.js';

const STYLESHEET_PATH = stylesheet_path('stylesheet');
const STYLESHEET = Gio.File.new_for_path(STYLESHEET_PATH);
const GNOME_VERSION = PACKAGE_VERSION;

interface Display {
    area: Rectangle;
    ws: Rectangle;
}

interface Injection {
    object: any;
    method: string;
    func: any;
    descriptor?: PropertyDescriptor; // Set for a replaced getter, see inject_getter()
}

/**
 * The extension's central state and event system.
 *
 * Each tracked window is an entity; the storages below hold its components.
 * Window and settings events are queued through `register` and handled in
 * `run` on the GLib main loop.
 */
export class Ext extends Ecs.System<ExtEvent> {
    keybindings!: Keybindings.Keybindings; // Mechanism for managing keybindings
    settings!: Settings.ExtensionSettings; // Manage interactions with GSettings

    // Widgets

    overlay!: St.Widget; // An overlay which shows a preview of where a window will be moved
    overlay_label!: St.Label; // Text hint ("Stack", "Swap", "Split", ...) shown inside the overlay while dragging
    dbus!: dbus_service.Service; // DBus

    // State

    button: any = null;
    button_gio_icon_auto_on: any = null;
    button_gio_icon_auto_off: any = null;

    conf: Config.Config = new Config.Config();

    conf_watch: null | [any, SignalID] = null;

    column_size: number = 32; // Column sizes in snap-to-grid

    _timeouts: { [key: string]: number | null } = {};

    row_size: number = 32; // Row size in snap-to-grid

    osk_visible: boolean = false;
    private _signals_attached: boolean = false;
    _ext_soft_disabled: boolean = false; // True when the user has soft-disabled the extension from the panel
    private _focused_signal_connected: boolean = false;
    private _schedule_idle_sources: Set<number> = new Set();
    private _settings_signal_ids: Array<[any, number]> = [];
    private _log_level_cleanup: (() => void) | null = null;

    displays: [number, Map<number, Display>] = [0, new Map()]; // The known display configuration, for tracking monitor removals and changes

    dpi: number = St.ThemeContext.get_for_stage(((global as any).stage as any)).scale_factor; // The current scaling factor in GNOME Shell

    gap_inner: number = 0; // The number of pixels between windows

    gap_inner_half: number = 0; // Exactly half of the value of the inner gap

    gap_inner_prev: number = 0; // Previously-set value of the inner gap

    gap_outer: number = 0; // The number of pixels around a display's work area

    gap_outer_prev: number = 0; // Previously-set value of the outer gap

    /**
     * Effective top-side outer gap. When the panel is fully transparent
     * (panel-transparency enabled AND opacity == 0) this equals the
     * panel-top-gap setting; otherwise it equals gap_outer.
     */
    gap_top: number = 0;

    grab_op: GrabOp.GrabOp | null = null; // Information about a current possible grab operation

    ignore_display_update: boolean = false; // A display config update is triggered on a workspace addition

    injections: Array<Injection> = []; // Functions replaced in GNOME

    prev_focused: [null | Entity, null | Entity] = [null, null]; // The window that was focused before the last window

    init: boolean = true; // Initially set to true when the extension is initializing

    moved_by_mouse: boolean = false; // Set when a window is being moved by the mouse
    private signals: Map<GObject.Object, Array<SignalID>> = new Map(); // Record of misc. global objects and their attached signals

    private size_requests: Map<GObject.Object, SignalID> = new Map();

    /** Stores windows that were focused on a workspace */
    workspace_active: Map<number, null | Entity> = new Map();

    // Entity-component associations

    ids: Ecs.Storage<number> = this.register_storage(); // Store for stable sequences of each registered window

    monitors: Ecs.Storage<[number, number]> = this.register_storage(); // Store for keeping track of which monitor + workspace a window is on

    movements: Ecs.Storage<Rect.Rectangle> = this.register_storage(); // Stores movements that have been queued

    names: Ecs.Storage<string> = this.register_storage(); // Store for names associated with windows

    size_changed_signal: SignalID = 0; // Signal ID which handles size-changed signals

    size_signals: Ecs.Storage<SignalID[]> = this.register_storage(); // Store for size-changed signals attached to each window

    snapped: Ecs.Storage<boolean> = this.register_storage(); // Set to true if a window is snapped to the grid

    windows: Ecs.Storage<Window.ShellWindow> = this.register_storage(); // Primary storage for the window entities, containing the actual window

    window_signals: Ecs.Storage<Array<SignalID>> = this.register_storage(); // Signals which have been registered for each window

    // Systems

    auto_tiler: auto_tiler.AutoTiler | null = null; // Manages automatic tiling behaviors in the shell

    workspace_switcher_style_handler: WorkspaceSwitcherStyle | null = null; // Optional workspace-switcher re-style (GNOME 50+ only)
    workspace_animation_handler: WorkspaceAnimationManager | null = null; // Optional static-wallpaper + window-swing animation
    window_animation_handler: WindowAnimationManager = new WindowAnimationManager();

    focus_selector: Focus.FocusSelector = new Focus.FocusSelector(); // Performs focus selections

    tiler: Tiling.Tiler = new Tiling.Tiler(this); // Calculates window placements when tiling and focus-switching

    theme_consistency_handler: ThemeConsistencyManager | null = null; // Manages theme consistency (session injection)

    panel_transparency_handler: PanelTransparencyManager | null = null; // Manages panel transparency CSS injection

    overview_layout_manager: OverviewLayoutManager | null = null; // Manages overview window positioning to match tiling

    workspace_view: WorkspaceView | null = null; // Lattice's own workspace miniatures

    menu: Menu | null = null; // Lattice's menu page, replacing GNOME's overview

    window_buttons_manager: WindowButtonsManager | null = null; // Manages window management buttons (min/max/close)

    _indicator_updating: boolean = false;

    private _original_focus_change_on_pointer_rest: boolean | null = null;
    /** The user's Mutter auto-maximize value while auto-tiling has it switched off. */
    private _original_auto_maximize: boolean | null = null;
    private _startup_complete_id: number = 0;
    private _osk_paused_entity: Entity | null = null;
    /** True while a bulk re-tile rebuild is in progress; suppresses move animation. */
    _batch_moving: boolean = false;
    executor: Executor.GLibExecutor<ExtEvent>;

    workspaces: Workspaces = new Workspaces(this);

    gaps: Gaps = new Gaps(this);

    drag: Drag = new Drag(this);

    display_config: DisplayConfig = new DisplayConfig(this);

    borders: Borders = new Borders(this);

    exceptions: Exceptions = new Exceptions(this);

    constructor() {
        const executor = new Executor.GLibExecutor<ExtEvent>();
        super(executor);
        this.executor = executor;
    }

    register(event: ExtEvent): void {
        super.register(event);
    }

    _first_startup: boolean = true;

    /**
     * One-time initialisation after construction: settings, keybindings, overlay,
     * D-Bus handlers and the settings change listeners. Window signals are
     * connected later by `signals_attach`.
     */
    setup() {
        this._first_startup = true;
        // settings must exist before keybindings (reads cleared-system-bindings)
        this.settings = new Settings.ExtensionSettings();
        this.keybindings = new Keybindings.Keybindings(this);
        this.workspaces.load_disabled_workspaces();

        // Prevent GNOME Shell Wayland crashes inside focus_on_pointer_rest_callback
        this._original_focus_change_on_pointer_rest = null;
        if (utils.is_wayland() && this.settings.mutter) {
            try {
                const keys = this.settings.mutter.list_keys();
                if (keys.includes('focus-change-on-pointer-rest')) {
                    const original = this.settings.focus_change_on_pointer_rest();
                    if (original) {
                        this._original_focus_change_on_pointer_rest = true;
                        this.settings.set_focus_change_on_pointer_rest(false);
                        log.info('Auto-disabled Mutter focus-change-on-pointer-rest to prevent Wayland compositor crashes');
                    }
                }
            } catch (e) {
                log.error(`Failed to handle focus-change-on-pointer-rest: ${e}`);
            }
        }
        this._log_level_cleanup = log.init_log_level(this.settings.ext);
        this.overlay = new St.BoxLayout({
            style_class: "lattice-overlay",
            visible: false,
            reactive: false,
        });
        this.overlay_label = new St.Label({
            style_class: "lattice-overlay-label",
            text: "",
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            x_expand: true,
            y_expand: true,
        });
        this.overlay.add_child(this.overlay_label);
        this.dbus = new dbus_service.Service();

        this.displays[0] = display.get_primary_monitor();

        this.load_settings();
        load_theme();

        this.conf.reload().catch((e: any) => log.error(e));

        if (this.settings.int) {
            const id1 = this.settings.int.connect("changed::gtk-theme", () => {
                this.register(Events.global(GlobalEvent.GtkThemeChanged));
            });
            this._settings_signal_ids.push([this.settings.int, id1]);

            const id2 = this.settings.int.connect("changed::accent-color", () => {
                this.register(Events.global(GlobalEvent.GtkThemeChanged));
            });
            this._settings_signal_ids.push([this.settings.int, id2]);
        }

        if (this.settings.shell) {
            const id3 = this.settings.shell.connect("changed::name", () => {
                this.register(Events.global(GlobalEvent.GtkShellChanged));
            });
            this._settings_signal_ids.push([this.settings.shell, id3]);
        }

        // Workspace switcher style — react to toggle and accent-color changes
        const id_ws_style = this.settings.ext.connect('changed::workspace-switcher-style', () => {
            this.toggle_workspace_switcher_style(this.settings.workspace_switcher_style());
        });
        this._settings_signal_ids.push([this.settings.ext, id_ws_style]);

        const id_ws_accent = this.settings.ext.connect('changed::hint-color-rgba', () => {
            this.workspace_switcher_style_handler?.updateAccentColor(this.settings.hint_color_rgba());
        });
        this._settings_signal_ids.push([this.settings.ext, id_ws_accent]);

        const id_ws_sidebar = this.settings.ext.connect('changed::workspace-sidebar', () => {
            this.workspace_view?.set_sidebar(this.settings.workspace_sidebar());
        });
        this._settings_signal_ids.push([this.settings.ext, id_ws_sidebar]);

        const id_theme_style = this.settings.ext.connect('changed::theme-consistency-style', () => {
            this.toggle_theme_consistency(this.settings.theme_consistency_style());
        });
        this._settings_signal_ids.push([this.settings.ext, id_theme_style]);

        // Panel transparency settings signals
        const id_panel_trans = this.settings.ext.connect('changed::panel-transparency', () => {
            this.toggle_panel_transparency(this.settings.panel_transparency());
            // Recompute top gap when transparency is toggled on/off
            this.gaps.on_gap_top();
        });
        this._settings_signal_ids.push([this.settings.ext, id_panel_trans]);

        const id_panel_opacity = this.settings.ext.connect('changed::panel-transparency-opacity', () => {
            this.panel_transparency_handler?.updateOpacity(
                this.settings.panel_transparency_opacity()
            );
            // Recompute top gap — opacity=0 enables the smart top gap
            this.gaps.on_gap_top();
        });
        this._settings_signal_ids.push([this.settings.ext, id_panel_opacity]);

        const id_panel_top_gap = this.settings.ext.connect('changed::panel-top-gap', () => {
            this.gaps.on_gap_top();
        });
        this._settings_signal_ids.push([this.settings.ext, id_panel_top_gap]);

        const id_ws_num = this.settings.ext.connect('changed::workspace-number-indicator', () => {
            _toggle_workspace_number_indicator(this.settings.workspace_number_indicator());
        });
        this._settings_signal_ids.push([this.settings.ext, id_ws_num]);

        const id_ws_num_overview_btn = this.settings.ext.connect('changed::show-overview-button-in-indicator', () => {
            workspace_number_indicator?.setOverviewButtonVisible(
                this.settings.show_overview_button_in_indicator()
            );
        });
        this._settings_signal_ids.push([this.settings.ext, id_ws_num_overview_btn]);

        const id_ws_pos = this.settings.ext.connect('changed::workspace-indicator-position', () => {
            if (this.settings.workspace_number_indicator()) {
                _toggle_workspace_number_indicator(false);
                _toggle_workspace_number_indicator(true);
            }
        });
        this._settings_signal_ids.push([this.settings.ext, id_ws_pos]);

        const id_ws_shortcuts = this.settings.ext.connect('changed::workspace-number-shortcuts', () => {
            if (this._ext_soft_disabled) return;
            if (this.settings.workspace_number_shortcuts()) {
                this.keybindings.enable(this.keybindings.workspace_numbers);
            } else {
                this.keybindings.disable(this.keybindings.workspace_numbers);
            }
        });
        this._settings_signal_ids.push([this.settings.ext, id_ws_shortcuts]);

        const id_hide_panel = this.settings.ext.connect('changed::hide-panel-icon', () => {
            if (indicator) {
                indicator.button.visible = !this.settings.hide_panel_icon();
            }
        });
        this._settings_signal_ids.push([this.settings.ext, id_hide_panel]);

        const id_qs_toggle = this.settings.ext.connect('changed::quick-settings-toggle', () => {
            _toggle_quick_settings_indicator(this.settings.quick_settings_toggle());
        });
        this._settings_signal_ids.push([this.settings.ext, id_qs_toggle]);

        // Workspace animation style — static wallpaper + window swing
        const id_ws_anim = this.settings.ext.connect('changed::workspace-animation-style', () => {
            this.toggle_workspace_animation(this.settings.workspace_animation_style() as AnimationStyle);
        });
        this._settings_signal_ids.push([this.settings.ext, id_ws_anim]);

        const id_win_anim = this.settings.ext.connect('changed::window-animation-style', () => {
            this.toggle_window_animation(this.settings.window_animation_style() as WindowAnimationStyle);
        });
        this._settings_signal_ids.push([this.settings.ext, id_win_anim]);

        const id_win_anim_dur = this.settings.ext.connect('changed::window-animation-duration', () => {
            this.window_animation_handler.setDuration(this.settings.window_animation_duration());
        });
        this._settings_signal_ids.push([this.settings.ext, id_win_anim_dur]);

        // Initial application
        this.toggle_workspace_switcher_style(this.settings.workspace_switcher_style(), false);
        this.toggle_workspace_animation(this.settings.workspace_animation_style() as AnimationStyle, false);
        this.window_animation_handler = new WindowAnimationManager(
            this.settings.window_animation_style() as WindowAnimationStyle,
            this.settings.window_animation_duration(),
        );
        this.window_animation_handler.enable();
        this.toggle_theme_consistency(this.settings.theme_consistency_style(), false);
        this.toggle_panel_transparency(this.settings.panel_transparency(), false);

        this.overview_layout_manager = new OverviewLayoutManager(this);
        this.overview_layout_manager.enable();

        this.workspace_view = new WorkspaceView(this);
        this.workspace_view.enable();

        this.menu = new Menu(this);
        this.menu.enable();

        this.window_buttons_manager = new WindowButtonsManager(this.settings);
        this.window_buttons_manager.enable();

        // Lattice's menu replaces GNOME's overview, but the login animation opens the
        // overview directly, not through the redirected show(); hide it.
        if (Main.overview.visible) Main.overview.hide();

        if ((Main.layoutManager as any)._startingUp) {
            // Intercept any show attempts during the rest of the startup process
            const showingId = Main.overview.connect('showing', () => {
                if ((Main.layoutManager as any)._startingUp) {
                    Main.overview.hide();
                }
            });

            this._startup_complete_id = Main.layoutManager.connect('startup-complete', () => {
                // Final hide check in case it managed to show up
                if (Main.overview.visible) Main.overview.hide();

                // Cleanup the showing interceptor
                Main.overview.disconnect(showingId);
                Main.layoutManager.disconnect(this._startup_complete_id);
                this._startup_complete_id = 0;
            });
        }

        this.dbus.FocusUp = () => this.focus_up();
        this.dbus.FocusDown = () => this.focus_down();
        this.dbus.FocusLeft = () => this.focus_left();
        this.dbus.FocusRight = () => this.focus_right();
        this.dbus.WindowFocus = (window: [number, number]) => {
            const target_window = this.windows.get(window);
            if (target_window) {
                target_window.activate();
                this.on_focused(target_window);
            }
        };

        this.dbus.WindowHighlight = (window: [number, number]) => {
            const target_window = this.windows.get(window);
            if (target_window) {
                this.on_focused(target_window);
            }
        };

        this.dbus.WindowList = (): Array<[[number, number], string, string, string]> => {
            const wins: Array<[[number, number], string, string, string]> = [];

            for (const window of this.tab_list(Meta.TabList.NORMAL, null)) {
                const string = window.window_app.get_id();
                wins.push([window.entity, window.title(), window.name(this), string ? string : '']);
            }

            return wins;
        };

        this.dbus.WindowQuit = (win: [number, number]) => {
            const target = this.windows.get(win);
            // D-Bus input: caller may reference a window that already closed
            if (target) target.meta.delete(Clutter.get_current_event_time());
        };
    }

    /** Disconnects all signals for an entity and destroys its ShellWindow; shared by destroy() and ext_soft_disable(). */
    private teardown_window(entity: Entity) {
        const win = this.windows.get(entity);
        if (!win) return;

        const win_sigs = this.window_signals.get(entity);
        if (win_sigs) {
            for (const sig of win_sigs) {
                if (sig) win.meta.disconnect(sig);
            }
        }

        const size_sigs = this.size_signals.get(entity);
        if (size_sigs) {
            for (const sig of size_sigs) {
                if (sig) win.meta.disconnect(sig);
            }
        }

        win.destroy();
    }

    /**
     * Undoes everything `setup`, `enable` and the running extension created:
     * timeouts, signals, injections, keybindings, the auto-tiler, feature handlers
     * and all tracked windows.
     */
    destroy() {
        this.drag.unset_grab_op();
        this.executor.stop();

        if (this._original_focus_change_on_pointer_rest !== null && this.settings.mutter) {
            try {
                this.settings.set_focus_change_on_pointer_rest(this._original_focus_change_on_pointer_rest);
                log.info('Restored Mutter focus-change-on-pointer-rest setting');
            } catch (e) {
                log.error(`Failed to restore focus-change-on-pointer-rest: ${e}`);
            }
            this._original_focus_change_on_pointer_rest = null;
        }

        this.restore_auto_maximize();

        for (const key of Object.keys(this._timeouts)) {
            const id = this._timeouts[key];
            if (id !== null) {
                utils.source_remove(id);
                this._timeouts[key] = null;
            }
        }

        this.dbus.destroy();
        this.injections_remove();
        this.signals_remove();
        this.exit_modes();
        this.borders.hide_all_borders();
        this.keybindings.disable(this.keybindings.global).disable(this.keybindings.window_focus).disable(this.keybindings.workspace_numbers);

        for (const [obj, id] of this._settings_signal_ids) {
            obj.disconnect(id);
        }
        this._settings_signal_ids = [];

        if (this._log_level_cleanup) {
            this._log_level_cleanup();
            this._log_level_cleanup = null;
        }

        if (this.auto_tiler) {
            this.auto_tiler.destroy(this);
            this.auto_tiler = null;
        }

        if (this.workspace_switcher_style_handler) {
            this.workspace_switcher_style_handler.disable();
            this.workspace_switcher_style_handler = null;
        }

        if (this.workspace_animation_handler) {
            this.workspace_animation_handler.disable();
            this.workspace_animation_handler = null;
        }

        this.window_animation_handler.disable();

        if (this.theme_consistency_handler) {
            this.theme_consistency_handler.disable();
            this.theme_consistency_handler = null;
        }

        if (this.panel_transparency_handler) {
            this.panel_transparency_handler.disable();
            this.panel_transparency_handler = null;
        }

        if (this.overview_layout_manager) {
            this.overview_layout_manager.disable();
            this.overview_layout_manager = null;
        }
        if (this.workspace_view) {
            this.workspace_view.disable();
            this.workspace_view = null;
        }
        if (this.menu) {
            this.menu.disable();
            this.menu = null;
        }

        if (this.window_buttons_manager) {
            this.window_buttons_manager.disable();
            this.window_buttons_manager = null;
        }

        const entities = Array.from(this.windows.iter()).map(([e]) => e);
        for (const entity of entities) {
            this.teardown_window(entity);
        }

        // Clean up all generic timeouts tracked in the property map
        for (const id of Object.values(this._timeouts)) {
            utils.source_remove(id);
        }
        this._timeouts = {};

        // Clean up schedule_idle timeout sources
        for (const src of this._schedule_idle_sources) {
            utils.source_remove(src);
        }
        this._schedule_idle_sources.clear();

        // Clean up pending size request timers
        for (const [, src] of this.size_requests) {
            utils.source_remove(src);
        }
        this.size_requests.clear();

        if (this._startup_complete_id) {
            Main.layoutManager.disconnect(this._startup_complete_id);
            this._startup_complete_id = 0;
        }
    }

    // System interface

    /** Registers a generic callback to be executed in the event loop. */
    register_fn(callback: () => void, name?: string) {
        this.register({ tag: 1, callback, name });
    }

    /** Executes an event on the system */
    run(event: ExtEvent) {
        switch (event.tag) {
            /** Callback Event */
            case 1:
                event.callback();
                break;

            /** Window Event */
            case 2:
                const win = event.window;

                /** Validate that the window's actor still exists. */
                if (!win.actor_exists()) return;

                if (event.kind.tag === 1) {
                    const { window } = event;

                    const movement = this.movements.remove(window.entity);
                    if (!movement) return;

                    if (this.should_pause_tiling_for_window(window)) {
                        return;
                    }

                    const actor = window.meta.get_compositor_private();
                    if (!actor) {
                        this.auto_tiler?.detach_window(this, window.entity);
                        return;
                    }

                    const { x, y, width, height } = movement;

                    this.window_animation_handler.applyMove(actor as any, x, y, width, height, () => {
                        // On X11 with Mutter 48, move_resize_frame alone can resize without moving (GNOME Terminal, #126).
                        if (parseInt(GNOME_VERSION, 10) === 48 && !utils.is_wayland()) {
                            window.meta.move_frame(true, x, y);
                        }
                        window.meta.move_resize_frame(true, x, y, width, height);
                    }, this._batch_moving);

                    let dest_monitor = display.get_monitor_index_for_rect(new Mtk.Rectangle({ x, y, width, height }));
                    if (dest_monitor < 0) dest_monitor = win.meta.get_monitor();
                    this.monitors.insert(window.entity, [dest_monitor, win.workspace_id()]);

                    if (win.activate_after_move) {
                        win.activate_after_move = false;
                        win.activate();
                    }

                    return;
                }

                switch (event.kind.event) {
                    case WindowEvent.Maximize:
                        this.drag.unset_grab_op();
                        this.on_maximize(win);
                        break;

                    case WindowEvent.Minimize:
                        this.drag.unset_grab_op();
                        this.on_minimize(win);
                        break;

                    case WindowEvent.Size:
                        if (this.tiler.window !== null && Ecs.entity_eq(win.entity, this.tiler.window)) {
                            const rect = win.rect();
                            const landed = this.tiler.requested.findIndex(r => r.x === rect.x && r.y === rect.y);

                            if (landed < 0) this.tiler.exit(this);
                            else this.tiler.requested.splice(0, landed);
                        }

                        if (
                            this.auto_tiler &&
                            !this.should_pause_tiling_for_window(win) &&
                            !win.is_maximized() &&
                            !win.meta.is_fullscreen()
                        ) {
                            this.auto_tiler.reflow(this, win.entity);
                        }
                        break;

                    case WindowEvent.Workspace:
                        this.workspaces.on_workspace_changed(win);
                        break;

                    case WindowEvent.Fullscreen:
                        if (this.auto_tiler) {
                            const attachment = this.auto_tiler.attached.get(win.entity);
                            if (attachment) {
                                if (!win.meta.is_fullscreen()) {
                                    const fork = this.auto_tiler.forest.forks.get(win.entity);
                                    if (fork) {
                                        this.auto_tiler.reflow(this, win.entity);
                                    }
                                    if (win.stack !== null) {
                                        this.auto_tiler.forest.stacks.get(win.stack)?.set_visible(true);
                                    }
                                } else {
                                    // window IS now fullscreen — hide its stack tabs
                                    if (win.stack !== null) {
                                        this.auto_tiler.forest.stacks.get(win.stack)?.set_visible(false);
                                    }
                                }
                            }
                        }

                        break;
                }

                break;

            /** Window Create Event */
            case 3:
                const actor = event.window.get_compositor_private() as Clutter.Actor;
                if (!actor) return;

                this.on_window_create(event.window, actor);
                break;

            /** Stateless global events */
            case 4:
                switch (event.event) {
                    case GlobalEvent.GtkShellChanged:
                        this.on_gtk_shell_changed();
                        break;

                    case GlobalEvent.GtkThemeChanged:
                        this.on_gtk_theme_change();
                        break;

                    case GlobalEvent.MonitorsChanged:
                        this.display_config.update_display_configuration(false);
                        break;

                    case GlobalEvent.OverviewShown:
                        this.on_overview_shown();
                        break;

                    case GlobalEvent.OverviewHidden:
                        this.on_overview_hidden();
                        break;
                }

                break;
        }
    }

    // Extension methods

    activate_window(window: Window.ShellWindow | null) {
        if (window) {
            window.activate();
        }
    }

    active_monitor(): number {
        return Lib.active_monitor_index();
    }

    active_window_list(): Array<Window.ShellWindow> {
        const workspace = wom.get_active_workspace();
        return this.tab_list(Meta.TabList.NORMAL_ALL, workspace);
    }

    active_workspace(): number {
        return wom.get_active_workspace_index();
    }

    /// Connects a callback signal to a GObject, and records the signal.
    connect(object: GObject.Object, property: string, callback: (...args: any) => boolean | void): SignalID {
        const signal = object.connect(property, callback);
        const entry = this.signals.get(object);
        if (entry) {
            entry.push(signal);
        } else {
            this.signals.set(object, [signal]);
        }

        return signal;
    }

    /**
     * Connects a signal on a window and records it for cleanup. The callback is
     * skipped once the window's actor is gone.
     */
    connect_meta(win: Window.ShellWindow, signal: string, callback: (...args: any[]) => void): number {
        const id = win.meta.connect(signal, () => {
            if (win.actor_exists()) callback();
        });

        this.window_signals.get_or(win.entity, () => []).push(id);

        return id;
    }

    /**
     * Like `connect_meta`, but ignored while the window carries `Tags.Blocked`, so
     * the extension's own resizes do not trigger a reflow.
     */
    connect_size_signal(win: Window.ShellWindow, signal: string, func: () => void): number {
        return this.connect_meta(win, signal, () => {
            if (!this.contains_tag(win.entity, Tags.Blocked)) func();
        });
    }

    /**
     * Connects the signals of a tileable window. Size and position changes are
     * throttled to one reflow per 500 ms per window.
     */
    connect_window(win: Window.ShellWindow) {
        const size_event = () => {
            if (Window.clutter_focus_is_shell_panel()) return;

            if (this.size_requests.has(win.meta)) return;

            log.debug(`size_event: scheduling throttled reflow for ${win.meta.get_wm_class()}`);

            const new_s = GLib.timeout_add(GLib.PRIORITY_LOW, 500, () => {
                this.register(Events.window_event(win, WindowEvent.Size));
                this.size_requests.delete(win.meta);
                return false;
            });

            this.size_requests.set(win.meta, new_s);
        };

        this.connect_meta(win, 'workspace-changed', () => {
            this.register(Events.window_event(win, WindowEvent.Workspace));
        });

        this.size_signals.insert(win.entity, [
            this.connect_size_signal(win, 'size-changed', size_event),

            this.connect_size_signal(win, 'position-changed', size_event),

            this.connect_size_signal(win, 'notify::minimized', () => {
                this.register(Events.window_event(win, WindowEvent.Minimize));
            }),
        ]);
    }

    /** Cancels a throttled reflow that has been scheduled but not yet fired for this window. */
    cancel_size_request(win: Window.ShellWindow) {
        const pending = this.size_requests.get(win.meta);
        if (pending !== undefined) {
            utils.source_remove(pending);
            this.size_requests.delete(win.meta);
        }
    }

    exit_modes() {
        this.tiler.exit(this);
        this.drag.hide_drag_hint();
    }

    focus_left() {
        this.stack_select(
            (id, stack) => (id === 0 ? null : stack.tabs[id - 1].entity),
            () => this.activate_window(this.focus_selector.left(this, null)),
        );
    }

    focus_right() {
        this.stack_select(
            (id, stack) => (stack.tabs.length > id + 1 ? stack.tabs[id + 1].entity : null),
            () => this.activate_window(this.focus_selector.right(this, null)),
        );
    }

    focus_down() {
        this.activate_window(this.focus_selector.down(this, null));
    }

    focus_up() {
        this.activate_window(this.focus_selector.up(this, null));
    }

    focus_window(): Window.ShellWindow | null {
        return this.get_window(display.get_focus_window());
    }

    /**
     * Pauses tiling for the focused window while the on-screen keyboard is shown,
     * and reflows it once the keyboard is hidden again.
     */
    set_osk_visible(visible: boolean): void {
        if (this.osk_visible === visible) return;

        this.osk_visible = visible;

        if (visible) {
            this._osk_paused_entity = this.focus_window()?.entity ?? null;
            return;
        }

        const entity = this._osk_paused_entity ?? this.focus_window()?.entity ?? null;
        this._osk_paused_entity = null;

        if (entity && this.auto_tiler?.attached.contains(entity)) {
            this.auto_tiler.reflow(this, entity);
        }
    }

    /** True for the focused tiled window while the on-screen keyboard is visible. */
    should_pause_tiling_for_window(win: Window.ShellWindow): boolean {
        if (!this.osk_visible) return false;

        const focused = this.focus_window();
        return (
            focused !== null &&
            Ecs.entity_eq(focused.entity, win.entity) &&
            (this.auto_tiler?.attached.contains(win.entity) ?? false)
        );
    }

    /**
     * Moves focus inside the focused window's stack using `select`. If there is no
     * stack or no tab in that direction, calls `focus_shift` instead.
     */
    stack_select(select: (id: number, stack: stack.Stack) => Entity | null, focus_shift: () => void) {
        const switched = this.stack_switch((stack: any) => {
            if (!stack) return false;

            const stack_con = this.auto_tiler?.forest.stacks.get(stack.idx);
            if (stack_con) {
                const id = stack_con.active_id;
                if (id !== -1) {
                    const next = select(id, stack_con);
                    if (next) {
                        stack_con.activate(next);
                        const window = this.windows.get(next);
                        if (window) {
                            window.activate();
                            return true;
                        }
                    }
                }
            }

            return false;
        });

        if (!switched) {
            focus_shift();
        }
    }

    /** Calls `apply` on the stack that holds the focused window, if there is one. */
    stack_switch(apply: (stack: node.NodeStack) => boolean) {
        const window = this.focus_window();
        if (window) {
            if (this.auto_tiler) {
                const node = this.auto_tiler.find_stack(window.entity);
                return node ? apply(node[1].inner as node.NodeStack) : false;
            }
        }
    }

    /// Fetches the window component from the entity associated with the metacity window metadata.
    get_window(meta: Meta.Window | null): Window.ShellWindow | null {
        const entity = this.window_entity(meta);
        return entity ? this.windows.get(entity) : null;
    }

    /**
     * Replaces a GNOME Shell method and records the original so
     * `injections_remove` can restore it.
     */
    inject(object: any, method: string, func: any) {
        const prev = object[method];
        this.injections.push({ object, method, func: prev });
        object[method] = func;
    }

    /** Like inject(), for a getter: assigning to a property that only has a getter throws. */
    inject_getter(object: any, name: string, get: () => any) {
        const descriptor = Object.getOwnPropertyDescriptor(object, name)!;
        this.injections.push({ object, method: name, func: null, descriptor });
        Object.defineProperty(object, name, { ...descriptor, get });
    }

    injections_add() {
        // Shell inserts a workspace by moving every later window one by one; renumber
        // the trees so those moves are not treated as individual window moves.
        const insert_workspace = (Main.wm as any).insertWorkspace;
        this.inject(Main.wm, 'insertWorkspace', (pos: number) => {
            const n = wom.get_n_workspaces();
            insert_workspace.call(Main.wm, pos);
            if (wom.get_n_workspaces() > n) {
                this.workspaces.on_workspace_modify(
                    (current) => current >= pos,
                    (current) => current + 1,
                );
            }
        });

        // Lattice's menu replaces GNOME's overview. Every way into the overview (Super,
        // hot corner, Activities, its shortcuts, the app grid) goes through show() or
        // toggle(); while it is replaced, GNOME's overview itself never opens.
        this.inject(Main.overview, 'show', () => this.menu?.open());
        this.inject(Main.overview, 'toggle', () => this.menu?.toggle());

        // Workspaces side by side while switching, without the grey gap GNOME puts
        // between them: the distance between two workspaces is the monitor's size.
        this.inject_getter((WorkspaceAnimation as any).MonitorGroup.prototype, 'baseDistance', function (this: any) {
            return wom.layout_rows === -1 ? this._monitor.height : this._monitor.width;
        });
    }

    injections_remove() {
        for (const { object, method, func, descriptor } of this.injections.splice(0)) {
            if (descriptor) Object.defineProperty(object, method, descriptor);
            else object[method] = func;
        }
    }

    load_settings() {
        this.gaps.set_gap_inner(this.settings.gap_inner());
        this.gaps.set_gap_outer(this.settings.gap_outer());
        this.gap_inner_prev = this.gap_inner;
        this.gap_outer_prev = this.gap_outer;

        this.column_size = this.settings.column_size() * this.dpi;
        this.row_size = this.settings.row_size() * this.dpi;

        // Recompute the effective top gap after loading all gap settings
        this.gaps.compute_gap_top();
    }

    monitor_work_area(monitor: number): Rectangle {
        const meta = wom.get_active_workspace().get_work_area_for_monitor(monitor);

        return Rect.Rectangle.from_meta(meta as any);
    }

    monitor_area(monitor: number): Rectangle | null {
        const mm = (global as any).backend.get_monitor_manager();
        const lm = mm ? mm.get_logical_monitors().find((m: any) => m.get_number() === monitor) : null;
        const rect = lm ? { x: lm.x, y: lm.y, width: lm.width, height: lm.height } : null;
        return rect ? Rect.Rectangle.from_meta(rect as any) : null;
    }

    /**
     * Cleans up after a window was closed: leaves management mode, forgets it as
     * previously focused, disconnects its signals and detaches it from the tree.
     */
    on_destroy(win: Entity) {
        // Exit tiling adjustment mode on window destroy.
        if (this.tiler.window !== null && win == this.tiler.window) this.tiler.exit(this);

        const [prev_a, prev_b] = this.prev_focused;

        if (prev_a && Ecs.entity_eq(win, prev_a)) {
            this.prev_focused[0] = null;
        } else if (prev_b && Ecs.entity_eq(win, prev_b)) {
            this.prev_focused[1] = this.prev_focused[0];
            this.prev_focused[0] = null;
        }

        const window = this.windows.get(win);
        if (!window) return;

        const old_size_request = this.size_requests.get(window.meta);
        if (old_size_request) {
            utils.source_remove(old_size_request);
            this.size_requests.delete(window.meta);
        }

        const stack = window.stack;

        this.window_signals.take_with(win, (signals) => {
            for (const signal of signals) {
                if (window.meta && signal) {
                    try {
                        window.meta.disconnect(signal);
                    } catch (e) {
                        log.warn(`Failed to disconnect window signal in untrack: ${e}`);
                    }
                }
            }
        });

        window.destroy();

        if (this.auto_tiler) {
            const entity = this.auto_tiler.attached.get(win);
            if (entity) {
                const fork = this.auto_tiler.forest.forks.get(entity);
                if (fork?.right?.is_window(win)) {
                    const entity = fork.right.inner.kind === 3 ? fork.right.inner.entities[0] : fork.right.inner.entity;

                    this.windows.with(entity, (sibling) => sibling.activate());
                }
            }
        }

        if (this.auto_tiler) this.auto_tiler.detach_window(this, win);

        // If the destroyed window was in a stack, ensure the next focused window comes from that same stack.
        if (this.auto_tiler && stack !== null) {
            const stack_object = this.auto_tiler.forest.stacks.get(stack);
            const prev = this.prev_focused[1];
            if (stack_object && prev) {
                const prev_window = this.windows.get(prev);
                if (prev_window) {
                    if (prev_window.stack !== stack) {
                        stack_object.auto_activate();
                        this.prev_focused = [null, stack_object.active];
                        this.windows.get(stack_object.active)?.activate();
                    }
                }
            }
        }

        this.movements.remove(win);
        this.windows.remove(win);
        this.delete_entity(win);

        this.workspaces.leave_if_empty(window.meta.get_window_type());
    }

    /** Triggered when a window has been focused */
    on_focused(win: Window.ShellWindow) {
        if (this.tiler.window !== null && !Ecs.entity_eq(win.entity, this.tiler.window)) this.tiler.exit(this);

        this.workspace_active.set(this.active_workspace(), win.entity);
        scheduler.setForeground(win.meta);

        this.size_signals_unblock(win);

        if (this.exceptions.exception_selecting) {
            this.exceptions.exception_add(win);
        }

        // Track history of focused windows, but do not permit duplicates.
        if (this.prev_focused[1] !== win.entity) {
            this.prev_focused[0] = this.prev_focused[1];
            this.prev_focused[1] = win.entity;
        }

        // Update the active tab in the stack.
        if (this.auto_tiler !== null && win.stack !== null) {
            this.auto_tiler.forest.stacks.get(win.stack)?.activate(win.entity);
        }

        this.unmaximize_workspace(win);

        this.borders.show_border_on_focused();

        if (this.auto_tiler && win.is_tilable(this) && this.prev_focused[0] !== null) {
            const prev = this.windows.get(this.prev_focused[0]);
            const is_attached = this.auto_tiler.attached.contains(this.prev_focused[0]);

            if (
                prev &&
                prev !== win &&
                is_attached &&
                prev.actor_exists() &&
                prev.name(this) !== win.name(this) &&
                prev.workspace_id() === win.workspace_id()
            ) {
                if (prev.rect().contains(win.rect())) {
                    if (prev.is_maximized()) {
                        Lib.unmaximize(prev.meta);
                    }
                } else if (prev.stack) {
                    Lib.unmaximize(prev.meta);
                    this.auto_tiler.forest.stacks.get(prev.stack)?.restack();
                }
            }
        }

        if (this.conf.log_on_focus) {
            win.cmdline().then((cmd: any) => {
                let msg =
                    `focused Window(${win.entity}) {\n` +
                    `  class: "${win.meta.get_wm_class()}",\n` +
                    `  cmdline: ${cmd},\n` +
                    `  monitor: ${win.meta.get_monitor()},\n` +
                    `  name: ${win.name(this)},\n` +
                    `  rect: ${win.rect().fmt()},\n` +
                    `  workspace: ${win.workspace_id()},\n` +
                    `  xid: ${win.xid()},\n` +
                    `  stack: ${win.stack},\n`;

                if (this.auto_tiler) {
                    msg += `  fork: (${this.auto_tiler.attached.get(win.entity)}),\n`;
                }

                log.debug(msg + '}');
            });
        }
    }

    /**
     * Called by the forest when a window joins a fork. Remembers the window's
     * floating size the first time, so it can return there when detached.
     */
    on_tile_attach(entity: Entity, window: Entity) {
        if (this.auto_tiler) {
            if (!this.auto_tiler.attached.contains(window)) {
                this.windows.with(window, (w) => {
                    if (w.prev_rect === null) {
                        w.prev_rect = Rectangle.from_meta(w.meta.get_frame_rect());
                    }
                });
            }

            this.auto_tiler.attached.insert(window, entity);
        }
    }

    /**
     * Called by the forest when a window leaves the tree. Moves it back to the
     * size it had before it was tiled.
     */
    on_tile_detach(win: Entity) {
        this.windows.with(win, (window) => {
            if (window.prev_rect && !window.ignore_detach) {
                this.register(Events.window_move(this, window, window.prev_rect));
                window.prev_rect = null;
            }
        });
    }

    /** True if any window on the active monitor and workspace is maximized. */
    maximized_on_active_display(): boolean {
        const aws = this.workspace_id();
        for (const window of this.windows.values()) {
            if (!window.actor_exists()) continue;

            const wws = this.workspace_id(window);
            if (aws[0] === wws[0] && aws[1] === wws[1]) {
                if (window.is_maximized()) return true;
            }
        }

        return false;
    }

    /** Unmaximize any maximized windows on the same workspace. */
    unmaximize_workspace(win: Window.ShellWindow) {
        if (this.auto_tiler) {
            let mon;
            let work;

            if (!win.is_tilable(this)) {
                return;
            }

            mon = win.meta.get_monitor();
            work = win.meta.get_workspace().index();

            for (const [, compare] of this.windows.iter()) {
                const is_same_space =
                    compare.meta.get_monitor() === mon && compare.meta.get_workspace().index() === work;

                if (
                    is_same_space &&
                    !this.contains_tag(compare.entity, Tags.Floating) &&
                    compare.is_maximized() &&
                    win.entity[0] !== compare.entity[0]
                ) {
                    Lib.unmaximize(compare.meta);
                }
            }
        }
    }

    /**
     * The most recently focused window other than `active`. The auto-tiler uses it
     * to decide where a new window is attached.
     */
    previously_focused(active: Window.ShellWindow): null | Ecs.Entity {
        for (const id of [1, 0]) {
            const prev = this.prev_focused[id];
            if (prev && !Ecs.entity_eq(active.entity, prev)) {
                return prev;
            }
        }

        return null;
    }

    /**
     * For a shrinking mouse resize, checks that the neighbour on the opposite side
     * exists and is positioned so that the resize can be applied to the tree.
     * A resize that changed nothing is not valid, so the caller re-tiles instead.
     */
    movement_is_valid(win: Window.ShellWindow, movement: movement.Movement) {
        if (movement === Movement.NONE) return false;

        if ((movement & Movement.SHRINK) !== 0) {
            if ((movement & Movement.DOWN) !== 0) {
                const w = this.focus_selector.up(this, win);
                if (!w) return false;
                const r = w.rect();
                if (r.y + r.height > win.rect().y) return false;
            } else if ((movement & Movement.UP) !== 0) {
                const w = this.focus_selector.down(this, win);
                if (!w) return false;
                const r = w.rect();
                if (r.y + r.height < win.rect().y) return false;
            } else if ((movement & Movement.LEFT) !== 0) {
                const w = this.focus_selector.right(this, win);
                if (!w) return false;
                const r = w.rect();
                if (r.x + r.width < win.rect().x) return false;
            } else if ((movement & Movement.RIGHT) !== 0) {
                const w = this.focus_selector.left(this, win);
                if (!w) return false;
                const r = w.rect();
                if (r.x + r.width > win.rect().x) return false;
            }
        }

        return true;
    }

    on_gtk_shell_changed() {
        load_theme();
    }

    on_gtk_theme_change() {
        load_theme();
    }

    /** Handle window maximization notifications */
    on_maximize(win: Window.ShellWindow) {
        if (win.is_maximized()) {
            // Raise maximized to top so stacks won't appear over them.
            const actor = win.meta.get_compositor_private();
            if (actor) (global as any).window_group.set_child_above_sibling(actor as any, null);

            this.on_monitor_changed(win, (_cfrom, cto, workspace) => {
                if (win) {
                    win.ignore_detach = true;
                    this.monitors.insert(win.entity, [cto, workspace]);
                    this.auto_tiler?.detach_window(this, win.entity);
                }
            });
        } else {
            // Retile on unmaximize after waiting for other events to complete, such as animations
            this.register_fn(() => {
                if (this.auto_tiler) {
                    const fork_ent = this.auto_tiler.attached.get(win.entity);
                    if (fork_ent) {
                        const fork = this.auto_tiler.forest.forks.get(fork_ent);
                        if (fork) this.auto_tiler.tile(this, fork, fork.area);
                    } else if (
                        win.is_tilable(this) &&
                        !this.contains_tag(win.entity, Tags.Floating) &&
                        this.workspaces.is_workspace_tiled(win.workspace_id())
                    ) {
                        // Window was detached during maximize — re-tile it
                        this.auto_tiler.auto_tile(this, win, false);
                    }
                }
            });
        }
    }

    /** Handle window minimization notifications */
    on_minimize(win: Window.ShellWindow) {
        if (this.focus_window() == win && this.settings.active_hint()) {
            if (win.meta.minimized) {
                win.hide_border();
            } else {
                this.borders.show_border_on_focused();
            }
        }

        if (this.auto_tiler) {
            if (win.meta.minimized) {
                const attached = this.auto_tiler.attached.get(win.entity);
                if (!attached) return;

                const fork = this.auto_tiler.forest.forks.get(attached);
                if (!fork) return;

                let attachment: boolean | number;
                if (win.stack !== null) {
                    attachment = win.stack;
                } else {
                    attachment = fork.left.is_window(win.entity);
                }

                win.was_attached_to = [attached, attachment];
                this.auto_tiler.detach_window(this, win.entity);
            } else if (!this.contains_tag(win.entity, Tags.Floating)) {
                if (win.was_attached_to) {
                    const [entity, attachment] = win.was_attached_to;
                    delete win.was_attached_to;

                    const tiler = this.auto_tiler;

                    const fork = tiler.forest.forks.get(entity);
                    if (fork) {
                        if (typeof attachment === 'boolean') {
                            tiler.forest.attach_fork(this, fork, win.entity, attachment);
                            tiler.tile(this, fork, fork.area);
                            return;
                        } else {
                            const stack = tiler.forest.stacks.get(attachment);
                            if (stack) {
                                const stack_info = tiler.find_stack(stack.active);
                                if (stack_info) {
                                    const node = stack_info[1].inner as node.NodeStack;

                                    win.stack = attachment;
                                    node.entities.push(win.entity);
                                    tiler.update_stack(this, node);
                                    tiler.forest.on_attach(fork.entity, win.entity);
                                    stack.activate(win.entity);
                                    tiler.tile(this, fork, fork.area);
                                    return;
                                }
                            }
                        }
                    }
                }

                this.auto_tiler.auto_tile(this, win, false);
            }
        }
    }

    /** Handles the event of a window moving from one monitor to another. */
    on_monitor_changed(
        win: Window.ShellWindow,
        func: (exp_mon: null | number, act_mon: number, act_work: number) => void,
    ) {
        const actual_monitor = win.meta.get_monitor();
        const actual_workspace = win.workspace_id();
        const monitor = this.monitors.get(win.entity);

        if (monitor) {
            const [expected_monitor, expected_workspace] = monitor;
            if (expected_monitor != actual_monitor || actual_workspace != expected_workspace) {
                func(expected_monitor, actual_monitor, actual_workspace);
            }
        } else {
            func(null, actual_monitor, actual_workspace);
        }
    }

    on_overview_shown() {
        this.exit_modes();
        this.drag.unset_grab_op();
    }

    on_overview_hidden() {
        // Restore prev_focused so first-frame handler tiles the next window correctly.
        if (this.auto_tiler) {
            const ws_id = this.active_workspace();
            const entity = this.workspace_active.get(ws_id);
            if (entity) {
                const win = this.windows.get(entity);
                if (win && win.is_tilable(this) && this.auto_tiler.attached.contains(entity)) {
                    // Rehydrate prev_focused so fetch_mode() will find it.
                    if (this.prev_focused[1] !== entity) {
                        this.prev_focused[0] = this.prev_focused[1];
                        this.prev_focused[1] = entity;
                    }
                }
            }
        }
    }

    on_show_window_titles() {
        const show_title = this.settings.show_title();

        for (const window of this.windows.values()) {
            if (window.is_client_decorated()) continue;

            if (show_title) {
                window.decoration_show(this);
            } else {
                window.decoration_hide(this);
            }
        }
    }

    /**
     * Starts tracking a newly created window. Untracked popup menus and tooltips
     * only trigger a restack of the focused window, so its border does not end up
     * above them.
     */
    on_window_create(window: Meta.Window, actor: Clutter.Actor) {
        const win = this.get_window(window);
        if (win) {
            const entity = win.entity;

            actor.connect('destroy', () => {
                this.on_destroy(entity);

                return false;
            });

            if (win.is_tilable(this)) {
                this.connect_window(win);
            }

            return;
        }

        // Force restack for untracked popup types to prevent border overlap.
        const window_type = (window as any).get_window_type?.();
        const isPopupLike =
            window_type === Meta.WindowType.DROPDOWN_MENU ||
            window_type === Meta.WindowType.POPUP_MENU ||
            window_type === Meta.WindowType.COMBO ||
            window_type === Meta.WindowType.TOOLTIP ||
            window_type === Meta.WindowType.MENU;

        if (isPopupLike) {
            const focused = this.focus_window();
            if (focused) {
                focused.restack(undefined, true);
            }
        }
    }

    /**
     * Re-applies the stacking order of all tab stacks four times over 400 ms,
     * because GNOME Shell can show hidden stack windows again after a workspace
     * switch.
     */
    restack() {
        // NOTE: Workaround for GNOME Shell showing our hidden windows on a workspace switch
        if (this._timeouts['restack_source'] != null) {
            utils.source_remove(this._timeouts['restack_source']);
        }
        let attempts = 0;
        const id = GLib.timeout_add(GLib.PRIORITY_LOW, 100, () => {
            if (this.auto_tiler) {
                for (const container of this.auto_tiler.forest.stacks.values()) {
                    container.restack();
                }
            }

            const x = attempts;
            attempts += 1;
            if (x >= 3) {
                if (this._timeouts['restack_source'] === id) {
                    this._timeouts['restack_source'] = null;
                }
            }
            return x < 3;
        });
        this._timeouts['restack_source'] = id;
    }

    set_overlay(rect: Rectangle) {
        this.overlay.x = rect.x;
        this.overlay.y = rect.y;
        this.overlay.width = rect.width;
        this.overlay.height = rect.height;
    }

    /** Begin listening for signals from windows, and add any pre-existing windows. */
    signals_attach() {
        if (this._signals_attached) return;
        this._signals_attached = true;

        // this.conf_watch = this.attach_config();

        this.tiler.queue.start(100, (movement) => {
            movement();
            return true;
        });

        const workspace_manager = wom;

        this.connect(display as any, 'workareas-changed', () => {
            this.display_config.update_display_configuration(true);
        });

        this.size_changed_signal = this.connect(wim, 'size-change', (_, actor, event, _before, _after) => {
            if (this.auto_tiler) {
                const win = this.get_window(actor.get_meta_window());
                if (!win) return;

                if (event === Meta.SizeChange.MAXIMIZE || event === Meta.SizeChange.UNMAXIMIZE) {
                    this.register(Events.window_event(win, WindowEvent.Maximize));
                } else {
                    this.register(Events.window_event(win, WindowEvent.Fullscreen));
                }
            }
        });

        this.connect(this.settings.ext as any, 'changed', (_s: any, key: string) => {
            switch (key) {
                case 'active-hint':
                    if (indicator) indicator.toggle_active.setToggleState(this.settings.active_hint());

                    this.borders.show_border_on_focused();
                    break;
                case 'active-hint-overlay-enabled':
                case 'active-hint-overlay-opacity':
                case 'hint-color-rgba':
                case 'active-hint-overlay-color-rgba':
                case 'active-hint-border-radius':
                case 'active-hint-border-width':
                case 'active-hint-overlay-all-windows':
                    this.borders.show_border_on_focused();
                    break;
                case 'gap-inner':
                    this.gaps.on_gap_inner();
                    break;
                case 'gap-outer':
                    this.gaps.on_gap_outer();
                    break;
                case 'show-title':
                    this.on_show_window_titles();
                    break;
                case 'smart-gaps':
                    this.gaps.on_smart_gap();
                    this.borders.show_border_on_focused();
                    break;
                case 'show-skip-taskbar':
                    if (this.settings.show_skiptaskbar()) {
                        SkipTaskbar.show_skip_taskbar_windows(this);
                    } else {
                        SkipTaskbar.hide_skip_taskbar_windows();
                    }
                    break;

            }
        });

        if (this.settings.mutter) {
            this.connect(this.settings.mutter as any, 'changed::workspaces-only-on-primary', () => {
                this.register(Events.global(GlobalEvent.MonitorsChanged));
            });
        }

        this.connect(layoutManager as any, 'monitors-changed', () => {
            this.register(Events.global(GlobalEvent.MonitorsChanged));
        });

        this.connect(overview as any, 'showing', () => {
            this.register(Events.global(GlobalEvent.OverviewShown));
        });

        this.connect(overview as any, 'hiding', () => {
            const window = this.focus_window();
            if (window) {
                this.on_focused(window);
            }
            this.register(Events.global(GlobalEvent.OverviewHidden));
        });
        // We have to connect this signal in an idle_add; otherwise work areas stop being calculated
        this.register_fn(() => {
            if (!this._signals_attached) return; // guard re-entry
            if (this._focused_signal_connected) return; // ADD this flag
            this._focused_signal_connected = true;

            this.connect((global as any).display, 'notify::focus-window', (display: any, window: any) => {
                log.debug(`notify::focus-window fired, get_focus_window=${(global as any).display.get_focus_window()?.get_wm_class() ?? 'null'}`);

                const refocus_tiled_window = () => {
                    // Re-focus a window that was unfocused.
                    let window: Window.ShellWindow | null = null;
                    const [x, y] = this.prev_focused;

                    if (y) {
                        window = this.windows.get(y);
                    }

                    if (window === null && x) {
                        window = this.windows.get(x);
                    }

                    // Transient null-focus (mouse in gap) — window still owns focus, just refresh border.
                    if (window && window.meta.appears_focused) {
                        log.debug(`refocus_tiled_window: gap-hover guard — ${window.meta.get_wm_class()} still appears_focused, skipping activate()`);
                        this.borders.show_border_on_focused();
                        return;
                    }

                    if (window && window.same_monitor() && window.same_workspace() && !window.meta.minimized) {
                        log.debug(`refocus_tiled_window: calling activate() on ${window.meta.get_wm_class()}`);
                        window.activate(false);
                    } else {
                        log.debug(`refocus_tiled_window: hide_all_borders (no valid window)`);
                        this.borders.hide_all_borders();
                    }
                };

                // Delay to allow focus to resolve (fixes IntelliJ IDE windows).
                this.register_fn(() => {
                    // Disallow refocus if a modal window is active (GNOME 48+: Main.modalCount)
                    // Alt+Tab activates the chosen window before the switcher pops its modal, so we need
                    // to check the modal status here after the delay so the switcher can dismiss first.
                    if ((Main as any).modalCount > 0) {
                        return;
                    }
                    // Skip only if the shell truly holds focus (no real window focused). When a real
                    // window is focused, the pointer merely hovering the dock/panel (e.g. a dash app
                    // icon, whose ancestor matches `is_panel_actor`) must NOT suppress focus handling.
                    // See issue #108.
                    if (Window.clutter_focus_is_shell_panel() && !(global as any).display.get_focus_window()) {
                        log.debug(`focus-window handler: shell-panel/dock actor detected (no focused window) — skipping`);
                        return;
                    }

                    const meta_window = (global as any).display.get_focus_window();

                    if (meta_window) {
                        // Don't let desktop surfaces steal focus.
                        if (this.auto_tiler && Lib.is_desktop_window(meta_window)) {
                            log.debug(`focus-window handler: desktop surface (${meta_window.get_wm_class() ?? 'unknown'}) focused — refocusing tiled window`);
                            refocus_tiled_window();
                            return;
                        }

                        const shell_window = this.get_window(meta_window);

                        if (shell_window) {
                            // Avoid re-focusing a window that's already focused.
                            if (shell_window.entity !== this.prev_focused[1] && !shell_window.meta.minimized) {
                                this.on_focused(shell_window);
                            }
                        } else if (!meta_window.is_override_redirect()) {
                            // This section fixes Steam's sub-menus.
                            Lib.activate_window(meta_window);
                        }
                    } else if (this.auto_tiler) {
                        // Skip refocusing if a panel popup (calendar/notifications) temporarily hijacks focus.
                        if (Window.clutter_focus_is_shell_panel()) {
                            log.debug(`focus-window null: shell-panel/popup actor holds Clutter focus — skipping refocus`);
                            return;
                        }
                        // Skip refocus if the bordered window still appears focused (transient null-focus, e.g. gap hover).
                        if (this.borders._bordered_entity !== null) {
                            const _bw = this.windows.get(this.borders._bordered_entity);
                            if (_bw?.meta.appears_focused) {
                                log.debug(`focus-window null: bordered entity ${_bw.meta.get_wm_class()} still appears_focused — skipping refocus`);
                                return;
                            }
                        }
                        log.debug(`focus-window null: calling refocus_tiled_window`);
                        refocus_tiled_window();
                    }
                });

                return false;
            });

            const window = this.focus_window();
            if (window) {
                this.on_focused(window);
            }

            return false;
        });

        this.connect(display as any, 'window_created', (_, window: Meta.Window) => {
            this.register({ tag: 3, window });
        });

        // Non-grabbing popups are not raised above the hint; re-stack after ordering.
        this.connect(display as any, 'restacked', () => {
            this.borders.reassert_focused_hint_stack();
        });

        // GNOME 40 removed the first argument of the callback
        this.connect(display as any, 'grab-op-begin', (_display, win, op) => {
            this.drag.on_grab_start(win, op);
        });

        this.connect(display as any, 'grab-op-end', (_display, win, op) => {
            this.register_fn(() => this.drag.on_grab_end(win, op));
        });

        this.connect(overview as any, 'window-drag-begin', (_, win) => {
            this.drag.on_grab_start(win, 1);
        });

        this.connect(overview as any, 'window-drag-end', (_, win) => {
            this.register_fn(() => this.drag.on_grab_end(win));
        });

        this.connect(overview as any, 'window-drag-cancelled', () => {
            this.drag.unset_grab_op();
        });

        this.connect(wim, 'switch-workspace', () => {
            this.borders.hide_all_borders(true);
        });

        this.connect(workspace_manager, 'active-workspace-changed', () => {
            this.workspaces.on_active_workspace_changed();
        });

        this.connect(workspace_manager, 'workspace-removed', (_, number) => {
            this.workspaces.on_workspace_removed(number);
        });

        this.connect(workspace_manager, 'workspace-added', (_, number) => {
            this.workspaces.on_workspace_added(number);
        });

        this.connect(workspace_manager, 'workspaces-reordered', () => {
            this.workspaces._on_workspaces_reordered();
        });

        // Bind show desktop and remove the active hint
        this.connect(workspace_manager, 'showing-desktop-changed', () => {
            this.borders.hide_all_borders(true);
            this.prev_focused = [null, null];
        });

        this.connect(St.ThemeContext.get_for_stage(((global as any).stage as any)) as any, 'notify::scale-factor', () => this.display_config.update_scale());

        // Modes

        // Post-init

        if (this._first_startup) {
            const startup_windows = this.tab_list(Meta.TabList.NORMAL, null);
            startup_windows.sort((a, b) => {
                const ra = a.meta.get_frame_rect();
                const rb = b.meta.get_frame_rect();
                return ra.x - rb.x || ra.y - rb.y;
            });

            for (const window of startup_windows) {
                this.register({ tag: 3, window: window.meta });
            }

            this.register_fn(() => {
                this._first_startup = false;
                this.init = false;
            });
        }
    }

    /** Disconnects everything `signals_attach` connected. */
    signals_remove() {
        for (const [object, signals] of this.signals) {
            for (const signal of signals) {
                object.disconnect(signal);
            }
        }

        if (this.conf_watch) {
            this.conf_watch[0].disconnect(this.conf_watch[1]);
            this.conf_watch = null;
        }

        this.tiler.queue.stop();

        this.signals.clear();

        this._signals_attached = false;
        this._focused_signal_connected = false;
    }

    /** Suppresses the window's size signals while the extension moves it itself. */
    size_signals_block(win: Window.ShellWindow) {
        this.add_tag(win.entity, Tags.Blocked);
    }

    size_signals_unblock(win: Window.ShellWindow) {
        this.delete_tag(win.entity, Tags.Blocked);
    }

    // Snaps all windows to the window grid
    snap_windows() {
        for (const window of this.windows.values()) {
            if (window.is_tilable(this)) this.tiler.snap(this, window);
        }
    }

    tab_list(tablist: number, workspace: Meta.Workspace | null): Array<Window.ShellWindow> {
        const windows = display.get_tab_list(tablist, workspace);

        const matched = [];

        for (const window of windows) {
            const win = this.get_window(window);
            if (win) matched.push(win);
        }

        return matched;
    }

    /// If the auto-tilable status of a window has changed, detach or attach the window.
    tiling_config_reapply() {
        if (this.auto_tiler) {
            const at = this.auto_tiler;
            for (const [entity, window] of this.windows.iter()) {
                const attachment = at.attached.get(entity);
                if (window.is_tilable(this)) {
                    if (!attachment) {
                        at.auto_tile(this, window, this.init);
                    }
                } else if (attachment) {
                    at.detach_window(this, entity);
                }
            }
        }
    }

    toggle_tiling() {
        if (this.auto_tiler !== null) {
            this.auto_tile_off();
        } else {
            this.auto_tile_on();
        }
    }

    // Soft-disable: shuts down all extension features without destroying the panel indicator.
    // Equivalent to extension disable() but keeps the Indicator alive.
    ext_soft_disable() {
        if (this._ext_soft_disabled) return;
        this._ext_soft_disabled = true;

        // 1. Stop auto-tiling
        if (this.auto_tiler) {
            this.settings.set_edge_tiling(true);
            this.restore_auto_maximize();
            this.auto_tiler.destroy(this);
            this.auto_tiler = null;
        }

        // 2. Hide borders and disconnect window signals
        const entities = Array.from(this.windows.iter()).map(([e]) => e);
        for (const entity of entities) {
            this.teardown_window(entity);
            this.delete_entity(entity);
        }

        // 3. Clear all ECS storages to ensure a fresh state on enable

        // 4. Disable all keybindings
        this.keybindings.disable(this.keybindings.global)
            .disable(this.keybindings.window_focus)
            .disable(this.keybindings.workspace_numbers);

        // 5. Remove all global window/workspace/display signals
        this.signals_remove();

        // 6. Remove GNOME Shell injections
        this.injections_remove();

        // 7. Clear pending timers/sources
        for (const key of Object.keys(this._timeouts)) {
            const id = this._timeouts[key];
            if (id !== null) {
                utils.source_remove(id);
                this._timeouts[key] = null;
            }
        }
        for (const src of this._schedule_idle_sources) {
            utils.source_remove(src);
        }
        this._schedule_idle_sources.clear();
        for (const [, src] of this.size_requests) {
            utils.source_remove(src);
        }
        this.size_requests.clear();

        // 8. Disable other handlers
        if (this.theme_consistency_handler) {
            this.theme_consistency_handler.disable();
            this.theme_consistency_handler = null;
        }
        if (this.workspace_switcher_style_handler) {
            this.workspace_switcher_style_handler.disable();
            this.workspace_switcher_style_handler = null;
        }
        if (this.panel_transparency_handler) {
            this.panel_transparency_handler.disable();
            this.panel_transparency_handler = null;
        }
        if (this.window_buttons_manager) {
            this.window_buttons_manager.disable();
            this.window_buttons_manager = null;
        }
        if (this.overview_layout_manager) {
            this.overview_layout_manager.disable();
            this.overview_layout_manager = null;
        }
        if (this.workspace_view) {
            this.workspace_view.disable();
            this.workspace_view = null;
        }
        if (this.menu) {
            this.menu.disable();
            this.menu = null;
        }

        // 9. Final UI cleanup
        this.borders.hide_all_borders();
        if (this.button) {
            this.button.icon.gicon = this.button_gio_icon_auto_off;
        }
        if (quick_settings_indicator) {
            quick_settings_indicator.updateIcon(this.button_gio_icon_auto_off);
        }

        // 10. Update the toggle_tiled switch state in the menu
        if (indicator) {
            this._indicator_updating = true;
            indicator.toggle_tiled.setToggleState(false);
            this._indicator_updating = false;
            if (indicator.toggle_tiled.updateIcon) indicator.toggle_tiled.updateIcon(false);
            this._indicator_updating = true;
            indicator.toggle_workspace_tiled?.setToggleState(false);
            this._indicator_updating = false;
        }

        if (quick_settings_indicator) {
            const toggleItem = quick_settings_indicator.quickSettingsItems?.[0];
            if (toggleItem && toggleItem.checked !== false) {
                toggleItem.checked = false;
            }
        }

        this.prev_focused = [null, null];
        this.workspace_active.clear();
    }

    /** Soft-enable: restores extension features after a soft-disable */
    ext_soft_enable() {
        if (!this._ext_soft_disabled) return;
        this._ext_soft_disabled = false;

        // 1. Re-attach GNOME Shell injections
        this.injections_add();

        // 2. Re-attach all signals
        this.signals_attach();

        // 3. Re-enable all keybindings
        this.keybindings.enable(this.keybindings.global)
            .enable(this.keybindings.window_focus);
        if (this.settings.workspace_number_shortcuts()) this.keybindings.enable(this.keybindings.workspace_numbers);

        if (!this.window_buttons_manager) {
            this.window_buttons_manager = new WindowButtonsManager(this.settings);
            this.window_buttons_manager.enable();
        }
        if (!this.overview_layout_manager) {
            this.overview_layout_manager = new OverviewLayoutManager(this);
            this.overview_layout_manager.enable();
        }
        if (!this.workspace_view) {
            this.workspace_view = new WorkspaceView(this);
            this.workspace_view.enable();
        }
        if (!this.menu) {
            this.menu = new Menu(this);
            this.menu.enable();
        }

        // 4. Restore auto-tiling if user had it enabled
        if (this.settings.tile_by_default()) {
            this.auto_tile_on(false); // false = do not re-save setting
        } else {
            this.settings.set_edge_tiling(true);
            if (this.settings.active_hint()) {
                this.borders.show_border_on_focused();
            }
        }

        // 5. Restore theme consistency if user had it enabled
        if (this.settings.theme_consistency_style() !== 'default') {
            this.toggle_theme_consistency(this.settings.theme_consistency_style(), false);
        }

        // 6. Restore workspace-switcher style if user had it enabled
        if (isGnome50() && this.settings.workspace_switcher_style()) {
            this.toggle_workspace_switcher_style(true, false);
        }

        // 7b. Restore panel transparency if user had it enabled
        if (this.settings.panel_transparency()) {
            this.toggle_panel_transparency(true, false);
        }

        // 7. Update panel icon to on/off based on auto_tiler state
        if (this.button) {
            this.button.icon.gicon = this.auto_tiler
                ? this.button_gio_icon_auto_on
                : this.button_gio_icon_auto_off;
        }
        if (quick_settings_indicator) {
            quick_settings_indicator.updateIcon(
                this.auto_tiler ? this.button_gio_icon_auto_on : this.button_gio_icon_auto_off
            );
        }

        if (indicator) {
            // The toggle_tiled switch reflects overall "extension enabled" state
            this._indicator_updating = true;
            indicator.toggle_tiled.setToggleState(true); // extension is ON now
            this._indicator_updating = false;
            if (indicator.toggle_tiled.updateIcon) indicator.toggle_tiled.updateIcon(true);
            indicator.update_workspace_tiling_state();
        }

        if (quick_settings_indicator) {
            const toggleItem = quick_settings_indicator.quickSettingsItems?.[0];
            if (toggleItem && toggleItem.checked !== true) {
                toggleItem.checked = true;
            }
        }
    }

    private restore_auto_maximize() {
        if (this._original_auto_maximize === null) return;
        this.settings.set_auto_maximize(this._original_auto_maximize);
        this._original_auto_maximize = null;
    }

    /**
     * Turns auto-tiling off: destroys the tree, gives windows back their floating
     * size, re-enables GNOME's edge tiling and restores Mutter's auto-maximize.
     * With `save_setting` the choice is stored as the new default.
     */
    auto_tile_off(save_setting: boolean = true) {
        this.settings.set_edge_tiling(true);
        this.restore_auto_maximize();
        this.borders.hide_all_borders();

        if (this.auto_tiler) {
            this.unregister_storage(this.auto_tiler.attached);
            this.auto_tiler.destroy(this);
            this.auto_tiler = null;
            if (save_setting) {
                this.settings.set_tile_by_default(false);
            }

            if (indicator) {
                this._indicator_updating = true;
                indicator.toggle_tiled.setToggleState(false);
                this._indicator_updating = false;
                if (indicator.toggle_tiled.updateIcon) indicator.toggle_tiled.updateIcon(false);
            }

            if (this.button) {
                this.button.icon.gicon = this.button_gio_icon_auto_off; // type: Gio.Icon
            }
            if (quick_settings_indicator) {
                quick_settings_indicator.updateIcon(this.button_gio_icon_auto_off);
            }

            if (this.settings.active_hint()) {
                this.borders.show_border_on_focused();
            }
        }
    }

    /** Enables or disables the workspace-switcher style (GNOME 50+ only). */
    toggle_workspace_switcher_style(enabled: boolean, save: boolean = true) {
        if (!isGnome50()) return;

        if (enabled) {
            if (!this.workspace_switcher_style_handler) {
                this.workspace_switcher_style_handler = new WorkspaceSwitcherStyle(
                    this.settings.hint_color_rgba(),
                );
            }
            this.workspace_switcher_style_handler.enable();
        } else {
            this.workspace_switcher_style_handler?.disable();
            this.workspace_switcher_style_handler = null;
        }

        if (save) {
            this.settings.set_workspace_switcher_style(enabled);
        }
    }

    /** Enables / updates the workspace animation style (static wallpaper + window swing). */
    toggle_workspace_animation(style: AnimationStyle, save: boolean = true) {
        if (style === 'none') {
            this.workspace_animation_handler?.disable();
            this.workspace_animation_handler = null;
        } else {
            if (!this.workspace_animation_handler) {
                const handler = new WorkspaceAnimationManager(style);
                if (handler.enable()) {
                    this.workspace_animation_handler = handler;
                } else {
                    style = 'none';
                    this.settings.set_workspace_animation_style(style);
                }
            } else {
                this.workspace_animation_handler.setStyle(style);
            }
        }

        if (save) {
            this.settings.set_workspace_animation_style(style);
        }
    }

    toggle_window_animation(style: WindowAnimationStyle, save: boolean = true) {
        this.window_animation_handler.setStyle(style);

        if (save) {
            this.settings.set_window_animation_style(style);
        }
    }

    toggle_theme_consistency(style: string, save: boolean = true) {
        if (style !== 'default') {
            if (!this.theme_consistency_handler) {
                this.theme_consistency_handler = new ThemeConsistencyManager();
            }
            this.theme_consistency_handler.enable(style as any);

            // Not awaited: runs from a settings-changed signal handler, not enable()/disable(),
            // so there is no shell-lifecycle race. Errors are caught and logged inside.
            void applyThemeConsistency(style as 'rounded' | 'sharp');
        } else {
            this.theme_consistency_handler?.disable();
            this.theme_consistency_handler = null;
            // Not awaited: same rationale as above — errors are caught and logged inside.
            void restoreGtkDefaults();
        }

        if (save) {
            this.settings.set_theme_consistency_style(style);
        }
    }

    toggle_panel_transparency(enabled: boolean, save: boolean = true): void {
        if (enabled) {
            if (!this.panel_transparency_handler) {
                this.panel_transparency_handler = new PanelTransparencyManager(
                    this.settings.panel_transparency_opacity(),
                );
            }
            this.panel_transparency_handler.enable();
        } else {
            this.panel_transparency_handler?.disable();
            this.panel_transparency_handler = null;
        }

        if (save) {
            this.settings.set_panel_transparency(enabled);
        }
    }

    /** Captures the tiling state before the screen lock disables the extension. */
    lock_state(): LockState | null {
        if (!this.auto_tiler) return null;
        const id = (entity: Entity) => this.windows.get(entity)?.meta.get_stable_sequence() ?? -1;
        const tagged = (tag: number) =>
            [...this.windows.values()].filter(w => this.contains_tag(w.entity, tag)).map(w => w.meta.get_stable_sequence());
        const attached = [...this.auto_tiler.attached.iter()];
        return {
            floating: tagged(Tags.Floating),
            forceTiled: tagged(Tags.ForceTile),
            stacks: [...this.auto_tiler.forest.stacks.values()].map(s => ({
                ids: s.tabs.map(t => id(t.entity)).filter(i => i !== -1),
                active: id(s.active),
            })),
            prevRects: new Map(
                [...this.windows.values()]
                    .filter(w => w.prev_rect)
                    .map((w): [number, Rectangle] => [w.meta.get_stable_sequence(), w.prev_rect!])
            ),
            workspaceActive: [...this.workspace_active].map(
                ([ws, entity]): [number, number] => [ws, entity ? id(entity) : -1]
            ),
            wasAttachedTo: [...this.windows.values()].flatMap(w => {
                if (!w.was_attached_to) return [];
                const [fork, attachment] = w.was_attached_to;
                const sibling = attached.find(([e, f]) =>
                    Ecs.entity_eq(f, fork) && (typeof attachment === 'boolean' || this.windows.get(e)?.stack === attachment));
                if (!sibling) return [];
                return [{
                    id: w.meta.get_stable_sequence(),
                    anchor: id(sibling[0]),
                    side: typeof attachment === 'boolean' ? attachment : null,
                }];
            }),
        };
    }

    /**
     * Turns auto-tiling on and rebuilds the tree from where the windows currently
     * are, per monitor and workspace. Restores tags, stacks and focus from a saved
     * `LockState` if there is one. With `reposition` set to false, windows keep
     * their exact positions instead of being re-arranged.
     */
    auto_tile_on(save_setting: boolean = true, reposition: boolean = true) {
        // Do not auto-tile if the extension is soft-disabled
        if (this._ext_soft_disabled) return;

        this.settings.set_edge_tiling(false);

        // Mutter maximizes nearly screen-sized new windows after a delay, which undoes
        // their tiling. Apps that remember their tiled size open that large every time.
        if (this._original_auto_maximize === null) {
            this._original_auto_maximize = this.settings.auto_maximize();
            this.settings.set_auto_maximize(false);
        }
        this.borders.hide_all_borders();

        if (indicator) {
            this._indicator_updating = true;
            indicator.toggle_tiled.setToggleState(true);
            this._indicator_updating = false;
            if (indicator.toggle_tiled.updateIcon) indicator.toggle_tiled.updateIcon(true);
        }

        const original = this.active_workspace();
        const saved = lock_state;
        lock_state = null;

        if (this.auto_tiler) {
            this.unregister_storage(this.auto_tiler.attached);
            this.auto_tiler.destroy(this);
        }

        const tiler = new auto_tiler.AutoTiler(
            new Forest.Forest()
                .connect_on_attach(this.on_tile_attach.bind(this))
                .connect_on_detach(this.on_tile_detach.bind(this)),
            this.register_storage(),
        );

        this.auto_tiler = tiler;

        if (save_setting) {
            this.settings.set_tile_by_default(true);
        }
        if (this.button) {
            this.button.icon.gicon = this.button_gio_icon_auto_on; // type: Gio.Icon
        }
        if (quick_settings_indicator) {
            quick_settings_indicator.updateIcon(this.button_gio_icon_auto_on);
        }

        const stack_order = new Map<number, number>();
        if (saved) {
            for (const win of this.windows.values()) {
                const id = win.meta.get_stable_sequence();
                if (saved.floating.includes(id)) this.add_tag(win.entity, Tags.Floating);
                if (saved.forceTiled.includes(id)) this.add_tag(win.entity, Tags.ForceTile);
                win.prev_rect = saved.prevRects.get(id) ?? null;
                for (const [ws, seq] of saved.workspaceActive) {
                    // Focus events since the unlock are newer than the saved entry
                    if (seq === id && !this.workspace_active.has(ws)) this.workspace_active.set(ws, win.entity);
                }
            }
            for (const id of saved.stacks.flatMap(s => s.ids)) stack_order.set(id, stack_order.size);
        }

        // Group tileable windows by [monitor, workspace] key
        const groups = new Map<string, Window.ShellWindow[]>();
        for (const window of this.windows.values()) {
            if (!window.is_tilable(this) || !this.workspaces.is_workspace_tiled(window.workspace_id())) continue;
            if (!window.meta.get_compositor_private() || window.meta.minimized) continue;

            // Skip maximized/fullscreen windows: their rect spans the whole work area and breaks BSP split-search.
            if (window.is_maximized() || window.meta.is_fullscreen()) continue;

            const monitor = window.meta.get_monitor();
            const workspace = window.workspace_id();
            const key = `${monitor},${workspace}`;

            const group = groups.get(key);
            if (group) {
                group.push(window);
            } else {
                groups.set(key, [window]);
            }
        }

        // Sort each group spatially and reconstruct its layout via BSP tree inspection
        this._batch_moving = true;
        for (const [key, group] of groups) {
            group.sort((a, b) => {
                const ra = a.meta.get_frame_rect();
                const rb = b.meta.get_frame_rect();
                return ra.x - rb.x || ra.y - rb.y ||
                    (stack_order.get(a.meta.get_stable_sequence()) ?? 0) - (stack_order.get(b.meta.get_stable_sequence()) ?? 0);
            });

            const [monitor_s, workspace_s] = key.split(',');
            const monitor = parseInt(monitor_s, 10);
            const workspace = parseInt(workspace_s, 10);
            reconstruct.reconstruct_workspace(tiler, this, monitor, workspace, group);
        }

        const by_id = (id: number) => [...this.windows.values()].find(w => w.meta.get_stable_sequence() === id);
        for (const { active } of saved?.stacks ?? []) {
            const win = by_id(active);
            if (win?.stack != null) tiler.forest.stacks.get(win.stack)?.activate(win.entity);
        }

        for (const { id, anchor, side } of saved?.wasAttachedTo ?? []) {
            const win = by_id(id);
            const sibling = by_id(anchor);
            const fork = sibling && tiler.attached.get(sibling.entity);
            const attachment = side ?? sibling?.stack;
            if (win && fork && attachment != null) win.was_attached_to = [fork, attachment];
        }

        if (reposition) {
            for (const [fork_entity, [monitor]] of tiler.forest.toplevel.values()) {
                const fork = tiler.forest.forks.get(fork_entity);
                if (fork) tiler.update_toplevel(this, fork, monitor, this.settings.smart_gaps());
            }
        }

        this.borders.show_border_on_focused();

        this.register_fn(() => {
            this._batch_moving = false;

            if (this.active_workspace() !== original) {
                log.debug(`auto_tile_on: active workspace is ${this.active_workspace()}, not the ${original} it started on — leaving it as-is (likely a manual switch during batch tiling)`);
            }
        });
    }

    /** Calls a function once windows are no longer queued for movement. */
    schedule_idle(func: () => boolean): boolean {
        if (!this.movements.is_empty()) {
            const src = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 100, () => {
                if (!this.movements.is_empty()) return true;
                this._schedule_idle_sources.delete(src);
                return func();
            });
            this._schedule_idle_sources.add(src);
        } else {
            func();
        }
        return false;
    }

    /**
     * True for secondary monitors when workspaces only apply to the primary one.
     * Windows there are on every workspace, so their tree is kept under workspace 0.
     */
    should_ignore_workspace(monitor: number): boolean {
        return this.settings.workspaces_only_on_primary() && monitor !== display.get_primary_monitor();
    }

    /** Re-snaps windows that were snapped to the grid, after the gaps changed. */
    update_snapped() {
        for (const entity of this.snapped.find((val) => val)) {
            const window = this.windows.get(entity);
            if (window) this.tiler.snap(this, window);
        }
    }

/// Fetches the window entity which is associated with the metacity window metadata.
    /// On first sight of a window this creates the entity and its components, and
    /// tiles the window once its first frame is drawn if auto-tiling applies.
    window_entity(meta: Meta.Window | null): Entity | null {
        if (!meta) return null;

        if (Lib.is_desktop_window(meta)) return null;

        let id: number;

        try {
            id = meta.get_stable_sequence();
        } catch (e) {
            return null;
        }

        // Locate the window entity with the matching ID
        let entity = this.ids.find((comp) => comp == id).next().value;

        // If not found, create a new entity with a ShellWindow component.
        if (!entity) {
            const actor = meta.get_compositor_private();
            if (!actor) return null;

            let window_app: any, name: string;

            try {
                window_app = Window.window_tracker.get_window_app(meta);
                name = window_app.get_name().replace(/&/g, '&amp;');
            } catch (e) {
                return null;
            }

            // Only permit normal, dialog, and modal dialogs
            const window_type = (meta as any).get_window_type();
            if (window_type !== 0 && window_type !== 3 && window_type !== 4) {
                return null;
            }

            entity = this.create_entity();

            this.ids.insert(entity, id);
            this.names.insert(entity, name);

            const win = new Window.ShellWindow(entity, meta, window_app, this);

            this.windows.insert(entity, win);
            this.monitors.insert(entity, [win.meta.get_monitor(), win.workspace_id()]);

            const grab_focus = () => {
                this.schedule_idle(() => {
                    // Wait for Mutter's 'restacked' signal to avoid a stack_position race on new windows.
                    const restack_id = display.connect('restacked', () => {
                        display.disconnect(restack_id);

                        this.windows.with(entity, (window) => {
                            if (window.meta.minimized) return;
                            window.meta.raise();
                            window.activate(false);
                        });
                    });

                    return false;
                });
            };

            if (this.auto_tiler && !win.meta.minimized && win.is_tilable(this) && this.workspaces.is_workspace_tiled(win.workspace_id())) {
                // Hide the active hint until the first tile pass — prevents it flashing at the centered pre-tile rect.
                win.suppress_border_until_initial_tile();

                const tile = () => {
                    // Recover prev_focused from workspace_active if empty before tiling.
                    if (this.auto_tiler && !this.previously_focused(win)) {
                        const ws_id = win.workspace_id();
                        const entity = this.workspace_active.get(ws_id);
                        if (entity && !Ecs.entity_eq(entity, win.entity)) {
                            const candidate = this.windows.get(entity);
                            if (
                                candidate &&
                                candidate.is_tilable(this) &&
                                this.auto_tiler.attached.contains(entity) &&
                                candidate.meta.get_monitor() === win.meta.get_monitor()
                            ) {
                                this.prev_focused[0] = this.prev_focused[1];
                                this.prev_focused[1] = entity;
                            }
                        }
                    }
                    this.auto_tiler?.auto_tile(this, win, this.init);
                    // Suppress the border until Mutter commits the post-tile frame rect — prevents it drawing at the old/wrong position.
                    win.mark_border_settling();
                    grab_focus();
                };

                // A window on a hidden workspace draws no frame until the workspace is shown,
                // so tile it now; the overview then shows it in place. A size change once the
                // client commits its real size reflows it like any tiled window.
                if ((actor as Clutter.Actor).mapped || win.workspace_id() !== this.active_workspace()) {
                    tile();
                } else {
                    const id = actor.connect('first-frame', () => {
                        tile();
                        actor.disconnect(id);
                    });
                }
            } else {
                const wm_class = win.meta.get_wm_class();
                win.recheck_float_on_title = wm_class !== null && this.conf.window_shall_float(wm_class, win.title());
                grab_focus();
            }
        }
        return entity;
    }

    /// Returns the tilable window(s) that the mouse pointer is currently hovering above.
    *windows_at_pointer(cursor: Rectangle, monitor: number, workspace: number): IterableIterator<Window.ShellWindow> {
        for (const entity of this.monitors.find((m) => m[0] == monitor && m[1] == workspace)) {
            const window = this.windows.with(entity, (window) => {
                return window.is_tilable(this) && window.rect().contains(cursor) ? window : null;
            });

            if (window) yield window;
        }
    }

    /**
     * The pointer position and the monitor it is on, falling back to the active
     * monitor.
     */
    cursor_status(): [Rectangle, number] {
        const cursor = cursor_rect();
        // MtkRectangle is a plain struct (x, y, width, height) on every supported version, so named fields work
        const rect = new Mtk.Rectangle({ x: cursor.x, y: cursor.y, width: 1, height: 1 });
        let monitor = display.get_monitor_index_for_rect(rect);
        if (monitor < 0) monitor = this.active_monitor();
        return [cursor, monitor];
    }

    /**
     * `[monitor, workspace]` of a window, or of the active monitor and workspace
     * when no window is given. Negative values are clamped to 0.
     */
    workspace_id(window: Window.ShellWindow | null = null): [number, number] {
        const id: [number, number] = window
            ? [window.meta.get_monitor(), window.workspace_id()]
            : [this.active_monitor(), this.active_workspace()];

        id[0] = Math.max(0, id[0]);
        id[1] = Math.max(0, id[1]);

        return id;
    }

    /**
     * True if the window carries the Floating tag or matches a floating exception
     * rule, unless it was explicitly forced to tile.
     */
    is_floating(window: Window.ShellWindow): boolean {
        let shall_float: boolean = false;
        const wm_class = window.meta.get_wm_class();
        const wm_title = window.meta.get_title();

        if (wm_class && wm_title) {
            shall_float = this.conf.window_shall_float(wm_class, wm_title);
        }

        const floating_tagged = this.contains_tag(window.entity, Tags.Floating);
        const force_tiled_tagged = this.contains_tag(window.entity, Tags.ForceTile);
        // Tags.Tiled does not seem to matter, so not checking here

        return (floating_tagged && !force_tiled_tagged) || (shall_float && !force_tiled_tagged);
    }
}

declare global {
    var latticeExtension: any;
}

// Kept at module level so signals_remove() (called from ext_soft_disable) cannot disconnect it.
let _osk_signal: SignalID = 0;
let _osk_startup_signal: SignalID = 0;

/**
 * The class GNOME Shell instantiates. `enable()` and `disable()` are also
 * called around every screen lock.
 */
export default class LatticeExtension extends Extension {
    enable() {
        globalThis.latticeExtension = this;
        log.info('enable');

        if (!ext) {
            ext = new Ext();
            ext.setup();

            ext.register_fn(() => {
                if (ext?.auto_tiler) ext.snap_windows();
            });
        }

        const setup_osk_signal = () => {
            const register_osk_signal = () => {
                const keyboardBox = (layoutManager as any).keyboardBox;
                if (keyboardBox && !_osk_signal) {
                    _osk_signal = keyboardBox.connect('notify::visible', () => {
                        if (!ext) return;
                        ext.set_osk_visible(keyboardBox.visible);
                    });
                }
            };

            if ((layoutManager as any)._startingUp) {
                _osk_startup_signal = layoutManager.connect('startup-complete', () => {
                    layoutManager.disconnect(_osk_startup_signal);
                    _osk_startup_signal = 0;
                    register_osk_signal();
                });
            } else {
                register_osk_signal();
            }
        };

        if (ext.settings.show_skiptaskbar()) {
            SkipTaskbar.show_skip_taskbar_windows(ext);
        } else {
            SkipTaskbar.hide_skip_taskbar_windows();
        }

        ext.injections_add();
        ext.signals_attach();

        WindowAttention.disable_window_attention_handler();

        layoutManager.addChrome(ext.overlay as any);

        const currentPanel = (Main as any).panel;
        if (!indicator && currentPanel) {
            indicator = new PanelSettings.Indicator(ext);
            currentPanel.addToStatusArea('lattice', indicator.button);
            indicator.button.visible = !ext.settings.hide_panel_icon();
        }

        // Workspace-number indicator in panel
        _toggle_workspace_number_indicator(ext.settings.workspace_number_indicator());
        _toggle_quick_settings_indicator(ext.settings.quick_settings_toggle());

        ext.keybindings.enable(ext.keybindings.global).enable(ext.keybindings.window_focus);
        if (ext.settings.workspace_number_shortcuts()) ext.keybindings.enable(ext.keybindings.workspace_numbers);

        if (ext.settings.tile_by_default()) {
            if (ext._first_startup) {
                if (ext._timeouts['first_startup_tile'] != null) {
                    utils.source_remove(ext._timeouts['first_startup_tile']);
                    ext._timeouts['first_startup_tile'] = null;
                }

                const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 700, () => {
                    ext?.auto_tile_on(false, false);
                    if (ext && ext._timeouts['first_startup_tile'] === id) {
                        ext._timeouts['first_startup_tile'] = null;
                    }
                    return GLib.SOURCE_REMOVE;
                });
                ext._timeouts['first_startup_tile'] = id;
            } else {
                // Reconstruct tiling tree from current window positions without repositioning.
                ext.auto_tile_on(false, false);
            }
        }

        // Activate workspace-switcher style if enabled and on GNOME 50+
        if (isGnome50() && ext.settings.workspace_switcher_style()) {
            ext.toggle_workspace_switcher_style(true);
        }

        // OSK visibility must live here, not inside Ext, so signals_remove() cannot disconnect this listener.
        setup_osk_signal();

        if (lock_soft_disabled) ext.ext_soft_disable();
        lock_soft_disabled = false;
    }
    disable() {

        log.info('disable');

        lock_state = sessionMode.isLocked ? ext!.lock_state() : null;
        lock_soft_disabled = sessionMode.isLocked && ext!._ext_soft_disabled;

        if (_osk_startup_signal) {
            layoutManager.disconnect(_osk_startup_signal);
            _osk_startup_signal = 0;
        }

        if (_osk_signal) {
            (layoutManager as any).keyboardBox?.disconnect(_osk_signal);
            _osk_signal = 0;
        }

        delete globalThis.latticeExtension;
        layoutManager.removeChrome(ext!.overlay as any);
        ext!.destroy();
        SkipTaskbar.hide_skip_taskbar_windows();
        ext = null;

        if (indicator) {
            indicator.destroy();
            indicator = null;
        }

        if (workspace_number_indicator) {
            workspace_number_indicator.destroy();
            workspace_number_indicator = null;
        }

        if (quick_settings_indicator) {
            quick_settings_indicator.destroy();
            quick_settings_indicator = null;
        }

        WindowAttention.enable_window_attention_handler();
        Window.cleanup_main_loop_sources();
        scheduler.destroy();
    }
}

function _toggle_quick_settings_indicator(enable: boolean): void {
    const quickSettings = (Main as any).panel?.statusArea?.quickSettings;
    if (!quickSettings) return;

    if (enable && !quick_settings_indicator) {
        quick_settings_indicator = new (PanelSettings.QuickSettingsIndicator as any)(ext);
        quickSettings.addExternalIndicator(quick_settings_indicator);
    } else if (!enable && quick_settings_indicator) {
        quick_settings_indicator.destroy();
        quick_settings_indicator = null;
    }
}

/**
 * Shows the extension's workspace bar and hides GNOME's own workspace
 * indicator, or the other way round.
 */
function _toggle_workspace_number_indicator(enable: boolean): void {
    const currentPanel = (Main as any).panel;
    if (!currentPanel) return;

    // Show/hide GNOME's built-in workspace indicator (the dot strip)
    const builtinIndicator = currentPanel.statusArea?.['activities'] ??
        currentPanel.statusArea?.['workspace-indicator'] ??
        currentPanel._leftBox?.get_children()?.find((c: any) =>
            c.style_class?.includes('workspace-indicator')
        ) ?? null;

    if (enable) {
        if (!workspace_number_indicator) {
            workspace_number_indicator = new PanelSettings.WorkspaceNumberIndicator(ext);
            const pos = ext?.settings?.workspace_indicator_position() ?? 'left';
            currentPanel.addToStatusArea('lattice-ws-number', workspace_number_indicator.button, 1, pos);
        }
        // Hide the GNOME dot indicator if found
        if (builtinIndicator) builtinIndicator.hide();
    } else {
        if (workspace_number_indicator) {
            workspace_number_indicator.destroy();
            workspace_number_indicator = null;
        }
        // Restore the GNOME dot indicator
        if (builtinIndicator) builtinIndicator.show();
    }
}

function stylesheet_path(name: string) {
    return get_current_path() + '/' + name + '.css';
}

// Supplements the loaded theme with the extension's theme.
function load_theme(): string | any {
    try {
        const theme_context = St.ThemeContext.get_for_stage(((global as any).stage as any));
        const existing_theme: null | any = theme_context.get_theme();

        // get_theme() returns null if no custom theme — use new St.Theme()
        const theme = existing_theme ?? new St.Theme({});

        theme.unload_stylesheet(STYLESHEET);
        theme.load_stylesheet(STYLESHEET);
        theme_context.set_theme(theme);

        return STYLESHEET_PATH;
    } catch (e) {
        log.error('failed to load stylesheet: ' + e);
        return null;
    }
}
