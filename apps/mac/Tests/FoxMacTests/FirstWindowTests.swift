import AppKit
import CryptoKit
import Testing

@testable import FoxKit
@testable import FoxMac

/// Keeps a sign-in for the time of one test.
private actor KeptSignIns: WorkspaceKeyStore {
  private let key = SymmetricKey(size: .bits256)
  private var kept = [URL: Data]()
  func load(base: URL, environmentID: String) async throws -> Data? { kept[base] }
  func save(_ value: Data?, base: URL, environmentID: String) async throws { kept[base] = value }
  func workspaceKey(_ destination: Destination) async throws -> SymmetricKey { key }
}

@MainActor private func wait(_ what: Comment, _ done: () -> Bool) async throws {
  for _ in 0..<400 where !done() { try await Task.sleep(for: .milliseconds(20)) }
  try #require(done(), what)
}

@MainActor private func look(_ mode: Mode, _ app: AppLook, _ language: String?) throws -> Data {
  var preferences = Preferences()
  preferences.mode = mode
  preferences.appLook = app
  preferences.language = language
  return try JSONEncoder().encode(preferences)
}

@MainActor @Suite(.serialized) struct WindowReturnTests {
  @Test(.enabled(if: ComputerServer.node != nil)) func tabsComeBackWithTheirTitlesAndTheActiveOne() async throws {
    NSApplication.shared.setActivationPolicy(.prohibited)
    let server = try await ComputerServer("computer-a", "Studio")
    defer { server.stop() }
    let suite = "FoxWindowReturn." + UUID().uuidString
    let defaults = try #require(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    let key = SymmetricKey(size: .bits256), home = Destination(base: server.base, environmentID: "computer-a", local: false)
    func open() throws -> (Application, Task<Void, Never>) {
      let remote = try server.client()
      let app = Application(server: remote, destination: home, workspaceKey: key, defaults: defaults)
      app.start(hidden: true)
      return (app, Task { [weak app] in for await state in remote.connection() { app?.connection(state) } })
    }
    func close(_ app: Application, _ task: Task<Void, Never>) {
      task.cancel()
      app.shellTask?.cancel()
      app.terminalTask?.cancel()
      app.main.close()
    }
    func titles(_ w: Workspace) -> [String] {
      w.rebuildStrip()
      return w.tabs.ids.compactMap { w.tabCells[$0]?.title.stringValue }
    }
    let (first, feed) = try open()
    try await wait("the chats") { first.workspace.hasShell && first.workspace.shell.chats.count == 3 }
    for chat in ["chat-1", "chat-2", "chat-3"] { first.workspace.open(chat) }
    first.workspace.selectTab(try #require(first.workspace.tabs.containing(.chat("chat-2"))))
    let before = titles(first.workspace)
    #expect(before.count == 3, "\(before)")
    #expect(before.allSatisfy { !$0.isEmpty } && Set(before).count == 3)
    first.save()
    first.saveOpenWorkspaces()
    close(first, feed)

    let (second, again) = try open()
    defer { close(second, again) }
    try await wait("the chats again") { second.workspace.hasShell && second.workspace.shell.chats.count == 3 }
    #expect(titles(second.workspace) == before)
    #expect(second.workspace.tabs.active == second.workspace.tabs.containing(.chat("chat-2")))
    #expect(second.workspace.focused?.id == "chat-2")
  }
}

#if !FOX_STORE
  @MainActor @Suite(.serialized) struct FirstWindowTests {
    private final class UnseenWindow: NSWindow {
      override func makeKeyAndOrderFront(_ sender: Any?) {}
      override func orderFront(_ sender: Any?) {}
    }

