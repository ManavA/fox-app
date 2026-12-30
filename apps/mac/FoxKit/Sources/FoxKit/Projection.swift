import Foundation

struct WireEvent: Codable, Sendable {
  enum Keys: CodingKey { case type, payload }
  let type: String
  let message: WireMessage?
  let item: WireItem?
  let run: WireRun?
  let removed: String?
  private struct Removal: Codable { let messageId: String }
  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: Keys.self)
    type = try c.decode(String.self, forKey: .type)
    message = type == "message.updated" ? try c.decode(WireMessage.self, forKey: .payload) : nil
    item = type == "turn-item.updated" ? try c.decode(WireItem.self, forKey: .payload) : nil
    run = type == "run.updated" ? try c.decode(WireRun.self, forKey: .payload) : nil
    removed =
      type == "imported-message.removed"
      ? try c.decode(Removal.self, forKey: .payload).messageId : nil
  }
  func encode(to encoder: Encoder) throws {
    var c = encoder.container(keyedBy: Keys.self)
    try c.encode(type, forKey: .type)
    try c.encodeIfPresent(run, forKey: .payload)
    try c.encodeIfPresent(message, forKey: .payload)
    try c.encodeIfPresent(item, forKey: .payload)
    if let removed { try c.encode(Removal(messageId: removed), forKey: .payload) }
  }
}

private func date(_ text: String) -> Date {
  (try? Date(text, strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: true)))
    ?? (try? Date(text, strategy: .iso8601)) ?? .distantPast
}

extension WireMessage {
  var row: ChatMessage {
    ChatMessage(
      id: id, role: .init(rawValue: role) ?? .system, text: text, createdAt: date(createdAt),
      streaming: streaming, runID: runId, state: streaming ? .running : .completed,
      attachments: attachments ?? [])
  }
}
extension WireItem {
  private var patch: String? {
    if let diffStr, !diffStr.isEmpty { return diffStr }
    guard let oldStr, let newStr, oldStr != newStr else { return nil }
    // Trim common edges in linear time. A replacement may contain unchanged interior lines.
    func lines(_ text: String) -> [Substring] {
      if text.isEmpty { return [] }
      var result = text.split(separator: "\n", omittingEmptySubsequences: false)
      if result.last == "" { result.removeLast() }
      return result
    }
    let a = lines(oldStr)
    let b = lines(newStr)
    var start = 0
    while start < min(a.count, b.count), a[start] == b[start] { start += 1 }
    var end = 0
    while end < min(a.count, b.count) - start, a[a.count - end - 1] == b[b.count - end - 1] {
      end += 1
    }
    var result = a[..<start].suffix(3).map { " " + $0 }
    result += a[start..<(a.count - end)].map { "-" + $0 }
    result += b[start..<(b.count - end)].map { "+" + $0 }
    result += a.suffix(end).prefix(3).map { " " + $0 }
    if oldStr.hasSuffix("\n") != newStr.hasSuffix("\n") {
      result.append(newStr.hasSuffix("\n") ? "+ Final newline" : "- Final newline")
    }
    return result.joined(separator: "\n")
  }

