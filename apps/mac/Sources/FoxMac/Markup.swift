import AppKit
import FoxKit

extension Style {
  func rich(_ message: ChatMessage) -> NSAttributedString {
    let body = NSMutableAttributedString()
    let para = NSMutableParagraphStyle()
    para.lineSpacing = 3
    para.lineBreakMode = .byWordWrapping
    func add(_ value: String, _ f: NSFont, _ color: NSColor, _ bg: NSColor? = nil) {
      var attrs: [NSAttributedString.Key: Any] = [
        .font: f, .foregroundColor: color, .paragraphStyle: para,
      ]
      attrs[.backgroundColor] = bg
      body.append(NSAttributedString(string: value, attributes: attrs))
    }
    let mono = font(-1, mono: true)
    let prose = font(0, dark ? .init(-0.14) : .regular)
    var code = false
    var inTable = false
    for line in message.text.trimmingCharacters(in: .newlines).components(separatedBy: "\n") {
      if message.role == .assistant && line.hasPrefix("```") {
        code.toggle()
        continue
      }
      if message.role == .assistant && !code && line.hasPrefix("|") && line.hasSuffix("|") {
        let cells = line.dropFirst().dropLast().split(
          separator: "|", omittingEmptySubsequences: false
        ).map { $0.trimmingCharacters(in: .whitespaces) }
        if cells.allSatisfy({ $0.allSatisfy { "-:".contains($0) } }) { continue }
        let table = NSMutableParagraphStyle()
        table.tabStops = []
        table.defaultTabInterval = size * 6
        table.lineSpacing = 5
        if body.length > 0 { add("\n", prose, text) }
        let row = cells.joined(separator: "\t").replacingOccurrences(of: "`", with: "")
        body.append(
          NSAttributedString(
            string: row,
            attributes: [
              .font: font(-1, inTable ? .regular : .medium, mono: true),
              .foregroundColor: inTable ? text : muted, .paragraphStyle: table,
            ]))
        inTable = true
        continue
      }
      inTable = false
      if body.length > 0 { add("\n", prose, text) }
      if case .approval = message.detail {
        add(line, mono, text)
      } else if message.role == .diff {
        let color =
          line.hasPrefix("+++") || line.hasPrefix("---")
          ? muted : line.hasPrefix("+") ? green : line.hasPrefix("-") ? red : muted
        add(line, mono, color)
      } else if code || message.role == .tool {
        let start = body.length
        add(line, mono, text)
        let source = line as NSString
        for match in Self.tokens.matches(
          in: line, range: NSRange(location: 0, length: source.length))
        {
          let token = source.substring(with: match.range)
          let c =
            token.hasPrefix("//")
            ? muted
            : token.hasPrefix("\"") ? green : token.first?.isNumber == true ? amber : keyword
          body.addAttribute(
            .foregroundColor, value: c,
            range: NSRange(location: start + match.range.location, length: match.range.length))
        }
      } else {
        let heading = line.hasPrefix("#")
        let plain =
          heading
          ? String(line.drop(while: { $0 == "#" || $0 == " " }))
          : line.replacingOccurrences(of: "^- ", with: "• ", options: .regularExpression)
        if !plain.contains(where: { "*_[]`~".contains($0) }) {
          add(plain, heading ? font(2, .medium) : prose, text)
          continue
        }
        let parsed = try? AttributedString(
          markdown: plain, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))
        guard let parsed else {
          add(plain, font(), text)
          continue
        }
        for run in parsed.runs {
          let intent = run.inlinePresentationIntent
          let inline = intent?.contains(.code) == true
          let bold = heading || intent?.contains(.stronglyEmphasized) == true
          var f = inline ? mono : bold ? font(heading ? 2 : 0, .medium) : prose
          if intent?.contains(.emphasized) == true {
            f = NSFontManager.shared.convert(f, toHaveTrait: .italicFontMask)
          }
          let start = body.length
          add(
            String(parsed[run.range].characters), f, inline || run.link != nil ? accent : text,
            inline ? raised : nil)
          if let link = run.link, ["https", "http"].contains(link.scheme) {
            body.addAttribute(
              .link, value: link, range: NSRange(location: start, length: body.length - start))
          }
        }
      }
    }
    if message.streaming { add(" ▍", font(), accent) }
    return body
  }
  private static let tokens = try! NSRegularExpression(
    pattern:
      #"//.*|"[^"]*"|\b(let|var|func|return|if|else|class|struct|enum|for|in|const|function|async|await|def|import|true|false|nil|[0-9]+)\b"#
  )
}

