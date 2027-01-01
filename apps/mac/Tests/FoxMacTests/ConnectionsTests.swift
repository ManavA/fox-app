import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

@Suite(.serialized) @MainActor struct ConnectionsTests {
  @MainActor private final class Window {
    let app: Application
    private let suite = "FoxConnectionsTests." + UUID().uuidString
    private let defaults: UserDefaults
    init() throws {
      NSApplication.shared.setActivationPolicy(.prohibited)
      defaults = try #require(UserDefaults(suiteName: suite))
      app = Application(server: FixtureServer(sample: true), live: false,
        destination: Destination(base: try #require(URL(string: "http://127.0.0.1:9")), environmentID: "home", local: false), defaults: defaults)
      app.connections.isInFront = { true }
      app.connections.patience = .milliseconds(20)
    }
    func close() {
      app.main.close()
      defaults.removePersistentDomain(forName: suite)
    }
  }

  private func value(_ text: String) throws -> JSONValue { try JSONDecoder().decode(JSONValue.self, from: Data(text.utf8)) }
  private func device(_ id: String, _ name: String = "Field phone", connected: Bool = true, seen: Bool = true, more: String = "") -> String {
    #"{"sessionId":"\#(id)","client":{"label":"\#(name)","deviceType":"desktop"\#(name == "Fox Native" ? #","userAgent":"FoxApp/1""# : "")},"issuedAt":"2026-12-28T09:00:00.000Z","lastConnectedAt":\#(seen ? #""2026-12-30T10:00:00.000Z""# : "null"),"connected":\#(connected),"current":false\#(more)}"#
  }
  private func list(_ devices: String...) throws -> JSONValue {
    try value(#"{"type":"snapshot","payload":{"pairingLinks":[],"clientSessions":[\#(devices.joined(separator: ","))]}}"#)
  }
  private func change(_ device: String) throws -> JSONValue { try value(#"{"type":"clientUpserted","payload":\#(device)}"#) }

  @Test func aNewDeviceIsNamedInTheWindowOnceAndAgainNotAfterARestart() throws {
    let window = try Window(), app = window.app, w = app.workspace
    defer { window.close() }
    app.connections.accept(try list(device("old", "Old phone")))
    #expect(w.deviceNote.isEmpty)
    app.connections.accept(try change(device("new", "Fox Native")))
    #expect(w.warning == "Your phone is connected" && w.notice.actions.map(\.title) == ["Connections"])
    w.dismissNotice()
    #expect(w.warning.isEmpty && w.notice.actions.isEmpty)
    app.connections.accept(try change(device("new", "Fox Native", connected: false)))
    app.connections.accept(try change(device("new", "Fox Native")))
    #expect(w.deviceNote.isEmpty)

    let restarted = Connections(app)
    restarted.isInFront = { true }
    restarted.accept(try list(device("old", "Old phone"), device("new", "Fox Native")))
    #expect(w.deviceNote.isEmpty)
    restarted.accept(try list(device("old", "Old phone"), device("new", "Fox Native"), device("third", "Tablet")))
    #expect(w.deviceNote == "Tablet is connected")
  }

  @Test func aDeviceThatOnlyPairedGetsAHint() async throws {
    let window = try Window(), app = window.app
    defer { window.close() }
    app.connections.accept(try list())
    app.connections.accept(try change(device("new", connected: false, seen: false)))
    #expect(app.workspace.deviceNote.isEmpty)
    for _ in 0..<100 where app.workspace.deviceNote.isEmpty { try await Task.sleep(for: .milliseconds(10)) }
    #expect(app.workspace.deviceNote == "Field phone is paired. Open Fox on it to connect.")
    app.connections.accept(try change(device("new")))
    #expect(app.workspace.deviceNote == "Field phone is connected")
  }

  @Test func inTheBackgroundTheNoteWaitsForTheWindow() async throws {
    let window = try Window(), app = window.app
    defer { window.close() }
    var front = false
    app.connections.isInFront = { front }
    app.connections.accept(try list())
    app.connections.accept(try change(device("new")))
    for _ in 0..<20 { await Task.yield() }
    #expect(app.workspace.deviceNote.isEmpty)
    front = true
    NotificationCenter.default.post(name: NSApplication.didBecomeActiveNotification, object: nil)
    for _ in 0..<50 where app.workspace.deviceNote.isEmpty { try await Task.sleep(for: .milliseconds(10)) }
    #expect(app.workspace.deviceNote == "Field phone is connected")
  }

  @Test func theButtonAppearsWithTheFirstDeviceAndListsIt() throws {
    let window = try Window(), app = window.app, w = app.workspace
    defer { window.close() }
    w.frame.size = NSSize(width: 1200, height: 800)
    w.tabs.sidebar = true
    app.connections.accept(try list())
    w.layoutSubtreeIfNeeded()
    #expect(w.connectionsButton.isHidden)
    app.connections.accept(try change(device("new", more: #","route":"tailscale""#)))
    w.layoutSubtreeIfNeeded()
    #expect(!w.connectionsButton.isHidden && !w.connectionsDot.isHidden)
    #expect(w.connectionsButton.accessibilityLabel() == "Connections, 1 device connected")
    let menu = w.connectionsMenu()
    #expect(menu.items.first?.title == "Field phone" && (menu.items.first as? ChatMenuItem)?.detail == "Connected · Tailscale")
    app.connections.lost()
    w.layoutSubtreeIfNeeded()
    #expect(w.connectionsDot.isHidden && w.connectionsButton.accessibilityLabel() == "Connections, Nothing else connected")
    app.connections.accept(try value(#"{"type":"clientRemoved","payload":{"sessionId":"new"}}"#))
    w.layoutSubtreeIfNeeded()
    #expect(w.connectionsButton.isHidden)
  }

  @Test func devicesThatConnectTogetherAreAllNamed() throws {
    let window = try Window(), app = window.app
    defer { window.close() }
    app.connections.accept(try list())
    app.connections.accept(try list(device("a", "Phone A"), device("b", "Tablet B")))
    #expect(Set(app.workspace.deviceNote.split(separator: "\n")) == ["Phone A is connected", "Tablet B is connected"])
    app.connections.accept(try change(device("c", "Phone C")))
    #expect(app.workspace.deviceNote.split(separator: "\n").count == 3)
    app.workspace.dismissNotice()
    app.connections.accept(try change(device("d", "Phone D")))
    #expect(app.workspace.deviceNote == "Phone D is connected")
  }

  @Test func aWaitingNoteKeepsOnlyTheNewestWordsAndNoRemovedDevice() async throws {
    let window = try Window(), app = window.app
    defer { window.close() }
    var front = false
    app.connections.isInFront = { front }
    app.connections.accept(try list())
    app.connections.accept(try change(device("new", connected: false, seen: false)))
    try await Task.sleep(for: .milliseconds(120))
    app.connections.accept(try change(device("new")))
    app.connections.accept(try change(device("gone", "Lost phone")))
    try await Task.sleep(for: .milliseconds(60))
    app.connections.accept(try value(#"{"type":"clientRemoved","payload":{"sessionId":"gone"}}"#))
    front = true
    NotificationCenter.default.post(name: NSApplication.didBecomeActiveNotification, object: nil)
    for _ in 0..<50 where app.workspace.deviceNote.isEmpty { try await Task.sleep(for: .milliseconds(10)) }
    #expect(app.workspace.deviceNote == "Field phone is connected")
  }

  @Test func devicesWithOneNameAreToldApartInTheShortList() throws {
    let window = try Window(), app = window.app
    defer { window.close() }
    func twin(_ id: String, _ address: String) -> String {
      device(id).replacingOccurrences(of: #""deviceType":"desktop""#, with: #""deviceType":"mobile","os":"iOS","ipAddress":"\#(address)""#)
    }
    app.connections.accept(try list(twin("a", "192.168.1.20"), twin("b", "192.168.1.21")))
    let details = app.workspace.connectionsMenu().items.prefix(2).compactMap { ($0 as? ChatMenuItem)?.detail }
    #expect(details.count == 2 && details[0].contains("192.168.1.20") && details[1].contains("192.168.1.21"))
  }

  @Test func anEntryOfTheShortListOpensAndShowsOnlyItself() throws {
    let window = try Window(), app = window.app
    defer { window.close() }
    app.workspace.connected = true
    let all = (10..<30).map { device("d\($0)", "Phone \($0)") }
    app.connections.accept(try value(#"{"type":"snapshot","payload":{"pairingLinks":[],"clientSessions":[\#(all.joined(separator: ","))]}}"#))
    let settings = Settings(app.workspace)
    settings.frame.size = SettingsWindow.initialSize
    let holder = SheetWindow(settings)
    settings.select(.computers)
    settings.showConnection("d10")
    settings.showConnection("d29")
    #expect(!holder.isVisible)
    let open = lookViews(settings).compactMap { $0 as? NSButton }.filter { $0.title == "Hide details" }
    #expect(open.map { $0.accessibilityLabel() } == ["Hide details Phone 29"])
    let button = try #require(open.first)
    #expect(button.visibleRect.height > 0)
  }

  @Test func deviceAlertsStopWhenEveryAlertIsOff() {
    var choices = Preferences()
    #expect(choices.showsAlerts)
    for kind in AttentionKind.allCases { choices.setAlertMode(.off, for: kind) }
    #expect(!choices.showsAlerts)
  }

  @Test func theFoxAppOfAListedComputerCountsOnce() throws {
    let window = try Window(), app = window.app
    defer { window.close() }
    app.connections.accept(try list(device("laptop", "Fox on Laptop")))
    #expect(app.connections.count == 1)
    app.computers.append(Computer(Destination(base: try #require(URL(string: "http://192.0.2.9:3773")), environmentID: "laptop-id", local: false), name: "Laptop"))
    #expect(app.connections.count == 0 && app.connections.entries.map(\.id) == ["laptop-id"])
  }

  @Test func theMenuBarListEndsWithTheNumberOfDevices() throws {
    let window = try Window(), app = window.app
    defer { window.close() }
    var opened = 0
    let alerts = AlertsList(app.workspace) { _ in }
    alerts.openConnections = { opened += 1 }
    alerts.refresh()
    #expect(alerts.connections.isHidden)
    app.connections.accept(try list(device("a"), device("b", connected: false)))
    alerts.refresh()
    #expect(!alerts.connections.isHidden && alerts.connections.title == "1 device connected")
    alerts.connections.performClick(nil)
    #expect(opened == 1)
  }
}

@Suite(.serialized) @MainActor struct ConnectionsPageTests {
  private func access(_ more: String = "") throws -> JSONValue {
    try JSONDecoder().decode(JSONValue.self, from: Data(#"""
      {"type":"snapshot","payload":{"pairingLinks":[],"clientSessions":[
        {"sessionId":"own","client":{"label":"Studio Mac","os":"macOS"},"proofKeyThumbprint":"own-key","connected":true,"current":true},
        {"sessionId":"own-old","client":{"label":"Studio Mac","os":"macOS"},"proofKeyThumbprint":"own-key","connected":false,"current":false},
        {"sessionId":"phone","client":{"label":"Field phone","deviceType":"mobile","os":"iOS","ipAddress":"192.168.1.20"},"scopes":["orchestration:read","orchestration:operate","terminal:operate"],"issuedAt":"2026-12-28T09:00:00Z","lastConnectedAt":"2026-12-30T10:00:00Z","connected":true,"route":"network","current":false},
        {"sessionId":"tool","client":{"label":"Notes","deviceType":"bot"},"connected":false,"current":false}]}}
      """#.utf8))
  }
  private func calls(_ fixture: SettingsPagesFixture, _ method: String) async -> [JSONValue] {
    await fixture.host.requests(method).map { .object($0) }
  }

  @Test func thePageListsEveryKindAndLeavesThisAppOut() async throws {
    let fixture = try SettingsPagesFixture(changes: ["subscribeAuthAccess": try access()])
    await fixture.open(.computers)
    let texts = fixture.texts
    for text in ["Phones, tablets and browsers", "Field phone", "Connected · Private network", "Other apps", "Notes", "Computers", "Field laptop", "Build server"] {
      #expect(texts.contains(text), "\(text)")
    }
    #expect(!fixture.views(NSButton.self).contains { $0.accessibilityLabel()?.hasPrefix("Remove") == true })
    try fixture.press("Details Studio Mac")
    #expect(!fixture.views(NSButton.self).contains { $0.accessibilityLabel() == "Remove computer Studio Mac" })
  }

  @Test func removingAsksOnceAndEndsTheDevice() async throws {
    let fixture = try SettingsPagesFixture(changes: ["subscribeAuthAccess": try access()])
    await fixture.open(.computers)
    try fixture.press("Details Field phone")
    #expect(fixture.texts.contains("Can use Fox here"))
    let window = SheetWindow(fixture.settings)
    try fixture.press("Remove Field phone")
    #expect(await calls(fixture, "auth.revoke").isEmpty)
    #expect(window.texts.contains("Remove Field phone?"))
    try window.press("Remove")
    for _ in 0..<100 where await calls(fixture, "auth.revoke").isEmpty { try await Task.sleep(for: .milliseconds(10)) }
    #expect(await calls(fixture, "auth.revoke") == [.object(["sessionId": .string("phone")])])
  }

  @Test func signingOutTheOthersKeepsEverySessionOfThisApp() async throws {
    let fixture = try SettingsPagesFixture(changes: ["subscribeAuthAccess": try access()])
    await fixture.open(.access)
    let window = SheetWindow(fixture.settings)
    try fixture.press("Sign out others every device but this one")
    try window.press("Sign out")
    for _ in 0..<100 where await calls(fixture, "auth.revoke").count < 2 { try await Task.sleep(for: .milliseconds(10)) }
    #expect(Set(await calls(fixture, "auth.revoke").compactMap { $0["sessionId"]?.string }) == ["phone", "tool"])
  }

  private func changed(_ old: String, _ new: String) throws -> JSONValue {
    let text = String(decoding: try JSONEncoder().encode(access()), as: UTF8.self)
    #expect(text.contains(old))
    return try JSONDecoder().decode(JSONValue.self, from: Data(text.replacingOccurrences(of: old, with: new).utf8))
  }
  private let trusted = #""connectDevices":[{"proofKeyThumbprint":"far-key","verificationCode":"ABCD-EFGH","client":{"label":"Lost phone","deviceType":"mobile","os":"iOS"},"approvedAt":"2026-12-20T09:00:00.000Z"}],"pairingLinks""#

  @Test func signingOutGoesOnWhenOneDeviceIsGoneAlready() async throws {
    let fixture = try SettingsPagesFixture(changes: ["subscribeAuthAccess": try access()])
    await fixture.open(.access)
    let window = SheetWindow(fixture.settings)
    await fixture.host.failNext("auth.revoke")
    try fixture.press("Sign out others every device but this one")
    try window.press("Sign out")
    for _ in 0..<100 where await calls(fixture, "auth.revoke").count < 2 { try await Task.sleep(for: .milliseconds(10)) }
    #expect(await calls(fixture, "auth.revoke").count == 2)
  }

  @Test func signingOutReachesADeviceThatPairedAfterThePageOpened() async throws {
    let fixture = try SettingsPagesFixture(changes: ["subscribeAuthAccess": try access()])
    await fixture.open(.access)
    let window = SheetWindow(fixture.settings)
    try fixture.press("Sign out others every device but this one")
    await fixture.host.answer("subscribeAuthAccess", with: try changed(#""sessionId":"phone""#, #""sessionId":"later""#))
    try window.press("Sign out")
    for _ in 0..<100 where await calls(fixture, "auth.revoke").count < 2 { try await Task.sleep(for: .milliseconds(10)) }
    #expect(Set(await calls(fixture, "auth.revoke").compactMap { $0["sessionId"]?.string }) == ["later", "tool"])
  }

  @Test func usedLinksLeaveTheOpenPage() async throws {
    let fixture = try SettingsPagesFixture(changes: ["subscribeAuthAccess":
      try changed(#""pairingLinks":[]"#, #""pairingLinks":[{"id":"link","label":"Kitchen tablet"}]"#)])
    await fixture.open(.access)
    #expect(fixture.texts.contains("Kitchen tablet"))
    await fixture.host.answer("subscribeAuthAccess", with: try access())
    for _ in 0..<300 where fixture.texts.contains("Kitchen tablet") { try await Task.sleep(for: .milliseconds(10)) }
    #expect(!fixture.texts.contains("Kitchen tablet"))
  }

  @Test func aTrustedDeviceThatIsAwayCanBeRemovedAndIsSignedOutToo() async throws {
    let fixture = try SettingsPagesFixture(changes: ["subscribeAuthAccess": try changed(#""pairingLinks""#, trusted)])
    await fixture.open(.computers)
    #expect(fixture.texts.contains("Lost phone") && fixture.texts.contains("Can connect"))
    try fixture.press("Details Lost phone")
    let window = SheetWindow(fixture.settings)
    try fixture.press("Remove Lost phone")
    try window.press("Remove")
    for _ in 0..<100 where await calls(fixture, "auth.revokeDevice").isEmpty { try await Task.sleep(for: .milliseconds(10)) }
    #expect(await calls(fixture, "auth.revokeDevice") == [.object(["proofKeyThumbprint": .string("far-key")])])
    await fixture.open(.access)
    try fixture.press("Sign out others every device but this one")
    try window.press("Sign out")
    for _ in 0..<100 where await calls(fixture, "auth.revoke").count < 2 { try await Task.sleep(for: .milliseconds(10)) }
    #expect(await calls(fixture, "auth.revokeDevice").count == 2)
  }

  @Test(arguments: [(false, true), (true, false), (nil, true)])
  func theQuestionSaysWhenADeviceCanSignBackIn(asks: Bool?, warns: Bool) async throws {
    let words = "sign back in through Fox Connect, because approval is off."
    let lists = ["Lost phone": try changed(#""pairingLinks""#, trusted),
      "Field phone": try changed(#""sessionId":"phone""#, #""sessionId":"phone","subject":"cloud-connect""#)]
    for (name, list) in lists {
      let fixture = try SettingsPagesFixture(changes: ["subscribeAuthAccess": list],
        settings: asks.map { ["requireConnectDeviceApproval": .bool($0)] } ?? [:])
      await fixture.open(.computers)
      try fixture.press("Details " + name)
      let window = SheetWindow(fixture.settings)
      try fixture.press("Remove " + name)
      #expect(window.texts.contains { $0.contains(words) } == warns, "\(name)")
      #expect(window.texts.contains { $0.contains("must pair again") } != warns, "\(name)")
      await fixture.open(.access)
      let other = SheetWindow(fixture.settings)
      try fixture.press("Sign out others every device but this one")
      #expect(other.texts.contains { $0.contains(words) } == warns, "\(name)")
    }
  }

  @Test func aDeviceThatPairedWithALinkMustPairAgain() async throws {
    let fixture = try SettingsPagesFixture(changes: ["subscribeAuthAccess": try access()], settings: ["requireConnectDeviceApproval": .bool(false)])
    await fixture.open(.computers)
    try fixture.press("Details Field phone")
    let window = SheetWindow(fixture.settings)
    try fixture.press("Remove Field phone")
    #expect(window.texts.contains("It is disconnected now and must pair again."))
  }

  @Test func devicesWithOneNameAreToldApartInTheRowAndInTheQuestion() async throws {
    let fixture = try SettingsPagesFixture(changes: ["subscribeAuthAccess": try JSONDecoder().decode(JSONValue.self, from: Data(#"""
      {"type":"snapshot","payload":{"pairingLinks":[],"clientSessions":[
        {"sessionId":"a","client":{"label":"iPhone","deviceType":"mobile","os":"iOS","ipAddress":"192.168.1.20"},"issuedAt":"2026-12-28T09:00:00Z","connected":false,"current":false},
        {"sessionId":"b","client":{"label":"iPhone","deviceType":"mobile","os":"iOS","ipAddress":"192.168.1.21"},"issuedAt":"2026-12-28T09:00:00Z","connected":false,"current":false}]}}
      """#.utf8))])
    await fixture.open(.computers)
    #expect(fixture.texts.contains { $0.contains("192.168.1.20") } && fixture.texts.contains { $0.contains("192.168.1.21") })
    let details = try #require(fixture.views(NSButton.self).first { $0.accessibilityLabel()?.contains("192.168.1.21") == true })
    details.performClick(nil)
    let window = SheetWindow(fixture.settings)
    try #require(fixture.views(NSButton.self).first { $0.accessibilityLabel()?.hasPrefix("Remove iPhone") == true }).performClick(nil)
    #expect(window.texts.contains { $0.contains("iPhone") && $0.contains("192.168.1.21") })
  }

  @Test func anotherMacWithFoxIsNoPhone() async throws {
    let fixture = try SettingsPagesFixture(changes: ["subscribeAuthAccess":
      try changed(#""label":"Notes""#, #""label":"Fox Native""#).replacing(#""bot""#, #""desktop","os":"macOS""#)])
    await fixture.open(.computers)
    #expect(fixture.texts.contains("Fox on other computers") && fixture.texts.contains("Fox app on macOS"))
  }

  @Test(arguments: [("removed", "It no longer knows this computer. Pair again."),
    ("other_version", "The two Fox versions do not match. Update both.")])
  func aComputerOfThisWindowSaysWhyItCannotShareWork(status: String, words: String) async throws {
    let fixture = try SettingsPagesFixture(changes: ["subscribeAuthAccess": try access(), "pairing.subscribe": .object(["computers": .array([
      .object(["environmentId": .string("current"), "label": .string("Studio Mac"), "status": .string(status), "access": .string("workers")])])])])
    await fixture.open(.computers)
    #expect(fixture.texts.contains(words))
  }

  @Test func oldWordsAndLinksLeadToThePage() {
    #expect(Settings.Page.access.sidebarPage == .computers && Settings.pages.contains(.access))
    #expect(Settings.Page.computers.route == "connections" && Settings.Page.access.route == "access")
    let settings = Settings(Workspace(FixtureServer(sample: true), Preferences(), Tabs(), live: false))
    for word in ["computers", "devices", "clients", "phone", "revoke", "Sharing & access", "paired"] {
      settings.search.stringValue = word
      #expect(settings.visiblePages.contains(.computers), "\(word)")
    }
  }
}

@Suite(.serialized) @MainActor struct ControlOfThisMacTests {
  @Test(arguments: [true, false]) func thePageAsksInPlainWordsOnThisMac(local: Bool) async throws {
    let suite = "FoxControlTests." + UUID().uuidString
    let defaults = try #require(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    let host = ProjectSettingsTestHost(settings: ["enableComputerControl": .bool(true)], configuration: [
      "computerControl.status": .object(["approved": .bool(false), "availability": .string("ready"), "platform": .string("darwin")]),
      "computerControl.turnOn": .object([:]), "server.discoverSourceControl": .object([:])])
    let app = Application(server: host, live: false,
      destination: Destination(base: try #require(URL(string: "http://127.0.0.1:9")), environmentID: "home", local: local), defaults: defaults)
    defer { app.main.close() }
    app.workspace.connected = true
    app.workspace.permissions = ["settings:write"]
    let settings = Settings(app.workspace)
    settings.frame.size = SettingsWindow.initialSize
    guard !app.runsInTheAppSandbox else {
      #expect(!settings.visiblePages.contains(.permissions), "The App Store sandbox cannot control this Mac")
      return
    }
    settings.select(.permissions)
    func texts() -> [String] { lookViews(settings).compactMap { ($0 as? NSTextField)?.stringValue } }
    let wanted = local ? "Fox may not use this Mac yet" : "Needs your answer in the desktop app"
    for _ in 0..<200 where !texts().contains(wanted) { try await Task.sleep(for: .milliseconds(10)) }
    #expect(texts().contains(wanted))
    let button = try #require(lookViews(settings).compactMap { $0 as? NSButton }
      .first { $0.accessibilityLabel() == (local ? "Allow" : "Ask in the desktop app") + " computer control" })
    button.performClick(nil)
    for _ in 0..<200 where await host.requests("computerControl.turnOn").isEmpty { try await Task.sleep(for: .milliseconds(10)) }
    #expect(await host.requests("computerControl.turnOn").count == 1)
  }
}

extension JSONValue {
  fileprivate func replacing(_ old: String, _ new: String) throws -> JSONValue {
    let text = String(decoding: try JSONEncoder().encode(self), as: UTF8.self)
    return try JSONDecoder().decode(JSONValue.self, from: Data(text.replacingOccurrences(of: old, with: new).utf8))
  }
}

/// Holds a sheet without showing it.
@MainActor class SheetWindow: NSWindow {
  private var held: NSWindow?
  private var ended: ((NSApplication.ModalResponse) -> Void)?
  init(_ view: NSView) {
    super.init(contentRect: view.frame, styleMask: [.titled], backing: .buffered, defer: true)
    isReleasedWhenClosed = false
    contentView = view
  }
  override var attachedSheet: NSWindow? { held }
  override func beginSheet(_ sheet: NSWindow, completionHandler: ((NSApplication.ModalResponse) -> Void)? = nil) {
    held = sheet
    ended = completionHandler
  }
  override func endSheet(_ sheet: NSWindow) { endSheet(sheet, returnCode: .stop) }
  override func endSheet(_ sheet: NSWindow, returnCode: NSApplication.ModalResponse) {
    held = nil
    let ended = ended
    self.ended = nil
    ended?(returnCode)
  }

  private func all(_ view: NSView?) -> [NSView] { view.map { [$0] + $0.subviews.flatMap(all) } ?? [] }
  var written: [String] { all(held?.contentView).compactMap { ($0 as? NSTextView)?.string } }
  var texts: [String] { all(held?.contentView).compactMap { ($0 as? NSTextField)?.stringValue } }
  func press(_ title: String) throws {
    try #require(all(held?.contentView).compactMap { $0 as? NSButton }.first { $0.title == title || $0.accessibilityLabel() == title }).performClick(nil)
    held = nil
  }
}
