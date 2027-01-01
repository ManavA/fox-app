import AppKit
import FoxKit

extension ChatMessage {
  var needsBody: Bool {
    if case .diff(_, nil) = detail { return true }
    return outputOmitted == true
  }
  @MainActor func approvalHeading(_ agent: String) -> String {
    guard case .approval(let prompt, let command, _, nil) = detail else { return "" }
    let words = switch requestKind {
    case "file-change": "%1 wants to edit %2"
    case "file-read": "%1 wants to read %2"
    default: command == nil ? "%1 needs permission" : "%1 wants to run a command"
    }
    return NativeStrings.text(words).replacingOccurrences(of: "%2", with: (prompt as NSString).lastPathComponent)
      .replacingOccurrences(of: "%1", with: agent)
  }
  var activityInProgress: Bool {
    state == .running || state == .pending || state == .waiting
  }

  static func shellCommand(_ input: String) -> String {
    guard let wrapper = input.firstMatch(of: /^\s*(?:\/\S*\/)?(?:ba|da|k|z)?sh\s+(?:-l\s+)?-(?:l?c|cl)\s+/),
      let inner = shellWord(input[wrapper.range.upperBound...]), !inner.isEmpty
    else { return input }
    return inner
  }

  private static func shellWord(_ source: Substring) -> String? {
    var word = ""
    var quote: Character?
    var rest = source.drop(while: \.isWhitespace)
    while let next = rest.popFirst() {
      if quote == "'" {
        if next == "'" { quote = nil } else { word.append(next) }
      } else if next == "\\" {
        guard let escaped = rest.popFirst() else { return nil }
        if escaped == "\n" { continue }
        if quote == "\"", !"\\\"$`".contains(escaped) { word.append(next) }
        word.append(escaped)
      } else if next == quote {
        quote = nil
      } else if quote == nil, next == "'" || next == "\"" {
        quote = next
      } else if quote == nil, next.isWhitespace {
        return rest.allSatisfy(\.isWhitespace) ? word : nil
      } else {
        word.append(next)
      }
    }
    return quote == nil ? word : nil
  }

  var awaitsPerson: Bool {
    activityInProgress && (activityVerb == "Approval requested" || activityVerb == "Input requested")
  }

  var approvalDecisionLine: String? {
    guard case .approval(let prompt, let command, let choices, let decision?) = detail else { return nil }
    let result = choices.first { $0.decision == decision }?.label ?? (decision == .decline ? "Declined" : "Answered")
    return Self.shellCommand(command ?? prompt) + " · " + result
  }

  var activityTitle: (verb: String, subject: String?) {
    let stopped = state == .cancelled || state == .interrupted
    let active = activityInProgress
    switch detail {
    case .diff(let path, _):
      let verb =
        stopped
        ? "Stopped editing"
        : state == .failed
          ? (createdFile == true ? "Could not create" : "Edit failed")
          : createdFile == true ? (active ? "Creating" : "Created") : active ? "Editing" : "Edited"
      return (verb, path)
    case .tool(let input, _, let code) where isCommand == true:
      let verb =
        stopped
        ? "Stopped command"
        : state == .failed && (code ?? 0) == 0
          ? "Command failed" : active ? "Running…" : "Ran"
      return (active || stopped || (state == .failed && (code ?? 0) == 0) ? verb : "$", Self.shellCommand(input ?? text))
    case .thinking:
      return (stopped ? "Stopped thinking" : active ? "Thinking" : "Thought", nil)
    default:
      let verb = activityVerb ?? (text.hasPrefix("<think>") ? "Thinking" : text)
      let prefix = stopped ? "Stopped: " : state == .failed ? "Failed: " : ""
      return (activityVerb == nil ? verb : prefix + verb, activitySubject)
    }
  }

  var activityMetadata: (exit: String?, duration: String?, additions: String?, deletions: String?) {
    var exit: String?
    var plus: Int?
    var minus: Int?
    switch detail {
    case .tool(_, _, let code):
      if let code, code != 0 { exit = "exit \(code)" }
    case .diff(_, let patch):
      plus = additions
      minus = deletions
      if plus == nil || minus == nil, let patch {
        let lines = patch.split(separator: "\n")
        plus = plus ?? lines.filter { $0.hasPrefix("+") && !$0.hasPrefix("+++ ") }.count
        minus = minus ?? lines.filter { $0.hasPrefix("-") && !$0.hasPrefix("--- ") }.count
      }
    default: break
    }
    return (
      exit, duration.flatMap(Self.activityTime),
      plus.map { "+\($0)" }, minus.map { "−\($0)" }
    )
  }
  static func activityTime(_ seconds: Double) -> String? {
    guard seconds >= 1, let whole = Int(exactly: seconds.rounded(.down)) else { return nil }
    if whole < 60 { return "\(whole)s" }
    let hours = whole / 3600
    let minutes = whole / 60 % 60
    let remainder = whole % 60
    if hours == 0 { return "\(minutes)m \(remainder)s" }
    if minutes > 0 { return "\(hours)h \(minutes)m \(remainder)s" }
    return remainder > 0 ? "\(hours)h \(remainder)s" : "\(hours)h"
  }

