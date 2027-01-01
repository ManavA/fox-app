import AppKit
import FoxKit
import Testing

@testable import FoxMac

actor PhoneSheetHost: PhonePairingHost {
  var setup: String
  private let expiryStart: Date
  var asked: [(URL, PhoneSession?)] = []
  var closed: [String] = []
  var list = PhoneDevices(devices: [("old", "Old tablet")], openCodes: [])

  init(_ setup: String = #"{"state":"no-tailscale"}"#, expiryStart: Date = PhoneSheetTests.start) {
    self.setup = setup
    self.expiryStart = expiryStart
  }

  func phoneAlertsSetup() async throws -> PhoneAlertsSetup {
    try JSONDecoder().decode(PhoneAlertsSetup.self, from: Data(setup.utf8))
  }
  private var refuses = false
  func refuse(_ value: Bool) { refuses = value }
  func set(_ next: String) { setup = next }
  func phoneCode(at base: URL, for session: PhoneSession?) async throws -> PhoneCode {
    if refuses { throw FoxClientError.disconnected }
    asked.append((base, session))
    let id = "code\(asked.count)"
    list.openCodes = [id]
    return PhoneCode(id: id, url: base.appending(path: "pair"), expires: expiryStart + 300 * Double(asked.count))
  }
  func closePhonePairingLink(_ id: String) async throws { closed.append(id) }
  private var shouldHoldDevices = false
  private var heldDevices: CheckedContinuation<PhoneDevices, Never>?
  var hasHeldDevices: Bool { heldDevices != nil }
  func holdNextDevices() { shouldHoldDevices = true }
  func releaseDevices(_ response: PhoneDevices? = nil) {
    heldDevices?.resume(returning: response ?? list)
    heldDevices = nil
  }
  func phoneDevices() async throws -> PhoneDevices {
    guard shouldHoldDevices else { return list }
    shouldHoldDevices = false
    return await withCheckedContinuation { heldDevices = $0 }
  }
  func join(_ id: String = "new", name: String = "Field phone", connected: Bool = true) {
    list = PhoneDevices(devices: [("old", "Old tablet"), (id, name)], openCodes: [], waiting: connected ? [] : [id])
  }
}

@MainActor
@Suite(.serialized)
struct PhoneSheetTests {
  nonisolated static let start = Date(timeIntervalSince1970: 1_800_000_000)
  let network = URL(string: "http://192.168.1.20:4010")!

  func sheet(_ host: PhoneSheetHost, _ routes: PhoneRoutes, session: PhoneSession? = nil,
    permissions: Set<String> = ["access:write", "orchestration:operate"], alerts: (() -> Void)? = nil
  ) -> PhoneSheet {
    PhoneSheet(Style(Preferences()), language: nil, host: host, routes: routes, permissions: permissions,
      session: session, alerts: alerts)
  }

  func views(_ sheet: PhoneSheet) -> [NSView] {
    func all(_ view: NSView) -> [NSView] { [view] + view.subviews.flatMap(all) }
    return all(sheet.dialog.panel.contentView!)
  }
  func texts(_ sheet: PhoneSheet) -> [String] { views(sheet).compactMap { ($0 as? NSTextField)?.stringValue } }
  func button(_ sheet: PhoneSheet, _ title: String) -> ActionButton? {
    views(sheet).compactMap { $0 as? ActionButton }.first { $0.title == title }
  }

  @Test func theCodeShowsAtOnceCountsDownAndNamesTheDevice() async throws {
    let host = PhoneSheetHost(), sheet = sheet(host, PhoneRoutes(local: { network }), alerts: {})
    sheet.render()
    await sheet.step(0, now: Self.start)
    #expect(await host.asked.map(\.0) == [network])
    #expect(views(sheet).contains { $0.accessibilityLabel() == "Pairing code for the phone" })
    await sheet.step(1, now: Self.start + 1)
    #expect(texts(sheet).contains("Expires in 4:59"))
    await sheet.step(2, now: Self.start + 300)
    #expect(await host.asked.count == 2)
    #expect(texts(sheet).contains("The old code expired. Scan the new code."))
    await host.join()
    await sheet.step(3, now: Self.start + 303)
    #expect(texts(sheet).contains("Your phone is connected"))
    #expect(button(sheet, "Set up alerts") != nil)
  }

