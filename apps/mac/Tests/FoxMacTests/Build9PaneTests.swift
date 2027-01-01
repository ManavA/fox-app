import AppKit
import CryptoKit
import FoxTerm
import Testing

@testable import FoxKit
@testable import FoxMac

private actor Refusals: FoxServer {
  let fixture = FixtureServer(sample: true)
  var opened = [(TerminalRef, String)]()
  func send(_ command: FoxCommand) async throws {
    if case .openTerminal(let ref, let cwd, _, _, _, _, _, _) = command { opened.append((ref, cwd)) }
  }
  nonisolated func connection() -> AsyncStream<ConnectionState> { fixture.connection() }
  nonisolated func shell() -> AsyncThrowingStream<ShellState, Error> { fixture.shell() }
  nonisolated func chat(_ id: ChatID) -> AsyncThrowingStream<ChatUpdate, Error> { fixture.chat(id) }
  func providers() async throws -> [Provider] { await fixture.providers() }
  func folders(_ path: String) async throws -> [ServerFolder] { await fixture.folders(path) }
  nonisolated func terminals() -> AsyncThrowingStream<[TerminalInfo], Error> { fixture.terminals() }
  nonisolated func terminal(_ ref: TerminalRef, size: TerminalSize) -> any TerminalSession { fixture.terminal(ref, size: size) }
}

@MainActor private func stage(_ server: any FoxServer = FixtureServer(sample: true), width: CGFloat = 1440) -> Workspace {
  let w = Workspace(server, Preferences(), Tabs(), live: false)
  w.setFrameSize(NSSize(width: width, height: 900))
  w.update(.init(projects: [Project(id: "trail", name: "trail-map", path: "/sample/trail-map")],
    chats: [Chat(id: "a", projectID: "trail", title: "Fix the distance function today", status: .idle, updatedAt: .now)]))
  w.open("a")
  w.layoutSubtreeIfNeeded()
  return w
}

@Test @MainActor func splitDownOpensChangesWithReadOnlyFileAccess() throws {
  let workspace = stage()
  workspace.connected = true
  workspace.permissions = ["filesystem:read"]
  let split = try #require(workspace.commandPaletteActions().first { $0.title == "Split down" })
  split.run()
  guard case .split(_, true, _, let top, let bottom) = workspace.tabs.layout else {
    Issue.record("Expected the chat above Changes.")
    return
  }
  #expect(top.leaves == [.chat("a")])
  #expect(bottom.leaves == [.dock(.changes, "a")])
}

private let shell = Pane.terminal("a", "term-1")

@Test(.timeLimit(.minutes(1))) @MainActor func aRefusedShellStartsAgainInItsPane() async throws {
  let server = Refusals()
  let w = stage(server)
  w.showPanel(shell, down: true)
  let view = try #require(w.panes[shell]?.content as? TerminalView)
  view.onError?(FoxClientError.rejected("RPC"))
  for _ in 0..<200 where await server.opened.isEmpty || !w.openingTerminals.isEmpty { await Task.yield(); try await Task.sleep(for: .milliseconds(5)) }
  let opened = await server.opened
  #expect(opened.map(\.0) == [shell.terminalRef] && opened.first?.1 == "/sample/trail-map")
  let next = try #require(w.panes[shell]?.content as? TerminalView)
  #expect(next !== view)
  next.onError?(FoxClientError.rejected("RPC"))
  #expect(await server.opened.count == 1)
  #expect(w.panes[shell]?.content is TerminalLaunchPanel)
}

@Test @MainActor func aTabGrowsAtOnceUnderThePointer() throws {
  let w = stage()
  let place = Pointer.place
  defer { Pointer.place = place }
  let window = LookFixture.Window(contentRect: w.frame, styleMask: [.titled, .fullSizeContentView], backing: .buffered, defer: false)
  window.isReleasedWhenClosed = false
  defer { window.close() }
  window.contentView = w
  w.layoutSubtreeIfNeeded()
  Pointer.place = { [weak w] _ in w?.convert(NSPoint(x: 700, y: 12), to: nil) ?? .zero }
  let tab = try #require(w.tabs.active)
  let before = w.tabExtent(tab)
  w.showPanel(shell, down: true)
  w.rebuildStrip()
  w.layoutSubtreeIfNeeded()
  #expect(w.tabExtent(tab) >= (w.tabCells[tab]?.preferredWidth ?? .infinity))
  #expect(w.tabExtent(tab) == before + 30)
}

