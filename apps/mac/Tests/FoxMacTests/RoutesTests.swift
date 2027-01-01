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

extension Link {
  fileprivate var restingForTest: [URL] { routes.filter { rests($0) }.map(\.base) }
}

private let model = FoxModel(instanceId: "codex", model: "gpt-5.6-sol")
private let dead = URL(string: "http://127.0.0.1:9")!

@Suite struct RouteOrderTests {
  private func url(_ text: String) -> URL { URL(string: text)! }

  @Test(arguments: [("http://localhost:3773", RouteKind.here), ("http://192.168.1.20:3773", .lan), ("http://studio.local", .lan),
    ("https://studio.tail1.ts.net", .tailscale), ("http://100.101.1.2:3773", .vpn), ("http://[fd7a:115c:a1e0::1]:3773", .tailscale),
    ("http://[fd00::1]", .lan), ("https://fox.example.com", .other), ("http://172.40.0.1", .other)])
  func anAddressHasAKind(text: String, kind: RouteKind) { #expect(RouteKind(url(text)) == kind) }

  @Test func theNewestPairingComesFirstAndASavedOneIsNotDoubled() {
    let lan = url("http://192.168.1.20:3773"), away = url("https://fox.example.com"), tail = url("https://studio.tail1.ts.net")
    #expect(RouteKind.adding(tail, to: [lan, away]) == [tail, lan, away])
    #expect(RouteKind.adding(url("https://FOX.example.com:443/"), to: [lan, away]).count == 2)
  }

  @Test func anAddressAndACodeMakeALink() throws {
    #expect(try routeLink("https://fox.example.com", code: " ABCD ").absoluteString == "https://fox.example.com/pair#token=ABCD")
    #expect(try routeLink("fox.example.com", code: "ABCD").absoluteString == "https://fox.example.com/pair#token=ABCD")
    #expect(try routeLink("localhost:3773", code: "ABCD").absoluteString == "http://localhost:3773/pair#token=ABCD")
    #expect(try routeLink("https://fox.example.com/pair#token=LINK", code: "ABCD").absoluteString.hasSuffix("#token=LINK"))
    #expect(throws: FoxClientError.invalidEndpoint) { try routeLink("https://fox.example.com", code: "") }
    #expect(try routeLink("192.168.1.20:3773", code: "ABCD").absoluteString == "http://192.168.1.20:3773/pair#token=ABCD")
    for address in ["http://fox.example.com/pair#token=abc", "http://172.40.0.1:3773/pair#token=abc", "http://studio.tail1.ts.net/pair#token=abc"] {
      #expect(throws: FoxClientError.rejected("Enter an address that starts with https://.")) { try routeLink(address, code: "") }
    }
  }

  @Test(arguments: [("http://192.168.1.20:3773", true), ("http://10.0.0.4", true), ("http://172.16.0.9", true), ("http://100.101.1.2:3773", true),
    ("http://studio.local:3773", true), ("http://[fd7a:115c:a1e0::1]:3773", true), ("http://localhost:3773", true), ("https://fox.example.com", true),
    ("http://fox.example.com", false), ("http://8.8.8.8", false), ("http://172.40.0.1", false), ("http://100.128.0.1", false),
    ("http://192.168.1.20.example.com", false), ("http://[2001:db8::1]", false), ("http://user@192.168.1.20", false)])
  func withoutEncryptionOnlyPrivateAddressesAreTaken(text: String, taken: Bool) throws {
    #expect(Destination.allows(try #require(URLComponents(string: text))) == taken)
  }

  @Test func anAddressFromTheServerNeedsTheSameConsent() throws {
    let suite = "FoxRoutesTests." + UUID().uuidString, defaults = try #require(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    let lan = url("http://192.168.1.20:3773"), away = url("https://fox.example.com")
    #expect(PlainAddress.usable([lan], in: defaults) == nil)
    #expect(PlainAddress.usable([lan, away], in: defaults) == away)
    PlainAddress.accept(lan, in: defaults)
    #expect(PlainAddress.usable([lan, away], in: defaults) == lan)
  }

  @Test @MainActor func theSheetNamesALinkLikeItsField() {
    defer { NativeStrings.choice = nil }
    for language in ["de", "es", "fr", "ja", "ko", "pl", "pt-BR", "sv", "zh"] {
      NativeStrings.choice = language
      let term = NativeStrings.text("Pairing link").lowercased()
      for text in ["Address or pairing link", "Enter another address of this computer and a pairing code from it. A pairing link needs no code.",
        "Enter an address with a pairing code, or a pairing link."] {
        #expect(NativeStrings.text(text).lowercased().contains(term), "\(language): \(text)")
      }
    }
  }

  @Test @MainActor func theWindowsComputerPairedAgainAtANewAddressStartsThere() async throws {
    let suite = "FoxRoutesTests." + UUID().uuidString, defaults = try #require(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    let a = url("https://a.example.com"), b = url("https://b.example.com"), c = url("https://c.example.com"), store = Grants()
    try await store.grant(b, c)
    var record = ComputerRecord(environmentID: "computer-b")
    record.routes = [a, b]
    defaults.set(try JSONEncoder().encode([record]), forKey: "computers")
    await Application.keepPairing(c, of: "computer-b", known: [], store: store, in: defaults)
    let peer = Destination(base: c, environmentID: "computer-b", local: false)
    #expect(Application.startRoutes(of: peer, in: defaults) == [c, b], "An address without a sign-in is gone")
    defaults.removeObject(forKey: "computers")
    await Application.keepPairing(c, of: "computer-b", known: [Destination(base: b, environmentID: "computer-b", local: false)], store: store, in: defaults)
    #expect(Application.startRoutes(of: peer, in: defaults) == [c, b])
  }

  @Test @MainActor func linksOfTheWindowsComputerLeaveARemovedAddress() async throws {
    let suite = "FoxRoutesTests." + UUID().uuidString, defaults = try #require(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    let a = url("https://a.example.com"), b = url("https://b.example.com")
    let app = Application(server: FixtureServer(sample: true), live: false,
      destination: Destination(base: a, environmentID: "home", local: false), defaults: defaults)
    defer { app.main.close() }
    app.pairedSessionStore = Grants()
    app.changeRecord("home") { $0.routes = [a, b] }
    app.routeStates["home"] = RouteState(active: a)
    await app.removeRoute(a, of: "home")
    #expect(app.workspace.homeFacts.destination?.base == b)
    #expect(app.workspace.phoneRoutes(nil).local() == b)
    #expect(app.destination?.base == a, "Drafts stay where they are")
    try await (try #require(app.pairedSessionStore as? Grants)).grant(b)
    await app.forgetRoutes()
    #expect(app.routes(of: "home") == [a], "Signed out")
  }

  @Test @MainActor func theSearchFindsRoutesAndTheRelay() {
    for word in ["relay", "invite word", "anywhere"] {
      #expect(Settings.searchResults(word).contains { $0.title == "Reach my computers from anywhere" }, "\(word)")
    }
    #expect(Settings.searchResults("route").contains { $0.title == "Routes" })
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

  @Test(.timeLimit(.minutes(1))) func aRefusedCodeKeepsTheSignInThatWorks() async throws {
    let b = try await ComputerServer("computer-b", "Laptop"), store = Grants()
    defer { b.stop() }
    try await store.grant(b.base)
    let before = await store.load(base: b.base, environmentID: "computer-b")
    try await b.ask("trouble/used-code")
    await #expect(throws: FoxClientError.needsPairing) {
      _ = try await RemoteServer.pairRoute(b.link(), environmentID: "computer-b", store: store)
    }
    #expect(await store.load(base: b.base, environmentID: "computer-b") == before && before != nil)
  }

  @Test(.timeLimit(.minutes(1))) func anAddressWithoutAWebSocketIsNotOpen() async throws {
    let half = try await ComputerServer("computer-b", "Laptop"), b = try await ComputerServer("computer-b", "Laptop"), store = Grants()
    defer { half.stop(); b.stop() }
    try await half.ask("trouble/no-socket")
    try await store.grant(half.base, b.base)
    let server = try await open([half.base, b.base], store)
    #expect(await server.routeState().active == b.base)
    #expect(await server.link.link.restingForTest == [half.base], "It waits while the others are tried")
    await #expect(throws: FoxClientError.disconnected) {
      _ = try await RemoteServer.pairRoute(half.link(), environmentID: "computer-b", store: store)
    }
  }

  @Test(.timeLimit(.minutes(1))) func removingAnAddressDuringItsSignInLeavesTheOther() async throws {
    let slow = try await ComputerServer("computer-b", "Laptop"), b = try await ComputerServer("computer-b", "Laptop"), store = Grants()
    defer { slow.stop(); b.stop() }
    try await slow.ask("trouble/slow-ticket")
    try await store.grant(slow.base, b.base)
    let server = try RemoteServer(routes: [slow.base, b.base], model: model, expectedEnvironmentID: "computer-b", store: store)
    let ended = Task { () -> Bool in
      for await state in server.connection() {
        if state.isReady { return true }
        if state == .needsPairing { return false }
      }
      return false
    }
    try await Task.sleep(for: .milliseconds(700))
    #expect(try await server.changeRoutes([b.base], environmentID: "computer-b", store: store))
    #expect(await ended.value)
    #expect(await server.routeState() == RouteState(active: b.base))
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
    #expect(app.computers.first === laptop && laptop.raw === raw)
    try await eventually("The first address is used at once") { app.routeStates["computer-b"]?.active == b.other && laptop.facts.connected }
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
    try await eventually("The order counts at once") { app.routeStates["computer-b"]?.active == b.base && laptop.facts.connected }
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
    let fields = lookViews(form).compactMap { $0 as? NSTextField }.filter(\.isEditable)
    #expect(fields.map { $0.accessibilityLabel() } == ["Address or pairing link", "Pairing code"])
    func submit() throws {
      try #require(lookViews(form).compactMap { $0 as? NSButton }.first { $0.title == "Add route" }).performClick(nil)
    }
    fields[0].stringValue = b.other.absoluteString
    try submit()
    #expect(sheet.texts.contains("Enter an address with a pairing code, or a pairing link."))
    fields[0].stringValue = "http://localhost:1"
    fields[1].stringValue = "fixture"
    try submit()
    let silent = "This address does not answer. Check that the computer is on and that this Mac can reach it."
    try await eventually("says that nothing answers") { sheet.texts.contains(silent) }
    fields[0].stringValue = b.other.absoluteString
    try submit()
    try await eventually("added") { app.routes(of: "computer-b").count == 2 && sheet.attachedSheet == nil }
    #expect(button("Remove computer Laptop") != nil)
    #expect(texts().contains("Fox uses the first one that answers.") && texts().contains("This device"))
    try await eventually("in use") { settings.redrawHostPage(); return texts().contains(b.other.absoluteString + " · In use") }
    let announce = Settings.announceRoute
    defer { Settings.announceRoute = announce }
    var spoken = [String]()
    Settings.announceRoute = { spoken.append($1) }
    sheet.makeFirstResponder(try #require(button("Move up This device, " + b.base.absoluteString)))
    try #require(button("Move up This device, " + b.base.absoluteString)).performClick(nil)
    try await eventually("moved") { app.routes(of: "computer-b").first == b.base }
    try await eventually("The keyboard stays in the list") {
      (sheet.firstResponder as? NSButton)?.accessibilityLabel() == "Move up This device, " + b.other.absoluteString
    }
    #expect(spoken == ["This device is now route 1."])
    try await eventually("connected again") { app.routeStates["computer-b"]?.active == b.base }
    app.routeStates["computer-b"]?.refused = [b.other]
    settings.redrawHostPage()
    #expect(texts().contains("The host refused this device's sign-in. Pair this address again with Add route."))
    try #require(button("Remove This device, " + b.other.absoluteString)).performClick(nil)
    #expect(app.routes(of: "computer-b").count == 2 && sheet.texts.contains("Remove the route This device?"))
    try sheet.press("Remove")
    try await eventually("removed") { app.routes(of: "computer-b") == [b.base] }
  }

  @Test(.timeLimit(.minutes(1))) func aReportedAddressCanStartAddingARouteWithoutRetypingIt() async throws {
    let peer = try await ComputerServer("computer-b", "Laptop")
    let window = try Window()
    defer { peer.stop(); window.close() }
    _ = try await window.add(peer)
    let settings = Settings(window.app.workspace)
    let sheet = SheetWindow(settings)
    settings.select(.computers)
    let address = "https://laptop.example.test"
    func endpoint(_ url: String) -> JSONValue { .object(["httpBaseUrl": .string(url)]) }
    settings.hostState.answers[HostQuery("server.getConfig").key("computer-b")] = .object([
      "directEndpoints": .array([endpoint(address), endpoint(address + "/"), endpoint(peer.base.absoluteString), endpoint("http://public.example.test")]),
    ])
    settings.showConnection("computer-b")
    let suggested = lookViews(settings).compactMap { $0 as? NSButton }
      .filter { $0.accessibilityLabel() == "Add route laptop.example.test, " + address }
    #expect(suggested.count == 1)
    try #require(suggested.first).performClick(nil)
    let fields = lookViews(try #require(sheet.attachedSheet?.contentView)).compactMap { $0 as? NSTextField }
    #expect(fields.first { $0.accessibilityLabel() == "Address or pairing link" }?.stringValue == address)
    #expect(window.app.routes(of: "computer-b") == [peer.base])
  }

  @Test(.timeLimit(.minutes(1))) func aPairedComputerOffersDirectPairingForItsAdvertisedAddress() async throws {
    let peer = try await ComputerServer("computer-b", "Laptop")
    let window = try Window()
    defer { peer.stop(); window.close() }
    _ = try await window.add(peer)
    let settings = Settings(window.app.workspace)
    settings.select(.computers)
    let sheet = SheetWindow(settings)
    let address = peer.other.absoluteString
    settings.hostState.answers[HostQuery("server.getConfig").key("computer-b")] = .object([
      "environment": .object(["capabilities": .object([
        "sessionKeyPairing": .bool(true), "accessTokenRenewal": .bool(true),
      ])]),
      "directEndpoints": .array([.object(["httpBaseUrl": .string(address)])]),
    ])
    settings.showConnection("computer-b")
    let direct = try #require(lookViews(settings).compactMap { $0 as? NSButton }
      .first { $0.accessibilityLabel() == "Pair directly This device, " + address })
    direct.performClick(nil)
    #expect(sheet.attachedSheet == nil)
    try await eventually("paired directly") { window.app.routes(of: "computer-b") == [peer.other, peer.base] }
    #expect(try await peer.requests("route.pairing").first?["bound"] as? Bool == true)
    #expect(await window.store.has(peer.other))
  }

  @Test(.timeLimit(.minutes(1))) func cancelAddsNothing() async throws {
    let b = try await ComputerServer("computer-b", "Laptop"), slow = try await ComputerServer("computer-b", "Laptop"), window = try Window()
    defer { b.stop(); slow.stop(); window.close() }
    _ = try await window.add(b)
    try await slow.ask("trouble/slow-answer")
    let settings = Settings(window.app.workspace), sheet = SheetWindow(settings)
    settings.select(.computers)
    settings.showConnection("computer-b")
    try #require(lookViews(settings).compactMap { $0 as? NSButton }.first { $0.accessibilityLabel() == "Add route Laptop" }).performClick(nil)
    let form = try #require(sheet.attachedSheet?.contentView)
    lookViews(form).compactMap { $0 as? NSTextField }.first(where: \.isEditable)?.stringValue = slow.link().absoluteString
    func press(_ title: String) throws {
      try #require(lookViews(form).compactMap { $0 as? NSButton }.first { $0.title == title }).performClick(nil)
    }
    try press("Add route")
    try await Task.sleep(for: .milliseconds(200))
    #expect(sheet.texts.contains("Connecting…"))
    try press("Cancel")
    try await Task.sleep(for: .milliseconds(1600))
    #expect(window.app.routes(of: "computer-b") == [b.base])
    #expect(await !window.store.has(slow.base))
    #expect(try await slow.requests("oauth.token").isEmpty)
  }

  @Test func anAddressThatNobodyAllowedSaysSoAndCanBeAllowed() async throws {
    let window = try Window(), app = window.app
    defer { window.close() }
    let plain = URL(string: "http://192.168.1.20:3773")!, away = URL(string: "https://laptop.sample.ts.net")!
    let laptop = Computer(Destination(base: away, environmentID: "computer-b", local: false), name: "Laptop")
    app.computers.append(laptop)
    app.pairedEnvironments.append(laptop.destination)
    app.changeRecord("computer-b") { $0.routes = [away, plain] }
    let settings = Settings(app.workspace), sheet = SheetWindow(settings)
    settings.select(.computers, target: "Routes")
    func texts() -> [String] { lookViews(settings).compactMap { ($0 as? NSTextField)?.stringValue } }
    let words = "Not encrypted. Fox uses it only after you allow it."
    #expect(texts().contains("Routes"), "The search opens the details")
    settings.showConnection("computer-b")
    #expect(texts().contains(words))
    app.askPlain = { _, _, allow in allow() }
    try #require(lookViews(settings).compactMap { $0 as? NSButton }.first { $0.accessibilityLabel() == "Allow LAN, http://192.168.1.20:3773" }).performClick(nil)
    try await eventually("allowed") { !texts().contains(words) && PlainAddress.accepted(plain, in: window.defaults) }
    _ = sheet
  }

  private final class HiddenWindow: NSWindow {
    override func makeKeyAndOrderFront(_ sender: Any?) {}
    override func orderFront(_ sender: Any?) {}
    override func orderFrontRegardless() {}
  }

  /// The start screens keep their choices in the standard defaults of the test program.
  private func startScreen(_ store: Grants, known: [Destination], _ run: (Launcher) async throws -> Void) async throws {
    NSApplication.shared.setActivationPolicy(.prohibited)
    let defaults = UserDefaults.standard, keys = ["destination", "pairedEnvironments", "servers", "computers", "nativeFirstRun", "plainAddresses"]
    let before = keys.map { defaults.object(forKey: $0) }
    defer { for (key, value) in zip(keys, before) { defaults.set(value, forKey: key) } }
    keys.forEach(defaults.removeObject)
    defaults.set("complete", forKey: "nativeFirstRun")
    for key in ["pairedEnvironments", "servers"] { defaults.set(try JSONEncoder().encode(known), forKey: key) }
    let window = HiddenWindow(contentRect: NSRect(x: 0, y: 0, width: 1100, height: 760), styleMask: [.titled], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    let launcher = Launcher(store: store, window: window)
    defer { launcher.showWelcome() }
    try await run(launcher)
  }

  @Test(.timeLimit(.minutes(1))) func theStartScreenKeepsBothAddressesAndUsesThem() async throws {
    let b = try await ComputerServer("computer-b", "Laptop"), store = Grants()
    defer { b.stop() }
    try await store.grant(b.base)
    try await startScreen(store, known: [Destination(base: b.base, environmentID: "computer-b", local: false)]) { launcher in
      launcher.connect(local: false, link: b.link(b.other))
      try await eventually("opened") { launcher.app?.workspace.connected == true }
      let app = try #require(launcher.app), server = try #require(app.workspace.server as? RemoteServer)
      #expect(app.routes(of: "computer-b") == [b.other, b.base], "Kept for the next start")
      #expect(await server.link.link.routes.map(\.base) == [b.other, b.base], "Used by this connection")
    }
  }

  #if !FOX_STORE
    @Test func theStartScreenAsksBeforeItUsesAnAddressWithoutEncryption() async throws {
      let plain = URL(string: "http://192.168.1.20:3773")!, store = Grants()
      try await startScreen(store, known: []) { launcher in
        var asked = [URL](), allow: (() -> Void)?
        launcher.ask = { asked.append($0); allow = $1 }
        launcher.connect(local: false, link: URL(string: plain.absoluteString + "/pair#token=fixture")!)
        #expect(asked == [plain] && launcher.task == nil)
        #expect(!PlainAddress.accepted(plain, in: .standard))
        launcher.connect(local: false, previous: Destination(base: plain, environmentID: "computer-b", local: false))
        #expect(asked == [plain, plain] && launcher.task == nil)
        allow?()
        #expect(asked.count == 2 && launcher.task != nil && PlainAddress.accepted(plain, in: .standard))
        launcher.task?.cancel()
      }
    }
  #endif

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
