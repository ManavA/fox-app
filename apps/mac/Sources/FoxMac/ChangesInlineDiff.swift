import AppKit
import FoxKit

struct ChangesDiffOptions: Codable, Equatable {
  var wrap: Bool?
  var hideWhitespace: Bool?
  var hideTests = false
  var showFileTree = false
  var scopes: [String: String]?
  var selections: [String: Selection]?
  var defaultScope: String?

  struct Selection: Codable, Equatable {
    var turn: Int?
    var commit: String?
    var commitTitle: String?
    var gitRepository: String?
    var turnRepository: String?
  }
}

final class ChangesInlineDiff: Surface {
  struct File {
    let path: String
    let added: Int
    let removed: Int
  }
  let scroll = OverlayScroll()
  let doc = Surface()
  private let treeScroll = OverlayScroll()
  private let treeDoc = Surface()
  private var foldedFolders = Set<String>()
  private var targets = [String: CGFloat]()
  var revealPath: String? { didSet { needsLayout = true } }
  var files = [File]() { didSet { needsLayout = true } }
  var patches = [String: String]()
  var collapsed = Set<String>()
  var patchErrors = [String: String]()
  var rawPatch = ""
  var showTests: (() -> Void)?

  var context = [String: [Int: String]]()
  var contextErrors = [String: String]()
  var contextLoading = Set<String>()
  var loadContext: ((String) -> Void)?
  var contextVisible = Set<String>()
  var draftAttachments: (() -> [Attachment])?
  var commentSection: (() -> (id: String, title: String))?
  var addComment: ((Attachment) -> Bool)?
  var lineComment: ((String, Bool, [Line], String) -> Bool)?
  var agentComment: ((String, Bool, [Line], String) -> Bool)?
  var accessory: ((String) -> PageFlow?)?
  var notes: ((String) -> [(anchor: String, view: any Fitted)])?
  var deleteComment: ((Attachment) -> Void)?
  var openFile: ((String) -> Void)?
  var clipboardPath: ((String) -> String)?
  private var annotation: NSPopover?
  private var commentInput: DiffCommentInput?
  private var lastLineSelection: (path: String, oldSide: Bool, line: Int)?

  var load: ((String) -> Void)?
  var options = ChangesDiffOptions() { didSet { if oldValue != options { needsLayout = true } } }
  private var wraps: Bool { options.wrap ?? style.wordWrap }
  var split = false { didSet { if oldValue != split { needsLayout = true } } }
  var style: Style

  init(_ style: Style) {
    self.style = style
    super.init(frame: .zero)
    scroll.documentView = doc
    scroll.hasVerticalScroller = true
    scroll.drawsBackground = false
    scroll.contentView.postsBoundsChangedNotifications = true
    NotificationCenter.default.addObserver(self, selector: #selector(diffDidScroll),
      name: NSView.boundsDidChangeNotification, object: scroll.contentView)
    addSubview(scroll)
    treeScroll.documentView = treeDoc
    treeScroll.drawsBackground = false
    treeScroll.hasVerticalScroller = true
    addSubview(treeScroll)
  }

  required init?(coder: NSCoder) { fatalError() }

  func setPatch(_ patch: String) {
    var paths = [File]()
    var chunks = [String: String]()
    var path: String?
    var lines = [String]()
    func finish() {
      guard let path else { return }
      let parsed = Self.numberedLines(lines.joined(separator: "\n"), hideWhitespace: false)
      let added = parsed.filter { $0.kind == "+" }.count
      let removed = parsed.filter { $0.kind == "-" }.count
      paths.append(.init(path: path, added: added, removed: removed))
      chunks[path] = lines.joined(separator: "\n")
    }
    for line in patch.components(separatedBy: "\n") {
      if line.hasPrefix("diff --git "), let marker = line.range(of: " b/", options: .backwards) {
        finish()
        path = String(line[marker.upperBound...])
        lines.removeAll(keepingCapacity: true)
      } else {
        lines.append(line)
      }
    }
    finish()
    files = paths
    patches = chunks
    needsLayout = true
  }

  var visibleFiles: [File] {
    options.hideTests ? files.filter { !Self.isTest($0.path) } : files
  }

  static func isTest(_ path: String) -> Bool {
    path.split(separator: "/").contains { component in
      let name = component.lowercased()
      return name == "tests" || name == "test" || name == "__tests__" || name.hasPrefix("test_")
        || name.contains(".test.") || name.contains(".spec.") || name.hasSuffix("tests.swift")
    }
  }

