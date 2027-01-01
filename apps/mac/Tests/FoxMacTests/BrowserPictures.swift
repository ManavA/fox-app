#if !FOX_STORE
  import AppKit
  import Testing
  import WebKit

  @testable import FoxKit
  @testable import FoxMac

  @Test(.enabled(if: ProcessInfo.processInfo.environment["FOX_BROWSER_PICTURES"] != nil), .timeLimit(.minutes(3)))
  @MainActor func browserPictures() async throws {
    let folder = URL(filePath: try #require(ProcessInfo.processInfo.environment["FOX_BROWSER_PICTURES"]))
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    let site = try await SiteServer()
    defer { site.stop(); NativeStrings.choice = nil; ScreenMask.on = false }
    for (name, mode, terminal, language, width) in [
      ("light", Mode.light, false, "en", CGFloat(1180)), ("dark", .dark, false, "en", 1180), ("terminal", .dark, true, "en", 1180),
      ("german", .light, false, "de", 1180), ("narrow", .light, false, "de", 720),
    ("narrow-dark", .dark, false, "de", 720),
    ] {
      var preferences = Preferences()
      preferences.mode = mode
      preferences.language = language
      if terminal { preferences.appLook = .terminal }
      NativeStrings.choice = language
      let stage = try BrowserStage(preferences, size: NSSize(width: width, height: 620))
      stage.w.apply(preferences)
      stage.window.appearance = stage.w.s.appearance
      defer { stage.window.close() }
      func save(_ scene: String) async throws {
        stage.w.layoutSubtreeIfNeeded()
        var cover: NSImageView?
        if let page = stage.browser.page, !page.isHidden, let image = try? await page.takeSnapshot(configuration: nil) {
          let view = NSImageView(frame: page.frame)
          view.image = image
          view.imageScaling = .scaleAxesIndependently
          stage.browser.addSubview(view, positioned: .above, relativeTo: page)
          cover = view
        }
        let bitmap = try #require(stage.w.bitmapImageRepForCachingDisplay(in: stage.w.bounds))
        stage.w.cacheDisplay(in: stage.w.bounds, to: bitmap)
        cover?.removeFromSuperview()
        try #require(bitmap.representation(using: .png, properties: [:])).write(to: folder.appending(path: "\(scene)-\(name).png"))
      }
      let history = stage.w.browserHistory
      for (address, title) in [("https://docs.example.com/guide/routes?lang=en", "Routes, Trail guide"), ("http://localhost:5173/", "Trail map"),
        ("https://example.com/a/very/long/path/that/goes/on/and/on/without/an/end", nil)] {
        history.add(try #require(URL(string: address)), title: title, project: "trail")
      }
      stage.browser.needsLayout = true
      try await save("empty")
    if name == "narrow" || name == "narrow-dark" {
      let example = try #require(URL(string: "https://example.invalid/share"))
      history.add(example, title: "Share with help@example.org", project: "trail")
      ScreenMask.on = true
      stage.w.report(NativeStrings.format("%@ was saved.", "help@example.org.pdf"))
      stage.browser.needsLayout = true
      try await save("private")
      stage.w.report("")
      ScreenMask.on = false
      history.remove(example.absoluteString, project: "trail")
    }
      stage.browser.receiveServers(try [(5173, "vite"), (8080, "node")].map { port, program in
        try JSONDecoder().decode(TerminalDiscoveredServer.self, from: Data("""
          {"url":"http://localhost:\(port)","port":\(port),"processName":"\(program)","pid":null,"terminal":null,"agent":null}
          """.utf8))
      })
      try await save("servers")
      try await stage.load(site.url("/second"))
      try await save("page")
      var given = false
      stage.browser.ask(.init(title: NativeStrings.format("Message from %@", "localhost:5173"),
        message: "Give the route a name. Other people see it on the map.", input: "Cedar Ridge")) { _, _ in given = true }
      try await save("prompt")
      stage.browser.dialog?.finish(false)
      for (scene, lines) in [("again", 1), ("long", 60)] {
        let text = (1...lines).map { "\($0). Delete this route for everyone? Other people see it on the map." }.joined(separator: "\n")
        stage.browser.ask(.init(title: NativeStrings.format("Message from %@", "localhost:5173"), message: text, stops: {})) { _, _ in }
        try await save(scene)
        stage.browser.dialog?.finish(false)
      }
      stage.browser.askToClear()
      try await save("clear")
      stage.browser.dialog?.finish(false)
      #expect(given)
      stage.browser.open(site.url("/slow"))
      for _ in 0..<100 where (stage.browser.page?.estimatedProgress ?? 1) > 0.5 || !stage.browser.loading { try await Task.sleep(for: .milliseconds(20)) }
      try await save("loading")
      stage.browser.stop()
      stage.browser.open(site.url("/ask"))
      for _ in 0..<200 where stage.browser.dialog == nil { try await Task.sleep(for: .milliseconds(20)) }
      stage.browser.stop()
      for _ in 0..<200 where stage.browser.page != nil { try await Task.sleep(for: .milliseconds(20)) }
      try await save("trap")
    }
  }
#endif
