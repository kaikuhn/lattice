/**
 * Reacts to monitor changes: plugging and unplugging monitors, resolution or
 * work area changes, and scale changes.
 *
 * When monitors are only resized, every tree is fitted to its new work area.
 * When monitors are added or removed, the trees of missing monitors are
 * migrated to remaining ones. This waits two seconds first, so a monitor that
 * briefly disconnects does not shuffle all windows around.
 */

import * as Ecs from '../core/ecs.js';
import * as Rect from '../utils/rectangle.js';
import * as Window from '../window/window.js';
import * as node from '../engine/node.js';
import * as utils from '../utils/utils.js';
import * as exec from './executor.js';
import { Rectangle } from '../utils/rectangle.js';
import { Fork } from '../engine/fork.js';
import GLib from 'gi://GLib';
import St from 'gi://St';
import Clutter from 'gi://Clutter';
import type { Ext } from '../extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const { layoutManager, sessionMode } = Main;
const display = (global as any).display;
const wom = (global as any).workspace_manager;

/** A monitor geometry from `Main.layoutManager.monitors`, with its index. */
interface Monitor extends Rectangle {
    index: number;
}

/**
 * Monitor change handling. Owned by `Ext` as `ext.display_config`; the last
 * known layout is stored in `ext.displays`.
 */
export class DisplayConfig {
    ext: Ext;

    constructor(ext: Ext) {
        this.ext = ext;
    }

    /**
     * Finds the first workspace without tiled windows on `monitor`, appending a
     * new workspace if all are in use. Used so migrated trees do not land on top
     * of existing ones.
     */
    find_unused_workspace(monitor: number): [number, any] {
        if (!this.ext.auto_tiler) return [0, wom.get_workspace_by_index(0)];

        let id = 0;

        const tiled_windows = new Array<Window.ShellWindow>();

        for (const [window] of this.ext.auto_tiler.attached.iter()) {
            const win = this.ext.windows.get(window);

            if (win && !win.reassignment && win.meta.get_monitor() === monitor) tiled_windows.push(win);
        }

        cancel: while (true) {
            for (const window of tiled_windows) {
                if (window.workspace_id().index() === id) {
                    id += 1;
                    continue cancel;
                }
            }

            break;
        }

        let new_work;

        if (id === wom.get_n_workspaces()) {
            new_work = wom.append_new_workspace(true, Clutter.get_current_event_time());
        } else {
            new_work = wom.get_workspace_by_index(id);
        }

        return [id, new_work];
    }

    /**
     * Applies a monitor change to the tiling trees.
     *
     * If the monitors are not fully set up yet (no work area, zero size), it
     * retries after 500 ms. If only sizes changed, the trees are resized. If
     * monitors appeared or disappeared, trees are migrated after a delay.
     */
    update_display_configuration(workareas_only: boolean) {
        if (!this.ext.auto_tiler || sessionMode.isLocked) return;

        if (this.ext.ignore_display_update) {
            this.ext.ignore_display_update = false;
            return;
        }

        // Ignore the update if there are no monitors to assign to
        if (layoutManager.monitors.length === 0) return;

        const primary_display = display.get_primary_monitor();

        const primary_display_ready = (ext: Ext): boolean => {
            const mm = (global as any).backend.get_monitor_manager();
            const lm = mm ? mm.get_logical_monitors().find((m: any) => m.get_number() === primary_display) : null;
            const area = lm ? { x: lm.x, y: lm.y, width: lm.width, height: lm.height } : null;
            const work_area = ext.monitor_work_area(primary_display);

            if (!area || !work_area) return false;

            return !(area.width === work_area.width && area.height === work_area.height);
        };

        function displays_ready(): boolean {
            const mm = (global as any).backend.get_monitor_manager();
            const logicalMonitors = mm ? mm.get_logical_monitors() : [];
            const count = logicalMonitors.length;

            if (count === 0) return false;

            for (const lm of logicalMonitors) {
                if (!lm) return false;
                if (lm.width < 1 || lm.height < 1) return false;
            }

            return true;
        }

        if (!displays_ready() || !primary_display_ready(this.ext)) {
            if (this.ext._timeouts['displays_updating'] != null) return;
            if (this.ext._timeouts['workareas_update'] != null) utils.source_remove(this.ext._timeouts['workareas_update']);

            const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 500, () => {
                this.ext.register_fn(() => {
                    this.update_display_configuration(workareas_only);
                });

                if (this.ext._timeouts['workareas_update'] === id) {
                    this.ext._timeouts['workareas_update'] = null;
                }

                return false;
            });
            this.ext._timeouts['workareas_update'] = id;

            return;
        }

        // Update every tree on each display with the new dimensions
        const update_tiling = () => {
            if (!this.ext.auto_tiler) return;

            for (const f of this.ext.auto_tiler.forest.forks.values()) {
                if (!f.is_toplevel) continue;

                const display = this.ext.monitor_work_area(f.monitor);

                if (display) {
                    const area = new Rect.Rectangle([display.x, display.y, display.width, display.height]);

                    f.smart_gapped = false;
                    f.set_area(area.clone());
                    this.ext.auto_tiler.update_toplevel(this.ext, f, f.monitor, this.ext.settings.smart_gaps());
                }
            }
        };