  func toggle(_ path: String) {
    if !collapsed.insert(path).inserted {
      collapsed.remove(path)
      if patches[path] == nil { load?(path) }
    }
    needsLayout = true
  }

  func setCollapsed(_ value: Bool) {
    let shown = visibleFiles.map(\.path)
    collapsed = value ? collapsed.union(shown) : collapsed.subtracting(shown)
    needsLayout = true
  }

  @objc private func diffDidScroll() {
    let viewport = scroll.contentView.bounds.insetBy(dx: 0, dy: -250)
    for (path, top) in targets where top >= viewport.minY && top <= viewport.maxY
      && patches[path] == nil && patchErrors[path] == nil && !collapsed.contains(path)
    {
      load?(path)
    }
  }

  override func layout() {
    super.layout()
    let treeWidth = options.showFileTree && !visibleFiles.isEmpty ? min(235, bounds.width * 0.4) : 0
    let width = max(0, bounds.width - treeWidth)
    put(scroll, 0, 0, width, bounds.height)
    put(treeScroll, width, 0, treeWidth, bounds.height)
    treeScroll.isHidden = treeWidth == 0
    scroll.hasHorizontalScroller = !wraps
    guard width > 0 else { return }
    doc.subviews = []
    var y: CGFloat = 0
    if !rawPatch.isEmpty { y = addRawPatch(rawPatch, x: 0, y: 0, width: width) }
    if visibleFiles.isEmpty, options.hideTests, !files.isEmpty {
      let count = files.count
      let description = style.label(count == 1 ? "1 test file hidden" : "\(count) test files hidden", -2, style.muted)
      let button = style.button("Show test files") { [weak self] in self?.showTests?() }
      let middle = max(0, (bounds.height - 28) / 2)
      doc.put(description, max(0, width / 2 - 112), middle, 125, 28)
      doc.put(button, width / 2 + 13, middle, 92, 28)
      y = bounds.height
    }
    let font = style.font(-2, mono: true)
    let cellWidth = ("0" as NSString).size(withAttributes: [.font: font]).width
    let longest = wraps ? 0 : patches.values.lazy.flatMap { $0.split(separator: "\n") }
      .filter { $0.first.map(" +-".contains) ?? false }.map(\.count).max() ?? 0
    let contentWidth = max(width, longest == 0 ? 0 : (55 + CGFloat(longest) * cellWidth) * (split ? 2 : 1))
    targets.removeAll(keepingCapacity: true)
    for file in visibleFiles {
      targets[file.path] = y
      let open = !collapsed.contains(file.path)
      let expand = style.button(file.path, open ? "chevron.down" : "chevron.right") { [weak self] in self?.toggle(file.path) }
      expand.imagePosition = .imageLeading
      expand.alignment = .left
      expand.font = style.font(-2)
      expand.setAccessibilityLabel(file.path + (open ? ", expanded" : ", collapsed"))
      let add = style.label("+\(file.added)", -3, style.codeAdded)
      let remove = style.label("-\(file.removed)", -3, style.codeRemoved)
      add.font = style.font(-3, mono: true)
      remove.font = style.font(-3, mono: true)
      add.alignment = .right
      remove.alignment = .right
      let patch = patches[file.path] ?? ""
      let marker = patch.contains("new file mode") || (file.added > 0 && file.removed == 0 && patch.contains("--- /dev/null"))
        ? "plus.square" : patch.contains("deleted file mode") ? "minus.square"
        : patch.contains("rename from ") ? "arrow.right.square" : "dot.square"
      let icon = NSImageView(image: NSImage(systemSymbolName: marker, accessibilityDescription: nil)?
        .withSymbolConfiguration(.init(pointSize: 16, weight: .regular)) ?? NSImage())
      icon.contentTintColor = marker == "plus.square" ? style.codeAdded : marker == "minus.square" ? style.codeRemoved : style.blue
      let header = style.button(file.path) { [weak self] in self?.openFile?(file.path) }
      header.attributedTitle = NSAttributedString(string: file.path, attributes: [
        .font: style.font(-2), .foregroundColor: style.text,
      ])
      expand.contentTintColor = style.muted
      header.alignment = .left
      header.lineBreakMode = .byTruncatingMiddle
      let copy = style.button("Copy file path", "square.on.square") {}
      copy.contentTintColor = style.muted
      let copySymbol = copy.image?.withSymbolConfiguration(.init(pointSize: 12, weight: .regular))
      copy.image = copySymbol
      copy.run = { [weak self, weak copy] in
        guard let self, let copy else { return }
        NSPasteboard.general.clearContents()
        guard NSPasteboard.general.setString(clipboardPath?(file.path) ?? file.path, forType: .string) else { return }
        copy.setAccessibilityLabel("Copied")
        copy.toolTip = "Copied"
        copy.contentTintColor = style.green
        copy.image = NSImage(systemSymbolName: "checkmark", accessibilityDescription: nil)?
          .withSymbolConfiguration(.init(pointSize: 12, weight: .regular))
        Task { [weak self, weak copy] in
          try? await Task.sleep(for: .seconds(1.2))
          guard let self, let copy else { return }
          copy.setAccessibilityLabel("Copy file path")
          copy.toolTip = "Copy path"
          copy.image = copySymbol
          copy.contentTintColor = style.muted
        }
      }
      let extra = accessory?(file.path)
      let extraWidth = extra.map { $0.items.reduce(CGFloat(0)) { $0 + $1.intrinsicContentSize.width + 6 } } ?? 0
      let copyX = max(80, min(width - 112 - extraWidth, 61 + ceil(header.intrinsicContentSize.width)))
      expand.title = ""
      expand.imagePosition = .imageOnly
      doc.put(expand, 3, y, 27, 32)
      doc.put(icon, 34, y + 8, 16, 16)
      doc.put(header, 56, y + 4, max(0, copyX - 56), 24)
      header.menu = NSMenu()
      header.menu?.chatAction("Copy file path") { copy.run?() }
      doc.put(copy, copyX, y + 4, 24, 24)
      if let extra { doc.put(extra, width - 87 - extraWidth, y + 2, extraWidth, 28) }
      doc.put(add, width - 87, y + 7, 35, 18)
      doc.put(remove, width - 47, y + 7, 35, 18)
      y += 32
      guard open else { continue }
      guard let patch = patches[file.path] else {
        let failure = patchErrors[file.path]
        let message = style.label(failure ?? "Loading changes...", -2, style.muted)
        doc.put(message, 12, y, contentWidth - (failure == nil ? 24 : 76), 24)
        if failure != nil {
          let retry = style.button("Retry") { [weak self] in self?.load?(file.path) }
          doc.put(retry, width - 62, y, 54, 24)
        } else if y >= scroll.contentView.bounds.minY - 250 && y < scroll.contentView.bounds.maxY + 250 {
          load?(file.path)
        }
        y += 24
        continue
      }
      let lines = Self.numberedLines(patch, hideWhitespace: options.hideWhitespace == true)
      if lines.isEmpty {
        y += addRawPatch(patch, x: 0, y: y, width: contentWidth)
      } else {
        y += addDiff(lines, path: file.path, x: 0, y: y, width: contentWidth)
      }
      if patch.contains("[truncated]") || patch.contains("… truncated") {
        let warning = style.label("This preview exceeds the size limit. Changes shown are incomplete.", -2, style.muted)
        doc.put(warning, 12, y, contentWidth - 24, 24)
        y += 24
      }
    }
    doc.frame = NSRect(x: 0, y: 0, width: contentWidth, height: y)
    if treeWidth > 0 { layOutTree(treeWidth) }
    if let revealPath, let row = targets[revealPath] {
      reveal(revealPath, at: row)
      self.revealPath = nil
    }
  }

