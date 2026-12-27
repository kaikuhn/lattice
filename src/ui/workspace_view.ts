/**
 * Lattice's own workspace miniatures. Each miniature shows the area one
 * workspace of the primary monitor tiles in (its work area), with clones of its
 * windows at their real positions, so it always matches the tiled desktop,
 * unlike GNOME's overview, which lays windows out on its own. Clicking a
 * miniature switches to its workspace; dragging a window onto another miniature
 * moves the window there, and Lattice tiles it. Dropping it on the trash zone
 * that appears during a drag closes it, and so does a right-click unless the
 * user turned that off. Ctrl+click selects several windows; dragging one of them
 * to the trash zone, or pressing Delete or Backspace in the sliding column,
 * closes them all.
 *
 * The miniatures slide in from the left edge over the desktop when a shortcut
 * is pressed, and can be shown as a permanent column on the left instead. That
 * column reserves its space (a strut), so tiled windows do not cover it.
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
import { later_add, later_remove } from '../utils/lib.js';

const OVERLAY_FRACTION = 0.15; // Width of the sliding column, of the monitor width
const SIDEBAR_FRACTION = 0.1; // Width of the permanent column, of the monitor width
const SLIDE_TIME = 200; // ms
const SPACING = 12;
const MINIATURE_RADIUS = 8;
const TRASH_HEIGHT = 64;
const SELECTION_OPACITY = 110; // Of the accent-coloured layer over a selected window, out of 255
const DND_SIZE = 256; // Largest side of a dragged window, as in GNOME's overview

const wom = (global as any).workspace_manager;

/**
 * GNOME 49 and later handle clicks with Clutter gestures. GNOME 48 has none, and
 * its drag code lets the button release through when no drag started.
 */
function on_click(actor: Clutter.Actor, callback: () => void, button: number = Clutter.BUTTON_PRIMARY) {
    const ClickGesture = (Clutter as any).ClickGesture;
    if (ClickGesture) {
        const gesture = new ClickGesture();
        // The default, 0, would recognize any button.
        gesture.required_button = button;
        gesture.connect('recognize', callback);
        actor.add_action(gesture);
    } else {
        actor.connect('button-release-event', (_actor: Clutter.Actor, event: Clutter.Event) => {
            if (event.get_button() !== button) return Clutter.EVENT_PROPAGATE;
            callback();
            return Clutter.EVENT_STOP;
        });
    }
}

/**
 * Clutter clips children only to rectangles, so the window clones would show
 * through the rounded corners of a miniature. This paints the four corners in
 * the background colour of the column the miniature sits in.
 */
function corner_mask(width: number, height: number): St.DrawingArea {
    const mask = new St.DrawingArea({ width, height });
    mask.connect('repaint', () => {
        const color = (mask.get_parent()!.get_parent() as St.Widget).get_theme_node().get_background_color();
        const cr = mask.get_context();
        const r = MINIATURE_RADIUS;
        cr.setSourceRGBA(color.red / 255, color.green / 255, color.blue / 255, color.alpha / 255);
        for (const [x, y, start] of [[r, r, Math.PI], [width - r, r, 1.5 * Math.PI],
            [width - r, height - r, 0], [r, height - r, 0.5 * Math.PI]]) {
            // The corner point outside the arc, then the quarter arc around (x, y).
            cr.moveTo(x + r * Math.sign(Math.cos(start + Math.PI / 4)), y + r * Math.sign(Math.sin(start + Math.PI / 4)));
            cr.arc(x, y, r, start, start + Math.PI / 2);
            cr.closePath();
            cr.fill();
        }
        cr.$dispose();
    });
    return mask;
}

/** Workspace miniatures. Owned by `Ext` as `ext.workspace_view`. */
export class WorkspaceView {
    private ext: Ext;
    private view: St.Widget | null = null; // Covers the monitor while the sliding column is open, to catch clicks beside it
    private overlay: St.Widget | null = null; // The sliding column
    private closing: St.Widget | null = null; // The view while its column slides out
    private grab: any = null;
    private sidebar: St.Widget | null = null;
    private tracked: any[] = []; // Workspaces and windows whose signals trigger an update
    private update_id = 0;
    private dragging = false;
    private update_after_drag = false;
    private trash: St.Widget[] = []; // The trash zones, shown only during a drag
    private selected = new Set<Meta.Window>(); // Windows selected with Ctrl+click

