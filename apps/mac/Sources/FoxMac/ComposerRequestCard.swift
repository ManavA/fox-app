import AppKit
import FoxKit

private final class AnswerButtonCell: NSButtonCell {
  override func drawTitle(_ title: NSAttributedString, withFrame frame: NSRect, in controlView: NSView) -> NSRect {
    NSGraphicsContext.withoutFontSmoothing {
      let height = ceil(attributedTitle.size().height)
      let area = controlView.bounds
      attributedTitle.draw(with: NSRect(x: area.minX, y: floor(area.midY - height / 2), width: area.width, height: height),
        options: [.usesLineFragmentOrigin])
    }
    return frame
  }
}

private final class AnswerButton: ActionButton {
  override class var cellClass: AnyClass? {
    get { AnswerButtonCell.self }
    set {}
  }
}

extension ChatMessage {
  var offersDecline: Bool {
    guard case .approval(_, _, let choices, nil) = detail else { return false }
    return choices.contains { $0.decision == .decline }
  }

  var declineLabel: String {
    guard case .approval(_, _, let choices, _) = detail else { return "Declined" }
    return choices.first { $0.decision == .decline }?.label ?? "Declined"
  }
}

final class ComposerRequestCard: Surface, NSTextFieldDelegate {
  let style: Style
  private(set) var message: ChatMessage?
  private(set) var questionIndex = 0
  private(set) var expanded = true
  private var choices = [(ActionButton, NSTextField, NSTextField)]()
  private var selected = [String: Set<String>]()
  private var freeAnswers = [String: String]()
  private let header, body, approvalCommand: NSTextField
  private let approvalBack = OverlayScroll()
  private let approvalText = Surface()
  private let folder: NSTextField
  let reasonLabel: NSTextField
  private let disclosure, dismiss: ActionButton
  let answerField = LiteralTextField()
  let previous, next: ActionButton
  private let approve, decline, cancelApproval, implement: ActionButton
  var onAnswer: ((ChatMessage, [String: QuestionAnswer]) -> Void)?
  var onDismiss: ((ChatMessage) -> Void)?
  var onApproval: ((ChatMessage, ApprovalDecision) -> Void)?
  var onImplement: ((ChatMessage) -> Void)?
  var changed: (() -> Void)?
  private let optionScroll = OverlayScroll()
  private let optionDocument = Surface()
  var enabled = true { didSet { updateButtons() } }
  var reason: String? { didSet { if reason != oldValue { reload() } } }

  var questions: [Question] {
    if case .questions(let list) = message?.detail { return list }
    return []
  }
  var question: Question? { questions.indices.contains(questionIndex) ? questions[questionIndex] : nil }
  var height: CGFloat { height(for: bounds.width > 0 ? bounds.width : 600) }

  func height(for width: CGFloat) -> CGFloat {
    guard message != nil else { return 0 }
    if !expanded { return 36 }
    if let question { return questionTop(width) + CGFloat(min(7, question.choices.count) * 45) + 8 }
    if message?.proposedPlan == true { return 144 }
    return 38 + commandHeight(width) + detailHeight(width) + 48
  }

  private func questionTop(_ width: CGFloat) -> CGFloat {
    46 + min(120, wrapped(body, width - 40))
  }

  private func commandHeight(_ width: CGFloat) -> CGFloat {
    min(Measures.approvalCommandMaximum, wrapped(approvalCommand, width - 44) + 16)
  }

  private func detailHeight(_ width: CGFloat) -> CGFloat {
    (folder.stringValue.isEmpty ? 0 : 22) + (body.stringValue.isEmpty ? 0 : min(60, wrapped(body, width - 44)) + 6)
  }

  private func wrapped(_ field: NSTextField, _ width: CGFloat) -> CGFloat {
    ceil(field.cell?.cellSize(forBounds: NSRect(x: 0, y: 0, width: max(1, width), height: 100_000)).height ?? 0)
  }
  var questionActive: Bool { question != nil }
  var canDecline: Bool {
    message?.offersDecline == true
  }
  var showsAnswerField: Bool { question?.allowsText == true }
  var canDismiss = true { didSet { if canDismiss != oldValue { updateButtons() } } }

