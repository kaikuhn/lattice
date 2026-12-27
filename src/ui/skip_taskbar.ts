/**
 * Optionally shows windows that have the skip-taskbar hint in the overview,
 * the workspace thumbnails and the window switcher.
 *
 * This patches methods of GNOME Shell classes; the originals are saved and
 * restored by `hide_skip_taskbar_windows()`. Some windows stay hidden, see
 * `Config.skiptaskbar_shall_hide`.
 */

import * as log from '../utils/log.js';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import { WindowSwitcherPopup } from 'resource:///org/gnome/shell/ui/altTab.js';
import { Workspace } from 'resource:///org/gnome/shell/ui/workspace.js';
// @ts-ignore
import { WorkspaceThumbnail } from 'resource:///org/gnome/shell/ui/workspaceThumbnail.js';
import { WindowPreview } from 'resource:///org/gnome/shell/ui/windowPreview.js';
import type { Ext } from '../extension.js';

// Use null as sentinel (not undefined) so cleanup path triggers reliably.
let default_isoverviewwindow_ws: any = null;
let default_isoverviewwindow_ws_thumbnail: any = null;

// Determine method name once (works for GNOME 46-48 and 49-50).
const WS_OVERVIEW_KEY: string | null =
    '_isOverviewWindow' in (Workspace.prototype as any) ? '_isOverviewWindow'
        : 'isOverviewWindow' in (Workspace.prototype as any) ? 'isOverviewWindow'
            : null;

const WST_OVERVIEW_KEY: string | null =
    '_isOverviewWindow' in (WorkspaceThumbnail.prototype as any) ? '_isOverviewWindow'
        : 'isOverviewWindow' in (WorkspaceThumbnail.prototype as any) ? 'isOverviewWindow'
            : null;
let default_init_appswitcher: any;
let default_getwindowlist_windowswitcher: any;
let default_getcaption_windowpreview: any;

/** Decorates skip_taskbar handling to include specific window types */
export function show_skip_taskbar_windows(ext: Ext) {
    // Handle the overview
    if (WS_OVERVIEW_KEY && default_isoverviewwindow_ws === null) {
        default_isoverviewwindow_ws =
            (Workspace.prototype as any)[WS_OVERVIEW_KEY] ?? null;
        (Workspace.prototype as any)[WS_OVERVIEW_KEY] = function (win: any) {
            const meta_win = win;
            // Guard: call original only if it actually existed
            const base = default_isoverviewwindow_ws
                ? default_isoverviewwindow_ws.call(this, win)
                : false;
            return is_valid_minimize_to_tray(meta_win, ext) || base;
        };
    } else if (!WS_OVERVIEW_KEY) {
        log.warn('Workspace overview method not found. Skip-taskbar feature disabled.');
        return;
    }

    // Handle _getCaption errors
    if (!default_getcaption_windowpreview) {
        default_getcaption_windowpreview = (WindowPreview.prototype as any)._getCaption;
        log.debug(`override (workspace as any)._getCaption`);
        // 3.38+ _getCaption
        (WindowPreview.prototype as any)._getCaption = function () {
            if ((this as any).metaWindow.title) return (this as any).metaWindow.title;

            const tracker = Shell.WindowTracker.get_default();
            const app = tracker.get_window_app((this as any).metaWindow);
            return app ? app.get_name() : '';
        };
    } else {
        log.warn('WindowPreview._getCaption not found. Caption override skipped.');
    }

    // Handle the workspace thumbnail
    if (WST_OVERVIEW_KEY && default_isoverviewwindow_ws_thumbnail === null) {
        default_isoverviewwindow_ws_thumbnail =
            (WorkspaceThumbnail.prototype as any)[WST_OVERVIEW_KEY] ?? null;

        if (default_isoverviewwindow_ws_thumbnail) {
            (WorkspaceThumbnail.prototype as any)[WST_OVERVIEW_KEY] = function (win: any) {
                const meta_win = win.get_meta_window();
                const base = default_isoverviewwindow_ws_thumbnail
                    ? default_isoverviewwindow_ws_thumbnail.call(this, win)
                    : false;
                return is_valid_minimize_to_tray(meta_win, ext) || base;
            };
        }
    }



    // Handle switch-windows
    if (!default_getwindowlist_windowswitcher) {
        default_getwindowlist_windowswitcher = WindowSwitcherPopup.prototype._getWindowList;
        WindowSwitcherPopup.prototype._getWindowList = function () {
            let workspace = null;

            if ((this as any)._settings.get_boolean('current-workspace-only')) {
                const workspaceManager = (global as any).workspace_manager;
                workspace = workspaceManager.get_active_workspace();
            }

            const windows = (global as any).display.get_tab_list(Meta.TabList.NORMAL_ALL, workspace);
            const seen = new Set();
            return windows
                .map((w: any) => {
                    const meta_win = w.is_attached_dialog() ? w.get_transient_for() : w;
                    if (meta_win) {
                        if (!meta_win.skip_taskbar || is_valid_minimize_to_tray(meta_win, ext)) {
                            return meta_win;
                        }
                    }
                    return null;
                })
                .filter((w: any) => {
                    if (w == null || seen.has(w)) return false;
                    seen.add(w);
                    return true;
                }) as Meta.Window[];
        };
    }
}

