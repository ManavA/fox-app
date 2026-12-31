import Foundation

package struct IssueListPreferences: Codable, Equatable, Sendable {
  package var who = "all"
  package var status = "open"
  package var hideProjects, label: [String]?
  package var host, q, assignee, order: String?

  package init() {}

  package var activeFilterCount: Int {
    [who != "all", status != "open", hideProjects?.isEmpty == false, label?.isEmpty == false,
      host != nil, assignee != nil].count { $0 }
  }
  package var narrowed: Bool { who != "all" || status == "closed" || label?.isEmpty == false || host != nil || assignee != nil }

  package mutating func clearFilters() {
    let kept = (q, order)
    self = Self()
    (q, order) = kept
  }

  package func input(limit: Int = 100, cursors: [String: String]? = nil, refresh: Bool = false) -> [String: JSONValue] {
    var fields: [String: JSONValue] = ["state": .string(status), "involvement": .string(who),
      "limit": .number(Double(limit)), "sort": .string(order ?? "updated")]
    fields["host"] = host.map(JSONValue.string)
    fields["assignee"] = assignee.map(JSONValue.string)
    if let q = q?.trimmingCharacters(in: .whitespacesAndNewlines), !q.isEmpty { fields["query"] = .string(String(q.prefix(200))) }
    if let label, !label.isEmpty { fields["labels"] = .array(label.prefix(20).map(JSONValue.string)) }
    if let hideProjects, !hideProjects.isEmpty {
      fields["excludeProjectIds"] = .array(hideProjects.prefix(1_000).map(JSONValue.string))
    }
    if let cursors, !cursors.isEmpty { fields["cursors"] = .object(cursors.mapValues(JSONValue.string)) }
    if refresh { fields["refresh"] = .bool(true) }
    return fields
  }
}

package struct IssueState: Codable, Equatable, Sendable {
  package var category, name: String
  package var closeReason: String?
}

package struct IssueEntry: Codable, Equatable, Sendable {
  package let tracker, host, scope, key, displayKey: String
  package var title: String
  package let url: String
  package let author: PagePerson?
  package var state: IssueState
  package let createdAt: String
  package var updatedAt: String
  package let closedAt: String?
  package var assignees: [PagePerson]
  package var labels: [PageLabel]
  package var commentCount: Int
  package let projectId, projectTitle: String

  package var id: String { "\(ComputerID.computer(projectId) ?? ""):\(tracker):\(host):\(scope):\(key)" }
  package var ref: [String: JSONValue] {
    ["projectId": .string(projectId), "tracker": .string(tracker), "host": .string(host), "scope": .string(scope),
      "key": .string(key)]
  }
}

package struct IssueListing: Codable, Equatable, Sendable {
  package struct Tracker: Codable, Equatable, Sendable {
    package let tracker, host: String
    package let projectCount: Int
    package let configured: Bool
    package let detail: String?
    package var name: String {
      switch tracker {
      case "github": "GitHub"
      case "gitlab": "GitLab"
      case "linear": "Linear"
      case "jira": "Jira"
      case "bitbucket": "Bitbucket"
      case "azure-devops": "Azure DevOps"
      default: tracker.capitalized
      }
    }
  }
  package struct Failure: Codable, Equatable, Sendable { package let projectId, projectTitle, message: String }
  package var viewers: [String: String]
  package var trackers: [Tracker]
  package var entries: [IssueEntry]
  package var errors: [Failure]
  package var nextCursors: [String: String]

  package mutating func append(_ page: Self) {
    let held = Set(entries.map(\.id))
    entries += page.entries.filter { !held.contains($0.id) }
    viewers.merge(page.viewers) { _, new in new }
    nextCursors = page.nextCursors
    errors = page.errors
  }

  package func groups(sort: String?) -> [(title: String?, entries: [IssueEntry])] {
    let order: (IssueEntry, IssueEntry) -> Bool = {
      sort == "created" ? $0.createdAt > $1.createdAt : $0.updatedAt > $1.updatedAt
    }
    var held = Set<String>()
    let places = (trackers.map { ($0.tracker, $0.host) } + entries.map { ($0.tracker, $0.host) })
      .filter { held.insert($0.0 + "\0" + $0.1).inserted }
    return places.compactMap { kind, host in
      let rows = entries.filter { $0.tracker == kind && $0.host == host }.sorted(by: order)
      guard !rows.isEmpty else { return nil }
      let tracker = trackers.first { $0.tracker == kind && $0.host == host }
      let count = tracker?.projectCount ?? Set(rows.map(\.projectId)).count
      let title = [tracker?.name ?? kind.capitalized, host, "\(count) project\(count == 1 ? "" : "s")"]
        .joined(separator: " · ")
      return (title, rows)
    }
  }
}

