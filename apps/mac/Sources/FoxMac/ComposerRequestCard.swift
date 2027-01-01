import AppKit
import FoxKit
import FoxTerm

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

final class AnswerRow: ActionButton {
  static let textX = SidebarAction.labelX
  private let icon = NSImageView()
  private let words, detail, sample, badge: NSTextField
  private(set) var sign: NSTextField?
  private let style: Style

  init(_ choice: Question.Choice, badge key: String, _ style: Style, action: @escaping () -> Void) {
    self.style = style
    words = MaskingLabel(wrappingLabelWithString: choice.label)
    detail = MaskingLabel(wrappingLabelWithString: choice.description ?? "")
    badge = style.label(key, -3, style.muted)
    sample = NSTextField(wrappingLabelWithString: "")
    super.init(frame: .zero)
    title = ""
    isBordered = false
    target = self
    self.action = #selector(ActionButton.invoke)
    run = action
    for (field, size, ink) in [(words, CGFloat(-1), style.text), (detail, -3, style.muted)] {
      field.font = style.font(size)
      field.textColor = ink
      field.isSelectable = false
      field.maximumNumberOfLines = 2
      field.cell?.truncatesLastVisibleLine = true
      addSubview(field)
    }
    words.attributedStringValue = style.cardText(choice.label, step: -1, ink: style.text)
    if let text = choice.description { detail.attributedStringValue = style.cardText(text, step: -3, ink: style.muted) }
    if let text = choice.preview, !text.isEmpty {
      sample.attributedStringValue = style.cardText(text, step: -2, ink: style.text)
      sample.isSelectable = false
      addSubview(sample)
    }
    icon.contentTintColor = style.muted
    addSubview(icon)
    if style.terminal {
      let sign = style.label("", -1, style.muted)
      sign.lineBreakMode = .byClipping
      sign.setAccessibilityElement(false)
      addSubview(sign)
      self.sign = sign
      icon.isHidden = true
    }
    badge.alignment = .center
    badge.paint(style.raised, style.corner(4))
    badge.isHidden = key.isEmpty
    addSubview(badge)
    toolTip = [choice.label, choice.description].compactMap { $0 }.joined(separator: "\n")
    setAccessibilityLabel(words.spokenWords)
    setAccessibilityHelp([detail, sample].map(\.spokenWords).filter { !$0.isEmpty }.joined(separator: "\n"))
    setInteraction(hover: style.hover, pressed: style.pressed)
  }

  required init?(coder: NSCoder) { fatalError() }

  func mark(multiple: Bool, chosen: Bool) {
    let symbol = multiple ? (chosen ? "checkmark.square" : "square") : (chosen ? "largecircle.fill.circle" : "circle")
    sign?.stringValue = multiple ? (chosen ? "[x]" : "[ ]") : (chosen ? "(x)" : "( )")
    sign?.textColor = chosen ? style.accent : style.muted
    icon.image = style.symbol(symbol, size: Measures.standardSymbol)
    icon.contentTintColor = chosen ? style.accent : style.muted
    setAccessibilitySelected(chosen)
  }

  private func lines(_ field: NSTextField, _ width: CGFloat) -> CGFloat {
    guard !field.stringValue.isEmpty, let font = field.font else { return 0 }
    let line = ceil(font.ascender - font.descender + font.leading)
    return min(full(field, width), line * 2 + 2)
  }

  private func full(_ field: NSTextField, _ width: CGFloat) -> CGFloat {
    field.stringValue.isEmpty ? 0
      : ceil(field.cell?.cellSize(forBounds: NSRect(x: 0, y: 0, width: width, height: 100_000)).height ?? 0)
  }

  private func room(_ width: CGFloat) -> CGFloat { max(40, width - Self.textX - (badge.isHidden ? 12 : 48)) }

  func height(for width: CGFloat) -> CGFloat {
    let text = lines(words, room(width)) + lines(detail, room(width))
    let extra = full(sample, room(width))
    return max(detail.stringValue.isEmpty ? 34 : 45, text + 13) + (extra == 0 ? 0 : extra + 6)
  }

