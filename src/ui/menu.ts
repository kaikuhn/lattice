/**
 * Lattice's menu page. It replaces GNOME's overview: the Super key, the hot
 * corner, the Activities button, GNOME's overview shortcuts and a three-finger
 * swipe up all open it. The workspace slides up and the page follows it from
 * below; a swipe follows the fingers. On the left the page shows the workspace
 * miniatures, where they are on the workspace; on the right, in a box like a
 * tiled window, a search box and a grid of the installed apps. The eye button
 * beside the search box switches to choosing which apps the grid shows; the
 * search still finds the hidden ones. As in GNOME's app grid, the favorites are
 * left out while the bottom panel shows them: dragging an app onto the bottom panel's taskbar pins it, dragging it
 * from there back onto the page unpins it. Above and below the apps the search
 * sections in search/ show their results, e.g. a calculation or files.
 */

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as AppFavorites from 'resource:///org/gnome/shell/ui/appFavorites.js';
import * as Background from 'resource:///org/gnome/shell/ui/background.js';
import * as BoxPointer from 'resource:///org/gnome/shell/ui/boxpointer.js';
import * as DND from 'resource:///org/gnome/shell/ui/dnd.js';
import { PopupMenuManager } from 'resource:///org/gnome/shell/ui/popupMenu.js';
import { SwipeTracker } from 'resource:///org/gnome/shell/ui/swipeTracker.js';
import { gettext as _ } from 'resource:///org/gnome/shell/extensions/extension.js';
import type { Ext } from '../extension.js';
import { window_box } from './workspace_view.js';
import { later_add, later_remove } from '../utils/lib.js';
import { app_menu, drag_app } from './bottom_panel.js';
import type { SearchResult, SearchSection } from './search/section.js';
import { CalculatorSection } from './search/calculator.js';
import { FilesSection } from './search/files.js';

const SLIDE_TIME = 250; // ms
const SEARCH_WIDTH = 480; // At most
const TILE_SIZE = 128; // Width and height of an app button
const ICON_SIZE = 64;
const SPACING = 24;
const HIDDEN_OPACITY = 90; // Of a hidden app while choosing the apps shown

/**
 * A thin line under a heading that fades out towards both ends. St draws a gradient between two
 * colours only, so it is made of two halves.
 */
function separator(): St.BoxLayout {
    const line = new St.BoxLayout({ style_class: 'lattice-menu-separator', x_expand: true });
    line.add_child(new St.Widget({ style_class: 'lattice-menu-separator-left', x_expand: true }));
    line.add_child(new St.Widget({ style_class: 'lattice-menu-separator-right', x_expand: true }));
    return line;
}

/** A block of the page: a heading, a line below it and the content. */
function block(heading: string, content: St.Widget): St.BoxLayout {
    const box = new St.BoxLayout({ orientation: Clutter.Orientation.VERTICAL, x_expand: true });
    box.add_child(new St.Label({ text: heading, style_class: 'lattice-menu-heading' }));
    box.add_child(separator());
    box.add_child(content);
    return box;
}

/** A search section's block on the page and the results it shows. */
interface Shown {
    block: St.BoxLayout;
    body: St.BoxLayout; // The rows
    results: SearchResult[];
    text: string; // The search text the results are for
}

/** The menu page. Owned by `Ext` as `ext.menu`. */
export class Menu {
    private ext: Ext;
    private page: St.Widget | null = null; // Covers the monitor and holds the keyboard
    private sheet: St.Widget | null = null; // Background, search and grid; slides with the workspace
    private miniatures: St.Widget | null = null; // Stays in place and fades in; not set while the column is permanent
    private grab: any = null;
    private entry: St.Entry | null = null;
    private grid: St.Widget | null = null;
    private columns = 1;
    private apps: Shell.App[] = [];
    private shown: Shell.App[] = []; // The apps in the grid, in order
    private editing = false; // Clicking an app toggles whether the grid shows it
    private menus: any = null; // PopupMenuManager of the apps' menus
    private fill_id = 0;
    private fill_after_menu = false;
    private target = 0; // Where the page is heading
    private sections: SearchSection[] = []; // In the order shown, above and below the grid
    private results = new Map<SearchSection, Shown>(); // While the page exists
    private search: Gio.Cancellable | null = null; // Cancels the running search
    private swipe: any = null;
    private gnome_swipe_enabled = true;

