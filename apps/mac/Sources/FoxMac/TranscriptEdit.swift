import AppKit
import FoxKit

/// A change shown in the chat, drawn like a line of the Changes panel.
@MainActor final class TranscriptEdit: Surface {
  static let shownLines = 12
  private let text = TranscriptText()
  private var bars = [(range: NSRange, color: NSColor)]()

  init(_ patch: String, path: String, style s: Style, width: CGFloat, allLines: Bool,
    decorate: (NSAttributedString, NSTextView) -> NSAttributedString, showAll: @escaping () -> Void) {
    super.init(frame: .zero)
    text.chipRadius = s.corner(Measures.highlightRadius)
    let every = ChangesInlineDiff.numberedLines(patch, hideWhitespace: false)
    let cut = !allLines && every.count > Self.shownLines
    let lines = cut ? Array(every.prefix(Self.shownLines)) : every
    var marks = [Int: NSRange]()
    for row in ChangesInlineDiff.splitRows(lines) {
      guard let old = row.old, let new = row.new, old.kind == "-", new.kind == "+",
        let range = ChangesInlineDiff.wordMarks(old.text, new.text) else { continue }
      marks[old.position] = range.old
      marks[new.position] = range.new
    }
    let language = Style.highlightLanguage(forPath: path)
    var syntax = DiffSyntax(cut ? lines : every)
    let digits = max(3, String(lines.compactMap { $0.new ?? $0.old }.max() ?? 0).count)
    let face = s.font(-2, mono: true)
    let cell = ("0" as NSString).size(withAttributes: [.font: face]).width
    let paragraph = NSMutableParagraphStyle()
    paragraph.minimumLineHeight = 20
    paragraph.maximumLineHeight = 20
    paragraph.headIndent = cell * CGFloat(digits + 2)
    paragraph.lineBreakMode = .byCharWrapping
    let value = NSMutableAttributedString()
    for (index, line) in lines.enumerated() {
      let tint = line.kind == "+" ? s.codeAdded : line.kind == "-" ? s.codeRemoved : nil
      let number = (line.kind == "-" ? line.old : line.new).map(String.init) ?? ""
      let start = value.length
      value.append(NSAttributedString(string: String(repeating: " ", count: max(0, digits - number.count)) + number + "  ",
        attributes: [.font: face, .foregroundColor: tint ?? s.muted]))
      let words = NSMutableAttributedString(attributedString:
        syntax.text(line, before: line.kind == "-", style: s, language: language))
      words.addAttribute(.font, value: face, range: NSRange(location: 0, length: words.length))
      if let tint, let mark = marks[line.position], mark.length > 0, NSMaxRange(mark) <= words.length {
        words.addAttribute(.backgroundColor, value: tint.withAlphaComponent(0.2), range: mark)
      }
      value.append(words)
      if let tint { bars.append((NSRange(location: start, length: max(1, value.length - start)), tint)) }
      if index < lines.count - 1 { value.append(NSAttributedString(string: "\n", attributes: [.font: face])) }
    }
    value.addAttribute(.paragraphStyle, value: paragraph, range: NSRange(location: 0, length: value.length))
    text.setAccessibilityLabel(NativeStrings.text("Changes"))
    let height = text.bind(decorate(value, text), width: max(1, width - 14))
    drawBars(width)
    put(text, 10, 0, width - 14, height)
    var y = height
    if cut {
      let more = SoftButton(NativeStrings.text("Show %@ more lines", String(every.count - lines.count)), .plain, style: s,
        height: 24, action: showAll)
      put(more, 6, y + 2, ceil(more.intrinsicContentSize.width), 24)
      y += 26
    }
    frame.size = NSSize(width: width, height: y)
  }

  required init?(coder: NSCoder) { fatalError() }

  private func drawBars(_ width: CGFloat) {
    guard let manager = text.layoutManager, let container = text.textContainer else { return }
    for bar in bars {
      let place = manager.boundingRect(forGlyphRange: manager.glyphRange(forCharacterRange: bar.range, actualCharacterRange: nil), in: container)
      let fill = Surface()
      fill.paint(bar.color.withAlphaComponent(0.08))
      put(fill, 0, place.minY, width, place.height)
      let edge = Surface()
      edge.paint(bar.color)
      put(edge, 0, place.minY, 3, place.height)
    }
  }
}

