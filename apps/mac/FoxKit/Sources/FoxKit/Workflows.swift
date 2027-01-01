import Foundation

package struct WorkflowOrigin: Codable, Equatable, Sendable {
  package let environmentId, runId, workflow, step: String
}

package struct WorkflowRun: Codable, Equatable, Sendable {
  package struct Subject: Codable, Equatable, Sendable {
    package let kind, key, title: String
    package let url: String?
  }
  package struct Progress: Codable, Equatable, Sendable {
    package struct Step: Codable, Equatable, Sendable { package let name, kind, status, startedAt: String }
    package let done, failed: Int
    package let step: Step?
  }
  package let runId, workflow, title, status: String
  package let detail: String?
  package let result: JSONValue?
  package let retired: Bool
  package let resumesAt, parentRunId, parentStep: String?
  package let tags: [String]?
  package let subject: Subject?
  package let progress: Progress?
  package let plannedSteps: [String]?
  package let startedAt, updatedAt: String
  package let endedAt: String?
}

package struct WorkflowStep: Codable, Equatable, Sendable {
  package let name, kind, status: String
  package let attempts: Int
  package let detail, threadId, environmentId: String?
  package let result: JSONValue?
  package let said: String?
  package let ahead: Int?
  package let startedAt: String
  package let endedAt: String?
}

package struct WorkflowQuestion: Codable, Equatable, Sendable {
  package struct Choice: Equatable, Sendable {
    package let value: String
    package let description: String?
    package let needsReason: Bool
  }
  package let runId, name, askedAt: String
  package let request: JSONValue
  package var key: String { runId + "\n" + name }
  package var title: String { request[field: "title"]?.phrase ?? name }
  package var body: String? { request[field: "data"]?[field: "body"]?.phrase }
  package var links: [(label: String, url: String)] {
    (request[field: "links"]?.list ?? []).compactMap { link in
      guard let label = link[field: "label"]?.phrase, let url = link[field: "url"]?.phrase, url.hasPrefix("https://") || url.hasPrefix("http://") else { return nil }
      return (label, url)
    }
  }
  package var choices: [Choice] {
    let details = request[field: "choiceDetails"]?.list ?? []
    return (request[field: "choices"]?.list ?? []).compactMap { choice in
      guard case .string(let value) = choice else { return nil }
      let detail = details.first { $0[field: "value"] == choice }
      return Choice(value: value, description: detail?[field: "description"]?.phrase, needsReason: detail?[field: "requireReason"] == .bool(true))
    }
  }
}

extension JSONValue {
  package subscript(field key: String) -> JSONValue? { if case .object(let fields) = self { fields[key] } else { nil } }
  fileprivate var list: [JSONValue] { if case .array(let values) = self { values } else { [] } }
  package var phrase: String? {
    guard case .string(let text) = self, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
    return text
  }
  fileprivate var written: String {
    if case .string(let text) = self { return text }
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
    return (try? encoder.encode(self)).map { String(decoding: $0, as: UTF8.self) } ?? ""
  }
  /// A result as lines a person can read: a sentence, or the fields of an object.
  package var resultLines: [String] {
    switch self {
    case .null: []
    case .object(let fields): fields.sorted { $0.key < $1.key }.map { "\($0.key): \($0.value.written)" }
    default: [written]
    }
  }
}

package struct WorkflowList: Decodable, Equatable, Sendable {
  package struct Summary: Decodable, Equatable, Sendable {
    package let name: String
    package let triggers: [String]
  }
  package struct Definition: Decodable, Equatable, Sendable { package let problem: String? }
  package var workflows: [Summary]
  package var runs: [WorkflowRun]
  package var questions: [WorkflowQuestion]
  package var definition: Definition?
  package static let empty = Self(workflows: [], runs: [], questions: [], definition: nil)

  package mutating func apply(_ update: WorkflowUpdate) {
    switch update {
    case .whole(let list): self = list
    case .changed(let change):
      let gone = Set(change.removed + change.runs.map(\.runId))
      runs = (change.runs + runs.filter { !gone.contains($0.runId) }).sorted { $0.startedAt > $1.startedAt }
      let closed = Set(change.closed.map { $0.runId + "\n" + $0.name } + change.questions.map(\.key))
      questions = (change.questions + questions.filter { !closed.contains($0.key) })
        .sorted { ($0.askedAt, $0.runId, $0.name) < ($1.askedAt, $1.runId, $1.name) }
    }
  }
}