  init(_ style: Style) {
    self.style = style
    header = style.label("", -2, style.muted, .medium)
    body = TranscriptLabel(wrappingLabelWithString: "")
    approvalCommand = TranscriptLabel(wrappingLabelWithString: "")
    approvalCommand.isSelectable = true
    folder = style.label("", -3, style.muted)
    folder.font = style.font(-3, mono: true)
    reasonLabel = style.label("", -2, style.muted)
    body.font = style.font(0)
    body.textColor = style.text
    disclosure = style.button("Show or hide details", "chevron.down") {}
    dismiss = style.button("Dismiss question", "xmark") {}
    previous = style.button("Previous question", "chevron.left") {}
    next = AnswerButton(title: "Submit answer", target: nil, action: nil)
    next.isBordered = false
    next.target = next
    next.action = #selector(ActionButton.invoke)
    approve = style.button("Approve") {}
    decline = style.button("Decline") {}
    cancelApproval = style.button("Cancel approval", "ellipsis.circle") {}
    implement = style.button("Plan actions", "ellipsis") {}
    super.init(frame: .zero)
    approvalBack.documentView = approvalText
    approvalBack.drawsBackground = false
    approvalBack.hasVerticalScroller = true
    approvalText.addSubview(approvalCommand)
    addSubview(approvalBack)
    addSubview(folder)
    addSubview(reasonLabel)
    paintChrome(style.panel, radius: style.corner(Measures.composerRadius), edge: style.windowLine)
    disclosure.run = { [weak self] in self?.toggleDisclosure() }
    dismiss.run = { [weak self] in self?.dismissQuestion() }
    previous.run = { [weak self] in self?.stepBack() }
    next.run = { [weak self] in self?.advance() }
    approve.run = { [weak self] in self?.approveRequest(.accept) }
    for button in [approve, decline, cancelApproval] { button.handlesFirstClick = true }
    decline.run = { [weak self] in self?.approveRequest(.decline) }
    cancelApproval.run = { [weak self] in self?.approveRequest(.cancel) }
    implement.run = { [weak self] in self?.showPlanActions() }
    optionScroll.documentView = optionDocument
    optionScroll.drawsBackground = false
    optionScroll.hasVerticalScroller = true
    answerField.delegate = self
    answerField.isBordered = false
    answerField.drawsBackground = false
    answerField.focusRingType = .none
    answerField.font = style.promptFont()
    answerField.textColor = style.text
    answerField.setAccessibilityLabel("Your answer")
    previous.paint(style.raised, style.corner(7), style.line)
    for button in [approve, next] {
      button.paint(style.accent, style.corner(13.5))
      button.contentTintColor = style.onAccent
    }
    decline.paint(style.panel, style.corner(13.5), style.line)
    implement.paint(style.panel, style.corner(7), style.line)
  }

  required init?(coder: NSCoder) { fatalError() }

  func show(_ row: ChatMessage?) {
    guard row != message else { return }
    if row?.id != message?.id {
      questionIndex = 0
      selected.removeAll()
      freeAnswers.removeAll()
      expanded = true
    }
    message = row
    isHidden = row == nil
    reload()
  }

  func toggleDisclosure() {
    expanded.toggle()
    reload()
    changed?()
  }

  func toggleChoice(_ value: String) {
    guard let question, enabled else { return }
    if question.multiple {
      selected[question.id, default: []].formSymmetricDifference([value])
    } else {
      selected[question.id] = [value]
    }
    refreshChoiceMarks()
    updateButtons()
  }

  func stepBack() {
    guard questionIndex > 0 else { return }
    questionIndex -= 1
    reload()
    changed?()
  }

  func controlTextDidChange(_ notification: Notification) {
    if let question { freeAnswers[question.id] = answerField.stringValue }
    updateButtons()
  }

  private func values(_ question: Question) -> [String] {
    let custom = (freeAnswers[question.id] ?? question.initialAnswer ?? "")
      .trimmingCharacters(in: .whitespacesAndNewlines)
    if !custom.isEmpty && !question.multiple { return [custom] }
    let checked = question.choices.filter { selected[question.id]?.contains($0.value) == true }.map(\.value)
    return checked + (custom.isEmpty ? [] : [custom])
  }

  private func mayAdvance(_ question: Question) -> Bool {
    values(question).count >= (question.minSelections ?? (question.required == false ? 0 : 1))
  }

