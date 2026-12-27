/**
 * Workspace handling: switching, moving windows between workspaces and
 * monitors, per-workspace tiling toggles, and keeping the tiling trees in
 * sync when workspaces are added, removed or reordered.
 *
 * The trees store workspace indexes. When GNOME removes or inserts a
 * workspace, the indexes of all later workspaces shift, so the trees and the
 * stored window positions are renumbered in `on_workspace_modify`.
 */

import * as Ecs from '../core/ecs.js';
import * as Events from '../core/events.js';
import * as Geom from '../utils/geom.js';
import * as Lib from '../utils/lib.js';
import * as log from '../utils/log.js';
import * as Tiling from '../engine/tiling.js';
import * as Window from '../window/window.js';
import * as auto_tiler from '../engine/auto_tiler.js';
import type { Entity } from '../core/ecs.js';
import Clutter from 'gi://Clutter';
import Meta from 'gi://Meta';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Tags from '../utils/tags.js';
import type { Ext } from '../extension.js';
import { indicator } from '../extension.js';

const wom = (global as any).workspace_manager;

/** Workspace handling. Owned by `Ext` as `ext.workspaces`. */
export class Workspaces {
    ext: Ext;

    constructor(ext: Ext) {
        this.ext = ext;
    }

    disabled_workspaces: Set<number> = new Set(); // Workspaces where tiling is manually disabled

    /**
     * After a workspace switch, focuses a window on the new workspace: the
     * focused one if it is there, otherwise the last active one, otherwise the
     * first non-minimized one. Skipped if the user switched again in the meantime.
     */
    on_active_workspace_changed() {
        const target_ws = wom.get_active_workspace_index();

        this.ext.register_fn(() => {
            this.ext.exit_modes();
            this.ext.borders.hide_all_borders(true);
            this.ext.restack();

            // Always update the workspace tiling toggle when switching workspaces
            if (indicator) {
                indicator.update_workspace_tiling_state();
            }

            if (wom.get_active_workspace_index() !== target_ws) {
                log.debug(
                    `on_active_workspace_changed: stale event — target was ${target_ws}, ` +
                    `now ${wom.get_active_workspace_index()}, skipping activation`,
                );
                return;
            }

            const activate_window = (window: Window.ShellWindow) => {
                if (window.workspace_id() !== target_ws) {
                    log.debug(
                        `on_active_workspace_changed: refusing to activate ${window.meta.get_wm_class()} — ` +
                        `its workspace ${window.workspace_id()} != target ${target_ws}`,
                    );
                    return;
                }

                this.ext.on_focused(window);
                window.activate(true);
                this.ext.prev_focused = [null, window.entity];
            };

            const focused = this.ext.focus_window();
            if (focused && focused.same_workspace()) {
                log.debug(
                    `on_active_workspace_changed: activating focused window ${focused.meta.get_wm_class()} ` +
                    `on target ws ${target_ws}`,
                );
                activate_window(focused);
                return;
            }

            // Activate the last-active window on workspace.
            const workspace_id = this.ext.active_workspace();
            const active = this.ext.workspace_active.get(workspace_id);
            if (active) {
                const win = this.ext.windows.get(active);
                if (win && win.actor_exists() && win.same_workspace()) {
                    activate_window(win);
                    return;
                }
            }

            // If window was not found, activate the first window on workspace.
            const workspace = wom.get_workspace_by_index(workspace_id);
            if (workspace) {
                for (const win of workspace.list_windows()) {
                    const window = this.ext.get_window(win);
                    if (window && !window.meta.minimized) {
                        activate_window(window);
                        return;
                    }
                }
            }
        });
    }

