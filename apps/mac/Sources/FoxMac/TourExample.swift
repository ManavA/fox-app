import AppKit

/// A recorded chat, drawn here. It has no server, no project and no files, so it changes nothing of the person's.
@MainActor final class TourExample: Surface {
  enum State { case ready, working, answered, open, undone }

  static let prompt = "An empty basket breaks the total. Please fix it."
  static let answer = "Fixed. An empty basket now gives 0."
  static let file = "basket.js"
  static let lines: [(Character, String)] = [
    (" ", "function total(prices) {"),
    ("-", "  return prices.reduce((a, b) => a + b);"),
    ("+", "  return prices.reduce((a, b) => a + b, 0);"),
    (" ", "}"),
  ]

  private let style: Style
  private(set) var state: State { didSet { if state != oldValue { arrange(); changed?() } } }
  var changed: (() -> Void)?
  var offersChanges = true { didSet { arrange() } }
  let send, changes, undo: SoftButton
  private let mark: SoftStatus
  private let project, asked, step, answered, draft, name: NSTextField
  private let bubble = Surface(), box = Surface(), diff = Surface(), ring = Surface()
  private let rows: [NSTextField]
  private var run: Task<Void, Never>?
  private let edge: CGFloat = 16

  init(_ style: Style, state: State) {
    self.style = style
    self.state = state
    mark = SoftStatus(NativeStrings.text("Example"), style: style, ink: style.softAccentInk)
    project = style.softLabel(NativeStrings.text("A small shop"), 12, .medium, muted: true)
    asked = style.softLabel(NativeStrings.text(Self.prompt), 14, wraps: true)
    draft = style.softLabel(NativeStrings.text(Self.prompt), 14, wraps: true)
    step = style.softLabel("", 12, muted: true)
    answered = style.softLabel(NativeStrings.text(Self.answer), 14, wraps: true)
    name = style.softLabel(Self.file, 12, .semibold)
    send = SoftButton(NativeStrings.text("Send"), .primary, style: style) {}
    changes = SoftButton(NativeStrings.text("Changes") + "  +1 −1", style: style, height: 24) {}
    undo = SoftButton("", .plain, style: style, height: 24) {}
    rows = Self.lines.map { kind, text in
      let label = NSTextField(labelWithString: " \(kind) \(text)")
      label.font = .monospacedSystemFont(ofSize: 12, weight: .regular)
      label.lineBreakMode = .byTruncatingTail
      return label
    }
    super.init(frame: .zero)
    paint(style.softFill, style.corner(SoftCard.corner))
    bubble.paint(style.softAccent, style.corner(12))
    box.paint(style.composerSurface, style.corner(14), style.composerLine)
    diff.paint(style.canvas, style.corner(8), style.softLine)
    ring.paint(.clear, style.corner(16), style.accent)
    ring.layer?.borderWidth = 2
    ring.setAccessibilityElement(false)
    bubble.addSubview(asked)
    for view in [draft, send] { box.addSubview(view) }
    for view in [name, undo] + rows { diff.addSubview(view) }
    for view in [mark, project, bubble, step, answered, changes, diff, box, ring] { addSubview(view) }
    send.run = { [weak self] in self?.play() }
    changes.run = { [weak self] in self?.showChanges() }
    undo.run = { [weak self] in self?.turnBack() }
    setAccessibilityElement(true)
    setAccessibilityRole(.group)
    setAccessibilityLabel(NativeStrings.text("Example"))
    arrange()
    // A new look makes this view again in the middle of the run.
    if state == .working { finish() }
  }

  required init?(coder: NSCoder) { fatalError() }

  override func viewDidMoveToWindow() {
    super.viewDidMoveToWindow()
    if window == nil { run?.cancel() }
  }

  private func play() {
    guard state == .ready else { return }
    state = .working
    finish()
  }

  private func finish() {
    run = Task { [weak self] in
      try? await Task.sleep(for: .milliseconds(1400))
      self?.state = .answered
    }
  }

