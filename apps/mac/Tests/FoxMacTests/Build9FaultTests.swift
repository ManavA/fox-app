import AppKit
import FoxKit
import FoxTerm
import Testing

@testable import FoxKit
@testable import FoxMac

@MainActor private func every<T>(_ type: T.Type, in view: NSView) -> [T] {
  ((view as? T).map { [$0] } ?? []) + view.subviews.flatMap { every(type, in: $0) }
}

private let trail = Project(id: "trail", name: "trail-map", path: "/projects/trail-map")
private let notes = Project(id: "notes", name: "field-notes", path: "/projects/field-notes")

private func sampleChat(_ id: String, _ title: String = "Plan the route", _ status: ChatStatus = .idle) -> Chat {
  Chat(id: id, projectID: trail.id, title: title, status: status, updatedAt: .now)
}

@MainActor private func opened(_ server: any FoxServer = FixtureServer(), width: CGFloat = 1000,
  chats: [Chat] = [sampleChat("chat")]) throws -> (Application, Conversation) {
  _ = NSApplication.shared
  let app = Application(server: server, live: false)
  app.main.setContentSize(NSSize(width: width, height: 760))
  app.workspace.update(.init(projects: [trail, notes], chats: chats))
  app.workspace.open(chats[0].id)
  let chat = try #require(app.workspace.focused)
  app.workspace.layoutSubtreeIfNeeded()
  return (app, chat)
}

private actor Recorder: FoxServer {
  let fixture = FixtureServer()
  var commands = [FoxCommand]()
  func send(_ command: FoxCommand) async throws {
    commands.append(command)
    if case .approve(_, _, _, let feedback?) = command, !feedback.isEmpty { throw FoxClientError.rejected("feedback") }
  }
  nonisolated func connection() -> AsyncStream<ConnectionState> { fixture.connection() }
  nonisolated func shell() -> AsyncThrowingStream<ShellState, Error> { fixture.shell() }
  nonisolated func chat(_ id: ChatID) -> AsyncThrowingStream<ChatUpdate, Error> { fixture.chat(id) }
  func providers() async throws -> [Provider] { await fixture.providers() }
  func folders(_ path: String) async throws -> [ServerFolder] { await fixture.folders(path) }
  nonisolated func terminals() -> AsyncThrowingStream<[TerminalInfo], Error> { fixture.terminals() }
  nonisolated func terminal(_ ref: TerminalRef, size: TerminalSize) -> any TerminalSession { fixture.terminal(ref, size: size) }
}

private actor KeySession: TerminalSession {
  var bytes = Data()
  nonisolated func events() -> AsyncThrowingStream<TerminalEvent, Error> {
    AsyncThrowingStream { $0.yield(.snapshot(Data("ready".utf8))) }
  }
  func write(_ data: Data) async throws { bytes.append(data) }
  func resize(_ size: TerminalSize) async throws {}
}

@Test @MainActor func fault02TerminalTakesEveryKeyThatIsNotACommand() async throws {
  let (app, _) = try opened()
  defer { app.main.close() }
  let workspace = app.workspace
  let pane = Pane.terminal("chat", "term-1")
  workspace.tabs.insert(.pane(pane))
  workspace.displayTab()
  workspace.layoutSubtreeIfNeeded()
  let terminal = try #require(workspace.panes[pane]?.content as? TerminalView)
  terminal.canWrite = { true }
  let session = KeySession()
  terminal.connect(session)
  #expect(app.main.makeFirstResponder(terminal))
  var expected = Data()
  let keys: [(String, UInt16, NSEvent.ModifierFlags, [UInt8])] = [
    ("\u{1b}", 53, [], [27]), ("c", 8, .control, [3]), ("d", 2, .control, [4]), ("l", 37, .control, [12]),
    ("\t", 48, [], [9]),
  ]
  for (text, code, flags, bytes) in keys {
    let event = try pressKey(text, code: code, flags: flags, in: app.main)
    #expect(app.main.performKeyEquivalent(with: event), "key \(code)")
    expected += Data(bytes)
    for _ in 0..<40 where await session.bytes != expected { try await Task.sleep(for: .milliseconds(25)) }
    #expect(await session.bytes == expected, "key \(code)")
  }
  app.installMenus()
  defer { NSApp.mainMenu = nil }
  let menu = try #require(NSApp.mainMenu)
  let up = String(UnicodeScalar(NSUpArrowFunctionKey)!)
  let page = String(UnicodeScalar(NSPageUpFunctionKey)!)
  for (text, code, flags) in [("\r", UInt16(36), NSEvent.ModifierFlags.control), (up, 126, .option), (page, 116, [])] {
    let event = try pressKey(text, code: code, flags: flags, in: app.main)
    #expect(app.main.performKeyEquivalent(with: event), "key \(code)")
    #expect(!menu.performKeyEquivalent(with: event), "menu key \(code)")
  }
}

