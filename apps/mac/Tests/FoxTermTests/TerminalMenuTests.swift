import AppKit
import Testing

@testable import FoxKit
@testable import FoxTerm

/// A terminal that is open on two devices.
private actor TwoDevices: TerminalMessageSession, GridSession {
  nonisolated let pipe = AsyncThrowingStream<GridEvent, Error>.makeStream()
  nonisolated let sent = AsyncStream<String>.makeStream()
  let refuses: Bool
  init(_ text: String, size: TerminalSize, refuses: Bool = false) {
    self.refuses = refuses
    pipe.continuation.yield(.size(size))
    pipe.continuation.yield(.terminal(.snapshot(Data(text.utf8))))
  }
  nonisolated func events() -> AsyncThrowingStream<TerminalEvent, Error> { AsyncThrowingStream { $0.finish() } }
  nonisolated func gridEvents() -> AsyncThrowingStream<GridEvent, Error> { pipe.stream }
  func write(_ bytes: Data) async throws { sent.continuation.yield(String(decoding: bytes, as: UTF8.self)) }
  func reply(_ bytes: Data) async throws {}
  func resize(_ size: TerminalSize) async throws {}
  func takeOver(_ size: TerminalSize) async throws {
    sent.continuation.yield("take \(size.cols)")
    if refuses { throw FoxClientError.disconnected }
    pipe.continuation.yield(.size(size))
  }
  func messageTarget() -> TerminalMessageTarget? { .init(pid: 1, generation: "one", foreground: true, foregroundPid: 2) }
  func writeMessage(_ bytes: Data, submit: Bool, target: TerminalMessageTarget) async throws {}
}

