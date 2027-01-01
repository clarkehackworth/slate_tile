// The layout editor: a form for a layout definition (the JSON in a layout
// file) with a live preview, as in the GNOME preferences (gnome/editor.js).
// The definition stays the JSON dictionary it is on disk; what the form offers
// and what the preview draws both come from core, through mac/glue.js.

#if os(macOS)
import AppKit
import SwiftUI

struct LayoutChoice: Codable, Hashable {
    let value: String
    let label: String
}

// One thing a layout file can set (layoutOptions() in mac/glue.js).
struct LayoutOption: Codable, Identifiable {
    let key: String
    let label: String
    let kind: String // choice, bool, or a number: ratio, count, fraction (0 leaves it out), share
    let hint: String
    let choices: [LayoutChoice]
    let lo: Double
    let hi: Double
    let step: Double
    let fallback: Double
    var id: String { key }
}

struct LayoutType: Codable, Identifiable {
    let type: String
    let options: [LayoutOption]
    var id: String { type }
}

// layoutPreview() in mac/glue.js.
struct LayoutPreview: Codable {
    struct Rect: Codable {
        let x: Double
        let y: Double
        let w: Double
        let h: Double
        let main: Bool
        let pane: String? // which layout inside the window is in: "1", "1.0", ...
    }

    var valid = false
    var error = ""
    var rects: [Rect] = []
}

// What the Layouts tab asks the editor to open.
struct LayoutEdit: Identifiable {
    let id = UUID()
    let def: [String: Any]
    let file: URL?      // the user's file being edited; nil for a new layout
    let taken: [String] // keys a new file must not use
}

final class LayoutEditor: ObservableObject {
    @Published var def: [String: Any]
    @Published var windows = 4
    @Published var path: [Int] = [] // the layout inside being edited; [] is the whole one
    @Published var failure = ""
    let file: URL?
    let taken: [String]
    let platform: Platform
    let types: [LayoutType]

    init(_ edit: LayoutEdit, platform: Platform) {
        var def = edit.def
        if !(def["name"] is String) { def["name"] = "" }
        self.def = def
        file = edit.file
        taken = edit.taken
        self.platform = platform
        types = platform.layoutOptions()
    }

    // The definition at `path`: def.panes[path[0]].panes[path[1]]...
    func node(_ path: [Int]) -> [String: Any] {
        path.reduce(def) { node, i in
            let panes = node["panes"] as? [[String: Any]] ?? []
            return panes.indices.contains(i) ? panes[i] : [:]
        }
    }

    func update(_ path: [Int], _ change: (inout [String: Any]) -> Void) {
        var root = def
        LayoutEditor.update(&root, path[...], change)
        def = root
    }

    private static func update(_ node: inout [String: Any], _ path: ArraySlice<Int>, _ change: (inout [String: Any]) -> Void) {
        guard let i = path.first else { return change(&node) }
        var panes = node["panes"] as? [[String: Any]] ?? []
        guard panes.indices.contains(i) else { return }
        update(&panes[i], path.dropFirst(), change)
        node["panes"] = panes
    }

    func options(_ type: String) -> [LayoutOption] {
        types.first { $0.type == type }?.options ?? []
    }

    // A new type keeps only what it can use.
    func setType(_ path: [Int], _ type: String) {
        let keep = Set(["name", "type"] + (type == "floating" ? [] : ["panes"]) + options(type).map(\.key))
        update(path) { node in
            node["type"] = type
            node = node.filter { keep.contains($0.key) }
        }
    }

    func save() -> Bool {
        let name = def["name"] as? String ?? ""
        let url = file ?? Settings.layoutDir.appendingPathComponent(platform.layoutFileKey(name, taken: taken) + ".json")
        do {
            try FileManager.default.createDirectory(at: Settings.layoutDir, withIntermediateDirectories: true)
            // Replaces the file, which is what Platform.watchLayouts() sees.
            try JSONSerialization.data(withJSONObject: def, options: [.prettyPrinted, .sortedKeys]).write(to: url, options: .atomic)
            return true
        } catch {
            failure = error.localizedDescription
            return false
        }
    }

    func delete() -> Bool {
        guard let file else { return false }
        do {
            // An unsaved built-in overlay has no file yet; deleting just reverts.
            if FileManager.default.fileExists(atPath: file.path) {
                try FileManager.default.removeItem(at: file)
            }
            return true
        } catch {
            failure = error.localizedDescription
            return false
        }
    }
}

struct LayoutEditorView: View {
    @StateObject private var editor: LayoutEditor
    @Environment(\.dismiss) private var dismiss
    @State private var confirmDelete = false
    private let previewSize = CGSize(width: 320, height: 200)

    init(edit: LayoutEdit, platform: Platform) {
        _editor = StateObject(wrappedValue: LayoutEditor(edit, platform: platform))
    }

