# Lattice

<p align="left">
  <a href="https://www.typescriptlang.org/"><img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-6.0-3178C6?style=flat-square&logo=typescript&logoColor=white"></a>
  <a href="LICENSE"><img alt="License: GPLv3" src="https://img.shields.io/badge/license-GPLv3-blue?style=flat-square&logo=gnu&logoColor=white"></a>
</p>

An auto-tiling extension for GNOME Shell. Lattice arranges your open windows automatically into a tiled layout, per monitor and per workspace.

> [!WARNING]
> **Work in progress.** Lattice is currently being restructured. Expect breaking changes, and expect parts of the documentation below to be out of date.

Lattice is based on [o-tiling](https://github.com/oliwebd/o-tiling) by oliwebd, which is itself a fork of [System76 Pop Shell](https://github.com/pop-os/shell). It is an independent project and not affiliated with either of them.

---

## What Is Auto-Tiling?

Auto-tiling means your windows are arranged automatically side by side when you open them. Instead of overlapping windows, each app gets its own space on screen. You can resize, move, and swap windows using only your keyboard.

---

## Install from Source

There are no releases yet. To build and install Lattice yourself, you need `git`, Node.js and `pnpm`:

```bash
git clone https://github.com/kaikuhn/lattice.git
cd lattice
pnpm install
make install
```

Then log out and log back in (Wayland needs a session restart) and enable the extension:

```bash
gnome-extensions enable lattice@kaikuhn.github.com
```

> [!NOTE]
> Do not run Lattice together with o-tiling, Pop Shell or another tiling extension. Disable the other one first.

---

## What's New on Top of Pop Shell

These features don't exist in the original Pop Shell.

### Menu Page (Replaces GNOME's Overview)

Lattice brings its own page instead of GNOME's Activities overview. The Super key, the top-left hot corner, the overview button in the panel and a three-finger swipe up open it; the workspace slides up and the page follows it. Swipe down, press Escape or Super again to close it.

- Workspace miniatures on the left, at the same place as on the desktop.
- All apps on the right, sorted alphabetically. The eye button next to the search box lets you choose which apps the grid shows; hidden apps are still found by the search.
- Search for apps, files in your home folder (from GNOME's search index, LocalSearch; set its folders under Settings → Search) and calculations. The folder button next to a file shows it in the file manager. A calculation such as `2+3*4` shows its result; click it or press Enter to continue calculating with it.

### Workspace Miniatures

A column of live workspace miniatures that shows only the area available for tiling. Open it with `Super + W`, or show it permanently on the left of the desktop (Workspace Overview section of the preferences); tiled windows then leave room for it.

- Click a miniature to switch to that workspace.
- Drag a window to another miniature to move it there, or between two miniatures to put it on a new workspace.
- Drag a window to the trash zone at the bottom, or right-click it, to close it. Ctrl+click selects several windows; Delete or Backspace closes them.

### Bottom Panel

A panel at the bottom of the screen replaces GNOME's top bar; turn it off in the Panel section of the preferences to keep GNOME's top bar. It sits in a box like a tiled window, and tiled windows leave room for it. Its colours follow the GNOME theme; the Transparent Panel settings only apply to GNOME's top bar.

- On the left: a button that opens the menu page (optional), then the taskbar with GNOME's favorite apps followed by the other running apps of all workspaces. Click an app to start it or bring it up; click it again to minimize it or cycle through its windows. Middle-click opens a new window, right-click shows GNOME's app menu (pin, new window, quit).
- On the right: the items of GNOME's top bar, such as Quick Settings, the clock and the icons other extensions put there. For tray icons of apps, install the [AppIndicator and KStatusNotifierItem Support](https://extensions.gnome.org/extension/615/appindicator-support/) extension.

### Aura Focus Border

A smooth animated border highlights your currently focused window. It picks up your GNOME system accent color automatically (Blue, Teal, Green, Red, Purple, etc.), or you can set a custom color. Features include:

- Border width and radius: control the thickness (1-10px) and corner roundness (0-30px) of the border.
- Outer glow: a soft glow effect around the border with adjustable opacity and custom color support.
- Window tint overlay: a color tint applied over tiled window backgrounds, with its own enable switch.
- Opacity control: adjust the background tint opacity smoothly with a horizontal scale slider (0-100%).
- Custom overlay color: override the tint color separately from the border color.
- Flexible tint targets: tint only the focused window, or apply it to all tiled windows on the workspace.
- Flicker-free stability: enhanced focus detection and guard clauses prevent visual flickering or redundant border updates during rapid window switching and mouse interactions.

### Interactive Panel Workspace Switcher

An optional, highly interactive workspace switcher that replaces the default GNOME panel dots and indicators:

- Pill-shaped number buttons: a clean, dedicated numbered button for each workspace.
- One-click navigation: click any button to switch directly to that workspace.
- Dynamic active styling: the button for the active workspace uses a subtle border ring and text matching your GNOME accent color.
- Menu toggle: a pill-shaped button with a custom symbolic icon to open or close Lattice's menu page.
- Easy customization: enable or disable it via the Workspace Number Indicator setting under the "Workspace Overview" section in the preferences window.

### Transparent Panel

Make the GNOME top panel transparent. Options include:

- Opacity control, from fully transparent (0%) to fully opaque (100%)
- A blur-style backdrop that adds a subtle dark gradient behind the panel so text stays readable even on bright wallpapers

### Theme Consistency

Applies uniform corner styles to GTK apps and Shell elements without needing the User Themes extension. Choose between:

- Rounded, for consistent rounded corners everywhere
- Sharp, for flat squared corners everywhere
- Works on GTK 3, GTK 4, and GNOME Shell components at the same time

### Layout Presets

One click to rearrange all your windows into a preset layout. Available presets:

- Columns: all windows in equal vertical columns side by side
- Stacked: all windows stacked in horizontal rows
- Grid: a balanced 2x2, 2x3, or 3x2 grid depending on how many windows you have (works with 2 to 6 windows)
- Spiral: alternating horizontal and vertical splits that spiral inward

### Per-Workspace Tiling Toggle

Turn tiling on or off for just the current workspace without affecting any other workspace. Useful when you want one workspace free for floating windows (a design or video canvas, say) while the rest stay auto-tiled.

- Toggle from the panel menu: click Tile This Workspace to flip tiling for whichever workspace you're currently on.
- Instant effect: turning it off immediately detaches every currently tiled window on that workspace back to floating; turning it back on re-tiles every tilable window on it right away.
- Persists across restarts: which workspaces are disabled is saved to `disabled-workspaces` in gsettings, so the state survives extension disable/enable, screen lock, and shell restarts.
- Survives workspace reshuffling: if you insert, remove, or reorder workspaces, Lattice remaps the disabled set so the toggle stays attached to the correct workspace's content rather than a stale index. Removing a workspace entirely clears its toggle state.
- Reflected in the panel: the panel menu indicator updates live to always show the correct on/off state for the workspace you're viewing.

### Soft Enable / Disable

Turn the entire extension on or off from the panel icon without losing any of your settings. When re-enabled, everything restores exactly as you left it.

### Custom Keybinding Support

Every shortcut, navigation, tiling, window movement, and workspace/monitor moves, is fully rebindable from the Shortcuts tab. No `gsettings` editing required:

- Free-text accelerator entry: type any GNOME-style accelerator directly (for example `<Super>Left`) into the shortcut's field.
- Multiple accelerators per action: assign more than one key combo to the same action by separating them with commas (for example `<Super>h, <Super>Left`). Either one will trigger it.
- Live two-way sync: edits apply immediately to the setting, and the field updates itself if the setting changes elsewhere, such as via `gsettings` or the Reset All Settings button.
- Conflict-safe: rebinding onto a key GNOME already uses is handled by the automatic override and restore system described below, so you're never blocked by a collision.

### Window Button Control

Show or hide the minimize, maximize, and close buttons on title bars independently. The original button layout is restored automatically when the extension is disabled.

### Window and Workspace Animations

Configurable in the Appearance tab of preferences:

- Window animations: choose how windows open, close, move, and resize. Default is native GNOME, Hyprland-style adds a bouncy overshoot like Hyprland/niri, and Glide gives a smooth slide in/out.
- Workspace switch animation: choose how switching workspaces looks. None is default GNOME, Slide moves windows while the wallpaper stays fixed, and Swing adds a Hyprland-style elastic overshoot.

### New Window Placement

Choose where a new window attaches in the tiling tree: next to the Active Window (default) or next to the Largest Window currently on screen.

### Snap to Grid (Floating Mode)

Floating (untiled) windows snap to an invisible grid while you drag or resize them, so manual layouts still line up cleanly.

### Mouse-Driven Options

- Mouse cursor follows active window: automatically warps the pointer to whichever window just gained focus.
- Stack with mouse: drag one window on top of another to create a window stack without touching the keyboard.

### Panel Presence Options

- Hide panel icon: remove the Lattice icon and menu from the top panel entirely.
- Show in Quick Settings: once the panel icon is hidden, add an Lattice toggle to the GNOME Quick Settings menu instead.

### Show Window Titles

Independently show or hide title bars on tiled windows, separate from the minimize/maximize/close button toggles.

### Top Smart Gap

When the panel is set to fully transparent (0% opacity), an extra configurable gap appears between the panel and the topmost window edge, replacing the normal top outer gap in that state.

### Debug Mode

A one-click switch under Behavior > Miscellaneous Behavior that raises the extension's log level for verbose troubleshooting output. No manual `gsettings` editing needed before checking `journalctl`.

### Reset All Settings

A Danger Zone section at the bottom of the Behavior page restores every Lattice setting to its default value in a single click.

---

## Core Tiling Features

Everything below is inherited from Pop Shell and improved:

- Auto-tiling engine: windows are arranged in a binary tree layout, per monitor and per workspace. The layout recalculates every time a window opens, closes, or moves.
- Stacking / tabbed mode: stack multiple windows into one tile slot, with a tab bar to switch between them.
- Smart gaps: outer gaps disappear automatically when only one window is open (fully functional even when the active hint Aura border is enabled).
- Multi-monitor support: fully supports multiple displays, hot-plugging, and workspaces-only-on-primary mode.
- Keyboard-first: move, resize, swap, and rotate tiles without touching your mouse.

---

## Default Keyboard Shortcuts

| Action | Shortcut |
|---|---|
| Focus window left / right / up / down | `Super + Alt + Arrows` or `Super + H / J / K / L` |
| Toggle auto-tiling on or off | `Super + T` |
| Toggle floating (free) window | `Super + F` |
| Enter adjustment mode | `Super + Enter` |
| Toggle stacking mode | `Super + S` |
| Open or close the workspace miniatures | `Super + W` |
| Move window to upper workspace | `Super + Shift + Up` |
| Move window to lower workspace | `Super + Shift + Down` |
| Move window to left monitor | `Super + Shift + Ctrl + Left` |
| Move window to right monitor | `Super + Shift + Ctrl + Right` |

All shortcuts can be changed in the Shortcuts tab inside the extension preferences.

---

## Keybinding Conflicts: Override and Restore on Disable

Some of Lattice's shortcuts (`Super + Up`, `Super + Down`, `Super + Left/Right`, and others) overlap with default GNOME shortcuts. Instead of silently failing to bind, or leaving you with a shortcut that fires two actions at once, Lattice temporarily takes over the conflicting accelerator and gives it back automatically.

On enable, before registering one of its own shortcuts, Lattice scans every relevant system schema (`org.gnome.desktop.wm.keybindings`, `org.gnome.shell.keybindings`, `org.gnome.mutter.keybindings`, `org.gnome.mutter.wayland.keybindings`) for the same key combination. If it finds a match, it removes that accelerator from the system binding just long enough to register its own, and remembers exactly what it took: schema, key, and accelerator.

On disable, every accelerator Lattice borrowed is written straight back to its original system binding. Nothing is merged, guessed, or approximated. It's restored to the exact value it had before.

It's also crash- and logout-safe. The list of currently borrowed accelerators is persisted to the `cleared-system-bindings` setting as it changes, not just on a clean shutdown. If GNOME Shell crashes or the session ends uncleanly before `disable()` runs, Lattice detects the leftover entries the next time it starts and restores them right away, so a system shortcut can never end up permanently missing.

Because this runs on every `enable()`/`disable()` cycle, and Lattice has no `session-modes` (see below), this same safety net also fires on every screen lock and unlock. Your system shortcuts are never left in a borrowed state while the screen is locked.

> You never need to manually re-assign a GNOME shortcut that Lattice temporarily overrides. It's always handed back automatically.

---

## Panel Menu

Click the Lattice icon in the top panel to access quick settings:

- Tile This Workspace: enable or disable tiling for just the current workspace
- Layout Presets: instantly switch between Columns, Stacked, Grid, or Spiral layouts
- Active Hint (Aura): toggle the focus border on or off
- Gaps: adjust the space between windows
- Border Radius / Width: customize the focus border appearance
- Floating Window Exceptions: choose which apps should always float
- Settings: open the full preferences window
- Enable Lattice Extension: main on/off switch without losing settings

---

## Known Issues

### Some Windows Are Too Big for the Tile Grid

Some apps (GNOME System Monitor, Steam, and some games, for example) have a built-in minimum window size. If Lattice tries to put them in a space smaller than their minimum, they will overlap other windows instead of shrinking.

How to fix it:

- Add to Floating Exceptions: open the panel menu, go to Floating Window Exceptions, and add the app name (e.g. `gnome-system-monitor`). The tiling engine will leave it alone.
- Use Adjustment Mode: press `Super + Enter` and manually drag the window borders to give the app more room.

> Lattice does not force windows to shrink below their minimum size. Doing so causes crashes and infinite resize loops with GNOME's window manager (Mutter). This is a known design boundary shared with the original Pop Shell.

## Session Mode / Lock-Screen Lifecycle

Lattice has no `session-modes` in `metadata.json`, so it uses GNOME's default `"user"` mode. This means GNOME fully disables and re-enables the extension on every lock/unlock (and on suspend, since suspend locks the screen).

- `disable()`: disconnects all signals, destroys the `Ext` instance, removes the indicator/overlay.
- `enable()`: rebuilds everything. A new `Ext` instance, signals reattached, tiling tree reconstructed.

This is the standard, EGO-compliant approach (no special lock-screen permission needed), unlike Pop Shell or Forge, which skip or bypass this teardown to preserve window layout across a lock. The trade-off is that Lattice's full rebuild runs on every lock, not just occasional suspends, so debug suspend/focus issues with:

```
journalctl --user -f -o cat | grep -i lattice
```

---

## Build from Source

Requirements: Node.js 24, pnpm, `glib-compile-schemas`, `gettext`

```bash
# Install dependencies
pnpm install

# Build
make build

# Package as zip
make pack

# Install locally
make install
```

---

## Creating a Release

Releases are automatically built and published via GitHub Actions when a version tag is pushed.

### Branch Rules
- Production releases must be tagged from the `main` or `master` branch.
- Pre-releases (RC / Beta) must be tagged from the `rc` branch.

### How to Release
1. Make sure the version in `package.json` and `metadata.json` matches and is updated.
2. Commit and push your changes to the appropriate branch (`main`/`master` for production, `rc` for RC/Beta).
3. Create and push a version tag:
   ```bash
   # For a production release (e.g., v2.9.0)
   git tag v2.9.0
   git push origin v2.9.0

   # For a pre-release (e.g., v2.9.0-rc1 or v2.9.0-beta1)
   git tag v2.9.0-beta1
   git push origin v2.9.0-beta1
   ```

---

## Credits

- Based on: [o-tiling](https://github.com/oliwebd/o-tiling) by oliwebd
- Originally forked from: [System76 Pop Shell](https://github.com/pop-os/shell)
- Inspired by: [Forge](https://github.com/forge-ext/forge) and [Just Perfection](https://gitlab.gnome.org/jesserivera/just-perfection)
- License: GPLv3

---

## Bug Reports & Contributions

Found a bug or have an idea? Open an issue or pull request on [GitHub](https://github.com/kaikuhn/lattice). Feedback is always welcome.

---

Happy tiling.
