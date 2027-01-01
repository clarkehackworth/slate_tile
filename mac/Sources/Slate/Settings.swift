// Settings live in ~/.config/slate/settings.json beside the layout files, so
// they can be edited by hand too. Missing keys take their defaults.

#if os(macOS)
import AppKit
import Carbon
import ServiceManagement
import SlateUpdate
import SwiftUI

struct Config: Codable, Equatable {
    var layouts = ["tall", "wide", "fullscreen", "column", "fan", "column-fans"] // the ones cycle-layout visits, in order
    var margin = 0                // gap between windows, px
    var resizeStep = 5            // percent shrink-main/expand-main move the split
    var mouseFollowsFocus = false
    var floatApps: [String] = []  // bundle ids never tiled
    var floatSmallWindows = false
    var smallWindowSize = 500     // new windows smaller than this square float
    var rememberAppSpaces = false // open each app on the monitor and space it was last on
    var appSpaceExclude: [String] = []
    var keys = defaultKeys        // command -> shortcut; "" turns one off
}

// Where an app's windows were last seen: space position and monitor key.
struct AppPlace: Codable, Equatable {
    var space: Int
    var monitor: String
}

// One monitor as the Workspaces tab shows it (built by monitorInfo() in mac/glue.js).
struct MonitorInfo: Codable, Identifiable {
    let key: String
    let name: String
    let layout: String?
    let sameForAll: Bool
    let shrinkSingle: Bool
    let spaces: [String?] // per space: its layout, or nil to use the monitor's
    var id: String { key }
}

struct LayoutInfo: Identifiable {
    let key: String
    let name: String
    let image: NSImage?
    let def: [String: Any] // what its file holds
    let file: URL?         // that file, if it is one of the user's; nil for a built-in
    var id: String { key }
}

final class Settings: ObservableObject {
    static let dir = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".config/slate")
    static let layoutDir = dir.appendingPathComponent("layouts")
    static let file = dir.appendingPathComponent("settings.json")
    static let monitorsFile = dir.appendingPathComponent("monitors.json") // Slate.monitors, saved by Platform
    static let appsFile = dir.appendingPathComponent("apps.json")         // bundle id -> AppPlace

    @Published var config: Config {
        didSet {
            guard config != oldValue else { return }
            save(config, to: Settings.file)
            onChange()
        }
    }
    @Published var appPlaces: [String: AppPlace] {
        didSet { if appPlaces != oldValue { save(appPlaces, to: Settings.appsFile) } }
    }
    @Published var available: [LayoutInfo] = []
    @Published var monitors: [MonitorInfo] = []
    var commands: [String] = []
    weak var platform: Platform?
    var onChange: () -> Void = {}

    init() {
        try? FileManager.default.createDirectory(at: Settings.layoutDir, withIntermediateDirectories: true)
        let defaults = try! JSONSerialization.jsonObject(with: JSONEncoder().encode(Config())) as! [String: Any]
        let saved = (try? Data(contentsOf: Settings.file))
            .flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] } ?? [:]
        let merged = try! JSONSerialization.data(withJSONObject: defaults.merging(saved) { $1 })
        var config = (try? JSONDecoder().decode(Config.self, from: merged)) ?? Config()
        config.keys = defaultKeys.merging(config.keys) { $1 }
        self.config = config
        appPlaces = (try? Data(contentsOf: Settings.appsFile)).flatMap { try? JSONDecoder().decode([String: AppPlace].self, from: $0) } ?? [:]
    }

    private func save<T: Encodable>(_ value: T, to file: URL) {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        try? encoder.encode(value).write(to: file, options: .atomic)
    }
}

struct SettingsView: View {
    @ObservedObject var settings: Settings

    var body: some View {
        TabView {
            LayoutsTab(settings: settings).tabItem { Label("Layouts", systemImage: "rectangle.split.3x1") }
            WorkspacesTab(settings: settings).tabItem { Label("Spaces", systemImage: "display.2") }
            WindowsTab(settings: settings).tabItem { Label("Windows", systemImage: "macwindow.on.rectangle") }
            ShortcutsTab(settings: settings).tabItem { Label("Shortcuts", systemImage: "keyboard") }
            VersionTab().tabItem { Label("Version", systemImage: "info.circle") }
        }
        .padding()
        .frame(width: 560, height: 560)
    }
}

private struct VersionTab: View {
    @State private var result: Updater.Check?

    var body: some View {
        Form {
            LabeledContent("Name", value: "Slate Tile")
            LabeledContent("Version", value: Updater.current)
            LabeledContent("Author", value: "Clarke Hackworth")
            LabeledContent("GitHub") {
                Link("clarkehackworth/slate_tile", destination: URL(string: "https://github.com/clarkehackworth/slate_tile")!)
            }
            LabeledContent("Updates") {
                HStack {
                    switch result {
                    case nil: Text("Checking…").foregroundStyle(.secondary)
                    case .upToDate: Text("Up to date").foregroundStyle(.secondary)
                    case .failed:
                        Text("Couldn't check for updates").foregroundStyle(.secondary)
                        Button("Retry", action: check)
                    case .available(let release)?:
                        Text("Version \(release.version) is available").foregroundStyle(.secondary)
                        Button("Update") { Updater.prompt(release) }
                    }
                }
            }
        }
        .formStyle(.grouped)
        .onAppear(perform: check)
    }