    /// A launcher whose settings and window place are gone again after the test.
    private func launch(appearance: Data? = nil, _ body: (Launcher) async throws -> Void) async throws {
      NSApplication.shared.setActivationPolicy(.prohibited)
      let defaults = UserDefaults.standard, language = NativeStrings.choice
      let names = ["destination", "pairedEnvironments", "nativeFirstRun", "appearance", "NSWindow Frame FoxWorkspace"]
      let kept = names.map { defaults.object(forKey: $0) }
      for name in names { defaults.removeObject(forKey: name) }
      defaults.set("complete", forKey: "nativeFirstRun")
      defaults.set(appearance, forKey: "appearance")
      let empty = FileManager.default.temporaryDirectory.appending(path: "first-window-\(UUID().uuidString)")
      let launcher = Launcher(store: KeptSignIns(), window: UnseenWindow(contentRect: NSRect(x: 0, y: 0, width: 620, height: 510),
        styleMask: [.titled, .closable, .resizable], backing: .buffered, defer: false))
      launcher.main.isReleasedWhenClosed = false
      try FileManager.default.createDirectory(at: empty, withIntermediateDirectories: true)
      defer { try? FileManager.default.removeItem(at: empty) }
      launcher.engine = Engine(resources: empty, environment: ["HOME": empty.path])
      launcher.openMain(lastScreen: false)
      launcher.wireWelcome()
      var failure: (any Error)?
      do { try await body(launcher) } catch { failure = error }
      launcher.task?.cancel()
      launcher.showWelcome()
      launcher.main.close()
      for (name, value) in zip(names, kept) { defaults.set(value, forKey: name) }
      NativeStrings.choice = language
      if let failure { throw failure }
    }

    private func place(_ launcher: Launcher) -> Welcome {
      launcher.welcome.layoutSubtreeIfNeeded()
      return launcher.welcome
    }

    private func enter(_ link: String, _ launcher: Launcher) {
      launcher.welcome.pair.performClick(nil)
      let field = launcher.welcome.field
      field.stringValue = link
      field.sendAction(field.action, to: field.target)
    }

    private func link(_ server: ComputerServer) -> String { server.base.absoluteString + "/pair#token=sample" }

    @Test func theFirstWindowNamesFoxAndStartsWithThisMac() async throws {
      try await launch { launcher in
        let page = place(launcher)
        #expect(launcher.main.title == clientName && launcher.main.contentView === page)
        #expect(page.logo.image != nil && !page.logo.isHidden && page.heading.stringValue == "Fox")
        #expect(page.note.stringValue == "Work with coding agents, review changes and run terminals side by side.")
        #expect(page.local.title == "Use Fox on this Mac" && page.pair.title == "Connect to another computer")
        #expect(!page.local.isHidden && !page.pair.isHidden && page.local.frame.maxY < page.pair.frame.minY)
        #expect(page.submit.isHidden && page.back.isHidden && page.log.isHidden && page.progress.isHidden)
      }
    }

    @Test func aStartShowsItsProgressUntilTheEngineAnswers() async throws {
      try await launch { launcher in
        launcher.welcome.starting = true
        #expect(place(launcher).progress.isHidden && launcher.welcome.local.isHidden)
        try await wait("progress") { !place(launcher).progress.isHidden }
        #expect(launcher.welcome.progress.stringValue == "Starting Fox…")
        launcher.welcome.starting = false
        #expect(place(launcher).progress.isHidden && !launcher.welcome.local.isHidden)
        launcher.welcome.local.performClick(nil)
        try await wait("the reason") { launcher.welcome.showLog }
        #expect(place(launcher).heading.stringValue == "Fox couldn’t start" && !launcher.welcome.log.isHidden)
        #expect(launcher.welcome.note.stringValue == "Fox is missing files. Install a complete copy of Fox.")
        #expect(launcher.welcome.local.title == "Try again" && !launcher.welcome.local.isHidden)
        #expect(launcher.welcome.local.accessibilityLabel() == "Try again")
        #expect(launcher.welcome.local.toolTip == "Try again")
      }
    }

    @Test func theLinkPageMasksItsFieldAndGoesBack() async throws {
      try await launch { launcher in
        launcher.welcome.pair.performClick(nil)
        let page = place(launcher)
        #expect(page.note.stringValue == "In Fox on your computer, open Settings, then Connections and Sharing & access. Choose Create link and paste it here.")
        #expect((page.field as NSTextField) is NSSecureTextField && page.field.accessibilityLabel() == "Pairing link")
        #expect(page.submit.title == "Connect" && !page.submit.isHidden && page.local.isHidden && page.pair.isHidden)
        #expect(launcher.main.firstResponder === page.field.currentEditor() && page.field.currentEditor() != nil)
        page.field.stringValue = "half a link"
        page.back.performClick(nil)
        #expect(place(launcher).pairing == false && page.field.stringValue.isEmpty && page.field.superview == nil)
        #expect(!page.local.isHidden && page.note.stringValue == Welcome.introduction)
      }
    }

    @Test(arguments: ["not a link", "https://fox.example.com/", "ftp://fox.example.com/pair#token=a"])
    func aBrokenLinkStaysOnThePage(_ text: String) async throws {
      try await launch { launcher in
        enter(text, launcher)
        #expect(launcher.welcome.note.stringValue == "Check the link and try again.")
        #expect(launcher.welcome.pairing && launcher.welcome.field.stringValue.isEmpty)
      }
    }

