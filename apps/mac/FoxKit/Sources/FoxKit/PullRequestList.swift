import Foundation

package struct PullRequestEntry: Codable, Equatable, Sendable {
  package let provider, host, projectId, projectTitle, repository: String
  package let number: Int
  package var title: String
  package let url: String
  package let author: PagePerson?
  package let headBranch, baseBranch: String
  package var state: String
  package var isDraft: Bool
  package var mergeability: String
  package var additions, deletions: Int
  package let createdAt: String
  package var updatedAt: String
  package let viewerReviewRequested: Bool
  package var labels: [PageLabel]
  package var reviewDecision, checksState, viewer: String?

  package var key: String { "\(ComputerID.computer(projectId) ?? ""):\(host):\(repository)#\(number)" }
  package var ref: [String: JSONValue] {
    ["projectId": .string(projectId), "host": .string(host), "repository": .string(repository),
      "number": .number(Double(number))]
  }
  package var size: Int { additions + deletions }

  package var priority: Int {
    if state != "open" { return 6 }
    if mergeability == "conflicting" { return 0 }
    if reviewDecision == "changes-requested" { return 1 }
    if checksState == "failing" { return 2 }
    if isDraft { return 3 }
    return checksState == "passing" && reviewDecision == "approved" ? 5 : 4
  }

  package var readiness: Int {
    if mergeability == "conflicting" { return 4 }
    if state != "open" { return 3 }
    if isDraft { return 2 }
    guard checksState == "passing" else { return 2 }
    return reviewDecision == "approved" ? 0 : 1
  }

  package enum Tone: Sendable { case good, bad, waiting, quiet, asks }

  package var status: (text: String, tone: Tone)? {
    guard state == "open" else { return nil }
    if checksState == "failing" { return ("Checks failing", .bad) }
    if mergeability == "conflicting" { return ("Conflicts with " + baseBranch, .bad) }
    if reviewDecision == "changes-requested" { return ("Changes requested", .bad) }
    if isDraft { return ("Draft", .quiet) }
    if viewerReviewRequested { return ("Your review", .asks) }
    if checksState == "pending" { return ("Checks running", .waiting) }
    if reviewDecision == "review-required" { return ("Review required", .waiting) }
    if checksState == "passing" {
      return (reviewDecision == "approved" && mergeability == "mergeable" ? "Ready to merge" : "Checks passed", .good)
    }
    return ("Checks not known", .quiet)
  }
}

package struct PullRequestListing: Codable, Equatable, Sendable {
  package struct Provider: Codable, Equatable, Sendable {
    package let host, kind: String
    package let searchesOnHost: Bool
    package let projectCount: Int
    package let configured: Bool
    package let detail: String?
  }
  package struct Failure: Codable, Equatable, Sendable {
    package let projectId, projectTitle, message: String
    package let reason: String?
  }
  package var viewers: [String: String]
  package var providers: [Provider]
  package var entries: [PullRequestEntry]
  package var errors: [Failure]
  package var truncated: Bool
  package var nextCursors: [String: String]

  package mutating func append(_ page: Self) {
    let held = Set(entries.map(\.key))
    entries += page.entries.filter { !held.contains($0.key) }
    viewers.merge(page.viewers) { _, new in new }
    nextCursors = page.nextCursors
    truncated = page.truncated
    errors = page.errors
  }
}

