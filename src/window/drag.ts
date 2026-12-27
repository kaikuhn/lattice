/**
 * Mouse drag and drop of windows, both on the desktop and from the overview.
 *
 * While a tiled window is dragged, a preview overlay shows where it would be
 * placed if dropped. On drop the window is re-attached to the tree, or, if
 * an edge was dragged, the tree's split ratios are changed.
 */

import * as Ecs from '../core/ecs.js';
import * as GrabOp from './grab_op.js';
import * as Lib from '../utils/lib.js';
import * as log from '../utils/log.js';
import * as Rect from '../utils/rectangle.js';
import * as Window from './window.js';
import * as auto_tiler from '../engine/auto_tiler.js';
import * as utils from '../utils/utils.js';
import * as stack from '../engine/stack.js';
import { Fork } from '../engine/fork.js';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import * as Tags from '../utils/tags.js';
import type { Ext } from '../extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const { cursor_rect, is_keyboard_op, is_resize_op, is_move_op } = Lib;
const { overview } = Main;

/** Drag and drop handling. Owned by `Ext` as `ext.drag`; the current grab is stored in `ext.grab_op`. */
export class Drag {
    ext: Ext;

    constructor(ext: Ext) {
        this.ext = ext;
    }

    /** Triggered when a grab operation has been ended. `op` is undefined for drags from the overview. */
    on_grab_end(meta: Meta.Window, op?: any, drop_cursor?: Rect.Rectangle) {
        // Guard: Skip if grab_op is null on a non-overview drag to prevent handling a double-fired drop.
        if (this.ext.grab_op === null && op !== undefined) {
            return;
        }

        // Capture cursor NOW, before any deferred execution moves it.
        if (!drop_cursor) {
            drop_cursor = cursor_rect();
        }

        const win = this.ext.get_window(meta);

        if (win !== null) {
            win.grab = false;
        }

        if (null === win || (!win.is_tilable(this.ext) && !win.is_eligible_for_tiling(this.ext))) {
            this.unset_grab_op();
            return;
        }

        this.on_grab_end_(win, op, drop_cursor);
        this.unset_grab_op();
    }

