// macOS platform for Slate. All tiling decisions live in core/ (run in
// JavaScriptCore); this file only reports what windows are doing, through the
// Accessibility API, and carries out what core asks. See core/slate.js for the
// platform interface.
//
// Coordinates are the Accessibility API's: origin at the top left of the main
// screen, y growing down. NSScreen's (bottom left, y up) are converted on the way in.

#if os(macOS)
import AppKit
import JavaScriptCore
import SwiftUI

// --- private APIs, looked up at run time so a missing one degrades instead of failing to link ---

private let skyLight = dlopen("/System/Library/PrivateFrameworks/SkyLight.framework/SkyLight", RTLD_LAZY)
private func lookup<T>(_ name: String, _: T.Type) -> T? {
    _ = skyLight
    return dlsym(UnsafeMutableRawPointer(bitPattern: -2), name).map { unsafeBitCast($0, to: T.self) } // -2: RTLD_DEFAULT
}
private let axGetWindow = lookup("_AXUIElementGetWindow",
    (@convention(c) (AXUIElement, UnsafeMutablePointer<CGWindowID>) -> AXError).self)
private let cgsConnection = lookup("CGSMainConnectionID", (@convention(c) () -> Int32).self)
private let cgsDisplaySpaces = lookup("CGSCopyManagedDisplaySpaces",
    (@convention(c) (Int32) -> Unmanaged<CFArray>?).self)
private let cgsWindowSpaces = lookup("CGSCopySpacesForWindows",
    (@convention(c) (Int32, Int32, CFArray) -> Unmanaged<CFArray>?).self)
private let cgsMoveWindows = lookup("CGSMoveWindowsToManagedSpace",
    (@convention(c) (Int32, CFArray, UInt64) -> Void).self)
private let cgsOrderWindow = lookup("SLSOrderWindow",
    (@convention(c) (Int32, CGWindowID, Int32, CGWindowID) -> CGError).self)
private let getProcessForPID = lookup("GetProcessForPID",
    (@convention(c) (pid_t, UnsafeMutablePointer<ProcessSerialNumber>) -> OSStatus).self)
private let setFrontProcess = lookup("_SLPSSetFrontProcessWithOptions",
    (@convention(c) (UnsafeMutablePointer<ProcessSerialNumber>, CGWindowID, UInt32) -> CGError).self)
private let postEventRecord = lookup("SLPSPostEventRecordTo",
    (@convention(c) (UnsafeMutablePointer<ProcessSerialNumber>, UnsafeMutablePointer<UInt8>) -> CGError).self)

extension AXUIElement {
    func attr<T>(_ name: String) -> T? {
        var value: CFTypeRef?
        guard AXUIElementCopyAttributeValue(self, name as CFString, &value) == .success else { return nil }
        return value as? T
    }

    var windowID: CGWindowID? {
        var id: CGWindowID = 0
        return axGetWindow?(self, &id) == .success && id != 0 ? id : nil
    }

    var frame: CGRect? {
        guard let p: AXValue = attr(kAXPositionAttribute), let s: AXValue = attr(kAXSizeAttribute) else { return nil }
        var origin = CGPoint.zero, size = CGSize.zero
        AXValueGetValue(p, .cgPoint, &origin)
        AXValueGetValue(s, .cgSize, &size)
        return CGRect(origin: origin, size: size)
    }

    func setFrame(_ r: CGRect) {
        guard frame != r else { return }
        var origin = r.origin, size = r.size
        let p = AXValueCreate(.cgPoint, &origin)!, s = AXValueCreate(.cgSize, &size)!
        AXUIElementSetAttributeValue(self, kAXPositionAttribute as CFString, p)
        AXUIElementSetAttributeValue(self, kAXSizeAttribute as CFString, s)
        // The size was clamped to whichever screen the window was on; once it
        // fits, move it again so it lands where asked.
        AXUIElementSetAttributeValue(self, kAXPositionAttribute as CFString, p)
    }
}

