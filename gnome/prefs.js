import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';
import Soup from 'gi://Soup?version=3.0';
import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {layoutSvg} from './core/layouts.js';
import {editLayout} from './editor.js';
import {builtinLayoutDir, loadLayouts, userLayoutDir} from './files.js';

const icon = (layout, size = 48) => new Gtk.Image({
    gicon: new Gio.BytesIcon({bytes: new GLib.Bytes(new TextEncoder().encode(layoutSvg(layout)))}),
    pixel_size: size,
});

const parse = json => {
    try {
        return JSON.parse(json) ?? {};
    } catch {
        return {};
    }
};

// WM class -> label, from installed apps plus classes already seen in app-workspaces.
// ponytail: guesses the class from StartupWMClass or the desktop id, which is right
// for most GTK/flatpak apps; the free-text row covers the rest.
const knownClasses = settings => {
    const known = new Map();
    for (const app of Gio.AppInfo.get_all()) {
        if (!app.should_show())
            continue;
        const cls = app.get_startup_wm_class?.() || app.get_id()?.replace(/\.desktop$/, '');
        if (cls)
            known.set(cls, `${app.get_display_name()} (${cls})`);
    }
    for (const cls of Object.keys(parse(settings.get_string('app-workspaces'))))
        if (!known.has(cls))
            known.set(cls, cls);
    return [...known].sort((a, b) => a[1].localeCompare(b[1]));
};

// Expandable list of WM classes stored in a string-array key: remove buttons,
// a searchable app drop-down, and a text row for classes not in the list.
const classList = (settings, key, title) => {
    const expander = new Adw.ExpanderRow({title});
    const known = knownClasses(settings);
    const labels = new Map(known);
    let rows = [];
    const get = () => settings.get_strv(key);
    const add = cls => cls && !get().includes(cls) && settings.set_strv(key, [...get(), cls]);
    const refresh = () => {
        rows.forEach(r => expander.remove(r));
        rows = get().map(cls => {
            const row = new Adw.ActionRow({title: labels.get(cls) ?? cls});
            const del = new Gtk.Button({icon_name: 'user-trash-symbolic', valign: Gtk.Align.CENTER,
                css_classes: ['flat'], tooltip_text: 'Remove'});
            del.connect('clicked', () => settings.set_strv(key, get().filter(c => c !== cls)));
            row.add_suffix(del);
            expander.add_row(row);
            return row;
        });
        expander.subtitle = rows.length ? `${rows.length} app${rows.length > 1 ? 's' : ''}` : 'None';
    };

    const picker = new Adw.ComboRow({
        title: 'Add app',
        model: Gtk.StringList.new(['Choose…', ...known.map(([, label]) => label)]),
        enable_search: true,
        expression: Gtk.PropertyExpression.new(Gtk.StringObject, null, 'string'),
    });
    picker.connect('notify::selected', () => {
        if (picker.selected > 0 && picker.selected !== Gtk.INVALID_LIST_POSITION) {
            add(known[picker.selected - 1][0]);
            picker.selected = 0;
        }
    });
    const entry = new Adw.EntryRow({title: 'Add WM class by name', show_apply_button: true});
    entry.connect('apply', () => {
        add(entry.text.trim());
        entry.text = '';
    });
    expander.add_row(picker);
    expander.add_row(entry);
    settings.connect(`changed::${key}`, refresh);
    refresh();
    return expander;
};

