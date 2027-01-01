import Foundation

/// The user guide of Fox: the same pages as on the web, in the order of its first page.
struct HelpGuide {
  struct Page: Equatable {
    let id, title, text: String
    let part: String?
  }
  struct Match: Equatable {
    let page: Page
    /// The first line with the words, or nil when the title has them.
    let line: String?
  }

  /// The first only sends old links on, the second swaps the web pages of the other desktop app.
  static let left: Set<String> = ["cursor", "custom-frontends"]

  static let folder: URL? = {
    if let page = AppResources.url("README", "md", in: "Guide") { return page.deletingLastPathComponent() }
    #if DEBUG
      let source = URL(filePath: #filePath).appending(path: "../../../../../docs/user").standardized
      return FileManager.default.fileExists(atPath: source.path) ? source : nil
    #else
      return nil
    #endif
  }()

  static let shared = HelpGuide(folder: folder)

  let folder: URL?
  let pages: [Page]

  init(folder: URL?) {
    self.folder = folder
    let files = folder.flatMap { try? FileManager.default.contentsOfDirectory(at: $0, includingPropertiesForKeys: nil) } ?? []
    let texts = files.filter { $0.pathExtension == "md" }.compactMap { file -> (String, String)? in
      let id = file.deletingPathExtension().lastPathComponent
      guard !Self.left.contains(id), let text = try? String(contentsOf: file, encoding: .utf8) else { return nil }
      return (id, Self.body(text))
    }
    pages = Self.ordered(Dictionary(texts, uniquingKeysWith: { first, _ in first }))
  }

  static func body(_ source: String) -> String {
    let text = source.replacing(/\A---\n[\s\S]*?\n---\n/, with: "")
    return text.components(separatedBy: "\n").filter { line in !left.contains { line.hasPrefix("- [") && line.contains("](./\($0).md)") } }
      .joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
  }

  static func ordered(_ texts: [String: String]) -> [Page] {
    var places = [String: (at: Int, part: String)](), part = ""
    for line in (texts["README"] ?? "").components(separatedBy: "\n") {
      if line.hasPrefix("### ") { part = String(line.dropFirst(4)) }
      if let id = line.firstMatch(of: /^- \[[^\]]*\]\(\.\/([^)]+)\.md\)/).map({ String($0.1) }), places[id] == nil {
        places[id] = (places.count, part)
      }
    }
    func at(_ id: String) -> Int { id == "README" ? -1 : places[id]?.at ?? places.count }
    return texts.map { id, text in
      let title = text.components(separatedBy: "\n").first { $0.hasPrefix("# ") }.map { String($0.dropFirst(2)) } ?? id
      return Page(id: id, title: title.replacingOccurrences(of: "`", with: ""), text: text, part: places[id]?.part)
    }.sorted { (at($0.id), $0.title) < (at($1.id), $1.title) }
  }

  func page(_ id: String) -> Page? { pages.first { $0.id == id } }

  /// Pages that have every word: in the title first, then in a heading, then in the text.
  func search(_ query: String) -> [Match] {
    let words = query.split(whereSeparator: \.isWhitespace).map(String.init)
    guard !words.isEmpty else { return [] }
    func has(_ text: String) -> Bool { words.allSatisfy { text.localizedCaseInsensitiveContains($0) } }
    let found = pages.compactMap { page -> (rank: Int, match: Match)? in
      if has(page.title) { return (0, Match(page: page, line: nil)) }
      guard has(page.text) else { return nil }
      let lines = page.text.components(separatedBy: "\n")
      let heading = lines.first { $0.hasPrefix("##") && has($0) }
      let line = heading ?? lines.first(where: has)
      return (heading != nil ? 1 : line != nil ? 2 : 3, Match(page: page, line: line.map(Self.plain)))
    }
    return found.enumerated().sorted { ($0.element.rank, $0.offset) < ($1.element.rank, $1.offset) }.map(\.element.match)
  }

  private static func plain(_ line: String) -> String {
    line.replacing(/\]\([^)]*\)/, with: "").replacing(/^\s*(?:[-*+>]|\d+\.)\s*/, with: "")
      .replacing(/[*`#|\[\]!]/, with: "").trimmingCharacters(in: .whitespaces)
  }

  /// The name that a link to a heading uses.
  static func slug(_ heading: String) -> String {
    String(heading.lowercased().filter { $0.isLetter || $0.isNumber || $0.isWhitespace || $0 == "-" })
      .trimmingCharacters(in: .whitespaces).replacing(/\s/, with: "-")
  }

  /// A link inside the guide: the page, or nil for the same one, and the heading.
  static func target(_ link: String) -> (page: String?, section: String?)? {
    guard let match = link.firstMatch(of: /^(?:(?:\.\/)?([\w-]+)\.md)?(?:#(.+))?$/), !link.isEmpty else { return nil }
    return (match.1.map(String.init), match.2.map(String.init))
  }

  /// The page about what was open when the person asked for help.
  static func id(page: PageKind?, usage: Bool, settings: Settings.Page?) -> String {
    if let settings {
      switch settings {
      case .appearance: return "appearance"
      case .agents: return "providers-codex"
      case .keyboard: return "keybindings"
      case .access, .computers: return "remote-access"
      case .projects: return "project-settings"
      case .tools: return "tools"
      case .voice: return "voice-input"
      case .sourceControl: return "source-control"
      case .scheduling: return "scheduled-tasks"
      case .permissions: return "computer-control"
      case .localModels: return "local-models"
      case .decisionEngine: return "decision-engine"
      case .secrets: return "secrets"
      case .diagnostics: return "diagnostics"
      case .licenses: return "open-source-licenses"
      default: return "README"
      }
    }
    if usage { return "usage" }
    switch page {
    case .pulls, .issues: return "source-control"
    case .workflows: return "workflows"
    default: return "README"
    }
  }
}
