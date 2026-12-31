import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

@MainActor private func every<T>(_ type: T.Type, in view: NSView) -> [T] {
  ((view as? T).map { [$0] } ?? []) + view.subviews.flatMap { every(type, in: $0) }
}

private actor ReadServer: FoxServer {
  let fixture = FixtureServer()
  var reads = [String]()
  func send(_ command: FoxCommand) async throws {
    if case .markRead(let id, let read) = command { reads.append("\(id) \(read)") }
  }
  nonisolated func connection() -> AsyncStream<ConnectionState> { fixture.connection() }
  nonisolated func shell() -> AsyncThrowingStream<ShellState, Error> { fixture.shell() }
  nonisolated func chat(_ id: ChatID) -> AsyncThrowingStream<ChatUpdate, Error> { AsyncThrowingStream { _ in } }
  func providers() async throws -> [Provider] { [] }
  func folders(_ path: String) async throws -> [ServerFolder] { [] }
  nonisolated func terminals() -> AsyncThrowingStream<[TerminalInfo], Error> { fixture.terminals() }
  nonisolated func terminal(_ ref: TerminalRef, size: TerminalSize) -> any TerminalSession { fixture.terminal(ref, size: size) }
}

private final class FrontWindow: NSWindow {
  var front = true
  override var isKeyWindow: Bool { front }
}

