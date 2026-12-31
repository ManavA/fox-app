import Foundation

package struct PhoneAlertsSetup: Decodable, Sendable, Equatable {
  package let state: String
  package let url: URL?
  package let servePort: Int?
}

extension RemoteServer {
  package func phoneAlertsSetup() async throws -> PhoneAlertsSetup {
    try await read("phoneAlerts.address", [String: String]())
  }
}

package struct GeneralPhoneStatus: Decodable, Sendable, Equatable {
  package struct Phone: Decodable, Sendable, Equatable {
    package let id: String
    package let label, confirmedAt: String?
    package let current: Bool
  }

  package struct Options: Codable, Sendable, Equatable {
    package struct QuietHours: Codable, Sendable, Equatable {
      package var start, end, timeZone: String

      package init(start: String, end: String, timeZone: String) {
        self.start = start
        self.end = end
        self.timeZone = timeZone
      }
    }

    package var chats: String
    package var onlyWhenNeeded, showContents: Bool
    package var quietHours: QuietHours?

    package func encode(to encoder: Encoder) throws {
      var values = encoder.container(keyedBy: CodingKeys.self)
      try values.encode(chats, forKey: .chats)
      try values.encode(onlyWhenNeeded, forKey: .onlyWhenNeeded)
      try values.encode(showContents, forKey: .showContents)
      try values.encode(quietHours, forKey: .quietHours)
    }
  }

  package let phones: [Phone]
  package let options: Options
}

extension RemoteServer {
  package func generalPhoneStatus() async throws -> GeneralPhoneStatus {
    try await read("phoneAlerts.status", [String: String]())
  }

  package func setGeneralPhoneOptions(_ options: GeneralPhoneStatus.Options) async throws {
    try await link.call("phoneAlerts.setOptions", options)
  }

  package func removeGeneralPhone(_ id: String) async throws {
    try await link.call("phoneAlerts.remove", ["id": id])
  }

  package func testGeneralPhone(_ id: String) async throws -> String {
    struct Result: Decodable { let result: String }
    let response: Result = try await read("phoneAlerts.test", ["id": id])
    return response.result
  }
}
