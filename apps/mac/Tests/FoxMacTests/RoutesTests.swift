import AppKit
import CryptoKit
import Foundation
import Testing

@testable import FoxKit
@testable import FoxMac

private actor Grants: WorkspaceKeyStore {
  private var saved = [String: Data]()
  private func key(_ base: URL, _ id: String) -> String { base.absoluteString + "#" + id }
  func load(base: URL, environmentID: String) -> Data? { saved[key(base, environmentID)] }
  func save(_ value: Data?, base: URL, environmentID: String) { saved[key(base, environmentID)] = value }
  func workspaceKey(_ destination: Destination) -> SymmetricKey { SymmetricKey(size: .bits256) }
  func grant(_ bases: URL..., id: String = "computer-b") throws {
    for base in bases {
      saved[key(base, id)] = try JSONEncoder().encode(
        SessionGrant(token: "fixture", expires: .distantFuture, signingKey: nil, renewable: false))
    }
  }
  func has(_ base: URL, id: String = "computer-b") -> Bool { saved[key(base, id)] != nil }
}

/// Accepts a connection and never answers, like an address in another network.
private final class SilentAddress {
  private let socket = Darwin.socket(AF_INET, SOCK_STREAM, 0)
  let base: URL
  init() throws {
    var address = sockaddr_in()
    address.sin_family = sa_family_t(AF_INET)
    address.sin_addr.s_addr = inet_addr("127.0.0.1")
    var size = socklen_t(MemoryLayout<sockaddr_in>.size)
    let number = socket
    let port = withUnsafeMutablePointer(to: &address) {
      $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { pointer -> Bool in
        bind(number, pointer, size) == 0 && listen(number, 8) == 0 && getsockname(number, pointer, &size) == 0
      }
    } ? UInt16(bigEndian: address.sin_port) : 0
    base = try #require(port == 0 ? nil : URL(string: "http://127.0.0.1:\(port)"))
  }
  deinit { Darwin.close(socket) }
}

private func eventually(_ what: Comment, _ check: @MainActor () async throws -> Bool) async throws {
  for _ in 0..<200 {
    if try await check() { return }
    try await Task.sleep(for: .milliseconds(50))
  }
  Issue.record(what)
}

extension ComputerServer {
  /// A second address of the same computer.
  fileprivate var other: URL { URL(string: "http://localhost:\(base.port!)")! }
  fileprivate func link(_ base: URL? = nil) -> URL { URL(string: (base ?? self.base).absoluteString + "/pair#token=fixture")! }
}

private let model = FoxModel(instanceId: "codex", model: "gpt-5.6-sol")
private let dead = URL(string: "http://127.0.0.1:9")!

@Suite struct RouteOrderTests {
  private func url(_ text: String) -> URL { URL(string: text)! }

