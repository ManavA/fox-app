import AppKit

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
      result.addAttributes(
        [
          .backgroundColor: color,
          .foregroundColor: active ? style.onAccent : NSColor(rgb: 0).readable(on: [color]),
        ], range: range)
      offset += 1
    }
    return result
  }
}

final class ChatFindBar: Surface, NSSearchFieldDelegate {
  weak var chat: Conversation?
  let field = NSSearchField()
  let count: NSTextField
  let previous, next, close: ActionButton

  init(_ chat: Conversation) {
    self.chat = chat
    let s = chat.s
    count = s.label("", -2, s.muted)
    previous = s.button("Previous match", "chevron.up") { [weak chat] in
      chat?.transcript.stepMatch(-1)
    }
    next = s.button("Next match", "chevron.down") { [weak chat] in chat?.transcript.stepMatch(1) }
    close = s.button("Close Find", "xmark") { [weak chat] in chat?.hideFind() }
    super.init(frame: .zero)
    paint(s.panel, 0, s.line)
    field.delegate = self
    field.sendsSearchStringImmediately = true
    field.placeholderString = "Find in chat"
    field.setAccessibilityLabel("Find in chat")
    count.alignment = .right
    update(index: nil, total: 0)
  }

  required init?(coder: NSCoder) { fatalError() }

  func controlTextDidChange(_ notification: Notification) {
    chat?.transcript.find(field.stringValue)
  }

  func control(
    _ control: NSControl, textView: NSTextView, doCommandBy selector: Selector
  ) -> Bool {
    switch selector {
    case #selector(NSResponder.cancelOperation(_:)): chat?.hideFind()
    case #selector(NSResponder.insertNewline(_:)):
      chat?.transcript.stepMatch(
        NSApp.currentEvent?.modifierFlags.contains(.shift) == true ? -1 : 1)
    default: return false
    }
    return true
  }

  func update(index: Int?, total: Int) {
    let query = field.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
    let message = query.isEmpty ? "" : index.map { "\($0 + 1) of \(total)" } ?? "0 matches"
    let changed = count.stringValue != message
    count.stringValue = message
    previous.isEnabled = total > 0
    next.isEnabled = total > 0
    if changed, window?.isKeyWindow == true, !message.isEmpty {
      NSAccessibility.post(
        element: field, notification: .announcementRequested,
        userInfo: [
          .announcement: count.stringValue, .priority: NSAccessibilityPriorityLevel.low.rawValue,
        ])
    }
  }

  override func layout() {
    super.layout()
    let width = min(420, bounds.width)
    let left = bounds.width - width
    put(field, left + 8, 6, max(20, width - 173), 26)
    put(count, bounds.width - 157, 10, 65, 20)
    for (index, button) in [previous, next, close].enumerated() {
      put(button, bounds.width - 89 + CGFloat(index * 27), 5, 26, 27)
    }
  }
}

extension Conversation {
  func showFind() {
    finding = true
    transcript.matchChanged = { [weak self] in self?.findBar.update(index: $0, total: $1) }
    needsLayout = true
    layoutSubtreeIfNeeded()
    transcript.find(findBar.field.stringValue)
    window?.makeFirstResponder(findBar.field)
    findBar.field.selectText(nil)
  }

  func hideFind() {
    guard finding else { return }
    finding = false
    findBar.removeFromSuperview()
    transcript.find("")
    needsLayout = true
    window?.makeFirstResponder(editor)
  }
}
