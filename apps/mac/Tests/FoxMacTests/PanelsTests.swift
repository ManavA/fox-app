import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

extension LandingServer: ChatExtras {
  private func note(_ words: String) throws {
    extras.append(words)
    if let extraFailure { throw extraFailure }
  }
  func startSideChat(from chat: String, target: String) async throws {
    try note("side \(chat) \(target)")
    await waitAfterSideChatFork?()
  }
  func discardUnusedSideChat(_ chat: String) async throws { try note("discard \(chat)") }
  func linkPullRequest(_ key: PullRequestKey, url: String, chat: String) async throws { try note("link \(key.host)/\(key.repository)#\(key.number) \(url) \(chat)") }
  func unlinkPullRequest(_ key: PullRequestKey, chat: String) async throws { try note("unlink #\(key.number) \(chat)") }
  func watchPullRequest(_ key: PullRequestKey, chat: String, watching: Bool) async throws { try note("watch #\(key.number) \(watching)") }
}

@MainActor final class PanelStage {
  let server: LandingServer
  let window: NSWindow
  let w: Workspace
  var chats: [Chat]
  let project: Project

  init(size: NSSize = NSSize(width: 1280, height: 800), _ preferences: Preferences = Preferences(),
    patches: [String: String] = [:], live: Bool = false, change: (inout Chat) -> Void = { _ in }) {
    NSApplication.shared.setActivationPolicy(.prohibited)
    server = LandingServer(patches)
    var project = Project(id: "trail-map", name: "trail-map", path: "/sample/trail-map")
    project.repositoryKey = "github.com/fox/trail-map"
    self.project = project
    var chat = Chat(id: "map", projectID: "trail-map", title: "Draw the legend", status: .idle, updatedAt: .now)
    chat.resultID = "answer"
    change(&chat)
    chats = [chat]
    w = Workspace(server, preferences, Tabs(), live: live)
    w.connected = true
    window = NSWindow(contentRect: NSRect(origin: .zero, size: size), styleMask: [.titled], backing: .buffered, defer: true)
    window.isReleasedWhenClosed = false
    window.contentView = w
    w.update(.init(projects: [project], chats: chats))
    w.open("map")
    w.layoutSubtreeIfNeeded()
  }
  func update(_ change: (inout [Chat]) throws -> Void) rethrows {
    try change(&chats)
    w.update(.init(projects: [project], chats: chats))
    w.layoutSubtreeIfNeeded()
  }
  func inspector(_ surface: WorkspaceSplitSurface) -> Inspector? { w.panes[.dock(surface, "map")]?.content as? Inspector }
  func entry(_ title: String) -> ChatMenuItem? { w.workspaceSplitMenu().items.first { $0.title == title } as? ChatMenuItem }
  static func request(_ number: Int, _ title: String = "Add a legend", state: String = "open") throws -> SidebarPullRequest {
    try JSONDecoder().decode(SidebarPullRequest.self, from: Data("""
      {"number":\(number),"url":"https://github.com/fox/trail-map/pull/\(number)","source":"manual","host":"github.com",
       "repository":"fox/trail-map","snapshot":{"state":"\(state)","isDraft":false,"title":"\(title)","headBranch":"map-legend"}}
      """.utf8))
  }
}

@MainActor func panelWait(_ words: String, _ done: () -> Bool) async throws {
  for _ in 0..<300 where !done() { try await Task.sleep(for: .milliseconds(10)) }
  #expect(done(), "\(words)")
}

