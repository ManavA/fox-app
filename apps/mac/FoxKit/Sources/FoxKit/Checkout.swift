import Foundation

package struct Checkout: Codable, Sendable {
  package struct Tree: Codable, Sendable {
    package struct File: Codable, Sendable {
      package let path: String
      package let insertions, deletions: Int
    }
    package let files: [File]
    package let filesOmitted: Bool?
    package let rootPath: String?
  }
  package struct PR: Codable, Sendable {
    package let url: String
    package let state: String
    package var number: Int?
  }
  package struct Provider: Codable, Sendable { package let name: String }
  package let sourceControlProvider: Provider?
  package let isRepo, hasPrimaryRemote, isDefaultRef: Bool
  package let refName: String?
  /// The commit that is checked out.
  package var headSha: String? = nil
  package var hasUpstream: Bool? = nil
  package var hasWorkingTreeChanges: Bool? = nil
  package var aheadCount: Int? = nil
  package var behindCount: Int? = nil
  package var aheadOfDefaultCount: Int? = nil
  package let workingTree: Tree
  package let pr: PR?
}
package protocol ProjectReader: AnyObject, Sendable {
  func directory(_ id: String) async -> String?
  func checkout(_ cwd: String) async throws -> Checkout
  func patch(_ cwd: String, path: String) async throws -> String
  func readiness(_ project: String, _ chat: String) async throws -> Readiness
  func indexProject(_ project: String) async throws
  func modules(_ project: String, _ chat: String) async throws -> ModuleMap
  func decisions(_ project: String, query: String, cursor: Int?, reference: String?) async throws
    -> Decisions
  func asset(_ resource: [String: String]) async throws -> Data
}

extension ProjectReader {
  package func indexProject(_ project: String) async throws { throw FoxClientError.unknownRequest }
}

extension RemoteServer: ProjectReader {
  package func directory(_ id: String) async -> String? {
    if let known = await link.directory(id) { return known }
    return draftFolders.withLock { $0[id] }
  }
  /// After a start the chat list can come later than the terminals. The folder is known only with it.
  package func loadedDirectory(_ id: String, limit: Duration = .seconds(15)) async -> String? {
    await withTaskGroup(of: Void.self) { group in
      group.addTask { [self] in
        do {
          for try await list in shell() {
            if await directory(id) != nil || !list.stale { return }
          }
        } catch {}
      }
      group.addTask { try? await Task.sleep(for: limit) }
      await group.next()
      group.cancelAll()
    }
    return await directory(id)
  }
  package func threadWorktree(_ id: String) async -> String? { await link.threadWorktree(id) }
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
  package func git(_ cwd: String, branch: String, message: String?, paths: [String]?) async throws -> String? {
    try await git(cwd, branch: branch, message: message, paths: paths, project: nil, chat: nil)
  }

  package func git(_ cwd: String, branch: String, message: String?, paths: [String]?,
    project: String?, chat: String?
  ) async throws -> String? {
    guard let action = SourceGitAction(cwd: cwd, branch: branch, project: project, chat: chat,
      message: message, paths: paths) else { throw FoxClientError.invalidFrame }
    for try await event in land(action) {
      if case .finished(let result) = event { return result.pr.url }
    }
    throw FoxClientError.rejected("Git action")
  }
}

package struct SourceGitAction: Encodable, Sendable {
  let actionId = UUID().uuidString
  package let cwd, expectedBranch: String
  package let action: GitStep
  let projectId, threadId: String?
  package let commitMessage: String?
  package let filePaths: [String]?
  package let featureBranch: Bool?

  package init(_ step: GitStep, cwd: String, branch: String, project: String? = nil, chat: String? = nil,
    message: String? = nil, paths: [String]? = nil, newBranch: Bool = false)
  {
    self.cwd = cwd
    expectedBranch = branch
    action = step
    projectId = project
    threadId = chat
    commitMessage = message
    filePaths = paths
    featureBranch = newBranch ? true : nil
  }

  package init?(cwd: String, branch: String, project: String?, chat: String?, message: String?, paths: [String]?) {
    guard paths?.isEmpty != true, paths != nil || message == nil else { return nil }
    self.init(paths == nil ? .request : .commit, cwd: cwd, branch: branch, project: project, chat: chat,
      message: message, paths: paths)
  }
}

