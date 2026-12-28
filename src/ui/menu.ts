/**
 * Lattice's menu page. It replaces GNOME's overview: the Super key, the hot
 * corner, the Activities button, GNOME's overview shortcuts and a three-finger
 * swipe up all open it. The workspace slides up and the page follows it from
 * below; a swipe follows the fingers. On the left the page shows the workspace
 * miniatures, where they are on the workspace; on the right a search box and a
 * grid of the installed apps.
 */

import Clutter from 'gi://Clutter';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Background from 'resource:///org/gnome/shell/ui/background.js';
import { SwipeTracker } from 'resource:///org/gnome/shell/ui/swipeTracker.js';
import { gettext as _ } from 'resource:///org/gnome/shell/extensions/extension.js';
import type { Ext } from '../extension.js';

const SLIDE_TIME = 250; // ms
const SEARCH_WIDTH = 480; // At most
const TILE_SIZE = 128; // Width and height of an app button
const ICON_SIZE = 64;
const SPACING = 24;

/** The menu page. Owned by `Ext` as `ext.menu`. */
export class Menu {
    private ext: Ext;
    private page: St.Widget | null = null; // Covers the monitor and holds the keyboard
    private sheet: St.Widget | null = null; // Background, search and grid; slides with the workspace
    private miniatures: St.Widget | null = null; // Stays in place, as on the workspace
    private fade = false; // Whether the miniatures fade in; not when they are always shown
    private grab: any = null;
    private entry: St.Entry | null = null;
    private grid: St.Viewport | null = null;
    private columns = 1;
    private apps: Shell.App[] = [];
    private shown: Shell.App[] = []; // The apps in the grid, in order
    private progress = 0; // 0: closed, 1: open
    private target = 0; // Where the page is heading
    private swipe: any = null;
    private gnome_swipe_enabled = true;

    constructor(ext: Ext) {
        this.ext = ext;
    }

    enable() {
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
            this.set_progress(1 - sheet.translation_y / sheet.height);
            tracker.confirmSwipe(monitor.height, [0, 1], this.progress, this.target);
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
    }

    toggle() {
        if (this.target === 1) this.close();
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
        // Below the panel, which stays on top as in GNOME's overview.
        Main.layoutManager.uiGroup.add_child(this.page);
        Main.layoutManager.uiGroup.set_child_below_sibling(this.page, Main.layoutManager.panelBox);

        this.sheet = new St.Widget({ width: monitor.width, height: monitor.height });
        this.page.add_child(this.sheet);
        this.miniatures = this.ext.workspace_view?.show_in_menu(this.page) ?? null;
        this.fade = !this.ext.settings.workspace_sidebar();

        const background = new Clutter.Actor({ width: monitor.width, height: monitor.height });
        this.sheet.add_child(background);
        const bg_manager = new Background.BackgroundManager({
            container: background,
            monitorIndex: monitor.index,
            controlPosition: false,
            vignette: false,
        });
        this.page.connect('destroy', () => bg_manager.destroy());
        this.sheet.add_child(new St.Widget({
            style_class: 'lattice-menu-shade',
            width: monitor.width,
            height: monitor.height,
        }));

        // The search and the grid use the space right of the miniatures, from their top to their bottom.
        const left = this.miniatures ? this.miniatures.x + this.miniatures.width + SPACING : SPACING;
        const top = this.miniatures ? this.miniatures.y : Main.layoutManager.panelBox.height + SPACING;
        const bottom = this.miniatures ? this.miniatures.y + this.miniatures.height : monitor.height - SPACING;
        const width = monitor.width - left - SPACING;
        const search_width = Math.min(SEARCH_WIDTH, width);
        this.entry = new St.Entry({
            style_class: 'search-entry',
            hint_text: _('Type to search'),
            can_focus: true,
            track_hover: true,
            x: left + Math.round((width - search_width) / 2),
            y: top,
            width: search_width,
        });
        this.entry.set_primary_icon(new St.Icon({ style_class: 'search-entry-icon', icon_name: 'edit-find-symbolic' }));
        this.entry.clutter_text.connect('text-changed', () => this.fill_grid());
        this.entry.clutter_text.connect('activate', () => {
            if (this.shown.length > 0) this.launch(this.shown[0]);
        });
        this.sheet.add_child(this.entry);

        const grid_top = top + this.entry.height + SPACING;
        this.columns = Math.max(1, Math.floor(width / TILE_SIZE));
        this.grid = new St.Viewport({ layout_manager: new Clutter.GridLayout() });
        const scroll = new St.ScrollView({
            style_class: 'lattice-app-grid',
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            x: left + Math.round((width - this.columns * TILE_SIZE) / 2),
            y: grid_top,
            width: this.columns * TILE_SIZE,
            height: bottom - grid_top,
            child: this.grid,
        });
        this.sheet.add_child(scroll);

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

    /** Shows all apps, or those matching the search, with GNOME's app search. */
    private fill_grid() {
        const text = this.entry!.text.trim();
        if (text) {
            const app_system = Shell.AppSystem.get_default();
            this.shown = Shell.AppSystem.search(text).flat()
                .map((id) => app_system.lookup_app(id))
                .filter((app): app is Shell.App => app !== null && app.app_info?.should_show() !== false);
        } else {
            this.shown = this.apps;
        }

        const grid = this.grid!;
        grid.destroy_all_children();
        const layout = grid.layout_manager as Clutter.GridLayout;
        this.shown.forEach((app, i) => {
            layout.attach(this.tile(app), i % this.columns, Math.floor(i / this.columns), 1, 1);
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
            child: box,
        });
        button.connect('clicked', () => this.launch(app));
        return button;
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
        this.progress = progress;
        this.sheet!.translation_y = height * (1 - progress);
        global.window_group.translation_y = -height * progress;
        if (this.miniatures && this.fade) this.miniatures.opacity = Math.round(255 * progress);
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
            this.progress = target;
            if (target === 0 && this.page === page) this.destroy();
        };

        if (duration === 0) {
            this.set_progress(target);
            done();
            return;
        }

        const mode = Clutter.AnimationMode.EASE_OUT_CUBIC;
        (global.window_group as any).ease({ translation_y: -height * target, duration, mode });
        if (this.miniatures && this.fade) (this.miniatures as any).ease({ opacity: 255 * target, duration, mode });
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
        if (this.grab || !this.page) return;
        this.grab = Main.pushModal(global.stage, { actionMode: Shell.ActionMode.OVERVIEW });
        this.entry!.grab_key_focus();
    }

    private ungrab() {
        if (!this.grab) return;
        Main.popModal(this.grab);
        this.grab = null;
    }

    private destroy() {
        this.ungrab();
        global.window_group.remove_all_transitions();
        global.window_group.translation_y = 0;
        this.ext.workspace_view?.hide_from_menu();
        this.miniatures = null;
        this.page?.destroy();
        this.page = null;
        this.sheet = null;
        this.entry = null;
        this.grid = null;
        this.apps = [];
        this.shown = [];
        this.progress = 0;
        this.target = 0;
        this.ext.borders.show_border_on_focused();
    }
}