final class MessageRow: Surface {
  private let box = Surface()
  private lazy var body = NSTextField(wrappingLabelWithString: "")
  private var disclosureButton: ActionButton?
  private var tinted = false

  func bind(
    _ item: ChatMessage, width: CGFloat, style s: Style, open: Bool, answer: String?,
    toggle: @escaping () -> Void, respond: @escaping (String) -> Void
  ) -> CGFloat {
    for child in box.subviews where child !== disclosureButton && !(child is NSTextField) {
      child.removeFromSuperview()
    }
    let column = min(780, width - 32)
    let indent = item.role == .user ? floor(column * 0.14) : 0
    let w = column - indent
    let x = floor((width - column) / 2) + indent

    let disclosure =
      item.role == .tool || (item.role == .assistant && item.text.hasPrefix("<think>"))
    let question = item.role == .question && !item.responses.isEmpty
    let user = item.role == .user
    let inset: CGFloat = user || question || item.role == .diff ? 14 : 2
    var y: CGFloat = inset
    disclosureButton?.isHidden = !disclosure
    if disclosure {
      let title: String
      if item.role == .tool && item.detail != .thinking {
        let summary = String(item.text.prefix(while: { $0 != "\n" }))
        let status = item.state == .completed ? "" : " · " + item.state.rawValue.capitalized
        title = "  " + (summary.isEmpty ? "Tool details" : summary) + status
      } else {
        title = "  Thinking"
      }
      let control = disclosureButton ?? s.button(title, nil, toggle)
      disclosureButton = control
      control.title = title
      control.toolTip = item.text
      control.run = toggle
      control.image = NSImage(
        systemSymbolName: open ? "chevron.down" : "chevron.right", accessibilityDescription: nil)
      control.imagePosition = .imageLeading
      control.alignment = .left
      control.lineBreakMode = .byTruncatingMiddle
      control.font = s.font(-2, .medium, mono: item.role == .tool)
      control.contentTintColor = s.muted
      control.setAccessibilityLabel((open ? "Collapse " : "Expand ") + title)
      box.put(control, inset, y, w - 2 * inset, 24)
      y += 26
    }
    if !disclosure || open {
      body.isHidden = false
      body.isSelectable = true
      var content = item
      content.text = item.displayText
      if disclosure && content.text.hasPrefix("<think>") {
        content.text = String(content.text.dropFirst(7)).replacingOccurrences(
          of: "</think>", with: "")
      }
      body.attributedStringValue = s.rich(content)
      body.setAccessibilityLabel(user ? "You" : item.role.rawValue.capitalized)
      let measure = w - inset * 2
      let height =
        ceil(
          body.cell!.cellSize(forBounds: NSRect(x: 0, y: 0, width: measure, height: 1_000_000))
            .height) + 2
      box.put(body, inset, y, measure, height)
      y += height
    } else {
      (box.subviews.first { $0 is NSTextField })?.isHidden = true
    }
    if question && !item.responses.isEmpty {
      var left = inset
      y += 9
      for choice in item.responses {
        let b = s.button(choice) { respond(choice) }
        b.isEnabled = answer == nil
        let selected = answer == choice
        b.contentTintColor = selected ? s.canvas : s.accent
        b.paint(
          selected ? s.accent : s.canvas, s.terminal ? 0 : 7, s.accent.withAlphaComponent(0.45))
        let length = min(w - 2 * inset, b.intrinsicContentSize.width + 24)
        if left + length > w - inset {
          left = inset
          y += 36
        }
        box.put(b, left, y, length, 30)
        left += length + 8
      }
      y += 30
    }
    y += inset
    if question || user || item.role == .diff {
      tinted = true
      box.paint(
        user ? s.message : s.panel, s.terminal ? 0 : 10,
        question ? s.accent.withAlphaComponent(0.46) : nil)
    } else if tinted {
      box.paint(.clear)
      tinted = false
    }
    put(box, x, 4, w, y)
    return y + (disclosure ? 6 : 14)
  }
}
