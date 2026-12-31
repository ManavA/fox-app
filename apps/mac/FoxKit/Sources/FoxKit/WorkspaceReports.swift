import Foundation

package struct PullRequestListPreferences: Codable, Equatable, Sendable {
  package var state = "open"
  package var involvement = "all"
  package var environmentId, projectId, host, q, draft, review, checks, author, sort: String?
  package var labels: [String]?

  package init() {}
}