package struct PullRequestFilters: Equatable, Sendable {
  package var draft, review, checks, author: String?
  package var authorsConflict = false
  package var labels = [[String]]()
  package var excluded = [String]()

  package init() {}

  package var wire: JSONValue {
    var fields = [String: JSONValue]()
    fields["draft"] = draft.map(JSONValue.string)
    fields["review"] = review.map(JSONValue.string)
    fields["checks"] = checks.map(JSONValue.string)
    fields["author"] = author.map(JSONValue.string)
    if !labels.isEmpty { fields["labels"] = .array(labels.prefix(10).map { .array($0.map(JSONValue.string)) }) }
    if !excluded.isEmpty { fields["excludedLabels"] = .array(excluded.prefix(10).map(JSONValue.string)) }
    return .object(fields)
  }

  package func accepts(_ entry: PullRequestEntry, viewer: String?) -> Bool {
    if let draft, entry.isDraft != (draft == "only") { return false }
    if let review, review == "none" ? entry.reviewDecision != nil : entry.reviewDecision != review { return false }
    if let checks, let state = entry.checksState, state != checks { return false }
    if !labels.isEmpty || !excluded.isEmpty {
      let held = Set(entry.labels.map { Self.key($0.name) })
      guard labels.allSatisfy({ $0.contains { held.contains(Self.key($0)) } }),
        !excluded.contains(where: { held.contains(Self.key($0)) }) else { return false }
    }
    guard let author else { return !authorsConflict }
    let login = ["me", "@me"].contains(author.lowercased()) ? viewer ?? author : author
    return entry.author?.login.lowercased() == login.lowercased()
  }

  static func key(_ name: String) -> String { name.trimmingCharacters(in: .whitespaces).lowercased() }
}

package enum PullRequestQuery {
  private static let ignored = Set("""
    archived assignee base closed commenter comments created head in interactions involves language linked \
    mentions merged milestone no org project reactions repo review-involves review-requested reviewed-by sort \
    state team team-review-requested team-review-requested-user updated user user-review-requested
    """.split(separator: " ").map(String.init))
  private static let reviews = ["approved": "approved", "changes_requested": "changes-requested",
    "changes-requested": "changes-requested", "required": "review-required",
    "review-required": "review-required", "none": "none"]
  private static let checks = ["success": "passing", "passing": "passing", "failure": "failing", "failing": "failing"]

  static func pieces(_ raw: String, separator: (Character) -> Bool) -> [String] {
    var result = [String](), current = "", quoted = false
    for character in raw {
      if character == "\"" { quoted.toggle() }
      if !quoted, separator(character) {
        if !current.isEmpty { result.append(current) }
        current = ""
      } else {
        current.append(character)
      }
    }
    return current.isEmpty ? result : result + [current]
  }

  private static func plain(_ raw: String) -> String {
    raw.replacingOccurrences(of: "\"", with: "").trimmingCharacters(in: .whitespaces)
  }

  private static func names(_ raw: String) -> [String] {
    var seen = Set<String>()
    return pieces(raw) { $0 == "," }.map { String(plain($0).prefix(200)) }
      .filter { !$0.isEmpty && seen.insert(PullRequestFilters.key($0)).inserted }.prefix(10).map { $0 }
  }

  package static func parse(_ raw: String) -> (text: String, filters: PullRequestFilters) {
    var words = [String](), filters = PullRequestFilters()
    for token in pieces(raw, separator: \.isWhitespace) {
      if !apply(token, to: &filters) {
        let word = plain(token)
        if !word.isEmpty { words.append(word) }
      }
    }
    return (String(words.joined(separator: " ").prefix(200)), filters)
  }

  private static func apply(_ token: String, to filters: inout PullRequestFilters) -> Bool {
    let negated = token.hasPrefix("-")
    let body = negated ? String(token.dropFirst()) : token
    guard let colon = body.firstIndex(of: ":") else { return false }
    let namespace = String(body[..<colon]), rest = String(body[body.index(after: colon)...])
    guard namespace.first?.isLetter == true,
      namespace.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || "_-".contains($0)) }) else { return false }
    let value = plain(rest), lowered = value.lowercased()
    guard !value.isEmpty else { return false }
    func add(_ names: [String]) -> Bool {
      guard !names.isEmpty else { return false }
      if negated { filters.excluded += names.filter { !filters.excluded.contains($0) } }
      else if !filters.labels.contains(names) { filters.labels.append(names) }
      return true
    }
    switch namespace.lowercased() {
    case "label": return add(names(rest))
    case "author":
      guard !negated else { return true }
      let login = value.hasPrefix("@") && lowered != "@me" ? String(value.dropFirst()) : value
      let key = { (name: String) in name.lowercased() == "@me" ? "me" : name.lowercased() }
      if let held = filters.author, key(held) != key(login) {
        filters.author = nil
        filters.authorsConflict = true
      } else if !filters.authorsConflict { filters.author = login }
      return true
    case "draft":
      guard ["true", "false"].contains(lowered) else { return false }
      filters.draft = (lowered == "true") != negated ? "only" : "hide"
      return true
    case "review":
      guard let review = reviews[lowered] else { return false }
      if !negated { filters.review = review }
      return true
    case "status", "checks":
      if namespace.lowercased() == "status", lowered == "pending" { return true }
      guard let state = checks[lowered] else { return false }
      if !negated { filters.checks = state }
      return true
    case "is":
      if lowered == "draft" { filters.draft = negated ? "hide" : "only" }
      return true
    case let other where ignored.contains(other): return true
    case "type" where lowered == "pr" && !negated: return true
    default:
      guard !value.hasPrefix("/"), !(namespace.count == 1 && value.hasPrefix("\\")) else { return false }
      return add(names(rest).map { $0.contains(":") ? $0 : namespace + ":" + $0 })
    }
  }

  package static func removing(_ key: String, from raw: String) -> String {
    pieces(raw, separator: \.isWhitespace).filter { token in
      let filters = parse(token).filters
      return switch key {
      case "author": filters.author == nil
      case "draft": filters.draft == nil
      case "review": filters.review == nil
      case "checks": filters.checks == nil
      case "label": filters.labels.isEmpty
      default: true
      }
    }.joined(separator: " ")
  }

  package static func pullRequestURL(_ text: String) -> (host: String, repository: String, number: Int)? {
    guard let url = URL(string: text.trimmingCharacters(in: .whitespacesAndNewlines)), let host = url.host,
      url.scheme == "https" || url.scheme == "http" else { return nil }
    let parts = url.pathComponents.filter { $0 != "/" }
    guard let index = parts.firstIndex(where: { ["pull", "pulls", "pull-requests", "merge_requests"].contains($0) }),
      parts.indices.contains(index + 1), let number = Int(parts[index + 1]) else { return nil }
    let repository = parts[..<index].filter { $0 != "-" }.joined(separator: "/")
    return repository.isEmpty ? nil : (host.lowercased(), repository, number)
  }
}