/** Cleans up and restores the decorators for skip_taskbar when lattice is disabled. Called on extension disable. */
export function hide_skip_taskbar_windows() {
    if (WS_OVERVIEW_KEY && default_isoverviewwindow_ws !== null) {
        if (default_isoverviewwindow_ws) {
            (Workspace.prototype as any)[WS_OVERVIEW_KEY] = default_isoverviewwindow_ws;
        } else {
            // Original didn't exist — remove our patch entirely
            delete (Workspace.prototype as any)[WS_OVERVIEW_KEY];
        }
        default_isoverviewwindow_ws = null;
    }

    if (default_getcaption_windowpreview) {
        (WindowPreview.prototype as any)._getCaption = default_getcaption_windowpreview;
        default_getcaption_windowpreview = null;
    }

    if (WST_OVERVIEW_KEY && default_isoverviewwindow_ws_thumbnail !== null) {
        if (default_isoverviewwindow_ws_thumbnail) {
            (WorkspaceThumbnail.prototype as any)[WST_OVERVIEW_KEY] =
                default_isoverviewwindow_ws_thumbnail;
        } else {
            // Only delete if it's not null/undefined to avoid setting 'null' as a property
            if (WST_OVERVIEW_KEY) {
                delete (WorkspaceThumbnail.prototype as any)[WST_OVERVIEW_KEY];
            }
        }
        default_isoverviewwindow_ws_thumbnail = null;
    }

    if (default_init_appswitcher) {
        // AppSwitcher.prototype._init = default_init_appswitcher;
        default_init_appswitcher = null;
    }

    if (default_getwindowlist_windowswitcher) {
        WindowSwitcherPopup.prototype._getWindowList = default_getwindowlist_windowswitcher;
        default_getwindowlist_windowswitcher = null;
    }
}

/** Checks if a window is a valid minimize-to-tray target */
function is_valid_minimize_to_tray(meta_win: Meta.Window, ext: Ext) {
    const cfg = ext.conf;
    let valid_min_to_tray = false;
    switch (meta_win.window_type) {
        case Meta.WindowType.NORMAL:
        case Meta.WindowType.UTILITY: // Gimp (Non-Single Window Mode)
            // Don't track OR (override redirect)-windows since those are never allowed to be window managed:
            valid_min_to_tray = !meta_win.is_override_redirect();
            break;
    }

    const gnome_shell_wm_class = meta_win.get_wm_class() === 'Gjs' || meta_win.get_wm_class() === 'Gnome-shell';
    const show_skiptb = !cfg.skiptaskbar_shall_hide(meta_win);

    valid_min_to_tray =
        valid_min_to_tray &&
        !meta_win.is_attached_dialog() &&
        show_skiptb &&
        meta_win.skip_taskbar &&
        meta_win.get_wm_class() !== null &&
        !gnome_shell_wm_class;

    return valid_min_to_tray;
}
