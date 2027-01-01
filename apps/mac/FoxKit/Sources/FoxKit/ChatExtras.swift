import Foundation

/// What a chat can start or hold beside its messages: a side question and the pull requests that belong to it.
package protocol ChatExtras: Sendable {
  func startSideChat(from chat: String, target: String) async throws
  func sendSideChatMessage(chat: String, text: String, message: String) async throws
  func confirmSideChatMessage(chat: String, message: String) async throws -> Bool
  func discardUnusedSideChat(_ chat: String) async throws
  func linkPullRequest(_ key: PullRequestKey, url: String, chat: String) async throws
  func unlinkPullRequest(_ key: PullRequestKey, chat: String) async throws
  func watchPullRequest(_ key: PullRequestKey, chat: String, watching: Bool) async throws
}

package struct PullRequestKey: Sendable, Hashable {
  package let host, repository: String
  package let number: Int

  package init(host: String, repository: String, number: Int) {
    self.host = host
    self.repository = repository
    self.number = number
  }
}

struct SideChatInput: Encodable, Sendable {
  struct Point: Encodable, Sendable { let type = "latest_stable" }
  let type = "thread.fork"
  let commandId: String
  let createdBy = "user", creationSource = "web"
  let sourceThreadId, targetThreadId: String
  let sourcePoint = Point()
  let sideChat = true
  let title = "Side chat"

  /// A second try for the same target repeats the first command, so it can never make a second chat.
  init(from chat: String, target: String) {
    commandId = "side-chat-" + target
    sourceThreadId = chat
    targetThreadId = target
  }
}

struct UnusedChatInput: Encodable, Sendable {
  let type = "thread.delete"
  let commandId = UUID().uuidString
  let threadId: String
  let onlyIfUnused = true
}

struct PullRequestLinkInput: Encodable, Sendable {
  let type: String
  let commandId = UUID().uuidString
  let threadId, host, repository: String
  let number: Int
  var url, source: String?
  var watching: Bool?

  init(_ action: String, _ key: PullRequestKey, chat: String) {
    type = "thread.pull-request." + action
    threadId = chat
    host = key.host
    repository = key.repository
    number = key.number
  }
}

extension RemoteServer: ChatExtras {
  package func startSideChat(from chat: String, target: String) async throws {
    try await link.call(Wire.dispatch, SideChatInput(from: chat, target: target))
  }

  package func sendSideChatMessage(chat: String, text: String, message: String) async throws {
    try await link.call(Wire.dispatch, WireSend(type: Wire.messageDispatch, commandId: message, threadId: chat,
      createdBy: "user", creationSource: "web", messageId: message, text: text, attachments: [],
      dispatchMode: Delivery.immediate.wire, freshContext: nil, manualContinuationOfRunId: nil, context: nil))
  }

  package func confirmSideChatMessage(chat: String, message: String) async throws -> Bool {
    struct Input: Encodable {
      let threadId: String
      let fields = ["runs"]
    }
    struct Projection: Decodable, Sendable {
      struct Thread: Decodable { let id: String; let archivedAt, deletedAt: String? }
      struct Run: Decodable { let userMessageId: String }
      let thread: Thread
      let runs: [Run]
    }
    let projection: Projection = try await read("orchestration.getThreadProjection", Input(threadId: chat))
    return projection.thread.id == chat && projection.thread.archivedAt == nil && projection.thread.deletedAt == nil
      && projection.runs.contains { $0.userMessageId == message }
  }

  package func discardUnusedSideChat(_ chat: String) async throws {
    try await link.call(Wire.dispatch, UnusedChatInput(threadId: chat))
  }

  package func linkPullRequest(_ key: PullRequestKey, url: String, chat: String) async throws {
    var input = PullRequestLinkInput("link", key, chat: chat)
    input.url = url
    input.source = "manual"
    try await link.call(Wire.dispatch, input)
  }

  package func unlinkPullRequest(_ key: PullRequestKey, chat: String) async throws {
    try await link.call(Wire.dispatch, PullRequestLinkInput("unlink", key, chat: chat))
  }

  package func watchPullRequest(_ key: PullRequestKey, chat: String, watching: Bool) async throws {
    var input = PullRequestLinkInput("watch", key, chat: chat)
    input.watching = watching
    try await link.call(Wire.dispatch, input)
  }
}
