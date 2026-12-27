/**
 * Turns off GNOME's "window is ready" notifications while the extension is
 * enabled, and turns them back on when it is disabled.
 *
 * GNOME Shell's own `windowAttentionHandler` is reused; only its signal
 * connection is removed and restored.
 */

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const handler = Main.windowAttentionHandler;

/** Reconnects GNOME's window-attention handler. Called on disable. */
export function enable_window_attention_handler() {
    if (handler && !handler._windowDemandsAttentionId) {
        handler._windowDemandsAttentionId = (global as any).display.connect('window-demands-attention', (display: any, window: any) => {
            handler._onWindowDemandsAttention(display, window);
        });
    }
}

/** Disconnects GNOME's window-attention handler. Called on enable. */
export function disable_window_attention_handler() {
    if (handler && handler._windowDemandsAttentionId) {
        (global as any).display.disconnect(handler._windowDemandsAttentionId);
        handler._windowDemandsAttentionId = null;
    }
}
