/**
 * Applies the inner and outer gap settings.
 *
 * The settings store gaps in steps of 4 logical pixels; the values on `Ext`
 * (`gap_inner`, `gap_outer`) are in physical pixels.
 */

import type { Ext } from '../extension.js';

/** Gap handling. Owned by `Ext` as `ext.gaps`. */
export class Gaps {
    ext: Ext;

    constructor(ext: Ext) {
        this.ext = ext;
    }

    /** Called when the inner gap setting changes: updates the value and re-tiles if it changed. */
    on_gap_inner() {
        const current = this.ext.settings.gap_inner();
        this.set_gap_inner(current);
        const prev_gap = this.ext.gap_inner_prev / 4 / this.ext.dpi;

        if (current != prev_gap) {
            this.update_inner_gap();
        }
    }

    /** Re-tiles all trees (or snapped windows without auto-tiling) after the inner gap changed. */
    update_inner_gap() {
        if (this.ext.auto_tiler) {
            for (const [entity] of this.ext.auto_tiler.forest.toplevel.values()) {
                const fork = this.ext.auto_tiler.forest.forks.get(entity);
                if (fork) {
                    this.ext.auto_tiler.tile(this.ext, fork, fork.area);
                }
            }
        } else {
            this.ext.update_snapped();
        }
    }

    /** Called when the outer gap setting changes: updates the values and resizes the trees. */
    on_gap_outer() {
        const current = this.ext.settings.gap_outer();
        this.set_gap_outer(current);

        const prev_gap = this.ext.gap_outer_prev / 4 / this.ext.dpi;
        const diff = current - prev_gap;

        if (diff != 0) {
            this.set_gap_outer(current);
            this.update_outer_gap(diff);
        }
    }

    /** Grows or shrinks every tree by the change in outer gap (`diff`, in setting steps) and re-tiles. */
    update_outer_gap(diff: number) {
        if (this.ext.auto_tiler) {
            for (const [entity] of this.ext.auto_tiler.forest.toplevel.values()) {
                const fork = this.ext.auto_tiler.forest.forks.get(entity);

                if (fork) {
                    fork.area.array[0] += diff * 4;
                    fork.area.array[1] += diff * 4;
                    fork.area.array[2] -= diff * 8;
                    fork.area.array[3] -= diff * 8;

                    this.ext.auto_tiler.tile(this.ext, fork, fork.area);
                }
            }
        } else {
            this.ext.update_snapped();
        }
    }

    /** Called when smart gaps is toggled: re-fits every tree that holds a single window. */
    on_smart_gap() {
        if (this.ext.auto_tiler) {
            const smart_gaps = this.ext.settings.smart_gaps();
            for (const [entity, [mon]] of this.ext.auto_tiler.forest.toplevel.values()) {
                const node = this.ext.auto_tiler.forest.forks.get(entity);
                if (node?.right === null) {
                    this.ext.auto_tiler.update_toplevel(this.ext, node, mon, smart_gaps);
                }
            }
        }
    }

    /** Converts the inner gap setting to pixels and stores it, keeping the previous value. */
    set_gap_inner(gap: number) {
        this.ext.gap_inner_prev = this.ext.gap_inner;
        this.ext.gap_inner = gap * 4 * this.ext.dpi;
        this.ext.gap_inner_half = this.ext.gap_inner / 2;
    }

    /** Converts the outer gap setting to pixels and stores it, keeping the previous value. */
    set_gap_outer(gap: number) {
        this.ext.gap_outer_prev = this.ext.gap_outer;
        this.ext.gap_outer = gap * 4 * this.ext.dpi;
    }
}
