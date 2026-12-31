// Opens N plain GTK windows titled w1..wN, one per second, then a dialog
// attached to w1 (which a tiler should leave alone). A second argument is a
// width the windows can't get narrower than.
import Gtk from 'gi://Gtk?version=4.0';
import GLib from 'gi://GLib';

const count = Number(ARGV[0] ?? 3);
const minWidth = Number(ARGV[1] ?? -1);
const app = new Gtk.Application({application_id: 'slate.test.windows'});
app.connect('activate', () => {
    let n = 0;
    let first;
    const open = () => {
        if (n === count) {
            new Gtk.Window({title: 'dialog', transient_for: first, default_width: 250, default_height: 150}).present();
            return GLib.SOURCE_REMOVE;
        }
        n++;
        const win = new Gtk.ApplicationWindow({application: app, title: `w${n}`, default_width: 300, default_height: 200});
        win.child = new Gtk.Box({width_request: minWidth});
        first ??= win;
        win.present();
        return GLib.SOURCE_CONTINUE;
    };
    open();
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1000, open);
});
app.run([]);
