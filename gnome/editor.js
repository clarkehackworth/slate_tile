// The layout editor: a form for a layout definition (the JSON in a layout
// file) with a live preview. Each layout inside another ("panes") is edited on
// a subpage of its own, which still shows the whole layout.
import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';

import {OPTIONS, fileKey, makeLayout} from './core/layouts.js';
import {userLayoutDir} from './files.js';

const round = v => Math.round(v * 100) / 100;
const flat = (iconName, tooltip) => new Gtk.Button({icon_name: iconName, tooltip_text: tooltip,
    valign: Gtk.Align.CENTER, css_classes: ['flat']});

// Opens the editor as a subpage of `window` (an Adw.PreferencesWindow).
// def: the definition to start from; file: the user's layout file it came
// from, or null for a new layout; taken: keys a new file must not use.
export function editLayout(window, def, file, taken) {
    const ed = {def: JSON.parse(JSON.stringify(def)), windows: 4, pages: []};
    ed.refresh = () => {
        try {
            ed.layout = makeLayout(ed.def);
            ed.error = ed.def.name.trim() ? '' : 'Give the layout a name.';
            if (ed.def.type === 'floating')
                ed.error ||= 'Floating leaves every window where it is.';
        } catch (e) {
            ed.layout = null;
            ed.error = e.message;
        }
        ed.pages.forEach(update => update());
    };
    ed.save = () => {
        try {
            GLib.mkdir_with_parents(userLayoutDir(), 0o755);
            const path = file ?? `${userLayoutDir()}/${fileKey(ed.def.name, taken)}.json`;
            GLib.file_set_contents(path, new TextEncoder().encode(`${JSON.stringify(ed.def, null, 2)}\n`));
            window.pop_subpage();
        } catch (e) {
            ed.error = e.message;
            ed.pages.forEach(update => update());
        }
    };
    ed.remove = file && (() => {
        const dialog = new Adw.AlertDialog({heading: `Delete ${ed.def.name}?`, body: file});
        dialog.add_response('cancel', 'Cancel');
        dialog.add_response('delete', 'Delete');
        dialog.set_response_appearance('delete', Adw.ResponseAppearance.DESTRUCTIVE);
        dialog.connect('response', (_, response) => {
            if (response !== 'delete')
                return;
            // An unsaved built-in overlay has no file yet; deleting just reverts.
            const f = Gio.File.new_for_path(file);
            if (f.query_exists(null))
                f.delete(null);
            window.pop_subpage();
        });
        dialog.present(window);
    });
    window.push_subpage(editorPage(window, ed, ed.def, file ? 'Edit layout' : 'New layout', null));
    ed.refresh();
    return ed;
}