  private func reveal(_ path: String, at y: CGFloat) {
    if collapsed.remove(path) != nil { needsLayout = true }
    let top = min(max(0, y), max(0, doc.bounds.height - scroll.contentSize.height))
    scroll.contentView.scroll(to: NSPoint(x: 0, y: top))
    scroll.reflectScrolledClipView(scroll.contentView)
  }

  private func layOutTree(_ width: CGFloat) {
    treeDoc.subviews = []
    treeDoc.paint(style.panel)
    var folders = Set<String>()
    var y: CGFloat = 0
    let title = style.label("Changes files", -2, style.muted, .medium)
    treeDoc.put(title, 10, y, width - 14, 30)
    y += 30
    for file in visibleFiles.sorted(by: { $0.path.localizedStandardCompare($1.path) == .orderedAscending }) {
      let components = file.path.split(separator: "/").map(String.init)
      var parent = ""
      var level = 0
      for folder in components.dropLast() {
        parent = parent.isEmpty ? folder : parent + "/" + folder
        let path = parent
        let folded = foldedFolders.contains(path)
        if folders.insert(path).inserted {
          let row = style.button(folder, folded ? "chevron.right" : "chevron.down") { [weak self] in
            guard let self else { return }
            if !foldedFolders.insert(path).inserted { foldedFolders.remove(path) }
            needsLayout = true
          }
          row.alignment = .left
          row.imagePosition = .imageLeading
          let inset = 8 + CGFloat(level) * 12
          treeDoc.put(row, inset, y, width - inset - 4, 24)
          y += 24
        }
        if folded { break }
        level += 1
      }
      guard level == components.count - 1 else { continue }
      let row = style.button(components.last ?? file.path, "doc") { [weak self] in
        guard let self, let y = targets[file.path] else { return }
        reveal(file.path, at: y)
      }
      row.alignment = .left
      row.imagePosition = .imageLeading
      row.setAccessibilityLabel(file.path)
      let inset = 8 + CGFloat(level) * 12
      treeDoc.put(row, inset, y, width - inset - 4, 24)
      y += 24
    }
    let rule = Surface()
    rule.paint(style.line)
    treeDoc.put(rule, 0, 0, 0.5, max(y, bounds.height))
    treeDoc.frame = NSRect(x: 0, y: 0, width: width, height: max(y, bounds.height))
  }