  override func layout() {
    super.layout()
    let width = room(bounds.width)
    let first = lines(words, width), second = lines(detail, width), third = full(sample, width)
    let y = floor((bounds.height - first - second - (third == 0 ? 0 : third + 6)) / 2)
    put(words, Self.textX, y, width, first)
    put(detail, Self.textX, y + first, width, second)
    if third > 0 { put(sample, Self.textX, y + first + second + 6, width, third) }
    let line = min(first, 18)
    put(icon, SidebarAction.iconX, y + floor((line - Measures.standardSymbol) / 2), Measures.standardSymbol, Measures.standardSymbol)
    if let sign {
      let width = ceil(sign.attributedStringValue.size().width) + 5
      put(sign, max(0, Self.textX - width - 5), y, width, line)
    }
    put(badge, bounds.width - 40, y + floor((line - 17) / 2), 32, 17)
  }

  override func hitTest(_ point: NSPoint) -> NSView? { super.hitTest(point) == nil ? nil : self }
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
  static let pause = Duration.milliseconds(200)
  static let optionMaximum: CGFloat = 300
  static let footer: CGFloat = 44
  let style: Style
  /// A card outside the message box carries its own buttons and names the chat that asks.
  let standalone: Bool
  var agentName: () -> String = { "Agent" }
  var source: String? { didSet { if source != oldValue { reload() } } }
  var position: (index: Int, count: Int)? { didSet { updatePosition() } }
  var takesNumbers = true
  var onOpen: (() -> Void)?
  var onNext: (() -> Void)?
  var planShown: (ChatMessage) -> Bool = { _ in false }
  var mayImplement: () -> Bool = { true }
  var onShowPlan: ((ChatMessage) -> Void)?
  private(set) var message: ChatMessage?
  var questionIndex: Int { state.index }
  private(set) var expanded = true
  private var shownAgent = ""
  private var planRow = false
  private var choices = [AnswerRow]()
  private var state = AnswerDraft()
  /// Where the chat keeps an answer that is not sent yet.
  var draft: (ChatMessage) -> AnswerDraft = { _ in AnswerDraft() }
  private var advancing: Task<Void, Never>?
  private let header, body, approvalCommand, warning: NSTextField
  private let approvalBack = OverlayScroll()
  private let approvalText = Surface()
  /// The terminal style marks who waits with a line at the left.
  private let line = Surface()
  private let folder: NSTextField
  let reasonLabel: NSTextField
  private let disclosure, dismiss, place, planTitle: ActionButton
  let answerField = LiteralTextField()
  let previous, next: ActionButton
  let decline, more, implement, open: ActionButton
  private let approveFilled, approveCareful: ActionButton
  /// With a warning, Approve looks like Decline.
  var approve: ActionButton { warning.stringValue.isEmpty ? approveFilled : approveCareful }
  var onAnswer: ((ChatMessage, [String: QuestionAnswer]) -> Void)?
  var onDismiss: ((ChatMessage) -> Void)?
  var onApproval: ((ChatMessage, ApprovalDecision) -> Void)?
  var onImplement: ((ChatMessage) -> Void)?
  var changed: (() -> Void)?
  private let optionScroll = OverlayScroll()
  private let optionDocument = Surface()
  var enabled = true {
    didSet {
      if !enabled { stopAdvancing() }
      updateButtons()
    }
  }
  var reason: String? { didSet { if reason != oldValue { reload() } } }

  var questions: [Question] {
    if case .questions(let list) = message?.detail { return list }
    return []
  }
  var question: Question? { questions.indices.contains(questionIndex) ? questions[questionIndex] : nil }
  var height: CGFloat { height(for: bounds.width > 0 ? bounds.width : 600) }

  func height(for width: CGFloat) -> CGFloat {
    guard let message else { return 0 }
    if !expanded { return 36 }
    if question != nil {
      return 36 + min(130, questionBodyHeight(width)) + min(Self.optionMaximum, optionHeight(width))
        + 8 + (hasFooter ? Self.footer : 0)
    }
    if message.proposedPlan == true {
      return planRow ? 40 : 36 + min(120, wrapped(body, width - 40)) + 12 + 36
    }
    return 38 + commandHeight(width) + detailHeight(width) + warningHeight(width) + 48
  }

  private func optionHeight(_ width: CGFloat) -> CGFloat {
    choices.reduce(0) { $0 + $1.height(for: width - 24) }
  }

  private var hasFooter: Bool {
    standalone && question != nil && (!open.isHidden || !next.isHidden || !previous.isHidden)
  }

  private func questionBodyHeight(_ width: CGFloat) -> CGFloat {
    wrapped(body, width - 40) + 10
  }

  private func commandHeight(_ width: CGFloat) -> CGFloat {
    min(standalone ? 56 : Measures.approvalCommandMaximum, wrapped(approvalCommand, width - 44) + 16)
  }

