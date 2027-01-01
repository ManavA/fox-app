import AppKit
import FoxTerm
import Testing

@testable import FoxKit
@testable import FoxMac

@MainActor
private func terminalDockFixture(server: any FoxServer = FixtureServer(sample: true)) throws -> (Workspace, Pane, Pane, Pane) {
  let workspace = Workspace(server, Preferences(), Tabs(), live: false)
  workspace.setFrameSize(NSSize(width: 1440, height: 900))
  let project = Project(id: "trail-map", name: "trail-map", path: "/sample/trail-map")
  let chat = Chat(id: "distance", projectID: project.id, title: "Fix the distance function",
    status: .idle, updatedAt: .now)
  workspace.update(.init(projects: [project], chats: [chat]))
  workspace.open(chat.id)
  let first = Pane.terminal(chat.id, "term-1")
  let second = Pane.terminal(chat.id, "term-2")
  let third = Pane.terminal(chat.id, "term-3")
  workspace.showPanel(first)
  workspace.layout()
  return (workspace, first, second, third)
}

@Test @MainActor func terminalDockUsesSingleAndGroupedChrome() throws {
  let (workspace, first, second, third) = try terminalDockFixture()
  let dock = try #require(workspace.terminalDocks[first])
  let one = try #require(workspace.panes[first])
  one.layout()
  #expect(abs(dock.frame.width - 480) <= PaneView.gap)
  #expect(!one.header.isHidden && dock.frame.height == 0)
  let viewport = try #require(one.content as? TerminalView)
  let grid = viewport.terminalSize
  one.search(true)
  #expect(viewport.terminalSize == grid)
  one.search(false)
  #expect(workspace.paneMenu(first).items.filter { !$0.isSeparatorItem }.map(\.title) ==
    ["Split right", "Split down", "Zoom pane", "Move to own tab", "Change places", "Rename", "New terminal",
     "Hide terminal", "Chat details", "Close pane"])
  workspace.showPanel(second, down: true, beside: first)
  workspace.showPanel(third, down: true, beside: second)
  workspace.layout()
  for terminal in [first, second, third] {
    let pane = try #require(workspace.panes[terminal])
    pane.layout()
    #expect(!pane.header.isHidden)
    #expect(pane.header.frame.height == 28)
    #expect((pane.content as? TerminalView)?.cursorIsActive == (terminal == third))
  }
  let menu = dock.sessionMenu()
  #expect(menu.items.filter { !$0.isSeparatorItem }.count == 3)
  #expect(menu.items.last?.state == .on)
  #expect(workspace.paneMenu(first).item(withTitle: "Terminals")?.submenu?.items.count == menu.items.count)
  workspace.connected = false
  workspace.layout()
  for title in ["Split right", "Split down", "Rename", "New terminal", "Close pane"] {
    #expect(workspace.paneMenu(first).item(withTitle: title)?.isEnabled == false)
  }
}

@Test @MainActor func terminalListOffersPinOnlyWithRoom() throws {
  let (workspace, first, second, _) = try terminalDockFixture()
  workspace.showPanel(second, down: true, beside: first)
  let dock = try #require(workspace.terminalDocks[first])
  let frame = NSRect(x: 0, y: 0, width: 719, height: 700)
  _ = dock.place(in: frame, terminals: [first, second])
  #expect(dock.sessionMenu().item(withTitle: "Pin the terminal list") == nil)
  _ = dock.place(in: frame.insetBy(dx: -0.5, dy: 0), terminals: [first, second])
  #expect(dock.sessionMenu().item(withTitle: "Pin the terminal list") != nil)
}

@Test @MainActor func closingTheActiveTerminalGroupRestoresTheOtherGroup() throws {
  let (workspace, first, second, third) = try terminalDockFixture()
  let tab = try #require(workspace.tabs.active)
  let other = Layout.split(UUID(), true, 0.5, .pane(second), .pane(third))
  workspace.tabs.inactiveTerminalGroups = [other]
  workspace.requestPaneClose(first)
  #expect(workspace.tabs.active == tab)
  #expect(workspace.leaves.contains(second) && workspace.leaves.contains(third))
  #expect(!workspace.leaves.contains(first))
  #expect(workspace.tabs.inactiveTerminalGroups.isEmpty)
  #expect(workspace.selected == second)
}

@Test @MainActor func shellStartupFailureOffersRetryInPlace() async throws {
  let (workspace, first, _, _) = try terminalDockFixture()
  let terminal = try #require(workspace.panes[first]?.content as? TerminalView)
  terminal.onError?(FoxClientError.rejected("Terminal startup"))
  let failure = try #require(workspace.tabs.terminalLaunchFailures[first])
  #expect(failure.directory == "/sample/trail-map")
  let panel = try #require(workspace.panes[first]?.content as? TerminalLaunchPanel)
  #expect(panel.subviews.compactMap { $0 as? ActionButton }.filter { !$0.isHidden }.map(\.title) == ["Try again"])
  await workspace.retryTerminalLaunch(first)?.value
  #expect(workspace.tabs.terminalLaunchFailures[first] == nil)
  #expect(workspace.panes[first]?.content is TerminalView)
  #expect(workspace.selected == first)
}

