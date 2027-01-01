import Foundation

/// Why a chat waits for the person, and since when. List, count, alert and key all read this one answer.
package struct Need: Codable, Sendable, Equatable {
  package enum Reason: String, Codable, Sendable { case permission, question, guest, plan, limit, failed }

  package let reason: Reason
  /// Nil when nobody knows.
  package var since: Date?
  /// What the person has to finish, or why the chat stopped.
  package var detail: String?
  /// The other computer where a worker of this chat asks.
  package var computer: String?

  package init(_ reason: Reason, since: Date? = nil, detail: String? = nil, computer: String? = nil) {
    self.reason = reason
    self.since = since
    self.detail = detail
    self.computer = computer
  }

  /// Someone asked. This brings a chat back that was put away or put off.
  package var asks: Bool { [.permission, .question, .guest].contains(reason) }
}

extension WireThread {
  var need: Need? {
    if let asked = pendingRuntimeRequest {
      let question = ["user_input", "auth_refresh"].contains(asked.kind)
      return Need(question ? .question : .permission, since: date(asked.createdAt), detail: asked.summary)
    }
    let waits = (pendingBackgroundTasks ?? []).filter { $0.needsUserAction == true }
      .sorted { ($0.needsUserActionAt ?? "") < ($1.needsUserActionAt ?? "") }
    let since = waits.lazy.compactMap(\.needsUserActionAt).first.map(date)
    if let worker = waits.first(where: { $0.kind == "subagent" && $0.asksThere != nil }) {
      return Need(.permission, since: worker.needsUserActionAt.map(date), detail: worker.description, computer: worker.asksThere?.label)
    }
    if let newest = waits.last {
      // A bare command names nothing that a person can finish.
      return Need(.question, since: since, detail: newest.kind == "command" ? nil : newest.description?.firstLine)
    }
    if (pendingGuestMessageCount ?? 0) > 0 { return Need(.guest, since: pendingGuestMessageAt.map(date)) }
    // The chat that a worker works for looks after everything that the worker does not ask.
    guard lineage.relationshipToParent != "subagent", latestRunStopRequested != true, settledOverride != "settled" else { return nil }
    let ended = date(latestRunCompletedAt ?? updatedAt)
    let seen = lastVisitedAt.map { date($0) >= ended } ?? false
    switch status {
    case "completed":
      if latestRunPermissionDenied == true, !seen { return Need(.question, since: ended) }
      return interactionMode == "plan" && hasActionableProposedPlan == true ? Need(.plan, since: ended) : nil
    case "failed":
      if let limit { return limit.waiting ? nil : Need(.limit, since: ended) }
      return seen ? nil : Need(.failed, since: ended, detail: lastError?.firstLine)
    default: return nil
    }
  }
}

extension String {
  /// The first line with text in it, cut for a row.
  package var firstLine: String? {
    guard let line = split(whereSeparator: \.isNewline).lazy.map({ $0.trimmingCharacters(in: .whitespaces) }).first(where: { !$0.isEmpty })
    else { return nil }
    return line.count > 240 ? line.prefix(240) + "…" : line
  }
}