    /**
     * GNOME's dynamic workspaces never remove the active workspace, so an emptied
     * one would linger until the user leaves it. Switch to the left neighbour
     * (the right one on the first workspace); the switch makes GNOME remove it.
     */
    leave_if_empty(closed_type: Meta.WindowType) {
        if (!this.ext.settings.dynamic_workspaces()) return;

        // GNOME keeps the workspace alive for these, as the app may open its main window next.
        if (closed_type === Meta.WindowType.SPLASHSCREEN ||
            closed_type === Meta.WindowType.DIALOG ||
            closed_type === Meta.WindowType.MODAL_DIALOG) return;

        // GNOME keeps at least two workspaces, the last one being the trailing empty one.
        const n = wom.get_n_workspaces();
        const index = wom.get_active_workspace_index();
        if (n <= 2 || index === n - 1) return;

        const ws = wom.get_workspace_by_index(index);
        if (ws.list_windows().some((w: Meta.Window) => !w.is_on_all_workspaces())) return;

        wom.get_workspace_by_index(index > 0 ? index - 1 : index + 1)
            .activate((global as any).get_current_time());
    }

    /** False if the user turned tiling off for this workspace. */
    is_workspace_tiled(id: number): boolean {
        return !this.disabled_workspaces.has(id);
    }

    /** Loads the workspaces with tiling turned off from the settings, dropping indexes that no longer exist. */
    load_disabled_workspaces() {
        try {
            const raw = this.ext.settings.disabled_workspaces_raw();
            const parsed: number[] = raw ? JSON.parse(raw) : [];
            const n = wom.get_n_workspaces();
            this.disabled_workspaces = new Set(parsed.filter(id => id >= 0 && id < n));
        } catch (e) {
            log.error(`failed to parse persisted disabled workspaces: ${e}`);
            this.disabled_workspaces = new Set();
        }
    }

    /** Saves the workspaces with tiling turned off to the settings. */
    private persist_disabled_workspaces() {
        try {
            this.ext.settings.set_disabled_workspaces_raw(JSON.stringify([...this.disabled_workspaces]));
        } catch (e) {
            log.error(`failed to persist disabled workspaces: ${e}`);
        }
    }

    /**
     * Turns tiling on or off for one workspace. Turning it on tiles the
     * workspace's windows; turning it off detaches them from the tree.
     */
    workspace_tiling_set(id: number, tiled: boolean) {
        if (tiled) {
            this.disabled_workspaces.delete(id);
            if (this.ext.auto_tiler) {
                for (const window of this.ext.windows.values()) {
                    if (window.workspace_id() === id && window.is_tilable(this.ext)) {
                        if (!this.ext.auto_tiler.attached.contains(window.entity)) {
                            this.ext.auto_tiler.auto_tile(this.ext, window);
                        }
                    }
                }
            }
        } else {
            this.disabled_workspaces.add(id);
            if (this.ext.auto_tiler) {
                for (const window of this.ext.windows.values()) {
                    if (window.workspace_id() === id) {
                        this.ext.auto_tiler.detach_window(this.ext, window.entity);
                    }
                }
            }
        }

        this.persist_disabled_workspaces();

        if (indicator) {
            indicator.update_workspace_tiling_state();
        }
    }

    /**
     * Moves an untiled window to another monitor, scaling its size and position
     * to the new work area.
     */
    workspace_window_move(win: Window.ShellWindow, prev_monitor: number, next_monitor: number) {
        const prev_area = win.meta.get_work_area_for_monitor(prev_monitor);
        const next_area = win.meta.get_work_area_for_monitor(next_monitor);

        if (prev_area && next_area && prev_area.width > 0 && prev_area.height > 0) {
            // get the current window rect
            const rect = win.rect();

            let h_ratio: number = 1;
            let w_ratio: number = 1;

            h_ratio = next_area.height / prev_area.height;
            rect.height = rect.height * h_ratio;

            w_ratio = next_area.width / prev_area.width;
            rect.width = rect.width * w_ratio;

            if (next_area.x < prev_area.x) {
                rect.x = ((next_area.x + rect.x - prev_area.x) / prev_area.width) * next_area.width;
            } else if (next_area.x > prev_area.x) {
                rect.x = (rect.x / prev_area.width) * next_area.width + next_area.x;
            }

            if (next_area.y < prev_area.y) {
                rect.y = ((next_area.y + rect.y - prev_area.y) / prev_area.height) * next_area.height;
            } else if (next_area.y > prev_area.y) {
                rect.y = (rect.y / prev_area.height) * next_area.height + next_area.y;
            }

            if (this.ext.auto_tiler) {
                if (this.ext.is_floating(win)) {
                    Lib.unmaximize(win.meta);
                }

                this.ext.register(Events.window_move(this.ext, win, rect));
            } else {
                win.move(this.ext, rect, () => { });
                // if the resulting dimensions of rect == next
                if (rect.width == next_area.width && rect.height == next_area.height) {
                    Lib.maximize(win.meta);
                }
            }
        }
    }

