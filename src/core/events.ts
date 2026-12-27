/**
 * Event types for the extension's event loop.
 *
 * Signal handlers do not act on windows directly. They wrap the work in one of
 * these events and hand it to `Ext.register()`, which queues it on the
 * executor. `Ext.run()` later dispatches on the `tag` field.
 */

import * as Window from '../window/window.js';
import Meta from 'gi://Meta';

import type { Ext } from '../extension.js';
import type { Rectangle } from '../utils/rectangle.js';

/** Type representing all possible events handled by the extension's system. */
export type ExtEvent = GenericCallback | ManagedWindow | CreateWindow | GlobalEventTag;

/** Event with a generic callback */
export interface GenericCallback {
    tag: 1;
    callback: () => void;
    name?: string;
}

/** Event that handles a registered window */
export interface ManagedWindow {
    tag: 2;
    window: Window.ShellWindow;
    kind: Movement | Basic;
}

/** Event that registers a new window */
export interface CreateWindow {
    tag: 3;
    window: Meta.Window;
}

/** Event for a shell-wide change that is not tied to one window. */
export interface GlobalEventTag {
    tag: 4;
    event: GlobalEvent;
}

/** Shell-wide changes that the extension reacts to. */
export enum GlobalEvent {
    GtkShellChanged,
    GtkThemeChanged,
    MonitorsChanged,
    OverviewShown,
    OverviewHidden,
}

/** A queued move; the target rectangle is stored in `Ext.movements`. */
export interface Movement {
    tag: 1;
}

/** A window state change, see `WindowEvent`. */
export interface Basic {
    tag: 2;
    event: WindowEvent;
}

/** The type of event triggered on a window */
export enum WindowEvent {
    Size,
    Workspace,
    Minimize,
    Maximize,
    Fullscreen,
}

/** Creates a shell-wide event. */
export function global(event: GlobalEvent): GlobalEventTag {
    return { tag: 4, event };
}

/**
 * Queues a move of `window` to `rect`. The rectangle goes into
 * `ext.movements`, so a later move of the same window replaces an earlier one
 * that has not run yet.
 */
export function window_move(ext: Ext, window: Window.ShellWindow, rect: Rectangle): ManagedWindow {
    ext.movements.insert(window.entity, rect);
    return { tag: 2, window, kind: { tag: 1 } };
}

/** Creates an event for a state change of `window`. */
export function window_event(window: Window.ShellWindow, event: WindowEvent): ManagedWindow {
    return { tag: 2, window, kind: { tag: 2, event } };
}
