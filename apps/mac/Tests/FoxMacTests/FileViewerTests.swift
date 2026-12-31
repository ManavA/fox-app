import AppKit
import Quartz
import Testing

@testable import FoxKit
@testable import FoxMac

@Suite(.serialized) @MainActor struct FileViewerTests {
  static func folder() throws -> URL {
    let folder = FileManager.default.temporaryDirectory.appending(path: "fox-files-" + UUID().uuidString)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    let page = NSTextView(frame: NSRect(x: 0, y: 0, width: 420, height: 560))
    page.string = "Trail map\n\nRoutes around Cedar Ridge"
    page.font = .systemFont(ofSize: 22)
    try page.dataWithPDF(inside: page.bounds).write(to: folder.appending(path: "map.pdf"))
    return folder
  }

  @Test func scriptsStayText() {
    #expect(FileViewer.shows("docs/Map.PDF") && FileViewer.shows("walk.mov") && FileViewer.shows("plan.docx"))
    #expect(!FileViewer.shows("src/map.ts") && !FileViewer.shows("src/map.mts") && !FileViewer.shows("README"))
  }

  @Test func aLocalDocumentOpensInPlace() throws {
    let folder = try Self.folder()
    defer { try? FileManager.default.removeItem(at: folder) }
    let view = FileViewer(Style(Preferences(), offscreen: true))
    view.frame = NSRect(x: 0, y: 0, width: 500, height: 600)
    view.open("map.pdf", cwd: folder.path, chat: "distance", local: true, from: LandingServer([:]))
    #if FOX_STORE
      #expect(view.fetch != nil)
    #else
      #expect(view.shown?.lastPathComponent == "map.pdf" && view.preview != nil)
    #endif
    view.clear()
    #expect(view.preview == nil && FileManager.default.fileExists(atPath: folder.appending(path: "map.pdf").path))
  }

  @Test func aFarFileIsFetchedAndCanBeStopped() async throws {
    let view = FileViewer(Style(Preferences(), offscreen: true))
    let server = LandingServer([:])
    view.open("Preview.pdf", cwd: "/sample", chat: "distance", local: false, from: server)
    #expect(view.fetch != nil)
    view.stop()
    #expect(view.fetch == nil && view.shown == nil)
  }
}