@Test @MainActor func terminalOffersToRunOrDismissInterruptedCommand() throws {
  let (workspace, first, _, _) = try terminalDockFixture()
  let host = try #require(workspace.panes[first])
  workspace.terminals = try JSONDecoder().decode([TerminalInfo].self, from: Data("""
    [{"threadId":"distance","terminalId":"term-1","cwd":"/sample/trail-map","label":"Terminal 1",
      "status":"running","interruptedCommand":"git status --short"}]
    """.utf8))
  workspace.layout()
  host.layout()
  let offer = try #require(host.subviews.first { $0.subviews.contains { ($0 as? ActionButton)?.title == "Run again" } })
  #expect(!offer.isHidden)
  #expect(offer.subviews.compactMap { ($0 as? NSTextField)?.stringValue } == ["git status --short was running"])
  #expect(offer.subviews.compactMap { ($0 as? ActionButton)?.title } == ["Run again", "Dismiss"])
  workspace.connected = false
  workspace.layout()
  host.layout()
  #expect(offer.isHidden)
}

@Test @MainActor func terminalSurfaceTabsSwitchGroupsAndRetainFiles() throws {
  let workspace = Workspace(WorkspacePictureServer(), Preferences(), Tabs(), live: false)
  workspace.setFrameSize(NSSize(width: 1440, height: 900))
  let project = Project(id: "trail-map", name: "trail-map", path: "/sample/trail-map")
  let chat = Chat(id: "distance", projectID: project.id, title: "Fix the distance function",
    status: .idle, updatedAt: .now)
  workspace.update(.init(projects: [project], chats: [chat]))
  workspace.open(chat.id)
  let first = Pane.terminal(chat.id, "term-1")
  let second = Pane.terminal(chat.id, "term-2")
  workspace.terminals = [
    .init(threadId: chat.id, terminalId: "term-1", cwd: project.path, label: "Terminal 1", status: "running"),
    .init(threadId: chat.id, terminalId: "term-2", cwd: project.path, label: "Terminal 2", status: "running"),
  ]
  workspace.tabs.inactiveTerminalGroups = [.pane(first)]
  workspace.showPanel(second)
  workspace.layout()
  func button(_ name: String) throws -> ActionButton {
    let dock = try #require(workspace.terminalDocks.values.first)
    func find(in view: NSView) -> ActionButton? {
      if let button = view as? ActionButton, button.title == name { return button }
      return view.subviews.lazy.compactMap { find(in: $0) }.first
    }
    return try #require(find(in: dock))
  }
  try button("Files").run?()
  workspace.layout()
  #expect(workspace.selected == .dock(.files, chat.id))
  let restored = try JSONDecoder().decode(Tabs.self, from: JSONEncoder().encode(workspace.tabs))
  let tab = try #require(restored.active)
  #expect(restored.hiddenTerminalLayouts[tab]?.leaves.contains(second) == true)
  try button("Terminal 1").run?()
  workspace.layout()
  #expect(workspace.selected == first)
  try button("Terminal 2").run?()
  workspace.layout()
  #expect(workspace.selected == second)
}

@Test @MainActor func terminalGroupSelectionSurvivesFocusOnChatAndSavedLayout() throws {
  let (workspace, first, second, _) = try terminalDockFixture()
  workspace.showPanel(second, down: true, beside: first)
  workspace.focus(Pane.chat("distance"))
  workspace.layout()
  let dock = try #require(workspace.terminalDocks[first])
  #expect(dock.sessionMenu().items.last?.state == .on)
  #expect(workspace.panes[second]?.subviews.first(where: { $0 is DragDecoration })?.isHidden == true)
  let restored = try JSONDecoder().decode(Tabs.self, from: JSONEncoder().encode(workspace.tabs))
  #expect(restored.focusedTerminal(in: [first, second]) == second)
}