    /**
     * Handles the drop of a tilable window.
     *
     * - From the overview: dropped on its own monitor, the window is re-tiled in
     *   place; otherwise it is attached where it was dropped.
     * - Moved with the mouse: it is attached to the window or monitor under the
     *   cursor, or re-tiled in place if it was dropped on its old position.
     * - Resized with the mouse: the split ratios of its forks follow the new size.
     *
     * Floating windows are snapped to the grid if that setting is on.
     */
    on_grab_end_(win: Window.ShellWindow, op?: any, drop_cursor?: Rect.Rectangle) {
        this.ext.moved_by_mouse = true;
        this.ext.size_signals_unblock(win);

        if (win.meta && win.meta.minimized) {
            this.ext.on_minimize(win);
            return;
        }

        if (win.is_maximized()) {
            return;
        }

        const grab_op = this.ext.grab_op;

        if (this.ext.auto_tiler && op === undefined) {
            const is_floating = this.ext.contains_tag(win.entity, Tags.Floating);
            const mon = this.ext.monitors.get(win.entity);
            if (mon) {
                const rect = win.meta.get_work_area_for_monitor(mon[0]);
                const drop_cur = drop_cursor ?? cursor_rect();
                if (rect && Rect.Rectangle.from_meta(rect as any).contains(drop_cur)) {
                    if (is_floating) {
                        if (this.ext.settings.snap_to_grid()) {
                            this.ext.tiler.snap(this.ext, win);
                        }
                    } else {
                        this.ext.auto_tiler.reflow(this.ext, win.entity);
                    }
                } else {
                    this.ext.auto_tiler.on_drop(this.ext, win, true, drop_cursor);
                }
            }

            return;
        }

        if (!(grab_op && Ecs.entity_eq(grab_op.entity, win.entity))) {
            log.error(`grabbed entity is not the same as the one that was dropped`);
            return;
        }

        if (this.ext.auto_tiler) {
            const crect = win.rect();
            const rect = grab_op.rect;
            const is_floating = this.ext.contains_tag(win.entity, Tags.Floating);

            if (is_move_op(op)) {
                const cmon = win.meta.get_monitor();
                const prev_mon = this.ext.monitors.get(win.entity);
                const mon_drop = prev_mon ? prev_mon[0] !== cmon : false;

                this.ext.monitors.insert(win.entity, [win.meta.get_monitor(), win.workspace_id()]);

                if (rect.x != crect.x || rect.y != crect.y) {
                    if (rect.contains(drop_cursor ?? cursor_rect())) {
                        if (this.ext.auto_tiler.attached.contains(win.entity)) {
                            this.ext.auto_tiler.on_drop(this.ext, win, mon_drop, drop_cursor);
                        } else if (is_floating) {
                            if (this.ext.settings.snap_to_grid()) {
                                this.ext.tiler.snap(this.ext, win);
                            }
                        } else {
                            this.ext.auto_tiler.reflow(this.ext, win.entity);
                        }
                    } else {
                        this.ext.auto_tiler.on_drop(this.ext, win, mon_drop, drop_cursor);
                    }
                }
            } else {
                const fork_entity = this.ext.auto_tiler.attached.get(win.entity);
                if (fork_entity) {
                    const forest = this.ext.auto_tiler.forest;
                    const fork = forest.forks.get(fork_entity);
                    if (fork) {
                        if (win.stack) {
                            const tab_dimension = this.ext.dpi * stack.TAB_HEIGHT;
                            crect.height += tab_dimension;
                            crect.y -= tab_dimension;
                        }

                        const top_level = forest.find_toplevel(this.ext.workspace_id());
                        if (top_level) {
                            crect.clamp((forest.forks.get(top_level) as Fork).area);
                        }

                        const movement = grab_op.operation(crect);

                        if (this.ext.movement_is_valid(win, movement)) {
                            forest.resize(this.ext, fork_entity, fork, win.entity, movement, crect);
                            forest.arrange(this.ext, fork.workspace);
                        } else {
                            forest.tile(this.ext, fork, fork.area);
                        }
                    } else {
                        log.error(`no fork component found`);
                    }
                } else if (is_floating && this.ext.settings.snap_to_grid()) {
                    this.ext.tiler.snap(this.ext, win);
                } else {
                    if (!this.ext.auto_tiler) log.debug('on_grab_end_: no fork entity for ' + win.name(this.ext));
                }
            }
        } else if (this.ext.settings.snap_to_grid()) {
            this.ext.tiler.snap(this.ext, win);
        }
    }

