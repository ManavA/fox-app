import AppKit
import FoxKit

/// A place in a long chat that the person may want to find again.
struct TranscriptMark: Equatable {
  /// The later kinds win where several marks share one strip.
  enum Kind: Int { case prompt, files, question, error }
  let kind: Kind
  let index: Int
  let id: String

  static func find(in items: [ChatMessage]) -> [TranscriptMark] {
    var found = [TranscriptMark](), files: TranscriptMark?
    func endTurn() {
      if let files { found.insert(files, at: (found.lastIndex { $0.index < files.index } ?? -1) + 1) }
      files = nil
    }
    for (index, item) in items.enumerated() {
      switch item.role {
      case .user:
        guard item.state != .queued else { continue }
        endTurn()
        found.append(.init(kind: .prompt, index: index, id: item.id))
      case .question: found.append(.init(kind: .question, index: index, id: item.id))
      case .diff: files = .init(kind: .files, index: index, id: item.id)
      default:
        if item.failureClass != nil || item.state == .failed && item.role != .tool {
          found.append(.init(kind: .error, index: index, id: item.id))
        }
      }
    }
    endTurn()
    return found
  }
}

/// Strips at the right edge, one for each mark. They wake under the pointer and under the keyboard.
@MainActor
final class TranscriptNavigation: Surface {
  static let strip: CGFloat = 24
  static let scroller: CGFloat = 10
  private static let button: CGFloat = 24
  private static let space: CGFloat = 8
  private static let least: CGFloat = 5
  private weak var transcript: Transcript?
  let previous, next: ActionButton
  private let style: Style
  private(set) var marks = [TranscriptMark]()
  private(set) var active: Int?
  private var seen = 0..<0
  private(set) var strips = [Surface]()
  private var rail = NSRect.zero
  private var spoken = [TranscriptMarkElement]()

  init(_ transcript: Transcript) {
    self.transcript = transcript
    style = transcript.style
    previous = style.button("Previous message", "chevron.up") { [weak transcript] in transcript?.stepTurn(-1) }
    next = style.button("Next message", "chevron.down") { [weak transcript] in transcript?.stepTurn(1) }
    super.init(frame: .zero)
    setAccessibilityRole(.list)
    setAccessibilityLabel("Turn navigation")
    for button in [previous, next] {
      button.contentTintColor = style.muted
      button.setInteraction(hover: style.hover, pressed: style.pressed)
      addSubview(button)
    }
    Quiet.attach(self) { [weak self] in self.map { [$0.previous, $0.next] } ?? [] }
  }

  required init?(coder: NSCoder) { fatalError() }

  var slots: Int { strips.count }

  func slot(_ mark: Int) -> Int {
    marks.count < 2 || slots < 2 ? 0 : Int((Double(mark) / Double(marks.count - 1) * Double(slots - 1)).rounded())
  }

  /// Takes the free edge of a chat. Marks closer than five points share a strip.
  func place(_ marks: [TranscriptMark], edge: CGFloat, width: CGFloat, height: CGFloat) {
    let wide = min(Self.strip, edge - Self.scroller)
    let natural = CGFloat(max(0, marks.count - 1)) * Self.space
    let tall = min(natural, max(64, height - 236))
    let reach = Self.button + 8
    let changed = self.marks != marks
    self.marks = marks
    if let active, active >= marks.count { self.active = nil }
    let frame = NSRect(x: width - Self.scroller - wide, y: floor((height - tall) / 2) - reach, width: wide, height: tall + 2 * reach)
    let count = min(marks.count, Int(tall / Self.least) + 1)
    guard changed || frame != self.frame || count != strips.count else { return }
    self.frame = frame
    rail = NSRect(x: 0, y: reach, width: wide, height: tall)
    previous.isHidden = wide < Self.button
    next.isHidden = wide < Self.button
    put(previous, wide - Self.button, 0, Self.button, Self.button)
    put(next, wide - Self.button, frame.height - Self.button, Self.button, Self.button)
    while strips.count > count { strips.removeLast().removeFromSuperview() }
    while strips.count < count {
      let strip = Surface()
      strip.setAccessibilityElement(false)
      addSubview(strip)
      strips.append(strip)
    }
    spoken = []
    paintStrips()
  }

