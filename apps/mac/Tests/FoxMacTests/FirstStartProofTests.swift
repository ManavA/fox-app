#if !FOX_STORE
  import AppKit
  import SwiftUI
  import Testing

  @testable import FoxKit
  @testable import FoxMac

  /// What VoiceOver finds in a drawn view. The nodes answer only to these names.
  @MainActor struct Spoken {
    let node: NSObject
    private func read(_ name: String) -> Any? { node.responds(to: NSSelectorFromString(name)) ? node.value(forKey: name) : nil }
    var label: String { read("accessibilityLabel") as? String ?? "" }
    var words: [String] { [label, read("accessibilityValue") as? String].compactMap { $0 } }
    var isButton: Bool { read("accessibilityRole") as? String == NSAccessibility.Role.button.rawValue }
    var children: [Spoken] { (read("accessibilityChildren") as? [NSObject] ?? []).map(Spoken.init) }
    var all: [Spoken] { [self] + children.flatMap(\.all) }
    func press() { _ = node.perform(NSSelectorFromString("accessibilityPerformPress")) }

    /// Without a reader, a drawn view keeps its tree empty.
    static func listen() {
      _ = NSApplication.shared.perform(NSSelectorFromString("accessibilitySetValue:forAttribute:"), with: true, with: "AXEnhancedUserInterface")
    }
  }

  @MainActor @Suite(.serialized) struct FirstStartProofTests {
    private func shown(_ text: String, on page: NSView) -> Bool {
      allViews(page).contains { ($0 as? NSTextField)?.stringValue.contains(text) == true && !$0.isHiddenOrHasHiddenAncestor }
    }

    private func wait(_ what: Comment, _ done: () -> Bool) async throws {
      for _ in 0..<200 where !done() { try await Task.sleep(for: .milliseconds(20)) }
      try #require(done(), what)
    }

    private func button(_ title: String, on page: NSView) -> SoftButton? {
      allViews(page).compactMap { $0 as? SoftButton }.first { $0.title == title && !$0.isHiddenOrHasHiddenAncestor }
    }

    private func window(_ view: NSView, width: CGFloat = 900, height: CGFloat = 640) -> NSWindow {
      let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: width, height: height), styleMask: [.titled, .fullSizeContentView],
        backing: .buffered, defer: false)
      window.isReleasedWhenClosed = false
      window.contentView = view
      view.frame.size = NSSize(width: width, height: height)
      view.layoutSubtreeIfNeeded()
      return window
    }

    // MARK: Frame, keys and look

    @Test(arguments: [false, true]) func thePageTurnKeepsStillWithReducedMotion(_ less: Bool) throws {
      let before = (Motion.drawsUnseenWindows, Motion.starting, Motion.reduceMotion, Motion.style)
      (Motion.drawsUnseenWindows, Motion.starting, Motion.style) = (true, false, .snappy)
      Motion.reduceMotion = { less }
      defer { (Motion.drawsUnseenWindows, Motion.starting, Motion.reduceMotion, Motion.style) = before }
      let (page, _, _) = try setupPage(.look)
      let window = window(page)
      defer { window.close() }
      page.move(to: .agents)
      let layers = allViews(page).compactMap(\.layer).flatMap { [$0] + ($0.sublayers ?? []) }
      let paths = Set(layers.flatMap { layer in (layer.animationKeys() ?? []).compactMap { (layer.animation(forKey: $0) as? CABasicAnimation)?.keyPath } })
      #expect(paths.contains("opacity"))
      #expect(paths.contains("position.x") == !less)
    }

    @Test func theNewHeadingTakesTheFocusOfVoiceOver() throws {
      final class KeyWindow: NSWindow { override var isKeyWindow: Bool { true } }
      let (page, _, _) = try setupPage(.look)
      let window = KeyWindow(contentRect: NSRect(x: 0, y: 0, width: 900, height: 640), styleMask: [.titled], backing: .buffered, defer: false)
      window.isReleasedWhenClosed = false
      defer { window.close() }
      window.contentView = page
      page.move(to: .agents)
      #expect((window.firstResponder as? NSTextField)?.stringValue == "Connect your agents")
      try pressSetup("Back", on: page)
      #expect((window.firstResponder as? NSTextField)?.stringValue == "Make it yours")
    }

    @Test func returnPressesTheMainButton() throws {
      let (page, _, _) = try setupPage(.look)
      let window = window(page)
      defer { window.close() }
      let event = try #require(NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: [], timestamp: 0,
        windowNumber: window.windowNumber, context: nil, characters: "\r", charactersIgnoringModifiers: "\r", isARepeat: false, keyCode: 36))
      #expect(page.performKeyEquivalent(with: event))
      #expect(page.step == .agents)
    }

    @Test func theGhosttyLookIsUsedAndUndoBringsBackTheOneBefore() throws {
      func look(_ color: String) throws -> GhosttyLook {
        try #require(GhosttyLook(config: "background = #\(color)\nforeground = #eeeeee\n"))
      }
      let (page, _, _) = try setupPage(.look)
      let app = try #require(page.app)
      let old = try look("101010"), found = try look("202020")
      #expect(old != found)
      for before in [nil, old] {
        app.workspace.p.importedTerminalLook = before
        page.ghostty = found
        page.render()
        try pressSetup("Use my Ghostty look", on: page)
        page.render()
        #expect(app.workspace.p.importedTerminalLook == found)
        #expect(button("Use my Ghostty look", on: page) == nil)
        try pressSetup("Undo", on: page)
        page.render()
        #expect(app.workspace.p.importedTerminalLook == before)
        #expect(button("Use my Ghostty look", on: page) != nil)
      }
    }

    @Test func aResumedLookPageCannotUndoAnImportFromAnEarlierPage() throws {
      let (page, _, _) = try setupPage(.look)
      let app = try #require(page.app)
      let look = try #require(GhosttyLook(config: "background = #202020\nforeground = #eeeeee\n"))
      app.workspace.p.importedTerminalLook = look
      page.ghostty = look
      page.render()
      #expect(button("Undo", on: page) == nil)
      #expect(app.workspace.p.importedTerminalLook == look)
    }

    @Test func lookChoicesFitInANarrowWindow() throws {
      let (page, _, _) = try setupPage(.look)
      let window = window(page, width: 500, height: 610)
      defer { window.close() }
      let cards = allViews(page).compactMap { $0 as? AppearanceCard }
      let dark = try #require(cards.first { $0.accessibilityLabel() == "Dark" })
      let standard = try #require(cards.first { $0.accessibilityLabel() == "Standard" })
      #expect(!dark.convert(dark.bounds, to: page).intersects(standard.convert(standard.bounds, to: page)))

      try pressSetup("All themes", on: page)
      page.layoutSubtreeIfNeeded()
      let gallery = try #require(allViews(page).compactMap { $0 as? FirstRunThemeGallery }.first)
      let scroll = try #require(gallery.enclosingScrollView)
      let rows = gallery.subviews.compactMap { $0 as? FirstRunChoiceRow }
      #expect(!rows.isEmpty && rows.allSatisfy { $0.frame.maxX <= scroll.contentView.bounds.width + 1 })
    }

    @Test func lightAndDarkKeepTheirOwnTheme() throws {
    let (page, _, _) = try setupPage(.look)
    let app = try #require(page.app)
    func choice(_ title: String) throws -> ActionButton {
      page.layoutSubtreeIfNeeded()
      return try #require(allViews(page).compactMap { $0 as? ActionButton }.first {
        $0.accessibilityLabel() == title && !$0.isHiddenOrHasHiddenAncestor
      })
    }
    try choice("Light").performClick(nil)
    try choice(Look.fox.label).performClick(nil)
    try choice("Dark").performClick(nil)
    try choice(Look.oled.label).performClick(nil)
    try choice("Light").performClick(nil)
    #expect(app.workspace.p.theme(for: .light) == .fox)
    #expect(app.workspace.p.theme(for: .dark) == .oled)
    #expect(try choice(Look.fox.label).accessibilityValue() as? Int == 1)

    }

    @Test func theLastPageNamesTheKeysAndTheUsageData() throws {
      let (page, progress, _) = try setupPage(.done)
      #expect(shown("All set", on: page) && shown("Three keys worth knowing.", on: page))
      for name in ["Search and commands", "New chat", "Show the terminal"] { #expect(shown(name, on: page), "\(name)") }
      #expect(shown("Fox sends no usage data unless you set that up.", on: page))
      #expect(button("Continue", on: page) == nil && !progress.isComplete)
    }

    // MARK: Agents

    private func agent(_ id: String, _ name: String, enabled: Bool = true, installed: Bool = true, auth: String = "unauthenticated",
      version: String? = nil, old: Bool = false
    ) throws -> SetupAgent {
      var value: [String: Any] = ["instanceId": id, "driver": id, "displayName": name, "enabled": enabled, "installed": installed,
        "auth": ["status": auth], "setup": ["canAuthenticate": true, "documentationUrl": "https://docs.example.com/\(id)"]]
      value["installedVersion"] = version
      if old { value["compatibilityAdvisory"] = ["status": "broken"] }
      return try JSONDecoder().decode(SetupAgent.self, from: JSONSerialization.data(withJSONObject: value))
    }

    @Test func aMissingDedicatedAgentOffersInstallInFox() async throws {
      let harness = try JSONDecoder().decode(DeepSeekHarnessSetup.self,
        from: Data(#"{"status":"notInstalled","hasKey":false}"#.utf8))
      let catalog = try #require(OnboardingAgentCatalog(rawValue: "dsh"))
      Spoken.listen()
      var commands = [String]()
      let sheet = NSHostingView(rootView: OnboardingAgentCatalogSheet(catalog: catalog, server: nil,
        checkedHarness: harness, install: { command, _ in commands.append(command.text) }, close: {}))
      let window = window(sheet, width: 540, height: 390)
      defer { window.close() }
      try await Task.sleep(for: .milliseconds(80))
      let install = try #require(Spoken(node: sheet).all.first { $0.isButton && $0.label == "Install" })
      #expect(commands.isEmpty)
      install.press()
      #expect(commands == ["npm install -g @deepseek-ai/dsh"])
    }

    @Test func theDedicatedAgentHasASeparateCatalogChoice() throws {
      let catalog = try #require(OnboardingAgentCatalog(rawValue: "dsh"))
      #expect(catalog.title == "DeepSeek Harness (dsh)")
      #expect(catalog != .deepseek)
    }

    @Test func theAgentPageSaysWhatItIsForAndCountsWhatIsReady() throws {
      let (page, _, _) = try setupPage(.agents)
      #expect(shown("Connect your agents", on: page) && shown("One agent is enough to start a chat.", on: page))
      page.showAgentPreview([try agent("codex", "Codex")])
      #expect(shown("One agent is enough to start a chat.", on: page))
      page.showAgentPreview([try agent("codex", "Codex", auth: "authenticated")])
      #expect(shown("1 agent is ready.", on: page))
      page.showAgentPreview([try agent("codex", "Codex", auth: "authenticated"), try agent("claudeAgent", "Claude Code", auth: "authenticated")])
      #expect(shown("2 agents are ready.", on: page))
    }

    @MainActor private struct Drawn {
      let window: NSWindow
      private var elements: [Spoken] {
        window.contentView?.layoutSubtreeIfNeeded()
        return window.contentView.map { Spoken(node: $0).all } ?? []
      }
      var words: [String] { elements.flatMap(\.words) }
      func has(_ text: String) -> Bool { words.contains { $0.contains(text) } }
      func press(_ label: String) async throws {
        let button = try #require(elements.first { $0.isButton && $0.label == label }, "No button \(label) in \(words)")
        button.press()
        try await Task.sleep(for: .milliseconds(60))
      }
    }

    private func draw(_ model: AgentSetupModel, embedded: Bool = true) async throws -> Drawn {
      Spoken.listen()
      model.loaded = true
      let view = NSHostingView(rootView: AgentSetupPage(model: model, embedded: embedded))
      let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 560, height: 900), styleMask: .borderless, backing: .buffered, defer: false)
      window.isReleasedWhenClosed = false
      window.contentView = view
      view.layoutSubtreeIfNeeded()
      try await Task.sleep(for: .milliseconds(80))
      return Drawn(window: window)
    }

    @Test func eachRowHasItsIconNameStateAndOneNextStep() async throws {
      let model = AgentSetupModel(server: nil)
      model.agents = try [agent("codex", "Codex", auth: "authenticated"), agent("claudeAgent", "Claude Code", enabled: false),
        agent("antigravity", "Antigravity", installed: false), agent("cursor", "Cursor"), agent("kiro", "Kiro", version: "0.1", old: true)]
        .map(SetupRow.init)
      let list = try await draw(model)
      defer { list.window.close() }
      for name in ["Codex", "Claude Code", "Antigravity", "Cursor", "Kiro"] { #expect(list.has(name), "\(name)") }
      #expect(list.has("Signed in"))
      #expect(list.has("Turn on: Claude Code") && !list.has("Sign in: Claude Code"))
      #expect(list.has("Set up: Antigravity") && list.has("Sign in: Cursor") && list.has("Update: Kiro"))
      let icons = try ["codex", "claudeAgent"].map { id in
        try #require(Style(Preferences()).providerIcon(driver: id, name: id).tiffRepresentation)
      }
      #expect(icons[0] != icons[1])
      model.checks["cursor"] = .running
      try await Task.sleep(for: .milliseconds(60))
      #expect(list.has("Checking your sign-in…") && list.has("Details… Cursor") && !list.has("Sign in: Cursor"))
      try await list.press("Update: Kiro")
      #expect(model.focused?.id == "kiro")
    }

    @Test func moreAgentsVendorsAndTheQueueAreOnePressAway() async throws {
      let model = AgentSetupModel(server: nil)
      model.agents = try [agent("codex", "Codex"), agent("claudeAgent", "Claude Code"), agent("pi", "Pi", enabled: false, installed: false)]
        .map(SetupRow.init)
      let list = try await draw(model)
      defer { list.window.close() }
      #expect(!list.has("Pi"))
      try await list.press("Add more agents")
      #expect(list.has("Pi"))
      for item in [OnboardingAgentCatalog.openrouter, .deepseek, .opencode, .registry] { #expect(list.has(item.title), "\(item.title)") }
      #expect(list.has("Go subscription or pay as you go"))
      #expect(list.has("Browse") && list.has("Add"))
      try await list.press("Set up all")
      let order = ["claudeAgent", "codex"]
      #expect(model.focused?.id == order[0] && model.onboardingQueue.map(\.id) == [order[1]])
      #expect(list.has("Up next: Codex (installed)"))
      try await list.press("Next agent")
      #expect(model.focused?.id == order[1] && model.onboardingQueue.isEmpty)
      #expect(!list.has("Next agent"))
    }

    @Test func anInstallMakesItsExitStatusReachTheTerminal() throws {
      let install = try #require(SetupCommand.install("pi"))
      #expect(install.terminalInput == "exec /bin/bash -o pipefail -c '" + install.text + "'")
      let signIn = try #require(SetupCommand.login("opencode"))
      #expect(signIn.terminalInput == signIn.text)
    }

    @Test func installingShowsItsCommandOnRequestAndCanRetry() async throws {
      let model = AgentSetupModel(server: nil)
      model.agents = [SetupRow(try agent("codex", "Codex", installed: false))]
      var opened = [URL](), ran = [String]()
      model.openURL = { opened.append($0); return true }
      model.runCommand = { command, row in ran.append(row.id + ": " + command.text) }
      let page = try await draw(model)
      defer { page.window.close() }
      try await page.press("Set up: Codex")
      try await page.press("Installation Instructions")
      #expect(opened.map(\.absoluteString) == ["https://docs.example.com/codex"])
      let command = try #require(SetupCommand.install("codex")).text
      try await page.press("Show command")
      #expect(page.has(command) && ran.isEmpty)
      try await page.press("Hide command")
      #expect(!page.has(command))
      try await page.press("Install")
      #expect(ran == ["codex: " + command])
      model.failure = "Couldn’t run the command in Fox."
      try await wait("installation error") { page.has("Couldn’t run the command in Fox.") }
      try await page.press("Try again")
      #expect(ran == Array(repeating: "codex: " + command, count: 2))
      #expect(model.failure == nil)
      model.agents = [SetupRow(try agent("codex", "Codex", version: "1.2.3"))]
      try await wait("installed version") { page.has("1.2.3") }
      #expect(!page.has("Show command"))
    }

    @Test func updatingAnOldAgentExplainsTheSeparateCopy() async throws {
      let model = AgentSetupModel(server: nil)
      model.agents = [SetupRow(try agent("codex", "Codex", version: "0.1.0", old: true))]
      let page = try await draw(model)
      defer { page.window.close() }
      try await page.press("Update: Codex")
      #expect(page.has("Version 0.1.0 on this computer is too old."))
      #expect(page.has("Installing a newer copy may leave the older one in place."))
    }

    @Test func aDeviceCodeNamesTheSettingOfChatGPT() async throws {
      let model = AgentSetupModel(server: nil)
      let row = try AgentSignInTests.row("codex")
      model.agents = [row]
      model.focused = row
      model.auth = try AgentSignInTests.waiting("device")
      let page = try await draw(model)
      defer { page.window.close() }
      #expect(page.has(NativeStrings.text(AgentSignInWords.deviceSetting)))
    }

    @Test func aFailedSignInOffersAnotherTryAndASuccessIsSaid() async throws {
      let model = AgentSetupModel(server: nil)
      let row = try AgentSignInTests.row("antigravity")
      model.agents = [row]
      model.focused = row
      model.auth = try AgentSignInTests.state("failed", message: "Sign-in failed. Start again.")
      let page = try await draw(model)
      defer { page.window.close() }
      #expect(page.has("Sign-in failed. Start again.") && page.has("Sign in"))
      let done = try AgentSignInTests.row("antigravity", auth: "authenticated")
      model.agents = [done]
      model.auth = try AgentSignInTests.state("succeeded")
      try await Task.sleep(for: .milliseconds(60))
      #expect(page.has("Signed in") && !page.has("Sign-in failed"))
      model.clear()
      try await Task.sleep(for: .milliseconds(60))
      #expect(page.has("Signed in"))
    }

    // MARK: Computer control

    @MainActor private final class Control {
      var status: Result<Bool, FoxClientError> = .success(false)
      var turn: Result<Bool, FoxClientError> = .success(true)
      var test: Result<String?, FoxClientError> = .success("Fox test")
      var channel = true
      var availability = "ready"
      var turned = [Bool]()
      var ports: FirstRunPage.MacControl {
        .init(hasChannel: { self.channel }, status: {
          .init(enabled: true, computerApproved: try self.status.get(), availability: self.availability, platform: "darwin", controller: nil,
            ownComputerControl: [], superAgentOn: false, superAgentAvailable: false)
        }, turn: { on in
          self.turned.append(on)
          let now = try self.turn.get() && on
          self.status = .success(now)
          return now
        }, test: { try self.test.get() })
      }
    }

    private func permissions(_ control: Control) throws -> (FirstRunPage, StandInPermissionCard) {
      let (page, _, _) = try setupPage(.look)
      let helper = StandInPermissionCard()
      page.permissionHelper = helper
      page.macControl = control.ports
      page.move(to: .permissions)
      return (page, helper)
    }

    private func controlSwitch(_ page: FirstRunPage) throws -> SettingsSwitch {
      try #require(allViews(page).compactMap { $0 as? SettingsSwitch }.first { $0.accessibilityLabel() == "Agents may use this Mac" })
    }

    private func turn(_ page: FirstRunPage) throws {
      let toggle = try controlSwitch(page)
      toggle.performClick(nil)
    }

    @Test func permissionHelpIsAvailableBeforeOpeningSystemSettings() throws {
      let (page, _, _) = try setupPage(.permissions)
      page.showPermissionPreview(system: OperatingSystemVersion(majorVersion: 27, minorVersion: 3, patchVersion: 0))
      #expect(!shown("Press + below the list", on: page))
      try pressSetup("Permission help", on: page)
      #expect(shown("Press + below the list", on: page))
      try pressSetup("Permission help", on: page)
      #expect(!shown("Press + below the list", on: page))
      page.showPermissionPreview(granted: Set(FirstRunPermissionCard.order), control: true)
      page.move(to: .done)
      #expect(shown("Agents can use this Mac in chats with Full access.", on: page))
    }

    @Test func turningComputerControlOnAsksTheServerAndAnErrorStaysOnThePage() async throws {
      let control = Control()
      let (page, _) = try permissions(control)
      try await wait("ready") { (try? controlSwitch(page).isEnabled) == true }
      #expect(shown("Let Fox use your Mac", on: page) && shown("They see the screen and use your apps until you quit Fox.", on: page))
      control.turn = .failure(.rejected("The helper did not start."))
      try turn(page)
      try await wait("the error") { shown("The helper did not start.", on: page) }
      #expect(try controlSwitch(page).state == .off && controlSwitch(page).isEnabled)
      page.checkPermissions()
      try await Task.sleep(for: .milliseconds(80))
      #expect(shown("The helper did not start.", on: page))
      control.turn = .success(true)
      try turn(page)
      try await wait("on") { control.turned == [true, true] && !shown("The helper did not start.", on: page) }
      #expect(try controlSwitch(page).state == .on)
    }

    @Test func aFailedCheckAndAMissingHelperHaveTheirOwnWords() async throws {
      let control = Control()
      control.status = .failure(.rejected("No answer."))
      control.channel = false
      let (page, _) = try permissions(control)
      try await wait("the failed check") { shown("Could not check permissions", on: page) }
      #expect(try !controlSwitch(page).isEnabled)
      #expect(shown("No answer.", on: page))
      #expect(!shown("choose Stop everything", on: page))
      control.status = .success(false)
      control.availability = "no-helper"
      control.channel = true
      page.checkPermissions()
      try await wait("the missing helper") { shown("The computer control helper is missing.", on: page) }
      #expect(!shown("Could not check permissions", on: page))
      #expect(try !controlSwitch(page).isEnabled)
      control.availability = "no-desktop-app"
      page.checkPermissions()
      try await wait("desktop required") { shown("Computer control needs the desktop app.", on: page) }
      #expect(try !controlSwitch(page).isEnabled)
      control.availability = "ready"
      control.channel = false
      page.checkPermissions()
      try await wait("restart for the channel") { shown("Quit Fox, choose Stop everything, then open it again.", on: page) }
      control.channel = true
      page.checkPermissions()
      try await wait("ready") { (try? controlSwitch(page).isEnabled) == true }
      #expect(!shown("choose Stop everything", on: page))
    }

    @Test func anotherComputerHasNoPermissionPage() throws {
      let app = Application(server: FixtureServer(), live: false,
        destination: Destination(base: try #require(URL(string: "http://127.0.0.1:9")), environmentID: "far", local: false))
      let progress = FirstRunProgress(try #require(UserDefaults(suiteName: UUID().uuidString)))
      let page = FirstRunPage(app, progress: progress)
      #expect(!page.steps.contains(.permissions) && !page.steps.contains(.phone) && page.steps.contains(.agents))
    }

    @Test(arguments: [nil, "de"]) func theSelfTestSaysWhatItSawAndCanRunAgain(_ language: String?) async throws {
      NativeStrings.choice = language
      defer { NativeStrings.choice = nil }
      let control = Control()
      control.status = .success(true)
      let (page, helper) = try permissions(control)
      helper.granted = Dictionary(uniqueKeysWithValues: FirstRunPermissionCard.order.map { ($0, "Granted") })
      page.checkPermissions()
      let run = NativeStrings.text("See it work"), again = NativeStrings.text("Try again")
      try await wait("the button") { button(run, on: page) != nil }
      control.test = .success(nil)
      try pressSetup(run, on: page)
      let failed = NativeStrings.text("Fox could not read its window. Try again, or restart Fox first.")
      try await wait("the failure") { shown(failed, on: page) }
      #expect(button(again, on: page)?.isEnabled == true)
      control.test = .success("Fox test")
      try pressSetup(again, on: page)
      let good = NativeStrings.format("Fox read “%@”. It works.", "Fox test")
      try await wait("the success") { shown(good, on: page) }
      #expect(button(run, on: page) != nil && button(again, on: page) == nil)
      if language != nil { #expect(!shown("It works", on: page) && !failed.contains("could not")) }
    }

    // MARK: Work

    private func project(_ name: String, _ sources: [String] = ["codex"], at date: String? = nil) throws -> AgentImportCandidate {
      var value: [String: Any] = ["path": "/sample/" + name, "title": name, "sources": sources, "threadCount": 2, "alreadyImported": false]
      value["lastActiveAt"] = date
      return try JSONDecoder().decode(AgentImportCandidate.self, from: JSONSerialization.data(withJSONObject: value))
    }

    @Test func workSaysWhatItBringsAndFromWhere() throws {
      let (page, _, _) = try setupPage(.work)
      let hour = Date(timeIntervalSinceNow: -3 * 3600).formatted(.iso8601)
      page.showImportPreview([try project("trail", ["codex", "claudeAgent"], at: hour), try project("maple", ["claudeAgent"])])
      #expect(shown("Bring your work", on: page) && shown("Continue the projects and chats you started in other apps.", on: page))
      #expect(shown("Codex and Claude Code projects", on: page))
      #expect(shown("Fox copies the last 30 days. The originals stay.", on: page))
      let box = try #require(allViews(page).first { $0.accessibilityLabel() == "trail, 2 chats" })
      let row = try #require(box.superview)
      #expect(shown("/sample/trail", on: row) && box.toolTip == "/sample/trail")
      #expect(allViews(row).compactMap { $0 as? NSTextField }
        .contains { $0.stringValue == "/sample/trail" && $0.toolTip == "/sample/trail" })
      #expect(shown("2 of 2 projects selected", on: page))
      #expect(shown(SourceList.age(Date(timeIntervalSinceNow: -3 * 3600)), on: row))
      let marks = allViews(row).compactMap { $0.accessibilityLabel() }
      #expect(marks.contains("codex") && marks.contains("claudeAgent"))
      let other = try #require(allViews(page).first { $0.accessibilityLabel() == "maple, 2 chats" }?.superview)
      #expect(!allViews(other).contains { $0.accessibilityLabel() == "codex" })
    }

    @Test func aFailedSearchCanRunAgainAndAnEmptyOneSaysSo() async throws {
      let (page, _, _) = try setupPage(.look)
      var answer: AgentImportScan?
      var searches = 0
      page.searchWork = {
        searches += 1
        guard let answer else { throw FoxClientError.rejected("The scan service did not reply.") }
        return answer
      }
      page.move(to: .work)
      #expect(shown("Looking for Codex and Claude Code projects…", on: page))
      #expect(allViews(page).contains { $0 is WorkingSign && !$0.isHiddenOrHasHiddenAncestor })
      try await wait("the failure") { shown("Couldn’t look for projects. The scan service did not reply.", on: page) }
      let before = searches
      answer = AgentImportScan([])
      try pressSetup("Try again", on: page)
      try await wait("the empty answer") { shown("No projects found in Codex or Claude Code history.", on: page) }
      #expect(searches == before + 1 && !shown("Couldn’t look", on: page))
      #expect(button("Choose", on: page)?.isEnabled == false && button("Continue", on: page)?.isEnabled == true)
    }

    @Test func workNamesTheAgentsThatItNeeds() throws {
      let (page, _, _) = try setupPage(.work)
      let words = "Turn on Codex or Claude Code under Settings → Agents & accounts to import from it."
      page.showAgentPreview([try agent("codex", "Codex", enabled: false), try agent("cursor", "Cursor")])
      page.showImportPreview([])
      #expect(shown(words, on: page) && !shown("No projects found", on: page))
      page.showAgentPreview([try agent("codex", "Codex")])
      page.showImportPreview([])
      #expect(!shown(words, on: page) && shown("No projects found", on: page))
      page.showAgentPreview([try agent("codex", "Codex", enabled: false)])
      page.showImportPreview([try project("trail")], open: false)
      #expect(!shown(words, on: page) && shown("1 project found", on: page))
    }

    @Test func importingIntoExistingProjectsNamesTheChats() throws {
      let (page, _, _) = try setupPage(.work)
      let existing = try JSONDecoder().decode(AgentImportCandidate.self, from: Data(
        #"{"path":"/sample/known","title":"known","projectId":"existing","sources":["codex"],"threadCount":3,"alreadyImported":false}"#.utf8))
      page.showImportPreview([existing])
      #expect(button("Import chats", on: page)?.isEnabled == true)
      page.showImportPreview([existing, try project("new")])
      #expect(button("Import 1 project", on: page)?.isEnabled == true)
    }

    @Test func bringingInHoldsThePageAndThenSaysTheTotal() async throws {
      let (page, _, _) = try setupPage(.work)
      page.showImportPreview([try project("trail"), try project("maple")])
      var go: CheckedContinuation<Void, Never>?
      page.bringProject = { project in
        if project.title == "trail" { await withCheckedContinuation { go = $0 } }
        return project.title == "trail" ? (3, 1) : (1, 2)
      }
      try pressSetup("Import 2 projects", on: page)
      try await wait("started") { go != nil }
      #expect(shown("Bringing them in…", on: page))
      #expect(button("Importing…", on: page)?.isEnabled == false)
      for title in ["Choose", "Open"] { #expect(button(title, on: page)?.isEnabled != true, "\(title)") }
      page.move(to: .done)
      #expect(page.step == .work)
      go?.resume()
      try await wait("the total") { shown("4 chats are in the sidebar now. 3 chats were skipped.", on: page) }
      #expect(button("Continue", on: page)?.isEnabled == true)
    }

    @Test func importDialogLetsTheUserChooseTheSourceBeforeScanning() async throws {
      var scans = 0
      let importer = ImportDialog(Style(Preferences(), offscreen: true), actions: .init(
        scan: { scans += 1; return AgentImportScan([]) }, importProject: { _ in 0 },
        readExport: { _ in [] }, known: { _ in [] }, importWeb: { _, _ in }))
      let content = try #require(importer.dialog.panel.contentView)
      #expect(button("ChatGPT or Claude website…", on: content) != nil && scans == 0)
      let scan = try #require(button("Import local agent history", on: content))
      scan.performClick(nil)
      await importer.work?.value
      #expect(scans == 1)
    }

    @Test func aFailedWebsiteImportKeepsItsSelectedChats() async throws {
      let window = SheetWindow(Surface())
      window.isReleasedWhenClosed = false
      defer { window.close() }
      var attempts = 0
      var created = 0
      var destinations = [String?]()
      let importer = ImportDialog(Style(Preferences(), offscreen: true), actions: .init(
        scan: { AgentImportScan([]) }, importProject: { _ in 0 },
        readExport: { _ in [.object(["id": .string("a"), "title": .string("Trail names")])] },
        known: { _ in [] }, importWeb: { _, destination in
          destinations.append(destination)
          attempts += 1
          if attempts == 1 { throw FoxClientError.rejected("Try again.") }
        }, createWebsiteProject: {
          created += 1
          return "imported-project"
        }))
      importer.present(on: window) {}
      defer { importer.dialog.close() }
      importer.open(URL(filePath: "/tmp/sample-export.zip"))
      await importer.work?.value
      importer.run()
      await importer.work?.value
      let content = try #require(importer.dialog.panel.contentView)
      #expect(shown("Try again.", on: content))
      #expect(shown("Trail names", on: content))
      #expect(importer.ticked == ["a"])
      importer.run()
      await importer.work?.value
      #expect(attempts == 2 && shown("1 chat is in the sidebar now.", on: content))
      #expect(created == 1 && destinations == ["imported-project", "imported-project"])
    }

    @Test func olderChatsOpenTheirOwnImporterOverThisPage() throws {
      let (page, _, _) = try setupPage(.work)
      let window = window(page)
      defer { window.close() }
      var asked: NSWindow?
      page.openImport = { asked = $0 }
      #expect(shown("Older chats and website exports", on: page) && shown("Also from the ChatGPT and Claude websites.", on: page))
      try pressSetup("Open: Older chats and website exports", on: page)
      #expect(asked === window)
    }

    // MARK: The end

    private func finished(project: String? = nil) throws -> (Application, FirstRunProgress) {
      let app = Application(server: FixtureServer(), live: false)
      app.workspace.update(ShellState(projects: [Project(id: "maple", name: "Maple", path: "/sample/maple"), Project(id: "trail", name: "Trail", path: "/sample/trail")]))
      let progress = FirstRunProgress(try #require(UserDefaults(suiteName: UUID().uuidString)))
      progress.move(to: .done)
      progress.project = project
      let page = FirstRunPage(app, progress: progress, preview: true)
      app.firstRun = page
      app.main.contentView = page
      try pressSetup("Start using Fox", on: page)
      return (app, progress)
    }

    @Test func startOpensADraftInTheProjectThatCameIn() throws {
      let (app, progress) = try finished(project: "trail")
      #expect(progress.isComplete && app.firstRun == nil && app.main.contentView === app.workspace)
      #expect(app.workspace.focused?.draft.newChat?.projectID == "trail")
    }

    @Test func startWithoutProjectOrAgentOpensAnEmptyDraft() throws {
      let (app, progress) = try finished()
      #expect(progress.isComplete && app.firstRun == nil && app.main.contentView === app.workspace)
      let chat = try #require(app.workspace.focused)
      #expect(chat.draft.newChat != nil && chat.catalog.isEmpty && !chat.send.isEnabled)
    }
  }

  // MARK: Phone

  extension PhoneSheetTests {
    @Test func theSheetLoadsBeforeItKnowsAWay() async throws {
      let sheet = sheet(PhoneSheetHost(), PhoneRoutes(openLocal: {}))
      sheet.render()
      #expect(sheet.route == nil && texts(sheet).contains("Loading…") && texts(sheet).contains("Use Fox on your phone"))
      #expect(views(sheet).contains { $0 is NSProgressIndicator })
      await sheet.step(0, now: Self.start)
      #expect(!texts(sheet).contains("Loading…"))
    }

    @Test func theSameNetworkIsNamed() async throws {
      let host = PhoneSheetHost(), sheet = sheet(host, PhoneRoutes(local: { network }))
      sheet.render()
      #expect(views(sheet).contains { $0 is NSProgressIndicator })
      await sheet.step(0, now: Self.start)
      #expect(!views(sheet).contains { $0 is NSProgressIndicator })
      #expect(button(sheet, "Tailscale, from anywhere") != nil)
      #expect(texts(sheet).contains("No Fox account needed."))
      let way = try #require(button(sheet, "Same Wi-Fi"))
      #expect(way.accessibilityValue() as? Int == 1 && way.accessibilityRole() == .radioButton)
      #expect(texts(sheet).contains("Same Wi-Fi is ready. Connect both devices to this network."))
      #expect(texts(sheet).contains("Open Fox on your phone or scan with its camera."))
      #expect(texts(sheet).contains("This code works once."))
      #expect(!texts(sheet).contains { $0.contains("Tailscale") })
    }

    @Test(arguments: [
      ("no-tailscale", "Get Tailscale", "https://tailscale.com/download"),
      ("no-certificates", "Open Tailscale’s DNS page", "https://login.tailscale.com/admin/dns"),
    ]) func tailscaleLeadsToItsPages(_ state: String, _ title: String, _ page: String) async throws {
      let host = PhoneSheetHost(#"{"state":"\#(state)"}"#), sheet = sheet(host, PhoneRoutes(openLocal: {}, openTailscale: { _ in }))
      var opened = [String]()
      sheet.openPage = { opened.append($0.absoluteString) }
      sheet.render()
      await sheet.step(0, now: Self.start)
      try #require(button(sheet, "Tailscale, from anywhere")).performClick(nil)
      await sheet.step(3, now: Self.start)
      try #require(button(sheet, title)).performClick(nil)
      #expect(opened == [page])
      #expect(button(sheet, "Allow and restart Fox") == nil)
    }

    @Test func tailscaleWaitsForItsAddressWithoutOfferingARestart() async throws {
      let host = PhoneSheetHost(#"{"state":"ready"}"#)
      let sheet = sheet(host, PhoneRoutes(openLocal: {}, openTailscale: { _ in }))
      sheet.render()
      await sheet.step(0, now: Self.start)
      try #require(button(sheet, "Tailscale, from anywhere")).performClick(nil)
      await sheet.step(3, now: Self.start)
      #expect(texts(sheet).contains("Tailscale is getting its address ready."))
      #expect(button(sheet, "Allow and restart Fox") == nil)
    }

    @Test func tailscaleWaitsUntilItIsOnAndThenRestartsFoxOnce() async throws {
      let host = PhoneSheetHost(#"{"state":"tailscale-off"}"#)
      var ports = [Int?]()
      let sheet = sheet(host, PhoneRoutes(openLocal: {}, openTailscale: { ports.append($0) }))
      sheet.render()
      await sheet.step(0, now: Self.start)
      try #require(button(sheet, "Tailscale, from anywhere")).performClick(nil)
      await sheet.step(3, now: Self.start)
      #expect(texts(sheet).contains { $0.hasPrefix("Tailscale is on this computer but not connected.") })
      await host.set(#"{"state":"not-shared","servePort":8443}"#)
      await sheet.step(6, now: Self.start)
      #expect(texts(sheet).contains { $0.hasPrefix("Fox must restart once to share itself through Tailscale.") })
      try #require(button(sheet, "Allow and restart Fox")).performClick(nil)
      #expect(button(sheet, "Restarting Fox…")?.isEnabled == false)
      for _ in 0..<50 where ports.isEmpty { await Task.yield() }
      #expect(ports == [8443])
    }

    @Test func aCodeThatCannotBeMadeCanBeAskedForAgain() async throws {
      let host = PhoneSheetHost(), sheet = sheet(host, PhoneRoutes(local: { network }))
      await host.refuse(true)
      sheet.render()
      await sheet.step(0, now: Self.start)
      #expect(texts(sheet).contains("Could not create the pairing code. Try again."))
      #expect(!views(sheet).contains { $0.accessibilityLabel() == "Pairing code for the phone" })
      await host.refuse(false)
      try #require(button(sheet, "New code")).performClick(nil)
      for _ in 0..<200 where !views(sheet).contains(where: { $0.accessibilityLabel() == "Pairing code for the phone" }) { await Task.yield() }
      #expect(views(sheet).contains { $0.accessibilityLabel() == "Pairing code for the phone" })
      #expect(!texts(sheet).contains("Could not create the pairing code. Try again."))
    }

    @Test func anotherDeviceCanPairAndDoneCloses() async throws {
      final class UnseenSettings: SettingsWindow {
        override func present(over parent: NSWindow) {}
      }
      let (page, _, _) = try setupPage(.phone)
      let app = try #require(page.app), host = PhoneSheetHost()
      let view = SheetWindow(page)
      let settings = UnseenSettings(app.workspace)
      settings.isReleasedWhenClosed = false
      app.preferences = settings
      defer { view.close(); settings.close() }
      app.workspace.presentPhone(host, permissions: ["access:write"], routes: PhoneRoutes(local: { network }), on: view)
      let sheet = try #require(app.workspace.phoneSheet)
      await sheet.step(0, now: Self.start)
      await host.join()
      await sheet.step(1, now: Self.start + 1)
      #expect(texts(sheet).contains("Your phone is connected"))
      try #require(button(sheet, "Pair another")).performClick(nil)
      for _ in 0..<200 where await host.asked.count < 2 { await Task.yield() }
      #expect(await host.asked.count == 2)
      await sheet.step(1, now: Self.start + 2)
      #expect(sheet.shownDevice == nil && button(sheet, "Pair another") == nil)
      await host.join("second", name: "Second phone")
      await sheet.step(3, now: Self.start + 3)
      #expect(sheet.shownDevice == "second")
      #expect(button(sheet, "Done")?.keyEquivalent == "\r")
      try #require(button(sheet, "Connections")).performClick(nil)
      #expect(app.workspace.phoneSheet == nil && view.attachedSheet == nil)
      #expect(app.preferences === settings && settings.settings.page == .computers)
    }

    @Test func anOldPhoneCannotTakeOverANewPairing() async throws {
      let host = PhoneSheetHost(), sheet = sheet(host, PhoneRoutes(local: { network }))
      await sheet.step(0, now: Self.start)
      await host.join(connected: false)
      await sheet.step(1, now: Self.start)
      await host.holdNextDevices()
      let checking = Task { await sheet.step(3, now: Self.start) }
      for _ in 0..<200 where await !host.hasHeldDevices { await Task.yield() }
      #expect(await host.hasHeldDevices)
      await host.join()
      let oldStatus = try await host.phoneDevices()
      let pair = button(sheet, "Pair another")
      #expect(pair?.isEnabled == true)
      pair?.performClick(nil)
      for _ in 0..<200 where await host.asked.count < 2 { await Task.yield() }
      #expect(await host.asked.count == 2)
      await host.join("second", name: "Second phone")
      await sheet.step(5, now: Self.start + 5)
      await host.releaseDevices(oldStatus)
      await checking.value
      #expect(sheet.shownDevice == "second")
    }

    @Test func aLateStatusDoesNotReturnToThePreviousPhone() async throws {
      let host = PhoneSheetHost(), sheet = sheet(host, PhoneRoutes(local: { network }))
      await sheet.step(0, now: Self.start)
      await host.join(connected: false)
      await sheet.step(1, now: Self.start)
      await host.holdNextDevices()
      let older = Task { await sheet.step(3, now: Self.start) }
      for _ in 0..<200 where await !host.hasHeldDevices { await Task.yield() }
      #expect(await host.hasHeldDevices)
      await host.join()
      let oldStatus = try await host.phoneDevices()
      await sheet.step(5, now: Self.start)
      try #require(button(sheet, "Pair another")).performClick(nil)
      await host.releaseDevices(oldStatus)
      await older.value
      #expect(sheet.shownDevice == nil)
    }

    @Test func closingDuringThePairCheckOnlyRemembersThePhoneOnce() async throws {
      let host = PhoneSheetHost()
      var paired = [String]()
      var routes = PhoneRoutes(local: { network })
      routes.paired = { paired.append($0.id) }
      let sheet = sheet(host, routes)
      await sheet.step(0, now: Self.start)
      await host.join()
      await host.holdNextDevices()
      let checking = Task { await sheet.step(1, now: Self.start) }
      for _ in 0..<200 where await !host.hasHeldDevices { await Task.yield() }
      #expect(await host.hasHeldDevices)
      sheet.stop()
      await host.releaseDevices()
      await checking.value
      for _ in 0..<200 where paired.isEmpty { await Task.yield() }
      #expect(paired == ["new"])
      #expect(sheet.shownDevice == nil)
    }

    @Test func aPairedPhoneCanBeOfflineWhenAddingAnother() async throws {
      let host = PhoneSheetHost(), sheet = sheet(host, PhoneRoutes(local: { network }))
      defer { sheet.stop() }
      await sheet.step(0, now: Self.start)
      await host.join(connected: false)
      await sheet.step(1, now: Self.start + 1)
      #expect(texts(sheet).contains("Your phone is paired"))
      try #require(button(sheet, "Pair another")).performClick(nil)
      #expect(sheet.shownDevice == nil)
    }

    @Test func doneAdvancesTheSetup() async throws {
      let (page, _, _) = try setupPage(.phone)
      let window = SheetWindow(page)
      defer { window.close() }
      let host = PhoneSheetHost(), workspace = try #require(page.app).workspace
      page.openPhone = { [weak workspace] in
        workspace?.presentPhone(host, permissions: ["access:write"], routes: PhoneRoutes(local: { URL(string: "http://192.168.1.20:4010") }), on: $0!)
      }
      try pressSetup("Connect a phone", on: page)
      let sheet = try #require(workspace.phoneSheet)
      for _ in 0..<100 where await host.asked.isEmpty { try await Task.sleep(for: .milliseconds(20)) }
      await host.join()
      for _ in 0..<200 where button(sheet, "Done") == nil { try await Task.sleep(for: .milliseconds(20)) }
      try #require(button(sheet, "Done")).performClick(nil)
      for _ in 0..<100 where workspace.phoneSheet != nil { try await Task.sleep(for: .milliseconds(20)) }
      #expect(workspace.phoneSheet == nil && page.step == .done && window.contentView === page)
    }
  }
#endif
