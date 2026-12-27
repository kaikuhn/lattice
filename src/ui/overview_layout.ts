/** Makes the overview show each tiled workspace in the same arrangement as on the desktop. */

// WorkspaceLayout is in workspace.js. Imported statically (it is always loaded as part of
// the overview) so enable()/disable() can run synchronously with no import race to guard against.
import { Workspace, WorkspaceLayout } from 'resource:///org/gnome/shell/ui/workspace.js';
import GLib from 'gi://GLib';
import type { Ext } from '../extension.js';


/**
 * Patches two methods of GNOME's overview (GNOME 48 to 51), on tiled workspaces only:
 *
 * - `WorkspaceLayout._getWindowSlots`: the overview moves every window preview
 *   from its real position to a slot of GNOME's spread-out layout. The slot of
 *   each visible window is replaced by its real position, so previews stay in place.
 * - `Workspace._doRemoveWindow`: after a window closes, GNOME freezes the layout
 *   until the pointer rests, so previews do not jump under it. Lattice resizes the
 *   other windows right away, so the freeze is lifted to keep the previews in step.
 */
export class OverviewLayoutManager {
    private _ext: Ext;
    private _origGetWindowSlots: any = null;
    private _origDoRemoveWindow: any = null;

    constructor(ext: Ext) {
        this._ext = ext;
    }

    /** Without a workspace (secondary monitors when workspaces are only on the primary one) the tree is always used. */
    private _shows_real_layout(metaWorkspace: any): boolean {
        const ext = this._ext;
        if (ext._ext_soft_disabled || !ext.auto_tiler) return false;
        return !metaWorkspace || ext.workspaces.is_workspace_tiled(metaWorkspace.index());
    }

    enable(): void {
        const self = this;

        const layout_proto = WorkspaceLayout.prototype as any;
        this._origGetWindowSlots = layout_proto._getWindowSlots;
        layout_proto._getWindowSlots = function (this: any, containerBox: any) {
            const slots = self._origGetWindowSlots.call(this, containerBox);
            if (!self._shows_real_layout(this._metaWorkspace)) return slots;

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

        const workspace_proto = Workspace.prototype as any;
        this._origDoRemoveWindow = workspace_proto._doRemoveWindow;
        workspace_proto._doRemoveWindow = function (this: any, ...args: any[]) {
            self._origDoRemoveWindow.apply(this, args);
            if (!this._layoutFrozenId || !self._shows_real_layout(this.metaWorkspace)) return;

            GLib.source_remove(this._layoutFrozenId);
            this._layoutFrozenId = 0;
            this._container.layout_manager.layout_frozen = false;
        };
    }

    /** Restores the original methods. */
    disable(): void {
        if (this._origGetWindowSlots) {
            (WorkspaceLayout.prototype as any)._getWindowSlots = this._origGetWindowSlots;
            this._origGetWindowSlots = null;
        }
        if (this._origDoRemoveWindow) {
            (Workspace.prototype as any)._doRemoveWindow = this._origDoRemoveWindow;
            this._origDoRemoveWindow = null;
        }
    }
}
