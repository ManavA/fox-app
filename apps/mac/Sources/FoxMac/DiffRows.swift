import AppKit
import FoxKit

/// One file of a diff, cut into rows. Colours and wrapped heights are worked out when a row is first shown.
@MainActor final class DiffFileRows {
  typealias Line = ChangesInlineDiff.Line

  struct Key: Equatable {
    let patch: String
    let hidesWhitespace, split, gaps: Bool
    let opened: Set<Int>
    let source: Int
  }

  struct Row {
    let old, new: Line?
    let oldSide: Bool
    let partner: Line?
  }

  enum Part { case row(Int), gap(start: Int, count: Int, open: Bool) }

  let key: Key
  let path: String
  private(set) var rows = [Row]()
  private(set) var parts = [Part]()
  private(set) var longest = 0
  let gutter: CGFloat
  private var syntax: DiffSyntax
  private var columns = [Int32]()
  private var coloured = [Int: NSAttributedString]()
  private var heights = [Int: CGFloat]()
  private var heightCount = 0
  private let language: String
  let excerpt: [Line]

  init(path: String, key: Key, source: [Int: String]?) {
    self.path = path
    self.key = key
    language = Style.highlightLanguage(forPath: path)
    let all = ChangesInlineDiff.numberedLines(key.patch, hideWhitespace: false)
    syntax = DiffSyntax(all)
    let lines = key.hidesWhitespace ? ChangesInlineDiff.numberedLines(key.patch, hideWhitespace: true) : all
    excerpt = lines
    let widest = lines.reduce(0) { max($0, $1.old ?? 0, $1.new ?? 0) }
    gutter = max(lines.allSatisfy { $0.kind == "+" } ? 41 : 33, 18 + CGFloat(String(widest).count * 8))
    let shown = Dictionary(grouping: lines, by: \.hunk)
    var next = (old: 1, new: 1), index = 0
    func gap(_ count: Int, position: Int) {
      guard key.gaps, count > 0 else { return }
      let open = key.opened.contains(next.new)
      parts.append(.gap(start: next.new, count: count, open: open))
      guard open, let source else { return }
      for offset in 0..<count {
        guard let text = source[next.new + offset] else { continue }
        let line = Line(kind: " ", old: next.old + offset, new: next.new + offset, text: text, hunk: -1, position: position)
        add(Row(old: line, new: line, oldSide: false, partner: nil))
      }
    }
    while index < all.count {
      let hunk = all[index].hunk
      var end = index, first = (old: Int?.none, new: Int?.none), last = (old: Int?.none, new: Int?.none)
      while end < all.count, all[end].hunk == hunk {
        if let old = all[end].old { first.old = first.old ?? old; last.old = old }
        if let new = all[end].new { first.new = first.new ?? new; last.new = new }
        end += 1
      }
      gap(first.new.map { $0 - next.new } ?? first.old.map { $0 - next.old } ?? 0, position: all[index].position)
      if let old = last.old { next.old = old + 1 } else if let new = first.new { next.old += new - next.new }
      if let new = last.new { next.new = new + 1 }
      add(shown[hunk] ?? [])
      index = end
    }
    if let last = source?.keys.max(), last >= next.new { gap(last - next.new + 1, position: all.count) }
  }

  private func add(_ lines: [Line]) {
    if key.split {
      for row in ChangesInlineDiff.splitRows(lines) {
        add(Row(old: row.old, new: row.new, oldSide: true, partner: nil))
      }
      return
    }
    var index = 0
    while index < lines.count {
      guard lines[index].kind != " " else {
        add(Row(old: nil, new: lines[index], oldSide: false, partner: nil))
        index += 1
        continue
      }
      let start = index
      while index < lines.count, lines[index].kind != " " { index += 1 }
      let block = lines[start..<index]
      var partners = [Int: Line]()
      for pair in ChangesInlineDiff.splitRows(Array(block)) {
        guard let old = pair.old, let new = pair.new else { continue }
        partners[old.position] = new
        partners[new.position] = old
      }
      for line in block {
        let removed = line.kind == "-"
        add(Row(old: removed ? line : nil, new: removed ? nil : line, oldSide: removed, partner: partners[line.position]))
      }
    }
  }

  private func add(_ row: Row) {
    parts.append(.row(rows.count))
    rows.append(row)
    let count = max(Self.columns(row.old?.text), Self.columns(row.new?.text))
    longest = max(longest, abs(count))
    columns.append(Int32(clamping: count))
  }

