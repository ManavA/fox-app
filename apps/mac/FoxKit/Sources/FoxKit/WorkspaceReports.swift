import Foundation

package struct PullRequestListPreferences: Codable, Equatable, Sendable {
  package var state = "open"
  package var involvement = "all"
  package var environmentId, projectId, host, q, draft, review, checks, author, sort: String?
  package var labels: [String]?

  package init() {}
}

package struct WorkspacePullRequests: Decodable, Sendable {
  package struct Entry: Decodable, Sendable {
    package let title, url, repository, projectTitle, state, updatedAt, createdAt: String
    package let number, additions, deletions: Int
    package let isDraft: Bool
  }
  package struct Failure: Decodable, Sendable {
    package let projectTitle, message: String
  }
  package let entries: [Entry]
  package let errors: [Failure]
  package let truncated: Bool
}

package struct WorkspaceUsage: Decodable, Sendable {
  package struct Bucket: Decodable, Sendable {
    package struct Totals: Decodable, Sendable {
      package let uncachedInputTokens, cachedInputTokens, cacheCreationTokens, outputTokens: Int
      package var tokens: Int { uncachedInputTokens + cachedInputTokens + cacheCreationTokens + outputTokens }
    }
    package let provider, model: String
    package let totals: Totals
    package let costUsd: Double
  }
  package struct AccessRequest: Decodable, Sendable {
    package let provider, instanceId, driver: String
    package let paths: [String]
  }
  package struct Source: Decodable, Sendable { package let status: String }
  package let buckets: [Bucket]
  package let accessRequests: [AccessRequest]?
  package let sources: [Source]
}

package protocol WorkspaceReportReader: Sendable {
  func listPullRequests(_ preferences: PullRequestListPreferences) async throws -> WorkspacePullRequests
  func usageReport(days: Int) async throws -> WorkspaceUsage
}

extension RemoteServer: WorkspaceReportReader {
  package func listPullRequests(_ preferences: PullRequestListPreferences) async throws -> WorkspacePullRequests {
    struct Input: Encodable, Sendable {
      struct Filters: Encodable, Sendable {
        let draft, review, checks, author: String?
        let labels: [[String]]?
      }
      let state, involvement: String
      let projectId, host, query: String?
      let filters: Filters
      let limit = 100
    }
    return try await read("pullRequests.list", Input(
      state: preferences.state, involvement: preferences.involvement,
      projectId: preferences.projectId, host: preferences.host, query: preferences.q,
      filters: .init(draft: preferences.draft, review: preferences.review, checks: preferences.checks,
        author: preferences.author, labels: preferences.labels?.map { [$0] })))
  }

  package func usageReport(days: Int) async throws -> WorkspaceUsage {
    let calendar = Calendar.current
    let today = calendar.startOfDay(for: .now)
    let since = calendar.date(byAdding: .day, value: 1 - days, to: today) ?? today
    let formatter = DateFormatter()
    formatter.locale = Locale(identifier: "en_US_POSIX")
    formatter.calendar = Calendar(identifier: .gregorian)
    formatter.timeZone = calendar.timeZone
    formatter.dateFormat = "yyyy-MM-dd"
    return try await read("server.getUsageSummary", [
      "sinceDay": formatter.string(from: since), "untilDay": formatter.string(from: today),
      "timeZone": calendar.timeZone.identifier,
    ])
  }
}
