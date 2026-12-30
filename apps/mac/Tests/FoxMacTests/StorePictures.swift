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

    func capture(_ name: String, _ view: NSView) async throws {
      let width: CGFloat = switch name {
      case "06-connect": 1024
      case "04-terminal": 1200
      case "02-chats", "05-themes": 1152
      case "03-four-panes": 1504
      default: 1280
      }
      window.setContentSize(NSSize(width: width, height: width * 5 / 8))
      view.layoutSubtreeIfNeeded()
      if view === w {
        for host in w.panes.values {
          if let chat = host.content as? Conversation {
            var stream = server.chat(chat.id).makeAsyncIterator()
            if let update = try await stream.next() { chat.transcript.accept(update) }
            if name == "01-approval" || name == "04-terminal" { chat.transcript.toggle("patch") }
            if name == "02-chats" { chat.transcript.toggle("tool") }
            if name == "03-four-panes" && chat.id == "chat-0" { chat.transcript.toggle("patch") }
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
      rgb.draw(try #require(image.cgImage), in: CGRect(x: 0, y: 0, width: 2880, height: 1800))
      let result = NSBitmapImageRep(cgImage: try #require(rgb.makeImage()))
      let bytes = try #require(result.representation(using: .png, properties: [:]))
      try bytes.write(to: folder.appending(path: name + ".png"))
      #expect(!window.isVisible)
    }
    try await capture("02-chats", w)
    w.open("chat-0")
    try await capture("01-approval", w)
    w.open("chat-2")
    prefs.look = .paper
    w.apply(prefs)
    try await capture("05-themes", w)
    try await server.send(.approve("chat-0", requestID: "verify", decision: .accept))
    w.update(try #require(try await shell.next()))
    w.open("chat-0")
    prefs.look = .fox
    prefs.mode = .dark
    prefs.size = 15
    w.apply(prefs)
    w.showPanel(.terminal("chat-0", "sample"))
    w.toggleSidebar()
    try await capture("04-terminal", w)
    w.toggleSidebar()
    w.showPanel(.chat("chat-3"), down: true)
    w.focus(.chat("chat-0"))
    w.showPanel(.chat("chat-1"), down: true)
    try #require(w.leaves.count == 4)
    if case .split(_, _, _, .split(let divider, _, _, _, _), _) = w.tabs.layout {
      w.tabs.layouts["chat-0"] = w.tabs.layout?.resized(divider, 0.49)
    }
    try await capture("03-four-panes", w)
    let welcome = StoreWelcome()
    let root = URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    welcome.logo.image = NSImage(contentsOf: root.appending(path: "assets/fox/macos/AppIcon.icns"))
    window.appearance = NSApp.effectiveAppearance
    window.contentView = welcome
    welcome.reset([])
    welcome.method.selectedSegment = 1
    welcome.change()
    try await capture("06-connect", welcome)
  }
#endif