  /// Columns of a plain line; a negative number when only the text system knows the width.
  private static func columns(_ text: String?) -> Int {
    guard let text else { return 0 }
    var plain = true, count = 0
    for byte in text.utf8 {
      if byte > 126 || byte < 32 { plain = false }
      if byte & 0xC0 != 0x80 { count += byte == 9 ? 4 : 1 }
    }
    return plain ? count : -count
  }

  func line(_ row: Int, old: Bool) -> Line? {
    let value = rows[row]
    return key.split ? (old ? value.old : value.new) : value.new ?? value.old
  }

  /// `true` when the height of the row has to be measured once it is on screen.
  func isEstimate(_ row: Int, fitting count: Int) -> Bool {
    heights[row] == nil && (columns[row] < 0 || columns[row] > count)
  }

  func height(_ row: Int, fitting count: Int) -> CGFloat {
    if heightCount != count { heightCount = count; heights.removeAll(keepingCapacity: true) }
    let wide = Int(abs(columns[row]))
    if wide <= count { return heights.isEmpty ? 20 : heights[row] ?? 20 }
    if let known = heights[row] { return known }
    return 20 * CGFloat(max(Self.lines(rows[row].old?.text, count), Self.lines(rows[row].new?.text, count)))
  }

  func setHeight(_ height: CGFloat, of row: Int) { heights[row] = height }

  static func lines(_ text: String?, _ count: Int) -> Int {
    guard let text, count > 0 else { return 1 }
    var lines = 1, start = 0, space = -1, index = 0
    for byte in text.utf8 {
      if byte == 32 { space = index } else if index - start >= count {
        start = space >= start ? space + 1 : index
        lines += 1
      }
      index += 1
    }
    return lines
  }

  func forgetColours() {
    coloured.removeAll()
    heights.removeAll()
    syntax.reset()
  }

  func text(_ row: Int, old: Bool, style: Style, wraps: Bool) -> NSAttributedString {
    let slot = row * 2 + (old ? 1 : 0)
    if let known = coloured[slot] { return known }
    guard let line = line(row, old: old) else { return NSAttributedString() }
    let value = NSMutableAttributedString(attributedString:
      syntax.text(line, before: key.split ? old : line.kind == "-", style: style, language: language))
    let paragraph = NSMutableParagraphStyle()
    paragraph.minimumLineHeight = 20
    paragraph.maximumLineHeight = 20
    paragraph.lineBreakMode = wraps ? .byWordWrapping : .byClipping
    value.addAttributes([.font: style.font(-2, mono: true), .paragraphStyle: paragraph],
      range: NSRange(location: 0, length: value.length))
    let removed = line.kind == "-"
    let partner = key.split ? (removed ? rows[row].new : rows[row].old) : rows[row].partner
    if line.kind != " ", let partner, partner.kind != " ",
      let marks = ChangesInlineDiff.wordMarks(removed ? line.text : partner.text, removed ? partner.text : line.text)
    {
      let mark = removed ? marks.old : marks.new
      if mark.length > 0, NSMaxRange(mark) <= value.length {
        value.addAttribute(.backgroundColor,
          value: (removed ? style.codeRemoved : style.codeAdded).withAlphaComponent(0.17), range: mark)
      }
    }
    coloured[slot] = value
    return value
  }
}

/// Each side of a hunk has its own comments and strings. Keep one hunk per side
/// in memory while scrolling, and leave undisplayed hunks uncoloured.
@MainActor struct DiffSyntax {
  private typealias Hunk = (number: Int, value: NSAttributedString, ranges: [Int: NSRange])
  private let lines: [Int: [ChangesInlineDiff.Line]]
  private var old, new: Hunk?

  init(_ lines: [ChangesInlineDiff.Line]) {
    self.lines = Dictionary(grouping: lines, by: \.hunk)
  }

  mutating func reset() { old = nil; new = nil }