private actor TerminalLaunchFixture: FoxServer, ProjectReader, TerminalProjectGit, TerminalDetailReader {
  private let base = FixtureServer(sample: true)
  nonisolated let interrupted = AsyncStream<(TerminalRef, InterruptedTerminalAction)>.makeStream()
  nonisolated let closeRequests = AsyncStream<TerminalRef>.makeStream()
  nonisolated let renameRequests = AsyncStream<(TerminalRef, String?)>.makeStream()
  nonisolated let stopRequests = AsyncStream<(Int, UInt16)>.makeStream()
  private(set) var closed = [TerminalRef]()
  private(set) var launches: [(TerminalRef, String, String?, String?, String?)] = []
  private(set) var checkouts = [String]()
  func terminalTaskFolder(path: String, chat: String) async throws -> TerminalTaskFolder? {
    #expect(path == "/sample/field-notes" && chat == "distance")
    return try JSONDecoder().decode(TerminalTaskFolder.self, from: Data("""
      {"projectPath":"/sample/field-notes","projectIsWorktree":true,
       "repositories":[{"repositoryPath":"/sample/trail-map/field-notes","worktreePath":"/sample/field-notes/worktree","name":"field-notes"}]}
      """.utf8))
  }
  func terminalTrackedFolders(project: String) async throws -> [TerminalTrackedFolder] {
    #expect(project == "trail-map")
    return []
  }
  func addTerminalWorktree(chat: String, repository: String) async throws {
    Issue.record("Unexpected worktree creation.")
  }
  nonisolated func terminalDiscoveredServers(chat: String) -> AsyncThrowingStream<[TerminalDiscoveredServer], Error> {
    #expect(chat == "distance")
    return AsyncThrowingStream { continuation in
      do {
        continuation.yield(try JSONDecoder().decode([TerminalDiscoveredServer].self, from: Data("""
          [{"host":"localhost","url":"http://localhost:4000/","port":4000,"processName":"trail-map",
            "pid":26,"terminal":{"threadId":"distance","terminalId":"term-1"}}]
          """.utf8)))
        continuation.finish()
      } catch { continuation.finish(throwing: error) }
    }
  }
  func stopTerminalServer(pid: Int, port: UInt16) async throws {
    stopRequests.continuation.yield((pid, port))
  }
  func directory(_ id: String) async -> String? { "/sample/field-notes" }
  func checkout(_ cwd: String) async throws -> Checkout {
    checkouts.append(cwd)
    return try JSONDecoder().decode(Checkout.self, from: Data("""
      {"isRepo":true,"hasPrimaryRemote":true,"isDefaultRef":false,"refName":"sample",
       "hasWorkingTreeChanges":true,"aheadCount":1,"behindCount":0,
       "workingTree":{"files":[{"path":"distance.ts","insertions":1,"deletions":0}]}}
      """.utf8))
  }
  func pullChanges(_ directory: String) async throws { Issue.record("Unexpected pull.") }
  func pushChanges(_ directory: String, branch: String) async throws { Issue.record("Unexpected push.") }
  func git(_ cwd: String, branch: String, message: String?, paths: [String]?) async throws -> String? {
    Issue.record("Unexpected Git write.")
    return nil
  }
  func initializeGit(_ cwd: String) async throws { Issue.record("Unexpected Git initialization.") }
  func patch(_ cwd: String, path: String) async throws -> String { "" }
  func readiness(_ project: String, _ chat: String) async throws -> Readiness { throw FoxClientError.disconnected }
  func modules(_ project: String, _ chat: String) async throws -> ModuleMap { throw FoxClientError.disconnected }
  func decisions(_ project: String, query: String, cursor: Int?, reference: String?) async throws -> Decisions {
    throw FoxClientError.disconnected
  }
  func asset(_ resource: [String: String]) async throws -> Data { throw FoxClientError.disconnected }


  nonisolated func connection() -> AsyncStream<ConnectionState> { base.connection() }
  nonisolated func shell() -> AsyncThrowingStream<ShellState, Error> { base.shell() }
  nonisolated func chat(_ id: ChatID) -> AsyncThrowingStream<ChatUpdate, Error> { base.chat(id) }
  func providers() async throws -> [Provider] { [] }
  func folders(_ partialPath: String) async throws -> [ServerFolder] { [] }
  nonisolated func terminals() -> AsyncThrowingStream<[TerminalInfo], Error> { base.terminals() }
  nonisolated func terminal(_ ref: TerminalRef, size: TerminalSize) -> any TerminalSession {
    base.terminal(ref, size: size)
  }
  func send(_ command: FoxCommand) async throws {
    if case .openTerminal(let ref, let cwd, _, _, let worktree, let source, _, let projectRoot) = command {
      launches.append((ref, cwd, worktree, source, projectRoot))
      if launches.count == 1 { throw FoxClientError.rejected("Terminal startup") }
    }
    if case .closeTerminal(let ref) = command {
      closed.append(ref)
      closeRequests.continuation.yield(ref)
      return
    }
    if case .renameTerminal(let ref, let name) = command {
      renameRequests.continuation.yield((ref, name))
      return
    }
    if case .interruptedTerminalCommand(let ref, let action) = command {
      interrupted.continuation.yield((ref, action))
      return
    }
    try await base.send(command)
  }
}

@Test @MainActor func terminalNewAndSplitKeepTheSourceCheckoutAcrossRetry() async throws {
  let server = TerminalLaunchFixture()
  let workspace = Workspace(server, Preferences(), Tabs(), live: false)
  workspace.setFrameSize(NSSize(width: 1440, height: 900))
  let project = Project(id: "trail-map", name: "trail-map", path: "/sample/trail-map")
  let chat = Chat(id: "distance", projectID: project.id, title: "Fix the distance function",
    status: .idle, updatedAt: .now)
  workspace.update(.init(projects: [project], chats: [chat]))
  workspace.open(chat.id)
  let source = Pane.terminal(chat.id, "term-1")
  workspace.showPanel(source)
  let worktree = "/sample/field-notes"
  workspace.terminals = try JSONDecoder().decode([TerminalInfo].self, from: Data("""
    [{"threadId":"distance","terminalId":"term-1","cwd":"\(worktree)","worktreePath":"\(worktree)",
      "label":"Terminal 1","status":"running"}]
    """.utf8))
  await workspace.splitWorkspaceTerminal(split: false)?.value
  let failed = try #require(workspace.selected)
  #expect(failed != source)
  #expect(workspace.tabs.terminalLaunchFailures[failed] != nil)
  #expect(workspace.tabs.inactiveTerminalGroups == [.pane(source)])
  await workspace.retryTerminalLaunch(failed)?.value
  #expect(workspace.tabs.terminalLaunchFailures[failed] == nil)
  let attempts = await server.launches
  #expect(attempts.count == 2)
  for attempt in attempts {
    #expect(attempt.0 == failed.terminalRef)
    #expect(attempt.1 == worktree && attempt.2 == worktree && attempt.3 == "term-1")
    #expect(attempt.4 == project.path)
  }
}