    @Test(.enabled(if: ComputerServer.node != nil)) func anExpiredLinkAsksForAFreshOne() async throws {
      let server = try await ComputerServer("computer-a", "Studio")
      defer { server.stop() }
      try await server.ask("revoke")
      try await launch { launcher in
        enter(link(server), launcher)
        try await wait("the reason") { launcher.welcome.note.stringValue.hasPrefix("That link") }
        #expect(launcher.welcome.note.stringValue == "That link couldn’t be used. Create a fresh pairing link.")
        #expect(launcher.welcome.pairing && launcher.app == nil)
      }
    }

    @Test(arguments: ["de", "es", "fr", "ja", "ko", "pl", "pt-BR", "ru", "sv", "zh"])
    func anInvalidServerResponseIsTranslated(_ language: String) {
      #expect(NativeStrings.text("Invalid server response", language: language) != "Invalid server response")
    }

    @Test(.enabled(if: ComputerServer.node != nil)) func aBrokenServerResponseShowsTheTranslatedError() async throws {
      let server = try await ComputerServer("computer-a", "Studio")
      defer { server.stop() }
      try await server.ask("bad-descriptor")
      try await launch(appearance: try look(.light, .standard, "de")) { launcher in
        enter(link(server), launcher)
        try await wait("the German error") { launcher.welcome.note.stringValue == "Ungültige Antwort vom Server" }
        #expect(launcher.welcome.pairing && launcher.app == nil)
      }
    }

    @Test(arguments: [nil, "de"]) func aComputerThatDoesNotAnswerIsNamed(_ language: String?) async throws {
      try await launch(appearance: try look(.light, .standard, language)) { launcher in
        enter("http://127.0.0.1:9/pair#token=sample", launcher)
        try await wait("the stalled words") { launcher.welcome.stalled }
        #expect(launcher.welcome.heading.stringValue == (language == nil ? "Still connecting" : "Verbindung wird noch hergestellt"))
        #expect(launcher.welcome.note.stringValue.contains("127.0.0.1:9"))
        #expect(language == nil || !launcher.welcome.note.stringValue.contains("can’t be reached"))
        launcher.welcome.back.performClick(nil)
        #expect(launcher.welcome.heading.stringValue == "Fox")
      }
    }

    @Test(.enabled(if: ComputerServer.node != nil)) func theWindowKeepsItsPlaceAndReturnsToTheLastComputer() async throws {
      let server = try await ComputerServer("computer-a", "Studio")
      defer { server.stop() }
      try await launch { launcher in
        let room = try #require(NSScreen.screens.first).visibleFrame
        let frame = NSRect(x: room.minX + 40, y: room.minY + 30, width: 900, height: 640)
        launcher.main.setFrame(frame, display: false)
        launcher.main.saveFrame(usingName: "FoxWorkspace")
        launcher.main.setFrame(NSRect(x: room.minX, y: room.minY, width: 620, height: 510), display: false)
        enter(link(server), launcher)
        try await wait("the workspace") { launcher.app?.workspace.hasShell == true }
        #expect(launcher.main.contentView === launcher.app?.workspace && launcher.main.frame == frame)
        #expect(launcher.saved == Destination(base: server.base, environmentID: "computer-a", local: false))
        launcher.showWelcome()
        #expect(launcher.app == nil && launcher.main.contentView === launcher.welcome)
        launcher.goBack()
        try await wait("the workspace again") { launcher.app?.workspace.hasShell == true }
        #expect(launcher.app?.destination?.environmentID == "computer-a" && !launcher.welcome.pairing)
      }
    }

    @Test func theFirstWindowWearsTheChosenLookAndLanguage() async throws {
      try await launch(appearance: try look(.dark, .terminal, "de")) { launcher in
        let page = place(launcher)
        #expect(page.appearance?.name == .darkAqua && launcher.main.appearance?.name == .darkAqua)
        #expect(page.local.squareCorners)
        #expect(page.local.title != "Use Fox on this Mac")
        #expect(page.note.stringValue.hasPrefix("Arbeite mit Programmieragenten"))
        UserDefaults.standard.set(try look(.light, .standard, "fr"), forKey: "appearance")
        launcher.showWelcome()
        #expect(launcher.welcome !== page && launcher.main.contentView === launcher.welcome)
        #expect(place(launcher).appearance?.name == .aqua && !launcher.welcome.local.squareCorners)
        #expect(launcher.welcome.note.stringValue.hasPrefix("Travaillez"))
        launcher.welcome.pair.performClick(nil)
        #expect(launcher.welcome.pairing)
      }
    }

