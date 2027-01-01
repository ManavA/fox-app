import AppKit
import FoxKit

enum Block {
  case prose(String)
  case code(String, String)
  case picture(String, String)
  case table(String)
  static func split(_ text: String) -> [Block] { parse(text).parts }

  static func parse(_ text: String) -> (parts: [Block], hasOpenFence: Bool) {
    var parts = [Block]()
    var lines = [String]()
    var language: String?
    var fence: (marker: Character, count: Int)?
    func flush() {
      let value = lines.joined(separator: "\n")
      if let language {
        parts.append(.code(language, value))
      } else if !value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
        parts.append(.prose(value))
      }
      lines = []
    }
    let source = text.components(separatedBy: "\n")
    var index = 0
    while index < source.count {
      let line = source[index]
      index += 1
      let indent = line.prefix(while: { $0 == " " }).count
      let trimmed = line.dropFirst(indent)
      let marker = trimmed.first
      let delimiter = trimmed.prefix(while: { $0 == marker && ($0 == "`" || $0 == "~") })
      if indent <= 3, let marker, marker == "`" || marker == "~", delimiter.count >= 3 {
        let rest = trimmed.dropFirst(delimiter.count).trimmingCharacters(in: .whitespaces)
        if let opening = fence {
          if opening.marker == marker, delimiter.count >= opening.count, rest.isEmpty {
            flush()
            language = nil
            fence = nil
          } else {
            lines.append(line)
          }
        } else if marker != "`" || !rest.contains("`") {
          flush()
          language = rest
          fence = (marker, delimiter.count)
        } else {
          lines.append(line)
        }
      } else if language == nil, index < source.count,
        let header = Style.tableCells(line), let rules = Style.tableCells(source[index]),
        header.count == rules.count, rules.allSatisfy(Style.isTableSeparator) {
        flush()
        let start = index - 1
        index += 1
        while index < source.count, Style.tableCells(source[index])?.count == header.count {
          index += 1
        }
        parts.append(.table(source[start..<index].joined(separator: "\n")))
      } else if language == nil, line.contains("![") {
        var tail = line[...]
        while let range = tail.range(of: #"!\[[^\]]*\]\([^)]+\)"#, options: .regularExpression) {
          lines.append(String(tail[..<range.lowerBound]))
          flush()
          let pair = tail[range].dropFirst(2).dropLast().components(separatedBy: "](")
          parts.append(.picture(pair[0], pair[1]))
          tail = tail[range.upperBound...]
        }
        lines.append(String(tail))
      } else {
        lines.append(line)
      }
    }
    flush()
    return (parts, fence != nil)
  }
}

@MainActor struct StreamingCodeHighlight {
  let source: String
  let language: String
  let palette: [String: NSColor]
  let font: NSFont
  let text: NSColor
  let value: NSAttributedString
}

extension MessageRow {
  private func streamingHighlight(_ source: String, language: String, style: Style)
    -> NSMutableAttributedString
  {
    // The open line can contain half a token. Color it after the stream reaches a newline.
    let boundary = source.lastIndex(where: \.isNewline).map { source.index(after: $0) } ?? source.startIndex
    let complete = String(source[..<boundary])
    let font = style.font(-1, mono: true)
    let cached: NSAttributedString
    if let saved = streamingCode, saved.source == complete, saved.language == language,
      saved.font == font, saved.palette == style.code, saved.text == style.text
    {
      cached = saved.value
    } else {
      cached = style.highlight(complete, language: language, inlineShell: true)
      streamingCode = StreamingCodeHighlight(source: complete, language: language, palette: style.code,
        font: font, text: style.text, value: cached)
    }
    let value = NSMutableAttributedString(attributedString: cached)
    value.append(NSAttributedString(string: String(source[boundary...]).monospacedTextPresentation,
      attributes: [.font: font, .foregroundColor: style.code["foreground"] ?? style.text]))
    return value
  }
}

