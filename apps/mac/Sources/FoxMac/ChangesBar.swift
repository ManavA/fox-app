import AppKit
import FoxKit

/// The one line at the bottom of Changes: a message, the next step, and what else can run behind the arrow.
@MainActor final class ChangesBar: Surface, NSTextFieldDelegate {
  struct Choice { let title: String; var primary = false; let run: () -> Void }

  enum Show {
    case ready(writes: Bool, note: String, step: String, enabled: Bool)
    case running(String, line: String, since: Date?)
    case done(String, open: (() -> Void)?, undo: (() -> Void)?)
    case question(String, [Choice])
  }

  struct Failure {
    let short, full: String
    let help: Choice?
  }

  static let height: CGFloat = 44
  private var s: Style
  let field = LiteralTextField()
  private let box = Surface(), rule = Surface()
  private let words: NSTextField, line: NSTextField, reason: NSTextField
  private let reasonScroll = OverlayScroll()
  private var buttons = [SoftButton]()
  private var failureButtons = [ActionButton]()
  private(set) var show = Show.ready(writes: false, note: "", step: "", enabled: false)
  private(set) var failure: Failure?
  private var wholeReason = false
  private var clock: Task<Void, Never>?
  private var arrow: ActionButton
  private(set) var writing = false
  var act: (() -> Void)?
  var stop: (() -> Void)?
  var more: ((NSView) -> Void)?
  var hasMore = false { didSet { needsLayout = true } }
  var writingChanged: ((Bool) -> Void)?

  init(_ style: Style) {
    s = style
    words = style.label("", -2)
    line = style.label("", -3, style.muted)
    reason = MaskingLabel(wrappingLabelWithString: "")
    arrow = style.button(NativeStrings.text("More ways to land the changes"), "chevron.down") {}
    super.init(frame: .zero)
    reason.isSelectable = true
    reasonScroll.drawsBackground = false
    reasonScroll.hasVerticalScroller = true
    field.isBordered = false
    field.drawsBackground = false
    field.focusRingType = .none
    field.isEditable = true
    field.isSelectable = true
    field.delegate = self
    field.lineBreakMode = .byTruncatingTail
    field.cell?.isScrollable = true
    field.setAccessibilityLabel(NativeStrings.text("Commit message"))
    subviews = [rule, reasonScroll, box, words, line, arrow]
    box.addSubview(field)
    arrow.run = { [weak self] in if let self { more?(arrow) } }
    apply(style)
    setAccessibilityRole(.group)
    setAccessibilityLabel(NativeStrings.text("Land the changes"))
  }

  required init?(coder: NSCoder) { fatalError() }
  isolated deinit { clock?.cancel() }

  var message: String? {
    get {
      let text = field.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
      return text.isEmpty ? nil : text
    }
    set { field.stringValue = newValue ?? "" }
  }

  func apply(_ style: Style) {
    s = style
    paint(s.panel)
    rule.paint(s.line)
    box.paint(s.softFill, s.corner(7))
    field.font = s.font(-2)
    field.textColor = s.text
    words.font = s.font(-2)
    line.font = s.font(-3)
    line.textColor = s.muted
    reason.font = s.font(-2)
    reason.textColor = s.red
    arrow.contentTintColor = s.muted
    rebuild()
  }

  func present(_ next: Show, failure: Failure? = nil) {
    show = next
    self.failure = failure
    wholeReason = false
    clock?.cancel()
    clock = nil
    if case .running(_, _, let since?) = next {
      clock = Task { [weak self] in
        while !Task.isCancelled {
          self?.tick(since)
          try? await Task.sleep(for: .seconds(1))
        }
      }
    }
    rebuild()
    if case .question = next { window?.makeFirstResponder(self) }
    let spoken: String = switch next {
    case .done(let text, _, _), .question(let text, _): text
    default: failure?.short ?? ""
    }
    if !spoken.isEmpty, window?.isKeyWindow == true {
      NSAccessibility.post(element: self, notification: .announcementRequested, userInfo: [
        .announcement: spoken, .priority: NSAccessibilityPriorityLevel.high.rawValue,
      ])
    }
  }

