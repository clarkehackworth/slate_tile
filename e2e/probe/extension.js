// Test-only: lets the e2e script see and drive a headless shell through files,
// since nothing outside gnome-shell can read window frames on Wayland.
//   $SLATE_PROBE/state.json  window frames from the bottom of the stack up, rewritten twice a second
//   $SLATE_PROBE/command     a Slate command name to run, "activate <window title>",
//                            or "menu" to open the panel menu and report its labels;
//                            consumed when read
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

export default class Probe extends Extension {
    enable() {
        const dir = GLib.getenv('SLATE_PROBE');
        this._timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 500, () => {
            const slate = Main.extensionManager.lookup('slate@slate-tile')?.stateObj;
            const command = Gio.File.new_for_path(`${dir}/command`);
            try {
                const [, bytes] = command.load_contents(null);
                command.delete(null);
                const name = new TextDecoder().decode(bytes).trim();
                if (name.startsWith('activate '))
                    Main.activateWindow(global.get_window_actors().map(a => a.meta_window).find(w => w.title === name.slice(9)));
                else if (name === 'menu') {
                    slate._indicator.menu.open();
                    this._menu = slate._indicator.menu._getMenuItems().map(item => item.label?.text || '-');
                    slate._indicator.menu.close();
                } else
                    slate.command(name);
            } catch (e) {
                if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
                    logError(e, 'probe command');
            }
            const windows = global.get_window_actors().map(a => a.meta_window).map(w => {
                const r = w.get_frame_rect();
                return {title: w.title, x: r.x, y: r.y, w: r.width, h: r.height, focused: w.has_focus()};
            });
            const state = {enabled: !!slate?._slate, windows, order: slate?._slate?.order.length, menu: this._menu};
            GLib.file_set_contents(`${dir}/state.json.tmp`, JSON.stringify(state));
            GLib.rename(`${dir}/state.json.tmp`, `${dir}/state.json`);
            return GLib.SOURCE_CONTINUE;
        });
    }

    disable() {
        GLib.source_remove(this._timer);
    }
}
