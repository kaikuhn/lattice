/**
 * Lattice's own workspace miniatures. Each miniature shows one workspace of the
 * primary monitor with clones of its windows at their real positions, so it
 * always matches the tiled desktop, unlike GNOME's overview, which lays windows
 * out on its own. Clicking a miniature switches to its workspace; dragging a
 * window onto another miniature moves the window there, and Lattice tiles it.
 *
 * The miniatures appear in a full-screen view toggled by a shortcut, and
 * optionally as a permanent column on the left of the desktop. That column
 * reserves its space (a strut), so tiled windows do not cover it.
 */

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Background from 'resource:///org/gnome/shell/ui/background.js';
import * as DND from 'resource:///org/gnome/shell/ui/dnd.js';
import type { Ext } from '../extension.js';

const VIEW_COLUMN_FRACTION = 0.2; // Width of the miniature column in the full view, of the monitor width
const SIDEBAR_FRACTION = 0.1; // Width of the permanent column, of the monitor width
const SPACING = 12;
const DND_SIZE = 256; // Largest side of a dragged window, as in GNOME's overview

const wom = (global as any).workspace_manager;

/**
 * GNOME 49 and later handle clicks with Clutter gestures. GNOME 48 has none, and
 * its drag code lets the button release through when no drag started.
 */
function on_click(actor: Clutter.Actor, callback: () => void) {
    const ClickGesture = (Clutter as any).ClickGesture;
    if (ClickGesture) {
        const gesture = new ClickGesture();
        gesture.connect('recognize', callback);
        actor.add_action(gesture);
    } else {
        actor.connect('button-release-event', (_actor: Clutter.Actor, event: Clutter.Event) => {
            if (event.get_button() !== Clutter.BUTTON_PRIMARY) return Clutter.EVENT_PROPAGATE;
            callback();
            return Clutter.EVENT_STOP;
        });
    }
}

/** Workspace miniatures. Owned by `Ext` as `ext.workspace_view`. */
export class WorkspaceView {
    private ext: Ext;
    private view: St.Widget | null = null;
    private grab: any = null;
    private sidebar: St.Widget | null = null;
    private tracked: any[] = []; // Workspaces and windows whose signals trigger an update
    private update_id = 0;
    private dragging = false;
    private update_after_drag = false;

    constructor(ext: Ext) {
        this.ext = ext;
    }

    enable() {
        wom.connectObject(
            'notify::n-workspaces', () => this.queue_update(),
            'active-workspace-changed', () => this.queue_update(),
            'workspaces-reordered', () => this.queue_update(),
            this,
        );
        (global as any).display.connectObject('restacked', () => this.queue_update(), this);
        Main.layoutManager.connectObject('monitors-changed', () => this.queue_update(), this);
        Main.overview.connectObject(
            'showing', () => this.sidebar_set_hidden(true),
            'hidden', () => this.sidebar_set_hidden(false),
            this,
        );

        this.set_sidebar(this.ext.settings.workspace_sidebar());
    }

    disable() {
        this.close();
        this.set_sidebar(false);
        wom.disconnectObject(this);
        (global as any).display.disconnectObject(this);
        Main.layoutManager.disconnectObject(this);
        Main.overview.disconnectObject(this);
        this.untrack();
        if (this.update_id) {
            GLib.source_remove(this.update_id);
            this.update_id = 0;
        }
    }

    toggle() {
        if (this.view) this.close();
        else this.open();
    }

    private open() {
        if (Main.overview.visible) Main.overview.hide();

        const monitor = Main.layoutManager.primaryMonitor;
        if (!monitor) return;

        this.view = new St.Widget({
            style_class: 'lattice-workspace-view',
            reactive: true,
            x: monitor.x,
            y: monitor.y,
            width: monitor.width,
            height: monitor.height,
        });
        Main.layoutManager.uiGroup.add_child(this.view);

        this.grab = Main.pushModal(this.view);
        this.view.grab_key_focus();
        this.view.connect('key-press-event', (_actor: Clutter.Actor, event: Clutter.Event) => {
            if (event.get_key_symbol() === Clutter.KEY_Escape) this.close();
            return Clutter.EVENT_STOP;
        });

        this.update();
    }