  struct Line {
    let kind: Character
    let old, new: Int?
    let text: String
    var hunk = 0
    var position = 0
  }

  struct Row {
    let old, new: Line?
  }

  static func wordMarks(_ old: String, _ new: String) -> (old: NSRange, new: NSRange)? {
    guard old != new else { return nil }
    let prefix = zip(old, new).prefix(while: ==).count
    let suffix = zip(old.dropFirst(prefix).reversed(), new.dropFirst(prefix).reversed())
      .prefix(while: ==).count
    guard prefix + suffix > 0 else { return nil }
    func range(_ text: String) -> NSRange {
      NSRange(text.index(text.startIndex, offsetBy: prefix)..<text.index(text.endIndex, offsetBy: -suffix), in: text)
    }
    return (range(old), range(new))
  }

  private static func pairs(_ removed: [Line], _ added: [Line]) -> [Row] {
    var remaining = added[...]
    var rows = [Row]()
    for line in removed {
      let before = line.text.trimmingCharacters(in: .whitespaces)
      var best: Int?
      var affinity = -1
      for index in remaining.indices.prefix(16) {
        let after = remaining[index].text.trimmingCharacters(in: .whitespaces)
        let shared = zip(before, after).prefix(while: ==).count
        if shared > affinity {
          best = index
          affinity = shared
        }
        if before == after { break }
      }
      if let best {
        rows += remaining[..<best].map { Row(old: nil, new: $0) }
        rows.append(Row(old: line, new: remaining[best]))
        remaining = remaining[remaining.index(after: best)...]
      } else {
        rows.append(Row(old: line, new: nil))
      }
    }
    return rows + remaining.map { Row(old: nil, new: $0) }
  }

  static func splitRows(_ lines: [Line]) -> [Row] {
    var rows = [Row]()
    var removed = [Line](), added = [Line]()
    var hunk: Int?
    func flush() {
      rows += pairs(removed, added)
      removed.removeAll(keepingCapacity: true)
      added.removeAll(keepingCapacity: true)
    }
    for line in lines {
      if line.hunk != hunk { flush(); hunk = line.hunk }
      switch line.kind {
      case "-": removed.append(line)
      case "+": added.append(line)
      default:
        flush()
        rows.append(Row(old: line, new: line))
      }
    }
    flush()
    return rows
  }

  static func numberedLines(_ patch: String, hideWhitespace: Bool) -> [Line] {
    var lines = [Line]()
    var old = 0, new = 0, hunk = 0
    var inHunk = false
    for row in patch.split(separator: "\n", omittingEmptySubsequences: false) {
      if row.hasPrefix("@@ ") {
        inHunk = false
        let ranges = row.split(separator: " ")
        guard ranges.count > 2,
          let oldStart = ranges[1].dropFirst().split(separator: ",").first.flatMap({ Int($0) }),
          let newStart = ranges[2].dropFirst().split(separator: ",").first.flatMap({ Int($0) })
        else { continue }
        old = oldStart
        new = newStart
        hunk += 1
        inHunk = true
        continue
      }
      if row.hasPrefix("diff --git ") { inHunk = false }
      guard inHunk, let kind = row.first, " +-".contains(kind) else { continue }
      lines.append(Line(kind: kind, old: kind == "+" ? nil : old, new: kind == "-" ? nil : new,
        text: String(row.dropFirst()), hunk: hunk, position: lines.count))
      if kind != "+" { old += 1 }
      if kind != "-" { new += 1 }
    }
    guard hideWhitespace else { return lines }
    var ignoredOld = Set<Int>(), ignoredNew = Set<Int>()
    for pair in splitRows(lines) {
      guard let old = pair.old, old.kind == "-", let new = pair.new, new.kind == "+",
        old.text.filter({ !$0.isWhitespace }) == new.text.filter({ !$0.isWhitespace }),
        let before = old.old, let after = new.new
      else { continue }
      ignoredOld.insert(before)
      ignoredNew.insert(after)
    }
    return lines.filter { line in
      switch line.kind {
      case "-": return !ignoredOld.contains(line.old ?? -1)
      case "+": return !ignoredNew.contains(line.new ?? -1)
      default: return true
      }
    }
  }
}