    constructor(ext: Ext) {
        this.ext = ext;
    }

    enable() {
        this.sections = [new CalculatorSection(), new FilesSection()];

        // GNOME's overview has its own three-finger swipe; it would open the overview.
        const gnome_swipe = (Main.overview as any)._swipeTracker;
        if (gnome_swipe) {
            this.gnome_swipe_enabled = gnome_swipe.enabled;
            gnome_swipe.enabled = false;
        }

        this.swipe = new SwipeTracker(
            global.stage,
            Clutter.Orientation.VERTICAL,
            Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW,
            { allowDrag: false, allowScroll: false },
        );
        this.swipe.orientation = Clutter.Orientation.VERTICAL;
        this.swipe.connect('begin', (tracker: any) => {
            const monitor = Main.layoutManager.primaryMonitor;
            if (!monitor) return;
            this.build();
            // A swipe may catch the page mid-animation; it continues from where the page is.
            const sheet = this.sheet!;
            sheet.remove_all_transitions();
            this.miniatures?.remove_all_transitions();
            global.window_group.remove_all_transitions();
            const progress = 1 - sheet.translation_y / sheet.height;
            this.set_progress(progress);
            tracker.confirmSwipe(monitor.height, [0, 1], progress, this.target);
        });
        this.swipe.connect('update', (_tracker: any, progress: number) => this.set_progress(progress));
        this.swipe.connect('end', (_tracker: any, duration: number, progress: number) => {
            this.animate(progress, duration);
        });
    }

    disable() {
        this.swipe?.destroy();
        this.swipe = null;
        const gnome_swipe = (Main.overview as any)._swipeTracker;
        if (gnome_swipe) gnome_swipe.enabled = this.gnome_swipe_enabled;
        this.close(false);
        for (const section of this.sections) section.destroy?.();
        this.sections = [];
    }

    /** Whether the page is open or opening. */
    get opened(): boolean {
        return this.target === 1;
    }

    toggle() {
        if (this.opened) this.close();
        else this.open();
    }

    open() {
        // GNOME's overview can still be up from the login animation, which does not go
        // through show(); leaving it is what the user asked for then.
        if (Main.overview.visible) {
            Main.overview.hide();
            return;
        }
        if (!Main.layoutManager.primaryMonitor) return;
        this.build();
        this.animate(1, SLIDE_TIME);
    }

    close(animate = true) {
        if (!this.page) return;
        this.animate(0, animate ? SLIDE_TIME : 0);
    }

