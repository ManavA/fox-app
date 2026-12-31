import AppKit

struct ChangesDiffOptions: Codable {
  var wrap: Bool?
  var hideWhitespace = false
  var hideTests = false
  var showFileTree = false
}

private let diffRowTint = NSAttributedString.Key("FoxDiffRowTint")

private final class DiffInkView: NSTextView {
  var canvasColor = NSColor.clear
  var documentStorage: NSTextStorage?

  override func draw(_ dirtyRect: NSRect) {
    let dirty = dirtyRect.intersection(bounds)
    guard !dirty.isEmpty else { return }
    NSGraphicsContext.saveGraphicsState()
    defer { NSGraphicsContext.restoreGraphicsState() }
    NSBezierPath(rect: dirty).addClip()
    canvasColor.setFill()
    dirty.fill()
    if let layoutManager, let textContainer, let textStorage {
      let viewport = dirty.offsetBy(dx: -textContainerOrigin.x, dy: -textContainerOrigin.y)
      let glyphs = layoutManager.glyphRange(forBoundingRect: viewport, in: textContainer)
      layoutManager.enumerateLineFragments(forGlyphRange: glyphs) { rect, _, _, range, _ in
        let index = layoutManager.characterIndexForGlyph(at: range.location)
        guard index < textStorage.length,
          let tint = textStorage.attribute(diffRowTint, at: index, effectiveRange: nil) as? NSColor
        else { return }
        let y = rect.minY + self.textContainerOrigin.y
        tint.withAlphaComponent(0.10).setFill()
        NSRect(x: 0, y: y, width: self.bounds.width, height: rect.height).fill()
        tint.setFill()
        NSRect(x: 0, y: y, width: 2, height: rect.height).fill()
      }
    }
    super.draw(dirty)
  }
}

final class ChangesInlineDiff: Surface {
  struct File {
    let path: String
    let added: Int
    let removed: Int
  }
  let scroll = OverlayScroll()
  private let doc = Surface()
  var files = [File]()
  var patches = [String: String]()
  var collapsed = Set<String>()
  private var expandedContext = Set<String>()
  var load: ((String) -> Void)?
  var options = ChangesDiffOptions()
  var split = false
  var style: Style

  init(_ style: Style) {
    self.style = style
    super.init(frame: .zero)
    scroll.documentView = doc
    scroll.hasVerticalScroller = true
    scroll.drawsBackground = false
    addSubview(scroll)
  }

  required init?(coder: NSCoder) { fatalError() }