  func see(_ range: Range<Int>) {
    guard seen != range else { return }
    seen = range
    paintStrips()
  }

  func middle(of mark: Int) -> CGFloat {
    rail.minY + (slots < 2 ? 0 : rail.height * CGFloat(slot(mark)) / CGFloat(slots - 1))
  }

  private func paintStrips() {
    guard !strips.isEmpty else { return }
    var kinds = [TranscriptMark.Kind?](repeating: nil, count: slots), near = Set<Int>()
    for (index, mark) in marks.enumerated() {
      let slot = slot(index)
      if kinds[slot].map({ $0.rawValue < mark.kind.rawValue }) ?? true { kinds[slot] = mark.kind }
      if seen.contains(index) { near.insert(slot) }
    }
    let chosen = active.map(slot)
    for (index, strip) in strips.enumerated() {
      let share: CGFloat = switch chosen.map({ abs($0 - index) }) {
      case 0: 1
      case 1: 0.667
      case 2: 0.417
      default: 0.333
      }
      let length = max(4, rail.width * share)
      let y = rail.minY + (slots < 2 ? 0 : rail.height * CGFloat(index) / CGFloat(slots - 1))
      put(strip, rail.maxX - length, y - 1, length, 2)
      let ink = switch kinds[index] {
      case .error: style.red
      case .question: style.amber
      case .files: style.green
      default: near.contains(index) || chosen == index ? style.text : style.muted
      }
      let plain = kinds[index] == .prompt || kinds[index] == nil
      strip.paint(ink.withAlphaComponent(chosen == index ? 0.9 : near.contains(index) ? 0.6 : plain ? 0.35 : 0.55), 1)
    }
  }

  func activate(_ mark: Int?) {
    guard active != mark else { return }
    active = mark
    paintStrips()
    transcript?.showMark(mark)
  }

  func mark(at y: CGFloat) -> Int? {
    guard !marks.isEmpty, y >= rail.minY - 5, y <= rail.maxY + 5 else { return nil }
    guard rail.height > 0 else { return 0 }
    return Int((min(1, max(0, (y - rail.minY) / rail.height)) * CGFloat(marks.count - 1)).rounded())
  }

  override func updateTrackingAreas() {
    super.updateTrackingAreas()
    trackingAreas.filter { $0.owner === self }.forEach(removeTrackingArea)
    addTrackingArea(NSTrackingArea(rect: .zero,
      options: [.inVisibleRect, .activeInKeyWindow, .mouseEnteredAndExited, .mouseMoved], owner: self))
  }

  override func mouseEntered(with event: NSEvent) { mouseMoved(with: event) }
  override func mouseMoved(with event: NSEvent) { activate(mark(at: convert(event.locationInWindow, from: nil).y)) }
  override func mouseExited(with event: NSEvent) { activate(nil) }
  override func mouseDown(with event: NSEvent) {
    if let mark = mark(at: convert(event.locationInWindow, from: nil).y) { transcript?.scrollToMessage(marks[mark].id) }
  }
  override func resetCursorRects() { addCursorRect(rail.insetBy(dx: 0, dy: -5), cursor: .pointingHand) }

  // A click must not take the keyboard away from the message box.
  override var acceptsFirstResponder: Bool { !isHidden && NSApp.currentEvent?.type != .leftMouseDown }
  override var canBecomeKeyView: Bool { super.canBecomeKeyView && NSApp.isFullKeyboardAccessEnabled }
  override func becomeFirstResponder() -> Bool {
    activate(active ?? seen.first ?? 0)
    return true
  }
  override func resignFirstResponder() -> Bool {
    activate(nil)
    return true
  }
  override var focusRingMaskBounds: NSRect { rail.insetBy(dx: -2, dy: -4) }
  override func drawFocusRingMask() { focusRingMaskBounds.fill() }