    private func check() {
        result = nil
        Updater.check { result = $0 }
    }
}

private struct LayoutLabel: View {
    let layout: LayoutInfo

    var body: some View {
        Label {
            Text(layout.name)
        } icon: {
            if let image = layout.image { Image(nsImage: image).resizable().frame(width: 24, height: 16) }
        }
    }
}

private struct LayoutsTab: View {
    @ObservedObject var settings: Settings
    @State private var editing: LayoutEdit?

    var body: some View {
        VStack(alignment: .leading) {
            List {
                Section("Cycle through, in this order (drag to reorder)") {
                    ForEach(settings.config.layouts.compactMap { key in settings.available.first { $0.key == key } }) { row($0) }
                        .onMove { settings.config.layouts.move(fromOffsets: $0, toOffset: $1) }
                }
                Section("Not in the cycle") {
                    ForEach(settings.available.filter { !settings.config.layouts.contains($0.key) }) { row($0) }
                }
            }
            HStack {
                Text("Your own layouts go in ~/.config/slate/layouts.").foregroundStyle(.secondary)
                Spacer()
                Button("Open Folder") { NSWorkspace.shared.open(Settings.layoutDir) }
                Button("New Layout") { edit(["name": "", "type": "paned"], file: nil) }
            }
        }
        .sheet(item: $editing) { edit in
            if let platform = settings.platform { LayoutEditorView(edit: edit, platform: platform) }
        }
    }

    private func edit(_ def: [String: Any], file: URL?) {
        editing = LayoutEdit(def: def, file: file, taken: settings.available.map(\.key))
    }

    private func row(_ layout: LayoutInfo) -> some View {
        HStack {
            if let image = layout.image { Image(nsImage: image).resizable().frame(width: 48, height: 33) }
            VStack(alignment: .leading) {
                Text(layout.name)
                Text(layout.key).font(.caption).foregroundStyle(.secondary)
            }
            Spacer()
            // Edit in place. A built-in writes to an overlay file of the same
            // name in the user dir, which replaces it, or can be copied to a new one.
            Button("Edit") { edit(layout.def, file: layout.file ?? Settings.layoutDir.appendingPathComponent(layout.key + ".json")) }
            Button("Copy and Edit") { edit(layout.def.merging(["name": "\(layout.name) copy"]) { $1 }, file: nil) }
            Toggle("", isOn: Binding(
                get: { settings.config.layouts.contains(layout.key) },
                set: { on in
                    if on { settings.config.layouts.append(layout.key) } else { settings.config.layouts.removeAll { $0 == layout.key } }
                }
            )).labelsHidden()
        }
    }
}

// Mirrors the GNOME Workspaces page: every monitor Slate has seen, one layout
// everywhere or one per space.
private struct WorkspacesTab: View {
    @ObservedObject var settings: Settings

    var body: some View {
        Form {
            Text(settings.monitors.isEmpty
                ? "No monitors seen yet."
                : "Slate Tile remembers the layouts of every monitor and uses them again whenever that monitor is plugged back in. " +
                  "Each monitor can use one layout everywhere, or a different one on each space.")
                .foregroundStyle(.secondary)
            ForEach(settings.monitors) { monitor in
                Section {
                    Toggle("Use one layout", isOn: Binding(
                        get: { monitor.sameForAll },
                        set: { settings.platform?.setSameForAll(monitor: monitor.key, $0) }
                    ))
                    Toggle("Shrink single window", isOn: Binding(
                        get: { monitor.shrinkSingle },
                        set: { settings.platform?.setShrinkSingle(monitor: monitor.key, $0) }
                    ))
                    // Unset, the monitor uses the first layout in the cycle; show that one.
                    picker(monitor.sameForAll ? "Layout" : "Default layout", inherit: nil,
                           current: monitor.layout ?? settings.config.layouts.first { key in settings.available.contains { $0.key == key } }) {
                        settings.platform?.setLayout(monitor: monitor.key, space: nil, layout: $0)
                    }
                    if !monitor.sameForAll {
                        ForEach(Array(monitor.spaces.enumerated()), id: \.offset) { space, layout in
                            picker("Desktop \(space + 1)", inherit: "Default", current: layout) {
                                settings.platform?.setLayout(monitor: monitor.key, space: space, layout: $0)
                            }
                        }
                    }
                } header: {
                    HStack {
                        Text(monitor.name)
                        Spacer()
                        Button("Forget") { settings.platform?.forget(monitor: monitor.key) }.buttonStyle(.borderless)
                    }
                }
            }
        }
        .formStyle(.grouped)
    }

    // inherit: label of a first entry meaning "use the monitor's" (nil in settings).
    private func picker(_ title: String, inherit: String?, current: String?, set: @escaping (String?) -> Void) -> some View {
        Picker(title, selection: Binding(get: { current }, set: set)) {
            if let inherit { Text(inherit).tag(String?.none) }
            ForEach(settings.available.sorted { $0.name < $1.name }) { LayoutLabel(layout: $0).tag(Optional($0.key)) }
        }
    }
}