    /**
     * Moves the focused window to the next monitor in `direction`. Tiled windows
     * are attached to that monitor's tree.
     */
    move_monitor(direction: Meta.DisplayDirection) {
        const win = this.ext.focus_window();
        if (!win) return;

        const prev_monitor = win.meta.get_monitor();
        const next_monitor = Tiling.locate_monitor(win, direction);

        if (next_monitor !== null) {
            if (this.ext.auto_tiler && !this.ext.is_floating(win)) {
                win.ignore_detach = true;
                this.ext.auto_tiler.detach_window(this.ext, win.entity);
                this.ext.auto_tiler.attach_to_workspace(this.ext, win, [next_monitor[0], win.workspace_id()]);
            } else {
                this.workspace_window_move(win, prev_monitor, next_monitor[0]);
            }
        }

        win.activate_after_move = true;
    }

    /** Places window onto the nearest window of a given workspace */
    private workspace_place_on_nearest_window(auto_tiler: auto_tiler.AutoTiler, win: Window.ShellWindow, ws: Meta.Workspace, monitor: number) {
        const src = win.meta.get_frame_rect();

        auto_tiler.detach_window(this.ext, win.entity);

        const index = ws.index();
        const coord: [number, number] = [src.x, src.y];

        let nearest_window = null;
        let nearest_distance = null;

        for (const [entity, window] of this.ext.windows.iter()) {
            const other_monitor = window.meta.get_monitor();
            const other_index = window.meta.get_workspace().index();
            if (
                !this.ext.contains_tag(entity, Tags.Floating) &&
                other_monitor == monitor &&
                other_index === index &&
                !Ecs.entity_eq(win.entity, window.entity)
            ) {
                const other_rect = window.rect();
                const other_coord: [number, number] = [other_rect.x, other_rect.y];
                const distance = Geom.distance(coord, other_coord);
                if (nearest_distance === null || nearest_distance > distance) {
                    nearest_window = window;
                    nearest_distance = distance;
                }
            }
        }

        if (nearest_window === null) {
            auto_tiler.attach_to_workspace(this.ext, win, [monitor, index]);
        } else {
            auto_tiler.attach_to_window(this.ext, nearest_window, win, { src }, false);
        }
    }

    /**
     * Prepares moving `win` to `neighbor`: tiled windows are attached next to the
     * nearest window there, others keep their position.
     */
    private workspace_move_window_to(win: Window.ShellWindow, neighbor: Meta.Workspace) {
        const monitor = win.meta.get_monitor();
        if (this.ext.auto_tiler && win.is_tilable(this.ext)) {
            win.ignore_detach = true;

            this.workspace_place_on_nearest_window(this.ext.auto_tiler, win, neighbor, monitor);

            if (win.meta.minimized) {
                this.ext.size_signals_block(win);
                win.meta.change_workspace_by_index(neighbor.index(), false);
                this.ext.size_signals_unblock(win);
            }
        } else {
            this.workspace_window_move(win, monitor, monitor);
        }

        this.ext.workspace_active.set(neighbor.index(), win.entity);

        win.activate_after_move = true;
    }

