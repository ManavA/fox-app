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
