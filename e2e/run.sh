#!/bin/bash
# End-to-end test: runs the extension in a throwaway headless GNOME Shell with
# its own D-Bus session, settings and data dir, so your real session is untouched.
set -eu
cd "$(dirname "$0")/.."
T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT
EXT="$T/data/gnome-shell/extensions"
mkdir -p "$EXT" "$T/config/slate/layouts" "$T/probe"
echo '{"name": "Big Tall", "type": "paned", "ratio": 0.75}' > "$T/config/slate/layouts/big-tall.json"
echo '{"name": "Nest", "type": "paned", "main": "x", "sec": "x", "panes": [{"type": "paned", "axis": "y"}, {"type": "paned", "axis": "y"}]}' > "$T/config/slate/layouts/nest.json"
echo '{"name": "Fans", "type": "paned", "main": "x", "sec": "x", "panes": [{"type": "fan", "mainLast": true}, {"type": "fan", "mainLast": true}]}' > "$T/config/slate/layouts/fans.json"
cp -rL gnome "$EXT/slate@slate-tile"
cp -r e2e/probe "$EXT/slate-probe@slate-tile"
glib-compile-schemas "$EXT/slate@slate-tile/schemas"

export XDG_DATA_HOME="$T/data" XDG_CONFIG_HOME="$T/config" XDG_CACHE_HOME="$T/cache"
export SLATE_PROBE="$T/probe" SLATE_DISPLAY="slate-test-$$"
exec dbus-run-session -- bash -c '
    gsettings set org.gnome.shell enabled-extensions "[\"slate@slate-tile\", \"slate-probe@slate-tile\"]"
    gsettings set org.gnome.mutter edge-tiling false
    gsettings set org.gnome.shell welcome-dialog-last-shown-version "999"
    # Exercises pointer warping on every focus command.
    gsettings --schemadir "$XDG_DATA_HOME/gnome-shell/extensions/slate@slate-tile/schemas" \
        set org.gnome.shell.extensions.slate mouse-follows-focus true
    gsettings --schemadir "$XDG_DATA_HOME/gnome-shell/extensions/slate@slate-tile/schemas" \
        set org.gnome.shell.extensions.slate layouts "[\"tall\", \"wide\", \"fullscreen\", \"column\", \"big-tall\", \"fan\", \"nest\", \"fans\"]"
    gsettings --schemadir "$XDG_DATA_HOME/gnome-shell/extensions/slate@slate-tile/schemas" \
        set org.gnome.shell.extensions.slate remember-app-workspaces true
    gnome-shell --headless --virtual-monitor 1280x800 --wayland-display "$SLATE_DISPLAY" > "$SLATE_PROBE/shell.log" 2>&1 &
    shell=$!
    node e2e/check.js
    status=$?
    [ $status -ne 0 ] && grep -A12 -E "JS ERROR|probe command" "$SLATE_PROBE/shell.log" | tail -40
    kill $shell
    exit $status
'
