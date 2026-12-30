import AppKit
import CryptoKit
import Foundation
import FoxKit
import FoxTerm
import Testing

@testable import FoxMac

@Test func preserveSelection() throws {
  var tabs = Tabs()
  for name in ["one", "two", "three"] { tabs.open(name) }
  tabs.move("three", to: 0)
  let saved = try JSONEncoder().encode(tabs)
  tabs = try JSONDecoder().decode(Tabs.self, from: saved)
  #expect(tabs.ids == ["three", "one", "two"])
  #expect(tabs.active == "three")
  tabs.close("three")
  #expect(tabs.active == "one")
}

@Test @MainActor func longConversation() async throws {
  NSApplication.shared.setActivationPolicy(.prohibited)
  let server = FixtureServer()
  var shell = server.shell().makeAsyncIterator()
  let state = try #require(try await shell.next())
  let first = try #require(state.chats.first)
  var chat = server.chat(first.id).makeAsyncIterator()
  guard case .snapshot(let rows) = try await chat.next() else {
    Issue.record("Missing conversation")
    return
  }
  let app = Application(server: server, live: false)
  let workspace = app.workspace
  workspace.update(state)
  workspace.layoutSubtreeIfNeeded()
  let transcript = try #require(workspace.primary?.transcript)
  transcript.accept(.snapshot(rows))
  #expect(transcript.items.count >= 5000)
  #expect((1..<40).contains(transcript.mounted))
  app.main.setContentSize(NSSize(width: 700, height: 620))
  workspace.showPanel(.chat(state.chats[1].id))
  workspace.layoutSubtreeIfNeeded()
  #expect(transcript.following)
  let secondary = try #require(workspace.secondary)
  let primary = try #require(workspace.primary)
  #expect(
    !secondary.convert(secondary.bounds, to: workspace).intersects(
      primary.convert(primary.bounds, to: workspace)))
  transcript.contentView.scroll(to: NSPoint(x: 0, y: 2000))
  let before = transcript.contentView.bounds.minY
  var row = try #require(rows.last(where: { $0.role == .assistant }))
  row.streaming = true
  for i in 0..<2000 {
    row.text = "Tile " + String(i)
    transcript.accept(.upsert(row))
  }
  transcript.flush()
  #expect(transcript.contentView.bounds.minY == before)
  #expect(transcript.items.first(where: { $0.id == row.id })?.text == "Tile 1999")
  #expect((1..<40).contains(transcript.mounted))
}

@Test @MainActor func draftsAndQuestions() async throws {
  NSApplication.shared.setActivationPolicy(.prohibited)
  let server = FixtureServer()
  var shell = server.shell().makeAsyncIterator()
  let state = try #require(try await shell.next())
  let first = try #require(state.chats.first)
  var stream = server.chat(first.id).makeAsyncIterator()
  guard case .snapshot(let rows) = try await stream.next() else {
    Issue.record("Missing snapshot")
    return
  }
  let question = try #require(rows.last(where: { $0.role == .question }))
  let app = Application(server: server, live: false)
  let w = app.workspace
  w.update(state)
  let c = try #require(w.primary)
  c.editor.string = "Check this"
  c.textDidChange(Notification(name: NSText.didChangeNotification))
  c.draft.files = [Attachment(name: "Example.swift", text: "let x = 42")]
  w.open(state.chats[1].id)
  #expect(w.primary?.editor.string == "")
  w.open(first.id)
  let restored = try #require(w.primary)
  #expect(restored.editor.string == "Check this")
  restored.submit()
  guard case .upsert(let message) = try await stream.next() else {
    Issue.record("Missing sent message")
    return
  }
  #expect(message.text == "Check this\nFile: Example.swift\nlet x = 42")
  let option = try #require(question.options.first)
  restored.transcript.accept(.snapshot(rows))
  restored.answer(question.id, option)
  guard case .upsert(let resolved) = try await stream.next() else {
    throw FoxClientError.invalidFrame
  }
  #expect(resolved.requestID == question.requestID)
  #expect(resolved.state == .completed)
  #expect(resolved.responses.isEmpty)
  guard case .upsert(let response) = try await stream.next() else {
    Issue.record("Missing answer")
    return
  }
  #expect(response.text == option)
}

