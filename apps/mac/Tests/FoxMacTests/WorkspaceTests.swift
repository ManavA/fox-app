import AppKit
import CryptoKit
import Foundation
import FoxTerm
import Testing

@testable import FoxKit
@testable import FoxMac

@Test func preserveSelection() throws {
  var tabs = Tabs()
  let one = tabs.open("one")
  let two = tabs.open("two")
  let three = tabs.open("three")
  tabs.move(three, to: 0)
  let saved = try JSONEncoder().encode(tabs)
  tabs = try JSONDecoder().decode(Tabs.self, from: saved)
  #expect(tabs.ids == [three, one, two])
  #expect(tabs.active == three)
  tabs.close(three)
  #expect(tabs.active == one)
}

@Test func localWorkspaceSurvivesAnotherPort() throws {
  func place(_ base: String, local: Bool) throws -> Destination {
    Destination(base: try #require(URL(string: base)), environmentID: "one", local: local)
  }
  let first = try place("http://127.0.0.1:3773", local: true)
  let second = try place("http://127.0.0.1:3776", local: true)
  #expect(first.key == second.key && first.savedBase == second.savedBase)
  let remote = try place("http://127.0.0.1:3773", local: false)
  #expect(remote.key != first.key)
  #expect(remote.key != (try place("http://127.0.0.1:3776", local: false)).key)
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
  #expect(!secondary.isHiddenOrHasHiddenAncestor && primary.isHiddenOrHasHiddenAncestor)
  #expect(!workspace.switchPane.isHidden)
  app.main.setContentSize(NSSize(width: 1300, height: 620))
  workspace.layoutSubtreeIfNeeded()
  #expect(!primary.isHiddenOrHasHiddenAncestor && workspace.switchPane.isHidden)
  #expect(
    primary.isHiddenOrHasHiddenAncestor || !secondary.convert(secondary.bounds, to: workspace).intersects(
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
  #expect(message.text == "Check this")
  #expect(message.attachments.first?.name == "Example.swift")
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
    for chat in state.chats.prefix(3) { workspace.tabs.open(chat.id) }
    workspace.tabs.open(first.id)
    workspace.update(state)
    workspace.layoutSubtreeIfNeeded()
    let transcript = try #require(workspace.primary?.transcript)
    transcript.accept(.snapshot(rows))
    let rep = try #require(workspace.bitmapImageRepForCachingDisplay(in: workspace.bounds))
    let context = try #require(NSGraphicsContext(bitmapImageRep: rep))
    func render(_ region: NSRect? = nil) {
      workspace.layoutSubtreeIfNeeded()
      if let region {
        let cg = context.cgContext
        cg.saveGState()
        cg.translateBy(x: region.minX, y: workspace.bounds.height - region.maxY)
        // The shared divider owns the first column of the transcript.
        cg.clip(to: transcript.bounds.divided(atDistance: 1, from: .minXEdge).remainder)
        cg.setFillColor(workspace.s.canvas.cgColor)
        cg.fill(transcript.bounds)
        transcript.displayIgnoringOpacity(transcript.bounds, in: context)
        cg.restoreGState()
      } else {
        workspace.cacheDisplay(in: workspace.bounds, to: rep)
      }

    }
    render()
    func measure(_ name: String, _ advance: (Int) -> Void) {
      var samples = [Double]()
      var incremental = [Double]()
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
      // The window chrome, sidebar and composer stay unchanged during this trace.
      render()
      let dirty = transcript.convert(transcript.bounds, to: workspace).integral
      for i in 0..<180 {
        autoreleasepool {
          let start = ProcessInfo.processInfo.systemUptime
          advance(i)
          render(dirty)
          incremental.append(1000 * (ProcessInfo.processInfo.systemUptime - start))
        }
      }
      print(name, "retained bitmap p95", incremental.sorted()[170])
      let retained = rep.representation(using: .png, properties: [:])
      render()
      let full = rep.representation(using: .png, properties: [:])
      #expect(retained != nil && retained == full, "Retained and full frames must match")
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
  let palette = try #require(w.palette)
  let visible = palette.table.visibleRect
  let rows = palette.table.rows(in: visible)
  #expect((8...12).contains(rows.length))
  #expect(visible.contains(palette.table.rect(ofRow: NSMaxRange(rows) - 1)))
  #expect(w.bounds.contains(palette.frame))
}

@Test func splitLimitAndRestore() throws {
  var tabs = Tabs()
  let id = tabs.open("chat")
  let base = Pane.chat("chat")
  for i in 1...13 {
    tabs.layouts[id] = tabs.layout?.adding(
      .terminal("chat", "t\(i)"), beside: base, down: i == 2)
  }
  let restored = try JSONDecoder().decode(Tabs.self, from: JSONEncoder().encode(tabs))
  #expect(restored.layout == tabs.layout && Layout.limit >= 8)
  #expect(restored.layout?.removing(base)?.leaves == (1..<Layout.limit).reversed().map { .terminal("chat", "t\($0)") })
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

@Test func pictureIntake() throws {
  let url = FileManager.default.temporaryDirectory.appendingPathComponent(
    UUID().uuidString + ".png")
  let bytes = Data(
    base64Encoded:
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aL8AAAAASUVORK5CYII="
  )!
  try bytes.write(to: url)
  defer { try? FileManager.default.removeItem(at: url) }
  #expect(try Attachment.read([url], remaining: 1024).count == 1)
  #expect(throws: (any Error).self) { try Attachment.read([url], remaining: 1) }
}

@Test @MainActor func backgroundAttention() async throws {
  let server = FixtureServer()
  var stream = server.shell().makeAsyncIterator()
  let shell = try #require(try await stream.next())
  #expect(!shell.chats.filter(\.needsYou).isEmpty)
  #expect(shell.waiting(front: true).isEmpty)
  #expect(shell.waiting(front: false) == shell.chats.filter(\.needsYou))
}

@Test @MainActor func changesCommand() {
  NSApplication.shared.setActivationPolicy(.prohibited)
  let app = Application(server: FixtureServer(), live: false)
  #expect(app.workspace.commands.contains { $0.title == "Changes" })
}

@Test @MainActor func foxDBCommand() {
  NSApplication.shared.setActivationPolicy(.prohibited)
  let app = Application(server: FixtureServer(), live: false)
  #expect(app.workspace.commands.contains { $0.title == "FoxDB" })
}

@Test @MainActor func moduleRelations() throws {
  NSApplication.shared.setActivationPolicy(.prohibited)
  let remote = try RemoteServer(
    base: URL(string: "https://example.invalid")!, credential: .stored,
    model: .init(instanceId: "test", model: "test"))
  let workspace = Workspace(remote, Preferences(), Tabs(), live: false)
  let panel = Inspector("FoxDB", "test", remote, workspace)
  let json =
    #"{"modulesTotal":2,"modules":[{"id":"ui","files":3,"symbols":4}],"edges":[{"from":"ui","to":"state","calls":8,"certain":7}]}"#
  panel.map(try JSONDecoder().decode(ModuleMap.self, from: Data(json.utf8)))
  #expect((panel.detail.documentView as? NSTextView)?.string.contains("ui → state") == true)
}

@Test @MainActor func tearOffCommand() {
  NSApplication.shared.setActivationPolicy(.prohibited)
  let app = Application(server: FixtureServer(), live: false)
  #expect(app.workspace.commands.contains { $0.title == "Move Tab to New Window" })
}

@Test @MainActor func paneTransitions() async throws {
  NSApplication.shared.setActivationPolicy(.prohibited)
  let server = FixtureServer()
  let app = Application(server: server, live: false)
  var stream = server.shell().makeAsyncIterator()
  let shell = try #require(try await stream.next())
  let a = shell.chats[0].id
  let b = shell.chats[1].id
  let w = app.workspace
  w.update(shell)
  w.open(a)
  w.open(b)
  let aTab = try #require(w.tabs.containing(.chat(a)))
  let bTab = try #require(w.tabs.containing(.chat(b)))
  w.merge(aTab, nil, .pane(.chat(a)), bTab, .chat(b), .right)
  #expect(w.leaves == [.chat(b), .chat(a)])
  w.tabs.layouts[bTab] = w.tabs.layout?.swapping(.chat(b), .chat(a))
  #expect(w.leaves == [.chat(a), .chat(b)])
  w.drafts[a]?.text = "Detach this draft"
  w.separate(bTab, .chat(a))
  app.detach(try #require(w.tabs.active), nil)
  let child = try #require(app.children.first)
  #expect(child.workspace.leaves == [.chat(a)])
  #expect(child.workspace.drafts[a] === w.drafts[a])
  #expect(w.leaves == [.chat(b)])
  #expect(!child.workspace.tabs.sidebar)
  #expect(child.main.contentView?.frame.size == NSSize(width: 720, height: 820))
  #expect(child.main.title == shell.chats[0].title)
  var saved = SavedWorkspace(w)
  saved.windows = [SavedWorkspace(child.workspace)]
  let key = SymmetricKey(size: .bits256)
  #expect(
    try SavedWorkspace.open(saved.sealed(using: key), using: key).windows?.first?.tabs.layout?
      .leaves == [.chat(a)])
  child.workspace.close(try #require(child.workspace.tabs.active))
  #expect(app.children.isEmpty)
  #expect(w.tabs.containing(.chat(a)) != nil && w.selected == .chat(a))
  #expect(w.drafts[a]?.text == "Detach this draft")
}

@Test @MainActor func groupCommand() {
  NSApplication.shared.setActivationPolicy(.prohibited)
  let app = Application(server: FixtureServer(), live: false)
  #expect(app.workspace.commands.contains { $0.title == "Stop Agent Group…" })
}

@Test func groupFromWorker() async throws {
  let server = FixtureServer()
  var stream = server.shell().makeAsyncIterator()
  let state = try #require(try await stream.next())
  let group = try #require(state.groups.first)
  #expect(state.team(group.workerIDs[0]).map(\.id) == [group.id] + group.workerIDs)
}

@Test @MainActor func newChatCommand() {
  NSApplication.shared.setActivationPolicy(.prohibited)
  let app = Application(server: FixtureServer(), live: false)
  #expect(app.workspace.commands.contains { $0.title == "New Chat…" })
}

@Test(arguments: [false, true]) @MainActor func fencedCode(_ defaultWrap: Bool) async throws {
  NSApplication.shared.setActivationPolicy(.prohibited)
  let server = FixtureServer()
  var stream = server.chat("chat-0").makeAsyncIterator()
  guard case .snapshot(let items) = try await stream.next() else {
    throw FoxClientError.invalidFrame
  }
  var row = try #require(items.first { $0.role == .assistant })
  row.text = "Example\n```swift\nlet a = 3\n```\n$x_i$"
  let app = Application(server: server, live: false)
  var preferences = app.workspace.p
  preferences.wordWrap = defaultWrap
  app.workspace.apply(preferences)
  var shell = server.shell().makeAsyncIterator()
  app.workspace.update(try #require(try await shell.next()))
  app.workspace.layoutSubtreeIfNeeded()
  let view = try #require(app.workspace.primary)
  var copied: NSPasteboardItem?
  view.transcript.clipboardWriter = { copied = $0; return true }
  view.transcript.accept(.snapshot([row]))
  func descendants(_ view: NSView) -> [NSView] { [view] + view.subviews.flatMap(descendants) }
  let short = descendants(view)
  let label = defaultWrap ? "Disable line wrap" : "Wrap lines"
  let wrap = try #require(short.compactMap { $0 as? ActionButton }.first {
    $0.accessibilityLabel() == label
  })
  #expect(wrap.image != nil && wrap.toolTip == label)
  let copy = try #require(short.compactMap { $0 as? ActionButton }.first {
    $0.accessibilityLabel() == "Copy code"
  })
  #expect(copy.image != nil && copy.toolTip == "Copy code")
  copy.performClick(nil)
  #expect(copied?.string(forType: .string) == "let a = 3")
  #expect(copy.accessibilityLabel() == "Copied")
  #expect(wrap.state == (defaultWrap ? .on : .off))
  let shortScroll = try #require(short.compactMap { $0 as? OverlayScroll }.first {
    ($0.documentView as? NSTextView)?.string == "let a = 3"
  })
  #expect(!shortScroll.hasHorizontalScroller && !shortScroll.hasVerticalScroller)

  let longLine = String(repeating: "value + ", count: 180)
  row.text = "```swift\n" + longLine + "\n```"
  view.transcript.accept(.snapshot([row]))
  let long = descendants(view)
  let longScroll = try #require(long.compactMap { $0 as? OverlayScroll }.first {
    ($0.documentView as? NSTextView)?.string == longLine
  })
  #expect(longScroll.hasHorizontalScroller == !defaultWrap)
  let longWrap = try #require(long.compactMap { $0 as? ActionButton }.first {
    $0.accessibilityLabel() == label
  })
  longWrap.run?()
  #expect(longScroll.hasHorizontalScroller == defaultWrap)
  #expect(longWrap.accessibilityLabel() == (defaultWrap ? "Wrap lines" : "Disable line wrap"))
}