@Test @MainActor func settingsCloseAnOpenPalette() throws {
  let app = Application(server: FixtureServer(sample: true), live: false)
  let w = app.workspace
  defer { app.preferences?.close(); app.main.close() }
  w.update(.init(projects: [Project(id: "trail", name: "trail-map", path: "/sample/trail-map")],
    chats: [Chat(id: "a", projectID: "trail", title: "Chat a", status: .idle, updatedAt: .now)]))
  w.open("a")
  w.showPalette(panes: true)
  #expect(w.palette != nil)
  app.openSettings()
  #expect(w.palette == nil && w.workspaceMenu == nil)
}

@Test @MainActor func aNewChatShowsTheArrowOfItsProjectMenu() throws {
  let w = stage()
  w.newChat()
  w.layoutSubtreeIfNeeded()
  #expect(w.focused?.isHero == true)
  #expect(!w.projectMenu.isHidden && !w.projectChevron.isHidden)
  #expect(w.projectMenu.frame.width >= w.projectMenu.intrinsicContentSize.width + Measures.toolbarProjectInset)
}

@Test @MainActor func aTerminalOpensBelowTheChatBesideAnotherColumn() async throws {
  let w = stage()
  let side = Pane.browser(UUID())
  w.showPanel(side)
  w.layoutSubtreeIfNeeded()
  let task = w.splitWorkspaceTerminal(split: false)
  w.layoutSubtreeIfNeeded()
  let terminal = try #require(w.leaves.first { $0.terminalRef != nil })
  let room = CGRect(x: 0, y: 0, width: 1000, height: 1000)
  let chat = try #require(w.tabs.layout?.frame(of: .chat("a"), in: room))
  let below = try #require(w.tabs.layout?.frame(of: terminal, in: room))
  #expect(below.minX == chat.minX && below.width == chat.width && below.minY == chat.maxY)
  await task?.value
}

@Test @MainActor func closingTheLastTerminalGivesItsRoomBack() throws {
  let w = stage()
  w.showPanel(shell)
  w.layoutSubtreeIfNeeded()
  w.requestPaneClose(shell)
  w.layoutSubtreeIfNeeded()
  #expect(w.leaves == [.chat("a")])
  #expect(!w.isWorkspaceSplitOpen(.terminal) && w.terminalDocks.isEmpty)
  #expect(w.panes[.chat("a")]?.frame.width == w.canvas.bounds.width)
  w.finishTerminalClose(undo: true)
}

@Test @MainActor func aSavedEmptyTerminalPanelDoesNotComeBack() throws {
  var tabs = Tabs()
  let tab = tabs.insert(.pane(.chat("a")))
  tabs.emptyTerminalDocks = [tab]
  let back = try JSONDecoder().decode(Tabs.self, from: JSONEncoder().encode(tabs))
  #expect(back.emptyTerminalDocks.isEmpty)
}

@Test @MainActor func aNarrowerWindowHidesThePanelNotTheChat() throws {
  let w = stage(width: 1300)
  w.showPanel(.browser(UUID()))
  w.layoutSubtreeIfNeeded()
  #expect(w.panes.values.filter { !$0.isHidden }.count == 2)
  w.setFrameSize(NSSize(width: 779, height: 820))
  w.needsLayout = true
  w.layoutSubtreeIfNeeded()
  #expect(w.selected == .chat("a"))
  #expect(w.panes[.chat("a")]?.isHidden == false && w.panes[.chat("a")]?.frame.width == w.canvas.bounds.width)
}

@Test(.enabled(if: ComputerServer.node != nil), .timeLimit(.minutes(1))) func aRestoredTerminalNamesItsFolder() async throws {
  let fake = try await ComputerServer("home", "Home")
  defer { fake.stop() }
  let server = try fake.client()
  let list = Task { for try await _ in server.shell() {} }
  let output = Task {
    for try await _ in server.terminal(.init(chatID: "chat-1", terminalID: "term-1"), size: .init(cols: 80, rows: 24)).events() {}
  }
  defer { list.cancel(); output.cancel() }
  var sent = [[String: Any]]()
  for _ in 0..<200 where sent.isEmpty {
    try await Task.sleep(for: .milliseconds(25))
    sent = try await fake.requests("terminal.attach")
  }
  #expect(sent.count == 1 && sent.first?["cwd"] as? String == "/sample/trail-map")
}

