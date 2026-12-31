import Foundation

package enum GitStep: String, Encodable, Sendable {
  case commit, push
  case request = "create_pr"
  case commitPush = "commit_push"
  case commitPushRequest = "commit_push_pr"

  package var commits: Bool { [.commit, .commitPush, .commitPushRequest].contains(self) }
}

/// What brings the work in a checkout one step further, and what else can run.
package struct Landing: Equatable, Sendable {
  package enum Step: Equatable, Sendable { case git(GitStep), pull, publish, initialize, addToProject }
  package enum Note: Equatable, Sendable { case diverged, detached }

  package private(set) var main: Step?
  package private(set) var others = [Step]()
  package private(set) var note: Note?

  package init(_ value: Checkout, copy: Bool = false) {
    guard value.isRepo else { main = .initialize; return }
    let changed = value.hasWorkingTreeChanges ?? !value.workingTree.files.isEmpty
    guard value.refName != nil else {
      if changed { note = .detached }
      return
    }
    let remote = value.hasPrimaryRemote, open = value.pr?.state == "open"
    let ahead = (value.aheadCount ?? 0) > 0, behind = (value.behindCount ?? 0) > 0
    let extra = (value.aheadOfDefaultCount ?? value.aheadCount ?? 0) > 0
    let merges = open || value.isDefaultRef
    if changed {
      main = .git(behind || !remote ? .commit : merges ? .commitPush : .commitPushRequest)
    } else if value.hasUpstream == false, !remote {
      main = .publish
    } else if ahead, behind {
      note = .diverged
    } else if behind {
      main = .pull
    } else if ahead {
      main = !remote ? .publish : .git(merges ? .push : .request)
    } else if extra, !merges, value.hasUpstream != false {
      main = remote ? .git(.request) : .publish
    }
    let adds = copy && (changed || extra)
    if adds, !remote { main = .addToProject }
    if changed, remote, !behind { others.append(.git(.commitPush)) }
    if changed { others.append(.git(.commit)) }
    if remote, ahead, !behind { others.append(.git(.push)) }
    if remote, extra || ahead, !open, !behind, !value.isDefaultRef { others.append(.git(.request)) }
    if behind { others.append(.pull) }
    if !remote { others.append(.publish) }
    if adds { others.append(.addToProject) }
    others.removeAll { $0 == main }
  }

  package static func asks(_ step: GitStep, _ value: Checkout) -> Bool { value.isDefaultRef && step != .commit }
}

package struct GitResult: Decodable, Equatable, Sendable {
  package struct Branch: Decodable, Equatable, Sendable { package let name: String? }
  package struct Commit: Decodable, Equatable, Sendable { package let status: String; package let subject: String? }
  package struct Push: Decodable, Equatable, Sendable { package let status: String; package let branch, upstreamBranch: String? }
  package struct Request: Decodable, Equatable, Sendable { package let url: String?; package let number: Int? }
  package let branch: Branch
  package let commit: Commit
  package let push: Push
  package let pr: Request
}

package enum GitPhase: String, Decodable, Sendable { case branch, commit, push, pr }

package enum GitEvent: Equatable, Sendable {
  case phase(GitPhase), hook(String), output(String), finished(GitResult)
}

package struct GitFailure: LocalizedError, Equatable, Sendable {
  package let message: String
  package let hook: String?
  package let output: [String]
  package var conflict = false
  package var errorDescription: String? { message }

  package init(message: String, hook: String? = nil, output: [String] = []) {
    self.message = message
    self.hook = hook
    self.output = output
  }
}

struct GitWireEvent: Decodable, Sendable {
  let kind: String
  let phase: GitPhase?
  let hookName, text, message: String?
  let exitCode: Int?
  let result: GitResult?
}

struct GitEventReader {
  private var hook: String?
  private var output = [String]()