  @Test func theChatHandoffOffersACopyableLinkAsSoonAsTheCodeIsReady() async throws {
    let now = Date.now
    let host = PhoneSheetHost(expiryStart: now)
    let pairing = sheet(host, PhoneRoutes(local: { network }))
    await pairing.step(0, now: now)
    #expect(button(pairing, "Copy link") == nil)

    let handoff = sheet(host, PhoneRoutes(local: { network }),
      session: PhoneSession(environmentID: "map-host", threadID: "trail"))
    handoff.render()
    #expect(button(handoff, "Copy link") == nil)
    await handoff.step(0, now: now)
    let previousBoard = SourceList.board
    SourceList.board = .withUniqueName()
    defer { SourceList.board = previousBoard }
    try #require(button(handoff, "Copy link")).run?()
    #expect(SourceList.board.string(forType: .string) == network.appending(path: "pair").absoluteString)
    #expect(button(handoff, "Copied") != nil)
  }

  @Test func aPhoneThatOnlyGivesTheNameOfTheAppIsYourPhone() async throws {
    let host = PhoneSheetHost(), sheet = sheet(host, PhoneRoutes(local: { network }))
    sheet.render()
    await sheet.step(0, now: Self.start)
    await host.join(name: "Fox Native")
    await sheet.step(1, now: Self.start + 1)
    #expect(texts(sheet).contains("Your phone is connected"))
    #expect(!texts(sheet).contains { $0.contains("Native") })
  }

  @Test func aPhoneOfBeforeShowsWhenTheSheetOpensAgain() async throws {
    let host = PhoneSheetHost(), sheet = sheet(host, PhoneRoutes(local: { network }))
    sheet.render()
    await sheet.step(0, now: Self.start)
    #expect(views(sheet).contains { $0.accessibilityLabel() == "Your phone is connected, Old tablet" })
    #expect(views(sheet).contains { $0.accessibilityLabel() == "Pairing code for the phone" })
  }

  @Test func aPhoneThatPairsWhileTheSheetClosesCounts() async throws {
    var paired: [String] = []
    let host = PhoneSheetHost(), sheet = sheet(host, PhoneRoutes(local: { network }, paired: { paired.append($0.id) }))
    sheet.render()
    await sheet.step(0, now: Self.start)
    await host.join()
    sheet.stop()
    for _ in 0..<200 where paired.isEmpty { await Task.yield() }
    #expect(paired == ["new"])
    #expect(await host.closed.isEmpty)
  }