    /** Highlights a trash zone while a window is dragged over it. */
    private drag_monitor = {
        dragMotion: (event: any) => {
            for (const zone of this.trash) {
                if (zone.contains(event.targetActor)) zone.add_style_pseudo_class('drop');
                else zone.remove_style_pseudo_class('drop');
            }
            return DND.DragMotionResult.CONTINUE;
        },
    };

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
        (global as any).display.connectObject(
            'restacked', () => this.queue_update(),
            'workareas-changed', () => this.queue_update(),
            this,
        );
        Main.layoutManager.connectObject('monitors-changed', () => this.queue_update(), this);
        Main.overview.connectObject(
            'showing', () => this.sidebar_set_hidden(true),
            'hidden', () => this.sidebar_set_hidden(false),
            this,
        );

        this.set_sidebar(this.ext.settings.workspace_sidebar());
    }

    disable() {
        this.close(false);
        this.closing?.get_children().forEach((child) => child.remove_all_transitions());
        this.set_sidebar(false);
        wom.disconnectObject(this);
        (global as any).display.disconnectObject(this);
        Main.layoutManager.disconnectObject(this);
        Main.overview.disconnectObject(this);
        this.untrack();
        DND.removeDragMonitor(this.drag_monitor);
        if (this.update_id) {
            later_remove(this.update_id);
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

        this.view = new St.Widget({ reactive: true, x: monitor.x, y: monitor.y, width: monitor.width, height: monitor.height });
        Main.layoutManager.uiGroup.add_child(this.view);

        // A sibling below the column, so a click on a miniature does not also reach it.
        const backdrop = new Clutter.Actor({ reactive: true, width: monitor.width, height: monitor.height });
        on_click(backdrop, () => this.close());
        this.view.add_child(backdrop);

        // Placed like a tiled window: inside the work area, inset by the outer gaps,
        // with the corner radius of the window borders. The theme's popup style gives
        // it GNOME's colours.
        const area = wom.get_active_workspace().get_work_area_for_monitor(monitor.index);
        const x = area.x - monitor.x + this.ext.gap_outer;
        const width = Math.round(monitor.width * OVERLAY_FRACTION) + 2 * SPACING;
        this.overlay = new St.Widget({
            style_class: 'popup-menu-content',
            style: `padding: 0; border-radius: ${this.ext.settings.active_hint_border_radius()}px;`,
            reactive: true,
            x,
            y: area.y - monitor.y + this.ext.gap_top,
            width,
            height: area.height - this.ext.gap_top - this.ext.gap_outer,
            translation_x: -(x + width),
        });
        this.view.add_child(this.overlay);

        this.grab = Main.pushModal(this.view);
        this.view.grab_key_focus();
        this.view.connect('key-press-event', (_actor: Clutter.Actor, event: Clutter.Event) => {
            const key = event.get_key_symbol();
            if (key === Clutter.KEY_Escape) this.close();
            else if (key === Clutter.KEY_Delete || key === Clutter.KEY_BackSpace) this.close_windows();
            return Clutter.EVENT_STOP;
        });

        this.update();
        (this.overlay as any).ease({
            translation_x: 0,
            duration: SLIDE_TIME,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });
    }

    private close(animate = true) {
        if (!this.view) return;

        Main.popModal(this.grab);
        this.grab = null;

        const view = this.view;
        const overlay = this.overlay!;
        this.view = null;
        this.overlay = null;
        this.selected.clear();

        if (animate) {
            for (const child of view.get_children()) child.reactive = false;
            view.reactive = false;
            this.closing = view;
            (overlay as any).ease({
                translation_x: -(overlay.x + overlay.width),
                duration: SLIDE_TIME,
                mode: Clutter.AnimationMode.EASE_IN_QUAD,
                onStopped: () => {
                    view.destroy();
                    if (this.closing === view) this.closing = null;
                },
            });
        } else {
            view.destroy();
        }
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
        if (this.update_id || (!this.overlay && !this.sidebar)) return;
        // Before the next frame: an idle callback would wait until running window animations end.
        this.update_id = later_add(Meta.LaterType.BEFORE_REDRAW, () => {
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
        this.trash = [];

        const monitor = Main.layoutManager.primaryMonitor;
        if (!monitor || (!this.overlay && !this.sidebar)) return;

        const alive = new Set<Meta.Window>();
        for (let i = 0; i < wom.get_n_workspaces(); i++) {
            const ws = wom.get_workspace_by_index(i);
            ws.connectObject(
                'window-added', () => this.queue_update(),
                'window-removed', () => this.queue_update(),
                this,
            );
            this.tracked.push(ws);
            for (const w of ws.list_windows()) alive.add(w);
        }
        for (const w of this.selected) if (!alive.has(w)) this.selected.delete(w);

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

        if (this.overlay) {
            this.overlay.destroy_all_children();
            this.fill_column(this.overlay, Math.round(monitor.width * OVERLAY_FRACTION), this.overlay.height, (index) => {
                wom.get_workspace_by_index(index)?.activate(global.get_current_time());
            });
        }
    }

    /**
     * Stacks one miniature per workspace in `parent`, shrinking them when they do
     * not all fit in `height`, and puts the hidden trash zone at the bottom.
     */
    private fill_column(parent: St.Widget, width: number, height: number, clicked: (index: number) => void) {
        const area = wom.get_active_workspace().get_work_area_for_monitor(Main.layoutManager.primaryMonitor!.index);
        const n = wom.get_n_workspaces();
        const fit = ((height - TRASH_HEIGHT - SPACING) / n - SPACING) * area.width / area.height;
        const w = Math.round(Math.min(width, fit));

        let y = SPACING;
        for (let i = 0; i < n; i++) {
            const actor = this.miniature(i, w, () => clicked(i));
            actor.set_position(SPACING + Math.round((width - w) / 2), y);
            parent.add_child(actor);
            y += actor.height + SPACING;
        }

        const trash = new St.Bin({
            style_class: 'lattice-trash',
            reactive: true,
            visible: false,
            x: SPACING,
            y: height - SPACING - TRASH_HEIGHT,
            width,
            height: TRASH_HEIGHT,
            child: new St.Icon({ icon_name: 'user-trash-symbolic', icon_size: 24 }),
        });
        (trash as any)._delegate = {
            handleDragOver: (source: any) => source?.meta_window
                ? DND.DragMotionResult.MOVE_DROP
                : DND.DragMotionResult.CONTINUE,
            acceptDrop: (source: any) => {
                const w: Meta.Window | undefined = source?.meta_window;
                if (!w) return false;
                this.close_windows(w);
                return true;
            },
        };
        parent.add_child(trash);
        this.trash.push(trash);
    }

    /**
     * The work area of one workspace, `width` pixels wide. It is drawn at full size
     * and scaled down, so the window clones can keep the real coordinates of their
     * windows; the miniature clips everything outside the work area.
     */
    private miniature(index: number, width: number, clicked: () => void): St.Widget {
        const monitor = Main.layoutManager.primaryMonitor!;
        const ws = wom.get_workspace_by_index(index);
        const area = ws.get_work_area_for_monitor(monitor.index);
        const scale = width / area.width;

        const actor = new St.Widget({
            style_class: 'lattice-miniature',
            reactive: true,
            width,
            height: Math.round(area.height * scale),
            clip_to_allocation: true,
        });

        const contents = new Clutter.Actor({
            width: area.width,
            height: area.height,
            scale_x: scale,
            scale_y: scale,
        });
        actor.add_child(contents);

        // In screen coordinates, shifted so the work area starts at the origin.
        const desktop = new Clutter.Actor({ x: -area.x, y: -area.y });
        contents.add_child(desktop);

        const background = new Clutter.Actor({
            reactive: true,
            x: monitor.x,
            y: monitor.y,
            width: monitor.width,
            height: monitor.height,
        });
        desktop.add_child(background);
        const bg_manager = new Background.BackgroundManager({
            container: background,
            monitorIndex: monitor.index,
            controlPosition: false,
            vignette: false,
        });
        actor.connect('destroy', () => bg_manager.destroy());
        on_click(background, clicked);

        const metas = ws.list_windows().filter((w: Meta.Window) => {
            this.track_window(w);
            return w.get_monitor() === monitor.index && !w.minimized && !w.is_skip_taskbar();
        });
        for (const w of (global as any).display.sort_windows_by_stacking(metas)) {
            const real = w.get_compositor_private();
            if (!real) continue;
            desktop.add_child(this.window_clone(w, real, clicked));
            if (this.selected.has(w)) desktop.add_child(this.selection_highlight(w, scale));
        }

        actor.add_child(corner_mask(actor.width, actor.height));

        // Drawn above the windows, so the clones do not cover the frame.
        actor.add_child(new St.Widget({
            style_class: ws.active ? 'lattice-miniature-frame lattice-miniature-active' : 'lattice-miniature-frame',
            style: `border-radius: ${MINIATURE_RADIUS}px;`,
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
                this.ext.workspaces.leave_if_empty(w.get_window_type());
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
            // GNOME slides the window back to where it came from after a drop, which only
            // delays the update; the miniatures are rebuilt with it in its new place instead.
            restoreOnSuccess: false,
            dragActorMaxSize: DND_SIZE,
            dragActorOpacity: 200,
        });
        draggable.connect('drag-begin', () => {
            this.dragging = true;
            for (const zone of this.trash) zone.show();
            DND.addDragMonitor(this.drag_monitor);
        });
        // Also emitted after a cancelled drag, once the window has slid back.
        draggable.connect('drag-end', () => {
            this.dragging = false;
            DND.removeDragMonitor(this.drag_monitor);
            for (const zone of this.trash) {
                zone.hide();
                zone.remove_style_pseudo_class('drop');
            }
            if (this.update_after_drag) {
                this.update_after_drag = false;
                this.queue_update();
            }
        });

        on_click(clone, () => {
            const [, , mods] = (global as any).get_pointer();
            if (mods & Clutter.ModifierType.CONTROL_MASK) {
                if (this.selected.has(meta)) this.selected.delete(meta);
                else this.selected.add(meta);
                this.queue_update();
            } else {
                this.selected.clear();
                clicked();
            }
        });
        on_click(clone, () => {
            if (this.ext.settings.miniature_right_click_close()) this.close_windows(meta);
        }, Clutter.BUTTON_SECONDARY);
        return clone;
    }

    /**
     * A translucent accent-coloured layer over a selected window, following its frame
     * rect. St cannot make a theme colour translucent in CSS, so the layer is.
     */
    private selection_highlight(meta: Meta.Window, scale: number): St.Widget {
        const frame = new St.Widget({
            style_class: 'lattice-miniature-selected',
            opacity: SELECTION_OPACITY,
            // The miniature is scaled down, so the radius is enlarged to look the same on screen.
            style: `border-radius: ${Math.round(this.ext.settings.active_hint_border_radius() / scale)}px;`,
        });
        const place = () => {
            const rect = meta.get_frame_rect();
            frame.set_position(rect.x, rect.y);
            frame.set_size(rect.width, rect.height);
        };
        meta.connectObject('position-changed', place, 'size-changed', place, frame);
        place();
        return frame;
    }

    /**
     * Closes the selected windows. A dragged or right-clicked window that is not
     * selected is closed alone. Like the close button, this asks each app to close,
     * so it may ask about unsaved work.
     */
    private close_windows(target?: Meta.Window) {
        const windows = target && !this.selected.has(target) ? [target] : [...this.selected];
        this.selected.clear();
        for (const w of windows) w.delete(global.get_current_time());
        this.queue_update();
    }

    /** Minimizing does not restack, so it is watched per window. */
    private track_window(w: Meta.Window) {
        if (this.tracked.includes(w)) return;
        w.connectObject('notify::minimized', () => this.queue_update(), this);
        this.tracked.push(w);
    }
}