    /** Switches to workspace `index` (0-based), with the usual animation. */
    switch_to_workspace_index(index: number) {
        const ws = this.workspace_by_number(index);
        if (!ws || ws.index() === wom.get_active_workspace_index()) return;

        Main.wm.actionMoveWorkspace(ws as any);
    }

    /** Moves the focused window to workspace `index` (0-based) and follows it. */
    move_to_workspace_index(index: number) {
        const win = this.ext.focus_window();
        if (!win) return;

        const target = this.workspace_by_number(index);
        const current = win.meta.get_workspace();
        if (!target || !current || target.index() === current.index()) return;

        this.workspace_move_window_to(win, target);

        this.ext.size_signals_block(win);
        win.meta.change_workspace_by_index(target.index(), true);
        target.activate_with_focus(win.meta, Clutter.get_current_event_time());
        this.ext.size_signals_unblock(win);

        if (this.ext.auto_tiler) this.ext.restack();
    }

    /** Workspace for a number shortcut. Past the last workspace, dynamic mode uses the trailing empty one and static mode returns `null`. */
    private workspace_by_number(index: number): Meta.Workspace | null {
        const n = wom.get_n_workspaces();
        if (index >= n) {
            if (!this.ext.settings.dynamic_workspaces()) return null;
            index = n - 1;
        }
        return wom.get_workspace_by_index(index);
    }

    /** Moves the focused window across workspaces and displays */
    move_workspace(direction: Meta.DisplayDirection) {
        const win = this.ext.focus_window();
        if (!win) return;

        /** Move a window between workspaces */
        const workspace_move = (direction: Meta.MotionDirection) => {
            const ws = win.meta.get_workspace();
            let neighbor = ws.get_neighbor(direction);

            const last_window = (): boolean => {
                const last = wom.get_n_workspaces() - 2 === ws.index() && ws.n_windows === 1;
                return last;
            };

            const move_to_neighbor = (neighbor: Meta.Workspace) => this.workspace_move_window_to(win, neighbor);

            if (neighbor && neighbor.index() !== ws.index()) {
                move_to_neighbor(neighbor);
            } else if (direction === Meta.MotionDirection.DOWN && !last_window()) {
                if (this.ext.settings.dynamic_workspaces()) {
                    neighbor = wom.append_new_workspace(false, Clutter.get_current_event_time());
                } else {
                    return;
                }
            } else if (direction === Meta.MotionDirection.UP && ws.index() === 0) {
                if (this.ext.settings.dynamic_workspaces()) {
                    this.insert_workspace(0);

                    neighbor = wom.get_workspace_by_index(0) as any;

                    if (!neighbor) return;

                    move_to_neighbor(neighbor);
                } else {
                    return;
                }
            } else {
                return;
            }

            this.ext.size_signals_block(win);
            win.meta.change_workspace_by_index(neighbor.index(), true);
            neighbor.activate_with_focus(win.meta, Clutter.get_current_event_time());
            this.ext.size_signals_unblock(win);
        };

        switch (direction) {
            case Meta.DisplayDirection.DOWN:
                workspace_move(Meta.MotionDirection.DOWN);
                break;

            case Meta.DisplayDirection.UP:
                workspace_move(Meta.MotionDirection.UP);
                break;
        }

        if (this.ext.auto_tiler) this.ext.restack();
    }

    /**
     * Inserts an empty workspace at `index`: appends one and moves every window on
     * `index` or later one workspace further, which keeps the tiling trees.
     */
    insert_workspace(index: number) {
        wom.append_new_workspace(false, Clutter.get_current_event_time());
        this.on_workspace_modify((current) => current >= index, (current) => current + 1, true);
    }

    /** After the user reordered workspaces, rebuilds all trees by turning auto-tiling off and on again. */
    _on_workspaces_reordered() {
        this.ext.workspace_active.clear();
        if (this.ext.auto_tiler) {
            this.ext.auto_tile_off(false);
            this.ext.auto_tile_on(false);
        }
    }