extension MessageRow {
  private static let wrapLinesIcon: NSImage = {
    let image = NSImage(size: NSSize(width: 16, height: 16), flipped: true) { _ in
      let lines = NSBezierPath()
      lines.lineWidth = Measures.thinStroke
      lines.lineCapStyle = .round
      lines.lineJoinStyle = .round
      lines.move(to: NSPoint(x: 2, y: 4))
      lines.line(to: NSPoint(x: 14, y: 4))
      lines.move(to: NSPoint(x: 2, y: 8))
      lines.line(to: NSPoint(x: 12, y: 8))
      lines.curve(
        to: NSPoint(x: 12, y: 13), controlPoint1: NSPoint(x: 15, y: 8),
        controlPoint2: NSPoint(x: 15, y: 13))
      lines.line(to: NSPoint(x: 8, y: 13))
      lines.move(to: NSPoint(x: 10, y: 11))
      lines.line(to: NSPoint(x: 8, y: 13))
      lines.line(to: NSPoint(x: 10, y: 15))
      lines.move(to: NSPoint(x: 2, y: 12))
      lines.line(to: NSPoint(x: 5, y: 12))
      NSColor.black.setStroke()
      lines.stroke()
      return true
    }
    image.isTemplate = true
    return image
  }()

  func renderBlocks(_ item: ChatMessage, _ s: Style, _ width: CGFloat) -> Surface {
    let stack = Surface()
    var resting = [NSView]()
    defer { if !resting.isEmpty { Quiet.attach(stack) { [resting] in resting } } }
    var y: CGFloat = 0
    let parsed = Block.parse(item.text)
    if !item.streaming || !parsed.hasOpenFence { streamingCode = nil }
    for (index, part) in parsed.parts.enumerated() {
      if index > 0 { y += Measures.blockGap }
      switch part {
      case .prose(let value), .table(let value):
        var segment = item
        segment.text = value
        let table: Bool
        if case .table = part { table = true } else { table = false }
        let room = width
        let measure = table ? max(s.tableMinimumWidth(value), min(room, s.tableWidth(value))) : min(width, s.readingMeasure)
        let prose = TranscriptText()
        prose.chipRadius = s.corner(Measures.highlightRadius)
        prose.openFile = openFileLink
        prose.openLink = openLink
        prose.fileActions = fileLinkActions
        prose.fileDrag = { [weak self] in self?.fileDrag(path: $0.path) }
        let height = prose.bind(decorate(s.rich(segment, tableRule: 1, width: table ? measure : nil), in: prose, style: s), width: measure)
        if table, measure > room {
          let scroll = SidewaysScroll()
          scroll.documentView = prose
          prose.frame = NSRect(x: 0, y: 0, width: measure, height: height)
          stack.put(scroll, 0, y, room, height)
        } else {
          stack.put(prose, 0, y, measure, height)
        }
        y += height
        if table {
          let copy = s.button("Copy table", "square.on.square") {}
          copy.image = ChromeGlyph.shared(.copy, size: Measures.disclosureSymbol)
          copy.run = { [weak copy, weak prose] in
            guard let copy, let prose else { return }
            Self.tableCopyMenu(value, view: prose, button: copy, style: s)
              .popUp(positioning: nil, at: .zero, in: copy)
          }
          copy.contentTintColor = s.muted
          copy.setInteraction(hover: s.hover, pressed: s.pressed)
          copy.paint(s.canvas, s.corner(6))
          stack.put(copy, min(room - 24, measure + 4), y - height + 8, 24, 24)
          resting.append(copy)
        }
      case .picture(let alt, let path):
        let button = PreviewButton(alt.isEmpty ? "Image" : alt, style: s)
        stack.put(button, 0, y, width, 142)
        y += 142
        if let url = webAddress(path) {
          button.title = "Load image from " + (url.host ?? "")
          button.external = url
        } else if let remote, let thread {
          let prefix = "/api/attachments/"
          let resource =
            path.hasPrefix(prefix)
            ? ["_tag": "attachment", "attachmentId": String(path.dropFirst(prefix.count))]
            : ["_tag": "workspace-file", "threadId": thread, "path": path]
          button.task = Task { [weak button] in
            do {
              let bytes = try await remote.asset(resource)
              button?.show(bytes)
            } catch { button?.title = "Image unavailable: " + alt }
          }
        }
      case .code(let language, let source):
        let card = Surface()
        card.paintChrome(s.codeBackground, radius: s.corner(Measures.controlRadius), edge: s.codeLine)
        card.layer?.masksToBounds = true
        let copy = s.button("Copy code", "square.on.square") {}
        copy.image = s.symbol("square.on.square", size: Measures.disclosureSymbol)
        let writeClipboardItem = clipboardWriter
        copy.run = { [weak copy] in
          let item = NSPasteboardItem()
          item.setString(source, forType: .string)
          if writeClipboardItem(item), let copy {
            Self.copied(copy, initialLabel: "Copy code", style: s)
          }
        }
        let scroll = OverlayScroll.forText()
        let text = scroll.documentView as! NSTextView
        text.isEditable = false
        text.drawsBackground = false
        text.textContainerInset = NSSize(width: 0, height: 4)
        scroll.drawsBackground = false
        let lineHeight = Measures.codeBaselineStep + s.size - 15
        let paragraph = NSMutableParagraphStyle()
        paragraph.minimumLineHeight = lineHeight
        let highlighted: NSMutableAttributedString
        if item.streaming, parsed.hasOpenFence, index == parsed.parts.count - 1 {
          highlighted = streamingHighlight(source, language: language, style: s)
        } else {
          highlighted = NSMutableAttributedString(
            attributedString: s.highlight(source, language: language, inlineShell: true))
        }
        highlighted.addAttribute(.paragraphStyle, value: paragraph, range: NSRange(location: 0, length: highlighted.length))
        text.textStorage?.setAttributedString(decorate(highlighted, in: text, style: s))
        let wrap = s.button("Wrap lines") {}
        for control in [wrap, copy] {
          control.contentTintColor = s.codeMuted
          control.setInteraction(hover: s.hover, pressed: s.pressed)
          control.setChromeFocus(s.accent)
        }
        let tools = Surface()
        tools.paint(s.codeBackground, s.corner(Measures.rowRadius))
        let name = s.label(language, -3, s.codeMuted)
        var controls = [wrap, copy]
        if let command = Block.shellCommand(language, source: source), !item.streaming, let runCode {
          let run = s.button("Run in terminal", "play") { runCode(command) }
          run.contentTintColor = s.codeMuted
          controls.insert(run, at: 0)
        }
        let control = Measures.codeControl
        var toolsWidth: CGFloat = 6
        if !language.isEmpty {
          let size = name.fittingSize
          tools.put(name, toolsWidth, floor((control - size.height) / 2), size.width, size.height)
          toolsWidth += size.width + 6
        }
        for button in controls {
          tools.put(button, toolsWidth, 0, control, control)
          toolsWidth += control + Measures.codeControlGap
        }
        toolsWidth -= Measures.codeControlGap
        let contentInset = Measures.codePadding - (text.textContainer?.lineFragmentPadding ?? 0)
        let wrapKey = item.id + ":" + String(index)
        let wrapState = codeWrapState
        let wraps = wrapState?.overrides[wrapKey] ?? s.wordWrap
        let edge = Measures.codeEdge - text.textContainerInset.height
        var top = edge
        var height: CGFloat = 0
        if let container = text.textContainer, let manager = text.layoutManager {
          container.widthTracksTextView = false
          container.containerSize = NSSize(width: wraps ? max(1, width - 2 * contentInset - 2 * text.textContainerInset.width)
            : .greatestFiniteMagnitude, height: .greatestFiniteMagnitude)
          manager.ensureLayout(for: container)
          height = min(380, ceil(manager.usedRect(for: container).height + 2 * text.textContainerInset.height))
          if manager.numberOfGlyphs > 0, let font = highlighted.attribute(.font, at: 0, effectiveRange: nil) as? NSFont {
            let line = manager.lineFragmentRect(forGlyphAt: 0, effectiveRange: nil)
            let center = manager.location(forGlyphAt: 0).y - font.capHeight / 2
            top = min(2 * edge, max(0, edge + line.height / 2 - center))
          }
        }
        card.put(scroll, contentInset, top, width - 2 * contentInset, height)
        card.put(tools, width - toolsWidth - 8, 8, toolsWidth, control)
        func update(_ wrapped: Bool, text: NSTextView, scroll: OverlayScroll, button: ActionButton)
        {
          guard let container = text.textContainer, let manager = text.layoutManager else { return }
          text.isHorizontallyResizable = !wrapped
          container.widthTracksTextView = wrapped
          let visible = scroll.contentSize
          if wrapped { text.setFrameSize(visible) }
          container.containerSize = NSSize(
            width: wrapped
              ? max(1, visible.width - 2 * text.textContainerInset.width)
              : CGFloat.greatestFiniteMagnitude,
            height: CGFloat.greatestFiniteMagnitude)
          manager.ensureLayout(for: container)
          let used = manager.usedRect(for: container)
          text.setFrameSize(
            NSSize(
              width: wrapped
                ? visible.width
                : max(visible.width, ceil(used.maxX + 2 * text.textContainerInset.width)),
              height: max(visible.height, ceil(used.maxY + 2 * text.textContainerInset.height))))
          scroll.fitScrollers(horizontal: !wrapped, vertical: true)
          let title = wrapped ? "Disable line wrap" : "Wrap lines"
          button.state = wrapped ? .on : .off
          button.image = Self.wrapLinesIcon
          button.interaction = { [weak button] hovering, pressing in
            button?.paint(pressing ? s.pressed : hovering || wrapped ? s.hover : .clear,
              s.corner(Measures.rowRadius))
          }
          button.interaction?(false, false)
          button.imagePosition = .imageOnly
          button.toolTip = title
          button.setAccessibilityLabel(title)
          if wrapped {
            scroll.contentView.scroll(to: NSPoint(x: 0, y: scroll.contentView.bounds.minY))
          }
        }
        wrap.setAccessibilityRole(.checkBox)
        update(wraps, text: text, scroll: scroll, button: wrap)
        wrap.run = { [weak text, weak scroll, weak wrap, resizeOutput] in
          guard let text, let scroll, let wrap else { return }
          let wrapped = text.isHorizontallyResizable
          wrapState?.overrides[wrapKey] = wrapped
          update(wrapped, text: text, scroll: scroll, button: wrap)
          resizeOutput?()
        }
        Quiet.attach(card) { [tools] }
        var h = height + 2 * edge
        if language.lowercased() == "mermaid" {
          let web = s.button("Open in web view", nil, { [openWeb] in openWeb?() })
          web.contentTintColor = s.accent
          card.put(web, 6, h, 150, 26)
          h += 30
        }
        stack.put(card, 0, y, width, h)
        y += h
      }
    }
    stack.frame.size = NSSize(width: width, height: y)
    return stack
  }
}