package struct PullRequestGroup: Equatable, Sendable {
  package let title: String?
  package var entries: [PullRequestEntry]
}

extension PullRequestListPreferences {
  package static let sorts = [("ready", "Merge readiness"), ("blocked", "Blocked on me"),
    ("updated", "Recently updated"), ("newest", "Newest shown"), ("oldest", "Oldest shown"),
    ("largest", "Largest shown"), ("smallest", "Smallest shown")]

  package var menuFilters: PullRequestFilters {
    var filters = PullRequestFilters()
    filters.draft = draft
    filters.review = review
    filters.checks = checks
    filters.author = author
    filters.labels = (labels ?? []).map { [$0] }
    return filters
  }

  package var filters: PullRequestFilters {
    let typed = PullRequestQuery.parse(q ?? "").filters
    var result = menuFilters
    result.draft = typed.draft ?? draft
    result.review = typed.review ?? review
    result.checks = typed.checks ?? checks
    if typed.authorsConflict { result.author = nil } else { result.author = typed.author ?? author }
    result.authorsConflict = typed.authorsConflict
    result.labels += typed.labels.filter { !result.labels.contains($0) }
    result.excluded = typed.excluded
    return result
  }

  package var activeFilterCount: Int {
    [state != "open", involvement != "all", draft != nil, review != nil, checks != nil, author != nil,
      labels?.isEmpty == false, projectId != nil, host != nil, environmentId != nil].count { $0 }
  }

  package var searchText: String { PullRequestQuery.parse(q ?? "").text }
  package var narrowed: Bool { activeFilterCount > (state == "open" ? 0 : 1) || filters != PullRequestFilters() }

  package mutating func clearFilters() {
    let kept = (q, sort)
    self = Self()
    (q, sort) = kept
  }