  @Test(arguments: [("http://localhost:3773", RouteKind.here), ("http://192.168.1.20:3773", .lan), ("http://studio.local", .lan),
    ("https://studio.tail1.ts.net", .tailscale), ("http://100.101.1.2:3773", .vpn), ("http://[fd7a:115c:a1e0::1]:3773", .tailscale),
    ("http://[fd00::1]", .lan), ("https://fox.example.com", .other), ("http://172.40.0.1", .other)])
  func anAddressHasAKind(text: String, kind: RouteKind) { #expect(RouteKind(url(text)) == kind) }

  @Test func aNewAddressGoesBeforeItsKindAndASavedOneStays() {
    let lan = url("http://192.168.1.20:3773"), away = url("https://fox.example.com"), tail = url("https://studio.tail1.ts.net")
    #expect(RouteKind.adding(tail, to: [lan, away]) == [lan, tail, away])
    #expect(RouteKind.adding(url("http://192.168.1.30:3773"), to: [lan, away]).first?.host == "192.168.1.30")
    #expect(RouteKind.adding(url("https://FOX.example.com:443/"), to: [lan, away]).count == 2)
  }

  @Test @MainActor func recordsFromBeforeKeepTheirAddress() throws {
    let record = try JSONDecoder().decode(ComputerRecord.self, from: Data(#"{"environmentID":"b","name":"Laptop"}"#.utf8))
    #expect(record.routes == nil)
    let suite = "FoxRoutesTests." + UUID().uuidString, defaults = try #require(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    let peer = Destination(base: dead, environmentID: "b", local: false)
    #expect(Application.startRoutes(of: peer, in: defaults) == [dead])
    var changed = record
    changed.routes = [url("https://fox.example.com"), url("http://192.168.1.20:3773"), dead]
    defaults.set(try JSONEncoder().encode([changed]), forKey: "computers")
    #expect(Application.startRoutes(of: peer, in: defaults) == [url("https://fox.example.com"), dead], "An address that nobody allowed is left out")
  }

  @Test func aRelayAddressThatIsRefusedSaysWhy() {
    let frame = #"{"_tag":"Exit","requestId":"1","exit":{"_tag":"Failure","cause":[{"_tag":"Fail","error":{"_tag":"PairingError","reason":"relay_address"}}]}}"#
    #expect(requestFailure(Data(frame.utf8)) == .rejected("Enter an address that starts with https://."))
  }
}

@Suite(.serialized, .enabled(if: ComputerServer.node != nil)) @MainActor struct RoutesTests {
  private func open(_ routes: [URL], _ store: Grants) async throws -> RemoteServer {
    let server = try RemoteServer(routes: routes, model: model, expectedEnvironmentID: "computer-b", store: store)
    _ = try await Application.waitUntilReady(server)
    return server
  }

  @Test(.timeLimit(.minutes(1))) func thePreferredAddressIsUsedWhenItAnswers() async throws {
    let b = try await ComputerServer("computer-b", "Laptop"), store = Grants()
    defer { b.stop() }
    try await store.grant(b.base, b.other)
    #expect(await (try open([b.other, b.base], store)).routeState() == RouteState(active: b.other))
    #expect(await (try open([b.base, b.other], store)).routeState() == RouteState(active: b.base))
  }

  @Test(.timeLimit(.minutes(1))) func aDeadOrSilentAddressLeavesTheNextOne() async throws {
    let b = try await ComputerServer("computer-b", "Laptop"), store = Grants(), silent = try SilentAddress()
    defer { b.stop() }
    try await store.grant(dead, silent.base, b.base)
    #expect(await (try open([dead, b.base], store)).routeState().active == b.base)
    let began = ContinuousClock.now
    #expect(await (try open([silent.base, b.base], store)).routeState().active == b.base)
    #expect(began.duration(to: .now) < .seconds(6), "A silent address must not hold the connection")
  }

  @Test(.timeLimit(.minutes(1))) func anotherComputerAtASavedAddressIsPassedOver() async throws {
    let a = try await ComputerServer("computer-a", "Studio"), b = try await ComputerServer("computer-b", "Laptop"), store = Grants()
    defer { a.stop(); b.stop() }
    try await store.grant(a.base, b.base)
    #expect(await (try open([a.base, b.base], store)).routeState() == RouteState(active: b.base))
  }

  @Test(.timeLimit(.minutes(1))) func aRefusedAddressIsNamedAndTheOtherOneWorks() async throws {
    let b = try await ComputerServer("computer-b", "Laptop"), store = Grants()
    defer { b.stop() }
    try await store.grant(b.other)
    #expect(await (try open([b.base, b.other], store)).routeState() == RouteState(active: b.other, refused: [b.base]))
    await #expect(throws: FoxClientError.needsPairing) { _ = try await open([b.base, b.other], Grants()) }
  }

  // MARK: The window

  @MainActor private final class Window {
    let app: Application, store = Grants(), defaults: UserDefaults
    private let suite = "FoxRoutesTests." + UUID().uuidString
    init() throws {
      NSApplication.shared.setActivationPolicy(.prohibited)
      defaults = try #require(UserDefaults(suiteName: suite))
      app = Application(server: FixtureServer(sample: true), live: false,
        destination: Destination(base: dead, environmentID: "home", local: false), defaults: defaults)
      app.pairedSessionStore = store
      app.workspace.connected = true
    }
    func add(_ server: ComputerServer) async throws -> Computer {
      try await app.pairComputer(server.link())
      let computer = try #require(app.computers.first)
      try await eventually("connected") { computer.facts.connected && self.app.routeStates["computer-b"]?.active != nil }
      return computer
    }
    func close() {
      app.computers.forEach { $0.detach() }
      app.main.close()
      defaults.removePersistentDomain(forName: suite)
    }
  }

  @Test(.timeLimit(.minutes(1))) func aSecondAddressIsPairedKeptAndUsedWithoutLeavingTheComputer() async throws {
    let b = try await ComputerServer("computer-b", "Laptop"), window = try Window(), app = window.app
    defer { b.stop(); window.close() }
    let laptop = try await window.add(b), raw = try #require(laptop.raw)
    #expect(app.routes(of: "computer-b") == [b.base])
    try await app.addRoute(b.link(b.other), to: "computer-b")
    #expect(app.routes(of: "computer-b") == [b.other, b.base])
    #expect(await window.store.has(b.other))
    #expect(app.computers.first === laptop && laptop.raw === raw && laptop.facts.connected)
    await raw.link.cut()
    try await eventually("first address") { app.routeStates["computer-b"]?.active == b.other }
    #expect(laptop.facts.destination?.base == b.other && app.address(of: "computer-b") == b.other)
    #expect(app.computerRecords.first { $0.environmentID == "computer-b" }?.routes == [b.other, b.base], "Kept for the next start")
  }

  @Test(.timeLimit(.minutes(1))) func aLinkOfAnotherComputerIsNotSpent() async throws {
    let b = try await ComputerServer("computer-b", "Laptop"), c = try await ComputerServer("computer-c", "Cabin"), window = try Window()
    defer { b.stop(); c.stop(); window.close() }
    _ = try await window.add(b)
    await #expect(throws: FoxClientError.rejected("That address reaches a different computer. Add that one by itself.")) {
      try await window.app.addRoute(c.link(), to: "computer-b")
    }
    #expect(try await c.requests("oauth.token").isEmpty)
    #expect(window.app.routes(of: "computer-b") == [b.base])
  }

  @Test(.timeLimit(.minutes(1))) func orderAndRemovalHoldAndALostAddressMovesTheConnection() async throws {
    let b = try await ComputerServer("computer-b", "Laptop"), window = try Window(), app = window.app
    defer { b.stop(); window.close() }
    let laptop = try await window.add(b)
    try await app.addRoute(b.link(b.other), to: "computer-b")
    await app.moveRouteUp(b.base, of: "computer-b")
    #expect(app.routes(of: "computer-b") == [b.base, b.other])
    await app.removeRoute(b.base, of: "computer-b")
    #expect(app.routes(of: "computer-b") == [b.other])
    #expect(await !window.store.has(b.base))
    try await eventually("the other address") { app.routeStates["computer-b"]?.active == b.other && laptop.facts.connected }
    await app.removeRoute(b.other, of: "computer-b")
    #expect(app.routes(of: "computer-b") == [b.other], "The last address stays")
  }

  @Test(.timeLimit(.minutes(1))) func pairingAKnownComputerAgainKeepsItsOtherAddressAndRemovingItEndsAll() async throws {
    let b = try await ComputerServer("computer-b", "Laptop"), window = try Window(), app = window.app
    defer { b.stop(); window.close() }
    _ = try await window.add(b)
    try await app.pairComputer(b.link(b.other))
    #expect(app.routes(of: "computer-b") == [b.other, b.base])
    try await eventually("both grants") { await window.store.has(b.base) && app.computers.first?.facts.connected == true }
    app.forgetComputer("computer-b")
    try await eventually("no grant left") { let (one, two) = (await window.store.has(b.base), await window.store.has(b.other)); return !one && !two }
    #expect(app.record(for: "computer-b") == nil && app.routes(of: "computer-b").isEmpty)
  }

  @Test(.timeLimit(.minutes(1))) func thePageListsTheAddressesAndAddsOne() async throws {
    let b = try await ComputerServer("computer-b", "Laptop"), window = try Window(), app = window.app
    defer { b.stop(); window.close() }
    _ = try await window.add(b)
    let settings = Settings(app.workspace)
    settings.frame.size = SettingsWindow.initialSize
    let sheet = SheetWindow(settings)
    settings.select(.computers)
    func texts() -> [String] { lookViews(settings).compactMap { ($0 as? NSTextField)?.stringValue } }
    func button(_ label: String) -> NSButton? { lookViews(settings).compactMap { $0 as? NSButton }.first { $0.accessibilityLabel() == label } }
    #expect(button("Add route Laptop") == nil, "Only in the details")
    settings.showConnection("computer-b")
    #expect(!texts().contains("Fox uses the first one that answers."))
    try #require(button("Add route Laptop")).performClick(nil)
    let form = try #require(sheet.attachedSheet?.contentView)
    let field = try #require(lookViews(form).compactMap { $0 as? NSTextField }.first { $0.isEditable })
    #expect(field.accessibilityLabel() == "Pairing link")
    func submit() throws {
      try #require(lookViews(form).compactMap { $0 as? NSButton }.first { $0.title == "Add route" }).performClick(nil)
    }
    field.stringValue = "http://localhost:1/nothing"
    try submit()
    #expect(sheet.texts.contains("Check the server address and pairing link."))
    field.stringValue = b.link(b.other).absoluteString
    try submit()
    try await eventually("added") { app.routes(of: "computer-b").count == 2 && sheet.attachedSheet == nil }
    settings.redrawHostPage()
    #expect(texts().contains("Fox uses the first one that answers.") && texts().contains("This device"))
    #expect(texts().contains(b.base.absoluteString + " · In use"))
    try #require(button("Move up This device, " + b.base.absoluteString)).performClick(nil)
    try await eventually("moved") { app.routes(of: "computer-b").first == b.base }
    settings.redrawHostPage()
    app.routeStates["computer-b"]?.refused = [b.other]
    settings.redrawHostPage()
    #expect(texts().contains("The host refused this device's sign-in. Pair this address again with Add route."))
    try #require(button("Remove This device, " + b.other.absoluteString)).performClick(nil)
    #expect(app.routes(of: "computer-b").count == 2 && sheet.texts.contains("Remove the route This device?"))
    try sheet.press("Remove")
    try await eventually("removed") { app.routes(of: "computer-b") == [b.base] }
  }

  @Test func thisMacHasNoAddressToChoose() throws {
    let suite = "FoxRoutesTests." + UUID().uuidString, defaults = try #require(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    let app = Application(server: FixtureServer(sample: true), live: false,
      destination: Destination(base: dead, environmentID: "home", local: true), defaults: defaults)
    defer { app.main.close() }
    app.pairedSessionStore = Grants()
    #expect(!app.keepsRoutes("home"))
  }
}

@Suite(.serialized) @MainActor struct RelayRowsTests {
  private func fixture(_ relay: String, computers: Int = 1) async throws -> SettingsPagesFixture {
    let pairs = (0..<computers).map { #"{"environmentId":"far-\#($0)","label":"Cabin","os":"linux","status":"off","access":"memory","theirAccess":"memory"}"# }
    let answer = try JSONDecoder().decode(JSONValue.self, from: Data(#"{"step":{"step":"idle"},"computers":[\#(pairs.joined(separator: ","))],"relay":\#(relay)}"#.utf8))
    let fixture = try SettingsPagesFixture(changes: ["pairing.subscribe": answer, "pairing.setRelay": .object([:])])
    await fixture.open(.computers)
    #expect(!fixture.texts.contains(title), "Only in the details of this computer")
    fixture.settings.showConnection("current")
    return fixture
  }
  private func relay(_ on: Bool, _ state: String = "off", word: Bool = false, more: String = "") -> String {
    #"{"on":\#(on),"address":"https://relay.example","hasWord":\#(word),"state":"\#(state)","until":null\#(more)}"#
  }
  private let title = "Reach my computers from anywhere"
  private func sent(_ fixture: SettingsPagesFixture) async throws -> [String: JSONValue] {
    for _ in 0..<200 where await fixture.host.requests("pairing.setRelay").isEmpty { try await Task.sleep(for: .milliseconds(10)) }
    return try #require(await fixture.host.requests("pairing.setRelay").last)
  }

  @Test func theSwitchTurnsTheRelayOnAndOff() async throws {
    for on in [false, true] {
      let fixture = try await fixture(relay(on, on ? "connected" : "off", word: on))
      #expect(fixture.texts.contains(title) && fixture.texts.contains("Connected.") == on)
      #expect(!fixture.texts.contains("Invite word"))
      let toggle = try #require(fixture.views(SettingsSwitch.self).first { $0.accessibilityLabel() == title })
      _ = toggle.accessibilityPerformPress()
      #expect(try await sent(fixture) == ["on": .bool(!on)])
    }
  }

  @Test func aRelayForInvitedPeopleAsksForTheWord() async throws {
    let fixture = try await fixture(relay(true, "word_needed"))
    #expect(fixture.texts.contains("The relay is for invited people. Enter your invite word."))
    let sheet = SheetWindow(fixture.settings)
    try fixture.press("Enter… Invite word")
    let form = try #require(sheet.attachedSheet?.contentView)
    let field = try #require(lookViews(form).compactMap { $0 as? NSSecureTextField }.first)
    field.stringValue = " sample word "
    try sheet.press("Save")
    #expect(try await sent(fixture) == ["word": .string("sample word")])
  }

  @Test func theAddressIsUnderAdvanced() async throws {
    let fixture = try await fixture(relay(true, "connected", word: true))
    #expect(!fixture.texts.contains("Relay address"))
    fixture.settings.hostState.open.insert(Settings.Page.computers.rawValue + "|relay")
    fixture.settings.redrawHostPage()
    let field = try #require(fixture.views(SettingsField.self).first { $0.accessibilityLabel() == "Relay address" })
    #expect(field.stringValue == "https://relay.example")
    field.stringValue = "https://other.example"
    field.controlTextDidEndEditing(Notification(name: NSControl.textDidEndEditingNotification))
    #expect(try await sent(fixture) == ["address": .string("https://other.example")])
  }

  @Test func withoutAnotherComputerTheRelayShowsOnlyWhenAPhoneCanUseIt() async throws {
    #expect(!(try await fixture(relay(false), computers: 0)).texts.contains(title))
    let ready = try await fixture(relay(true, more: #","browserPage":true"#), computers: 0)
    #expect(ready.texts.contains("Ready. Fox connects to the relay when you open a chat on another device."))
    #expect(ready.texts.contains("Only for a relay that is by invitation. You can add it later."))
    #expect(!(try await fixture("null")).texts.contains(title), "A server from before the relay")
  }
}