        type Migration = [Fork, number, Rectangle, boolean];

        const migrations: Array<Migration> = [];

        const apply_migrations = (assigned_monitors: Set<number>) => {
            if (!migrations) return;

            new exec.OnceExecutor<Migration, Migration[]>(migrations).start(
                500,
                ([fork, new_monitor, workspace, find_workspace]) => {
                    let new_workspace;

                    if (find_workspace) {
                        if (assigned_monitors.has(new_monitor)) {
                            [, new_workspace] = this.find_unused_workspace(new_monitor);
                        } else {
                            assigned_monitors.add(new_monitor);
                            // The first tree, as on a monitor that ignores workspaces.
                            new_workspace = this.ext.should_ignore_workspace(new_monitor) ? null : wom.get_workspace_by_index(0);
                        }
                    } else {
                        new_workspace = fork.workspace;
                    }

                    fork.migrate(this.ext, forest, workspace, new_monitor, new_workspace);
                    fork.set_ratio(fork.length() / 2);

                    return true;
                },
                () => update_tiling(),
            );
        };

        function mark_for_reassignment(ext: Ext, fork: Ecs.Entity) {
            for (const win of forest.iter(fork, node.NodeKind.WINDOW)) {
                if (win.inner.kind === 2) {
                    const entity = win.inner.entity;
                    const window = ext.windows.get(entity);
                    if (window) window.reassignment = true;
                }
            }
        }

        const [old_primary, old_displays] = this.ext.displays;

        const changes = new Map<number, number>();

        // Records which display's windows were moved to what new display's ID
        for (const [entity, w] of this.ext.windows.iter()) {
            if (!w.actor_exists()) continue;

            this.ext.monitors.with(entity, ([mon]) => {
                const assignment = mon === old_primary ? primary_display : w.meta.get_monitor();
                changes.set(mon, assignment);
            });
        }

        // Fetch a new list of monitors
        const updated = new Map();

        for (const monitor of layoutManager.monitors) {
            const mon = monitor as unknown as Monitor;

            const m_rect = new Rectangle([(monitor as any).x, (monitor as any).y, (monitor as any).width, (monitor as any).height]);
            const ws = this.ext.monitor_work_area(mon.index);

            updated.set(mon.index, { area: m_rect, ws });
        }

        const forest = this.ext.auto_tiler.forest;

        if (old_displays.size === updated.size) {
            update_tiling();

            this.ext.displays = [primary_display, updated];

            return;
        }

        this.ext.displays = [primary_display, updated];

        if (utils.map_eq(old_displays, updated)) {
            return;
        }

        if (this.ext._timeouts['displays_updating'] != null) utils.source_remove(this.ext._timeouts['displays_updating']);

        if (this.ext._timeouts['workareas_update'] != null) {
            utils.source_remove(this.ext._timeouts['workareas_update']);
            this.ext._timeouts['workareas_update'] = null;
        }

        // Delay actions in case of temporary connection loss
        const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 2000, () => {
            (() => {
                if (!this.ext.auto_tiler) return;

                const toplevels = [];
                const assigned_monitors = new Set<number>();

                for (const [old_mon, new_mon] of changes) {
                    if (old_mon === new_mon) assigned_monitors.add(new_mon);
                }

                for (const f of forest.forks.values()) {
                    if (f.is_toplevel) {
                        toplevels.push(f);

                        let migration: null | [Fork, number, Rectangle, boolean] = null;

                        const displays = this.ext.displays[1];

                        for (const [old_monitor, new_monitor] of changes) {
                            const display = displays.get(new_monitor);

                            if (!display) continue;

                            if (f.monitor === old_monitor) {
                                f.monitor = new_monitor;
                                f.workspace = wom.get_workspace_by_index(0);
                                migration = [f, new_monitor, display.ws, true];
                            }
                        }

                        if (!migration) {
                            const display = displays.get(f.monitor);
                            if (display) {
                                migration = [f, f.monitor, display.ws, false];
                            }
                        }

                        if (migration) {
                            mark_for_reassignment(this.ext, migration[0].entity);
                            migrations.push(migration);
                        }
                    }
                }

                apply_migrations(assigned_monitors);

                return;
            })();

            if (this.ext._timeouts['displays_updating'] === id) {
                this.ext._timeouts['displays_updating'] = null;
            }
            return false;
        });
        this.ext._timeouts['displays_updating'] = id;
    }

    /** Applies a new display scale: re-reads gap and grid sizes for the new DPI and re-tiles. */
    update_scale() {
        const new_dpi = St.ThemeContext.get_for_stage(((global as any).stage as any)).scale_factor;
        this.ext.dpi = new_dpi;

        // Reload gap and grid values using the new DPI to avoid scaling errors.
        this.ext.load_settings();

        // Retile all forks with updated gap/grid values.
        this.ext.gaps.update_inner_gap();
        this.ext.bottom_panel?.place();
    }
}
