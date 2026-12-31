import Foundation

package struct BranchChanges: Codable, Equatable, Sendable {
  package let files, added, removed: Int
  package init(files: Int, added: Int, removed: Int) {
    self.files = files
    self.added = added
    self.removed = removed
  }
}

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

package struct ReviewFileStat: Decodable, Sendable {
  package let path: String
  package let previousPath, changeType: String?
  package let additions, deletions: Int
}

package struct ReviewPatchSource: Decodable, Sendable {
  package let kind: String
  package let baseRef, headRef: String?
  package let diff: String
  package let truncated: Bool
  package let mergeBase: String?
  package let patchesDeferred: Bool?
  package let files: [ReviewFileStat]?
}

package struct ReviewCheckpoint: Decodable, Sendable {
  package let appRunOrdinal: Int?
  package let status: String
  package let runId: String?
}

package struct ReviewTurnPatch: Decodable, Sendable {
  package struct Repository: Decodable, Sendable {
    package let name, repositoryPath, diff: String
  }
  package let diff: String
  package let repositories: [Repository]?
}

package struct ReviewRef: Decodable, Sendable {
  package let name: String
  package let remoteName: String?
}

package protocol ChangesReader: ProjectReader {
  func reviewCommits(cwd: String, base: String?) async throws -> [ReviewCommit]
  func reviewPatch(cwd: String, base: String?, commit: String?, workingTree: Bool,
    ignoreWhitespace: Bool) async throws -> ReviewPatchSource?
  func reviewFilePatch(cwd: String, source: ReviewPatchSource, file: ReviewFileStat,
    ignoreWhitespace: Bool) async throws -> String
  func reviewFileContents(cwd: String, source: ReviewPatchSource, oldPath: String,
    newPath: String, changeType: String) async throws -> String
  func reviewCheckpoints(chat: String) async throws -> [ReviewCheckpoint]
  func reviewTurnPatch(chat: String, turn: Int, wholeChat: Bool, ignoreWhitespace: Bool) async throws -> ReviewTurnPatch
}

extension RemoteServer: ChangesReader {
  package func reviewRefs(cwd: String, refKind: String, query: String) async throws -> [ReviewRef] {
    struct Input: Encodable, Sendable {
      let cwd, refKind: String
      let query: String?
      let includeMatchingRemoteRefs = true
      let limit = 100
    }
    struct Result: Decodable, Sendable { let refs: [ReviewRef] }
    let result: Result = try await read("vcs.listRefs", Input(
      cwd: cwd, refKind: refKind, query: query.isEmpty ? nil : query))
    return result.refs
  }

  package func reviewCommits(cwd: String, base: String?) async throws -> [ReviewCommit] {
    struct Input: Encodable, Sendable { let cwd: String; let baseRef: String? }
    struct Result: Decodable, Sendable { let commits: [ReviewCommit] }
    let result: Result = try await read("review.getBranchCommits", Input(cwd: cwd, baseRef: base))
    return result.commits
  }

  /// Files and lines of the same set: commits of the branch, open changes and new files.
  package func branchChanges(_ cwd: String) async throws -> BranchChanges? {
    struct Input: Encodable, Sendable {
      let cwd: String
      let sourceKind = "branch-range"
      let metadataOnly = true
    }
    struct Result: Decodable, Sendable {
      struct Source: Decodable {
        struct File: Decodable { let additions, deletions: Int }
        let kind: String
        let files: [File]?
      }
      let sources: [Source]
    }
    let result: Result = try await read("review.getDiffPreview", Input(cwd: cwd))
    return result.sources.first { $0.kind == "branch-range" }?.files.map { files in
      BranchChanges(files: files.count, added: files.reduce(0) { $0 + $1.additions },
        removed: files.reduce(0) { $0 + $1.deletions })
    }
  }

  package func reviewPatch(cwd: String, base: String?, commit: String?, workingTree: Bool,
    ignoreWhitespace: Bool) async throws -> ReviewPatchSource?
  {
    struct Input: Encodable, Sendable {
      let cwd: String
      let baseRef, commitSha, sourceKind: String?
      let ignoreWhitespace: Bool
      let metadataOnly = true
    }
    struct Result: Decodable, Sendable { let sources: [ReviewPatchSource] }
    let kind = workingTree ? "working-tree" : commit == nil ? "branch-range" : "commit"
    let result: Result = try await read("review.getDiffPreview", Input(
      cwd: cwd, baseRef: workingTree ? nil : base, commitSha: commit,
      sourceKind: commit == nil ? kind : nil, ignoreWhitespace: ignoreWhitespace))
    return result.sources.first { $0.kind == kind }
  }