extension ChangesInlineDiff {
  private func addRawPatch(_ patch: String, x: CGFloat, y: CGFloat, width: CGFloat) -> CGFloat {
    let visible = patch.trimmingCharacters(in: .whitespacesAndNewlines)
    let text = style.label(visible.isEmpty ? "No patch available for this selection." : visible,
      -2, style.muted)
    text.maximumNumberOfLines = 0
    text.lineBreakMode = .byCharWrapping
    let height = max(28, text.cell?.cellSize(forBounds: NSRect(x: 0, y: 0,
      width: max(1, width - 24), height: .greatestFiniteMagnitude)).height ?? 28)
    doc.put(text, x + 12, y + 4, width - 24, height)
    return height + 8
  }

  private func addDiff(_ lines: [Line], path: String, x: CGFloat, y: CGFloat, width: CGFloat) -> CGFloat {
    var cursor = y
    let pairs = Self.splitRows(lines)
    let language = (path as NSString).pathExtension
    var embedded = Set<Int>()
    if language == "html" {
      var css = false
      for line in lines {
        let source = line.text.trimmingCharacters(in: .whitespaces)
        if source.hasPrefix("</style") { css = false }
        if css { embedded.insert(line.position) }
        if source.hasPrefix("<style"), !source.contains("</style") { css = true }
      }
    }
    var marks = [Int: NSRange](), removedMarks = [Int: NSRange]()
    let section = commentSection?().id ?? "branch"
    let inlineNotes = notes?(path) ?? []
    let attachments = (draftAttachments?() ?? []).filter {
      $0.terminalContext?.filePath == path && $0.terminalContext?.sectionId == section
    }
    for pair in pairs {
      if let old = pair.old, old.kind == "-", let new = pair.new, new.kind == "+",
        let ranges = Self.wordMarks(old.text, new.text), let before = old.old, let after = new.new
      {
        removedMarks[before] = ranges.old
        marks[after] = ranges.new
      }
    }
    let widestLine = lines.reduce(0) { max($0, $1.old ?? 0, $1.new ?? 0) }
    let additionOnly = lines.allSatisfy { $0.kind == "+" }
    let gutter = max(additionOnly ? 41 : 33, 18 + CGFloat(String(widestLine).count * 8))
    let lane = split ? width / 2 : width
    let cellStyle = style
    func cell(_ line: Line?, oldSide: Bool) -> (Surface, CGFloat) {
      guard let line else {
        return (ChangesLineSurface(fill: cellStyle.raised.withAlphaComponent(0.28), gutter: 0,
          gutterColor: .clear, mark: nil, removed: false), 20)
      }
      let tint = line.kind == "+" ? cellStyle.codeAdded : line.kind == "-" ? cellStyle.codeRemoved : cellStyle.muted
      let changed = line.kind != " "
      let row = ChangesLineSurface(fill: changed ? tint.withAlphaComponent(0.065) : .clear,
        gutter: gutter, gutterColor: cellStyle.canvas.withAlphaComponent(0.38),
        mark: changed ? tint : nil, removed: line.kind == "-")
      let number = oldSide ? line.old : line.new
      let label = cellStyle.label(number.map(String.init) ?? "", -1, tint)
      let numberLine = NSMutableParagraphStyle()
      numberLine.minimumLineHeight = 20
      numberLine.maximumLineHeight = 20
      numberLine.alignment = .right
      label.attributedStringValue = NSAttributedString(string: label.stringValue, attributes: [
        .font: cellStyle.font(-2, mono: true), .foregroundColor: tint, .paragraphStyle: numberLine,
      ])
      row.put(label, 4, 0, gutter - 13, 20)

      let rendered = NSMutableAttributedString(attributedString: cellStyle.highlight(line.text, language: embedded.contains(line.position) ? "css" : language))
      let paragraph = NSMutableParagraphStyle()
      paragraph.minimumLineHeight = 20
      paragraph.maximumLineHeight = 20
      paragraph.lineBreakMode = wraps ? .byWordWrapping : .byClipping
      rendered.addAttributes([.font: cellStyle.font(-2, mono: true), .paragraphStyle: paragraph],
        range: NSRange(location: 0, length: rendered.length))
      let mark = line.kind == "-" ? line.old.flatMap { removedMarks[$0] } : line.new.flatMap { marks[$0] }
      if let mark, mark.length > 0 {
        rendered.addAttribute(.backgroundColor, value: tint.withAlphaComponent(0.17), range: mark)
      }
      let text = NSTextField(labelWithAttributedString: rendered)
      text.isSelectable = true
      text.maximumNumberOfLines = wraps ? 0 : 1
      text.lineBreakMode = paragraph.lineBreakMode
      let textWidth = max(1, lane - gutter - 12)
      let height = max(20, ceil(text.cell?.cellSize(forBounds: NSRect(x: 0, y: 0,
        width: textWidth, height: .greatestFiniteMagnitude)).height ?? 20))
      row.put(text, gutter + 8, 0, textWidth, height)
      if let number, addComment != nil || lineComment != nil {
        let plus = DiffCommentButton(style: cellStyle, title: "Add comment on line \(number)") {
          [weak self, weak row] in
          guard let self, let row else { return }
          let previous = lastLineSelection
          lastLineSelection = (path, oldSide, number)
          let initial = NSEvent.modifierFlags.contains(.shift) && previous?.path == path
            && previous?.oldSide == oldSide ? previous?.line ?? number : number
          let range = min(initial, number)...max(initial, number)
          let excerpt = lines.filter {
            (oldSide ? $0.old : $0.new).map(range.contains) ?? false
          }
          comment(path: path, oldSide: oldSide, range: range, lines: excerpt, from: row)
        }
        plus.identifier = .init("diff-comment:\(path):\(oldSide ? "-" : "+")\(number)")
        row.put(plus, gutter - 10, 0, 20, 20)
      }
      return (row, height)
    }

    func render(_ old: Line?, _ new: Line?, oldSide: Bool = false) {
      let (first, height) = cell(split ? old : new ?? old, oldSide: split || oldSide)
      let (second, nextHeight) = split ? cell(new, oldSide: false) : (Surface(), 0)
      let lineHeight = max(height, nextHeight)
      doc.put(first, x, cursor, lane, lineHeight)
      if split { doc.put(second, x + lane, cursor, lane, lineHeight) }
      cursor += lineHeight
      let anchors = [old?.old.map { "-\($0)" }, new?.new.map { "+\($0)" }].compactMap { $0 }
      for attachment in attachments {
        guard let record = attachment.terminalContext,
          let end = record.rangeLabel?.components(separatedBy: " to ").last,
          anchors.contains(end) else { continue }
        let comment = record.text
        let labelHeight = max(26, CGFloat(comment.split(separator: "\n").count) * 18 + 8)
        let card = style.label(comment, -1, style.text)
        card.maximumNumberOfLines = 0
        doc.put(card, x + 14, cursor, width - 54, labelHeight)
        let trash = style.button("Delete comment", "trash") { [weak self] in
          self?.deleteComment?(attachment)
          self?.needsLayout = true
        }
        doc.put(trash, x + width - 32, cursor, 26, 26)
        cursor += labelHeight
      }
      for note in inlineNotes where anchors.contains(note.anchor) {
        let wide = min(width - 28, 760), tall = note.view.height(for: wide)
        doc.put(note.view, x + 14, cursor + 6, wide, tall)
        cursor += tall + 12
      }
    }

    var displayed = lines
    let expanded = contextVisible.contains(path)
    var omittedCount = 0
    if expanded, let source = context[path] {
      var next = 1
      for line in lines {
        guard let number = line.new else { continue }
        if next < number {
          for missing in next..<number {
            guard let text = source[missing] else { continue }
            let before = line.old.map { max(1, $0 - number + missing) }
            displayed.append(Line(kind: " ", old: before, new: missing, text: text,
              hunk: line.hunk, position: line.position))
            omittedCount += 1
          }
        }
        next = number + 1
      }
      if let last = source.keys.max(), next <= last {
        for missing in next...last {
          guard let text = source[missing] else { continue }
          let before = lines.last?.old.map { $0 + missing - (next - 1) }
          displayed.append(Line(kind: " ", old: before, new: missing, text: text,
            hunk: lines.last?.hunk ?? 0, position: lines.count + missing - next))
          omittedCount += 1
        }
      }
      displayed.sort { lhs, rhs in
        if lhs.position != rhs.position { return lhs.position < rhs.position }
        return (lhs.new ?? Int.max) < (rhs.new ?? Int.max)
      }
    }
    if split {
      for row in Self.splitRows(displayed) { render(row.old, row.new) }
    } else {
      var index = 0
      while index < displayed.count {
        let line = displayed[index]
        if line.kind == "-" || line.kind == "+" {
          let start = index
          while index < displayed.count, displayed[index].kind != " ", displayed[index].hunk == line.hunk {
            index += 1
          }
          for pair in Self.splitRows(Array(displayed[start..<index])) {
            if let old = pair.old { render(old, nil, oldSide: true) }
            if let new = pair.new { render(nil, new) }
          }
        } else {
          render(nil, line)
          index += 1
        }
      }
    }
    // Full-file context is meaningful only when the patch contains an existing file.
    if lines.contains(where: { $0.kind == " " }), let loadContext {
      let expanded = contextVisible.contains(path)
      let more = style.button(
        contextErrors[path] ?? (contextLoading.contains(path) ? "Loading unchanged context..."
          : expanded ? "Hide unchanged context" : "More unchanged context may be available"),
        expanded ? "chevron.up" : "chevron.down"
      ) { [weak self] in
        guard let self else { return }
        if contextVisible.remove(path) == nil {
          contextVisible.insert(path)
          loadContext(path)
        }
        needsLayout = true
      }
      let fold = Surface()
      fold.paint(style.canvas.mixed(toward: style.text, amount: 0.026), style.corner(6))
      more.title = ""
      more.contentTintColor = style.muted
      more.isEnabled = !contextLoading.contains(path)
      let caption = style.label(more.toolTip ?? "", -2, style.muted)
      caption.setAccessibilityElement(false)
      let rule = Surface()
      rule.paint(style.canvas)
      fold.put(more, 0, 0, 32, 24)
      fold.put(rule, 32, 0, 2, 24)
      let captionHeight = ceil(caption.intrinsicContentSize.height)
      fold.put(caption, 40, floor((24 - captionHeight) / 2), width - 62, captionHeight)
      doc.put(fold, x + 8, cursor, width - 16, 24)
      cursor += 32
      if expanded, context[path] != nil, omittedCount == 0 {
        let empty = style.label("No additional unchanged context.", -2, style.muted)
        doc.put(empty, x + 12, cursor, width - 24, 24)
        cursor += 24
      }
    }
    return cursor - y
  }

