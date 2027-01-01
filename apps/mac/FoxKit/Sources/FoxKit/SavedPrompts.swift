import Foundation

/// A text that the person keeps to send again. Blanks such as {file} are asked for.
package struct SavedPrompt: Decodable, Hashable, Sendable {
  package enum Place: String, Decodable, Sendable { case project, shared, all }
  package static let longest = 50_000
  package let place: Place
  package let name, text: String
  package init(place: Place, name: String, text: String) { self.place = place; self.name = name; self.text = text }

  /// A name in braces. Code braces hold other characters and stay text.
  private static let blank = try! NSRegularExpression(
    pattern: #"(?<![\\$A-Za-z0-9_{])\{(\p{L}[\p{L}\p{M}\p{N} _-]{0,39})\}(?!\})"#)

  private var found: [NSTextCheckingResult] {
    Self.blank.matches(in: text, range: NSRange(location: 0, length: (text as NSString).length))
  }

  /// Each blank once, in order.
  package var blanks: [String] {
    var known = Set<String>()
    return found.map { (text as NSString).substring(with: $0.range(at: 1)) }.filter { known.insert($0).inserted }
  }

  /// A blank without an answer stays as it is written.
  package func filled(_ answers: [String: String]) -> String {
    let words = NSMutableString(string: text)
    for match in found.reversed() {
      let name = (text as NSString).substring(with: match.range(at: 1))
      if let answer = answers[name], !answer.isEmpty { words.replaceCharacters(in: match.range, with: answer) }
    }
    return words as String
  }

  /// "Fix the tests" becomes "fix-the-tests": it is a file name and follows "/".
  package static func name(_ typed: String) -> String {
    let edge = CharacterSet(charactersIn: "-")
    var name = typed.precomposedStringWithCanonicalMapping.lowercased()
      .replacingOccurrences(of: #"[^\p{L}\p{M}\p{N}]+"#, with: "-", options: .regularExpression).trimmingCharacters(in: edge)
    while name.utf16.count > 64 { name.removeLast() }
    return name.trimmingCharacters(in: edge)
  }

  /// Those whose name or text holds the words, names first.
  package static func matching(_ prompts: [SavedPrompt], _ query: String) -> [SavedPrompt] {
    guard !query.isEmpty else { return prompts }
    return prompts.filter { $0.name.localizedStandardContains(query) }
      + prompts.filter { !$0.name.localizedStandardContains(query) && $0.text.localizedStandardContains(query) }
  }
}

/// Where a list of prompts lives: a computer, and a project of it or none.
package struct SavedPrompts: Sendable {
  package enum Outcome: Equatable, Sendable { case saved, exists(String) }
  let host: any ProjectSettingsHost
  package let project: String?
  package init(_ host: any ProjectSettingsHost, project: String?) { self.host = host; self.project = project }

  private var at: JSONValue { project.map(JSONValue.string) ?? .null }

  package func list() async throws -> [SavedPrompt] {
    let answer = try await host.projectSettingsRequest("savedPrompts.list", ["projectId": at])
    return try JSONDecoder().decode([SavedPrompt].self, from: JSONEncoder().encode(answer))
  }

  /// `replaces` is the text that the person saw and agreed to replace.
  package func save(_ prompt: SavedPrompt, replaces: String?) async throws -> Outcome {
    let answer = try await host.projectSettingsRequest("savedPrompts.save", ["projectId": at,
      "prompt": .object(["place": .string(prompt.place.rawValue), "name": .string(prompt.name), "text": .string(prompt.text)]),
      "replaces": replaces.map(JSONValue.string) ?? .null])
    guard case .object(let fields) = answer, case .string(let tag)? = fields["_tag"] else { throw FoxClientError.invalidFrame }
    switch tag {
    case "Saved": return .saved
    case "Exists": 
      guard case .string(let text)? = fields["text"] else { throw FoxClientError.invalidFrame }
      return .exists(text)
    default: throw FoxClientError.invalidFrame
    }
  }

  package func remove(_ prompt: SavedPrompt) async throws {
    _ = try await host.projectSettingsRequest("savedPrompts.remove",
      ["projectId": at, "place": .string(prompt.place.rawValue), "name": .string(prompt.name)])
  }
}