private actor TypedKeys: TerminalSession {
  var text = ""
  nonisolated func events() -> AsyncThrowingStream<TerminalEvent, Error> {
    AsyncThrowingStream { $0.yield(.snapshot(Data("ready".utf8))) }
  }
  func write(_ data: Data) async throws { text += String(decoding: data, as: UTF8.self) }
  func resize(_ size: TerminalSize) async throws {}
}

@MainActor private func windowed(_ w: Workspace) -> NSWindow {
  let window = LookFixture.Window(contentRect: w.frame, styleMask: [.titled, .fullSizeContentView], backing: .buffered, defer: false)
  window.isReleasedWhenClosed = false
  window.contentView = w
  w.layoutSubtreeIfNeeded()
  return window
}

/// Types into the window, so the key takes the way of a real one.
@MainActor private func typed(in window: NSWindow, reaches pane: Pane, of w: Workspace) async throws -> Bool {
  guard let view = w.panes[pane]?.content as? TerminalView else { return false }
  let keys = TypedKeys()
  view.canWrite = { true }
  view.connect(keys)
  window.sendEvent(try #require(NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: [], timestamp: 0,
    windowNumber: window.windowNumber, context: nil, characters: "x", charactersIgnoringModifiers: "x", isARepeat: false, keyCode: 7)))
  for _ in 0..<40 where await keys.text.isEmpty { try await Task.sleep(for: .milliseconds(25)) }
  return await keys.text == "x"
}

@Test(.timeLimit(.minutes(1))) @MainActor func aNewTerminalTakesTheKeysWhenItIsReady() async throws {
  let w = stage()
  let window = windowed(w)
  defer { window.close() }
  w.showPanel(.browser(UUID()))
  w.focus(.chat("a"))
  await w.splitWorkspaceTerminal(split: false)?.value
  let first = try #require(w.leaves.first { $0.terminalRef != nil })
  #expect(w.selected == first)
  #expect(try await typed(in: window, reaches: first, of: w))
  await w.splitWorkspaceTerminal(source: first, down: true)?.value
  let second = try #require(w.leaves.last { $0.terminalRef != nil && $0 != first })
  #expect(w.selected == second)
  #expect(try await typed(in: window, reaches: second, of: w))
  w.requestPaneClose(second)
  #expect(w.selected == first)
  #expect(try await typed(in: window, reaches: first, of: w))
  w.requestPaneClose(first)
  let chat = try #require(w.focused)
  #expect(w.selected == .chat("a") && (window.firstResponder as? NSView)?.isDescendant(of: chat) == true)
  w.finishTerminalClose(undo: true)
}

@Test(.timeLimit(.minutes(1))) @MainActor func aSplitWithALiveServerTakesTheKeys() async throws {
  let w = Workspace(FixtureServer(sample: true), Preferences(), Tabs(), live: true)
  w.setFrameSize(NSSize(width: 1440, height: 900))
  let window = windowed(w)
  defer { window.close() }
  w.connected = true
  w.permissions = ["terminal:operate"]
  w.update(.init(projects: [Project(id: "trail", name: "trail-map", path: "/sample/trail-map")],
    chats: [Chat(id: "a", projectID: "trail", title: "Chat a", status: .idle, updatedAt: .now)]))
  w.open("a")
  w.addTerminal(down: true)
  let pane = try #require(w.leaves.first { $0.terminalRef != nil })
  for _ in 0..<200 where !(w.panes[pane]?.content is TerminalView) { try await Task.sleep(for: .milliseconds(10)) }
  #expect(w.panes[pane]?.content is TerminalView)
  #expect(window.firstResponder === w.panes[pane]?.content)
}

@Test(.timeLimit(.minutes(1))) @MainActor func aRestoredOrRestartedTerminalTakesTheKeys() async throws {
  let server = Refusals()
  let w = Workspace(server, Preferences(), Tabs(), live: false)
  w.setFrameSize(NSSize(width: 1440, height: 900))
  var tabs = Tabs()
  let tab = tabs.insert(.split(UUID(), true, 0.5, .pane(.chat("a")), .pane(shell)))
  tabs.remember(shell, in: tab)
  w.tabs = tabs
  let window = windowed(w)
  defer { window.close() }
  w.update(.init(projects: [Project(id: "trail", name: "trail-map", path: "/sample/trail-map")],
    chats: [Chat(id: "a", projectID: "trail", title: "Chat a", status: .idle, updatedAt: .now)]))
  w.displayTab()
  #expect(try await typed(in: window, reaches: shell, of: w))
  (w.panes[shell]?.content as? TerminalView)?.onError?(FoxClientError.rejected("RPC"))
  for _ in 0..<200 where !w.openingTerminals.isEmpty { try await Task.sleep(for: .milliseconds(5)) }
  #expect(try await typed(in: window, reaches: shell, of: w))
}