    /** Adding a workspace also triggers a display update; this flag makes the display handler ignore it. */
    on_workspace_added(workspace: any) {
        this.ext.ignore_display_update = true;
    }

    /** Handle workspace change events */
    on_workspace_changed(win: Window.ShellWindow) {
        if (this.ext.auto_tiler && !this.ext.contains_tag(win.entity, Tags.Floating)) {
            const id = this.ext.workspace_id(win);
            const prev_id = this.ext.monitors.get(win.entity);
            if (!prev_id || id[0] != prev_id[0] || id[1] != prev_id[1]) {
                win.ignore_detach = true;
                this.ext.monitors.insert(win.entity, id);
                if (win.is_tilable(this.ext)) {
                    this.ext.auto_tiler.detach_window(this.ext, win.entity);
                    this.ext.auto_tiler.attach_to_workspace(this.ext, win, id);
                }
            }

            if (win.meta.minimized) {
                this.ext.size_signals_block(win);
                win.meta.unminimize();
                this.ext.size_signals_unblock(win);
            }
        }
    }

    /**
     * Renumbers workspaces after one was inserted or removed: every workspace
     * index for which `condition` is true becomes `modify(index)`. This updates
     * the trees, the stored window positions and the disabled workspaces. With
     * `change_workspace`, the windows are also moved to the new index.
     */
    on_workspace_modify(
        condition: (current: number) => boolean,
        modify: (current: number) => number,
        change_workspace: boolean = false,
    ) {
        function window_move(ext: Ext, entity: Entity, ws: WorkspaceID) {
            const window = ext.windows.get(entity);
            if (!window) return;

            window.known_workspace = ws;

            const monitor = ext.monitors.get(entity);
            if (monitor) monitor[1] = ws;

            if (change_workspace) {
                if (!window.actor_exists() || window.meta.is_on_all_workspaces()) return;

                ext.size_signals_block(window);
                window.meta.change_workspace_by_index(ws, false);
                ext.size_signals_unblock(window);
            }
        }

        if (this.ext.auto_tiler) {
            this.ext.auto_tiler.forest.renumber_workspaces(
                condition,
                modify,
                (monitor) => this.ext.should_ignore_workspace(monitor),
                (entity, workspace) => window_move(this.ext, entity, workspace),
            );

            // Floating and other untiled windows are not in the trees.
            if (change_workspace) {
                for (const [entity, window] of this.ext.windows.iter()) {
                    if (this.ext.auto_tiler.attached.contains(entity) || !window.actor_exists()) continue;
                    const ws = window.workspace_id();
                    if (condition(ws)) window_move(this.ext, entity, modify(ws));
                }
            }

            // Fix phantom apps in dash
            for (const window of this.ext.windows.values()) {
                if (!window.actor_exists()) this.ext.auto_tiler.detach_window(this.ext, window.entity);
            }
        } else {
            const to_delete = [];

            for (const [entity, window] of this.ext.windows.iter()) {
                if (!window.actor_exists()) {
                    to_delete.push(entity);
                    continue;
                }

                const ws = window.workspace_id();
                if (condition(ws)) {
                    window_move(this.ext, entity, modify(ws));
                }
            }

            for (const e of to_delete) this.ext.delete_entity(e);
        }

        // Update disabled workspaces
        const next_disabled = new Set<number>();
        for (const ws of this.disabled_workspaces) {
            if (condition(ws)) {
                next_disabled.add(modify(ws));
            } else {
                next_disabled.add(ws);
            }
        }
        this.disabled_workspaces = next_disabled;
    }

    /** Shifts all workspaces after the removed one down by one. */
    on_workspace_removed(number: number) {
        this.disabled_workspaces.delete(number);

        this.on_workspace_modify(
            (current) => current > number,
            (prev) => prev - 1,
        );
    }
}
