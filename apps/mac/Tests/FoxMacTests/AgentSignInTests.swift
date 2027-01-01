#if !FOX_STORE
  import AppKit
  import SwiftUI
  import Testing
  import Vision

  @testable import FoxKit
  @testable import FoxMac

  @MainActor @Suite(.serialized) struct AgentSignInTests {
    static let google =
      "https://accounts.google.com/o/oauth2/auth?response_type=code&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&state=login-state"

    static func row(
      _ driver: String, auth: String = "unauthenticated", canAuthenticate: Bool = true, name: String? = nil
    ) throws -> SetupRow {
      SetupRow(try JSONDecoder().decode(SetupAgent.self, from: Data(
        """
        {"instanceId":"\(driver)","driver":"\(driver)","displayName":"\(name ?? driver)","enabled":true,"installed":true,"auth":{"status":"\(auth)"},"setup":{"canAuthenticate":\(canAuthenticate)}}
        """.utf8)))
    }

    static func state(
      _ phase: String, url: String? = nil, flow: String = "flow", message: String? = nil, interaction: String = "null",
      methods: String = "[]"
    ) throws -> AgentSignIn {
      func quoted(_ text: String?) -> String { text.map { "\"\($0)\"" } ?? "null" }
      return try JSONDecoder().decode(AgentSignIn.self, from: Data(
        """
        {"instanceId":"x","phase":"\(phase)","flowId":"\(flow)","authorizationUrl":\(quoted(url)),"expiresAt":null,"message":\(quoted(message)),"interaction":\(interaction),"methods":\(methods)}
        """.utf8))
    }

    /// What each provider of the server sends while it waits for the person.
    static func waiting(_ kind: String) throws -> AgentSignIn {
      switch kind {
      case "antigravity":
        try state("waiting", url: google, interaction: #"{"type":"credentials","id":"flow","fields":[{"name":"code","label":"Code from the Antigravity page","secret":false}]}"#)
      case "antigravity-browser":
        try state("waiting", url: google, interaction: #"{"type":"browser","id":"flow","url":"\#(google)","requiresConsent":false,"acceptsCallback":true}"#)
      case "cursor":
        try state("waiting", url: "https://cursor.com/loginDeepControl?challenge=test-challenge")
      case "claude":
        try state("waiting", url: "https://claude.ai/oauth/authorize?code=true", interaction: #"{"type":"browser","id":"flow","url":"https://claude.ai/oauth/authorize?code=true","requiresConsent":false,"acceptsCallback":true,"callbackKind":"code"}"#)
      case "codex":
        try state("waiting", url: "https://auth.openai.com/oauth/authorize", interaction: #"{"type":"browser","id":"browser","url":"https://auth.openai.com/oauth/authorize","requiresConsent":false,"acceptsCallback":false}"#)
      case "device":
        try state("waiting", url: "https://auth.openai.com/codex/device", interaction: #"{"type":"deviceCode","id":"deviceCode","url":"https://auth.openai.com/codex/device","userCode":"ABCD-EFGH"}"#)
      case "consent":
        try state("waiting", url: "https://agent.example/login", interaction: #"{"type":"browser","id":"ask","url":"https://agent.example/login","requiresConsent":true}"#)
      case "key":
        try state("waiting", interaction: #"{"type":"credentials","id":"apiKey","fields":[{"name":"apiKey","label":"OpenAI API key","secret":true}]}"#)
      case "storage":
        try state("waiting", interaction: #"{"type":"plaintextStorage","id":"plaintextStorage"}"#)
      default:
        try state("waiting", interaction: #"{"type":"terminal","id":"terminal","output":"Log in"}"#)
      }
    }

    /// The lines a person can read on the drawn page.
    private func page(_ model: AgentSetupModel, embedded: Bool = false) async throws -> [String] {
      let view = NSHostingView(rootView: AgentSetupPage(model: model, focusedOnly: !embedded, embedded: embedded, done: {})
        .background(Color.white).environment(\.colorScheme, .light))
      let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 560, height: 460), styleMask: .borderless, backing: .buffered, defer: false)
      window.isReleasedWhenClosed = false
      defer { window.close() }
      window.appearance = NSAppearance(named: .aqua)
      window.contentView = view
      view.layoutSubtreeIfNeeded()
      try await Task.sleep(for: .milliseconds(60))
      let request = VNRecognizeTextRequest()
      request.recognitionLanguages = ["en-US"]
      try VNImageRequestHandler(cgImage: #require(OverlayPictures.picture(view).cgImage)).perform([request])
      return (request.results ?? []).compactMap { $0.topCandidates(1).first?.string }
    }

    private func wait(_ what: String, _ done: () -> Bool) async throws {
      for _ in 0..<200 where !done() { try await Task.sleep(for: .milliseconds(25)) }
      try #require(done(), Comment(rawValue: what))
    }

    private func withServer(_ body: (RemoteServer) async throws -> Void) async throws {
      let child = Process()
      child.executableURL = URL(filePath: try #require(ProcessInfo.processInfo.environment["FOX_SETUP_TEST_NODE"]))
      child.arguments = [URL(filePath: #filePath).deletingLastPathComponent().appending(path: "sign-in-server.mjs").path]
      child.environment = ["PATH": "/usr/bin:/bin"]
      let (output, lifetime) = (Pipe(), Pipe())
      child.standardInput = lifetime
      child.standardOutput = output
      child.standardError = FileHandle.nullDevice
      try child.run()
      defer { try? lifetime.fileHandleForWriting.close() }
      var lines = output.fileHandleForReading.bytes.lines.makeAsyncIterator()
      let port = try #require(try await lines.next().flatMap(Int.init))
      let server = try RemoteServer(
        base: URL(string: "http://127.0.0.1:\(port)")!, credential: .bearer("fixture"),
        model: FoxModel(instanceId: "antigravity", model: "test"))
      var connection = server.connection().makeAsyncIterator()
      while let state = await connection.next() {
        if case .ready = state { break }
        if case .failed = state { throw FoxClientError.disconnected }
      }
      try await body(server)
    }

    @Test(.enabled(if: ProcessInfo.processInfo.environment["FOX_SETUP_TEST_NODE"] != nil))
    func oneSignInPressOpensTheGooglePageOnce() async throws {
      try await withServer { server in
        let model = AgentSetupModel(server: server)
        var opened = [URL]()
        model.openURL = { opened.append($0); return true }
        model.select(try Self.row("antigravity"), signIn: true)
        try await wait("The page did not open.") { !opened.isEmpty }
        try await Task.sleep(for: .milliseconds(250))
        #expect(opened.map(\.absoluteString) == [Self.google])
        #expect(model.auth?.phase == "waiting")

        model.reply(.credentials(["code": "two words"]))
        try await wait("No answer to a wrong paste.") { model.signInProblem != nil }
        #expect(model.signInProblem == "Paste the code from the Antigravity page, or that page's full URL.")
        #expect(model.auth?.phase == "waiting" && model.failure == nil)

        model.reply(.credentials(["code": "wrong"]))
        try await wait("The refused code is not shown.") { model.auth?.phase == "failed" && !model.busy }
        #expect(try await page(model).contains { $0.contains("Antigravity could not finish Google sign-in. Start sign-in again.") })

        model.start(try Self.row("antigravity"), method: nil)
        try await wait("The second sign-in did not open its page.") { opened.count == 2 && !model.busy }
        model.cancelSignIn()
        try await wait("Cancel did not stop it.") { model.auth?.phase == "cancelled" && !model.busy }
        #expect(model.focused != nil && opened.count == 2)

        model.start(try Self.row("antigravity"), method: nil)
        try await wait("The third sign-in did not start.") { opened.count == 3 && !model.busy }
        model.reply(.credentials(["code": "right"]))
        try await wait("The right code did not sign in.") { model.auth?.phase == "succeeded" }
      }
    }

    @Test(.enabled(if: ProcessInfo.processInfo.environment["FOX_SETUP_TEST_NODE"] != nil))
    func anAgentThatCanSignInLaterStillShowsItsPage() async throws {
      try await withServer { server in
        let model = AgentSetupModel(server: server)
        var opened = 0
        model.openURL = { _ in opened += 1; return true }
        model.select(try Self.row("antigravity", canAuthenticate: false))
        let ready = try Self.row("antigravity")
        model.agents = [ready]
        model.start(ready, method: nil)
        try await wait("The page did not open.") { opened == 1 }
        #expect(model.auth?.phase == "waiting")
      }
    }

    @Test(.enabled(if: ProcessInfo.processInfo.environment["FOX_SETUP_TEST_NODE"] != nil), arguments: [true, false])
    func signInAgainWaitsUntilTheOldOneStopped(_ cancelFirst: Bool) async throws {
      try await withServer { server in
        let model = AgentSetupModel(server: server)
        var opened = 0
        model.openURL = { _ in opened += 1; return true }
        let row = try Self.row("antigravity")
        model.select(row, signIn: true)
        try await wait("The page did not open.") { opened == 1 && !model.busy }
        if cancelFirst {
          model.cancelSignIn()
          try await wait("Cancel did not stop it.") { model.auth?.phase == "cancelled" }
        }
        model.clear()
        model.select(row, signIn: true)
        try await wait("No new page.") { opened == 2 && !model.busy }
        try await Task.sleep(for: .milliseconds(300))
        #expect(model.auth?.phase == "waiting" && model.auth?.flowId == "flow-2" && model.failure == nil)
        #expect(opened == 2)
      }
    }

    @Test(.enabled(if: ProcessInfo.processInfo.environment["FOX_SETUP_TEST_NODE"] != nil))
    func signInAgainDuringASignInKeepsIt() async throws {
      try await withServer { server in
        let model = AgentSetupModel(server: server)
        var opened = 0
        model.openURL = { _ in opened += 1; return true }
        let row = try Self.row("antigravity")
        model.select(row, signIn: true)
        try await wait("The page did not open.") { opened == 1 && !model.busy }
        model.select(row, signIn: true)
        try await Task.sleep(for: .milliseconds(400))
        #expect(opened == 2 && model.auth?.phase == "waiting" && model.auth?.flowId == "flow-1")
      }
    }

    @Test func aDeviceCodePageSaysWhenItsAddressDoesNotOpen() async throws {
      let codex = AgentSetupModel(server: nil)
      codex.openURL = { _ in false }
      codex.focused = try Self.row("codex")
      codex.take(try Self.waiting("device"))
      codex.openPage()
      #expect(try await page(codex).contains { $0.contains("Could not open the page") })

      let github = AgentSetupModel(server: nil)
      github.openURL = { _ in false }
      github.focused = SetupRow(github: nil)
      github.device = try JSONDecoder().decode(GitHubSignIn.self, from: Data(#"{"userCode":"ABCD","verificationUri":"https://github.com/login/device","expiresAt":1}"#.utf8))
      github.openGitHubPage()
      #expect(try await page(github).contains { $0.contains("Could not open the page") })

      let refused = AgentSetupModel(server: nil)
      refused.focused = try Self.row("codex")
      refused.take(try Self.state("waiting", interaction: #"{"type":"deviceCode","id":"d","url":"http://host.example/device","userCode":"ABCD-EFGH"}"#))
      let shown = try await page(refused)
      #expect(shown.contains { $0.contains("not a secure web address") }, "\(shown)")
      #expect(!shown.contains { $0.contains("Copy code and open page") })
    }

    @Test(arguments: [("authenticated", "idle"), ("authenticated", "succeeded")])
    func aSignedInAgentIsNotAskedHowToSignIn(_ auth: String, _ phase: String) async throws {
      let model = AgentSetupModel(server: nil)
      model.focused = try Self.row("codex", auth: auth)
      model.take(try Self.state(phase, methods: #"[{"id":"chatgpt","name":"ChatGPT account"},{"id":"apiKey","name":"API key"}]"#))
      let shown = try await page(model)
      #expect(!shown.contains { $0.contains("How do you want to sign in") }, "\(shown)")
      #expect(shown.contains { $0.contains("Switch account") }, "\(shown)")
    }

    @Test func aLaterSignOutIsNotShownAsSignedIn() async throws {
      let model = AgentSetupModel(server: nil)
      model.focused = try Self.row("codex")
      model.take(try Self.state("succeeded"))
      #expect(try await !page(model).contains { $0.hasSuffix("Signed in") })
    }

    @Test(.enabled(if: ProcessInfo.processInfo.environment["FOX_SETUP_TEST_NODE"] != nil))
    func aSentAnswerLeavesTheForm() async throws {
      try await withServer { server in
        let model = AgentSetupModel(server: server)
        model.openURL = { _ in true }
        model.select(try Self.row("antigravity"), signIn: true)
        try await wait("The page did not open.") { model.openedPage != nil && !model.busy }
        model.reply(.credentials(["code": "slow"]))
        try await wait("No answer.") { !model.busy }
        #expect(model.auth?.phase == "waiting")
        let shown = try await page(model)
        #expect(shown.contains { $0.contains("Checking your sign-in") } && shown.contains("Cancel"), "\(shown)")
        #expect(!shown.contains { $0.contains("Code from") })
      }
    }

    @Test func theReturnAddressIsHidden() throws {
      let model = AgentSetupModel(server: nil)
      model.focused = try Self.row("codex")
      model.take(try Self.waiting("antigravity-browser"))
      let view = NSHostingView(rootView: AgentSetupPage(model: model, focusedOnly: true, done: {}))
      view.frame = NSRect(x: 0, y: 0, width: 560, height: 460)
      let window = NSWindow(contentRect: view.frame, styleMask: .borderless, backing: .buffered, defer: false)
      window.isReleasedWhenClosed = false
      defer { window.close() }
      window.contentView = view
      view.layoutSubtreeIfNeeded()
      func fields(_ view: NSView) -> [NSTextField] { (view as? NSTextField).map { $0.isEditable ? [$0] : [] } ?? view.subviews.flatMap(fields) }
      let entries = fields(view)
      #expect(entries.count == 1 && entries.allSatisfy { $0 is NSSecureTextField })
    }

    @Test(arguments: [
      ("antigravity", true), ("antigravity-browser", true), ("cursor", true), ("claude", true), ("codex", true),
      ("device", false), ("consent", false), ("key", false), ("storage", false),
    ]) func pagesOpenByThemselvesOnce(_ kind: String, _ opens: Bool) throws {
      let model = AgentSetupModel(server: nil)
      var opened = [URL]()
      model.openURL = { opened.append($0); return true }
      model.focused = try Self.row(kind)
      model.wantsPage = true
      for _ in 0..<3 { model.take(try Self.waiting(kind)) }
      #expect(opened.count == (opens ? 1 : 0))
    }

    @Test func aPageOpensOnlyAfterAPressAndOnlyFromASafeAddress() throws {
      let model = AgentSetupModel(server: nil)
      var opened = [URL]()
      model.openURL = { opened.append($0); return true }
      model.focused = try Self.row("cursor")
      model.take(try Self.waiting("cursor"))
      #expect(opened.isEmpty)
      for (address, opens) in [
        ("http://example.com/login", false), ("javascript:alert(1)", false), ("https://user:pass@example.com/", false),
        ("file:///etc/hosts", false), ("http://127.0.0.1:5123/login", true), ("http://localhost:5123/login", true),
      ] {
        opened.removeAll()
        model.wantsPage = true
        model.take(try Self.state("waiting", url: address, flow: UUID().uuidString))
        #expect(opened.count == (opens ? 1 : 0), "\(address)")
      }
    }

    @Test func onlyAnAgentWithOneWayStartsAtOnce() throws {
      let unknown = try JSONDecoder().decode(AgentSignIn.self, from: Data(#"{"phase":"idle","flowId":null}"#.utf8))
      #expect(AgentSetupModel.startsAtOnce("antigravity", unknown) == true)
      #expect(AgentSetupModel.startsAtOnce("cursor", unknown) == true)
      // The ways of Claude and Codex come a moment after the first state.
      #expect(AgentSetupModel.startsAtOnce("claudeAgent", unknown) == nil)
      let two = #"[{"id":"chatgpt","name":"ChatGPT account"},{"id":"apiKey","name":"API key"}]"#
      #expect(AgentSetupModel.startsAtOnce("codex", try Self.state("idle", methods: two)) == false)
      #expect(AgentSetupModel.startsAtOnce("antigravity", try Self.waiting("antigravity")) == false)
    }

    @Test func aLateStartAnswerDoesNotHideThePage() throws {
      let model = AgentSetupModel(server: nil)
      model.openURL = { _ in true }
      model.focused = try Self.row("antigravity")
      model.take(try Self.waiting("antigravity"))
      model.take(try Self.state("starting", message: "Starting Google sign-in."), answer: true)
      #expect(model.auth?.phase == "waiting")
    }

    @Test func aBrowserThatDoesNotOpenIsSaid() async throws {
      let model = AgentSetupModel(server: nil)
      model.openURL = { _ in false }
      model.focused = try Self.row("antigravity", name: "Antigravity")
      model.wantsPage = true
      model.take(try Self.waiting("antigravity"))
      let shown = try await page(model)
      #expect(shown.contains { $0.contains("Could not open the page") })
      #expect(shown.contains { $0.contains("Copy link") })
    }

    @Test(arguments: [true, false]) func everyKindShowsItsNextStep(_ embedded: Bool) async throws {
      for (kind, needed) in [
        ("antigravity", ["Open the page again", "Copy link", "Code from the Antigravity page", "Sign in", "Cancel"]),
        ("antigravity-browser", ["Open the page again", "Copy link", "Address of the last page", "Sign in", "Cancel"]),
        ("cursor", ["Open the page again", "Copy link", "Cancel"]),
        ("claude", ["Open the page again", "Copy link", "Code from the sign-in page", "Sign in", "Cancel"]),
        ("codex", ["Open the page again", "Copy link", "Cancel"]),
        ("device", ["ABCD", "Copy code and open page", "Copy link", "Cancel"]),
        ("consent", ["Open Sign-in Page", "Copy link", "Cancel"]),
        ("key", ["API key", "Save and Sign In", "Cancel"]),
        ("storage", ["Allow", "Decline", "Cancel"]),
      ] {
        let model = AgentSetupModel(server: nil)
        model.openURL = { _ in true }
        model.focused = try Self.row(kind)
        model.wantsPage = true
        model.take(try Self.waiting(kind))
        let shown = try await page(model, embedded: embedded)
        for text in needed { #expect(shown.contains { $0.contains(text) }, "\(kind): \(text) in \(shown)") }
      }
    }

    @Test(arguments: ["en", "de", "ru"]) func theCodeFieldFitsInTheSmallestFirstStart(_ language: String) async throws {
      NativeStrings.choice = language
      defer { NativeStrings.choice = nil }
      let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 500, height: 530), styleMask: [.titled, .fullSizeContentView], backing: .buffered, defer: false)
      window.isReleasedWhenClosed = false
      let app = Application(server: FixtureServer(), live: false, window: window)
      defer { window.close() }
      let progress = FirstRunProgress(try #require(UserDefaults(suiteName: UUID().uuidString)))
      progress.move(to: .agents)
      let page = FirstRunPage(app, progress: progress, step: .agents, preview: true)
      page.showAgentPreview([]) { model in
        model.openURL = { _ in true }
        model.focused = try? Self.row("antigravity", name: "Antigravity")
        model.wantsPage = true
        if let state = try? Self.waiting("antigravity") { model.take(state) }
      }
      window.contentView = page
      for _ in 0..<5 {
        page.needsLayout = true
        page.layoutSubtreeIfNeeded()
        try await Task.sleep(for: .milliseconds(40))
      }
      func all(_ view: NSView) -> [NSView] { [view] + view.subviews.flatMap(all) }
      let list = try #require(all(page).compactMap { $0 as? FirstRunScroll }.first)
      #expect(list.hiddenHeight <= 1, "\(list.hiddenHeight) points of the sign-in are hidden")
    }

    @Test func agentsThatSignInElsewhereShowTheirWay() async throws {
      for (driver, text) in [("opencode", "Open Sign-in Terminal…"), ("fx", "Open Sign-in Terminal…"), ("kiro", "Use an API Key…"), ("cursor", "Use an API Key…")] {
        let model = AgentSetupModel(server: nil)
        model.select(try Self.row(driver, canAuthenticate: false))
        let shown = try await page(model)
        #expect(shown.contains { $0.contains(text.replacing("…", with: "")) }, "\(driver): \(shown)")
        #expect(!shown.contains("Sign in"), "\(driver)")
      }
      let model = AgentSetupModel(server: nil)
      model.select(try Self.row("claudeAgent", canAuthenticate: false, name: "DeepSeek"))
      #expect(try await page(model).contains { $0.contains("Settings under") })
    }

    @Test func theServerSaysWhyASignInWasRefused() {
      let frame = #"{"_tag":"Exit","requestId":"1","exit":{"_tag":"Failure","cause":[{"_tag":"Fail","error":{"_tag":"ProviderSetupError","instanceId":"x","operation":"respond","detail":"Google sign-in expired. Start sign-in again."}}]}}"#
      #expect(requestFailure(Data(frame.utf8)) == .rejected("Google sign-in expired. Start sign-in again."))
    }

    @Test(.enabled(if: ProcessInfo.processInfo.environment["FOX_SIGNIN_PICTURES"] != nil))
    func pictures() async throws {
      NSApplication.shared.setActivationPolicy(.prohibited)
      let env = ProcessInfo.processInfo.environment
      let root = URL(filePath: try #require(env["FOX_SIGNIN_PICTURES"]))
      try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
      let agents = try ["claudeAgent", "codex", "antigravity", "cursor"].map { driver in
        try JSONDecoder().decode(SetupAgent.self, from: Data(
          """
          {"instanceId":"\(driver)","driver":"\(driver)","displayName":"\(["claudeAgent": "Claude Code", "codex": "Codex", "antigravity": "Antigravity"][driver] ?? "Grok Build")","version":"1.2.3","enabled":true,"installed":true,"auth":{"status":"unauthenticated"},"setup":{"canAuthenticate":true}}
          """.utf8))
      }
      let methods = #"[{"id":"claudeai","name":"Claude subscription"},{"id":"console","name":"Anthropic Console"},{"id":"sso","name":"Single sign-on"}]"#
      let states: [(String, String, AgentSignIn, Bool)] = [
        ("code", "antigravity", try Self.waiting("antigravity"), true),
        ("closed", "antigravity", try Self.waiting("antigravity"), false),
        ("page", "cursor", try Self.waiting("cursor"), true),
        ("address", "antigravity", try Self.waiting("antigravity-browser"), true),
        ("claude", "claudeAgent", try Self.waiting("claude"), true),
        ("device", "codex", try Self.waiting("device"), true),
        ("key", "codex", try Self.waiting("key"), true),
        ("checking", "antigravity", try Self.state("verifying"), true),
        ("expired", "antigravity", try Self.state("failed", message: "Google sign-in expired. Start sign-in again."), true),
        ("methods", "claudeAgent", try Self.state("idle", methods: methods), true),
      ]
      NativeStrings.choice = env["FOX_SIGNIN_LANGUAGE"]
      defer { NativeStrings.choice = nil }
      for dark in [false, true] {
        var preferences = Preferences()
        preferences.mode = dark ? .dark : .light
        for (name, driver, state, opens) in states {
          func prepare(_ model: AgentSetupModel) {
            model.openURL = { _ in opens }
            model.focused = model.agents.first { $0.id == driver }
            model.wantsPage = true
            model.take(state)
          }
          for size in [NSSize(width: 500, height: 530), NSSize(width: 1203, height: 807)] {
            let window = NSWindow(contentRect: NSRect(origin: .zero, size: size),
              styleMask: [.titled, .fullSizeContentView, .closable, .resizable], backing: .buffered, defer: false)
            window.isReleasedWhenClosed = false
            let app = Application(server: FixtureServer(), live: false, window: window)
            defer { window.close() }
            app.workspace.apply(preferences)
            let progress = FirstRunProgress(try #require(UserDefaults(suiteName: UUID().uuidString)))
            progress.move(to: .agents)
            let page = FirstRunPage(app, progress: progress, step: .agents, preview: true)
            page.showAgentPreview(agents, prepare: prepare)
            window.contentView = page
            window.setContentSize(size)
            page.frame = NSRect(origin: .zero, size: size)
            for _ in 0..<4 {
              page.layoutSubtreeIfNeeded()
              try await Task.sleep(for: .milliseconds(80))
            }
            try OverlayPictures.save(OverlayPictures.picture(page), to: root.appending(path: "start-\(name)-\(Int(size.width))-\(dark ? "dark" : "light").png"))
          }
          let model = AgentSetupModel(server: nil)
          model.style = Style(preferences, offscreen: true)
          model.agents = agents.map(SetupRow.init)
          model.loaded = true
          prepare(model)
          let view = NSHostingView(rootView: AgentSetupPage(model: model, focusedOnly: true, done: {}))
          let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 680, height: 460), styleMask: .borderless, backing: .buffered, defer: false)
          window.isReleasedWhenClosed = false
          defer { window.close() }
          window.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
          window.contentView = view
          view.layoutSubtreeIfNeeded()
          try await Task.sleep(for: .milliseconds(80))
          try OverlayPictures.save(OverlayPictures.picture(view), to: root.appending(path: "window-\(name)-\(dark ? "dark" : "light").png"))
        }
      }
    }

    @Test func theTextsExistInEveryLanguage() throws {
      for language in NativeStrings.languages where language != "en" {
        for text in AgentSignInWords.all {
          #expect(NativeStrings.text(text, language: language) != text, "\(language): \(text)")
        }
      }
    }
  }
#endif
