/**
 * Tags that can be attached to window entities with `Ext.add_tag()`.
 *
 * - `Tiled`: set when a window is placed with the keyboard tiling mode (`Tiler.accept`); currently never read.
 * - `Floating`: the user floated a window that would normally be tiled.
 * - `Blocked`: size signals of the window are ignored, e.g. during a drag.
 * - `ForceTile`: the user tiled a window that a floating exception would float.
 */

export let Tiled = 0;
export let Floating = 1;
export let Blocked = 2;
export let ForceTile = 3;