@Test(.timeLimit(.minutes(1)), arguments: ["Run again", "Dismiss"])
@MainActor func terminalInterruptButtonsSendOnlyTheChosenAction(_ label: String) async throws {
  let server = TerminalLaunchFixture()
  let (workspace, pane, _, _) = try terminalDockFixture(server: server)
  workspace.terminals = try JSONDecoder().decode([TerminalInfo].self, from: Data("""
    [{"threadId":"distance","terminalId":"term-1","cwd":"/sample/trail-map","label":"Terminal 1",
      "status":"running","interruptedCommand":"git status --short"}]
    """.utf8))
  workspace.layout()
  let host = try #require(workspace.panes[pane])
  host.layout()
  let button = try #require(host.subviews.flatMap(\.subviews).compactMap { $0 as? ActionButton }
    .first { $0.title == label })
  button.run?()
  var replies = server.interrupted.stream.makeAsyncIterator()
  let (ref, action) = try #require(await replies.next())
  #expect(ref == pane.terminalRef)
  #expect(action == (label == "Run again" ? .run : .dismiss))
}

@Test @MainActor func terminalSplitLimitAppliesToTheGroupBesideChat() async throws {
  let (workspace, first, second, third) = try terminalDockFixture()
  workspace.showPanel(second, down: true, beside: first)
  workspace.showPanel(third, down: true, beside: second)
  workspace.layout()
  for index in 4..<Layout.limit - 1 {
    workspace.showPanel(.terminal("distance", "term-\(index)"), down: index % 2 == 0, beside: first)
  }
  await workspace.splitWorkspaceTerminal(source: first, down: true)?.value
  workspace.layout()
  #expect(workspace.leaves.count == Layout.limit)
  #expect(workspace.leaves.allSatisfy { workspace.panes[$0]?.isHidden == false })
  await workspace.splitWorkspaceTerminal(source: first, down: true)?.value
  let opening = try #require(workspace.splitWorkspaceTerminal(source: first, down: true))
  #expect(workspace.leaves.filter { $0.terminalRef != nil }.count == 1)
  #expect(workspace.tabs.inactiveTerminalGroups.last?.leaves.count == Layout.limit)
  #expect(workspace.splitWorkspaceTerminal(source: workspace.selected) == nil)
  await opening.value
}

@Test @MainActor func terminalChatDetailsShowsTheOwningProjectAndReturnsTheLayout() throws {
  let (workspace, pane, _, _) = try terminalDockFixture(server: WorkspacePictureServer())
  let dock = try #require(workspace.terminalDocks[pane])
  let details = { _ = (dock.extraMenuItems().first { $0.title == "Chat details" } as? ChatMenuItem)?.invokeChatAction() }
  let collapsed = dock.frame.height
  details()
  workspace.layout()
  let panel = try #require(dock.subviews.compactMap { $0 as? TerminalChatDetails }.first)
  #expect(!panel.isHidden)
  #expect(dock.frame.height > collapsed)
  #expect(panel.documentView?.subviews.compactMap { ($0 as? ActionButton)?.title }.first == "trail-map")
  details()
  workspace.layout()
  #expect(panel.isHidden)
  #expect(dock.frame.height == collapsed)
}

@Test(.timeLimit(.minutes(1))) @MainActor func terminalCloseOffersUndoBeforeDeletingHistory() async throws {
  let server = TerminalLaunchFixture()
  let (workspace, first, _, _) = try terminalDockFixture(server: server)
  workspace.terminals = try JSONDecoder().decode([TerminalInfo].self, from: Data("""
    [{"threadId":"distance","terminalId":"term-1","cwd":"/sample/trail-map","label":"Terminal 1","status":"running"}]
    """.utf8))
  let host = try #require(workspace.panes[first])
  host.close.performClick(nil)
  #expect(!workspace.leaves.contains(first))
  #expect(!workspace.isWorkspaceSplitOpen(.terminal))
  #expect(workspace.terminalCloseOffer?.count == 1)
  #expect(await server.closed.isEmpty)
  workspace.layout()
  #expect(workspace.terminalDocks.isEmpty)
  workspace.finishTerminalClose(undo: true)
  #expect(workspace.leaves.contains(first))
  #expect(await server.closed.isEmpty)
  workspace.layout()
  let list = try #require(workspace.terminalDocks[first]).sessionMenu()
  let row = try #require(list.items.compactMap { $0.representedObject as? WorkspaceMenuRowActions }.first)
  let closeFromList = try #require(row.close as? ChatMenuItem)
  closeFromList.invokeChatAction()
  #expect(!workspace.leaves.contains(first) && workspace.terminalCloseOffer?.count == 1)
  workspace.finishTerminalClose()
  var events = server.closeRequests.stream.makeAsyncIterator()
  #expect(await events.next() == first.terminalRef)
}

