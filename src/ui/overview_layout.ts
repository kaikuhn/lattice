/** Makes the overview show each tiled workspace in the same arrangement as on the desktop. */

// WorkspaceLayout is in workspace.js. Imported statically (it is always loaded as part of
// the overview) so enable()/disable() can run synchronously with no import race to guard against.
import { WorkspaceLayout } from 'resource:///org/gnome/shell/ui/workspace.js';
import type { Ext } from '../extension.js';


/**
 * Patches `WorkspaceLayout.prototype._getWindowSlots` (GNOME 48 to 51).
 *
 * The overview moves every window preview from its real position to a slot
 * of GNOME's spread-out layout. On tiled workspaces the slot of each visible
 * window is replaced by its real position, so the previews stay in place.
 */
export class OverviewLayoutManager {
    private _ext: Ext;
    private _origGetWindowSlots: any = null;

    constructor(ext: Ext) {
        this._ext = ext;
    }

    enable(): void {
        const proto = WorkspaceLayout.prototype as any;
        this._origGetWindowSlots = proto._getWindowSlots;

        const self = this;
        proto._getWindowSlots = function (this: any, containerBox: any) {
            const slots = self._origGetWindowSlots.call(this, containerBox);

            const ext = self._ext;
            if (ext._ext_soft_disabled || !ext.auto_tiler) return slots;
            // Without a workspace (secondary monitors when workspaces are only on the primary one) the tree is always used.
            if (this._metaWorkspace && !ext.workspaces.is_workspace_tiled(this._metaWorkspace.index())) return slots;

            const workarea = this._workarea;
            if (!workarea?.width) return slots;

            // Same mapping as vfunc_allocate uses for the real position of a preview.
            const scale = containerBox.get_width() / workarea.width;

            for (const slot of slots) {
                const metaWindow = this._windows.get(slot[4])?.metaWindow;
                // Minimized windows have no real position on the workspace; they keep GNOME's slot.
                if (!metaWindow?.showing_on_its_workspace()) continue;

                // Not preview.boundingBox: it is only updated after this layout pass, so a
                // window that Lattice just moved would be placed at its old position.
                const box = metaWindow.get_frame_rect();
                slot[0] = (box.x - workarea.x) * scale;
                slot[1] = (box.y - workarea.y) * scale;
                slot[2] = box.width * scale;
                slot[3] = box.height * scale;
            }

            return slots;
        };
    }

    /** Restores the original `_getWindowSlots`. */
    disable(): void {
        if (this._origGetWindowSlots) {
            (WorkspaceLayout.prototype as any)._getWindowSlots = this._origGetWindowSlots;
            this._origGetWindowSlots = null;
        }
    }
}