  mutating func text(_ line: ChangesInlineDiff.Line, before: Bool, style: Style, language: String)
    -> NSAttributedString {
    let cached = before ? old : new
    if cached?.number != line.hunk, let group = lines[line.hunk] {
      var source = ""
      var ranges = [Int: NSRange]()
      var offset = 0
      for row in group where before ? row.old != nil : row.new != nil {
        let text = row.text.monospacedTextPresentation
        let length = text.utf16.count
        // Bound the work needed before the first row of an unusually large hunk can draw.
        if offset + length > 250_000 { break }
        ranges[row.position] = NSRange(location: offset, length: length)
        source += text + "\n"
        offset += length + 1
      }
      let hunk = (line.hunk, style.highlight(source, language: language), ranges)
      if before { old = hunk } else { new = hunk }
    }
    if let hunk = before ? old : new, hunk.number == line.hunk,
      let range = hunk.ranges[line.position], NSMaxRange(range) <= hunk.value.length {
      return hunk.value.attributedSubstring(from: range)
    }
    return style.highlight(line.text, language: language)
  }
}

/// The rows on screen in reading order, so VoiceOver does not follow the order of reuse.
final class DiffDocument: Surface {
  override func accessibilityChildren() -> [Any]? {
    subviews.filter { !$0.isHidden }.sorted {
      $0.frame.minY == $1.frame.minY ? $0.frame.minX < $1.frame.minX : $0.frame.minY < $1.frame.minY
    }.flatMap { NSAccessibility.unignoredChildren(from: [$0]) }
  }
}

/// One line of code. The view is used again for other lines while the diff scrolls.
final class DiffCell: Surface {
  private var fill = NSColor.clear, gutterColor = NSColor.clear
  private var gutter: CGFloat = 0
  private var mark: NSColor?
  private var diagnostic: NSAttributedString?
  private var removed = false
  private(set) var number: NSAttributedString?
  private static let numbers = {
    let paragraph = NSMutableParagraphStyle()
    paragraph.minimumLineHeight = 20
    paragraph.maximumLineHeight = 20
    paragraph.alignment = .right
    return paragraph
  }()
  private let text = MaskingLabel(labelWithString: "")
  private(set) var plus: DiffCommentButton?
  weak var owner: ChangesInlineDiff?
  var grab: ((Bool) -> Void)?
  var marked: NSColor? { didSet { if marked != oldValue { needsDisplay = true } } }

  init() {
    super.init(frame: .zero)
    text.isSelectable = true
    addSubview(text)
  }

  required init?(coder: NSCoder) { fatalError() }

  func show(_ line: ChangesInlineDiff.Line?, oldSide: Bool, text value: NSAttributedString, gutter: CGFloat,
    wraps: Bool, style: Style, problem: CapturedDiagnostic.Severity? = nil)
  {
    diagnostic = problem?.symbol(style)
    self.gutter = line == nil ? 0 : gutter
    if text.currentEditor() != nil { window?.makeFirstResponder(nil) }
    text.isHidden = line == nil
    plus?.isHidden = true
    grab = nil
    marked = nil
    needsDisplay = true
    guard let line else {
      number = nil
      fill = style.raised.withAlphaComponent(0.28)
      mark = nil
      return
    }
    let tint = line.kind == "+" ? style.codeAdded : line.kind == "-" ? style.codeRemoved : style.muted
    let changed = line.kind != " "
    fill = changed ? tint.withAlphaComponent(0.065) : .clear
    gutterColor = style.canvas.withAlphaComponent(0.38)
    mark = changed ? tint : nil
    removed = line.kind == "-"
    let place = (oldSide ? line.old : line.new).map(String.init) ?? ""
    number = NSAttributedString(string: place,
      attributes: [.font: style.font(-2, mono: true), .foregroundColor: tint, .paragraphStyle: Self.numbers])
    text.setAccessibilityLabel(problem.map { $0.symbolText + " " + place } ?? place)
    text.maximumNumberOfLines = wraps ? 0 : 1
    text.lineBreakMode = wraps ? .byWordWrapping : .byClipping
    text.attributedStringValue = value
  }

  func comments(style: Style, id: String, title: String, _ run: @escaping () -> Void) {
    let button = plus ?? DiffCommentButton()
    plus = button
    button.isHidden = false
    button.use(style)
    button.run = run
    button.identifier = .init(id)
    button.setAccessibilityLabel(title)
    if button.superview == nil { addSubview(button) }
  }

