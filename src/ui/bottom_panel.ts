/**
 * Lattice's panel at the bottom of the primary monitor. Unless the user turns it
 * off, it replaces GNOME's top bar. It sits in a box like a tiled window. On the
 * left are a button for the menu page and the taskbar: GNOME's favorite apps,
 * then the other running apps of all workspaces. On the right are GNOME's own top
 * bar items: tray icons of other extensions, the clock and Quick Settings. They
 * are not rebuilt; GNOME's top bar boxes move into the panel and back, so items
 * that extensions add later land here too.
 */

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as BoxPointer from 'resource:///org/gnome/shell/ui/boxpointer.js';
import * as CtrlAltTab from 'resource:///org/gnome/shell/ui/ctrlAltTab.js';
import * as DND from 'resource:///org/gnome/shell/ui/dnd.js';
import * as AppFavorites from 'resource:///org/gnome/shell/ui/appFavorites.js';
import { AppMenu } from 'resource:///org/gnome/shell/ui/appMenu.js';
import { PopupMenuManager } from 'resource:///org/gnome/shell/ui/popupMenu.js';
import { gettext as _ } from 'resource:///org/gnome/shell/extensions/extension.js';
import type { Ext } from '../extension.js';
import { later_add, later_remove } from '../utils/lib.js';
import { window_box } from './workspace_view.js';

const HEIGHT = 48; // Of the box, in logical pixels
const ICON_SIZE = 32;

/**
 * GNOME's app menu for `app`, as in its dash and app grid: open windows, new window,
 * pin to or unpin from the favorites if `favorites`, quit. It goes with `source`.
 */
export function app_menu(source: St.Widget, app: Shell.App, side: St.Side, manager: any, favorites: boolean): any {
    // GNOME reads showSingleWindows; its typings spell it without the s.
    const menu = new AppMenu(source, side, { favoritesSection: favorites, showSingleWindows: true } as any);
    menu.setApp(app);
    Main.uiGroup.add_child(menu.actor);
    manager.addMenu(menu);
    source.connect('destroy', () => menu.destroy());
    return menu;
}

/**
 * Lets `app` be dragged from `actor`: onto the taskbar to pin it or to move it there,
 * and, from the taskbar, onto the menu page to unpin it.
 */
export function drag_app(ext: Ext, actor: St.Widget, app: Shell.App, from_taskbar: boolean) {
    (actor as any)._delegate = {
        app,
        from_taskbar,
        getDragActor: () => app.create_icon_texture(ICON_SIZE),
        getDragActorSource: () => actor,
    };
    const draggable = DND.makeDraggable(actor, {});
    let dragging = false;
    draggable.connect('drag-begin', () => {
        dragging = true;
        ext.bottom_panel?.begin_drag();
    });
    // Also emitted after a cancelled drag.
    draggable.connect('drag-end', () => {
        dragging = false;
        ext.bottom_panel?.end_drag();
    });
    // GNOME 48 drops the handlers above if the actor goes during the drag, e.g. while it
    // slides back; drag-end would never come.
    actor.connect('destroy', () => {
        if (dragging) ext.bottom_panel?.end_drag();
    });
}

/** The bottom panel. Owned by `Ext` as `ext.bottom_panel`. */
export class BottomPanel {
    private ext: Ext;
    private host: St.Widget | null = null; // Reaches from the screen edge to the box's top; its size is the strut
    private box: St.Widget | null = null;
    private tasks: St.BoxLayout | null = null;
    private apps: Shell.App[] = []; // In the taskbar, in its order
    private buttons = new Map<Shell.App, St.Button>();
    private menu_button: St.Button | null = null;
    private menus: any = null; // PopupMenuManager of the taskbar's app menus
    private activities_visible = false;
    // Where the clock was in GNOME's top bar; another extension may have moved it.
    private clock_parent: St.Widget | null = null;
    private clock_next: St.Widget | null = null; // The item after it, if any
    private styles = new Map<St.Widget, string | null>(); // GNOME's top bar buttons here, and their own inline style
    private fill_id = 0;
    private fill_later = false; // A fill waits for an app menu to close or a drag to end
    private dragging = false; // An app is dragged, from the taskbar or the menu page
    private placeholder: St.Widget | null = null; // The gap where a dragged app would go
    // The favorite the gap is before; null: after the last one; undefined: no gap.
    private drop_next: Shell.App | null | undefined = undefined;
    // Closes the gap once a drag leaves the taskbar.
    private drag_monitor = {
        dragMotion: (event: any) => {
            if (!this.tasks?.contains(event.targetActor)) this.close_gap();
            return DND.DragMotionResult.CONTINUE;
        },
    };

