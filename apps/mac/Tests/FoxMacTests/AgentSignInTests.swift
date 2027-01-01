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
      _ driver: String, auth: String = "unauthenticated", canAuthenticate: Bool = true, name: String? = nil,
      vendor: String? = nil, canLogout: Bool? = nil
    ) throws -> SetupRow {
      SetupRow(try JSONDecoder().decode(SetupAgent.self, from: Data(
        """
        {"instanceId":"\(driver)","driver":"\(driver)","displayName":"\(name ?? driver)","enabled":true,"installed":true,"auth":{"status":"\(auth)"\(canLogout.map { ",\"canLogout\":\($0)" } ?? "")},"setup":{"canAuthenticate":\(canAuthenticate)}\(vendor.map { ",\"vendor\":\"\($0)\"" } ?? "")}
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
      try await read(AgentSetupPage(model: model, focusedOnly: !embedded, embedded: embedded, done: {}))
    }

    private func read(_ content: some View) async throws -> [String] {
      let view = NSHostingView(rootView: content.background(Color.white).environment(\.colorScheme, .light))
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

    @Test func aSignedInAccountRespectsPrivateDetails() throws {
      let model = AgentSetupModel(server: nil)
      var row = try Self.row("codex", auth: "authenticated")
      row.accountEmail = "reader@example.test"
      #expect(model.accountEmail(row) == "reader@example.test")
      model.hidePrivateDetails = true
      #expect(model.accountEmail(row) == nil)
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
        ("claude", ["Open the page again", "Copy link", "Code from claude.ai", "Sign in", "Cancel"]),
        ("codex", ["Open the page again", "Copy link", "Cancel"]),
        ("device", ["ABCD", "Copy code and open page", "Copy code", "Copy link", "Cancel"]),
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
        for text in needed { #expect(shown.contains { text == "Copy code" ? $0 == text || $0.hasPrefix("Copy code Copy link") : $0.contains(text) }, "\(kind): \(text) in \(shown)") }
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

    static let codexWays = #"[{"id":"chatgpt","name":"ChatGPT account"},{"id":"apiKey","name":"API key"}]"#

    struct Call: Decodable, Sendable { let tag: String; let payload: JSONValue }
    private func calls(_ server: RemoteServer, _ tags: String...) async throws -> [Call] {
      let all: [Call] = try await server.read("fixture.calls", [String: String]())
      return all.filter { tags.contains($0.tag) }
    }

    @Test(.enabled(if: ProcessInfo.processInfo.environment["FOX_SETUP_TEST_NODE"] != nil))
    func anotherWayStopsTheRunningSignInFirst() async throws {
      try await withServer { server in
        let model = AgentSetupModel(server: server)
        var opened = 0
        model.openURL = { _ in opened += 1; return true }
        let codex = try Self.row("codex")
        model.select(codex)
        try await wait("No methods.") { model.auth?.methods?.count == 2 }
        model.start(codex, method: "chatgpt")
        try await wait("The page did not open.") { opened == 1 && !model.busy }
        #expect(model.otherWays.map(\.id) == ["apiKey"])
        model.switchWay(codex, to: "apiKey")
        try await wait("The key is not asked for.") { model.auth?.interaction?.id == "apiKey" && !model.busy }
        #expect(model.otherWays.map(\.id) == ["chatgpt"])
        #expect(try await calls(server, "provider.auth.start", "provider.auth.cancel").map(\.tag)
          == ["provider.auth.start", "provider.auth.cancel", "provider.auth.start"])

        model.useTerminal(codex)
        try await wait("No command.") { model.review != nil }
        #expect(model.review?.text == "~/bin/codex login")
        #expect(model.auth?.phase == "cancelled" && opened == 1)
      }
    }

    @Test(.enabled(if: ProcessInfo.processInfo.environment["FOX_SETUP_TEST_NODE"] != nil))
    func aSignInThatDoesNotStopKeepsItsPlace() async throws {
      try await withServer { server in
        let model = AgentSetupModel(server: server)
        model.openURL = { _ in true }
        let codex = try Self.row("codex")
        model.select(codex)
        try await wait("No methods.") { model.auth?.methods?.count == 2 }
        model.start(codex, method: "stuck")
        try await wait("It did not start.") { model.auth?.phase == "waiting" && !model.busy }
        model.useTerminal(codex)
        try await wait("The refusal is not shown.") { model.failure != nil && !model.busy }
        #expect(model.review == nil && model.auth?.phase == "waiting")
        model.switchWay(codex, to: "apiKey")
        try await wait("The refusal is not shown.") { model.failure != nil && !model.busy }
        #expect(try await calls(server, "provider.auth.start").count == 1)
      }
    }

    @Test(.enabled(if: ProcessInfo.processInfo.environment["FOX_SETUP_TEST_NODE"] != nil))
    func signOutAsksFirst() async throws {
      try await withServer { server in
        let model = AgentSetupModel(server: server)
        model.select(try Self.row("codex", auth: "authenticated", name: "Codex"))
        try await wait("No methods.") { model.auth != nil }
        model.confirming = .signOut
        #expect(try await page(model).contains { $0.contains("Sign out of Codex?") })
        #expect(try await calls(server, "provider.auth.logout").isEmpty)
        model.signOut()
        try await wait("It did not finish.") { model.confirming == nil && !model.busy }
        #expect(model.failure == nil)
        #expect(try await calls(server, "provider.auth.logout").first?.payload == .object(["instanceId": .string("codex")]))
      }
    }

    @Test(.enabled(if: ProcessInfo.processInfo.environment["FOX_SETUP_TEST_NODE"] != nil))
    func aSavedKeyCanChangeOrGo() async throws {
      try await withServer { server in
        let saved = try #require(try await server.savedVendor("deepseek"))
        #expect(saved.vendor == "deepseek" && saved.models == ["chat-b"] && saved.plan == nil)
        _ = try await server.checkOnboardingVendor("deepseek", key: "", instance: "deepseek")
        #expect(try await calls(server, "server.checkModelVendor").last?.payload
          == .object(["vendor": .string("deepseek"), "instanceId": .string("deepseek")]))
        try await server.saveOnboardingVendor("opencode", key: "", models: ["m"], plan: "go", instance: "oc", planChanged: true)
        #expect(try await calls(server, "server.saveModelVendor").last?.payload == .object([
          "vendor": .string("opencode"), "instanceId": .string("oc"), "plan": .string("go"),
          "confirmPlanChange": .bool(true), "models": .array([.string("m")])]))

        let model = AgentSetupModel(server: server)
        model.select(try Self.row("kiro", auth: "authenticated", canAuthenticate: false))
        try await wait("The saved key is not known.") { model.keySaved }
        #expect(try await page(model).contains { $0.contains("Change") && $0.contains("key") })
        model.removeKey()
        try await wait("The key stays.") { !model.keySaved && !model.busy }
        let change = try await calls(server, "server.updateSettings").last?.payload
        guard case .object(let input) = change, case .object(let mutation) = input["providerInstanceMutation"],
          case .object(let instance) = mutation["instance"] else { Issue.record("No change was sent."); return }
        #expect(instance["environment"] == .array([.object(["name": .string("OTHER"), "value": .string("1")])]))
      }
    }

    private nonisolated static let fixture = ProcessInfo.processInfo.environment["FOX_SETUP_TEST_NODE"] != nil

    private struct Sent: Decodable, Sendable {
      struct Payload: Decodable, Sendable { let instanceId: String?; let refreshModels: Bool? }
      let tag: String
      let payload: Payload?
    }

    private func sent(_ server: RemoteServer, _ tag: String) async throws -> [Sent] {
      let all: [Sent] = try await server.read("fixture.calls", [String: String]())
      return all.filter { $0.tag == tag }
    }

    private func finish(_ server: RemoteServer, _ phase: String) async throws {
      let _: [String: String] = try await server.read("fixture.finish", ["phase": phase])
    }

    private func list(_ model: AgentSetupModel, embedded: Bool = true) async throws -> String {
      try await page(model, embedded: embedded).joined(separator: " ")
    }

    /// Opens the sign-in, sends the answer and leaves before the agent has checked it.
    private func answerAndLeave(_ model: AgentSetupModel, _ row: SetupRow, code: String, wait phase: String) async throws {
      model.agents = [row]
      model.loaded = true
      model.select(row)
      try await wait("No sign-in methods.") { model.auth != nil }
      model.start(row, method: row.driver == "codex" ? "apiKey" : nil)
      try await wait("It did not start.") { model.auth?.phase == "waiting" && !model.busy }
      model.reply(.credentials(["code": code]))
      if !phase.isEmpty { try await wait("The answer was not taken.") { model.auth?.phase == phase && !model.busy } }
      model.clear()
    }

    @Test(.enabled(if: fixture), arguments: ["antigravity", "codex"], [("hold", "verifying"), ("slow", "waiting"), ("hold", "")])
    func leavingKeepsACheckThatRuns(_ driver: String, _ answer: (String, String)) async throws {
      try await withServer { server in
        let model = AgentSetupModel(server: server)
        try await answerAndLeave(model, try Self.row(driver), code: answer.0, wait: answer.1)
        try await Task.sleep(for: .milliseconds(300))
        #expect(try await sent(server, "provider.auth.cancel").isEmpty)
        #expect(try await list(model).contains("Checking your sign-in"))
        #expect(try await list(model, embedded: false).contains("Checking your sign-in"))
        try await finish(server, "succeeded")
        try await Task.sleep(for: .milliseconds(300))
        #expect(try await !list(model).contains("Checking your sign-in"))
        #expect(try await sent(server, "server.refreshProviders").contains { $0.payload?.instanceId == driver })
      }
    }

    @Test(.enabled(if: fixture)) func aFailureAfterLeavingIsShownInTheList() async throws {
      try await withServer { server in
        let model = AgentSetupModel(server: server)
        try await answerAndLeave(model, try Self.row("antigravity"), code: "hold", wait: "verifying")
        try await finish(server, "failed")
        try await Task.sleep(for: .milliseconds(300))
        #expect(try await list(model).contains("could not finish Google sign-in"))
      }
    }

    @Test(.enabled(if: fixture)) func aRefusedAnswerAfterLeavingIsShownAndEnds() async throws {
      try await withServer { server in
        let model = AgentSetupModel(server: server)
        try await answerAndLeave(model, try Self.row("antigravity"), code: "late no", wait: "")
        try await Task.sleep(for: .milliseconds(600))
        #expect(try await list(model).contains("Paste the code from the Antigravity page"))
        #expect(try await sent(server, "provider.auth.cancel").count == 1)
      }
    }

    @Test(.enabled(if: fixture)) func onlyCancelStopsACheck() async throws {
      try await withServer { server in
        let model = AgentSetupModel(server: server)
        let row = try Self.row("antigravity")
        try await answerAndLeave(model, row, code: "hold", wait: "verifying")
        model.select(row)
        try await wait("The check is gone.") { model.auth?.phase == "verifying" }
        #expect(try await page(model).contains("Cancel"))
        model.cancelSignIn()
        try await wait("Cancel did not stop it.") { model.auth?.phase == "cancelled" && !model.busy }
        #expect(try await page(model).contains { $0.contains("Check Again") })
      }
    }

    @Test(.enabled(if: fixture)) func leavingBeforeTheAnswerStillCancels() async throws {
      try await withServer { server in
        let model = AgentSetupModel(server: server)
        let row = try Self.row("antigravity")
        model.select(row, signIn: true)
        try await wait("It did not start.") { model.auth?.phase == "waiting" && !model.busy }
        model.clear()
        try await Task.sleep(for: .milliseconds(300))
        #expect(try await sent(server, "provider.auth.cancel").count == 1)
      }
    }

    @Test func aLaterSignInRemovesTheOldReason() throws {
      let model = AgentSetupModel(server: nil)
      model.agents = [try Self.row("codex")]
      model.checks["codex"] = .failed("Sign-in failed. Start again.")
      model.agents = [try Self.row("codex")]
      #expect(model.checks["codex"] != nil)
      model.agents = [try Self.row("codex", auth: "authenticated")]
      #expect(model.checks["codex"] == nil)
      model.checks["codex"] = .failed("Sign-in failed. Start again.")
      model.agents = [try Self.row("codex", auth: "authenticated")]
      #expect(model.checks["codex"] != nil, "A failed switch of the account keeps its reason.")
    }

    @Test(.enabled(if: fixture)) func aLostConnectionIsNotARefusedAnswer() async throws {
      try await withServer { server in
        let model = AgentSetupModel(server: server)
        try await answerAndLeave(model, try Self.row("antigravity"), code: "drop", wait: "")
        for _ in 0..<40 {
          try await Task.sleep(for: .milliseconds(50))
          if case .failed(let reason) = model.checks["antigravity"] { Issue.record("It failed: \(reason)"); break }
        }
        var cancelled: Int?
        for _ in 0..<100 where cancelled == nil {
          cancelled = try? await sent(server, "provider.auth.cancel").count
          try await Task.sleep(for: .milliseconds(50))
        }
        #expect(cancelled == 0)
      }
    }

    @Test(.enabled(if: fixture)) func lookingAtACheckDoesNotForgetTheAnswer() async throws {
      try await withServer { server in
        let model = AgentSetupModel(server: server)
        let row = try Self.row("codex")
        try await answerAndLeave(model, row, code: "slow", wait: "waiting")
        for _ in 0..<2 {
          model.select(row)
          try await wait("The sign-in is gone.") { model.auth?.phase == "waiting" }
          #expect(model.answered)
          model.clear()
        }
        try await Task.sleep(for: .milliseconds(300))
        #expect(try await sent(server, "provider.auth.cancel").isEmpty)
        #expect(model.checks["codex"] == .running)
      }
    }

    @Test func onlyALoginThatEndsInTheBrowserGoesOnWithoutThePage() throws {
      for (kind, goesOn) in [("antigravity", false), ("antigravity-browser", true), ("cursor", true), ("claude", false), ("codex", true),
        ("device", true), ("consent", false), ("key", false), ("storage", false), ("terminal", false)] {
        #expect(try Self.waiting(kind).finishesInBrowser(here: true) == goesOn, "\(kind)")
        // On another computer the last page does not load, so its address has to come back to Fox.
        #expect(try Self.waiting(kind).finishesInBrowser(here: false) == (goesOn && kind != "antigravity-browser"), "\(kind), another computer")
      }
    }

    private func browserLogin(_ model: AgentSetupModel, _ row: SetupRow) async throws {
      model.openURL = { _ in true }
      model.agents = [row]
      model.loaded = true
      model.select(row)
      try await wait("No sign-in methods.") { model.auth != nil }
      model.start(row, method: "chatgpt")
      try await wait("It did not start.") { model.auth?.phase == "waiting" && !model.busy }
      model.clear()
    }

    @Test(.enabled(if: fixture), arguments: [false, true])
    func browserCompletionKeepsTheSelectedAgentUntilContinue(_ setUpAll: Bool) async throws {
      try await withServer { server in
        let model = AgentSetupModel(server: server)
        let codex = try Self.row("codex", name: "Codex")
        let later = try Self.row("claudeAgent", name: "Claude Code")
        model.agents = [codex, later]
        model.loaded = true
        model.openURL = { _ in true }
        if setUpAll { model.onboardingQueue = [later] }
        model.select(codex)
        try await wait("No sign-in methods.") { model.auth != nil }
        model.start(codex, method: "chatgpt")
        try await wait("It did not start.") { model.auth?.phase == "waiting" && !model.busy }
        try await finish(server, "succeeded")
        try await wait("It did not complete.") { model.auth?.phase == "succeeded" }
        model.agents = [try Self.row("codex", auth: "authenticated", name: "Codex"), later]
        #expect(model.focused?.id == codex.id)
        #expect(model.onboardingQueue.map(\.id) == (setUpAll ? [later.id] : []))
        let shown = try await page(model, embedded: true)
        #expect(shown.contains { $0.contains("Signed in") }, "\(shown)")
        #expect(shown.contains("Next agent") == setUpAll, "\(shown)")
      }
    }

    @Test(.enabled(if: fixture)) func aBrowserLoginGoesOnWithoutThePage() async throws {
      try await withServer { server in
        let model = AgentSetupModel(server: server)
        let row = try Self.row("codex")
        try await browserLogin(model, row)
        try await Task.sleep(for: .milliseconds(200))
        #expect(model.checks["codex"] == .browser)
        for embedded in [true, false] {
          let words = try await list(model, embedded: embedded)
          #expect(words.contains("Waiting for the brows") && words.contains("Cancel"), "\(embedded): \(words)")
        }
        #expect(try await sent(server, "provider.auth.cancel").isEmpty)
        try await finish(server, "succeeded")
        try await wait("It still waits.") { model.checks["codex"] == nil }
        #expect(try await sent(server, "server.refreshProviders").contains { $0.payload?.instanceId == "codex" })
      }
    }

    @Test(.enabled(if: fixture)) func aBrowserLoginCanBeCancelledInTheListOrOpenedAgain() async throws {
      try await withServer { server in
        let model = AgentSetupModel(server: server)
        let row = try Self.row("codex")
        try await browserLogin(model, row)
        model.select(row)
        try await wait("The sign-in is gone.") { model.auth?.phase == "waiting" }
        #expect(model.checks["codex"] == nil)
        model.clear()
        #expect(model.checks["codex"] == .browser)
        model.cancelWaiting(row)
        try await wait("Cancel did not stop it.") { model.checks["codex"] == nil }
        try await Task.sleep(for: .milliseconds(300))
        #expect(try await sent(server, "provider.auth.cancel").count == 1)
      }
    }

    private func tell(_ server: RemoteServer, _ what: String, _ input: [String: String] = [:]) async throws {
      let _: [String: String] = try await server.read("fixture." + what, input)
    }

    @Test(.enabled(if: fixture)) func aFailedCancelKeepsTheSignInAndItsCancel() async throws {
      try await withServer { server in
        let model = AgentSetupModel(server: server)
        let row = try Self.row("codex")
        try await browserLogin(model, row)
        try await tell(server, "failCancel")
        model.cancelWaiting(row)
        try await wait("The failure is not shown.") { model.problems["codex"] != nil }
        #expect(model.checks["codex"] == .browser && model.canCancel(row))
        let words = try await list(model)
        #expect(words.contains("cancel the sign-in") && words.contains("for the brows"), "\(words)")
        model.cancelWaiting(row)
        try await wait("Cancel did not stop it.") { model.checks["codex"] == nil && model.problems["codex"] == nil }
      }
    }

    @Test(.enabled(if: fixture)) func aSignInOfAnEarlierStartIsShownAndCanBeCancelled() async throws {
      try await withServer { server in
        try await tell(server, "elsewhere", ["instanceId": "codex"])
        let model = AgentSetupModel(server: server)
        let row = try Self.row("codex")
        model.agents = [row]
        model.loaded = true
        model.attend(row)
        try await wait("The list does not know it.") { model.checks["codex"] == .elsewhere }
        let words = try await list(model)
        #expect(words.contains("sign-in is running") && words.contains("Cancel"), "\(words)")
        model.select(row)
        try await wait("The page does not know it.") { model.auth?.running == true }
        #expect(try await page(model).contains("Cancel"))
        model.clear()
        #expect(model.checks["codex"] == .elsewhere, "To look at it changes nothing.")
        model.cancelWaiting(row)
        try await wait("Cancel did not stop it.") { model.checks["codex"] == nil }
        #expect(try await sent(server, "provider.auth.cancel").count == 1)
      }
    }

    @Test(.enabled(if: fixture)) func anAnswerThatGotLostLeavesTheQuestionAndCancel() async throws {
      try await withServer { server in
        let model = AgentSetupModel(server: server)
        let row = try Self.row("antigravity")
        try await answerAndLeave(model, row, code: "lost", wait: "")
        #expect(model.checks["antigravity"] == .running)
        try await wait("The list does not ask.") { model.checks["antigravity"] == .asks }
        #expect(model.canCancel(row))
        let words = try await list(model)
        #expect(words.contains("Your answer is needed") && words.contains("Cancel"), "\(words)")
      }
    }

    @Test(.enabled(if: fixture)) func leavingAfterAnAnswerThatWasNotSentCancels() async throws {
      try await withServer { server in
        let model = AgentSetupModel(server: server)
        let row = try Self.row("antigravity")
        model.select(row, signIn: true)
        try await wait("It did not start.") { model.auth?.phase == "waiting" && !model.busy }
        model.reply(.credentials(["code": "lost"]))
        try await wait("The failure is not shown.") { model.signInProblem != nil && !model.busy }
        var ready = false
        for _ in 0..<100 where !ready {
          ready = (try? await sent(server, "provider.auth.start")) != nil
          try await Task.sleep(for: .milliseconds(50))
        }
        model.clear()
        #expect(model.checks["antigravity"] != .running)
        try await wait("It still runs.") { model.checks["antigravity"] == nil }
        try await Task.sleep(for: .milliseconds(300))
        #expect(try await sent(server, "provider.auth.cancel").count == 1)
      }
    }

    @Test(.enabled(if: fixture)) func aGitHubCodeGoesOnWithoutThePage() async throws {
      try await withServer { server in
        let model = AgentSetupModel(server: server)
        model.github = try JSONDecoder().decode(GitHubSetup.self, from: Data(
          #"{"kind":"github","status":"available","appSignIn":true,"auth":{"status":"unauthenticated"}}"#.utf8))
        let row = SetupRow(github: model.github)
        model.select(row)
        model.startGitHub()
        try await wait("No code.") { model.device != nil }
        model.clear()
        #expect(model.checks[row.id] == .browser && model.device == nil)
        #expect(try await sent(server, "sourceControl.signInCancel").isEmpty)
        model.select(row)
        #expect(model.device?.userCode == "ABCD-EFGH" && model.checks[row.id] == nil)
        model.clear()
        try await tell(server, "failCancel")
        model.cancelWaiting(row)
        try await wait("The failure is not shown.") { model.problems[row.id] != nil }
        #expect(model.checks[row.id] == .browser && model.canCancel(row))
        model.cancelWaiting(row)
        try await wait("Cancel did not stop it.") { model.checks[row.id] == nil && model.problems[row.id] == nil }
        #expect(!model.canCancel(row))
      }
    }

    @Test(.enabled(if: fixture)) func aGitHubCodeLeftOnTheFirstStartCanBeCancelledInSettings() async throws {
      try await withServer { server in
        let fixture = try SettingsPagesFixture(), app = Application(server: FixtureServer(), live: false)
        fixture.workspace.owner = app
        let model = app.setup(for: server).model
        model.github = try JSONDecoder().decode(GitHubSetup.self, from: Data(
          #"{"kind":"github","status":"available","appSignIn":true,"auth":{"status":"unauthenticated"}}"#.utf8))
        fixture.settings.select(.sourceControl)
        let rows = SettingsRows(fixture.workspace.s)
        #expect(!fixture.settings.sourceSignInLeft(rows, server, writable: true))
        model.select(SetupRow(github: model.github))
        model.startGitHub()
        try await wait("No code.") { model.device != nil }
        model.clear()
        #expect(fixture.settings.sourceSignInLeft(rows, server, writable: true))
        let buttons = pageViews(rows).compactMap { $0 as? ActionButton }
        try #require(buttons.first { $0.title == "Cancel" }).run?()
        try await wait("Cancel did not stop it.") { model.checks[AgentSetupModel.github] == nil }
        #expect(try await sent(server, "sourceControl.signInCancel").count == 1)
        #expect(!fixture.settings.sourceSignInLeft(rows, server, writable: true))
      }
    }

    @Test(.enabled(if: fixture)) func anOldAccountCheckDoesNotChangeANewerSignIn() async throws {
      try await withServer { server in
        let model = AgentSetupModel(server: server)
        let row = try Self.row("antigravity", auth: "unknown")
        let _: [String: String] = try await server.read("fixture.slowRefresh", [String: String]())
        model.checkAccount(row)
        try await answerAndLeave(model, row, code: "hold", wait: "verifying")
        for _ in 0..<30 {
          try await Task.sleep(for: .milliseconds(50))
          #expect(model.checks["antigravity"] == .running)
        }
      }
    }

    @Test(.enabled(if: fixture)) func anotherAgentDoesNotWaitForTheAnswerOfTheFirst() async throws {
      try await withServer { server in
        let model = AgentSetupModel(server: server)
        try await answerAndLeave(model, try Self.row("antigravity"), code: "late no", wait: "")
        let start = ContinuousClock.now
        model.select(try Self.row("codex"))
        try await wait("No methods.") { model.auth != nil }
        #expect(ContinuousClock.now - start < .milliseconds(150))
      }
    }

    @Test(.enabled(if: fixture)) func anUncheckedAccountIsCheckedWithoutANewLogin() async throws {
      try await withServer { server in
        let model = AgentSetupModel(server: server)
        let row = try Self.row("antigravity", auth: "unknown")
        model.agents = [row]
        model.loaded = true
        #expect(try await list(model).contains("Check Again"))
        #expect(try await list(model, embedded: false).contains("Check Again"))
        model.checkAccount(row)
        try await Task.sleep(for: .milliseconds(300))
        let requests = try await sent(server, "server.refreshProviders")
        #expect(requests.contains { $0.payload?.instanceId == "antigravity" && $0.payload?.refreshModels == true })
        #expect(try await sent(server, "provider.auth.start").isEmpty)
      }
    }

    private func put(_ server: RemoteServer, _ id: String, _ config: [String: String]) async throws {
      struct Input: Encodable, Sendable { let id: String; let config: [String: String] }
      let _: [String: String] = try await server.read("fixture.config", Input(id: id, config: config))
    }

    @Test(.enabled(if: fixture)) func aManagedCodexHasNoTerminalWay() async throws {
      try await withServer { server in
        try await put(server, "codex", ["setupMode": "managed"])
        let model = AgentSetupModel(server: server)
        model.select(try Self.row("codex"))
        try await wait("No methods.") { model.auth?.methods?.count == 2 }
        try await Task.sleep(for: .milliseconds(200))
        #expect(try await !page(model).contains { $0.contains("terminal") })
        model.start(try Self.row("codex"), method: "chatgpt")
        try await wait("It did not start.") { model.auth?.phase == "waiting" && !model.busy }
        model.waysShown = true
        #expect(try await !page(model).contains { $0.contains("terminal") })
        // The program of the person keeps its own login.
        model.focused = try Self.row("codex", auth: "authenticated")
        model.confirming = .signOut
        #expect(try await !page(model).contains { $0.contains("terminal") })
      }
    }

    @Test(.enabled(if: fixture)) func aProgramPathIsCheckedBeforeTheSignInStops() async throws {
      for (path, command) in [("/opt/my tools/codex", "'/opt/my tools/codex' login"), ("/opt/a\nb", nil)] as [(String, String?)] {
        try await withServer { server in
          try await put(server, "codex", ["binaryPath": path])
          let model = AgentSetupModel(server: server)
          model.openURL = { _ in true }
          let codex = try Self.row("codex")
          model.select(codex)
          try await wait("No methods.") { model.auth?.methods?.count == 2 }
          model.start(codex, method: "chatgpt")
          try await wait("It did not start.") { model.auth?.phase == "waiting" && !model.busy }
          model.useTerminal(codex)
          try await wait("No answer.") { !model.busy }
          #expect(model.review?.text == command)
          #expect(model.auth?.phase == (command == nil ? "waiting" : "cancelled"))
          #expect(model.failure == (command == nil ? "Fox cannot use the saved path of this program in a terminal. Change Command in its settings." : nil))
        }
      }
    }

    @Test(.enabled(if: fixture), arguments: [false, true])
    func switchingWaitsForSignOutAndKeepsTheAccountOnFailure(_ denied: Bool) async throws {
      try await withServer { server in
        if denied { let _: [String: String] = try await server.read("fixture.failLogout", [String: String]()) }
        let model = AgentSetupModel(server: server)
        let row = try Self.row("antigravity", auth: "authenticated")
        model.openURL = { _ in true }
        model.select(row)
        try await wait("No methods.") { model.auth != nil }
        model.confirming = .switchAccount
        #expect(try await calls(server, "provider.auth.logout").isEmpty)
        model.signOut(switchAccount: true)
        try await wait("Switching did not finish.") { !model.busy }
        let used = try await calls(server, "provider.auth.logout", "provider.auth.start")
        #expect(used.map(\.tag) == (denied ? ["provider.auth.logout"] : ["provider.auth.logout", "provider.auth.start"]))
        #expect(model.signedIn(row) == denied)
        #expect(model.failure == (denied ? "The agent refused sign-out." : nil))
      }
    }

    @Test(.enabled(if: fixture)) func aSignOutThatIsNotConfirmedSaysSo() async throws {
      try await withServer { server in
        let model = AgentSetupModel(server: server)
        model.select(try Self.row("codex", auth: "authenticated"))
        try await wait("No methods.") { model.auth != nil }
        model.signOut()
        try await wait("It did not finish.") { !model.busy }
        #expect(try await page(model).joined(separator: " ").contains("Disconnect the app in ChatGPT Settings"))
      }
    }

    @Test(.enabled(if: fixture)) func tryAgainReadsTheSavedKeyAgain() async throws {
      try await withServer { server in
        let _: [String: String] = try await server.read("fixture.failSettings", [String: String]())
        let model = AgentSetupModel(server: server)
        let kiro = try Self.row("kiro", auth: "authenticated", canAuthenticate: false)
        model.select(kiro)
        try await wait("The failure is not shown.") { model.failure != nil }
        model.refresh(kiro)
        try await wait("The saved key stays unknown.") { model.keySaved && !model.busy }
        #expect(model.failure == nil)
      }
    }

    /// Takes longer than the usual limit of a request.
    @Test(.enabled(if: fixture && ProcessInfo.processInfo.environment["FOX_SLOW_TESTS"] != nil))
    func aSlowSignOutIsNotAFailure() async throws {
      try await withServer { server in try await server.signOutAgent("slow") }
    }

    @Test func aChangeOfAKeyWarnsAboutRunningChats() async throws {
      let model = AgentSetupModel(server: nil)
      model.focused = try Self.row("kiro", auth: "authenticated", canAuthenticate: false, name: "Kiro")
      model.auth = .idle
      model.keySaved = true
      model.confirming = .removeKey
      #expect(try await page(model).joined(separator: " ").contains("This stops its running chats"))
      model.confirming = nil
      model.showingKey = true
      #expect(try await page(model).joined(separator: " ").contains("Saving stops its running chats"))
      let saved = SavedVendor(instanceId: "x", vendor: "deepseek", plan: nil, models: ["b"])
      #expect(try await read(OnboardingAgentCatalogSheet(catalog: .deepseek, server: nil, saved: saved) {}).joined(separator: " ").contains("Saving stops its running chats"))
      #expect(try await !read(OnboardingAgentCatalogSheet(catalog: .deepseek, server: nil) {}).joined(separator: " ").contains("running chats"))
    }

    @Test(arguments: [("claudeAgent", "Claude Code"), ("codex", "Codex"), ("githubCopilot", "Copilot")])
    func signOutNamesTheAgentAndTheTerminalProgram(_ driver: String, _ name: String) async throws {
      let model = AgentSetupModel(server: nil)
      model.computer = "Studio Mac"
      model.focused = try Self.row(driver, auth: "authenticated", name: "Work", canLogout: true)
      model.auth = .idle
      model.confirming = .signOut
      let text = try await page(model).joined(separator: " ")
      #expect(text.contains("Sign out of Work?"), "\(text)")
      #expect(text.contains("This may also sign you out of \(name) in the command line"), "\(text)")
    }

    @Test func lostModelsAreNotReplacedWithoutThePerson() throws {
      let checked = try JSONDecoder().decode(OnboardingVendor.self, from: Data(
        #"{"status":"ok","models":[{"slug":"a","name":"A"},{"slug":"b","name":"B"}]}"#.utf8))
      let saved = SavedVendor(instanceId: "x", vendor: "openrouter", plan: nil, models: ["old"])
      #expect(VendorChoice(checked, saved: saved) == VendorChoice(plan: nil, models: []))
    }

    @Test func savedModelsComeFirstAndAPlanChangeIsAPersonsChoice() throws {
      func answer(_ json: String) throws -> OnboardingVendor { try JSONDecoder().decode(OnboardingVendor.self, from: Data(json.utf8)) }
      let plain = try answer(#"{"status":"ok","models":[{"slug":"a","name":"A"},{"slug":"b","name":"B"}]}"#)
      #expect(VendorChoice(plain, saved: nil) == VendorChoice(plan: nil, models: ["a", "b"]))
      #expect(VendorChoice(plain, saved: .init(instanceId: "x", vendor: "deepseek", plan: nil, models: ["b", "gone"])) == VendorChoice(plan: nil, models: ["b"]))
      #expect(VendorChoice.offered(plain, plan: nil, first: ["b"]).map(\.slug) == ["b", "a"])
      let many = (1...5).map { #"{"slug":"m\#($0)","name":"M"}"# }.joined(separator: ",")
      #expect(VendorChoice(try answer(#"{"status":"ok","models":[\#(many)]}"#), saved: nil).models.isEmpty)
      let go5 = try answer(#"{"status":"ok","models":[],"plan":"go","plans":[{"plan":"go","models":[\#(many),{"slug":"deepseek-v4.1-flash","name":"F"}]}]}"#)
      #expect(VendorChoice(go5, saved: nil).models == ["deepseek-v4.1-flash"])
      let plans = try answer(#"{"status":"ok","models":[],"plan":"payg","plans":[{"plan":"payg","models":[{"slug":"a","name":"A"}]}]}"#)
      let go = SavedVendor(instanceId: "x", vendor: "opencode", plan: "go", models: ["a"])
      #expect(VendorChoice(plans, saved: go) == VendorChoice(plan: nil, models: []))
      #expect(VendorChoice.offered(plans, plan: nil, first: []).isEmpty)
    }

    @Test func otherWaysAreOfferedOnlyWhereTheyExist() async throws {
      func shown(_ driver: String, _ state: AgentSignIn, local: Bool = true, open: Bool = false) async throws -> [String] {
        let model = AgentSetupModel(server: nil, local: local)
        model.openURL = { _ in true }
        model.focused = try Self.row(driver)
        model.take(state)
        model.waysShown = open
        model.managed = false
        return try await page(model)
      }
      let codex = try Self.state("waiting", url: "https://auth.openai.com/oauth/authorize", methods: Self.codexWays)
      #expect(try await shown("codex", codex).contains { $0.contains("Other ways to sign in") })
      let open = try await shown("codex", codex, open: true)
      #expect(open.contains { $0.hasSuffix(" key") } && open.contains { $0.contains("Use a terminal") }, "\(open)")
      #expect(!open.contains { $0.contains("ChatGPT account") })
      // Fox cannot open a terminal on another computer.
      #expect(try await !shown("codex", codex, local: false, open: true).contains { $0.contains("terminal") })
      #expect(try await !shown("antigravity", Self.waiting("antigravity")).contains { $0.contains("Other ways") })
      #expect(try await shown("codex", Self.state("idle", methods: Self.codexWays)).contains { $0.contains("Use a terminal") })
    }

    @Test func theTerminalCommandUsesTheSavedProgram() {
      #expect(SetupCommand.login("claudeAgent", program: nil)?.text == "claude auth login")
      #expect(SetupCommand.login("codex", program: "")?.text == "codex login")
      #expect(SetupCommand.login("claudeAgent", program: "/opt/tools/claude")?.text == "/opt/tools/claude auth login")
      for bad in ["/opt/a\nb", "a\tb"] { #expect(SetupCommand.login("codex", program: bad) == nil, "\(bad)") }
      #expect(SetupCommand.login("codex", program: "~/my tools/codex")?.text == "~/'my tools/codex' login")
      #expect(SetupCommand.login("codex", program: "it's; rm x")?.text == #"'it'"'"'s; rm x' login"#)
      #expect(SetupCommand.login("codex", program: "$(id)")?.text == "'$(id)' login")
      #expect(SetupCommand.login("cursor", program: nil) == nil)
    }

    @Test func signOutIsOfferedOnlyWhereItWorks() async throws {
      for (driver, auth, can, allowed, offered) in [
        ("codex", "authenticated", true, nil, true), ("codex", "unauthenticated", true, nil, false),
        ("cursor", "authenticated", true, false, false), ("claudeAgent", "authenticated", false, nil, false),
        ("githubCopilot", "authenticated", true, true, true), ("githubCopilot", "authenticated", true, false, false),
      ] as [(String, String, Bool, Bool?, Bool)] {
        let model = AgentSetupModel(server: nil)
        model.focused = try Self.row(driver, auth: auth, canAuthenticate: can, canLogout: allowed)
        model.auth = .idle
        let text = try await page(model)
        #expect(text.contains(where: { $0.hasSuffix("Sign out") }) == offered, "\(driver) \(auth): \(text)")
        #expect(text.contains { $0.contains("GitHub manages this sign-in") } == (driver == "githubCopilot" && allowed == false), "\(text)")
      }
    }

    @Test func theStepsSayWhereThePersonIs() throws {
      func steps(_ driver: String, _ auth: AgentSignIn, opened: Bool = false, found: Bool = true, signedIn: Bool = false, can: Bool = true) throws -> AgentSteps? {
        var row = try Self.row(driver, auth: signedIn ? "authenticated" : "unauthenticated", canAuthenticate: can)
        row.found = found
        return AgentSteps(row, auth, opened: opened)
      }
      #expect(try steps("codex", .idle, found: false) == AgentSteps(installs: true, total: 2, current: 1))
      #expect(try steps("codex", .idle) == AgentSteps(installs: true, total: 2, current: 2))
      #expect(try steps("antigravity", Self.waiting("antigravity")) == AgentSteps(installs: true, total: 3, current: 2))
      #expect(try steps("antigravity", Self.waiting("antigravity"), opened: true) == AgentSteps(installs: true, total: 3, current: 3))
      #expect(try steps("codex", Self.waiting("device"), opened: true) == AgentSteps(installs: true, total: 3, current: 3))
      #expect(try steps("codex", Self.waiting("codex"), opened: true) == AgentSteps(installs: true, total: 2, current: 2))
      // Grok Build comes with Fox.
      #expect(try steps("cursor", Self.waiting("cursor")) == nil)
      #expect(try steps("codex", .idle, signedIn: true) == nil)
      #expect(try steps("kiro", .idle, can: false) == nil)
    }

    @Test func theStepsAreDrawn() async throws {
      let model = AgentSetupModel(server: nil)
      model.openURL = { _ in true }
      model.focused = try Self.row("antigravity")
      model.wantsPage = true
      model.take(try Self.waiting("antigravity"))
      let shown = try await page(model)
      #expect(shown.contains { $0.contains("Step 3 of 3") }, "\(shown)")
      #expect(shown.contains { $0.contains("Installed") } && shown.contains { $0.contains("Paste it here") }, "\(shown)")
    }

    @Test func antigravityLeadsToItsOtherWays() async throws {
      let model = AgentSetupModel(server: nil)
      model.focused = try Self.row("antigravity")
      model.take(try Self.waiting("antigravity"))
      #expect(try await !page(model).contains { $0.contains("Other ways") })
      var opened: String?
      model.openSettings = { opened = $0.id }
      model.waysShown = true
      #expect(try await page(model).contains { $0.contains("Vertex") })
      model.showSettings(try Self.row("antigravity"))
      #expect(opened == "antigravity")
    }

    @Test func questionsNameTheAgentAndTheComputer() async throws {
      let model = AgentSetupModel(server: nil)
      model.computer = "Studio Mac"
      model.focused = try Self.row("githubCopilot", name: "Copilot")
      model.take(try Self.waiting("storage"))
      let question = try await page(model).joined(separator: " ")
      #expect(question.contains("Copilot found no system keychain on Studio Mac"), "\(question)")
      model.take(.idle)
      model.confirming = .signOut
      #expect(try await page(model).joined(separator: " ").contains("Sign out of Copilot?"))
    }

    @Test func modelsSayWhatTheyCost() throws {
      func detail(_ json: String, plan: String? = nil) throws -> String {
        VendorChoice.detail(try JSONDecoder().decode(OnboardingVendor.Model.self, from: Data(json.utf8)), plan: plan)
      }
      NativeStrings.choice = "en"
      defer { NativeStrings.choice = nil }
      let model = #"{"slug":"a","name":"A","contextWindowTokens":128000,"inputPrice":0.5,"outputPrice":3}"#
      #expect(try detail(model) == "128K context · $0.50 in, $3.00 out per million tokens")
      #expect(try detail(model, plan: "go") == "128K context · Included in Go")
      #expect(try detail(#"{"slug":"a","name":"A","contextWindowTokens":1048576,"inputPrice":0.0375,"outputPrice":0}"#) == "1M context · $0.0375 in, $0.00 out per million tokens")
      #expect(try detail(#"{"slug":"a","name":"A","inputPrice":0,"outputPrice":0}"#) == "Free")
      #expect(try detail(#"{"slug":"a","name":"A"}"#) == "")
    }

    @Test func aVendorShowsItsKeyPage() async throws {
      let model = AgentSetupModel(server: nil)
      model.select(try Self.row("claudeAgent", auth: "authenticated", canAuthenticate: false, name: "DeepSeek", vendor: "deepseek"))
      let shown = try await page(model)
      #expect(shown.contains { $0.contains("Change key and models") }, "\(shown)")
      #expect(!shown.contains { $0.contains("Settings under") || $0.contains("terminal") })
    }

    @Test func serverReasonsAreReadInTheLanguageOfThePerson() {
      defer { NativeStrings.choice = nil }
      NativeStrings.choice = "en"
      #expect(AgentSignInReasons.text("Antigravity exited unexpectedly (1). Start sign-in again.") == "Antigravity exited unexpectedly (1). Start sign-in again.")
      NativeStrings.choice = "de"
      #expect(AgentSignInReasons.text("Antigravity exited unexpectedly (1). Start sign-in again.") == "Der Agent wurde vor dem Ende der Anmeldung beendet. Starte sie erneut.")
      #expect(AgentSignInReasons.text("Could not sign out of Claude Code. Exit 2") == "Die Abmeldung hat nicht geklappt. Versuche es erneut. Exit 2")
      #expect(AgentSignInReasons.text("A new sentence.") == "A new sentence.")
      for (_, sentences) in AgentSignInReasons.groups {
        for sentence in sentences { #expect(AgentSignInReasons.text(sentence) != sentence, "\(sentence)") }
      }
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
        ("ways", "codex", try Self.state("waiting", url: "https://auth.openai.com/oauth/authorize", methods: Self.codexWays), true),
        ("storage", "codex", try Self.waiting("storage"), true),
        ("links", "antigravity", try Self.waiting("antigravity"), true),
        ("signedin", "codex", try Self.state("idle", methods: Self.codexWays), true),
        ("all-signedin", "codex", try Self.state("idle", methods: Self.codexWays), true),
        ("signout", "codex", try Self.state("idle", methods: Self.codexWays), true),
        ("savedkey", "kiro", .idle, true),
        ("vendor", "deepseek", .idle, true),
        ("list", "", .idle, true),
      ]
      let selectedStates = env["FOX_SIGNIN_STATES"]?.split(separator: ",").map(String.init)
      NativeStrings.choice = env["FOX_SIGNIN_LANGUAGE"]
      defer { NativeStrings.choice = nil }
      for dark in [false, true] {
        var preferences = Preferences()
        preferences.mode = dark ? .dark : .light
        for (name, driver, state, opens) in states where selectedStates?.contains(name) != false {
          func prepare(_ model: AgentSetupModel) {
            model.openURL = { _ in opens }
            model.openSettings = { _ in }
            model.computer = "Studio Mac"
            model.focused = model.agents.first { $0.id == driver }
            model.wantsPage = true
            if ["signedin", "all-signedin", "signout", "savedkey", "vendor"].contains(name),
              var row = try? Self.row(driver == "deepseek" ? "claudeAgent" : driver, auth: "authenticated", canAuthenticate: driver == "codex",
                name: ["codex": "Codex", "kiro": "Kiro"][driver] ?? "DeepSeek", vendor: driver == "deepseek" ? driver : nil)
            {
              if driver == "codex" { row.accountEmail = "reader@example.test" }
              if name == "all-signedin", let next = try? Self.row("claudeAgent", name: "Claude Code") {
                model.onboardingQueue = [next]
              }
              model.focused = row
              model.agents = [row]
            }
            model.take(state)
            model.waysShown = ["ways", "links"].contains(name)
            model.managed = false
            model.confirming = name == "signout" ? .signOut : nil
            model.keySaved = name == "savedkey"
            if name == "list", let unknown = try? Self.row("cursor", auth: "unknown", name: "Grok Build") {
              model.auth = nil
              model.agents[3] = unknown
              model.checks = ["antigravity": .running, "claudeAgent": .failed("Claude Code could not finish sign-in. Start sign-in again.")]
            }
            if name == "vendor" { model.savedVendor = .init(instanceId: "claudeAgent", vendor: "deepseek", plan: nil, models: ["b"]) }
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
          let view = NSHostingView(rootView: AgentSetupPage(model: model, focusedOnly: name != "list", done: {}))
          let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 680, height: 460), styleMask: .borderless, backing: .buffered, defer: false)
          window.isReleasedWhenClosed = false
          defer { window.close() }
          window.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
          window.contentView = view
          view.layoutSubtreeIfNeeded()
          try await Task.sleep(for: .milliseconds(80))
          try OverlayPictures.save(OverlayPictures.picture(view), to: root.appending(path: "window-\(name)-\(dark ? "dark" : "light").png"))
        }
        if Self.fixture {
          try await withServer { server in
            let app = Application(server: server, live: false)
            defer { app.main.close() }
            preferences.language = env["FOX_SIGNIN_LANGUAGE"]
            app.workspace.apply(preferences)
            app.workspace.connected = true
            app.workspace.permissions = ["providers:manage"]
            let settings = Settings(app.workspace)
            let target = try #require(settings.projectTargets.first)
            let fixture = try JSONDecoder().decode(JSONValue.self, from: Data(
              #"{"providers":[{"instanceId":"codex","displayName":"Codex","driver":"codex","status":"ready","installed":true,"enabled":true,"auth":{"status":"authenticated","email":"reader@example.test","canLogout":true},"setup":{"canAuthenticate":true},"models":[{"slug":"test-model","name":"Test model"}]}]}"#.utf8))
            app.workspace.providers = (fixture["providers"]?.elements ?? []).compactMap { $0.decode(Provider.self) }
            settings.hostState.answers[HostQuery("server.getConfig").key(target.id)] = fixture
            settings.hostState.loaded.insert(target.id)
            let size = settings.idealSize
            let window = NSWindow(contentRect: NSRect(origin: .zero, size: size), styleMask: [.borderless], backing: .buffered, defer: false)
            window.isReleasedWhenClosed = false
            defer { window.close() }
            window.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
            window.contentView = settings
            settings.select(.agents)
            settings.layoutSubtreeIfNeeded()
            try OverlayPictures.save(OverlayPictures.picture(settings),
              to: root.appending(path: "settings-accounts-\(dark ? "dark" : "light").png"))
          }
        }
        let vendor = try JSONDecoder().decode(OnboardingVendor.self, from: Data(
          #"{"status":"ok","models":[],"plan":"go","plans":[{"plan":"go","models":[{"slug":"a","name":"Model A","contextWindowTokens":128000},{"slug":"b","name":"Model B","contextWindowTokens":1048576}]},{"plan":"payg","models":[]}]}"#.utf8))
        let saved = SavedVendor(instanceId: "x", vendor: "opencode", plan: "go", models: ["b"])
        for (name, checked) in [("key", nil), ("models", vendor)] as [(String, OnboardingVendor?)] {
          let view = NSHostingView(rootView: OnboardingAgentCatalogSheet(catalog: .opencode, server: nil, saved: saved, checked: checked) {}
            .background(Color(nsColor: .windowBackgroundColor)))
          let window = NSWindow(contentRect: NSRect(origin: .zero, size: view.fittingSize), styleMask: .borderless, backing: .buffered, defer: false)
          window.isReleasedWhenClosed = false
          defer { window.close() }
          window.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
          window.contentView = view
          view.layoutSubtreeIfNeeded()
          try await Task.sleep(for: .milliseconds(80))
          try OverlayPictures.save(OverlayPictures.picture(view), to: root.appending(path: "sheet-\(name)-\(dark ? "dark" : "light").png"))
        }
      }
    }

    @Test func theTextsExistInEveryLanguage() throws {
      for language in NativeStrings.languages where language != "en" {
        for text in AgentSignInWords.all + AgentSignInReasons.direct + AgentSignInReasons.groups.map(\.key) {
          #expect(NativeStrings.text(text, language: language) != text, "\(language): \(text)")
        }
      }
    }
  }
#endif
