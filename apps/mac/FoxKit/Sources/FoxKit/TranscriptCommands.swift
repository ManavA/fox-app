import Foundation

extension RemoteServer {
  package func forkResponse(chat: String, run: String, target: String) async throws {
    struct Point: Encodable, Sendable {
      let type = "run"
      let runId: String
    }
    struct Input: Encodable, Sendable {
      let type = "thread.fork"
      let commandId = UUID().uuidString
      let createdBy = "user"
      let creationSource = "web"
      let sourceThreadId, targetThreadId: String
      let sourcePoint: Point
    }
    try await link.call(
      Wire.dispatch,
      Input(
        sourceThreadId: chat, targetThreadId: target,
        sourcePoint: Point(runId: run)))
  }

  package func saveTranscriptPlan(cwd: String, path: String, markdown: String) async throws
    -> String
  {
    struct Result: Decodable, Sendable { let relativePath: String }
    let result: Result = try await read(
      "projects.writeFile",
      ["cwd": cwd, "relativePath": path, "contents": markdown])
    return result.relativePath
  }
}

extension RemoteServer {
  package func answerTranscriptQuestion(
    chat: String, request: String,
    answers: [String: QuestionAnswer], attachments: [String: [Attachment]]
  ) async throws {
    struct Input: Encodable, Sendable {
      let type = "runtime-request.respond"
      let commandId = UUID().uuidString
      let threadId, requestId: String
      let answers: [String: QuestionAnswer]
      let attachmentsByQuestionId: [String: [Attachment]]
    }
    try await link.call(
      Wire.dispatch,
      Input(
        threadId: chat, requestId: request,
        answers: answers, attachmentsByQuestionId: attachments))
  }
}

extension RemoteServer {
  package func retryTranscriptCheckout(chat: String, run: String, local: Bool) async throws {
    struct Input: Encodable, Sendable {
      let type = "prepared-run.retry"
      let commandId = UUID().uuidString
      let threadId, runId: String
      let useLocalBase: Bool?
    }
    try await link.call(
      Wire.dispatch,
      Input(
        threadId: chat, runId: run,
        useLocalBase: local ? true : nil))
  }
}

package struct TranscriptSearchResult: Decodable, Sendable {
  package struct Match: Decodable, Sendable {
    package let entryId: String
    package let occurrence: Int
  }
  package let activeIndex, totalMatches: Int
  package let match: Match?
}

extension RemoteServer {
  package func searchTranscript(chat: String, query: String, index: Int, dark: Bool) async throws
    -> TranscriptSearchResult
  {
    struct Input: Encodable, Sendable {
      let threadId, query, theme: String
      let index: Int
    }
    return try await read(
      "orchestration.searchThread",
      Input(
        threadId: chat, query: query,
        theme: dark ? "dark" : "light", index: index))
  }
}

package struct CommandOutputFrame: Decodable, Sendable {
  package let kind: String
  package let text: String
  package let truncated: Bool
  package let running: Bool
  package let savedOutputPath: String?

  package init(kind: String, text: String, truncated: Bool, running: Bool, savedOutputPath: String? = nil) {
    self.kind = kind
    self.text = text
    self.truncated = truncated
    self.running = running
    self.savedOutputPath = savedOutputPath
  }
}

package protocol CommandOutputReader {
  func commandOutput(thread: String, item: String) -> AsyncThrowingStream<CommandOutputFrame, Error>
}

extension RemoteServer: CommandOutputReader {
  package func commandOutput(thread: String, item: String) -> AsyncThrowingStream<CommandOutputFrame, Error> {
    AsyncThrowingStream { continuation in
      Task { [link] in await link.subscribe(.commandOutput(thread, item, continuation)) }
    }
  }
}