@Test @MainActor func fault04CloseTabWithTheMouse() throws {
  let (app, _) = try opened(chats: [sampleChat("chat"), sampleChat("other")])
  defer { app.main.close() }
  app.workspace.open("other")
  #expect(app.workspace.tabs.ids.count == 2)
  let click = try #require(NSEvent.mouseEvent(with: .leftMouseUp, location: .zero, modifierFlags: [], timestamp: 0,
    windowNumber: 0, context: nil, eventNumber: 0, clickCount: 1, pressure: 0))
  let getter = try #require(class_getInstanceMethod(NSApplication.self, #selector(getter: NSApplication.currentEvent)))
  let current: @convention(block) (NSApplication) -> NSEvent? = { _ in click }
  let original = method_setImplementation(getter, imp_implementationWithBlock(current))
  defer { method_setImplementation(getter, original) }
  try #require(app.workspace.commands.first { $0.title == "Close Tab" }).run()
  #expect(app.workspace.tabs.ids.count == 1)
}

private func approval(_ id: String) -> ChatMessage {
  ChatMessage(id: id, role: .question, text: "Run the check?", createdAt: .now, options: ["Decline"],
    requestID: id, state: .waiting, detail: .approval(prompt: "Run the check?", command: "make check",
      choices: [.init(decision: .accept, label: "Allow once", warning: nil, scope: nil),
        .init(decision: .decline, label: "Decline", warning: nil, scope: nil)], decision: nil))
}

@Test @MainActor func fault05DeclineWithTextInTheField() async throws {
  let server = Recorder()
  let (app, chat) = try opened(server)
  defer { app.main.close() }
  chat.acceptChatUpdate(.snapshot([approval("request")]))
  chat.draft.text = "Use the short check."
  chat.refresh()
  #expect(chat.hint.stringValue == "Send a message to decline and redirect the agent")
  chat.submit()
  for _ in 0..<60 where await server.commands.count < 2 { try await Task.sleep(for: .milliseconds(20)) }
  let sent = await server.commands
  try #require(sent.count == 2)
  guard case .approve(_, _, .decline, nil) = sent[0], case .deliver(_, let text, _, _, _, _) = sent[1] else {
    Issue.record("Wrong order: \(sent)")
    return
  }
  #expect(text == "Use the short check.")
}

@Test @MainActor func fault05DeclineButtonKeepsTheText() async throws {
  let server = Recorder()
  let (app, chat) = try opened(server)
  defer { app.main.close() }
  chat.acceptChatUpdate(.snapshot([approval("request")]))
  chat.draft.text = "Half a thought"
  chat.refresh()
  chat.composerRequest.approveRequest(.decline)
  for _ in 0..<60 where await server.commands.isEmpty { try await Task.sleep(for: .milliseconds(20)) }
  guard case .approve(_, _, .decline, nil) = await server.commands.first else {
    Issue.record("The decision carries text")
    return
  }
  #expect(chat.draft.text == "Half a thought")
}