@Test(.timeLimit(.minutes(1))) @MainActor func aReadyTerminalLeavesTheKeysToAFieldInUse() async throws {
  let w = stage()
  let window = windowed(w)
  defer { window.close() }
  let opening = w.splitWorkspaceTerminal(split: false)
  window.makeFirstResponder(w.sidebar.table)
  #expect(window.firstResponder === w.sidebar.table)
  await opening?.value
  #expect(window.firstResponder === w.sidebar.table)
}

@Test @MainActor func aWindowThatComesBackGivesTheKeysToItsPane() throws {
  let app = Application(server: FixtureServer(sample: true), live: false)
  let w = app.workspace
  defer { app.main.close() }
  w.update(.init(projects: [Project(id: "trail", name: "trail-map", path: "/sample/trail-map")],
    chats: [Chat(id: "a", projectID: "trail", title: "Chat a", status: .idle, updatedAt: .now)]))
  w.open("a")
  w.showPanel(shell, down: true)
  app.main.makeFirstResponder(nil)
  app.windowDidBecomeKey(Notification(name: NSWindow.didBecomeKeyNotification, object: app.main))
  #expect(app.main.firstResponder === w.panes[shell]?.content)
}

private final class ShownWindow: NSWindow {
  var shown = true, small = false
  override var isVisible: Bool { shown }
  override var isMiniaturized: Bool { small }
}

@MainActor private func twoWindows(_ layout: Layout, defaults: UserDefaults = .standard, destination: Destination? = nil,
  key: SymmetricKey? = nil) throws -> Application {
  let app = Application(server: FixtureServer(sample: true), live: false, destination: destination, workspaceKey: key, defaults: defaults)
  let w = app.workspace
  w.draftsWithoutTabs = true
  w.connected = true
  w.update(.init(projects: [Project(id: "trail", name: "trail-map", path: "/sample/trail-map")],
    chats: [Chat(id: "a", projectID: "trail", title: "Chat a", status: .idle, updatedAt: .now)]))
  w.tabs = Tabs()
  let tab = w.tabs.insert(layout)
  w.displayTab()
  app.detach(tab, nil)
  return app
}

@Test @MainActor func aWindowWithoutTabsShowsTheNewChatPage() throws {
  let app = try twoWindows(.split(UUID(), false, 0.5, .pane(.chat("a")), .pane(shell)))
  let child = try #require(app.children.first)
  defer { child.main.close(); app.main.close() }
  #expect(child.workspace.leaves == [.chat("a"), shell])
  #expect(app.workspace.focused?.isHero == true)
  let draft = try #require(app.workspace.tabs.active)
  #expect(app.transfer(draft, nil, from: app.workspace, to: child.workspace) != nil)
  #expect(app.workspace.focused?.isHero == true)
}

