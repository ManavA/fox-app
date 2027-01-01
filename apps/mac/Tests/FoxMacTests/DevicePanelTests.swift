import Foundation
import Testing
@testable import FoxKit
@testable import FoxMac

@Test func devicePanelGroupsMachinesAndFindsBootedAndroidByAlias() throws {
  let state = try JSONDecoder().decode(DeviceState.self, from: Data("""
    {
      "hosts": [
        {"id":"local","kind":"local","label":"This machine","platforms":[{"platform":"ios","available":true}]},
        {"id":"lab","kind":"ssh","label":"Lab","platforms":[{"platform":"android","available":true}]}
      ],
      "devices": [
        {"hostId":"local","id":"pixel","platform":"ios","name":"Phone","version":"18","booted":true,"physical":false},
        {"hostId":"lab","id":"pixel","platform":"android","name":"Pixel","version":"15","booted":false,"physical":false},
        {"hostId":"eas","id":"pixel","platform":"ios","name":"Cloud","version":"18","booted":true,"physical":false}
      ],
      "sessions": [
        {"threadId":"other","hostId":"lab","deviceId":"emulator-1","openedAs":"pixel","platform":"android"},
        {"threadId":"chat","hostId":"lab","deviceId":"emulator-2","openedAs":"pixel","platform":"android"}
      ],
      "hostStatuses": {}, "hubBasePath":"/device-hub","revision":14
    }
    """.utf8))
  #expect(state.devices(on: "local", platform: .ios).map(\.name) == ["Phone"])
  #expect(state.devices(on: "lab", platform: .android).map(\.name) == ["Pixel"])
  #expect(state.devices(on: "eas", platform: .ios).isEmpty)
  let lab = DeviceKey(hostId: "lab", deviceId: "pixel")
  let local = DeviceKey(hostId: "local", deviceId: "pixel")
  #expect(state.session(for: lab, in: "chat")?.deviceId == "emulator-2")
  #expect(state.session(for: local, in: "chat") == nil)
}

@Test func devicePanelOnlyBootsOnStart() throws {
  let key = DeviceKey(hostId: "lab", deviceId: "pixel")
  func payload(_ action: DeviceOpenIntent) throws -> NSDictionary {
    let input = DeviceOpenRequest(threadId: "chat", key: key, platform: .android, intent: action)
    return try #require(JSONSerialization.jsonObject(with: JSONEncoder().encode(input)) as? NSDictionary)
  }
  #expect(try payload(.open) == ["threadId": "chat", "hostId": "lab", "deviceId": "pixel", "platform": "android", "boot": false])
  #expect(try payload(.start) == ["threadId": "chat", "hostId": "lab", "deviceId": "pixel", "platform": "android", "boot": true])
}

@Test(.enabled(if: ComputerServer.node != nil), .timeLimit(.minutes(1)))
func devicePanelReadsTheLiveCatalogAndSendsExplicitLifecycleCalls() async throws {
  let fixture = try await ComputerServer("device-fixture", "Device fixture")
  defer { fixture.stop() }
  let remote = try fixture.client().marked(as: "device-fixture")
  let chat = ComputerID.join("device-fixture", "chat-1")
  var states = remote.deviceStates().makeAsyncIterator()
  let catalog = try #require(try await states.next())
  #expect(catalog.devices(on: "local", platform: .ios).map(\.name) == ["iPhone"])
  let before = try await remote.listDevices()
  #expect(before.sessions.isEmpty)
  #expect(try await fixture.requests("device.open").isEmpty)

  let phone = DeviceKey(hostId: "local", deviceId: "phone")
  let opened = try await remote.openDevice(in: chat, key: phone, platform: .ios, intent: .open)
  #expect(opened.threadId == chat)
  let updated = try #require(try await states.next())
  #expect(updated.session(for: phone, in: chat)?.key == phone)
  try await remote.closeDevice(in: chat, key: phone)
  try await remote.shutDownDevice(phone, platform: .ios)
  let opens = try await fixture.requests("device.open")
  let closes = try await fixture.requests("device.close")
  let stops = try await fixture.requests("device.shutdown")
  #expect(opens.first?["boot"] as? Bool == false)
  #expect(closes.first?["shutdown"] as? Bool == false)
  #expect(stops.first?["deviceId"] as? String == "phone")
}

@Test(.enabled(if: ComputerServer.node != nil), .timeLimit(.minutes(1)))
@MainActor func deviceCatalogRecoversWhenItsStreamEnds() async throws {
  let fixture = try await ComputerServer("device-fixture", "Device fixture")
  defer { fixture.stop() }
  let remote = try fixture.client()
  let catalog = DeviceCatalog(remote) {}
  for _ in 0..<60 where catalog.state == nil { try await Task.sleep(for: .milliseconds(25)) }
  try #require(catalog.state?.revision == 1)
  _ = try await fixture.ask("end-device-feed")
  for _ in 0..<90 where catalog.state?.revision != 2 { try await Task.sleep(for: .milliseconds(25)) }
  #expect(catalog.state?.revision == 2)
}

@Test(.enabled(if: ComputerServer.node != nil), .timeLimit(.minutes(1)))
@MainActor func deviceCatalogRecoversBeforeItsFirstSnapshot() async throws {
  let fixture = try await ComputerServer("device-fixture", "Device fixture")
  defer { fixture.stop() }
  try await fixture.ask("end-next-device-feed")
  let remote = try fixture.client()
  let catalog = DeviceCatalog(remote) {}
  for _ in 0..<90 where catalog.state == nil { try await Task.sleep(for: .milliseconds(25)) }
  #expect(catalog.state?.revision == 1)
}

@Test @MainActor func devicePaneShowsActivityForItsSelectedDevice() throws {
  let sessions = try JSONDecoder().decode([DeviceSession].self, from: Data("""
    [
      {"threadId":"chat","hostId":"local","deviceId":"phone","platform":"ios"},
      {"threadId":"chat","hostId":"lab","deviceId":"emulator-1","openedAs":"pixel","platform":"android"}
    ]
    """.utf8))
  let phone = sessions[0]
  func step(_ id: String, _ input: String) -> ChatMessage {
    var message = ChatMessage(id: id, role: .tool, text: "", createdAt: .now, state: .completed,
      detail: .tool(input: input, output: nil, exitCode: nil))
    message.stepLine = .fox(tool: "device_screenshot", about: nil)
    return message
  }
  let first = step("phone-activity", #"{"deviceId":"phone","hostId":"local"}"#)
  let other = step("other-activity", #"{"deviceId":"pixel","hostId":"lab"}"#)
  let noTarget = step("unassigned", #"{}"#)
  #expect(DevicePanel.lastActivity([first, other, noTarget], for: phone, sessions: sessions)?.id == first.id)
  #expect(DevicePanel.lastActivity([other], for: sessions[1], sessions: sessions)?.id == other.id)
}
