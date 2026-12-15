import Foundation
import Testing
@testable import SlateUpdate

@Suite struct UpdateTests {
    // Trimmed from a real api.github.com/repos/.../releases/latest response.
    let release = Data("""
    {"tag_name": "v0.2.1",
     "html_url": "https://github.com/clarkehackworth/slate_tile/releases/tag/v0.2.1",
     "assets": [
       {"browser_download_url": "https://github.com/clarkehackworth/slate_tile/releases/download/v0.2.1/slate@slate-tile.shell-extension.zip"},
       {"browser_download_url": "https://github.com/clarkehackworth/slate_tile/releases/download/v0.2.1/Slate-macOS.dmg"}
     ]}
    """.utf8)

    @Test func newerReleasePicksDMG() throws {
        guard case .available(let found) = Updater.parse(release, current: "0.2.0") else { throw Fail() }
        #expect(found.version == "0.2.1")
        #expect(found.dmg.lastPathComponent == "Slate-macOS.dmg")
        #expect(found.page.lastPathComponent == "v0.2.1")
    }

    @Test func sameOrOlderIsUpToDate() {
        for current in ["0.2.1", "0.10.0"] { // numeric, not string, compare
            guard case .upToDate = Updater.parse(release, current: current) else { Issue.record("\(current)"); return }
        }
    }

    @Test func newerWithoutDMGIsUpToDateAndGarbageIsFailed() {
        let noDMG = Data(#"{"tag_name": "v9.0.0", "html_url": "https://x/y", "assets": []}"#.utf8)
        guard case .upToDate = Updater.parse(noDMG, current: "0.2.0") else { Issue.record("noDMG"); return }
        guard case .failed = Updater.parse(Data("rate limited".utf8), current: "0.2.0") else { Issue.record("garbage"); return }
    }

    struct Fail: Error {}
}
