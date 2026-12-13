// swift-tools-version:5.9
import PackageDescription

let package = Package(
    name: "Slate",
    platforms: [.macOS(.v13)],
    targets: [
        .target(name: "SlateUpdate", path: "Sources/SlateUpdate"),
        .executableTarget(name: "Slate", dependencies: ["SlateUpdate"], path: "Sources/Slate", linkerSettings: [.linkedFramework("Carbon", .when(platforms: [.macOS]))]),
        .testTarget(name: "SlateTests", dependencies: ["SlateUpdate"], path: "Tests"),
    ]
)
