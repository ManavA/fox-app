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
    let prose = font(0, .init(-0.14))
    var code = false
    var grid: NSTextTable?
    var tableRow = 0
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
        if grid?.numberOfColumns != cells.count {
          let table = NSTextTable()
          table.numberOfColumns = cells.count
          table.layoutAlgorithm = .fixedLayoutAlgorithm
          table.collapsesBorders = true
          grid = table
          tableRow = 0
        }
        if let grid {
          for (column, cell) in cells.enumerated() {
            if body.length > 0 { add("\n", prose, text) }
            let block = NSTextTableBlock(
              table: grid, startingRow: tableRow, rowSpan: 1, startingColumn: column, columnSpan: 1)
            block.setWidth(5, type: .absoluteValueType, for: .padding)
            block.setWidth(1, type: .absoluteValueType, for: .border)
            block.setBorderColor(self.line.withAlphaComponent(0.45))
            block.backgroundColor = tableRow == 0 ? raised : panel
            let paragraph = NSMutableParagraphStyle()
            paragraph.textBlocks = [block]
            body.append(
              NSAttributedString(
                string: cell.isEmpty ? " " : cell.replacingOccurrences(of: "`", with: ""),
                attributes: [
                  .font: font(-1, tableRow == 0 ? .semibold : .regular), .foregroundColor: text,
                  .paragraphStyle: paragraph,
                ]))
          }
          tableRow += 1
          continue
        }
      }
      grid = nil
      if body.length > 0 { add("\n", prose, text) }
      if message.role == .diff {
        let color =
          line.hasPrefix("+++") || line.hasPrefix("---")
          ? muted : line.hasPrefix("+") ? green : line.hasPrefix("-") ? red : muted
        add(line, mono, color)
      } else if code || message.role == .tool || message.requestKind != nil {
        let start = body.length
        add(line, mono, self.code["foreground"] ?? text, codeBackground)
        let source = line as NSString
        for match in Self.tokens.matches(
          in: line, range: NSRange(location: 0, length: source.length))
        {
          let role = Self.tokenRoles.first { match.range(withName: $0).location != NSNotFound }
          let c = role.flatMap { self.code[$0] } ?? text
          body.addAttribute(
            .foregroundColor, value: c,
            range: NSRange(location: start + match.range.location, length: match.range.length))
        }
      } else {
        let heading = line.hasPrefix("#")
        let plain =
          heading
          ? String(line.drop(while: { $0 == "#" || $0 == " " }))
          : line.hasPrefix("- [ ] ")
            ? "☐ " + String(line.dropFirst(6))
            : line.prefix(6).lowercased() == "- [x] "
              ? "☑ " + String(line.dropFirst(6))
              : line.hasPrefix("- ") ? "• " + String(line.dropFirst(2)) : line
        if plain.contains("$") || !plain.contains(where: { "*_[]`~".contains($0) }) {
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
          if let link = run.link, webAddress(link.absoluteString) != nil {
            body.addAttribute(
              .toolTip, value: link.absoluteString,
              range: NSRange(location: start, length: body.length - start))
            body.addAttribute(
              .link, value: link, range: NSRange(location: start, length: body.length - start))
          }
        }
      }
    }
    if message.streaming { add(" ▍", font(), accent) }
    return body
  }
  private static let tokenRoles = ["comment", "string", "type", "number", "keyword", "function"]
  private static let tokens = try! NSRegularExpression(pattern: [
    #"(?<comment>//.*)"#,
    #"(?<string>"[^"]*"|'[^']*')"#,
    #"(?<type>\b(?:number|string|boolean|Int|String|Bool|Double|Float)\b)"#,
    #"(?<number>\b[0-9]+(?:\.[0-9]+)?\b)"#,
    #"(?<keyword>\b(?:let|var|func|return|if|else|class|struct|enum|for|in|const|function|async|await|def|import|true|false|nil)\b)"#,
    #"(?<function>\b[A-Za-z_$][\w$]*)(?=\s*\()"#,
  ].joined(separator: "|"))
}

final class MessageRow: Surface {
  var thread: String?
  var openWeb: (() -> Void)?
  weak var remote: (any ProjectReader)?
  private let box = Surface()
  private lazy var body = NSTextField(wrappingLabelWithString: "")
  private var disclosureButton: ActionButton?
  private var tinted = false

