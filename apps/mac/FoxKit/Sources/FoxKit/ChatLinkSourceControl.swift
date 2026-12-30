import Foundation

package struct ChatPullRequestRef: Encodable, Sendable, Equatable {
  package let projectId, host, repository: String
  package let number: Int

  package init(projectId: String, host: String, repository: String, number: Int) {
    self.projectId = projectId
    self.host = host
    self.repository = repository
    self.number = number
  }
}

package struct ChatIssueRef: Encodable, Sendable, Equatable {
  package let projectId, tracker, host, scope, key: String

  package init(projectId: String, tracker: String, host: String, scope: String, key: String) {
    self.projectId = projectId
    self.tracker = tracker
    self.host = host
    self.scope = scope
    self.key = key
  }
}

package struct ChatLinkedItemDetail: Decodable, Sendable {
  package let title, body: String
}

package struct ChatPullRequestDiff: Decodable, Sendable {
  package let patch: String
  package let nextCursor: String?
  package let truncated: Bool
}

package protocol ChatLinkSourceControl: Sendable {
  func chatPullRequest(_ ref: ChatPullRequestRef) async throws -> ChatLinkedItemDetail
  func chatIssue(_ ref: ChatIssueRef) async throws -> ChatLinkedItemDetail
  func chatPullRequestDiff(_ ref: ChatPullRequestRef, cursor: String?) async throws -> ChatPullRequestDiff
}

extension RemoteServer: ChatLinkSourceControl {
  package func chatPullRequest(_ ref: ChatPullRequestRef) async throws -> ChatLinkedItemDetail {
    try await read("pullRequests.detail", ref)
  }

  package func chatIssue(_ ref: ChatIssueRef) async throws -> ChatLinkedItemDetail {
    try await read("issues.detail", ref)
  }

  package func chatPullRequestDiff(_ ref: ChatPullRequestRef, cursor: String?) async throws -> ChatPullRequestDiff {
    struct Input: Encodable {
      let projectId, host, repository: String
      let number: Int
      let cursor: String?
    }
    let input = Input(projectId: ref.projectId, host: ref.host, repository: ref.repository,
      number: ref.number, cursor: cursor)
    return try await link.chatPullRequestDiff(JSONEncoder().encode(input))
  }
}