private func longChat() -> [ChatMessage] {
  (0..<80).map { ChatMessage(id: "row-\($0)", role: $0 % 2 == 0 ? .user : .assistant,
    text: "Step \($0) of the walk along the ridge.", createdAt: .now.addingTimeInterval(Double($0) - 100)) }
}

@Test @MainActor func fault06SendingBringsTheEndIntoView() throws {
  let (app, chat) = try opened()
  defer { app.main.close() }
  chat.acceptChatUpdate(.snapshot(longChat()))
  chat.transcript.scrollToStart()
  #expect(!chat.transcript.following)
  chat.editor.string = "One more"
  chat.draft.text = "One more"
  chat.refresh()
  chat.submit()
  #expect(chat.transcript.following)
}

@Test @MainActor func fault07ErrorsStayInTheirChatAndPushNothing() throws {
  let (app, _) = try opened(chats: [sampleChat("chat"), sampleChat("other")])
  defer { app.main.close() }
  let workspace = app.workspace
  let top = workspace.canvas.frame.minY
  workspace.report("The change did not reach the server.")
  workspace.layoutSubtreeIfNeeded()
  #expect(workspace.canvas.frame.minY == top)
  #expect(!workspace.notice.isHidden)
  workspace.open("other")
  workspace.layoutSubtreeIfNeeded()
  #expect(workspace.notice.isHidden)
}

@Test @MainActor func fault08SendButtonFollowsTheSetting() throws {
  let (app, chat) = try opened()
  defer { app.main.close() }
  chat.activeRunID = "run"
  chat.working = true
  chat.draft.text = "Then the north side"
  chat.refresh()
  #expect(chat.send.accessibilityLabel() == "Steer message")
  chat.followUpBehavior = .queue
  chat.refresh()
  #expect(chat.send.accessibilityLabel() == "Queue message")
}

@Test @MainActor func fault09TerminalWithoutANameShowsItsFolder() throws {
  let id = "6f1f7a3e-3a55-4a0e-9d2e-2b0a0f1b8c11"
  let info = TerminalInfo(threadId: "chat", terminalId: id, cwd: "/projects/trail-map", label: id, status: "running")
  #expect(info.label == "trail-map")
}

private actor SizeServer: FoxServer {
  let fixture = FixtureServer()
  nonisolated let sizes = AsyncStream<TerminalSize>.makeStream()
  func send(_ command: FoxCommand) async throws { try await fixture.send(command) }
  nonisolated func connection() -> AsyncStream<ConnectionState> { AsyncStream { _ in } }
  nonisolated func shell() -> AsyncThrowingStream<ShellState, Error> { AsyncThrowingStream { _ in } }
  nonisolated func chat(_ id: ChatID) -> AsyncThrowingStream<ChatUpdate, Error> { AsyncThrowingStream { _ in } }
  func providers() async throws -> [Provider] { [] }
  func folders(_ path: String) async throws -> [ServerFolder] { [] }
  nonisolated func terminals() -> AsyncThrowingStream<[TerminalInfo], Error> { AsyncThrowingStream { _ in } }
  nonisolated func terminal(_ ref: TerminalRef, size: TerminalSize) -> any TerminalSession {
    sizes.continuation.yield(size)
    return fixture.terminal(ref, size: size)
  }
}

@Test @MainActor func fault09TerminalConnectsWithItsRealSize() async throws {
  _ = NSApplication.shared
  let server = SizeServer()
  let workspace = Workspace(server, Preferences(), Tabs(), live: true)
  let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1300, height: 900), styleMask: [.titled],
    backing: .buffered, defer: false)
  window.isReleasedWhenClosed = false
  defer { window.close() }
  window.contentView = workspace
  workspace.permissions = ["terminal:operate", "terminal:read"]
  workspace.update(.init(projects: [trail], chats: [sampleChat("chat")]))
  let pane = Pane.terminal("chat", "term-1")
  workspace.tabs.insert(.pane(pane))
  workspace.displayTab()
  workspace.layoutSubtreeIfNeeded()
  let view = try #require(workspace.panes[pane]?.content as? TerminalView)
  var sizes = server.sizes.stream.makeAsyncIterator()
  #expect(await sizes.next() == view.terminalSize)
}

