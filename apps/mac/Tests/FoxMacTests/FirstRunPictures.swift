import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

/// Draws every page of the first start into files. No window is shown.
@Suite(.serialized) struct FirstRunPictures {
  #if !FOX_STORE
    @Test(.enabled(if: ProcessInfo.processInfo.environment["FOX_FIRST_RUN_PAGES"] != nil))
    @MainActor func superAgentPlaces() async throws {
      let root = URL(filePath: try #require(ProcessInfo.processInfo.environment["FOX_FIRST_RUN_PAGES"]))
      try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
      func save(_ name: String, _ view: NSView) throws {
        view.layoutSubtreeIfNeeded()
        let rep = try #require(view.bitmapImageRepForCachingDisplay(in: view.bounds))
        view.cacheDisplay(in: view.bounds, to: rep)
        try #require(rep.representation(using: .png, properties: [:])).write(to: root.appending(path: name + ".png"))
      }
      for mode in [Mode.light, .dark] {
        var preferences = Preferences()
        preferences.mode = mode
        for (name, state) in [
          ("off", SuperAgentState(available: true, here: true)),
          ("waiting", SuperAgentState(available: true, here: true, waiting: true)),
          ("on", SuperAgentState(on: true, available: true, here: true)),
          ("refused", SuperAgentState(available: true, here: true, message: "Super agent mode is still off. What you allowed stays allowed.")),
        ] {
          for width in [CGFloat(640), 1000] {
            let fixture = try SettingsPagesFixture(preferences)
            fixture.settings.frame.size = NSSize(width: width, height: 760)
            await fixture.open(.permissions)
            let window = NSWindow(contentRect: fixture.settings.frame, styleMask: [.titled], backing: .buffered, defer: false)
            window.isReleasedWhenClosed = false
            defer { window.close() }
            window.appearance = fixture.workspace.s.appearance
            window.contentView = fixture.settings
            let rows = try fixture.rows
            fixture.settings.superAgentRow(rows, state) { _ in }
            fixture.settings.permissionRows(fixture.settings.hostPage(rows), answers: ["accessibility": "Granted",
              "screen-recording": name == "on" ? "Granted" : "Not granted", "full-disk-access": name == "on" ? "Granted" : "Not granted",
              "notifications": "Refused", "microphone": "Granted"], setup: nil)
            fixture.settings.layoutSubtreeIfNeeded()
            rows.layoutSubtreeIfNeeded()
            rows.contentView.scroll(to: NSPoint(x: 0, y: max(0, (rows.documentView?.frame.height ?? 0) - rows.contentView.bounds.height)))
            try save("places-\(mode)-\(Int(width))-settings-\(name)", fixture.settings)
          }
          let app = Application(server: FixtureServer(), live: false)
          app.workspace.apply(preferences)
          app.workspace.update(.init())
          app.workspace.newChat()
          let chat = try #require(app.workspace.focused)
          chat.superAgent = state
          let menu = chat.makeDraftPermissions()
          let host = Surface(frame: NSRect(origin: .zero, size: menu.frame.size))
          host.appearance = app.workspace.s.appearance
          menu.frame.origin = .zero
          host.addSubview(menu)
          try save("places-\(mode)-menu-\(name)", host)
        }
        for untilQuit in [false, true] {
          let prompt = EngineComputerChannel.approvalPrompt(Style(preferences), superAgent: true, untilQuit: untilQuit) { _ in }
          try save("places-\(mode)-question-\(untilQuit ? "until-quit" : "kept")", try #require(prompt.panel.contentView))
        }
      }
    }
  #endif

  @Test(.enabled(if: ProcessInfo.processInfo.environment["FOX_FIRST_RUN_PAGES"] != nil))
  @MainActor func pages() async throws {
    NSApplication.shared.setActivationPolicy(.prohibited)
    let env = ProcessInfo.processInfo.environment
    let root = URL(filePath: try #require(env["FOX_FIRST_RUN_PAGES"]))
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    let styles = (env["FOX_FIRST_RUN_STYLES"] ?? "dark,light").split(separator: ",").map(String.init)
    let sizes = (env["FOX_FIRST_RUN_SIZES"] ?? "1203x807").split(separator: ",").map { size in
      let parts = size.split(separator: "x").compactMap { Double($0) }
      return NSSize(width: parts[0], height: parts[1])
    }
    for style in styles {
      var preferences = Preferences()
      preferences.mode = style == "light" || style == "paper" ? .light : .dark
      let named = ["paper": "Paper", "hacker": "Hacker", "oled": "OLED"]
      if let label = named[style] { preferences.look = try #require(Look.allCases.first { $0.label == label }) }
      NativeStrings.choice = env["FOX_FIRST_RUN_LANGUAGE"]
      defer { NativeStrings.choice = nil }
      if style == "terminal" { preferences.appLook = .terminal }
      for size in sizes {
        let window = NSWindow(contentRect: NSRect(origin: .zero, size: size),
          styleMask: [.titled, .fullSizeContentView, .closable, .resizable], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        let app = Application(server: FixtureServer(), live: false, window: window)
        defer { window.close() }
        app.workspace.apply(preferences)
        func page(_ step: FirstRunProgress.Step) throws -> FirstRunPage {
          let progress = FirstRunProgress(try #require(UserDefaults(suiteName: UUID().uuidString)))
          progress.move(to: step)
          return FirstRunPage(app, progress: progress, step: step, preview: true)
        }
        func press(_ title: String, _ page: FirstRunPage) throws {
          try #require(views(page).compactMap { $0 as? SoftButton }
            .first { $0.title == NativeStrings.text(title) && !$0.isHiddenOrHasHiddenAncestor }).performClick(nil)
        }
        func shot(_ name: String, _ view: NSView) async throws {
          window.contentView = view
          window.setContentSize(size)
          view.frame = NSRect(origin: .zero, size: size)
          for _ in 0..<3 {
            view.layoutSubtreeIfNeeded()
            try await Task.sleep(for: .milliseconds(80))
          }
          let rep = try #require(NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(size.width * 2),
            pixelsHigh: Int(size.height * 2), bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true,
            isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0))
          rep.size = size
          view.cacheDisplay(in: view.bounds, to: rep)
          try #require(rep.representation(using: .png, properties: [:]))
            .write(to: root.appending(path: "\(style)-\(Int(size.width))-\(name).png"))
        }
        try await shot("1-welcome", page(.welcome))
        let look = try page(.look)
        try await shot("2-look", look)
        let all = try #require(views(look).compactMap { $0 as? SoftButton }.first { $0.title == NativeStrings.text("All themes") })
        all.performClick(nil)
        try await shot("2-look-all", look)
        #if !FOX_STORE
          let agents = try page(.agents)
          agents.showAgentPreview(try setups(ready: 2))
          try await shot("3-agents", agents)
          agents.showAgentPreview(try setups(ready: 0))
          try await shot("3-agents-none", agents)
          agents.showAgentPreview(try setups(ready: 0)) { model in
            model.focused = model.agents.first
            model.showsInstallCommand = true
          }
          try await shot("3-install-command", agents)
          agents.showAgentPreview(try setups(ready: 0)) { model in
            model.focused = model.agents.first
            model.failure = "Couldn’t run the command in Fox."
          }
          try await shot("3-install-error", agents)
          let more = try page(.agents)
          more.showAgentPreview(try setups(ready: 2), more: true)
          try await shot("3-agents-more", more)
          let old = try page(.agents)
          old.showAgentPreview(try setups(ready: 2)) { model in
            model.agents[0].tooOld = true
            model.command = ShellCommand(node: root, entry: root, data: root, home: root.appending(path: "home"), environment: ["SHELL": "/bin/zsh"], system: [])
          }
          try await shot("3-agents-old-command", old)
          let empty = try page(.agents)
          empty.showAgentPreview([])
          try await shot("3-agents-empty", empty)
          let system = OperatingSystemVersion(majorVersion: 27, minorVersion: 3, patchVersion: 1)
          let permissions = try page(.permissions)
          permissions.showPermissionPreview(system: system)
          try await shot("4-permissions", permissions)
          permissions.showPermissionPreview(system: system, waiting: "accessibility")
          try await shot("4-permissions-waiting", permissions)
          permissions.showPermissionPreview(system: system, waiting: "accessibility", notes: ["accessibility": "Not in the list"])
          try await shot("4-permissions-missing", permissions)
          permissions.showPermissionPreview(system: system, granted: ["screen-recording"], notes: ["accessibility": "Some apps"])
          try await shot("4-permissions-part", permissions)
          permissions.showPermissionPreview(system: system, granted: ["accessibility", "notifications"])
          try await shot("4-permissions-some", permissions)
          permissions.showPermissionPreview(system: system,
            granted: ["accessibility", "screen-recording", "notifications", "microphone"])
          try await shot("4-permissions-all", permissions)
          let every: Set = ["accessibility", "screen-recording", "notifications", "microphone", "full-disk-access"]
          permissions.showPermissionPreview(system: system, granted: ["accessibility"], waiting: "screen-recording",
            superAgent: .init(available: true, here: true, waiting: true))
          try await shot("4-super-waiting", permissions)
          permissions.showPermissionPreview(system: system, granted: every,
            superAgent: .init(available: true, asking: true, here: true))
          try await shot("4-super-asking", permissions)
          permissions.showPermissionPreview(system: system, granted: every, superAgent: .init(on: true, available: true, here: true))
          try await shot("4-super-on", permissions)
          permissions.showPermissionPreview(system: system, granted: every,
            superAgent: .init(on: true, available: true, untilQuit: true, here: true))
          try await shot("4-super-until-quit", permissions)
          permissions.showPermissionPreview(system: system, granted: ["accessibility", "screen-recording"],
            superAgent: .init(available: true, here: true, message: "Super agent mode is still off. What you allowed stays allowed."))
          try await shot("4-super-refused", permissions)
          permissions.showPermissionPreview(system: system, superAgent: .init(here: true))
          try await shot("4-super-joined", permissions)
          permissions.showPermissionPreview(system: system, waiting: "accessibility", trouble: .init(otherCopies: ["/Applications/Fox 2.app", "/Applications/Fox 3.app"]))
          try await shot("4-help-copy", permissions)
          permissions.showPermissionPreview(system: system, notes: ["accessibility": "Not in the list", "microphone": "Managed", "notifications": "Refused"],
            trouble: .init(managed: true))
          try await shot("4-help-managed", permissions)
          permissions.sendNotification = { true }
          permissions.showPermissionPreview(system: system, granted: ["notifications"])
          try await shot("4-notification", permissions)
          try press("Send a test", permissions)
          try await shot("4-notification-asked", permissions)
          try press("No", permissions)
          try await shot("4-notification-unseen", permissions)
          let moving = try page(.permissions)
          moving.appMove = AppMove(app: URL(filePath: "/Volumes/Fox/Fox.app"), applications: root.appending(path: "none"), writable: { _ in false }, running: { _ in false })
          moving.render()
          try await shot("4-move", moving)
          moving.moveApp(try #require(moving.appMove))
          try await Task.sleep(for: .milliseconds(400))
          try await shot("4-move-failed", moving)
          // A Fox in Downloads, and the one in Applications that is older or still works. Both are empty stand-ins.
          let place = FileManager.default.temporaryDirectory.appending(path: "fox-move-" + UUID().uuidString)
          defer { try? FileManager.default.removeItem(at: place) }
          func standIn(_ folder: String, _ version: String) throws -> URL {
            let contents = place.appending(path: folder + "/Fox.app/Contents")
            try FileManager.default.createDirectory(at: contents, withIntermediateDirectories: true)
            try NSDictionary(dictionary: ["CFBundleIdentifier": "com.example.fox", "FoxReleaseVersion": version])
              .write(to: contents.appending(path: "Info.plist"))
            return contents.deletingLastPathComponent()
          }
          let source = try standIn("AppTranslocation", "2.1.0")
          _ = try standIn("Applications", "2.0.0")
          for works in [false, true] {
            moving.appMove = AppMove(app: source, applications: place.appending(path: "Applications"), running: { _ in false }, busy: { _ in works })
            moving.render()
            try await shot(works ? "4-move-works" : "4-move-older", moving)
          }
        #endif
        #if !FOX_STORE
          let work = try page(.work)
          let sources = ImportDialog(app.workspace.s, actions: .init(
            scan: { AgentImportScan([]) }, importProject: { _ in 0 },
            readExport: { _ in [] }, known: { _ in [] }, importWeb: { _, _ in }))
          let sourceView = try #require(sources.dialog.panel.contentView)
          sourceView.appearance = app.workspace.s.appearance
          sourceView.layoutSubtreeIfNeeded()
          let sourceBitmap = try #require(sourceView.bitmapImageRepForCachingDisplay(in: sourceView.bounds))
          sourceView.cacheDisplay(in: sourceView.bounds, to: sourceBitmap)
          try #require(sourceBitmap.representation(using: .png, properties: [:]))
            .write(to: root.appending(path: "\(style)-\(Int(size.width))-5-import-sources.png"))
          work.showImportPreview(try projects(), open: false)
          try await shot("5-work", work)
          work.showImportPreview(try projects())
          try await shot("5-work-list", work)
          try press("Select none", work)
          try press("Close list", work)
          try press("Choose", work)
          try await shot("5-work-none", work)
          work.showImportPreview(try projects(), truncated: true)
          var finishImport: CheckedContinuation<Void, Never>?
          work.bringProject = { project in
            if project.path == (try? projects().first?.path) { throw FoxClientError.rejected("The folder is gone.") }
            if finishImport == nil { await withCheckedContinuation { finishImport = $0 } }
            return (2, 1)
          }
          work.importWork()
          try await shot("5-work-importing", work)
          try #require(finishImport).resume()
          try await shot("5-work-failed", work)
          try await shot("6-phone", page(.phone))
          let pairingHost = PhoneSheetHost()
          let pairing = PhoneSheet(app.workspace.s, language: nil, host: pairingHost,
            routes: PhoneRoutes(local: { URL(string: "http://192.168.1.20:4010")! }),
            permissions: ["access:write"])
          pairing.render()
          await pairing.step(0, now: PhoneSheetTests.start)
          await pairing.step(2, now: PhoneSheetTests.start + 300)
          let pairingView = try #require(pairing.dialog.panel.contentView)
          pairingView.appearance = app.workspace.s.appearance
          pairingView.layoutSubtreeIfNeeded()
          let pairingBitmap = try #require(pairingView.bitmapImageRepForCachingDisplay(in: pairingView.bounds))
          pairingView.cacheDisplay(in: pairingView.bounds, to: pairingBitmap)
          try #require(pairingBitmap.representation(using: .png, properties: [:]))
            .write(to: root.appending(path: "\(style)-\(Int(size.width))-6-phone-renewed.png"))
        #endif
        #if FOX_STORE
          let welcome = StoreWelcome(app.workspace.s)
          welcome.reset([])
          try await shot("s1-welcome", welcome)
          welcome.show(.connect)
          try await shot("s2-connect", welcome)
          welcome.method.selectedSegment = 1
          welcome.change()
          welcome.note.stringValue = "Couldn’t connect. Check the address and pairing code."
          try await shot("s2-connect-code", welcome)
          let last = Destination(base: URL(string: "http://studio.local:3773")!, environmentID: "sample", local: false)
          welcome.reset([last])
          welcome.showUnreachable(last, "studio can’t be reached. Check that it is on and that this Mac is on its network.")
          try await shot("s2-connect-again", welcome)
          welcome.showReconnecting(last)
          try await shot("s2-reconnecting", welcome)
        #endif
        try await shot("7-done", page(.done))
        let workspace = app.workspace
        workspace.scratchRoot = "/sample/no-project"
        workspace.update(.init())
        workspace.newChat()
        try await shot("8-start", workspace)
        #if !FOX_STORE
          workspace.superAgentOn = true
          try await shot("8-super-mark", workspace)
          workspace.superAgentOn = false
        #endif
        let trail = Project(id: "trail", name: "trail-map", path: "/sample/trail-map")
        workspace.update(.init(projects: [trail]))
        workspace.focused?.draft.newChat?.projectID = nil
        workspace.focused?.refresh()
        try await shot("8-start-projects", workspace)
        workspace.focused?.selectDraftProject(trail, id: trail.id)
        try await shot("8-start-chosen", workspace)
        let chat = try #require(workspace.focused)
        chat.draftProjectPort = .init(place: { ("/Users/sam/projects", true) }, create: { _, _ in
          throw FoxClientError.rejected("There is already a folder named bakery here.")
        })
        chat.replaceComposerPrompt("Plan the opening day")
        chat.showDraftProjects()
        try await shot("9-project-menu", workspace)
        let picker = try #require(chat.draftFloatingMenu?.controller as? DraftProjectPicker)
        picker.search("Bakery")
        try await shot("9-project-search", workspace)
        picker.chooseFirst()
        try await Task.sleep(for: .milliseconds(100))
        try await shot("9-new-project", workspace)
        await (chat.draftFloatingMenu?.controller as? DraftNewProject)?.submit()?.value
        try await shot("9-new-project-taken", workspace)
        chat.closeDraftFloatingMenu()
      }
    }
  }

  #if !FOX_STORE
    /// Steps through the movements with a stopped clock and writes every frame.
    @Test(.enabled(if: ProcessInfo.processInfo.environment["FOX_FIRST_RUN_FILMS"] != nil))
    @MainActor func films() async throws {
      NSApplication.shared.setActivationPolicy(.prohibited)
      let root = URL(filePath: try #require(ProcessInfo.processInfo.environment["FOX_FIRST_RUN_FILMS"]))
      try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
      let (unseen, starting, reduce) = (Motion.drawsUnseenWindows, Motion.starting, Motion.reduceMotion)
      Motion.drawsUnseenWindows = true
      Motion.starting = false
      defer { (Motion.drawsUnseenWindows, Motion.starting, Motion.reduceMotion) = (unseen, starting, reduce) }
      let size = NSSize(width: 900, height: 640)
      for name in ["turn", "back", "turn-reduced", "grant"] {
        Motion.reduceMotion = { name == "turn-reduced" }
        let window = NSWindow(contentRect: NSRect(origin: .zero, size: size),
          styleMask: [.titled, .fullSizeContentView], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        let app = Application(server: FixtureServer(), live: false, window: window)
        defer { window.close() }
        var preferences = Preferences()
        preferences.mode = .dark
        app.workspace.apply(preferences)
        let progress = FirstRunProgress(try #require(UserDefaults(suiteName: UUID().uuidString)))
        let page = FirstRunPage(app, progress: progress, step: name == "grant" ? .permissions : .phone, preview: true)
        window.contentView = page
        window.setContentSize(size)
        if name == "grant" {
          page.showPermissionPreview(system: OperatingSystemVersion(majorVersion: 27, minorVersion: 3, patchVersion: 1))
        }
        for _ in 0..<3 {
          page.layoutSubtreeIfNeeded()
          page.displayIfNeeded()
          try await Task.sleep(for: .milliseconds(100))
        }
        let layer = try #require(page.layer)
        let start = layer.convertTime(CACurrentMediaTime(), from: nil)
        layer.speed = 0
        layer.timeOffset = start
        CATransaction.flush()
        switch name {
        case "grant": page.showPermissionPreview(granted: ["accessibility"], control: false)
        case "back": page.move(to: .work)
        default: page.move(to: .done)
        }
        page.layoutSubtreeIfNeeded()
        page.displayIfNeeded()
        CATransaction.flush()
        for frame in 0...12 {
          layer.timeOffset = start + Double(frame) * 0.03
          CATransaction.flush()
          let rep = try #require(NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: 900, pixelsHigh: 640,
            bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB,
            bytesPerRow: 0, bitsPerPixel: 0))
          let context = try #require(NSGraphicsContext(bitmapImageRep: rep)).cgContext
          if layer.contentsAreFlipped() {
            context.translateBy(x: 0, y: 640)
            context.scaleBy(x: 1, y: -1)
          }
          try #require(layer.presentation()).render(in: context)
          try #require(rep.representation(using: .png, properties: [:]))
            .write(to: root.appending(path: String(format: "%@-%02d.png", name, frame)))
        }
      }
    }
  #endif

  @MainActor private func views(_ view: NSView) -> [NSView] { [view] + view.subviews.flatMap(views) }

  #if !FOX_STORE
    private func projects() throws -> [AgentImportCandidate] {
      let names = ["trail-atlas", "field-notes", "ridge-loop", "offline-maps", "compass", "gpx-export", "weather-cards",
        "tile-server", "elevation", "coast-path", "night-map", "summit-log"]
      let list = names.enumerated().map { index, name in
        ["path": "/Users/sample/code/" + name, "title": name, "sources": index % 3 == 0 ? ["codex", "claudeAgent"] : ["codex"],
          "lastActiveAt": Date.now.addingTimeInterval(-Double(index * 50_000 + 4_000)).ISO8601Format(),
          "threadCount": 3 + index, "alreadyImported": false] as [String: Any]
      }
      return try JSONDecoder().decode([AgentImportCandidate].self, from: JSONSerialization.data(withJSONObject: list))
    }

    private func setups(ready: Int) throws -> [SetupAgent] {
      let agents = [("claudeAgent", "Claude"), ("codex", "Codex"), ("antigravity", "Antigravity"),
        ("cursor", "Grok Build"), ("opencode", "OpenCode"), ("kiro", "Kiro"),
        ("githubCopilot", "GitHub Copilot"), ("pi", "Pi"), ("muse", "Muse Code"), ("fx", "fx")]
      let json = agents.enumerated().map { index, agent in
        ["instanceId": agent.0, "driver": agent.0, "displayName": agent.1,
          "enabled": index < 4, "installed": index < ready,
          "auth": ["status": index < ready ? "authenticated" : "unauthenticated"]] as [String: Any]
      }
      return try JSONDecoder().decode([SetupAgent].self, from: JSONSerialization.data(withJSONObject: json))
    }
  #endif
}