  private func comment(path: String, oldSide: Bool, range: ClosedRange<Int>, lines: [Line], from anchor: NSView) {
    let popover = NSPopover()
    popover.animates = Motion.enabled
    popover.behavior = .transient
    popover.appearance = appearance
    let controller = NSViewController()
    let form = Surface(frame: NSRect(x: 0, y: 0, width: 352, height: 130))
    form.paint(style.panel)
    controller.view = form
    popover.contentViewController = controller
    let label = range.lowerBound == range.upperBound
      ? "L\(range.lowerBound)" : "L\(range.lowerBound) to L\(range.upperBound)"
    let input = NSTextField()
    input.placeholderString = "Add a comment…"
    input.setAccessibilityLabel("Comment on lines \(label)")
    input.font = style.font(-1)
    input.textColor = style.text
    input.backgroundColor = style.canvas
    input.focusRingType = .none
    input.maximumNumberOfLines = 3
    let hint = style.label("⌘ + Enter to add to draft", -3, style.muted)
    let cancel = style.button("Cancel") { [weak popover] in popover?.close() }
    let submit = style.button("Comment") { [weak self, weak popover, weak input] in
      guard let self, let input else { return }
      if let lineComment {
        guard lineComment(path, oldSide, lines, input.stringValue) else { return }
        popover?.close()
        needsLayout = true
        return
      }
      guard let attachment = Self.commentAttachment(path: path, oldSide: oldSide, range: range,
          text: input.stringValue, lines: lines, section: commentSection?() ?? ("branch", "Branch")), addComment?(attachment) == true
      else { return }
      popover?.close()
      needsLayout = true
    }
    if lineComment != nil { submit.title = "Add to review" }
    let agent = agentComment.map { act in
      style.button("Add to agent") { [weak popover, weak input] in
        if let input, act(path, oldSide, lines, input.stringValue) { popover?.close() }
      }
    }
    submit.paint(style.raised, style.corner(6), style.line)
    submit.isEnabled = false
    let delegate = DiffCommentInput { [weak input, weak submit] in
      submit?.isEnabled = input?.stringValue.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false
    }
    commentInput = delegate
    input.delegate = delegate
    submit.keyEquivalent = "\r"
    submit.keyEquivalentModifierMask = [.command]
    form.put(input, 12, 12, 328, 72)
    if let agent { form.put(agent, 12, 92, 96, 28) } else { form.put(hint, 12, 93, 165, 24) }
    let submitWidth: CGFloat = lineComment == nil ? 86 : 104
    form.put(cancel, 335 - submitWidth - 68, 92, 68, 28)
    form.put(submit, 340 - submitWidth, 92, submitWidth, 28)
    annotation = popover
    popover.show(relativeTo: anchor.bounds, of: anchor, preferredEdge: .maxY)
    form.window?.makeFirstResponder(input)
  }

