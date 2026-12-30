import Foundation

package struct ChatRewind: Sendable, Equatable {
  package struct Program: Codable, Sendable, Equatable {
    package let pid: Int
    package let startedAt, name, command: String
  }
  package enum Restore: Sendable, Equatable { case files, repositories }
  package let scope, checkpoint: String
  package let restore: Restore?
  package let submodules: [String]
  package let programs: [Program]
}

extension RemoteServer {
  package func inspectRewind(chat: String, message: String) async throws -> ChatRewind {
    struct Input: Encodable {
      let threadId: String
      let fields = ["runs", "checkpoints", "checkpointScopes"]
      let omitCheckpointFiles = true
      let acceptPrunedOffWindowMessages = true
    }
    struct Projection: Decodable, Sendable {
      struct Work: Decodable { let worktreePath: String? }
      struct Run: Decodable {
        let ordinal: Int
        let userMessageId: String
      }
      struct Scope: Decodable {
        let id: String
        let repositoryPath: String?
      }
      struct Checkpoint: Decodable {
        let id, scopeId, status: String
        let appRunOrdinal: Int?
        let ordinalWithinScope: Int
        let runId: String?
        let conversationOnly: Bool?
      }
      let thread: Work
      let runs: [Run]
      let checkpoints: [Checkpoint]
      let checkpointScopes: [Scope]
    }
    struct Folder: Decodable, Sendable {
      struct TaskFolder: Decodable { let projectIsWorktree: Bool }
      let taskFolder: TaskFolder?
      let sharedWithAnotherChat: Bool?
      let submodulesARewindLeaves: [String]?
      let programsARewindStops: [ChatRewind.Program]?
    }
    let result: Projection = try await read(
      "orchestration.getThreadProjection", Input(threadId: chat))
    let repositories = Set(result.checkpointScopes.filter { $0.repositoryPath != nil }.map(\.id))
    guard let run = result.runs.first(where: { $0.userMessageId == message }),
      let target = result.checkpoints.last(where: {
        !repositories.contains($0.scopeId) && $0.status != "stale"
          && ($0.appRunOrdinal == run.ordinal - 1
            || ($0.appRunOrdinal == nil && $0.ordinalWithinScope == run.ordinal - 1
              && (run.ordinal == 1 || $0.conversationOnly == true)))
      })
    else { throw FoxClientError.rejected("No checkpoint at this message") }
    let folder: Folder?
    if let path = result.thread.worktreePath {
      folder = try? await read("workspace.taskFolder", ["worktreePath": path, "threadId": chat])
    } else {
      folder = nil
    }
    let restore: ChatRewind.Restore?
    if let folder, folder.sharedWithAnotherChat == false, target.conversationOnly != true {
      if target.status == "ready" {
        restore = .files
      } else if target.status == "missing", folder.taskFolder?.projectIsWorktree == false,
        repositories.contains(where: { scope in
          let checkpoints = result.checkpoints.filter { $0.scopeId == scope }
          let ordinal = target.appRunOrdinal ?? 0
          guard
            let first = checkpoints.filter({
              $0.status == "ready" && $0.ordinalWithinScope >= ordinal
            }).min(by: { $0.ordinalWithinScope < $1.ordinalWithinScope }),
            first.ordinalWithinScope == ordinal || first.runId == nil
          else { return false }
          return !checkpoints.contains {
            $0.runId != nil && ["error", "missing"].contains($0.status)
              && $0.ordinalWithinScope > ordinal && $0.ordinalWithinScope < first.ordinalWithinScope
          }
        })
      {
        restore = .repositories
      } else {
        restore = nil
      }
    } else {
      restore = nil
    }
    return ChatRewind(
      scope: target.scopeId, checkpoint: target.id, restore: restore,
      submodules: folder?.submodulesARewindLeaves ?? [],
      programs: folder?.programsARewindStops ?? [])
  }

  package func rewindChat(_ chat: String, to target: ChatRewind, restoreFiles: Bool) async throws {
    guard !restoreFiles || target.restore != nil else { throw FoxClientError.invalidFrame }
    struct Answer: Encodable {
      struct Process: Encodable {
        let pid: Int
        let startedAt: String
      }
      let stop: [Process]
    }
    struct Input: Encodable {
      let type = Wire.checkpointRollback
      let commandId = UUID().uuidString
      let threadId, scopeId, checkpointId: String
      let restoreFiles: Bool
      let programsAnswer: Answer?
    }
    let programs =
      restoreFiles && !target.programs.isEmpty
      ? Answer(stop: target.programs.map { .init(pid: $0.pid, startedAt: $0.startedAt) }) : nil
    try await link.call(
      Wire.dispatch,
      Input(
        threadId: chat, scopeId: target.scope,
        checkpointId: target.checkpoint, restoreFiles: restoreFiles, programsAnswer: programs))
  }

  package func configureChat(
    _ chat: String, permissions: String? = nil, interaction: String? = nil
  ) async throws {
    if let permissions {
      try await link.call(
        Wire.dispatch,
        [
          "type": "thread.runtime-mode.set", "commandId": UUID().uuidString,
          "threadId": chat, "runtimeMode": permissions,
        ])
    }
    if let interaction {
      try await link.call(
        Wire.dispatch,
        [
          "type": "thread.interaction-mode.set", "commandId": UUID().uuidString,
          "threadId": chat, "interactionMode": interaction,
        ])
    }
  }

  package func queuedChatAction(_ action: String, chat: String, run: String) async throws {
    guard action == "start" || action == "cancel" else { throw FoxClientError.invalidFrame }
    try await link.call(
      Wire.dispatch,
      [
        "type": "queued-run." + action, "commandId": UUID().uuidString, "threadId": chat,
        "runId": run,
      ])
  }

  package func dismissChatQuestion(_ chat: String, request: String) async throws {
    try await link.call(
      Wire.dispatch,
      [
        "type": "thread.user-input.dismiss", "commandId": UUID().uuidString, "threadId": chat,
        "requestId": request,
      ])
  }

  package func chatFileNames(_ query: String, chat: String) async throws -> [String] {
    struct Input: Encodable {
      let cwd, query: String
      let limit = 18
    }
    struct Result: Decodable, Sendable {
      struct File: Decodable { let path: String }
      let entries: [File]
    }
    guard let directory = await directory(chat), query.count <= 256 else { return [] }
    let result: Result = try await read(
      "projects.searchEntries", Input(cwd: directory, query: query))
    return result.entries.map(\.path)
  }
}