    @Test(arguments: ["en", "de", "es", "fr", "ja", "ko", "pl", "pt-BR", "ru", "sv", "zh"]) func everyTextOfTheFirstWindowFits(_ language: String) async throws {
      try await launch(appearance: try look(.light, .standard, language)) { launcher in
        launcher.main.setContentSize(NSSize(width: 500, height: 430))
        @MainActor func check() {
          let page = place(launcher)
          for view in page.subviews where !view.isHidden {
            #expect(page.bounds.contains(view.frame), "\(language): \(view)")
            if let label = view as? NSTextField, !label.isEditable {
              let needs = label.sizeThatFits(NSSize(width: label.frame.width, height: .greatestFiniteMagnitude))
              #expect(needs.height <= label.frame.height + 1 && (label !== page.heading || needs.width <= label.frame.width), "\(language): \(label.stringValue)")
            }
            if let button = view as? NSButton { #expect(button.intrinsicContentSize.width <= button.frame.width + 1, "\(language): \(button.title)") }
          }
        }
        check()
        launcher.showEngineError("Fox can’t verify its data folder. Check the drive and folder ownership.")
        check()
        launcher.welcome.pair.performClick(nil)
        check()
        launcher.welcome.stalled = true
        launcher.welcome.note.stringValue = NativeStrings.format(
          "%@ can’t be reached. Check that it is on and that this Mac is on its network.", "192.168.120.120:3773")
        check()
      }
    }
  }
#else
  @MainActor @Suite(.serialized) struct StoreWindowTests {
    private final class UnseenWindow: SheetWindow {
      override func makeKeyAndOrderFront(_ sender: Any?) {}
      override func orderFront(_ sender: Any?) {}
    }
    private func launch(appearance: Data? = nil, servers: [Destination] = [], resume: Bool = false,
      store: KeptSignIns = KeptSignIns(), _ body: @MainActor (Launcher, UserDefaults) async throws -> Void) async throws {
      _ = NSApplication.shared
      let suite = "store-window-\(UUID().uuidString)", language = NativeStrings.choice
      let defaults = try #require(UserDefaults(suiteName: suite))
      defaults.set(appearance, forKey: "appearance")
      defaults.set(try JSONEncoder().encode(servers), forKey: "servers")
      let window = UnseenWindow(NSView(frame: NSRect(x: 0, y: 0, width: 680, height: 640)))
      let launcher = Launcher(store: store, defaults: defaults, window: window)
      let stored = try #require(UserDefaults(suiteName: suite))
      stored.set("complete", forKey: "nativeFirstRun")
      if resume, let destination = servers.first { PlainAddress.accept(destination.base, in: stored) }
      if resume || servers.isEmpty {
        launcher.applicationDidFinishLaunching(Notification(name: NSApplication.didFinishLaunchingNotification))
      } else {
        launcher.wireWelcome()
        launcher.showWelcome()
      }
      if !resume { launcher.welcome.show(.connect) }
      var failure: (any Error)?
      do { try await body(launcher, stored) } catch { failure = error }
      launcher.showWelcome()
      launcher.main.close()
      stored.removePersistentDomain(forName: suite)
      NativeStrings.choice = language
      if let failure { throw failure }
    }

    private func choose(_ segment: Int, _ page: StoreWelcome) {
      page.method.selectedSegment = segment
      page.change()
      page.layoutSubtreeIfNeeded()
    }

    private func words(_ page: StoreWelcome) -> [String] { allViews(page).compactMap { $0 as? NSTextField }.filter { !$0.isHidden }.map(\.stringValue) }

    #if !FOX_STORE_ENGINE
      @Test func theWelcomeButtonNamesTheComputerSetup() async throws {
        try await launch { launcher, _ in
          let page = launcher.welcome
          page.show(.welcome)
          #expect(!page.start.isHidden && page.start.title == "Connect your computer")
          page.start.performClick(nil)
          #expect(page.page == .connect && !page.secret.isHidden)
        }
      }
    #endif