package enum WorkflowUpdate: Decodable, Sendable {
  package struct Change: Decodable, Sendable {
    package struct Closed: Decodable, Sendable { package let runId, name: String }
    package let runs: [WorkflowRun]
    package let removed: [String]
    package let questions: [WorkflowQuestion]
    package let closed: [Closed]
  }
  case whole(WorkflowList), changed(Change)

  package init(from decoder: Decoder) throws {
    enum Key: CodingKey { case _tag }
    let tagged = try decoder.container(keyedBy: Key.self).contains(._tag)
    self = tagged ? .changed(try Change(from: decoder)) : .whole(try WorkflowList(from: decoder))
  }
}

package struct WorkflowDetail: Decodable, Equatable, Sendable {
  package struct Reference: Decodable, Equatable, Sendable {
    package let kind, key, title: String
    package let url, state: String?
    package let address: JSONValue
  }
  package let run: WorkflowRun
  package let steps: [WorkflowStep]
  package let references: [Reference]
  package let questions: [WorkflowQuestion]?
  package let children: [WorkflowRun]?
}

package struct WorkflowFiles: Decodable, Equatable, Sendable {
  package struct Problem: Decodable, Equatable, Sendable {
    package let message: String
    package let file: String?
    package let line: Int?
  }
  package struct File: Decodable, Equatable, Sendable {
    package let name, source: String
    package let workflows: [String]
    package let problems: [Problem]
  }
  package let directory: String
  package let files: [File]
  package let problems: [Problem]
}

