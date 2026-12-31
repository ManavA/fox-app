import AppKit
import FoxTerm
import Testing

@testable import FoxKit
@testable import FoxMac

private struct LookTerminal: TerminalSession {
  func events() -> AsyncThrowingStream<TerminalEvent, Error> {
    AsyncThrowingStream { continuation in
      continuation.yield(.snapshot(Data("trail-map % git diff --stat\r\n distance.ts | 2 +-\r\ntrail-map % ".utf8)))
      continuation.yield(.title("Terminal 1"))
      continuation.finish()
    }
  }
  func write(_ bytes: Data) async throws {}
  func resize(_ size: TerminalSize) async throws {}
}

@Suite(.serialized) struct LookPictures {
  @Test(.enabled(if: ProcessInfo.processInfo.environment["FOX_LOOK_PICTURES"] != nil))
  @MainActor func capture() async throws {
    let env = ProcessInfo.processInfo.environment
    let root = URL(filePath: try #require(env["FOX_LOOK_PICTURES"]))
    let only = env["FOX_LOOK_ONLY"].map { Set($0.split(separator: ",").map(String.init)) }
    let styles = (env["FOX_LOOK_STYLES"] ?? "dark,light").split(separator: ",").map(String.init)
    let widths = (env["FOX_LOOK_WIDTHS"] ?? "1280").split(separator: ",").compactMap { Double($0) }
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    func wants(_ name: String) -> Bool { only?.contains(name) ?? true }
    for style in styles {
      var preferences = Preferences()
      preferences.boringSidebarEnabled = false
      preferences.mode = style.hasSuffix("light") || style == "paper" ? .light : .dark
      let labels = ["paper": "Paper", "hacker": "Hacker", "kanagawalight": "Kanagawa", "solarizedlight": "Solarized"]
      if let label = labels[style] {
        preferences.look = try #require(Look.allCases.first { $0.label == label }, "\(Look.allCases.map(\.label))")
      }
      if style.hasPrefix("terminal") { preferences.appLook = .terminal }
      let window = LookFixture.Window(contentRect: NSRect(x: 0, y: 0, width: 1280, height: 860),
        styleMask: [.titled, .fullSizeContentView, .closable, .resizable], backing: .buffered, defer: false)
      window.isReleasedWhenClosed = false
      defer { window.close() }
      let workspace = try LookFixture.workspace(window, preferences)
      let chat = try #require(workspace.focused)
      chat.existingCheckout = try JSONDecoder().decode(ComposerCheckout.self,
        from: Data(#"{"branch":"main","runtimeMode":"full-access"}"#.utf8))

      func shot(_ name: String, _ view: NSView? = nil) throws {
        let view = view ?? workspace
        view.layoutSubtreeIfNeeded()
        let rep = try #require(NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(view.bounds.width * 2),
          pixelsHigh: Int(view.bounds.height * 2), bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true,
          isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0))
        rep.size = view.bounds.size
        view.cacheDisplay(in: view.bounds, to: rep)
        for case let terminal as TerminalView in lookViews(view) where !terminal.isHiddenOrHasHiddenAncestor {
          guard let image = terminal.offscreenBitmap() else { continue }
          var rect = terminal.convert(terminal.bounds, to: view)
          rect.origin.y = view.bounds.height - rect.maxY
          NSGraphicsContext.saveGraphicsState()
          NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
          if let context = NSGraphicsContext.current?.cgContext {
            context.addRect(view.bounds)
            for case let cover as Surface in terminal.superview?.subviews ?? []
            where cover !== terminal && !cover.isHidden && cover.frame.height == Measures.findHeight {
              var covered = cover.convert(cover.bounds, to: view)
              covered.origin.y = view.bounds.height - covered.maxY
              context.addRect(covered)
            }
            context.clip(using: .evenOdd)
          }
          NSImage(cgImage: image, size: rect.size).draw(in: rect)
          NSGraphicsContext.restoreGraphicsState()
        }
        let png = try #require(rep.representation(using: .png, properties: [:]))
        try png.write(to: root.appending(path: "\(style)-\(name).png"))
      }
      func resize(_ width: Double, _ height: Double = 860) {
        window.setContentSize(NSSize(width: width, height: height))
        workspace.layoutSubtreeIfNeeded()
      }
      func load(_ rows: [ChatMessage], working: Bool = false) {
        chat.working = working
        chat.activeRunID = working ? rows.last?.runID : nil
        chat.acceptChatUpdate(.snapshot(rows))
        chat.refresh()
        workspace.layoutSubtreeIfNeeded()
        fill()
      }
      func fill() {
        if chat.transcript.pictures.data("route") == nil {
          _ = chat.transcript.pictures.store(LookFixture.picture, for: "route")
          chat.transcript.invalidate("prompt")
        }
      }
      for width in widths {
        resize(width)
        let size = Int(width)
        if wants("full") {
          load(LookFixture.full())
          chat.transcript.scrollToStart()
          fill()
          try shot("full-top-\(size)")
          chat.transcript.scrollToMessage("c3")
          try shot("full-steps-\(size)")
          chat.transcript.scrollToMessage("answer")
          try shot("full-answer-\(size)")
          chat.transcript.scrollToEnd()
          try shot("full-end-\(size)")
          chat.transcript.toggle("edit")
          chat.transcript.toggle("c4")
          chat.transcript.scrollToMessage("edit")
          try shot("full-open-\(size)")
          chat.transcript.toggle("edit")
          chat.transcript.toggle("c4")
        }
        if wants("run") {
          load(LookFixture.running(), working: true)
          chat.transcript.scrollToEnd()
          try shot("run-\(size)")
        }
        if wants("short") {
          load(LookFixture.short())
          chat.transcript.scrollToStart()
          try shot("short-top-\(size)")
          chat.transcript.scrollToEnd()
          try shot("short-end-\(size)")
        }
        if wants("queue") {
          load(LookFixture.queued(), working: true)
          chat.transcript.scrollToEnd()
          try shot("queue-\(size)")
        }
        if wants("cards") {
          let ask = ChatMessage(id: "question", role: .question, text: "Which checks should run?",
            createdAt: .now, requestID: "question-request", state: .waiting, detail: .questions([
              .init(id: "checks", text: "Which checks should run?", choices: [
                .init(label: "Unit tests", value: "unit", description: "Validate the distance function."),
                .init(label: "UI tests", value: "ui", description: "Open the route preview."),
              ], allowsText: true, multiple: true),
            ]))
          load(LookFixture.full() + [ask])
          chat.transcript.scrollToEnd()
          try shot("question-\(size)")
          chat.composerRequest.toggleChoice("unit")
          try shot("question-ready-\(size)")
          let plan = ChatMessage(id: "plan", role: .assistant,
            text: "## Proposed plan\n\n1. Reproduce the reversed coordinates.\n2. Update the distance function.\n3. Run the fixture tests.",
            createdAt: .now, proposedPlan: true)
          let after = LookFixture.user("after", "Good, do that.", at: 390)
          load(LookFixture.full() + [plan, after])
          chat.transcript.toggle("plan")
          chat.transcript.scrollToEnd()
          try shot("plan-\(size)")
        }
        if wants("find") {
          load(LookFixture.full())
          chat.transcript.scrollToStart()
          chat.showFind()
          chat.findBar.field.stringValue = "distance"
          chat.findBar.controlTextDidChange(Notification(name: NSControl.textDidChangeNotification))
          try shot("find-\(size)")
          chat.hideFind()
        }
        if wants("composer") {
          load(LookFixture.full())
          chat.append([.init(name: "route-preview.png", bytes: LookFixture.picture),
            .init(name: "trail-notes.txt", text: "North ridge")])
          chat.refresh()
          try shot("composer-\(size)")
          chat.draft.files = []
          chat.refresh()
        }
        if wants("permissions") {
          let card = chat.makeDraftPermissions()
          let host = Surface(frame: card.frame)
          host.appearance = workspace.s.appearance
          host.paint(workspace.s.panel)
          card.frame.origin = .zero
          host.addSubview(card)
          try shot("permissions-\(size)", host)
          card.removeFromSuperview()
          chat.superAgent = SuperAgentState(available: true)
          let ready = chat.makeDraftPermissions()
          ready.frame.origin = .zero
          host.addSubview(ready)
          try shot("permissions-ready-\(size)", host)
        }
      }
      if wants("hover") {
        resize(1280)
        load(LookFixture.full() + LookFixture.running().prefix(2))
        let event = try #require(NSEvent.enterExitEvent(with: .mouseEntered, location: .zero, modifierFlags: [],
          timestamp: 0, windowNumber: window.windowNumber, context: nil, eventNumber: 0, trackingNumber: 0, userData: nil))
        func hover() {
          for view in lookViews(chat.transcript) where view is MessageRow || view is PictureTile {
            view.mouseEntered(with: event)
          }
        }
        chat.transcript.scrollToStart()
        hover()
        try shot("hover-top")
        chat.transcript.scrollToEnd()
        hover()
        try shot("hover-end")
        resize(480)
        load(LookFixture.full())
        chat.showFind()
        chat.findBar.field.stringValue = "distance"
        chat.findBar.controlTextDidChange(Notification(name: NSControl.textDidChangeNotification))
        try shot("find-narrow")
        chat.hideFind()
        let bar = ChatFindBar(chat)
        bar.field.stringValue = "distance"
        bar.frame.size = Surface.findSize(in: 180)
        bar.paint(workspace.s.panel, Measures.cardRadius, workspace.s.line)
        try shot("find-stacked", bar)
      }
      if wants("quit") {
        let alert = quitAlert(workspace.s)
        alert.layout()
        try shot("quit", try #require(alert.window.contentView))
      }
      if wants("narrow") {
        load(LookFixture.short())
        for width in [520.0, 640, 760] {
          resize(width)
          try shot("narrow-\(Int(width))")
        }
        resize(520)
        load(LookFixture.full())
        chat.transcript.scrollToStart()
        try shot("narrow-jump")
      }
      if wants("sidebar") {
        resize(1280, 640)
        load(LookFixture.short())
        try shot("sidebar")
        resize(1280, 330)
        try shot("sidebar-low")
        let clip = workspace.sidebar.contentView
        clip.scroll(to: NSPoint(x: 0, y: workspace.sidebar.table.frame.height - clip.bounds.height))
        workspace.sidebar.reflectScrolledClipView(clip)
        try shot("sidebar-scrolled")
        resize(1280, 640)
        var grouped = preferences
        grouped.boringSidebarEnabled = true
        workspace.apply(grouped)
        workspace.sidebarListSwitch.performClick(nil)
        workspace.sidebar.contentView.scroll(to: .zero)
        workspace.sidebar.reflectScrolledClipView(workspace.sidebar.contentView)
        try shot("sidebar-projects")
        workspace.sidebarListSwitch.performClick(nil)
        workspace.sidebar.expandedShelves.insert("Needs you")
        workspace.update(workspace.shell)
        try shot("sidebar-closed")
        workspace.sidebar.expandedShelves.remove("Needs you")
        workspace.apply(preferences)
      }
      if wants("tabs") {
        for width in [1280.0, 1000] {
          resize(width)
          for row in LookFixture.chats().chats.dropFirst() { workspace.open(row.id) }
          workspace.open("look-3")
          workspace.releaseTabWidths()
          try shot("tabs-\(Int(width))")
        }
      }
      if wants("terminal") {
        resize(1280)
        let pane = Pane.terminal("look-0", "look-terminal")
        _ = workspace.tabs.insert(.pane(pane))
        workspace.displayTab()
        workspace.layoutSubtreeIfNeeded()
        let host = try #require(workspace.panes[pane])
        let terminal = try #require(host.content as? TerminalView)
        terminal.connect(LookTerminal())
        for _ in 0..<40 where terminal.offscreenBitmap() == nil { try await Task.sleep(for: .milliseconds(50)) }
        host.search(true)
        try shot("terminal-find")
        terminal.disconnect()
      }
    }
  }
}
