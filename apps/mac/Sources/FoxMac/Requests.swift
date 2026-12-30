import AppKit
import FoxKit

extension ChatMessage {
  var responses: [String] {
    if [.completed, .cancelled, .interrupted, .failed].contains(state), requestID != nil {
      return []
    }
    switch detail {
    case .approval(_, _, let choices, let decision):
      return decision == nil ? choices.map(\.label) : []
    case .questions(let questions):
      guard questions.count == 1, let q = questions.first, !q.multiple else { return ["Answer…"] }
      return q.choices.map(\.label) + (q.allowsText ? ["Other…"] : [])
    default: return options
    }
  }
  var displayText: String {
    if state == .queued { return "Queued  ·  " + text }
    switch detail {
    case .tool(let input, let output, let code):
      return [text, input, output, code.map { "Exit \($0)" }].compactMap { $0 }.joined(
        separator: "\n")
    case .diff(let path, let patch):
      return [path, patch].compactMap { $0 }.joined(separator: "\n")
    case .approval(let prompt, let command, _, let decision):
      if let decision {
        let accepted = [.accept, .acceptAlways, .acceptForSession].contains(decision)
        return (accepted ? "Approved" : "Declined") + "  ·  "
          + (prompt as NSString).lastPathComponent
      }
      return [prompt, command].compactMap { $0 }.joined(separator: "\n")
    case .checkpoint: return "Checkpoint"
    default: return text + attachments.map { "\n📎 " + $0.name }.joined()
    }
  }
}

extension Conversation {
  func answer(_ key: String, _ label: String) {
    guard online, draft.answers[key] == nil,
      let row = transcript.items.first(where: { $0.id == key }),
      let request = row.requestID
    else { return }
    switch row.detail {
    case .approval(_, _, let choices, nil):
      guard let choice = choices.first(where: { $0.label == label }) else { return }
      let command = FoxCommand.approve(id, requestID: request, decision: choice.decision)
      if choice.decision == .acceptAlways || choice.decision == .acceptForSession
        || choice.warning != nil
      {
        guard let window else { return }
        let alert = NSAlert()
        alert.messageText = choice.label
        alert.informativeText = [choice.scope, choice.warning].compactMap { $0 }.joined(
          separator: "\n")
        alert.addButton(withTitle: "Cancel")
        alert.addButton(withTitle: choice.label)
        alert.beginSheetModal(for: window) { [weak self] result in
          if result == .alertSecondButtonReturn { self?.respond(row, label, command) }
        }
      } else {
        respond(row, label, command)
      }
    case .questions(let list):
      if list.count == 1, let q = list.first, !q.multiple,
        let choice = q.choices.first(where: { $0.label == label })
      {
        respond(row, label, .answer(id, requestID: request, answers: [q.id: choice.value]))
      } else {
        collect(row, request, list[...], [:])
      }
    default: break
    }
  }
  private func collect(
    _ row: ChatMessage, _ request: String, _ remaining: ArraySlice<Question>,
    _ answers: [String: QuestionAnswer]
  ) {
    guard let window, let q = remaining.first else { return }
    let panel = NSAlert()
    panel.messageText = q.text
    let stack = NSStackView()
    stack.orientation = .vertical
    stack.alignment = .leading
    let field = NSTextField()
    field.placeholderString = "Your answer"
    field.setAccessibilityLabel(q.text)
    let choices = q.choices.map { choice in
      let button = NSButton(checkboxWithTitle: choice.label, target: nil, action: nil)
      button.toolTip = choice.description
      stack.addArrangedSubview(button)
      return button
    }
    if q.allowsText {
      stack.addArrangedSubview(field)
      field.widthAnchor.constraint(equalToConstant: 340).isActive = true
    }
    stack.frame.size = stack.fittingSize
    panel.accessoryView = stack
    panel.addButton(withTitle: remaining.count == 1 ? "Submit" : "Next")
    panel.addButton(withTitle: "Cancel")
    panel.beginSheetModal(for: window) { [weak self] result in
      guard let self, result == .alertFirstButtonReturn else { return }
      var values = zip(choices, q.choices).compactMap { $0.state == .on ? $1.value : nil }
      if !field.stringValue.isEmpty { values.append(field.stringValue) }
      guard values.count >= (q.minSelections ?? (q.required == false ? 0 : 1)),
        q.multiple || values.count <= 1
      else {
        report?("Choose an answer for this question.")
        return
      }
      var next = answers
      next[q.id] = q.multiple ? .choices(values) : .text(values.first ?? "")
      if remaining.count == 1 {
        respond(row, "Answered", .respond(id, requestID: request, answers: next))
      } else {
        collect(row, request, remaining.dropFirst(), next)
      }
    }
  }
  private func respond(_ row: ChatMessage, _ label: String, _ command: FoxCommand) {
    let key = row.id
    guard online, draft.answers[key] == nil, transcript.items.contains(row) else { return }
    draft.answers[key] = label
    transcript.answered(key, label)
    Task {
      do { try await server.send(command) } catch {
        draft.answers[key] = nil
        transcript.answered(key, nil)
        report?(error.localizedDescription)
      }
    }
  }
}