struct TranscriptProof {
  private(set) var files = Set<String>()
  private(set) var fileCounts = [String: (Int, Int)]()
  private(set) var total: (Int, Int)? = (0, 0)
  private(set) var checks = [String: Int]()
  private(set) var checkOrder = [String]()
  private(set) var checkSteps = [String: String]()

  /// The newest run of each kind of check decides. Tests that pass after a fix are not failed tests.
  private var results = [String: Int]()
  var failed: Bool { results.values.contains { $0 != 0 } }

  mutating func record(_ item: ChatMessage, root: String? = nil) {
    if case .diff(let path, _) = item.detail, item.state == .completed {
      let several = item.changedFiles ?? []
      let edited = several.isEmpty ? [path] : several
      let inProject = edited.compactMap { Self.projectPath($0, directory: item.directory, root: root) }
      files.formUnion(inProject)
      if !inProject.isEmpty {
        total = if edited.count == inProject.count, let total, let added = item.additions, let removed = item.deletions {
          (total.0 + added, total.1 + removed)
        } else { nil }
      }
      if several.isEmpty, let path = inProject.first, let added = item.additions, let removed = item.deletions {
        let before = fileCounts[path] ?? (0, 0)
        fileCounts[path] = (before.0 + added, before.1 + removed)
      }
    }
    guard item.isCommand == true, case .tool(let input, _, let exit?) = item.detail else { return }
    let command = ChatMessage.shellCommand(input ?? item.text)
    guard command.firstMatch(
      of: /(?:^|\s)(?:--test|test|tests|pytest|vitest|jest|lint|typecheck)(?=[\s;|&]|$)|git\s+diff\s+--check/)
      != nil else { return }
    if checks[command] == nil { checkOrder.append(command) }
    checks[command] = exit
    let kind = command.contains("lint") ? "lint" : command.contains("typecheck") ? "typecheck"
      : command.contains(/git\s+diff\s+--check/) ? "diff" : "test"
    results[kind] = exit
    checkSteps[command] = item.id
  }

  private static func projectPath(_ path: String, directory: String?, root: String?) -> String? {
    guard let root, !root.isEmpty else { return path }
    let base = (root as NSString).standardizingPath
    let prefix = base.hasSuffix("/") ? base : base + "/"
    let absolute = path.hasPrefix("/") ? path : ((directory ?? base) as NSString).appendingPathComponent(path)
    let normalized = (absolute as NSString).standardizingPath
    return normalized.hasPrefix(prefix) && normalized != prefix ? normalized : nil
  }

  /// The end of a turn in one line. It opens to its checks and files, and each of those leads to its place.
  @MainActor func view(style s: Style, width: CGFloat, expanded: Bool, root: String? = nil,
    openStep: @escaping (String) -> Void = { _ in }, openFile: @escaping (String) -> Void = { _ in },
    drag: (String) -> FileDrag? = { _ in nil },
    toggle: @escaping () -> Void) -> Surface {
    let card = Surface()
    card.paint(s.softFill, s.corner(Measures.controlRadius))
    let state = checks.isEmpty ? "Files changed" : failed ? "Tests failed" : "Tests passed"
    let count = files.count == 1 ? NativeStrings.text("1 file") : NativeStrings.text("%@ files", String(files.count))
    let header = ProofRow(s, icon: checks.isEmpty ? .squarePen : failed ? .close : .check,
      ink: checks.isEmpty ? s.muted : failed ? s.red : s.green, title: NativeStrings.text(state), detail: count,
      counts: files.isEmpty ? nil : total, fold: expanded, action: toggle)
    header.setAccessibilityRole(.disclosureTriangle)
    header.setAccessibilityExpanded(expanded)
    card.put(header, 0, 0, width, Measures.proofHeaderHeight)
    var y = Measures.proofHeaderHeight
    if expanded {
      for command in checkOrder {
        guard let exit = checks[command] else { continue }
        let lines = command.split(whereSeparator: \.isNewline)
        let row = ProofRow(s, icon: exit == 0 ? .check : .close, ink: exit == 0 || !failed ? s.muted : s.red,
          title: String(lines.first ?? "") + (lines.count > 1 ? " …" : ""), mono: true,
          detail: exit == 0 ? "" : "exit \(exit)") { [checkSteps] in checkSteps[command].map(openStep) }
        row.toolTip = command
        card.put(row, 0, y, width, 24)
        y += 24
      }
      for path in files.sorted() {
        let name = root.flatMap { path.hasPrefix($0 + "/") ? String(path.dropFirst($0.count + 1)) : nil } ?? path
        let row = ProofRow(s, icon: .squarePen, ink: s.muted, title: name, counts: fileCounts[path]) { openFile(path) }
        row.fileDrag = drag(path)
        row.toolTip = path
        card.put(row, 0, y, width, 24)
        y += 24
      }
      y += 6
    }
    card.frame.size = NSSize(width: width, height: y)
    return card
  }
}

