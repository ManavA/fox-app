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
    .target(name: "FoxTerm", dependencies: ["FoxKit"]),
    .executableTarget(name: "FoxMac", dependencies: ["FoxKit", "FoxTerm"]),
    .executableTarget(name: "fox-kit-probe", dependencies: ["FoxKit"]),
    .testTarget(name: "FoxKitTests", dependencies: ["FoxKit"]),
  ]
)
