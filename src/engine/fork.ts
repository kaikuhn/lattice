/**
 * A fork is one split in the tiling tree: it divides its area between a left
 * and a right branch, either side by side (horizontal) or on top of each
 * other (vertical).
 *
 * A fork with only a left branch fills its whole area. A toplevel fork is the
 * root of the tree for one monitor and workspace.
 */

import type { Forest } from './forest.js';
import type { Entity } from '../core/ecs.js';
import type { Ext } from '../extension.js';
import type { Rectangle } from '../utils/rectangle.js';
import type { Node } from './node.js';

import * as Ecs from '../core/ecs.js';
import * as Lib from '../utils/lib.js';
import * as node from './node.js';
import * as Rect from '../utils/rectangle.js';
import { ShellWindow } from '../window/window.js';

/** Index of the primary monitor. */
export function get_primary_monitor_index(): number {
    return (global as any).display.get_primary_monitor();
}

const XPOS = 0;
const YPOS = 1;
const WIDTH = 2;
const HEIGHT = 3;

/** A tiling fork contains two children nodes. These nodes may either be windows, stacks or sub-forks. `length_left` is the size of the left branch in pixels along the split direction. */
export class Fork {
    left: Node;
    right: Node | null;
    area: Rectangle;
    entity: Entity;
    on_primary_display: boolean;
    workspace: WorkspaceID;
    length_left: number;
    prev_length_left: number;
    prev_ratio: number = 0.5;
    monitor: number;
    minimum_ratio: number = 0.1;
    orientation: Lib.Orientation = Lib.Orientation.HORIZONTAL;

    orientation_changed: boolean = false;
    is_toplevel: boolean = false;

    smart_gapped: boolean = false;

    /** Tracks toggle count so that we may swap branches when toggled twice */
    private n_toggled: number = 0;

    constructor(
        entity: Entity,
        left: Node,
        right: Node | null,
        area: Rectangle,
        workspace: WorkspaceID,
        monitor: MonitorID,
        orient: Lib.Orientation,
        primary: boolean = false,
    ) {
        this.on_primary_display = primary;
        this.area = area;
        this.left = left;
        this.right = right;
        this.workspace = workspace;
        this.length_left = orient === Lib.Orientation.HORIZONTAL ? this.area.width / 2 : this.area.height / 2;
        this.prev_length_left = this.length_left;
        this.entity = entity;
        this.orientation = orient;
        this.monitor = monitor;
    }

    /** The calculated left area of this fork */
    area_of_left(ext: Ext): Rect.Rectangle {
        return new Rect.Rectangle(
            this.is_horizontal()
                ? [this.area.x, this.area.y, this.length_left - ext.gap_inner_half, this.area.height]
                : [this.area.x, this.area.y, this.area.width, this.length_left - ext.gap_inner_half],
        );
    }

    /** The calculated right area of this fork */
    area_of_right(ext: Ext): Rect.Rectangle {
        let area: [number, number, number, number];

        if (this.is_horizontal()) {
            const x = this.area.x + this.length_left + ext.gap_inner_half;
            const width = this.area.width - this.length_left - ext.gap_inner_half;
            area = [x, this.area.y, width, this.area.height];
        } else {
            const y = this.area.y + this.length_left + ext.gap_inner_half;
            const height = this.area.height - this.length_left - ext.gap_inner_half;
            area = [this.area.x, y, this.area.width, height];
        }

        return new Rect.Rectangle(area);
    }

    /** Size of the fork across the split direction. */
    depth(): number {
        return this.is_horizontal() ? this.area.height : this.area.width;
    }

    /**
     * Returns the direct child branch that holds the window `entity`, also if it
     * is inside a stack. Nested forks are not searched.
     */
    find_branch(entity: Entity): Node | null {
        const locate = (branch: Node): Node | null => {
            switch (branch.inner.kind) {
                case 2:
                    if (Ecs.entity_eq(branch.inner.entity, entity)) {
                        return branch;
                    }

                    break;
                case 3:
                    for (const e of branch.inner.entities) {
                        if (Ecs.entity_eq(e, entity)) {
                            return branch;
                        }
                    }
            }

            return null;
        };

        const node = locate(this.left);
        if (node) return node;

        return this.right ? locate(this.right) : null;
    }

