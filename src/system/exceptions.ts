/**
 * Adding floating exceptions from the panel menu.
 *
 * The rule list itself is a separate GTK application
 * (`floating_exceptions/main.js`) that talks to the extension over stdout. To
 * add a rule for a window, the user picks it in the overview; then a dialog
 * asks whether the rule should cover the whole application or only this
 * window.
 */

import * as log from '../utils/log.js';
import * as Window from '../window/window.js';
import * as utils from '../utils/utils.js';
import * as add_exception from '../ui/dialog_add_exception.js';
import GLib from 'gi://GLib';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import { get_current_path } from '../utils/paths.js';
import type { Ext } from '../extension.js';

/** Floating exception UI. Owned by `Ext` as `ext.exceptions`. */
export class Exceptions {
    ext: Ext;
    exception_selecting: boolean = false; // If set, the user is currently selecting a window to add to floating exceptions

    constructor(ext: Ext) {
        this.ext = ext;
    }

    /**
     * Asks whether to float all windows of `win`'s application or only this
     * window, saves the rule, and reopens the exceptions list.
     */
    exception_add(win: Window.ShellWindow) {
        this.exception_selecting = false;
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

    /** Opens the overview so the user can pick a window; the next focused window is passed to `exception_add`. */
    exception_select() {
        if (this.ext._timeouts['exception_select_timeout'] != null) {
            utils.source_remove(this.ext._timeouts['exception_select_timeout']);
        }
        const id = GLib.timeout_add(GLib.PRIORITY_LOW, 500, () => {
            this.exception_selecting = true;
            (Main as any).overview.show();
            if (this.ext._timeouts['exception_select_timeout'] === id) {
                this.ext._timeouts['exception_select_timeout'] = null;
            }
            return false;
        });
        this.ext._timeouts['exception_select_timeout'] = id;
    }
}