extension MessageRow {
  private static func copied(_ button: ActionButton, initialLabel: String, style: Style) {
    button.setAccessibilityLabel("Copied")
    button.toolTip = "Copied"
    button.image = style.symbol("checkmark", size: Measures.disclosureSymbol)
    button.feedbackTask?.cancel()
    button.feedbackTask = Task { @MainActor [weak button] in
      do { try await Task.sleep(for: .milliseconds(1200)) } catch { return }
      button?.setAccessibilityLabel(initialLabel)
      button?.toolTip = initialLabel
      button?.image = style.symbol("square.on.square", size: Measures.disclosureSymbol)
    }
  }

  static func tableCopyMenu(
    _ markdown: String, view: NSTextView, button: ActionButton, style: Style,
    write: @escaping @MainActor (NSPasteboardItem) -> Bool = MessageRow.writeClipboard
  ) -> NSMenu {
    let menu = NSMenu()
    menu.appearance = style.appearance
    let table = MarkdownTableClipboard(markdown)
    func add(_ title: String, _ content: @escaping () -> NSPasteboardItem?) {
      menu.chatAction(title) { [weak button] in
        guard let item = content() else { return }
        if write(item), let button {
          copied(button, initialLabel: "Copy table", style: style)
        }
      }
    }
    func textItem(_ text: String, html: String? = nil) -> NSPasteboardItem {
      let item = NSPasteboardItem()
      item.setString(text, forType: .string)
      if let html { item.setString("<meta charset=\"utf-8\">" + html, forType: .html) }
      return item
    }
    add("Copy as Markdown") { textItem(markdown) }
    add("Copy as CSV") { textItem(table.csv) }
    add("Copy as HTML") { textItem(table.html, html: table.html) }
    add("Copy for chat apps") {
      textItem(table.chatText, html: "<pre>" + MarkdownTableClipboard.escapeHTML(table.aligned) + "</pre>")
    }
    if view.bounds.width > 0, view.bounds.height > 0 {
      add("Copy as PNG") { [weak view] in
        guard let view, let bitmap = view.bitmapImageRepForCachingDisplay(in: view.bounds) else { return nil }
        view.cacheDisplay(in: view.bounds, to: bitmap)
        guard let png = bitmap.representation(using: .png, properties: [:]) else { return nil }
        let item = NSPasteboardItem()
        item.setData(png, forType: .png)
        return item
      }
    }
    return menu
  }
}