  private func detailHeight(_ width: CGFloat) -> CGFloat {
    (folder.stringValue.isEmpty ? 0 : 22) + (body.stringValue.isEmpty ? 0 : min(60, wrapped(body, width - 44)) + 6)
  }

  private func warningHeight(_ width: CGFloat) -> CGFloat {
    warning.stringValue.isEmpty ? 0 : min(60, wrapped(warning, width - 44)) + 6
  }

  private func wrapped(_ field: NSTextField, _ width: CGFloat) -> CGFloat {
    ceil(field.cell?.cellSize(forBounds: NSRect(x: 0, y: 0, width: max(1, width), height: 100_000)).height ?? 0)
  }
  var questionActive: Bool { question != nil }
  var canDecline: Bool {
    message?.offersDecline == true
  }
  var showsAnswerField: Bool { !standalone && question?.allowsText == true }
  var canDismiss: Bool { message?.mayDismiss == true }
  /// The agent is gone, so no answer can reach it.
  private var tooLate: Bool { questionActive && message?.responseCapability == "not_resumable" }
  private var mayAnswer: Bool { enabled && !tooLate }
  var takesFiles: Bool { !standalone && mayAnswer && question?.allowsText == true }
  /// The files for the question on screen.
  var answerFiles: Draft? { takesFiles ? question.map { state.files($0.id) } : nil }
  func filesChanged() { updateButtons() }

  init(_ style: Style, standalone: Bool = false) {
    self.style = style
    self.standalone = standalone
    header = style.label("", -2, style.muted, .medium)
    body = TranscriptLabel(wrappingLabelWithString: "")
    warning = TranscriptLabel(wrappingLabelWithString: "")
    approvalCommand = TranscriptLabel(wrappingLabelWithString: "")
    approvalCommand.isSelectable = true
    folder = style.label("", -3, style.muted)
    folder.font = style.font(-3, mono: true)
    reasonLabel = style.label("", -2, style.muted)
    body.font = style.font(0)
    body.textColor = style.text
    warning.font = style.font(-2)
    warning.textColor = style.amber.readable(on: [style.panel], minimum: 4.55)
    disclosure = style.button(NativeStrings.text("Show or hide details"), "chevron.down") {}
    dismiss = style.button(NativeStrings.text("Dismiss question"), "xmark") {}
    place = style.button("") {}
    planTitle = style.button(NativeStrings.text("Show the full plan")) {}
    previous = style.button(NativeStrings.text("Previous question"), "chevron.left") {}
    next = AnswerButton(title: NativeStrings.text("Submit answer"), target: nil, action: nil)
    next.isBordered = false
    next.target = next
    next.action = #selector(ActionButton.invoke)
    func word(_ title: String, _ kind: SoftButton.Kind) -> SoftButton {
      let button = SoftButton(NativeStrings.text(title), kind, style: style, height: 28) {}
      button.keyEquivalent = ""
      return button
    }
    approveFilled = word("Approve", .primary)
    approveCareful = word("Approve", .second)
    decline = word("Decline", .second)
    implement = word("Implement", .primary)
    open = word("Open chat", .plain)
    more = style.button(NativeStrings.text("More choices"), "ellipsis") {}
    super.init(frame: .zero)
    approvalBack.documentView = approvalText
    approvalBack.drawsBackground = false
    approvalBack.hasVerticalScroller = true
    approvalText.addSubview(approvalCommand)
    line.paint(style.amber)
    line.isHidden = !style.terminal
    addSubview(line)
    addSubview(approvalBack)
    addSubview(folder)
    addSubview(reasonLabel)
    paintChrome(style.panel, radius: style.corner(Measures.composerRadius), edge: style.windowLine)
    disclosure.run = { [weak self] in self?.toggleDisclosure() }
    dismiss.run = { [weak self] in self?.dismissQuestion() }
    place.run = { [weak self] in self?.onNext?() }
    place.contentTintColor = style.muted
    planTitle.alignment = .left
    planTitle.font = style.font(-1, .medium)
    planTitle.lineBreakMode = .byTruncatingTail
    planTitle.run = { [weak self] in if let self, let message { onShowPlan?(message) } }
    previous.run = { [weak self] in self?.stepBack() }
    next.run = { [weak self] in self?.advance() }
    for button in [approveFilled, approveCareful] {
      button.run = { [weak self] in if !Self.secondClick { self?.approveRequest(.accept) } }
    }
    decline.run = { [weak self] in if !Self.secondClick { self?.approveRequest(.decline) } }
    more.run = { [weak self] in self?.showMore() }
    open.run = { [weak self] in self?.onOpen?() }
    implement.run = { [weak self] in self?.implementPlan() }
    for button in [approveFilled, approveCareful, decline, more, implement, open] { button.handlesFirstClick = true }
    for button in [approveFilled, implement] { button.paint(style.accent, style.corner(14)) }
    more.setInteraction(hover: style.hover, pressed: style.pressed)
    optionScroll.documentView = optionDocument
    optionScroll.drawsBackground = false
    optionScroll.hasVerticalScroller = true
    optionScroll.autohidesScrollers = false
    answerField.delegate = self
    answerField.isBordered = false
    answerField.drawsBackground = false
    answerField.focusRingType = .none
    answerField.font = style.promptFont()
    answerField.textColor = style.text
    answerField.setAccessibilityLabel(NativeStrings.text("Your answer"))
    previous.paint(style.raised, style.corner(7), style.line)
    next.paint(style.accent, style.corner(13.5))
    next.contentTintColor = style.onAccent
    isHidden = true
  }

