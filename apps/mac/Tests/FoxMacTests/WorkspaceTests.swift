import AppKit
import CryptoKit
import Foundation
import FoxTerm
import Testing

@testable import FoxKit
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
    workspace.tabs.ids = state.chats.prefix(3).map(\.id)
    workspace.tabs.active = first.id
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
  #expect((8...10).contains(rows.length))
  #expect(visible.contains(palette.table.rect(ofRow: NSMaxRange(rows) - 1)))
  #expect(w.bounds.contains(palette.frame))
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
  w.merge(a, nil, .pane(.chat(a)), b, .chat(b), false)
  #expect(w.leaves == [.chat(b), .chat(a)])
  w.tabs.layouts[b] = w.tabs.layout?.swapping(.chat(b), .chat(a))
  #expect(w.leaves == [.chat(a), .chat(b)])
  w.drafts[a]?.text = "Detach this draft"
  w.separate(b, .chat(a))
  app.detach(try #require(w.tabs.active), nil)
  let child = try #require(app.children.first)
  #expect(child.workspace.leaves == [.chat(a)])
  #expect(child.workspace.drafts[a] === w.drafts[a])
  #expect(w.leaves == [.chat(b)])
  var saved = SavedWorkspace(w)
  saved.windows = [SavedWorkspace(child.workspace)]
  let key = SymmetricKey(size: .bits256)
  #expect(
    try SavedWorkspace.open(saved.sealed(using: key), using: key).windows?.first?.tabs.layout?
      .leaves == [.chat(a)])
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

@Test @MainActor func fencedCode() async throws {
  NSApplication.shared.setActivationPolicy(.prohibited)
  let server = FixtureServer()
  var stream = server.chat("chat-0").makeAsyncIterator()
  guard case .snapshot(let items) = try await stream.next() else {
    throw FoxClientError.invalidFrame
  }
  var row = try #require(items.first { $0.role == .assistant })
  row.text = "Example\n```swift\nlet a = 3\n```\n$x_i$"
  let app = Application(server: server, live: false)
  var shell = server.shell().makeAsyncIterator()
  app.workspace.update(try #require(try await shell.next()))
  app.workspace.layoutSubtreeIfNeeded()
  let view = try #require(app.workspace.primary)
  view.transcript.accept(.snapshot([row]))
  func descendants(_ view: NSView) -> [NSView] { [view] + view.subviews.flatMap(descendants) }
  let short = descendants(view)
  let wrap = try #require(short.compactMap { $0 as? ActionButton }.first {
    $0.accessibilityLabel() == "Wrap lines"
  })
  #expect(wrap.image != nil && wrap.toolTip == "Wrap lines")
  let copy = try #require(short.compactMap { $0 as? ActionButton }.first {
    $0.accessibilityLabel() == "Copy code"
  })
  #expect(copy.image != nil && copy.toolTip == "Copy code")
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
  #expect(longScroll.hasHorizontalScroller)
  let longWrap = try #require(long.compactMap { $0 as? ActionButton }.first {
    $0.accessibilityLabel() == "Wrap lines"
  })
  longWrap.run?()
  #expect(!longScroll.hasHorizontalScroller && longScroll.hasVerticalScroller)
  #expect(longWrap.accessibilityLabel() == "Unwrap lines")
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
  let sidebar = SourceList(Style(Preferences()))
  let snapshot = Data(
    #"""
    {"kind":"snapshot","snapshot":{"snapshotSequence":1,"projects":[
      {"id":"p","title":"Project","workspaceRoot":"/sample"},
      {"id":"empty","title":"Empty","workspaceRoot":"/empty"}
    ],"threads":[
      {"id":"done","projectId":"p","title":"Done chat","status":"completed","updatedAt":"2026-04-01T10:00:04Z","lineage":{}},
      {"id":"pin","projectId":"p","title":"Pinned chat","status":"completed","updatedAt":"2026-04-01T10:00:03Z","lineage":{}},
      {"id":"wait","projectId":"p","title":"Waiting chat","status":"waiting","updatedAt":"2026-04-01T10:00:02Z","lineage":{}},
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
  for (name, ids) in [
    ("Needs you", ["wait"]), ("Pinned", ["pin"]), ("Done", ["done"]),
    ("Project", ["done", "pin", "wait"]), ("Empty", []),
  ] {
    let index = try #require(sidebar.entries.firstIndex { $0.name == name })
    let header = sidebar.entries[index]
    #expect(header.count == ids.count)
    #expect(header.countLabel == (ids.isEmpty ? nil : String(ids.count)))
    if name == "Done" { #expect(header.accessibilityName == "Done, 1 chat") }
    let rows = sidebar.entries.dropFirst(index + 1).prefix { $0.chat != nil }
    #expect(Set(rows.compactMap { $0.chat?.id }) == Set(ids))
  }
  let removed = Data(
    #"""
    {"kind":"thread.removed","sequence":2,"location":"active","threadId":"pin"}
    """#.utf8)
  let archived = shell.apply(try decoder.decode(WireShell.self, from: removed))
  #expect(archived)
  sidebar.update(shell.state, nil)
  #expect(!sidebar.entries.contains { $0.name == "Pinned" || $0.chat?.id == "pin" })
  #expect(sidebar.entries.first { $0.name == "Project" }?.count == 2)

  let removedParent = Data(
    #"""
    {"kind":"thread.removed","sequence":3,"location":"active","threadId":"done"}
    """#.utf8)
  let parentArchived = shell.apply(try decoder.decode(WireShell.self, from: removedParent))
  #expect(parentArchived)
  sidebar.update(shell.state, nil)
  #expect(sidebar.entries.first { $0.name == "Project" }?.count == 1)
  #expect(sidebar.entries.filter { $0.chat?.id == "worker" }.count == 1)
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
    #expect(view.subject.lineBreakMode == .byTruncatingMiddle)
    #expect(view.subject.frame.width < view.subject.intrinsicContentSize.width)
    let baseline = view.verb.frame.minY + view.verb.firstBaselineOffsetFromTop
    #expect(abs((view.subject.font?.xHeight ?? 0) - (view.verb.font?.xHeight ?? 0)) < 0.25)
    for field in fields {
      #expect(abs(field.frame.minY + field.firstBaselineOffsetFromTop - baseline) < 0.1)
      #expect(field.frame.minY >= 0 && field.frame.maxY <= height)
    }
    for (first, next) in zip(fields, fields.dropFirst()) {
      #expect(first.frame.maxX < next.frame.minX)
    }
    #expect(view.chevron.frame.maxX < view.verb.frame.minX)
    #expect(right.last?.frame.maxX == view.bounds.maxX)
    #expect(right.map(\.stringValue) == ["exit 1", "12.4 s"])
    for label in right { #expect(label.frame.width >= label.intrinsicContentSize.width) }

    var item = ChatMessage(id: "edit", role: .diff, text: "", createdAt: .now)
    item.detail = .diff(path: "Sources/Distance.swift", patch: "-old\n+new")
    item.duration = 0.9
    let edit = item.activityMetadata
    #expect(edit.duration == nil && edit.additions == "+1" && edit.deletions == "−1")
    item.detail = .tool(input: "git diff --check", output: nil, exitCode: 0)
    #expect(item.activityMetadata.exit == nil)
    item.isCommand = true
    item.state = .failed
    #expect(item.activityTitle.verb == "Command failed")
    item.state = .interrupted
    #expect(item.activityTitle.verb == "Stopped command")
  }
}
