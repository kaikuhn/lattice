import * as Window from './window.js';
import type { Entity } from '../core/ecs.js';
import type { Ext } from '../extension.js';

export class Borders {
    ext: Ext;
    _bordered_entity: Entity | null = null;

    private _border_cleanup_pending: boolean = false;

    constructor(ext: Ext) {
        this.ext = ext;
    }

    show_border_on_focused() {
        if (!this.ext.settings.active_hint()) {
            this.hide_all_borders();
            return;
        }

        const overlay_all = this.ext.settings.active_hint_overlay_all_windows();
        if (overlay_all) {
            for (const window of this.ext.windows.values()) {
                if (window.same_workspace()) {
                    window.show_border();
                } else {
                    window.hide_border();
                }
            }
            this._bordered_entity = this.ext.focus_window()?.entity ?? null;
        } else {
            const focus = this.ext.focus_window();

            if (!focus && Window.clutter_focus_is_shell_panel()) return;

            // Refresh style for already bordered window to reflect live setting changes.
            if (focus && this._bordered_entity === focus.entity) {
                if (focus.border && focus.border.visible) {
                    focus.update_border_style();
                    return;
                }
            }
            if (focus && Window.clutter_focus_is_shell_panel() && this._bordered_entity !== null) return;

            this.hide_all_borders();
            if (focus && focus.same_workspace()) {
                focus.show_border();
                this._bordered_entity = focus.entity;
            }
        }
    }

    reassert_focused_hint_stack() {
        if (!this.ext.settings.active_hint()) return;
        if (this._bordered_entity === null) return;

        const win = this.ext.windows.get(this._bordered_entity);
        if (!win || !win.border || !win.border.visible) return;
        if (win.meta.is_fullscreen() || win.meta.minimized) return;

        const actor = win.meta.get_compositor_private() as any;
        const parent = actor?.get_parent();
        if (!actor || !parent) return;

        win.stack_border_above_window(actor, parent, win.border);
    }

    hide_all_borders(instant: boolean = false) {
        for (const window of this.ext.windows.values()) {
            window.hide_border();
        }
        this._bordered_entity = null;
        Window.cleanup_main_loop_sources();
    }
}
