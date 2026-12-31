/**
 * Global type declarations for the extension code: the GJS and GNOME Shell
 * typings from `@girs`, plus a few shared helper types and GJS globals.
 */

import "@girs/gjs";
import "@girs/gjs/dom";
import "@girs/gnome-shell/ambient";
import "@girs/gnome-shell/extensions/global";
import type Meta from "gi://Meta";

// ─── Global convenience types ──────────────────────────────────────────────
declare global {
    type SignalID = number;
    // null: the tree of a secondary monitor while workspaces only apply to the primary one.
    type WorkspaceID = Meta.Workspace | null;
    type MonitorID = number;

    interface Rectangular {
        x: number;
        y: number;
        width: number;
        height: number;
    }

    namespace GObject {
        type SignalID = number;
    }

    const global: any;
    const log: (msg: string) => void;
    const print: (msg: string) => void;
    const printerr: (msg: string) => void;
    const imports: any;
    const ARGV: string[];
}