  /// A new line of output. The buttons stay, so a press is never lost.
  func output(_ text: String) {
    guard case .running(let title, _, let since) = show else { return }
    show = .running(title, line: text, since: since)
    line.stringValue = text
    line.isHidden = text.isEmpty
    needsLayout = true
  }

  private func tick(_ since: Date) {
    guard case .running(let title, _, _) = show else { return }
    let seconds = max(0, Int(Date.now.timeIntervalSince(since)))
    words.stringValue = seconds == 0 ? title : title + " " + (seconds < 60 ? "\(seconds)s" : "\(seconds / 60)m \(seconds % 60)s")
  }

  private func rebuild() {
    buttons.forEach { $0.removeFromSuperview() }
    failureButtons.forEach { $0.removeFromSuperview() }
    func button(_ title: String, _ kind: SoftButton.Kind, _ run: @escaping () -> Void) -> SoftButton {
      let made = SoftButton(title, kind, style: s, height: 28, action: run)
      made.keyEquivalent = ""
      addSubview(made)
      return made
    }
    var writes = false
    words.textColor = s.text
    words.stringValue = ""
    line.stringValue = ""
    switch show {
    case .ready(let takesMessage, let note, let step, let enabled):
      writes = takesMessage
      words.stringValue = note
      words.textColor = s.muted
      buttons = step.isEmpty ? [] : [button(step, .primary) { [weak self] in self?.act?() }]
      buttons.first?.isEnabled = enabled
    case .running(let title, let output, _):
      words.stringValue = title
      line.stringValue = output
      buttons = stop == nil ? [] : [button(NativeStrings.text("Cancel"), .second) { [weak self] in self?.stop?() }]
    case .done(let text, let open, let undo):
      words.stringValue = "✓ " + text
      words.setAccessibilityLabel(text)
      buttons = [open.map { button(NativeStrings.text("Open"), .plain, $0) },
        undo.map { button(NativeStrings.text("Undo"), .plain, $0) }].compactMap { $0 }
    case .question(let text, let choices):
      words.stringValue = text
      buttons = choices.map { button($0.title, $0.primary ? .primary : .second, $0.run) }
    }
    box.isHidden = !writes
    words.isHidden = writes || words.stringValue.isEmpty
    line.isHidden = line.stringValue.isEmpty
    placeholder()
    failureButtons = []
    if let failure {
      reason.stringValue = wholeReason ? failure.full : failure.short
      reason.maximumNumberOfLines = wholeReason ? 0 : 3
      reason.setAccessibilityLabel(failure.full)
      reasonScroll.documentView = reason
      if failure.full != failure.short {
        failureButtons.append(button(NativeStrings.text(wholeReason ? "Show less" : "Show all"), .plain) { [weak self] in
          self?.wholeReason.toggle()
          self?.rebuild()
        })
      }
      if let help = failure.help { failureButtons.append(button(help.title, .second, help.run)) }
    }
    reasonScroll.isHidden = failure == nil
    needsLayout = true
    superview?.needsLayout = true
  }

  private func placeholder() {
    let font = s.font(-2), long = NativeStrings.text("Leave empty to write one for me")
    let fits = field.frame.width == 0 || (long as NSString).size(withAttributes: [.font: font]).width + 6 <= field.frame.width
    field.placeholderAttributedString = NSAttributedString(
      string: writing && fits ? long : NativeStrings.text("Message (optional)"),
      attributes: [.font: font, .foregroundColor: s.muted])
  }

