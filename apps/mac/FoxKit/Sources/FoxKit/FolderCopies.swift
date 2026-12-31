import Foundation

package protocol FolderCopyKeeper: Sendable {
  func checkout(_ cwd: String) async throws -> Checkout
  /// Every chat that works in this folder, also those that the list leaves out.
  func chatsInFolder(_ path: String) async throws -> [ChatID]
  func removesFolderCopies() async throws -> Bool
  func removeFolderCopy(_ path: String, of project: String) async throws
}

extension RemoteServer: FolderCopyKeeper {
  package func chatsInFolder(_ path: String) async throws -> [ChatID] {
    struct Chats: Decodable { let threadIds: [String] }
    let chats: Chats = try await read("orchestration.getWorktreeThreadIds", ["worktreePath": path])
    return chats.threadIds
  }

  package func removesFolderCopies() async throws -> Bool {
    try await hostPreferences().storageCleanup?.worktreeOnDelete == true
  }

  package func removeFolderCopy(_ path: String, of project: String) async throws {
    struct Input: Encodable, Sendable {
      let cwd, path: String
      let force = true
    }
    try await link.call("vcs.removeWorktree", Input(cwd: project, path: path))
  }
}