  func advance() {
    guard enabled, let message, let question, mayAdvance(question) else { return }
    if questionIndex + 1 < questions.count {
      questionIndex += 1
      reload()
      changed?()
      return
    }
    guard questions.allSatisfy(mayAdvance) else { return }
    var answers = [String: QuestionAnswer]()
    for question in questions {
      let values = self.values(question)
      answers[question.id] = question.multiple ? .choices(values) : .text(values.first ?? "")
    }
    onAnswer?(message, answers)
  }

  func dismissQuestion() {
    guard enabled, canDismiss, let message, questionActive else { return }
    onDismiss?(message)
  }

  private func showPlanActions() {
    guard let message, enabled else { return }
    let menu = NSMenu()
    menu.appearance = appearance
    menu.chatAction("Implement plan") { [weak self] in self?.onImplement?(message) }
    menu.popUp(positioning: nil, at: .zero, in: implement)
  }

  func approveRequest(_ decision: ApprovalDecision) {
    guard enabled, let message, case .approval(_, _, let choices, nil) = message.detail,
      choices.contains(where: { $0.decision == decision }) else { return }
    onApproval?(message, decision)
  }

  private func reload() {
    for (button, detail, shortcut) in choices {
      button.removeFromSuperview()
      detail.removeFromSuperview()
      shortcut.removeFromSuperview()
    }
    choices.removeAll()
    approvalCommand.stringValue = ""
    folder.stringValue = ""
    body.textColor = style.text
    if case .approval(_, _, _, nil) = message?.detail, let path = message?.directory, !path.isEmpty {
      folder.stringValue = "…/" + (path as NSString).lastPathComponent
      folder.toolTip = path
    }
    guard let message else { updateButtons(); return }
    if let question {
      header.stringValue = questions.count > 1 ? "Question \(questionIndex + 1) of \(questions.count)" : question.header ?? "Question"
      body.font = style.font(-1)
      body.stringValue = question.text
      answerField.placeholderAttributedString = NSAttributedString(
        string: question.choices.isEmpty ? "Type your answer" : "Type another answer, or choose an option",
        attributes: [.font: style.hintFont(),
          .foregroundColor: style.muted.readable(on: [style.composerSurface], minimum: 4.55)])
      answerField.stringValue = freeAnswers[question.id] ?? question.initialAnswer ?? ""
      if expanded {
        choices = question.choices.enumerated().map { index, choice in
          let button = SidebarAction(choice.label, "circle", style) { [weak self] in self?.toggleChoice(choice.value) }
          button.setAccessibilityRole(question.multiple ? .checkBox : .radioButton)
          button.keyEquivalent = index < 9 ? String(index + 1) : ""
          button.keyEquivalentModifierMask = [.option]
          button.toolTip = choice.description
          let detail = style.label(choice.description ?? "", -3, style.muted)
          let shortcut = style.label(index < 9 ? "⌥\(index + 1)" : "", -3, style.muted)
          shortcut.alignment = .center
          shortcut.paint(style.raised, style.corner(4))
          return (button, detail, shortcut)
        }
        refreshChoiceMarks()
      }
    } else if case .approval(let prompt, let command, _, nil) = message.detail {
      header.stringValue = command == nil ? "Approval" : "Command approval"
      approvalCommand.attributedStringValue = command == nil
        ? NSAttributedString(string: prompt, attributes: [.font: style.font(-1), .foregroundColor: style.text])
        : shellText(ChatMessage.shellCommand(command ?? prompt))
      body.stringValue = message.reason ?? ""
      body.font = style.font(-2)
      body.textColor = style.muted
    } else {
      header.stringValue = "Plan"
      body.font = style.font()
      body.stringValue = message.text.replacingOccurrences(of: "## Proposed plan\n\n", with: "")
    }
    var approves = false
    if case .approval(_, _, _, nil) = message.detail { approves = true }
    reasonLabel.stringValue = approves ? reason ?? "" : ""
    if !approves, let reason { header.stringValue += " · " + reason }
    updateButtons()
    needsLayout = true
  }

  private func shellText(_ command: String) -> NSAttributedString {
    let text = NSMutableAttributedString(attributedString: style.highlight(command, language: "shell", inlineShell: true))
    let all = NSRange(location: 0, length: text.length)
    text.enumerateAttribute(.foregroundColor, in: all) { color, range, _ in
      if let color = color as? NSColor {
        text.addAttribute(.foregroundColor, value: color.readable(on: [style.approvalCodeSurface]), range: range)
      }
    }
    return text
  }