@Test @MainActor func quickEntryCommand() {
  NSApplication.shared.setActivationPolicy(.prohibited)
  let app = Application(server: FixtureServer(), live: false)
  #expect(app.workspace.commands.contains { $0.title == "Quick Entry…" })
}

@Test @MainActor func editShortcut() throws {
  NSApplication.shared.setActivationPolicy(.prohibited)
  let app = Application(server: FixtureServer(), live: false)
  let settings = Settings(app.workspace)
  let cmd = try #require(app.workspace.commands.first { $0.title == "Quick Entry…" })
  #expect(app.workspace.p.quick != true)
  let reserved = settings.assign(
    .init(key: "q", flags: NSEvent.ModifierFlags.command.rawValue), to: cmd)
  #expect(reserved == false)
  let success = settings.assign(
    .init(key: "u", flags: NSEvent.ModifierFlags.command.rawValue), to: cmd)
  #expect(success)
  #expect(app.workspace.commands.first { $0.title == cmd.title }?.key == "u")
  let cleared = settings.assign(nil, to: cmd)
  #expect(cleared)
  #expect(app.workspace.commands.first { $0.title == cmd.title }?.key == "")
}

@Test @MainActor func sidebarCountsMatchOpenSections() throws {
  var preferences = Preferences()
  preferences.sidebarAgentsByState = true
  let sidebar = SourceList(Style(preferences))
  let snapshot = Data(
    #"""
    {"kind":"snapshot","snapshot":{"snapshotSequence":1,"projects":[
      {"id":"p","title":"Project","workspaceRoot":"/sample"},
      {"id":"empty","title":"Empty","workspaceRoot":"/empty"}
    ],"threads":[
      {"id":"done","projectId":"p","title":"Done chat","status":"completed","settledOverride":"settled","updatedAt":"2026-04-01T10:00:04Z","lineage":{}},
      {"id":"pin","projectId":"p","title":"Pinned chat","status":"completed","updatedAt":"2026-04-01T10:00:03Z","lineage":{}},
      {"id":"wait","projectId":"p","title":"Waiting chat","status":"waiting","updatedAt":"2026-04-01T10:00:02Z","lineage":{},"pendingRuntimeRequest":{"id":"q","createdAt":"2026-04-01T10:00:02Z","kind":"command"}},
      {"id":"worker","projectId":"p","title":"Worker","status":"completed","updatedAt":"2026-04-01T10:00:01Z","lineage":{"parentThreadId":"done","relationshipToParent":"subagent"}}
    ],"archivedThreads":[
      {"id":"archived","projectId":"p","title":"Archived chat","status":"completed","updatedAt":"2026-04-01T10:00:00Z","lineage":{}}
    ]}}
    """#.utf8)
  let decoder = JSONDecoder()
  var shell = ShellProjection()
  let updated = shell.apply(try decoder.decode(WireShell.self, from: snapshot))
  #expect(updated)
  sidebar.pins = ["pin", "wait", "archived", "worker"]
  sidebar.opened = ["p"]
  sidebar.update(shell.state, nil)
  let settledIndex = try #require(sidebar.entries.firstIndex { $0.name == "Settled" })
  let shelf = try #require(sidebar.tableView(sidebar.table, viewFor: nil, row: settledIndex))
  try #require(shelf.subviews.compactMap { $0 as? ActionButton }.first).performClick(nil)

  func expectSections(_ sections: [(String, [String])], beforeSettled: [String] = ["Projects", "Empty"]) throws {
    let names = sections.dropLast().map { $0.0 } + beforeSettled + ["Settled"]
    #expect(sidebar.entries.filter { $0.chat == nil && $0.helpersOf == nil }.map(\.name) == names)
    for (name, ids) in sections {
      let index = try #require(sidebar.entries.firstIndex { $0.name == name })
      let header = sidebar.entries[index]
      #expect(header.count == ids.count)
      #expect(header.countLabel == (header.project != nil || ids.isEmpty ? nil : String(ids.count)))
      if name == "Settled" { #expect(header.accessibilityName == "Done, 1 chat") }
      let rows = sidebar.entries.dropFirst(index + 1).prefix { $0.chat != nil }
      #expect(rows.filter { $0.depth == 0 }.compactMap { $0.chat?.id } == ids)
    }
  }
  try expectSections([("Pinned", ["pin", "wait"]), ("Settled", ["done"])])
  #expect(sidebar.entries.first { $0.helpersOf == "done" }?.depth == 1)
  sidebar.pins.remove("wait")
  sidebar.update(shell.state, nil)
  try expectSections([("Pinned", ["pin"]), ("Needs you", ["wait"]), ("Settled", ["done"])])

  preferences.boringSidebarEnabled = true
  sidebar.s = Style(preferences)
  sidebar.update(shell.state, nil)
  sidebar.expandedShelves.insert(sidebar.foldKey("Settled"))
  sidebar.update(shell.state, nil)
  try expectSections([("Needs you", ["wait"]), ("Project", ["pin"]), ("Empty", []), ("Settled", ["done"])], beforeSettled: ["New chat"])
  let removed = Data(
    #"""
    {"kind":"thread.removed","sequence":2,"location":"active","threadId":"pin"}
    """#.utf8)
  let archived = shell.apply(try decoder.decode(WireShell.self, from: removed))
  #expect(archived)
  sidebar.update(shell.state, nil)
  #expect(!sidebar.entries.contains { $0.name == "Pinned" || $0.chat?.id == "pin" })
  #expect(sidebar.entries.first { $0.name == "Project" }?.count == 0)

  let removedParent = Data(
    #"""
    {"kind":"thread.removed","sequence":3,"location":"active","threadId":"done"}
    """#.utf8)
  let parentArchived = shell.apply(try decoder.decode(WireShell.self, from: removedParent))
  #expect(parentArchived)
  sidebar.update(shell.state, nil)
  #expect(sidebar.entries.first { $0.name == "Project" }?.count == 1)
  #expect(sidebar.entries.filter { $0.chat?.id == "worker" }.count == 1)

  preferences.boringSidebarEnabled = false
  sidebar.s = Style(preferences)
  var flat = shell.state
  flat.chats += [
    .init(id: "done2", projectID: "p", title: "Finished", status: .done, updatedAt: .now),
    .init(id: "working", projectID: "p", title: "Running", status: .working, updatedAt: .now),
    .init(id: "idle", projectID: "p", title: "Ready", status: .idle, updatedAt: .now),
    .init(id: "grouped", projectID: "p", title: "Grouped chat", status: .idle, updatedAt: .now,
      namedGroup: .init(id: "named", name: "Notes")),
    .init(id: "snoozed", projectID: "p", title: "Waiting until tomorrow", status: .idle, updatedAt: .now,
      snoozedUntil: .now.addingTimeInterval(3600)),
    .init(id: "settled", projectID: "p", title: "Settled chat", status: .done, updatedAt: .now,
      settledOverride: "settled"),
  ]
  sidebar.update(flat, nil)
  #expect(sidebar.entries.filter { $0.chat == nil }.map(\.name) ==
    ["Pinned", "Needs you", "Done", "Working", "Idle", "Notes", "Projects", "Empty", "Snoozed", "Settled"])
  let groupIndex = try #require(sidebar.entries.firstIndex { $0.group?.id == "named" })
  let groupRow = try #require(sidebar.tableView(sidebar.table, viewFor: nil, row: groupIndex))
  try #require(groupRow.subviews.compactMap { $0 as? ActionButton }.first).performClick(nil)
  #expect(!sidebar.entries.contains { $0.chat?.id == "grouped" })
  sidebar.setSearch("Grouped chat")
  #expect(sidebar.entries.compactMap(\.chat?.id) == ["grouped"])
  sidebar.setSearch("")
  sidebar.filter = .snoozed
  #expect(sidebar.entries.compactMap(\.chat?.id) == ["snoozed"])
}

@Test @MainActor func activityLayoutAt700Points() throws {
  _ = NSApplication.shared
  for look in [Look.paper, .terminal] {
    var preferences = Preferences()
    preferences.look = look
    let style = Style(preferences)
    let view = ActivityRow()
    let command =
      "swift test " + String(repeating: "--skip test_from_another_target ", count: 25)
      + "--filter DistanceTests"
    let height = view.bind(
      width: 668, style: style, title: "Ran", value: command,
      trailing: ("exit 1", "12.4 s", nil, nil), open: false, toggle: {})
    view.setFrameSize(.init(width: 668, height: height))
    let right = view.metadata.filter { !$0.isHidden }
    let fields = [view.verb, view.subject] + right
    #expect(view.title.isEmpty)
    #expect(view.verb.frame.width > view.verb.intrinsicContentSize.width)
    #expect(view.verb.stringValue == "Ran")
    #expect(view.subject.stringValue == command)
    #expect(view.subject.lineBreakMode == .byTruncatingTail)
    #expect(view.subject.frame.width < view.subject.intrinsicContentSize.width)
    let baseline = view.verb.frame.minY + view.verb.firstBaselineOffsetFromTop
    #expect(abs((view.subject.font?.xHeight ?? 0) - (view.verb.font?.xHeight ?? 0)) < 0.25)
    for field in fields {
      #expect(abs(field.frame.minY + field.firstBaselineOffsetFromTop - baseline) < 0.1)
      #expect(field.frame.minY >= 0 && field.frame.maxY <= height)
    }
    for (first, next) in zip(fields, fields.dropFirst()) {
      #expect(first.frame.maxX <= next.frame.minX)
    }
    #expect(view.chevron.frame.maxX < view.verb.frame.minX)
    #expect(right.last?.frame.maxX == view.bounds.maxX)
    #expect(right.map(\.stringValue) == ["exit 1", "12.4 s"])
    for label in right { #expect(label.frame.width == ceil(label.intrinsicContentSize.width) + 2) }
    let verbTextEnd = view.verb.frame.minX + ceil(view.verb.intrinsicContentSize.width)
    #expect(view.subject.frame.minX - verbTextEnd == 6)

    var item = ChatMessage(id: "edit", role: .diff, text: "", createdAt: .now)
    item.detail = .diff(path: "Sources/Distance.swift", patch: "-old\n+new")
    item.duration = 0.9
    let edit = item.activityMetadata
    #expect(edit.duration == nil && edit.additions == "+1" && edit.deletions == "−1")
    item.detail = .tool(input: "git diff --check", output: nil, exitCode: 0)
    item.duration = 2.9
    #expect(item.activityMetadata.duration == "2s")
    item.duration = 65
    #expect(item.activityMetadata.duration == "1m 5s")
    #expect(item.activityMetadata.exit == nil)
    item.isCommand = true
    item.state = .failed
    #expect(item.activityTitle.verb == "Command failed")
    item.state = .interrupted
    #expect(item.activityTitle.verb == "Stopped command")
  }
}

@MainActor
func workspaceMouse(
  _ type: NSEvent.EventType, _ point: NSPoint, in view: NSView, clicks: Int = 1
) throws -> NSEvent {
  try #require(
    NSEvent.mouseEvent(
      with: type, location: view.convert(point, to: nil), modifierFlags: [], timestamp: 0,
      windowNumber: view.window?.windowNumber ?? 0, context: nil, eventNumber: 0,
      clickCount: clicks, pressure: 1))
}

@Test @MainActor func tabDragThresholdAndDirection() async throws {
  NSApplication.shared.setActivationPolicy(.prohibited)
  let server = FixtureServer()
  var feed = server.shell().makeAsyncIterator()
  let state = try #require(try await feed.next())
  let app = Application(server: server, live: false)
  let w = app.workspace
  w.update(state)
  for chat in state.chats.prefix(4) { w.open(chat.id) }
  w.layoutSubtreeIfNeeded()
  let initial = w.tabs.ids
  let active = w.tabs.active
  let frame = app.main.frame
  for direction in [1, -1] {
    let before = w.tabs.ids
    let cell = try #require(w.tabCells[w.tabs.ids[direction > 0 ? 0 : 2]])
    let tab = try #require(cell.subviews.first as? TabButton)
    let start = NSPoint(x: 40, y: 10)
    tab.mouseDown(with: try workspaceMouse(.leftMouseDown, start, in: tab))
    tab.mouseDragged(with: try workspaceMouse(.leftMouseDragged, NSPoint(x: 43, y: 10), in: tab))
    #expect(w.tabs.ids == before)
    #expect(w.dragSession?.moving == false)
    let destination = try #require(w.tabCells[w.tabs.ids[direction > 0 ? 2 : 0]]).frame.midX
    let target = NSPoint(x: start.x + destination - cell.frame.midX + CGFloat(direction) * 10, y: start.y)
    let drag = try workspaceMouse(.leftMouseDragged, target, in: tab)
    let up = try workspaceMouse(.leftMouseUp, target, in: tab)
    tab.mouseDragged(with: drag)
    #expect(cell.layer?.shadowOpacity ?? 0 > 0)
    #expect(w.strip.subviews.last === cell)
    #expect(w.tabs.ids == before)
    tab.mouseUp(with: up)
    #expect(w.tabs.active == active)
    #expect(app.main.frame == frame)
    #expect(
      w.tabs.ids == (direction > 0 ? [initial[1], initial[2], initial[0], initial[3]] : initial))
    w.layoutSubtreeIfNeeded()
  }
  #expect(try JSONDecoder().decode(Tabs.self, from: JSONEncoder().encode(w.tabs)).ids == initial)
}

@Test @MainActor func tabWidthsAndFocusedName() async throws {
  NSApplication.shared.setActivationPolicy(.prohibited)
  let server = FixtureServer()
  var feed = server.shell().makeAsyncIterator()
  var state = try #require(try await feed.next())
  let first = state.chats[0]
  let app = Application(server: server, live: false)
  let w = app.workspace
  for count in [1, 4, 12, 30] {
    state.chats = (0..<count).map { i in
      Chat(
        id: "test-\(i)", projectID: first.projectID, title: "Read the full workspace title \(i)",
        status: .idle, updatedAt: first.updatedAt)
    }
    w.tabs = Tabs()
    state.chats.forEach { w.tabs.open($0.id) }
    w.update(state)
    w.layoutSubtreeIfNeeded()
    app.main.setContentSize(NSSize(width: max(1440, CGFloat(count) * 145 + 400), height: 760))
    w.layoutSubtreeIfNeeded()
    #expect(w.compactTabs.isHidden)
    #expect(!w.projectMenu.isHidden)
    let budget = w.toolbarStart - w.bar.frame.minX - 16 - Measures.chromeControl
    let whole = w.tabCells.values.reduce(CGFloat(0)) { $0 + $1.preferredWidth + 4 }
    #expect(w.strip.subviews.count == count)
    #expect(w.tabCells.values.allSatisfy {
      $0.frame.width == (whole <= budget ? $0.preferredWidth : w.tabWidth - 4)
    })
    let active = try #require(w.tabs.active.flatMap { w.tabCells[$0] })
    #expect(w.bar.contentView.bounds.contains(active.frame))
    #expect(w.newTab.frame.minX == w.bar.frame.maxX + 4)
    #expect(!w.bar.hasHorizontalScroller && !w.bar.hasVerticalScroller)
    #expect(!active.close.isHidden)
    if count > 4 {
      let inactive = try #require(w.tabCells.values.first { $0 !== active })
      #expect(inactive.close.isHidden)
      #expect(inactive.title.frame.width == active.title.frame.width)
      #expect(inactive.title.lineBreakMode == .byTruncatingTail)
      #expect(inactive.title.layer?.mask == nil)
      app.main.setContentSize(NSSize(width: 640, height: 760))
      w.layoutSubtreeIfNeeded()
      #expect(!w.compactTabs.isHidden)
      #expect(w.bar.isHidden)
      #expect(w.newTab.isHidden)
      #expect(w.compactTabs.title == active.title.stringValue + " (\(count))")
      #expect(w.compactTabs.lineBreakMode == .byTruncatingTail)
      #expect(w.compactTabMenu().item(withTitle: "New tab")?.submenu != nil)
    }
  }
  let tab = try #require(w.tabs.active)
  let start = w.convert(NSPoint(x: w.bar.frame.midX, y: w.bar.frame.midY), to: nil)
  w.beginDrag(tab: tab, pane: nil, at: start)
  w.trackDrag(at: w.convert(NSPoint(x: w.bounds.maxX + 40, y: 100), to: nil))
  #expect(w.dragSession?.drop == .window)
  #expect(w.bounds.contains(w.dragPreview.frame))
  #expect((w.dragPreview.subviews.first as? NSImageView)?.image != nil)
  w.cancelDrag()
  let chat = Pane.chat(state.chats.last!.id)
  w.showPanel(.terminal(chat.chatID!, "shell"))
  w.showPanel(.web, down: true)
  #expect(w.current?.id == chat.chatID)
  #expect(w.sidebar.active == chat.chatID)
  w.closePane(chat)
  #expect(w.tabs.active == tab)
  #expect(w.selected == .web)
}

@Test func migrateChatKeyedWorkspace() throws {
  struct LegacyTabs: Encodable {
    let ids = ["chat", "other"]
    let active = "chat"
    let layouts: [String: Layout] = [
      "chat": .split(UUID(), false, 0.5, .pane(.chat("chat")), .pane(.web))
    ]
    let sideWidth: CGFloat = 256
    let sidebar = false
  }
  var tabs = try JSONDecoder().decode(Tabs.self, from: JSONEncoder().encode(LegacyTabs()))
  let id = try #require(tabs.active)
  #expect(UUID(uuidString: id) != nil)
  #expect(tabs.ids.count == 2)
  let browser = try #require(tabs.layout?.leaves.last)
  #expect(tabs.layout?.leaves.first == .chat("chat") && browser.isBrowser)
  #expect(tabs.layouts[tabs.ids[1]]?.leaves == [.chat("other")])
  #expect(tabs.focused(in: id) == .chat("chat"))
  #expect(tabs.sideWidth == 256 && !tabs.sidebar)
  tabs.remember(browser, in: id)
  let restored = try JSONDecoder().decode(Tabs.self, from: JSONEncoder().encode(tabs))
  #expect(restored.ids == tabs.ids)
  #expect(restored.active == id)
  #expect(restored.focused(in: id) == browser)
}

@MainActor
private func tabFixture() async throws -> (Application, ShellState) {
  NSApplication.shared.setActivationPolicy(.prohibited)
  let server = FixtureServer()
  var feed = server.shell().makeAsyncIterator()
  let state = try #require(try await feed.next())
  let app = Application(server: server, live: false)
  app.workspace.update(state)
  return (app, state)
}

@MainActor
func workspaceKey(_ code: UInt16, modifiers: NSEvent.ModifierFlags = [], window: NSWindow) throws
  -> NSEvent
{
  try #require(
    NSEvent.keyEvent(
      with: .keyDown, location: .zero, modifierFlags: modifiers, timestamp: 0,
      windowNumber: window.windowNumber, context: nil, characters: code == 48 ? "\t" : "\u{1b}",
      charactersIgnoringModifiers: code == 48 ? "\t" : "\u{1b}", isARepeat: false, keyCode: code))
}

@Test @MainActor func escapeCancelsDragThroughEventRouting() async throws {
  let (app, state) = try await tabFixture()
  let w = app.workspace
  for chat in state.chats.prefix(3) { w.open(chat.id) }
  w.layoutSubtreeIfNeeded()
  let ids = w.tabs.ids
  let button = try #require(ids.first.flatMap { w.tabCells[$0]?.button })
  button.mouseDown(with: try workspaceMouse(.leftMouseDown, .init(x: 30, y: 13), in: button))
  let end = NSPoint(x: w.tabWidth * 1.9, y: 13)
  let release = try workspaceMouse(.leftMouseUp, end, in: button)
  button.mouseDragged(with: try workspaceMouse(.leftMouseDragged, end, in: button))
  #expect(w.dragSession?.order != ids)
  #expect(w.route(try workspaceKey(53, window: app.main)) == nil)
  button.mouseUp(with: release)
  #expect(w.dragSession == nil && w.tabs.ids == ids)
}

@Test(arguments: [PaneDrop.left, .right, .top, .bottom, .swap])
@MainActor func tabDropPreviewMatchesTheResult(_ side: PaneDrop) async throws {
  let (app, state) = try await tabFixture()
  let w = app.workspace
  let source = Pane.chat(state.chats[1].id)
  let target = Pane.chat(state.chats[0].id)
  w.open(source.chatID!)
  let sourceID = try #require(w.tabs.active)
  w.open(target.chatID!)
  let targetID = try #require(w.tabs.active)
  w.layoutSubtreeIfNeeded()
  let button = try #require(w.tabCells[sourceID]?.button)
  let host = try #require(w.panes[target])
  let original = host.convert(host.bounds, to: w)
  let x = host.bounds.width
  let y = host.bounds.height
  let point =
    switch side {
    case .left: NSPoint(x: 8, y: y / 2)
    case .right: NSPoint(x: x - 8, y: y / 2)
    case .top: NSPoint(x: x / 2, y: 24)
    case .bottom: NSPoint(x: x / 2, y: y - 10)
    case .swap: NSPoint(x: x / 2, y: y / 2)
    }
  let frame = app.main.frame
  button.mouseDown(with: try workspaceMouse(.leftMouseDown, .init(x: 25, y: 12), in: button))
  button.mouseDragged(with: try workspaceMouse(.leftMouseDragged, point, in: host))
  #expect(w.dragSession?.drop == .pane(targetID, target, side))
  #expect(w.dropHighlight.frame == side.preview(in: original).insetBy(dx: 4, dy: 4))
  button.mouseUp(with: try workspaceMouse(.leftMouseUp, point, in: host))
  w.layoutSubtreeIfNeeded()
  let moved = try #require(w.panes[source])
  let result = moved.convert(moved.bounds, to: w)
  if side == .swap {
    #expect(result == original)
  } else {
    #expect(side.preview(in: original).contains(result) && result.width > original.width * 0.4)
  }
  #expect(w.tabs.active == targetID && w.selected == source)
  #expect(app.main.frame == frame)
}

@Test @MainActor func paneHeadersReflectTheirSurfaceAndFollowClicks() async throws {
  let (app, state) = try await tabFixture()
  let w = app.workspace
  let chat = Pane.chat(state.chats[0].id)
  let second = Pane.chat(state.chats[1].id)
  let terminal = Pane.terminal(state.chats[0].id, "shell")
  let id = try #require(w.tabs.active)
  for pair in [(chat, terminal), (chat, Pane.web), (terminal, Pane.web)] {
    w.tabs.replace(id, with: .split(UUID(), false, 0.5, .pane(pair.0), .pane(pair.1)))
    w.displayTab()
    w.layoutSubtreeIfNeeded()
    let a = try #require(w.panes[pair.0])
    let b = try #require(w.panes[pair.1])
    for host in [a, b] {
      #expect(!host.header.isHidden && host.header.frame.height == 28)
      if host.content is TerminalView { #expect(host.content.frame.minY == 31) }
    }
    w.focus(pair.0)
    w.layoutSubtreeIfNeeded()
    let edge = try #require(a.subviews.first { $0 is DragDecoration })
    #expect(!edge.isHidden && edge.frame == a.bounds)
    #expect(b.subviews.first { $0 is DragDecoration }?.isHidden == true)
    let terminalBackground = (a.content as? TerminalView)?.theme.background
    let focusColor = w.s.paneFocusInk(terminalBackground: terminalBackground)
    #expect(edge.layer?.borderColor == focusColor.cgColor)
    for host in [a, b] where host.content is TerminalView {
      #expect(host.docked)
    }

  }
  let left = Layout.split(UUID(), true, 0.5, .pane(chat), .pane(second))
  let right = Layout.split(UUID(), true, 0.5, .pane(terminal), .pane(.web))
  w.tabs.replace(id, with: .split(UUID(), false, 0.5, left, right))
  w.displayTab()
  w.layoutSubtreeIfNeeded()
  for pane in [second, terminal, .web] {
    let host = try #require(w.panes[pane])
    let event = try workspaceMouse(.leftMouseDown, .init(x: 45, y: 45), in: host)
    _ = w.route(event)
    #expect(w.selected == pane)
    let subject = pane == second ? second : chat
    #expect(w.tabCells[id]?.title.stringValue == w.paneTitle(chat))
    #expect(w.sidebar.active == subject.chatID)
    #expect(w.sidebar.visibleChats == Set([chat.chatID!, second.chatID!]))
  }
  #expect(w.route(try workspaceKey(48, modifiers: .control, window: app.main)) == nil)
  #expect(w.selected == chat)
  #expect(w.route(try workspaceKey(48, modifiers: [.control, .shift], window: app.main)) == nil)
  #expect(w.selected == .web)
  let other = w.tabs.insert(.pane(.chat(state.chats[2].id)))
  w.displayTab()
  #expect(w.tabs.active == other)
  #expect(w.route(try workspaceKey(48, modifiers: .control, window: app.main)) == nil)
  #expect(w.tabs.active == id && w.selected == .web)
  w.open(second.chatID!)
  #expect(w.tabs.active == id && w.selected == second)
  let prior = w.panes[second]
  w.closePane(chat)
  #expect(w.tabs.ids == [id, other] && w.panes[second] === prior)
  #expect(w.selected == second)
}

@Test @MainActor func paneDragInsertsAtMarkerAndDwellsToMerge() async throws {
  let (app, state) = try await tabFixture()
  let w = app.workspace
  let sourceID = try #require(w.tabs.active)
  let browser = Pane.web
  w.showPanel(browser)
  let other = w.tabs.open(state.chats[1].id)
  w.displayTab()
  w.selectTab(sourceID)
  w.layoutSubtreeIfNeeded()
  let header = try #require(w.panes[browser]?.header)
  let cell = try #require(w.tabCells[other])
  let target = NSPoint(x: 12, y: 10)
  header.mouseDown(with: try workspaceMouse(.leftMouseDown, .init(x: 46, y: 14), in: header))
  header.mouseDragged(with: try workspaceMouse(.leftMouseDragged, target, in: cell))
  #expect(w.dragSession?.drop == .insert(1))
  #expect(!w.insertionMark.isHidden)
  header.mouseUp(with: try workspaceMouse(.leftMouseUp, target, in: cell))
  let created = try #require(w.tabs.active)
  #expect(w.tabs.ids == [sourceID, created, other])
  #expect(w.tabs.layout?.leaves == [browser])
  w.selectTab(sourceID)
  w.showPanel(.terminal(state.chats[0].id, "shell"))
  w.layoutSubtreeIfNeeded()
  let pane = try #require(w.selected)
  let termHeader = try #require(w.panes[pane]?.header)
  termHeader.mouseDown(
    with: try workspaceMouse(.leftMouseDown, .init(x: 46, y: 14), in: termHeader))
  let move = try workspaceMouse(.leftMouseDragged, target, in: cell)
  termHeader.mouseDragged(with: move)
  let start = try #require(w.dragSession?.dwell?.since)
  w.trackDrag(at: move.locationInWindow, now: start + 0.49)
  #expect(w.tabs.active == sourceID)
  w.trackDrag(at: move.locationInWindow, now: start + 0.51)
  #expect(w.tabs.active == other && w.dragSession?.moving == true)
  let receiving = try #require(w.panes[.chat(state.chats[1].id)])
  let side = NSPoint(x: receiving.bounds.maxX - 20, y: receiving.bounds.midY)
  w.endDrag(at: receiving.convert(side, to: nil))
  #expect(w.tabs.ids == [sourceID, created, other])
  #expect(w.tabs.active == other && w.selected == pane)
}

@Test @MainActor func movingPaneWithinLayoutPreviewsItsFinalFrame() async throws {
  let (app, state) = try await tabFixture()
  let w = app.workspace
  let chat = Pane.chat(state.chats[0].id)
  let browser = Pane.web
  w.showPanel(browser)
  w.layoutSubtreeIfNeeded()
  let source = try #require(w.panes[chat]?.header)
  let target = try #require(w.panes[browser])
  let point = NSPoint(x: target.bounds.midX, y: 11)
  source.mouseDown(with: try workspaceMouse(.leftMouseDown, .init(x: 40, y: 13), in: source))
  source.mouseDragged(with: try workspaceMouse(.leftMouseDragged, point, in: target))
  let preview = w.dropHighlight.frame
  #expect(preview == w.convert(target.convert(target.bounds, to: w), from: w)
    .divided(atDistance: floor(target.bounds.height / 2), from: .minYEdge).slice.insetBy(dx: 4, dy: 4))
  source.mouseUp(with: try workspaceMouse(.leftMouseUp, point, in: target))
  w.layoutSubtreeIfNeeded()
  let moved = try #require(w.panes[chat])
  #expect(moved.frame.width == w.canvas.bounds.width - PaneView.gap * 2 && moved.frame.minY == PaneView.gap)
}

@Test @MainActor func tearingOffOnlyTabKeepsOriginalFrameAndRestoresEmptyWorkspace() async throws {
  let (app, state) = try await tabFixture()
  let w = app.workspace
  w.showPanel(.web)
  w.layoutSubtreeIfNeeded()
  let id = try #require(w.tabs.active)
  let original = app.main.frame
  let host = try #require(w.panes[.web])
  let button = try #require(w.tabCells[id]?.button)
  let outside = NSPoint(x: w.bounds.maxX + 55, y: 220)
  button.mouseDown(with: try workspaceMouse(.leftMouseDown, .init(x: 36, y: 12), in: button))
  button.mouseDragged(with: try workspaceMouse(.leftMouseDragged, outside, in: w))
  button.mouseUp(with: try workspaceMouse(.leftMouseUp, outside, in: w))
  #expect(app.main.frame == original)
  #expect(w.tabs.ids.isEmpty)
  let child = try #require(app.children.first)
  #expect(child.workspace.tabs.active == id)
  #expect(child.workspace.selected == .web && child.workspace.panes[.web] === host)
  let restored = Application(server: FixtureServer(), live: false)
  let saved = try JSONEncoder().encode(SavedWorkspace(w))
  try JSONDecoder().decode(SavedWorkspace.self, from: saved).restore(restored.workspace)
  restored.workspace.update(state)
  #expect(restored.workspace.tabs.ids.isEmpty)
}

@Test @MainActor func dividerSupportsDragDoubleClickAndArrowKeys() async throws {
  let (app, state) = try await tabFixture()
  let w = app.workspace
  w.showPanel(.chat(state.chats[1].id))
  w.layoutSubtreeIfNeeded()
  let handle = try #require(w.handles.values.first)
  let center = NSPoint(x: handle.bounds.midX, y: handle.bounds.midY)
  #expect(handle.frame.width == 8)
  handle.mouseDown(with: try workspaceMouse(.leftMouseDown, center, in: handle))
  handle.mouseDragged(
    with: try workspaceMouse(
      .leftMouseDragged, .init(x: center.x + 95, y: center.y), in: handle))
  handle.mouseUp(with: try workspaceMouse(.leftMouseUp, center, in: handle))
  w.layoutSubtreeIfNeeded()
  #expect(handle.ratio > 0.5)
  handle.mouseDown(with: try workspaceMouse(.leftMouseDown, center, in: handle, clicks: 2))
  w.layoutSubtreeIfNeeded()
  #expect(handle.ratio == 0.5)
  handle.keyDown(with: try workspaceKey(123, window: app.main))
  w.layoutSubtreeIfNeeded()
  #expect(handle.ratio == 0.45)
}

@Test @MainActor func closingLastTabLeavesAnEmptyWorkspace() async throws {
  let server = FixtureServer()
  var stream = server.shell().makeAsyncIterator()
  let state = try #require(try await stream.next())
  let app = Application(server: server, live: false)
  let workspace = app.workspace
  workspace.update(state)
  let tab = try #require(workspace.tabs.active)
  workspace.close(tab)
  #expect(workspace.tabs.ids.isEmpty)
  workspace.update(state)
  #expect(workspace.tabs.ids.isEmpty)
}

@Test @MainActor func commandFUsesTheFocusedChat() async throws {
  let server = FixtureServer()
  var stream = server.shell().makeAsyncIterator()
  let state = try #require(try await stream.next())
  let app = Application(server: server, live: false)
  app.workspace.update(state)
  #expect(app.workspace.commands.contains { $0.title == "Find…" && $0.key == "f" })
}

@Test @MainActor func upAndDownPreserveTheUnsentPrompt() throws {
  let chat = Conversation("chat", Draft(Preferences()), Preferences(), FixtureServer(), live: false)
  chat.transcript.accept(.snapshot([
    ChatMessage(id: "sent", role: .user, text: "Earlier prompt", createdAt: .now)
  ]))
  chat.editor.string = "Unsent draft"
  chat.editor.setSelectedRange(NSRange(location: 0, length: 0))
  func arrow(_ code: UInt16, _ character: Int) throws {
    let text = String(try #require(UnicodeScalar(character)))
    let event = try #require(NSEvent.keyEvent(
      with: .keyDown, location: .zero, modifierFlags: [], timestamp: 0,
      windowNumber: 0, context: nil, characters: text, charactersIgnoringModifiers: text,
      isARepeat: false, keyCode: code))
    chat.editor.keyDown(with: event)
  }
  try arrow(126, NSUpArrowFunctionKey)
  #expect(chat.editor.string == "Earlier prompt")
  try arrow(125, NSDownArrowFunctionKey)
  #expect(chat.editor.string == "Unsent draft")
}

@Test @MainActor func reopeningRestoresLayoutPositionFocusAndDraft() async throws {
  let server = FixtureServer()
  var stream = server.shell().makeAsyncIterator()
  let state = try #require(try await stream.next())
  let app = Application(server: server, live: false)
  let workspace = app.workspace
  workspace.update(state)
  let tab = try #require(workspace.tabs.active)
  let chat = try #require(workspace.focused)
  chat.editor.string = "Keep this draft"
  chat.editor.didChangeText()
  let other = Pane.chat(state.chats[1].id)
  workspace.showPanel(other)
  let tree = workspace.tabs.layout
  workspace.open(state.chats[2].id)
  workspace.close(tab)
  let key = SymmetricKey(size: .bits256)
  let saved = try SavedWorkspace.open(SavedWorkspace(workspace).sealed(using: key), using: key)
  let restored = Application(server: server, live: false).workspace
  saved.restore(restored)
  restored.update(state)
  restored.reopenClosedTab()
  #expect(restored.tabs.ids.first == tab)
  #expect(restored.tabs.layout == tree)
  #expect(restored.selected == other)
  #expect(restored.drafts[chat.id]?.text == "Keep this draft")
}

@Test @MainActor func findCountsRepeatedMatchesAndWraps() {
  let transcript = Transcript(Style(Preferences()))
  transcript.frame.size = NSSize(width: 500, height: 350)
  transcript.accept(.snapshot([
    ChatMessage(id: "a", role: .assistant, text: "**Tiger** tiger", createdAt: .now),
    ChatMessage(id: "b", role: .user, text: "TIGER", createdAt: .now),
  ]))
  var index: Int?
  var count = 0
  transcript.matchChanged = { index = $0; count = $1 }
  transcript.find("tiger")
  #expect(index == 0)
  #expect(count == 3)
  transcript.stepMatch(-1)
  #expect(index == 2)
  transcript.stepMatch(1)
  #expect(index == 0)
}

@Test @MainActor func copyMessageOffersMarkdownAndRichText() throws {
  let row = ChatMessage(id: "first", role: .assistant, text: "**Hello**", createdAt: .now)
  let board = Style(Preferences()).messageClipboard(row)
  #expect(board.string(forType: .string) == "**Hello**")
  let rtf = try #require(board.data(forType: .rtf))
  let value = NSAttributedString(rtf: rtf, documentAttributes: nil)
  #expect(value?.string == "Hello")
}

@Test @MainActor func slashSuggestionsUseArrowAndTab() throws {
  let chat = Conversation("chat", Draft(Preferences()), Preferences(), FixtureServer(), live: false)
  chat.editor.string = "/cl"
  chat.editor.setSelectedRange(NSRange(location: 3, length: 0))
  chat.editor.didChangeText()
  #expect(chat.suggestions.values == ["/clear"])
  let tab = try #require(NSEvent.keyEvent(
    with: .keyDown, location: .zero, modifierFlags: [], timestamp: 0,
    windowNumber: 0, context: nil, characters: "\t", charactersIgnoringModifiers: "\t",
    isARepeat: false, keyCode: 48))
  chat.editor.keyDown(with: tab)
  #expect(chat.draft.freshContext)
  #expect(chat.editor.string.isEmpty)
}

@Test func notificationsIdentifyRequestsAndRunOutcomes() {
  let working = Chat(id: "chat", projectID: "project", title: "Chat", status: .working, updatedAt: .now)
  var finished = working
  finished.status = .done
  finished.resultID = "completed run"
  #expect(AttentionKind.outcome(previous: working, current: finished) == .finished)
  #expect(AttentionKind.outcome(previous: finished, current: finished) == nil)
  #expect(AttentionKind.outcome(previous: nil, current: finished) == nil)
  var failed = working
  failed.status = .needsYou
  failed.failed = true
  failed.resultID = "failed run"
  #expect(AttentionKind.outcome(previous: working, current: failed) == .failed)
  var request = working
  request.requestID = "question"
  #expect(AttentionKind.outcome(previous: working, current: request) == .request)
}

@Test @MainActor func findOpensGroupedActivitiesAndEscapeClosesFind() throws {
  let server = FixtureServer()
  let app = Application(server: server, live: false)
  let workspace = app.workspace
  workspace.tabs.open("chat")
  workspace.displayTab()
  let chat = try #require(workspace.focused)
  func step(_ id: String, _ text: String) -> ChatMessage {
    ChatMessage(id: id, role: .tool, text: text, createdAt: .now,
      isCommand: true, runID: "run", detail: .tool(input: "echo", output: text, exitCode: 0))
  }
  chat.transcript.accept(.snapshot([step("one", "hidden needle"), step("two", "other match needle")]))
  app.installMenus()
  workspace.layoutSubtreeIfNeeded()
  let shortcuts = try #require(NSApp.mainMenu)
  let find = try pressKey("f", code: 3, flags: .command, in: app.main)
  #expect(shortcuts.performKeyEquivalent(with: find))
  #expect(chat.finding)
  chat.findBar.field.stringValue = "needle"
  chat.findBar.controlTextDidChange(Notification(name: NSControl.textDidChangeNotification))
  #expect(chat.findBar.count.stringValue == "1 of 2")
  let next = try pressKey("g", code: 5, flags: .command, in: app.main)
  #expect(shortcuts.performKeyEquivalent(with: next))
  #expect(chat.findBar.count.stringValue == "2 of 2")
  #expect(chat.transcript.mounted == 2)
  let escape = try pressKey("\u{1b}", code: 53, flags: [], in: app.main)
  #expect(workspace.route(escape) == nil)
  #expect(!chat.finding)
}

@Test @MainActor func markUnreadPersistsUntilChatIsOpened() async throws {
  let server = FixtureServer()
  var shell = server.shell().makeAsyncIterator()
  let state = try #require(try await shell.next())
  let app = Application(server: server, live: true)
  let workspace = app.workspace
  workspace.update(state)
  let id = try #require(workspace.focused?.id)
  workspace.performCommand("Mark as Unread")
  let unread = try #require(try await shell.next())
  workspace.update(unread)
  #expect(unread.chats.first { $0.id == id }?.unread == true)
  workspace.open(id)
  let read = try #require(try await shell.next())
  #expect(read.chats.first { $0.id == id }?.unread == false)
}

@Test @MainActor func resumeAndStopUseTheChatRun() async throws {
  let server = FixtureServer()
  var shell = server.shell().makeAsyncIterator()
  let state = try #require(try await shell.next())
  let app = Application(server: server, live: false)
  let workspace = app.workspace
  workspace.update(state)
  let chat = try #require(workspace.focused)
  chat.working = false
  chat.resumableRun = "interrupted"
  chat.refresh()
  #expect(!chat.resumeButton.isHidden)
  chat.resumeButton.performClick(nil)
  let resumed = try #require(try await shell.next())
  #expect(resumed.chats.first { $0.id == chat.id }?.activeRunID == "interrupted")
  workspace.update(resumed)
  let escape = try pressKey("\u{1b}", code: 53, flags: [], in: app.main)
  #expect(workspace.route(escape) == nil)
  #expect(!chat.stoppingRun)
  #expect(workspace.route(escape) == nil)
  let stopped = try #require(try await shell.next())
  #expect(stopped.chats.first { $0.id == chat.id }?.status == .idle)
}

@Test @MainActor func controlReturnSteersTheTypedMessageIntoTheActiveRun() async throws {
  let server = FixtureServer()
  var shell = server.shell().makeAsyncIterator()
  let state = try #require(try await shell.next())
  let id = try #require(state.chats.first?.id)
  try await server.send(.resume(id, runID: "running"))
  let working = try #require(try await shell.next())
  let app = Application(server: server, live: false)
  app.workspace.update(working)
  let chat = try #require(app.workspace.focused)
  var timeline = server.chat(id).makeAsyncIterator()
  _ = try await timeline.next()
  chat.editor.string = "Take the shorter route"
  chat.editor.didChangeText()
  #expect(chat.sendActionMenu().items.map(\.title) == ["Queue after current run", "Steer current run"])
  let controlReturn = try pressKey("\r", code: 36, flags: .control, in: app.main)
  app.installMenus()
  try #require(NSApp.mainMenu?.performKeyEquivalent(with: controlReturn) == true)
  guard case .upsert(let sent) = try await timeline.next() else {
    Issue.record("Expected a sent message")
    return
  }
  #expect(sent.text == "Take the shorter route")
  #expect(sent.runID == "running")
  #expect(sent.state != .queued)
}

@MainActor
func pressKey(_ text: String, code: UInt16, flags: NSEvent.ModifierFlags, in window: NSWindow) throws -> NSEvent {
  let key = flags.contains(.shift) ? text.uppercased() : text
  return try #require(NSEvent.keyEvent(
    with: .keyDown, location: .zero, modifierFlags: flags, timestamp: 0,
    windowNumber: window.windowNumber, context: nil, characters: key, charactersIgnoringModifiers: key,
    isARepeat: false, keyCode: code))
}

@Test @MainActor func dailyShortcutsHaveUniqueMenuEquivalents() {
  let app = Application(server: FixtureServer(), live: false)
  let shortcuts = app.workspace.commands.filter { !$0.key.isEmpty }
  let bindings = Dictionary(grouping: shortcuts) { "\($0.flags.rawValue):\($0.menuKey)" }
  #expect(bindings.values.allSatisfy { $0.count == 1 })
  #expect(shortcuts.first { $0.title == "Reopen Closed Tab" }?.menuKey == "T")
  #expect(shortcuts.first { $0.title == "Search Project…" }?.menuKey == "F")
}

@Test @MainActor func terminalFindKeepsItsShortcutInASplit() async throws {
  let server = FixtureServer()
  var stream = server.shell().makeAsyncIterator()
  let state = try #require(try await stream.next())
  let app = Application(server: server, live: false)
  let workspace = app.workspace
  workspace.update(state)
  let id = try #require(workspace.focused?.id)
  let terminal = Pane.terminal(id, "fixture")
  workspace.showPanel(terminal)
  let host = try #require(workspace.panes[terminal])
  app.installMenus()
  let menu = try #require(NSApp.mainMenu)
  #expect(menu.performKeyEquivalent(with: try pressKey("f", code: 3, flags: .command, in: app.main)))
  #expect(host.finding)
  workspace.focus(.chat(id))
  #expect(menu.performKeyEquivalent(with: try pressKey("f", code: 3, flags: .command, in: app.main)))
  #expect(workspace.focused?.finding == true)
}

@Test @MainActor func workspaceTabMenuUsesShippedOrder() async throws {
  let server = FixtureServer(sample: true)
  var stream = server.shell().makeAsyncIterator()
  let app = Application(server: server, live: false)
  let workspace = app.workspace
  workspace.update(try #require(try await stream.next()))
  let id = try #require(workspace.tabs.active)
  let menu = workspace.tabMenu(id)
  #if FOX_STORE
    #expect(menu.items.filter { !$0.isSeparatorItem }.map(\.title)
      == ["Rename", "Mark as unread", "Mute", "Move to new window", "Close", "Close others", "Close to the right"])
  #else
    #expect(menu.items.filter { !$0.isSeparatorItem }.map(\.title)
      == ["Rename", "Mark as unread", "Mute", "Chat actions", "Move to new window", "Close", "Close others", "Close to the right"])
  #endif
  #expect(menu.items.last?.isEnabled == false)
}

@Test @MainActor func paneArrangementCommandsAreReachable() {
  let app = Application(server: FixtureServer(sample: true), live: false)
  let commands = app.catalog().filter { $0.group == "Pane" }
  for title in ["Swap with Next Pane", "Equalize Pane Sizes", "Shrink Focused Pane", "Expand Focused Pane"] {
    #expect(commands.contains { $0.title == title && !$0.key.isEmpty })
  }
}

@Test @MainActor func tabPreferencesSurviveSavedWorkspaceAndCanBeReversed() async throws {
  let (app, state) = try await tabFixture()
  let w = app.workspace
  let first = try #require(state.chats.first?.id)
  let tab = try #require(w.tabs.containing(.chat(first)))
  w.perform(.mute, on: tab)
  #expect(w.tabMenu(tab).items.contains { $0.title == "Unmute" })
  #expect(try JSONDecoder().decode(Preferences.self, from: JSONEncoder().encode(w.p))
    .mutedChats?.contains(first) == true)
  w.perform(.mute, on: tab)
  #expect(!w.isTabMuted(.chat(first)))

  w.newChat()
  let draft = try #require(w.tabs.active)
  let pane = try #require(w.selected)
  w.renameTab(draft, to: "   Field notes   ")
  w.perform(.unread, on: draft)
  w.selectTab(tab)
  #expect(w.paneTitle(pane) == "Field notes")
  let restored = try JSONDecoder().decode(Tabs.self, from: JSONEncoder().encode(w.tabs))
  #expect(restored.markedUnread.contains(pane))
  #expect(restored.draftTitles[pane.chatID ?? ""] == "Field notes")
  w.selectTab(draft)
  #expect(!w.tabs.markedUnread.contains(pane))
  w.close(draft)
  w.reopenClosedTab()
  #expect(w.tabs.active == draft && w.paneTitle(pane) == "Field notes")
}

@Test @MainActor func keyboardArrangementPersistsSelectionAndRatios() async throws {
  let (app, state) = try await tabFixture()
  let w = app.workspace
  let first = Pane.chat(state.chats[0].id)
  let second = Pane.chat(state.chats[1].id)
  w.showPanel(second)
  w.focus(second)
  app.installMenus()
  let menu = try #require(NSApp.mainMenu)
  let commands = app.catalog()
  func run(_ title: String) throws {
    let command = try #require(commands.first { $0.title == title })
    let keys: [Int: UInt16] = [NSLeftArrowFunctionKey: 123, NSRightArrowFunctionKey: 124,
      NSUpArrowFunctionKey: 126, NSDownArrowFunctionKey: 125]
    let code = command.menuKey.unicodeScalars.first.flatMap { keys[Int($0.value)] } ?? 0
    let event = try pressKey(command.menuKey, code: code, flags: command.flags, in: app.main)
    #expect(menu.performKeyEquivalent(with: event), Comment(rawValue: title))
    w.layoutSubtreeIfNeeded()
  }
  let before = try #require(w.tabs.layout)
  try run("Expand Focused Pane")
  let expanded = try #require(w.tabs.layout)
  #expect(expanded != before)
  #expect(expanded.frame(of: second, in: w.canvas.bounds)!.width
    > before.frame(of: second, in: w.canvas.bounds)!.width)
  try run("Shrink Focused Pane")
  let shrunk = try #require(w.tabs.layout?.frame(of: second, in: w.canvas.bounds))
  #expect(shrunk.width < expanded.frame(of: second, in: w.canvas.bounds)!.width)
  try run("Swap with Next Pane")
  #expect(w.leaves == [second, first] && w.selected == second)
  for (position, down, expected) in [
    ("Left", false, [second, first]), ("Right", false, [first, second]),
    ("Top", true, [second, first]), ("Bottom", true, [first, second]),
  ] {
    try run("Move Pane to " + position)
    let layout = try #require(w.tabs.layout)
    guard case .split(_, let axis, _, _, _) = layout else {
      Issue.record("A keyboard move flattened the split."); return
    }
    #expect(axis == down && w.leaves == expected && w.selected == second)
  }
  try run("Move Pane to Right")
  try run("Equalize Pane Sizes")
  let frame = try #require(w.tabs.layout?.frame(of: second, in: w.canvas.bounds))
  #expect(abs(frame.width - w.canvas.bounds.width / 2) <= 1)
  try run("Zoom Pane")
  #expect(w.zoomed == second)
  try run("Zoom Pane")
  #expect(w.zoomed == nil)
  let restored = try JSONDecoder().decode(Tabs.self, from: JSONEncoder().encode(w.tabs))
  #expect(restored.layout == w.tabs.layout && restored.active.flatMap(restored.focused) == second)
}

@Test @MainActor func terminalRenameAndResetUseTheSessionIdentity() async throws {
  let server = FixtureServer(sample: true)
  var shell = server.shell().makeAsyncIterator()
  let app = Application(server: server, live: false)
  let workspace = app.workspace
  workspace.update(try #require(try await shell.next()))
  let chat = try #require(workspace.selected?.chatID)
  let ref = TerminalRef(chatID: chat, terminalID: "route-check")
  var stream = server.terminals().makeAsyncIterator()
  _ = try await stream.next()
  try await server.send(.openTerminal(ref, cwd: "/sample/trail-map", size: .init(cols: 80, rows: 24)))
  workspace.terminals = try #require(try await stream.next())
  let pane = Pane.terminal(chat, ref.terminalID)
  workspace.showPanel(pane)
  workspace.layoutSubtreeIfNeeded()
  let host = try #require(workspace.panes[pane])
  let header = host.header
  func edit(_ name: String, cancel: Bool) throws {
    let event = try workspaceMouse(.rightMouseDown, .init(x: 40, y: 12), in: header)
    let menu = try #require(header.menu(for: event))
    let action = try #require(menu.item(withTitle: "Rename"))
    #expect(NSApp.sendAction(try #require(action.action), to: action.target, from: action))
    let field = try #require(header.subviews.compactMap { $0 as? WorkspaceNameField }.first)
    #expect(field.accessibilityLabel() == "Terminal name")
    field.stringValue = name
    #expect(field.control(field, textView: NSTextView(),
      doCommandBy: cancel ? #selector(NSResponder.cancelOperation(_:)) : #selector(NSResponder.insertNewline(_:))))
  }
  try edit("Discarded name", cancel: true)
  try edit("Route check", cancel: false)
  workspace.terminals = try #require(try await stream.next())
  #expect(workspace.terminals.first?.ref == ref)
  host.layout()
  #expect(host.label.stringValue == "Route check")
  #expect(header.toolTip?.components(separatedBy: " · ").first == "trail-map")
  try edit("", cancel: false)
  workspace.terminals = try #require(try await stream.next())
  #expect(host.label.stringValue == "Shell")
}

@Test @MainActor func workspaceTerminalLaunchUsesSeparateSavedDraft() async throws {
  let server = FixtureServer(sample: true)
  let app = Application(server: server, live: false)
  let w = app.workspace
  w.setFrameSize(NSSize(width: 1440, height: 900))
  let project = Project(id: "trail-map", name: "trail-map", path: "/sample/trail-map")
  w.update(.init(projects: [project]))
  #expect(w.workspaceLaunchMenu().items.map(\.title) == ["Chat", "Terminal"])
  let old = w.tabs.active
  var stream = server.terminals().makeAsyncIterator()
  _ = try await stream.next()
  w.layout()
  w.newTab.performClick(nil)
  let launchMenu = try #require(w.workspaceMenu)
  let launch = try #require(allViews(launchMenu).compactMap { $0 as? ActionButton }
    .first { $0.accessibilityLabel() == "Terminal" && $0.isEnabled })
  launch.performClick(nil)
  let terminal = try #require(try await stream.next()?.first)
  #expect(terminal.cwd == project.path && w.selected == .terminal(terminal.threadId, terminal.terminalId))
  #expect(w.drafts[terminal.threadId]?.newChat?.projectID == project.id)
  #expect(w.tabs.active != old)
  #expect(w.workspaceLaunchMenu().items.map(\.title) == ["Terminal", "Chat"])
  await w.splitWorkspaceTerminal()?.value
  let split = try #require(try await stream.next())
  #expect(split.count == 2 && split.allSatisfy { $0.threadId == terminal.threadId })
  #expect(w.leaves.count == 2)
  let previousMenu = NSApp.mainMenu
  app.installMenus()
  defer { NSApp.mainMenu = previousMenu }
  let previousTab = w.tabs.active
  let shortcut = try pressKey("t", code: 17, flags: [.command, .option], in: app.main)
  #expect(NSApp.mainMenu?.performKeyEquivalent(with: shortcut) == true)
  let latest = try #require(try await stream.next())
  #expect(latest.count == 3 && w.tabs.active != previousTab && w.selected?.terminalRef != nil)
  w.connected = false
  #expect(w.workspaceLaunchMenu().items.map(\.title) == ["Chat"])
  #expect(w.launchWorkspaceTerminal(project, kind: "terminal", agent: nil, model: nil) == nil)
}

@Test @MainActor func splitMenuHidesAndRestoresAllTerminalPanes() async throws {
  let (app, _) = try await tabFixture()
  let w = app.workspace
  let chat = try #require(w.selected?.chatID)
  for index in 1...3 {
    w.showPanel(.terminal(chat, "sample-\(index)"), down: index > 1)
  }
  let original = try #require(w.tabs.layout)
  #expect(original.leaves.count == 4)
  #expect(w.tabSubject(try #require(w.tabs.active)) == .chat(chat))
  func clickToggle(checked: Bool) throws {
    let item = try #require(w.workspaceSplitMenu().item(withTitle: "Terminal"))
    #expect((item.state == .on) == checked)
    #expect(NSApp.sendAction(try #require(item.action), to: item.target, from: item))
  }
  try clickToggle(checked: true)
  #expect(w.leaves == [.chat(chat)])
  #expect(!w.isWorkspaceSplitOpen(.terminal))
  w.tabs = try JSONDecoder().decode(Tabs.self, from: JSONEncoder().encode(w.tabs))
  try clickToggle(checked: false)
  #expect(w.tabs.layout == original)
  #expect(w.isWorkspaceSplitOpen(.terminal))
  #expect(w.selected == .terminal(chat, "sample-3"))
  let previousMenu = NSApp.mainMenu
  app.installMenus()
  defer { NSApp.mainMenu = previousMenu }
  let menu = try #require(NSApp.mainMenu)
  let commandJ = try pressKey("j", code: 38, flags: .command, in: app.main)
  #expect(menu.performKeyEquivalent(with: commandJ))
  #expect(w.leaves == [.chat(chat)])
  #expect(menu.performKeyEquivalent(with: commandJ))
  #expect(w.tabs.layout == original)
}

@Test @MainActor func closingIdleTerminalPaneEndsItsFixtureSession() async throws {
  let server = FixtureServer(sample: true)
  var shell = server.shell().makeAsyncIterator()
  let app = Application(server: server, live: false)
  let w = app.workspace
  w.update(try #require(try await shell.next()))
  let chat = try #require(w.selected?.chatID)
  let ref = TerminalRef(chatID: chat, terminalID: "route-check")
  var sessions = server.terminals().makeAsyncIterator()
  _ = try await sessions.next()
  try await server.send(.openTerminal(ref, cwd: "/sample/trail-map", size: .init(cols: 80, rows: 24)))
  w.terminals = try #require(try await sessions.next())
  let pane = Pane.terminal(ref.chatID, ref.terminalID)
  w.showPanel(pane)
  w.panes[pane]?.close.run?()
  #expect(!w.leaves.contains(pane))
  if w.terminals.contains(where: { $0.ref == ref && $0.hasRunningSubprocess == false }) {
    #expect(try await sessions.next()?.isEmpty == true)
  }
}

@Test @MainActor func compactTabDropUsesPresentedFrameAndFocus() async throws {
  let (app, state) = try await tabFixture()
  let w = app.workspace
  let target = Pane.chat(state.chats[0].id)
  let second = Pane.chat(state.chats[1].id)
  let source = Pane.chat(state.chats[2].id)
  w.open(source.chatID!)
  let dragID = try #require(w.tabs.active)
  w.open(target.chatID!)
  w.showPanel(second)
  w.arrangePanes(.split(UUID(), false, 0.25, .pane(target), .pane(second)))
  w.focus(target)
  app.main.setContentSize(NSSize(width: 750, height: 700))
  w.layoutSubtreeIfNeeded()
  #expect(!w.switchPane.isHidden)
  let host = try #require(w.panes[target])
  let start = NSPoint(x: 200, y: 12)
  let drop = host.convert(NSPoint(x: host.bounds.width - 5, y: host.bounds.midY), to: nil)
  w.beginDrag(tab: dragID, pane: nil, at: start)
  w.trackDrag(at: drop)
  let preview = w.dropHighlight.frame
  #expect(!w.dropHighlight.isHidden)
  w.endDrag(at: drop)
  w.layoutSubtreeIfNeeded()
  let moved = try #require(w.panes[source])
  #expect(w.selected == source && !moved.isHidden)
  #expect(preview.maxX == w.bounds.maxX - 4)
}

@Test @MainActor func tabButtonArrowsMoveSelectAndDelete() async throws {
  let (app, state) = try await tabFixture()
  let w = app.workspace
  let first = try #require(w.tabs.active)
  w.open(state.chats[1].id)
  let second = try #require(w.tabs.active)
  let button = try #require(w.tabCells[second]?.button)
  button.keyDown(with: try pressKey(String(UnicodeScalar(NSLeftArrowFunctionKey)!), code: 123,
    flags: .option, in: app.main))
  #expect(w.tabs.ids == [second, first])
  button.keyDown(with: try pressKey(String(UnicodeScalar(NSRightArrowFunctionKey)!), code: 124,
    flags: [], in: app.main))
  #expect(w.tabs.active == first)
  let other = try #require(w.tabCells[first]?.button)
  other.keyDown(with: try pressKey("\u{7f}", code: 51, flags: [], in: app.main))
  #expect(w.tabs.ids == [second] && w.tabs.active == second)
}

@Test @MainActor func compactMenusExposeTabAndPaneDestinations() async throws {
  let (app, state) = try await tabFixture()
  let w = app.workspace
  let first = try #require(w.tabs.active)
  w.newChat()
  let draft = try #require(w.tabs.active)
  w.renameTab(draft, to: "Field notes")
  w.open(state.chats[2].id)
  w.close(try #require(w.tabs.active))
  w.selectTab(first)
  let other = Pane.chat(state.chats[1].id)
  w.showPanel(other)
  w.arrangePanes(.split(UUID(), false, 0.25, .pane(.chat(state.chats[0].id)), .pane(other)))
  app.main.setContentSize(NSSize(width: 720, height: 680))
  w.layoutSubtreeIfNeeded()
  #expect(!w.compactTabs.isHidden && !w.switchPane.isHidden)
  let menu = w.compactTabMenu()
  #expect(menu.item(withTitle: "Field notes") != nil)
  #expect(menu.item(withTitle: "New tab")?.submenu != nil)
  #expect(menu.item(withTitle: "Reopen tab") != nil)
  let visible = try #require(w.selected)
  let hidden = try #require(w.leaves.first { $0 != visible })
  let switchMenu = w.paneSelectionMenu()
  let destination = try #require(switchMenu.item(withTitle: w.paneTitle(hidden)))
  #expect(NSApp.sendAction(try #require(destination.action), to: destination.target, from: destination))
  #expect(w.selected == hidden)
  let select = try #require(menu.item(withTitle: "Field notes"))
  #expect(NSApp.sendAction(try #require(select.action), to: select.target, from: select))
  #expect(w.tabs.active == draft)
}


@Test @MainActor func closeOthersPreservesDockedSessions() async throws {
  let server = FixtureServer(sample: true)
  let app = Application(server: server, live: false)
  let w = app.workspace
  var updates = server.shell().makeAsyncIterator()
  w.update(try #require(try await updates.next()))
  let chat = try #require(w.selected?.chatID)
  let splitTab = try #require(w.tabs.active)
  var sessions = server.terminals().makeAsyncIterator()
  _ = try await sessions.next()
  for id in ["first", "second"] {
    try await server.send(.openTerminal(.init(chatID: chat, terminalID: id), cwd: "/sample/trail-map",
      size: .init(cols: 80, rows: 24)))
    w.terminals = try #require(try await sessions.next())
    w.showPanel(.terminal(chat, id))
  }
  w.toggleWorkspaceSplit(.terminal)
  let standalone = Pane.terminal("standalone", "shell")
  try await server.send(.openTerminal(try #require(standalone.terminalRef), cwd: "/sample/field-notes",
    size: .init(cols: 80, rows: 24)))
  w.terminals = try #require(try await sessions.next())
  w.tabs.insert(.pane(standalone))
  w.displayTab()
  w.newChat()
  let keep = try #require(w.tabs.active)
  let menu = w.tabMenu(keep)
  let close = try #require(menu.item(withTitle: "Close others"))
  #expect(NSApp.sendAction(try #require(close.action), to: close.target, from: close))
  #expect(w.tabs.active == keep && w.tabs.layouts[splitTab] == nil)
  if w.tabs.layouts[splitTab] == nil, w.terminalCloseOffer != nil {
    w.finishTerminalClose()
    let remaining = try #require(try await sessions.next())
    #expect(Set(remaining.map(\.terminalId)) == ["first", "second"])
  }
}

@Test @MainActor func quickTerminalKeepsProjectSessionOutsideWorkspaceTabs() async throws {
  let server = FixtureServer(sample: true)
  let w = Workspace(server, Preferences(), Tabs(), live: false)
  let quick = QuickTerminal(w.s)
  quick.open(from: w, showWindow: false)
  #expect(quick.terminal == nil && quick.opening == nil)
  let project = Project(id: "trail-map", name: "trail-map", path: "/sample/trail-map")
  w.update(.init(projects: [project]))
  let order = w.tabs.ids
  var sessions = server.terminals().makeAsyncIterator()
  _ = try await sessions.next()
  quick.open(from: w, showWindow: false)
  await quick.opening?.value
  #expect(quick.terminal != nil)
  if quick.terminal != nil {
    let opened = try #require(try await sessions.next()?.first)
    #expect(opened.ref == .init(chatID: "quick-terminal", terminalID: project.id))
  }
  #expect(w.tabs.ids == order)
  quick.close()
  #expect(quick.terminal == nil)
}

@Test(.timeLimit(.minutes(1))) @MainActor func busyTerminalCloseCanBeCancelledAndConfirmed() async throws {
  let server = FixtureServer(sample: true)
  let app = Application(server: server, live: false)
  let w = app.workspace
  var state = server.shell().makeAsyncIterator()
  w.update(try #require(try await state.next()))
  let chat = try #require(w.selected?.chatID)
  let ref = TerminalRef(chatID: chat, terminalID: "route-check")
  var sessions = server.terminals().makeAsyncIterator()
  _ = try await sessions.next()
  try await server.send(.openTerminal(ref, cwd: "/sample/trail-map", size: .init(cols: 80, rows: 24)))
  let idle = try #require(try await sessions.next()?.first)
  w.terminals = try JSONDecoder().decode([TerminalInfo].self, from: JSONSerialization.data(withJSONObject: [[
    "threadId": idle.threadId, "terminalId": idle.terminalId, "cwd": idle.cwd, "label": "Route check",
    "status": idle.status, "hasRunningSubprocess": true,
  ]]))
  let pane = Pane.terminal(ref.chatID, ref.terminalID)
  w.showPanel(pane)
  let terminal = try #require(w.panes[pane]?.content as? TerminalView)
  w.terminalCloseConfirmation = { _, _ in Issue.record("One terminal closes without a question") }
  _ = terminal.prefixAction?("x")
  #expect(!w.leaves.contains(pane))
  #expect(w.terminalCloseOffer?.name == "Route check")
  w.finishTerminalClose(undo: true)
  #expect(w.leaves.contains(pane) && w.terminals.contains { $0.ref == ref })
  _ = terminal.prefixAction?("x")
  #expect(w.terminalCloseOffer?.count == 1)
  w.finishTerminalClose()
  #expect(try await sessions.next()?.isEmpty == true)
  #expect(!w.leaves.contains(pane))
}

@Test @MainActor func terminalListRestoresAnUnshownSessionAndSavesPin() async throws {
  let server = FixtureServer(sample: true)
  let w = Workspace(server, Preferences(), Tabs(), live: false)
  w.setFrameSize(NSSize(width: 1440, height: 900))
  let project = Project(id: "trail-map", name: "trail-map", path: "/sample/trail-map")
  w.update(.init(projects: [project]))
  var sessions = server.terminals().makeAsyncIterator()
  _ = try await sessions.next()
  await w.launchWorkspaceTerminal(project, kind: "terminal", agent: nil, model: nil)?.value
  w.terminals = try #require(try await sessions.next())
  let first = try #require(w.selected)
  let tab = try #require(w.tabs.active)
  await w.splitWorkspaceTerminal()?.value
  w.terminals = try #require(try await sessions.next())
  let original = try #require(w.tabs.layout)
  await w.splitWorkspaceTerminal(split: false)?.value
  w.terminals = try #require(try await sessions.next())
  #expect(w.tabs.active == tab && w.selected != first && !w.leaves.contains(first))
  let session = try #require(first.terminalRef)
  try await server.send(.renameTerminal(session, name: "Route check"))
  w.terminals = try #require(try await sessions.next())
  w.layout()
  let dock = try #require(w.terminalDocks.values.first)
  let menu = dock.sessionMenu()
  let active = try #require(w.selected)
  let marked = menu.items.filter { $0.state == .on }
  #expect(marked.compactMap { ($0.representedObject as? WorkspaceMenuRowActions)?.pane } == [active])
  let row = try #require(menu.item(withTitle: "Route check")?.representedObject as? WorkspaceMenuRowActions)
  #expect(row.pane == first && row.close.isEnabled)
  #expect(row.menu.items.map(\.title) == ["Rename", "Close Terminal"])
  for name in ["Pin the terminal list", "Route check"] {
    let action = try #require(menu.item(withTitle: name))
    #expect(NSApp.sendAction(try #require(action.action), to: action.target, from: action))
  }
  #expect(w.selected == first && w.tabs.ids.last == tab)
  #expect(w.tabs.layout == original)
  #expect(menu.item(withTitle: "Route check")?.representedObject is WorkspaceMenuRowActions)
  let restored = try JSONDecoder().decode(Tabs.self, from: JSONEncoder().encode(w.tabs))
  #expect(restored.terminalListPinned)
  #expect(restored.inactiveTerminalGroups == w.tabs.inactiveTerminalGroups)
}

@Test @MainActor func previewFocusPreservesChatTabIdentity() async throws {
  let (app, state) = try await tabFixture()
  let w = app.workspace
  let chat = state.chats[0].id
  let tab = try #require(w.tabs.active)
  let preview = Pane.browser(UUID())
  w.showPanel(preview)
  #expect(w.selected == preview)
  #expect(w.tabSubject(tab) == .chat(chat))
  #expect(w.current?.id == chat)
  #expect(w.canPerform(.rename, on: tab))
}

@Test @MainActor func keyboardSizingRespectsSavedDockWidth() async throws {
  let (app, state) = try await tabFixture()
  let w = app.workspace
  let chat = Pane.chat(state.chats[0].id)
  let changes = Pane.dock(.changes, state.chats[0].id)
  w.showPanel(changes, beside: chat)
  app.main.setContentSize(NSSize(width: 1440, height: 900))
  w.tabs.dockWidths["Changes"] = 420
  w.needsLayout = true
  w.layoutSubtreeIfNeeded()
  let host = try #require(w.panes[changes])
  let original = host.frame.width
  w.sizePanes { $0.resizing(changes, by: 0.05) }
  w.layoutSubtreeIfNeeded()
  #expect(host.frame.width > original)
}

@Test @MainActor func splitMenuReplacesChangesWithFilesAtCapacity() throws {
  let w = Workspace(WorkspacePictureServer(), Preferences(), Tabs(), live: false)
  w.setFrameSize(NSSize(width: 1440, height: 900))
  let project = Project(id: "trail-map", name: "trail-map", path: "/sample/trail-map")
  w.update(.init(projects: [project], chats: [
    Chat(id: "trail", projectID: project.id, title: "Check route", status: .idle, updatedAt: .now),
  ]))
  w.layout()
  w.chromeChangesCount = 2
  w.layout()
  #expect(!w.rightPanel.isHidden)
  w.toggleWorkspaceSplit(.changes)
  w.layout()
  #expect(w.rightPanel.isHidden)
  let changes = try #require(w.selected)
  w.showPanel(.terminal("trail", "one"), down: true, beside: .chat("trail"))
  w.showPanel(.terminal("trail", "two"), down: true, beside: .terminal("trail", "one"))
  let layout = try #require(w.tabs.layout)
  #expect(layout.leaves.count == 4)
  let files = try #require(w.workspaceSplitMenu().item(withTitle: "Files"))
  #expect(files.isEnabled)
  #expect(NSApp.sendAction(try #require(files.action), to: files.target, from: files))
  #expect(w.tabs.layout == layout.replacing(changes, with: .pane(.dock(.files, "trail"))))
  #expect(w.workspaceSplitMenu().item(withTitle: "Files")?.state == .on)
  #expect(w.workspaceSplitMenu().item(withTitle: "Changes")?.state == .off)
  w.closePane(.dock(.files, "trail"))
  for index in 0..<9 { w.showPanel(.terminal("trail", "more-\(index)")) }
  #expect(w.leaves.count == Layout.limit)
  #expect(w.workspaceSplitMenu().item(withTitle: "Files")?.isEnabled == false)
  w.chromeChangesCount = 0
  w.layout()
  #expect(w.rightPanel.isHidden)
  w.connected = false
  #expect(w.workspaceSplitMenu().item(withTitle: "Files") == nil)
}

@Test @MainActor func dropOntoSavedChangesDockMatchesFinalFrame() throws {
  let app = Application(server: WorkspacePictureServer(), live: false)
  let workspace = app.workspace
  let project = Project(id: "trail-map", name: "trail-map", path: "/sample/trail-map")
  workspace.update(.init(projects: [project], chats: [
    Chat(id: "trail", projectID: project.id, title: "Check route", status: .idle, updatedAt: .now),
    Chat(id: "notes", projectID: project.id, title: "Review notes", status: .idle, updatedAt: .now),
  ]))
  workspace.inspectChanges()
  let dock = Pane.dock(.changes, "trail")
  workspace.separate(try #require(workspace.tabs.active), dock)
  let source = try #require(workspace.tabs.active)
  workspace.open("trail")
  workspace.tabs.dockWidths["Changes"] = 410
  app.main.setContentSize(NSSize(width: 1440, height: 900))
  workspace.layoutSubtreeIfNeeded()
  let host = try #require(workspace.panes[.chat("trail")])
  let drop = host.convert(NSPoint(x: host.bounds.width - 8, y: host.bounds.midY), to: nil)
  workspace.beginDrag(tab: source, pane: nil, at: NSPoint(x: 200, y: 12))
  workspace.trackDrag(at: drop)
  let mark = workspace.dropHighlight.frame
  #expect(!workspace.dropHighlight.isHidden)
  workspace.endDrag(at: drop)
  workspace.layoutSubtreeIfNeeded()
  let moved = try #require(workspace.panes[dock])
  #expect(mark.maxX == workspace.bounds.maxX - 4)
  #expect(abs(moved.frame.width + PaneView.gap - 410) <= PaneView.gap / 2)
}

@Test @MainActor func terminalMaximizeUsesWholePanelAndKeepsItsGroup() throws {
  let w = Workspace(FixtureServer(sample: true), Preferences(), Tabs(), live: false)
  w.setFrameSize(NSSize(width: 1440, height: 900))
  w.newChat("trail-map")
  let chat = try #require(w.selected)
  let id = try #require(chat.chatID)
  let a = Pane.terminal(id, "one"), b = Pane.terminal(id, "two")
  w.showPanel(a, down: true)
  for terminal in [a, b] {
    if terminal == b { w.showPanel(b, beside: a) }
    w.layout()
    let dock = try #require(w.terminalDocks.values.first)
    let toggle = try #require(dock.subviews.compactMap { $0 as? ActionButton }
      .first { $0.toolTip == "Maximize panel" })
    let height = try #require(w.panes[a]).frame.height
    toggle.run?()
    w.layout()
    #expect(w.panes[chat]?.isHidden == true)
    #expect(w.panes[a]?.frame.height ?? 0 > height)
    #expect(w.panes[terminal]?.isHidden == false)
    #expect(toggle.toolTip == "Restore panel size")
    toggle.run?()
    w.layout()
    #expect(w.panes[chat]?.isHidden == false)
    #expect(w.panes[a]?.frame.height == height)
  }
}

@Test @MainActor func agentSelectionUsesProjectDefaultsAndRememberedOptions() throws {
  let w = Workspace(FixtureServer(sample: true), Preferences(), Tabs(), live: false)
  let remembered = FoxModel(instanceId: "codex-work", model: "codex-medium",
    options: [.init("effort", .choice("high"))])
  let projectDefault = FoxModel(instanceId: "codex-work", model: "codex-fast",
    options: [.init("effort", .choice("low"))])
  let first = Provider(status: "ready", instanceId: "codex", driver: "codex", displayName: "Codex",
    models: [.init(slug: "codex-base", name: "Codex", capabilities: nil)])
  let second = Provider(status: "ready", instanceId: "codex-work", driver: "codex", displayName: "Codex",
    models: [.init(slug: remembered.model, name: "Codex Medium", capabilities: nil),
      .init(slug: projectDefault.model, name: "Codex Fast", capabilities: nil)])
  w.providers = [first, second]
  let trail = Project(id: "trail-map", name: "trail-map", path: "/sample/trail-map", defaultModelSelection: projectDefault)
  let notes = Project(id: "field-notes", name: "field-notes", path: "/sample/field-notes")
  w.rememberTerminalLaunchModel(remembered)
  #expect(w.terminalLaunchSelection(.codex, project: trail).1 == projectDefault)
  #expect(w.terminalLaunchSelection(.codex, project: notes).1 == remembered)
  let saved = try JSONDecoder().decode(Tabs.self, from: JSONEncoder().encode(w.tabs))
  #expect(saved.rememberedTerminalModels["codex-work"] == remembered)
  let settings = try JSONDecoder().decode(WorkspaceLaunchSettings.self, from: Data("""
    {"projectSettingsOverrides":{"trail-map":{"defaultModelSelection":null}}}
    """.utf8))
  w.launchSettings = settings
  #expect(w.terminalLaunchSelection(.codex, project: trail).1 == remembered)
}

@Test @MainActor func stoppedAgentShowsRecoveryAndContextTargetsOwningChat() async throws {
  let w = Workspace(FixtureServer(sample: true), Preferences(), Tabs(), live: false)
  let project = Project(id: "trail-map", name: "trail-map", path: "/sample/trail-map")
  w.update(.init(projects: [project], chats: [
    Chat(id: "trail", projectID: project.id, title: "Check route", status: .idle, updatedAt: .now),
  ]))
  let model = FoxModel(instanceId: "codex", model: "codex-fast")
  await w.launchWorkspaceTerminal(project, kind: "codex", agent: .codex, model: model)?.value
  let pane = try #require(w.selected)
  let owner = try #require(pane.chatID)
  let agent = try #require(w.panes[pane]?.content as? TerminalView)
  agent.onExit?(1)
  let failure = try #require(w.tabs.terminalLaunchFailures[pane])
  #expect(failure.stopped == true && failure.model == model)
  let recovery = try #require(w.panes[pane]?.content as? TerminalLaunchPanel)
  #expect(recovery.subviews.compactMap { ($0 as? ActionButton)?.title } == ["Try again", "Open a chat instead"])
  w.openFailedTerminalAsChat(pane)
  #expect(w.selected == .chat(owner) && w.focused?.draft.selection == model)

  let shell = Pane.terminal("trail", "route")
  w.showPanel(shell, down: true)
  w.addTerminalContext("git status\r\nclean", lines: 4...5, from: shell)
  #expect(w.focused?.id == "trail")
  #expect(w.drafts[owner]?.files.isEmpty == true)
  let chip = try #require(w.focused?.draft.files.first?.terminalContext)
  let context = try #require(TerminalMessageContext([chip]))
  #expect(chip.text == "git status\nclean")
  #expect(chip.label.contains("lines 4-5"))
  #expect(context.referencing(in: "Review").contains("t3-context://v1/terminal/"))
  #expect(w.focused?.editor.string.isEmpty == true)
}

@Test @MainActor func standaloneTerminalPrefixOpensMenuSplitsAndCyclesTabs() async throws {
  let server = FixtureServer(sample: true)
  let app = Application(server: server, live: false)
  let w = app.workspace
  let project = Project(id: "field-notes", name: "field-notes", path: "/sample/field-notes")
  w.update(.init(projects: [project]))
  w.newChat(project.id)
  let originalTab = try #require(w.tabs.active)
  await w.launchWorkspaceTerminal(project, kind: "terminal", agent: nil, model: nil)?.value
  let terminalTab = try #require(w.tabs.active)
  let pane = try #require(w.selected)
  let terminal = try #require(w.panes[pane]?.content as? TerminalView)
  _ = terminal.prefixAction?("c")
  #expect(w.workspaceMenu != nil)
  w.workspaceMenu?.dismiss()
  _ = terminal.prefixAction?("n")
  #expect(w.tabs.active == originalTab)
  w.selectTab(terminalTab)
  _ = terminal.prefixAction?("p")
  #expect(w.tabs.active == originalTab)
  w.selectTab(terminalTab)

  await w.splitWorkspaceTerminal(source: pane, down: false)?.value
  guard case .split(_, let down, _, let leading, _) = w.tabs.layout else {
    Issue.record("Missing horizontal terminal split")
    return
  }
  #expect(!down)
  #expect(w.tabSubject(terminalTab) == pane)
  await w.splitWorkspaceTerminal(source: try #require(w.selected), down: true)?.value
  guard case .split(_, false, _, _, .split(_, let vertical, _, _, _)) = w.tabs.layout else {
    Issue.record("Missing nested terminal split")
    return
  }
  #expect(vertical)
  #expect(leading == .pane(pane))
}

@Test @MainActor func workspaceToolbarShowsCurrentPlanAndPinnedSurface() throws {
  let w = Workspace(WorkspacePictureServer(), Preferences(), Tabs(), live: false)
  w.setFrameSize(NSSize(width: 1440, height: 900))
  let project = Project(id: "trail-map", name: "trail-map", path: "/sample/trail-map")
  let chat = Chat(id: "trail", projectID: project.id, title: "Check route", status: .idle, updatedAt: .now)
  w.update(.init(projects: [project], chats: [chat]))
  w.layoutSubtreeIfNeeded()
  let conversation = try #require(w.focused)
  w.tabs.pinnedWorkspaceSurface = .files
  let plan = ChatMessage(id: "plan", role: .assistant, text: "Check trail markers.",
    createdAt: .now, proposedPlan: true)
  conversation.acceptChatUpdate(.upsert(plan))
  #expect(w.workspaceQuickActions == [.files, .plan])
  w.layoutSubtreeIfNeeded()
  let action = try #require(w.workspaceShortcuts[.plan])
  #expect(!action.isHidden)
  action.run?()
  #expect(w.isWorkspaceSplitOpen(.plan))
  let saved = try JSONDecoder().decode(Tabs.self, from: JSONEncoder().encode(w.tabs))
  #expect(saved.pinnedWorkspaceSurface == .files)
}