  override func keyDown(with event: NSEvent) {
    let now = active ?? seen.first ?? 0, last = marks.count - 1
    switch event.keyCode {
    case 125: activate(min(last, now + 1))
    case 126: activate(max(0, now - 1))
    case 115: activate(0)
    case 119: activate(last)
    case 36, 49, 76: if marks.indices.contains(now) { transcript?.scrollToMessage(marks[now].id) }
    case 53 where active != nil: activate(nil)
    default: super.keyDown(with: event)
    }
  }

  override func accessibilityChildren() -> [Any]? {
    if spoken.count != marks.count {
      spoken = marks.indices.map { index in
        TranscriptMarkElement(self, NSRect(x: 0, y: bounds.height - middle(of: index) - 4, width: bounds.width, height: 8), spokenWords(index)) { [weak self] in
          guard let self, marks.indices.contains(index) else { return }
          transcript?.scrollToMessage(marks[index].id)
        }
      }
    }
    return [previous].filter { !$0.isHidden } + spoken + [next].filter { !$0.isHidden }
  }

  private func spokenWords(_ index: Int) -> String {
    guard let words = transcript?.markWords(index) else { return "" }
    return marks[index].kind == .prompt ? words.title : [words.title, words.more].compactMap(\.self).joined(separator: ": ")
  }
}

final class TranscriptMarkElement: NSAccessibilityElement {
  private let press: @MainActor @Sendable () -> Void

  @MainActor init(_ parent: NSView, _ frame: NSRect, _ label: String, press: @escaping @MainActor @Sendable () -> Void) {
    self.press = press
    super.init()
    setAccessibilityRole(.button)
    setAccessibilityParent(parent)
    setAccessibilityLabel(said("Jump to message: %1$@", label))
    setAccessibilityFrameInParentSpace(frame)
  }

  override func accessibilityPerformPress() -> Bool {
    let press = press
    MainActor.assumeIsolated { press() }
    return true
  }
}

@MainActor
final class TranscriptTurnPreview: Surface {
  private let prompt, answer: NSTextField
  private let style: Style
  private let dot = Surface()

  init(style: Style) {
    self.style = style
    prompt = style.label("", -1, style.text, .semibold)
    prompt.lineBreakMode = .byTruncatingTail
    answer = MaskingLabel(wrappingLabelWithString: "")
    answer.font = style.font(-2)
    answer.textColor = style.muted
    answer.maximumNumberOfLines = 3
    answer.cell?.truncatesLastVisibleLine = true
    super.init(frame: .zero)
    addSubview(dot)
    setAccessibilityLabel("Turn preview")
    paintChrome(style.panel, radius: style.corner(Measures.cardRadius), edge: style.windowLine)
    layer?.shadowColor = NSColor.black.cgColor
    layer?.shadowOpacity = style.dark ? 0.4 : 0.22
    layer?.shadowOffset = CGSize(width: 0, height: -5)
    layer?.shadowRadius = 10
  }

  required init?(coder: NSCoder) { fatalError() }

  override func hitTest(_ point: NSPoint) -> NSView? { nil }

  /// Returns the height that the words need.
  func bind(_ kind: TranscriptMark.Kind, _ text: String, more: String?, width: CGFloat) -> CGFloat {
    prompt.stringValue = text
    answer.stringValue = more ?? ""
    let tint: NSColor? = switch kind {
    case .prompt: nil
    case .files: style.green
    case .question: style.amber
    case .error: style.red
    }
    dot.isHidden = tint == nil
    dot.paint(tint ?? .clear, 3)
    put(dot, 12, 16, 6, 6)
    let inset: CGFloat = tint == nil ? 12 : 26
    put(prompt, inset, 10, width - inset - 12, 18)
    guard more?.isEmpty == false else {
      answer.frame = .zero
      return 38
    }
    let height = min(48, ceil(answer.cell?.cellSize(forBounds: NSRect(x: 0, y: 0, width: width - inset - 12, height: 48)).height ?? 16))
    put(answer, inset, 31, width - inset - 12, height)
    return 31 + height + 11
  }
}
