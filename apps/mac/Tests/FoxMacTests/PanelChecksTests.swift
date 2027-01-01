import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac
@testable import FoxTerm

/// What the panes and tabs did already, each with a test that fails when it goes away.
@Suite(.serialized) @MainActor struct PanelChecksTests {
  private func tabs(_ count: Int = 3) throws -> (PanelStage, [String]) {
    let stage = PanelStage()
    stage.update { $0 += (1..<count).map { Chat(id: "chat-\($0)", projectID: "trail-map", title: "Chat \($0)", status: .idle, updatedAt: .now) } }
    for n in 1..<count { stage.w.open("chat-\(n)") }
    stage.w.layoutSubtreeIfNeeded()
    return (stage, stage.w.tabs.ids)
  }
  private func run(_ menu: NSMenu, _ title: String) throws {
    let item = try #require(menu.items.first { $0.title == title } as? ChatMenuItem, "\(title)")
    #expect(item.isEnabled, "\(title)")
    item.invokeChatAction()
  }

  @Test func aTabShowsUnreadWorkingAndMuted() throws {
    let (stage, ids) = try tabs()
    func cell() throws -> WorkspaceTab { let found = stage.w.tabCells[ids[1]]; return try #require(found) }
    #expect(try cell().mark.isHidden && cell().muteMark.isHidden)
    stage.update { $0[1].status = .working; $0[1].activeRunID = "run" }
    #expect(try !cell().mark.isHidden && cell().mark.subviews.contains { $0 is WorkingSign })
    #expect(try cell().button.accessibilityLabel()?.contains("Working") == true)
    stage.update { $0[1].status = .done; $0[1].activeRunID = nil; $0[1].unread = true }
    #expect(try !cell().mark.isHidden && cell().mark.image != nil && cell().mark.contentTintColor == stage.w.s.green)
    #expect(try cell().button.accessibilityLabel()?.contains("Unread") == true)
    stage.w.perform(.mute, on: ids[1])
    #expect(try !cell().muteMark.isHidden && cell().button.accessibilityLabel()?.contains("Muted") == true)
  }

  @Test func tabsCloseToTheRightMoveRightAndOpenByNumber() throws {
    let (stage, ids) = try tabs(4)
    stage.w.selectTabNumber(2)
    #expect(stage.w.tabs.active == ids[1])
    stage.w.selectTabNumber(9)
    #expect(stage.w.tabs.active == ids[3])
    stage.w.perform(.moveRight, on: ids[0])
    #expect(stage.w.tabs.ids == [ids[1], ids[0], ids[2], ids[3]])
    try run(stage.w.tabMenu(ids[0]), "Close to the right")
    #expect(stage.w.tabs.ids == [ids[1], ids[0]])
    #expect(stage.w.tabMenu(ids[0]).items.first { $0.title == "Close to the right" }?.isEnabled == false)
  }

  @Test func otherPanesCloseTogether() throws {
    let stage = PanelStage()
    stage.w.showLinkedItems()
    stage.w.showPanel(.terminal("map", "term-1"), down: true, beside: .dock(.linked, "map"))
    stage.w.focus(.chat("map"))
    stage.w.closeOtherPanes()
    #expect(!stage.w.leaves.contains(.dock(.linked, "map")))
  }

  @Test func anotherDeviceThatSetsTheSizeIsSaidWithAWayOut() throws {
    let stage = PanelStage(), pane = Pane.terminal("map", "term-1")
    stage.w.showPanel(pane)
    stage.w.layoutSubtreeIfNeeded()
    let host = try #require(stage.w.panes[pane]), view = try #require(host.content as? TerminalView), note = try #require(host.sizeNote)
    #expect(note.isHidden)
    stage.w.focus(.chat("map"))
    view.onGridConflict?(true)
    host.layoutSubtreeIfNeeded()
    #expect(!note.isHidden && note.words.stringValue == "Another device sets the size.")
    view.onSizeRefused?()
    #expect(note.words.stringValue == "The size did not change. Try again.")
    view.onGridConflict?(false)
    host.layoutSubtreeIfNeeded()
    #expect(note.isHidden && !note.failed)
  }

  @Test func aFinishedShellSaysSoAndClosesItsPane() throws {
    let stage = PanelStage(), pane = Pane.terminal("map", "term-1")
    stage.w.showPanel(pane)
    stage.w.layoutSubtreeIfNeeded()
    let host = try #require(stage.w.panes[pane]), view = try #require(host.content as? TerminalView)
    view.onExit?(3)
    #expect(host.label.stringValue == "Process exited (3)")
    #expect(!stage.w.leaves.contains(pane))
    stage.w.showPanel(.terminal("map", "term-2"))
    let next = try #require(stage.w.panes[.terminal("map", "term-2")])
    (next.content as? TerminalView)?.onExit?(0)
    #expect(next.label.stringValue == "Terminal closed")
  }

  #if !FOX_STORE
    @Test func aSavedLayoutCanBeForgotten() {
      let stage = PanelStage()
      stage.w.saveTerminalLayout("Two", layout: .pane(.chat("map")))
      #expect(stage.w.p.terminalLayouts?["Two"] != nil)
      stage.w.saveTerminalLayout("Two", layout: nil)
      #expect(stage.w.p.terminalLayouts?["Two"] == nil)
    }
  #endif

  private func changes(_ patches: [String: String]) async throws -> (PanelStage, Inspector) {
    let stage = PanelStage(patches: patches)
    stage.w.inspectChanges()
    let panel = try #require(stage.inspector(.changes))
    try await panelWait("No checkout") { panel.checkoutStatus != nil }
    return (stage, panel)
  }
  private static func patch(_ path: String) -> String {
    "diff --git a/\(path) b/\(path)\n--- a/\(path)\n+++ b/\(path)\n@@ -1 +1 @@\n-old\n+" + String(repeating: "new words ", count: 60) + "\n"
  }

  @Test func theLatestTurnOpensWithoutANumber() async throws {
    let (stage, panel) = try await changes([:])
    stage.server.turns = try JSONDecoder().decode([ReviewCheckpoint].self, from: Data(
      #"[{"appRunOrdinal":4,"status":"ready","runId":"d"},{"appRunOrdinal":3,"status":"ready","runId":"c"}]"#.utf8))
    for turn in [3, 4] {
      stage.server.turnPatches[turn] = try JSONDecoder().decode(ReviewTurnPatch.self, from: JSONSerialization.data(withJSONObject: [
        "diff": Self.patch("turn-\(turn).swift"), "repositories": []] as [String: Any]))
    }
    panel.selectedTurn = nil
    panel.setScope(.turn)
    await panel.previewTask?.value
    #expect(panel.scopeTitle == "Latest turn" && panel.inlineDiff.files.map(\.path) == ["turn-4.swift"])
  }

  @Test func testsHideTheTreeShowsAndLinesWrap() async throws {
    let (stage, panel) = try await changes(["Sources/map.swift": Self.patch("Sources/map.swift"), "Tests/MapTests.swift": Self.patch("Tests/MapTests.swift")])
    panel.setScope(.uncommitted)
    try await panelWait("No files") { panel.inlineDiff.files.count == 2 }
    try run(panel.diffOptions(), "Hide test files")
    stage.w.layoutSubtreeIfNeeded()
    #expect(panel.inlineDiff.visibleFiles.map(\.path) == ["Sources/map.swift"])
    try run(panel.diffOptions(), "Hide test files")
    try run(panel.diffOptions(), "Show file tree")
    stage.w.layoutSubtreeIfNeeded()
    let tree = pageViews(panel.inlineDiff).compactMap { ($0 as? ActionButton)?.accessibilityLabel() }
    #expect(tree.contains("Sources/map.swift") && tree.contains("Tests/MapTests.swift"))
    let before = panel.inlineDiff.options.wrap ?? stage.w.s.wordWrap
    try run(panel.diffOptions(), "Wrap lines")
    stage.w.layoutSubtreeIfNeeded()
    #expect(panel.inlineDiff.options.wrap == !before)
  }

  @Test func theBaseComesFromThePicker() throws {
    var chosen: [String?] = []
    let picker = ChangesRefPicker(Style(Preferences()), selected: "main") { chosen.append($0) }
    func ref(_ name: String) throws -> ReviewRef {
      try JSONDecoder().decode(ReviewRef.self, from: Data(#"{"name":"\#(name)","isRemote":false,"current":false,"isDefault":false,"worktreePath":null}"#.utf8))
    }
    picker.refs = ChangesRefPicker.choices(local: [try ref("main"), try ref("release"), try ref("here")], remote: [], current: "here")
    picker.layoutSubtreeIfNeeded()
    func names() -> [String] { pageViews(picker).compactMap { ($0 as? ActionButton)?.title } }
    #expect(names() == ["Automatic", "main", "release"])
    var asked = [String]()
    picker.onSearch = { asked.append($0) }
    picker.search.stringValue = "rel"
    picker.controlTextDidChange(Notification(name: NSControl.textDidChangeNotification))
    #expect(names() == ["release"] && asked == ["rel"])
    pageViews(picker).compactMap { $0 as? ActionButton }.first { $0.title == "release" }?.run?()
    #expect(chosen == ["release"])
  }

  @Test func aRepositoryCanBeChosenForOpenChanges() async throws {
    let (_, panel) = try await changes([:])
    panel.setScope(.uncommitted)
    panel.gitRepositories = [(path: "/sample/notes", cwd: "/sample/notes", name: "notes")]
    let menu = NSMenu()
    panel.addRepositories(to: menu)
    let list = try #require(menu.items.first?.submenu)
    #expect(list.items.map(\.title) == ["Thread folder", "notes"] && list.items[0].state == .on)
    try run(list, "notes")
    #expect(panel.reviewRepository == "/sample/notes" && panel.changesScope == .uncommitted)
  }

  @Test func issueFiltersComeBackAfterAReopen() async throws {
    let stage = try await PageStage(); defer { stage.end() }
    stage.w.openPage(.issues)
    let page = try #require(stage.w.page as? IssuesPage)
    page.change { $0.status = "closed"; $0.who = "assigned"; $0.q = "river" }
    let saved = try JSONDecoder().decode(Preferences.self, from: JSONEncoder().encode(stage.w.root.p))
    let next = try await PageStage(); defer { next.end() }
    next.w.p = saved
    next.w.pages[.issues] = IssuesPage(next.w.s, workspace: next.w, sources: { [] }, cache: next.cache)
    next.w.openPage(.issues)
    let again = try #require(next.w.page as? IssuesPage)
    #expect(again.view.status == "closed" && again.view.who == "assigned" && again.field.stringValue == "river")
  }

  @Test func aSecretProviderIsSentToTheComputer() async throws {
    let fixture = try SettingsPagesFixture(settings: ["secretProviders": .object(["one": .object([
      "kind": .string("one_password"), "label": .string("Team"), "config": .object(["account": .string("team")])])])])
    await fixture.open(.secrets)
    #expect(fixture.texts.contains("Team") && fixture.texts.contains("1Password"))
    let window = SheetWindow(fixture.settings)
    func press(_ title: String) throws {
      try #require(fixture.views(ActionButton.self).first { $0.title == title }, "\(title)").performClick(nil)
    }
    func sent(_ count: Int) async throws -> JSONValue? {
      for _ in 0..<300 {
        if await fixture.host.requests("server.updateSettings").count >= count { break }
        try await Task.sleep(for: .milliseconds(10))
      }
      let all = await fixture.host.requests("server.updateSettings")
      #expect(all.count == count)
      return all.last?["patch"]?["secretProviders"]
    }
    try press("Add provider")
    let form = try #require(window.attachedSheet?.contentView)
    for (name, words) in [("Name", "Home"), ("1Password account", "family")] {
      try #require(pageViews(form).compactMap { $0 as? NSTextField }
        .first { $0.isEditable && $0.accessibilityLabel() == name }).stringValue = words
    }
    try window.press("Save")
    let added = try #require(try await sent(1)?.fields.values.first)
    #expect(added["label"] == .string("Home") && added["kind"] == .string("one_password") && added["config"]?["account"] == .string("family"))
    for _ in 0..<50 { await Task.yield() }
    try await Task.sleep(for: .milliseconds(100))
    try #require(fixture.views(ActionButton.self).first { $0.title == "Remove" && $0.isEnabled }).performClick(nil)
    try window.press("Remove provider")
    #expect(try await sent(2)?.fields.values.first == .null)
  }
}