  required init?(coder: NSCoder) { fatalError() }
  deinit { advancing?.cancel() }

  /// The next request can appear under the pointer. A double click must not answer it.
  private static var secondClick: Bool {
    guard let event = NSApp.currentEvent, event.type == .leftMouseUp || event.type == .leftMouseDown else { return false }
    return event.clickCount > 1
  }

  func show(_ row: ChatMessage?) {
    let short = row.map { $0.proposedPlan == true && planShown($0) } ?? false
    let agent = agentName()
    guard row != message || short != planRow || agent != shownAgent else { return }
    if row != message { stopAdvancing() }
    if row?.id != message?.id {
      state = row.map(draft) ?? AnswerDraft()
      expanded = true
    }
    message = row
    planRow = short
    shownAgent = agent
    isHidden = row == nil
    reload()
  }

  func toggleDisclosure() {
    expanded.toggle()
    reload()
    changed?()
  }

  func toggleChoice(_ value: String) {
    guard let question, mayAnswer else { return }
    stopAdvancing()
    if question.multiple {
      state.selected[question.id, default: []].formSymmetricDifference([value])
    } else {
      state.selected[question.id] = [value]
      state.written[question.id] = ""
      answerField.stringValue = ""
      advancing = Task { [weak self] in
        do { try await Task.sleep(for: Self.pause) } catch { return }
        guard let self else { return }
        advancing = nil
        advance()
        updateButtons()
      }
    }
    refreshChoiceMarks()
    updateButtons()
    changed?()
  }

  private func stopAdvancing() {
    advancing?.cancel()
    advancing = nil
  }

  func stepBack() {
    guard questionIndex > 0 else { return }
    stopAdvancing()
    state.index -= 1
    reload()
    changed?()
  }

  func controlTextDidChange(_ notification: Notification) {
    stopAdvancing()
    if let question { state.written[question.id] = answerField.stringValue }
    updateButtons()
    changed?()
  }