  func bind(
    _ item: ChatMessage, width: CGFloat, style s: Style, open: Bool, answer: String?,
    agent: String, root: String?, proposal: ChatMessage?, groupCount: Int?, showGroup: Bool,
    toggleGroup: @escaping () -> Void, failure: String?,
    toggle: @escaping () -> Void, respond: @escaping (String) -> Void
  ) -> CGFloat {
    for child in box.subviews where child !== disclosureButton && !(child is NSTextField) {
      child.removeFromSuperview()
    }
    let column = min(s.column, width - 32)
    let indent = item.role == .user ? floor(column * 0.10) : 0
    let w = column - indent
    let x = floor((width - column) / 2) + indent

    let disclosure =
      item.role == .diff || item.role == .tool
      || (item.role == .assistant && item.text.hasPrefix("<think>"))
    let question = item.role == .question && !item.responses.isEmpty
    let user = item.role == .user
    let inset: CGFloat = user || question ? 14 : open && disclosure ? 10 : 2
    var y: CGFloat = inset
    if let groupCount {
      let group = s.button(
        "  \(groupCount) steps", showGroup ? "chevron.down" : "chevron.right", toggleGroup)
      group.imagePosition = .imageLeading
      group.alignment = .left
      group.contentTintColor = s.muted
      box.put(group, 2, 2, w - 4, 24)
      if !showGroup {
        disclosureButton?.isHidden = true
        (box.subviews.first { $0 is NSTextField })?.isHidden = true
        if tinted {
          box.paint(.clear)
          tinted = false
        }
        put(box, x, 4, w, 28)
        return 36
      }
      y += 28
    }
    disclosureButton?.isHidden = !disclosure
    if disclosure {
      let title = "  " + item.toolTitle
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
      control.font = s.font(-2, .medium)
      control.contentTintColor = item.state == .failed ? s.red : s.muted
      control.setAccessibilityLabel((open ? "Collapse " : "Expand ") + title)
      box.put(control, inset, y, w - 2 * inset, 24)
      y += 26
    }
    if !disclosure, item.role == .assistant, item.text.contains("```") || item.text.contains("![") {
      body.isHidden = true
      let blocks = renderBlocks(item, s, w - 2 * inset)
      box.put(blocks, inset, y, w - 2 * inset, blocks.frame.height)
      y += blocks.frame.height
    } else if !disclosure || open {
      body.isHidden = false
      body.isSelectable = true
      var content = item
      content.text = item.displayText
      if disclosure && content.text.hasPrefix("<think>") {
        content.text = String(content.text.dropFirst(7)).replacingOccurrences(
          of: "</think>", with: "")
      }
      if let root, item.role == .diff {
        for marker in ["--- ", "+++ "] {
          content.text = content.text.replacingOccurrences(
            of: "\n" + marker + root + "/", with: "\n" + marker)
        }
      }
      if item.needsBody { content.text += "\n" + (failure ?? "Loading…") }
      if case .tool(let input, let output, _) = item.detail, input != nil, let output,
        !output.isEmpty
      {
        content.text = output
      }
      let value = NSMutableAttributedString()
      if case .approval(_, _, _, nil) = item.detail, question {
        let heading = item.approvalHeading(agent)
        value.append(
          NSAttributedString(
            string: heading + "\n\n",
            attributes: [.font: s.font(1, .semibold), .foregroundColor: s.text]))
        if let root, content.text.hasPrefix(root + "/") { content.text.removeFirst(root.count + 1) }
      }
      value.append(s.rich(content))
      if let proposal, case .diff(_, let patch) = proposal.detail {
        var edit = proposal
        edit.text = patch ?? failure ?? "Loading changes…"
        if case .diff(let path, _) = proposal.detail {
          let headers = "--- " + path + "\n+++ " + path + "\n"
          if edit.text.hasPrefix(headers) { edit.text.removeFirst(headers.count) }
        }
        value.append(NSAttributedString(string: "\n\n", attributes: [.font: s.font(-4)]))
        value.append(s.rich(edit))
      }
      body.attributedStringValue = value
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
    for file in item.attachments {
      let button = PreviewButton(file.name, style: s)
      let h: CGFloat = file.type == .image ? 120 : 34
      box.put(button, inset, y, w - 2 * inset, h)
      y += h
      if let remote {
        button.task = Task { [weak button] in
          do {
            let data = try await remote.asset(["_tag": "attachment", "attachmentId": file.id])
            button?.show(data)
          } catch { button?.title = file.name + " (preview unavailable)" }
        }
      }
    }
    if question && !item.responses.isEmpty {
      var left = inset
      y += 9
      for (index, choice) in item.responses.enumerated() {
        let b = s.button(choice) { respond(choice) }
        if case .approval = item.detail, index < 9 {
          b.title = choice + "   ⌥⌘" + String(index + 1)
        }
        b.isEnabled = answer == nil
        let selected = answer == choice
        let primary = selected || (choice == "Allow once" && answer == nil)
        b.contentTintColor = primary ? s.onAccent : s.text
        b.paint(
          primary ? s.accent : s.canvas, 7, s.accent.withAlphaComponent(0.45))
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
    if question || user || (open && disclosure) {
      tinted = true
      box.paint(
        user ? s.message : s.panel, 10,
        question ? s.accent.withAlphaComponent(0.46) : nil)
    } else if tinted {
      box.paint(.clear)
      tinted = false
    }
    put(box, x, 4, w, y)
    return y + (disclosure ? 6 : 14)
  }
}
