import Foundation

/// A chat or terminal that the end of the server cut off.
package struct InterruptedWork: Decodable, Sendable, Equatable, Identifiable {
  package enum Kind: String, Codable, Sendable { case chat, terminal }
  package let kind: Kind
  package let threadId, title: String
  package let runId, terminalId, cwd, worktreePath, command: String?

  package var id: String { kind.rawValue + ":" + threadId + ":" + (runId ?? terminalId ?? "") }
}

package protocol InterruptedWorkServer: Sendable {
  func interruptedWork() async throws -> [InterruptedWork]
  func continueWork(_ item: InterruptedWork) async throws
  func resolveWork(_ item: InterruptedWork) async throws
}

extension RemoteServer: InterruptedWorkServer {
  package func interruptedWork() async throws -> [InterruptedWork] {
    try await read("server.listRebootWork", [String: String]())
  }

  package func continueWork(_ item: InterruptedWork) async throws {
    switch item.kind {
    case .chat:
      guard let run = item.runId else { throw FoxClientError.invalidFrame }
      // The same names each time, so that a second press or a second window starts nothing twice.
      try await link.call(Wire.dispatch, WireSend(
        type: Wire.messageDispatch, commandId: "command:reboot-continue:" + run, threadId: item.threadId,
        createdBy: "user", creationSource: "web", messageId: "message:reboot-continue:" + run, text: "",
        attachments: [], dispatchMode: Delivery.immediate.wire, freshContext: nil,
        manualContinuationOfRunId: run, context: nil))
    case .terminal:
      struct Input: Encodable, Sendable {
        let threadId, terminalId, cwd: String
        let worktreePath: String?
        enum Key: String, CodingKey { case threadId, terminalId, cwd, worktreePath }
        func encode(to encoder: Encoder) throws {
          var fields = encoder.container(keyedBy: Key.self)
          try fields.encode(threadId, forKey: .threadId)
          try fields.encode(terminalId, forKey: .terminalId)
          try fields.encode(cwd, forKey: .cwd)
          try fields.encode(worktreePath, forKey: .worktreePath)
        }
      }
      guard let terminal = item.terminalId, let cwd = item.cwd else { throw FoxClientError.invalidFrame }
      try await link.call(Wire.open, Input(threadId: item.threadId, terminalId: terminal, cwd: cwd,
        worktreePath: item.worktreePath))
    }
  }

  package func resolveWork(_ item: InterruptedWork) async throws {
    var fields = ["kind": item.kind.rawValue, "threadId": item.threadId]
    if item.kind == .chat { fields["runId"] = item.runId } else { fields["terminalId"] = item.terminalId }
    try await link.call("server.resolveRebootWork", fields)
  }
}
