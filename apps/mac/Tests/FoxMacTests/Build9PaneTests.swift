import AppKit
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
