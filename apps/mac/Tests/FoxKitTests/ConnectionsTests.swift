import Foundation
import Testing

@testable import FoxKit

struct ConnectionsTests {
  private func event(_ type: String, _ payload: String) throws -> JSONValue {
    try JSONDecoder().decode(JSONValue.self, from: Data(#"{"type":"\#(type)","payload":\#(payload)}"#.utf8))
  }
  private func session(_ id: String, _ rest: String = "", client: String = #"{"label":"Field phone","deviceType":"mobile","os":"iOS"}"#,
    connected: Bool = true, seen: String? = "2026-12-30T10:00:00.000Z") -> String {
    #"{"sessionId":"\#(id)","client":\#(client),"issuedAt":"2026-12-28T09:00:00.000Z","lastConnectedAt":\#(seen.map { "\"\($0)\"" } ?? "null"),"connected":\#(connected),"current":false\#(rest)}"#
  }
  private func list(_ sessions: [String]) throws -> AccessList {
    var list = AccessList()
    list.apply(try event("snapshot", #"{"pairingLinks":[],"clientSessions":[\#(sessions.joined(separator: ","))]}"#))
    return list
  }

  @Test func eventsKeepTheListCurrent() throws {
    var list = try list([session("a", connected: false)])
    #expect(list.received && list.devices.map(\.connected) == [false])
    list.apply(try event("clientUpserted", session("a", #","route":"tailscale""#)))
    #expect(list.devices.map(\.route) == [.tailscale])
    list.apply(try event("clientUpserted", session("b", seen: "2026-12-31T10:00:00.000Z")))
    #expect(list.devices.map(\.id) == ["b", "a"])
    list.apply(try event("clientRemoved", #"{"sessionId":"a"}"#))
    #expect(list.devices.map(\.id) == ["b"])
    list.apply(try event("pairingLinkUpserted", #"{"id":"one"}"#))
    list.apply(try event("pairingLinkUpserted", #"{"id":"one"}"#))
    #expect(list.links.count == 1)
    list.apply(try event("pairingLinkRemoved", #"{"id":"one"}"#))
    #expect(list.links.isEmpty)
  }

  @Test func oneDeviceKeyIsOneDevice() throws {
    let list = try list([
      session("old", #","proofKeyThumbprint":"key""#, connected: false),
      session("new", #","proofKeyThumbprint":"key""#, seen: "2026-12-31T10:00:00.000Z"),
    ])
    #expect(list.devices.count == 1)
    #expect(list.devices.first?.session == "new" && list.devices.first?.connected == true)
  }

  @Test func anotherSessionOfThisAppIsThisApp() throws {
    let own = session("own", #","proofKeyThumbprint":"key""#).replacingOccurrences(of: #""current":false"#, with: #""current":true"#)
    let list = try list([own, session("older", #","proofKeyThumbprint":"key""#, connected: false)])
    #expect(list.devices.map(\.current) == [true])
  }

  @Test func aPairedComputerStaysOutWhenAnOlderServerForgetsItsMark() throws {
    var list = try list([session("computer", #","pairedComputer":true"#)])
    list.apply(try event("clientUpserted", session("computer")))
    #expect(list.devices.isEmpty)
  }

  @Test func aDeviceIsNamedOnceAlsoAfterARestart() throws {
    var memory = DeviceMemory()
    #expect(memory.arrivals(try list([session("before")]).devices).isEmpty)
    memory = try JSONDecoder().decode(DeviceMemory.self, from: JSONEncoder().encode(memory))
    let waiting = session("new", connected: false, seen: nil)
    #expect(memory.arrivals(try list([session("before"), waiting]).devices).isEmpty)
    #expect(memory.arrivals(try list([session("before"), session("new")]).devices).map(\.id) == ["new"])
    #expect(memory.arrivals(try list([session("before", connected: false), session("new", connected: false)]).devices).isEmpty)
    #expect(memory.arrivals(try list([session("before"), session("new")]).devices).isEmpty)
    #expect(memory.arrivals(try list([session("before")]).devices).isEmpty)
    #expect(memory.arrivals(try list([session("before"), session("new")]).devices).map(\.id) == ["new"])
  }

  @Test func aTrustedDeviceThatIsAwayStaysInTheListAndInTheMemory() throws {
    func snapshot(_ sessions: [String]) throws -> JSONValue {
      try event("snapshot", #"{"pairingLinks":[],"clientSessions":[\#(sessions.joined(separator: ","))],"connectDevices":[{"proofKeyThumbprint":"key","verificationCode":"ABCD-EFGH","client":{"label":"Field phone","deviceType":"mobile","os":"iOS"},"approvedAt":"2026-12-20T09:00:00.000Z"}]}"#)
    }
    let live = session("one", #","proofKeyThumbprint":"key""#)
    var list = AccessList(), memory = DeviceMemory()
    _ = memory.arrivals([])
    list.apply(try snapshot([live]))
    #expect(list.devices.count == 1 && memory.arrivals(list.devices).count == 1)
    list.apply(try event("clientRemoved", #"{"sessionId":"one"}"#))
    #expect(list.devices.map(\.id) == ["key"] && list.devices.first?.label == "Field phone" && list.devices.first?.connected == false)
    #expect(memory.arrivals(list.devices).isEmpty)
    list.apply(try snapshot([]))
    #expect(list.devices.map(\.kind) == [.phone] && memory.arrivals(list.devices).isEmpty)
    list.apply(try event("clientUpserted", session("two", #","proofKeyThumbprint":"key""#)))
    #expect(list.devices.count == 1 && memory.arrivals(list.devices).isEmpty)
  }

  /// The iPhone app 1.0.0 gives this name and no kind, so the server takes it for a desktop.
  @Test func theFirstPhoneAppCountsAsADevice() throws {
    var memory = DeviceMemory()
    _ = memory.arrivals([])
    let list = try list([session("phone", client: #"{"label":"Fox Native","deviceType":"desktop","userAgent":"FoxApp/1 CFNetwork"}"#)])
    #expect(memory.arrivals(list.devices).map(\.kind) == [.phone])
    #expect(list.devices.first?.label == nil)
  }

  @Test func aToolThatCallsInIsNoArrival() throws {
    var memory = DeviceMemory()
    _ = memory.arrivals([])
    #expect(memory.arrivals(try list([session("tool", client: #"{"label":"Notes","deviceType":"bot"}"#)]).devices).isEmpty)
  }
}