@Test @MainActor func windowsComeBackAfterARestart() throws {
  let name = "Build9PaneTests"
  let defaults = try #require(UserDefaults(suiteName: name))
  defer { defaults.removePersistentDomain(forName: name) }
  let place = Destination(base: try #require(URL(string: "http://127.0.0.1:9")), environmentID: "home", local: true), key = SymmetricKey(size: .bits256)
  let layout = Layout.split(UUID(), false, 0.5, .pane(.chat("a")), .pane(shell))
  let app = try twoWindows(layout, defaults: defaults, destination: place, key: key)
  app.saveOpenWorkspaces()
  app.children.forEach { $0.main.close() }
  app.main.close()
  let next = Application(server: FixtureServer(sample: true), live: false, destination: place, workspaceKey: key, defaults: defaults)
  next.workspace.update(app.workspace.shell)
  next.restoreWorkspaceWindows()
  let child = try #require(next.children.first)
  defer { child.main.close(); next.main.close() }
  #expect(next.children.count == 1 && child.workspace.leaves == layout.leaves)
}

@Test @MainActor func theQuitQuestionGoesToAWindowThatIsShown() {
  let windows = (0..<2).map { _ in
    ShownWindow(contentRect: NSRect(x: 0, y: 0, width: 600, height: 400), styleMask: [.titled], backing: .buffered, defer: true)
  }
  windows.forEach { $0.isReleasedWhenClosed = false }
  let (main, second) = (windows[0], windows[1])
  #expect(Application.questionWindow(windows, front: second) === second)
  #expect(Application.questionWindow(windows, front: nil) === main)
  main.shown = false
  #expect(Application.questionWindow(windows, front: main) === second)
  second.small = true
  #expect(Application.questionWindow(windows, front: nil) == nil)
  second.small = false
  #expect(Application.questionWindow([main], front: second) == nil)
}

@Test @MainActor func quitInASecondWindowShowsItsHintThereAndTakesASecondPress() throws {
  let app = try twoWindows(.pane(.chat("a")))
  let child = try #require(app.children.first)
  defer { child.main.close(); app.main.close() }
  let monitor = QuitShortcutMonitor()
  var quits = 0
  monitor.install(for: app) { quits += 1 }
  func press(_ type: NSEvent.EventType, _ time: TimeInterval) throws {
    NSApp.sendEvent(try #require(NSEvent.keyEvent(with: type, location: .zero, modifierFlags: .command, timestamp: time,
      windowNumber: child.main.windowNumber, context: nil, characters: "q", charactersIgnoringModifiers: "q", isARepeat: false, keyCode: 12)))
  }
  func hints(_ view: NSView?) -> Int { view?.subviews.filter { $0.accessibilityLabel()?.contains("⌘Q") == true }.count ?? 0 }
  try press(.keyDown, 1)
  #expect(hints(child.main.contentView) == 1 && hints(app.main.contentView) == 0)
  try press(.keyUp, 1.1)
  #expect(quits == 0)
  try press(.keyDown, 2.5)
  #expect(quits == 1)
}

@Test(arguments: [false, true]) @MainActor func aNarrowStartKeepsThePaneThatWasInView(shownEarly: Bool) throws {
  let w = Workspace(FixtureServer(sample: true), Preferences(), Tabs(), live: false)
  let window = ShownWindow(contentRect: NSRect(x: 0, y: 0, width: 1230, height: 820), styleMask: [.titled], backing: .buffered, defer: true)
  window.shown = shownEarly
  window.contentView = w
  var tabs = Tabs()
  let tab = tabs.insert(.split(UUID(), false, 0.5, .pane(.chat("a")), .pane(shell)))
  tabs.remember(shell, in: tab)
  w.tabs = try JSONDecoder().decode(Tabs.self, from: JSONEncoder().encode(tabs))
  var state = ShellState(projects: [Project(id: "trail", name: "trail-map", path: "/sample/trail-map")],
    chats: [Chat(id: "a", projectID: "trail", title: "Chat a", status: .idle, updatedAt: .now)])
  state.stale = shownEarly
  w.update(state)
  w.displayTab()
  w.layoutSubtreeIfNeeded()
  #expect(w.panes.values.filter { !$0.isHidden }.count == 2)
  w.setFrameSize(NSSize(width: 779, height: 820))
  w.needsLayout = true
  w.layoutSubtreeIfNeeded()
  window.shown = true
  state.stale = false
  w.update(state)
  w.needsLayout = true
  w.layoutSubtreeIfNeeded()
  #expect(w.selected == shell)
  #expect(w.panes[shell]?.isHidden == false && w.panes[.chat("a")]?.isHidden == true)
}

@Test @MainActor func theSearchPanelOpensEachPane() throws {
  let w = stage()
  w.connected = true
  let offered = w.workspaceSplitSurfaces
  #expect(offered.contains(.changes) && offered.contains(.files) && offered.contains(.terminal))
  func entry(_ surface: WorkspaceSplitSurface) throws -> Command {
    let entries = w.commandPaletteActions().filter { $0.group == "Actions" && $0.title == surface.title }
    #expect(entries.count == 1)
    return try #require(entries.first)
  }
  for surface in offered { _ = try entry(surface) }
  try entry(.files).run()
  #expect(w.isWorkspaceSplitOpen(.files))
  w.focus(.chat("a"))
  try entry(.files).run()
  #expect(w.isWorkspaceSplitOpen(.files) && w.selected?.dockSurface == .files)
  try entry(.terminal).run()
  #expect(w.isWorkspaceSplitOpen(.terminal))
  let other = Chat(id: "beside", projectID: "trail", title: "Another chat", status: .idle, updatedAt: .now)
  w.update(.init(projects: w.shell.projects, chats: w.shell.chats + [other]))
  w.focus(.chat("a"))
  let beside = try #require(w.commandPaletteActions().first { $0.title == "Open beside..." }?.next?())
  let otherChat = try #require(beside.commands.first { $0.group == "Chats" && $0.title == other.title })
  let tab = w.tabs.active
  otherChat.run()
  #expect(w.tabs.active == tab && w.leaves.contains(.chat("a")) && w.leaves.contains(.chat(other.id)))
}