    @Test func bothFormsAskForWhatTheyNeed() async throws {
      try await launch { launcher, _ in
        let page = launcher.welcome
        var pairs = [String]()
        page.pair = { pairs.append($0.absoluteString) }
        choose(0, page)
        #expect((0..<2).map { page.method.label(forSegment: $0) } == ["Pairing link", "Address and code"])
        #expect(page.address.isHidden && page.secret.accessibilityLabel() == "Paste pairing link")
        #expect(words(page).contains { $0.contains("Choose Create link and paste it here.") })
        page.secret.stringValue = "https://fox.example.com/pair#token=sample"
        page.secret.sendAction(page.secret.action, to: page.secret.target)
        #expect(pairs == ["https://fox.example.com/pair#token=sample"] && page.secret.stringValue.isEmpty)
        choose(1, page)
        #expect(!page.address.isHidden && page.address.accessibilityLabel() == "Server address")
        #expect((page.secret as NSTextField) is NSSecureTextField && page.secret.accessibilityLabel() == "Pairing code")
        #expect(page.address.frame.maxY <= page.secret.frame.minY)
        page.address.stringValue = "https://fox.example.com"
        page.secret.stringValue = "ABCD2345"
        page.submit.performClick(nil)
        let made = try #require(pairs.last)
        #expect(pairs.count == 2 && made.hasPrefix("https://fox.example.com/pair#") && made.contains("ABCD2345"))
        page.address.stringValue = "http://fox.example.com"
        page.secret.stringValue = "ABCD2345"
        page.submit.performClick(nil)
        #expect(pairs.count == 2 && page.note.stringValue == "Check your link or code. Use HTTPS except for local or private addresses.")
      }
    }

    @Test(.enabled(if: ComputerServer.node != nil)) func aRefusedCodeAsksForAFreshOneAndAGoodOneOpens() async throws {
      let server = try await ComputerServer("computer-a", "Studio"), other = try await ComputerServer("computer-b", "Laptop")
      defer { server.stop(); other.stop() }
      try await server.ask("revoke")
      try await launch { launcher, _ in
        let window = try #require(launcher.main as? UnseenWindow)
        @MainActor func enterCode(for host: ComputerServer) throws {
          choose(1, launcher.welcome)
          launcher.welcome.address.stringValue = host.base.absoluteString
          launcher.welcome.secret.stringValue = "ABCD2345"
          launcher.welcome.submit.performClick(nil)
          #expect(window.texts.contains { $0.contains(host.base.absoluteString) })
          try window.press("Allow and Connect")
        }
        try enterCode(for: server)
        #expect(launcher.welcome.note.stringValue == "Connecting…")
        try await wait("the reason") { launcher.welcome.note.stringValue != "Connecting…" }
        #expect(launcher.welcome.note.stringValue == "Create a fresh pairing link on this server and try again.")
        #expect(launcher.app == nil && launcher.welcome.page == .connect && !launcher.welcome.submit.isHidden)
        try enterCode(for: other)
        try await wait("the good code opens the workspace") { launcher.app?.workspace.hasShell == true }
        #expect(launcher.app?.destination?.environmentID == "computer-b")
      }
    }

    @Test(.enabled(if: ComputerServer.node != nil)) func storeStartupReconnectsToTheLastComputer() async throws {
      let server = try await ComputerServer("computer-a", "Studio"), store = KeptSignIns()
      defer { server.stop() }
      let link = try #require(URL(string: server.base.absoluteString + "/pair#token=sample"))
      try await launch(store: store) { launcher, _ in
        launcher.connect(link: link)
        try await wait("paired") { launcher.app?.workspace.hasShell == true }
      }
      let last = Destination(base: server.base, environmentID: "computer-a", local: false)
      try await launch(servers: [last], resume: true, store: store) { launcher, _ in
        try await wait("reconnected on launch") { launcher.app?.workspace.hasShell == true }
        #expect(launcher.app?.destination == last)
      }
    }

    @Test func aFreshStoreRetryNamesTheComputer() async throws {
      try await launch(appearance: try look(.light, .standard, "de")) { launcher, _ in
        let link = try #require(URL(string: "http://127.0.0.1:9/pair#token=sample"))
        launcher.connect(link: link)
        try await wait("the retry") { launcher.welcome.note.stringValue != NativeStrings.text("Connecting…") }
        #expect(launcher.welcome.note.stringValue.contains("127.0.0.1:9"))
        #expect(!launcher.welcome.note.stringValue.contains("can’t be reached"))
      }
    }

