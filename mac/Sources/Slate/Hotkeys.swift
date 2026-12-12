// Global shortcuts through Carbon's RegisterEventHotKey: old, but it needs no
// extra permission and still works. Shortcuts use the GNOME accelerator syntax
// ("<Shift><Alt>space") so both platforms read the same way; Alt is Option.

#if os(macOS)
import AppKit
import Carbon

// Amethyst's defaults, as on GNOME: mod1 = Shift+Option, mod2 = Ctrl+Shift+Option.
let defaultKeys: [String: String] = [
    "cycle-layout": "<Shift><Alt>space", "cycle-layout-backward": "<Control><Shift><Alt>space",
    "shrink-main": "<Shift><Alt>h", "expand-main": "<Shift><Alt>l",
    "increase-main": "<Shift><Alt>comma", "decrease-main": "<Shift><Alt>period",
    "focus-ccw": "<Shift><Alt>j", "focus-cw": "<Shift><Alt>k", "focus-main": "<Shift><Alt>m",
    "swap-ccw": "<Control><Shift><Alt>j", "swap-cw": "<Control><Shift><Alt>k", "swap-main": "<Shift><Alt>return",
    "focus-screen-ccw": "<Shift><Alt>p", "focus-screen-cw": "<Shift><Alt>n",
    "swap-screen-ccw": "<Control><Shift><Alt>h", "swap-screen-cw": "<Control><Shift><Alt>l",
    "toggle-float": "<Shift><Alt>t", "toggle-tiling": "<Control><Shift><Alt>t",
    "reflow": "<Shift><Alt>z", "display-current-layout": "<Shift><Alt>i",
    "select-tall-layout": "<Shift><Alt>a", "select-wide-layout": "<Shift><Alt>s",
    "select-fullscreen-layout": "<Shift><Alt>d", "select-column-layout": "<Shift><Alt>f",
]

let keyCodes: [String: Int] = [
    "a": kVK_ANSI_A, "b": kVK_ANSI_B, "c": kVK_ANSI_C, "d": kVK_ANSI_D, "e": kVK_ANSI_E, "f": kVK_ANSI_F,
    "g": kVK_ANSI_G, "h": kVK_ANSI_H, "i": kVK_ANSI_I, "j": kVK_ANSI_J, "k": kVK_ANSI_K, "l": kVK_ANSI_L,
    "m": kVK_ANSI_M, "n": kVK_ANSI_N, "o": kVK_ANSI_O, "p": kVK_ANSI_P, "q": kVK_ANSI_Q, "r": kVK_ANSI_R,
    "s": kVK_ANSI_S, "t": kVK_ANSI_T, "u": kVK_ANSI_U, "v": kVK_ANSI_V, "w": kVK_ANSI_W, "x": kVK_ANSI_X,
    "y": kVK_ANSI_Y, "z": kVK_ANSI_Z,
    "0": kVK_ANSI_0, "1": kVK_ANSI_1, "2": kVK_ANSI_2, "3": kVK_ANSI_3, "4": kVK_ANSI_4,
    "5": kVK_ANSI_5, "6": kVK_ANSI_6, "7": kVK_ANSI_7, "8": kVK_ANSI_8, "9": kVK_ANSI_9,
    "space": kVK_Space, "return": kVK_Return, "tab": kVK_Tab, "escape": kVK_Escape,
    "comma": kVK_ANSI_Comma, "period": kVK_ANSI_Period, "slash": kVK_ANSI_Slash, "semicolon": kVK_ANSI_Semicolon,
    "minus": kVK_ANSI_Minus, "equal": kVK_ANSI_Equal, "bracketleft": kVK_ANSI_LeftBracket, "bracketright": kVK_ANSI_RightBracket,
    "left": kVK_LeftArrow, "right": kVK_RightArrow, "up": kVK_UpArrow, "down": kVK_DownArrow,
]

enum Hotkeys {
    static var onPress: (String) -> Void = { _ in }
    private static var refs: [EventHotKeyRef] = []
    private static var names: [String] = [] // hot key id -> command