    /** Creates the page with its sheet below the screen; the progress decides how far it is in. */
    private build() {
        if (this.page) return;
        const monitor = Main.layoutManager.primaryMonitor!;

        this.page = new St.Widget({
            reactive: true,
            x: monitor.x,
            y: monitor.y,
            width: monitor.width,
            height: monitor.height,
        });
        // Below the panels, which stay on top as in GNOME's overview.
        Main.layoutManager.uiGroup.add_child(this.page);
        Main.layoutManager.uiGroup.set_child_below_sibling(this.page, Main.layoutManager.panelBox);
        this.ext.bottom_panel?.raise_above(this.page);

        this.sheet = new St.Widget({ width: monitor.width, height: monitor.height });
        this.page.add_child(this.sheet);
        this.miniatures = this.ext.workspace_view?.show_in_menu(this.page) ?? null;

        const background = new Clutter.Actor({ width: monitor.width, height: monitor.height });
        this.sheet.add_child(background);
        const bg_manager = new Background.BackgroundManager({
            container: background,
            monitorIndex: monitor.index,
            controlPosition: false,
            vignette: false,
        });
        this.page.connect('destroy', () => bg_manager.destroy());
        // The search and the grid sit in a box placed like a tiled window beside the miniatures.
        const area = global.workspace_manager.get_active_workspace().get_work_area_for_monitor(monitor.index);
        const column = this.ext.workspace_view?.column_box(monitor);
        const left = column ? column.x + column.width + this.ext.gap_outer : area.x - monitor.x + this.ext.gap_outer;
        const top = area.y - monitor.y + this.ext.gap_outer;
        const box = window_box(this.ext);
        box.set_position(left, top);
        box.set_size(area.x - monitor.x + area.width - this.ext.gap_outer - left, area.y - monitor.y + area.height - this.ext.gap_outer - top);
        this.sheet.add_child(box);
        // Unpins an app dragged here from the taskbar.
        const unpinned = (source: any) => source?.from_taskbar && AppFavorites.getAppFavorites().isFavorite(source.app.get_id());
        (box as any)._delegate = {
            handleDragOver: (source: any) => unpinned(source) ? DND.DragMotionResult.MOVE_DROP : DND.DragMotionResult.CONTINUE,
            acceptDrop: (source: any) => {
                if (!unpinned(source)) return false;
                // Without GNOME's notification, as the taskbar pins without it.
                (AppFavorites.getAppFavorites() as any)._removeFavorite(source.app.get_id());
                return true;
            },
        };
        this.menus = new PopupMenuManager(this.page);
        AppFavorites.getAppFavorites().connectObject('changed', () => this.queue_fill(), this.page);

        const width = box.width - 2 * SPACING;
        const search_width = Math.min(SEARCH_WIDTH, width);
        this.entry = new St.Entry({
            style_class: 'search-entry',
            hint_text: _('Type to search'),
            can_focus: true,
            track_hover: true,
            x: SPACING + Math.round((width - search_width) / 2),
            y: SPACING,
            width: search_width,
        });
        this.entry.set_primary_icon(new St.Icon({ style_class: 'search-entry-icon', icon_name: 'edit-find-symbolic' }));
        this.entry.clutter_text.connect('text-changed', () => {
            this.fill_grid();
            this.search_sections();
        });
        // Enter takes the first result: above the grid, in the grid, or below it.
        this.entry.clutter_text.connect('activate', () => {
            const above = this.first_result(true);
            const below = this.first_result(false);
            if (above) this.activate(above);
            else if (this.shown.length > 0) this.launch(this.shown[0]);
            else if (below) this.activate(below);
        });
        box.add_child(this.entry);

        const eye = new St.Button({
            style_class: 'lattice-app',
            can_focus: true,
            toggle_mode: true,
            child: new St.Icon({ icon_name: 'view-reveal-symbolic', icon_size: 16 }),
            accessible_name: _('Choose the apps shown'),
            x: box.width - SPACING - this.entry.height,
            y: SPACING,
            width: this.entry.height,
            height: this.entry.height,
        });
        eye.connect('notify::checked', () => {
            this.editing = eye.checked;
            this.fill_grid();
        });
        box.add_child(eye);

        const grid_top = SPACING + this.entry.height + SPACING;
        this.columns = Math.max(1, Math.floor(width / TILE_SIZE));
        this.grid = new St.Widget({ layout_manager: new Clutter.GridLayout() });
        const content = new St.Viewport({ layout_manager: new Clutter.BoxLayout({ orientation: Clutter.Orientation.VERTICAL }) });
        const apps = block(_('Applications'), this.grid);
        content.add_child(apps);
        for (const section of this.sections) {
            const body = new St.BoxLayout({ orientation: Clutter.Orientation.VERTICAL });
            const section_block = block(section.heading, body);
            section_block.visible = false;
            if (section.above) content.insert_child_below(section_block, apps);
            else content.add_child(section_block);
            this.results.set(section, { block: section_block, body, results: [], text: '' });
        }
        const scroll = new St.ScrollView({
            style_class: 'lattice-app-grid',
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            // A scrollbar beside the grid would take its width from the grid, which then
            // no longer fits and can be scrolled sideways.
            overlay_scrollbars: true,
            x: SPACING + Math.round((width - this.columns * TILE_SIZE) / 2),
            y: grid_top,
            width: this.columns * TILE_SIZE,
            height: box.height - grid_top - SPACING,
            child: content,
        });
        box.add_child(scroll);

        // Escape first clears the search, then closes the page.
        this.page.connect('key-press-event', (_actor: Clutter.Actor, event: Clutter.Event) => {
            if (event.get_key_symbol() !== Clutter.KEY_Escape) return Clutter.EVENT_PROPAGATE;
            if (this.entry!.text) this.entry!.text = '';
            else this.close();
            return Clutter.EVENT_STOP;
        });

        const app_system = Shell.AppSystem.get_default();
        this.apps = app_system.get_installed()
            .filter((info) => info.should_show())
            .map((info) => app_system.lookup_app(info.get_id()!))
            .filter((app): app is Shell.App => app !== null)
            .sort((a, b) => a.get_name().localeCompare(b.get_name()));
        this.fill_grid();

        // Active-hint borders are not part of the workspace and would stay behind.
        this.ext.borders.hide_all_borders(true);
        this.set_progress(0);
    }

