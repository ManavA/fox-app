import AppKit
import FoxKit

enum Block {
  case prose(String)
  case code(String, String)
  case picture(String, String)
  case table(String)
  static func split(_ text: String) -> [Block] {
    var parts = [Block]()
    var lines = [String]()
    var language: String?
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
      if line.hasPrefix("```") {
        flush()
        language =
          language == nil ? String(line.dropFirst(3)).trimmingCharacters(in: .whitespaces) : nil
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
    return parts
  }
}

extension MessageRow {
  private static let wrapLinesIcon: NSImage = {
    let image = NSImage(size: NSSize(width: 16, height: 16), flipped: true) { _ in
      let lines = NSBezierPath()
      lines.lineWidth = 1.3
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
    var y: CGFloat = 0
    for (index, part) in Block.split(item.text).enumerated() {
      switch part {
      case .prose(let value), .table(let value):
        var segment = item
        segment.text = value
        let table: Bool
        if case .table = part { table = true } else { table = false }
        let measure = table ? width : min(width, s.readingMeasure)
        let prose = TranscriptText()
        prose.openFile = openFileLink
        let height = prose.bind(decorate(s.rich(segment), in: prose, style: s), width: measure)
        stack.put(prose, 0, y, measure, height)
        y += height
        if table {
          let copy = s.button("Copy table", "doc.on.doc") {
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(value, forType: .string)
          }
          stack.put(copy, width - 25, y + 2, 25, 24)
          y += 26
        }
        y += 10
      case .picture(let alt, let path):
        let button = PreviewButton(alt.isEmpty ? "Image" : alt, style: s)
        stack.put(button, 0, y, width, 142)
        y += 150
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
        card.paint(s.codeBackground, 8, s.line)
        let bar = Surface()
        bar.paint(s.canvas.mixed(toward: s.codeBackground, amount: s.dark ? 0.4 : 0.22), 7)
        card.put(bar, 1, 1, width - 2, 30)
        let copy = s.button("Copy code", "doc.on.doc") {}
        copy.run = { [weak copy] in
          NSPasteboard.general.clearContents()
          NSPasteboard.general.setString(source, forType: .string)
          copy?.setAccessibilityLabel("Copied")
          copy?.toolTip = "Copied"
          copy?.image = NSImage(systemSymbolName: "checkmark", accessibilityDescription: nil)
          Task { @MainActor [weak copy] in
            try? await Task.sleep(for: .seconds(2))
            copy?.setAccessibilityLabel("Copy code")
            copy?.toolTip = "Copy code"
            copy?.image = NSImage(systemSymbolName: "doc.on.doc", accessibilityDescription: nil)
          }
        }
        let scroll = OverlayScroll.forText()
        let text = scroll.documentView as! NSTextView
        text.isEditable = false
        text.backgroundColor = s.codeBackground
        text.textContainerInset = NSSize(width: 5, height: 4)
        scroll.backgroundColor = s.codeBackground
        text.textStorage?.setAttributedString(decorate(s.highlight(source, language: language), in: text, style: s))
        let wrap = s.button("Wrap lines") {}
        for control in [wrap, copy] {
          control.contentTintColor = s.codeMuted
          control.setInteraction(hover: s.hover, pressed: s.pressed)
        }
        let lines = source.utf8.reduce(1) { $0 + ($1 == 10 ? 1 : 0) }
        let height = min(380, ceil(CGFloat(lines) * (s.size + 3) + 10))
        let languages = ["typescript": "TS", "ts": "TS", "javascript": "JS", "js": "JS",
          "swift": "SW", "bash": "$", "sh": "$", "zsh": "$", "shell": "$", "python": "PY"]
        let name = s.label(languages[language.lowercased()] ?? (language.isEmpty ? "Code" : language),
          -3, s.codeMuted, .medium)
        name.setAccessibilityLabel(language.isEmpty ? "Code" : language)
        let nameHeight = ceil(name.fittingSize.height)
        card.put(name, 12, floor((32 - nameHeight) / 2), width - 82, nameHeight)
        card.put(copy, width - 33, 4, 24, 24)
        card.put(wrap, width - 61, 4, 24, 24)
        card.put(scroll, 8, 32, width - 16, height + 3)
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
          let title = wrapped ? "Unwrap lines" : "Wrap lines"
          button.image =
            wrapped
            ? NSImage(systemSymbolName: "text.alignleft", accessibilityDescription: title)
            : Self.wrapLinesIcon
          button.imagePosition = .imageOnly
          button.toolTip = title
          button.setAccessibilityLabel(title)
          if wrapped {
            scroll.contentView.scroll(to: NSPoint(x: 0, y: scroll.contentView.bounds.minY))
          }
        }
        let wrapKey = item.id + ":" + String(index)
        let wrapState = codeWrapState
        update(wrapState?.enabled.contains(wrapKey) == true, text: text, scroll: scroll, button: wrap)
        wrap.run = { [weak text, weak scroll, weak wrap] in
          guard let text, let scroll, let wrap else { return }
          let wrapped = text.isHorizontallyResizable
          if wrapped { wrapState?.enabled.insert(wrapKey) } else { wrapState?.enabled.remove(wrapKey) }
          update(wrapped, text: text, scroll: scroll, button: wrap)
        }
        if let command = Block.shellCommand(language, source: source), !item.streaming, let runCode {
          let run = s.button("Run in terminal", "play") { runCode(command) }
          run.contentTintColor = s.codeMuted
          card.put(run, width - 89, 4, 24, 24)
        }
        var h = height + 37
        if language.lowercased() == "mermaid" {
          let web = s.button("Open in web view", nil, { [openWeb] in openWeb?() })
          web.contentTintColor = s.accent
          card.put(web, 6, h, 150, 26)
          h += 30
        }
        stack.put(card, 0, y, width, h)
        y += h + 10
      }
    }
    stack.frame.size = NSSize(width: width, height: y)
    return stack
  }
}
