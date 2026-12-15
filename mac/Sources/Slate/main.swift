// Menu bar app: a tray icon with a menu, a settings window, and the tiler
// itself once macOS grants Accessibility access.

#if os(macOS)
import AppKit
import SwiftUI
import SlateUpdate

final class ActionItem: NSMenuItem {
    private let run: () -> Void

    init(_ title: String, key: String = "", state: NSControl.StateValue = .off, run: @escaping () -> Void) {
        self.run = run
        super.init(title: title, action: #selector(fire), keyEquivalent: key)
        self.target = self
        self.state = state
    }

    required init(coder: NSCoder) { fatalError() }
    @objc private func fire() { run() }
}

final class AppDelegate: NSObject, NSApplicationDelegate, NSMenuDelegate {
    private let settings = Settings()
    private var platform: Platform?
    private var statusItem: NSStatusItem!
    private var settingsWindow: NSWindow?
    private var update: Updater.Release?

    func applicationDidFinishLaunching(_: Notification) {
        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        statusItem.button?.image = NSImage(systemSymbolName: "rectangle.split.2x1", accessibilityDescription: "Slate Tile")
        statusItem.menu = NSMenu()
        statusItem.menu?.delegate = self

        let options = [kAXTrustedCheckOptionPrompt.takeUnretainedValue(): true] as CFDictionary
        if AXIsProcessTrustedWithOptions(options) {
            start()
        } else {
            Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] timer in
                guard AXIsProcessTrusted() else { return }
                timer.invalidate()
                self?.start()
            }
        }
        checkForUpdate()
    }

    private func checkForUpdate() {
        Updater.check { [weak self] in
            guard case .available(let release) = $0 else { return }
            self?.update = release
            self?.statusItem.button?.image = NSImage(systemSymbolName: "rectangle.split.2x1.fill", accessibilityDescription: "Slate Tile (update available)")
            Updater.prompt(release)
        }
    }

    private func start() {
        let platform = Platform(settings: settings)
        self.platform = platform
        settings.platform = platform
        Hotkeys.onPress = { platform.command($0) }
        Hotkeys.install()
        Hotkeys.register(settings.config.keys)
        settings.onChange = { [settings] in
            platform.configure()
            Hotkeys.register(settings.config.keys)
        }
    }

    // Rebuilt on every open so checkmarks follow the focused screen.
    func menuNeedsUpdate(_ menu: NSMenu) {
        menu.removeAllItems()
        if let platform {
            menu.addItem(ActionItem("Tiling", state: platform.enabled ? .on : .off) { platform.command("toggle-tiling") })
            menu.addItem(.separator())
            let current = platform.currentLayout
            // Only cycle layouts: core ignores select-<layout> for the rest.
            for layout in settings.config.layouts.compactMap({ key in settings.available.first { $0.key == key } }) {
                let item = ActionItem(layout.name, state: layout.key == current ? .on : .off) {
                    platform.command("select-\(layout.key)-layout")
                }
                item.image = layout.image.map { image in
                    let small = image.copy() as! NSImage
                    small.size = NSSize(width: 24, height: 16)
                    return small
                }
                menu.addItem(item)
            }
            menu.addItem(.separator())
            menu.addItem(ActionItem("Re-tile") { platform.command("reflow") })
        } else {
            let waiting = NSMenuItem(title: "Waiting for Accessibility access…", action: nil, keyEquivalent: "")
            waiting.isEnabled = false
            menu.addItem(waiting)
            menu.addItem(ActionItem("Open Accessibility Settings") {
                NSWorkspace.shared.open(URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility")!)
            })
        }
        menu.addItem(.separator())
        if let update {
            menu.addItem(ActionItem("Update Available: v\(update.version)…") { Updater.prompt(update) })
        }
        menu.addItem(ActionItem("Settings…", key: ",") { [weak self] in self?.openSettings() })
        menu.addItem(ActionItem("Quit Slate Tile", key: "q") { NSApp.terminate(nil) })
    }

    private func openSettings() {
        if settingsWindow == nil {
            let window = NSWindow(contentViewController: NSHostingController(rootView: SettingsView(settings: settings)))
            window.title = "Slate Tile Settings"
            window.isReleasedWhenClosed = false
            window.center()
            settingsWindow = window
        }
        NSApp.activate(ignoringOtherApps: true)
        settingsWindow?.makeKeyAndOrderFront(nil)
    }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.accessory)
app.run()
#else
print("Slate Tile is macOS-only; on Linux this build just type-checks the portable code.")
#endif
