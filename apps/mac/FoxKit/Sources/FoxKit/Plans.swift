import Foundation

package struct Plan: Decodable, Equatable, Sendable {
  package enum State: String, Decodable, Sendable { case draft, on, paused, off }

  package enum Status: String, Decodable, Sendable {
    case waiting, working, checking, passed, failed, unchanged, unreachable
    case checkingBefore = "checking-before", passedTestsChanged = "passed-tests-changed"
    case notChecked = "not-checked", notFinished = "not-finished"

    package init(from decoder: Decoder) throws {
      self = try Self(rawValue: decoder.singleValueContainer().decode(String.self)) ?? .notChecked
    }
  }

  package enum Problem: String, Decodable, Sendable {
    case agentFailed = "agent-failed", agentStuck = "agent-stuck", noCommit = "no-commit"
    case otherCommit = "other-commit", unnamedCommit = "unnamed-commit", uncommitted
    case notBased = "not-based", git, moved, stopped
  }

  package struct App: Decodable, Equatable, Sendable {
    package let project, name: String
    package let folder, prepare, note: String?
    package let checks: [String]
    package let env: [String]?
  }

  package struct Body: Decodable, Equatable, Sendable {
    package struct When: Decodable, Equatable, Sendable {
      package let project, branch, commits: String
      package let folder: String?
    }
    package struct Limits: Decodable, Equatable, Sendable { package let atOnce, minutes, runsPerDay: Int }
    package let title, task, mode: String
    package let when: When
    package let apps: [App]
    package let agent: FoxModel
    package let limits: Limits
  }

  package struct Check: Decodable, Equatable, Sendable {
    struct What: Decodable, Equatable, Sendable { let command, url, text: String? }
    let check: What
    package let status, output: String
    package let exitCode: Int?
    package let durationMs: Int
    package var name: String { check.command ?? [check.url, check.text].compactMap { $0 }.joined(separator: ": ") }
  }

  package struct Result: Decodable, Equatable, Sendable {
    package let project, name: String
    package let status: Status
    package let problem: Problem?
    package let detail, threadId: String?
    package let before, after: [Check]
    package let changedTests: [String]
  }

  package struct Run: Decodable, Equatable, Sendable {
    package let runId, kind, state: String
    package let apps: [Result]
  }

  package struct Approval: Decodable, Equatable, Sendable { package let version: Int }
  package struct Look: Decodable, Equatable, Sendable {
    package let problem: String?
    package let misses: Int
    package let held: Bool
  }

  package let planId: String
  package let threadId: String?
  package let state: State
  package let version: Int
  package let body: Body
  package let approved: Approval?
  package let look: Look?
  package let runs: [Run]
  package let updatedAt: String
}

extension Plan {
  package enum View: String, Sendable { case draft, trying, running, on, blocked, paused, off }

  package func view(workflows: Bool) -> View {
    if let run = runs.first, run.state != "ended" {
      return !workflows ? .blocked : run.kind == "try" ? .trying : .running
    }
    switch state {
    case .draft: return .draft
    case .paused: return .paused
    case .off: return .off
    case .on: return !workflows || problem != nil || look?.held == true ? .blocked : .on
    }
  }

  /// One missed look is no news. A folder that moved does not come back by itself.
  package var problem: String? {
    guard state == .on, let look, look.misses >= 2 || look.problem == "moved" else { return nil }
    return look.problem
  }

  package var going: Bool { runs.first.map { $0.state != "ended" } ?? false }
  package var needsApproval: Bool { state == .draft || approved.map { $0.version != version } ?? false }

  /// The newest result of each project, so that a later run of a few does not hide the others.
  package var results: [Result] {
    guard let newest = runs.first else { return [] }
    guard newest.kind != "try" else { return newest.apps }
    let wanted = body.apps.map(\.project)
    var found = Dictionary(newest.apps.map { ($0.project, $0) }) { first, _ in first }
    for run in runs where run.kind != "try" {
      for app in run.apps where wanted.contains(app.project) && found[app.project] == nil { found[app.project] = app }
    }
    return found.values.sorted { (wanted.firstIndex(of: $0.project) ?? -1) < (wanted.firstIndex(of: $1.project) ?? -1) }
  }

  package var passed: Int { results.filter { $0.status == .passed || $0.status == .unchanged }.count }
}

package struct PlanList: Decodable, Equatable, Sendable {
  package struct Asker: Decodable, Equatable, Sendable {
    package let sessionId, label: String
    package let address: String?
  }
  package let plans: [Plan]
  package let workflows, mayApprove: Bool
  package let ask: String?
  package let askers: [Asker]?
}

package protocol PlansHost: PagesHost {
  /// The plans of one chat, or all of the computer.
  func plans(of chat: String?) -> AsyncThrowingStream<PlanList, Error>
  func planAction(_ input: [String: JSONValue]) async throws
}

extension PlansHost {
  package func planAction(_ input: [String: JSONValue]) async throws { try await write("plan.action", input) }
  package func plan(_ action: String, _ plan: Plan) async throws {
    try await planAction(["planId": .string(plan.planId), "version": .number(Double(plan.version)), "action": .string(action)])
  }
  package func registerCommander(_ chat: String) async throws {
    try await write("plan.access", ["action": .string("register-commander"), "threadId": .string(chat)])
  }
  package func askToApprovePlans() async throws { try await write("plan.access", ["action": .string("ask")]) }
  package func answerPlanAsker(_ session: String, allow: Bool) async throws {
    try await write("plan.access", ["action": .string(allow ? "allow" : "refuse"), "sessionId": .string(session)])
  }
  package func turnOnWorkflows() async throws {
    try await write("server.updateSettings", ["patch": .object(["workflowsEnabled": .bool(true)])])
  }
}

extension RemoteServer: PlansHost {
  /// The server may look at the remote branch for 30 seconds and then fetch it for 5 minutes before it answers.
  package func planAction(_ input: [String: JSONValue]) async throws {
    _ = try await link.response("plan.action", input, timeout: .seconds(360))
  }
  package func plans(of chat: String?) -> AsyncThrowingStream<PlanList, Error> {
    decodedStream("plan.subscribe", chat.map { ["threadId": $0] } ?? [:]) { frame in
      try JSONDecoder().decode(Chunk<PlanList>.self, from: frame).values
    }
  }
}
