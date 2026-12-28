/**
 * Adding floating exceptions from the panel menu.
 *
 * The rule list itself is a separate GTK application
 * (`floating_exceptions/main.js`) that talks to the extension over stdout. To
 * add a rule for a window, the user clicks it; then a dialog asks whether the
 * rule should cover the whole application or only this window.
 */

import * as log from '../utils/log.js';
import * as Window from '../window/window.js';
import * as utils from '../utils/utils.js';
import * as add_exception from '../ui/dialog_add_exception.js';
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import { gettext as _ } from 'resource:///org/gnome/shell/extensions/extension.js';
import { get_current_path } from '../utils/paths.js';
import { Rectangle } from '../utils/rectangle.js';
import { on_click } from '../ui/workspace_view.js';
import type { Ext } from '../extension.js';

/** The topmost window under the point, if any. */
function window_at(x: number, y: number): Meta.Window | null {
    const point = new Rectangle([x, y, 1, 1]);
    // Bottom to top; windows on other workspaces are hidden.
    const actor = global.get_window_actors().filter((a) => a.visible).reverse()
        .find((a) => a.meta_window && Rectangle.from_meta(a.meta_window.get_frame_rect()).contains(point));
    return actor?.meta_window ?? null;
}

/** Floating exception UI. Owned by `Ext` as `ext.exceptions`. */
export class Exceptions {
    ext: Ext;
    private picker: St.Widget | null = null; // Catches the click that picks a window
    private picker_grab: any = null;

    constructor(ext: Ext) {
        this.ext = ext;
    }

    /**
     * Asks whether to float all windows of `win`'s application or only this
     * window, saves the rule, and reopens the exceptions list.
     */
    exception_add(win: Window.ShellWindow) {
        let d = new add_exception.AddExceptionDialog(
            // Cancel
            () => this.exception_dialog(),
            // this_app
            () => {
                let wmclass = win.meta.get_wm_class();
                if (wmclass !== null && wmclass.length === 0) {
                    wmclass = win.name(this.ext);
                }

                if (wmclass) this.ext.conf.add_app_exception(wmclass);
                this.exception_dialog();
            },
            // current-window
            () => {
                let wmclass = win.meta.get_wm_class();
                if (wmclass) this.ext.conf.add_window_exception(wmclass, win.title());
                this.exception_dialog();
            },
            // Reload the tiling config on dialog close
            () => {
                this.ext.conf.reload().then(() => {
                    this.ext.tiling_config_reapply();
                }).catch((e: any) => log.error(e));
            },
        );
        d.open();
    }

    /**
     * Starts the exceptions list as a child process and reacts to its output:
     * `MODIFIED` reloads the rules, `SELECT` lets the user pick a window.
     */
    exception_dialog() {
        let path = get_current_path() + '/floating_exceptions/main.js';

        const event_handler = (event: string): boolean => {
            switch (event) {
                case 'MODIFIED':
                    this.ext.register_fn(() => {
                        this.ext.conf.reload().then(() => {
                            this.ext.tiling_config_reapply();
                        }).catch((e: any) => log.error(e));
                    });
                    break;
                case 'SELECT':
                    this.ext.register_fn(() => this.exception_select());
                    return false;
            }

            return true;
        };

        const ipc = utils.async_process_ipc(['gjs', '--module', path]);

        if (ipc) {
            const generator = (stdout: any, res: any) => {
                try {
                    const [bytes] = stdout.read_line_finish(res);
                    if (bytes) {
                        if (event_handler((new TextDecoder().decode(bytes) as string).trim())) {
                            ipc.stdout.read_line_async(0, ipc.cancellable, generator);
                        }
                    }
                } catch (why) {
                    log.error(`failed to read response from floating exceptions dialog: ${why}`);
                }
            };

            ipc.stdout.read_line_async(0, ipc.cancellable, generator);
        }
    }

    /** After a moment, so the exceptions list has closed, lets the user pick a window. */
    exception_select() {
        if (this.ext._timeouts['exception_select_timeout'] != null) {
            utils.source_remove(this.ext._timeouts['exception_select_timeout']);
        }
        const id = GLib.timeout_add(GLib.PRIORITY_LOW, 500, () => {
            this.pick();
            if (this.ext._timeouts['exception_select_timeout'] === id) {
                this.ext._timeouts['exception_select_timeout'] = null;
            }
            return false;
        });
        this.ext._timeouts['exception_select_timeout'] = id;
    }

    /**
     * Covers the screen to catch one click: the window under it is passed to
     * `exception_add`. Escape, or a click beside every window, goes back to the list.
     */
    private pick() {
        const monitor = Main.layoutManager.primaryMonitor;
        if (!monitor) return;
        const picker = new St.Widget({ reactive: true, width: global.stage.width, height: global.stage.height });
        const hint = new St.Label({
            style_class: 'popup-menu-content lattice-pick-hint',
            text: _('Click the window to float. Escape cancels.'),
        });
        picker.add_child(hint);
        // On the stage first: the label's width depends on its theme style.
        Main.layoutManager.uiGroup.add_child(picker);
        hint.set_position(monitor.x + Math.round((monitor.width - hint.width) / 2), monitor.y + Math.round(monitor.height / 4));

        this.picker = picker;
        this.picker_grab = Main.pushModal(picker, { actionMode: Shell.ActionMode.POPUP });
        picker.grab_key_focus();
        on_click(picker, () => {
            const [x, y] = global.get_pointer();
            this.cancel_pick();
            const win = this.ext.get_window(window_at(x, y));
            if (win) this.exception_add(win);
            else this.exception_dialog();
        });
        picker.connect('key-press-event', (_actor: Clutter.Actor, event: Clutter.Event) => {
            if (event.get_key_symbol() !== Clutter.KEY_Escape) return Clutter.EVENT_PROPAGATE;
            this.cancel_pick();
            this.exception_dialog();
            return Clutter.EVENT_STOP;
        });
    }

    /** Stops picking a window, without a pick; also when the extension is disabled. */
    cancel_pick() {
        if (!this.picker) return;
        Main.popModal(this.picker_grab);
        this.picker.destroy();
        this.picker = null;
        this.picker_grab = null;
    }
}