// The page for `def`: the whole layout when path is null, else the pane at
// `path` ("1", "1.0", ...: the `pane` tag its windows' rects carry).
function editorPage(window, ed, def, title, path) {
    const prefs = new Adw.PreferencesPage();
    const inPane = r => path === null || `${r.pane}.`.startsWith(`${path}.`);

    const preview = new Adw.PreferencesGroup();
    const area = new Gtk.DrawingArea({content_width: 400, content_height: 250, halign: Gtk.Align.CENTER});
    area.set_draw_func((_, cr, w, h) => {
        const l = ed.layout;
        const rects = l?.frames(ed.windows, {x: 0, y: 0, w, h}, {count: l.count, ratio: l.ratio}) ?? [];
        // Last to first, so that where windows overlap the earlier one is on
        // top. Windows outside the pane being edited are faded.
        for (const r of rects.reverse()) {
            cr.rectangle(r.x + 2, r.y + 2, r.w - 4, r.h - 4);
            cr.setSourceRGB(1, 1, 1);
            cr.fillPreserve();
            cr.setSourceRGBA(...r.main ? [0.21, 0.52, 0.89] : [0.6, 0.6, 0.59], inPane(r) ? 1 : 0.3);
            cr.fillPreserve();
            cr.setSourceRGB(1, 1, 1);
            cr.stroke();
        }
        cr.$dispose();
    });
    const message = new Gtk.Label({wrap: true, margin_top: 6, margin_bottom: 6});
    const count = Adw.SpinRow.new_with_range(1, 12, 1);
    count.title = 'Windows in the preview';
    count.value = ed.windows;
    count.connect('notify::value', () => {
        if (ed.windows !== count.value) {
            ed.windows = count.value;
            ed.refresh();
        }
    });
    preview.add(area);
    preview.add(message);
    prefs.add(preview);
    // A group of its own: a group shows its rows above its other widgets.
    const stepper = new Adw.PreferencesGroup();
    stepper.add(count);
    prefs.add(stepper);

    const form = new Adw.PreferencesGroup({title: path === null ? 'Layout' : title});
    prefs.add(form);
    if (path === null) {
        const name = new Adw.EntryRow({title: 'Name', text: def.name ?? ''});
        name.connect('changed', () => {
            def.name = name.text;
            ed.refresh();
        });
        form.add(name);
    }
    const types = Object.keys(OPTIONS).filter(t => path === null || t !== 'floating');
    const type = new Adw.ComboRow({title: 'Type', model: Gtk.StringList.new(types), selected: Math.max(0, types.indexOf(def.type))});
    form.add(type);

    // One row per option of the type, straight from the OPTIONS table.
    let optionRows = [];
    const fillOptions = () => {
        optionRows.forEach(row => form.remove(row));
        optionRows = Object.entries(OPTIONS[def.type]).map(([key, [label, kind, hint]]) => {
            let row;
            const set = value => {
                if (value === undefined)
                    delete def[key];
                else
                    def[key] = value;
                ed.refresh();
            };
            if (kind === 'bool') {
                row = new Adw.SwitchRow({active: !!def[key]});
                row.connect('notify::active', () => set(row.active || undefined));
            } else if (typeof kind === 'object') {
                const values = Object.keys(kind);
                row = new Adw.ComboRow({model: Gtk.StringList.new(Object.values(kind)),
                    selected: Math.max(0, values.indexOf(def[key]))});
                row.connect('notify::selected', () => set(values[row.selected]));
            } else {
                const [lo, hi, step, fallback] = {ratio: [0.1, 0.9, 0.05, makeLayout({name: 'x', type: def.type}).ratio],
                    size: [0.1, 0.99, 0.01, makeLayout({name: 'x', type: def.type}).ratio],
                    count: [1, 10, 1, 1], fraction: [0, 1, 0.05, 0], share: [0, 0.5, 0.01, 0.05]}[kind];
                row = Adw.SpinRow.new_with_range(lo, hi, step);
                row.digits = step < 1 ? 2 : 0;
                row.value = def[key] ?? fallback;
                row.connect('notify::value', () => set(kind === 'fraction' && !row.value ? undefined : round(row.value)));
            }
            row.title = label;
            row.subtitle = hint ?? '';
            form.add(row);
            return row;
        });
    };
    fillOptions();

    const panes = new Adw.PreferencesGroup({
        title: 'Layouts inside',
        description: 'Put a layout inside each tile of this one: two or more. ' +
            'Windows are dealt to them in turn, and this layout only places the tiles.',
    });
    prefs.add(panes);
    const add = flat('list-add-symbolic', 'Add a layout inside');
    panes.header_suffix = add;
    let paneRows = [];
    const fillPanes = () => {
        panes.visible = def.type !== 'floating';
        paneRows.forEach(row => panes.remove(row));
        paneRows = (def.panes ?? []).map((pane, i) => {
            const inside = pane.panes?.length ? `, ${pane.panes.length} layouts inside` : '';
            const row = new Adw.ActionRow({title: `Tile ${i + 1}`, subtitle: pane.type + inside, activatable: true});
            const remove = flat('user-trash-symbolic', 'Remove');
            remove.connect('clicked', () => {
                def.panes.splice(i, 1);
                if (!def.panes.length)
                    delete def.panes;
                fillPanes();
                ed.refresh();
            });
            row.add_suffix(remove);
            row.add_suffix(new Gtk.Image({icon_name: 'go-next-symbolic'}));
            row.connect('activated', () => window.push_subpage(
                editorPage(window, ed, pane, `Tile ${i + 1}`, path === null ? `${i}` : `${path}.${i}`)));
            panes.add(row);
            return row;
        });
    };
    fillPanes();
    add.connect('clicked', () => {
        // One layout inside is not a layout file, so the first click adds two.
        (def.panes ??= [{type: 'paned'}]).push({type: 'paned'});
        fillPanes();
        ed.refresh();
    });
    type.connect('notify::selected', () => {
        def.type = types[type.selected];
        const keep = ['name', 'type', ...def.type === 'floating' ? [] : ['panes'], ...Object.keys(OPTIONS[def.type])];
        Object.keys(def).filter(key => !keep.includes(key)).forEach(key => delete def[key]);
        fillOptions();
        fillPanes();
        ed.refresh();
    });

    const header = new Adw.HeaderBar();
    const view = new Adw.ToolbarView({content: prefs});
    view.add_top_bar(header);
    const page = new Adw.NavigationPage({title, child: view});
    let save;
    if (path === null) {
        save = new Gtk.Button({label: 'Save', css_classes: ['suggested-action']});
        save.connect('clicked', ed.save);
        header.pack_end(save);
        if (ed.remove) {
            const group = new Adw.PreferencesGroup();
            const row = new Adw.ButtonRow({title: 'Delete layout', css_classes: ['destructive-action']});
            row.connect('activated', ed.remove);
            group.add(row);
            prefs.add(group);
        }
    }
    const update = () => {
        count.value = ed.windows;
        message.label = ed.error ?? '';
        message.visible = !!ed.error;
        if (save)
            save.sensitive = !!ed.layout && !!ed.def.name.trim();
        area.queue_draw();
    };
    update();
    ed.pages.push(update);
    // Coming back from a pane's page, its row may say something else now.
    page.connect('showing', fillPanes);
    return page;
}