    /**
     * Shows the apps not hidden, or those matching the search, with GNOME's app search.
     * While choosing the apps shown, the hidden ones are shown faded.
     */
    private fill_grid() {
        const hidden = this.ext.settings.menu_hidden_apps();
        // They are in the taskbar instead, if it is there.
        const favorites = this.ext.settings.bottom_panel() ? AppFavorites.getAppFavorites().getFavorites() : [];
        const text = this.entry!.text.trim();
        if (text) {
            const app_system = Shell.AppSystem.get_default();
            this.shown = Shell.AppSystem.search(text).flat()
                .map((id) => app_system.lookup_app(id))
                .filter((app): app is Shell.App => app !== null && app.app_info?.should_show() !== false);
        } else if (this.editing) {
            this.shown = this.apps.filter((app) => !favorites.includes(app));
        } else {
            this.shown = this.apps.filter((app) => !favorites.includes(app) && !hidden.includes(app.get_id()));
        }

        const grid = this.grid!;
        grid.destroy_all_children();
        const layout = grid.layout_manager as Clutter.GridLayout;
        this.shown.forEach((app, i) => {
            const tile = this.tile(app);
            if (this.editing && hidden.includes(app.get_id())) tile.opacity = HIDDEN_OPACITY;
            layout.attach(tile, i % this.columns, Math.floor(i / this.columns), 1, 1);
        });
        const apps = grid.get_parent()!;
        apps.visible = this.shown.length > 0;
        // The heading and its line tell the apps apart from other results, so only while searching.
        for (const child of apps.get_children()) if (child !== grid) child.visible = text !== '';
    }

    /**
     * Refills the grid after the favorites changed, once the drop or the menu item that
     * changed them is done: refilling destroys the tiles, also a dragged one or the one
     * with the open menu. Waits until an open menu closes, as the taskbar does.
     */
    private queue_fill() {
        if (this.fill_id) return;
        this.fill_id = later_add(Meta.LaterType.BEFORE_REDRAW, () => {
            this.fill_id = 0;
            if (this.menus.activeMenu) this.fill_after_menu = true;
            else this.fill_grid();
            return GLib.SOURCE_REMOVE;
        });
    }