  private func refreshChoiceMarks() {
    guard let question else { return }
    for ((button, _, _), choice) in zip(choices, question.choices) {
      let checked = selected[question.id]?.contains(choice.value) == true
      let symbol = question.multiple ? (checked ? "checkmark.square" : "square") : (checked ? "largecircle.fill.circle" : "circle")
      (button as? SidebarAction)?.icon.image = NSImage(systemSymbolName: symbol, accessibilityDescription: nil)
      button.setAccessibilitySelected(checked)
    }
  }

  private func updateButtons() {
    let approval: [ApprovalChoice]
    if case .approval(_, _, let options, nil) = message?.detail { approval = options }
    else { approval = [] }
    for (decision, button) in [(ApprovalDecision.accept, approve), (.decline, decline), (.cancel, cancelApproval)] {
      button.isHidden = !expanded || !approval.contains { $0.decision == decision }
      button.isEnabled = enabled
      button.alphaValue = enabled ? 1 : 0.5
    }
    dismiss.isHidden = !questionActive || !canDismiss
    dismiss.isEnabled = enabled
    body.isHidden = !expanded || body.stringValue.isEmpty
    approvalCommand.isHidden = !expanded || approvalCommand.stringValue.isEmpty
    reasonLabel.isHidden = !expanded || reasonLabel.stringValue.isEmpty
    folder.isHidden = !expanded || folder.stringValue.isEmpty
    disclosure.isHidden = message?.proposedPlan == true
    answerField.isHidden = !showsAnswerField
    answerField.isEnabled = enabled
    previous.isHidden = !questionActive || questionIndex == 0
    previous.isEnabled = enabled
    next.isHidden = !questionActive
    let last = questionIndex + 1 >= questions.count
    next.title = last ? "Submit answer" : "Next"
    next.isEnabled = enabled && (question.map(mayAdvance) ?? false)
    let fill = next.isEnabled ? style.accent : style.composerSurface.mixed(toward: style.text, amount: 0.12)
    next.paint(fill, style.corner(13.5))
    let color = next.isEnabled ? style.onAccent : style.muted.readable(on: [fill], minimum: 4.55)
    let centered = NSMutableParagraphStyle()
    centered.alignment = .center
    next.contentTintColor = color
    next.attributedTitle = NSAttributedString(string: next.title,
      attributes: [.font: style.font(-2), .foregroundColor: color, .paragraphStyle: centered])
    implement.isHidden = !expanded || message?.proposedPlan != true
    implement.isEnabled = enabled
    disclosure.image = NSImage(systemSymbolName: expanded ? "chevron.down" : "chevron.right", accessibilityDescription: nil)
  }

  override func layout() {
    super.layout()
    let w = bounds.width
    put(header, 20, 10, w - 96, 19)
    put(disclosure, w - (dismiss.isHidden ? 36 : 62), 6, 25, 25)
    put(dismiss, w - 36, 6, 25, 25)
    let approval = !approvalCommand.isHidden
    approvalBack.isHidden = !approval
    if approval {
      let height = commandHeight(w)
      approvalBack.paint(style.approvalCodeSurface, style.corner(Measures.controlRadius))
      put(approvalBack, 12, 36, w - 24, height)
      approvalText.frame.size = NSSize(width: w - 24, height: max(height, wrapped(approvalCommand, w - 44) + 16))
      approvalText.put(approvalCommand, 8, 8, w - 40, approvalText.frame.height - 16)
      put(folder, 20, 44 + height, w - 44, 16)
      let top = 44 + height + (folder.isHidden ? 0 : 22)
      put(body, 20, top, w - 40, min(60, wrapped(body, w - 44)))
    } else {
      put(body, 20, 36, w - 40, questionActive ? questionTop(w) - 46 : 96)
    }
    let optionHeight = max(0, min(CGFloat(choices.count * 45), bounds.height - questionTop(w) - 8))
    optionScroll.isHidden = optionHeight == 0
    put(optionScroll, 0, questionTop(w), w, optionHeight)
    optionDocument.frame.size = NSSize(width: w, height: CGFloat(choices.count * 45))
    for (index, row) in choices.enumerated() {
      let y = CGFloat(index * 45)
      optionDocument.put(row.0, 12, y, w - 76, 24)
      optionDocument.put(row.1, 12 + SidebarAction.labelX, y + 24, w - 72 - SidebarAction.labelX, 16)
      optionDocument.put(row.2, w - 54, y + 4, 32, 17)
    }
    var right = w - 16
    for button in [cancelApproval, approve, decline] where !button.isHidden {
      let width: CGFloat = button === cancelApproval ? 28 : 82
      put(button, right - width, bounds.height - 35, width, 27)
      right -= width + 8
    }
    put(reasonLabel, 20, bounds.height - 30, max(0, right - 28), 17)
    put(implement, w - 37, 9, 25, 25)
  }
}

