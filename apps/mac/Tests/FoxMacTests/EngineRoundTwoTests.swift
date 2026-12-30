#if !FOX_STORE
  import AppKit
  import FoxKit
  import SwiftUI
  import Testing

  @testable import FoxMac
  @testable import FoxTerm

  @Test @MainActor func nativeControlRequiresPermissionsAndVisibleStop() async throws {
    let home = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    try FileManager.default.createDirectory(at: home, withIntermediateDirectories: false)
    defer { try? FileManager.default.removeItem(at: home) }
    let helper = home.appending(path: "fake-helper")
    func configure(_ granted: Bool) throws {
      let script = """
        #!/bin/sh
        [ "$1" = "--permissions" ] || exit 1
        echo '{"accessibility":\(granted),"screen":\(granted),"disk":false}'
        """
      try script.write(to: helper, atomically: false, encoding: .utf8)
      try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: helper.path)
    }

    let replies = AsyncStream<String>.makeStream()
    var messages = replies.stream.makeAsyncIterator()
    var show = false
    var visible = false
    var shownTitle = ""
    var updatedApp: String?
    var paused = false
    var openedPermissions = 0
    var approvals = 0
    let host = EngineComputerControl(
      .init(
        permissions: {
          await EnginePermissions.check(helper, environment: ["HOME": home.path])?.allowsControl
            == true
        },
        ask: { _ in
          approvals += 1
          return true
        },
        openPermissions: { openedPermissions += 1 },
        show: { title, _ in
          shownTitle = title
          visible = show
          return show
        },
        update: {
          updatedApp = $0
          paused = $1
        },
        hide: { visible = false },
        send: { message in
          let event = message["type"] as? String ?? ""
          if let answer = message["approved"] as? Bool {
            replies.continuation.yield(event + ":\(answer)")
          } else {
            replies.continuation.yield(event)
          }
        }))

    func command(_ json: String) throws {
      host.handle(try JSONDecoder().decode(ComputerControlCommand.self, from: Data(json.utf8)))
    }

    try configure(false)
    try command(#"{"type":"checkApproval","ask":true}"#)
    #expect(await messages.next() == "approval:false")
    #expect(openedPermissions == 1)
    #expect(approvals == 0)
    try configure(true)
    try command(#"{"type":"checkApproval","ask":true}"#)
    #expect(await messages.next() == "approval:true")
    #expect(approvals == 1)
    try command(#"{"type":"showIndicator","title":"Sample chat"}"#)
    #expect(await messages.next() == "stop")
    #expect(!visible)
    show = true
    try command(#"{"type":"showIndicator","title":"Sample chat"}"#)
    #expect(await messages.next() == "indicatorShown")
    #expect(visible && shownTitle == "Sample chat")
    try command(#"{"type":"nameApp","app":"Sample app"}"#)
    try command(#"{"type":"setPaused","paused":true}"#)
    #expect(paused && updatedApp == "Sample app")
    host.stop()
    #expect(await messages.next() == "stop")
    #expect(!visible)
    host.close()
    try command(#"{"type":"checkApproval","ask":false}"#)
    #expect(await messages.next() == "stop")
    #expect(await messages.next() == "approval:false")
  }

  @Test(.timeLimit(.minutes(1))) @MainActor func nativeControlUsesDesktopDescriptors() async throws
  {
    let channel = try #require(EngineComputerChannel(helper: URL(filePath: "/dev/null")))
    let pipe = Pipe()
    let child = Process()
    child.executableURL = URL(filePath: "/bin/sh")
    child.arguments = [
      "-c",
      #"""
      printf '%s\n' '{"type":"checkApproval","ask":false}' >&9
      IFS= read -r -t 4 answer <&8
      printf '%s\n' "$answer" >&2
      """#,
    ]
    child.environment = ["PATH": "/usr/bin:/bin"]
    child.standardInput = FileHandle.nullDevice
    child.standardError = pipe
    channel.configure(child)
    try child.run()
    channel.start()
    defer { channel.close() }
    var lines = pipe.fileHandleForReading.bytes.lines.makeAsyncIterator()
    let line = try #require(try await lines.next())
    let result = try #require(
      JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: Any])
    #expect(result["type"] as? String == "approval")
    #expect(result["approved"] as? Bool == false)
    #expect(result["untilQuit"] as? Bool == true)
  }

  @Test(
    .enabled(if: ProcessInfo.processInfo.environment["FOX_SETUP_TEST_NODE"] != nil),
    .timeLimit(.minutes(1)))
  @MainActor func nativeSetupWithFakeServer() async throws {
    let fixture = URL(filePath: #filePath).deletingLastPathComponent().appending(
      path: "setup-server.mjs")
    let home = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    try FileManager.default.createDirectory(at: home, withIntermediateDirectories: false)
    defer { try? FileManager.default.removeItem(at: home) }

    let child = Process()
    child.executableURL = URL(
      filePath: try #require(ProcessInfo.processInfo.environment["FOX_SETUP_TEST_NODE"]))
    child.arguments = [fixture.path]
    child.environment = ["HOME": home.path, "PATH": "/usr/bin:/bin"]
    let pipe = Pipe()
    let lifetime = Pipe()
    child.standardInput = lifetime
    child.standardOutput = pipe
    child.standardError = FileHandle.nullDevice
    try child.run()
    defer { try? lifetime.fileHandleForWriting.close() }
    var lines = pipe.fileHandleForReading.bytes.lines.makeAsyncIterator()
    let port = try #require(try await lines.next().flatMap(Int.init))
    let server = try RemoteServer(
      base: URL(string: "http://127.0.0.1:\(port)")!,
      credential: .bearer("fixture"), model: FoxModel(instanceId: "codex", model: "test"))
    var connection = server.connection().makeAsyncIterator()
    while let state = await connection.next() {
      if case .ready = state { break }
      if case .failed = state { throw FoxClientError.disconnected }
    }
    var updates = server.setupAgents().makeAsyncIterator()
    let rows = try #require(try await updates.next())
    let codex = try #require(rows.first)
    #expect(codex.id == "codex" && codex.auth.status == "unauthenticated")
    #expect(!codex.enabled)
    try await server.enableSetupAgent("codex", driver: "codex")

    var flows = server.agentSignInStates(codex.id).makeAsyncIterator()
    #expect(try await flows.next()?.methods?.first?.id == "apiKey")
    let started = try await server.startAgentSignIn(codex.id, method: "apiKey")
    let interaction = try #require(started.interaction)
    #expect(interaction.fields?.first?.secret == true)
    try await server.respondToAgentSignIn(
      codex.id, flow: try #require(started.flowId), interaction: interaction.id,
      reply: .credentials(["apiKey": "fixture-only"]))
    #expect(try await flows.next()?.phase == "succeeded")
    try await server.refreshSetupAgent(codex.id)
    #expect(try await updates.next()?.first?.auth.status == "authenticated")

    let terminal = TerminalRef(chatID: "onboarding-agent-setup", terminalID: "onboarding-fixture")
    let grid = TerminalSize(cols: 80, rows: 24)
    let command = try #require(SetupCommand.install("codex"))
    try await server.openSetupTerminal(terminal, cwd: home.path, size: grid, instanceID: codex.id)
    try await server.terminal(terminal, size: grid).write(Data((command.text + "\r").utf8))
    try await server.closeSetupTerminal(terminal)

    #expect(try await server.githubSetup()?.auth.status == "unauthenticated")
    let prompt = try await server.startGitHubSignIn()
    #expect(prompt.userCode == "SAMPLE")
    try await server.waitForGitHubSignIn()
    #expect(try await server.githubSetup()?.auth.status == "authenticated")
  }

  @Test(.enabled(if: ProcessInfo.processInfo.environment["FOX_ENGINE_PICTURES"] != nil))
  @MainActor func nativeEnginePictures() async throws {
    NSApplication.shared.setActivationPolicy(.prohibited)
    let folder = URL(
      filePath: try #require(ProcessInfo.processInfo.environment["FOX_ENGINE_PICTURES"]))
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    let repo = URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    let icon = repo.appending(path: "assets/fox/macos/AppIcon.icns").path
    let decoder = JSONDecoder()
    let agents = try decoder.decode(
      [SetupAgent].self,
      from: Data(
        """
        [
          {"instanceId":"codex","driver":"codex","displayName":"Codex","version":"0.130.0","enabled":true,"installed":true,"auth":{"status":"unauthenticated"},"setup":{"canAuthenticate":true}},
          {"instanceId":"claudeAgent","driver":"claudeAgent","displayName":"Claude Code","version":"2.1.4","enabled":true,"installed":true,"auth":{"status":"authenticated"},"setup":{"canAuthenticate":true}},
          {"instanceId":"antigravity","driver":"antigravity","displayName":"Antigravity","enabled":true,"installed":false,"auth":{"status":"unauthenticated"},"setup":{"canAuthenticate":true}},
          {"instanceId":"opencode","driver":"opencode","displayName":"OpenCode","enabled":false,"installed":false,"auth":{"status":"unknown"}},
          {"instanceId":"pi","driver":"pi","displayName":"Pi","enabled":false,"installed":false,"auth":{"status":"unknown"}}
        ]
        """.utf8)
    ).map(SetupRow.init)
    for dark in [false, true] {
      let appearance = try #require(NSAppearance(named: dark ? .darkAqua : .aqua))
      let variant = dark ? "dark" : "light"
      func capture(_ name: String, view: NSView, width: CGFloat = 680, height: CGFloat = 515) throws
      {
        let window = NSWindow(
          contentRect: NSRect(x: 0, y: 0, width: width, height: height),
          styleMask: .borderless, backing: .buffered, defer: false)
        window.appearance = appearance
        window.contentView = view
        window.setContentSize(NSSize(width: width, height: height))
        try writePicture(name, view: view)
      }

      func writePicture(_ name: String, view: NSView) throws {
        view.appearance = appearance
        view.layoutSubtreeIfNeeded()
        let image = try #require(view.bitmapImageRepForCachingDisplay(in: view.bounds))
        view.cacheDisplay(in: view.bounds, to: image)
        let png = try #require(image.representation(using: .png, properties: [:]))
        try png.write(to: folder.appending(path: "\(name)-\(variant).png"))
      }

      var preferences = Preferences()
      preferences.mode = dark ? .dark : .light
      let style = Style(preferences, offscreen: true)
      for name in ["welcome", "starting", "recovery", "pairing"] {
        let view = Welcome(style, iconFile: icon)
        switch name {
        case "starting":
          view.starting = true
          view.showProgress = true
        case "recovery":
          view.showLog = true
          view.local.title = "Try again"
          view.note.stringValue = "Fox didn’t start in time."
        case "pairing":
          view.pairing = true
          view.note.stringValue = "Paste a fresh link from Fox Settings → Sharing & access."
        default: break
        }
        try capture(name, view: view, width: 620, height: 510)
      }

      func page(_ model: AgentSetupModel, firstRun: Bool = false) -> NSView {
        let resources = repo.appending(path: "apps/mac/.build/release/Fox.app/Contents/Resources")
        return NSHostingView(
          rootView: AgentSetupPage(
            model: model, firstRun: firstRun,
            iconDirectory: resources, done: {},
            openProject: firstRun ? {} : nil))
      }
      func populated() -> AgentSetupModel {
        let model = AgentSetupModel(server: nil)
        model.agents = agents
        model.loaded = true
        model.githubLoaded = true
        model.github = try? decoder.decode(
          GitHubSetup.self,
          from: Data(
            """
            {"kind":"github","status":"available","version":{"_tag":"Some","value":"2.72.0"},"auth":{"status":"unauthenticated"},"appSignIn":true}
            """.utf8))
        return model
      }

      for (name, alert) in [
        ("control-approval", EngineComputerChannel.approvalPrompt(superAgent: false)),
        ("super-agent-approval", EngineComputerChannel.approvalPrompt(superAgent: true)),
        ("control-permissions", EngineSetup.missingPermissionsPrompt()),
      ] {
        alert.icon = NSImage(contentsOfFile: icon)
        alert.window.appearance = appearance
        alert.layout()
        let body = try #require(alert.window.contentView)
        body.paint(dark ? NSColor(calibratedWhite: 0.16, alpha: 1) : .white)
        try writePicture(name, view: body)
      }

      let grid = Screen(cols: 88, rows: 17)
      grid.apply(
        TerminalTheme(
          foreground: style.text.terminalRGB, background: style.canvas.terminalRGB,
          cursor: style.accent.terminalRGB))
      grid.replace(
        Data(
          "% curl -fsSL https://antigravity.google/cli/install.sh | bash\r\nChecking the installer…\r\n"
            .utf8))
      let pixels = try #require(try Renderer().bitmap(grid, Viewport()))
      let terminal = NSImageView(
        image: NSImage(cgImage: pixels, size: NSSize(width: 680, height: 330)))
      terminal.imageScaling = .scaleAxesIndependently
      let command = try #require(SetupCommand.install("antigravity"))
      let terminalPane = SetupTerminalContent(
        style: style, command: command.text, terminal: terminal, goBack: {})
      try capture("setup-terminal", view: terminalPane, width: 680, height: 390)

      try capture("setup", view: page(populated(), firstRun: true))
      let workspace = Application(server: FixtureServer(), live: false)
      workspace.workspace.apply(preferences)
      let settings = Settings(workspace.workspace)
      settings.page = .agents
      settings.render()
      for child in Array(settings.subviews.dropFirst(2)) { child.removeFromSuperview() }
      let agentSettings = NSHostingView(
        rootView: AgentSetupPage(
          model: populated(), embedded: true,
          iconDirectory: repo.appending(path: "apps/mac/.build/release/Fox.app/Contents/Resources"))
      )
      agentSettings.identifier = NSUserInterfaceItemIdentifier("native-agents")
      settings.addSubview(agentSettings)
      try capture("agents-settings", view: settings, width: 570, height: 450)
      let install = populated()
      install.focused = agents[2]
      install.review = SetupCommand.install("antigravity")
      try capture("review-install", view: page(install))

      let login = populated()
      login.focused = agents[0]
      login.auth = try decoder.decode(
        AgentSignIn.self,
        from: Data(
          """
          {"phase":"idle","methods":[{"id":"oauth","name":"ChatGPT account"},{"id":"apiKey","name":"API key"}]}
          """.utf8))
      try capture("sign-in", view: page(login))
      login.auth = try decoder.decode(
        AgentSignIn.self,
        from: Data(
          """
          {"phase":"waiting","interaction":{"id":"input","type":"credentials","fields":[{"name":"apiKey","label":"OpenAI API key","secret":true}]}}
          """.utf8))
      try capture("api-key", view: page(login))
      login.auth = try decoder.decode(
        AgentSignIn.self,
        from: Data(
          """
          {"phase":"waiting","interaction":{"id":"browser","type":"browser","url":"https://example.test","requiresConsent":false}}
          """.utf8))
      try capture("browser-sign-in", view: page(login))
      login.auth = try decoder.decode(
        AgentSignIn.self,
        from: Data(
          """
          {"phase":"waiting","interaction":{"id":"plain","type":"plaintextStorage"}}
          """.utf8))
      try capture("storage-choice", view: page(login))

      let github = populated()
      github.focused = SetupRow(github: github.github)
      github.device = try decoder.decode(
        GitHubSignIn.self,
        from: Data(
          """
          {"userCode":"EXAMPLE","verificationUri":"https://example.test","expiresAt":0}
          """.utf8))
      try capture("github-sign-in", view: page(github))

      for paused in [false, true] {
        let indicator = ComputerControlIndicator(
          title: "Review the dashboard", superAgent: false,
          app: paused ? "Safari" : nil, paused: paused, stop: {})
        try capture(
          paused ? "control-paused" : "control-active",
          view: NSHostingView(rootView: indicator), width: 450, height: 98)
      }
    }
  }
#endif
