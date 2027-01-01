import Foundation

/// Moves a chat to the command line program of its agent, and back.
package protocol ChatProgramServer: Sendable {
  func openProgram(_ chat: String, model: FoxModel?, size: TerminalSize) async throws
  func closeProgram(_ chat: String) async throws
}

extension TerminalRef {
  package static let chatProgram = "agent-session"
  package var isChatProgram: Bool { terminalID == Self.chatProgram }
}

extension TerminalInfo {
  package var isChatProgram: Bool { ref.isChatProgram }
  package var isOpen: Bool { status == "starting" || status == "running" }
}

extension Provider {
  package var opensChatInProgram: Bool { opensInProgram ?? ["claudeAgent", "codex"].contains(driver) }
}

/// The server sends only the reason. The words are those of `ThreadTerminalUnavailableError` in the contracts.
func programRefusal(_ reason: String?) -> String? {
  switch reason {
  case "unsupported": "Program unavailable"
  case "turn-running": "Turn still running"
  case "background-work": "Background work still running"
  case "no-session": "No saved session"
  case "rewound": "Session was rewound"
  case "already-open": "Already open in the terminal"
  case "stored-credentials": "Session uses stored credentials"
  case "managed-policy": "Session uses managed permissions"
  case "start-failed": "Program failed to start"
  case "still-closing": "Program still closing"
  case "history-unavailable": "Native history unavailable"
  default: nil
  }
}

extension RemoteServer: ChatProgramServer {
  package func openProgram(_ chat: String, model: FoxModel?, size: TerminalSize) async throws {
    struct Input: Encodable, Sendable {
      let threadId: String
      let modelSelection: FoxModel?
      let cols, rows: Int
    }
    struct Snapshot: Decodable, Sendable { let status: String }
    let data = try await link.response("terminal.continueThread",
      Input(threadId: chat, modelSelection: model, cols: size.cols, rows: size.rows), timeout: .seconds(40))
    let opened = try JSONDecoder().decode(ResultFrame<Snapshot>.self, from: data).exit.value
    if opened.status == "error" { throw FoxClientError.rejected(programRefusal("start-failed") ?? "") }
  }

  // The server waits up to 15 seconds for the program and 8 for its history.
  package func closeProgram(_ chat: String) async throws {
    _ = try await link.response("terminal.returnThread", ["threadId": chat], timeout: .seconds(40))
  }
}