    /** If this fork has a horizontal orientation */
    is_horizontal(): boolean {
        return Lib.Orientation.HORIZONTAL == this.orientation;
    }

    /** Size of the fork along the split direction. */
    length(): number {
        return this.is_horizontal() ? this.area.width : this.area.height;
    }

    /** Prepares replacing window `a` with window `b` in a direct branch. Returns a function that performs the change, or `null` if `a` is not a direct child. */
    replace_window(ext: Ext, a: ShellWindow, b: ShellWindow): null | (() => void) {
        let closure = null;

        const check_right = () => {
            if (this.right) {
                const inner = this.right.inner;
                if (inner.kind === 2) {
                    closure = () => {
                        inner.entity = b.entity;
                    };
                } else if (inner.kind === 3) {
                    const idx = node.stack_find(inner, a.entity);
                    if (idx === null) {
                        closure = null;
                        return;
                    }

                    closure = () => {
                        node.stack_replace(ext, inner, b);
                        inner.entities[idx] = b.entity;
                    };
                }
            }
        };

        switch (this.left.inner.kind) {
            case 1:
                check_right();
                break;
            case 2:
                const inner = this.left.inner;
                if (Ecs.entity_eq(inner.entity, a.entity)) {
                    closure = () => {
                        inner.entity = b.entity;
                    };
                } else {
                    check_right();
                }

                break;
            case 3:
                const inner_s = this.left.inner as node.NodeStack;
                const idx = node.stack_find(inner_s, a.entity);
                if (idx !== null) {
                    const id = idx;
                    closure = () => {
                        node.stack_replace(ext, inner_s, b);
                        inner_s.entities[id] = b.entity;
                    };
                } else {
                    check_right();
                }
        }

        return closure;
    }

    /** Sets a new area for this fork */
    set_area(area: Rectangle): Rectangle {
        this.area = area;
        return this.area;
    }

    /** Sets the size of the left branch. The value is clamped so that each side keeps at least 10% of the fork (and at least 32 px). */
    set_ratio(left_length: number): Fork {
        const fork_len = this.is_horizontal() ? this.area.width : this.area.height;
        const min_split = Math.max(32, Math.round(fork_len * 0.10));
        const clamped = Math.round(Math.max(min_split, Math.min(fork_len - min_split, left_length)));
        this.prev_length_left = clamped;
        this.length_left = clamped;
        return this;
    }

    /** Defines this fork as a top level fork, and records it in the forest */
    set_toplevel(tiler: Forest, entity: Entity, string: string, id: [MonitorID, WorkspaceID]): Fork {
        this.is_toplevel = true;
        tiler.toplevel.set(string, [entity, id]);
        return this;
    }

    /**
     * Computes the target areas of all windows below this fork and reports
     * them to `record`.
     *
     * The split keeps its ratio when the area changes. It snaps to the
     * snap-to-grid size, except when it is close to the middle, where it is
     * kept at exactly half.
     */
    measure(tiler: Forest, ext: Ext, area: Rectangle, record: (win: Entity, parent: Entity, area: Rectangle) => void) {
        let ratio = null;

        const manually_moved = ext.grab_op !== null || ext.tiler.resizing_window;

        if (!this.is_toplevel) {
            if (this.orientation_changed) {
                this.orientation_changed = false;
                ratio = this.length_left / this.depth();
            } else {
                ratio = this.length_left / this.length();
            }

            this.area = this.set_area(area.clone());
        } else if (this.orientation_changed) {
            this.orientation_changed = false;
            ratio = this.length_left / this.depth();
        }

        if (ratio) {
            this.length_left = Math.round(ratio * this.length());
            if (manually_moved) this.prev_ratio = ratio;
        } else if (manually_moved) {
            this.prev_ratio = this.length_left / this.length();
        }

        if (this.right) {
            const [l, p, startpos] = this.is_horizontal() ? [WIDTH, XPOS, this.area.x] : [HEIGHT, YPOS, this.area.y];

            const region = this.area.clone();

            const half = this.area.array[l] / 2;

            const grid_size = this.is_horizontal() ? ext.column_size : ext.row_size;

            let length;
            if (this.length_left > half - grid_size / 2 && this.length_left < half + grid_size / 2) {
                length = half;
            } else {
                const diff = (startpos + this.length_left) % grid_size;
                length = this.length_left - diff + (diff > grid_size / 2 ? grid_size : 0);
                if (length == 0) length = grid_size;
            }

            region.array[l] = length - ext.gap_inner_half;

            this.left.measure(tiler, ext, this.entity, region, record);

            region.array[p] = region.array[p] + length + ext.gap_inner_half;
            region.array[l] = this.area.array[l] - length - ext.gap_inner_half;

            this.right.measure(tiler, ext, this.entity, region, record);
        } else {
            this.left.measure(tiler, ext, this.entity, this.area, record);
        }
    }