  static func commentAttachment(path: String, oldSide: Bool, range: ClosedRange<Int>,
    text: String, lines: [Line], section: (id: String, title: String) = ("branch", "Branch")) -> Attachment?
  {
    let comment = text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !comment.isEmpty else { return nil }
    let excerpt = lines.map { String($0.kind) + $0.text }.joined(separator: "\n")
    let side = oldSide ? "-" : "+"
    let line = range.lowerBound == range.upperBound
      ? "L\(range.lowerBound)" : "L\(range.lowerBound) to L\(range.upperBound)"
    let rangeLabel = range.lowerBound == range.upperBound
      ? "\(side)\(range.lowerBound)" : "\(side)\(range.lowerBound) to \(side)\(range.upperBound)"
    let label = "\((path as NSString).lastPathComponent) \(line)"
    let start = lines.first?.position ?? max(0, range.lowerBound - 1)
    let end = max(start, lines.last?.position ?? max(0, range.upperBound - 1))
    let record = TerminalMessageContext.Record(reviewSection: section.id, title: section.title,
      path: path, indices: start...end, rangeLabel: rangeLabel, label: label, text: comment, diff: excerpt)
    return Attachment(name: record.label, terminalContext: record)
  }
}

private final class DiffCommentInput: NSObject, NSTextFieldDelegate {
  let changed: () -> Void

