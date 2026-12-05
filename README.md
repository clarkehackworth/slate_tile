# Slate

An automatic tiling window manager with [Amethyst](https://github.com/ianyh/Amethyst)-style
layouts. The tiling logic is plain JavaScript with no dependencies (`core/`); each
platform is a thin shell around it.

| Platform | Status |
|---|---|
| GNOME Shell 51 (Wayland) | Working: `gnome/` |
| macOS | Not started |
| Windows | Not started |

## GNOME

    make install

then log out and back in (Wayland can't load a new extension into a running shell) and

    gnome-extensions enable slate@slate-tile

Default shortcuts follow Amethyst, with `mod1` = Shift+Alt and `mod2` = Ctrl+Shift+Alt:

| Shortcut | Command |
|---|---|
| mod1 Space / mod2 Space | cycle layout forward / backward |
| mod1 A / S / D / F | select tall / wide / fullscreen / column |
| mod1 H / L | shrink / expand main pane |
| mod1 , / . | more / fewer windows in main pane |
| mod1 J / K | focus previous / next window |
| mod2 J / K | swap with previous / next window |
| mod1 M / Enter | focus main / swap with main |
| mod1 P / N | focus previous / next screen |
| mod2 H / L | move window to previous / next screen |
| mod1 T / mod2 T | float window / turn tiling on or off |
| mod1 I / Z | show layout name / re-tile |

Dragging a window onto another swaps them; resizing a tiled window with the
mouse moves the split. Moving windows between workspaces is left to GNOME's own
shortcuts (Super+Shift+PageUp/PageDown); Slate re-tiles both ends.

Settings live in the preferences window (`gnome-extensions prefs slate@slate-tile`):

- **Layouts**: every layout with its icon; switch on the ones to cycle through and order them.
- **Workspaces**: Slate remembers the layout of each workspace on each physical monitor
  (by vendor, product and serial number) and restores it whenever that monitor is
  plugged in again. Each monitor uses one layout on every workspace, or one per workspace.
- **Windows**: margins, floating small windows, and remembering which workspace and
  monitor each app was on so it opens there again.

### Layout files

Every layout is a JSON file. Built-ins are in `core/layouts/`; your own go in
`~/.config/slate/layouts/` and are picked up as soon as they're saved. A file with
a built-in's name replaces it.

    {"name": "Big Tall", "type": "paned", "axis": "x", "main": "y", "sec": "y", "ratio": 0.66}

| type | options |
|---|---|
| `paned` | `axis`, `main`, `sec`: `"x"` or `"y"`; `mainLast`, `reverseSec`: `true` |
| `two-pane` | `mainLast` |
| `three-column` | `mainColumn`: `left`, `middle` or `right` |
| `fullscreen`, `floating` | |

`count` and `ratio` set the starting number of main windows and main pane size.
Only built-in layouts have `select-…-layout` shortcuts; your own are reached by cycling.

## Development

    make test   # core unit tests (Node, no dependencies)
    make e2e    # runs the extension in a throwaway headless GNOME Shell

A platform shell implements the small interface documented at the top of
`core/slate.js`: report windows appearing, disappearing and being dragged, and
carry out `setFrame` / `focus` requests.