package struct Branch: Decodable, Sendable {
  package let name: String
  package var current: Bool
  package var worktreePath: String?
  package var isDefault: Bool? = nil
  package var isRemote: Bool? = nil
  package var remoteName: String? = nil
}
extension RemoteServer {
  package func branches(_ cwd: String, includeRemotes: Bool,
    onPartial: (@Sendable ([Branch]) async -> Void)? = nil
  ) async throws -> [Branch] {
    try await branches(cwd, refKind: includeRemotes ? "all" : "local", onPartial: onPartial)
  }

  package func branches(_ cwd: String, refKind: String = "local",
    onPartial: (@Sendable ([Branch]) async -> Void)? = nil
  ) async throws -> [Branch] {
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
      let page: Page = try await read("vcs.listRefs", Input(cwd: cwd, refKind: refKind, cursor: cursor))
      refs += page.refs
      guard let next = page.nextCursor, next > cursor else { break }
      cursor = next
      await onPartial?(refs)
    } while refs.count < 10000
    return refs
  }
  package func createWorktree(_ cwd: String, _ name: String, newRef: String? = nil) async throws -> String {
    struct Input: Encodable {
      let cwd, refName: String
      let newRefName: String?
      let path = WireNull()
    }
    struct Result: Decodable {
      struct Tree: Decodable { let path: String }
      let worktree: Tree
    }
    let result: Result = try await read("vcs.createWorktree", Input(cwd: cwd, refName: name, newRefName: newRef))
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


package protocol TerminalProjectGit: AnyObject, Sendable {
  func directory(_ id: String) async -> String?
  func checkout(_ cwd: String) async throws -> Checkout
  func pullChanges(_ directory: String) async throws
  func pushChanges(_ directory: String, branch: String) async throws
  func git(_ cwd: String, branch: String, message: String?, paths: [String]?) async throws -> String?
  func initializeGit(_ cwd: String) async throws
}

extension RemoteServer: TerminalProjectGit {
  package func initializeGit(_ cwd: String) async throws {
    try await link.call("vcs.init", ["cwd": cwd])
  }
}

package struct TerminalPublishProvider: Decodable, Sendable {
  package let kind, label, status: String
  package let auth: Auth
  package struct Auth: Decodable, Sendable {
    package let status: String
    let account: String?
    private enum CodingKeys: CodingKey { case status, account }
    private struct Option: Decodable { let value: String? }
    package init(from decoder: any Decoder) throws {
      let values = try decoder.container(keyedBy: CodingKeys.self)
      status = try values.decode(String.self, forKey: .status)
      account = try values.decodeIfPresent(Option.self, forKey: .account)?.value
    }
  }
  package var account: String? { auth.account }
}

extension RemoteServer {
  package func terminalPublishProviders() async throws -> [TerminalPublishProvider] {
    struct Result: Decodable, Sendable { let sourceControlProviders: [TerminalPublishProvider] }
    let result: Result = try await read("server.discoverSourceControl", [String: String]())
    return result.sourceControlProviders
  }

  package func publishTerminalRepository(cwd: String, provider: String, repository: String,
    visibility: String, remote: String, cloneProtocol: String) async throws -> String
  {
    struct Host: Decodable, Sendable { let host: String? }
    struct Published: Decodable, Sendable {
      struct Repository: Decodable, Sendable { let url: String }
      let repository: Repository
    }
    let host: Host = try await read("sourceControl.publishHost", ["cwd": cwd, "provider": provider])
    var input = ["cwd": cwd, "provider": provider, "repository": repository,
      "visibility": visibility, "remoteName": remote, "protocol": cloneProtocol]
    input["expectedHost"] = host.host
    let result: Published = try await read("sourceControl.publishRepository", input)
    return result.repository.url
  }
}