#if !DEBUG
  @Test @MainActor func offscreenFrameTimes() async throws {
    NSApplication.shared.setActivationPolicy(.prohibited)
    let server = FixtureServer()
    let app = Application(server: server, live: false)
    let workspace = app.workspace
    var shell = server.shell().makeAsyncIterator()
    let state = try #require(try await shell.next())
    let first = try #require(state.chats.first)
    var stream = server.chat(first.id).makeAsyncIterator()
    guard case .snapshot(let rows) = try await stream.next() else {
      Issue.record("Missing conversation")
      return
    }
    workspace.tabs.ids = state.chats.prefix(3).map(\.id)
    workspace.tabs.active = first.id
    workspace.update(state)
    workspace.layoutSubtreeIfNeeded()
    let transcript = try #require(workspace.primary?.transcript)
    transcript.accept(.snapshot(rows))
    let rep = try #require(workspace.bitmapImageRepForCachingDisplay(in: workspace.bounds))
    func render() {
      workspace.layoutSubtreeIfNeeded()
      workspace.cacheDisplay(in: workspace.bounds, to: rep)
    }
    render()
    func measure(_ name: String, _ advance: (Int) -> Void) {
      var samples = [Double]()
      var updates = [Double]()
      var layers = [Double]()
      var peak = 0
      for i in 0..<180 {
        autoreleasepool {
          let start = ProcessInfo.processInfo.systemUptime
          advance(i)
          updates.append(1000 * (ProcessInfo.processInfo.systemUptime - start))
          render()
          samples.append(1000 * (ProcessInfo.processInfo.systemUptime - start))
          peak = max(peak, transcript.mounted)
        }
      }
      for i in 0..<180 {
        autoreleasepool {
          let start = ProcessInfo.processInfo.systemUptime
          advance(i)
          workspace.layoutSubtreeIfNeeded()
          workspace.displayIfNeeded()
          CATransaction.flush()
          layers.append(1000 * (ProcessInfo.processInfo.systemUptime - start))
          peak = max(peak, transcript.mounted)
        }
      }
      samples.sort()
      updates.sort()
      layers.sort()
      print(name, "offscreen layer update and flush ms p95 (excludes presentation)", layers[170])
      print(name, "update only ms p95", updates[170])
      print(
        name, "bitmap", rep.pixelsWide, rep.pixelsHigh, "peak rows", peak, "ms median", samples[90],
        "p95", samples[170], "p99", samples[178], "max", samples[179], "over 8.33",
        samples.filter { $0 > 1000.0 / 120 }.count)
      #expect((1..<40).contains(peak))
    }
    measure("Scroll") { i in
      transcript.contentView.scroll(to: NSPoint(x: 0, y: CGFloat(i * 109)))
      transcript.reflectScrolledClipView(transcript.contentView)
    }
    let index = try #require(rows.lastIndex(where: { $0.role == .assistant }))
    transcript.accept(.snapshot(Array(rows[...index])))
    #expect(!transcript.following)
    transcript.scrollToEnd()
    var row = rows[index]
    row.streaming = true
    measure("Stream") { i in
      for j in 0..<16 {
        row.text =
          "**Rendering map tiles** \(16*i+j) of 2880\n\n"
          + String(repeating: "tile ", count: i % 40)
        transcript.accept(.upsert(row))
      }
      transcript.flush()
    }
    #expect(transcript.following)
    #expect(transcript.items.last?.text == row.text)
  }
#endif

@Test @MainActor func narrowWorkspace() async throws {
  NSApplication.shared.setActivationPolicy(.prohibited)
  let server = FixtureServer()
  var feed = server.shell().makeAsyncIterator()
  let app = Application(server: server, live: false)
  let w = app.workspace
  app.main.setContentSize(NSSize(width: 700, height: 620))
  w.update(try #require(try await feed.next()))
  w.layoutSubtreeIfNeeded()
  #expect(w.rail.isHidden)
  w.toggleSidebar()
  w.layoutSubtreeIfNeeded()
  #expect(!w.rail.isHidden)
  #expect(w.primary?.frame.minX == 0)
  w.showPalette()
  w.layoutSubtreeIfNeeded()
  #expect(w.palette!.frame.height < w.bounds.height * 0.4)
}

@Test func splitLimitAndRestore() throws {
  var tabs = Tabs()
  tabs.open("chat")
  let base = Pane.chat("chat")
  for i in 1...5 {
    tabs.layouts["chat"] = tabs.layout?.adding(
      .terminal("chat", "t\(i)"), beside: base, down: i == 2)
  }
  let restored = try JSONDecoder().decode(Tabs.self, from: JSONEncoder().encode(tabs))
  #expect(restored.layout?.leaves.count == 4)
  #expect(
    restored.layout?.removing(base)?.leaves == [
      .terminal("chat", "t3"), .terminal("chat", "t2"), .terminal("chat", "t1"),
    ])
}