@MainActor struct MarkdownTableClipboard {
  let rows: [[String]]
  let alignments: [NSTextAlignment]

  init(_ markdown: String) {
    let lines = markdown.components(separatedBy: .newlines)
    let markers = lines.dropFirst().first.flatMap(Style.tableCells) ?? []
    let cellsByRow = ([lines.first].compactMap { $0 } + lines.dropFirst(2))
      .compactMap(Style.tableCells).map { cells in
        cells.map { cell in
          (try? AttributedString(markdown: cell,
            options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)))
            .map { String($0.characters) } ?? cell
        }
      }
    rows = cellsByRow
    alignments = markers.enumerated().map { index, marker in
      if marker.hasSuffix(":") { return marker.hasPrefix(":") ? .center : .right }
      if marker.hasPrefix(":") { return .left }
      let column = cellsByRow.dropFirst().compactMap { $0.indices.contains(index) ? $0[index] : nil }
      return !column.isEmpty && column.allSatisfy { Double($0) != nil } ? .right : .left
    }
  }

  var csv: String {
    rows.map { cells in
      cells.map { cell in
        guard cell.contains(where: { $0 == "," || $0 == "\"" || $0.isNewline }) else { return cell }
        return "\"" + cell.replacingOccurrences(of: "\"", with: "\"\"") + "\""
      }.joined(separator: ",")
    }.joined(separator: "\r\n")
  }

  var html: String {
    func row(_ cells: [String], tag: String) -> String {
      "<tr>" + cells.enumerated().map { index, cell in
        let alignment = alignments.indices.contains(index) ? alignments[index] : .left
        let value = alignment == .right ? "right" : alignment == .center ? "center" : "left"
        return "<" + tag + " style=\"text-align:" + value + "\">" + Self.escapeHTML(cell) + "</" + tag + ">"
      }.joined() + "</tr>"
    }
    guard let header = rows.first else { return "" }
    return "<table><thead>" + row(header, tag: "th") + "</thead><tbody>"
      + rows.dropFirst().map { row($0, tag: "td") }.joined() + "</tbody></table>"
  }

  var aligned: String {
    guard let header = rows.first else { return "" }
    let widths = header.indices.map { index in rows.map { $0[index].count }.max() ?? 1 }
    func line(_ cells: [String]) -> String {
      cells.enumerated().map { index, value in
        let padding = max(0, widths[index] - value.count)
        let alignment = alignments.indices.contains(index) ? alignments[index] : .left
        let leading = alignment == .right ? padding : alignment == .center ? padding / 2 : 0
        return String(repeating: " ", count: leading) + value
          + String(repeating: " ", count: padding - leading)
      }.joined(separator: "  ").replacingOccurrences(of: #" +$"#, with: "", options: .regularExpression)
    }
    return ([line(header), widths.map { String(repeating: "-", count: max(1, $0)) }.joined(separator: "  ")]
      + rows.dropFirst().map(line)).joined(separator: "\n")
  }

  var chatText: String {
    var fence = "```"
    let text = aligned
    while text.contains(fence) { fence.append("`") }
    return fence + "\n" + text + "\n" + fence
  }

  static func escapeHTML(_ text: String) -> String {
    text.replacingOccurrences(of: "&", with: "&amp;")
      .replacingOccurrences(of: "<", with: "&lt;")
      .replacingOccurrences(of: ">", with: "&gt;")
  }
}