  @Test func whatTheServerSaysAboutPhones() throws {
    func device(_ client: String) throws -> PhoneDevices.Device {
      let json = #"{"sessionId":"a","connected":true,"issuedAt":"2026-12-31T10:00:00.000Z","client":\#(client)}"#
      return try #require(.init(JSONDecoder().decode(JSONValue.self, from: Data(json.utf8))))
    }
    let first = try device(#"{"label":"Fox Native","deviceType":"desktop","userAgent":"FoxApp/9 CFNetwork/3860.100.1 Darwin/25.3.0"}"#)
    #expect(first.kind == .phone && first.name == nil)
    let next = try device(#"{"label":"Field phone","deviceType":"mobile","os":"iOS","userAgent":"Fox/1.0.1 (iPhone; iOS 27.2)"}"#)
    #expect(next.kind == .phone && next.name == "Field phone")
    #expect(try device(#"{"label":"Fox Native","deviceType":"desktop","userAgent":"FoxMac/0.2 CFNetwork/3860 Darwin/25.3.0"}"#).kind == .other)
    #expect(try device(#"{"deviceType":"desktop","os":"macOS","browser":"Safari","userAgent":"Mozilla/5.0"}"#).kind == .other)
  }

  @Test func bothRoutesOpenFromTheSheet() async throws {
    let host = PhoneSheetHost(#"{"state":"not-shared","servePort":8443}"#)
    var opened: [String] = []
    let sheet = sheet(host, PhoneRoutes(openLocal: { opened.append("local") }, openTailscale: { opened.append("tailscale \($0 ?? 0)") }))
    sheet.render()
    await sheet.step(0, now: Self.start)
    #expect(sheet.route == .local)
    #expect(await host.asked.isEmpty)
    try #require(button(sheet, "Allow and restart Fox")).performClick(nil)
    for _ in 0..<50 where opened.isEmpty { await Task.yield() }
    try #require(button(sheet, "Tailscale, from anywhere")).performClick(nil)
    #expect(opened == ["local"])
  }

  @Test func aFailedRestartSaysWhyAndOffersItAgain() async throws {
    let sheet = sheet(PhoneSheetHost(), PhoneRoutes(openLocal: { throw FoxClientError.rejected("Fox is busy.") }))
    sheet.render()
    await sheet.step(0, now: Self.start)
    try #require(button(sheet, "Allow and restart Fox")).performClick(nil)
    for _ in 0..<50 where !texts(sheet).contains(where: { $0.contains("Fox is busy.") }) { await Task.yield() }
    #expect(texts(sheet).contains { $0.contains("Fox is busy.") })
    #expect(button(sheet, "Allow and restart Fox")?.isEnabled == true)
  }

  @Test func aChatStartsWithWatchOnlyAndAChangeEndsTheOldCode() async throws {
    let host = PhoneSheetHost()
    let sheet = sheet(host, PhoneRoutes(local: { network }), session: PhoneSession(environmentID: "home", threadID: "chat"))
    sheet.render()
    await sheet.step(0, now: Self.start)
    #expect(await host.asked.last?.1?.control == false)
    let picker = try #require(views(sheet).compactMap { $0 as? Choice }.first)
    #expect(picker.titleOfSelectedItem == "Watch only")
    picker.choose?("Allow replies")
    for _ in 0..<200 {
      if await host.asked.count == 2, await host.closed == ["code1"] { break }
      await Task.yield()
    }
    #expect(await host.asked.last?.1?.control == true)
    #expect(await host.closed == ["code1"])
  }

  @Test func watchOnlyIsTheOnlyChoiceWithoutTheRightToReply() throws {
    let sheet = sheet(PhoneSheetHost(), PhoneRoutes(local: { network }),
      session: PhoneSession(environmentID: "home", threadID: "chat", terminalID: "shell"), permissions: ["access:write"])
    sheet.render()
    #expect(views(sheet).compactMap { $0 as? Choice }.first?.itemTitles == ["Watch only"])
  }

  @Test func aCodeUsedInItsLastSecondStillNamesTheDevice() async throws {
    let host = PhoneSheetHost(), sheet = sheet(host, PhoneRoutes(local: { network }))
    sheet.render()
    await sheet.step(0, now: Self.start)
    await host.join()
    await sheet.step(2, now: Self.start + 300)
    #expect(texts(sheet).contains("Your phone is connected"))
    #expect(await host.asked.count == 1)
  }

  @Test func aDeviceIsConnectedOnlyWhenItIs() async throws {
    let host = PhoneSheetHost(), sheet = sheet(host, PhoneRoutes(local: { network }))
    sheet.render()
    await sheet.step(0, now: Self.start)
    await host.join(connected: false)
    await sheet.step(1, now: Self.start + 1)
    #expect(!texts(sheet).contains("Your phone is connected"))
    #expect(texts(sheet).contains("Your phone is paired"))
    await sheet.step(2, now: Self.start + 2)
    #expect(await host.asked.count == 1)
    await host.join()
    await sheet.step(3, now: Self.start + 3)
    #expect(texts(sheet).contains("Your phone is connected"))
  }
}