  var row: ChatMessage? {
    guard let id else { return nil }
    let time = date(startedAt ?? updatedAt ?? "")
    var row = ChatMessage(
      id: id, role: .tool, text: title ?? toolName ?? type ?? "", createdAt: time,
      streaming: streaming ?? false, requestID: requestId, runID: runId,
      state: RowState(rawValue: status ?? "") ?? .idle)
    switch type {
    case "reasoning":
      row.text = text ?? ""
      row.detail = .thinking
    #if !FOX_STORE
      case "proposed_plan":
        row = ChatMessage(
          id: id, role: .assistant, text: "## Proposed plan\n\n" + (markdown ?? ""),
          createdAt: time, streaming: streaming ?? false, runID: runId, state: row.state,
          proposedPlan: true)
    #endif
    case "command_execution", "dynamic_tool", "file_search", "web_search":
      row.detail = .tool(input: input?.display, output: output?.display, exitCode: exitCode)
    case "file_change":
      row = ChatMessage(
        id: id, role: .diff, text: diffStr ?? fileName ?? "", createdAt: time, runID: runId,
        state: row.state, detail: .diff(path: fileName ?? "", patch: patch))
    case "checkpoint":
      guard let scopeId, let checkpointId else { return nil }
      row.detail = .checkpoint(scopeID: scopeId, checkpointID: checkpointId)
    case "approval_request":
      let choices =
        options ?? [
          .init(decision: .accept, label: "Allow once", warning: nil, scope: nil),
          .init(
            decision: .acceptForSession, label: "Allow for this chat", warning: nil, scope: nil),
          .init(decision: .decline, label: "Decline", warning: nil, scope: nil),
        ]
      let question = prompt ?? title ?? "Allow this action?"
      row = ChatMessage(
        id: id, role: .question, text: question, createdAt: time, options: choices.map(\.label),
        requestID: requestId, runID: runId, state: row.state,
        detail: .approval(
          prompt: question, command: command?.text, choices: choices, decision: decision))
    case "user_input_request":
      let list = (questions ?? []).map { q in
        Question(
          id: q.id, text: q.question,
          choices: q.options.map {
            .init(label: $0.label, value: $0.value ?? $0.label, description: $0.description)
          }, allowsText: q.allowCustomAnswer ?? true, multiple: q.multiSelect ?? false,
          required: q.required, minSelections: q.minSelections, initialAnswer: q.initialAnswer)
      }
      row = ChatMessage(
        id: id, role: .question, text: list.map(\.text).joined(separator: "\n"), createdAt: time,
        options: list.first?.choices.map(\.label) ?? [], requestID: requestId, runID: runId,
        state: row.state, detail: .questions(list))
    default: return nil
    }
    row.requestKind = requestKind
    row.reason = reason
    row.directory = command?.cwd
    row.additions = additions
    row.deletions = deletions
    #if FOX_STORE
      row.outputOmitted = outputOmitted
    #else
      row.outputOmitted = outputOmitted ?? textOmitted
    #endif
    row.isCommand = type == "command_execution"
    if let completedAt, startedAt != nil {
      row.duration = max(0, date(completedAt).timeIntervalSince(time))
    }
    return row
  }
}

extension WireThread {
  var row: Chat {
    let state: ChatStatus
    switch status {
    case _ where pendingRuntimeRequest != nil: state = .needsYou
    case "waiting", "failed": state = .needsYou
    case "preparing", "starting", "queued", "running": state = .working
    case "completed": state = .done
    default: state = .idle
    }
    let completion =
      latestRunQuiet == true ? lastResultAt : latestRunCompletedAt
    return Chat(
      id: id, projectID: projectId, title: title, status: state, updatedAt: date(updatedAt),
      parentID: lineage.relationshipToParent == "subagent" ? lineage.parentThreadId : nil,
      model: modelSelection, activeRunID: activeRunId,
      pendingSummary: pendingRuntimeRequest?.summary,
      unread: status != "cancelled" && status != "interrupted" && lastVisitedAt != nil
        && date(completion ?? "") > date(lastVisitedAt ?? ""))
  }
}
extension WireProject {
  var row: Project { Project(id: id, name: title, path: workspaceRoot) }
}

struct Cursor {
  private(set) var hidden: Set<String> = []
  private(set) var rowIDs: [String: Set<String>] = [:]
  private(set) var queued: Set<String> = []
  private(set) var userRows: [String: ChatMessage] = [:]
  var sequence: Int?
  var log: String?
  var after: Int? { log == nil ? nil : sequence }
  mutating func advance(_ next: Int?) -> Bool {
    guard let next, next > (sequence ?? -1) else { return false }
    sequence = next
    return true
  }
}