  func setPatch(_ patch: String) {
    var paths = [File]()
    var chunks = [String: String]()
    var path: String?
    var lines = [String]()
    func finish() {
      guard let path else { return }
      let added = lines.filter { $0.hasPrefix("+") && !$0.hasPrefix("+++") }.count
      let removed = lines.filter { $0.hasPrefix("-") && !$0.hasPrefix("---") }.count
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
    if !paths.isEmpty {
      files = paths
      patches = chunks
      needsLayout = true
    }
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

  func setCollapsed(_ value: Bool) {
    collapsed = value ? Set(visibleFiles.map(\.path)) : []
    if !value {
      for file in visibleFiles where patches[file.path] == nil { load?(file.path) }
    }
    needsLayout = true
  }

  override func layout() {
    super.layout()
    put(scroll, 0, 0, bounds.width, bounds.height)
    let width = scroll.contentSize.width
    guard width > 0 else { return }
    doc.subviews = []
    var y: CGFloat = 0
    let fileTree = options.showFileTree && width >= 400 ? min(145, width * 0.28) : 0
    let contentWidth = width - fileTree
    for file in visibleFiles {
      let rowStart = y
      let open = !collapsed.contains(file.path)
      if fileTree > 0 {
        let jump = style.button(file.path) { [weak self] in
          guard let self else { return }
          scroll.contentView.scroll(to: NSPoint(x: 0, y: rowStart))
          scroll.reflectScrolledClipView(scroll.contentView)
        }
        jump.alignment = .left
        jump.lineBreakMode = .byTruncatingMiddle
        jump.font = style.font(-3)
        doc.put(jump, 5, CGFloat(doc.subviews.filter { $0.identifier?.rawValue == "file-tree" }.count) * 24,
          fileTree - 10, 24)
        jump.identifier = NSUserInterfaceItemIdentifier("file-tree")
      }
      let expand = style.button(file.path, open ? "chevron.down" : "chevron.right") { [weak self] in
        guard let self else { return }
        if !collapsed.insert(file.path).inserted {
          collapsed.remove(file.path)
          if patches[file.path] == nil { load?(file.path) }
        }
        needsLayout = true
      }
      expand.imagePosition = .imageLeading
      expand.alignment = .left
      expand.font = style.font(-2)
      expand.setAccessibilityLabel(file.path + (open ? ", expanded" : ", collapsed"))
      let add = style.label("+\(file.added)", -3, style.codeAdded)
      let remove = style.label("−\(file.removed)", -3, style.codeRemoved)
      add.alignment = .right
      remove.alignment = .right
      let marker = file.removed == 0 ? "plus.square" : file.added == 0 ? "minus.square" : "square"
      let icon = NSImageView(image: NSImage(systemSymbolName: marker, accessibilityDescription: nil) ?? NSImage())
      icon.contentTintColor = file.removed == 0 ? style.codeAdded : file.added == 0 ? style.codeRemoved : style.blue
      let header = style.label(file.path, -2, style.text, .regular)
      header.lineBreakMode = .byTruncatingMiddle
      header.setAccessibilityElement(false)
      expand.title = ""
      expand.imagePosition = .imageOnly
      doc.put(expand, fileTree + 3, y, 27, 27)
      doc.put(icon, fileTree + 28, y + 7, 13, 13)
      doc.put(header, fileTree + 46, y + 5, max(0, contentWidth - 138), 18)
      doc.put(add, width - 83, y + 5, 35, 18)
      doc.put(remove, width - 44, y + 5, 35, 18)
      y += 27
      guard open, let patch = patches[file.path] else { continue }
      let context = expandedContext.contains(file.path)
      let hunks = Self.numberedLines(patch, hideWhitespace: options.hideWhitespace, showContext: context)
      let streams = split ? [hunks.filter { $0.kind != "+" }, hunks.filter { $0.kind != "-" }] : [hunks]
      let lane = contentWidth / CGFloat(streams.count)
      let heights = streams.enumerated().map { index, lines in
        addRows(lines, name: file.path, x: fileTree + lane * CGFloat(index), y: y, width: lane)
      }
      y += heights.max() ?? 0
      if patch.split(separator: "\n").contains(where: { $0.hasPrefix(" ") }) {
        let more = style.button(context ? "Hide unchanged context" : "More unchanged context may be available",
          context ? "chevron.up" : "chevron.down") { [weak self] in
          guard let self else { return }
          if !expandedContext.insert(file.path).inserted { expandedContext.remove(file.path) }
          needsLayout = true
        }
        more.imagePosition = .imageLeading
        more.alignment = .left
        more.font = style.font(-3)
        more.contentTintColor = style.muted
        doc.put(more, fileTree + 10, y, max(0, contentWidth - 20), 25)
        y += 25
      }
    }
    doc.frame = NSRect(x: 0, y: 0, width: width, height: y)
  }

  struct Line {
    let kind: Character
    let old, new: Int?
    let text: String
  }

  static func numberedLines(_ patch: String, hideWhitespace: Bool, showContext: Bool) -> [Line] {
    var lines = [Line]()
    var old = 0, new = 0
    var inHunk = false
    for row in patch.split(separator: "\n", omittingEmptySubsequences: false) {
      if row.hasPrefix("@@ ") {
        let ranges = row.split(separator: " ")
        guard ranges.count > 2,
          let oldStart = ranges[1].dropFirst().split(separator: ",").first.flatMap({ Int($0) }),
          let newStart = ranges[2].dropFirst().split(separator: ",").first.flatMap({ Int($0) })
        else { continue }
        old = oldStart; new = newStart; inHunk = true
        continue
      }
      if row.hasPrefix("diff --git ") { inHunk = false }
      guard inHunk, let kind = row.first, " +-".contains(kind) else { continue }
      if kind != " " || showContext || lines.count < 5 {
        lines.append(Line(kind: kind, old: kind == "+" ? nil : old, new: kind == "-" ? nil : new,
          text: String(row.dropFirst())))
      }
      if kind != "+" { old += 1 }
      if kind != "-" { new += 1 }
      if lines.count == 2_000 { break }
    }
    guard hideWhitespace else { return lines }
    var ignored = Set<Int>()
    for index in lines.indices.dropLast() where lines[index].kind == "-" && lines[index + 1].kind == "+" {
      if lines[index].text.filter({ !$0.isWhitespace }) == lines[index + 1].text.filter({ !$0.isWhitespace }) {
        ignored.formUnion([index, index + 1])
      }
    }
    return lines.enumerated().compactMap { ignored.contains($0.offset) ? nil : $0.element }
  }

  private func addRows(_ lines: [Line], name: String, x: CGFloat, y: CGFloat, width: CGFloat) -> CGFloat {
    guard !lines.isEmpty, width > 45 else { return 0 }
    let rendered = NSMutableAttributedString()
    let font = style.font(-2, mono: true)
    let paragraph = NSMutableParagraphStyle()
    paragraph.minimumLineHeight = 18
    paragraph.maximumLineHeight = 18
    paragraph.lineBreakMode = (options.wrap ?? style.wordWrap) ? .byCharWrapping : .byClipping
    for line in lines {
      let tint = line.kind == "+" ? style.codeAdded : line.kind == "-" ? style.codeRemoved : style.muted
      let gutter = String(format: "%4d  ", line.new ?? line.old ?? 0)
      rendered.append(NSAttributedString(string: gutter, attributes: [
        .font: font, .foregroundColor: tint, .paragraphStyle: paragraph,
      ]))
      let code = NSMutableAttributedString(attributedString: style.highlight(
        line.text + "\n", language: (name as NSString).pathExtension))
      code.addAttributes([.paragraphStyle: paragraph, .font: font], range: NSRange(location: 0, length: code.length))
      rendered.append(code)
      if line.kind != " " {
        let length = gutter.utf16.count + code.length
        rendered.addAttribute(diffRowTint, value: tint,
          range: NSRange(location: rendered.length - length, length: length))
      }
    }
    let storage = NSTextStorage(attributedString: rendered)
    let layout = NSLayoutManager()
    let container = NSTextContainer(size: NSSize(width: width - 8, height: .greatestFiniteMagnitude))
    storage.addLayoutManager(layout)
    layout.addTextContainer(container)
    let view = DiffInkView(frame: NSRect(x: 0, y: 0, width: width, height: 0), textContainer: container)
    view.documentStorage = storage
    view.isEditable = false
    view.isSelectable = true
    view.drawsBackground = false
    view.canvasColor = style.canvas
    view.textContainerInset = NSSize(width: 4, height: 0)
    layout.ensureLayout(for: container)
    let height = ceil(layout.usedRect(for: container).height)

    doc.put(view, x, y, width, height)
    return height
  }
}