  var responses: [String] {
    if case .approval = detail, let responseCapability, responseCapability != "live" { return [] }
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
    if state == .queued { return "Queued\n" + text }
    switch detail {
    case .tool(let input, let output, let code):
      let command = input ?? text
      return [isCommand == true ? Self.shellCommand(command) : command, output, code.flatMap { $0 == 0 ? nil : "Exit \($0)" }].compactMap {
        $0
      }.joined(
        separator: "\n")
    case .diff(let path, let patch):
      return [path, patch].compactMap { $0 }.joined(separator: "\n")
    case .approval(let prompt, let command, _, let decision):
      if decision != nil, let line = approvalDecisionLine { return line }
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
    guard mayReply, online, draft.answers[key] == nil,
      let row = transcript.items.first(where: { $0.id == key }),
      let request = row.requestID
    else { return }
    switch row.detail {
    case .approval(_, _, let choices, nil):
      guard !row.responses.isEmpty, let choice = choices.first(where: { $0.label == label }),
        choices.filter({ $0.label == label }).count == 1
      else { return }
      let command = FoxCommand.approve(id, requestID: request, decision: choice.decision)
      confirmApproval(choice, in: window) { [weak self] in self?.respond(row, label, command) }
    case .questions(let list):
      if list.count == 1, let q = list.first, !q.multiple,
        let choice = q.choices.first(where: { $0.label == label })
      {
        respond(row, label, .answer(id, requestID: request, answers: [q.id: choice.value]))
      } else {
        #if FOX_STORE
          collect(row, request, list[...], [:])
        #else
          collectQuestion(row, request, list, at: 0, answers: [:])
        #endif
      }
    default: break
    }
  }
  func questionDialog(_ question: Question, message: String = "", existing: [String] = [],
    buttons: [(title: String, kind: GeneralDialog.Kind)], answer: @escaping (Int, [String], String) -> Void
  ) -> GeneralDialog {
    var chosen = Set(existing)
    let field = LiteralTextField()
    let dialog = GeneralDialog.ask(s, title: question.text, message: message, symbol: "questionmark.bubble", width: 480,
      buttons: buttons) { pressed in
      guard let pressed else { return }
      answer(pressed, question.choices.map(\.value).filter(chosen.contains), field.stringValue)
    }
    for choice in question.choices {
      dialog.option(choice.label, detail: nil, on: chosen.contains(choice.value)) { on in
        if on { chosen.insert(choice.value) } else { chosen.remove(choice.value) }
      }.toolTip = choice.description
    }
    if question.allowsText {
      field.placeholderString = NativeStrings.text("Your answer")
      let values = Set(question.choices.map(\.value))
      field.stringValue = existing.first { !values.contains($0) } ?? (existing.isEmpty ? question.initialAnswer ?? "" : "")
      dialog.well(field, label: question.text)
      if question.choices.isEmpty { dialog.panel.initialFirstResponder = field }
    }
    return dialog
  }

  private func collect(
    _ row: ChatMessage, _ request: String, _ remaining: ArraySlice<Question>,
    _ answers: [String: QuestionAnswer]
  ) {
    guard let window, let q = remaining.first else { return }
    questionDialog(q, buttons: [("Cancel", .cancel), (remaining.count == 1 ? "Submit" : "Next", .primary)]) {
      [weak self] pressed, choices, text in
      guard let self, pressed == 1 else { return }
      let values = choices + (text.isEmpty ? [] : [text])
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
    }.present(on: window)
  }
  #if !FOX_STORE
    func collectQuestion(
      _ row: ChatMessage, _ request: String, _ questions: [Question],
      at index: Int, answers: [String: QuestionAnswer], warning: String? = nil
    ) {
      guard let window, online, questions.indices.contains(index), draft.answers[row.id] == nil else { return }
      let question = questions[index]
      let existing: [String]
      switch answers[question.id] {
      case .text(let value): existing = [value]
      case .choices(let values): existing = values
      case nil: existing = []
      }
      enum Step { case cancel, dismiss, previous, next }
      let canDismiss = row.mayDismiss && server is RemoteServer
      let steps: [Step] = [.cancel] + (canDismiss ? [.dismiss] : []) + (index > 0 ? [.previous] : []) + [.next]
      let buttons = steps.map { step -> (title: String, kind: GeneralDialog.Kind) in
        switch step {
        case .cancel: ("Cancel", .cancel)
        case .dismiss: ("Dismiss questions", .plain)
        case .previous: ("Previous", .plain)
        case .next: (index == questions.count - 1 ? "Submit" : "Next", .primary)
        }
      }
      let message = [questions.count > 1 ? said("Question %1$@ of %2$@", String(index + 1), String(questions.count)) : nil,
        warning.map { NativeStrings.text($0) }].compactMap { $0 }.joined(separator: "\n")
      questionDialog(question, message: message, existing: existing, buttons: buttons) { [weak self] pressed, selected, text in
        guard let self else { return }
        var next = answers
        let value = Self.questionAnswer(question, choices: selected, input: text)
        if let value { next[question.id] = value }
        let given = next
        func show(_ index: Int, warning: String? = nil) {
          Task { @MainActor in self.collectQuestion(row, request, questions, at: index, answers: given, warning: warning) }
        }
        switch steps[pressed] {
        case .cancel: break
        case .previous: show(index - 1)
        case .dismiss:
          guard let remote = server as? RemoteServer else { return }
          changeChat { try await remote.dismissChatQuestion(self.id, request: request) }
        case .next:
          if value == nil {
            show(index, warning: question.multiple ? "Select the required number of answers." : "Choose one answer.")
          } else if index + 1 < questions.count {
            show(index + 1)
          } else {
            respond(row, "Answered", .respond(id, requestID: request, answers: given))
          }
        }
      }.present(on: window)
    }

    static func questionAnswer(_ question: Question, choices: [String], input: String) -> QuestionAnswer? {
      let other = input.trimmingCharacters(in: .whitespacesAndNewlines)
      let known = Set(question.choices.map(\.value))
      var selected = choices.filter { known.contains($0) }
      if question.allowsText && !other.isEmpty && !selected.contains(other) { selected.append(other) }
      if selected.isEmpty && question.required == false {
        return question.multiple ? .choices([]) : .text("")
      }
      guard selected.count >= (question.minSelections ?? 1), question.multiple || selected.count == 1 else { return nil }
      return question.multiple ? .choices(selected) : .text(selected[0])
    }
  #endif
  func recoverUnsentAnswer(_ key: String) {
    guard let workspace, let answer = draft.answerDrafts[key] else { return }
    let text = answer.recoveryText, files = answer.recoveryFiles
    draft.answerDrafts[key] = nil
    guard !text.isEmpty || !files.isEmpty else { return }
    workspace.composerStash.insert(stashedPrompt(text: text, files: files, fresh: false), at: 0)
    workspace.changed?()
    report?(NativeStrings.text("Your answer is in the stash."))
  }

  func respond(_ row: ChatMessage, _ label: String, _ command: FoxCommand) {
    respond(row, label) { [server] in try await server.send(command) }
  }

  func respond(_ row: ChatMessage, _ label: String, operation: @escaping () async throws -> Void) {
    let key = row.id
    guard mayReply, online, draft.answers[key] == nil,
      pendingComposerRequests.contains(where: isCurrent) || transcript.items.contains(where: isCurrent)
    else { return }
    func isCurrent(_ item: ChatMessage) -> Bool {
      item.id == key && item.requestID == row.requestID && !item.responses.isEmpty
    }
    draft.answers[key] = label
    transcript.answered(key, label)
    refresh()
    Task {
      do {
        try await operation()
        draft.answerDrafts[key] = nil
        report?("")
        workspace?.answerAccepted(in: self)
      } catch {
        draft.answers[key] = nil
        let shown = draft.visible ?? self
        shown.transcript.answered(key, nil)
        if !shown.pendingComposerRequests.contains(where: isCurrent) { shown.recoverUnsentAnswer(key) }
        shown.refresh()
        report?(error.localizedDescription)
      }
    }
  }
}


@MainActor
func confirmApproval(_ choice: ApprovalChoice, in window: NSWindow?, run: @escaping () -> Void) {
  guard let warning = choice.warning else {
    run()
    return
  }
  guard let window else { return }
  GeneralDialog.consent(window.dialogStyle, title: choice.label,
    message: [choice.scope, warning].compactMap { $0 }.map { NativeStrings.text($0) }.joined(separator: "\n"), allow: choice.label) {
    if $0 { run() }
  }.present(on: window)
}

extension String {
  var readsAsTitle: Bool {
    let words = split(whereSeparator: \.isWhitespace)
    guard words.count > 1, let first = words.first, let initial = first.first, initial.isUppercase,
      first.allSatisfy(\.isLetter), first != "R", first != "Rscript" else { return false }
    return !contains(where: { "|&;<>$=`\\".contains($0) }) && !words.contains { $0.hasPrefix("-") }
  }
}

extension String {
  /// A command for a tooltip: its first line, at most 60 characters.
  var commandHint: String {
    let text = trimmingCharacters(in: .whitespacesAndNewlines)
    let line = text.prefix { !$0.isNewline }
    return line == text && text.count <= 60 ? text : line.prefix(59).trimmingCharacters(in: .whitespaces) + "…"
  }
}
