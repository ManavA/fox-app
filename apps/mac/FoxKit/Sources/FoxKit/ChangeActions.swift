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