final class ProofRow: ActionButton {
  private let icon: NSImageView
  private let name, detail, added, removed: NSTextField
  private let chevron: NSImageView?
  var fileDrag: FileDrag?
  override func mouseDown(with event: NSEvent) {
    if fileDrag?.begin(from: self, event: event) != true { super.mouseDown(with: event) }
  }

  init(_ s: Style, icon glyph: ChromeGlyph.Name, ink: NSColor, title: String, mono: Bool = false, detail: String = "",
    counts: (Int, Int)? = nil, fold: Bool? = nil, action: @escaping () -> Void) {
    icon = NSImageView(image: ChromeGlyph.shared(glyph, size: 14))
    icon.contentTintColor = ink
    name = s.label(title, fold == nil ? -3 : -2, fold == nil ? s.muted : s.text)
    if mono { name.font = s.font(-3, mono: true) }
    name.lineBreakMode = .byTruncatingMiddle
    self.detail = s.label(detail, -3, s.muted)
    added = s.label(counts.map { "+\($0.0)" } ?? "", -3, s.codeAdded.readable(on: [s.canvas]))
    removed = s.label(counts.map { "−\($0.1)" } ?? "", -3, s.codeRemoved.readable(on: [s.canvas]))
    chevron = fold.map { NSImageView(image: ChromeGlyph.shared($0 ? .chevronDown : .chevronRight, size: Measures.disclosureSymbol)) }
    chevron?.contentTintColor = s.muted
    super.init(frame: .zero)
    isBordered = false
    self.title = ""
    target = self
    self.action = #selector(ActionButton.invoke)
    run = action
    layer?.cornerRadius = s.corner(Measures.controlRadius)
    setInteraction(hover: s.hover, pressed: s.pressed)
    setChromeFocus(s.accent)
    for view in [icon, name, self.detail, added, removed, chevron].compactMap({ $0 as NSView? }) {
      view.setAccessibilityElement(false)
      addSubview(view)
    }
    setAccessibilityLabel([title, detail, added.stringValue, removed.stringValue].filter { !$0.isEmpty }.joined(separator: ", "))
  }

  required init?(coder: NSCoder) { fatalError() }
  override var isFlipped: Bool { true }
  override func hitTest(_ point: NSPoint) -> NSView? { super.hitTest(point) == nil ? nil : self }

  override func layout() {
    super.layout()
    let h = bounds.height
    func place(_ label: NSTextField, _ x: CGFloat, _ width: CGFloat) {
      let height = ceil(label.intrinsicContentSize.height)
      put(label, x, floor((h - height) / 2), width, height)
    }
    put(icon, 12, (h - 14) / 2, 14, 14)
    var right = bounds.width - 10
    let natural = ceil(name.intrinsicContentSize.width) + 6
    let tail: CGFloat = chevron == nil ? 6 : Measures.disclosureSymbol
    if chevron != nil {
      let side = [removed, added, detail].filter { !$0.stringValue.isEmpty }
      var room = right - 34 - tail - natural - side.reduce(0) { $0 + ceil($1.intrinsicContentSize.width) + 8 }
      for label in side {
        label.isHidden = room < 0
        if label.isHidden { room += ceil(label.intrinsicContentSize.width) + 8 }
      }
    }
    for label in [removed, added, detail] where !label.stringValue.isEmpty && !label.isHidden {
      let width = ceil(label.intrinsicContentSize.width) + 4
      right -= width
      place(label, right, width)
      right -= 4
    }
    let width = min(natural, max(0, right - 34 - tail))
    place(name, 34, width)
    if let chevron { put(chevron, 34 + width, (h - Measures.disclosureSymbol) / 2, Measures.disclosureSymbol, Measures.disclosureSymbol) }
  }
}
