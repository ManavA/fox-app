import AppKit
import FoxKit

/// A saved comment under its line. A click edits it, the bin shows under the pointer.
final class DiffCommentCard: Surface {
  private let words: NSTextField
  private let bin: ActionButton
  private let edit: () -> Void
  private var area: NSTrackingArea?

  init(_ text: String, style: Style, edit: @escaping () -> Void, remove: @escaping () -> Void) {
    self.edit = edit
    words = Self.label(text, style)
    bin = style.button(NativeStrings.text("Delete comment"), "trash", remove)
    super.init(frame: .zero)
    paint(style.canvas.mixed(toward: style.text, amount: 0.05), style.corner(8), style.line)
    bin.contentTintColor = style.muted
    bin.alphaValue = 0
    subviews = [words, bin]
    toolTip = NativeStrings.text("Edit comment")
    setAccessibilityElement(true)
    setAccessibilityRole(.button)
    setAccessibilityLabel(text)
    setAccessibilityHelp(NativeStrings.text("Edit comment"))
    setAccessibilityCustomActions([.init(name: NativeStrings.text("Delete comment")) { remove(); return true }])
  }

  required init?(coder: NSCoder) { fatalError() }

  static func label(_ text: String, _ style: Style) -> NSTextField {
    let label = style.label(text, -1, style.text)
    label.maximumNumberOfLines = 0
    label.lineBreakMode = .byWordWrapping
    return label
  }

  static func height(_ text: String, width: CGFloat, style: Style) -> CGFloat {
    let size = label(text, style).cell?.cellSize(forBounds: NSRect(x: 0, y: 0, width: max(1, width - 50),
      height: .greatestFiniteMagnitude))
    return max(32, ceil(size?.height ?? 16) + 14) + 8
  }

  override func layout() {
    super.layout()
    put(words, 12, 7, max(1, bounds.width - 50), bounds.height - 14)
    put(bin, bounds.width - 32, 3, 26, 26)
  }

  override func hitTest(_ point: NSPoint) -> NSView? {
    guard let hit = super.hitTest(point) else { return nil }
    return hit === bin ? bin : self
  }
  override func mouseUp(with event: NSEvent) { edit() }
  override func accessibilityPerformPress() -> Bool { edit(); return true }

  override func updateTrackingAreas() {
    super.updateTrackingAreas()
    if let area { removeTrackingArea(area) }
    let made = NSTrackingArea(rect: bounds, options: [.mouseEnteredAndExited, .activeInKeyWindow], owner: self)
    addTrackingArea(made)
    area = made
  }
  override func mouseEntered(with event: NSEvent) { bin.alphaValue = 1 }
  override func mouseExited(with event: NSEvent) { bin.alphaValue = 0 }
}

/// The field under the chosen lines. Return saves, Shift-Return breaks the line, Escape closes.
final class DiffCommentEditor: Surface, NSTextViewDelegate {
  let text = NSTextView()
  private let scroll = OverlayScroll()
  private let hint: NSTextField
  private let other: SoftButton?
  private let style: Style
  var save: ((String) -> Void)?
  var cancel: (() -> Void)?
  var grew: (() -> Void)?

  init(_ style: Style, label: String, other: (title: String, run: (String) -> Void)?) {
    self.style = style
    hint = style.label(NativeStrings.text("Add a comment"), -1, style.muted)
    let field = text
    self.other = other.map { value in
      SoftButton(value.title, .second, style: style, height: 24) { [weak field] in if let field { value.run(field.string) } }
    }
    super.init(frame: .zero)
    paint(style.canvas, style.corner(8), style.accent)
    text.delegate = self
    text.font = style.font(-1)
    text.textColor = style.text
    text.insertionPointColor = style.text
    text.drawsBackground = false
    text.isRichText = false
    text.allowsUndo = true
    text.textContainerInset = NSSize(width: 0, height: 2)
    text.textContainer?.lineFragmentPadding = 0
    text.textContainer?.widthTracksTextView = true
    text.isVerticallyResizable = true
    text.autoresizingMask = .width
    text.setAccessibilityLabel(label)
    scroll.drawsBackground = false
    scroll.hasVerticalScroller = true
    scroll.documentView = text
    hint.setAccessibilityElement(false)
    subviews = [scroll, hint] + [self.other].compactMap { $0 }
  }

