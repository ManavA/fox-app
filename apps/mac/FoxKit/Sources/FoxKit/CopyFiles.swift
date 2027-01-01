import Foundation

/// Files that a new folder copy lacks: some the project could bring along from now on, and
/// folders that were too large to copy without a question.
package struct CopyQuestion: Decodable, Sendable, Equatable {
  package struct File: Decodable, Sendable, Equatable {
    package let path: String
    /// Nil for what can never come along.
    package let bytes: Int64?
  }
  let copyOffer, leftOutFiles: [File]?
  package var offered: [String] { (copyOffer ?? []).map(\.path) }
  package var large: [File] { (leftOutFiles ?? []).filter { $0.bytes != nil } }
}

package protocol CopyFilesHost: Sendable {
  func copyQuestions(_ chat: String) -> AsyncThrowingStream<CopyQuestion?, Error>
  /// No files and no folders means "not now" and ends the offer for this project.
  func copyFiles(_ chat: String, files: [String], folders: [String]) async throws
}

extension RemoteServer: CopyFilesHost {
  package func copyQuestions(_ chat: String) -> AsyncThrowingStream<CopyQuestion?, Error> {
    decodedStream("worktreeSetup.subscribe", ["threadId": chat]) { frame in
      try JSONDecoder().decode(Chunk<CopyQuestion?>.self, from: frame).values
    }
  }

  package func copyFiles(_ chat: String, files: [String], folders: [String]) async throws {
    struct Input: Encodable, Sendable { let threadId: String; let files, folders: [String] }
    try await link.call("worktreeSetup.copyFiles", Input(threadId: chat, files: files, folders: folders))
  }
}