    private close() {
        if (this.grab) {
            Main.popModal(this.grab);
            this.grab = null;
        }
        this.view?.destroy();
        this.view = null;
        this.update();
    }

    set_sidebar(enabled: boolean) {
        if (enabled && !this.sidebar) {
            this.sidebar = new St.Widget({ style_class: 'lattice-workspace-sidebar', reactive: true });
            Main.layoutManager.addChrome(this.sidebar, { affectsStruts: true, trackFullscreen: true });
            if (Main.overview.visible) this.sidebar_set_hidden(true);
        } else if (!enabled && this.sidebar) {
            Main.layoutManager.removeChrome(this.sidebar);
            this.sidebar.destroy();
            this.sidebar = null;
        }
        this.update();
    }

    /** Hiding the column would drop its strut and retile every window, so it only becomes invisible. */
    private sidebar_set_hidden(hidden: boolean) {
        if (!this.sidebar) return;
        this.sidebar.opacity = hidden ? 0 : 255;
        Shell.util_set_hidden_from_pick(this.sidebar, hidden);
    }

    private queue_update() {
        if (this.update_id || (!this.view && !this.sidebar)) return;
        this.update_id = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this.update_id = 0;
            this.update();
            return GLib.SOURCE_REMOVE;
        });
    }

    private untrack() {
        for (const obj of this.tracked) obj.disconnectObject(this);
        this.tracked = [];
    }

    /** Rebuilds all miniatures. Cheap enough, since it only creates clones of existing window actors. */
    private update() {
        // Rebuilding would destroy the window being dragged and cancel the drag.
        if (this.dragging) {
            this.update_after_drag = true;
            return;
        }

        this.untrack();

        const monitor = Main.layoutManager.primaryMonitor;
        if (!monitor || (!this.view && !this.sidebar)) return;

        for (let i = 0; i < wom.get_n_workspaces(); i++) {
            const ws = wom.get_workspace_by_index(i);
            ws.connectObject(
                'window-added', () => this.queue_update(),
                'window-removed', () => this.queue_update(),
                this,
            );
            this.tracked.push(ws);
        }

        if (this.sidebar) {
            const panel = Main.layoutManager.panelBox.height;
            const width = Math.round(monitor.width * SIDEBAR_FRACTION);
            this.sidebar.destroy_all_children();
            this.sidebar.set_position(monitor.x, monitor.y + panel);
            this.sidebar.set_size(width + 2 * SPACING, monitor.height - panel);
            this.fill_column(this.sidebar, width, monitor.height - panel, (index) => {
                wom.get_workspace_by_index(index)?.activate(global.get_current_time());
            });
        }

        if (this.view) {
            this.view.destroy_all_children();

            // A click beside the miniatures closes the view. It is a sibling below them,
            // so a click on a miniature does not also reach it.
            const backdrop = new Clutter.Actor({ reactive: true, width: monitor.width, height: monitor.height });
            on_click(backdrop, () => this.close());
            this.view.add_child(backdrop);

            const width = Math.round(monitor.width * VIEW_COLUMN_FRACTION);
            this.fill_column(this.view, width, monitor.height, (index) => {
                wom.get_workspace_by_index(index)?.activate(global.get_current_time());
            });

            // The active workspace, as large as fits next to the column.
            const left = width + 2 * SPACING;
            const scale = Math.min(
                (monitor.width - left - SPACING) / monitor.width,
                (monitor.height - 2 * SPACING) / monitor.height,
            );
            const big = this.miniature(
                wom.get_active_workspace_index(),
                Math.round(monitor.width * scale),
                () => this.close(),
            );
            big.set_position(
                left + Math.round((monitor.width - left - big.width) / 2),
                Math.round((monitor.height - big.height) / 2),
            );
            this.view.add_child(big);
        }
    }

    /** Stacks one miniature per workspace in `parent`, shrinking them when they do not all fit in `height`. */
    private fill_column(parent: St.Widget, width: number, height: number, clicked: (index: number) => void) {
        const monitor = Main.layoutManager.primaryMonitor!;
        const n = wom.get_n_workspaces();
        const fit = ((height - SPACING) / n - SPACING) * monitor.width / monitor.height;
        const w = Math.round(Math.min(width, fit));

        let y = SPACING;
        for (let i = 0; i < n; i++) {
            const actor = this.miniature(i, w, () => clicked(i));
            actor.set_position(SPACING + Math.round((width - w) / 2), y);
            parent.add_child(actor);
            y += actor.height + SPACING;
        }
    }

    /**
     * One workspace, `width` pixels wide. It is drawn at monitor size and scaled
     * down, so the window clones can keep the real coordinates of their windows.
     */
    private miniature(index: number, width: number, clicked: () => void): St.Widget {
        const monitor = Main.layoutManager.primaryMonitor!;
        const ws = wom.get_workspace_by_index(index);
        const scale = width / monitor.width;

        const actor = new St.Widget({
            style_class: 'lattice-miniature',
            reactive: true,
            width,
            height: Math.round(monitor.height * scale),
            clip_to_allocation: true,
        });

        const contents = new Clutter.Actor({
            width: monitor.width,
            height: monitor.height,
            scale_x: scale,
            scale_y: scale,
        });
        actor.add_child(contents);

        const background = new Clutter.Actor({ reactive: true, width: monitor.width, height: monitor.height });
        contents.add_child(background);
        const bg_manager = new Background.BackgroundManager({
            container: background,
            monitorIndex: monitor.index,
            controlPosition: false,
            vignette: false,
        });
        actor.connect('destroy', () => bg_manager.destroy());
        on_click(background, clicked);

        const windows = new Clutter.Actor({ x: -monitor.x, y: -monitor.y });
        contents.add_child(windows);

        const metas = ws.list_windows().filter((w: Meta.Window) => {
            this.track_window(w);
            return w.get_monitor() === monitor.index && !w.minimized && !w.is_skip_taskbar();
        });
        for (const w of (global as any).display.sort_windows_by_stacking(metas)) {
            const real = w.get_compositor_private();
            if (real) windows.add_child(this.window_clone(w, real, clicked));
        }

        // Drawn above the windows, so the clones do not cover the frame.
        actor.add_child(new St.Widget({
            style_class: ws.active ? 'lattice-miniature-frame lattice-miniature-active' : 'lattice-miniature-frame',
            width: actor.width,
            height: actor.height,
        }));

        (actor as any)._delegate = {
            handleDragOver: (source: any) => source?.meta_window
                ? DND.DragMotionResult.MOVE_DROP
                : DND.DragMotionResult.CONTINUE,
            acceptDrop: (source: any) => {
                const w: Meta.Window | undefined = source?.meta_window;
                if (!w || w.is_on_all_workspaces() || w.get_workspace()?.index() === index) return false;
                w.change_workspace_by_index(index, false);
                return true;
            },
        };

        return actor;
    }

    private window_clone(meta: Meta.Window, real: Clutter.Actor, clicked: () => void): Clutter.Clone {
        const clone = new Clutter.Clone({ source: real, reactive: true, x: real.x, y: real.y });
        real.connectObject('notify::position', () => clone.set_position(real.x, real.y), clone);
        (clone as any)._delegate = { meta_window: meta };

        const draggable = DND.makeDraggable(clone, {
            restoreOnSuccess: true,
            dragActorMaxSize: DND_SIZE,
            dragActorOpacity: 200,
        });
        draggable.connect('drag-begin', () => {
            this.dragging = true;
        });
        const drag_done = () => {
            this.dragging = false;
            if (this.update_after_drag) {
                this.update_after_drag = false;
                this.queue_update();
            }
        };
        draggable.connect('drag-cancelled', drag_done);
        draggable.connect('drag-end', drag_done);

        on_click(clone, clicked);
        return clone;
    }

    /** Minimizing does not restack, so it is watched per window. */
    private track_window(w: Meta.Window) {
        if (this.tracked.includes(w)) return;
        w.connectObject('notify::minimized', () => this.queue_update(), this);
        this.tracked.push(w);
    }
}
