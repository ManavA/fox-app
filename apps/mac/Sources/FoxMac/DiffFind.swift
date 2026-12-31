import AppKit

final class DiffFindBar: Surface, NSTextFieldDelegate {
  let field = LiteralTextField()
  private let count: NSTextField
  private let previous, next, close: ActionButton
  private weak var diff: ChangesInlineDiff?
  private let hide: () -> Void

  init(_ diff: ChangesInlineDiff, style s: Style, hide: @escaping () -> Void) {
    self.diff = diff
    self.hide = hide
    count = s.label("", -2, s.muted)
    previous = s.button(NativeStrings.text("Previous match"), "chevron.up") { [weak diff] in diff?.stepMatch(-1) }
    next = s.button(NativeStrings.text("Next match"), "chevron.down") { [weak diff] in diff?.stepMatch(1) }
    close = s.button(NativeStrings.text("Close Find"), "xmark", hide)
    super.init(frame: .zero)
    paintChrome(s.panel, radius: s.corner(Measures.cardRadius), edge: s.line)
    for button in [previous, next, close] { button.setInteraction(hover: s.hover, pressed: s.pressed) }
    field.isBordered = false
    field.drawsBackground = false
    field.focusRingType = .none
    field.font = s.font(-1)
    field.textColor = s.text
    field.isEditable = true
    field.isSelectable = true
    field.delegate = self
    field.placeholderString = NativeStrings.text("Find in changes")
    field.setAccessibilityLabel(NativeStrings.text("Find in changes"))
    count.alignment = .right
    diff.matchChanged = { [weak self] in self?.update($0, $1) }
    update(nil, 0)
  }

  required init?(coder: NSCoder) { fatalError() }

  func controlTextDidChange(_ notification: Notification) {
    diff?.find((field.currentEditor() as? NSTextView)?.string ?? field.stringValue)
  }

  func control(_ control: NSControl, textView: NSTextView, doCommandBy selector: Selector) -> Bool {
    switch selector {
    case #selector(NSResponder.cancelOperation(_:)): hide()
    case #selector(NSResponder.insertNewline(_:)):
      diff?.stepMatch(NSApp.currentEvent?.modifierFlags.contains(.shift) == true ? -1 : 1)
    default: return false
    }
    return true
  }

  private func update(_ index: Int?, _ total: Int) {
    let words = diff?.query.isEmpty != false ? "" : index.map {
      NativeStrings.text("%1$@ of %2$@").replacingOccurrences(of: "%1$@", with: String($0 + 1))
        .replacingOccurrences(of: "%2$@", with: String(total))
    } ?? NativeStrings.text("0 matches")
    previous.isEnabled = total > 0
    next.isEnabled = total > 0
    guard count.stringValue != words else { return }
    count.stringValue = words
    needsLayout = true
    if window?.isKeyWindow == true, !words.isEmpty {
      NSAccessibility.post(element: field, notification: .announcementRequested, userInfo: [
        .announcement: words, .priority: NSAccessibilityPriorityLevel.low.rawValue,
      ])
    }
  }

  override func layout() {
    super.layout()
    arrangeFind(field, count, [close, next, previous])
  }
}

extension ChangesInlineDiff {
  struct Match: Equatable {
    let path: String
    let row: Int
    let old: Bool
    let range: NSRange
  }

  /// Looks through every loaded file, folded ones too, and goes to the first match from the place on screen.
  func find(_ words: String) {
    guard words != query else { return }
    query = words
    collectMatches()
    match = matches.isEmpty ? nil : matches.firstIndex(where: isBelowTop) ?? 0
    repaintCells()
    matchChanged?(match, matches.count)
    if match != nil { showMatch() }
  }

  func stepMatch(_ step: Int) {
    guard !matches.isEmpty else { return }
    match = ((match ?? (step > 0 ? -1 : 0)) + step + matches.count) % matches.count
    repaintCells()
    matchChanged?(match, matches.count)
    showMatch()
  }

  func collectMatches() {
    matches = []
    guard !query.isEmpty else { return }
    for file in visibleFiles {
      guard let patch = patches[file.path] else { continue }
      let text = rows(file.path, patch)
      for (index, row) in text.rows.enumerated() {
        for old in split ? [true, false] : [false] {
          guard let line = text.line(index, old: old), !(split && old && row.new?.kind == " ") else { continue }
          matches += ChatFind.ranges(in: line.text, query: query).map { Match(path: file.path, row: index, old: old, range: $0) }
        }
      }
    }
  }
}