@Suite(.serialized) @MainActor struct PanelsTests {
  @Test func aSideChatOpensBesideAndAskingWithWordsKeepsThemUntilItExists() async throws {
    let stage = PanelStage(), chat = try #require(stage.w.focused)
    chat.editor.setPrompt("/side Which scale?", style: chat.s)
    chat.draft.text = "/side Which scale?"
    stage.server.extraFailure = FoxClientError.disconnected
    #expect(chat.askAside())
    await stage.w.sideChatStarts["map"]?.value
    let first = try #require(stage.server.extras.first)
    #expect(chat.draft.text == "/side Which scale?" && stage.server.sent.isEmpty)
    #expect(stage.w.leaves == [.chat("map")])

    stage.server.extraFailure = nil
    #expect(chat.askAside())
    await stage.w.sideChatStarts["map"]?.value
    #expect(stage.server.extras == [first, first], "A lost answer must not make a second side chat")
    #expect(stage.server.sent.map(\.text) == ["Which scale?"])
    let id = String(try #require(first.split(separator: " ").last))
    #expect(stage.w.leaves == [.chat("map"), .chat(id)])
    try await panelWait("The question stays in the box") { chat.draft.text.isEmpty }
  }

  @Test func ordinaryWordsAreNoSideQuestion() {
    #expect(Conversation.sideQuestion("/side") == "")
    #expect(Conversation.sideQuestion(" /side\nwhy") == "why")
    #expect(Conversation.sideQuestion("/sides are wrong") == nil)
    #expect(Conversation.sideQuestion("the /side") == nil)
  }

  @Test func whatCannotStartASideChatSaysWhy() throws {
    let stage = PanelStage { $0.resultID = nil }
    #expect(stage.w.sideChatRefusal("map") == "Side chats start after the first message.")
    let entry = try #require(stage.entry("Side chat"))
    #expect(!entry.isEnabled && entry.toolTip == "Side chats start after the first message.")
    stage.update { $0[0].resultID = "answer"; $0[0].sideChatParentID = "other" }
    #expect(stage.w.sideChatRefusal("map") == "Side chats cannot start side chats.")
    stage.update { $0[0].sideChatParentID = nil }
    #expect(stage.w.sideChatRefusal("map") == nil && stage.entry("Side chat")?.isEnabled == true)
    #expect(stage.w.sideChatCommand("Actions") != nil)
  }

  @Test func anUnusedSideChatGoesWithItsPaneAndAUsedOneStays() async throws {
    let stage = PanelStage()
    func side(_ id: String) -> Chat {
      Chat(id: id, projectID: "trail-map", title: "Side chat", status: .idle, updatedAt: .now, sideChatParentID: "map")
    }
    var used = side("used"); used.resultID = "answer"
    stage.update { $0 += [side("empty"), side("written"), used] }
    stage.w.chatDraft("written").text = "Half a question"
    for id in ["empty", "written", "used"] {
      stage.w.showPanel(.chat(id), beside: .chat("map"))
      stage.w.closePane(.chat(id))
    }
    try await panelWait("The empty one stays") { !stage.server.extras.isEmpty }
    try await Task.sleep(for: .milliseconds(50))
    #expect(stage.server.extras == ["discard empty"])
  }

  @Test func aClosedSideChatStaysInReachOfItsChat() throws {
    let stage = PanelStage()
    var side = Chat(id: "side", projectID: "trail-map", title: "Which scale?", status: .idle, updatedAt: .now, sideChatParentID: "map")
    side.resultID = "answer"
    stage.update { $0.append(side) }
    func listed() -> Bool { stage.w.sidebar.entries.contains { $0.chat?.id == "side" } }
    #expect(!listed())
    stage.entry("Which scale?")?.invokeChatAction()
    #expect(stage.w.leaves == [.chat("map"), .chat("side")])
    #expect(stage.entry("Which scale?") == nil)
    stage.w.closePane(.chat("side"))
    stage.update { $0[1].unread = true }
    #expect(listed())
  }

  @Test func aLinkedPullRequestOpensBesideFromTheSplitMenu() async throws {
    let stage = PanelStage()
    #expect(stage.entry("Pull request")?.isEnabled == false)
    #expect(stage.entry("Pull request")?.toolTip == "No pull request is linked to this chat.")
    try stage.update { $0[0].sidebarPullRequests = [try PanelStage.request(2, state: "merged"), try PanelStage.request(3), try PanelStage.request(4, state: "closed")] }
    #expect(stage.w.mainPullRequest("map")?.number == 3)
    stage.entry("Pull request")?.invokeChatAction()
    let pane = Pane.dock(.pullRequest, "map")
    #expect(stage.w.leaves == [.chat("map"), pane])
    #expect(stage.w.tabs.outputItems[pane] == "https://github.com/fox/trail-map/pull/3")
    let view = try #require(stage.inspector(.pullRequest)?.customContent as? PullRequestView)
    stage.w.apply(stage.w.p)
    let again = try #require(stage.inspector(.pullRequest)?.customContent as? PullRequestView)
    #expect(again !== view && view.superview == nil)
  }

  @Test func reopeningAPullRequestKeepsItsUnsentComment() throws {
    let stage = PanelStage()
    let request = try PanelStage.request(3)
    stage.update { $0[0].sidebarPullRequests = [request] }
    #expect(stage.w.showPullRequest(chat: "map"))
    let view = try #require(stage.inspector(.pullRequest)?.customContent as? PullRequestView)
    view.editor("comment", "Leave a comment", action: "Comment") { _ in }.text.string = "Half a comment"

    let url = try #require(URL(string: request.url + "/files"))
    #expect(stage.w.showForgeLink(url, chat: "map"))
    let reopened = try #require(stage.inspector(.pullRequest)?.customContent as? PullRequestView)
    #expect(reopened.editor("comment", "Leave a comment", action: "Comment") { _ in }.text.string == "Half a comment")
  }

  @Test func returningToALinkedPullRequestKeepsItsDraft() throws {
    let stage = PanelStage()
    let first = try PanelStage.request(3), second = try PanelStage.request(4)
    stage.update { $0[0].sidebarPullRequests = [first, second] }
    stage.w.showLinkedItems("map")
    let list = try #require(stage.inspector(.linked)?.customContent as? LinkedItemsPanel)
    list.open(first.url)
    let view = try #require(list.opened?.view)
    view.editor("comment", "Leave a comment", action: "Comment") { _ in }.text.string = "Unsent words"
    list.open(second.url)
    list.showList()
    list.open(first.url.replacingOccurrences(of: "/fox/trail-map/", with: "/FOX/Trail-Map/"))
    let reopened = try #require(list.opened?.view)
    #expect(reopened.editor("comment", "Leave a comment", action: "Comment") { _ in }.text.string == "Unsent words")
  }

  @Test func aPullRequestUsesTheOpeningChatsComputer() async throws {
    let stage = PanelStage()
    var other = Project(id: ComputerID.join("other", "lookout"), name: "lookout", path: "/sample/lookout")
    other.repositoryKey = "github.com/fox/lookout"
    stage.w.update(.init(projects: [stage.project, other], chats: stage.chats))
    let url = "https://github.com/fox/lookout/pull/3"
    let view = try #require(stage.w.pullRequestView(url, chat: "map"))
    #expect(view.ref["projectId"] == .string("trail-map"))
    await stage.w.linkPullRequest(url, chat: "map")?.value
    #expect(stage.server.extras.last == "link github.com/fox/lookout#3 https://github.com/fox/lookout/pull/3 map")
  }

  @Test func aRequestThatCannotBeReadKeepsItsTitleInSight() async throws {
    let stage = PanelStage()
    try stage.update { $0[0].sidebarPullRequests = [try PanelStage.request(3)] }
    stage.w.showPullRequest()
    let view = try #require(stage.inspector(.pullRequest)?.customContent as? PullRequestView)
    try await panelWait("No answer") { view.state.problem != nil }
    for _ in 0..<2 { stage.w.layoutSubtreeIfNeeded() }
    #expect(view.head.frame.minY == 0)
  }

  @Test func linkedItemsListLinksByHandWatchesAndUnlinks() async throws {
    let stage = PanelStage()
    stage.entry("Linked items")?.invokeChatAction()
    let list = try #require(stage.inspector(.linked)?.customContent as? LinkedItemsPanel)
    stage.w.layoutSubtreeIfNeeded()
    #expect(list.rows.isEmpty && !list.note.isHidden && !list.link.isHidden)
    await stage.w.linkPullRequest("#12", chat: "map")?.value
    await stage.w.linkPullRequest("https://github.com/fox/trail-map/pull/13/files", chat: "map")?.value
    #expect(stage.server.extras == [
      "link github.com/fox/trail-map#12 https://github.com/fox/trail-map/pull/12 map",
      "link github.com/fox/trail-map#13 https://github.com/fox/trail-map/pull/13 map"])
    #expect(stage.w.linkPullRequest("https://gitlab.com/other/place/-/merge_requests/1", chat: "map") == nil)
    #expect(stage.w.linkPullRequest("legend", chat: "map") == nil)
    #expect(stage.server.extras.count == 2)
    stage.w.workspaceCapabilities = try JSONDecoder().decode(WorkspaceCapabilities.self, from: Data(#"{"threadPullRequestWatch":true}"#.utf8))
    try stage.update {
      $0[0].sidebarPullRequests = [try PanelStage.request(12), try PanelStage.request(13, "Fix the scale", state: "merged")]
      $0[0].sidebarIssues = [SidebarIssue(displayKey: "#7", title: "Measure the river", url: "https://github.com/fox/trail-map/issues/7")]
    }
    #expect(list.rows.map { $0.accessibilityLabel() ?? "" } == [
      "Measure the river, #7", "Add a legend, #12 · map-legend", "Fix the scale, #13 · Merged · map-legend"])
    let menu = try #require(list.rows[1].menu)
    (menu.item(withTitle: "Watch for changes") as? ChatMenuItem)?.invokeChatAction()
    try await panelWait("Watch was not sent") { stage.server.extras.last == "watch #12 true" }
    (menu.items.first { $0.title == "Unlink from chat" } as? ChatMenuItem)?.invokeChatAction()
    try await panelWait("Unlink was not sent") { stage.server.extras.last == "unlink #12 map" }
    list.rows[1].performClick(nil)
    stage.w.layoutSubtreeIfNeeded()
    #expect(list.opened?.url == "https://github.com/fox/trail-map/pull/12" && !list.back.isHidden && list.link.isHidden)
    #expect(stage.w.leaves.count == 2)
    list.back.performClick(nil)
    stage.w.layoutSubtreeIfNeeded()
    #expect(list.opened == nil && !list.link.isHidden)
  }

  @Test func linkedActionsFollowCurrentAccessAndSettledStatus() throws {
    let stage = PanelStage(live: true)
    stage.w.permissions = ["orchestration:read", "orchestration:operate"]
    stage.w.workspaceCapabilities = try JSONDecoder().decode(WorkspaceCapabilities.self, from: Data(#"{"threadPullRequestWatch":true}"#.utf8))
    try stage.update { $0[0].sidebarPullRequests = [try PanelStage.request(12)] }
    stage.w.showLinkedItems("map")
    let list = try #require(stage.inspector(.linked)?.customContent as? LinkedItemsPanel)
    func menu() throws -> NSMenu {
      let menu = try #require(list.rows.first?.menu)
      menu.update()
      return menu
    }
    #expect(try menu().item(withTitle: "Watch for changes")?.isEnabled == true)
    stage.w.permissions = ["orchestration:read"]
    let unlink = try #require(try menu().item(withTitle: "Unlink from chat"))
    #expect(!unlink.isEnabled && unlink.toolTip == "This device may only read here.")
    #expect(!list.link.isEnabled && list.link.toolTip == unlink.toolTip)
    stage.w.permissions.insert("orchestration:operate")
    stage.update { $0[0].settledAt = .now }
    #expect(try menu().item(withTitle: "Unlink from chat")?.isEnabled == true)
    #expect(try menu().item(withTitle: "Watch for changes")?.isEnabled != true)
  }

  @Test(arguments: [false, true]) func splitAndSearchOpenLinkedItemsForTheirOwnChat(search: Bool) throws {
    let stage = PanelStage()
    stage.update { $0.append(Chat(id: "other", projectID: "trail-map", title: "Other chat", status: .idle, updatedAt: .now)) }
    stage.entry("Linked items")?.invokeChatAction()
    stage.w.showPanel(.chat("other"), beside: .chat("map"))
    stage.w.focus(.chat("other"))
    if search {
      let item = try #require(stage.w.paneCommands("Panes").first { $0.title == "Linked items" })
      item.run()
    } else {
      let item = try #require(stage.entry("Linked items"))
      #expect(item.state == .off)
      item.invokeChatAction()
    }
    #expect(stage.w.leaves.contains(.dock(.linked, "map")))
    #expect(stage.w.leaves.contains(.dock(.linked, "other")))
    #expect(stage.w.selected == .dock(.linked, "other"))
  }

  @Test func aSplitMenuKeepsTheChatItOpenedFor() throws {
    let stage = PanelStage()
    stage.update { $0.append(Chat(id: "other", projectID: "trail-map", title: "Other chat", status: .idle, updatedAt: .now)) }
    let item = try #require(stage.entry("Linked items"))
    stage.w.showPanel(.chat("other"), beside: .chat("map"))
    stage.w.focus(.chat("other"))
    item.invokeChatAction()
    #expect(stage.w.selected == .dock(.linked, "map"))
  }

  @Test func theSplitMenuOffersTheHelpers() throws {
    let stage = PanelStage()
    #expect(stage.entry("Helpers")?.isEnabled == false && stage.entry("Helpers")?.toolTip == "No helpers yet")
    stage.update { $0.append(Chat(id: "worker", projectID: "trail-map", title: "Measure", status: .working, updatedAt: .now, parentID: "map")) }
    stage.entry("Helpers")?.invokeChatAction()
    #expect(stage.w.leaves == [.chat("map"), .dock(.helpers, "map")])
  }
}

@MainActor final class FileStage {
  let base = WorkspacePictureServer()
  let view: ProjectFilesView
  let window: NSWindow
  let folder = FileManager.default.temporaryDirectory.appending(path: "fox-files-" + UUID().uuidString)
  init(local: Bool, width: CGFloat = 800, _ files: [String: Data], writer: FileDisk? = nil, beforeDownload: @escaping @Sendable () async throws -> Void = {}) throws {
    NSApplication.shared.setActivationPolicy(.prohibited)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    let server = CopyServer(files, readOnOpen: { path in await writer?.files[path] }) { path in
      try await beforeDownload()
      return await writer?.files[path].map { Data($0.utf8) }
    }
    view = ProjectFilesView(server, chat: "map", style: Style(Preferences()), local: local, writer: writer)
    window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: width, height: 500), styleMask: [.titled], backing: .buffered, defer: true)
    window.isReleasedWhenClosed = false
    window.contentView = view
    view.clipboard = NSPasteboard(name: .init("fox-test-" + UUID().uuidString))
    view.reload()
  }
  func menu(_ paths: [String], inList: Bool = false) -> [String] { view.fileMenu(paths, inList: inList).items.map(\.title) }
  func press(_ title: String, _ paths: [String]) { (view.fileMenu(paths).items.first { $0.title == title } as? ChatMenuItem)?.invokeChatAction() }
  func open(_ path: String) async throws {
    await view.load?.value
    view.reload(path: path)
    await view.load?.value
    await view.preview?.value
    view.layoutSubtreeIfNeeded()
  }
}

