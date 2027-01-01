import AppKit

enum TranscriptFindState { case ready, loading, failed }

extension NSAttributedString.Key {
  static let findMark = NSAttributedString.Key("FoxFindMark")
}

enum ChatFind {
  static func ranges(in text: String, query: String) -> [NSRange] {
    guard !query.isEmpty else { return [] }
    let value = text as NSString
    var ranges = [NSRange]()
    var start = 0
    while start < value.length {
      let match = value.range(
        of: query, options: [.caseInsensitive, .diacriticInsensitive],
        range: NSRange(location: start, length: value.length - start))
      guard match.location != NSNotFound, match.length > 0 else { break }
      ranges.append(match)
      start = NSMaxRange(match)
    }
    return ranges
  }

  static func highlight(
    _ text: NSAttributedString, query: String, current: Int?, offset: inout Int, style: Style
  ) -> NSAttributedString {
    guard !query.isEmpty else { return text }
    let result = NSMutableAttributedString(attributedString: text)
    for range in ranges(in: text.string, query: query) {
      let active = offset == current
      let color = active ? style.accent : style.amber
      let raised = text.attribute(.baselineOffset, at: range.location, effectiveRange: nil) != nil
      result.addAttributes(
        [
          raised ? .findMark : .backgroundColor: color,
          .foregroundColor: active ? style.onAccent : NSColor(rgb: 0).readable(on: [color]),
        ], range: range)
      offset += 1
    }
    return result
  }
}

final class ChatFindBar: Surface, NSTextFieldDelegate {
  weak var chat: Conversation?
  let field = LiteralTextField()
  let count: NSTextField
  let previous, next, close, retry: ActionButton
  private var state = TranscriptFindState.ready
  private var result: (Int?, Int) = (nil, 0)

  init(_ chat: Conversation) {
    self.chat = chat
    let s = chat.s
    count = s.label("", -2, s.muted)
    previous = s.button("Previous match", "chevron.up") { [weak chat] in
      chat?.stepFind(-1)
    }
    next = s.button("Next match", "chevron.down") { [weak chat] in chat?.stepFind(1) }
    close = s.button("Close Find", "xmark") { [weak chat] in chat?.hideFind() }
    retry = s.button("Retry", "arrow.clockwise") { [weak chat] in chat?.transcript.retryFind() }
    super.init(frame: .zero)
    paintChrome(s.panel, radius: s.corner(Measures.cardRadius), edge: s.line)
    for button in [previous, next, close, retry] { button.setInteraction(hover: s.hover, pressed: s.pressed) }
    field.isBordered = false
    field.drawsBackground = false
    field.focusRingType = .none
    field.font = s.font(-1)
    field.textColor = s.text
    field.delegate = self
    field.isEditable = true
    field.isSelectable = true
    count.alignment = .right
    update(index: nil, total: 0)
  }

  required init?(coder: NSCoder) { fatalError() }

  func controlTextDidChange(_ notification: Notification) {
    chat?.find((field.currentEditor() as? NSTextView)?.string ?? field.stringValue)
  }

  func control(
    _ control: NSControl, textView: NSTextView, doCommandBy selector: Selector
  ) -> Bool {
    switch selector {
    case #selector(NSResponder.cancelOperation(_:)): chat?.hideFind()
    case #selector(NSResponder.insertNewline(_:)):
      chat?.stepFind(
        NSApp.currentEvent?.modifierFlags.contains(.shift) == true ? -1 : 1)
    default: return false
    }
    return true
  }

  func update(index: Int?, total: Int) {
    result = (index, total)
    let query = field.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
    let message = query.isEmpty ? "" : state == .loading ? "Searching…" : state == .failed
      ? "Search failed" : index.map { "\($0 + 1) of \(total)" } ?? "0 matches"
    let changed = count.stringValue != message
    if changed { needsLayout = true }
    count.stringValue = message
    previous.isEnabled = state == .ready && total > 0
    next.isEnabled = previous.isEnabled
    retry.isHidden = state != .failed
    if changed, window?.isKeyWindow == true, !message.isEmpty {
      NSAccessibility.post(
        element: field, notification: .announcementRequested,
        userInfo: [
          .announcement: count.stringValue, .priority: NSAccessibilityPriorityLevel.low.rawValue,
        ])
    }
  }

  func setState(_ value: TranscriptFindState) {
    state = value
    update(index: result.0, total: result.1)
    needsLayout = true
  }

  override func layout() {
    super.layout()
    arrangeFind(field, count, [close, next, previous, retry].filter { !$0.isHidden })
  }
}

extension Surface {
  static func findSize(in available: CGFloat) -> NSSize {
    let width = max(0, min(Measures.findWidth, available - 2 * Measures.findInset))
    return NSSize(width: width, height: width < Measures.findStackedWidth ? 64 : Measures.findHeight)
  }

  func arrangeFind(_ field: NSView, _ count: NSTextField, _ buttons: [NSView]) {
    let stacked = bounds.height > Measures.findHeight
    let row = stacked ? NSRect(x: 0, y: 28, width: bounds.width, height: 32)
      : NSRect(x: 0, y: 0, width: bounds.width, height: bounds.height)
    var right = row.width - 6
    for button in buttons {
      put(button, right - 26, row.midY - 13, 26, 26)
      right -= 28
    }
    let countWidth = count.stringValue.isEmpty ? 0
      : min(max(0, right - 8), ceil(count.intrinsicContentSize.width) + 4)
    let countHeight = ceil(count.fittingSize.height)
    put(count, right - countWidth - 4, floor(row.midY - countHeight / 2), countWidth, countHeight)
    let fieldHeight = ceil(field.fittingSize.height)
    if stacked {
      put(field, 8, 6, bounds.width - 16, fieldHeight)
    } else {
      put(field, 12, floor((bounds.height - fieldHeight) / 2), max(24, right - countWidth - 24), fieldHeight)
    }
  }
}

extension Conversation {
  func find(_ text: String) {
    guard let terminal = program?.terminal else { transcript.find(text); return }
    terminal.searchText = text
    if text.isEmpty { findBar.update(index: nil, total: 0) }
  }

  func stepFind(_ direction: Int) {
    if let terminal = program?.terminal { terminal.findNext(older: direction < 0) } else { transcript.stepMatch(direction) }
  }

  func showFind() {
    finding = true
    let name = program == nil ? "Find in chat" : "Find in terminal"
    findBar.field.placeholderString = name
    findBar.field.setAccessibilityLabel(name)
    if program != nil { findBar.setState(.ready) }
    program?.terminal.onFindStatus = { [weak self] in self?.findBar.update(index: $1 > 0 ? $0 - 1 : nil, total: $1) }
    transcript.matchChanged = { [weak self] in self?.findBar.update(index: $0, total: $1) }
    transcript.searchStateChanged = { [weak self] in self?.findBar.setState($0) }
    needsLayout = true
    layoutSubtreeIfNeeded()
    find(findBar.field.stringValue)
    window?.makeFirstResponder(findBar.field)
    findBar.field.selectText(nil)
    updateStopHint()
  }

  func hideFind() {
    guard finding else { return }
    finding = false
    findBar.removeFromSuperview()
    find("")
    needsLayout = true
    window?.makeFirstResponder(program?.terminal ?? editor)
    updateStopHint()
  }
}
