import Foundation

extension RemoteServer {
  package func pullChanges(_ directory: String) async throws {
    try await link.call("vcs.pull", ["cwd": directory])
  }

  package func switchChangeBranch(_ name: String, in directory: String) async throws {
    try await link.call("vcs.switchRef", ["cwd": directory, "refName": name])
  }

  package func pushChanges(_ directory: String, branch: String) async throws {
    let data = try await link.response(
      "git.runStackedAction",
      [
        "cwd": directory, "expectedBranch": branch, "action": "push",
        "actionId": UUID().uuidString,
      ])
    struct Event: Decodable { let kind: String }
    guard
      try JSONDecoder().decode(Chunk<Event>.self, from: data).values.last?.kind == "action_finished"
    else { throw FoxClientError.rejected("Push") }
  }
}

extension RemoteServer {
  package func stagedPaths(in cwd: String, branch: String) async throws -> Set<String> {
    struct State: Decodable { let paths: [String] }
    let result: State = try await read("git.indexState", ["cwd": cwd, "expectedBranch": branch])
    return Set(result.paths)
  }

  package func commitIndex(_ cwd: String, branch: String, paths: [String], message: String)
    async throws
  {
    struct Input: Encodable {
      let cwd, expectedBranch, message: String
      let paths: [String]
    }
    try await link.call(
      "git.commitIndex", Input(cwd: cwd, expectedBranch: branch, message: message, paths: paths))
  }

  package func stagePath(_ path: String, in cwd: String, branch: String, staged: Bool) async throws
  {
    struct Input: Encodable {
      let cwd, expectedBranch, path: String
      let staged: Bool
    }
    try await link.call(
      "git.editIndex", Input(cwd: cwd, expectedBranch: branch, path: path, staged: staged))
  }
}

package struct ReviewCommit: Decodable, Sendable {
  package let sha, subject: String
}

extension RemoteServer {
  package func reviewCommits(cwd: String, base: String?) async throws -> [ReviewCommit] {
    struct Input: Encodable, Sendable { let cwd: String; let baseRef: String? }
    struct Result: Decodable, Sendable { let commits: [ReviewCommit] }
    let result: Result = try await read("review.getBranchCommits", Input(cwd: cwd, baseRef: base))
    return result.commits
  }

  package func branchChangesFileCount(_ cwd: String) async throws -> Int? {
    struct Input: Encodable, Sendable {
      let cwd: String
      let sourceKind = "branch-range"
      let metadataOnly = true
    }
    struct Result: Decodable, Sendable {
      struct Source: Decodable {
        struct File: Decodable { let path: String }
        let kind: String
        let files: [File]?
      }
      let sources: [Source]
    }
    let result: Result = try await read("review.getDiffPreview", Input(cwd: cwd))
    return result.sources.first { $0.kind == "branch-range" }?.files?.count
  }

  package func reviewPatch(cwd: String, base: String?, commit: String?) async throws -> String {
    struct Input: Encodable, Sendable {
      let cwd: String
      let baseRef, commitSha, sourceKind: String?
    }
    struct Result: Decodable, Sendable {
      struct Source: Decodable { let diff: String; let truncated: Bool }
      let sources: [Source]
    }
    let result: Result = try await read("review.getDiffPreview", Input(
      cwd: cwd, baseRef: base, commitSha: commit, sourceKind: commit == nil ? "branch-range" : nil))
    return result.sources.map { $0.diff + ($0.truncated ? "\n[truncated]" : "") }.joined(separator: "\n")
  }

  package func reviewChatPatch(chat: String, wholeChat: Bool) async throws -> String {
    struct ProjectionInput: Encodable, Sendable {
      let threadId: String
      let fields = ["checkpoints"]
      let omitCheckpointFiles = true
      let acceptPrunedOffWindowMessages = true
    }
    struct Projection: Decodable, Sendable {
      struct Checkpoint: Decodable { let appRunOrdinal: Int?; let status: String; let runId: String? }
      let checkpoints: [Checkpoint]
    }
    struct Input: Encodable, Sendable { let threadId: String; let fromTurnCount, toTurnCount: Int }
    struct Result: Decodable, Sendable {
      struct Repository: Decodable { let name, diff: String }
      let diff: String
      let repositories: [Repository]?
    }
    let projection: Projection = try await read("orchestration.getThreadProjection", ProjectionInput(threadId: chat))
    let latest = projection.checkpoints.compactMap { checkpoint in
      checkpoint.status == "stale" || checkpoint.runId == nil ? nil : checkpoint.appRunOrdinal
    }.max()
    guard let latest else { return "" }
    let previous = wholeChat ? 0 : max(0, latest - 1)
    let result: Result = try await read("orchestration.getTurnDiff",
      Input(threadId: chat, fromTurnCount: previous, toTurnCount: latest))
    let repositories = (result.repositories ?? []).filter { !$0.diff.isEmpty }.map {
      $0.name + "\n" + $0.diff
    }
    return ([result.diff] + repositories).filter { !$0.isEmpty }.joined(separator: "\n")
  }
}