    constructor(ext: Ext) {
        this.ext = ext;
    }

    enable() {
        this.set_enabled(this.ext.settings.bottom_panel());
    }

    disable() {
        this.set_enabled(false);
    }

    /** Shows the panel in place of GNOME's top bar, or gives the top bar back. */
    set_enabled(enabled: boolean) {
        if (enabled === !!this.host) return;
        // A menu of GNOME's top bar items, e.g. Quick Settings with the switch that turns
        // Lattice off, would stay where its button was; it closes first.
        (Main.panel as any).menuManager.activeMenu?.close(BoxPointer.PopupAnimation.NONE);
        if (enabled) this.show();
        else this.hide();
    }

    /** Keeps the panel above the menu page `page`, as GNOME's top bar is. */
    raise_above(page: St.Widget) {
        if (this.host) Main.layoutManager.uiGroup.set_child_above_sibling(this.host, page);
    }

    /** Places the panel at the bottom edge of the primary monitor, inset by the outer gap. */
    place() {
        const monitor = Main.layoutManager.primaryMonitor;
        if (!monitor || !this.host || !this.box) return;
        // As with the permanent miniature column: tiling puts the outer gap above the strut.
        const gap = this.ext.gap_outer;
        const height = HEIGHT * this.ext.dpi;
        this.host.set_position(monitor.x, monitor.y + monitor.height - height - gap);
        this.host.set_size(monitor.width, height + gap);
        this.box.set_position(gap, 0);
        this.box.set_size(monitor.width - 2 * gap, height);
    }

