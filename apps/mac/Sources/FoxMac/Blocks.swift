import AppKit
import FoxKit

enum Block {
  case prose(String)
  case code(String, String)
  case picture(String, String)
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
    for line in text.components(separatedBy: "\n") {
      if line.hasPrefix("```") {
        flush()
        language =
          language == nil ? String(line.dropFirst(3)).trimmingCharacters(in: .whitespaces) : nil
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
  func renderBlocks(_ item: ChatMessage, _ s: Style, _ width: CGFloat) -> Surface {
    let stack = Surface()
    var y: CGFloat = 0
    for part in Block.split(item.text) {
      switch part {
      case .prose(let value):
        var segment = item
        segment.text = value
        let label = NSTextField(wrappingLabelWithString: "")
        label.attributedStringValue = s.rich(segment)
        label.isSelectable = true
        let height =
          ceil(
            label.cell!.cellSize(forBounds: NSRect(x: 0, y: 0, width: width, height: 1_000_000))
              .height) + 2
        stack.put(label, 0, y, width, height)
        y += height + 8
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
            } catch { button?.title = "Image unavailable · " + alt }
          }
        }
      case .code(let language, let source):
        let card = Surface()
        card.paint(s.panel, s.terminal ? 0 : 8, s.line.withAlphaComponent(0.35))
        let copy = s.button("Copy") {
          NSPasteboard.general.clearContents()
          NSPasteboard.general.setString(source, forType: .string)
        }
        let scroll = NSTextView.scrollableTextView()
        let text = scroll.documentView as! NSTextView
        text.isEditable = false
        text.backgroundColor = s.panel
        var code = item
        code.text = "```\n" + source + "\n```"
        text.textStorage?.setAttributedString(s.rich(code))
        let wrap = s.button("Wrap") {}
        wrap.run = { [weak text, weak scroll, weak wrap] in
          guard let text, let scroll, let wrap else { return }
          let horizontal = !text.isHorizontallyResizable
          text.isHorizontallyResizable = horizontal
          text.textContainer?.widthTracksTextView = !horizontal
          text.textContainer?.containerSize = NSSize(
            width: horizontal ? 100000 : scroll.contentSize.width, height: 1_000_000)
          scroll.hasHorizontalScroller = horizontal
          wrap.title = horizontal ? "Wrap" : "Unwrap"
        }
        let height = min(
          380, CGFloat(source.components(separatedBy: "\n").count) * (s.size + 6) + 24)
        card.put(
          s.label(language.isEmpty ? "Code" : language, -2, s.accent, .medium), 12, 4, width - 133,
          26)
        card.put(copy, width - 58, 3, 52, 26)
        card.put(wrap, width - 124, 3, 64, 26)
        card.put(scroll, 6, 34, width - 12, height)
        wrap.run?()
        var h = height + 40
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
