/**
 * Lattice's own workspace miniatures. Each miniature shows the area one
 * workspace of the primary monitor tiles in (its work area), with clones of its
 * windows at their real positions, so it always matches the tiled desktop,
 * unlike GNOME's overview, which lays windows out on its own. Clicking a
 * miniature switches to its workspace; dragging a window onto another miniature
 * moves the window there, and Lattice tiles it. Dropping it on the trash zone
 * that appears during a drag closes it, and so does a right-click unless the
 * user turned that off. Dropping it between two miniatures inserts a new
 * workspace there for it. Ctrl+click selects several windows; dragging one of them
 * to the trash zone, or pressing Delete or Backspace in the sliding column,
 * closes them all.
 *
 * The miniatures sit in one column. It slides in from the left edge over the
 * desktop when a shortcut is pressed, or, if the user chose so, stays on the
 * desktop permanently; then it reserves its space (a strut), so tiling leaves
 * that area out.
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

const COLUMN_FRACTION = 0.15; // Width of the miniatures, of the monitor width
const SLIDE_TIME = 200; // ms
const SPACING = 12;
const MINIATURE_RADIUS = 8;
const TRASH_HEIGHT = 64;
const GAP_REACH = 12; // How far a gap's drop zone reaches into the miniatures beside it
const GAP_OPEN = 24; // How much a gap opens while a window is dragged over it
const MARKER_HEIGHT = 4;
const OPEN_TIME = 150; // ms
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

interface Column {
    minis: St.Widget[];
    gaps: St.Widget[]; // gaps[i] lies between minis[i] and minis[i + 1]
    open: number; // The open gap, -1 for none
}

/**
 * Opens gap `index` of a column, or closes all with -1: the miniatures and gaps
 * below it slide down, and the gap grows and shows its marker.
 */
function open_gap(column: Column, index: number) {
    column.open = index;
    const ease = (actor: Clutter.Actor, below: boolean) => (actor as any).ease({
        translation_y: index >= 0 && below ? GAP_OPEN : 0,
        duration: OPEN_TIME,
        mode: Clutter.AnimationMode.EASE_OUT_QUAD,
    });
    column.minis.forEach((mini, i) => ease(mini, i > index));
    column.gaps.forEach((gap, i) => {
        ease(gap, i > index);
        const open = i === index;
        gap.height = SPACING + 2 * GAP_REACH + (open ? GAP_OPEN : 0);
        const marker = gap.get_first_child()!;
        marker.opacity = open ? 255 : 0;
        marker.y = GAP_REACH + Math.round((SPACING + (open ? GAP_OPEN : 0) - MARKER_HEIGHT) / 2);
    });
}

/** Workspace miniatures. Owned by `Ext` as `ext.workspace_view`. */
export class WorkspaceView {
    private ext: Ext;
    private column: St.Widget | null = null; // The miniature column, in one of the two hosts below
    private view: St.Widget | null = null; // Hosts the sliding column and catches clicks beside it
    private closing: St.Widget | null = null; // The view while its column slides out
    private grab: any = null;
    private sidebar: St.Widget | null = null; // Hosts the permanent column; its size is the strut
    private menu_column: St.Widget | null = null; // A second column, on the menu page
    private tracked: any[] = []; // Workspaces and windows whose signals trigger an update
    private update_id = 0;
    private dragging = false;
    private update_after_drag = false;
    private trash: St.Widget[] = []; // The trash zones, shown only during a drag
    private columns: Column[] = []; // Miniatures and the drop zones between them, per column
    private selected = new Set<Meta.Window>(); // Windows selected with Ctrl+click