package struct IssueDetail: Codable, Equatable, Sendable {
  package struct Comment: Codable, Equatable, Sendable {
    package let id: String
    package let author: PagePerson?
    package let body, createdAt: String
    package let url: String?
    package var reactions: [PageReaction]?
    package let `internal`: Bool?
  }
  package struct Event: Codable, Equatable, Sendable {
    package struct Reference: Codable, Equatable, Sendable {
      package let repository: String
      package let number: Int
      package let kind, url: String
    }
    package let id, kind: String
    package let actor: PagePerson?
    package let createdAt: String
    package let detail: String?
    package let reference: Reference?

    package var text: String {
      let who = actor?.login ?? "Someone"
      let what = detail ?? ""
      return switch kind {
      case "closed": what.isEmpty ? "\(who) closed this" : "\(who) closed this as \(what)"
      case "reopened": "\(who) reopened this"
      case "labeled": "\(who) added \(what)"
      case "unlabeled": "\(who) removed \(what)"
      case "assigned": "\(who) assigned \(what)"
      case "unassigned": "\(who) unassigned \(what)"
      case "renamed": "\(who) renamed this to \(what)"
      case "referenced": "\(who) mentioned this in " + (reference.map { "\($0.repository)#\($0.number)" } ?? what)
      default: what.isEmpty ? "\(who) changed the state" : "\(who) moved this to \(what)"
      }
    }
  }
  package struct Link: Codable, Equatable, Sendable {
    package let repository: String
    package let number: Int
    package let title, url, state: String
    package let isDraft, closesIssue: Bool
  }
  package struct Permissions: Codable, Equatable, Sendable {
    package let setState, comment, edit, labels, assignees: Bool
  }
  package struct Capabilities: Codable, Equatable, Sendable {
    package let edit, comment, labels, assignees, reactions: Bool
    package let internalComments: Bool?
  }

  package let tracker, host, scope, key, displayKey: String
  package var title: String
  package let url: String
  package let author: PagePerson?
  package var state: IssueState
  package let createdAt, updatedAt: String
  package let closedAt: String?
  package var assignees: [PagePerson]
  package var labels: [PageLabel]
  package var commentCount: Int
  package let projectId, projectTitle: String
  package let writable: Bool
  package let capabilities: Capabilities
  package let viewerPermissions: Permissions
  package let states: [IssueState]
  package let viewer: String?
  package var body: String
  package var reactions: [PageReaction]?
  package var comments: [Comment]
  package let commentAudiences: Bool?
  package var commentsCursor: String?
  package let commentsUnavailable: Bool?
  package var events: [Event]
  package let linkedPullRequests: [Link]

  package enum Item { case comment(Comment), event(Event)
    package var date: String { switch self { case .comment(let one): one.createdAt; case .event(let one): one.createdAt } }
  }
  package var activity: [Item] {
    (comments.map(Item.comment) + events.map(Item.event)).sorted { $0.date < $1.date }
  }
  package var otherStates: [IssueState] {
    states.filter { $0.name != state.name || $0.category != state.category || $0.closeReason != nil && $0.closeReason != state.closeReason }
  }
}

package struct IssueComments: Codable, Sendable {
  package let comments: [IssueDetail.Comment]
  package let nextCursor: String?
}