  private func showChanges() { state = [.open, .undone].contains(state) ? .answered : .open }
  private func turnBack() { state = state == .undone ? .open : .undone }

  private func arrange() {
    let opened = [.open, .undone].contains(state), answers = opened || state == .answered
    bubble.isHidden = state == .ready
    step.isHidden = state == .ready
    step.stringValue = NativeStrings.text(answers ? "Changed basket.js" : "Working…")
    answered.isHidden = !answers
    changes.isHidden = !answers || !offersChanges
    diff.isHidden = !opened
    box.isHidden = state != .ready
    send.keyEquivalent = state == .ready ? "\r" : ""
    let undone = state == .undone
    undo.title = "↩ " + NativeStrings.text(undone ? "Restore" : "Undo this file")
    undo.setAccessibilityLabel(NativeStrings.text(undone ? "Restore" : "Undo this file"))
    for (label, line) in zip(rows, Self.lines) {
      let tint: NSColor? = line.0 == "+" ? style.green : line.0 == "-" ? style.red : nil
      label.textColor = style.text
      label.drawsBackground = tint != nil && !undone
      label.backgroundColor = tint?.withAlphaComponent(0.16) ?? .clear
      label.isHidden = undone && line.0 == "+"
      if line.0 == "-" { label.stringValue = (undone ? "   " : " - ") + line.1 }
    }
    ring.isHidden = state == .working || opened || state == .answered && !offersChanges
    needsLayout = true
    superview?.superview?.superview?.superview?.needsLayout = true
  }

  private func tall(_ label: NSTextField, _ width: CGFloat) -> CGFloat {
    ceil(label.sizeThatFits(NSSize(width: width, height: .greatestFiniteMagnitude)).height)
  }

  /// Every state has the same height, so nothing jumps.
  func height(for width: CGFloat) -> CGFloat {
    let room = width - 2 * edge
    return edge + 34 + tall(asked, room * 0.78 - 24) + 30 + 26 + tall(answered, room) + 12 + 36 + 122 + edge
  }

  override func layout() {
    super.layout()
    let room = bounds.width - 2 * edge
    let size = mark.intrinsicContentSize
    put(mark, bounds.width - edge - size.width, edge, size.width, size.height)
    put(project, edge, edge, room - size.width - 10, 18)
    var y = edge + 34
    let most = room * 0.78 - 24
    let wide = min(most, ceil((asked.stringValue as NSString).size(withAttributes: [.font: style.soft(14)]).width) + 8)
    let deep = tall(asked, wide)
    put(bubble, bounds.width - edge - wide - 24, y, wide + 24, deep + 18)
    bubble.put(asked, 12, 9, wide, deep)
    y += deep + 30
    put(step, edge, y, room, 18)
    y += 26
    let words = tall(answered, room)
    put(answered, edge, y, room, words)
    y += words + 12
    let button = min(room, changes.intrinsicContentSize.width)
    put(changes, edge, y, button, 24)
    if state == .answered { put(ring, edge - 4, y - 4, button + 8, 32) }
    y += 36
    put(diff, edge, y, room, 34 + 80 + 8)
    let back = min(room - 120, undo.intrinsicContentSize.width)
    diff.put(name, 12, 9, room - back - 30, 16)
    diff.put(undo, room - back - 8, 5, back, 24)
    var top: CGFloat = 34
    for row in rows where !row.isHidden {
      diff.put(row, 1, top, room - 2, 20)
      top += 20
    }
    let button2 = send.intrinsicContentSize.width
    let text = tall(draft, room - button2 - 36)
    let high = max(54, text + 24)
    put(box, edge, bounds.height - edge - high, room, high)
    box.put(draft, 14, floor((high - text) / 2), room - button2 - 36, text)
    box.put(send, room - button2 - 12, floor((high - 30) / 2), button2, 30)
    if state == .ready {
      put(ring, edge + room - button2 - 16, bounds.height - edge - high + floor((high - 30) / 2) - 4, button2 + 8, 38)
    }
  }
}