    /**
     * Moves this toplevel fork, with all of its windows, to another monitor and
     * workspace and re-tiles it in `area`. Size signals are blocked meanwhile so
     * the moves do not trigger another re-tile.
     */
    migrate(ext: Ext, forest: Forest, area: Rectangle, monitor: number, workspace: WorkspaceID) {
        if (ext.auto_tiler && this.is_toplevel) {
            const primary = get_primary_monitor_index() === monitor;

            this.monitor = monitor;
            this.workspace = workspace;
            this.on_primary_display = primary;

            const blocked = [];

            forest.toplevel.set(forest.string_reps.get(this.entity) as string, [this.entity, [monitor, workspace]]);

            for (const child of forest.iter(this.entity)) {
                switch (child.inner.kind) {
                    case 1:
                        const cfork = forest.forks.get(child.inner.entity);
                        if (!cfork) continue;
                        cfork.workspace = workspace;
                        cfork.monitor = monitor;
                        cfork.on_primary_display = primary;
                        break;
                    case 2:
                        const window = ext.windows.get(child.inner.entity);
                        if (window) {
                            ext.size_signals_block(window);
                            window.reassignment = false;
                            window.known_workspace = workspace;
                            if (workspace) window.meta.change_workspace(workspace);
                            ext.monitors.insert(window.entity, [monitor, workspace]);
                            blocked.push(window);
                        }
                        break;
                    case 3:
                        for (const entity of child.inner.entities) {
                            const stack = ext.auto_tiler.forest.stacks.get(child.inner.idx);
                            if (stack) {
                                stack.workspace = workspace;
                            }

                            const window = ext.windows.get(entity);

                            if (window) {
                                ext.size_signals_block(window);
                                window.known_workspace = workspace;
                                if (workspace) window.meta.change_workspace(workspace);
                                ext.monitors.insert(window.entity, [monitor, workspace]);
                                blocked.push(window);
                            }
                        }
                }
            }

            area.x += ext.gap_outer;
            area.y += ext.gap_outer;
            area.width -= ext.gap_outer * 2;
            area.height -= ext.gap_outer * 2;

            this.set_area(area.clone());
            this.measure(forest, ext, area, forest.on_record());
            forest.arrange(ext, workspace, true);

            for (const window of blocked) {
                ext.size_signals_unblock(window);
            }
        }
    }

    /** Picks the orientation that splits along the longer side. */
    rebalance_orientation() {
        this.set_orientation(
            this.area.height > this.area.width ? Lib.Orientation.VERTICAL : Lib.Orientation.HORIZONTAL,
        );
    }

    /** Sets the orientation and marks it changed, so the next `measure` converts the split ratio. */
    set_orientation(o: Lib.Orientation) {
        if (o !== this.orientation) {
            this.orientation = o;
            this.orientation_changed = true;
        }
    }

    /** Swaps the left branch with the right branch, if there is a right branch */
    swap_branches() {
        if (this.right) {
            const temp = this.left;
            this.left = this.right;
            this.right = temp;
        }
    }

    /** Toggles the orientation of this fork. Every second toggle also swaps the branches, so four toggles cycle through all four layouts. */
    toggle_orientation() {
        this.orientation =
            Lib.Orientation.HORIZONTAL === this.orientation ? Lib.Orientation.VERTICAL : Lib.Orientation.HORIZONTAL;

        this.orientation_changed = true;
        if (this.n_toggled === 1) {
            if (this.right) {
                const tmp = this.right;
                this.right = this.left;
                this.left = tmp;
            }
            this.n_toggled = 0;
        } else {
            this.n_toggled += 1;
        }
    }
}