    private show() {
        const panel = Main.panel as any;
        const panel_box = Main.layoutManager.panelBox;
        // A hidden top bar would still reserve its space; only tracked chrome does.
        Main.layoutManager.untrackChrome(panel_box);
        panel_box.hide();
        // The menu button replaces it.
        const activities = panel.statusArea.activities?.container;
        this.activities_visible = activities?.visible ?? false;
        activities?.hide();

        this.host = new St.Widget();
        this.box = window_box(this.ext);
        this.box.layout_manager = new Clutter.BinLayout();
        this.host.add_child(this.box);

        // Named like GNOME's top bar, so the theme styles the items moved here as there.
        // stylesheet.css changes their hover to fill the panel's height.
        const bar = new St.BoxLayout({
            name: 'panel',
            style_class: 'lattice-bottom-panel',
            // Clutter only passes events to reactive actors; the keyboard navigation of
            // Ctrl+Alt+Tab listens on the bar.
            reactive: true,
            style: `background-color: transparent; box-shadow: none; height: ${HEIGHT}px;`,
            x_expand: true,
            y_expand: true,
        });
        this.box.add_child(bar);
        // Escape gives the focus back to the windows, as in GNOME's top bar.
        bar.connect('key-press-event', (_actor: St.BoxLayout, event: Clutter.Event) => {
            if (event.get_key_symbol() !== Clutter.KEY_Escape) return Clutter.EVENT_PROPAGATE;
            global.display.focus_default_window(event.get_time());
            return Clutter.EVENT_STOP;
        });
        // Reachable with Ctrl+Alt+Tab, like GNOME's top bar, which GNOME skips while it is
        // hidden. Destroying the bar removes it again.
        Main.ctrlAltTabManager.addGroup(bar, _('Panel'), 'shell-focus-top-bar-symbolic',
            { sortGroup: CtrlAltTab.SortGroup.TOP });

        this.menu_button = new St.Button({
            style_class: 'panel-button lattice-taskbar-button',
            style: this.radius(),
            can_focus: true,
            accessible_name: _('Menu'),
            visible: this.ext.settings.bottom_panel_menu_button(),
            child: new St.Icon({ icon_name: 'view-app-grid-symbolic', icon_size: ICON_SIZE }),
        });
        this.menu_button.connect('clicked', () => this.ext.menu?.toggle());
        this.tasks = new St.BoxLayout({ x_expand: true });
        this.menus = new PopupMenuManager(this.tasks);
        (this.tasks as any)._delegate = {
            handleDragOver: (source: any, _actor: Clutter.Actor, x: number) => this.drag_over(source, x),
            acceptDrop: (source: any) => this.drop(source),
        };
        const scroll = new St.ScrollView({
            style_class: 'lattice-taskbar',
            hscrollbar_policy: St.PolicyType.EXTERNAL,
            vscrollbar_policy: St.PolicyType.NEVER,
            x_expand: true,
            child: this.tasks,
        });
        // St.ScrollView turns the wheel into vertical scrolling only, so scroll sideways here.
        scroll.connect('scroll-event', (_actor: St.ScrollView, event: Clutter.Event) => {
            if (event.get_flags() & Clutter.EventFlags.FLAG_POINTER_EMULATED) return Clutter.EVENT_STOP;
            const adjustment = scroll.hadjustment;
            const direction = event.get_scroll_direction();
            if (direction === Clutter.ScrollDirection.SMOOTH) {
                const [dx, dy] = event.get_scroll_delta();
                adjustment.adjust_for_scroll_event(dx + dy);
            } else if (direction === Clutter.ScrollDirection.UP || direction === Clutter.ScrollDirection.LEFT) {
                adjustment.value -= adjustment.step_increment;
            } else {
                adjustment.value += adjustment.step_increment;
            }
            return Clutter.EVENT_STOP;
        });

        bar.add_child(this.menu_button);
        for (const child of [panel._leftBox, scroll, panel._centerBox, panel._rightBox]) {
            child.get_parent()?.remove_child(child);
            bar.add_child(child);
        }
        // The clock goes to the right of the tray icons, before Quick Settings.
        const clock = panel.statusArea.dateMenu.container;
        const quick_settings = panel.statusArea.quickSettings.container;
        this.clock_parent = clock.get_parent();
        this.clock_next = clock.get_next_sibling();
        this.clock_parent!.remove_child(clock);
        quick_settings.get_parent().insert_child_below(clock, quick_settings);
        // Their corners follow the radius setting, like the panel's own buttons; also of
        // buttons that extensions add later.
        for (const box of [panel._leftBox, panel._centerBox, panel._rightBox]) {
            for (const container of box.get_children()) this.style_button(container);
            box.connectObject('child-added', (_box: St.Widget, container: St.Widget) => this.style_button(container), this);
        }

        Main.layoutManager.addChrome(this.host, { affectsStruts: true, trackFullscreen: true });
        // Where GNOME's top bar is: below modal dialogs, the on-screen keyboard and the lock screen.
        Main.layoutManager.uiGroup.set_child_below_sibling(this.host, (Main.layoutManager as any).modalDialogGroup);
        this.place();
        this.fill_tasks();

        const queue_fill = () => this.queue_fill();
        Shell.AppSystem.get_default().connectObject(
            'app-state-changed', queue_fill,
            'installed-changed', queue_fill,
            this,
        );
        AppFavorites.getAppFavorites().connectObject('changed', queue_fill, this);
        Shell.WindowTracker.get_default().connectObject('notify::focus-app', queue_fill, this);
        Main.layoutManager.connectObject('monitors-changed', () => this.place(), this);
        this.ext.settings.ext.connectObject('changed::bottom-panel-menu-button', () => {
            this.menu_button!.visible = this.ext.settings.bottom_panel_menu_button();
        }, this);
    }

