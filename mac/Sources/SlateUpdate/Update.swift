// Self-update from GitHub releases: download the release DMG, check its
// Slate.app is signed by the same developer as the running one, swap it into
// place and relaunch.
// ponytail: hand-rolled instead of Sparkle (no appcast, no delta updates).

import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
#if os(macOS)
import AppKit
import Security
#endif

public enum Updater {
    public struct Release { public let version: String; public let dmg: URL; public let page: URL }
    struct Failure: LocalizedError { let errorDescription: String? ; init(_ s: String) { errorDescription = s } }

    public static let current = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "0"

    public enum Check { case available(Release), upToDate, failed }

    /// Calls back on the main thread. `.failed` means the lookup itself failed
    /// (offline, rate limited, unreadable reply), never "no new version".
    public static func check(_ done: @escaping (Check) -> Void) {
        let api = URL(string: "https://api.github.com/repos/clarkehackworth/slate_tile/releases/latest")!
        URLSession.shared.dataTask(with: api) { data, response, _ in
            let ok = (response as? HTTPURLResponse)?.statusCode == 200
            let result = ok ? data.map { parse($0) } ?? .failed : .failed
            DispatchQueue.main.async { done(result) }
        }.resume()
    }

    /// `.available` only for a newer release that has an installable DMG; a newer
    /// tag whose DMG isn't uploaded yet counts as up to date.
    public static func parse(_ data: Data, current: String = Updater.current) -> Check {
        guard let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let tag = json["tag_name"] as? String else { return .failed }
        let version = tag.hasPrefix("v") ? String(tag.dropFirst()) : tag
        guard version.compare(current, options: .numeric) == .orderedDescending else { return .upToDate }
        guard let page = (json["html_url"] as? String).flatMap(URL.init(string:)),
              let assets = json["assets"] as? [[String: Any]],
              let dmg = assets.lazy.compactMap({ $0["browser_download_url"] as? String })
                  .first(where: { $0.hasSuffix(".dmg") }).flatMap(URL.init(string:))
        else { return .upToDate }
        return .available(Release(version: version, dmg: dmg, page: page))
    }
}

#if os(macOS)
extension Updater {
    private static var installing = false

    public static func prompt(_ release: Release) {
        guard !installing else { return }
        NSApp.activate(ignoringOtherApps: true)
        let alert = NSAlert()
        alert.messageText = "Slate Tile \(release.version) is available"
        alert.informativeText = "You have \(current). Download and install it now? Slate Tile will restart."
        alert.addButton(withTitle: "Install and Restart")
        alert.addButton(withTitle: "Later")
        guard alert.runModal() == .alertFirstButtonReturn else { return }
        installing = true
        URLSession.shared.downloadTask(with: release.dmg) { file, response, error in
            // The downloaded file is deleted when this closure returns, so install synchronously here.
            do {
                guard let file, (response as? HTTPURLResponse)?.statusCode == 200 else {
                    throw error ?? Failure("The download failed.")
                }
                try install(dmg: file)
                DispatchQueue.main.async(execute: relaunch)
            } catch {
                DispatchQueue.main.async { installing = false; failed(error, release) }
            }
        }.resume()
    }

    private static func install(dmg: URL) throws {
        let fm = FileManager.default
        let mount = fm.temporaryDirectory.appendingPathComponent("slate-update-\(UUID().uuidString)")
        try run("/usr/bin/hdiutil", "attach", dmg.path, "-nobrowse", "-readonly", "-noverify", "-mountpoint", mount.path)
        defer { try? run("/usr/bin/hdiutil", "detach", mount.path, "-force") }

        let downloaded = mount.appendingPathComponent("Slate.app")
        try verify(downloaded)

        // Stage next to the target so the final swap is a same-volume rename.
        let target = Bundle.main.bundleURL
        let staged = target.deletingLastPathComponent().appendingPathComponent(".Slate-update.app")
        try? fm.removeItem(at: staged)
        do {
            try run("/usr/bin/ditto", downloaded.path, staged.path)
            _ = try fm.replaceItemAt(target, withItemAt: staged)
        } catch {
            try? fm.removeItem(at: staged)
            throw Failure("Couldn't replace \(target.path). Is it in a folder you can write to?")
        }
    }

    /// The new app must satisfy the running app's designated requirement (same
    /// bundle id + same Developer ID team), so a tampered download is refused.
    /// An ad-hoc-signed dev build pins its exact hash, so it can't self-update.
    private static func verify(_ app: URL) throws {
        var me: SecCode?, meStatic: SecStaticCode?, requirement: SecRequirement?, new: SecStaticCode?
        guard SecCodeCopySelf([], &me) == errSecSuccess, let me,
              SecCodeCopyStaticCode(me, [], &meStatic) == errSecSuccess, let meStatic,
              SecCodeCopyDesignatedRequirement(meStatic, [], &requirement) == errSecSuccess,
              SecStaticCodeCreateWithPath(app as CFURL, [], &new) == errSecSuccess, let new,
              SecStaticCodeCheckValidity(new, [], requirement) == errSecSuccess
        else { throw Failure("The downloaded app isn't signed by the same developer as this one.") }
    }

    private static func run(_ tool: String, _ args: String...) throws {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: tool)
        process.arguments = args
        try process.run()
        process.waitUntilExit()
        guard process.terminationStatus == 0 else { throw Failure("\(tool) failed (\(process.terminationStatus)).") }
    }

    /// A detached shell waits for this process to exit, then opens the new app.
    private static func relaunch() {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/bin/sh")
        process.arguments = ["-c", "while kill -0 \(getpid()) 2>/dev/null; do sleep 0.2; done; open \"$0\"", Bundle.main.bundlePath]
        try? process.run()
        NSApp.terminate(nil)
    }

    private static func failed(_ error: Error, _ release: Release) {
        NSApp.activate(ignoringOtherApps: true)
        let alert = NSAlert()
        alert.messageText = "Couldn't install Slate Tile \(release.version)"
        alert.informativeText = error.localizedDescription
        alert.addButton(withTitle: "Open Release Page")
        alert.addButton(withTitle: "Cancel")
        if alert.runModal() == .alertFirstButtonReturn { NSWorkspace.shared.open(release.page) }
    }
}
#endif
