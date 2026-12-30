import Foundation

package struct NamedChatGroup: Codable, Sendable, Equatable {
  package struct Icon: Codable, Sendable, Equatable {
    package let kind: String
    package let name, color, emoji, text: String?
  }
  package let id, name: String
  package let icon: Icon?

  package init(id: String, name: String, icon: Icon? = nil) {
    self.id = id
    self.name = name
    self.icon = icon
  }
}

extension RemoteServer {
  package func mutateSidebar(_ action: String, chat: String, until: Date? = nil) async throws {
    var input = ["type": action, "threadId": chat, "commandId": UUID().uuidString]
    if let until { input["snoozedUntil"] = ISO8601DateFormatter().string(from: until) }
    if action == "thread.unsettle" || action == "thread.unsnooze" { input["reason"] = "user" }
    try await link.call(Wire.dispatch, input)
  }

  package func groupChat(_ chat: String, group: NamedChatGroup?, expected: NamedChatGroup?) async throws {
    struct Input: Encodable, Sendable {
      let threadId: String
      let group, expectedGroup: NamedChatGroup?
      func encode(to encoder: any Encoder) throws {
        var values = encoder.container(keyedBy: CodingKeys.self)
        try values.encode("thread.group.set", forKey: .type)
        try values.encode(UUID().uuidString, forKey: .commandId)
        try values.encode(threadId, forKey: .threadId)
        try values.encode(group, forKey: .group)
        try values.encode(expectedGroup, forKey: .expectedGroup)
      }
      enum CodingKeys: String, CodingKey { case type, commandId, threadId, group, expectedGroup }
    }
    try await link.call(Wire.dispatch, Input(threadId: chat, group: group, expectedGroup: expected))
  }
}