  override func hitTest(_ point: NSPoint) -> NSView? {
    let hit = super.hitTest(point)
    return hit != nil && grab != nil && convert(point, from: superview).x < gutter + 10 ? self : hit
  }
  override func mouseDown(with event: NSEvent) {
    guard let grab, convert(event.locationInWindow, from: nil).x < gutter + 10 else { return super.mouseDown(with: event) }
    grab(event.modifierFlags.contains(.shift))
  }
  override func mouseDragged(with event: NSEvent) {
    guard let owner, owner.grip != nil else { return super.mouseDragged(with: event) }
    owner.doc.autoscroll(with: event)
    owner.dragRange(to: owner.doc.convert(event.locationInWindow, from: nil).y)
  }
  override func mouseUp(with event: NSEvent) {
    guard let owner, owner.grip != nil else { return super.mouseUp(with: event) }
    owner.endRange()
  }

  func measured(_ width: CGFloat) -> CGFloat {
    guard !text.isHidden else { return 20 }
    return max(20, ceil(text.cell?.cellSize(forBounds: NSRect(x: 0, y: 0, width: max(1, width - gutter - 12),
      height: .greatestFiniteMagnitude)).height ?? 20))
  }

  func place(_ x: CGFloat, _ y: CGFloat, _ width: CGFloat, _ height: CGFloat) {
    let rect = NSRect(x: x, y: y, width: width, height: height)
    if frame != rect { frame = rect }
    put(text, gutter + 8, 0, max(1, width - gutter - 12), height)
    if let plus { put(plus, gutter - 10, 0, 20, 20) }
  }

  override func draw(_ dirtyRect: NSRect) {
    fill.setFill()
    dirtyRect.intersection(bounds).fill(using: .sourceOver)
    if let marked { marked.setFill(); dirtyRect.intersection(bounds).fill(using: .sourceOver) }
    number?.draw(in: NSRect(x: 4, y: 0, width: gutter - 13, height: 20))
    if let diagnostic {
      diagnostic.draw(at: NSPoint(x: gutter - 6, y: (20 - diagnostic.size().height) / 2))
    }
    guard let mark else { return }
    gutterColor.setFill()
    NSRect(x: gutter - 2, y: 0, width: 2, height: bounds.height).fill()
    mark.setFill()
    guard removed else { NSRect(x: 0, y: 0, width: 4, height: bounds.height).fill(); return }
    for y in stride(from: CGFloat.zero, to: bounds.height, by: 2) { NSRect(x: 0, y: y, width: 4, height: 1).fill() }
  }
}

final class DiffCommentButton: ActionButton {
  private var style: Style?

  init() {
    super.init(frame: .zero)
    target = self
    action = #selector(invoke)
    image = NSImage(systemSymbolName: "plus", accessibilityDescription: nil)
    imagePosition = .imageOnly
    isBordered = false
    contentTintColor = .clear
    interaction = { [weak self] hover, pressed in self?.feel(hover || pressed) }
  }

  required init?(coder: NSCoder) { fatalError() }

  func use(_ style: Style) {
    self.style = style
    feel(false)
  }

  private func feel(_ active: Bool) {
    guard let style else { return }
    contentTintColor = active ? style.onAccent : .clear
    paint(active ? style.accent : .clear, style.corner(4))
  }
}

/// The line with the name of a file, its counts and, while a commit is written, the box that takes it in.
final class DiffFileHeader: Surface {
  struct Look: Equatable {
    let open, picking, taken, discards: Bool
    let added, removed: Int
    let marker: String
  }

  let look: Look
  private let expand, name, copy: ActionButton
  private let sign: NSView
  private let added, removed: NSTextField
  private let gone: NSTextField?
  var accessory: PageFlow? {
    didSet {
      guard oldValue !== accessory else { return }
      oldValue?.removeFromSuperview()
      if let accessory { addSubview(accessory) }
    }
  }

