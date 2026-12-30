import CryptoKit
import Foundation

package struct DeviceTelemetry: Sendable {
  package let tier: GeneralTelemetryTier
  package let deviceID: String?
  package let version: String?

  package init(tier: GeneralTelemetryTier, deviceID: String?, version: String?) {
    self.tier = tier
    self.deviceID = deviceID
    self.version = version
  }

  var connectionParameters: [URLQueryItem] {
    guard tier != .off else { return [] }
    var items: [URLQueryItem] = [
      .init(name: "clientSurface", value: "desktop"),
      .init(name: "clientDeviceType", value: "desktop"),
      .init(name: "clientOs", value: "macOS"),
    ]
    if let version { items.append(.init(name: "clientAppVersion", value: version)) }
    if let deviceID {
      let hash = SHA256.hash(data: Data(deviceID.utf8)).map { String(format: "%02x", $0) }.joined()
      items.append(.init(name: "clientDevice", value: hash))
    }
    return items
  }
}

extension RemoteServer {
  package func setDeviceTelemetry(_ choice: DeviceTelemetry) async {
    await link.setDeviceTelemetry(choice)
  }
}