  private func typed(_ question: Question) -> String {
    (state.written[question.id] ?? question.initialAnswer ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
  }

  private func values(_ question: Question) -> [String] {
    let custom = typed(question)
    if !custom.isEmpty && !question.multiple { return [custom] }
    let checked = question.choices.filter { state.selected[question.id]?.contains($0.value) == true }.map(\.value)
    return checked + (custom.isEmpty ? [] : [custom])
  }

  private func mayAdvance(_ question: Question) -> Bool {
    let chosen = values(question).count
    return chosen >= (question.minSelections ?? (question.required == false ? 0 : 1)) || chosen == 0 && state.count(question.id) > 0
  }

  private func needsSubmit(_ question: Question) -> Bool {
    question.multiple || question.required == false || (advancing == nil && (!values(question).isEmpty || state.count(question.id) > 0))
  }

  func advance() {
    stopAdvancing()
    guard mayAnswer, !state.loading, let message, let question, mayAdvance(question) else { return }
    if questionIndex + 1 < questions.count {
      state.index += 1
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
    stopAdvancing()
    onDismiss?(message)
  }

  func implementPlan() {
    guard let message, message.proposedPlan == true, enabled else { return }
    onImplement?(message)
  }

  private var offered: [ApprovalChoice] {
    if case .approval(_, _, let options, nil) = message?.detail { return options }
    return []
  }

  func moreMenu() -> NSMenu {
    let menu = NSMenu()
    menu.appearance = appearance
    func add(_ title: String, _ decision: ApprovalDecision, scope: String? = nil) {
      menu.chatAction(title, enabled: enabled) { [weak self] in self?.approveRequest(decision) }
      guard let item = menu.items.last else { return }
      if let scope, scope != title {
        if #available(macOS 14.4, *) { item.subtitle = scope }
        item.toolTip = scope
      }
      if !standalone, let index = offered.firstIndex(where: { $0.decision == decision }), index < 9 {
        item.keyEquivalent = String(index + 1)
        item.keyEquivalentModifierMask = [.command, .option]
      }
    }
    for decision in [ApprovalDecision.acceptForSession, .acceptAlways] {
      if let choice = offered.first(where: { $0.decision == decision }) {
        add(NativeStrings.text(choice.label), decision, scope: choice.scope)
      }
    }
    if offered.contains(where: { $0.decision == .cancel }) {
      if !menu.items.isEmpty { menu.addItem(.separator()) }
      add(NativeStrings.text("Cancel the request"), .cancel)
    }
    if let onOpen, !offered.isEmpty {
      if !menu.items.isEmpty { menu.addItem(.separator()) }
      menu.chatAction(NativeStrings.text("Open chat"), run: onOpen)
    }
    return menu
  }

  private func showMore() {
    moreMenu().popUp(positioning: nil, at: NSPoint(x: 0, y: more.bounds.height + 4), in: more)
  }

  func approveRequest(_ decision: ApprovalDecision) {
    guard enabled, let message, offered.contains(where: { $0.decision == decision }) else { return }
    onApproval?(message, decision)
  }

  private var takesPlainNumbers: Bool {
    guard takesNumbers, questionActive, expanded, enabled, let window else { return false }
    if let text = window.firstResponder as? NSText, text.isEditable { return false }
    return !(window.firstResponder is TerminalView)
  }

  override func performKeyEquivalent(with event: NSEvent) -> Bool {
    guard !isHiddenOrHasHiddenAncestor, !event.isARepeat, window?.attachedSheet == nil else {
      return super.performKeyEquivalent(with: event)
    }
    let flags = event.modifierFlags.intersection([.command, .shift, .option, .control])
    if flags == .command, event.charactersIgnoringModifiers == "\r", message?.proposedPlan == true, enabled, mayImplement() {
      implementPlan()
      return true
    }
    if flags.isEmpty, let number = event.charactersIgnoringModifiers.flatMap(Int.init), number > 0,
      choices.indices.contains(number - 1), let question, takesPlainNumbers
    {
      toggleChoice(question.choices[number - 1].value)
      return true
    }
    return super.performKeyEquivalent(with: event)
  }

  private func updatePosition() {
    place.isHidden = (position?.count ?? 0) < 2
    guard let position, position.count > 1 else { return }
    place.title = NativeStrings.text("%1 of %2").replacingOccurrences(of: "%1", with: String(position.index))
      .replacingOccurrences(of: "%2", with: String(position.count))
    place.toolTip = NativeStrings.text("Show the next request")
    place.setAccessibilityLabel(place.title + ". " + NativeStrings.text("Show the next request"))
    needsLayout = true
  }

  private func reload() {
    choices.forEach { $0.removeFromSuperview() }
    choices.removeAll()
    approvalCommand.stringValue = ""
    folder.stringValue = ""
    warning.stringValue = ""
    body.textColor = style.text
    body.maximumNumberOfLines = 0
    if case .approval(_, _, _, nil) = message?.detail, let path = message?.directory, !path.isEmpty {
      folder.stringValue = NativeStrings.text("in %@")
        .replacingOccurrences(of: "%@", with: (path as NSString).lastPathComponent)
      folder.toolTip = path
    }
    guard let message else { updateButtons(); return }
    body.removeFromSuperview()
    if question == nil { addSubview(body) } else { optionDocument.addSubview(body) }
    if let question {
      body.cell?.truncatesLastVisibleLine = false
      let count = questions.count > 1 ? NativeStrings.text("Question %1 of %2")
        .replacingOccurrences(of: "%1", with: String(questionIndex + 1))
        .replacingOccurrences(of: "%2", with: String(questions.count)) : nil
      if let source {
        header.stringValue = [NativeStrings.text("%@ asks").replacingOccurrences(of: "%@", with: source), count]
          .compactMap { $0 }.joined(separator: " · ")
      } else {
        header.stringValue = count ?? question.header ?? NativeStrings.text("Question")
      }
      body.font = style.font(-1)
      body.attributedStringValue = style.cardText(question.text, step: -1, ink: style.text)
      answerField.placeholderAttributedString = NSAttributedString(
        string: NativeStrings.text(question.choices.isEmpty ? "Type your answer" : "Type another answer, or choose an option"),
        attributes: [.font: style.hintFont(),
          .foregroundColor: style.muted.readable(on: [style.composerSurface], minimum: 4.55)])
      answerField.stringValue = state.written[question.id] ?? question.initialAnswer ?? ""
      if expanded {
        choices = question.choices.enumerated().map { index, choice in
          let key = index > 8 || !takesNumbers ? "" : (showsAnswerField ? "⌥" : "") + String(index + 1)
          let button = AnswerRow(choice, badge: key, style) { [weak self] in
            if question.multiple || !Self.secondClick { self?.toggleChoice(choice.value) }
          }
          button.setAccessibilityRole(question.multiple ? .checkBox : .radioButton)
          button.keyEquivalent = key.isEmpty ? "" : String(index + 1)
          button.keyEquivalentModifierMask = [.option]
          button.handlesFirstClick = true
          return button
        }
        refreshChoiceMarks()
      }
    } else if case .approval(let prompt, let command, let options, nil) = message.detail {
      header.stringValue = message.approvalHeading(source ?? agentName())
      approvalCommand.attributedStringValue = command == nil
        ? NSAttributedString(string: prompt, attributes: [.font: style.font(-1), .foregroundColor: style.text])
        : shellText(ChatMessage.shellCommand(command ?? prompt))
      body.stringValue = message.reason ?? ""
      body.font = style.font(-2)
      body.textColor = style.muted
      warning.stringValue = [ApprovalDecision.accept, .decline].compactMap { decision in
        options.first { $0.decision == decision }?.warning
      }.first ?? ""
    } else {
      header.stringValue = NativeStrings.text("Plan")
      body.font = style.font()
      body.stringValue = message.planMarkdown.replacing(/(?m)^#+\s+/, with: "")
      body.maximumNumberOfLines = Int(120 / max(1, ceil(style.font().ascender - style.font().descender)))
      body.cell?.truncatesLastVisibleLine = true
      let steps = message.planStepCount
      planTitle.title = [message.planTitle ?? NativeStrings.text("Plan"), steps == 0 ? nil
        : NativeStrings.text(steps == 1 ? "1 step" : "%@ steps").replacingOccurrences(of: "%@", with: String(steps))]
        .compactMap { $0 }.joined(separator: " · ")
      planTitle.setAccessibilityLabel(planTitle.title + ". " + NativeStrings.text("Show the full plan"))
    }
    var approves = false
    if case .approval(_, _, _, nil) = message.detail { approves = true }
    reasonLabel.stringValue = approves ? reason ?? "" : ""
    if question != nil, !expanded {
      header.stringValue += " · " + body.spokenWords.split(whereSeparator: \.isWhitespace).joined(separator: " ")
    }
    if tooLate { header.stringValue += " · " + NativeStrings.text("The agent no longer waits for this answer") }
    if !approves, let reason { header.stringValue += " · " + reason }
    updatePosition()
    updateButtons()
    needsLayout = true
  }

  private func shellText(_ command: String) -> NSAttributedString {
    let text = NSMutableAttributedString(attributedString: style.highlight(command, language: "shell", inlineShell: true))
    if style.terminal, text.length > 0 {
      var look = text.attributes(at: 0, effectiveRange: nil)
      look[.foregroundColor] = style.accent
      text.insert(NSAttributedString(string: "$ ", attributes: look), at: 0)
    }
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
    for (button, choice) in zip(choices, question.choices) {
      let checked = state.selected[question.id]?.contains(choice.value) == true
      button.mark(multiple: question.multiple, chosen: checked)
    }
  }

  private func updateButtons() {
    let before = hasFooter
    let spare = approve === approveFilled ? approveCareful : approveFilled
    spare.isHidden = true
    for (decision, button) in [(ApprovalDecision.accept, approve), (.decline, decline)] {
      button.isHidden = !expanded || !offered.contains { $0.decision == decision }
      button.isEnabled = enabled
    }
    more.isHidden = !expanded || offered.isEmpty
      || (onOpen == nil && !offered.contains { ![.accept, .decline].contains($0.decision) })
    more.isEnabled = enabled || onOpen != nil
    open.isHidden = !standalone || !expanded || onOpen == nil
      || message?.proposedPlan != true && question.map { !$0.allowsText && !$0.choices.isEmpty } ?? true
    dismiss.isHidden = !questionActive || !canDismiss
    dismiss.isEnabled = enabled
    choices.forEach { $0.isEnabled = mayAnswer }
    let plan = message?.proposedPlan == true
    header.isHidden = plan && planRow
    planTitle.isHidden = !plan || !planRow
    body.isHidden = !expanded || body.stringValue.isEmpty || (plan && planRow)
    approvalCommand.isHidden = !expanded || approvalCommand.stringValue.isEmpty
    reasonLabel.isHidden = !expanded || reasonLabel.stringValue.isEmpty
    folder.isHidden = !expanded || folder.stringValue.isEmpty
    warning.isHidden = !expanded || warning.stringValue.isEmpty
    disclosure.isHidden = plan || message == nil
    answerField.isHidden = !showsAnswerField
    answerField.isEnabled = mayAnswer
    previous.isHidden = !questionActive || questionIndex == 0 || (standalone && !expanded)
    previous.isEnabled = enabled
    next.isHidden = question.map { !needsSubmit($0) } ?? true || (standalone && !expanded)
    next.title = NativeStrings.text(questionIndex + 1 >= questions.count ? "Submit answer" : "Next")
    next.isEnabled = mayAnswer && !state.loading && (question.map(mayAdvance) ?? false)
    let fill = next.isEnabled ? style.accent : style.composerSurface.mixed(toward: style.text, amount: 0.12)
    next.paint(fill, style.corner(13.5))
    let color = next.isEnabled ? style.onAccent : style.muted.readable(on: [fill], minimum: 4.55)
    let centered = NSMutableParagraphStyle()
    centered.alignment = .center
    next.contentTintColor = color
    next.attributedTitle = NSAttributedString(string: next.title,
      attributes: [.font: style.font(-2), .foregroundColor: color, .paragraphStyle: centered])
    implement.isHidden = !expanded || !plan
    implement.isEnabled = enabled
    disclosure.image = NSImage(systemSymbolName: expanded ? "chevron.down" : "chevron.right", accessibilityDescription: nil)
    needsLayout = true
    if before != hasFooter { changed?() }
  }

  override func layout() {
    super.layout()
    let w = bounds.width
    put(line, 0, 0, 3, bounds.height)
    var edge = w - 11
    for button in [dismiss, disclosure] where !button.isHidden {
      put(button, edge - 25, 6, 25, 25)
      edge -= 26
    }
    if !place.isHidden {
      let width = ceil(place.intrinsicContentSize.width) + 12
      put(place, edge - width, 6, width, 25)
      edge -= width + 4
    }
    put(header, 20, 10, max(0, edge - 24), 19)
    if !planTitle.isHidden {
      let width = max(76, implement.intrinsicContentSize.width)
      put(planTitle, 16, 6, max(0, w - width - 32), 28)
      put(implement, w - width - 8, 6, width, 28)
      return
    }
    let approval = !approvalCommand.isHidden
    approvalBack.isHidden = !approval
    if approval {
      let height = commandHeight(w)
      approvalBack.paint(style.approvalCodeSurface, style.corner(Measures.controlRadius))
      put(approvalBack, 12, 36, w - 24, height)
      approvalText.frame.size = NSSize(width: w - 24, height: max(height, wrapped(approvalCommand, w - 44) + 16))
      approvalText.put(approvalCommand, 8, 8, w - 40, approvalText.frame.height - 16)
      put(folder, 20, 44 + height, w - 44, 16)
      var top = 44 + height + (folder.isHidden ? 0 : 22)
      put(body, 20, top, w - 40, min(60, wrapped(body, w - 44)))
      if !body.isHidden { top = body.frame.maxY + 6 }
      put(warning, 20, top, w - 40, min(60, wrapped(warning, w - 44)))
    } else if !questionActive {
      put(body, 20, 36, w - 40, min(120, wrapped(body, w - 40)))
    }
    let bottom = hasFooter ? Self.footer : 0
    let bodyHeight = questionActive ? questionBodyHeight(w) : 0
    let full = bodyHeight + optionHeight(w)
    let shown = max(0, min(full, bounds.height - 36 - 8 - bottom))
    optionScroll.isHidden = !questionActive || !expanded || shown == 0
    put(optionScroll, 0, 36, w, shown)
    optionDocument.frame.size = NSSize(width: w, height: full)
    if questionActive { optionDocument.put(body, 20, 0, w - 40, bodyHeight - 10) }
    var y = bodyHeight
    for row in choices {
      let height = row.height(for: w - 24)
      optionDocument.put(row, 12, y, w - 24, height)
      y += height
    }
    let foot = bounds.height - 36
    if hasFooter {
      let width = min(w - 60, ceil(next.attributedTitle.size().width) + 28)
      if !next.isHidden { put(next, w - 12 - width, foot, width, 28) }
      if !previous.isHidden { put(previous, w - (next.isHidden ? 42 : width + 47), foot, 30, 28) }
      put(open, 12, foot, open.intrinsicContentSize.width, 28)
    }
    var right = w - 12
    for button in [more, approve, decline] where !button.isHidden {
      let width = button === more ? 28 : max(76, button.intrinsicContentSize.width)
      put(button, right - width, foot, width, 28)
      right -= width + 8
    }
    put(reasonLabel, 20, bounds.height - 30, max(0, right - 28), 17)
    let width = max(76, implement.intrinsicContentSize.width)
    if !implement.isHidden, !open.isHidden { put(open, 12, foot, open.intrinsicContentSize.width, 28) }
    put(implement, w - width - 12, foot, width, 28)
  }
}

extension ChatMessage {
  var planTitle: String? {
    planMarkdown.split(separator: "\n").lazy
      .map { $0.drop { $0 == "#" }.trimmingCharacters(in: .whitespaces) }
      .first { !$0.isEmpty && !$0.contains(/^(\d+[.)]|[-*])\s/) }
  }

  var planStepCount: Int {
    let lines = planMarkdown.split(separator: "\n")
    let numbered = lines.count { $0.contains(/^\d+[.)]\s/) }
    return numbered > 0 ? numbered : lines.count { $0.contains(/^[-*]\s/) }
  }
}

extension Conversation {
  /// Uploads what the person attached to the answers and sends both together. False when there is nothing to upload.
  private func sendAnswerFiles(_ row: ChatMessage, request: String, answers: [String: QuestionAnswer]) -> Bool {
    guard let kept = draft.answerDrafts[row.id]?.files.filter({ !$0.value.files.isEmpty }), !kept.isEmpty,
      let remote = server as? any TeamServer else { return false }
    respond(row, "Answered") { [weak self, server, id] in
      var files = [String: [FoxKit.Attachment]]()
      for (question, holder) in kept {
        for index in holder.files.indices {
          guard let self else { throw CancellationError() }
          files[question, default: []].append(try await uploadComposerFile(index, of: holder) { file in
            try await remote.upload(name: file.name, mime: file.mime, data: file.data)
          })
        }
      }
      try await server.send(.respondWithFiles(id, requestID: request, answers: answers, files: files))
    }
    return true
  }