    /** Triggered when a grab operation has been started. For mouse moves of tiled windows, a timer keeps the drop preview up to date. */
    on_grab_start(meta: null | Meta.Window, op: any) {
        if (!meta) return;
        const win = this.ext.get_window(meta);
        if (win) {
            win.grab = true;

            if (win.is_tilable(this.ext)) {
                const entity = win.entity;
                const rect = win.rect();

                this.unset_grab_op();

                this.ext.grab_op = new GrabOp.GrabOp(entity, rect);

                this.ext.size_signals_block(win);

                this.ext.cancel_size_request(win); // a queued reflow firing mid-drag would fight the pointer

                /** Display an overlay indicating where the window will be placed if dropped */

                if (overview.visible || !win || is_keyboard_op(op) || is_resize_op(op)) return;

                const workspace = this.ext.active_workspace();

                this.ext._timeouts['drag_signal'] = GLib.timeout_add(GLib.PRIORITY_LOW, 200, () => {
                    this.hide_drag_hint();

                    if (!win || !this.ext.auto_tiler || !this.ext.grab_op || this.ext.grab_op.entity !== entity) {
                        this.ext._timeouts['drag_signal'] = null;
                        return false;
                    }

                    const [cursor, monitor] = this.ext.cursor_status();

                    let attach_to = null;
                    for (const found of this.ext.windows_at_pointer(cursor, monitor, workspace)) {
                        if (found != win && this.ext.auto_tiler.attached.contains(found.entity)) {
                            attach_to = found;
                            break;
                        }
                    }

                    const fork = this.ext.auto_tiler.get_parent_fork(entity);
                    if (!fork) return true;

                    const windowless = this.ext.auto_tiler.largest_on_workspace(this.ext, monitor, workspace) === null;

                    if (attach_to === null) {
                        if (fork.left.inner.kind === 2 && fork.right?.inner.kind === 2) {
                            const attaching = fork.left.is_window(entity)
                                ? fork.right.inner.entity
                                : fork.left.inner.entity;

                            attach_to = this.ext.windows.get(attaching);
                        }
                    }

                    let area, monitor_attachment;
                    let is_sibling = false;

                    if (windowless) {
                        [area, monitor_attachment] = [this.ext.monitor_work_area(monitor), true];
                        area.x += this.ext.gap_outer;
                        area.y += this.ext.gap_top;
                        area.width -= this.ext.gap_outer * 2;
                        area.height -= this.ext.gap_outer + this.ext.gap_top;
                    } else if (attach_to) {
                        is_sibling = Boolean(this.ext.auto_tiler.windows_are_siblings(entity, attach_to.entity));

                        [area, monitor_attachment] =
                            (win.stack === null && attach_to.stack === null && is_sibling) ||
                                (win.stack === null && is_sibling)
                                ? [fork.area, false]
                                : [attach_to.meta.get_frame_rect(), false];
                    } else {
                        return true;
                    }

                    if (monitor_attachment) {
                        this.show_drag_hint(area, 'Move Here');
                        return true;
                    }

                    const result = auto_tiler.cursor_placement(this.ext, area, cursor);

                    if (!result || result.replace) {
                        // Center-drop: show full area as the window will stack instead of splitting.
                        this.show_drag_hint(area, 'Stack');
                        return true;
                    }

                    const { orientation, swap } = result;

                    const is_snap = this.ext.settings.snap_to_grid();
                    const grid_w = this.ext.column_size;
                    const grid_h = this.ext.row_size;

                    let half_width = area.width / 2;
                    let half_height = area.height / 2;

                    if (is_snap) {
                        half_width = Lib.round_increment(half_width, grid_w);
                        half_height = Lib.round_increment(half_height, grid_h);
                    }

                    const new_area: [number, number, number, number] =
                        orientation === Lib.Orientation.HORIZONTAL
                            ? swap
                                ? [area.x, area.y, half_width, area.height]
                                : [area.x + area.width - half_width, area.y, half_width, area.height]
                            : swap
                                ? [area.x, area.y, area.width, half_height]
                                : [area.x, area.y + area.height - half_height, area.width, half_height];

                    const already_stacked = attach_to ? this.ext.auto_tiler.find_stack(attach_to.entity) !== null : false;
                    const hint = already_stacked ? 'Add to Stack' : is_sibling ? 'Swap' : 'Split';

                    this.show_drag_hint(
                        { x: new_area[0], y: new_area[1], width: new_area[2], height: new_area[3] },
                        hint,
                    );

                    return true;
                });
            }
        }
    }

    /** Ends the current grab: stops the preview timer and unblocks the window's size signals. */
    unset_grab_op() {
        if (this.ext._timeouts['drag_signal'] != null) {
            this.hide_drag_hint();
            utils.source_remove(this.ext._timeouts['drag_signal']);
            this.ext._timeouts['drag_signal'] = null;
        }

        if (this.ext.grab_op !== null) {
            const window = this.ext.windows.get(this.ext.grab_op.entity);
            if (window) this.ext.size_signals_unblock(window);
            this.ext.grab_op = null;
        }

        this.ext.moved_by_mouse = false;
    }

    /** Shows a tile-preview overlay with a text hint for window drop feedback. */
    show_drag_hint(rect: { x: number; y: number; width: number; height: number }, text: string) {
        this.ext.overlay.x = rect.x;
        this.ext.overlay.y = rect.y;
        this.ext.overlay.width = rect.width;
        this.ext.overlay.height = rect.height;
        this.ext.overlay.visible = true;

        this.ext.overlay_label.set_text(text);
    }

    /** Hides the drag-preview overlay and clears its text hint. */
    hide_drag_hint() {
        this.ext.overlay.visible = false;
        this.ext.overlay_label.set_text("");
    }
}
