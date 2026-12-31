// GNOME Shell platform for Slate. All tiling decisions live in core/; this file
// only reports what Mutter's windows are doing and carries out what core asks.
// The extension object itself is the `platform` described in core/slate.js.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {layoutSvg} from './core/layouts.js';
import {COMMANDS, Slate} from './core/slate.js';
import {loadLayouts, userLayoutDir} from './files.js';

const WINDOW_SIGNALS = ['workspace-changed', 'notify::minimized', 'notify::fullscreen',
    'notify::maximized-horizontally', 'notify::maximized-vertically', 'notify::on-all-workspaces'];
const RESIZE_DIRECTIONS = 0xf000; // set in every Meta.GrabOp.RESIZING_* value

const parse = json => {
    try {
        const value = JSON.parse(json);
        return value && typeof value === 'object' ? value : {};
    } catch {
        return {};
    }
};

export default class SlateExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._windows = new Map(); // id -> {win, handlers}
        this._signals = [];
        this._reflowId = 0;
        GLib.mkdir_with_parents(userLayoutDir(), 0o755);
        this._layouts = loadLayouts(this.path);
        this._slate = new Slate(this, this._config());
        this._savedMonitors = this._settings.get_string('monitors');
        this._slate.monitors = parse(this._savedMonitors);

        this._layoutDir = Gio.File.new_for_path(userLayoutDir()).monitor_directory(Gio.FileMonitorFlags.NONE, null);
        this._connect(this._layoutDir, 'changed', () => {
            this._layouts = loadLayouts(this.path);
            this._slate.config = this._config();
            this._queueReflow();
        });
        this._connect(this._settings, 'changed', (_settings, key) => {
            if (key === 'app-workspaces' || key === 'workspace-count')
                return;
            // Our own saves come back here too; only take edits from the preferences window.
            const monitors = this._settings.get_string('monitors');
            if (key === 'monitors' && monitors !== this._savedMonitors) {
                this._savedMonitors = monitors;
                this._slate.monitors = parse(monitors);
            }
            this._slate.config = this._config();
            this._queueReflow();
        });
        this._connect(global.display, 'window-created', (_display, win) => this._trackWhenShown(win));
        this._connect(global.display, 'notify::focus-window', () => {
            const id = this.focusedWindow();
            if (id !== null)
                this._slate.focused(id);
            this._queueReflow(); // a stacked layout brings the focused window forward
        });
        this._connect(global.display, 'grab-op-begin', (_display, win, op) => this._grabBegan(win, op));
        this._connect(global.display, 'grab-op-end', (_display, win, op) => this._grabEnded(win, op));
        for (const signal of ['window-entered-monitor', 'window-left-monitor', 'workareas-changed'])
            this._connect(global.display, signal, () => this._queueReflow());
        this._connect(Main.layoutManager, 'monitors-changed', () => this._queueReflow());
        for (const signal of ['active-workspace-changed', 'notify::n-workspaces'])
            this._connect(global.workspace_manager, signal, () => this._queueReflow());

        for (const name of COMMANDS) {
            Main.wm.addKeybinding(name, this._settings, Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,
                Shell.ActionMode.NORMAL, () => this.command(name));
        }

        for (const actor of global.get_window_actors())
            this._track(actor.meta_window, false);

        this._indicator = new PanelMenu.Button(0.0, this.metadata.name);
        this._indicator.add_child(new St.Icon({icon_name: 'view-grid-symbolic', style_class: 'system-status-icon'}));
        this._indicator.menu.connect('open-state-changed', (_menu, open) => open && this._fillMenu());
        Main.panel.addToStatusArea(this.uuid, this._indicator);
        this._fillMenu(); // an empty menu won't open
    }

    disable() {
        // metadata.json keeps the extension enabled on the lock screen
        // (unlock-dialog) so locking doesn't forget window order and layouts.
        // Keybindings are ActionMode.NORMAL, so they are inert while locked.
        for (const name of COMMANDS)
            Main.wm.removeKeybinding(name);
        this._indicator.destroy();
        this._stopDrag();
        if (this._reflowId)
            GLib.source_remove(this._reflowId);
        this._layoutDir.cancel();
        for (const [object, id] of this._signals)
            object.disconnect(id);
        for (const {win, handlers} of this._windows.values())
            handlers.forEach(id => win.disconnect(id));
        this._settings = this._windows = this._signals = this._slate = this._layoutDir = this._layouts = this._indicator = null;
        this._reflowId = 0;
    }

    // Runs a Slate command, then saves whatever it changed.
    command(name) {
        this._slate.command(name);
        this._queueReflow();
    }

    // --- platform interface (see core/slate.js) ---

    screens() {
        const workspace = global.workspace_manager.get_active_workspace();
        const monitors = this._monitors();
        return Array.from({length: global.display.get_n_monitors()}, (_, id) => {
            const r = workspace.get_work_area_for_monitor(id);
            return {id, ...monitors[id] ?? {key: `monitor-${id}`, name: `Monitor ${id + 1}`}, frame: {x: r.x, y: r.y, w: r.width, h: r.height}};
        });
    }

    // ponytail: spaces are workspace indices, so layout choices stay with the
    // index when workspaces are added or removed. Key by workspace object if
    // that turns out to matter.
    activeSpace(screen) {
        return this._fixedScreen(screen) ? 'all' : global.workspace_manager.get_active_workspace_index();
    }

    currentScreen() {
        return global.display.get_current_monitor();
    }

    window(id) {
        const win = this._windows.get(id)?.win;
        if (!win)
            return null;
        const r = win.get_frame_rect();
        const screen = win.get_monitor();
        const sticky = win.is_on_all_workspaces();
        return {
            screen,
            space: sticky ? 'all' : win.get_workspace().index(),
            frame: {x: r.x, y: r.y, w: r.width, h: r.height},
            // Maximize is a temporary escape from the tile; restoring retiles.
            // A sticky window on a screen that has workspaces belongs to no one space.
            tileable: !win.minimized && !win.is_fullscreen() && !win.is_maximized() && (!sticky || this._fixedScreen(screen)),
        };
    }

    focusedWindow() {
        const id = global.display.focus_window?.get_id();
        return this._windows.has(id) ? id : null;
    }

    setFrame(id, {x, y, w, h}) {
        const {win} = this._windows.get(id);
        win.move_resize_frame(true, x, y, w, h);
        // A window that can't get as small as asked isn't moved by that either.
        win.move_frame(true, x, y);
    }

    // Leaves the stacking alone when it is already right, so that windows
    // floating above the tiles stay there.
    restack(ids) {
        const wins = ids.map(id => this._windows.get(id).win).reverse();
        if (!global.display.sort_windows_by_stacking(wins).every((win, i) => win === wins[i]))
            wins.forEach(win => win.raise());
    }

    focus(id) {
        Main.activateWindow(this._windows.get(id).win);
    }

    moveToScreen(id, screen) {
        this._windows.get(id).win.move_to_monitor(screen);
    }

    warpPointer({x, y}) {
        global.stage.context.get_backend().get_default_seat().warp_pointer(x, y);
    }

    showMessage(text, screen, svg) {
        const icon = svg ? new Gio.BytesIcon({bytes: new GLib.Bytes(new TextEncoder().encode(svg))})
            : Gio.Icon.new_for_string('view-grid-symbolic');
        Main.osdWindowManager.showOne(screen, icon, text);
    }

    // --- internals ---

    // Rebuilt on every open, like the mac tray menu, so it shows the focused screen's layout.
    _fillMenu() {
        const menu = this._indicator.menu;
        menu.removeAll();
        const add = (item, run) => {
            item.connect('activate', run);
            menu.addMenuItem(item);
        };
        add(new PopupMenu.PopupSwitchMenuItem('Tiling', this._slate.enabled), () => this.command('toggle-tiling'));
        menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        const current = this._slate.currentLayout();
        // Only cycle layouts: core ignores select-<layout> for the rest.
        for (const key of this._slate._layoutKeys()) {
            const layout = this._layouts[key];
            const icon = new Gio.BytesIcon({bytes: new GLib.Bytes(new TextEncoder().encode(layoutSvg(layout)))});
            const item = new PopupMenu.PopupImageMenuItem(layout.name, icon);
            item.setOrnament(key === current ? PopupMenu.Ornament.CHECK : PopupMenu.Ornament.NONE);
            add(item, () => this.command(`select-${key}-layout`));
        }
        menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        add(new PopupMenu.PopupMenuItem('Re-tile'), () => this.command('reflow'));
        add(new PopupMenu.PopupMenuItem('Settings…'), () => this.openPreferences());
    }

    _config() {
        const s = this._settings;
        return {
            available: this._layouts,
            layouts: s.get_strv('layouts'),
            margin: s.get_int('window-margin'),
            resizeStep: s.get_int('resize-step') / 100,
            mouseFollowsFocus: s.get_boolean('mouse-follows-focus'),
        };
    }

    // Monitor index -> {key, name}. The key follows the physical monitor, so a
    // monitor gets its own layouts back whichever port or position it comes back on.
    // ponytail: two identical monitors without serial numbers are told apart by connector.
    _monitors() {
        const monitors = [];
        for (const logical of global.backend.get_monitor_manager().get_logical_monitors()) {
            const m = logical.get_monitors()[0];
            const serial = m.get_serial();
            const id = serial && serial !== 'unknown' && !/^(0x)?0*$/.test(serial) ? serial : m.get_connector();
            monitors[logical.get_number()] = {
                key: `${m.get_vendor()}:${m.get_product()}:${id}`,
                name: `${m.get_display_name()} (${m.get_connector()})`,
            };
        }
        return monitors;
    }

    // Saves what core and the app tracker learned, if it changed.
    _save() {
        const set = (key, value) => {
            const json = JSON.stringify(value);
            if (json !== this._settings.get_string(key))
                this._settings.set_string(key, json);
        };
        this._savedMonitors = JSON.stringify(this._slate.monitors);
        set('monitors', this._slate.monitors);
        const count = global.workspace_manager.get_n_workspaces();
        if (count !== this._settings.get_int('workspace-count'))
            this._settings.set_int('workspace-count', count);
        if (!this._settings.get_boolean('remember-app-workspaces'))
            return;
        // ponytail: with several windows of one app open, the last one listed wins.
        const apps = parse(this._settings.get_string('app-workspaces'));
        const monitors = this._monitors();
        const excluded = this._settings.get_strv('app-workspace-exclude');
        for (const {win} of this._windows.values()) {
            const app = win.get_wm_class();
            if (app && !excluded.includes(app) && !win.is_on_all_workspaces())
                apps[app] = {workspace: win.get_workspace().index(), monitor: monitors[win.get_monitor()]?.key};
        }
        set('app-workspaces', apps);
    }

    // An app's first window goes back to the workspace and monitor the app was last on.
    _restoreWorkspace(win) {
        const app = win.get_wm_class();
        const saved = app && !this._settings.get_strv('app-workspace-exclude').includes(app) &&
            parse(this._settings.get_string('app-workspaces'))[app];
        if (!saved || [...this._windows.values()].some(({win: other}) => other.get_wm_class() === app))
            return;
        const monitor = this._monitors().findIndex(m => m?.key === saved.monitor);
        if (monitor >= 0 && monitor !== win.get_monitor())
            win.move_to_monitor(monitor);
        const manager = global.workspace_manager;
        const workspace = manager.get_workspace_by_index(Math.min(saved.workspace, manager.get_n_workspaces() - 1));
        if (workspace && workspace !== win.get_workspace() && !win.is_on_all_workspaces()) {
            win.change_workspace(workspace);
            workspace.activate_with_focus(win, global.get_current_time());
        }
    }

    _connect(object, signal, handler) {
        this._signals.push([object, object.connect(signal, handler)]);
    }

    // With "workspaces on primary display only", every other screen shows the same windows on all workspaces.
    _fixedScreen(screen) {
        return Meta.prefs_get_workspaces_only_on_primary() && screen !== global.display.get_primary_monitor();
    }

    // A new window only has its real type, parent and size limits once it is
    // first shown, and those decide whether it floats.
    _trackWhenShown(win) {
        const id = win.connect('shown', () => {
            win.disconnect(id);
            if (this._slate)
                this._track(win, true);
        });
    }

    _track(win, isNew) {
        const id = win.get_id();
        if (this._windows.has(id) || win.get_window_type() !== Meta.WindowType.NORMAL || win.is_skip_taskbar())
            return;
        if (isNew && this._settings.get_boolean('remember-app-workspaces'))
            this._restoreWorkspace(win);
        const handlers = WINDOW_SIGNALS.map(signal => win.connect(signal, () => this._queueReflow()));
        handlers.push(win.connect('unmanaged', () => {
            this._windows.delete(id);
            this._slate.remove(id);
            this._queueReflow();
        }));
        this._windows.set(id, {win, handlers});
        // Apps that reopen maximized still get tiled.
        if (win.is_maximized())
            win.unmaximize();
        // Only new windows are judged by size: existing ones may be sitting in a small tile.
        const {width, height} = win.get_frame_rect();
        const small = this._settings.get_int('small-window-size');
        const floating = !win.allows_resize() || win.get_transient_for() !== null ||
            this._settings.get_strv('float-classes').includes(win.get_wm_class()) ||
            (isNew && this._settings.get_boolean('float-small-windows') && width * height < small * small);
        this._slate.add(id, floating);
        // A window that took focus before it was tracked was not reported then.
        if (win.has_focus())
            this._slate.focused(id);
        this._queueReflow();
    }

    // While a window is moved, highlights where it would go if dropped now.
    // Polls, as the pointer can move on when the window can't (at the top bar).
    _grabBegan(win, op) {
        this._stopDrag();
        const [fromX, fromY] = global.get_pointer();
        this._grabbedAt = {x: fromX, y: fromY};
        const id = win?.get_id();
        if (!this._windows.has(id) || op & RESIZE_DIRECTIONS)
            return;
        const start = win.get_frame_rect();
        const highlight = new St.Widget({style_class: 'tile-preview', visible: false}); // the shell's own look for it
        global.window_group.add_child(highlight);
        const timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 40, () => {
            const [x, y] = global.get_pointer();
            const rect = this._moved(win, start) ? this._slate.dropRect(id, {x, y}) : null;
            const actor = win.get_compositor_private();
            highlight.visible = !!rect && !!actor;
            if (highlight.visible) {
                highlight.set_position(rect.x, rect.y);
                highlight.set_size(rect.w, rect.h);
                global.window_group.set_child_below_sibling(highlight, actor);
            }
            return GLib.SOURCE_CONTINUE;
        });
        this._drag = {start, highlight, timer};
    }

    _moved(win, start) {
        const now = win.get_frame_rect();
        return now.x !== start.x || now.y !== start.y;
    }

    _stopDrag() {
        const drag = this._drag;
        this._drag = null;
        if (drag) {
            GLib.source_remove(drag.timer);
            drag.highlight.destroy();
        }
        return drag;
    }

    _grabEnded(win, op) {
        const drag = this._stopDrag();
        const id = win?.get_id();
        if (!this._windows.has(id))
            return;
        const [x, y] = global.get_pointer();
        if (op & RESIZE_DIRECTIONS) {
            this._slate.resized(id, this.window(id).frame, this._grabbedAt, {x, y});
        } else if (!drag || this._moved(win, drag.start)) { // not a mere click, or a drag cancelled with Escape
            this._slate.dragEnded(id, {x, y});
        }
        this._queueReflow();
    }

    _queueReflow() {
        if (this._reflowId)
            return;
        this._reflowId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._reflowId = 0;
            this._slate.reflow();
            this._save();
            return GLib.SOURCE_REMOVE;
        });
    }
}
