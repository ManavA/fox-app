import AppKit
import FoxKit

/// The first line with text in it, cut for one row.
func firstLine(_ text: String?) -> String? {
  guard
    let line = text?.split(whereSeparator: \.isNewline)
      .map({ $0.trimmingCharacters(in: .whitespaces) }).first(where: { !$0.isEmpty })
  else { return nil }
  return line.count > 80 ? String(line.prefix(80)) + "…" : line
}

extension ChatMessage {
  var needsBody: Bool {
    if case .diff(_, nil) = detail { return true }
    return outputOmitted == true
  }
  func approvalHeading(_ agent: String) -> String {
    guard case .approval(let prompt, let command, _, nil) = detail else { return "" }
    let several = prompt.contains(where: \.isNewline)
    let name = several ? "files" : (prompt as NSString).lastPathComponent
    switch requestKind {
    case "file-change": return agent + " wants to edit " + name
    case "file-read": return agent + " wants to read " + name
    default: return agent + (command == nil ? " needs permission" : " wants to run a command")
    }
  }
  var toolTitle: String {
    let settled = state == .completed
    var title: String
    switch detail {
    case .diff(let path, let patch):
      title = (settled ? "Edited " : "Edit ") + path
      let lines = patch?.split(separator: "\n")
      let plus = additions ?? lines?.filter { $0.hasPrefix("+") && !$0.hasPrefix("+++ ") }.count
      let minus = deletions ?? lines?.filter { $0.hasPrefix("-") && !$0.hasPrefix("--- ") }.count
      if let plus, let minus { title += "   +\(plus) −\(minus)" }
    case .tool(let input, _, let code) where isCommand == true:
      title = (settled ? "Ran " : "Run ") + (input ?? text)
      title = String(title.prefix { !$0.isNewline })
      if let code { title += "   exit \(code)" } else if settled { title += "   ✓" }
    case .thinking: title = "Thinking"
    default: title = text.hasPrefix("<think>") ? "Thinking" : text
    }
    title = String(title.prefix { !$0.isNewline })
    if !settled { title += "   ·   " + state.rawValue.capitalized }
    if let duration { title += String(format: "   ·   %.1f s", duration) }
    return title
  }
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
      return [input ?? text, output, code.map { "Exit \($0)" }].compactMap { $0 }.joined(
        separator: "\n")
    case .diff(let path, let patch):
      return [path, patch].compactMap { $0 }.joined(separator: "\n")
    case .approval(let prompt, let command, _, let decision):
      if let decision {
        let accepted = [.accept, .acceptAlways, .acceptForSession].contains(decision)
        let lines = prompt.split(whereSeparator: \.isNewline)
        let file = lines.count == 1 && ["file-change", "file-read"].contains(requestKind)
        let what = command ?? (file ? (prompt as NSString).lastPathComponent : prompt)
        return (accepted ? "Approved" : "Declined") + "  ·  " + (firstLine(what) ?? "")
      }
      return [prompt == command ? nil : prompt, reason, directory, command].compactMap { $0 }
        .joined(separator: "\n")
    case .checkpoint: return "Checkpoint"
    default: return text
    }
  }
}

extension Conversation {
  func answer(_ key: String, _ label: String) {
    transcript.flush()
    guard online, draft.answers[key] == nil,
      let row = transcript.items.first(where: { $0.id == key }),
      let request = row.requestID
    else { return }
    switch row.detail {
    case .approval(_, _, let choices, nil):
      guard !row.responses.isEmpty, let choice = choices.first(where: { $0.label == label }),
        choices.filter({ $0.label == label }).count == 1
      else { return }
      let command = FoxCommand.approve(id, requestID: request, decision: choice.decision)
      if choice.decision == .acceptAlways || choice.decision == .acceptForSession
        || choice.warning != nil
      {
        guard let window else { return }
        let alert = NSAlert()
        alert.messageText = choice.label
        alert.informativeText = [
          choice.decision == .acceptForSession
            ? "Allow future requests of this kind for the current agent session?" : nil,
          choice.scope, choice.warning,
        ].compactMap { $0 }.joined(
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