@Test @MainActor func terminalGroupDropMovesTheSessionWithoutOpeningOrClosingIt() throws {
  let (workspace, first, second, third) = try terminalDockFixture()
  workspace.terminals = try JSONDecoder().decode([TerminalInfo].self, from: Data("""
    [
      {"threadId":"distance","terminalId":"term-1","cwd":"/sample/trail-map","label":"Terminal 1","status":"running"},
      {"threadId":"distance","terminalId":"term-2","cwd":"/sample/trail-map","label":"Terminal 2","status":"running"},
      {"threadId":"distance","terminalId":"term-3","cwd":"/sample/trail-map","label":"Terminal 3","status":"running"}
    ]
    """.utf8))
  workspace.showPanel(second, down: true, beside: first)
  workspace.tabs.inactiveTerminalGroups = [.pane(third)]
  workspace.layout()
  let dock = try #require(workspace.terminalDocks[first])
  dock.move(second, toGroupContaining: third)
  #expect(workspace.selected == second)
  #expect(workspace.tabs.layout?.terminalGroup(containing: second)?.leaves == [third, second])
  #expect(workspace.tabs.inactiveTerminalGroups == [.pane(first)])
  workspace.layout()
  let nextDock = try #require(workspace.terminalDocks[third])
  nextDock.move(second, toGroupContaining: nil)
  #expect(workspace.tabs.layout?.terminalGroup(containing: second)?.leaves == [second])
  #expect(workspace.tabs.inactiveTerminalGroups.map(\.leaves) == [[first], [third]])
  #expect(workspace.openingTerminals.isEmpty && workspace.closingTerminals.isEmpty)
}

@Test @MainActor func terminalFindKeepsAnInputAtNarrowPaneWidths() throws {
  let (workspace, first, _, _) = try terminalDockFixture()
  let pane = try #require(workspace.panes[first])
  pane.frame.size.width = 144
  pane.search(true)
  pane.layout()
  let field = try #require(pane.subviews.flatMap(\.subviews).compactMap { $0 as? NSSearchField }.first)
  #expect(field.frame.width >= 100)
}

@Test(.timeLimit(.minutes(1))) @MainActor func closingLastStandaloneShellKeepsAnEmptyDock() async throws {
  let server = TerminalLaunchFixture()
  let (workspace, first, _, _) = try terminalDockFixture(server: server)
  let tab = workspace.tabs.insert(.pane(.terminal("field-notes", "shell")))
  let pane = try #require(workspace.tabs.layouts[tab]?.leaves.first)
  workspace.displayTab()
  workspace.terminals = [
    .init(threadId: "field-notes", terminalId: "shell", cwd: "/sample/field-notes",
      label: "Terminal 1", status: "running"),
  ]
  workspace.requestPaneClose(pane)
  #expect(workspace.emptyStandaloneTerminal == pane)
  #expect(workspace.tabs.active == tab)
  #expect(!workspace.tabs.presentedTerminal(pane))
  workspace.finishTerminalClose(undo: true)
  #expect(workspace.emptyStandaloneTerminal == nil)
  #expect(workspace.panes[pane] != nil)
  workspace.requestPaneClose(pane)
  workspace.finishTerminalClose()
  var requests = server.closeRequests.stream.makeAsyncIterator()
  #expect(await requests.next() == pane.terminalRef)
  let next = try #require(workspace.splitWorkspaceTerminal(split: false))
  #expect(workspace.emptyStandaloneTerminal == nil)
  #expect(workspace.selected != first && workspace.selected != pane)
  await next.value
  #expect(await server.launches.last?.1 == "/sample/field-notes")
}

@Test(.timeLimit(.minutes(1))) @MainActor func closingATerminalTabEndsItsTerminalWithUndo() async throws {
  let server = TerminalLaunchFixture()
  let (workspace, _, _, _) = try terminalDockFixture(server: server)
  let tab = workspace.tabs.insert(.pane(.terminal("field-notes", "shell")))
  workspace.displayTab()
  workspace.terminals = [
    .init(threadId: "field-notes", terminalId: "shell", cwd: "/sample/field-notes", label: "Terminal 1", status: "running"),
  ]
  workspace.closeTab(endingTerminal: tab)
  #expect(!workspace.tabs.ids.contains(tab))
  workspace.finishTerminalClose(undo: true)
  #expect(workspace.tabs.active == tab)
  workspace.closeTab(endingTerminal: tab)
  workspace.finishTerminalClose()
  var requests = server.closeRequests.stream.makeAsyncIterator()
  #expect(await requests.next() == Pane.terminal("field-notes", "shell").terminalRef)
}

@Test @MainActor func projectDraftCanOpenTheTerminalBeforeItsFirstMessage() async throws {
  let server = TerminalLaunchFixture()
  let (workspace, _, _, _) = try terminalDockFixture(server: server)
  workspace.newChat("trail-map")
  let chat = try #require(workspace.primary?.id)
  #expect(workspace.contextChat == nil)
  workspace.toggleWorkspaceSplit(.terminal)
  let pane = try #require(workspace.leaves.first { $0.terminalRef != nil })
  #expect(pane.chatID == chat)
  #expect(workspace.openingTerminals.contains(try #require(pane.terminalRef)))
}