    private tile(app: Shell.App): St.Button {
        const box = new St.BoxLayout({ orientation: Clutter.Orientation.VERTICAL, x_expand: true });
        box.add_child(app.create_icon_texture(ICON_SIZE));
        const label = new St.Label({ text: app.get_name(), style_class: 'lattice-app-label', x_align: Clutter.ActorAlign.CENTER });
        label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        box.add_child(label);

        const button = new St.Button({
            style_class: 'lattice-app',
            can_focus: true,
            width: TILE_SIZE,
            height: TILE_SIZE,
            // All three mouse buttons, for the right click; see the taskbar's buttons.
            button_mask: 0b111,
            child: box,
        });
        let menu: any = null;
        button.connect('clicked', (_button: St.Button, clicked_button: number) => {
            if (clicked_button === Clutter.BUTTON_SECONDARY) {
                if (!menu) {
                    // Pinning only shows in the taskbar; GNOME's dash is gone with its overview.
                    menu = app_menu(button, app, St.Side.LEFT, this.menus, this.ext.settings.bottom_panel());
                    menu.connect('open-state-changed', (_menu: any, open: boolean) => {
                        if (open || !this.fill_after_menu) return;
                        this.fill_after_menu = false;
                        this.queue_fill();
                    });
                }
                menu.open(BoxPointer.PopupAnimation.FULL);
            } else {
                if (this.editing) this.toggle_hidden(app);
                else this.launch(app);
            }
        });
        drag_app(this.ext, button, app, false);
        return button;
    }

    private toggle_hidden(app: Shell.App) {
        const hidden = this.ext.settings.menu_hidden_apps();
        const id = app.get_id();
        this.ext.settings.set_menu_hidden_apps(hidden.includes(id) ? hidden.filter((h) => h !== id) : [...hidden, id]);
        this.fill_grid();
    }

    /** Asks every search section; each shows its results as soon as it has them. */
    private search_sections() {
        this.search?.cancel();
        const search = new Gio.Cancellable();
        this.search = search;
        const text = this.entry!.text.trim();
        for (const [section, shown] of this.results) this.show_section(section, shown, text, search);
    }

    /** The previous results stay until the new ones are there, so a slow section does not flicker while typing. */
    private async show_section(section: SearchSection, shown: Shown, text: string, search: Gio.Cancellable) {
        const results = text ? await section.search(text, search) : [];
        if (search.is_cancelled()) return;
        shown.results = results;
        shown.text = text;
        shown.body.destroy_all_children();
        for (const result of results) shown.body.add_child(this.row(result));
        shown.block.visible = results.length > 0;
    }

    /** Skips results still shown for an earlier search text, while the section searches anew. */
    private first_result(above: boolean): SearchResult | undefined {
        const text = this.entry!.text.trim();
        for (const [section, shown] of this.results) {
            if (section.above === above && shown.text === text && shown.results.length > 0) return shown.results[0];
        }
        return undefined;
    }

    /**
     * A search result: icon, name and a line below it, as in GNOME's list results.
     * It spans the full width, left-aligned, as a button only sized to its text
     * would be centered.
     */
    private row(result: SearchResult): St.Widget {
        const box = new St.BoxLayout({ style_class: 'lattice-menu-row-box', x_expand: true, x_align: Clutter.ActorAlign.FILL });
        if (result.icon) box.add_child(result.icon);
        const text = new St.BoxLayout({ orientation: Clutter.Orientation.VERTICAL, x_expand: true, y_align: Clutter.ActorAlign.CENTER });
        text.add_child(new St.Label({ text: result.name, x_align: Clutter.ActorAlign.START }));
        if (result.description) {
            const label = new St.Label({ text: result.description, style_class: 'lattice-menu-row-description', x_align: Clutter.ActorAlign.START });
            label.clutter_text.ellipsize = Pango.EllipsizeMode.MIDDLE;
            text.add_child(label);
        }
        box.add_child(text);

        const button = new St.Button({
            style_class: 'lattice-app lattice-menu-row',
            can_focus: true,
            x_expand: true,
            x_align: Clutter.ActorAlign.FILL,
            child: box,
        });
        button.connect('clicked', () => this.activate(result));
        if (!result.secondary) return button;

        const secondary = result.secondary;
        const row = new St.BoxLayout({ x_expand: true });
        row.add_child(button);
        const extra = new St.Button({
            style_class: 'lattice-app lattice-menu-row',
            can_focus: true,
            accessible_name: secondary.accessible_name,
            child: new St.Icon({ icon_name: secondary.icon_name, icon_size: 16 }),
        });
        extra.connect('clicked', () => {
            secondary.activate();
            this.close();
        });
        row.add_child(extra);
        return row;
    }