  required init?(coder: NSCoder) { fatalError() }

  var value: String {
    get { text.string }
    set { text.string = newValue; hint.isHidden = !newValue.isEmpty }
  }

  func height(for width: CGFloat) -> CGFloat {
    let font = style.font(-1), line = ceil(font.ascender - font.descender + font.leading)
    let used = (text.string.isEmpty ? " " : text.string + (text.string.hasSuffix("\n") ? " " : "")) as NSString
    let tall = used.boundingRect(with: NSSize(width: max(1, width - 24), height: .greatestFiniteMagnitude),
      options: [.usesLineFragmentOrigin, .usesFontLeading], attributes: [.font: font]).height
    return min(line * 6, max(line, ceil(tall))) + 18 + (other == nil ? 0 : 30) + 8
  }

  override func layout() {
    super.layout()
    let foot: CGFloat = other == nil ? 0 : 30
    put(scroll, 12, 7, max(1, bounds.width - 24), max(1, bounds.height - 14 - foot))
    text.frame.size.width = scroll.contentSize.width
    put(hint, 12, 9, bounds.width - 24, ceil(hint.intrinsicContentSize.height))
    if let other {
      let wide = other.intrinsicContentSize.width
      put(other, bounds.width - wide - 8, bounds.height - 31, wide, 24)
    }
  }

  func textDidChange(_ notification: Notification) {
    hint.isHidden = !text.string.isEmpty
    grew?()
  }

  func textView(_ textView: NSTextView, doCommandBy selector: Selector) -> Bool {
    switch selector {
    case #selector(NSResponder.insertNewline(_:)):
      if NSApp.currentEvent?.modifierFlags.contains(.shift) == true { textView.insertNewlineIgnoringFieldEditor(nil) } else {
        let words = text.string.trimmingCharacters(in: .whitespacesAndNewlines)
        if words.isEmpty { cancel?() } else { save?(words) }
      }
    case #selector(NSResponder.cancelOperation(_:)): cancel?()
    default: return false
    }
    return true
  }
}

extension ChangesInlineDiff {
  struct Writing {
    let path: String
    let oldSide: Bool
    let range: ClosedRange<Int>
    let lines: [Line]
    let editing: Attachment?
    let view: DiffCommentEditor
    var anchor: String { (oldSide ? "-" : "+") + String(range.upperBound) }
  }

  struct Grip {
    let path: String
    let oldSide: Bool
    let start: Int
    var end: Int
    var range: ClosedRange<Int> { min(start, end)...max(start, end) }
  }

  func beginRange(_ path: String, oldSide: Bool, line: Int, extends: Bool) {
    let start = extends && lastLine?.path == path && lastLine?.oldSide == oldSide ? lastLine?.line ?? line : line
    grip = Grip(path: path, oldSide: oldSide, start: start, end: line)
    markCells()
  }

  /// The nearest line of the same side and file between the pointer and the first line.
  func dragRange(to y: CGFloat) {
    guard var held = grip, !items.isEmpty else { return }
    func number(_ index: Int) -> Int? {
      guard case .code(let text, let row) = items[index], text.path == held.path else { return nil }
      let line = text.line(row, old: held.oldSide)
      return held.oldSide ? line?.old : line?.new
    }
    guard let first = items.indices.first(where: { number($0) == held.start }) else { return }
    var index = rowIndex(at: y)
    while index != first, number(index) == nil { index += index > first ? -1 : 1 }
    guard let end = number(index), end != held.end else { return }
    held.end = end
    grip = held
    markCells()
  }

  func endRange() {
    guard let held = grip else { return }
    grip = nil
    lastLine = (held.path, held.oldSide, held.end)
    write(held.path, oldSide: held.oldSide, range: held.range)
  }

