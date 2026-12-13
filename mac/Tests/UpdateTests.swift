import Foundation
import XCTest
@testable import SlateUpdate

final class UpdateTests: XCTestCase {
    // Trimmed from a real api.github.com/repos/.../releases/latest response.
    let release = Data("""
    {"tag_name": "v0.2.1",
     "html_url": "https://github.com/clarkehackworth/slate_tile/releases/tag/v0.2.1",
     "assets": [
       {"browser_download_url": "https://github.com/clarkehackworth/slate_tile/releases/download/v0.2.1/slate@slate-tile.shell-extension.zip"},
       {"browser_download_url": "https://github.com/clarkehackworth/slate_tile/releases/download/v0.2.1/Slate-macOS.dmg"}
     ]}
    """.utf8)

    func testNewerReleasePicksDMG() throws {
        let found = try XCTUnwrap(Updater.parse(release, current: "0.2.0"))
        XCTAssertEqual(found.version, "0.2.1")
        XCTAssertEqual(found.dmg.lastPathComponent, "Slate-macOS.dmg")
        XCTAssertEqual(found.page.lastPathComponent, "v0.2.1")
    }

    func testSameOrOlderIsIgnored() {
        XCTAssertNil(Updater.parse(release, current: "0.2.1"))
        XCTAssertNil(Updater.parse(release, current: "0.10.0")) // numeric, not string, compare
    }

    func testNoDMGOrGarbageIsIgnored() {
        let noDMG = Data(#"{"tag_name": "v9.0.0", "html_url": "https://x/y", "assets": []}"#.utf8)
        XCTAssertNil(Updater.parse(noDMG, current: "0.2.0"))
        XCTAssertNil(Updater.parse(Data("rate limited".utf8), current: "0.2.0"))
    }
}
