import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

@Suite(.serialized) @MainActor struct ConnectionProofTests {
  private func wait(_ what: Comment, _ done: () async -> Bool) async throws {
    for _ in 0..<300 {
      if await done() { return }
      try await Task.sleep(for: .milliseconds(10))
    }
    Issue.record(what)
  }

  private func calls(_ fixture: SettingsPagesFixture, _ method: String) async -> [JSONValue] {
    await fixture.host.requests(method).map { .object($0) }
  }

  #if !FOX_STORE
    private actor Ways {
      var closed = [PhoneSheet.Route]()
      func close(_ route: PhoneSheet.Route) { closed.append(route) }
    }

    private func page(_ app: Application) -> (Settings, SheetWindow) {
      let settings = Settings(app.workspace)
      settings.frame.size = SettingsWindow.initialSize
      let window = SheetWindow(settings)
      settings.select(.computers)
      settings.layoutSubtreeIfNeeded()
      return (settings, window)
    }

    private func application(_ defaults: UserDefaults, write: Bool = true) throws -> Application {
      let app = Application(server: ProjectSettingsTestHost(configuration: ["server.discoverSourceControl": .object([:])]), live: false,
        destination: Destination(base: try #require(URL(string: "http://127.0.0.1:9")), environmentID: "home", local: true), defaults: defaults)
      app.workspace.connected = true
      app.workspace.permissions = write ? ["access:write"] : []
      return app
    }

    @Test(arguments: [("Same Wi-Fi", PhoneSheet.Route.local), ("Tailscale", .anywhere)])
    func aWayInTurnsOffAndSaysWhatHappens(_ title: String, _ route: PhoneSheet.Route) async throws {
      let suite = "FoxWaysIn." + UUID().uuidString, defaults = try #require(UserDefaults(suiteName: suite))
      defer { defaults.removePersistentDomain(forName: suite) }
      let app = try application(defaults), ways = Ways()
      defer { app.main.close() }
      app.sharedRoutes = (true, true)
      app.portNote = "Another program uses the usual port."
      app.closePhoneRoute = { await ways.close($0) }
      let (settings, window) = page(app)
      defer { window.close() }
      func texts() -> [String] { lookViews(settings).compactMap { ($0 as? NSTextField)?.stringValue } }
      func button(_ name: String) -> NSButton? { lookViews(settings).compactMap { $0 as? NSButton }.first { $0.accessibilityLabel() == name } }
      #expect(texts().filter { $0 == "On. Turning this off restarts Fox’s server." }.count == 2)
      #expect(texts().contains("Another program uses the usual port."))
      try #require(button("Turn off " + title)).performClick(nil)
      try await wait("the way closes") { await ways.closed == [route] }
      app.closingRoutes = [route]
      settings.redrawHostPage()
      #expect(texts().contains("Turns off as soon as no agent is working.") && button("Turn off " + title) == nil)
      app.closingRoutes = []
      app.sharedRoutes = (false, false)
      settings.redrawHostPage()
      #expect(button("Turn on " + title)?.isEnabled == true && button("Turn off " + title) == nil)
    }

    @Test(.enabled(if: ComputerServer.node != nil), arguments: [("Same Wi-Fi", PhoneSheet.Route.local), ("Tailscale", .anywhere)])
    func aWayInTurnsOnThroughItsOwnPage(_ title: String, _ route: PhoneSheet.Route) async throws {
      let server = try await ComputerServer("computer-a", "Studio")
      defer { server.stop() }
      let suite = "FoxWaysIn." + UUID().uuidString, defaults = try #require(UserDefaults(suiteName: suite))
      defer { defaults.removePersistentDomain(forName: suite) }
      let app = Application(server: try server.client(), live: false,
        destination: Destination(base: server.base, environmentID: "computer-a", local: true), defaults: defaults)
      defer { app.main.close() }
      app.workspace.connected = true
      app.workspace.permissions = ["access:write"]
      app.closePhoneRoute = { _ in }
      let (settings, window) = page(app)
      defer { window.close() }
      try #require(lookViews(settings).compactMap { $0 as? NSButton }.first { $0.accessibilityLabel() == "Turn on " + title }).performClick(nil)
      let sheet = try #require(app.workspace.phoneSheet)
      #expect(sheet.route == route && window.attachedSheet === sheet.dialog.panel)
      sheet.stop()
    }

    @Test func aReaderCannotChangeTheWaysIn() throws {
      let suite = "FoxWaysIn." + UUID().uuidString, defaults = try #require(UserDefaults(suiteName: suite))
      defer { defaults.removePersistentDomain(forName: suite) }
      let app = try application(defaults, write: false)
      defer { app.main.close() }
      app.sharedRoutes = (true, false)
      app.closePhoneRoute = { _ in }
      let (settings, window) = page(app)
      defer { window.close() }
      for name in ["Turn off Same Wi-Fi", "Turn on Tailscale"] {
        let button = try #require(lookViews(settings).compactMap { $0 as? NSButton }.first { $0.accessibilityLabel() == name })
        #expect(!button.isEnabled, "\(name)")
      }
    }
  #endif

  private func config(_ name: String) -> [String: JSONValue] {
    ["environment": .object(["label": .string(name), "serverVersion": .string("2.0.0-beta.7"),
      "platform": .object(["os": .string("darwin")])])]
  }

  @Test func aComputerShowsItsVersionAndTakesAName() async throws {
    let fixture = try SettingsPagesFixture(changes: config("Studio Mac"))
    await fixture.open(.computers)
    #expect(!fixture.texts.contains { $0.contains("Fox 2.0.0-beta.7") })
    try fixture.press("Details Studio Mac")
    #expect(fixture.texts.contains { $0.contains("Fox 2.0.0-beta.7") })
    let field = try #require(fixture.views(NSTextField.self).first { $0.accessibilityLabel() == "Name of Studio Mac" })
    field.stringValue = "Workshop"
    (field as? SettingsField)?.controlTextDidEndEditing(Notification(name: NSControl.textDidEndEditingNotification))
    try await wait("the name is saved") { await calls(fixture, "server.updateSettings").contains(.object(["patch": .object(["environmentName": .string("Workshop")])])) }
    await fixture.open(.access)
    #expect(fixture.texts.contains { $0.contains("2.0.0-beta.7") } && fixture.texts.contains("Version"))
  }

  @Test(arguments: [true, false]) func thePreviewTunnelSaves(_ on: Bool) async throws {
    let fixture = try SettingsPagesFixture(settings: ["enablePreviewTunnel": .bool(on)])
    await fixture.open(.access)
    let control = try #require(fixture.views(SettingsSwitch.self).first { $0.accessibilityLabel() == "Open local pages on other devices" })
    #expect(control.state == (on ? .on : .off) && control.isEnabled)
    control.performClick(nil)
    try await wait("the choice is saved") { await calls(fixture, "server.updateSettings") == [.object(["patch": .object(["enablePreviewTunnel": .bool(!on)])])] }
  }

  @Test func withoutAComputerThePagesSaySoAndChangeNothing() async throws {
    let fixture = try SettingsPagesFixture()
    fixture.workspace.connected = false
    fixture.settings.select(.computers)
    fixture.settings.layoutSubtreeIfNeeded()
    #expect(fixture.texts.filter { $0 == "Not connected" }.count == 2, "in the list of pages and in the page")
    fixture.settings.select(.access)
    fixture.settings.layoutSubtreeIfNeeded()
    let buttons = fixture.views(NSButton.self)
    for name in ["Create link a new device", "Sign out others every device but this one"] {
      #expect(buttons.first { $0.accessibilityLabel() == name }?.isEnabled != true, "\(name)")
    }
    #expect(fixture.views(SettingsSwitch.self).allSatisfy { !$0.isEnabled })
  }

  @Test func aPairedComputerIsRemovedAfterOneQuestion() async throws {
    let fixture = try SettingsPagesFixture()
    await fixture.open(.computers)
    try fixture.press("Details Field laptop")
    let window = SheetWindow(fixture.settings)
    try fixture.press("Remove Field laptop")
    #expect(window.texts.contains("Remove Field laptop?"))
    #expect(window.texts.contains("Neither computer can use the other one afterwards. Its work here stops."))
    #expect(await calls(fixture, "pairing.remove").isEmpty)
    try window.press("Remove")
    try await wait("it is removed") { await calls(fixture, "pairing.remove") == [.object(["environmentId": .string("laptop")])] }
  }

  @Test func aSharedChatIsListedAndStops() async throws {
    let fixture = try SettingsPagesFixture()
    await fixture.open(.access)
    #expect(fixture.texts.contains("Shared chats") && fixture.texts.contains("Fix the distance function") && fixture.texts.contains("Robin"))
    let window = SheetWindow(fixture.settings)
    try fixture.press("Stop sharing Fix the distance function")
    #expect(window.texts.contains("The guest link will stop working."))
    #expect(await calls(fixture, "orchestration.dispatchCommand").isEmpty)
    try window.press("Stop sharing")
    try await wait("sharing stops") { await !calls(fixture, "orchestration.dispatchCommand").isEmpty }
    let sent = try #require(await calls(fixture, "orchestration.dispatchCommand").first)
    #expect(sent["type"] == .string("thread.guest-share.close") && sent["shareId"] == .string("s1") && sent["threadId"] == .string("distance"))
    let none = try SettingsPagesFixture(changes: ["guestShare.list": .object(["shares": .array([])])])
    await none.open(.access)
    #expect(!none.texts.contains("Shared chats"))
  }

  @Test(arguments: [false, true]) func aGuestLinkIsMadeAfterTheWarning(_ shared: Bool) async throws {
    let status: Workspace.GuestLinkStatus = shared ? .open : .closed
    let fixture = try SettingsPagesFixture(), window = SheetWindow(fixture.workspace)
    let chat = try #require(fixture.workspace.shell.chats.first), link = try #require(URL(string: "https://fox.example.com/guest#token=sample"))
    var made = 0, copied = [URL]()
    func ask() { fixture.workspace.askToShare(chat, status: status, check: { status }, copy: { copied.append($0) }) { made += 1; return link } }
    ask()
    #expect(window.texts.contains("Share “\(chat.title)” with a guest?"))
    let words = window.texts.joined(separator: " ")
    #expect(words.contains("including command output and the agent's reasoning. Each message they send waits for you."))
    #expect(words.contains("A new link ends the current one.") == shared)
    #expect(words.contains("The link works once and expires in 24 hours.") != shared)
    try window.press("Cancel")
    try await Task.sleep(for: .milliseconds(50))
    #expect(made == 0)
    ask()
    try window.press("Create link")
    try await wait("the link is copied") { copied == [link] }
    #expect(made == 1 && fixture.workspace.chatNotices.values.contains("Guest link copied."))
  }

  @Test(.enabled(if: ComputerServer.node != nil)) func aGuestLinkWarnsWhenStatusCannotBeRead() async throws {
    let server = try await ComputerServer("guest-host", "Host")
    defer { server.stop() }
    try await server.ask("guest-unknown")
    let remote = try server.client()
    try await ready(remote)
    let fixture = try SettingsPagesFixture(), window = SheetWindow(fixture.workspace)
    defer { window.close() }
    let chat = try #require(fixture.workspace.shell.chats.first)
    fixture.workspace.sharePaletteChat(chat, via: remote) { _ in Issue.record("Cancelled link was copied") }
    try await wait("the question") { window.attachedSheet != nil }
    let words = window.texts.joined(separator: " ")
    #expect(words.contains("Could not check the guest link."))
    #expect(words.contains("A link may already be open. A new link ends it."))
    try window.press("Cancel")
  }

  @Test(.enabled(if: ComputerServer.node != nil)) func startingAShareWhileTheQuestionIsOpenPromptsAgain() async throws {
    let server = try await ComputerServer("guest-host", "Host")
    defer { server.stop() }
    let remote = try server.client()
    try await ready(remote)
    let fixture = try SettingsPagesFixture(), window = SheetWindow(fixture.workspace)
    defer { window.close() }
    let chat = try #require(fixture.workspace.shell.chats.first)
    var copied = [URL]()
    fixture.workspace.sharePaletteChat(chat, via: remote) { copied.append($0) }
    try await wait("the first question") { window.texts.contains { $0.contains("The link works once") } }
    try await server.ask("guest-open")
    try window.press("Create link")
    try await wait("the second question") { window.texts.contains { $0.contains("A new link ends the current one.") } }
    #expect(try await server.requests("orchestration.getThreadProjection").count == 2)
    #expect(try await server.requests("guestShare.create").isEmpty)
    try window.press("Create link")
    try await wait("the link was copied") { copied.count == 1 }
    #expect(copied.first?.absoluteString == "https://example.com/guest#token=sample")
    #expect(try await server.requests("guestShare.create").count == 1)
    #expect(try await server.requests("orchestration.getThreadProjection").count == 3)
  }

  @Test func aRefusedGuestLinkSaysWhy() async throws {
    let fixture = try SettingsPagesFixture(), window = SheetWindow(fixture.workspace)
    let chat = try #require(fixture.workspace.shell.chats.first)
    fixture.workspace.askToShare(chat, status: .closed, check: { .closed }, copy: { _ in Issue.record("nothing to copy") }) { throw FoxClientError.rejected("Sharing is off.") }
    try window.press("Create link")
    try await wait("the reason") { fixture.workspace.chatNotices.values.contains { $0.contains("Sharing is off.") } }
  }
}
