// swift-tools-version: 6.0
import PackageDescription

let package = Package(
  name: "Fox",
  platforms: [.macOS(.v14), .iOS(.v17)],
  products: [
    .library(name: "FoxKit", targets: ["FoxKit"]),
    .library(name: "FoxTerm", targets: ["FoxTerm"]),
    .executable(name: "FoxMac", targets: ["FoxMac"]),
  ],
  targets: [
    .target(name: "FoxKit", path: "FoxKit/Sources/FoxKit"),
    .target(name: "FoxTerm", dependencies: ["FoxKit"]),
    .executableTarget(name: "FoxMac", dependencies: ["FoxKit", "FoxTerm"]),
    .testTarget(name: "FoxKitTests", dependencies: ["FoxKit"]),
  ]
)