    /** Runs a search result: it either closes the page or gives a new search text. */
    private activate(result: SearchResult) {
        const text = result.activate();
        if (typeof text !== 'string') {
            this.close();
            return;
        }
        const entry = this.entry!;
        entry.text = text;
        entry.clutter_text.set_cursor_position(-1);
        entry.grab_key_focus();
    }

    private launch(app: Shell.App) {
        app.activate();
        this.close();
    }

    /**
     * The workspace slides up by the page's height, the sheet follows it from below.
     * The miniatures stay where they are and fade in, unless they are always shown.
     */
    private set_progress(progress: number) {
        const height = this.sheet!.height;
        this.sheet!.translation_y = height * (1 - progress);
        global.window_group.translation_y = -height * progress;
        if (this.miniatures) this.miniatures.opacity = Math.round(255 * progress);
    }

    /**
     * Moves the page to `target` (0 or 1). On its way in it takes the keyboard right
     * away, so typing straight after Super reaches the search; once closed it is
     * destroyed and the workspace is back in place.
     */
    private animate(target: number, duration: number) {
        const page = this.page!;
        const sheet = this.sheet!;
        this.target = target;
        if (target === 1) this.take_grab();
        else this.ungrab();

        const height = sheet.height;
        const done = () => {
            if (target === 0 && this.page === page) this.destroy();
        };

        if (duration === 0) {
            this.set_progress(target);
            done();
            return;
        }

        const mode = Clutter.AnimationMode.EASE_OUT_CUBIC;
        (global.window_group as any).ease({ translation_y: -height * target, duration, mode });
        if (this.miniatures) (this.miniatures as any).ease({ opacity: 255 * target, duration, mode });
        (sheet as any).ease({
            translation_y: height * (1 - target),
            duration,
            mode,
            onStopped: (finished: boolean) => {
                if (finished) done();
            },
        });
    }

    /**
     * In overview mode, so the Super key and GNOME's overview shortcuts still reach the page.
     * On the stage, as GNOME's overview does: a grab on the page would keep touchpad
     * swipes from the swipe tracker on the stage, and the page could not be swiped down.
     */
    private take_grab() {
        if (this.grab) return;
        this.grab = Main.pushModal(global.stage, { actionMode: Shell.ActionMode.OVERVIEW });
        this.entry!.grab_key_focus();
    }

    private ungrab() {
        if (!this.grab) return;
        Main.popModal(this.grab);
        this.grab = null;
    }

    private destroy() {
        if (this.fill_id) later_remove(this.fill_id);
        this.fill_id = 0;
        this.fill_after_menu = false;
        this.search?.cancel();
        this.search = null;
        global.window_group.remove_all_transitions();
        global.window_group.translation_y = 0;
        this.ext.workspace_view?.hide_from_menu();
        this.miniatures = null;
        this.page?.destroy();
        this.page = null;
        this.sheet = null;
        this.entry = null;
        this.grid = null;
        this.menus = null;
        this.results.clear();
        this.apps = [];
        this.shown = [];
        this.editing = false;
        this.ext.borders.show_border_on_focused();
    }
}