  package func reviewFilePatch(cwd: String, source: ReviewPatchSource, file: ReviewFileStat,
    ignoreWhitespace: Bool) async throws -> String
  {
    struct Input: Encodable, Sendable {
      struct File: Encodable, Sendable {
        let value: ReviewFileStat
        let sourceKind: String
        enum CodingKeys: String, CodingKey { case path, previousPath, sourceKind, changeType }
        func encode(to encoder: Encoder) throws {
          var values = encoder.container(keyedBy: CodingKeys.self)
          try values.encode(value.path, forKey: .path)
          try values.encode(value.previousPath, forKey: .previousPath)
          try values.encode(sourceKind, forKey: .sourceKind)
          try values.encodeIfPresent(value.changeType, forKey: .changeType)
        }
      }
      let cwd: String
      let baseRef, commitSha, sourceKind, mergeBase: String?
      let ignoreWhitespace: Bool
      let file: File
    }
    struct Result: Decodable, Sendable { let sources: [ReviewPatchSource] }
    let result: Result = try await read("review.getDiffPreview", Input(
      cwd: cwd, baseRef: source.baseRef, commitSha: source.kind == "commit" ? source.headRef : nil,
      sourceKind: source.kind == "commit" ? nil : source.kind, mergeBase: source.mergeBase,
      ignoreWhitespace: ignoreWhitespace, file: .init(value: file, sourceKind: source.kind)))
    guard let patch = result.sources.first(where: { $0.kind == source.kind }) else { return "" }
    return patch.diff + (patch.truncated ? "\n[truncated]" : "")
  }

  package func reviewFileContents(cwd: String, source: ReviewPatchSource, oldPath: String,
    newPath: String, changeType: String) async throws -> String
  {
    struct Input: Encodable, Sendable {
      let cwd, sourceKind, changeType, oldPath, newPath: String
      let baseRef, headRef: String?
      enum CodingKeys: String, CodingKey {
        case cwd, sourceKind, changeType, oldPath, newPath, baseRef, headRef
      }
      func encode(to encoder: Encoder) throws {
        var values = encoder.container(keyedBy: CodingKeys.self)
        try values.encode(cwd, forKey: .cwd)
        try values.encode(sourceKind, forKey: .sourceKind)
        try values.encode(changeType, forKey: .changeType)
        try values.encode(oldPath, forKey: .oldPath)
        try values.encode(newPath, forKey: .newPath)
        try values.encode(baseRef, forKey: .baseRef)
        try values.encode(headRef, forKey: .headRef)
      }
    }
    struct Result: Decodable, Sendable { let newContents: String }
    let result: Result = try await read("review.getDiffFileContents", Input(
      cwd: cwd, sourceKind: source.kind, changeType: changeType, oldPath: oldPath,
      newPath: newPath, baseRef: source.baseRef, headRef: source.headRef))
    return result.newContents
  }

  package func reviewCheckpoints(chat: String) async throws -> [ReviewCheckpoint] {
    struct Input: Encodable, Sendable {
      let threadId: String
      let fields = ["checkpoints"]
      let omitCheckpointFiles = true
      let acceptPrunedOffWindowMessages = true
    }
    struct Result: Decodable, Sendable { let checkpoints: [ReviewCheckpoint] }
    let result: Result = try await read("orchestration.getThreadProjection", Input(threadId: chat))
    return result.checkpoints.filter { $0.status != "stale" && $0.runId != nil && ($0.appRunOrdinal ?? 0) > 0 }
      .sorted { ($0.appRunOrdinal ?? 0) > ($1.appRunOrdinal ?? 0) }
  }

  package func reviewTurnPatch(chat: String, turn: Int, wholeChat: Bool,
    ignoreWhitespace: Bool) async throws -> ReviewTurnPatch
  {
    struct Input: Encodable, Sendable {
      let threadId: String
      let fromTurnCount, toTurnCount: Int
      let ignoreWhitespace: Bool
    }
    return try await read("orchestration.getTurnDiff", Input(threadId: chat,
      fromTurnCount: wholeChat ? 0 : max(0, turn - 1), toTurnCount: turn,
      ignoreWhitespace: ignoreWhitespace))
  }

  package func completedTurnChanges(chat: String, run: String) async throws -> CompletedTurnChanges {
    let projection = try await completedCheckpoints(chat: chat)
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
    let turn = try await reviewTurnPatch(chat: chat, turn: ordinal, wholeChat: false, ignoreWhitespace: false)
    let patch = ([turn.diff] + (turn.repositories ?? []).map(\.diff)).filter { !$0.isEmpty }.joined(separator: "\n")
    return patch.isEmpty ? .belowThreshold : .ready(patch)
  }

  private struct CompletedCheckpoints: Decodable, Sendable {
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

  private func completedCheckpoints(chat: String) async throws -> CompletedCheckpoints {
    struct Input: Encodable, Sendable {
      let threadId: String
      let fields = ["checkpoints", "checkpointScopes"]
      let omitCheckpointFiles = false
      let acceptPrunedOffWindowMessages = true
    }
    return try await read("orchestration.getThreadProjection", Input(threadId: chat))
  }
}