    @Test func aRecentServerConnectsAgain() async throws {
      let old = Destination(base: try #require(URL(string: "https://one.example.com")), environmentID: "one", local: false)
      let last = Destination(base: try #require(URL(string: "https://two.example.com")), environmentID: "two", local: false)
      try await launch(servers: [last, old]) { launcher, _ in
        let page = launcher.welcome
        page.layoutSubtreeIfNeeded()
        var chosen = [String]()
        page.resume = { chosen.append($0.environmentID) }
        #expect(!page.recent.isHidden && page.recent.accessibilityLabel() == "Recent servers")
        #expect(page.recent.itemTitles == ["Recent servers", "https://two.example.com", "https://one.example.com"])
        page.recent.selectItem(at: 2)
        page.recent.sendAction(page.recent.action, to: page.recent.target)
        #expect(chosen == ["one"] && page.recent.indexOfSelectedItem == 0)
      }
      try await launch { launcher, _ in
        launcher.welcome.layoutSubtreeIfNeeded()
        #expect(launcher.welcome.recent.isHidden)
      }
    }

    @Test func thePrivacyPolicyIsOnBothPages() async throws {
      try await launch { launcher, _ in
        let page = launcher.welcome
        var opened = 0
        #expect(page.policy.title == "Privacy Policy")
        page.policy.run = { opened += 1 }
        for step in [StoreWelcome.Page.welcome, .connect] {
          page.show(step)
          #expect(!page.policy.isHidden && page.bounds.contains(page.policy.frame))
          page.policy.performClick(nil)
        }
        #expect(opened == 2)
        let sheet = SheetWindow(NSView(frame: NSRect(x: 0, y: 0, width: 600, height: 500)))
        defer { sheet.close() }
        StoreWelcome.privacy(page.style, text: "What Fox keeps.", on: sheet)
        #expect(sheet.texts.contains("Privacy Policy") && sheet.written.contains("What Fox keeps."))
      }
    }

    @Test(arguments: ["en", "de", "fr", "ja", "ru"]) func aSmallStoreWindowKeepsItsButtonsApart(_ language: String) async throws {
      let recent = Destination(base: try #require(URL(string: "https://example.com")), environmentID: "host", local: false)
      try await launch(appearance: try look(.light, .standard, language), servers: [recent]) { launcher, _ in
        let page = launcher.welcome
        page.frame.size = launcher.main.contentMinSize
        for step in [StoreWelcome.Page.welcome, .connect] {
          page.show(step)
          page.layoutSubtreeIfNeeded()
          #expect(page.bounds.contains(page.policy.frame), "\(language) \(step)")
          #expect(!page.dots.isHidden && !page.dots.frame.intersects(page.policy.frame), "\(language) \(step)")
        }
        choose(1, page)
        page.note.stringValue = NativeStrings.waitingForComputer(at: recent.base)
        page.needsLayout = true
        page.layoutSubtreeIfNeeded()
        let controls: [NSView] = [page.address, page.secret, page.note, page.recent, page.policy, page.dots]
        #expect(controls.allSatisfy { !$0.isHidden && page.bounds.contains($0.frame) })
        for (i, control) in controls.enumerated() {
          #expect(controls.dropFirst(i + 1).allSatisfy { !$0.frame.intersects(control.frame) }, "\(language) \(control)")
        }
        for step in [StoreWelcome.Page.welcome, .connect] {
          page.show(step)
          for height in stride(from: 330, through: 610, by: 4) {
            page.frame.size.height = CGFloat(height)
            page.needsLayout = true
            page.layoutSubtreeIfNeeded()
            #expect(!page.dots.isHidden && !page.policy.frame.intersects(page.dots.frame), "\(language) \(step) \(height)")
          }
        }
      }
    }

    @Test func theStoreWindowWearsTheChosenLookAndLanguage() async throws {
      try await launch(appearance: try look(.dark, .terminal, "de")) { launcher, defaults in
        let page = launcher.welcome
        #expect(page.appearance?.name == .darkAqua && page.style.terminal && page.policy.title != "Privacy Policy")
        defaults.set(try look(.light, .standard, "fr"), forKey: "appearance")
        launcher.showWelcome()
        #expect(launcher.welcome !== page && launcher.main.contentView === launcher.welcome)
        #expect(launcher.welcome.appearance?.name == .aqua && launcher.welcome.policy.title != page.policy.title)
        #expect(launcher.welcome.pair != nil && launcher.welcome.resume != nil)
      }
    }
  }
#endif