  func isMarked(_ path: String, oldSide: Bool, _ line: Int?) -> Bool {
    guard let line else { return false }
    if let grip { return grip.path == path && grip.oldSide == oldSide && grip.range.contains(line) }
    if let writing { return writing.path == path && writing.oldSide == oldSide && writing.range.contains(line) }
    return false
  }

  func write(_ path: String, oldSide: Bool, range: ClosedRange<Int>, editing: Attachment? = nil) {
    guard let excerpt = excerpt(path) else { return }
    let lines = excerpt.filter { (oldSide ? $0.old : $0.new).map(range.contains) ?? false }
    let carried = editing == nil && writing?.editing == nil ? writing?.view.value ?? "" : ""
    closeWriting()
    let label = NativeStrings.text(range.count == 1 ? "Comment on line %@" : "Comment on lines %@")
      .replacingOccurrences(of: "%@", with: range.count == 1 ? "\(range.lowerBound)" : "\(range.lowerBound)-\(range.upperBound)")
    let agent = agentComment.map { act in
      (title: NativeStrings.text("Add to agent"), run: { [weak self] (words: String) in
        if act(path, oldSide, lines, words) { self?.closeWriting() }
      })
    }
    let view = DiffCommentEditor(style, label: label, other: agent)
    let key = path + (oldSide ? "-" : "+") + String(range.upperBound)
    view.value = editing?.terminalContext?.text ?? (carried.isEmpty ? unsaved.removeValue(forKey: key) ?? "" : carried)
    writing = Writing(path: path, oldSide: oldSide, range: range, lines: lines, editing: editing, view: view)
    view.grew = { [weak self] in self?.needsLayout = true }
    view.cancel = { [weak self, weak view] in
      if editing == nil, let words = view?.value, !words.isEmpty { self?.unsaved[key] = words }
      self?.closeWriting()
    }
    view.save = { [weak self] in self?.save($0) }
    needsLayout = true
    layoutSubtreeIfNeeded()
    showWriting()
    window?.makeFirstResponder(view.text)
    view.text.setSelectedRange(NSRange(location: (view.value as NSString).length, length: 0))
  }

  private func save(_ words: String) {
    guard let writing else { return }
    if let lineComment {
      guard lineComment(writing.path, writing.oldSide, writing.lines, words) else { return }
    } else {
      if let old = writing.editing?.terminalContext, let path = old.filePath {
        let note = TerminalMessageContext.Record(reviewSection: old.sectionId ?? "branch", title: old.sectionTitle ?? "Branch",
          path: path, indices: (old.startIndex ?? 0)...max(old.startIndex ?? 0, old.endIndex ?? 0),
          rangeLabel: old.rangeLabel ?? "", label: old.label, text: words, diff: old.diff ?? "")
        guard addComment?(Attachment(name: note.label, terminalContext: note)) == true else { return }
        if let editing = writing.editing { deleteComment?(editing) }
      } else {
        guard let note = Self.commentAttachment(path: writing.path, oldSide: writing.oldSide, range: writing.range,
          text: words, lines: writing.lines, section: commentSection?() ?? ("branch", "Branch")), addComment?(note) == true
        else { return }
      }
    }
    closeWriting()
  }

  func closeWriting() {
    guard let view = writing?.view else { return }
    writing = nil
    let held = (window?.firstResponder as? NSView)?.isDescendant(of: view) == true
    view.removeFromSuperview()
    if held { window?.makeFirstResponder(self) }
    needsLayout = true
  }

  /// Opens a saved comment again.
  func edit(_ note: Attachment) {
    guard let context = note.terminalContext, let path = context.filePath, let label = context.rangeLabel else { return }
    let ends = label.components(separatedBy: " to ").compactMap { Int($0.dropFirst()) }
    guard let first = ends.first, let last = ends.last, first <= last else { return }
    write(path, oldSide: label.hasPrefix("-"), range: first...last, editing: note)
  }
}
