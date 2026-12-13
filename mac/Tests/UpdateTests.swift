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
        let found = try #require(Updater.parse(release, current: "0.2.0"))
        #expect(found.version == "0.2.1")
        #expect(found.dmg.lastPathComponent == "Slate-macOS.dmg")
        #expect(found.page.lastPathComponent == "v0.2.1")
    }

    @Test func sameOrOlderIsIgnored() {
        #expect(Updater.parse(release, current: "0.2.1") == nil)
        #expect(Updater.parse(release, current: "0.10.0") == nil) // numeric, not string, compare
    }

    @Test func noDMGOrGarbageIsIgnored() {
        let noDMG = Data(#"{"tag_name": "v9.0.0", "html_url": "https://x/y", "assets": []}"#.utf8)
        #expect(Updater.parse(noDMG, current: "0.2.0") == nil)
        #expect(Updater.parse(Data("rate limited".utf8), current: "0.2.0") == nil)
    }
}