    /** Gives the box and all buttons the current radius setting. */
    restyle() {
        if (!this.box) return;
        // As window_box() styles it.
        this.box.set_style(`padding: 0; ${this.radius()}`);
        this.menu_button!.set_style(this.radius());
        const panel = Main.panel as any;
        for (const box of [panel._leftBox, panel._centerBox, panel._rightBox]) {
            for (const container of box.get_children()) this.style_button(container);
        }
        for (const button of this.buttons.values()) button.set_style(this.radius());
    }

    private radius(): string {
        return `border-radius: ${this.ext.settings.active_hint_border_radius()}px;`;
    }

    /** Gives the button in a container of GNOME's top bar the radius of the panel's buttons. */
    private style_button(container: St.Widget) {
        const button = container.get_first_child() as St.Widget | null;
        if (!button) return;
        if (!this.styles.has(button)) {
            this.styles.set(button, button.get_style());
            button.connect('destroy', () => this.styles.delete(button));
        }
        button.set_style(`${this.styles.get(button) ?? ''} ${this.radius()}`);
    }

    private hide() {
        Shell.AppSystem.get_default().disconnectObject(this);
        AppFavorites.getAppFavorites().disconnectObject(this);
        Shell.WindowTracker.get_default().disconnectObject(this);
        Main.layoutManager.disconnectObject(this);
        this.ext.settings.ext.disconnectObject(this);
        if (this.fill_id) {
            later_remove(this.fill_id);
            this.fill_id = 0;
        }
        this.fill_later = false;
        this.close_gap();

        // Back in the order GNOME's top bar has them.
        const panel = Main.panel as any;
        for (const child of [panel._leftBox, panel._centerBox, panel._rightBox]) {
            child.disconnectObject(this);
            for (const container of child.get_children()) {
                const button = container.get_first_child();
                if (this.styles.has(button)) button.set_style(this.styles.get(button));
            }
            child.get_parent()?.remove_child(child);
            panel.add_child(child);
        }
        this.styles.clear();
        const clock = panel.statusArea.dateMenu.container;
        clock.get_parent().remove_child(clock);
        // Before the same item, so items added meanwhile stay on their side.
        // (Asking the item itself would fail if it was destroyed meanwhile.)
        if (this.clock_parent!.get_children().includes(this.clock_next!)) this.clock_parent!.insert_child_below(clock, this.clock_next);
        else this.clock_parent!.add_child(clock);
        this.clock_parent = null;
        this.clock_next = null;
        // Another extension may have hidden it already.
        if (panel.statusArea.activities) panel.statusArea.activities.container.visible = this.activities_visible;

        Main.layoutManager.removeChrome(this.host!);
        this.host!.destroy();
        this.host = null;
        this.box = null;
        this.tasks = null;
        this.apps = [];
        this.buttons.clear();
        this.menu_button = null;
        this.menus = null;

        const panel_box = Main.layoutManager.panelBox;
        panel_box.show();
        // As GNOME adds it in layout.js.
        Main.layoutManager.trackChrome(panel_box, { affectsStruts: true, trackFullscreen: true });
    }

    private queue_fill() {
        if (this.fill_id) return;
        // Coalesces bursts of signals, and lets an app menu that caused one close first.
        this.fill_id = later_add(Meta.LaterType.BEFORE_REDRAW, () => {
            this.fill_id = 0;
            // Removing a button would destroy its open app menu under the pointer, or the
            // dragged button, and moving buttons would move the gap of a drag; wait until the
            // menu closes or the drag ends.
            if (this.menus.activeMenu || this.dragging) this.fill_later = true;
            else this.fill_tasks();
            return GLib.SOURCE_REMOVE;
        });
    }