@Test @MainActor func terminalIndicatorsUseProgramMetadataAndAttention() throws {
  let (workspace, first, second, _) = try terminalDockFixture()
  workspace.showPanel(second, down: true, beside: first)
  workspace.terminals = try JSONDecoder().decode([TerminalInfo].self, from: Data("""
    [
      {"threadId":"distance","terminalId":"term-1","cwd":"/sample/trail-map","label":"Terminal 1","status":"running",
       "hasRunningSubprocess":true,"programName":"codex","programStatus":{"state":"working","progress":47}},
      {"threadId":"distance","terminalId":"term-2","cwd":"/sample/trail-map","label":"Terminal 2","status":"running",
       "programName":"claude","programStatus":{"state":"blocked","message":"Permission needed"}}
    ]
    """.utf8))
  workspace.layout()
  let dock = try #require(workspace.terminalDocks[first])
  #expect(workspace.panes[first]?.label.stringValue == "Terminal 1  47%")
  #expect(workspace.panes[first]?.folder == "codex")
  #expect(dock.sessionMenu().item(withTitle: "Terminal 1  47%")?.image != nil)
  #expect(dock.sessionMenu().item(withTitle: "Terminal 2 ⚠")?.toolTip == "Permission needed")
}


@Test @MainActor func terminalProjectRowOpensChanges() async throws {
  let server = TerminalLaunchFixture()
  let (workspace, first, _, _) = try terminalDockFixture(server: server)
  let window = NSWindow(contentRect: workspace.bounds, styleMask: [.titled], backing: .buffered, defer: false)
  window.isReleasedWhenClosed = false
  window.contentView = workspace
  defer { window.close() }
  let dock = try #require(workspace.terminalDocks[first])
  let details = { _ = (dock.extraMenuItems().first { $0.title == "Chat details" } as? ChatMenuItem)?.invokeChatAction() }
  details()
  workspace.layout()
  let panel = try #require(dock.subviews.compactMap { $0 as? TerminalChatDetails }.first)
  let project = try #require(panel.documentView?.subviews.compactMap { $0 as? ActionButton }.first)
  #expect(project.title == "trail-map")
  project.run?()
  #expect(workspace.inspector?.showingChanges == true)
}

@Test @MainActor func zoomShowsOnePaneAndKeepsTheLayout() throws {
  let (workspace, first, second, _) = try terminalDockFixture()
  workspace.showPanel(second, down: true, beside: first)
  workspace.layout()
  let chat = Pane.chat("distance")
  let normal = try #require(workspace.panes[chat]).frame
  let layout = workspace.tabs.layout
  let host = try #require(workspace.panes[first])
  host.zoom.performClick(nil)
  workspace.layout()
  #expect(workspace.panes[chat]?.isHidden == true && workspace.panes[second]?.isHidden == true)
  #expect(workspace.panes[first]?.frame == workspace.canvas.bounds)
  #expect(workspace.tabs.layout == layout)
  let doubleClick = try #require(NSEvent.mouseEvent(with: .leftMouseDown, location: .zero,
    modifierFlags: [], timestamp: 0, windowNumber: 0, context: nil, eventNumber: 0, clickCount: 2, pressure: 1))
  host.header.mouseDown(with: doubleClick)
  workspace.layout()
  #expect(workspace.panes[second]?.isHidden == false && workspace.panes[chat]?.frame == normal)
  let menuZoom = try #require(workspace.paneMenu(first).item(withTitle: "Zoom pane") as? ChatMenuItem)
  menuZoom.invokeChatAction()
  #expect(workspace.effectiveZoom == first)
  let terminal = try #require(host.content as? TerminalView)
  #expect(terminal.prefixAction?("z") == true)
  #expect(workspace.effectiveZoom == nil && workspace.tabs.layout == layout)
}

@Test @MainActor func exitedShellWithDraftKeepsItsPaneAndHistory() throws {
  let (workspace, first, _, _) = try terminalDockFixture()
  let view = try #require(workspace.panes[first]?.content as? TerminalView)
  let ref = try #require(first.terminalRef)
  workspace.terminalMessageDrafts[ref] = .init(text: "field-notes", target: nil)
  view.onExit?(1)
  #expect(workspace.tabs.layout?.leaves.contains(first) == true)
  #expect(workspace.panes[first]?.content === view)
  #expect(workspace.closingTerminals.isEmpty)
}