  private var buttonsWidth: CGFloat {
    buttons.reduce(0) { $0 + $1.intrinsicContentSize.width + 6 } + (showsArrow ? 28 : 0)
  }
  private var showsArrow: Bool {
    if case .ready = show { return hasMore }
    return false
  }
  private func stacks(_ width: CGFloat) -> Bool {
    let least: CGFloat = box.isHidden ? min(180, ceil(words.intrinsicContentSize.width)) : 120
    return !buttons.isEmpty && least + buttonsWidth + 24 > width
  }
  private func reasonHeight(_ width: CGFloat, _ room: CGFloat) -> CGFloat {
    let wanted = ceil(reason.cell?.cellSize(forBounds: NSRect(x: 0, y: 0, width: width - 24,
      height: .greatestFiniteMagnitude)).height ?? 0)
    return min(wanted, wholeReason ? max(60, room) : 60)
  }

  func height(_ width: CGFloat, room: CGFloat = 240) -> CGFloat {
    Self.height + (stacks(width) ? 34 : 0) + (failure == nil ? 0 : reasonHeight(width, room) + (failureButtons.isEmpty ? 10 : 44))
  }

  override func layout() {
    super.layout()
    let width = bounds.width
    put(rule, 0, 0, width, 0.5)
    var y: CGFloat = 0
    if failure != nil {
      let fixed = Self.height + (stacks(width) ? 34 : 0) + (failureButtons.isEmpty ? 10 : 44)
      let tall = max(17, bounds.height - fixed)
      put(reasonScroll, 12, 10, width - 24, tall)
      reason.frame = NSRect(x: 0, y: 0, width: width - 24, height: max(tall, reasonHeight(width, .greatestFiniteMagnitude)))
      y = tall + 10
      var x: CGFloat = 8
      for button in failureButtons {
        let wide = min(button.intrinsicContentSize.width, width - x - 12)
        put(button, x, y + 6, wide, 28)
        x += wide + 6
      }
      if !failureButtons.isEmpty { y += 34 }
    }
    let stacked = stacks(width)
    var right = width - 12
    let row = stacked ? y + 42 : y + 8
    arrow.isHidden = !showsArrow
    if showsArrow { put(arrow, right - 22, row + 2, 24, 24); right -= 28 }
    for button in buttons.reversed() {
      let wide = min(button.intrinsicContentSize.width, max(60, right - 12))
      put(button, right - wide, row, wide, 28)
      right -= wide + 6
    }
    let room = (stacked ? width - 12 : right) - 14
    put(box, 12, y + 8, room + 2, 28)
    box.put(field, 8, floor((28 - ceil(field.intrinsicContentSize.height)) / 2), max(0, room - 14), ceil(field.intrinsicContentSize.height))
    placeholder()
    let two = !line.isHidden, tall = ceil(words.intrinsicContentSize.height)
    put(words, 14, two ? y + 6 : y + floor((44 - tall) / 2), room, tall)
    put(line, 14, y + 6 + tall, room, ceil(line.intrinsicContentSize.height))
  }

  override var acceptsFirstResponder: Bool { if case .question = show { true } else { false } }

  override func keyDown(with event: NSEvent) {
    guard case .question(_, let choices) = show else { super.keyDown(with: event); return }
    switch event.keyCode {
    case 36, 76: choices.first(where: \.primary)?.run()
    case 53: choices.first?.run()
    default: super.keyDown(with: event)
    }
  }

  func control(_ control: NSControl, textView: NSTextView, doCommandBy selector: Selector) -> Bool {
    switch selector {
    case #selector(NSResponder.insertNewline(_:)):
      if buttons.first?.isEnabled == true { act?() }
    case #selector(NSResponder.cancelOperation(_:)): window?.makeFirstResponder(nil)
    default: return false
    }
    return true
  }

  func controlTextDidBeginEditing(_ notification: Notification) { setWriting(true) }
  func controlTextDidEndEditing(_ notification: Notification) { setWriting(false) }

  /// The field tells late that it is edited, so the click itself opens the boxes.
  func watchFocus() { setWriting(field.currentEditor() != nil) }

  func setWriting(_ value: Bool) {
    guard writing != value else { return }
    writing = value
    placeholder()
    writingChanged?(value)
  }
}