    /**
     * Updates the taskbar, like GNOME's dash: the favorites, then the other running apps.
     * Buttons of apps that stay are kept, with their key focus and hover.
     */
    private fill_tasks() {
        if (!this.tasks) return;
        const favorites = AppFavorites.getAppFavorites().getFavorites();
        const running = Shell.AppSystem.get_default().get_running().filter((app) => !favorites.includes(app));
        // GNOME lists the last used first; the shown ones keep their place, new ones go last.
        const staying = this.apps.filter((app) => running.includes(app));
        this.apps = [...favorites, ...staying, ...running.filter((app) => !staying.includes(app))];

        for (const [app, button] of this.buttons) {
            if (this.apps.includes(app)) continue;
            button.destroy();
            this.buttons.delete(app);
        }
        const focused = Shell.WindowTracker.get_default().focus_app;
        this.apps.forEach((app, index) => {
            let button = this.buttons.get(app);
            if (!button) {
                button = this.task(app);
                this.buttons.set(app, button);
                this.tasks!.add_child(button);
            }
            this.tasks!.set_child_at_index(button, index);
            button.checked = app === focused;
            // The running line, the last child of the button's content.
            button.child.get_last_child()!.opacity = app.state === Shell.AppState.STOPPED ? 0 : 255;
        });
    }

    private task(app: Shell.App): St.Button {
        const content = new St.Widget({ layout_manager: new Clutter.BinLayout(), y_expand: true });
        content.add_child(new St.Bin({
            child: app.create_icon_texture(ICON_SIZE),
            x_expand: true,
            y_expand: true,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        }));
        // A line as wide as the icon, at the bottom edge of the panel, shown while the app runs.
        content.add_child(new St.Widget({
            style_class: 'lattice-taskbar-running',
            x_expand: true,
            y_expand: true,
            y_align: Clutter.ActorAlign.END,
        }));

        const button = new St.Button({
            style_class: 'panel-button lattice-taskbar-button',
            style: this.radius(),
            can_focus: true,
            accessible_name: app.get_name(),
            // All three mouse buttons. St.Button's own click gesture takes every button, so a
            // second gesture for the middle or right button would lose against it. Written as
            // a number because St.ButtonMask's names differ between GNOME 48 and 51.
            button_mask: 0b111,
            child: content,
        });

        let menu: any = null;
        const open_menu = () => {
            if (!menu) {
                menu = app_menu(button, app, St.Side.BOTTOM, this.menus, true);
                menu.connect('open-state-changed', (_menu: any, open: boolean) => {
                    if (!open) this.fill_if_waiting();
                });
            }
            menu.open(BoxPointer.PopupAnimation.FULL);
        };
        drag_app(this.ext, button, app, true);

        button.connect('clicked', (_button: St.Button, clicked_button: number) => {
            if (clicked_button === Clutter.BUTTON_MIDDLE) {
                app.open_new_window(-1);
                Main.overview.hide();
            } else if (clicked_button === Clutter.BUTTON_SECONDARY) {
                open_menu();
            } else {
                this.activate(app);
            }
        });
        // Keyboard focus can land on a button scrolled out of view.
        button.connect('key-focus-in', () => {
            const adjustment = this.tasks!.hadjustment;
            const box = button.get_allocation_box();
            if (box.x1 < adjustment.value) adjustment.value = box.x1;
            else if (box.x2 > adjustment.value + adjustment.page_size) adjustment.value = box.x2 - adjustment.page_size;
        });
        return button;
    }

    private fill_if_waiting() {
        if (!this.fill_later || this.menus?.activeMenu || this.dragging) return;
        this.fill_later = false;
        this.queue_fill();
    }