    var body: some View {
        let path = editor.path
        let node = editor.node(path)
        let type = node["type"] as? String ?? "paned"
        let panes = node["panes"] as? [[String: Any]] ?? []
        let preview = editor.platform.layoutPreview(editor.def, windows: editor.windows,
                                                    width: Int(previewSize.width), height: Int(previewSize.height))
        let prefix = path.map(String.init).joined(separator: ".")
        let name = editor.def["name"] as? String ?? ""
        VStack(spacing: 10) {
            HStack {
                if !path.isEmpty {
                    Button { editor.path.removeLast() } label: { Label("Back", systemImage: "chevron.left") }
                }
                Text(path.isEmpty ? (editor.file == nil ? "New layout" : "Edit layout")
                                  : path.map { "Tile \($0 + 1)" }.joined(separator: " › ")).font(.headline)
                Spacer()
            }
            // Last to first, so that where windows overlap the earlier one is on
            // top. Windows outside the layout being edited are faded.
            Canvas { context, _ in
                for r in preview.rects.reversed() {
                    let inside = path.isEmpty || ((r.pane ?? "") + ".").hasPrefix(prefix + ".")
                    let shape = Path(CGRect(x: r.x + 2, y: r.y + 2, width: max(0, r.w - 4), height: max(0, r.h - 4)))
                    let color = r.main ? Color(red: 0.21, green: 0.52, blue: 0.89) : Color(red: 0.6, green: 0.6, blue: 0.59)
                    context.fill(shape, with: .color(.white))
                    context.fill(shape, with: .color(color.opacity(inside ? 1 : 0.3)))
                    context.stroke(shape, with: .color(.white), lineWidth: 1)
                }
            }
            .frame(width: previewSize.width, height: previewSize.height)
            if !preview.error.isEmpty || !editor.failure.isEmpty {
                Text(editor.failure.isEmpty ? preview.error : editor.failure).foregroundStyle(.secondary)
            }
            Form {
                Stepper("Windows in the preview: \(editor.windows)", value: $editor.windows, in: 1...12)
                Section(path.isEmpty ? "Layout" : "Tile \(path.last! + 1)") {
                    if path.isEmpty {
                        TextField("Name", text: Binding(
                            get: { editor.def["name"] as? String ?? "" },
                            set: { name in editor.update([]) { $0["name"] = name } }
                        ))
                    }
                    Picker("Type", selection: Binding(get: { type }, set: { editor.setType(path, $0) })) {
                        // A layout inside another can't be floating.
                        ForEach(editor.types.filter { path.isEmpty || $0.type != "floating" }) { Text($0.type).tag($0.type) }
                    }
                    ForEach(editor.options(type)) { option in row(option, node, path) }
                }
                if type != "floating" {
                    Section {
                        ForEach(Array(panes.enumerated()), id: \.offset) { i, pane in
                            HStack {
                                VStack(alignment: .leading) {
                                    Text("Tile \(i + 1)")
                                    Text(summary(pane)).font(.caption).foregroundStyle(.secondary)
                                }
                                Spacer()
                                Button("Edit") { editor.path.append(i) }
                                Button("Remove") {
                                    editor.update(path) { node in
                                        var list = node["panes"] as? [[String: Any]] ?? []
                                        list.remove(at: i)
                                        if list.isEmpty { node["panes"] = nil } else { node["panes"] = list }
                                    }
                                }
                            }
                        }
                        // One layout inside is not a layout file, so the first click adds two.
                        Button("Add a layout inside") {
                            editor.update(path) { node in
                                let fresh: [String: Any] = ["type": "paned"]
                                node["panes"] = (node["panes"] as? [[String: Any]] ?? [fresh]) + [fresh]
                            }
                        }
                    } header: {
                        Text("Layouts inside")
                    } footer: {
                        Text("Put a layout inside each tile of this one: two or more. " +
                             "Windows are dealt to them in turn, and this layout only places the tiles.")
                    }
                }
            }
            .formStyle(.grouped)
            HStack {
                if editor.file != nil {
                    Button("Delete Layout", role: .destructive) { confirmDelete = true }
                }
                Spacer()
                Button("Cancel", role: .cancel) { dismiss() }.keyboardShortcut(.cancelAction)
                Button("Save") { if editor.save() { dismiss() } }
                    .keyboardShortcut(.defaultAction)
                    .disabled(!preview.valid)
            }
        }
        .padding()
        .frame(width: 520, height: 640)
        .confirmationDialog("Delete \(name)?", isPresented: $confirmDelete) {
            Button("Delete", role: .destructive) { if editor.delete() { dismiss() } }
        } message: {
            Text(editor.file?.path ?? "")
        }
    }

    private func summary(_ pane: [String: Any]) -> String {
        let inside = (pane["panes"] as? [[String: Any]])?.count ?? 0
        return (pane["type"] as? String ?? "") + (inside > 0 ? ", \(inside) layouts inside" : "")
    }

    @ViewBuilder
    private func row(_ option: LayoutOption, _ node: [String: Any], _ path: [Int]) -> some View {
        let set: (Any?) -> Void = { value in editor.update(path) { $0[option.key] = value } }
        switch option.kind {
        case "bool":
            Toggle(option.label, isOn: Binding(get: { node[option.key] as? Bool ?? false }, set: { on in if on { set(true) } else { set(nil) } }))
        case "choice":
            Picker(selection: Binding(get: { node[option.key] as? String ?? option.choices.first?.value ?? "" }, set: { set($0) })) {
                ForEach(option.choices, id: \.self) { Text($0.label).tag($0.value) }
            } label: {
                label(option)
            }
        default:
            let value = (node[option.key] as? NSNumber)?.doubleValue ?? option.fallback
            Stepper(value: Binding(get: { value }, set: { new in
                let v = min(option.hi, max(option.lo, new))
                if option.kind == "count" {
                    set(Int(v.rounded()))
                } else if option.kind == "fraction" && v < option.step / 2 {
                    set(nil)
                } else {
                    // A decimal number, so the file says 0.15 and not 0.15000000000000002.
                    set(NSDecimalNumber(string: String(format: "%.2f", v)))
                }
            }), in: option.lo...option.hi, step: option.step) {
                HStack {
                    label(option)
                    Spacer()
                    Text(option.kind == "count" ? String(Int(value)) : String(format: "%.2f", value)).monospacedDigit()
                }
            }
        }
    }

    private func label(_ option: LayoutOption) -> some View {
        VStack(alignment: .leading) {
            Text(option.label)
            if !option.hint.isEmpty { Text(option.hint).font(.caption).foregroundStyle(.secondary) }
        }
    }
}
#endif