@Suite(.serialized) @MainActor struct LiveFaultTests {
  private func edit() throws -> ChatMessage {
    let json = #"""
      {"id":"file","type":"file_change","status":"completed","fileName":"/sample/invoice.js","additions":23,"deletions":0,
       "changes":[{"operation":"add","path":"/sample/invoice.js"},{"operation":"add","path":"/sample/invoice.test.js"}]}
      """#
    return try #require(JSONDecoder().decode(WireItem.self, from: Data(json.utf8)).row)
  }

  private func proof() throws -> TranscriptProof {
    var proof = TranscriptProof()
    proof.record(try edit())
    proof.record(LookFixture.command("check", "node --test", at: 2, run: "run"))
    return proof
  }

  private func rows(_ count: Int) -> [ChatMessage] {
    (0..<count).flatMap { n -> [ChatMessage] in
      var answer = ChatMessage(id: "answer-\(n)", role: .assistant, text: "Answer \(n)\n\nA second line.\n\nA third line.",
        createdAt: LookFixture.start.addingTimeInterval(Double(n * 60 + 9)), runID: "run-\(n)")
      answer.runState = "completed"
      answer.runCompletedAt = answer.createdAt
      return [LookFixture.user("ask-\(n)", "Question \(n)", at: Double(n * 60), run: "run-\(n)"), answer]
    }
  }

  @Test func resultLineCountsEveryFileOfOneChange() throws {
    let proof = try proof()
    #expect(proof.files == ["/sample/invoice.js", "/sample/invoice.test.js"])
    let card = proof.view(style: Style(Preferences()), width: 600, expanded: false, toggle: {})
    let words = every(NSTextField.self, in: card).map(\.stringValue)
    #expect(words.contains("2 files") && words.contains("+23"), "\(words)")
  }

  @Test(arguments: [186, 240, 600]) func resultLineShowsItsWordsFirst(_ width: CGFloat) throws {
    let card = try proof().view(style: Style(Preferences()), width: width, expanded: false, toggle: {})
    card.layoutSubtreeIfNeeded()
    let name = try #require(every(NSTextField.self, in: card).first { $0.stringValue == "Tests passed" })
    #expect(name.frame.width >= ceil(name.intrinsicContentSize.width) + 6)
    let shown = every(NSTextField.self, in: card).filter { !$0.isHidden && !$0.stringValue.isEmpty }.map(\.frame)
    for (index, frame) in shown.enumerated() {
      #expect(shown[(index + 1)...].allSatisfy { !$0.intersects(frame) })
    }
  }

  @Test func everyNumberOfAListStartsItsTextAtOnePlace() throws {
    let list = (1...12).map { "\($0). Idea \($0)" }.joined(separator: "\n")
    let text = Style(Preferences()).rich(ChatMessage(id: "list", role: .assistant, text: list + "\n\nWords.\n\n1. Short", createdAt: .now))
    var indents = [CGFloat]()
    text.enumerateAttribute(.paragraphStyle, in: NSRange(location: 0, length: text.length)) { value, range, _ in
      guard (text.string as NSString).substring(with: range).contains("\t"), let style = value as? NSParagraphStyle else { return }
      indents.append(style.headIndent)
      #expect(style.tabStops.first?.location == style.headIndent)
    }
    #expect(Set(indents.dropLast()).count == 1, "\(indents)")
    #expect(indents.last == Measures.listIndent)
  }

  @Test func emptyChangesSaySoAndTheHeaderCountsTheSame() async throws {
    let server = LandingServer([:])
    let window = LookFixture.Window(contentRect: NSRect(x: 0, y: 0, width: 1000, height: 700),
      styleMask: .borderless, backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    defer { window.close() }
    let workspace = Application(server: server, live: false, window: window).workspace
    let project = Project(id: "trail", name: "trail-map", path: "/sample/trail-map")
    let chat = Chat(id: "chat", projectID: project.id, title: "Trail labels", status: .idle, updatedAt: .now)
    var branch = 2
    workspace.sidebarChangesRead = { _ in branch }
    workspace.update(.init(projects: [project], chats: [chat]))
    workspace.open(chat.id)
    workspace.updateChromeChanges(for: chat.id)
    await workspace.changesTask?.value
    #expect(workspace.chromeChangesCount == 2)
    let panel = Inspector("Changes", chat.id, server, workspace)
    panel.showingChanges = true
    panel.frame = NSRect(x: 0, y: 0, width: 460, height: 600)
    branch = 0
    panel.setScope(.branch)
    await panel.previewTask?.value
    panel.layoutSubtreeIfNeeded()
    #expect(panel.status.stringValue == "No net changes in this selection.")
    let above = try #require(panel.subviews.firstIndex(of: panel.status))
    let below = try #require(panel.subviews.firstIndex(of: panel.inlineDiff))
    #expect(!panel.status.isHidden && above > below)
    await workspace.changesTask?.value
    #expect(workspace.chromeChangesCount == 0)
    server.patches = ChangesBarTests.samples
    branch = 5
    panel.reload()
    await panel.previewTask?.value
    await workspace.changesTask?.value
    #expect(workspace.chromeChangesCount == 5)
  }

  @Test func aResultInFrontIsReadUntilThePersonMarksItUnread() async throws {
    let server = ReadServer()
    let window = FrontWindow(contentRect: NSRect(x: 0, y: 0, width: 900, height: 700),
      styleMask: .borderless, backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    defer { window.close() }
    let workspace = Workspace(server, Preferences(), Tabs(), live: true)
    window.contentView = workspace
    workspace.connected = true
    let project = Project(id: "trail", name: "trail-map", path: "/sample/trail-map")
    var chat = Chat(id: "chat", projectID: project.id, title: "Trail labels", status: .working, updatedAt: .now)
    func show() async throws {
      workspace.update(.init(projects: [project], chats: [chat]))
      try await Task.sleep(for: .milliseconds(40))
    }
    try await show()
    workspace.open(chat.id)
    chat.status = .done
    chat.unread = true
    chat.resultAt = .now
    try await show()
    #expect(await server.reads == ["chat true"])
    chat.unread = false
    try await show()
    workspace.markUnread(chat.id)
    chat.unread = true
    try await show()
    try await show()
    #expect(await server.reads == ["chat true", "chat false"])
    window.front = false
    chat.unread = false
    try await show()
    chat.unread = true
    chat.resultAt = .now.addingTimeInterval(5)
    try await show()
    #expect(await server.reads.count == 2)
    window.front = true
    try await show()
    #expect(await server.reads == ["chat true", "chat false", "chat true"])
  }

  @Test(arguments: [420, 1000]) func aCutLineFadesAboveTheBox(_ width: CGFloat) throws {
    let box = try MessageBox(width: width, height: 420)
    defer { box.window.close() }
    let view = box.chat.transcript
    view.accept(.snapshot(rows(30)))
    view.scrollToMessage("ask-10")
    box.settle()
    let fade = try #require(view.subviews.first { String(describing: type(of: $0)) == "EdgeFade" })
    #expect(!fade.isHidden && fade.frame.maxY <= view.bounds.maxY && fade.frame.height > 20)
    #expect(abs(fade.frame.maxY - (view.bounds.maxY - view.jumpRoom)) < 1)
    let rep = try #require(fade.bitmapImageRepForCachingDisplay(in: fade.bounds))
    fade.cacheDisplay(in: fade.bounds, to: rep)
    #expect(try #require(rep.colorAt(x: 9, y: 1)).alphaComponent < 0.1)
    #expect(try #require(rep.colorAt(x: 9, y: rep.pixelsHigh - 2)).alphaComponent > 0.9)
    #expect(fade.hitTest(NSPoint(x: fade.frame.midX, y: fade.frame.midY)) == nil)
    view.scrollToEnd()
    box.settle()
    #expect(fade.isHidden)
  }

  @Test(arguments: [0, 3, 25]) func aChatComesBackAtItsPlaceAfterARestart(_ question: Int) throws {
    let box = try MessageBox(width: 1000, height: 600)
    defer { box.window.close() }
    let old = box.chat.transcript
    old.accept(.snapshot(rows(30)))
    box.settle()
    old.scrollToMessage("ask-\(question)")
    box.settle()
    let place = try #require(old.screenPosition(of: "ask-\(question)"))
    #expect(!old.following)
    let screen = try JSONDecoder().decode(LastScreen.self,
      from: JSONEncoder().encode(LastScreen(box.workspace, machine: "Sample")))
    let next = try MessageBox(width: 1000, height: 600)
    defer { next.window.close() }
    next.workspace.lastScreen = screen
    let chat = next.workspace.conversation(box.chat.id)
    chat.frame = box.chat.frame
    chat.layoutSubtreeIfNeeded()
    let view = chat.transcript
    #expect(try abs(#require(view.screenPosition(of: "ask-\(question)")) - place) < 2)
    view.accept(.snapshot(rows(30)))
    chat.layoutSubtreeIfNeeded()
    #expect(try abs(#require(view.screenPosition(of: "ask-\(question)")) - place) < 2)
    #expect(!view.following)
  }

  @Test(arguments: [186, 230, 320]) func aNarrowBoxKeepsTheAgent(_ width: CGFloat) throws {
    let box = try MessageBox(width: 1000, height: 600)
    defer { box.window.close() }
    let chat = box.chat
    chat.frame.size.width = width + 24
    chat.needsLayout = true
    chat.layoutSubtreeIfNeeded()
    let model = chat.modelControl.frame
    #expect(!chat.modelControl.isHidden && chat.modelControl.image != nil)
    #expect(model.width >= 24 && model.minX >= chat.attach.frame.maxX, "\(model) \(chat.composer.frame)")
    #expect(!chat.permission.isHidden && model.maxX <= chat.permission.frame.minX)
  }

  @Test(.enabled(if: ProcessInfo.processInfo.environment["FOX_FAULT_PICTURES"] != nil))
  func pictures() async throws {
    let root = URL(filePath: try #require(ProcessInfo.processInfo.environment["FOX_FAULT_PICTURES"]))
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    func save(_ view: NSView, _ name: String) throws {
      view.layoutSubtreeIfNeeded()
      let rep = try #require(view.bitmapImageRepForCachingDisplay(in: view.bounds))
      view.cacheDisplay(in: view.bounds, to: rep)
      try #require(rep.representation(using: .png, properties: [:])).write(to: root.appending(path: name + ".png"))
    }
    for name in ["light", "dark", "terminal"] {
      var preferences = Preferences()
      preferences.mode = name == "light" ? .light : .dark
      if name == "terminal" { preferences.appLook = .terminal }
      for width in [CGFloat(520), 1000] {
        let box = try MessageBox(preferences, width: width, height: 640)
        defer { box.window.close() }
        var file = try edit()
        file.runID = "run"
        let list = (1...12).map { "\($0). Idea \($0) for the next step of the invoice" }.joined(separator: "\n")
        var answer = ChatMessage(id: "answer", role: .assistant, text: "Ideas for next steps:\n\n" + list, createdAt: .now, runID: "run")
        answer.runState = "completed"
        answer.runCompletedAt = .now
        box.chat.acceptChatUpdate(.snapshot([LookFixture.user("ask", "Create the invoice files", run: "run"), file,
          LookFixture.command("check", "node --test", at: 2, run: "run"), answer]))
        box.settle()
        box.chat.transcript.scrollToEnd()
        try save(box.workspace, "\(name)-\(Int(width))-end")
        box.chat.transcript.scrollToMessage("ask")
        try save(box.workspace, "\(name)-\(Int(width))-top")
        if width == 1000 {
          box.chat.transcript.scrollToEnd()
          box.chat.frame.size.width = 210
          try save(box.chat, "\(name)-narrow")
        }
      }
      let window = LookFixture.Window(contentRect: NSRect(x: 0, y: 0, width: 460, height: 400),
        styleMask: .borderless, backing: .buffered, defer: false)
      window.isReleasedWhenClosed = false
      defer { window.close() }
      let server = LandingServer([:])
      let workspace = Application(server: server, live: false, window: window).workspace
      workspace.apply(preferences)
      let panel = Inspector("Changes", "distance", server, workspace)
      panel.showingChanges = true
      panel.frame = NSRect(x: 0, y: 0, width: 460, height: 400)
      panel.setScope(.branch)
      await panel.previewTask?.value
      try save(panel, "\(name)-changes")
    }
  }
}