extension NSScreen {
    var displayID: CGDirectDisplayID {
        (deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value ?? 0
    }

    // Converts an NSScreen rect to Accessibility coordinates.
    static func flip(_ r: CGRect) -> CGRect {
        CGRect(x: r.minX, y: (screens.first?.frame.maxY ?? 0) - r.maxY, width: r.width, height: r.height)
    }
}

extension CGRect {
    var dict: [String: Any] { ["x": minX, "y": minY, "w": width, "h": height] }
    init(_ v: JSValue) {
        self.init(x: v.forProperty("x").toDouble(), y: v.forProperty("y").toDouble(),
                  width: v.forProperty("w").toDouble(), height: v.forProperty("h").toDouble())
    }
}

// Window notifications carry the window id as their refcon; app ones carry none.
private let axCallback: AXObserverCallback = { _, element, notification, refcon in
    let id = refcon.map { CGWindowID(UInt(bitPattern: $0)) }
    Platform.shared?.handle(notification as String, element, id)
}

private let windowNotifications = [kAXUIElementDestroyedNotification, kAXMovedNotification, kAXResizedNotification,
                                   kAXWindowMiniaturizedNotification, kAXWindowDeminiaturizedNotification]

// One display's spaces, as Mission Control lists them.
private struct DisplaySpaces {
    let display: String  // display UUID, or "Main" when displays don't have separate spaces
    let current: Int
    let spaces: [Int]    // space ids, in order
    let desktops: [Int]  // the ids that are desktops rather than full-screen apps
}

final class Platform {
    static weak var shared: Platform?

    static let coreDir = resource("core", fallback: "../../../core")
    static let glue = resource("glue.js", fallback: "../../glue.js")
    // Inside Slate.app the files are in Resources (see the Makefile); under `swift run`, beside the sources.
    private static func resource(_ name: String, fallback: String) -> URL {
        Bundle.main.url(forResource: name, withExtension: nil) ??
            URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent(fallback).standardized
    }

    let settings: Settings
    private let ctx = JSContext()!
    private var apps: [pid_t: (observer: AXObserver, element: AXUIElement)] = [:]
    private var windows: [CGWindowID: (element: AXUIElement, pid: pid_t)] = [:]
    private var dragging: [CGWindowID: Bool] = [:] // window being moved by the mouse -> was it resized
    private var placed: [CGWindowID: CGRect] = [:]     // where Slate last put each window, to tell its moves from the user's
    private var throwing: Set<CGWindowID> = []     // windows Slate itself is dragging to another space
    private var reflowQueued = false
    private var savedMonitors = ""
    private var layoutWatch: DispatchSourceFileSystemObject?
    private var hud: NSPanel?
    private var hudHide: DispatchWorkItem?
    private var highlight: NSPanel?
    private var pressedAt = CGPoint.zero           // where the mouse button last went down
    private var highlighted = Date.distantPast

    // Asking an app about its windows is a round trip, and core asks about each
    // window many times per reflow, so answers are kept until Slate returns to the
    // run loop. Nothing else moves windows in between that Slate needs to see.
    private var caching = false
    private var windowCache: [CGWindowID: [String: Any]] = [:]
    private var spaceCache: [DisplaySpaces]?

