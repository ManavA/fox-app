import Foundation

package struct TerminalMessageTarget: Equatable, Sendable {
  package static let maximumWriteLength = Wire.writeLimit

  let pid: Int
  let generation: String?
  let foreground: Bool?
  let foregroundPid: Int?

  package init(pid: Int, generation: String?, foreground: Bool?, foregroundPid: Int?) {
    self.pid = pid
    self.generation = generation
    self.foreground = foreground
    self.foregroundPid = foregroundPid
  }
}

package protocol TerminalMessageSession: TerminalSession {
  func messageTarget() async -> TerminalMessageTarget?
  func writeMessage(_ bytes: Data, submit: Bool, target: TerminalMessageTarget) async throws
}

struct GuardedTerminalMessage: Encodable, Sendable {
  let threadId, terminalId, data: String
  let expectedPid: Int
  let expectedSessionGeneration: String?
  let expectedForeground: Bool?
  let expectedForegroundPid: Int?
  let submit: Bool?

  init(ref: TerminalRef, bytes: Data, submit: Bool, target: TerminalMessageTarget) throws {
    guard let text = String(data: bytes, encoding: .utf8), !text.isEmpty,
      text.utf16.count <= Wire.writeLimit
    else { throw FoxClientError.rejected("The terminal message is too long.") }
    threadId = ref.chatID
    terminalId = ref.terminalID
    data = text
    expectedPid = target.pid
    expectedSessionGeneration = target.generation
    expectedForeground = target.foreground
    expectedForegroundPid = target.foregroundPid
    self.submit = submit ? true : nil
  }
}
