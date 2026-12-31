import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

@Suite @MainActor struct FileDragTests {
  @Test func theFileIsFetchedWhenItIsDroppedAndNotBefore() async throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: "fox-drag-" + UUID().uuidString)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: folder) }
    let fetched = Fetched()
    let drag = FileDrag("Sources/map.png") { await fetched.take() }
    let provider = drag.provider()
    #expect(provider.fileType == "public.png")
    let writer = try #require(provider.delegate as? FileDragWriter)
    #expect(writer.filePromiseProvider(provider, fileNameForType: provider.fileType) == "map.png")
    #expect(await fetched.count == 0)
    let target = folder.appending(path: "map.png")
    let problem = await withCheckedContinuation { done in
      writer.filePromiseProvider(provider, writePromiseTo: target) { done.resume(returning: $0?.localizedDescription) }
    }
    #expect(problem == nil)
    #expect(try Data(contentsOf: target) == Data("picture".utf8))
    #expect(await fetched.count == 1)
  }

  private actor Fetched {
    var count = 0
    func take() -> Data { count += 1; return Data("picture".utf8) }
  }
}

@Suite(.serialized) @MainActor struct MemoryPanelTests {
  private func entries(_ range: Range<Int>, next: Int?) throws -> Decisions {
    let rows = range.map { "{\"title\":\"Decision \($0)\",\"handle\":\"d\($0)\",\"author\":\"Sample\",\"at\":\"2026-12-01T10:00:00Z\"}" }
    return try JSONDecoder().decode(Decisions.self,
      from: Data("{\"entries\":[\(rows.joined(separator: ","))]\(next.map { ",\"nextCursor\":\($0)" } ?? "")}".utf8))
  }

  @Test func theNextPageIsAddedBelowNearTheEnd() async throws {
    let workspace = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
    let reader = Pages(first: try entries(0..<30, next: 30), second: try entries(30..<40, next: nil))
    let panel = Inspector("FoxDB", "chat", reader, workspace)
    panel.frame = NSRect(x: 0, y: 0, width: 420, height: 700)
    panel.run { try await panel.memory("project", "", nil) }
    await panel.loadTask?.value
    panel.layoutSubtreeIfNeeded()
    #expect(panel.doc.subviews.count == 30)
    let title = (panel.doc.subviews.first as? NSButton)?.title ?? ""
    #expect(title.hasPrefix("Decision 0 · Sample · "))
    panel.list.contentView.scroll(to: NSPoint(x: 0, y: 40))
    #expect(panel.moreMemory != nil)
    let end = panel.doc.frame.height - panel.list.contentSize.height
    panel.list.contentView.scroll(to: NSPoint(x: 0, y: end))
    await panel.loadTask?.value
    panel.layoutSubtreeIfNeeded()
    #expect(panel.doc.subviews.count == 40)
    #expect(panel.moreMemory == nil)
    #expect(abs(panel.list.contentView.bounds.minY - end) < 1)
  }
}

private final class Pages: ProjectReader {
  let first, second: Decisions
  init(first: Decisions, second: Decisions) { self.first = first; self.second = second }
  func decisions(_ project: String, query: String, cursor: Int?, reference: String?) async throws -> Decisions {
    cursor == nil ? first : second
  }
  func directory(_ id: String) async -> String? { nil }
  func checkout(_ cwd: String) async throws -> Checkout { throw FoxClientError.invalidFrame }
  func patch(_ cwd: String, path: String) async throws -> String { "" }
  func readiness(_ project: String, _ chat: String) async throws -> Readiness { throw FoxClientError.invalidFrame }
  func modules(_ project: String, _ chat: String) async throws -> ModuleMap { throw FoxClientError.invalidFrame }
  func asset(_ resource: [String: String]) async throws -> Data { Data() }
}