@Test @MainActor func terminalGroupReorderAndCenterSwapKeepTheirIdentities() throws {
  let (workspace, first, second, third) = try terminalDockFixture()
  workspace.showPanel(second, down: true, beside: first)
  workspace.terminals = try JSONDecoder().decode([TerminalInfo].self, from: Data("""
    [
      {"threadId":"distance","terminalId":"term-1","cwd":"/sample/trail-map","label":"Terminal 1","status":"running"},
      {"threadId":"distance","terminalId":"term-2","cwd":"/sample/trail-map","label":"Terminal 2","status":"running"},
      {"threadId":"distance","terminalId":"term-3","cwd":"/sample/field-notes","label":"Terminal 3","status":"running"}
    ]
    """.utf8))
  workspace.tabs.inactiveTerminalGroups = [.pane(third)]
  workspace.layout()
  let dock = try #require(workspace.terminalDocks[first])
  let original = workspace.tabs.layout
  dock.reorderGroup(third, relativeTo: first, after: false)
  #expect(workspace.tabs.layout == original)
  #expect(dock.sessionMenu().items.first?.title == "Terminal 3")
  let restored = try JSONDecoder().decode(Tabs.self, from: JSONEncoder().encode(workspace.tabs))
  #expect(restored.terminalSurfaceOrder == [third, first])
  var afterClose = restored
  afterClose.forgetTerminalGroupMember(first)
  #expect(afterClose.terminalSurfaceOrder == [third, second])
  dock.move(third, toGroupContaining: second, side: .swap)
  #expect(workspace.tabs.layout?.terminalGroup(containing: third)?.leaves == [first, third])
  #expect(workspace.tabs.inactiveTerminalGroups == [.pane(second)])
  #expect(workspace.selected == third)
  #expect(workspace.tabs.terminalSurfaceOrder == [second, first])
}

@Test(.timeLimit(.minutes(1))) @MainActor func terminalListRenameIsInlineAndPreservesSelection() async throws {
  let server = TerminalLaunchFixture()
  let (workspace, first, second, _) = try terminalDockFixture(server: server)
  workspace.showPanel(second, beside: first)
  workspace.layout()
  let dock = try #require(workspace.terminalDocks[first])
  let menu = dock.sessionMenu()
  let view = WorkspaceMenuView(menu, workspace: workspace, width: 210) {}
  view.rename(first)
  let input = try #require(view.subviews.compactMap { $0 as? WorkspaceNameField }.first)
  let names = server.renameRequests.stream
  var calls = names.makeAsyncIterator()
  input.stringValue = "field-notes"
  input.controlTextDidEndEditing(Notification(name: NSControl.textDidEndEditingNotification))
  let rename = try #require(await calls.next())
  #expect(rename.0 == first.terminalRef)
  #expect(rename.1 == "field-notes")
  view.rename(first)
  let reset = try #require(view.subviews.compactMap { $0 as? WorkspaceNameField }.first)
  reset.stringValue = "  "
  reset.controlTextDidEndEditing(Notification(name: NSControl.textDidEndEditingNotification))
  let clear = try #require(await calls.next())
  #expect(clear.0 == first.terminalRef)
  #expect(clear.1 == nil)
  #expect(workspace.selected == second)
  #expect(view.subviews.compactMap { $0 as? ActionButton }
    .contains { $0.accessibilityLabel() == "Close Terminal" && $0.frame.minX < 16 })
}

@Test(.timeLimit(.minutes(1))) @MainActor func terminalDetailsShowsWorktreesServersSideChatsAndUsageInOrder() async throws {
  let server = TerminalLaunchFixture()
  let (workspace, first, _, _) = try terminalDockFixture(server: server)
  var chat = try #require(workspace.shell.chats.first)
  chat.model = FoxModel(instanceId: "codex", model: "codex")
  let side = Chat(id: "field-notes", projectID: chat.projectID, title: "Check field notes",
    status: .working, updatedAt: .now, sideChatParentID: chat.id)
  workspace.update(.init(projects: workspace.shell.projects, chats: [chat, side]))
  workspace.providers = try JSONDecoder().decode([Provider].self, from: Data("""
    [{"instanceId":"codex","driver":"codex","displayName":"Codex","models":[],
      "usageLimits":{"windows":[{"label":"Weekly","usedPercent":25}]}}]
    """.utf8))
  workspace.layout()
  let dock = try #require(workspace.terminalDocks[first])
  let details = { _ = (dock.extraMenuItems().first { $0.title == "Chat details" } as? ChatMenuItem)?.invokeChatAction() }
  details()
  workspace.layout()
  let panel = try #require(dock.subviews.compactMap { $0 as? TerminalChatDetails }.first)
  await panel.request?.value
  await panel.serverRequest?.value
  workspace.layout()
  let rows = try #require(panel.documentView?.subviews)
  #expect(rows.compactMap { ($0 as? ActionButton)?.title ?? ($0 as? NSTextField)?.stringValue } ==
    ["trail-map", "field-notes", "Other repositories...", "Servers", "localhost:4000",
     "Side chats · 1 running", "Check field notes", "Weekly    75% left"])
  let serverRow = try #require(rows.compactMap { $0 as? ActionButton }.first { $0.title == "localhost:4000" })
  let stop = try #require(serverRow.menu?.item(withTitle: "Stop localhost:4000") as? ChatMenuItem)
  #expect(stop.isEnabled)
  var stops = server.stopRequests.stream.makeAsyncIterator()
  stop.invokeChatAction()
  let stopped = try #require(await stops.next())
  #expect(stopped.0 == 26 && stopped.1 == 4000)
  workspace.connected = false
  workspace.layout()
  #expect(panel.documentView?.subviews.compactMap { ($0 as? ActionButton)?.title }.contains("localhost:4000") == false)
}