/// Files of a chat on another computer.
final class CopyServer: FoxServer, ProjectFilesReader {
  let base = WorkspacePictureServer(), files: [String: Data]
  let download: @Sendable (String) async throws -> Data?
  let readOnOpen: @Sendable (String) async -> String?
  init(_ files: [String: Data], readOnOpen: @escaping @Sendable (String) async -> String? = { _ in nil },
    download: @escaping @Sendable (String) async throws -> Data? = { _ in nil })
  {
    self.files = files
    self.download = download
    self.readOnOpen = readOnOpen
  }
  func connection() -> AsyncStream<ConnectionState> { base.connection() }
  func shell() -> AsyncThrowingStream<ShellState, Error> { base.shell() }
  func chat(_ id: ChatID) -> AsyncThrowingStream<ChatUpdate, Error> { base.chat(id) }
  func send(_ command: FoxCommand) async throws {}
  func providers() async throws -> [Provider] { [] }
  func folders(_ partialPath: String) async throws -> [ServerFolder] { [] }
  func terminals() -> AsyncThrowingStream<[TerminalInfo], Error> { base.terminals() }
  func terminal(_ ref: TerminalRef, size: TerminalSize) -> any TerminalSession { base.terminal(ref, size: size) }
  func directory(_ id: String) async -> String? { "/sample/trail-map" }
  func checkout(_ cwd: String) async throws -> Checkout { try await base.checkout(cwd) }
  func patch(_ cwd: String, path: String) async throws -> String { "" }
  func readiness(_ project: String, _ chat: String) async throws -> Readiness { try await base.readiness(project, chat) }
  func modules(_ project: String, _ chat: String) async throws -> ModuleMap { try await base.modules(project, chat) }
  func decisions(_ project: String, query: String, cursor: Int?, reference: String?) async throws -> Decisions {
    try await base.decisions(project, query: query, cursor: cursor, reference: reference)
  }
  func asset(_ resource: [String: String]) async throws -> Data {
    let path = resource["path"] ?? ""
    guard let data = try await download(path) ?? files[path] else { throw FoxClientError.disconnected }
    return data
  }
  func projectEntries(cwd: String, directory: String?, query: String) async throws -> ProjectFileEntries {
    let names = files.keys.sorted().filter { query.isEmpty || $0.contains(query) }
    return try JSONDecoder().decode(ProjectFileEntries.self, from: JSONSerialization.data(withJSONObject: [
      "entries": names.map { ["path": $0, "kind": "file"] }, "truncated": false]))
  }
  func projectFile(_ path: String, chat: String) async throws -> (text: String, truncated: Bool) {
    (String(data: files[path] ?? Data(), encoding: .utf8) ?? "", false)
  }
  let opened = AsyncStream<String>.makeStream()
  func openProjectFile(cwd: String, path: String, line: Int?, editor: String) async throws {
    let contents = await readOnOpen(path)
    opened.continuation.yield([editor, path, contents].compactMap { $0 }.joined(separator: " "))
  }
}