  package func input(limit: Int = 100, cursors: [String: String]? = nil) -> [String: JSONValue] {
    var fields: [String: JSONValue] = ["state": .string(state), "involvement": .string(involvement),
      "filters": filters.wire, "limit": .number(Double(limit))]
    fields["projectId"] = projectId.map(JSONValue.string)
    fields["host"] = host.map(JSONValue.string)
    if !searchText.isEmpty { fields["query"] = .string(searchText) }
    if let cursors, !cursors.isEmpty { fields["cursors"] = .object(cursors.mapValues(JSONValue.string)) }
    return fields
  }

  package func groups(_ listing: PullRequestListing) -> [PullRequestGroup] {
    let text = searchText, terms = PageText.fold(text).split(whereSeparator: \.isWhitespace), filters = filters
    let hosted = Set(listing.providers.filter(\.searchesOnHost).map(\.host))
    func viewer(_ entry: PullRequestEntry) -> String? {
      (entry.viewer ?? listing.viewers[(ComputerID.computer(entry.projectId) ?? "") + " " + entry.host]
        ?? listing.viewers[entry.host])?.lowercased()
    }
    func authored(_ entry: PullRequestEntry) -> Bool {
      guard let login = viewer(entry) else { return false }
      return entry.author?.login.lowercased() == login
    }
    let shown = listing.entries.filter { entry in
      guard state == "all" || entry.state == state, projectId == nil || entry.projectId == projectId,
        host == nil || entry.host == host,
        environmentId == nil || (ComputerID.computer(entry.projectId) ?? "") == environmentId,
        filters.accepts(entry, viewer: filters.author == nil ? nil : viewer(entry)) else { return false }
      if involvement == "reviewing", !entry.viewerReviewRequested { return false }
      if involvement == "authored", !authored(entry) { return false }
      if terms.isEmpty || hosted.contains(entry.host) { return true }
      let index = PageText.fold("#\(entry.number) \(entry.title) \(entry.repository) \(entry.headBranch) \(entry.author?.login ?? "")")
      return terms.allSatisfy { index.contains($0) }
    }
    if involvement != "all" { return shown.isEmpty ? [] : [.init(title: nil, entries: order(shown, role: involvement))] }
    var mine = [PullRequestEntry](), asked = [PullRequestEntry](), others = [PullRequestEntry]()
    for entry in shown {
      if authored(entry) { mine.append(entry) } else if entry.viewerReviewRequested { asked.append(entry) }
      else { others.append(entry) }
    }
    return [("Authored", mine, "authored"), ("Review requested", asked, "reviewing"), ("Others", others, "all")]
      .filter { !$0.1.isEmpty }.map { .init(title: $0.0, entries: order($0.1, role: $0.2)) }
  }

  private func order(_ entries: [PullRequestEntry], role: String) -> [PullRequestEntry] {
    switch sort ?? "ready" {
    case "ready" where searchText.isEmpty:
      return order(entries, by: {
        ($0.readiness, $0.size > 0 ? 0 : 1, $0.size, -(PageText.date($0.updatedAt) ?? .distantPast).timeIntervalSinceReferenceDate)
      }, before: <)
    case "blocked" where role == "authored" && searchText.isEmpty:
      return order(entries, by: {
        ($0.priority, -(PageText.date($0.updatedAt) ?? .distantPast).timeIntervalSinceReferenceDate)
      }, before: <)
    case "newest": return order(entries, by: { PageText.date($0.createdAt) ?? .distantPast }, before: >)
    case "oldest": return order(entries, by: { PageText.date($0.createdAt) ?? .distantPast }, before: <)
    case "largest": return order(entries, by: { $0.size }, before: >)
    case "smallest": return order(entries, by: { ($0.size > 0 ? 0 : 1, $0.size) }, before: <)
    default: return order(entries, by: { PageText.date($0.updatedAt) ?? .distantPast }, before: >)
    }
  }

  private func order<Key>(_ entries: [PullRequestEntry], by key: (PullRequestEntry) -> Key, before: (Key, Key) -> Bool)
    -> [PullRequestEntry]
  {
    let keys = entries.map(key)
    return entries.indices.sorted { before(keys[$0], keys[$1]) }.map { entries[$0] }
  }
}
