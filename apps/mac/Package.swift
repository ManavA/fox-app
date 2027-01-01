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
      name: "CFoxHighlights",
      exclude: ["Vendor", "generated"],
      cSettings: [
        .headerSearchPath("Vendor"),
        .headerSearchPath("Vendor/highlights"),
        .headerSearchPath("Vendor/wasm2c"),
        .define("WASM_RT_USE_MMAP", to: "0"),
        .define("WASM_RT_MEMCHECK_BOUNDS_CHECK", to: "1"),
        .define("WASM_RT_SKIP_SIGNAL_RECOVERY", to: "1"),
        // Match the mobile build. The bridge serializes calls and avoids runtime signal handlers.
        .unsafeFlags(["-O2", "-std=gnu99", "-Wno-shorten-64-to-32"]),
      ]),
    .target(
      name: "FoxTerm", dependencies: ["FoxKit", "CGhostty"],
      linkerSettings: [.unsafeFlags(["-L" + (Context.environment["FOX_VT_DIR"] ?? "Vendor/Ghostty"), "-lghostty-vt", "-lz"])]),
    .target(name: "TestShell", path: "Tests/TestShell", linkerSettings: [.linkedFramework("AppKit")]),
    .testTarget(name: "FoxTermTests", dependencies: ["FoxTerm", "TestShell"]),
    .executableTarget(name: "FoxMac", dependencies: ["FoxKit", "FoxTerm", "CFoxHighlights"],
      resources: [.copy("Localization/Localizable.xcstrings"), .copy("Localization/ToolWords.json"), .copy("ProjectArtwork"), .copy("Highlighting-LICENSES.txt"), .copy("DeviceStream.js"), .copy("DeviceStream-LICENSES.txt"), .copy("ControlFox.md")]),
    .executableTarget(name: "fox-kit-probe", dependencies: ["FoxKit"]),
    .testTarget(name: "FoxKitTests", dependencies: ["FoxKit"]),
    .testTarget(name: "FoxMacTests", dependencies: ["FoxMac", "FoxKit", "FoxTerm", "TestShell"], exclude: ["setup-server.mjs", "settings-pages.json", "computer-steps.json"]),
  ]
)
