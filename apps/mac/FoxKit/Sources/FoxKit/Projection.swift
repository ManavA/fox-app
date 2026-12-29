import Foundation

struct WireEvent: Codable, Sendable {
  enum Keys: CodingKey { case type, payload }
  let type: String
  let message: WireMessage?
  let item: WireItem?
  let removed: String?
  private struct Removal: Codable { let messageId: String }
  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: Keys.self)
    type = try c.decode(String.self, forKey: .type)
    message = type == "message.updated" ? try c.decode(WireMessage.self, forKey: .payload) : nil
    item = type == "turn-item.updated" ? try c.decode(WireItem.self, forKey: .payload) : nil
    removed =
      type == "imported-message.removed"
      ? try c.decode(Removal.self, forKey: .payload).messageId : nil
  }
  func encode(to encoder: Encoder) throws {
    var c = encoder.container(keyedBy: Keys.self)
    try c.encode(type, forKey: .type)
    try c.encodeIfPresent(message, forKey: .payload)
    try c.encodeIfPresent(item, forKey: .payload)
    if let removed { try c.encode(Removal(messageId: removed), forKey: .payload) }
  }
}

private func date(_ text: String) -> Date {
  (try? Date(text, strategy: .iso8601.time(includingFractionalSeconds: true)))
    ?? (try? Date(text, strategy: .iso8601)) ?? .distantPast
}

extension WireMessage {
  var row: ChatMessage {
    ChatMessage(
      id: id, role: .init(rawValue: role) ?? .system, text: text, createdAt: date(createdAt),
      streaming: streaming)
  }
}
extension WireItem {
  var row: ChatMessage? {
    guard let id else { return nil }
    let time = date(startedAt ?? updatedAt ?? "")
    switch type {
    case "command_execution", "dynamic_tool", "file_search", "web_search":
      return ChatMessage(id: id, role: .tool, text: title ?? type ?? "", createdAt: time)
    case "file_change":
      return ChatMessage(id: id, role: .diff, text: diffStr ?? fileName ?? "", createdAt: time)
    case "user_input_request":
      return ChatMessage(
        id: requestId ?? id, role: .question,
        text: questions?.map(\.question).joined(separator: "\n") ?? "",
        createdAt: time, options: questions?.first?.options.map(\.label) ?? [])
    default: return nil
    }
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
    return Chat(
      id: id, projectID: projectId, title: title, status: state, updatedAt: date(updatedAt),
      parentID: lineage.relationshipToParent == "subagent" ? lineage.parentThreadId : nil)
  }
}
extension WireProject {
  var row: Project { Project(id: id, name: title, path: workspaceRoot) }
}

struct Cursor {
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
      return false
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
  mutating func apply(_ item: WireChat) -> ChatUpdate? {
    if item.kind == "synchronized" {
      if let id = item.eventLogId { log = id }
      return nil
    }
    if let p = item.projection {
      self = Cursor(sequence: item.snapshotSequence)
      let rows = p.messages.map(\.row) + p.turnItems.compactMap(\.row)
      return .snapshot(rows.sorted { $0.createdAt < $1.createdAt })
    }
    guard advance(item.sequence), let event = item.event else { return nil }
    if let id = event.removed { return .remove(id) }
    if let row = event.message?.row ?? event.item?.row { return .upsert(row) }
    return nil
  }
}