// A list of apps by bundle id, with a menu of running apps to add from.
private struct AppList: View {
    let addTitle: String
    @Binding var apps: [String]

    var body: some View {
        ForEach(apps, id: \.self) { app in
            HStack {
                Text(name(app))
                Text(app).font(.caption).foregroundStyle(.secondary)
                Spacer()
                Button("Remove") { apps.removeAll { $0 == app } }
            }
        }
        Menu(addTitle) {
            ForEach(NSWorkspace.shared.runningApplications.filter {
                $0.activationPolicy == .regular && $0.bundleIdentifier != nil && !apps.contains($0.bundleIdentifier!)
            }, id: \.processIdentifier) { app in
                Button(app.localizedName ?? app.bundleIdentifier!) { apps.append(app.bundleIdentifier!) }
            }
        }
    }

    private func name(_ bundle: String) -> String {
        NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundle).map { FileManager.default.displayName(atPath: $0.path) } ?? bundle
    }
}

private struct WindowsTab: View {
    @ObservedObject var settings: Settings
    @State private var startAtLogin = SMAppService.mainApp.status == .enabled

    var body: some View {
        Form {
            Section("Tiling") {
                Stepper("Gap between windows: \(settings.config.margin) px", value: $settings.config.margin, in: 0...100)
                Stepper("Resize step: \(settings.config.resizeStep)%", value: $settings.config.resizeStep, in: 1...25)
                Toggle("Mouse follows focus", isOn: $settings.config.mouseFollowsFocus)
            }
            Section("Floating windows") {
                Toggle("Float new small windows", isOn: $settings.config.floatSmallWindows)
                Stepper("Smaller than \(settings.config.smallWindowSize) × \(settings.config.smallWindowSize) px",
                        value: $settings.config.smallWindowSize, in: 100...2000, step: 50)
                    .disabled(!settings.config.floatSmallWindows)
                AppList(addTitle: "Always float an app", apps: $settings.config.floatApps)
            }
            Section {
                Toggle("Remember app spaces", isOn: $settings.config.rememberAppSpaces)
                Button("Forget remembered apps (\(settings.appPlaces.count))") { settings.appPlaces = [:] }
                    .disabled(settings.appPlaces.isEmpty)
                AppList(addTitle: "Don't remember an app", apps: $settings.config.appSpaceExclude)
                    .disabled(!settings.config.rememberAppSpaces)
            } header: {
                Text("Apps")
            } footer: {
                Text("When an app opens, put it on the monitor and space it was last on. Moving it to another " +
                     "space needs the \"Switch to Desktop\" shortcuts on in System Settings › Keyboard › " +
                     "Keyboard Shortcuts › Mission Control, and reaches desktops 1–9.")
                    .foregroundStyle(.secondary)
            }
            Section("App") {
                Toggle("Start at login", isOn: $startAtLogin)
                    .onChange(of: startAtLogin) { on in
                        do {
                            try on ? SMAppService.mainApp.register() : SMAppService.mainApp.unregister()
                        } catch {
                            NSLog("Slate: start at login: %@", error.localizedDescription)
                            startAtLogin = SMAppService.mainApp.status == .enabled
                        }
                    }
            }
        }
        .formStyle(.grouped)
    }
}

private struct ShortcutsTab: View {
    @ObservedObject var settings: Settings

    var body: some View {
        VStack(alignment: .leading) {
            Text("Click a shortcut, then press the new keys. Escape cancels, Delete clears.")
                .foregroundStyle(.secondary)
            List(settings.commands, id: \.self) { name in
                HStack {
                    Text(name)
                    Spacer()
                    ShortcutField(accel: Binding(
                        get: { settings.config.keys[name] ?? "" },
                        set: { settings.config.keys[name] = $0 }
                    ))
                }
            }
            HStack {
                Spacer()
                Button("Restore Defaults") { settings.config.keys = defaultKeys }
            }
        }
    }
}

// Click, then press the keys. Shortcuts are paused meanwhile so they reach here.
private struct ShortcutField: View {
    @Binding var accel: String
    @State private var monitor: Any?

    var body: some View {
        Button(monitor != nil ? "Press keys…" : accel.isEmpty ? "None" : Hotkeys.display(accel)) {
            monitor == nil ? start() : stop()
        }
        .frame(width: 160)
        .onDisappear { stop() }
    }

    private func start() {
        Hotkeys.paused = true
        monitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { event in
            let mods = event.modifierFlags.intersection([.control, .option, .shift, .command])
            if Int(event.keyCode) == kVK_Escape && mods.isEmpty {
                stop()
            } else if Int(event.keyCode) == kVK_Delete && mods.isEmpty {
                accel = ""
                stop()
            } else if let a = Hotkeys.accelerator(event) {
                accel = a
                stop()
            }
            return nil
        }
    }

    private func stop() {
        guard let monitor else { return }
        NSEvent.removeMonitor(monitor)
        self.monitor = nil
        Hotkeys.paused = false
    }
}
#endif
