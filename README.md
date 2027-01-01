# Slate

An automatic tiling window manager for GNOME and macOS, with classic tiling layouts
(tall, wide, columns, fullscreen, fan and more). The tiling logic is plain JavaScript with no dependencies (`core/`); each
platform is a thin shell around it.

| Platform | Status |
|---|---|
| GNOME Shell 51 (Wayland) | Working: `gnome/` |
| macOS 13+ | Working: `mac/` |
| Windows | Not started |

## macOS

Download `Slate-macOS.dmg` from the
[latest release](https://github.com/clarkehackworth/slate_tile/releases/latest)
and drag Slate to Applications; it updates itself from there. To build it
yourself, on a Mac with the Xcode command line tools (see
[mac/README.md](mac/README.md)):

    make mac
    open mac/build/Slate.app

Slate lives in the menu bar: switch tiling on or off, pick a layout, open
Settings, which has the same pages as on GNOME (the layout editor too: New
Layout, Edit and Copy and Edit on the Layouts tab) plus recorded shortcuts and
start at login. It asks for Accessibility access on first launch. Settings are
in `~/.config/slate/settings.json`, layouts in `~/.config/slate/layouts/` as below.
Shortcuts are the same as GNOME's, with Option for Alt. Spaces are numbered as
in Mission Control. Remembering app spaces moves windows by dragging them with
Control-<number>, so it needs the "Switch to Desktop n" shortcuts on.

Slate uses private macOS APIs (as Amethyst and yabai do) for spaces and for
focusing windows; a macOS update can break them.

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
mouse moves the split. Dragging a window's top or bottom edge where that does
not move a split instead just shortens that one window. It stays that tall as
the fan restacks around it and as you focus back and forth; dropping it
somewhere else, or switching layout, gives it the layout's size again.
Moving windows between workspaces is left to GNOME's own
shortcuts (Super+Shift+PageUp/PageDown); Slate re-tiles both ends.

Settings live in the preferences window (`gnome-extensions prefs slate@slate-tile`):

- **Layouts**: every layout with its icon; switch on the ones to cycle through and order them.
  **New layout** opens an editor: pick a type, set its options and watch a preview with as
  many windows as you like. A layout can hold other layouts, each edited on its own page with
  its tiles picked out in the preview. Your own layouts have an edit button; built-ins a copy-and-edit one.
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
| `fan` | `axis`: `"x"` or `"y"`; `mainLast`; `peekType`: `linear` or `exponential`; `peek`: above 0, up to 1; `topTaper`, `bottomTaper`: `behind`, `front` or `none`; `topStep`, `bottomStep`: 0 to 1 |
| `fullscreen`, `floating` | |

`fan` overlaps the windows like sheets of paper fanned out: each is full height
and as wide as the main one (`ratio` of the screen, 0.1 to 0.99), with the main window on top at
the left (the right with `mainLast`) and an edge of every other window showing
beside it, sharing the width that is left. Clicking or otherwise focusing a
window behind pulls it out and puts it on top as the main window; the others
keep their order. Focus next / previous page through the stack, and shrink /
expand main change how much of the windows behind shows. With `"axis": "y"` the
fan runs down the screen instead: full width, main window at the top (the bottom
with `mainLast`). Built in as `fan`, `fan-left`, `fan-top` and `fan-bottom`:

    {"name": "Fan", "type": "fan", "mainLast": true, "topTaper": "behind", "topStep": 0.02, "ratio": 0.95}
    {"name": "Fan Bottom", "type": "fan", "axis": "y", "mainLast": true, "topTaper": "behind", "bottomTaper": "behind", "topStep": 0.02, "bottomStep": 0.02, "ratio": 0.8}

By default the windows behind are spread evenly, each peeking out the same
amount. `"peekType": "exponential"` instead gives the first window behind the
widest peek and each one after it less, so the last shows least.

With `peek`, each window behind shows that fraction of its own width however
many there are, and the windows narrow as more are added so the fan still
fills the screen. `ratio` and resizing are then ignored:

    {"name": "Fan Peek", "type": "fan", "mainLast": true, "peek": 0.1}

With `topTaper` and `bottomTaper`, that edge of each window moves in so the
windows get shorter as they go: `behind` makes each window behind shorter than
the one in front of it, `front` the other way round so the frontmost is
shortest, `none` not at all. `topStep` and `bottomStep` set how far that edge
moves in per layer, as a share of the screen height (0.05 unless set), up to
0.3 an edge. In a fan down the screen these are the left and right edges:

    {"name": "Fan Stack", "type": "fan", "topTaper": "behind", "bottomTaper": "behind", "topStep": 0.04, "bottomStep": 0.04}

`panes` puts a layout inside each tile of another. The outer layout is worked
out for one window per pane, and each pane's layout fills the tile it gets.
Windows are dealt to the panes in turn, so two fans side by side start balanced
(`column-fans`, four fans in columns, is built in):

    {"name": "Double Fan", "type": "paned", "ratio": 0.5,
     "panes": [{"type": "fan", "peek": 0.15},
               {"type": "fan", "peek": 0.15, "mainLast": true}]}

Any type but `floating` can be a pane, and a pane can have `panes` of its own.
Shrink / expand main move the outer split. A pane starts with the `count` and
`ratio` in the file, and resizing one of its windows with the mouse changes its
own ratio: a fan's window size, say. Each fan is paged
through on its own by focus next / previous. Focus main goes to the first
pane's main window and, from there, on to the next pane's. A window stays in
its pane: drop it in the middle of another pane to move it there (dropped on a
window in its own pane it trades places, as in any layout), and a new window
joins the emptiest pane. Drop a window near the edge of a pane (the outer 12%)
to give it a pane of its own on that side: one of those in the file that is
empty, or else a plain one of the outer layout (a column, among columns). An
edge where the outer layout can't fit another pane counts as the middle. A pane
made this way goes away with its last window. While you drag, the place the
window would go is highlighted. Swap next / previous trade places, and panes, with the neighbour.

On GNOME, the shell's own edge tiling takes over a window dropped right at the
edge of the screen, so it won't fit the pane Slate made for it. Turn it off with
`gsettings set org.gnome.mutter edge-tiling false`.

`count` and `ratio` set the starting number of main windows and main pane size. Left out,
they are 1 and 0.5 (0.8 for a `fan`).
Only built-in layouts have `select-…-layout` shortcuts; your own are reached by cycling.

## Development

    make test   # core unit tests (Node, no dependencies)
    make e2e    # runs the extension in a throwaway headless GNOME Shell

A platform shell implements the small interface documented at the top of
`core/slate.js`: report windows appearing, disappearing and being dragged, and
carry out `setFrame` / `focus` requests.
