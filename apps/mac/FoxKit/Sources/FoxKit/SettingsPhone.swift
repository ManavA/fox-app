import Foundation

package struct PhoneAlertsSetup: Decodable, Sendable {
  package let state: String
  package let url: URL?
}

extension RemoteServer {
  package func phoneAlertsSetup() async throws -> PhoneAlertsSetup {
    try await read("phoneAlerts.address", [String: String]())
  }
}