    /**
     * While an app is dragged over the taskbar, opens a gap among the favorites where it
     * would go, as GNOME's dash does.
     */
    private drag_over(source: any, x: number): number {
        if (!(source?.app instanceof Shell.App)) return DND.DragMotionResult.CONTINUE;
        // Favorites added while a refill waits have no button yet.
        const shown = AppFavorites.getAppFavorites().getFavorites().filter((app) => this.buttons.has(app));
        const others = shown.filter((app) => app !== source.app);
        const index = others.filter((app) => {
            const box = this.buttons.get(app)!.get_allocation_box();
            return (box.x1 + box.x2) / 2 < x;
        }).length;
        const next = others[index] ?? null;

        if (!this.placeholder) {
            this.placeholder = new St.Bin({
                style_class: 'lattice-taskbar-button lattice-taskbar-drop',
                style: this.radius(),
                child: new St.Widget({ width: ICON_SIZE }),
            });
            DND.addDragMonitor(this.drag_monitor);
        }
        if (next !== this.drop_next) {
            this.drop_next = next;
            this.placeholder.get_parent()?.remove_child(this.placeholder);
            if (next) this.tasks!.insert_child_below(this.placeholder, this.buttons.get(next)!);
            else if (others.length > 0) this.tasks!.insert_child_above(this.placeholder, this.buttons.get(others[others.length - 1])!);
            else this.tasks!.insert_child_at_index(this.placeholder, 0);
        }
        // A dragged taskbar app keeps its button in place until the drop, so it shows where
        // it came from. Where it would stay, a gap beside that button would be one too many.
        this.placeholder.visible = index !== shown.indexOf(source.app);
        return AppFavorites.getAppFavorites().isFavorite(source.app.get_id())
            ? DND.DragMotionResult.MOVE_DROP
            : DND.DragMotionResult.COPY_DROP;
    }

    /** Pins the dropped app where the gap is, or moves it there if it is pinned already. */
    private drop(source: any): boolean {
        if (!(source?.app instanceof Shell.App) || !this.placeholder) return false;
        const next = this.drop_next;
        this.close_gap();
        const favorites = AppFavorites.getAppFavorites();
        const id = source.app.get_id();
        // GNOME counts positions in the stored list, which also holds favorites without a
        // button, e.g. uninstalled ones. -1 appends.
        const index = next ? global.settings.get_strv('favorite-apps').filter((other) => other !== id).indexOf(next.get_id()) : -1;
        // Without the notification that GNOME's addFavoriteAtPos() shows (48 to 51): the
        // drop shows the result already, and the banner disturbed the next drags.
        if (favorites.isFavorite(id)) favorites.moveFavoriteToPos(id, index);
        else (favorites as any)._addFavorite(id, index);
        return true;
    }

    begin_drag() {
        this.dragging = true;
    }

    end_drag() {
        this.dragging = false;
        this.close_gap();
        this.fill_if_waiting();
    }

    /** Closes the gap of a drag, after a drop, when the drag leaves the taskbar or ends. */
    private close_gap() {
        if (!this.placeholder) return;
        DND.removeDragMonitor(this.drag_monitor);
        this.placeholder.destroy();
        this.placeholder = null;
        this.drop_next = undefined;
    }

    /**
     * Starts the app, or brings its last used window up. If the app is focused already
     * and the menu page is not open, minimizes its only window, or cycles through its
     * windows.
     */
    private activate(app: Shell.App) {
        const windows = app.get_windows();
        if (windows.length === 0) {
            app.activate();
            // Leaves the menu page, as GNOME's dash leaves the overview; activateWindow() does too.
            Main.overview.hide();
            return;
        }
        // By the app rather than the window: a focused dialog of it is not among its windows.
        // From the menu page, the app's window comes up, which leaves the page.
        if (Shell.WindowTracker.get_default().focus_app !== app || this.ext.menu?.opened) Main.activateWindow(windows[0]);
        else if (windows.length === 1) windows[0].minimize();
        // GNOME lists the windows on the current workspace first and the longest unused last,
        // so this cycles through all of them.
        else Main.activateWindow(windows[windows.length - 1]);
    }
}
