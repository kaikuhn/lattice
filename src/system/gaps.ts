import type { Ext } from '../extension.js';

export class Gaps {
    ext: Ext;

    constructor(ext: Ext) {
        this.ext = ext;
    }

    on_gap_inner() {
        const current = this.ext.settings.gap_inner();
        this.set_gap_inner(current);
        const prev_gap = this.ext.gap_inner_prev / 4 / this.ext.dpi;

        if (current != prev_gap) {
            this.update_inner_gap();
        }
    }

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

    on_gap_outer() {
        const current = this.ext.settings.gap_outer();
        this.set_gap_outer(current);

        const prev_gap = this.ext.gap_outer_prev / 4 / this.ext.dpi;
        const diff = current - prev_gap;

        if (diff != 0) {
            this.set_gap_outer(current);
            this.compute_gap_top();
            this.update_outer_gap(diff);
        }
    }

    /** Recompute gap_top based on panel transparency state */
    compute_gap_top() {
        const is_fully_transparent = this.ext.settings.panel_transparency()
            && this.ext.settings.panel_transparency_opacity() === 0;
        if (is_fully_transparent) {
            this.ext.gap_top = this.ext.settings.panel_top_gap() * 4 * this.ext.dpi;
        } else {
            this.ext.gap_top = this.ext.gap_outer;
        }
    }

    /** Called when panel-top-gap setting changes */
    on_gap_top() {
        const was = this.ext.gap_top;
        this.compute_gap_top();
        const diff_top = (this.ext.gap_top - was) / 4 / this.ext.dpi;
        if (diff_top !== 0) {
            this.update_top_gap(diff_top);
        }
    }

    /** Re-tile all toplevel forks to apply a changed top-side gap */
    update_top_gap(_diff: number) {
        if (this.ext.auto_tiler) {
            for (const [entity] of this.ext.auto_tiler.forest.toplevel.values()) {
                const fork = this.ext.auto_tiler.forest.forks.get(entity);
                if (fork) {
                    this.ext.auto_tiler.update_toplevel(
                        this.ext, fork, fork.monitor, this.ext.settings.smart_gaps()
                    );
                }
            }
        }
    }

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

    set_gap_inner(gap: number) {
        this.ext.gap_inner_prev = this.ext.gap_inner;
        this.ext.gap_inner = gap * 4 * this.ext.dpi;
        this.ext.gap_inner_half = this.ext.gap_inner / 2;
    }

    set_gap_outer(gap: number) {
        this.ext.gap_outer_prev = this.ext.gap_outer;
        this.ext.gap_outer = gap * 4 * this.ext.dpi;
        // Keep gap_top in sync whenever gap_outer changes
        this.compute_gap_top();
    }
}
