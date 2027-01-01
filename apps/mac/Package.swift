// swift-tools-version: 6.0
import PackageDescription

let package = Package(
  name: "Fox",
  platforms: [.macOS(.v14), .iOS(.v17)],
  products: [
    .library(name: "FoxKit", targets: ["FoxKit"]),
    .library(name: "FoxTerm", targets: ["FoxTerm"]),
    .executable(name: "FoxMac", targets: ["FoxMac"]),
    .executable(name: "fox-kit-probe", targets: ["fox-kit-probe"]),
  ],
  targets: [
    .target(name: "FoxKit", path: "FoxKit/Sources/FoxKit"),
    .target(name: "CGhostty"),
    .target(
      name: "FoxTerm", dependencies: ["FoxKit", "CGhostty"],
      linkerSettings: [.unsafeFlags(["-L" + (Context.environment["FOX_VT_DIR"] ?? "Vendor/Ghostty"), "-lghostty-vt", "-lz"])]),
    .target(name: "TestShell", path: "Tests/TestShell", linkerSettings: [.linkedFramework("AppKit")]),
    .testTarget(name: "FoxTermTests", dependencies: ["FoxTerm", "TestShell"]),
    .executableTarget(name: "FoxMac", dependencies: ["FoxKit", "FoxTerm"],
      resources: [.copy("Localization/Localizable.xcstrings"), .copy("Localization/ToolWords.json"), .copy("ProjectArtwork"), .copy("DeviceStream.js"), .copy("DeviceStream-LICENSES.txt")]),
    .executableTarget(name: "fox-kit-probe", dependencies: ["FoxKit"]),
    .testTarget(name: "FoxKitTests", dependencies: ["FoxKit"]),
    .testTarget(name: "FoxMacTests", dependencies: ["FoxMac", "FoxKit", "FoxTerm", "TestShell"], exclude: ["setup-server.mjs", "settings-pages.json", "computer-steps.json"]),
  ]
)