@Suite(.serialized) @MainActor struct TerminalMenuTests {
  private func stage(_ text: String = "", cols: Int? = nil, refuses: Bool = false) async throws -> (TerminalView, TwoDevices, NSWindow) {
    NSApplication.shared.setActivationPolicy(.prohibited)
    let view = TerminalView(frame: NSRect(x: 0, y: 0, width: 720, height: 380))
    let window = NSWindow(contentRect: view.frame, styleMask: [.titled], backing: .buffered, defer: true)
    window.isReleasedWhenClosed = false
    window.contentView = view
    view.clipboard = NSPasteboard(name: .init("fox-test-" + UUID().uuidString))
    view.clipboard.clearContents()
    let size = TerminalSize(cols: cols ?? view.terminalSize.cols, rows: view.terminalSize.rows)
    let session = TwoDevices(text, size: size, refuses: refuses)
    var conflicts = 0
    view.onGridConflict = { _ in conflicts += 1 }
    view.connect(session)
    for _ in 0..<200 where conflicts < 2 { try await Task.sleep(for: .milliseconds(5)) }
    for _ in 0..<40 where !text.isEmpty && (view.accessibilityValue() as? String ?? "").isEmpty { try await Task.sleep(for: .milliseconds(5)) }
    return (view, session, window)
  }
  private func menu(_ view: TerminalView, row: Int = 0) throws -> NSMenu {
    let point = view.convert(NSPoint(x: 20, y: CGFloat(row) * 19 + 8), to: nil)
    let event = try #require(NSEvent.mouseEvent(with: .rightMouseDown, location: point, modifierFlags: [],
      timestamp: 0, windowNumber: view.window?.windowNumber ?? 0, context: nil, eventNumber: 0, clickCount: 1, pressure: 1))
    return try #require(view.menu(for: event))
  }
  private func press(_ menu: NSMenu, _ title: String) throws {
    let item = try #require(menu.items.first { $0.title == title })
    #expect(item.isEnabled)
    _ = (item.target as? NSObject)?.perform(item.action, with: item)
  }

  @Test func theMenuStartsANewMessage() async throws {
    let (view, _, window) = try await stage()
    defer { view.disconnect(); window.close() }
    #expect(!view.hasRecoverableInput)
    try press(menu(view), "Write message")
    for _ in 0..<200 where !view.subviews.contains(where: { $0 is TerminalMessageEditor }) { try await Task.sleep(for: .milliseconds(5)) }
    #expect(view.subviews.contains { $0 is TerminalMessageEditor })
  }

  @Test(.timeLimit(.minutes(1))) func plainTextFromTheClipboardGoesIntoTheTerminal() async throws {
    let (view, session, window) = try await stage()
    defer { view.disconnect(); window.close() }
    view.clipboard.setString("git status", forType: .string)
    try press(menu(view), "Paste")
    var sent = session.sent.stream.makeAsyncIterator()
    #expect(await sent.next() == "git status")
  }

  @Test func aCommandCopiesItsOutputAndGoesToTheChat() async throws {
    let text = "\u{1b}]133;A\u{7}$ \u{1b}]133;B\u{7}git status\r\n\u{1b}]133;C\u{7} M distance.ts\r\n\u{1b}]133;D;0\u{7}\u{1b}]133;A\u{7}$ "
    let (view, _, window) = try await stage(text)
    defer { view.disconnect(); window.close() }
    view.commandMarks = true
    var added = [String]()
    view.onAddToChat = { words, _ in added.append(words) }
    try press(menu(view), "Copy command output")
    #expect(view.clipboard.string(forType: .string) == "M distance.ts")
    try press(menu(view), "Send command to chat")
    #expect(added == ["git status\nM distance.ts"])
    #expect(try !menu(view).items.contains { $0.title == "Add to chat" })
    view.selectAll(nil)
    try press(menu(view), "Add to chat")
    #expect(added.count == 2 && added.last?.contains("git status") == true)
  }

  @Test(.timeLimit(.minutes(1))) func aRefusedSizeIsSaid() async throws {
    let (view, session, window) = try await stage(cols: 200, refuses: true)
    defer { view.disconnect(); window.close() }
    let refused = AsyncStream<Void>.makeStream()
    view.onSizeRefused = { refused.continuation.yield() }
    view.onError = { _ in Issue.record("A refused size is no end of the terminal") }
    view.useMySize(nil)
    var answers = refused.stream.makeAsyncIterator(), sent = session.sent.stream.makeAsyncIterator()
    _ = await answers.next()
    #expect(await sent.next() == "take \(view.terminalSize.cols)")
  }

  @Test func aTallerLineHoldsFewerRowsAndKeepsTheLetters() throws {
    let view = TerminalView(frame: NSRect(x: 0, y: 0, width: 720, height: 380))
    let rows = view.terminalSize.rows
    view.setTypography(family: "Menlo", size: 14, lineHeight: 150)
    #expect(view.terminalSize.rows < rows && view.lineHeight == 150)
    view.setTypography(family: "Menlo", size: 14)
    #expect(view.terminalSize.rows == rows)
    let screen = Screen(cols: 10, rows: 2)
    screen.feed(Data("a│".utf8))
    screen.update()
    var viewport = Viewport()
    viewport.lineStretch = 2
    let glyphs = viewport.paints(DisplayFrame(screen)).filter { $0.glyph != nil }
    let letter = try #require(glyphs.first { $0.glyph?.text == "a" }), line = try #require(glyphs.first { $0.glyph?.text == "│" })
    #expect(letter.rect.y == 9.5 && letter.rect.w == 19)
    #expect(line.rect.y == 0 && line.rect.w == 38)
  }

  @Test func theScrollSpeedChangesTheWay() async throws {
    func way(_ speed: Double) async throws -> Double {
      let (view, _, window) = try await stage((0..<200).map { "line \($0)" }.joined(separator: "\r\n"))
      defer { view.disconnect(); window.close() }
      for _ in 0..<200 where view.scrollback == nil { try await Task.sleep(for: .milliseconds(5)) }
      let before = try #require(view.scrollback?.position)
      view.scrollSpeed = speed
      let wheel = try #require(CGEvent(scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 1, wheel1: 100, wheel2: 0, wheel3: 0))
      view.scrollWheel(with: try #require(NSEvent(cgEvent: wheel)))
      return before - (view.scrollback?.position ?? before)
    }
    let normal = try await way(1), fast = try await way(3)
    #expect(normal > 0 && fast > normal * 2)
  }
}