    init(settings: Settings) {
        self.settings = settings
        Platform.shared = self
        ctx.exceptionHandler = { _, e in NSLog("Slate JS: %@", e?.toString() ?? "?") }
        ctx.setObject(native(), forKeyedSubscript: "native" as NSString)
        let core = ["layouts.js", "slate.js"]
            .map { try! String(contentsOf: Platform.coreDir.appendingPathComponent($0)) }
            .joined(separator: "\n")
            .replacingOccurrences(of: #"(?m)^import .*$"#, with: "", options: .regularExpression)
            .replacingOccurrences(of: #"(?m)^export "#, with: "", options: .regularExpression)
        ctx.evaluateScript(core + "\n" + (try! String(contentsOf: Platform.glue)))

        savedMonitors = (try? String(contentsOf: Settings.monitorsFile)) ?? "{}"
        js("try { slate.monitors = JSON.parse(\(js: savedMonitors)) } catch {}")
        settings.commands = js("COMMANDS").toArray() as? [String] ?? []
        configure()
        watchLayouts()

        let ws = NSWorkspace.shared.notificationCenter
        ws.addObserver(forName: NSWorkspace.didLaunchApplicationNotification, object: nil, queue: .main) { [unowned self] n in
            if let app = n.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication { observe(app, isNew: true) }
        }
        ws.addObserver(forName: NSWorkspace.didTerminateApplicationNotification, object: nil, queue: .main) { [unowned self] n in
            guard let pid = (n.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication)?.processIdentifier else { return }
            apps[pid] = nil
            for (id, w) in windows where w.pid == pid { remove(id) }
        }
        // Windows on other spaces are invisible to the Accessibility API until their space is shown.
        ws.addObserver(forName: NSWorkspace.activeSpaceDidChangeNotification, object: nil, queue: .main) { [unowned self] _ in
            for pid in apps.keys { scan(pid, isNew: false) }
            queueReflow()
        }
        for name in [NSWorkspace.didHideApplicationNotification, NSWorkspace.didUnhideApplicationNotification] {
            ws.addObserver(forName: name, object: nil, queue: .main) { [unowned self] _ in queueReflow() }
        }
        NotificationCenter.default.addObserver(forName: NSApplication.didChangeScreenParametersNotification, object: nil,
                                               queue: .main) { [unowned self] _ in
            queueReflow()
            refreshMonitors()
        }
        NSEvent.addGlobalMonitorForEvents(matching: .leftMouseDown) { [unowned self] _ in
            pressedAt = NSScreen.flip(CGRect(origin: NSEvent.mouseLocation, size: .zero)).origin
        }
        // Shows where a window being moved would go if dropped now. Asking apps
        // about their windows is slow, so not for every event.
        NSEvent.addGlobalMonitorForEvents(matching: .leftMouseDragged) { [unowned self] _ in
            guard Date().timeIntervalSince(highlighted) > 0.05,
                  let id = dragging.first(where: { !$0.value && windows[$0.key] != nil })?.key else { return }
            highlighted = Date()
            let pointer = NSScreen.flip(CGRect(origin: NSEvent.mouseLocation, size: .zero)).origin
            let rect = js("slate.dropRect(\(id), {x: \(pointer.x), y: \(pointer.y)})")
            showHighlight(rect.isObject ? CGRect(rect) : nil)
        }
        // There is no "drag finished" notification: note windows that move while the
        // button is down, and act when it comes up.
        NSEvent.addGlobalMonitorForEvents(matching: .leftMouseUp) { [unowned self] _ in
            let pointer = NSScreen.flip(CGRect(origin: NSEvent.mouseLocation, size: .zero)).origin
            let hadDrag = !dragging.isEmpty
            showHighlight(nil)
            for (id, resized) in dragging where windows[id] != nil {
                if resized, let f = windows[id]?.element.frame {
                    js("slate.resized(\(id), \(js: f.dict), {x: \(pressedAt.x), y: \(pressedAt.y)}, {x: \(pointer.x), y: \(pointer.y)})")
                } else {
                    js("slate.dragEnded(\(id), {x: \(pointer.x), y: \(pointer.y)})")
                }
            }
            dragging = [:]
            DispatchQueue.main.async { [unowned self] in
                let focused = NSWorkspace.shared.frontmostApplication.flatMap { frontmostWindow(for: $0) } ?? focusedWindow()
                if let focused { js("slate.focused(\(focused))") }
                if hadDrag || focused != nil { queueReflow() }
            }
        }

        for app in NSWorkspace.shared.runningApplications { observe(app, isNew: false) }
        refreshMonitors()
    }

    // --- used by the app and the settings window ---

    func command(_ name: String) {
        js("slate.command(\(js: name))")
        queueReflow()
    }

    var enabled: Bool { js("slate.enabled").toBool() }
    var currentLayout: String? {
        let v = js("currentLayout()")
        return v.isNull || v.isUndefined ? nil : v.toString()
    }

    func configure() {
        let config = String(data: try! JSONEncoder().encode(settings.config), encoding: .utf8)!
        let defs = layoutDefs()
        js("configure(\(config), \(js: defs.map { [$0.key, $0.def] as [Any] }))")
        settings.available = (js("layoutInfo()").toArray() as? [[String: String]] ?? []).map { info in
            // The last file with the key is the one in use: the user's, if there is one.
            let source = defs.last { $0.key == info["key"] }
            let mine = source?.file.deletingLastPathComponent().path == Settings.layoutDir.path
            return LayoutInfo(key: info["key"]!, name: info["name"]!, image: NSImage(data: Data(info["svg"]!.utf8)),
                              def: source?.def as? [String: Any] ?? [:], file: mine ? source?.file : nil)
        }
        queueReflow()
    }

    // --- used by the layout editor (see mac/glue.js) ---

    func layoutOptions() -> [LayoutType] {
        let json = js("JSON.stringify(layoutOptions())").toString() ?? "[]"
        return (try? JSONDecoder().decode([LayoutType].self, from: Data(json.utf8))) ?? []
    }

    func layoutPreview(_ def: [String: Any], windows: Int, width: Int, height: Int) -> LayoutPreview {
        let json = js("JSON.stringify(layoutPreview(\(js: def), \(windows), \(width), \(height)))").toString() ?? ""
        return (try? JSONDecoder().decode(LayoutPreview.self, from: Data(json.utf8))) ?? LayoutPreview()
    }

    func layoutFileKey(_ name: String, taken: [String]) -> String {
        js("fileKey(\(js: name), \(js: taken))").toString() ?? "layout"
    }

    // space nil: the monitor's own layout. layout nil: inherit.
    func setLayout(monitor: String, space: Int?, layout: String?) {
        js("setLayout(\(js: monitor), \(js: space.map { $0 as Any } ?? NSNull()), \(js: layout.map { $0 as Any } ?? NSNull()))")
        queueReflow()
    }

    func setSameForAll(monitor: String, _ same: Bool) {
        js("setSameForAll(\(js: monitor), \(same))")
        queueReflow()
    }

    func setShrinkSingle(monitor: String, _ on: Bool) {
        js("setShrinkSingle(\(js: monitor), \(on))")
        queueReflow()
    }

    func forget(monitor: String) {
        js("forgetMonitor(\(js: monitor))")
        queueReflow()
    }

    // --- platform interface (see core/slate.js) ---

    private func native() -> JSValue {
        let n = JSValue(newObjectIn: ctx)!
        // A block has to reach JavaScriptCore as an object, not boxed in Any.
        func fn<T>(_ name: String, _ block: T) { n.setObject(unsafeBitCast(block, to: AnyObject.self), forKeyedSubscript: name as NSString) }
        fn("log", { NSLog("Slate: %@", $0.toString()) } as @convention(block) (JSValue) -> Void)
        fn("screens", { [unowned self] in screens() } as @convention(block) () -> [[String: Any]])
        fn("activeSpace", { [unowned self] in activeSpace($0.toUInt32()) } as @convention(block) (JSValue) -> Any?)
        fn("currentScreen", { [unowned self] in screenAt(NSScreen.flip(CGRect(origin: NSEvent.mouseLocation, size: .zero)).origin) }
            as @convention(block) () -> Any?)
        fn("window", { [unowned self] in window($0.toUInt32()) } as @convention(block) (JSValue) -> Any?)
        fn("focusedWindow", { [unowned self] in focusedWindow() } as @convention(block) () -> Any?)
        fn("setFrame", { [unowned self] id, r in
            let rect = CGRect(r)
            windows[id.toUInt32()]?.element.setFrame(rect)
            // Read back what the window took: one with a minimum size ends up bigger than asked.
            placed[id.toUInt32()] = windows[id.toUInt32()]?.element.frame ?? rect
            windowCache[id.toUInt32()]?["frame"] = rect.dict
        } as @convention(block) (JSValue, JSValue) -> Void)
        fn("focus", { [unowned self] in focus($0.toUInt32()) } as @convention(block) (JSValue) -> Void)
        fn("restack", { [unowned self] in restack(($0.toArray() as? [NSNumber] ?? []).map(\.uint32Value)) }
            as @convention(block) (JSValue) -> Void)
        fn("moveToScreen", { [unowned self] id, screen in
            if let s = NSScreen.screens.first(where: { $0.displayID == screen.toUInt32() }) {
                windows[id.toUInt32()]?.element.setFrame(NSScreen.flip(s.visibleFrame))
                windowCache[id.toUInt32()] = nil
            }
        } as @convention(block) (JSValue, JSValue) -> Void)
        fn("warpPointer", { p in CGWarpMouseCursorPosition(CGPoint(x: p.forProperty("x").toDouble(), y: p.forProperty("y").toDouble())) }
            as @convention(block) (JSValue) -> Void)
        fn("showMessage", { [unowned self] text, screen, svg in
            showMessage(text.toString(), screen.toUInt32(), svg.isNull ? nil : svg.toString())
        } as @convention(block) (JSValue, JSValue, JSValue) -> Void)
        return n
    }

    // ponytail: two identical monitors without serial numbers share a key.
    private func screenKey(_ id: CGDirectDisplayID) -> String {
        "\(CGDisplayVendorNumber(id)):\(CGDisplayModelNumber(id)):\(CGDisplaySerialNumber(id))"
    }

    private func screens() -> [[String: Any]] {
        NSScreen.screens.map { s in
            ["id": s.displayID, "key": screenKey(s.displayID), "name": s.localizedName, "frame": NSScreen.flip(s.visibleFrame).dict]
        }
    }

    private func screenAt(_ p: CGPoint) -> CGDirectDisplayID {
        (NSScreen.screens.first { NSScreen.flip($0.frame).contains(p) } ?? NSScreen.screens.first)?.displayID ?? 0
    }

    // Spaces have no public API. A space is its position in the display's list in
    // Mission Control, so layouts stay with "Desktop 2" rather than with an id.
    // ponytail: full-screen apps take a position too, so opening one shifts the
    // numbering of the desktops after it until it closes.
    private func spaceTable() -> [DisplaySpaces] {
        if let spaceCache { return spaceCache }
        guard let conn = cgsConnection?(), let table = cgsDisplaySpaces?(conn)?.takeRetainedValue() as? [[String: Any]] else { return [] }
        let result = table.map { d in
            let spaces = d["Spaces"] as? [[String: Any]] ?? []
            return DisplaySpaces(
                display: d["Display Identifier"] as? String ?? "",
                current: (d["Current Space"] as? [String: Any])?["ManagedSpaceID"] as? Int ?? 0,
                spaces: spaces.compactMap { $0["ManagedSpaceID"] as? Int },
                desktops: spaces.filter { $0["type"] as? Int == 0 }.compactMap { $0["ManagedSpaceID"] as? Int })
        }
        if caching { spaceCache = result }
        return result
    }

    private func spaces(of screen: CGDirectDisplayID) -> DisplaySpaces? {
        let uuid = CGDisplayCreateUUIDFromDisplayID(screen).map { CFUUIDCreateString(nil, $0.takeRetainedValue()) as String }
        let table = spaceTable()
        // With "Displays have separate Spaces" off there is one entry, "Main", for every screen.
        return table.first { $0.display == uuid } ?? table.first
    }

    private func activeSpace(_ screen: CGDirectDisplayID) -> Int {
        spaces(of: screen).flatMap { $0.spaces.firstIndex(of: $0.current) } ?? 0
    }

    // The id of the one space a window is on; nil if it is on every space (or none).
    private func windowSpaceID(_ id: CGWindowID) -> Int? {
        guard let conn = cgsConnection?(),
              let ids = cgsWindowSpaces?(conn, 7, [id] as CFArray)?.takeRetainedValue() as? [Int], ids.count == 1
        else { return nil }
        return ids[0]
    }

    private func window(_ id: CGWindowID) -> [String: Any]? {
        if let hit = windowCache[id] { return hit }
        guard let entry = windows[id], let f = entry.element.frame else { return nil }
        let w = entry.element
        let space = windowSpaceID(id).flatMap { sid in spaceTable().lazy.compactMap { $0.spaces.firstIndex(of: sid) }.first }
        let hidden = NSRunningApplication(processIdentifier: entry.pid)?.isHidden ?? false
        let tileable = space != nil && !hidden && !(w.attr(kAXMinimizedAttribute) ?? false) && !(w.attr("AXFullScreen") ?? false)
        let info: [String: Any] = ["screen": screenAt(CGPoint(x: f.midX, y: f.midY)), "space": space.map { $0 as Any } ?? "all",
                                   "frame": f.dict, "tileable": tileable]
        if caching { windowCache[id] = info }
        return info
    }

    private func focusedWindow() -> CGWindowID? {
        guard let app = NSWorkspace.shared.frontmostApplication else { return nil }
        if let w: AXUIElement = AXUIElementCreateApplication(app.processIdentifier).attr(kAXFocusedWindowAttribute),
           let id = w.windowID, windows[id] != nil {
            return id
        }
        return frontmostWindow(for: app)
    }

    private func frontmostWindow(for app: NSRunningApplication) -> CGWindowID? {
        let info = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
        return info.lazy.compactMap { entry -> CGWindowID? in
            guard (entry[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value == app.processIdentifier,
                  let id = (entry[kCGWindowNumber as String] as? NSNumber)?.uint32Value,
                  self.windows[id] != nil else { return nil }
            return id
        }.first
    }

    // Since macOS 14 an app can't simply take focus for another, so this does
    // what yabai does: tell the window server the user brought that process
    // forward, then make the window key. Falls back to asking nicely.
    private func focus(_ id: CGWindowID) {
        guard let entry = windows[id] else { return }
        var psn = ProcessSerialNumber()
        if let getProcessForPID, let setFrontProcess, let postEventRecord, getProcessForPID(entry.pid, &psn) == noErr {
            _ = setFrontProcess(&psn, id, 0x200) // kCPSUserGenerated
            for kind: UInt8 in [1, 2] {
                var record = [UInt8](repeating: 0, count: 0xf8)
                record[0x04] = 0xf8
                record[0x08] = kind
                record[0x3a] = 0x10
                record.replaceSubrange(0x20..<0x30, with: repeatElement(0xff, count: 0x10))
                withUnsafeBytes(of: id.littleEndian) { record.replaceSubrange(0x3c..<0x40, with: $0) }
                _ = postEventRecord(&psn, &record)
            }
        } else {
            NSRunningApplication(processIdentifier: entry.pid)?.activate(options: .activateIgnoringOtherApps)
        }
        AXUIElementSetAttributeValue(entry.element, kAXMainAttribute as CFString, kCFBooleanTrue)
        AXUIElementPerformAction(entry.element, kAXRaiseAction as CFString)
    }

    // Puts overlapping windows in this order, first on top, without focusing
    // any. Leaves the stacking alone when it is already right (going by the
    // windows on screen), so windows floating above the tiles stay there.
    // AXRaise is the only public way to restack another app's window; use the
    // private SLSOrderWindow when available to avoid changing its focused app.
    private func restack(_ ids: [CGWindowID]) {
        let info = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
        let now = info.compactMap { ($0[kCGWindowNumber as String] as? NSNumber)?.uint32Value }.filter { ids.contains($0) }
        guard now != ids.filter({ now.contains($0) }) else { return }
        if let conn = cgsConnection?(), let cgsOrderWindow {
            for id in ids.reversed() { _ = cgsOrderWindow(conn, id, 1, 0) }
        } else {
            for id in ids.reversed() {
                if let element = windows[id]?.element { AXUIElementPerformAction(element, kAXRaiseAction as CFString) }
            }
        }
    }

    // `rect` is in Accessibility coordinates; flipping is its own inverse.
    private func showHighlight(_ rect: CGRect?) {
        guard let rect else {
            highlight?.orderOut(nil)
            return
        }
        let panel = highlight ?? {
            let p = NSPanel(contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: true)
            p.level = .floating
            p.isOpaque = false
            p.backgroundColor = .clear
            p.hasShadow = false
            p.ignoresMouseEvents = true
            p.collectionBehavior = [.canJoinAllSpaces, .transient]
            p.contentView = NSHostingView(rootView: RoundedRectangle(cornerRadius: 10).fill(Color.accentColor.opacity(0.25))
                .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(Color.accentColor, lineWidth: 2)))
            return p
        }()
        highlight = panel
        panel.setFrame(NSScreen.flip(rect), display: true)
        panel.orderFrontRegardless()
    }

    private func showMessage(_ text: String, _ screen: CGDirectDisplayID, _ svg: String?) {
        let image = svg.flatMap { NSImage(data: Data($0.utf8)) }
        let view = NSHostingView(rootView: VStack(spacing: 12) {
            if let image { Image(nsImage: image).resizable().frame(width: 128, height: 88) }
            Text(text).font(.title2)
        }.padding(24).background(.regularMaterial, in: RoundedRectangle(cornerRadius: 16)))
        let panel = hud ?? NSPanel(contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: true)
        panel.level = .floating
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.ignoresMouseEvents = true
        panel.collectionBehavior = [.canJoinAllSpaces, .transient]
        panel.contentView = view
        panel.setContentSize(view.fittingSize)
        let s = NSScreen.screens.first { $0.displayID == screen } ?? NSScreen.main!
        panel.setFrameOrigin(NSPoint(x: s.frame.midX - view.fittingSize.width / 2, y: s.frame.midY - view.fittingSize.height / 2))
        panel.orderFrontRegardless()
        hud = panel
        hudHide?.cancel()
        hudHide = DispatchWorkItem { panel.orderOut(nil) }
        DispatchQueue.main.asyncAfter(deadline: .now() + 1, execute: hudHide!)
    }

    // --- remembering where apps go ---

    // An app's first window goes back to the monitor and space the app was last on.
    private func restorePlace(_ id: CGWindowID, _ w: AXUIElement, _ pid: pid_t) {
        guard let bundle = NSRunningApplication(processIdentifier: pid)?.bundleIdentifier,
              !settings.config.appSpaceExclude.contains(bundle), let place = settings.appPlaces[bundle],
              !windows.values.contains(where: { $0.pid == pid }), let f = w.frame else { return }
        var screen = screenAt(CGPoint(x: f.midX, y: f.midY))
        if let target = NSScreen.screens.first(where: { screenKey($0.displayID) == place.monitor }), target.displayID != screen {
            w.setFrame(NSScreen.flip(target.visibleFrame))
            screen = target.displayID
        }
        guard let display = spaces(of: screen), !display.spaces.isEmpty else { return }
        let target = display.spaces[min(place.space, display.spaces.count - 1)]
        guard let current = windowSpaceID(id), current != target else { return }
        if let conn = cgsConnection?(), let cgsMoveWindows {
            cgsMoveWindows(conn, [id] as CFArray, UInt64(target))
            if windowSpaceID(id) == target { return }
        }
        // Since macOS 14.5 the window server only takes that call from the Dock.
        // Do what a person would: hold the window by its title bar and switch
        // desktops with Control-<number>. That needs the "Switch to Desktop n"
        // shortcuts on (System Settings > Keyboard > Keyboard Shortcuts > Mission
        // Control), and only reaches desktops 1-9.
        let all = spaceTable().flatMap(\.desktops)
        guard let n = all.firstIndex(of: target).map({ $0 + 1 }), n <= 9, let key = keyCodes["\(n)"] else { return }
        throwWindow(id, w, key: key)
    }

    // ponytail: grabs the middle of the title text, or 12 px below the top edge
    // when there is none. Apps that put tabs or buttons there may tear off a tab.
    private func throwWindow(_ id: CGWindowID, _ w: AXUIElement, key: Int) {
        guard let f = w.frame else { return }
        let title: AXUIElement? = w.attr(kAXTitleUIElementAttribute)
        let grab = title?.frame.map { CGPoint(x: $0.midX, y: $0.midY) } ?? CGPoint(x: f.midX, y: f.minY + 12)
        let pointer = CGEvent(source: nil)?.location
        let mouse = { (type: CGEventType) in
            CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: grab, mouseButton: .left)?.post(tap: .cghidEventTap)
        }
        let press = { (down: Bool) in
            let e = CGEvent(keyboardEventSource: nil, virtualKey: CGKeyCode(key), keyDown: down)
            e?.flags = .maskControl
            e?.post(tap: .cghidEventTap)
        }
        throwing.insert(id)
        mouse(.mouseMoved)
        mouse(.leftMouseDown)
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) {
            press(true)
            press(false)
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { [self] in
            mouse(.leftMouseUp)
            if let pointer { CGWarpMouseCursorPosition(pointer) }
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) { [self] in
                throwing.remove(id)
                dragging[id] = nil
                queueReflow()
            }
        }
    }

    // ponytail: with several windows of one app open, whichever is listed last wins.
    private func savePlaces() {
        let exclude = settings.config.appSpaceExclude
        var places = settings.appPlaces
        for (id, w) in windows {
            guard let bundle = NSRunningApplication(processIdentifier: w.pid)?.bundleIdentifier, !exclude.contains(bundle),
                  let info = window(id), let space = info["space"] as? Int, let screen = info["screen"] as? CGDirectDisplayID
            else { continue }
            places[bundle] = AppPlace(space: space, monitor: screenKey(screen))
        }
        if places != settings.appPlaces { settings.appPlaces = places }
    }

    // --- events ---

    // Apps aren't always ready for observers the moment they launch; try a few times.
    private func observe(_ app: NSRunningApplication, isNew: Bool, attempt: Int = 0) {
        let pid = app.processIdentifier
        guard app.activationPolicy == .regular, apps[pid] == nil, !app.isTerminated else { return }
        var observer: AXObserver?
        guard AXObserverCreate(pid, axCallback, &observer) == .success, let observer else { return }
        let element = AXUIElementCreateApplication(pid)
        let ok = [kAXWindowCreatedNotification, kAXFocusedWindowChangedNotification]
            .allSatisfy { AXObserverAddNotification(observer, element, $0 as CFString, nil) == .success }
        guard ok else {
            if attempt < 5 {
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { self.observe(app, isNew: isNew, attempt: attempt + 1) }
            }
            return
        }
        CFRunLoopAddSource(CFRunLoopGetMain(), AXObserverGetRunLoopSource(observer), .defaultMode)
        apps[pid] = (observer, element)
        scan(pid, isNew: isNew)
    }

    private func scan(_ pid: pid_t, isNew: Bool) {
        for w in apps[pid]?.element.attr(kAXWindowsAttribute) as [AXUIElement]? ?? [] { track(w, pid, isNew: isNew) }
    }

    private func track(_ w: AXUIElement, _ pid: pid_t, isNew: Bool) {
        guard let id = w.windowID, windows[id] == nil, let observer = apps[pid]?.observer,
              w.attr(kAXSubroleAttribute) == kAXStandardWindowSubrole as String else { return }
        if isNew && settings.config.rememberAppSpaces { restorePlace(id, w, pid) }
        windows[id] = (w, pid)
        for n in windowNotifications {
            AXObserverAddNotification(observer, w, n as CFString, UnsafeMutableRawPointer(bitPattern: UInt(id)))
        }
        var resizable: DarwinBoolean = false
        AXUIElementIsAttributeSettable(w, kAXSizeAttribute as CFString, &resizable)
        let c = settings.config
        let size = w.frame?.size ?? .zero
        // Only new windows are judged by size: existing ones may be sitting in a small tile.
        let floating = !resizable.boolValue ||
            c.floatApps.contains(NSRunningApplication(processIdentifier: pid)?.bundleIdentifier ?? "") ||
            (isNew && c.floatSmallWindows && size.width * size.height < CGFloat(c.smallWindowSize * c.smallWindowSize))
        js("slate.add(\(id), \(floating))")
        // A window that took focus before it was tracked was not reported then.
        if focusedWindow() == id { js("slate.focused(\(id))") }
        queueReflow()
    }

    private func remove(_ id: CGWindowID) {
        windows[id] = nil
        dragging[id] = nil
        js("slate.remove(\(id))")
        queueReflow()
    }

    fileprivate func handle(_ notification: String, _ element: AXUIElement, _ id: CGWindowID?) {
        switch notification {
        case kAXWindowCreatedNotification:
            var pid: pid_t = 0
            if AXUIElementGetPid(element, &pid) == .success { track(element, pid, isNew: true) }
        case kAXFocusedWindowChangedNotification:
            // The element should be the window; if the app sent itself, ask which window has focus.
            let focused = element.windowID.flatMap { windows[$0] != nil ? $0 : nil } ?? focusedWindow()
            NSLog("Slate: focus changed -> %@ (element id %@)", String(describing: focused), String(describing: element.windowID))
            if let focused { js("slate.focused(\(focused))") }
            queueReflow() // a stacked layout brings the focused window forward
        case kAXUIElementDestroyedNotification:
            if let id { remove(id) }
        case kAXMovedNotification, kAXResizedNotification:
            // Our own setFrame calls land here too; only mouse-driven changes count.
            // Clicking a window behind in a fan makes Slate re-place (and resize) it
            // while the button is still down, which must not look like a drag or resize.
            if let id, !throwing.contains(id), NSEvent.pressedMouseButtons & 1 != 0,
               !Self.near(element.frame, placed[id]) {
                dragging[id] = (dragging[id] ?? false) || notification == kAXResizedNotification
            }
        default:
            queueReflow()
        }
    }

    private static func near(_ a: CGRect?, _ b: CGRect?) -> Bool {
        guard let a, let b else { return false }
        return abs(a.minX - b.minX) < 3 && abs(a.minY - b.minY) < 3 && abs(a.width - b.width) < 3 && abs(a.height - b.height) < 3
    }

    private func queueReflow() {
        guard !reflowQueued else { return }
        reflowQueued = true
        DispatchQueue.main.async { [self] in
            reflowQueued = false
            cached {
                js("slate.reflow()")
                if settings.config.rememberAppSpaces { savePlaces() }
            }
            let monitors = js("JSON.stringify(slate.monitors)").toString()!
            if monitors != savedMonitors {
                savedMonitors = monitors
                try? monitors.write(to: Settings.monitorsFile, atomically: true, encoding: .utf8)
                refreshMonitors()
            }
        }
    }

    // What the settings window's Workspaces tab shows.
    private func refreshMonitors() {
        var counts: [String: Int] = [:]
        for s in NSScreen.screens { counts[screenKey(s.displayID)] = spaces(of: s.displayID)?.spaces.count ?? 1 }
        let json = js("JSON.stringify(monitorInfo(\(js: counts)))").toString() ?? "[]"
        settings.monitors = (try? JSONDecoder().decode([MonitorInfo].self, from: Data(json.utf8))) ?? []
    }

    // --- layout files ---

    private func layoutDefs() -> [(key: String, def: Any, file: URL)] {
        [Platform.coreDir.appendingPathComponent("layouts"), Settings.layoutDir].flatMap { dir in
            ((try? FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil)) ?? [])
                .filter { $0.pathExtension == "json" }
                .sorted { $0.lastPathComponent < $1.lastPathComponent }
                .compactMap { f -> (key: String, def: Any, file: URL)? in
                    guard let def = (try? Data(contentsOf: f)).flatMap({ try? JSONSerialization.jsonObject(with: $0) }) else {
                        NSLog("Slate: skipping layout %@: not JSON", f.path)
                        return nil
                    }
                    return (f.deletingPathExtension().lastPathComponent, def, f)
                }
        }
    }

    // ponytail: watches the directory, which sees saves that replace the file
    // (what editors do) but not in-place writes. Watch each file if that matters.
    private func watchLayouts() {
        let fd = open(Settings.layoutDir.path, O_EVTONLY)
        guard fd >= 0 else { return }
        let source = DispatchSource.makeFileSystemObjectSource(fileDescriptor: fd, eventMask: .write, queue: .main)
        source.setEventHandler { [unowned self] in configure() }
        source.setCancelHandler { close(fd) }
        source.resume()
        layoutWatch = source
    }

    private func cached<T>(_ body: () -> T) -> T {
        if caching { return body() }
        caching = true
        defer {
            caching = false
            windowCache = [:]
            spaceCache = nil
        }
        return body()
    }

    @discardableResult
    private func js(_ source: String) -> JSValue { cached { ctx.evaluateScript(source) } }
}

extension String.StringInterpolation {
    // Interpolates a value as a JavaScript literal (JSON is valid JavaScript).
    mutating func appendInterpolation(js value: Any) {
        let data = try! JSONSerialization.data(withJSONObject: value, options: .fragmentsAllowed)
        appendLiteral(String(data: data, encoding: .utf8)!)
    }
}
#endif