struct ShellProjection {
  var cursor = Cursor()
  var state = ShellState()
  var worktrees: [String: String] = [:]
  func directory(_ id: String) -> String? {
    let project = state.chats.first { $0.id == id }?.projectID
    return worktrees[id] ?? state.projects.first { $0.id == project }?.path
  }
  mutating func apply(_ item: WireShell) -> Bool {
    if item.kind == "synchronized" {
      if let log = item.eventLogId { cursor.log = log }
      _ = cursor.advance(item.throughSequence)
      let changed = state.stale
      state.stale = false
      return changed
    }
    if let s = item.snapshot {
      // Repository identity refreshes carry no chat rows and do not move the replay cursor.
      guard item.resolvedRepositoryIdentityRoots == nil else { return false }
      cursor = Cursor(sequence: s.snapshotSequence, log: s.eventLogId)
      state = ShellState(projects: s.projects.map(\.row), chats: s.threads.map(\.row))
      worktrees.removeAll(keepingCapacity: true)
      for thread in s.threads { worktrees[thread.id] = thread.worktreePath }
    } else {
      guard cursor.advance(item.sequence) else { return false }
      switch item.kind {
      case "thread.updated", "thread.removed":
        guard item.location == "active", let id = item.threadId ?? item.thread?.id else {
          return false
        }
        worktrees[id] = item.thread?.worktreePath
        if let i = state.chats.firstIndex(where: { $0.id == id }) {
          if let t = item.thread { state.chats[i] = t.row } else { state.chats.remove(at: i) }
        } else if let t = item.thread {
          state.chats.append(t.row)
        }
      case "project.updated", "project.removed":
        guard let id = item.projectId ?? item.project?.id else { return false }
        state.projects.removeAll { $0.id == id }
        if let p = item.project { state.projects.append(p.row) }
      default: return false
      }
    }
    var children: [String: [String]] = [:]
    for row in state.chats { if let p = row.parentID { children[p, default: []].append(row.id) } }
    state.groups = state.chats.compactMap { row in
      children[row.id].map { ChatGroup(id: row.id, title: row.title, workerIDs: $0) }
    }
    return true
  }
}

extension Cursor {
  mutating func changes(_ item: WireChat, emit: (ChatUpdate) -> Void) {
    if let change = apply(item, remove: emit) { emit(change) }
  }
  mutating func apply(_ item: WireChat, remove: (ChatUpdate) -> Void = { _ in }) -> ChatUpdate? {
    if item.kind == "synchronized" {
      if let id = item.eventLogId { log = id }
      return nil
    }
    if let p = item.projection {
      self = Cursor(sequence: item.snapshotSequence)
      queued = Set((p.runs ?? []).filter { $0.status == "queued" }.map(\.userMessageId))
      hidden = Set((p.runs ?? []).filter { $0.status == "rolled_back" }.map(\.id))
      let rows =
        p.messages.compactMap { visible(project($0)) } + p.turnItems.compactMap { visible($0.row) }
      return .snapshot(rows.sorted { $0.createdAt < $1.createdAt })
    }
    guard advance(item.sequence), let event = item.event else { return nil }
    if let id = event.removed {
      userRows[id] = nil
      queued.remove(id)
      return .remove(id)
    }
    if let run = event.run {
      let id = run.userMessageId
      if run.status == "rolled_back" {
        hidden.insert(run.id)
        queued.remove(id)
        for key in rowIDs.removeValue(forKey: run.id) ?? [] {
          userRows[key] = nil
          remove(.remove(key))
        }
        return nil
      }
      if run.status == "queued" {
        queued.insert(id)
      } else if queued.remove(id) == nil {
        return nil
      }
      if var row = userRows[id] {
        row.state = RowState(rawValue: run.status) ?? .completed
        return .upsert(row)
      }
    }
    if let message = event.message { return visible(project(message)).map(ChatUpdate.upsert) }
    if let row = visible(event.item?.row) { return .upsert(row) }
    return nil
  }

  private mutating func visible(_ value: ChatMessage?) -> ChatMessage? {
    guard let row = value, let run = row.runID else { return value }
    guard !hidden.contains(run) else { return nil }
    rowIDs[run, default: []].insert(row.id)
    return row
  }
  private mutating func project(_ message: WireMessage) -> ChatMessage {
    var row = message.row
    if row.role == .user {
      if queued.contains(row.id) { row.state = .queued }
      userRows[row.id] = row
    }
    return row
  }
}