  init(changed: @escaping () -> Void) { self.changed = changed }

  func controlTextDidChange(_ notification: Notification) { changed() }
}

private final class ChangesLineSurface: Surface {
  let fill, gutterColor: NSColor
  let gutter: CGFloat
  let mark: NSColor?
  let removed: Bool

  init(fill: NSColor, gutter: CGFloat, gutterColor: NSColor, mark: NSColor?, removed: Bool) {
    self.fill = fill
    self.gutter = gutter
    self.gutterColor = gutterColor
    self.mark = mark
    self.removed = removed
    super.init(frame: .zero)
  }

  required init?(coder: NSCoder) { fatalError() }

  override func draw(_ dirtyRect: NSRect) {
    fill.setFill()
    dirtyRect.intersection(bounds).fill(using: .sourceOver)
    guard let mark else { return }
    gutterColor.setFill()
    NSRect(x: gutter - 2, y: 0, width: 2, height: bounds.height).fill()
    mark.setFill()
    if removed {
      for y in stride(from: CGFloat.zero, to: bounds.height, by: 2) {
        NSRect(x: 0, y: y, width: 4, height: 1).fill()
      }
    } else {
      NSRect(x: 0, y: 0, width: 4, height: bounds.height).fill()
    }
  }
}

private final class DiffCommentButton: ActionButton {
  init(style: Style, title: String, run: @escaping () -> Void) {
    super.init(frame: .zero)
    self.run = run
    target = self
    action = #selector(invoke)
    image = NSImage(systemSymbolName: "plus", accessibilityDescription: nil)
    imagePosition = .imageOnly
    isBordered = false
    setAccessibilityLabel(title)
    toolTip = title
    contentTintColor = .clear
    interaction = { [weak self] hover, pressed in
      guard let self else { return }
      contentTintColor = hover || pressed ? style.onAccent : .clear
      paint(hover || pressed ? style.accent : .clear, style.corner(4))
    }
  }

  required init?(coder: NSCoder) { fatalError() }
}