@Test @MainActor func fault09FirstClickSelectsTheTab() throws {
  let (app, _) = try opened()
  defer { app.main.close() }
  let workspace = app.workspace
  let first = try #require(workspace.tabs.active)
  workspace.tabs.insert(.pane(.terminal("chat", "term-1")))
  let terminal = try #require(workspace.tabs.active)
  workspace.displayTab()
  workspace.selectTab(first)
  workspace.layoutSubtreeIfNeeded()
  let cell = try #require(workspace.tabCells[terminal])
  let point = cell.convert(NSPoint(x: cell.bounds.midX, y: cell.bounds.midY), to: nil)
  workspace.beginDrag(tab: terminal, pane: nil, at: point)
  workspace.trackDrag(at: NSPoint(x: point.x + 5, y: point.y))
  workspace.endDrag(at: NSPoint(x: point.x + 5, y: point.y))
  #expect(workspace.tabs.active == terminal)
}

@Test @MainActor func fault10SidebarMarksTheOpenTerminal() throws {
  let (app, _) = try opened()
  defer { app.main.close() }
  let workspace = app.workspace
  workspace.tabs.insert(.pane(.terminal("chat", "term-1")))
  workspace.displayTab()
  workspace.layoutSubtreeIfNeeded()
  let row = try #require(workspace.sidebar.entries.firstIndex { $0.terminalTab == workspace.tabs.active })
  let cell = try #require(workspace.sidebar.table.view(atColumn: 0, row: row, makeIfNecessary: true))
  #expect(every(SidebarAction.self, in: cell).first?.accessibilityValue() as? String == "Selected")
  #expect(workspace.sidebar.table.selectedRowIndexes.isEmpty)
}

@Test @MainActor func fault11PageKeysMoveTheConversation() throws {
  let (app, chat) = try opened()
  defer { app.main.close() }
  chat.acceptChatUpdate(.snapshot(longChat()))
  chat.transcript.scrollToEnd()
  let end = chat.transcript.contentView.bounds.minY
  #expect(end > 0)
  #expect(chat.handleEditorKey(try pressKey(String(UnicodeScalar(NSPageUpFunctionKey)!), code: 116, flags: [], in: app.main)))
  #expect(chat.transcript.contentView.bounds.minY < end)
  let above = chat.transcript.contentView.bounds.minY
  #expect(chat.handleEditorKey(try pressKey(String(UnicodeScalar(NSPageDownFunctionKey)!), code: 121, flags: [], in: app.main)))
  #expect(chat.transcript.contentView.bounds.minY > above)
  #expect(chat.handleEditorKey(try pressKey(String(UnicodeScalar(NSPageDownFunctionKey)!), code: 121, flags: [], in: app.main)))
  #expect(chat.transcript.following)
}

@Test @MainActor func fault12EscapeClosesSettings() throws {
  let (app, _) = try opened()
  defer { app.main.close() }
  let window = SettingsWindow(app.workspace)
  var closed = false
  let token = NotificationCenter.default.addObserver(forName: NSWindow.willCloseNotification, object: window, queue: nil) { _ in
    MainActor.assumeIsolated { closed = true }
  }
  defer { NotificationCenter.default.removeObserver(token) }
  window.settings.select(.appearance)
  _ = window.performKeyEquivalent(with: try pressKey("\u{1b}", code: 53, flags: [], in: window))
  #expect(closed)
}

@Test @MainActor func fault14ExactNameComesFirst() throws {
  let (app, _) = try opened(chats: [sampleChat("a", "Seeded chat 12"), sampleChat("b", "Seeded chat 2"),
    sampleChat("c", "Look at Seeded chat 2")])
  defer { app.main.close() }
  let workspace = app.workspace
  workspace.showCommandPalette()
  let palette = try #require(workspace.palette)
  palette.search?("Seeded chat 2")
  #expect(palette.choices.first?.title == "Seeded chat 2")
}

