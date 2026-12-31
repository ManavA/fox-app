import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

@Suite(.serialized) @MainActor struct LandingRoundTests {
  private func merged(_ stage: PageStage, kept: String? = nil) async throws -> (PullRequestView, Chat) {
    let index = try #require(stage.w.shell.chats.firstIndex { $0.parentID == nil && $0.status != .working })
    stage.w.shell.chats[index].branch = "map-legend"
    stage.w.shell.chats[index].worktreePath = "/sample/worktrees/map-legend"
    stage.w.shell.chats[index].sidebarPullRequests = [.init(number: 3000, url: "https://github.com/sample/trail-map/pull/3000", source: nil)]
    stage.w.shell.chats[index].settledAt = nil
    await stage.host.keep(kept)
    stage.w.openPage(.pulls)
    let page = try #require(stage.w.page as? PullRequestsPage)
    try await settle { !page.busy }
    page.open(page.itemID(0))
    let view = try #require(page.details.first?.view as? PullRequestView)
    try await settle { view.state.detail != nil && view.state.activity != nil }
    stage.w.layoutSubtreeIfNeeded()
    return (view, stage.w.shell.chats[index])
  }

  @Test func cleanUpDeletesSettlesAndComesBack() async throws {
    let stage = try await PageStage(); defer { stage.end() }
    var asked = [String]()
    stage.w.sidebarShelfRequest = { action, id, _ in asked.append(action + " " + id) }
    stage.w.sidebarRestoreSettle = nil
    let (view, chat) = try await merged(stage)
    #expect(view.main(try #require(view.state.detail)) != .cleanUp)
    view.state.detail?.state = "merged"
    view.rebuild()
    let detail = try #require(view.state.detail)
    #expect(view.main(detail) == .cleanUp)
    try #require(pageButton(view, "Clean up")).performClick(nil)
    #expect(view.busy)
    try await settle { view.state.cleaned != nil }
    let sent = try #require(await stage.host.calls("git.cleanUp").first)
    #expect(sent["branch"] == .string("map-legend") && sent["mergedHead"] == .string("aaaaaaaa1111")
      && sent["folder"] == .string("/sample/worktrees/map-legend") && sent["chats"] == .array([.string(chat.id)]))
    #expect(asked == ["thread.settle " + chat.id] && pageWords(view).contains("Cleaned up"))
    try #require(pageButton(view, "Undo")).performClick(nil)
    try await settle { view.state.cleaned == nil }
    #expect(await stage.host.calls("git.undoCleanUp").first?["commit"] == .string("aaaaaaaa1111"))
    #expect(asked.last == "thread.unsettle " + chat.id)
  }

  @Test func unsavedWorkKeepsTheChatToo() async throws {
    let stage = try await PageStage(); defer { stage.end() }
    var asked = [String]()
    stage.w.sidebarShelfRequest = { action, _, _ in asked.append(action) }
    let (view, _) = try await merged(stage, kept: "uncommitted")
    view.state.detail?.state = "merged"
    view.cleanUp()
    try await settle { view.state.cleaned != nil }
    #expect(asked.isEmpty && view.state.cleaned?.undo.isEmpty == true)
    #expect(pageWords(view).contains("Kept the folder copy. It has changes that are not committed."))
    #expect(pageButton(view, "Undo") == nil)
  }

  @Test func localFilesKeepTheCopyUntilThePersonSaysSo() async throws {
    let stage = try await PageStage(); defer { stage.end() }
    var asked = [String]()
    stage.w.sidebarShelfRequest = { action, _, _ in asked.append(action) }
    let (view, _) = try await merged(stage, kept: "local")
    view.state.detail?.state = "merged"
    view.cleanUp()
    try await settle { view.state.cleaned != nil }
    #expect(asked.isEmpty && pageButton(view, "Undo") == nil)
    #expect(pageWords(view).contains("Git ignores these and has no copy: .env, data/, tools/local.db"))
    #expect(pageWords(view).contains("Deletes these files for good. Undo does not bring them back."))
    #expect(await stage.host.calls("git.cleanUp").first?["deleteLocalFiles"] == nil)
    await stage.host.keep(nil)
    try #require(pageButton(view, "Delete the folder copy too")).performClick(nil)
    #expect(view.busy && pageButton(view, "Delete the folder copy too")?.isEnabled == false)
    try await settle { !view.busy }
    #expect(await stage.host.calls("git.cleanUp").last?["deleteLocalFiles"] == .string(".envdata/tools/local.db"))
    #expect(asked == ["thread.settle"] && pageWords(view).contains("Cleaned up"))
    #expect(pageButton(view, "Delete the folder copy too") == nil && pageButton(view, "Undo") != nil)
  }

  @Test func fixStandsAtTheRightEdge() async throws {
    let stage = try await PageStage(); defer { stage.end() }
    let (view, _) = try await merged(stage)
    let failed = try JSONDecoder().decode(PullRequestCheck.self, from: Data(#"{"name":"Map tests on every phone","status":"failure","description":"Failed in 3m","url":"https://example.test/2"}"#.utf8))
    view.state.detail?.checks = [failed]
    view.rebuild()
    view.body.layoutSubtreeIfNeeded()
    let row = try #require(pageViews(view).compactMap { $0 as? PullRequestCheckRow }.first)
    row.layoutSubtreeIfNeeded()
    let fix = try #require(pageButton(row, "Fix"))
    fix.superview?.layoutSubtreeIfNeeded()
    #expect(row.bounds.width - fix.convert(fix.bounds, to: row).maxX <= 5)
  }

  @Test func issuesKeepOneMenuAndCommandRReadsAgain() async throws {
    let stage = try await PageStage(); defer { stage.end() }
    stage.w.openPage(.issues)
    let page = try #require(stage.w.page as? IssuesPage)
    try await settle { page.listing != nil }
    #expect(page.tools.count == 1)
    let menu = page.filterMenu(page)
    #expect(menu.items.filter { $0.submenu != nil }.count >= 3 && menu.items.last?.keyEquivalent == "r")
    let before = await stage.host.calls("issues.list").count
    let key = try #require(NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: .command, timestamp: 0,
      windowNumber: page.window?.windowNumber ?? 0, context: nil, characters: "r", charactersIgnoringModifiers: "r", isARepeat: false, keyCode: 15))
    #expect(page.performKeyEquivalent(with: key))
    try await settle { await stage.host.calls("issues.list").count > before }
    #expect(await stage.host.calls("issues.list").last?["refresh"] == .bool(true))
  }

  private func diff() -> (NSWindow, ChangesInlineDiff) {
    let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 700, height: 300), styleMask: .borderless, backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    let view = ChangesInlineDiff(Style(Preferences(), offscreen: true))
    window.contentView = view
    func patch(_ start: Int) -> String {
      let lines = (0..<40).map { $0 == 5 || $0 == 6 || $0 == 30 ? "+new\($0)" : $0 == 4 ? "-old" : " line\($0)" }
      return "--- a/x\n+++ b/x\n@@ -\(start),37 +\(start),39 @@\n" + lines.joined(separator: "\n")
    }
    view.patches = ["a.ts": patch(1), "b.ts": patch(1)]
    view.files = [.init(path: "a.ts", added: 3, removed: 1), .init(path: "b.ts", added: 3, removed: 1), .init(path: "c.ts", added: 1, removed: 0)]
    view.layoutSubtreeIfNeeded()
    return (window, view)
  }

  @Test func theBracketsGoFromChangeToChange() {
    let (_, view) = diff()
    #expect(view.changeStarts.count == 5)
    var seen = [Int]()
    for _ in 0..<5 { #expect(view.moveChange(1)); seen.append(view.changeAt ?? -1) }
    #expect(seen == view.changeStarts && !view.moveChange(1))
    for _ in 0..<4 { #expect(view.moveChange(-1)) }
    #expect(view.changeAt == view.changeStarts.first && !view.moveChange(-1))
  }

  @Test func theFileNameStaysUntilTheNextFile() throws {
    let (_, view) = diff()
    #expect(view.pinnedPath == nil)
    view.scroll.contentView.scroll(to: NSPoint(x: 0, y: 300))
    #expect(view.pinnedPath == "a.ts")
    let next = try #require(view.items.indices.first { if case .header(let file) = view.items[$0] { file.path == "b.ts" } else { false } })
    view.scroll.contentView.scroll(to: NSPoint(x: 0, y: view.itemTop(next) + 60))
    #expect(view.pinnedPath == "b.ts")
    view.scroll.contentView.scroll(to: .zero)
    #expect(view.pinnedPath == nil)
  }

  @Test func thePlaceUnderThePointerHasItsLine() throws {
    let (_, view) = diff()
    func place(_ y: CGFloat) -> (path: String, line: Int?)? { view.place(at: view.convert(NSPoint(x: 200, y: y), to: nil)) }
    #expect(try #require(place(10)) == ("a.ts", 5))
    #expect(try #require(place(32 + 20 * 2 + 5)) == ("a.ts", 3))
    #expect(try #require(place(32 + 20 * 4 + 5)) == ("a.ts", 5))
    #expect(view.firstChange(in: "b.ts") == 5)
  }
}