    static func install() {
        var spec = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
        InstallEventHandler(GetApplicationEventTarget(), { _, event, _ in
            var key = EventHotKeyID()
            GetEventParameter(event, EventParamName(kEventParamDirectObject), EventParamType(typeEventHotKeyID),
                              nil, MemoryLayout<EventHotKeyID>.size, nil, &key)
            if Int(key.id) < Hotkeys.names.count { Hotkeys.onPress(Hotkeys.names[Int(key.id)]) }
            return noErr
        }, 1, &spec, nil, nil)
    }

    // While the settings window records a shortcut, every shortcut is off so the
    // keys reach it instead of running a command.
    static var paused = false {
        didSet { apply() }
    }
    private static var bindings: [String: String] = [:]

    static func register(_ bindings: [String: String]) {
        self.bindings = bindings
        apply()
    }

    private static func apply() {
        refs.forEach { UnregisterEventHotKey($0) }
        refs = []
        names = []
        guard !paused else { return }
        for (name, accel) in bindings.sorted(by: { $0.key < $1.key }) {
            guard let (code, mods) = parse(accel) else {
                if !accel.isEmpty { NSLog("Slate: can't read shortcut %@ for %@", accel, name) }
                continue
            }
            var ref: EventHotKeyRef?
            let id = EventHotKeyID(signature: OSType(0x534C_4154), id: UInt32(names.count)) // 'SLAT'
            if RegisterEventHotKey(code, mods, id, GetApplicationEventTarget(), 0, &ref) == noErr, let ref {
                refs.append(ref)
                names.append(name)
            } else {
                NSLog("Slate: shortcut %@ for %@ is taken", accel, name)
            }
        }
    }

    // A key press, as a shortcut; nil for keys Slate has no name for.
    static func accelerator(_ event: NSEvent) -> String? {
        guard let key = keyCodes.first(where: { $0.value == Int(event.keyCode) })?.key else { return nil }
        let flags = event.modifierFlags
        let mods: [(NSEvent.ModifierFlags, String)] = [(.control, "<Control>"), (.shift, "<Shift>"), (.option, "<Alt>"), (.command, "<Super>")]
        return mods.filter { flags.contains($0.0) }.map { $0.1 }.joined() + key
    }

    // "<Shift><Alt>space" -> "⇧⌥Space", the way macOS menus show shortcuts.
    static func display(_ accel: String) -> String {
        guard let (code, mods) = parse(accel), let key = keyCodes.first(where: { $0.value == Int(code) })?.key else { return accel }
        let symbols = [(controlKey, "⌃"), (optionKey, "⌥"), (shiftKey, "⇧"), (cmdKey, "⌘")]
        let names = ["space": "Space", "return": "↩", "tab": "⇥", "escape": "⎋", "comma": ",", "period": ".", "slash": "/",
                     "semicolon": ";", "minus": "-", "equal": "=", "bracketleft": "[", "bracketright": "]",
                     "left": "←", "right": "→", "up": "↑", "down": "↓"]
        return symbols.filter { Int(mods) & $0.0 != 0 }.map { $0.1 }.joined() + (names[key] ?? key.uppercased())
    }

    // "<Shift><Alt>space" -> (key code, Carbon modifiers); nil if unreadable.
    static func parse(_ accel: String) -> (UInt32, UInt32)? {
        var mods = 0
        var rest = Substring(accel.lowercased().trimmingCharacters(in: .whitespaces))
        while rest.hasPrefix("<"), let end = rest.firstIndex(of: ">") {
            switch rest[rest.index(after: rest.startIndex)..<end] {
            case "shift": mods |= shiftKey
            case "alt", "option": mods |= optionKey
            case "control", "ctrl", "primary": mods |= controlKey
            case "super", "cmd", "command", "meta": mods |= cmdKey
            default: return nil
            }
            rest = rest[rest.index(after: end)...]
        }
        guard let code = keyCodes[String(rest)] else { return nil }
        return (UInt32(code), UInt32(mods))
    }
}
#endif
