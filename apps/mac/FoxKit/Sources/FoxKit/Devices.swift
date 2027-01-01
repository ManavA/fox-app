import Foundation

package enum DevicePlatform: String, Codable, CaseIterable, Sendable {
  case ios, android
}

package struct DeviceKey: Hashable, Sendable {
  package let hostId, deviceId: String
  package init(hostId: String, deviceId: String) {
    self.hostId = hostId
    self.deviceId = deviceId
  }
}

package struct DeviceHost: Decodable, Sendable {
  package struct Platform: Decodable, Sendable {
    package let platform: DevicePlatform
    package let available: Bool
    package let reason: String?
  }

  package let id, kind, label: String
  package let platforms: [Platform]

  package var isMachine: Bool { kind == "local" || kind == "ssh" }
}

package struct DeviceSummary: Decodable, Sendable {
  package let hostId, id, name, version: String
  package let platform: DevicePlatform
  package let booted, physical: Bool

  package var key: DeviceKey { .init(hostId: hostId, deviceId: id) }
}

package struct DeviceSession: Decodable, Equatable, Sendable {
  package let threadId, hostId, deviceId: String
  package let openedAs: String?
  package let openedAt: String?
  package let platform: DevicePlatform

  package var key: DeviceKey { .init(hostId: hostId, deviceId: deviceId) }

  package func matches(_ device: DeviceKey) -> Bool {
    hostId == device.hostId && (deviceId == device.deviceId || openedAs == device.deviceId)
  }
}

package struct DeviceState: Decodable, Sendable {
  package struct HostStatus: Decodable, Sendable {
    package let status: String
    package let detail: String?
  }

  package let hosts: [DeviceHost]
  package let devices: [DeviceSummary]
  package let sessions: [DeviceSession]
  package let hostStatuses: [String: HostStatus]
  package let hubBasePath: String
  package let revision: Int

  package var machineHosts: [DeviceHost] { hosts.filter(\.isMachine) }

  package func devices(on hostId: String, platform: DevicePlatform) -> [DeviceSummary] {
    guard machineHosts.contains(where: { $0.id == hostId }) else { return [] }
    return devices.filter { $0.hostId == hostId && $0.platform == platform }
  }

  package func session(for key: DeviceKey, in chat: String) -> DeviceSession? {
    let candidates = sessions.filter { $0.threadId == chat && $0.hostId == key.hostId }
    if let exact = candidates.first(where: { $0.key == key }) { return exact }
    let aliases = candidates.filter { $0.openedAs == key.deviceId }
    return aliases.count == 1 ? aliases.first : nil
  }
}

package enum DeviceOpenIntent: Sendable { case open, start }

package struct DeviceOpenRequest: Encodable, Sendable {
  let threadId, hostId, deviceId: String
  let platform: DevicePlatform
  let boot: Bool

  package init(threadId: String, key: DeviceKey, platform: DevicePlatform, intent: DeviceOpenIntent) {
    self.threadId = threadId
    hostId = key.hostId
    deviceId = key.deviceId
    self.platform = platform
    boot = intent == .start
  }
}

package enum DeviceAppearance: String, Decodable, CaseIterable, Sendable {
  case light, dark
}

package enum DeviceTextSize: String, Decodable, CaseIterable, Sendable {
  case small, standard = "default", large, extraLarge = "extra-large"
}

package enum DeviceSettingChange: Sendable {
  case appearance(DeviceAppearance)
  case textSize(DeviceTextSize)
}

package struct DeviceSettingRequest: Encodable, Sendable {
  let hostId, deviceId, type, value: String

  package init(key: DeviceKey, change: DeviceSettingChange) {
    hostId = key.hostId
    deviceId = key.deviceId
    switch change {
    case .appearance(let appearance):
      type = "setAppearance"
      value = appearance.rawValue
    case .textSize(let textSize):
      type = "setTextSize"
      value = textSize.rawValue
    }
  }
}

package struct DeviceDetail: Decodable, Sendable {
  package struct Settings: Decodable, Sendable {
    package let appearance: DeviceAppearance?
    package let textSize: DeviceTextSize?
  }

  package struct App: Decodable, Sendable {
    package let id: String
    package let name: String?
  }

  package let settings: Settings
  package let foregroundApp: App?
}

extension RemoteServer {
  package func deviceStates() -> AsyncThrowingStream<DeviceState, Error> {
    decodedStream("subscribeDeviceState", [String: String](), reconnect: false) {
      try JSONDecoder().decode(Chunk<DeviceState>.self, from: $0).values
    }
  }

  package func listDevices() async throws -> DeviceState {
    try await read("device.list", [String: String]())
  }

  package func openDevice(in chat: String, key: DeviceKey, platform: DevicePlatform,
    intent: DeviceOpenIntent) async throws -> DeviceSession {
    let input = DeviceOpenRequest(threadId: chat, key: key, platform: platform, intent: intent)
    let data = try await link.response("device.open", input, timeout: .seconds(180))
    return try JSONDecoder().decode(ResultFrame<DeviceSession>.self, from: data).exit.value
  }

  package func deviceDetail(_ key: DeviceKey) async throws -> DeviceDetail {
    try await read("device.detail", ["hostId": key.hostId, "deviceId": key.deviceId])
  }

  package func changeDevice(_ key: DeviceKey, _ change: DeviceSettingChange) async throws -> DeviceDetail {
    try await read("device.action", DeviceSettingRequest(key: key, change: change))
  }

  package func closeDevice(in chat: String, key: DeviceKey) async throws {
    struct Input: Encodable, Sendable {
      let threadId, hostId, deviceId: String
      let shutdown: Bool
    }
    try await link.call("device.close", Input(threadId: chat, hostId: key.hostId,
      deviceId: key.deviceId, shutdown: false))
  }

  package func shutDownDevice(_ key: DeviceKey, platform: DevicePlatform) async throws {
    try await link.call("device.shutdown", ["hostId": key.hostId, "deviceId": key.deviceId, "platform": platform.rawValue])
  }
}