@Test @MainActor func queueWhileBusy() async throws {
  NSApplication.shared.setActivationPolicy(.prohibited)
  let server = FixtureServer()
  var shell = server.shell().makeAsyncIterator()
  let state = try #require(try await shell.next())
  let chat = try #require(state.chats.first { $0.status == .working })
  var feed = server.chat(chat.id).makeAsyncIterator()
  _ = try await feed.next()
  let app = Application(server: server, live: false)
  let w = app.workspace
  w.providers = await server.providers()
  w.update(state)
  w.open(chat.id)
  let conversation = try #require(w.primary)
  conversation.editor.string = "next"
  conversation.textDidChange(Notification(name: NSText.didChangeNotification))
  w.connected = false
  w.displayTab()
  #expect(!conversation.send.isEnabled)
  #expect(conversation.editor.string == "next")
  w.connected = true
  w.displayTab()
  conversation.submit()
  guard case .upsert(let row) = try await feed.next() else { throw FoxClientError.invalidFrame }
  #expect(row.state == .queued)
}

@Test func pairingOriginIsCredentialFree() throws {
  for url in [
    "http://example.org/pair#token=sample", "https://name@example.org/pair#token=sample",
    "file:///pair#token=sample",
  ] {
    #expect(throws: FoxClientError.invalidEndpoint) { try Destination.origin(URL(string: url)!) }
  }
  let origin = try Destination.origin(URL(string: "https://example.org/fox/pair#token=sample")!)
  #expect(origin.absoluteString == "https://example.org/fox")
}

@Test @MainActor func offlinePreservesView() async throws {
  NSApplication.shared.setActivationPolicy(.prohibited)
  let server = FixtureServer()
  var feed = server.shell().makeAsyncIterator()
  let shell = try #require(try await feed.next())
  let a = Application(server: server, live: false)
  let w = a.workspace
  w.update(shell)
  let c = try #require(w.primary)
  c.editor.string = "Keep this across a restart"
  c.textDidChange(Notification(name: NSText.didChangeNotification))
  w.addTerminal()
  a.connection(.waiting(retryAt: Date()))
  #expect(!c.send.isEnabled)
  #expect(w.primary === c)
  let key = SymmetricKey(size: .bits256)
  let snapshot = try SavedWorkspace(w).sealed(using: key)
  let b = Application(server: server, live: false)
  try SavedWorkspace.open(snapshot, using: key).restore(b.workspace)
  b.workspace.update(shell)
  #expect(b.workspace.leaves == w.leaves)
  #expect(b.workspace.primary?.editor.string == c.editor.string)
}

@Test @MainActor func terminalControlsPreserveGrid() throws {
  NSApplication.shared.setActivationPolicy(.prohibited)
  var prefs = Preferences()
  prefs.terminalPrefix = true
  let style = Style(prefs)
  let term = TerminalView(frame: NSRect(x: 0, y: 0, width: 580, height: 360))
  let host = PaneView(term, "Shell", style)
  host.frame = term.frame
  host.configure(style, prefs)
  host.layoutSubtreeIfNeeded()
  let size = term.terminalSize
  let chord = try #require(
    NSEvent.keyEvent(
      with: .keyDown, location: .zero, modifierFlags: .control, timestamp: 0, windowNumber: 0,
      context: nil, characters: "\u{02}", charactersIgnoringModifiers: "b", isARepeat: false,
      keyCode: 11))
  term.keyDown(with: chord)
  host.layoutSubtreeIfNeeded()
  #expect(term.terminalSize == size)
  term.keyDown(with: chord)
  host.search(true)
  #expect(term.terminalSize == size)
  host.search(false)
  term.enterCopyMode(nil)
  host.layoutSubtreeIfNeeded()
  #expect(term.terminalSize == size)
}