extension PanelsTests {
  @Test func aFileOfAnotherComputerIsSavedHereAndSeveralNeverOverwrite() async throws {
    let stage = try FileStage(local: false, ["a.txt": Data("one".utf8), "b.txt": Data("two".utf8)])
    await stage.view.load?.value
    let single = stage.folder.appending(path: "mine.txt")
    stage.view.choosePlace = { _ in single }
    await stage.view.saveCopies(["a.txt"]).value
    #expect(try String(contentsOf: single, encoding: .utf8) == "one")
    await stage.view.saveCopies(["b.txt"]).value
    #expect(try String(contentsOf: single, encoding: .utf8) == "two", "A confirmed, unchanged file can be replaced")

    try Data("keep".utf8).write(to: stage.folder.appending(path: "b.txt"))
    stage.view.choosePlace = { _ in stage.folder }
    await stage.view.saveCopies(["a.txt", "b.txt"]).value
    #expect(try String(contentsOf: stage.folder.appending(path: "b.txt"), encoding: .utf8) == "keep")
    #expect(try String(contentsOf: stage.folder.appending(path: "b 2.txt"), encoding: .utf8) == "two")

    stage.view.choosePlace = { _ in single }
    await stage.view.saveCopies(["gone.txt"]).value
    #expect(try String(contentsOf: single, encoding: .utf8) == "two", "A failed copy must leave the old file")
    #expect(stage.menu(["a.txt"]).contains("Save a copy…"))
    #expect(stage.menu(["a.txt", "b.txt"], inList: true) == ["Save 2 copies…"])
    let local = try FileStage(local: true, ["a.txt": Data("local notes".utf8)])
    defer { try? FileManager.default.removeItem(at: local.folder) }
    let localCopy = local.folder.appending(path: "copy.txt")
    local.view.choosePlace = { _ in localCopy }
    #expect(local.menu(["a.txt"]).contains("Save a copy…"))
    #expect(local.menu(["a.txt", "b.txt"], inList: true).contains("Save 2 copies…"))
    await local.view.saveCopies(["a.txt"]).value
    #expect(try String(contentsOf: localCopy, encoding: .utf8) == "local notes")
  }

