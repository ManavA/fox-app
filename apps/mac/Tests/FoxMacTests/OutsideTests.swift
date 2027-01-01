import Foundation
import Testing

@testable import FoxMac

@MainActor @Suite struct OutsideTests {
  @Test func aTestNeverOpensAnythingOutsideFox() throws {
    // Stops here, before anything could open, when the process is not known as a test.
    try #require(Outside.recordsOnly)
    let page = try #require(URL(string: "https://fox.invalid/" + UUID().uuidString))
    #expect(Outside.open(page) && Outside.recorded.contains(page))
    let file = URL(filePath: "/tmp/" + UUID().uuidString)
    Outside.showInFinder([file])
    #expect(Outside.recorded.contains(file))
    #if !FOX_STORE
      let signIn = try #require(URL(string: "https://fox.invalid/" + UUID().uuidString))
      AgentSetupModel(server: nil).open(signIn.absoluteString)
      #expect(Outside.recorded.contains(signIn))
    #endif
  }

  @Test func everyWayOutUsesTheOneOpener() throws {
    let sources = URL(filePath: #filePath).deletingLastPathComponent().appending(path: "../../Sources").standardizedFileURL
    let kit = sources.appending(path: "../FoxKit/Sources").standardizedFileURL
    let direct = /NSWorkspace\.shared\.(open|activateFileViewer|selectFile|launch)|NSWorkspace\(\)|[^A-Za-z]Link\(.*destination:|@Environment\(\\\.openURL\)|LSOpen|"\/usr\/bin\/(open|osascript)"/
    var read = 0
    for folder in [sources, kit] {
      for case let file as URL in try #require(FileManager.default.enumerator(at: folder, includingPropertiesForKeys: nil))
      where file.pathExtension == "swift" && file.lastPathComponent != "Outside.swift" {
        read += 1
        for (index, line) in try String(contentsOf: file, encoding: .utf8).split(separator: "\n", omittingEmptySubsequences: false).enumerated() {
          #expect(line.firstMatch(of: direct) == nil, "\(file.lastPathComponent):\(index + 1) opens by itself")
        }
      }
    }
    #expect(read > 100)
  }
}
