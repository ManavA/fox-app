import Foundation

package struct Checkout: Decodable, Sendable {
  package struct Tree: Decodable, Sendable {
    package struct File: Decodable, Sendable {
      package let path: String
      package let insertions, deletions: Int
    }
    package let files: [File]
    package let filesOmitted: Bool?
    package let rootPath: String?
  }
  package struct PR: Decodable, Sendable {
    package let url: String
    package let state: String
  }
  package struct Provider: Decodable, Sendable { package let name: String }
  package let sourceControlProvider: Provider?
  package let isRepo, hasPrimaryRemote, isDefaultRef: Bool
  package let refName: String?
  package let workingTree: Tree
  package let pr: PR?
}
package protocol ProjectReader: AnyObject, Sendable {
  func directory(_ id: String) async -> String?
  func checkout(_ cwd: String) async throws -> Checkout
  func patch(_ cwd: String, path: String) async throws -> String
  func readiness(_ project: String, _ chat: String) async throws -> Readiness
  func modules(_ project: String, _ chat: String) async throws -> ModuleMap
  func decisions(_ project: String, query: String, cursor: Int?, reference: String?) async throws
    -> Decisions
  func asset(_ resource: [String: String]) async throws -> Data
}

extension RemoteServer: ProjectReader {
  package func directory(_ id: String) async -> String? { await link.directory(id) }
  package func checkout(_ cwd: String) async throws -> Checkout {
    try await read("vcs.refreshStatus", ["cwd": cwd])
  }
  package func patch(_ cwd: String, path: String) async throws -> String {
    try await patch(cwd, path: path, ignoreWhitespace: false)
  }

  package func patch(_ cwd: String, path: String, ignoreWhitespace: Bool) async throws -> String {
    struct File: Encodable {
      let path: String
      let previousPath = WireNull()
      let sourceKind = "working-tree"
    }
    struct Input: Encodable {
      let cwd: String
      let file: File
      let sourceKind = "working-tree"
      let ignoreWhitespace: Bool
    }
    struct Preview: Decodable {
      struct Source: Decodable {
        let diff: String
        let truncated: Bool
      }
      let sources: [Source]
    }
    let result: Preview = try await read(
      "review.getDiffPreview", Input(cwd: cwd, file: File(path: path), ignoreWhitespace: ignoreWhitespace))
    return result.sources.map { $0.diff + ($0.truncated ? "\n… truncated" : "") }.joined(
      separator: "\n")
  }
  package func git(_ cwd: String, branch: String, message: String?, paths: [String]?) async throws
    -> String?
  {
    struct Action: Encodable {
      let actionId = UUID().uuidString
      let cwd, expectedBranch, action: String
      let commitMessage: String?
      let filePaths: [String]?
    }
    struct Event: Decodable {
      struct Result: Decodable {
        struct PR: Decodable { let url: String? }
        let pr: PR
      }
      let kind: String
      let result: Result?
    }
    guard message == nil || paths?.isEmpty == false else { throw FoxClientError.invalidFrame }
    let data = try await link.response(
      "git.runStackedAction",
      Action(
        cwd: cwd, expectedBranch: branch, action: message == nil ? "create_pr" : "commit",
        commitMessage: message, filePaths: paths))
    guard let event = try JSONDecoder().decode(Chunk<Event>.self, from: data).values.last,
      event.kind == "action_finished"
    else { throw FoxClientError.rejected("Git action") }
    return event.result?.pr.url
  }
}

package struct Branch: Decodable, Sendable {
  package let name: String
  package let current: Bool
  package let worktreePath: String?
  package var isRemote: Bool? = nil
  package var remoteName: String? = nil
}
extension RemoteServer {
  package func branches(_ cwd: String, includeRemotes: Bool = false) async throws -> [Branch] {
    struct Input: Encodable {
      let cwd: String
      let refKind: String
      let limit = 200
      let cursor: Int
    }
    struct Page: Decodable {
      let refs: [Branch]
      let nextCursor: Int?
    }
    var refs = [Branch]()
    var cursor = 0
    repeat {
      let page: Page = try await read("vcs.listRefs", Input(cwd: cwd, refKind: includeRemotes ? "all" : "local", cursor: cursor))
      refs += page.refs
      guard let next = page.nextCursor, next > cursor else { break }
      cursor = next
    } while refs.count < 10000
    return refs
  }
  package func createWorktree(_ cwd: String, _ name: String, newBranch: String? = nil) async throws -> String {
    struct Input: Encodable {
      let cwd, refName: String
      let newRefName: String?
      let path = WireNull()
    }
    struct Result: Decodable {
      struct Tree: Decodable { let path: String }
      let worktree: Tree
    }
    let result: Result = try await read("vcs.createWorktree", Input(cwd: cwd, refName: name, newRefName: newBranch))
    return result.worktree.path
  }
  package func openWorkspaceTerminal(
    _ ref: TerminalRef, cwd: String, worktree: String, size: TerminalSize, model: FoxModel?
  ) async throws {
    struct Input: Encodable, Sendable {
      let threadId, terminalId, cwd, worktreePath: String
      let cols, rows: Int
      let nativeAgentAction: String?
      let nativeModelSelection: FoxModel?
    }
    try await link.call(Wire.open, Input(
      threadId: ref.chatID, terminalId: ref.terminalID, cwd: cwd, worktreePath: worktree,
      cols: size.cols, rows: size.rows, nativeAgentAction: ref.agent == nil ? nil : "start",
      nativeModelSelection: model))
  }
  package func startChat(
    project: String, id: String, model: FoxModel, mode: String, branch: String?, path: String?
  ) async throws {
    struct Create: Encodable {
      let type = Wire.threadCreate, commandId = UUID().uuidString
      let threadId, projectId: String
      let title = "New chat", createdBy = "user", creationSource = "web"
      let modelSelection: FoxModel
      let runtimeMode: String
      let interactionMode = "default"
      let branch, worktreePath: Value
      struct Value: Encodable {
        let text: String?
        func encode(to encoder: any Encoder) throws {
          var c = encoder.singleValueContainer()
          try c.encode(text)
        }
      }
    }
    try await link.call(
      Wire.dispatch,
      Create(
        threadId: id, projectId: project, modelSelection: model, runtimeMode: mode,
        branch: .init(text: branch), worktreePath: .init(text: path)))
  }
}