@Test @MainActor func fault18NarrowComposerKeepsTheModelNameFree() async throws {
  let (app, chat) = try opened(width: 700)
  defer { app.main.close() }
  chat.catalog = await FixtureServer().providers()
  app.connection(.waiting(retryAt: .now))
  chat.refresh()
  for width: CGFloat in [360, 420, 520, 700] {
    chat.frame.size.width = width
    chat.needsLayout = true
    chat.layoutSubtreeIfNeeded()
    #expect(chat.sendingStatus.isHidden || chat.sendingStatus.frame.maxX <= chat.modelControl.frame.minX, "width \(width)")
  }
}

@Test @MainActor func fault20TheGapInLongOutputHasAMark() throws {
  let output = (1...71).map { "line \($0)" }.joined(separator: "\n")
  let state = TranscriptOutputState()
  let card = MessageRow().outputCard(command: "make", output: output, style: Style(Preferences()),
    width: 500, state: state, resize: {})
  let text = try #require(every(NSTextView.self, in: card).first)
  let lines = text.string.components(separatedBy: "\n")
  #expect(lines[7] == "line 8" && lines[8] == "Show 56 more lines" && lines[9] == "line 65")
  let start = (text.string as NSString).range(of: lines[8]).location
  let link = try #require(text.textStorage?.attribute(.link, at: start, effectiveRange: nil))
  #expect(state.textView(text, clickedOnLink: link, at: start))
  #expect(state.allLines)
}

@Test @MainActor func fault22And23LostConnectionMovesNothing() throws {
  let (app, chat) = try opened(width: 1200)
  defer { app.main.close() }
  let workspace = app.workspace
  func frames() -> [NSRect] {
    workspace.needsLayout = true
    workspace.layoutSubtreeIfNeeded()
    return [workspace.split.isHidden ? .zero : workspace.split.frame, workspace.sidebar.frame, workspace.canvas.frame]
      + workspace.tabCells.values.map(\.frame)
  }
  let before = frames()
  #expect(before[0] != .zero)
  app.connection(.waiting(retryAt: .now))
  #expect(frames() == before)
  #expect(!workspace.split.isEnabled)
  #expect(chat.sendingStatus.isHidden)
  #expect(!chat.send.isEnabled)
  #expect(chat.send.toolTip == "Computer disconnected")
  let words = every(NSTextField.self, in: workspace.rail).filter { !$0.isHiddenOrHasHiddenAncestor }.map(\.stringValue)
  #expect(!words.contains { $0.hasPrefix("Offl") })
}

@Test @MainActor func anotherWaitingApprovalCanBeAnsweredFromTheTranscript() async throws {
  let server = Recorder()
  let (app, chat) = try opened(server)
  defer { app.main.close() }
  let first = LookFixture.approval("first", "make check", at: 1, run: "run")
  let second = LookFixture.approval("second", "make docs", at: 2, run: "run")
  chat.acceptChatUpdate(.snapshot([LookFixture.user("prompt", "Check the draft", at: 0, run: "run"), first, second]))
  chat.transcript.flush()
  app.workspace.layoutSubtreeIfNeeded()
  chat.transcript.scrollToEnd()
  #expect(chat.composerRequest.message?.id == first.id)
  let approve = try #require(every(ActionButton.self, in: chat.transcript).first { $0.title == "Approve" && !$0.isHiddenOrHasHiddenAncestor })
  approve.run?()
  approve.run?()
  for _ in 0..<60 where await server.commands.isEmpty { try await Task.sleep(for: .milliseconds(10)) }
  let sent = await server.commands
  #expect(sent.count == 1)
  guard case .approve(_, let requestID, .accept, nil)? = sent.first else {
    Issue.record("Expected approval for the second request.")
    return
  }
  #expect(requestID == second.id)
  #expect(chat.composerRequest.message?.id == first.id)
}
