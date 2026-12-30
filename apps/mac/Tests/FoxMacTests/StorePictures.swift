#if FOX_STORE
  import AppKit
  import FoxKit
  import Testing
  @testable import FoxMac
  @testable import FoxTerm

  @Test(.enabled(if: ProcessInfo.processInfo.environment["FOX_STORE_PICTURES"] != nil))
  @MainActor func storePictures() async throws {
    NSApplication.shared.setActivationPolicy(.prohibited)
    let folder = URL(
      filePath: try #require(ProcessInfo.processInfo.environment["FOX_STORE_PICTURES"]))
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    let window = NSWindow(
      contentRect: NSRect(x: 0, y: 0, width: 1440, height: 900),
      styleMask: .borderless, backing: .buffered, defer: false)
    let server = FixtureServer(sample: true)
    let app = Application(server: server, live: false, window: window)
    window.toolbar = nil
    window.setContentSize(NSSize(width: 1440, height: 900))
    let w = app.workspace
    var shell = server.shell().makeAsyncIterator()
    w.tabs.sideWidth = 250
    w.providers = await server.providers()
    w.status.stringValue = "Sample project"
    for id in ["chat-0", "chat-2", "chat-1"] { w.tabs.open(id) }
    w.update(try #require(try await shell.next()))
    var prefs = Preferences()
    prefs.mode = .light
    prefs.size = 17
    w.apply(prefs)

    var themes = [CGImage]()
    func capture(_ name: String, _ view: NSView) async throws {
      let width: CGFloat =
        switch name {
        case "04-changes", "05-foxdb": 1440
        case "02-workers": 1440
        case "06-themes": 1040
        case "03-four-panes": 1712
        default: 1280
        }
      window.setContentSize(NSSize(width: width, height: width * 5 / 8))
      view.layoutSubtreeIfNeeded()
      if view === w {
        for host in w.panes.values {
          if let chat = host.content as? Conversation {
            var stream = server.chat(chat.id).makeAsyncIterator()
            if let update = try await stream.next() { chat.transcript.accept(update) }
            if name == "01-approval" { chat.transcript.toggle("patch") }
            if name == "02-workers" { chat.transcript.toggle("tool") }
            if name == "04-changes" || name == "05-foxdb" { chat.transcript.toggle("patch") }
            chat.transcript.flush()
            chat.transcript.scrollToEnd()
          }
        }
      }
      view.layoutSubtreeIfNeeded()
      try #require(view.bounds.size == NSSize(width: width, height: width * 5 / 8))
      let image = try #require(
        NSBitmapImageRep(
          bitmapDataPlanes: nil, pixelsWide: 2880,
          pixelsHigh: 1800, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
          colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 32))
      image.size = view.bounds.size
      view.cacheDisplay(in: view.bounds, to: image)
      if view === w {
        for (key, host) in w.panes {
          guard case .terminal(let chat, let id) = key, let term = host.content as? TerminalView
          else { continue }
          let size = term.terminalSize
          let session = server.terminal(.init(chatID: chat, terminalID: id), size: size)
          let screen = Screen(cols: size.cols, rows: size.rows)
          screen.apply(term.theme)
          for try await event in session.events() {
            if case .snapshot(let data) = event {
              screen.replace(data)
              break
            }
          }
          let pixels = try #require(try Renderer().bitmap(screen, Viewport()))
          var rect = term.convert(term.bounds, to: w)
          rect.origin.y = w.bounds.height - rect.maxY
          NSGraphicsContext.saveGraphicsState()
          NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: image)
          NSImage(cgImage: pixels, size: rect.size).draw(in: rect)
          NSGraphicsContext.restoreGraphicsState()
        }
      }
      let rgb = try #require(
        CGContext(
          data: nil, width: 2880, height: 1800, bitsPerComponent: 8,
          bytesPerRow: 0, space: CGColorSpace(name: CGColorSpace.sRGB)!,
          bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue))
      let frame = try #require(image.cgImage)
      if name == "06-themes" {
        themes.append(frame)
        guard themes.count == 4 else { return }
        for (i, theme) in themes.enumerated() {
          rgb.draw(
            theme, in: CGRect(x: i % 2 * 1440, y: (1 - i / 2) * 900, width: 1440, height: 900))
        }
      } else {
        rgb.draw(frame, in: CGRect(x: 0, y: 0, width: 2880, height: 1800))
      }
      let result = NSBitmapImageRep(cgImage: try #require(rgb.makeImage()))
      let bytes = try #require(result.representation(using: .png, properties: [:]))
      try bytes.write(to: folder.appending(path: name + ".png"))
      #expect(!window.isVisible)
    }
    w.open("chat-0")
    try await capture("01-approval", w)
    w.open("chat-2")
    w.showPanel(.chat("chat-3"))
    try await capture("02-workers", w)
    w.closePane(.chat("chat-3"))
    w.toggleSidebar()
    prefs.mode = .dark
    prefs.size = 15
    for look in [Look.fox, .paper, .oled, .terminal] {
      prefs.look = look
      w.apply(prefs)
      try await capture("06-themes", w)
    }
    w.toggleSidebar()
    try await server.send(.approve("chat-0", requestID: "verify", decision: .accept))
    w.update(try #require(try await shell.next()))
    w.open("chat-0")
    prefs.look = .fox
    prefs.mode = .dark
    prefs.size = 17
    w.apply(prefs)
    w.inspectChanges()
    let changes = try #require(w.inspector)
    await changes.loadTask?.value
    await changes.previewTask?.value
    try #require(changes.doc.subviews.count == 2)
    changes.diff("Tests/MapCameraTests.swift")
    await changes.previewTask?.value
    try await capture("04-changes", w)
    changes.dismiss()
    prefs.look = .oled
    w.apply(prefs)
    w.inspectDatabase()
    let database = try #require(w.inspector)
    await database.loadTask?.value
    try #require(database.status.stringValue.contains("Ready"))
    let picker = try #require(database.controls.arrangedSubviews.first as? Choice)
    picker.selectItem(withTitle: "Memory")
    picker.change()
    await database.loadTask?.value
    let decision = try #require(database.doc.subviews.first as? ActionButton)
    decision.run?()
    await database.loadTask?.value
    try #require(
      (database.detail.documentView as? NSTextView)?.string.contains("Scale the offset") == true)
    try await capture("05-foxdb", w)
    database.dismiss()
    prefs.look = .fox
    prefs.size = 14
    w.apply(prefs)
    w.showPanel(.terminal("chat-0", "sample"))
    w.toggleSidebar()
    w.showPanel(.chat("chat-3"), down: true)
    let target = Pane.chat("chat-0")
    let moved = Pane.chat("chat-2")
    let destination = try #require(w.tabs.active)
    let source = try #require(w.tabs.containing(moved))
    try #require(source != destination)
    let sourceLayout = try #require(w.tabs.layouts[source])
    w.merge(source, nil, sourceLayout, destination, target, .bottom)
    try #require(w.leaves.count == 4)
    if let id = w.tabs.active,
      case .split(_, _, _, .split(let divider, _, _, _, _), _) = w.tabs.layout
    {
      w.tabs.layouts[id] = w.tabs.layout?.resized(divider, 0.445)
    }
    try await capture("03-four-panes", w)
  }
#endif