  @Test(arguments: [false, true]) func savingACopyKeepsAFileChangedDuringDownload(existing: Bool) async throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: false)
    defer { try? FileManager.default.removeItem(at: folder) }
    let destination = folder.appending(path: "copy.txt")
    if existing { try Data("confirmed".utf8).write(to: destination) }
    let stage = try FileStage(local: false, ["a.txt": Data("download".utf8)]) {
      try Data("new local work".utf8).write(to: destination)
    }
    await stage.view.load?.value
    stage.view.choosePlace = { _ in destination }
    await stage.view.saveCopies(["a.txt"]).value
    #expect(try String(contentsOf: destination, encoding: .utf8) == "new local work")
  }

  @Test(arguments: [false, true]) func savingACopyStopsWhenAnEditCannotBeSaved(conflict: Bool) async throws {
    let disk = FileDisk(["a.txt": "old"])
    let stage = try FileStage(local: false, ["a.txt": Data("old".utf8)], writer: disk)
    try await stage.open("a.txt")
    let edit = try #require(stage.view.edit)
    edit.type("unsaved words")
    if conflict { disk.files["a.txt"] = "other edit" } else { disk.broken = true }
    let destination = stage.folder.appending(path: "copy.txt")
    stage.view.choosePlace = { _ in destination }
    await stage.view.saveCopies(["a.txt"]).value
    #expect(!FileManager.default.fileExists(atPath: destination.path))
    #expect(edit.text == "unsaved words")
    disk.broken = false
    if conflict { edit.keepMine() } else { edit.save() }
    await edit.work?.value
  }

  @Test func savingACopyWaitsForTheEditTypedDuringTheFirstWrite() async throws {
    let disk = FileDisk(["a.txt": "old"])
    let stage = try FileStage(local: false, ["a.txt": Data("old".utf8)], writer: disk)
    try await stage.open("a.txt")
    let edit = try #require(stage.view.edit)
    edit.delay = .seconds(60)
    disk.holds = true
    edit.type("first")
    edit.save()
    try await panelWait("The first write did not start") { disk.hold != nil }
    let first = try #require(disk.hold)
    disk.hold = nil
    edit.type("latest")
    let destination = stage.folder.appending(path: "copy.txt")
    stage.view.choosePlace = { _ in destination }
    let export = stage.view.saveCopies(["a.txt"])
    first.resume()
    try await panelWait("The next write did not start") { disk.hold != nil }
    #expect(!FileManager.default.fileExists(atPath: destination.path))
    disk.holds = false
    disk.hold?.resume()
    await export.value
    #expect(try String(contentsOf: destination, encoding: .utf8) == "latest")
  }

  @Test func aFileCopiesItsPathAndContentsAndWraps() async throws {
    let stage = try FileStage(local: false, ["src/a.txt": Data(String(repeating: "long ", count: 400).utf8)])
    try await stage.open("src/a.txt")
    stage.press("Copy path", ["src/a.txt"])
    #expect(stage.view.clipboard.string(forType: .string) == "/sample/trail-map/src/a.txt")
    stage.press("Copy contents", ["src/a.txt"])
    try await panelWait("No contents") { stage.view.clipboard.string(forType: .string)?.hasPrefix("long long") == true }
    let before = stage.view.wraps
    stage.press("Wrap lines", ["src/a.txt"])
    #expect(stage.view.wraps == !before && stage.view.source.textContainer?.widthTracksTextView == !before)
    stage.press("Wrap lines", ["src/a.txt"])
    #expect(stage.view.source.textContainer?.widthTracksTextView == before)
  }

  @Test(.timeLimit(.minutes(1))) func aFileOpensInAnotherEditor() async throws {
    let disk = FileDisk(["a.txt": "old"])
    let stage = try FileStage(local: false, ["a.txt": Data()], writer: disk)
    try await stage.open("a.txt")
    let edit = try #require(stage.view.edit)
    edit.delay = .seconds(60)
    disk.holds = true
    edit.type("first")
    edit.save()
    try await panelWait("The first write did not start") { disk.hold != nil }
    let first = try #require(disk.hold)
    disk.hold = nil
    edit.type("latest")
    stage.view.editors = { [EditorChoice(id: "vscode"), EditorChoice(id: "goland")] }
    let choices = try #require(stage.view.fileMenu(["a.txt"]).items.first { $0.title == "Open on Server in" }?.submenu)
    #expect(choices.items.map(\.title) == ["VS Code", "GoLand"])
    (choices.items[1] as? ChatMenuItem)?.invokeChatAction()
    first.resume()
    try await panelWait("The next write did not start") { disk.hold != nil }
    disk.holds = false
    disk.hold?.resume()
    var opened = (stage.view.remote as? CopyServer)?.opened.stream.makeAsyncIterator()
    #expect(await opened?.next() == "goland a.txt latest")
  }

  @Test func aKeyboardFileMenuUsesTheSelectedRows() async throws {
    let stage = try FileStage(local: false, width: 460, ["a.txt": Data(), "b.txt": Data(), "c.txt": Data()])
    try await stage.open("c.txt")
    stage.view.tree.selectRowIndexes(IndexSet([0, 1]), byExtendingSelection: false)
    #expect(stage.view.listMenu().items.map(\.title) == ["Save 2 copies…"])
    stage.view.cancelOperation(nil)
    #expect(stage.view.toolbarFileMenu().item(withTitle: "Save 2 copies…") != nil)
  }

  @Test func addingAFileUsesTheDetachedChatsComposer() throws {
    final class HiddenWindow: NSWindow {
      override func makeKeyAndOrderFront(_ sender: Any?) {}
    }
    let stage = PanelStage()
    let defaults = try #require(UserDefaults(suiteName: UUID().uuidString))
    let root = Application(server: stage.server, live: true, window: HiddenWindow(), defaults: defaults)
    let other = Application(server: stage.server, live: true, window: HiddenWindow(), defaults: defaults)
    defer { other.main.close(); root.main.close() }
    root.children = [other]
    other.parent = root
    for app in [root, other] {
      app.workspace.changed = nil
      app.workspace.connected = true
      app.workspace.permissions = ["orchestration:operate", "orchestration:read"]
      app.workspace.update(.init(projects: [stage.project], chats: stage.chats))
    }
    if let tab = root.workspace.tabs.containing(.chat("map")) { root.workspace.tabs.close(tab) }
    root.workspace.displayTab()
    #expect(!root.workspace.leaves.contains(.chat("map")))
    other.workspace.open("map")
    let editor = try #require(other.workspace.focused?.editor)
    root.workspace.addFileToChat("src/a.txt", chat: "map")
    #expect(editor.promptText.contains(Conversation.fileReference("src/a.txt")))
    #expect(!root.workspace.leaves.contains(.chat("map")))
  }

  @Test func aReaderCanSaveACopyButCannotOpenInAnEditor() throws {
    let stage = PanelStage(live: true)
    stage.w.permissions = ["orchestration:read", "filesystem:read"]
    stage.w.inspectFiles(chat: "map")
    let files = try #require(stage.inspector(.files)?.files)
    files.editors = { [EditorChoice(id: "vscode")] }
    let menu = files.fileMenu(["a.txt"])
    let open = try #require(menu.items.first { $0.title.contains("VS Code") })
    #expect(!open.isEnabled && open.toolTip == "This device may only read here.")
    #expect(menu.item(withTitle: "Save a copy…")?.isEnabled == true)
  }

  @Test func aFilePanelRemembersTheExplicitTreeChoiceWhenReopened() throws {
    let stage = PanelStage()
    defer { stage.window.close() }
    stage.w.inspectFiles(chat: "map")
    let files = try #require(stage.inspector(.files)?.files)
    files.frame.size = NSSize(width: 800, height: 500)
    files.reload(path: "a.txt")
    let hide = try #require(files.fileMenu(["a.txt"]).item(withTitle: "Hide file list") as? ChatMenuItem)
    hide.invokeChatAction()
    #expect(files.folded)
    let reopened = PanelStage(stage.w.p)
    defer { reopened.window.close() }
    reopened.w.inspectFiles(chat: "map")
    let reopenedFiles = try #require(reopened.inspector(.files)?.files)
    #expect(reopenedFiles.folded)
  }

  @Test func theFileListHidesInAWidePaneAndComesBack() async throws {
    let stage = try FileStage(local: false, ["a.txt": Data("one".utf8)])
    try await stage.open("a.txt")
    let list = try #require(stage.view.tree.enclosingScrollView)
    #expect(!list.isHidden)
    stage.press("Hide file list", ["a.txt"])
    stage.view.layoutSubtreeIfNeeded()
    #expect(list.isHidden)
    stage.press("Show file list", ["a.txt"])
    stage.view.layoutSubtreeIfNeeded()
    #expect(!list.isHidden && !(stage.view.source.enclosingScrollView?.isHidden ?? true))
  }

  @Test func typingInSearchFilesAsksTheServer() async throws {
    let stage = try FileStage(local: false, ["map.txt": Data(), "legend.txt": Data()])
    await stage.view.load?.value
    #expect(stage.view.tree.numberOfRows == 2)
    let field = try #require(stage.view.subviews.compactMap { $0 as? NSSearchField }.first)
    field.stringValue = "leg"
    NotificationCenter.default.post(name: NSControl.textDidChangeNotification, object: field)
    await stage.view.load?.value
    #expect(stage.view.tree.numberOfRows == 1 && stage.view.path(atRow: 0) == "legend.txt")
  }

  @Test func turnsShowTheirTimeAndCommitsTheirAgeAndHash() async throws {
    let stage = PanelStage(patches: ["a.swift": "+one"])
    stage.server.turns = try JSONDecoder().decode([ReviewCheckpoint].self, from: Data(
      #"[{"id":"c","appRunOrdinal":2,"status":"ready","runId":"r","capturedAt":"2026-01-05T10:20:00.000Z"}]"#.utf8))
    let hour = ISO8601DateFormatter().string(from: .now.addingTimeInterval(-7300))
    stage.server.commits = .init(commits: [.init(sha: "abcdef1234567890", subject: "Name the legend", committedAt: hour)], truncated: true)
    stage.w.inspectChanges()
    let panel = try #require(stage.inspector(.changes))
    try await panelWait("No checkout") { panel.checkoutStatus != nil }
    panel.scopeButton.run?()
    let lists = panel.scopeLists
    #expect(stage.w.shownMenu?.item(withTitle: "Commits") == nil, "Do not enter menu tracking with a loading submenu")
    await panel.scopeTask?.value
    #expect(stage.w.shownMenu?.item(withTitle: "Commits")?.submenu?.items.first?.title == "Name the legend")
    #expect(lists.turns?.items.first?.detailWords?.contains("5") == true)
    #expect(lists.commits?.items.first?.detailWords == "2h ago · abcdef1")
    #expect(lists.commits?.items.last?.title == "Showing the latest 1 commits")
    #expect(panel.commitPage("abcdef1234567890")?.absoluteString == "https://github.com/fox/trail-map/commit/abcdef1234567890")
  }

  @Test func commitAndSideChatAgesUseTheChosenLanguage() async throws {
    let previous = NativeStrings.choice
    NativeStrings.choice = "ja"
    defer { NativeStrings.choice = previous }
    let stage = PanelStage(patches: ["a.swift": "+one"])
    let date = Date.now.addingTimeInterval(-7300)
    let side = Chat(id: "side", projectID: "trail-map", title: "Which scale?", status: .idle,
      updatedAt: date, sideChatParentID: "map")
    stage.update { $0.append(side) }
    #expect(stage.entry(side.title)?.detailWords?.contains("時間") == true)
    stage.server.commits = .init(commits: [.init(sha: "abcdef1234567890", subject: "Name the legend",
      committedAt: ISO8601DateFormatter().string(from: date))], truncated: false)
    stage.w.inspectChanges()
    let panel = try #require(stage.inspector(.changes))
    try await panelWait("No checkout") { panel.checkoutStatus != nil }
    panel.scopeButton.run?()
    await panel.scopeTask?.value
    #expect(panel.scopeLists.commits?.items.first?.detailWords?.contains("時間") == true)
  }

  @Test func commitLinksUseTheSelectedRepository() async throws {
    let stage = PanelStage()
    var nested = Project(id: "nested", name: "Nested", path: "/sample/trail-map/nested")
    nested.repositoryKey = "github.com/fox/nested"
    stage.w.update(.init(projects: [stage.project, nested], chats: stage.chats))
    stage.w.inspectChanges()
    let panel = try #require(stage.inspector(.changes))
    try await panelWait("No checkout") { panel.checkoutStatus != nil }
    panel.reviewRepository = nested.path
    #expect(panel.commitPage("abcdef1234567890")?.absoluteString == "https://github.com/fox/nested/commit/abcdef1234567890")
    panel.reviewRepository = "/sample/trail-map/unknown"
    #expect(panel.commitPage("abcdef1234567890") == nil)
  }

  @Test func terminalsListTheirStateAndThoseThatNeedYouFirst() throws {
    let stage = PanelStage()
    func info(_ id: String, _ rest: String) throws -> TerminalInfo {
      try JSONDecoder().decode(TerminalInfo.self, from: Data(
        #"{"threadId":"map","terminalId":"\#(id)","cwd":"/sample","label":"Shell \#(id)","status":"running"\#(rest)}"#.utf8))
    }
    stage.w.terminals = [try info("quiet", ""), try info("busy", #","hasRunningSubprocess":true"#),
      try info("asks", #","programStatus":{"state":"blocked"}"#)]
    let rows = stage.w.terminalListCommands
    #expect(rows.map(\.title) == ["Shell asks", "Shell busy", "Shell quiet"])
    #expect(rows.map(\.subtitle) == ["Needs you · Draw the legend · This computer", "Working · Draw the legend · This computer", "Idle · Draw the legend · This computer"])
    #expect(rows[0].searchTerms.contains("blocked"))
  }
}