extension Conversation {
  func implementComposerPlan(_ row: ChatMessage) {
    guard let window, let remote = server as? RemoteServer,
      online, !working, !draft.sending, row.proposedPlan == true, !row.streaming,
      let plan = row.planID else { return }
    let heading = "## Proposed plan\n\n"
    let markdown = row.text.hasPrefix(heading) ? String(row.text.dropFirst(heading.count)) : row.text
    let alert = NSAlert()
    alert.messageText = "Implement this plan?"
    alert.informativeText = "Fox will start a new turn in normal mode."
    alert.addButton(withTitle: "Implement")
    alert.addButton(withTitle: "Cancel")
    alert.beginSheetModal(for: window) { [weak self] result in
      guard let self, result == .alertFirstButtonReturn, online, !working, !draft.sending else { return }
      draft.sending = true
      refresh()
      Task {
        defer { draft.sending = false; draft.visible?.refresh() }
        do {
          try await remote.configureChat(id, interaction: "default")
          try await remote.send(.implementPlan(id, planID: plan, markdown: markdown))
          if composerPlan?.planID == plan { composerPlan = nil }
        } catch { report?(error.localizedDescription) }
      }
    }
  }

  func invokeComposerApproval(_ index: Int) -> Bool {
    guard composerRequest.enabled, case .approval(_, _, let options, nil) = composerRequest.message?.detail,
      options.indices.contains(index) else { return false }
    composerRequest.approveRequest(options[index].decision)
    return true
  }

  func declineWithDraft() {
    guard composerRequest.enabled, let shown = composerRequest.message, let request = shown.requestID else { return }
    let text = draft.text
    let feedback = text.trimmingCharacters(in: .whitespacesAndNewlines)
    if shown.supportsFeedback {
      respond(shown, shown.declineLabel) { [weak self, server, id] in
        try await server.send(.approve(id, requestID: request, decision: .decline, feedback: feedback))
        if let self, draft.text == text { replaceComposerPrompt("") }
      }
      return
    }
    let rows = pendingComposerRequests.filter { draft.answers[$0.id] == nil && $0.offersDecline }
    for row in rows {
      draft.answers[row.id] = row.declineLabel
      transcript.answered(row.id, row.declineLabel)
    }
    refresh()
    Task {
      do {
        for row in rows {
          guard let request = row.requestID else { continue }
          try await server.send(.approve(id, requestID: request, decision: .decline))
        }
        guard draft.text == text else { return }
        submit(delivery: working ? FollowUpBehavior.steer.delivery(runID: activeRunID) : nil)
      } catch {
        for row in rows {
          draft.answers[row.id] = nil
          transcript.answered(row.id, nil)
        }
        refresh()
        report?(error.localizedDescription)
      }
    }
  }

  func makeComposerRequestCard() -> ComposerRequestCard {
    let card = ComposerRequestCard(s)
    card.changed = { [weak self] in self?.needsLayout = true }
    card.onAnswer = { [weak self] row, answers in
      guard let self, let request = row.requestID else { return }
      respond(row, "Answered", .respond(id, requestID: request, answers: answers))
    }
    card.onDismiss = { [weak self] row in
      guard let self, let request = row.requestID else { return }
      respond(row, "Dismissed", .dismissQuestion(id, requestID: request))
    }
    card.onApproval = { [weak self] row, decision in
      guard let self, let request = row.requestID, case .approval(_, _, let choices, nil) = row.detail,
        let choice = choices.first(where: { $0.decision == decision }) else { return }
      confirmApproval(choice, in: window) { [weak self] in
        guard let self else { return }
        respond(row, choice.label, .approve(id, requestID: request, decision: decision))
      }
    }
    card.onImplement = { [weak self] row in self?.implementComposerPlan(row) }
    return card
  }
}