// ponytail: keybindings aren't listed here; edit them with dconf-editor or
// `gsettings --schemadir`. Add shortcut rows if that gets annoying.
export default class SlatePreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        window._settings = settings; // keep alive with the window
        window.set_default_size(720, 800);
        this._layouts = loadLayouts(this.path);
        window.add(this._layoutsPage(window, settings));
        window.add(this._workspacesPage(settings));
        window.add(this._windowsPage(settings));
        window.add(this._versionPage());
    }

    _versionPage() {
        const repo = 'https://github.com/clarkehackworth/slate_tile';
        const version = this.metadata['version-name'];
        const page = new Adw.PreferencesPage({title: 'Version', icon_name: 'help-about-symbolic'});
        const group = new Adw.PreferencesGroup();
        page.add(group);
        const info = (title, subtitle) => group.add(new Adw.ActionRow({title, subtitle, subtitle_selectable: true}));
        info('Version', version);
        info('Author', 'Clarke Hackworth');
        const link = new Adw.ActionRow({title: 'GitHub', subtitle: repo, activatable: true});
        link.connect('activated', () => Gtk.show_uri(null, repo, Gdk.CURRENT_TIME));
        group.add(link);

        const status = new Gtk.Label({css_classes: ['dim-label'], label: 'Checking…'});
        const button = new Gtk.Button({label: 'Update', valign: Gtk.Align.CENTER, visible: false});
        const row = new Adw.ActionRow({title: 'Updates'});
        row.add_suffix(status);
        row.add_suffix(button);
        group.add(row);
        // ponytail: the extension can't replace itself (needs a shell restart), so Update opens the releases page.
        button.connect('clicked', () => Gtk.show_uri(null, `${repo}/releases/latest`, Gdk.CURRENT_TIME));
        const session = new Soup.Session({timeout: 10});
        const msg = Soup.Message.new('GET', 'https://api.github.com/repos/clarkehackworth/slate_tile/releases/latest');
        session.send_and_read_async(msg, GLib.PRIORITY_DEFAULT, null, (_s, res) => {
            try {
                const bytes = session.send_and_read_finish(res);
                if (msg.get_status() !== Soup.Status.OK)
                    throw new Error(`HTTP ${msg.get_status()}`);
                const release = JSON.parse(new TextDecoder().decode(bytes.get_data()));
                const latest = release.tag_name.replace(/^v/, '');
                // A newer tag only counts once its zip is uploaded (the release is created before assets).
                const ready = release.assets.some(a => a.name.endsWith('.shell-extension.zip'));
                const newer = latest.localeCompare(version, undefined, {numeric: true}) > 0 && ready;
                status.label = newer ? `Version ${latest} is available` : 'Up to date';
                button.visible = newer;
            } catch {
                status.label = "Couldn't check for updates";
            }
        });
        return page;
    }

    _layoutsPage(window, settings) {
        const page = new Adw.PreferencesPage({title: 'Layouts', icon_name: 'view-grid-symbolic'});
        const list = new Adw.PreferencesGroup({
            title: 'Layouts',
            description: 'Switched-on layouts are the ones Shift+Alt+Space cycles through, in this order.',
        });
        page.add(list);
        const create = new Gtk.Button({label: 'New layout', valign: Gtk.Align.CENTER});
        create.connect('clicked', () => editLayout(window, {name: '', type: 'paned'}, null, Object.keys(this._layouts)));
        list.header_suffix = create;

        let rows = [];
        const fill = () => {
            rows.forEach(row => list.remove(row));
            const cycle = settings.get_strv('layouts').filter(key => key in this._layouts);
            const rest = Object.keys(this._layouts).filter(key => !cycle.includes(key))
                .sort((a, b) => this._layouts[a].name.localeCompare(this._layouts[b].name));
            rows = [...cycle, ...rest].map(key => {
                const layout = this._layouts[key];
                const row = new Adw.ActionRow({title: layout.name, subtitle: GLib.path_get_basename(layout.file)});
                row.add_prefix(icon(layout));
                const i = cycle.indexOf(key);
                const move = (iconName, tooltip, to) => {
                    const button = new Gtk.Button({icon_name: iconName, tooltip_text: tooltip, valign: Gtk.Align.CENTER,
                        css_classes: ['flat'], sensitive: to >= 0 && to < cycle.length});
                    button.connect('clicked', () => {
                        const next = [...cycle];
                        [next[i], next[to]] = [next[to], next[i]];
                        settings.set_strv('layouts', next);
                    });
                    row.add_suffix(button);
                };
                if (i >= 0) {
                    move('go-up-symbolic', 'Earlier in the cycle', i - 1);
                    move('go-down-symbolic', 'Later in the cycle', i + 1);
                }
                // Edit in place. A built-in writes to an overlay file of the same
                // name in the user dir, which replaces it (see loadLayouts).
                const mine = layout.file.startsWith(`${userLayoutDir()}/`);
                const file = mine ? layout.file : `${userLayoutDir()}/${GLib.path_get_basename(layout.file)}`;
                const edit = new Gtk.Button({icon_name: 'document-edit-symbolic',
                    tooltip_text: 'Edit', valign: Gtk.Align.CENTER, css_classes: ['flat']});
                edit.connect('clicked', () => editLayout(window, layout.def, file, Object.keys(this._layouts)));
                row.add_suffix(edit);
                const copy = new Gtk.Button({icon_name: 'edit-copy-symbolic', tooltip_text: 'Copy and edit',
                    valign: Gtk.Align.CENTER, css_classes: ['flat']});
                copy.connect('clicked', () => editLayout(window, {...layout.def, name: `${layout.name} copy`},
                    null, Object.keys(this._layouts)));
                row.add_suffix(copy);
                const toggle = new Gtk.Switch({active: i >= 0, valign: Gtk.Align.CENTER});
                toggle.connect('notify::active', () => settings.set_strv('layouts',
                    toggle.active ? [...cycle, key] : cycle.filter(k => k !== key)));
                row.add_suffix(toggle);
                row.activatable_widget = toggle;
                list.add(row);
                return row;
            });
        };
        fill();
        settings.connect('changed::layouts', fill);

        const files = new Adw.PreferencesGroup({
            title: 'Layout files',
            description: 'New layout and the edit buttons above write these for you. Each layout is a JSON file, e.g. big-tall.json:\n' +
                '{"name": "Big Tall", "type": "paned", "axis": "x", "ratio": 0.66}\n' +
                'Types: paned (options axis, main, sec: "x" or "y"; mainLast, reverseSec: true), ' +
                'two-pane (mainLast), three-column (mainColumn: left, middle or right), fan (mainLast, peek), fullscreen, floating. ' +
                'count and ratio set the starting main pane. A file named like a built-in replaces it.',
        });
        page.add(files);
        const folder = (title, dir) => {
            const row = new Adw.ActionRow({title, subtitle: dir, subtitle_selectable: true});
            const button = new Gtk.Button({label: 'Open', valign: Gtk.Align.CENTER});
            button.connect('clicked', () => {
                GLib.mkdir_with_parents(dir, 0o755);
                new Gtk.FileLauncher({file: Gio.File.new_for_path(dir)}).launch(window, null, null);
            });
            row.add_suffix(button);
            files.add(row);
        };
        folder('Your layouts', userLayoutDir());
        folder('Built-in layouts (copy one to start)', builtinLayoutDir(this.path));

        GLib.mkdir_with_parents(userLayoutDir(), 0o755);
        window._layoutDir = Gio.File.new_for_path(userLayoutDir()).monitor_directory(Gio.FileMonitorFlags.NONE, null);
        window._layoutDir.connect('changed', () => {
            this._layouts = loadLayouts(this.path);
            fill();
            this._refreshWorkspaces?.();
        });
        return page;
    }

    // One group per monitor Slate has seen, with the layout for each workspace.
    // Rebuilt whenever a monitor or workspace comes or goes, or a layout is picked
    // with the keyboard; window size changes alone don't count.
    _workspacesPage(settings) {
        const page = new Adw.PreferencesPage({title: 'Workspaces', icon_name: 'video-display-symbolic'});
        // What the page shows, so changes to anything else can be ignored.
        const shown = monitors => JSON.stringify(Object.entries(monitors).map(([key, m]) =>
            [key, m.name, m.layout, m.sameForAll !== false, Object.entries(m.spaces ?? {}).map(([space, sp]) => [space, sp.layout])]));
        let showing = null;
        let groups = [];
        // Edit the latest saved state, not a copy, so sizes the extension saved meanwhile survive.
        // Our own edits don't rebuild the page, so the dropdown being used stays put.
        const update = edit => {
            const latest = parse(settings.get_string('monitors'));
            edit(latest);
            showing = shown(latest);
            settings.set_string('monitors', JSON.stringify(latest));
        };
        const cycleFirst = () => settings.get_strv('layouts').find(k => k in this._layouts);

        const fill = (force = false) => {
            const monitors = parse(settings.get_string('monitors'));
            if (!force && shown(monitors) === showing)
                return;
            showing = shown(monitors);
            groups.forEach(g => page.remove(g));
            groups = [new Adw.PreferencesGroup({
                description: Object.keys(monitors).length
                    ? 'Slate Tile remembers the layouts of every monitor and uses them again whenever ' +
                      'that monitor is plugged back in. Each monitor can use one layout everywhere, ' +
                      'or a different one on each workspace.'
                    : 'No monitors seen yet. They appear here once the extension is on.',
            })];
            for (const [monitorKey, monitor] of Object.entries(monitors)) {
                const group = new Adw.PreferencesGroup({title: monitor.name ?? monitorKey});
                const forget = new Gtk.Button({label: 'Forget', valign: Gtk.Align.CENTER, css_classes: ['flat']});
                forget.connect('clicked', () => {
                    update(latest => delete latest[monitorKey]);
                    fill(true);
                });
                group.header_suffix = forget;
                const same = new Gtk.CheckButton({active: monitor.sameForAll !== false, valign: Gtk.Align.CENTER});
                const sameRow = new Adw.ActionRow({title: 'Use one layout', activatable_widget: same});
                sameRow.add_prefix(same);
                group.add(sameRow);

                const shrink = new Gtk.Switch({active: !!monitor.shrinkSingle, valign: Gtk.Align.CENTER});
                const shrinkRow = new Adw.ActionRow({
                    title: 'Shrink single window',
                    subtitle: 'A lone window gets the size of the main window when two are open',
                    activatable_widget: shrink,
                });
                shrinkRow.add_suffix(shrink);
                group.add(shrinkRow);
                shrink.connect('notify::active', () => update(latest => {
                    if (latest[monitorKey])
                        latest[monitorKey].shrinkSingle = shrink.active;
                }));

                // Unset, the monitor uses the first layout in the cycle; show that one.
                const main = this._layoutCombo('', monitor.layout ?? cycleFirst(), null,
                    key => update(latest => {
                        if (latest[monitorKey])
                            latest[monitorKey].layout = key;
                    }));
                group.add(main);

                // A screen showing the same windows on every workspace (workspaces on
                // the primary display only) has just the one.
                const count = settings.get_int('workspace-count');
                const spaces = 'all' in (monitor.spaces ?? {}) ? ['all'] : Array.from({length: count}, (_, i) => String(i));
                const spaceRows = spaces.map(space => {
                    const title = space === 'all' ? 'All workspaces' : `Workspace ${Number(space) + 1}`;
                    const row = this._layoutCombo(title, monitor.spaces?.[space]?.layout, 'Default',
                        key => update(latest => {
                            const m = latest[monitorKey];
                            if (m)
                                ((m.spaces ??= {})[space] ??= {layout: null, states: {}}).layout = key;
                        }));
                    group.add(row);
                    return row;
                });

                const showSame = () => {
                    main.title = same.active ? 'Layout' : 'Default layout';
                    main.subtitle = same.active ? '' : 'Used by workspaces set to Default';
                    spaceRows.forEach(row => (row.visible = !same.active));
                };
                showSame();
                same.connect('toggled', () => {
                    showSame();
                    update(latest => {
                        if (latest[monitorKey])
                            latest[monitorKey].sameForAll = same.active;
                    });
                });
                groups.push(group);
            }
            groups.forEach(g => page.add(g));
        };
        fill();
        settings.connect('changed::monitors', () => fill());
        settings.connect('changed::layouts', () => fill(true));  // unset monitors show the first in the cycle
        settings.connect('changed::workspace-count', () => fill(true));
        this._refreshWorkspaces = () => fill(true);
        return page;
    }

    // A dropdown of layouts with their icons. With inheritLabel, a first entry
    // of that name ('' in settings) means "inherit".
    _layoutCombo(title, current, inheritLabel, onChange) {
        const keys = [...inheritLabel ? [''] : [], ...Object.keys(this._layouts).sort((a, b) =>
            this._layouts[a].name.localeCompare(this._layouts[b].name))];
        const factory = new Gtk.SignalListItemFactory();
        factory.connect('setup', (_f, item) => {
            const box = new Gtk.Box({spacing: 10});
            box.append(new Gtk.Image({pixel_size: 32}));
            box.append(new Gtk.Label());
            item.child = box;
        });
        factory.connect('bind', (_f, item) => {
            const key = item.item.string;
            const layout = this._layouts[key];
            const image = item.child.get_first_child();
            image.gicon = layout ? icon(layout).gicon : null;
            image.visible = !!layout;
            item.child.get_last_child().label = key ? this._layouts[key].name : inheritLabel;
        });
        const row = new Adw.ComboRow({title, model: Gtk.StringList.new(keys), factory});
        row.selected = Math.max(0, keys.indexOf(current ?? ''));
        row.connect('notify::selected', () => onChange(keys[row.selected] || null));
        return row;
    }

    _windowsPage(settings) {
        const page = new Adw.PreferencesPage({title: 'Windows', icon_name: 'preferences-system-windows-symbolic'});
        const tiling = new Adw.PreferencesGroup({title: 'Tiling'});
        const floating = new Adw.PreferencesGroup({title: 'Floating windows'});
        const apps = new Adw.PreferencesGroup({title: 'Apps'});
        [tiling, floating, apps].forEach(g => page.add(g));

        const spin = (group, key, title, upper, subtitle = '') => {
            const row = Adw.SpinRow.new_with_range(0, upper, 1);
            Object.assign(row, {title, subtitle});
            settings.bind(key, row, 'value', Gio.SettingsBindFlags.DEFAULT);
            group.add(row);
            return row;
        };
        const toggle = (group, key, title, subtitle = '') => {
            const row = new Adw.SwitchRow({title, subtitle});
            settings.bind(key, row, 'active', Gio.SettingsBindFlags.DEFAULT);
            group.add(row);
        };

        spin(tiling, 'window-margin', 'Window margin (px)', 200);
        spin(tiling, 'resize-step', 'Resize step (%)', 50);
        toggle(tiling, 'mouse-follows-focus', 'Mouse follows focus');

        toggle(floating, 'float-small-windows', 'Float small windows', 'New windows smaller than the size below are not tiled');
        const size = spin(floating, 'small-window-size', 'Small window size (px)', 4000,
            'Windows with less area than a square this wide float');
        settings.bind('float-small-windows', size, 'sensitive', Gio.SettingsBindFlags.GET);
        floating.add(classList(settings, 'float-classes', 'Always float these apps'));

        toggle(apps, 'remember-app-workspaces', 'Remember app workspaces',
            'When an app opens, put it on the workspace and monitor it was last on');
        const remembered = () => Object.keys(parse(settings.get_string('app-workspaces'))).length;
        const forget = new Adw.ButtonRow({title: `Forget remembered apps (${remembered()})`});
        forget.connect('activated', () => settings.set_string('app-workspaces', '{}'));
        settings.connect('changed::app-workspaces', () => (forget.title = `Forget remembered apps (${remembered()})`));
        apps.add(forget);
        const exclude = classList(settings, 'app-workspace-exclude', "Don't remember these apps");
        settings.bind('remember-app-workspaces', exclude, 'sensitive', Gio.SettingsBindFlags.GET);
        apps.add(exclude);

        apps.add(new Gtk.Label({
            label: 'Keyboard shortcuts: edit /org/gnome/shell/extensions/slate/ in dconf-editor.',
            wrap: true, margin_top: 12, css_classes: ['dim-label'],
        }));
        return page;
    }
}