@Test @MainActor func theDatabasePaneHasOneNameEverywhere() throws {
  let app = Application(server: FixtureServer(sample: true), live: false)
  let w = app.workspace
  w.setFrameSize(NSSize(width: 1440, height: 900))
  w.update(.init(projects: [Project(id: "trail", name: "trail-map", path: "/sample/trail-map")],
    chats: [Chat(id: "a", projectID: "trail", title: "Fix the distance function", status: .idle, updatedAt: .now)]))
  w.open("a")
  w.connected = true
  let entries = w.commandPaletteActions().filter {
    ["FoxDB", "Ready check", "Open Fox", "Memory"].contains($0.title)
  }
  #expect(entries.map(\.title) == ["FoxDB"])
  let terms = try #require(entries.first).searchTerms
  for word in ["ready", "check", "callers", "tests", "graph", "memory", "fox"] { #expect(terms.contains(word), "\(word)") }
  #expect(w.workspaceSplitMenu().items.map(\.title).contains("FoxDB"))
  #expect(w.splitMenu().items.map(\.title).contains("FoxDB"))
  #expect(w.workspaceShortcuts[.ready]?.title == "FoxDB")
  #expect(PinnedChatPane.ready.title == "FoxDB")
  #expect(w.commands.contains { $0.title == "Pin FoxDB to Toolbar" })
  #expect(!w.foxPanelOpen)
  w.inspectDatabase()
  #expect(w.foxPanelOpen && w.inspector?.titleLabel.stringValue == "FoxDB")
  let pane = Pane.dock(.ready, "a")
  #expect(w.paneTitle(pane) == "FoxDB")
}

@Test func aSavedDatabasePaneStillOpens() throws {
  #expect(try JSONDecoder().decode([WorkspaceSplitSurface].self, from: Data(#"["Ready check"]"#.utf8)) == [.ready])
}

@Test @MainActor func aNewChatWithAProjectOffersThePanesOfTheProject() throws {
  for surface in [WorkspaceSplitSurface.ready, .changes, .files] {
    let w = stage()
    w.connected = true
    w.newChat("trail")
    w.layoutSubtreeIfNeeded()
    let draft = try #require(w.draftWithProject?.id)
    let entries = w.commandPaletteActions().filter { $0.group == "Actions" && $0.title == surface.title }
    #expect(entries.count == 1)
    try #require(entries.first).run()
    w.layoutSubtreeIfNeeded()
    #expect(w.leaves == [.chat(draft), .dock(surface, draft)])
    #expect(w.inspector?.chat == draft)
  }
  let w = stage()
  w.connected = true
  w.newChat()
  w.focused?.draft.newChat?.projectID = nil
  #expect(w.draftWithProject == nil)
  #expect(!w.commandPaletteActions().contains { $0.title == WorkspaceSplitSurface.ready.title })
}

@Test(.enabled(if: ComputerServer.node != nil), .timeLimit(.minutes(1))) func aNewChatReadsTheFolderOfItsProject() async throws {
  let fake = try await ComputerServer("home", "Home")
  defer { fake.stop() }
  let server = try fake.client()
  let list = Task { for try await _ in server.shell() {} }
  defer { list.cancel() }
  for _ in 0..<200 where await server.directory("chat-1") == nil { try await Task.sleep(for: .milliseconds(25)) }
  server.draftFolders.withLock { $0 = ["draft": "/sample/trail-map-copy", "chat-1": "/sample/other"] }
  #expect(await server.directory("draft") == "/sample/trail-map-copy")
  #expect(await server.directory("chat-1") == "/sample/trail-map")
  let asks = Task {
    _ = try? await server.readiness("trail", "draft")
    _ = try? await server.readiness("trail", "chat-1")
  }
  defer { asks.cancel() }
  var sent = [[String: Any]]()
  for _ in 0..<200 where sent.count < 2 {
    try await Task.sleep(for: .milliseconds(25))
    sent = try await fake.requests("fox.ready")
  }
  #expect(sent.map { $0["threadId"] as? String } == [nil, "chat-1"])
}