  init(_ file: ChangesInlineDiff.File, _ look: Look, style: Style, owner: ChangesInlineDiff) {
    self.look = look
    let path = file.path
    expand = style.button(path, look.open ? "chevron.down" : "chevron.right") { [weak owner] in owner?.toggle(path) }
    expand.setAccessibilityLabel(path + (look.open ? ", expanded" : ", collapsed"))
    expand.contentTintColor = style.muted
    added = style.label("+\(look.added)", -3, style.codeAdded)
    removed = style.label("-\(look.removed)", -3, style.codeRemoved)
    for label in [added, removed] {
      label.font = style.font(-3, mono: true)
      label.alignment = .right
    }
    name = style.button(path) { [weak owner] in owner?.openFile?(path) }
    name.attributedTitle = NSAttributedString(string: path, attributes: [
      .font: style.font(-2), .foregroundColor: style.text,
    ])
    name.alignment = .left
    name.lineBreakMode = .byTruncatingMiddle
    copy = style.button("Copy file path", "square.on.square") {}
    copy.contentTintColor = style.muted
    let symbol = copy.image?.withSymbolConfiguration(.init(pointSize: 12, weight: .regular))
    copy.image = symbol
    if look.picking {
      let box = PickBox(look.taken) { [weak owner] in owner?.pick(path, $0) }
      box.setAccessibilityLabel(NativeStrings.text("Commit %@").replacingOccurrences(of: "%@", with: path))
      sign = box
    } else {
      let icon = NSImageView(image: NSImage(systemSymbolName: look.marker, accessibilityDescription: nil)?
        .withSymbolConfiguration(.init(pointSize: 16, weight: .regular)) ?? NSImage())
      icon.contentTintColor = look.marker == "plus.square" ? style.codeAdded
        : look.marker == "minus.square" ? style.codeRemoved : style.blue
      sign = icon
    }
    gone = look.marker == "minus.square" ? style.label(NativeStrings.text("Deleted"), -2, style.muted) : nil
    super.init(frame: .zero)
    subviews = [expand, sign, name, copy, added, removed] + (gone.map { [$0] } ?? [])
    copy.run = { [weak owner, weak copy] in
      guard let owner, let copy else { return }
      NSPasteboard.general.clearContents()
      guard NSPasteboard.general.setString(owner.clipboardPath?(path) ?? path, forType: .string) else { return }
      copy.setAccessibilityLabel("Copied")
      copy.toolTip = "Copied"
      copy.contentTintColor = style.green
      copy.image = NSImage(systemSymbolName: "checkmark", accessibilityDescription: nil)?
        .withSymbolConfiguration(.init(pointSize: 12, weight: .regular))
      Task { [weak copy] in
        try? await Task.sleep(for: .seconds(1.2))
        copy?.setAccessibilityLabel("Copy file path")
        copy?.toolTip = "Copy path"
        copy?.image = symbol
        copy?.contentTintColor = style.muted
      }
    }
    let actions = NSMenu()
    actions.chatAction("Copy file path") { [weak copy] in copy?.run?() }
    if look.discards {
      actions.addItem(.separator())
      actions.chatAction(NativeStrings.text("Discard changes to %@")
        .replacingOccurrences(of: "%@", with: (path as NSString).lastPathComponent)) { [weak owner] in owner?.discard?(path) }
    }
    menu = actions
    name.menu = actions
  }

  required init?(coder: NSCoder) { fatalError() }

  func place(_ y: CGFloat, _ width: CGFloat) {
    let rect = NSRect(x: 0, y: y, width: width, height: 32)
    if frame != rect { frame = rect }
    let extra = accessory.map { $0.items.reduce(CGFloat(0)) { $0 + $1.intrinsicContentSize.width + 6 } } ?? 0
    let word = gone.map { ceil($0.intrinsicContentSize.width) + 8 } ?? 0
    let edge = max(80, min(width - 112 - extra - word, 61 + ceil(name.intrinsicContentSize.width)))
    put(expand, 3, 0, 27, 32)
    put(sign, 34, 8, 16, 16)
    put(name, 56, 4, max(0, edge - 56), 24)
    if let gone { put(gone, edge, floor((32 - ceil(gone.intrinsicContentSize.height)) / 2), word, ceil(gone.intrinsicContentSize.height)) }
    put(copy, edge + word, 4, 24, 24)
    if let accessory { put(accessory, width - 87 - extra, 2, extra, 28) }
    put(added, width - 87, 7, 35, 18)
    put(removed, width - 47, 7, 35, 18)
  }
}

private final class PickBox: NSButton {
  private let changed: (Bool) -> Void

  init(_ on: Bool, changed: @escaping (Bool) -> Void) {
    self.changed = changed
    super.init(frame: .zero)
    setButtonType(.switch)
    title = ""
    controlSize = .small
    state = on ? .on : .off
    target = self
    action = #selector(flip)
  }

  required init?(coder: NSCoder) { fatalError() }

  override var acceptsFirstResponder: Bool { false }

  @objc private func flip() { changed(state == .on) }
}