@Test @MainActor func shortTerminalSplitsKeepChatAndAllShellsVisible() throws {
  let (workspace, first, second, third) = try terminalDockFixture()
  workspace.showPanel(second, down: true, beside: first)
  workspace.showPanel(third, down: true, beside: second)
  let fourth = Pane.terminal("distance", "term-4")
  let tree = try #require(workspace.tabs.layout)
  workspace.arrangePanes(tree.replacing(third, with: .split(UUID(), true, 0.5, .pane(third), .pane(fourth))))
  workspace.setFrameSize(NSSize(width: 1440, height: 620))
  workspace.layout()
  for pane in [Pane.chat("distance"), first, second, third, fourth] {
    #expect(workspace.panes[pane]?.isHidden == false)
  }
}

@Test @MainActor func terminalGroupMenuAndMiddleClickUseGroupClose() throws {
  let (workspace, first, second, third) = try terminalDockFixture()
  let other = Layout.split(UUID(), true, 0.5, .pane(second), .pane(third))
  workspace.tabs.inactiveTerminalGroups = [other]
  workspace.terminals = [first, second, third].compactMap { pane in
    pane.terminalRef.map { TerminalInfo(threadId: $0.chatID, terminalId: $0.terminalID,
      cwd: "/sample/trail-map", label: $0.terminalID, status: "running", hasRunningSubprocess: true) }
  }
  workspace.layout()
  let dock = try #require(workspace.terminalDocks[first])
  func buttons(_ view: NSView) -> [TerminalDockButton] {
    view.subviews.flatMap { ($0 as? TerminalDockButton).map { [$0] } ?? buttons($0) }
  }
  let tab = try #require(buttons(dock).first { $0.accessibilityLabel() == "Terminal 1" })
  let click = try #require(NSEvent.mouseEvent(with: .rightMouseDown, location: .zero, modifierFlags: [],
    timestamp: 0, windowNumber: 0, context: nil, eventNumber: 0, clickCount: 1, pressure: 1))
  let menu = try #require(tab.menu(for: click))
  #expect(menu.items.map(\.title) == ["Rename", "Close", "Close others", "Close to the right", "Close all"])
  let last = try #require(dock.groupMenu(for: second, rename: {}))
  #expect(last.item(withTitle: "Close to the right")?.isEnabled == false)
  workspace.terminalCloseConfirmation = { prompt, complete in
    #expect(prompt.title == "Close 2 terminals?")
    complete(false)
  }
  (menu.item(withTitle: "Close to the right") as? ChatMenuItem)?.invokeChatAction()
  #expect(workspace.tabs.inactiveTerminalGroups == [other])
  workspace.terminalCloseConfirmation = { _, _ in Issue.record("One terminal closes without a question") }
  let cgClick = try #require(CGEvent(mouseEventSource: nil, mouseType: .otherMouseUp,
    mouseCursorPosition: .zero, mouseButton: .center))
  let middle = try #require(NSEvent(cgEvent: cgClick))
  tab.otherMouseUp(with: middle)
  let ref = try #require(first.terminalRef)
  #expect(workspace.closingTerminals == [ref])
  #expect(workspace.terminalCloseOffer?.count == 1)
  workspace.finishTerminalClose(undo: true)
  #expect(workspace.closingTerminals.isEmpty)
}

@Test(.timeLimit(.minutes(1))) @MainActor func terminalFindReturnAndShiftReturnFollowNextAndPrevious() async throws {
  final class SearchTerminal: TerminalSession {
    let stream = AsyncThrowingStream<TerminalEvent, Error>.makeStream()
    func events() -> AsyncThrowingStream<TerminalEvent, Error> { stream.stream }
    func write(_ bytes: Data) async throws {}
    func resize(_ size: TerminalSize) async throws {}
  }
  let (workspace, first, _, _) = try terminalDockFixture()
  let pane = try #require(workspace.panes[first])
  let terminal = try #require(pane.content as? TerminalView)
  let session = SearchTerminal()
  terminal.connect(session)
  defer { terminal.disconnect() }
  await withCheckedContinuation { ready in
    terminal.onTitle = { _ in ready.resume() }
    session.stream.continuation.yield(.snapshot(Data("trail-map 1\r\ntrail-map 2\r\ntrail-map 3".utf8)))
    session.stream.continuation.yield(.title("Terminal 1"))
  }
  let statuses = AsyncStream<Int>.makeStream()
  var next = statuses.stream.makeAsyncIterator()
  terminal.onFindStatus = { index, _ in statuses.continuation.yield(index) }
  terminal.searchText = "trail-map"
  let initial = try #require(await next.next())
  terminal.findNext(older: false)
  let expectedNext = try #require(await next.next())
  terminal.findNext(older: true)
  #expect(await next.next() == initial)
  #expect(expectedNext != initial)
  let field = NSSearchField()
  let editor = NSTextView()
  #expect(pane.control(field, textView: editor, doCommandBy: #selector(NSResponder.insertNewline(_:))))
  #expect(await next.next() == expectedNext)
  #expect(pane.control(field, textView: editor, doCommandBy: #selector(NSResponder.insertNewlineIgnoringFieldEditor(_:))))
  #expect(await next.next() == initial)
}