    /** Highlights a trash zone while a window is dragged over it. */
    private drag_monitor = {
        dragMotion: (event: any) => {
            for (const zone of this.trash) {
                if (zone.contains(event.targetActor)) zone.add_style_pseudo_class('drop');
                else zone.remove_style_pseudo_class('drop');
            }
            for (const column of this.columns) {
                const hovered = column.gaps.findIndex((gap) => gap.contains(event.targetActor));
                if (hovered !== column.open) open_gap(column, hovered);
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
        this.hide_from_menu();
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

    /** Does nothing while the column is permanent: it is already shown. */
    toggle() {
        if (this.view) this.close();
        else if (!this.sidebar) this.open();
    }

    /**
     * The column, styled like a tiled window: the theme's popup style gives it
     * GNOME's colours, with the corner radius of the window borders.
     */
    private create_column(): St.Widget {
        return new St.Widget({
            style_class: 'popup-menu-content',
            style: `padding: 0; border-radius: ${this.ext.settings.active_hint_border_radius()}px;`,
            reactive: true,
        });
    }

    /** Width of the column, including the spacing around the miniatures. */
    private column_width(monitor: any): number {
        return Math.round(monitor.width * COLUMN_FRACTION) + 2 * SPACING;
    }

    /**
     * Places `column` like a tiled window: inside the work area, inset by the outer
     * gaps, relative to the monitor. The permanent column's strut is part of the
     * work area's left edge, so it starts at the monitor edge then.
     */
    private place_column(column: St.Widget, monitor: any) {
        const area = wom.get_active_workspace().get_work_area_for_monitor(monitor.index);
        const left = this.sidebar ? 0 : area.x - monitor.x;
        column.set_position(left + this.ext.gap_outer, area.y - monitor.y + this.ext.gap_top);
        column.set_size(this.column_width(monitor), area.height - this.ext.gap_top - this.ext.gap_outer);
    }

    /**
     * Shows a column on the menu page `page`, at the same place as on the workspace.
     * The permanent column hides meanwhile, as the menu column stands in for it.
     */
    show_in_menu(page: St.Widget): St.Widget | null {
        const monitor = Main.layoutManager.primaryMonitor;
        if (!monitor) return null;
        this.close(false);
        this.menu_column = this.create_column();
        this.place_column(this.menu_column, monitor);
        page.add_child(this.menu_column);
        this.sidebar_set_hidden(true);
        this.update();
        return this.menu_column;
    }

    hide_from_menu() {
        if (!this.menu_column) return;
        this.menu_column.destroy();
        this.menu_column = null;
        this.selected.clear();
        this.sidebar_set_hidden(false);
        this.update();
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

        this.column = this.create_column();
        this.place_column(this.column, monitor);
        this.column.translation_x = -(this.column.x + this.column.width);
        this.view.add_child(this.column);

        // In popup mode the shortcut that opened the column also closes it.
        this.grab = Main.pushModal(this.view, { actionMode: Shell.ActionMode.POPUP });
        this.view.grab_key_focus();
        this.view.connect('key-press-event', (_actor: Clutter.Actor, event: Clutter.Event) => {
            const key = event.get_key_symbol();
            if (key === Clutter.KEY_Escape) this.close();
            else if (key === Clutter.KEY_Delete || key === Clutter.KEY_BackSpace) this.close_windows();
            return Clutter.EVENT_STOP;
        });

        this.update();
        (this.column as any).ease({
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
        const column = this.column!;
        this.view = null;
        this.column = null;
        this.selected.clear();

        if (animate) {
            for (const child of view.get_children()) child.reactive = false;
            view.reactive = false;
            this.closing = view;
            (column as any).ease({
                translation_x: -(column.x + column.width),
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

    /** Shows the column permanently, or stops doing so. */
    set_sidebar(enabled: boolean) {
        if (enabled && !this.sidebar) {
            this.close(false);
            this.sidebar = new St.Widget();
            this.column = this.create_column();
            this.sidebar.add_child(this.column);
            Main.layoutManager.addChrome(this.sidebar, { affectsStruts: true, trackFullscreen: true });
            if (Main.overview.visible || this.menu_column) this.sidebar_set_hidden(true);
        } else if (!enabled && this.sidebar) {
            Main.layoutManager.removeChrome(this.sidebar);
            this.sidebar.destroy();
            this.sidebar = null;
            this.column = null;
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
        if (this.update_id || (!this.column && !this.menu_column)) return;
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
        this.columns = [];

        const monitor = Main.layoutManager.primaryMonitor;
        if (!monitor || (!this.column && !this.menu_column)) return;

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

        if (this.sidebar && this.column) {
            // Placed like the sliding column, but the strut reaches from the screen edge
            // to its right side; tiling then puts the outer gap after it, as between windows.
            // A strut on the left does not change the height of the work area.
            const area = wom.get_active_workspace().get_work_area_for_monitor(monitor.index);
            const width = this.column_width(monitor);
            this.sidebar.set_position(monitor.x, area.y);
            this.sidebar.set_size(this.ext.gap_outer + width, area.height);
            this.column.set_position(this.ext.gap_outer, this.ext.gap_top);
            this.column.set_size(width, area.height - this.ext.gap_top - this.ext.gap_outer);
        }

        if (this.column) {
            this.column.destroy_all_children();
            this.fill_column(this.column, this.column_width(monitor) - 2 * SPACING, this.column.height, (index) => {
                wom.get_workspace_by_index(index)?.activate(global.get_current_time());
            });
        }
        if (this.menu_column) {
            // The work area can change while the menu is open, e.g. when the panel moves.
            this.place_column(this.menu_column, monitor);
            this.menu_column.destroy_all_children();
            this.fill_column(this.menu_column, this.column_width(monitor) - 2 * SPACING, this.menu_column.height, (index) => {
                wom.get_workspace_by_index(index)?.activate(global.get_current_time());
                this.ext.menu?.close();
            });
        }
    }

    /**
     * Stacks one miniature per workspace in `parent`, shrinking them when they do
     * not all fit in `height`. The drop zones between them and the trash zone at
     * the bottom stay hidden until a drag starts.
     */
    private fill_column(parent: St.Widget, width: number, height: number, clicked: (index: number) => void) {
        const area = wom.get_active_workspace().get_work_area_for_monitor(Main.layoutManager.primaryMonitor!.index);
        const n = wom.get_n_workspaces();
        // Leaves room for the trash zone and for one gap to open.
        const fit = ((height - TRASH_HEIGHT - GAP_OPEN - SPACING) / n - SPACING) * area.width / area.height;
        const w = Math.round(Math.min(width, fit));
        const x = SPACING + Math.round((width - w) / 2);
        const column: Column = { minis: [], gaps: [], open: -1 };

        let y = SPACING;
        for (let i = 0; i < n; i++) {
            const actor = this.miniature(i, w, () => clicked(i));
            actor.set_position(x, y);
            parent.add_child(actor);
            column.minis.push(actor);
            y += actor.height + SPACING;
        }

        // Added after the miniatures, so the zones lie above their edges. With a
        // fixed number of workspaces, none can be inserted. The last workspace is
        // the empty one GNOME keeps, so there is no point inserting before it.
        const gaps = this.ext.settings.dynamic_workspaces() ? Math.max(0, n - 2) : 0;
        for (let i = 0; i < gaps; i++) {
            const mini = column.minis[i];
            const gap = new St.Widget({
                reactive: true,
                visible: false,
                x,
                y: mini.y + mini.height - GAP_REACH,
                width: w,
                height: SPACING + 2 * GAP_REACH,
            });
            gap.add_child(new St.Widget({
                style_class: 'lattice-insert-marker',
                opacity: 0,
                y: GAP_REACH + Math.round((SPACING - MARKER_HEIGHT) / 2),
                width: w,
                height: MARKER_HEIGHT,
            }));
            (gap as any)._delegate = {
                handleDragOver: (source: any) => source?.meta_window
                    ? DND.DragMotionResult.MOVE_DROP
                    : DND.DragMotionResult.CONTINUE,
                acceptDrop: (source: any) => {
                    const meta: Meta.Window | undefined = source?.meta_window;
                    if (!meta || meta.is_on_all_workspaces()) return false;
                    this.move_to_new_workspace(meta, i + 1);
                    return true;
                },
            };
            parent.add_child(gap);
            column.gaps.push(gap);
        }
        this.columns.push(column);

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
            if (this.selected.has(w)) desktop.add_child(this.selection_highlight(w));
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
            for (const column of this.columns) for (const gap of column.gaps) gap.show();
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
            for (const column of this.columns) {
                open_gap(column, -1);
                for (const gap of column.gaps) gap.hide();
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
    private selection_highlight(meta: Meta.Window): St.Widget {
        const frame = new St.Widget({
            style_class: 'lattice-miniature-selected',
            opacity: SELECTION_OPACITY,
            // Scaled down with the miniature, like the corners of the window under it.
            style: `border-radius: ${this.ext.settings.active_hint_border_radius()}px;`,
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

    /**
     * Inserts a new workspace at `index` and moves the window there. The user stays
     * on the workspace they were on, which may now have a higher index.
     */
    private move_to_new_workspace(meta: Meta.Window, index: number) {
        const active = wom.get_active_workspace_index();
        this.ext.workspaces.insert_workspace(index);
        meta.change_workspace_by_index(index, false);
        if (active >= index) wom.get_workspace_by_index(active + 1)?.activate(global.get_current_time());
        this.ext.workspaces.leave_if_empty(meta.get_window_type());
    }

    /** Minimizing does not restack, so it is watched per window. */
    private track_window(w: Meta.Window) {
        if (this.tracked.includes(w)) return;
        w.connectObject('notify::minimized', () => this.queue_update(), this);
        this.tracked.push(w);
    }
}
