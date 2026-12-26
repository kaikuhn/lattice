import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const handler = Main.windowAttentionHandler;

export function enable_window_attention_handler() {
    if (handler && !handler._windowDemandsAttentionId) {
        handler._windowDemandsAttentionId = (global as any).display.connect('window-demands-attention', (display: any, window: any) => {
            handler._onWindowDemandsAttention(display, window);
        });
    }
}

export function disable_window_attention_handler() {
    if (handler && handler._windowDemandsAttentionId) {
        (global as any).display.disconnect(handler._windowDemandsAttentionId);
        handler._windowDemandsAttentionId = null;
    }
}
