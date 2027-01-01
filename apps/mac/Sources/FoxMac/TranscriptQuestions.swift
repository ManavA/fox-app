import AppKit
import FoxKit

@MainActor
final class TranscriptQuestionDraft {
  var index = 0
  var expanded = true
  var selections: [String: Set<String>] = [:]
  var text: [String: String] = [:]
  var files: [String: [Attachment]] = [:]

  func answer(_ question: Question) -> QuestionAnswer? {
    let choices = question.choices.map(\.value).filter {
      selections[question.id, default: []].contains($0)
    }
    let input = (text[question.id] ?? question.initialAnswer ?? "")
      .trimmingCharacters(in: .whitespacesAndNewlines)
    var values = choices
    if question.allowsText, !input.isEmpty, !values.contains(input) { values.append(input) }
    if values.isEmpty, question.required == false || files[question.id]?.isEmpty == false {
      return question.multiple ? .choices([]) : .text("")
    }
    guard values.count >= (question.minSelections ?? 1), question.multiple || values.count == 1
    else {
      return nil
    }
    return question.multiple ? .choices(values) : values.first.map(QuestionAnswer.text)
  }
}

@MainActor
final class TranscriptQuestionCard: Surface, NSTextFieldDelegate {
  let primary: ActionButton
  private let state: TranscriptQuestionDraft
  private let question: Question
  private let field = LiteralTextField()
  private var choiceButtons = [NSButton]()
  private let answerHint: NSTextField

