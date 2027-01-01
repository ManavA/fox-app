import AppKit
import CryptoKit
import FoxTerm
import QuartzCore
import Testing

@testable import FoxKit
@testable import FoxMac

@Suite(.serialized) @MainActor struct FeelTests {
  private func moving(_ style: MotionStyle = .snappy, reduce: Bool = false, _ body: () async throws -> Void) async rethrows {
    let former = (Motion.style, Motion.reduceMotion)
    Motion.drawsUnseenWindows = true
    Motion.style = style
    Motion.reduceMotion = { reduce }
    defer {
      Motion.drawsUnseenWindows = false
      (Motion.style, Motion.reduceMotion) = former
    }
    try await body()
  }

  private func moves(_ layer: CALayer?) -> [String] {
    (layer?.animationKeys() ?? []).filter { $0.hasPrefix("motion.") }
  }

  private var folder: URL {
    URL(filePath: ProcessInfo.processInfo.environment["FOX_FEEL_PICTURES"] ?? NSTemporaryDirectory())
  }

  private func save(_ image: CGImage, _ name: String) throws {
    try NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:])?
      .write(to: folder.appending(path: name))
  }

  @Test(.enabled(if: ProcessInfo.processInfo.environment["FOX_FEEL_PROFILE"] != nil)) func profile() async throws {
    let stage = try FeelStage(tabs: 30, rows: 20_000)
    defer { stage.close() }
    try await moving {
      stage.openTerminals(4, printing: true)
      let end = CACurrentMediaTime() + 12
      var text = ""
      var spent = [Double](), layout = [Double]()
      while CACurrentMediaTime() < end {
        text += "More words of the answer that is still being written. "
        let start = CACurrentMediaTime()
        stage.answer(text, id: "live")
        stage.chat("chat-1")?.transcript.flush()
        spent.append(CACurrentMediaTime() - start)
        stage.w.layoutSubtreeIfNeeded()
        stage.w.displayIfNeeded()
        layout.append(CACurrentMediaTime() - start)
        try await Task.sleep(for: .milliseconds(33))
      }
      print("PROBE flush ms median", spent.sorted()[spent.count / 2] * 1000, "with display", layout.sorted()[layout.count / 2] * 1000)
    }
  }

  @Test func workingSignTurnsOnlyWhileSeen() async throws {
    let stage = try FeelStage()
    defer { stage.close() }
    try await moving {
      let sign = WorkingSign(frame: NSRect(x: 0, y: 0, width: 14, height: 14))
      #expect(!sign.turning)
      stage.w.addSubview(sign)
      #expect(sign.turning)
      sign.isHidden = true
      #expect(!sign.turning)
      sign.isHidden = false
      #expect(sign.turning)
      sign.removeFromSuperview()
      #expect(!sign.turning)
    }
  }

  @Test func firstFrameIsTheFinalFrame() throws {
    let stage = try FeelStage()
    defer { stage.close() }
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder); Motion.starting = false }
    let suite = "feel-" + UUID().uuidString
    let defaults = try #require(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    let key = SymmetricKey(size: .bits256)
    let destination = Destination(base: URL(string: "http://127.0.0.1")!, environmentID: "sample", local: true)
    let file = LastScreen.file(destination, in: folder)
    try LastScreen(stage.w, machine: "Sample Mac").write(to: file, key: key)
    #expect(try !Data(contentsOf: file).contains("distance".utf8))
    #expect(LastScreen.read(file, key: SymmetricKey(size: .bits256)) == nil)
    defaults.set(try JSONEncoder().encode(stage.w.p), forKey: "appearance")
    defaults.set(try SavedWorkspace(stage.w).sealed(using: key), forKey: destination.key)

    let window = FeelWindow(contentRect: NSRect(x: 0, y: 0, width: 1280, height: 800),
      styleMask: [.titled, .fullSizeContentView], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    defer { window.close() }
    func open(waiting: Bool) throws -> (Application, Double) {
      let start = CACurrentMediaTime()
      let screen = try #require(LastScreen.read(file, key: key))
      let app = Application(server: WaitingServer(), window: window, destination: destination, workspaceKey: key,
        defaults: defaults, lastScreen: screen, waiting: waiting)
      window.setContentSize(NSSize(width: 1280, height: 800))
      app.workspace.layoutSubtreeIfNeeded()
      app.workspace.displayIfNeeded()
      CATransaction.flush()
      return (app, (CACurrentMediaTime() - start) * 1000)
    }
    func place(_ w: Workspace) throws -> [String: NSRect] {
      let chat = try #require(w.panes[.chat("chat-1")]?.content as? Conversation)
      var result = ["rail": w.rail.frame, "canvas": w.canvas.frame, "composer": chat.composer.frame,
        "model": chat.modelControl.frame, "transcript": chat.transcript.frame]
      for (id, cell) in w.tabCells { result["tab " + id] = cell.frame }
      return result
    }
    let (first, cost) = try open(waiting: true)
    print("PROBE saved screen to drawn window ms", cost)
    let chat = try #require(first.workspace.panes[.chat("chat-1")]?.content as? Conversation)
    #expect(chat.chooseAgent.isHidden)
    #expect(!chat.modelControl.isHidden)
    #expect(chat.modelControl.title.hasPrefix("GPT-5.4"))
    #expect(chat.transcript.items.count == 40)
    #expect(first.workspace.tabCells.count == 4)
    #expect(!first.workspace.rail.isHidden)
    let before = try place(first.workspace)
    if ProcessInfo.processInfo.environment["FOX_FEEL_PICTURES"] != nil {
      try save(#require(FeelFilm.picture(first.workspace)), "start-first.png")
    }
    chat.editor.string = "Typed before the server"
    chat.draft.text = "Typed before the server"
    window.makeFirstResponder(chat.editor)
    chat.editor.setSelectedRange(NSRange(location: 5, length: 0))
    let caret = first.workspace.composerPlace
    first.save()

    let (second, _) = try open(waiting: false)
    second.workspace.composerPlace = caret
    #expect(second.workspace.composerPlace == NSRange(location: 5, length: 0))
    let live = try #require(second.workspace.panes[.chat("chat-1")]?.content as? Conversation)
    #expect(live.draft.text == "Typed before the server")
    second.workspace.providers = stage.w.providers
    second.workspace.awaitsAgents = false
    second.workspace.update(stage.w.shell)
    live.acceptChatUpdate(.snapshot(stage.chat("chat-1")?.transcript.items ?? []))
    second.workspace.layoutSubtreeIfNeeded()
    #expect(!Motion.starting)
    #expect(try place(second.workspace) == before)
    if ProcessInfo.processInfo.environment["FOX_FEEL_PICTURES"] != nil {
      second.workspace.displayIfNeeded()
      CATransaction.flush()
      try save(#require(FeelFilm.picture(second.workspace)), "start-live.png")
    }
  }

  private func arrange(_ stage: FeelStage, _ name: String) throws -> () -> Void {
    let w = stage.w
    switch name {
    case "sidebar-close": return { w.toggleSidebar() }
    case "sidebar-open":
      w.toggleSidebar()
      return { w.toggleSidebar() }
    case "pane-split":
      return { stage.split() }
    case "pane-close":
      if w.leaves.count == 1 { stage.split() }
      let last = try #require(w.leaves.last)
      return { w.closePane(last) }
    case "pane-zoom":
      if w.leaves.count == 1 { stage.split() }
      return { w.toggleZoom(.chat("chat-1")) }
    case "pane-focus":
      if w.leaves.count == 1 { stage.split() }
      w.focus(.chat("chat-1"), takingResponder: false)
      let last = try #require(w.leaves.last)
      return { w.focus(last, takingResponder: false) }
    case "tab-switch":
      w.selectTab(w.tabs.ids[2])
      stage.fill("chat-3", 6)
      w.selectTab(stage.tab)
      return { w.selectTab(w.tabs.ids[2]) }
    case "tab-close": return { w.close(w.tabs.ids[1]) }
    case "tab-open": return { w.newChat("trail") }
    case "tab-reorder":
      return {
        w.tabs.move(stage.tab, to: 3)
        w.rebuildStrip()
        w.placeTabs(animated: true)
        w.layoutSubtreeIfNeeded()
      }
    case "list-row":
      var shell = w.shell
      shell.chats[3].status = .working
      return { w.update(shell); w.layoutSubtreeIfNeeded() }
    case "nothing": return {}
    case "search": return { w.showPalette(); w.layoutSubtreeIfNeeded() }
    default:
      let transcript = try #require(stage.chat("chat-1")?.transcript)
      transcript.scrollToEnd()
      stage.answer("The first line.")
      transcript.flush()
      return {
        stage.answer("The first line.\n\nA second paragraph.\n\nA third paragraph with more words.\n\nThe fourth.")
        transcript.flush()
      }
    }
  }

  private func shown(_ view: NSView, _ point: CGPoint, in root: NSView) -> CGPoint? {
    guard let layer = view.layer?.presentation(), let base = root.layer?.presentation() else { return nil }
    return layer.convert(point, to: base)
  }

  private func samples(_ act: () -> Void, in w: Workspace, _ read: () -> [CGFloat]) async throws -> [[CGFloat]] {
    w.layoutSubtreeIfNeeded()
    CATransaction.flush()
    var result = [read()]
    act()
    w.layoutSubtreeIfNeeded()
    CATransaction.flush()
    let end = CACurrentMediaTime() + Motion.layoutDuration + 0.05
    while CACurrentMediaTime() < end {
      result.append(read())
      try await Task.sleep(for: .milliseconds(8))
    }
    w.layoutSubtreeIfNeeded()
    CATransaction.flush()
    result.append(read())
    return result
  }

  private func goesOneWay(_ values: [CGFloat]) -> Bool {
    guard let first = values.first, let last = values.last else { return false }
    let steps = zip(values, values.dropFirst()).map { ($1 - $0) * (last >= first ? 1 : -1) }
    return steps.allSatisfy { $0 > -1 } && values.allSatisfy { $0 > min(first, last) - 1 && $0 < max(first, last) + 1 }
  }

  @Test(arguments: [40, 2]) func textAndMessageFieldGoOneWay(_ rows: Int) async throws {
    defer { Motion.pace = 1 }
    for name in ["pane-split", "pane-close", "pane-zoom", "pane-unzoom", "pane-swap", "pane-turn"] {
      Motion.pace = 1
      let stage = try FeelStage(rows: rows)
      defer { stage.close() }
      try await moving {
        let w = stage.w
        let chat = try #require(stage.chat("chat-1"))
        chat.transcript.scrollToEnd()
        if name != "pane-split" { stage.split() }
        if name == "pane-unzoom" { w.toggleZoom(.chat("chat-1")) }
        w.layoutSubtreeIfNeeded()
        try await Task.sleep(for: .milliseconds(400))
        Motion.pace = 3
        let act: () -> Void = switch name {
        case "pane-split": { stage.split() }
        case "pane-close": { w.closePane(stage.side) }
        case "pane-swap": { w.arrangePanes(.split(UUID(), false, 0.5, .pane(stage.side), .pane(.chat("chat-1")))) }
        case "pane-turn": { w.arrangePanes(.split(UUID(), true, 0.5, .pane(stage.side), .pane(.chat("chat-1")))) }
        default: { w.toggleZoom(.chat("chat-1")) }
        }
        let found = try await samples(act, in: w) {
          let row = chat.transcript.documentView?.subviews.filter { !$0.isHidden }.max { $0.frame.maxY < $1.frame.maxY }
          return [row.flatMap { shown($0, CGPoint(x: 0, y: $0.bounds.maxY), in: w)?.y } ?? -1,
            shown(chat.composer, .zero, in: w)?.y ?? -1, shown(chat.composer, CGPoint(x: 0, y: chat.composer.layer?.presentation()?.bounds.maxY ?? 0), in: w)?.y ?? -1]
        }
        for (index, part) in ["last line", "field top", "field bottom"].enumerated() {
          let way = found.map { $0[index].rounded() }
          #expect(goesOneWay(way), "\(name), \(rows) rows, \(part): \(way.map { Int($0) })")
        }
      }
    }
  }

  @Test func theSidebarNameKeepsItsPositionIfClosingCleanupIsLate() async throws {
    let stage = try FeelStage()
    defer { stage.close() }
    try await moving {
      let w = stage.w
      let expected = w.sidebarName.convert(NSPoint.zero, to: w).x
      w.toggleSidebar()
      #expect(!w.sidebarShown && !w.rail.isHidden)
      w.rail.layer?.removeAllAnimations()
      w.sidebarName.layer?.removeAllAnimations()
      w.toggleSidebar()
      w.layoutSubtreeIfNeeded()
      CATransaction.flush()
      let layer = try #require(w.sidebarName.layer)
      let slide = try #require(moves(layer).compactMap { layer.animation(forKey: $0) as? CABasicAnimation }
        .first { $0.keyPath == "position" })
      let origin = try #require(slide.fromValue as? NSValue)
      #expect(origin.pointValue.x == w.rail.frame.width)
      if let place = shown(w.sidebarName, .zero, in: w) {
        #expect(abs(place.x - expected) < 1)
      }
    }
  }

  @Test func nameOfTheAppKeepsItsPlaceBesideTheSidebarButton() async throws {
    let stage = try FeelStage()
    defer { stage.close(); Motion.pace = 1 }
    try await moving {
      let w = stage.w
      Motion.pace = 3
      let place = w.sidebarName.convert(NSPoint.zero, to: w).x
      let button = w.toggle.frame.minX
      for _ in 0..<2 {
        let found = try await samples({ w.toggleSidebar() }, in: w) {
          let clear = w.rail.isHidden || (shown(w.rail, CGPoint(x: w.rail.bounds.maxX, y: 0), in: w)?.x ?? 0) < 1 || (w.sidebarName.layer?.presentation()?.opacity ?? 0) < 0.02
          return [clear ? place : shown(w.sidebarName, .zero, in: w)?.x ?? -1, shown(w.toggle, .zero, in: w)?.x ?? -1]
        }
        #expect(found.allSatisfy { abs($0[0] - place) < 1 }, "\(found.map { Int($0[0]) }) at \(place)")
        #expect(found.allSatisfy { abs($0[1] - button) < 1 })
      }
    }
  }

  @Test func searchIsDenseAndSmallPlacesShowNoRing() throws {
    var p = Preferences()
    p.glassOpacity = 40
    #expect(Style(p).composerSurface.alphaComponent < 1 && Style(p).menuSurface.alphaComponent == 1)
    for (side, hidden) in [(CGFloat(4), true), (14, false)] {
      let sign = WorkingSign(frame: NSRect(x: 0, y: 0, width: side, height: 14))
      sign.layoutSubtreeIfNeeded()
      #expect(sign.layer?.sublayers?.first?.isHidden == hidden)
    }
  }

  static let movements = ["sidebar-close", "sidebar-open", "pane-split", "pane-close", "pane-zoom", "pane-focus",
    "tab-switch", "tab-close", "tab-open", "tab-reorder", "list-row", "search", "stream"]

  @Test(.enabled(if: ProcessInfo.processInfo.environment["FOX_FEEL_PICTURES"] != nil)) func strips() async throws {
    defer { Motion.pace = 1 }
    for name in Self.movements {
      Motion.pace = 1
      let stage = try FeelStage()
      defer { stage.close() }
      try await moving {
        let w = stage.w
        let act = try arrange(stage, name)
        w.layoutSubtreeIfNeeded()
        try await Task.sleep(for: .milliseconds(600))
        w.layoutSubtreeIfNeeded()
        Motion.pace = 12
        w.displayIfNeeded()
        CATransaction.flush()
        var frames = [try #require(FeelFilm.picture(w))]
        act()
        w.displayIfNeeded()
        CATransaction.flush()
        let start = CACurrentMediaTime()
        for step in [0.02, 0.15, 0.35, 0.65, 1.15] {
          let wait = start + step * Motion.layoutDuration - CACurrentMediaTime()
          if wait > 0 { try await Task.sleep(for: .seconds(wait)) }
          w.layoutSubtreeIfNeeded()
          w.displayIfNeeded()
          CATransaction.flush()
          frames.append(try #require(FeelFilm.picture(w)))
        }
        try save(#require(FeelFilm.strip(frames)), "strip-\(name).png")
      }
    }
  }

  @Test(.enabled(if: ProcessInfo.processInfo.environment["FOX_FEEL_PICTURES"] != nil)) func looks() async throws {
    for (label, look, mode) in [("fox-dark", Look.fox, Mode.dark), ("fox-light", .fox, .light),
      ("hacker", .terminal, .dark), ("paper", .paper, .light)] {
      for width in [800, 1280, 1920] {
        let stage = try FeelStage(width: CGFloat(width), height: 800, look: look, mode: mode)
        defer { stage.close() }
        if width == 1920 { stage.split() }
        stage.w.layoutSubtreeIfNeeded()
        stage.w.displayIfNeeded()
        CATransaction.flush()
        try save(#require(FeelFilm.picture(stage.w)), "rest-\(label)-\(width).png")
      }
    }
  }

  @Test(.enabled(if: ProcessInfo.processInfo.environment["FOX_FEEL_PICTURES"] != nil)) func frames() async throws {
    for style in [MotionStyle.off, .snappy] {
      for name in ["nothing"] + Self.movements {
        let stage = try FeelStage(tabs: 30, rows: 20_000)
        defer { stage.close() }
        try await moving(style) {
          if name != "tab-switch" { stage.openTerminals(4, printing: true) } else { stage.openTerminals(3, printing: true) }
          let act = try arrange(stage, name)
          let writer = Task { @MainActor in
            var text = ""
            while !Task.isCancelled {
              text += "More words of the answer that is still being written. "
              stage.answer(text, id: "live")
              try? await Task.sleep(for: .milliseconds(33))
            }
          }
          defer { writer.cancel() }
          try await Task.sleep(for: .milliseconds(400))
          let meter = FrameMeter()
          let report = await withCheckedContinuation { done in
            let start = CACurrentMediaTime()
            meter.watch(0.4, since: start) { done.resume(returning: $0) }
            act()
            stage.w.displayIfNeeded()
          }
          print("FRAMES", style.rawValue, name, "frames", report.frames, "late", report.late,
            "worst", String(format: "%.1f", report.worst * 1000), "first", String(format: "%.1f", report.first * 1000))
        }
      }
    }
  }

  @Test func offAndReduceMotionAddNothing() async throws {
    for (style, reduce) in [(MotionStyle.off, false), (.snappy, true)] {
      let stage = try FeelStage()
      defer { stage.close() }
      await moving(style, reduce: reduce) {
        let w = stage.w
        w.toggleSidebar()
        w.layoutSubtreeIfNeeded()
        #expect(w.rail.isHidden)
        #expect(moves(w.canvas.layer).isEmpty)
        stage.openTerminals(2)
        w.closePane(stage.terminals[0])
        #expect(w.canvas.subviews.compactMap { $0 as? PaneView }.count == w.panes.count)
        w.selectTab(w.tabs.ids[1])
        #expect(w.canvas.subviews.compactMap { $0 as? PaneView }.count == 1)
      }
    }
  }

  @Test func sidebarLandsAtOnceAndTheRailLeavesAfterwards() async throws {
    let stage = try FeelStage()
    defer { stage.close() }
    try await moving {
      let w = stage.w
      w.toggleSidebar()
      #expect(w.canvas.frame.minX == 0)
      #expect(!w.rail.isHidden)
      let (rail, canvas) = (moves(w.rail.layer), moves(w.canvas.layer))
      #expect(!rail.isEmpty && !canvas.isEmpty)
      try await settle {
        w.layoutSubtreeIfNeeded()
        return w.rail.isHidden
      }
      w.toggleSidebar()
      w.toggleSidebar()
      w.toggleSidebar()
      try await Task.sleep(for: .milliseconds(260))
      w.layoutSubtreeIfNeeded()
      #expect(!w.rail.isHidden && w.rail.frame.minX == 0)
    }
  }

  @Test func closedPaneStaysUntilItsPlaceIsCovered() async throws {
    let stage = try FeelStage()
    defer { stage.close() }
    try await moving {
      let w = stage.w
      stage.openTerminals(2)
      let host = try #require(w.panes[stage.terminals[1]])
      w.closePane(stage.terminals[1])
      #expect(host.superview === w.canvas && host.leaving)
      #expect(host.hitTest(NSPoint(x: host.frame.midX, y: host.frame.midY)) == nil)
      try await Task.sleep(for: .milliseconds(300))
      #expect(host.superview == nil && !host.leaving)
    }
  }

  @Test func terminalGetsItsNewGridOnce() async throws {
    let stage = try FeelStage()
    defer { stage.close() }
    try await moving {
      stage.openTerminals(2)
      let terminal = try #require(stage.w.panes[stage.terminals[0]]?.content as? TerminalView)
      let before = terminal.terminalSize
      stage.w.closePane(stage.terminals[1])
      let after = terminal.terminalSize
      #expect(after != before)
      for _ in 0..<12 {
        try await Task.sleep(for: .milliseconds(16))
        stage.w.layoutSubtreeIfNeeded()
        #expect(terminal.terminalSize == after)
      }
    }
  }

  @Test func sidebarFollowsTheFingersAndGoesBack() async throws {
    let stage = try FeelStage()
    defer { stage.close() }
    try await moving {
      let w = stage.w
      let edge = w.convert(NSPoint(x: 60, y: 300), to: nil)
      _ = w.gestures.scroll(x: 0, y: 0, at: edge, phase: .began)
      #expect(w.gestures.scroll(x: -40, y: 1, at: edge, phase: .changed))
      #expect(w.motion.held && w.motion.remaining < 1)
      _ = w.gestures.scroll(x: 0, y: 0, at: edge, phase: .ended)
      #expect(!w.motion.held && w.tabs.sidebar)
      _ = w.gestures.scroll(x: 0, y: 0, at: edge, phase: .began)
      _ = w.gestures.scroll(x: -180, y: 1, at: edge, phase: .changed)
      _ = w.gestures.scroll(x: 0, y: 0, at: edge, phase: .ended)
      #expect(!w.tabs.sidebar)
      _ = w.gestures.scroll(x: 0, y: 0, at: edge, phase: .began)
      #expect(!w.gestures.scroll(x: 2, y: 30, at: edge, phase: .changed))
    }
  }

  @Test func pinchZoomsAPane() async throws {
    let stage = try FeelStage()
    defer { stage.close() }
    await moving {
      let w = stage.w
      stage.openTerminals(2)
      let place = w.canvas.convert(NSPoint(x: 100, y: 200), to: nil)
      _ = w.gestures.magnify(by: 0, at: place, phase: .began)
      _ = w.gestures.magnify(by: 0.4, at: place, phase: .changed)
      _ = w.gestures.magnify(by: 0, at: place, phase: .ended)
      #expect(w.zoomed == .chat("chat-1"))
    }
  }

  @Test func answersGlideOnlyWhenFollowed() async throws {
    let stage = try FeelStage()
    defer { stage.close() }
    try await moving {
      let transcript = try #require(stage.chat("chat-1")?.transcript)
      transcript.scrollToEnd()
      stage.answer("One line")
      transcript.flush()
      stage.answer(String(repeating: "Another line of the answer.\n\n", count: 4))
      transcript.flush()
      #expect(transcript.following)
      let glide = moves(transcript.documentView?.layer)
      #expect(!glide.isEmpty)
      transcript.documentView?.layer?.removeAllAnimations()
      transcript.scrollToStart()
      stage.answer(String(repeating: "Another line of the answer.\n\n", count: 8))
      transcript.flush()
      let still = moves(transcript.documentView?.layer)
      #expect(still.isEmpty)
    }
  }

  @Test func rowsOfTheSidebarTravel() async throws {
    let stage = try FeelStage()
    defer { stage.close() }
    await moving {
      let w = stage.w
      let list = w.sidebar.table
      list.layoutSubtreeIfNeeded()
      var shell = w.shell
      shell.chats[3].status = .working
      w.update(shell)
      let travelled = (0..<list.numberOfRows).contains {
        !moves(list.rowView(atRow: $0, makeIfNecessary: false)?.layer).isEmpty
      }
      #expect(travelled)
      w.update(shell)
    }
  }

  @Test func openChatsComeBackCompleteInOneStep() async throws {
    let stage = try FeelStage(tabs: 30)
    defer { stage.close() }
    let w = stage.w
    try await moving {
      var times = [Double](), first = [Double]()
      let sample = try #require(stage.chat("chat-1")).transcript.items
      for round in 0..<21 {
        for (index, tab) in w.tabs.ids.enumerated() {
          let id = stage.chats[index].id
          if round == 0 {
            let rows = sample.enumerated().map { place, row in
              ChatMessage(id: "\(id)-\(place)", role: row.role, text: row.text, createdAt: row.createdAt)
            }
            if stage.chat(id) == nil { app(stage).keep(id, .init(rows: rows, requests: [])) }
          }
          let start = CACurrentMediaTime()
          w.selectTab(tab)
          w.layoutSubtreeIfNeeded()
          w.displayIfNeeded()
          CATransaction.flush()
          let spent = (CACurrentMediaTime() - start) * 1000
          if round == 0 { first.append(spent) } else { times.append(spent) }
          #expect(w.contentReady)
          #expect(w.canvas.subviews.compactMap { $0 as? PaneView }.count == 1)
          await Task.yield()
        }
      }
      print("PROBE switch of 30 chats, first opening p50", SwitchClock.percentile(first, 0.5), "p95", SwitchClock.percentile(first, 0.95),
        "later p50", SwitchClock.percentile(times, 0.5), "p95", SwitchClock.percentile(times, 0.95))
    }
  }

  private func app(_ stage: FeelStage) -> ChatShelf { stage.app.shelf }

  @Test func lateFactsMoveNothing() throws {
    let stage = try FeelStage()
    defer { stage.close() }
    let w = stage.w
    w.chromeChangesCount = nil
    w.needsLayout = true
    w.layoutSubtreeIfNeeded()
    let chat = try #require(stage.chat("chat-1"))
    chat.awaitsCheckout = true
    chat.needsLayout = true
    w.layoutSubtreeIfNeeded()
    func place() -> [NSRect] { w.tabs.ids.compactMap { w.tabCells[$0]?.frame } + [w.projectMenu.frame, chat.composer.frame, chat.modelControl.frame] }
    let before = place()
    w.chromeChangesCount = 4
    chat.existingCheckout = .init(branch: "main", worktreePath: nil, runtimeMode: NewChatChoices.permissions[0], interactionMode: nil)
    chat.refresh()
    chat.needsLayout = true
    w.needsLayout = true
    w.layoutSubtreeIfNeeded()
    #expect(!w.rightPanel.isHidden && !chat.permission.isHidden)
    #expect(place() == before)
  }

  @Test func shelfKeepsChatsSealed() async throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let key = SymmetricKey(size: .bits256)
    let row = ChatMessage(id: "a", role: .user, text: "Draw the coast", createdAt: .now)
    ChatShelf(folder: folder, key: key).keep("chat", .init(rows: [row], requests: [], changes: 3))
    var back: LastScreen.Screen?
    for _ in 0..<50 where back == nil {
      try await Task.sleep(for: .milliseconds(20))
      back = ChatShelf(folder: folder, key: key)["chat"]
    }
    #expect(back?.rows == [row] && back?.changes == 3)
    #expect(ChatShelf(folder: folder, key: SymmetricKey(size: .bits256))["chat"] == nil)
  }

  @Test func controlsRestAndReturn() async throws {
    let stage = try FeelStage()
    defer { stage.close() }
    let w = stage.w
    w.sidebar.addComputer = nil
    w.updateSidebar()
    w.layoutSubtreeIfNeeded()
    #expect(w.sidebarFilter.alphaValue == 0 && w.split.alphaValue == 0)
    #expect(w.split.accessibilityLabel() == "Split")
    var counts = [w.visibleControlCount]
    stage.split()
    w.layoutSubtreeIfNeeded()
    counts.append(w.visibleControlCount)
    Quiet.rests = false
    defer { Quiet.rests = true }
    let loud = try FeelStage()
    defer { loud.close() }
    loud.w.sidebar.addComputer = nil
    loud.w.updateSidebar()
    loud.w.layoutSubtreeIfNeeded()
    var before = [loud.w.visibleControlCount]
    loud.split()
    loud.w.layoutSubtreeIfNeeded()
    before.append(loud.w.visibleControlCount)
    print("COUNT one chat", before[0], "->", counts[0], "two panes", before[1], "->", counts[1])
    // The button that organizes the chats always shows.
    #expect(w.sidebarViewButton.alphaValue == 1)
    #expect((counts[0] - 1) * 3 <= before[0] * 2)
    #expect((counts[1] - 1) * 3 <= before[1] * 2)
  }

  @Test(.enabled(if: ProcessInfo.processInfo.environment["FOX_FEEL_PICTURES"] != nil)) func restCostsNothing() async throws {
    let stage = try FeelStage(tabs: 30, rows: 2_000)
    defer { stage.close() }
    try await moving {
      stage.openTerminals(4)
      try await Task.sleep(for: .seconds(1))
      func spent() -> Double {
        var use = rusage()
        getrusage(RUSAGE_SELF, &use)
        return Double(use.ru_utime.tv_sec + use.ru_stime.tv_sec) + Double(use.ru_utime.tv_usec + use.ru_stime.tv_usec) / 1e6
      }
      let start = spent()
      try await Task.sleep(for: .seconds(4))
      print("PROBE processor ms per second at rest", (spent() - start) * 250)
    }
  }

  @Test func theButtonThatStaysLiesBesideTheProjectName() throws {
    let stage = try FeelStage(tabs: 2)
    defer { stage.close() }
    let w = stage.w
    w.layoutSubtreeIfNeeded()
    let header = w.subviews.compactMap { $0 as? ActionButton }.filter {
      !$0.isHidden && $0 !== w.projectMenu && $0.frame.minX >= w.toolbarStart && $0.frame.minY < Measures.toolbarHeight
    }.sorted { $0.frame.minX < $1.frame.minX }
    let last = try #require(header.last)
    #expect(header.count > 1 && last.alphaValue == 1 && header.dropLast().allSatisfy { $0.alphaValue == 0 })
    #expect(!w.projectMenu.isHidden && w.projectMenu.frame.minX - last.frame.maxX < 24)
    #expect(w.projectMenu.frame.maxX > w.bounds.width - 24)
  }

  @Test func needsYouIsShownOnlyWhenOutOfView() async throws {
    let stage = try FeelStage(tabs: 30)
    defer { stage.close() }
    let w = stage.w
    var shell = w.shell
    shell.chats[0].status = .needsYou
    shell.chats[0].updatedAt = .now
    w.update(shell)
    w.layoutSubtreeIfNeeded()
    #expect(w.sidebar.showsAttention && w.needsAttention.isHidden)
    w.toggleSidebar()
    w.layoutSubtreeIfNeeded()
    #expect(!w.needsAttention.isHidden && w.needsAttention.superview === w)
  }
}