/// A run with the runs it started and the questions open on it.
package struct WorkflowNode: Sendable {
  package enum Tone: Sendable { case input, failed, working, quiet, done }
  package let run: WorkflowRun
  package let children: [WorkflowNode]
  package let questions: [WorkflowQuestion]

  package init(run: WorkflowRun, children: [WorkflowNode], questions: [WorkflowQuestion]) {
    self.run = run
    self.children = children
    self.questions = questions
  }

  package static func tree(_ list: WorkflowList) -> [WorkflowNode] {
    let known = Set(list.runs.map(\.runId))
    let below = Dictionary(grouping: list.runs) { run in run.parentRunId.flatMap { known.contains($0) ? $0 : nil } }
    func node(_ run: WorkflowRun) -> WorkflowNode {
      WorkflowNode(run: run, children: (below[run.runId] ?? []).sorted { $0.startedAt < $1.startedAt }.map(node),
        questions: list.questions.filter { $0.runId == run.runId })
    }
    return (below[nil] ?? []).map(node)
  }

  package var all: [WorkflowNode] { [self] + children.flatMap(\.all) }
  /// A pause without a time goes on only when the person resumes it.
  package var waitsForResume: Bool { run.status == "paused" && run.resumesAt == nil }
  package var needsPerson: Bool { !questions.isEmpty || waitsForResume || children.contains(where: \.needsPerson) }

  package static func ordered(_ nodes: [WorkflowNode]) -> [WorkflowNode] {
    func rank(_ node: WorkflowNode) -> Int { node.needsPerson ? 0 : node.run.endedAt == nil ? 1 : 2 }
    return nodes.sorted { (rank($0), $1.run.updatedAt) < (rank($1), $0.run.updatedAt) }
  }

  package var state: (word: String, tone: Tone) {
    if !questions.isEmpty { return ("Needs you", .input) }
    switch run.status {
    case "paused": return ("Paused", .failed)
    case "running", "waiting":
      if children.contains(where: \.needsPerson) { return ("Needs you", .input) }
      let detail = run.detail ?? ""
      if run.status == "running" || detail.hasPrefix("agent ") { return ("Working", .working) }
      if detail.hasPrefix("sleep ") { return ("Sleeping", .quiet) }
      return (detail.hasPrefix("queue ") ? "Queued" : "Waiting", .quiet)
    case "completed": return ("Finished", .done)
    case "stopped": return ("Stopped", .quiet)
    case "skipped": return ("Skipped", .quiet)
    case "cancelled": return ("Cancelled", .quiet)
    default: return (run.status.capitalized, .quiet)
    }
  }

  /// What the run is at right now, as the line under its title.
  package var now: String {
    func first(_ text: String) -> String { text.split(whereSeparator: \.isNewline).first.map(String.init) ?? text }
    let detail = run.detail?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    if let question = questions.first {
      return questions.count > 1 ? "Asks: \(question.title) and \(questions.count - 1) more" : "Asks: \(question.title)"
    }
    let below = children.flatMap(\.all)
    switch run.status {
    case "paused": return detail.isEmpty ? "A step failed" : first(detail)
    case "running", "waiting":
      if let holding = below.first(where: { !$0.questions.isEmpty || $0.run.status == "paused" }) { return "\(holding.run.title): \(holding.now)" }
      if run.status == "running" { return "Running its own steps" }
      for (start, words) in [("agent ", "%@ is working"), ("sleep ", "Sleeping at %@"), ("queue ", "Queued for %@")] where detail.hasPrefix(start) {
        return words.replacingOccurrences(of: "%@", with: String(detail.dropFirst(6)))
      }
      let open = below.filter { $0.run.endedAt == nil }
      if let one = open.first { return open.count == 1 ? "Runs \(one.run.title)" : "\(open.count) runs under way" }
      return detail.isEmpty ? "Waiting" : "Waiting for \(detail)"
    case "completed": return run.result?.resultLines.first.map(first) ?? "Finished"
    default: return detail.isEmpty ? "Ended early" : first(detail)
    }
  }
}

package enum WorkflowRow: Equatable, Sendable {
  case step(WorkflowStep), quick([WorkflowStep]), run(WorkflowStep, WorkflowRun)

  /// Steps shorter than a second between two longer ones become one row. A run that a step started takes the place of that step.
  package static func rows(_ detail: WorkflowDetail) -> [WorkflowRow] {
    let children = Dictionary((detail.children ?? []).compactMap { child in child.parentStep.map { ($0, child) } }) { first, _ in first }
    var rows = [WorkflowRow](), quick = [WorkflowStep]()
    func flush() {
      if quick.count == 1 { rows.append(.step(quick[0])) } else if !quick.isEmpty { rows.append(.quick(quick)) }
      quick = []
    }
    for step in detail.steps {
      if step.kind == "step", step.name.hasSuffix("/start"), children[String(step.name.dropLast(6))] != nil { continue }
      let child = children[step.name]
      let short = step.kind == "step" && step.status == "completed" && child == nil && (step.seconds() ?? 0) < 1
      if short { quick.append(step); continue }
      flush()
      rows.append(child.map { .run(step, $0) } ?? .step(step))
    }
    flush()
    return rows
  }
}

extension WorkflowStep {
  package func seconds(now: Date = .now) -> TimeInterval? {
    guard let start = PageText.date(startedAt) else { return nil }
    return max(0, (PageText.date(endedAt) ?? now).timeIntervalSince(start))
  }
}

package protocol WorkflowHost: PagesHost {
  func workflowUpdates() -> AsyncThrowingStream<WorkflowUpdate, Error>
}

extension RemoteServer: WorkflowHost {
  package func workflowUpdates() -> AsyncThrowingStream<WorkflowUpdate, Error> {
    decodedStream("workflows.subscribe", ["changes": true]) { try JSONDecoder().decode(Chunk<WorkflowUpdate>.self, from: $0).values }
  }
}