  mutating func read(_ event: GitWireEvent) throws -> GitEvent? {
    switch event.kind {
    case "phase_started": return event.phase.map(GitEvent.phase)
    case "hook_started":
      hook = event.hookName
      output = []
      return event.hookName.map(GitEvent.hook)
    case "hook_output":
      guard let text = event.text else { return nil }
      output = (output + [text]).suffix(200)
      return .output(text)
    case "hook_finished":
      if event.exitCode == 0 { hook = nil; output = [] }
      return nil
    case "action_finished": return event.result.map(GitEvent.finished)
    case "action_failed": throw GitFailure(message: event.message ?? "", hook: hook, output: output)
    default: return nil
    }
  }
}

package protocol GitLander: ProjectReader {
  func land(_ action: SourceGitAction) -> AsyncThrowingStream<GitEvent, Error>
  func pullChanges(_ directory: String) async throws
  func initializeGit(_ cwd: String) async throws
  func threadWorktree(_ id: String) async -> String?
  func addToProject(copy: String, branch: String, project: String) async throws -> GitAdded
  func undoAddToProject(project: String, _ added: GitAdded) async throws
  func discard(_ paths: [String], cwd: String, branch: String) async throws -> GitDiscarded
  func undoDiscard(_ discarded: GitDiscarded, cwd: String, branch: String) async throws
}

/// What thrown away files held. Git keeps the contents, so they can come back.
package struct GitDiscarded: Codable, Equatable, Sendable {
  package struct Stored: Codable, Equatable, Sendable { package let mode, object: String }
  package struct File: Codable, Equatable, Sendable {
    package let path: String
    package let index, work: Stored?
    package init(path: String, index: Stored?, work: Stored?) {
      self.path = path
      self.index = index
      self.work = work
    }
    package func encode(to encoder: any Encoder) throws {
      var box = encoder.container(keyedBy: CodingKeys.self)
      try box.encode(path, forKey: .path)
      try box.encode(index, forKey: .index)
      try box.encode(work, forKey: .work)
    }
  }
  package let files: [File]
  package init(files: [File]) { self.files = files }
}

/// The branch of the project before and after the work of a folder copy came in.
package struct GitAdded: Decodable, Equatable, Sendable {
  package let branch, before, after: String
  package let files: Int
  package let conflicts: [String]
}

extension RemoteServer: GitLander {
  package func addToProject(copy: String, branch: String, project: String) async throws -> GitAdded {
    let added: GitAdded = try await read("git.addToProject",
      ["cwd": copy, "expectedBranch": branch, "projectCwd": project])
    guard added.conflicts.isEmpty else {
      var failure = GitFailure(message: added.conflicts.joined(separator: "\n"))
      failure.conflict = true
      throw failure
    }
    return added
  }

  package func undoAddToProject(project: String, _ added: GitAdded) async throws {
    try await link.call("git.undoAddToProject",
      ["cwd": project, "expectedBranch": added.branch, "before": added.before, "after": added.after])
  }

  package func discard(_ paths: [String], cwd: String, branch: String) async throws -> GitDiscarded {
    struct Input: Encodable { let cwd, expectedBranch: String; let paths: [String] }
    return try await read("git.discard", Input(cwd: cwd, expectedBranch: branch, paths: paths))
  }

  package func undoDiscard(_ discarded: GitDiscarded, cwd: String, branch: String) async throws {
    struct Input: Encodable, Sendable { let cwd, expectedBranch: String; let files: [GitDiscarded.File] }
    try await link.call("git.undoDiscard", Input(cwd: cwd, expectedBranch: branch, files: discarded.files))
  }

  /// Ending the stream stops the work on the server.
  package func land(_ action: SourceGitAction) -> AsyncThrowingStream<GitEvent, Error> {
    let source = decodedStream("git.runStackedAction", action, reconnect: false) {
      try JSONDecoder().decode(Chunk<GitWireEvent>.self, from: $0).values
    }
    return AsyncThrowingStream { sink in
      let task = Task {
        var reader = GitEventReader()
        do {
          for try await event in source {
            if let event = try reader.read(event) { sink.yield(event) }
          }
          sink.finish()
        } catch { sink.finish(throwing: error) }
      }
      sink.onTermination = { _ in task.cancel() }
    }
  }
}