  init(
    _ questions: [Question], state: TranscriptQuestionDraft, style: Style, width: CGFloat,
    submit: @escaping ([String: QuestionAnswer]) -> Void, dismiss: (() -> Void)?,
    attach: ((String) -> Void)?, refresh: @escaping () -> Void
  ) {
    let index = min(state.index, questions.count - 1)
    let last = index == questions.count - 1
    question = questions[index]
    self.state = state
    primary = style.button(last ? "Submit answer" : "Next question", last ? nil : "arrow.right") {}
    if !last { primary.imagePosition = .imageTrailing }
    primary.paint(style.accent, style.corner(8))
    primary.contentTintColor = style.onAccent
    answerHint = style.label("", -2, style.muted)
    super.init(frame: .zero)
    paintChrome(style.panel, radius: style.corner(Measures.cardRadius), edge: style.windowLine)
    let title = style.button(
      state.expanded ? "Hide question and options" : "Show question and options",
      state.expanded ? "chevron.down" : "chevron.right"
    ) {
      state.expanded.toggle()
      refresh()
    }
    title.title = questions.count > 1 ? "Question \(index + 1) of \(questions.count)" : "Question"
    title.imagePosition = .imageTrailing
    title.alignment = .left
    put(title, 14, 8, width - 28, 28)
    var y: CGFloat = 41
    if state.expanded {
      let prompt = MaskingLabel(wrappingLabelWithString: question.text)
      prompt.font = style.font()
      prompt.textColor = style.text
      prompt.isSelectable = true
      let measure = max(1, width - 28)
      let height = ceil(
        prompt.cell!.cellSize(
          forBounds: NSRect(
            x: 0, y: 0, width: measure,
            height: 1_000_000)
        ).height)
      put(prompt, 14, y, measure, height + 2)
      y += height + 10
      for (choiceIndex, choice) in question.choices.enumerated() {
        let button: NSButton
        if question.multiple {
          button = NSButton(
            checkboxWithTitle: choice.label, target: self, action: #selector(pick(_:)))
        } else {
          button = NSButton(
            radioButtonWithTitle: choice.label, target: self, action: #selector(pick(_:)))
        }
        button.font = style.font(-1)
        button.contentTintColor = style.text
        button.setAccessibilityLabel(choice.label)
        button.toolTip = choice.description
        button.state =
          state.selections[question.id, default: []].contains(choice.value) ? .on : .off
        button.tag = choiceIndex
        choiceButtons.append(button)
        put(button, 14, y, measure, 24)
        y += 25
        if let description = choice.description, !description.isEmpty {
          let detail = MaskingLabel(wrappingLabelWithString: description)
          detail.font = style.font(-2)
          detail.textColor = style.muted
          let available = max(1, measure - 22)
          let height = ceil(
            detail.cell!.cellSize(
              forBounds: NSRect(
                x: 0, y: 0, width: available,
                height: 1_000_000)
            ).height)
          put(detail, 36, y, available, height)
          y += height + 4
        }
      }
      if question.allowsText {
        field.placeholderString = "Your answer"
        field.setAccessibilityLabel("Your answer")
        field.stringValue = state.text[question.id] ?? question.initialAnswer ?? ""
        field.delegate = self
        put(field, 14, y + 4, measure, 28)
        y += 39
      }
      if let attach {
        let id = question.id
        let paperclip = style.button("Attach files to answer", "paperclip") { attach(id) }
        put(paperclip, 12, y, 26, 25)
        let files = state.files[id, default: []]
        let names = style.label(files.map(\.name).joined(separator: ", "), -2, style.muted)
        put(names, 42, y + 4, measure - 60, 18)
        if !files.isEmpty {
          let clear = style.button("Remove answer attachments", "xmark") {
            state.files[id] = nil
            refresh()
          }
          put(clear, width - 39, y, 25, 25)
        }
        y += 28
      }
      put(answerHint, 14, y + 2, measure, 17)
      y += 24
      if let dismiss {
        let dismissButton = style.button("Dismiss question without answering", "xmark", dismiss)
        put(dismissButton, 12, y, 27, 28)
      }
      if index > 0 {
        let previous = style.button("Previous question", "arrow.left") {
          state.index = index - 1
          refresh()
        }
        put(previous, width - 150, y, 28, 28)
      }
      put(primary, width - 118, y, 104, 28)
      primary.run = {
        let answers = questions.compactMap { q in state.answer(q).map { (q.id, $0) } }
        if last {
          guard answers.count == questions.count else { return }
          submit(Dictionary(uniqueKeysWithValues: answers))
        } else {
          state.index = index + 1
          refresh()
        }
      }
      y += 40
    }
    frame.size = NSSize(width: width, height: y)
    updateValidation()
  }

  required init?(coder: NSCoder) { fatalError() }

  @objc private func pick(_ button: NSButton) {
    let choice = question.choices[button.tag]
    if question.multiple {
      if button.state == .on {
        state.selections[question.id, default: []].insert(choice.value)
      } else {
        state.selections[question.id, default: []].remove(choice.value)
      }
    } else {
      state.selections[question.id] = [choice.value]
      state.text[question.id] = ""
      field.stringValue = ""
      for candidate in choiceButtons { candidate.state = candidate === button ? .on : .off }
    }
    updateValidation()
  }

  func controlTextDidChange(_ notification: Notification) {
    state.text[question.id] = field.stringValue
    if !question.multiple && !field.stringValue.isEmpty {
      state.selections[question.id] = []
      for candidate in choiceButtons { candidate.state = .off }
    }
    updateValidation()
  }

  private func updateValidation() {
    primary.isEnabled = state.answer(question) != nil
    primary.alphaValue = primary.isEnabled ? 1 : 0.56
    answerHint.stringValue =
      primary.isEnabled
      ? ""
      : question.multiple
        ? "Select at least \(question.minSelections ?? 1)." : "Choose or enter an answer."
  }
}

extension Transcript {
  func attachToQuestion(_ id: String, draft: TranscriptQuestionDraft, row: ChatMessage) {
    guard let window, let conversation else { return }
    let panel = NSOpenPanel()
    panel.appearance = window.effectiveAppearance
    panel.canChooseDirectories = false
    panel.allowsMultipleSelection = true
    panel.beginSheetModal(for: window) { [weak self, weak conversation] result in
      guard result == .OK else { return }
      let urls = panel.urls
      Task { @MainActor [weak self, weak conversation] in
        do {
          let prior = draft.files.values.flatMap { $0 }
          guard prior.count + urls.count <= 100 else {
            throw FoxClientError.rejected("Choose up to 100 files.")
          }
          let remaining = 83_886_080 - prior.reduce(0) { $0 + $1.data.count }
          let files = try await Task.detached { try Attachment.read(urls, remaining: remaining) }
            .value
          guard let self, answers[row.id] == nil,
            items.contains(where: {
              $0.id == row.id && $0.requestID == row.requestID && !$0.responses.isEmpty
            })
          else { return }
          draft.files[id, default: []].append(contentsOf: files)
          invalidate(row.id)
        } catch { conversation?.report?(error.localizedDescription) }
      }
    }
  }

  func submitQuestion(
    _ row: ChatMessage, answers: [String: QuestionAnswer], files: [String: [Attachment]]
  ) {
    guard let chat = conversation, let request = row.requestID else { return }
    if files.isEmpty {
      chat.respond(row, "Answered", .respond(chat.id, requestID: request, answers: answers))
      return
    }
    guard let remote = chat.server as? RemoteServer else { return }
    chat.respond(row, "Answered") {
      var attachments = [String: [FoxKit.Attachment]]()
      for (question, files) in files {
        for file in files {
          attachments[question, default: []].append(
            try await remote.upload(
              name: file.name, mime: file.mime, data: file.data))
        }
      }
      try await remote.answerTranscriptQuestion(
        chat: chat.id, request: request,
        answers: answers, attachments: attachments)
    }
  }

  func dismissQuestion(_ row: ChatMessage) {
    guard let chat = conversation, let remote = chat.server as? RemoteServer,
      let request = row.requestID
    else { return }
    chat.respond(row, "Dismissed") {
      try await remote.dismissChatQuestion(chat.id, request: request)
    }
  }
}
