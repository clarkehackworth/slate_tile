// Test-only: lets the e2e script see and drive a headless shell through files,
// since nothing outside gnome-shell can read window frames on Wayland.
//   $SLATE_PROBE/state.json  window frames from the bottom of the stack up, rewritten twice a second
//   $SLATE_PROBE/command     a Slate command name to run, "activate <window title>",
//                            or "menu" to open the panel menu and report its labels;
//                            or "drag <window title> <x> <y>" to hold it there with
//                            Super and the mouse, and "drop" to let go;
//                            or "pull <x> <y> <to x> <to y>" to drag the mouse, as
//                            from a window's edge to resize it;
//                            consumed when read
import Clutter from 'gi://Clutter';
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
                else if (/^(drag |pull |drop$)/.test(name))
                    this._mouse(...name.split(' '));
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
            const state = {enabled: !!slate?._slate, windows, order: slate?._slate?.order.length, menu: this._menu,
                highlight: global.window_group.get_children().filter(a => a.style_class === 'tile-preview' && a.visible)
                    .map(a => [a.x, a.y, a.width, a.height])};
            GLib.file_set_contents(`${dir}/state.json.tmp`, JSON.stringify(state));
            GLib.rename(`${dir}/state.json.tmp`, `${dir}/state.json`);
            return GLib.SOURCE_CONTINUE;
        });
    }

    _mouse(action, ...args) {
        const seat = global.stage.context.get_backend().get_default_seat();
        this._pointer ??= seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
        this._keyboard ??= seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
        const steps = [];
        const move = (px, py) => steps.push(() => this._pointer.notify_absolute_motion(GLib.get_monotonic_time(), px, py));
        const button = state => steps.push(() => this._pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, state));
        const key = state => steps.push(() => this._keyboard.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_Super_L, state));
        if (action === 'pull') {
            const [x, y, toX, toY] = args.map(Number);
            move(x - 3, y);
            move(x, y);
            for (let i = 0; i < 5; i++)     // let the window notice the pointer
                move(x, y);
            button(Clutter.ButtonState.PRESSED);
            for (let i = 0; i < 5; i++)     // a window that asks to be resized takes a moment
                move(x, y);
            for (let i = 1; i <= 5; i++)
                move(x + (toX - x) * i / 5, y + (toY - y) * i / 5);
            button(Clutter.ButtonState.RELEASED);
        } else if (action === 'drag') {
            const [title, x, y] = args;
            const r = global.get_window_actors().map(a => a.meta_window).find(w => w.title === title).get_frame_rect();
            const [cx, cy] = [r.x + r.width / 2, r.y + r.height / 2];
            move(cx, cy);
            key(Clutter.KeyState.PRESSED);
            button(Clutter.ButtonState.PRESSED);
            move(cx + 20, cy + 20);
            move(+x, +y);
        } else {
            button(Clutter.ButtonState.RELEASED);
            key(Clutter.KeyState.RELEASED);
        }
        GLib.timeout_add(GLib.PRIORITY_DEFAULT, 60, () => {
            steps.shift()();
            return steps.length > 0;
        });
    }

    disable() {
        GLib.source_remove(this._timer);
    }
}