  func implementComposerPlan(_ row: ChatMessage) {
    guard let remote = server as? RemoteServer,
      mayReply, online, !working, !draft.sending, row.proposedPlan == true, !row.streaming,
      let plan = row.planID else { return }
    draft.sending = true
    refresh()
    Task {
      defer { draft.sending = false; draft.visible?.refresh() }
      do {
        try await remote.configureChat(id, interaction: "default")
        try await remote.send(.implementPlan(id, planID: plan, markdown: row.planMarkdown))
        if composerPlan?.planID == plan { composerPlan = nil }
      } catch { report?(error.localizedDescription) }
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
    card.agentName = { [weak self] in self?.transcript.agent ?? "Agent" }
    card.draft = { [draft] row in
      let known = draft.answerDrafts[row.id] ?? AnswerDraft()
      if case .questions(let questions) = row.detail { known.questions = questions }
      draft.answerDrafts[row.id] = known
      return known
    }
    card.planShown = { [weak self] plan in self?.transcript.items.contains { $0.id == plan.id } == true }
    card.onShowPlan = { [weak self] plan in self?.transcript.scrollToMessage(plan.id) }
    card.mayImplement = { [weak self] in
      self?.draft.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == true
    }
    card.changed = { [weak self] in
      self?.edited?()
      self?.previews()
      self?.needsLayout = true
    }
    card.onAnswer = { [weak self] row, answers in
      guard let self, let request = row.requestID else { return }
      if sendAnswerFiles(row, request: request, answers: answers) { return }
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
