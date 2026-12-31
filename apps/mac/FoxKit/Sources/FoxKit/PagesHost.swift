import Foundation

package protocol PagesHost: Sendable {
  func page<T: Decodable & Sendable>(_ method: String, _ input: [String: JSONValue]) async throws -> T
}

extension PagesHost {
  package func write(_ method: String, _ input: [String: JSONValue]) async throws {
    let _: JSONValue = try await page(method, input)
  }
}

extension RemoteServer: PagesHost {
  package func page<T: Decodable & Sendable>(_ method: String, _ input: [String: JSONValue]) async throws -> T {
    if method == "pullRequests.diff" {
      let diff = try await link.chatPullRequestDiff(JSONEncoder().encode(input))
      let value: JSONValue = .object([
        "patch": .string(diff.patch), "truncated": .bool(diff.truncated),
        "nextCursor": diff.nextCursor.map(JSONValue.string) ?? .null,
      ])
      return try JSONDecoder().decode(T.self, from: JSONEncoder().encode(value))
    }
    return try await read(method, input)
  }
}

package struct PageCache: Sendable {
  package let folder: URL

  package init(folder: URL) { self.folder = folder }

  private func file(_ name: String) -> URL { folder.appending(path: name + ".json") }

  package func load<T: Decodable>(_ name: String, as type: T.Type = T.self) -> T? {
    (try? Data(contentsOf: file(name))).flatMap { try? JSONDecoder().decode(T.self, from: $0) }
  }

  package func save<T: Encodable>(_ value: T, as name: String) {
    guard let data = try? JSONEncoder().encode(value) else { return }
    try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    try? data.write(to: file(name), options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
  }
}

package struct SavedPageView<P: Codable & Equatable & Sendable>: Codable, Equatable, Sendable {
  package var id, name: String
  package var preferences: P

  package init(id: String = UUID().uuidString, name: String, preferences: P) {
    self.id = id
    self.name = name
    self.preferences = preferences
  }

  package static func nameError(_ name: String, in views: [Self], editing id: String? = nil) -> String? {
    let name = name.trimmingCharacters(in: .whitespacesAndNewlines)
    if name.isEmpty { return "Enter a name for this view." }
    if name.count > 80 { return "Use 80 characters or fewer." }
    return views.contains { $0.id != id && $0.name.lowercased() == name.lowercased() }
      ? "A view with this name already exists." : nil
  }
}

package struct PagePerson: Codable, Equatable, Sendable {
  package let login: String
  package var name, avatarUrl: String?
  package var isBot: Bool?
  package init(_ login: String) { self.login = login }
}

package struct PageLabel: Codable, Equatable, Sendable {
  package let name: String
  package var color, description: String?
  package init(name: String, color: String?) {
    self.name = name
    self.color = color
  }
}

package struct PageReaction: Codable, Equatable, Sendable {
  package let content: String
  package var count: Int
  package var actors: [String]
  package var viewerHasReacted: Bool

  package static let all = [
    ("thumbs-up", "👍"), ("thumbs-down", "👎"), ("laugh", "😄"), ("hooray", "🎉"),
    ("confused", "😕"), ("heart", "❤️"), ("rocket", "🚀"), ("eyes", "👀"),
  ]

  package static func toggled(_ list: [Self], _ content: String) -> [Self] {
    var list = list
    guard let index = list.firstIndex(where: { $0.content == content }) else {
      var one = Self(content: content, count: 1, actors: [], viewerHasReacted: true)
      one.actors = []
      return list + [one]
    }
    list[index].count += list[index].viewerHasReacted ? -1 : 1
    list[index].viewerHasReacted.toggle()
    return list.filter { $0.count > 0 }
  }
}

package enum PageText {
  package static func fold(_ value: String) -> String {
    value.folding(options: [.caseInsensitive, .diacriticInsensitive, .widthInsensitive], locale: nil)
  }

  package static func bounded(_ value: String, _ limit: Int = 1_000) -> String {
    let value = value.trimmingCharacters(in: .whitespacesAndNewlines)
    return value.count <= limit ? value : String(value.prefix(limit - 3)) + "..."
  }

  package static func field(_ value: String) -> String {
    bounded(value.split(whereSeparator: \.isWhitespace).joined(separator: " "))
  }

  package static func readable(_ body: String) -> String? {
    let text = body.replacingOccurrences(of: "<!--[\\s\\S]*?-->", with: "", options: .regularExpression)
      .trimmingCharacters(in: .whitespacesAndNewlines)
    return text.isEmpty ? nil : text
  }

  package static func date(_ value: String?) -> Date? {
    guard let value else { return nil }
    return (try? Date.ISO8601FormatStyle(includingFractionalSeconds: true).parse(value))
      ?? (try? Date.ISO8601FormatStyle().parse(value))
      ?? (try? Date.ISO8601FormatStyle().year().month().day().parse(value))
  }

  package static func age(_ value: String?, now: Date = .now) -> String {
    guard let date = date(value) else { return "" }
    let seconds = max(0, now.timeIntervalSince(date))
    if seconds < 60 { return "now" }
    if seconds < 3600 { return "\(Int(seconds / 60))m" }
    if seconds < 86_400 { return "\(Int(seconds / 3600))h" }
    if seconds < 604_800 { return "\(Int(seconds / 86_400))d" }
    if seconds < 31_536_000 { return "\(Int(seconds / 604_800))w" }
    return "\(Int(seconds / 31_536_000))y"
  }

  package static func ago(_ value: String?, now: Date = .now) -> String {
    let age = age(value, now: now)
    return age.isEmpty ? "" : age == "now" ? "just now" : age + " ago"
  }
}

extension ChatMessage {
  package static func page(_ text: String) -> Self {
    Self(id: "page", role: .assistant, text: text, createdAt: .distantPast)
  }
}
