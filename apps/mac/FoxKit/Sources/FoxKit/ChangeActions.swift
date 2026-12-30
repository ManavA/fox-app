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

package enum CompletedTurnChanges: Sendable {
  case waiting, belowThreshold, ready(String)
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
    let checkpoints = try await reviewCheckpoints(chat: chat, metadataOnly: true)
    guard let latest = checkpoints.checkpoints.compactMap({ checkpoint in
      checkpoint.status == "stale" || checkpoint.runId == nil ? nil : checkpoint.appRunOrdinal
    }).max() else { return "" }
    return try await reviewTurnPatch(chat: chat, from: wholeChat ? 0 : max(0, latest - 1), to: latest)
  }

  package func completedTurnChanges(chat: String, run: String) async throws -> CompletedTurnChanges {
    let projection = try await reviewCheckpoints(chat: chat, metadataOnly: false)
    let checkpoints = projection.checkpoints.filter { $0.runId == run && $0.status != "stale" }
    let candidates = checkpoints.filter { $0.status == "ready" }
    if candidates.isEmpty, checkpoints.isEmpty || checkpoints.contains(where: { $0.status == "missing" }) {
      return .waiting
    }
    let repositories = Set(projection.checkpointScopes.filter { $0.repositoryPath != nil }.map(\.id))
    let tracked = candidates.filter { repositories.contains($0.scopeId) }
    let files = tracked.isEmpty ? candidates.filter { !repositories.contains($0.scopeId) }.prefix(1) : tracked[...]
    let count = files.reduce(0) { $0 + ($1.filesTotal?.count ?? $1.files?.count ?? 0) }
    let lines = files.reduce(0) { total, checkpoint in
      let changed = checkpoint.filesTotal.map { $0.additions + $0.deletions }
        ?? checkpoint.files?.reduce(0) { $0 + $1.additions + $1.deletions } ?? 0
      return total + changed
    }
    guard count >= 3 || lines >= 50,
      let ordinal = checkpoints.compactMap(\.appRunOrdinal).max() else { return .belowThreshold }
    let patch = try await reviewTurnPatch(chat: chat, from: max(0, ordinal - 1), to: ordinal)
    return patch.isEmpty ? .belowThreshold : .ready(patch)
  }

  private struct ReviewCheckpoints: Decodable, Sendable {
    struct Totals: Decodable, Sendable { let count, additions, deletions: Int }
    struct File: Decodable, Sendable { let additions, deletions: Int }
    struct Scope: Decodable, Sendable { let id: String; let repositoryPath: String? }
    struct Checkpoint: Decodable, Sendable {
      let appRunOrdinal: Int?
      let status, scopeId: String
      let runId: String?
      let files: [File]?
      let filesTotal: Totals?
    }
    let checkpoints: [Checkpoint]
    let checkpointScopes: [Scope]
  }

  private func reviewCheckpoints(chat: String, metadataOnly: Bool) async throws -> ReviewCheckpoints {
    struct Input: Encodable, Sendable {
      let threadId: String
      let fields = ["checkpoints", "checkpointScopes"]
      let omitCheckpointFiles: Bool
      let acceptPrunedOffWindowMessages = true
    }
    return try await read("orchestration.getThreadProjection", Input(threadId: chat, omitCheckpointFiles: metadataOnly))
  }

  private func reviewTurnPatch(chat: String, from: Int, to: Int) async throws -> String {
    struct Input: Encodable, Sendable { let threadId: String; let fromTurnCount, toTurnCount: Int }
    struct Result: Decodable, Sendable {
      struct Repository: Decodable { let name, diff: String }
      let diff: String
      let repositories: [Repository]?
    }
    let result: Result = try await read("orchestration.getTurnDiff",
      Input(threadId: chat, fromTurnCount: from, toTurnCount: to))
    let repositories = (result.repositories ?? []).filter { !$0.diff.isEmpty }.map { $0.diff }
    return ([result.diff] + repositories).filter { !$0.isEmpty }.joined(separator: "\n")
  }
}
