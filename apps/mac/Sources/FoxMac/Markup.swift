import AppKit
import FoxKit

extension Style {
  func rich(_ message: ChatMessage, asMarkdown: Bool = false, tableRule: CGFloat = 1,
    width: CGFloat? = nil) -> NSAttributedString {
    if message.role == .diff { return highlight(message.text, language: "diff") }
    if message.isCommand == true || message.requestKind == "command" {
      return highlight(message.text, language: "shell")
    }
    if message.role == .tool {
      return capturedOutput(message.text, on: canvas, directory: message.directory)
    }
    let body = NSMutableAttributedString()
    let lines = message.text.trimmingCharacters(in: .newlines).components(separatedBy: "\n")
    let markdown = asMarkdown || message.role != .user
    var listWidths = [Int: CGFloat]()
    var index = 0
    var gap = false
    while index < lines.count {
      let line = lines[index]
      if markdown, mathRendering {
        let opening = line.trimmingCharacters(in: .whitespaces)
        if opening == "$$" || opening == #"\["# {
          let closing = opening == "$$" ? "$$" : #"\]"#
          if let end = lines.dropFirst(index + 1).firstIndex(where: {
            $0.trimmingCharacters(in: .whitespaces) == closing
          }) {
            let expression = lines[(index + 1)..<end].joined(separator: " ")
            let paragraph = NSMutableParagraphStyle()
            paragraph.paragraphSpacingBefore = 6
            paragraph.paragraphSpacing = 6
            paragraph.alignment = .center
            let attrs: [NSAttributedString.Key: Any] = [.font: font(), .foregroundColor: text, .paragraphStyle: paragraph]
            body.append(AppearanceMath.render(expression, font: font(), attributes: attrs))
            body.append(NSAttributedString(string: "\n", attributes: attrs))
            index = end + 1
            gap = true
            continue
          }
        }
      }
      if markdown, index + 1 < lines.count,
        let header = Self.tableCells(line), let separators = Self.tableCells(lines[index + 1]),
        header.count == separators.count, separators.allSatisfy(Self.isTableSeparator)
      {
        var rows = [header]
        index += 2
        while index < lines.count, let cells = Self.tableCells(lines[index]),
          cells.count == header.count
        {
          rows.append(cells)
          index += 1
        }
        appendTable(rows, separators: separators, rule: tableRule, width: width, to: body)
        gap = true
        continue
      }
      index += 1
      if markdown && line.isEmpty {
        gap = true
        continue
      }
      let paragraph = NSMutableParagraphStyle()
      let lineHeight = (markdown ? Measures.bodyLineHeight : Measures.promptLineHeight) + size - 15
      paragraph.minimumLineHeight = lineHeight
      paragraph.paragraphSpacingBefore = gap && body.length > 0 ? 9 : 0
      gap = false
      var content = line
      var face = font(message.role == .user ? -1 : 0)
      let heading = markdown ? line.prefix(while: { $0 == "#" }).count : 0
      if (1...6).contains(heading), line.dropFirst(heading).first == " " {
        content = String(line.dropFirst(heading + 1))
        face = font([8, 5, 3, 1, 0, 0][heading - 1], .semibold)
        paragraph.paragraphSpacingBefore = body.length > 0 ? 12 : 0
        paragraph.paragraphSpacing = 6
      } else if markdown, line == ">" || line.hasPrefix("> ") {
        content = String(line.dropFirst(min(2, line.count)))
        let quote = NSTextBlock()
        quote.setWidth(2, type: .absoluteValueType, for: .border, edge: .minX)
        quote.setBorderColor(softLine, for: .minX)
        quote.setWidth(10, type: .absoluteValueType, for: .padding, edge: .minX)
        paragraph.textBlocks = [quote]
      } else if markdown,
        let list = Self.listMarker.firstMatch(
          in: line, range: NSRange(line.startIndex..., in: line))
      {
        let input = line as NSString
        let marker = input.substring(with: list.range(at: 2))
        let level = list.range(at: 1).length / 2
        let indent = CGFloat(level) * 14
        let bullet =
          switch marker.lowercased() {
          case "- [ ]": "☐"
          case "- [x]": "☑"
          case "-", "*", "+": "•"
          default: marker
          }
        paragraph.firstLineHeadIndent = indent
        paragraph.headIndent =
          indent + (listWidths[level] ?? Self.markerWidth(lines[(index - 1)...], level: level, font: face))
        listWidths[level] = paragraph.headIndent - indent
        paragraph.tabStops = [NSTextTab(textAlignment: .left, location: paragraph.headIndent)]
        paragraph.paragraphSpacing = Measures.listSpacing
        content = bullet + "\t" + input.substring(from: NSMaxRange(list.range))
      } else if line.first?.isWhitespace != true {
        listWidths.removeAll()
      }
      let firstCharacter = body.length
      let spare = lineHeight - NSLayoutManager().defaultLineHeight(for: face)
      appendLine(content, font: face, paragraph: paragraph, markdown: true, to: body)
      if content.hasPrefix("•\t") {
        body.addAttribute(.font, value: NSFont.systemFont(ofSize: Measures.listMarkerType + size - 15, weight: .heavy),
          range: NSRange(location: firstCharacter, length: 1))
      }
      if !markdown, spare > 0 {
        body.addAttribute(.baselineOffset, value: spare / 2,
          range: NSRange(location: firstCharacter, length: body.length - firstCharacter))
      }
    }
    if body.length > 0 { body.deleteCharacters(in: NSRange(location: body.length - 1, length: 1)) }
    if message.streaming {
      body.append(
        NSAttributedString(string: " ▍", attributes: [.font: font(), .foregroundColor: accent]))
    }
    return body
  }

  private static func markerWidth(_ lines: ArraySlice<String>, level: Int, font: NSFont) -> CGFloat {
    var width = Measures.listIndent
    for line in lines where !line.isEmpty {
      guard let list = listMarker.firstMatch(in: line, range: NSRange(line.startIndex..., in: line)) else {
        if line.first?.isWhitespace == true { continue }
        break
      }
      let marker = (line as NSString).substring(with: list.range(at: 2))
      if list.range(at: 1).length / 2 == level, marker.first?.isNumber == true {
        width = max(width, (marker as NSString).size(withAttributes: [.font: font]).width + 7)
      }
    }
    return width
  }

  func searchText(_ item: ChatMessage) -> [String] {
    if item.role == .assistant, !item.text.hasPrefix("<think>"), !item.text.isEmpty
    {
      return Block.split(item.text).compactMap { part in
        switch part {
        case .prose(let text), .table(let text):
          var segment = item
          segment.text = text
          return rich(segment).string
        case .code(_, let text): return text
        case .picture: return nil
        }
      }
    }
    var content = item
    content.text = item.displayText
    if case .tool(_, let output?, _) = item.detail, !output.isEmpty { content.text = output }
    if content.text.hasPrefix("<think>") {
      content.text = String(content.text.dropFirst(7)).replacingOccurrences(of: "</think>", with: "")
    }
    if case .thinking = item.detail {
      return [content.text.trimmingCharacters(in: .newlines)]
    }
    return [rich(content).string]
  }

  func messageClipboard(_ item: ChatMessage) -> NSPasteboardItem {
    var content = item
    content.streaming = false
    let value = NSMutableAttributedString()
    for part in Block.split(content.text) {
      if value.length > 0 { value.append(NSAttributedString(string: "\n\n")) }
      switch part {
      case .prose(let text), .table(let text):
        content.text = text
        value.append(rich(content, asMarkdown: true))
      case .code(let language, let source):
        value.append(highlight(source, language: language))
      case .picture(let alt, let link):
        value.append(NSAttributedString(string: alt.isEmpty ? link : alt))
      }
    }
    let files = item.attachments.map(\.name)
    if !files.isEmpty {
      if value.length > 0 { value.append(NSAttributedString(string: "\n\n")) }
      value.append(NSAttributedString(string: files.joined(separator: "\n")))
    }
    value.removeAttribute(.foregroundColor, range: NSRange(location: 0, length: value.length))
    let pasteboard = NSPasteboardItem()
    let markdown = NSPasteboard.PasteboardType("net.daringfireball.markdown")
    let text = ([item.text] + files).filter { !$0.isEmpty }.joined(separator: "\n")
    pasteboard.setString(text, forType: .string)
    pasteboard.setString(text, forType: markdown)
    if let data = try? value.data(
      from: NSRange(location: 0, length: value.length), documentAttributes: [.documentType: NSAttributedString.DocumentType.rtf])
    {
      pasteboard.setData(data, forType: .rtf)
    }
    return pasteboard
  }

  private static let listMarker = try! NSRegularExpression(
    pattern: #"^( *)(- \[[ xX]\]|[-*+]|\d+[.)]) +"#)
  private static let numericCell = try! NSRegularExpression(
    pattern: #"^[+−-]?(?:\p{Sc}\s*)?\d+(?:(?:[,.]\d+)+)?(?:[eE][+-]?\d+)?(?:\s*%)?$"#)

  nonisolated static func tableCells(_ line: String) -> [String]? {
    let line = line.trimmingCharacters(in: .whitespaces)
    guard line.contains("|") else { return nil }
    var cells = [String]()
    var cell = ""
    var delimiter = 0
    var ticks = 0
    var escaped = false
    for character in line {
      if character == "`" && !escaped {
        ticks += 1
        cell.append(character)
        continue
      }
      if ticks > 0 {
        if delimiter == 0 { delimiter = ticks } else if delimiter == ticks { delimiter = 0 }
        ticks = 0
      }
      if character == "|" && !escaped && delimiter == 0 {
        cells.append(cell.trimmingCharacters(in: .whitespaces))
        cell = ""
      } else {
        if escaped && character == "|" { cell.removeLast() }
        cell.append(character)
      }
      escaped = character == "\\" && !escaped
    }
    cells.append(cell.trimmingCharacters(in: .whitespaces))
    if line.hasPrefix("|") { cells.removeFirst() }
    if line.hasSuffix("|") && cells.last == "" { cells.removeLast() }
    return cells.isEmpty ? nil : cells
  }

  nonisolated static func isTableSeparator(_ value: String) -> Bool {
    value.contains("-")
      && value.drop(while: { $0 == ":" }).reversed()
        .drop(while: { $0 == ":" }).allSatisfy { $0 == "-" }
  }

  private func appendTable(
    _ rows: [[String]], separators: [String], rule: CGFloat, width: CGFloat?, to body: NSMutableAttributedString
  ) {
    let table = NSTextTable()
    table.numberOfColumns = separators.count
    table.layoutAlgorithm = .automaticLayoutAlgorithm
    table.collapsesBorders = true
    let alignments: [NSTextAlignment] = separators.indices.map { column in
      let marker = separators[column]
      if marker.hasSuffix(":") { return marker.hasPrefix(":") ? .center : .right }
      if marker.hasPrefix(":") { return .left }
      let values = rows.dropFirst().map {
        $0[column].trimmingCharacters(in: CharacterSet(charactersIn: "` "))
      }
      .filter { !$0.isEmpty }
      return !values.isEmpty
        && values.allSatisfy {
          Self.numericCell.firstMatch(in: $0, range: NSRange($0.startIndex..., in: $0)) != nil
        } ? .right : .left
    }
    let natural = columnWidths(rows, count: separators.count)
    let fitted = fittedWidths(natural, rows: rows, width: width)
    let widths = fitted ?? natural
    for (row, cells) in rows.enumerated() {
      for (column, cell) in cells.enumerated() {
        let block = NSTextTableBlock(
          table: table, startingRow: row, rowSpan: 1, startingColumn: column, columnSpan: 1)
        let vertical = row == 0 ? Measures.tableHeaderPadding : Measures.tableBodyPadding
        block.setWidth(vertical, type: .absoluteValueType, for: .padding)
        block.setWidth(column == 0 ? 0 : Measures.tableCellPadding,
          type: .absoluteValueType, for: .padding, edge: .minX)
        block.setWidth(column == cells.count - 1 ? Measures.tableOuterPadding : Measures.tableCellPadding,
          type: .absoluteValueType, for: .padding, edge: .maxX)
        block.setWidth(row == rows.count - 1 ? 0 : rule, type: .absoluteValueType, for: .border, edge: .maxY)
        block.setContentWidth(widths[column], type: .absoluteValueType)
        block.setBorderColor(softLine, for: .maxY)
        let paragraph = NSMutableParagraphStyle()
        paragraph.textBlocks = [block]
        paragraph.alignment = alignments[column]
        paragraph.minimumLineHeight = Measures.tableLineHeight + size - 15
        appendLine(
          cell.isEmpty ? " " : cell, font: font(-1, row == 0 ? .semibold : .regular),
          paragraph: paragraph, markdown: true, to: body)
      }
    }
  }

  private static let inlineShell = try! Regex(
    #"^(?:(?:git|node|cd|ls|cat|rg|npm|pnpm|yarn|bun|python3?|cargo|docker)\s+\S|PS>|(?:Get|Set|New|Remove|Select|Invoke|Write|Import|ConvertTo)-[A-Z][A-Za-z]+(?:\s|$)|#!.*\b(?:ba|z)?sh\b|#!.*\bfish(?:\s|$)|\$\s+\S|(?:sudo|curl|mkdir|brew|grep|find|sed|awk|jq|head|tail)\s+(?:--?\w|[.~]?/)|npx\s+(?:run|test|install|build|exec)\b|export \w+=|find\s+\.(?:\s|$))"#
  )
  private static let inlineFileName = try! Regex(
    #"(?i)^(?:\.[a-z][\w-]*|[\w.-]+\.[a-z][a-z0-9]{0,7})$"#)
  private static let inlineAbsolutePath = try! Regex(#"^(?:/|~/|[A-Za-z]:/)"#)
  private static let inlineFilePosition = try! Regex(
    #"(?::[0-9]+(?::[0-9]+)?|#L[0-9]+(?:-L[0-9]+)?)$"#)

  private static func isInlinePath(_ value: String) -> Bool {
    guard !value.contains("://"), value.lowercased() != "node.js" else { return false }
    let normalized = value.replacingOccurrences(of: "\\", with: "/")
    let path = normalized.replacing(Self.inlineFilePosition, with: "")
    guard !path.contains(where: { "`<>?#*".contains($0) }),
      let leaf = path.split(separator: "/").last,
      !path.split(separator: "/").contains(where: { $0 == "…" || $0 == "..." })
    else { return false }
    let absolute = path.firstMatch(of: Self.inlineAbsolutePath) != nil
    let fileName = leaf.replacingOccurrences(of: " ", with: "-")
    let fileShaped =
      fileName.firstMatch(of: Self.inlineFileName) != nil
      || ["README", "LICENSE", "Makefile", "Dockerfile", "CODEOWNERS", "CHANGELOG"].contains(
        fileName)
    if path.contains(where: \.isWhitespace) {
      let folders = path.split(separator: "/").dropLast()
      return absolute && fileShaped && !folders.contains("bin") && !folders.contains("sbin")
        && (folders.contains(where: { $0.contains(" ") }) || path.hasPrefix("/Users/")
          || path.hasPrefix("/home/") || !path.hasPrefix("/"))
    }
    if absolute || path.hasPrefix("./") || path.hasPrefix("../") { return true }
    return fileShaped && !path.hasSuffix("/") && !path.hasPrefix("$")
      && !path.contains(where: { "&',!%".contains($0) })
  }

  func badge(_ text: String, tint: NSColor, on surface: NSColor, size: CGFloat, trailing: CGFloat = 0) -> NSImage {
    let fill = surface.mixed(toward: tint, amount: 0.18)
    let ink = tint.readable(on: [fill])
    let face = NSFont.systemFont(ofSize: Measures.codeBadgeType * size / Measures.codeBadgeSize, weight: .medium)
    let attributes: [NSAttributedString.Key: Any] = [.font: face, .foregroundColor: ink]
    let mark = text as NSString
    let markSize = mark.size(withAttributes: attributes)
    let width = max(size, ceil(markSize.width) + 4)
    return NSImage(size: NSSize(width: width + trailing, height: size), flipped: true) { _ in
      fill.setFill()
      NSBezierPath(roundedRect: NSRect(x: 0, y: 0, width: width, height: size),
        xRadius: corner(size / 6), yRadius: corner(size / 6)).fill()
      mark.draw(at: NSPoint(x: (width - markSize.width) / 2, y: (size - markSize.height) / 2),
        withAttributes: attributes)
      return true
    }
  }

  func tableWidth(_ markdown: String) -> CGFloat {
    let rows = markdown.components(separatedBy: "\n").compactMap(Self.tableCells)
    guard let header = rows.first else { return 0 }
    let widths = columnWidths([header] + rows.dropFirst(2), count: header.count)
    return widths.reduce(0, +) + CGFloat(widths.count - 1) * 2 * Measures.tableCellPadding + Measures.tableOuterPadding
  }

  func tableMinimumWidth(_ markdown: String) -> CGFloat {
    let rows = markdown.components(separatedBy: "\n").compactMap(Self.tableCells)
    guard let header = rows.first else { return 0 }
    let cells = [header] + rows.dropFirst(2)
    let words = zip(columnWidths(cells, count: header.count), wordWidths(cells, count: header.count)).map(min)
    return words.reduce(0, +) + CGFloat(words.count - 1) * 2 * Measures.tableCellPadding + Measures.tableOuterPadding
  }

  private func fittedWidths(_ natural: [CGFloat], rows: [[String]], width: CGFloat?) -> [CGFloat]? {
    guard let width else { return nil }
    let room = width - CGFloat(natural.count - 1) * 2 * Measures.tableCellPadding - Measures.tableOuterPadding
    let whole = natural.reduce(0, +)
    let words = zip(natural, wordWidths(rows, count: natural.count)).map(min)
    let needed = words.reduce(0, +)
    guard whole > room, needed <= room, whole > needed else { return nil }
    let share = (room - needed) / (whole - needed)
    return zip(natural, words).map { floor($1 + ($0 - $1) * share) }
  }

  private func wordWidths(_ rows: [[String]], count: Int) -> [CGFloat] {
    var widths = [CGFloat](repeating: 0, count: count)
    for (index, row) in rows.enumerated() {
      let face = font(-1, index == 0 ? .semibold : .regular)
      for (column, cell) in row.enumerated() where column < count {
        for word in cell.split(separator: " ") {
          let width = ceil((String(word) as NSString).size(withAttributes: [.font: face]).width) + 4
          widths[column] = max(widths[column], min(width, Measures.tableWordWidth))
        }
      }
    }
    return widths
  }

  private func columnWidths(_ rows: [[String]], count: Int) -> [CGFloat] {
    var widths = [CGFloat](repeating: 0, count: count)
    for (index, row) in rows.enumerated() {
      for (column, cell) in row.enumerated() where column < widths.count {
        let value = NSMutableAttributedString()
        appendLine(cell.isEmpty ? " " : cell, font: font(-1, index == 0 ? .semibold : .regular),
          paragraph: NSParagraphStyle(), markdown: true, to: value)
        widths[column] = max(widths[column], ceil(value.size().width) + 4)
      }
    }
    return widths
  }

  private func appendFile(
    _ file: TranscriptFileLink, font: NSFont, attributes: [NSAttributedString.Key: Any],
    to body: NSMutableAttributedString
  ) {
    let size = Measures.codeBadgeSize
    let image = badge(file.badge, tint: file.badge == "JS" ? red : fileInk, on: canvas, size: size,
      trailing: Measures.fileBadgeGap)
    let attachment = NSTextAttachment()
    attachment.image = image
    attachment.bounds = NSRect(x: 0, y: (font.xHeight - size) / 2, width: image.size.width, height: size)
    let tile = NSMutableAttributedString(attachment: attachment)
    tile.addAttributes(attributes, range: NSRange(location: 0, length: tile.length))
    body.append(tile)
    body.append(NSAttributedString(string: "\u{202F}" + file.label, attributes: attributes))
  }

  private func appendLine(
    _ line: String, font face: NSFont, paragraph: NSParagraphStyle, markdown: Bool,
    to body: NSMutableAttributedString, allowMath: Bool = true
  ) {
    let base: [NSAttributedString.Key: Any] = [
      .font: face, .foregroundColor: text, .paragraphStyle: paragraph,
    ]
    if markdown, allowMath, mathRendering, line.contains("$") || line.contains("\\[") || line.contains("\\(") {
      let segments = AppearanceMath.segments(line)
      if segments.contains(where: \.equation) {
        for segment in segments {
          if segment.equation {
            body.append(AppearanceMath.render(segment.text, font: face, attributes: base))
          } else {
            let prose = NSMutableAttributedString()
            appendLine(segment.text, font: face, paragraph: paragraph, markdown: true, to: prose, allowMath: false)
            if prose.length > 0 { prose.deleteCharacters(in: NSRange(location: prose.length - 1, length: 1)) }
            body.append(prose)
          }
        }
        body.append(NSAttributedString(string: "\n", attributes: base))
        return
      }
    }
    if markdown, line.contains(where: { "*_[]`~".contains($0) }),
      let parsed = try? AttributedString(
        markdown: line, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))
    {
      for run in parsed.runs {
        var attrs = base
        let value = String(parsed[run.range].characters)
        let intent = run.inlinePresentationIntent
        if intent?.contains(.stronglyEmphasized) == true {
          attrs[.font] = font(face.pointSize - size, .semibold)
        }
        if intent?.contains(.emphasized) == true, let chosen = attrs[.font] as? NSFont {
          attrs[.font] = NSFontManager.shared.convert(chosen, toHaveTrait: .italicFontMask)
        }
        let isCode = intent?.contains(.code) == true
        if let link = run.link {
          attrs[.foregroundColor] = isCode ? inlineLink : accent
          attrs[.underlineStyle] = NSUnderlineStyle.single.rawValue
          attrs[.toolTip] = link.absoluteString
          if webAddress(link.absoluteString) != nil { attrs[.link] = link }
          else if Self.isInlinePath(link.absoluteString), let file = TranscriptFileLink(link.absoluteString) {
            attrs[.link] = file.url
            attrs[.foregroundColor] = fileInk
            attrs[.font] = font(face.pointSize - size, .medium)
            attrs[.underlineStyle] = nil
            appendFile(file, font: face, attributes: attrs, to: body)
            continue
          } else if ChatLink(link.relativeString) != nil {
            attrs[.link] = link.relativeString
          }
        }
        if isCode {
          attrs[.font] = font(0, mono: true).withSize(face.pointSize * Measures.inlineCodeScale)
          attrs[.foregroundColor] = run.link == nil ? inlineCode : inlineLink
          attrs[.backgroundColor] = inlineCodeSurface
          attrs[.transcriptChip] = inlineCodeSurface
          let code = value.trimmingCharacters(in: .whitespacesAndNewlines)
          if code.utf16.count <= 160,
            code.contains("/") || code.firstMatch(of: Self.inlineFilePosition) != nil,
            Self.isInlinePath(code), let file = TranscriptFileLink(code) {
            attrs[.link] = file.url
            attrs[.toolTip] = code
            attrs[.font] = font(face.pointSize - size, .medium)
            attrs[.foregroundColor] = fileInk
            attrs[.backgroundColor] = nil
            attrs[.transcriptChip] = nil
            appendFile(file, font: face, attributes: attrs, to: body)
            continue
          } else {
            let chipFont = attrs[.font] as? NSFont ?? face
            let space = "\u{202F}"
            let advance = (space as NSString).size(withAttributes: [.font: chipFont]).width
            let padding = chipFont.pointSize * Measures.inlineCodeHorizontalPadding
            var edge = attrs
            edge[.kern] = padding - advance
            body.append(NSAttributedString(string: space, attributes: edge))
            if code.utf16.count <= 160, code.firstMatch(of: Self.inlineShell) != nil {
              let tokens = highlight(value, language: "shell", inlineShell: true)
              tokens.enumerateAttribute(
                .foregroundColor, in: NSRange(location: 0, length: tokens.length)
              ) { color, range, _ in
                attrs[.foregroundColor] = (color as? NSColor ?? inlineCode).readable(on: [inlineCodeSurface])
                let token = (tokens.string as NSString).substring(with: range)
                body.append(NSAttributedString(string: token, attributes: attrs))
              }
            } else {
              if run.link == nil, Self.isInlinePath(code), let ink = self.code["property"] {
                attrs[.foregroundColor] = ink.readable(on: [inlineCodeSurface])
              }
              body.append(NSAttributedString(string: value.monospacedTextPresentation, attributes: attrs))
            }
            body.append(NSAttributedString(string: space, attributes: edge))

            continue
          }
        }
        body.append(NSAttributedString(string: value, attributes: attrs))
      }
    } else {
      body.append(NSAttributedString(string: line, attributes: base))
    }
    body.append(NSAttributedString(string: "\n", attributes: base))
  }
}

final class ActivityRow: ActionButton {
  static let minimumHeight = Measures.stepPitch
  let chevron = NSImageView()
  let verb = TranscriptLabel(labelWithString: "")
  let subject = TranscriptLabel(labelWithString: "")
  private let exit = TranscriptLabel(labelWithString: "")
  static let iconColumn: CGFloat = 18
  private let progress = NSImageView()
  private let duration = TranscriptLabel(labelWithString: "")
  private let additions = TranscriptLabel(labelWithString: "")
  private let deletions = TranscriptLabel(labelWithString: "")
  var metadata: [NSTextField] { [exit, duration, additions, deletions] }
  private lazy var subjectLink: ActionButton = {
    let link = ActionButton(frame: .zero)
    link.isBordered = false
    link.title = ""
    link.target = link
    link.action = #selector(ActionButton.invoke)
    addSubview(link)
    return link
  }()

  func linkSubject(_ name: String, style: Style, _ open: (() -> Void)?) {
    guard let open else {
      if subviews.contains(where: { $0 is ActionButton }) { subjectLink.isHidden = true }
      menu = nil
      setAccessibilityCustomActions(nil)
      return
    }
    subjectLink.isHidden = false
    subjectLink.run = open
    subjectLink.toolTip = name
    subjectLink.setAccessibilityLabel(name)
    let width = min(subject.frame.width, ceil(subject.intrinsicContentSize.width) + 4)
    put(subjectLink, subject.frame.minX, 0, width, bounds.height == 0 ? Measures.stepPitch : bounds.height)
    let plain = subject.attributedStringValue
    subjectLink.interaction = { [weak self] hover, _ in
      guard let self else { return }
      let words = NSMutableAttributedString(attributedString: plain)
      if hover { words.addAttribute(.underlineStyle, value: NSUnderlineStyle.single.rawValue, range: NSRange(location: 0, length: words.length)) }
      subject.attributedStringValue = words
    }
    menu = NSMenu()
    menu?.chatAction(name, run: open)
    setAccessibilityCustomActions([NSAccessibilityCustomAction(name: name) { open(); return true }])
  }

  override var isFlipped: Bool { true }
  override func hitTest(_ point: NSPoint) -> NSView? {
    guard let hit = super.hitTest(point) else { return nil }
    return hit is ActionButton ? hit : self
  }

  func bind(
    width: CGFloat, style: Style, title: String, value: String? = nil,
    trailing: (String?, String?, String?, String?) = (nil, nil, nil, nil),
    running: Bool = false, command: Bool = false, failed: Bool = false,
    open: Bool, runHeader: Bool = false, summary: Bool = false, step: Bool = false,
    approval: String? = nil, interrupted: Bool = false, symbol: ChromeGlyph.Name = .hammer, toggle: @escaping () -> Void
  ) -> CGFloat {
    isBordered = false
    self.title = ""
    target = self
    action = #selector(ActionButton.invoke)
    run = toggle
    setInteraction(hover: style.hover, pressed: style.pressed)
    let font = step || summary ? style.font(-1, mono: true) : style.font(runHeader ? -1 : -2)
    let mono = style.font(-2, mono: true)
    subject.font = step ? font : mono.withSize(mono.pointSize * font.xHeight / mono.xHeight)
    subject.lineBreakMode = .byTruncatingTail
    subject.stringValue = String((value ?? "").prefix { !$0.isNewline }).monospacedTextPresentation
    subject.textColor = step ? style.stepMuted : style.stepText
    if command {
      let tokens = NSMutableAttributedString(
        attributedString: style.highlight(subject.stringValue, language: "shell", inlineShell: true))
      if step {
        let range = NSRange(location: 0, length: tokens.length)
        tokens.addAttribute(.font, value: font, range: range)
        tokens.enumerateAttribute(.foregroundColor, in: range) { color, span, _ in
          if let color = color as? NSColor {
            tokens.addAttribute(.foregroundColor, value: color.readable(on: [style.stepSurface]), range: span)
          }
        }
      }
      let cut = NSMutableParagraphStyle()
      cut.lineBreakMode = .byTruncatingTail
      tokens.addAttribute(.paragraphStyle, value: cut, range: NSRange(location: 0, length: tokens.length))
      subject.attributedStringValue = tokens
    }
    verb.font = step && command ? style.font(1, .semibold, mono: true) : font
    verb.lineBreakMode = .byTruncatingTail
    verb.stringValue = String(title.prefix { !$0.isNewline })
    verb.textColor = step || summary
      ? (failed ? style.stepError : interrupted ? style.stepText : style.stepMuted) : style.muted
    let values = [
      (approval ?? trailing.0, approval == "Declined" || (approval == nil && trailing.0 != "exit 0")
        ? style.stepError : style.stepMuted),
      (trailing.1, style.stepMuted),
      (trailing.2, style.codeAdded.readable(on: [style.stepSurface])),
      (trailing.3, style.codeRemoved.readable(on: [style.stepSurface])),
    ]
    for (label, (text, color)) in zip(metadata, values) {
      label.font = font
      label.stringValue = text ?? ""
      label.textColor = color
      label.lineBreakMode = .byClipping
      label.isHidden = text == nil
    }
    let iconSize = step ? Measures.standardSymbol : Measures.compactSymbol
    let mark: ChromeGlyph.Name = interrupted ? .stop : step ? symbol : open ? .chevronDown : .chevronRight
    chevron.image = ChromeGlyph.shared(mark, size: iconSize)
    chevron.isHidden = command
    chevron.contentTintColor = step || summary ? style.stepMuted : style.muted
    let fullTitle =
      ([verb.stringValue, value, running ? "In progress" : nil]
      + metadata.map { $0.isHidden ? nil : $0.stringValue })
      .compactMap { $0 }.joined(separator: ", ")
    toolTip = step && command ? fullTitle.commandHint : fullTitle
    setAccessibilityLabel((open ? "Collapse " : "Expand ") + fullTitle)
    setAccessibilityChildren([])

    let height = runHeader ? Measures.runHeaderHeight : Measures.stepPitch
    let line = step && command ? subject : verb
    let baseline = runHeader
      ? Measures.runHeaderTextTop + verb.firstBaselineOffsetFromTop
      : (height - ceil(line.fittingSize.height)) / 2 + line.firstBaselineOffsetFromTop
    func place(_ label: NSTextField, x: CGFloat, width: CGFloat) {
      put(label, x, baseline - label.firstBaselineOffsetFromTop, max(0, width), ceil(label.fittingSize.height))
    }
    let iconY = (height - iconSize) / 2
    let verbWidth = ceil(verb.intrinsicContentSize.width)
    progress.isHidden = !running && !summary
    if summary {
      let size = Measures.standardSymbol
      progress.image = ChromeGlyph.shared(symbol, size: size)
      progress.contentTintColor = style.stepMuted
      put(progress, Measures.stepSymbolInset, (height - size) / 2, size, size)
    } else if running {
      progress.image = nil
      put(progress, width - iconSize, iconY, iconSize, iconSize)
    }
    progress.showsWorking(running && !summary, tint: style.blue)
    var right = max(0, width - (step ? Measures.stepTrailingInset : summary || running ? 22 : 0))
    let verbEnd = step && command ? min(right, Measures.stepSymbolInset + 2 + verbWidth + 2) : 0
    for label in metadata.reversed() where !label.isHidden {
      let natural = min(max(0, right - verbEnd), ceil(label.intrinsicContentSize.width) + 2)
      right -= natural
      place(label, x: right, width: natural)
      right = max(verbEnd, right - 6)
    }
    if runHeader {
      place(verb, x: Measures.runHeaderLeading - 2, width: right - iconSize)
      put(chevron, 0, Measures.runHeaderTextTop + (Measures.promptLineHeight - iconSize) / 2 - 2, iconSize, iconSize)
      updateRunTitle(title, width: width)
    } else if summary {
      place(verb, x: Measures.stepTextInset - 2, width: right - Measures.stepTextInset + 2)
      put(chevron, width - iconSize - Measures.stepChevronInset, iconY, iconSize, iconSize)
    } else {
      let left = step ? Measures.stepTextInset - 2 : command ? 0 : Self.iconColumn
      let symbolX = step ? Measures.stepSymbolInset : 0
      let verbX = step && command ? symbolX + 2 : left
      let hasSubject = !subject.stringValue.isEmpty
      let subjectX = min(right, step && command ? max(left, verbEnd + 6) : left + verbWidth + 6)
      place(verb, x: verbX, width: (hasSubject ? subjectX : right) - verbX)
      subject.isHidden = !hasSubject
      place(subject, x: subjectX, width: right - subjectX)
      put(chevron, symbolX, iconY, iconSize, iconSize)
    }
    return height
  }

  func updateRunTitle(_ title: String, width: CGFloat) {
    guard let font = verb.font else { return }
    verb.stringValue = title
    verb.lineBreakMode = .byTruncatingMiddle
    let textWidth = ceil((title as NSString).size(withAttributes: [.font: font]).width)
    verb.frame.size.width = min(max(0, width - chevron.frame.width - 4), textWidth + 4)
    chevron.frame.origin.x = min(width - chevron.frame.width, verb.frame.minX + 2 + textWidth + Measures.symbolTextGap)
    setAccessibilityLabel(title)
  }
}

private final class MessageCopyButton: ActionButton {
  var showOnHover = false { didSet { updateVisibility() } }
  var showOnRowFocus = false { didSet { updateVisibility() } }
  var focusChanged: ((Bool) -> Void)?
  private var focused = false
  private var voiceOverObservation: NSKeyValueObservation?

  override var acceptsFirstResponder: Bool { true }
  override func hitTest(_ point: NSPoint) -> NSView? {
    alphaValue == 0 ? nil : super.hitTest(point)
  }

  override func viewDidMoveToWindow() {
    super.viewDidMoveToWindow()
    voiceOverObservation = window == nil ? nil : NSWorkspace.shared.observe(\.isVoiceOverEnabled) {
      [weak self] _, _ in
      Task { @MainActor in self?.updateVisibility() }
    }
    updateVisibility()
  }

  override func becomeFirstResponder() -> Bool {
    guard super.becomeFirstResponder() else { return false }
    focused = true
    focusChanged?(true)
    updateVisibility()
    return true
  }

  override func resignFirstResponder() -> Bool {
    guard super.resignFirstResponder() else { return false }
    focused = false
    focusChanged?(false)
    updateVisibility()
    return true
  }

  private func updateVisibility() {
    alphaValue = showOnHover || focused || showOnRowFocus || NSWorkspace.shared.isVoiceOverEnabled ? 1 : 0
  }
}

final class MessageRow: Surface {
  var thread: String?
  var openWeb: (() -> Void)?
  var extraActions: [(String, String, () -> Void)] = []
  var runHeader: TranscriptRun?
  var workSummary: String?
  var workSymbol = ChromeGlyph.Name.hammer
  var commandApproval: String?
  var lastStep = false
  var summaryOnly = false
  var toggleRun: ((String) -> Void)?
  var outputState: TranscriptOutputState?
  var resizeOutput: (() -> Void)?
  var savePlan: ((String, String) -> Void)?
  var savePlanBlock: String?
  var openFileLink: ((TranscriptFileLink) -> Void)?
  var runCode: ((String) -> Void)?
  var fileLinkActions: ((TranscriptFileLink) -> NSMenu?)?
  var clipboardWriter: @MainActor (NSPasteboardItem) -> Bool = MessageRow.writeClipboard

  static func writeClipboard(_ item: NSPasteboardItem) -> Bool {
    let pasteboard = Handover.board
    pasteboard.clearContents()
    return pasteboard.writeObjects([item])
  }

  var codeWrapState: TranscriptCodeWrap?
  var streamingCode: StreamingCodeHighlight?
  var showsAnswerRule = false
  var pictures: TranscriptPictures?
  var terminalTranscript = false
  var questionCard: (([Question], CGFloat) -> TranscriptQuestionCard)?
  var activityActions: [(String, String, () -> Void)] = []
  var proof: TranscriptProof?
  var showsAnswerActions = true
  var proofOpened = false
  var toggleProof: (() -> Void)?
  var detailsOpened = false
  var toggleDetails: (() -> Void)?
  var openDiff: ((String) -> Void)?
  var openStep: ((String) -> Void)?
  private var clock: Task<Void, Never>?
  weak var remote: (any ProjectReader)?
  private let box = Surface()
  var openLink: ((ChatLink, Bool) -> Void)?
  private lazy var body: ChatLinkLabel = {
    let field = ChatLinkLabel(wrappingLabelWithString: "")
    field.openLink = { [weak self] in self?.openLink?($0, $1) }
    return field
  }()
  private let disclosureButton = ActivityRow()
  private let groupButton = ActivityRow()
  private var tinted = false
  private var turnEnd: Surface?
  private var messageActions = [MessageCopyButton]()
  private var timestamp: NSTextField?
  private var hovering = false
  private weak var restingDetails: NSView?
  private lazy var quiet = Quiet.attach(self) { [weak self] in [self?.restingDetails].compactMap { $0 } }
  private(set) var copyMessageAction: (() -> Void)?
  var followedByStep = false
  var searchQuery = ""
  var selectedOccurrence: Int?
  var searchOffset = 0
  private var matchLocation: (NSView, NSRange)?

  func decorate(_ value: NSAttributedString, in view: NSView, style: Style) -> NSAttributedString {
    let start = searchOffset
    let result = ChatFind.highlight(value, query: searchQuery, current: selectedOccurrence,
      offset: &searchOffset, style: style)
    if let selectedOccurrence, (start..<searchOffset).contains(selectedOccurrence) {
      let hit = ChatFind.ranges(in: value.string, query: searchQuery)[selectedOccurrence - start]
      matchLocation = (view, hit)
    }
    return result
  }

  func searchMatchFrame(in other: NSView) -> NSRect? {
    guard let (view, range) = matchLocation else { return nil }
    if let text = view as? NSTextView, let manager = text.layoutManager, let container = text.textContainer {
      let glyphs = manager.glyphRange(forCharacterRange: range, actualCharacterRange: nil)
      let origin = text.textContainerOrigin
      return text.convert(manager.boundingRect(forGlyphRange: glyphs, in: container)
        .offsetBy(dx: origin.x, dy: origin.y), to: other)
    }
    guard let label = view as? NSTextField else { return nil }
    return label.convert(searchLine(label, range), to: other)
  }

  private func searchLine(_ label: NSTextField, _ range: NSRange) -> NSRect {
    let probe = label.cell?.copy() as? NSCell
    probe?.attributedStringValue = label.attributedStringValue.attributedSubstring(
      from: NSRange(location: 0, length: NSMaxRange(range)))
    let end = probe?.cellSize(forBounds: label.bounds).height ?? 0
    let line = ceil((label.font?.pointSize ?? 15) * 1.5)
    return NSRect(x: 0, y: max(0, end - line), width: label.bounds.width, height: line)
  }

  func revealSearchMatch(in transcript: Transcript) {
    guard let (view, range) = matchLocation else { return }
    if let text = view as? NSTextView {
      text.scrollRangeToVisible(range)
      if let scroll = text.enclosingScrollView, scroll !== transcript {
        scroll.scrollToVisible(scroll.bounds)
      } else if let manager = text.layoutManager, let container = text.textContainer {
        let glyphs = manager.glyphRange(forCharacterRange: range, actualCharacterRange: nil)
        text.scrollToVisible(manager.boundingRect(forGlyphRange: glyphs, in: container).insetBy(dx: 0, dy: -8))
      }
    } else if let label = view as? NSTextField {
      label.scrollToVisible(searchLine(label, range))
    }
  }

  func copyMessage() { copyMessageAction?() }

  override func updateTrackingAreas() {
    super.updateTrackingAreas()
    trackingAreas.filter { $0.owner === self }.forEach(removeTrackingArea)
    addTrackingArea(NSTrackingArea(
      rect: .zero, options: [.activeInKeyWindow, .inVisibleRect, .mouseEnteredAndExited], owner: self))
  }

  override func mouseEntered(with event: NSEvent) {
    hovering = true
    for button in messageActions { button.showOnHover = true }
    timestamp?.alphaValue = 1
  }

  override func mouseExited(with event: NSEvent) {
    hovering = false
    for button in messageActions { button.showOnHover = false }
    timestamp?.alphaValue = 0
  }


  func bind(
    _ item: ChatMessage, width: CGFloat, style s: Style, open: Bool, answer: String?,
    agent: String, agentLogo: String = "", root: String?, proposal: ChatMessage?, groupCount: Int?, showGroup: Bool,
    insideGroup: Bool = false, toggleGroup: @escaping () -> Void, failure: String?,
    toggle: @escaping () -> Void, respond: @escaping (String) -> Void, topGap: CGFloat = 0,
    approvalsEnabled: Bool = true
  ) -> CGFloat {
    searchOffset = 0
    clock?.cancel()
    clock = nil
    matchLocation = nil
    copyMessageAction = nil
    body.menu = nil
    box.menu = nil
    turnEnd?.removeFromSuperview()
    turnEnd = nil
    messageActions.forEach { $0.removeFromSuperview() }
    messageActions.removeAll(keepingCapacity: true)
    timestamp?.removeFromSuperview()
    timestamp = nil
    restingDetails = nil
    for child in box.subviews
    where child !== disclosureButton && child !== groupButton && child !== body {
      child.removeFromSuperview()
    }
    let lane = Measures.chatColumn(in: width, maximum: s.column)
    let column = lane.width
    var w = column
    let left = lane.minX
    if let resolved = item.approvalDecisionLine
      ?? answer.flatMap({ answer in
        if case .approval(let prompt, let command, _, _) = item.detail {
          return ChatMessage.shellCommand(command ?? prompt) + " · " + answer
        }
        return nil
      }) {
      body.isHidden = true
      disclosureButton.isHidden = true
      groupButton.isHidden = true
      box.paint(.clear)
      tinted = false
      let label = s.label(resolved, -2, s.muted)
      label.toolTip = resolved
      label.lineBreakMode = .byTruncatingTail
      let height = max(16, ceil(label.fittingSize.height))
      box.put(label, -2, 0, w + 2, height)
      put(box, left, topGap, w, height)
      return topGap + height + 8
    }

    let disclosure =
      item.role == .diff || item.role == .tool
      || (item.role == .assistant && item.text.hasPrefix("<think>"))
    let staleApproval: Bool
    if case .approval(_, _, _, nil) = item.detail,
      let capability = item.responseCapability, capability != "live" {
      staleApproval = true
    } else {
      staleApproval = false
    }
    let question = item.role == .question && (!item.responses.isEmpty || staleApproval || answer != nil)
    let thinking: Bool
    if case .thinking = item.detail { thinking = true }
    else { thinking = item.role == .assistant && item.text.hasPrefix("<think>") }
    let heading = question ? item.approvalHeading(agent) : ""
    let approval = !heading.isEmpty
    let topGap = approval ? max(10, topGap) : topGap
    let user = item.role == .user
    let inset: CGFloat = user ? Measures.promptInset : question ? 14 : 0
    var bubbleMessage = item
    if user { bubbleMessage.text = item.promptText }
    let userContent = user ? (terminalTranscript
      ? s.highlight(bubbleMessage.text, language: "text") : s.rich(bubbleMessage)) : nil
    var foldPrompt = false
    let promptSign = user && (s.terminal || terminalTranscript)
    let character = ceil(("0" as NSString).size(withAttributes: [.font: s.font(-1)]).width)
    let lead = promptSign ? 3 * character : inset
    let leadingPrompt = s.terminal || terminalTranscript
    if let userContent {
      let cap = leadingPrompt ? column : floor(column * 0.75)
      let delivery = item.deliveryLabel.map { s.label(NativeStrings.text($0), -2, s.muted).fittingSize.width } ?? 0
      let natural = ceil(max(userContent.size().width, delivery)) + lead + inset
      let widest = item.attachments.map { file in
        file.type == .image && item.sending != true ? pictures?.frame(file.id, maximum: cap - lead - inset).width ?? 220 : 220
      }.max() ?? 0
      foldPrompt = item.automation
      w = foldPrompt || promptSign ? cap : min(cap, max(natural, widest == 0 ? 0 : widest + lead + inset))
    }
    let x = user && !leadingPrompt ? left + column - w : left
    var y: CGFloat = inset
    var answerActionY: CGFloat?
    if let runHeader {
      let header = ActivityRow()
      let height = header.bind(width: w, style: s, title: runHeader.title,
        open: runHeader.expanded, runHeader: true) { [weak self] in
          self?.toggleRun?(runHeader.id)
        }
      header.setAccessibilityLabel(runHeader.title)
      header.isEnabled = runHeader.finished
      if runHeader.finished { header.toolTip = s.timestampFormat.display(runHeader.ended) }
      if !runHeader.finished {
        clock = Task { @MainActor [weak header] in
          while !Task.isCancelled {
            do { try await Task.sleep(for: .seconds(1)) } catch { return }
            guard let header, header.window?.isVisible == true else { return }
            header.updateRunTitle(runHeader.title, width: header.bounds.width)
          }
        }
      }
      box.put(header, 0, y, w, height)
      y += height
      if item.isAnswer { y += Measures.stoppedAnswerGap } else { y += insideGroup ? Measures.runStepsGap : Measures.runBodyGap }
    }
    if promptSign {
      let sign = s.label(">", -1, s.terminal ? s.accent : s.muted, s.terminal ? .bold : .regular)
      sign.setAccessibilityElement(false)
      let signHeight = ceil(sign.fittingSize.height)
      box.put(sign, character - 2, y + (Measures.promptLineHeight + s.size - 15 - signHeight) / 2 + 1, character + 4, signHeight)
    }
    if item.isAnswer, !thinking, showsAnswerRule {
      let rule = Surface()
      rule.identifier = .init("answer-rule")
      rule.paint(s.softLine)
      box.put(rule, 0, y, w, 1)
      y += Measures.answerBodyOffset
    }
    if user, let delivery = item.deliveryLabel {
      let ink = item.deliveryState == .failed || item.deliveryState == .cancelled ? s.red : s.muted
      let status = s.label(NativeStrings.text(delivery), -2, ink)
      status.toolTip = item.deliveryHelp.map(NativeStrings.text)
      status.setAccessibilityHelp(status.toolTip)
      box.put(status, lead, y, max(1, w - lead - inset), 16)
      y += 20
    }
    if user, item.automation {
      let author = s.label("Automation", -2, s.muted, .semibold)
      box.put(author, lead, y, max(1, w - lead - inset), 16)
      y += 18
    }
    if foldPrompt {
      let summary = bubbleMessage.text.split(whereSeparator: \.isNewline).first.map(String.init) ?? ""
      let prompt = s.button(open ? "Show less" : "Show full message",
        open ? "chevron.down" : "chevron.right", toggle)
      prompt.title = open ? "Show less" : summary
      prompt.font = s.font(-1)
      prompt.alignment = .left
      prompt.imagePosition = .imageTrailing
      prompt.lineBreakMode = .byTruncatingTail
      prompt.setAccessibilityLabel(open ? "Show less" : "Show full message")
      box.put(prompt, lead, y, max(1, w - lead - inset), 20)
      y += open ? 24 : 20
    }
    let groupTop = y
    let stepWidth = w - (insideGroup ? Measures.stepInset : 0)
    groupButton.isHidden = groupCount == nil
    if let groupCount {
      let height = groupButton.bind(
        width: stepWidth, style: s, title: workSummary ?? stepCount(groupCount),
        open: showGroup, summary: insideGroup, symbol: workSymbol, toggle: toggleGroup)
      groupButton.setAccessibilityLabel(workSummary ?? stepCount(groupCount))
      box.put(groupButton, insideGroup ? Measures.stepInset : 0, y, stepWidth, height)
      y += height
      if !insideGroup && !showGroup && workSummary == nil {
        disclosureButton.isHidden = true
        body.isHidden = true
        if tinted {
          box.paint(.clear)
          tinted = false
        }
        put(box, x, topGap, w, y)
        return topGap + y
      }
    }
    disclosureButton.isHidden = !disclosure || summaryOnly
    let activityInset = insideGroup ? Measures.stepInset : 0
    let interrupted = item.role == .tool && item.isCommand != true && item.text == "Run interrupted"
    if disclosure && !summaryOnly {
      var (verb, subject) = item.rowTitle
      verb = NativeStrings.text(verb)
      if insideGroup && item.isCommand == true { verb = "$" }
      if interrupted {
        verb = item.text
        if case .tool(_, let reason, _) = item.detail { subject = reason ?? subject }
        if subject == nil || subject == "Stopped by user" { (verb, subject) = (NativeStrings.text("You stopped it"), nil) }
      }
      let relative = subject.map { name in
        guard let root, name.hasPrefix(root + "/") else { return name }
        return String(name.dropFirst(root.count + 1))
      }
      if !open, subject == nil { subject = item.thoughtLine }
      let shown = relative ?? subject
      var metadata = item.activityMetadata
      if item.isCommand == true, let subject {
        let more = subject.split(whereSeparator: \.isNewline).count - 1
        if more > 0 { metadata.additions = "+\(more)" }
      }
      let height = disclosureButton.bind(
        width: w - activityInset, style: s, title: verb, value: shown,
        trailing: metadata, running: item.activityInProgress, command: item.isCommand == true || item.terminalCommand != nil,
        failed: item.workFailed,
        open: open, step: insideGroup, approval: commandApproval, interrupted: interrupted,
        symbol: item.stepSymbol, toggle: toggle)
      if case .thinking = item.detail { disclosureButton.subject.font = disclosureButton.verb.font }
      box.put(disclosureButton, activityInset, y, w - activityInset, height)
      let change: String? = if case .diff(let path, _) = item.detail { path } else { nil }
      disclosureButton.linkSubject(NativeStrings.text("Open diff"), style: s,
        change.flatMap { path in path.isEmpty ? nil : openDiff.map { open in { open(path) } } })
      y += height
      if item.activityVerb == "Subagent" {
        disclosureButton.chevron.isHidden = true
        let textX = activityInset + (insideGroup ? Measures.stepTextInset - 2 : ActivityRow.iconColumn)
        let icon = ProviderLogo.view(ProviderLogo.image(
          item.activityDriver ?? agentLogo, name: relative ?? agent, ink: s.logoInk, dark: s.dark))
        box.put(icon, activityInset + (insideGroup ? Measures.stepSymbolInset + 1 : 1), y - height + (height - 14) / 2, 14, 14)
        let state = item.activityInProgress ? "Running" : item.workFailed ? "Failed" : "Completed"
        let status = NSImageView(image: NSImage(systemSymbolName: item.activityInProgress
          ? "circle.dotted" : item.workFailed ? "exclamationmark.circle" : "checkmark",
          accessibilityDescription: state) ?? NSImage())
        status.contentTintColor = item.activityInProgress ? s.muted : item.workFailed ? s.red : s.green
        status.showsWorking(item.activityInProgress, tint: s.muted)
        box.put(status, w - 14, y - height + (height - 11) / 2, 11, 11)
        if case .tool(_, let outcome?, _) = item.detail, !outcome.isEmpty, !open {
          let result = s.label(outcome, -2, s.muted)
          result.font = s.font(-1, mono: insideGroup)
          box.put(result, textX, y, w - textX - Measures.stepTrailingInset, 19)
          y += 20
        }
      }
      if open, item.isCommand == true, case .tool(let command?, let output?, _) = item.detail,
        let counts = TranscriptTestCounts.parse(command: command, output: output) {
        let result = s.label("\(counts.passed) passed · \(counts.failed) failed", -2,
          counts.failed > 0 ? s.red : s.green)
        box.put(result, activityInset + ActivityRow.iconColumn, y, w - activityInset - 20, 18)
        y += 18
      }
      if open { y += 4 }
    }
    let inlineQuestion: Bool
    if case .questions(let list) = item.detail, !list.isEmpty, !item.responses.isEmpty,
      answer == nil, let questionCard {
      inlineQuestion = true
      body.isHidden = true
      let card = questionCard(list, w)
      box.put(card, 0, y - inset, w, card.frame.height)
      y += card.frame.height - inset
    } else {
      inlineQuestion = false
    }
    if inlineQuestion || summaryOnly {
      body.isHidden = true
    } else if item.proposedPlan == true {
      body.isHidden = true
      let card = planCard(item, width: w, style: s, open: open, toggle: toggle)
      box.put(card, 0, y, w, card.frame.height)
      y += card.frame.height
    } else if !disclosure, item.role == .assistant,
      !item.text.isEmpty, !item.text.hasPrefix("<think>") {
      body.isHidden = true
      let blocks = renderBlocks(item, s, w - 2 * inset)
      box.put(blocks, inset, y, w - 2 * inset, blocks.frame.height)
      y += blocks.frame.height
    } else if open, case .diff(let path, let patch?) = item.detail {
      body.isHidden = true
      let edit = TranscriptEdit(patch, path: path, style: s, width: w - activityInset - 1, allLines: outputState?.allLines == true,
        decorate: { [unowned self] in decorate($0, in: $1, style: s) }) { [outputState, resizeOutput] in
          outputState?.allLines = true
          resizeOutput?()
        }
      box.put(edit, activityInset, y, edit.frame.width, edit.frame.height)
      y += edit.frame.height + 6
    } else if open, item.isCommand == true, let outputState, let resizeOutput,
      case .tool(let input, let output?, _) = item.detail, !output.isEmpty {
      body.isHidden = true
      let panel = outputCard(command: input.map(ChatMessage.shellCommand), output: output, 
        style: s, width: w - activityInset - 1, state: outputState, resize: resizeOutput,
        status: item.needsBody ? failure ?? "Loading…" : nil, directory: item.directory)
      box.put(panel, activityInset, y, panel.frame.width, panel.frame.height)
      y += panel.frame.height + 4
    } else if open, item.computerStep != nil, let outputState, let resizeOutput {
      body.isHidden = true
      let edge = activityInset + (insideGroup ? Measures.stepTextInset - 2 : ActivityRow.iconColumn)
      let shown = stepDetails(item, width: w - edge - inset, style: s, state: outputState, resize: resizeOutput, failure: failure)
      box.put(shown, edge, y, shown.frame.width, shown.frame.height)
      y += shown.frame.height + 4
    } else if !disclosure && (!foldPrompt || open) || open {
      body.isHidden = false
      body.isSelectable = true
      var content = item
      content.text = user ? bubbleMessage.text : item.displayText
      if staleApproval {
        content.text = "Provider process is gone. Interrupt or restart the run to respond."
      }
      if item.role == .assistant, content.text.isEmpty, item.attachments.isEmpty {
        content.text = "(empty response)"
      }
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
      if case .tool(_, let output, _) = item.detail, let output,
        !output.isEmpty
      {
        content.text = output
        content.isCommand = false
      }
      if item.needsBody {
        let loading = item.role == .diff ? "Loading changes…" : "Loading…"
        content.text += "\n" + (failure ?? loading)
      }
      let value = NSMutableAttributedString()
      var command: String?
      if approval, case .approval(let prompt, let input, _, nil) = item.detail {
        let logo = NSImageView(image: NSImage(systemSymbolName: "shield", accessibilityDescription: nil) ?? NSImage())
        logo.contentTintColor = s.amber
        let title = s.label(heading, 1, s.text, .semibold)
        let headingHeight = max(20, ceil(title.fittingSize.height))
        box.put(logo, inset, y + (headingHeight - 16) / 2, 16, 16)
        box.put(title, inset + ActivityRow.iconColumn, y, w - 2 * inset - ActivityRow.iconColumn, headingHeight)
        y += headingHeight + 8
        command = input.map(ChatMessage.shellCommand)
        content.requestKind = nil
        content.isCommand = false
        if !staleApproval {
          content.text = [prompt == input ? nil : prompt, item.reason, item.directory]
            .compactMap { $0 }.joined(separator: "\n")
        }
        if let root, content.text.hasPrefix(root + "/") { content.text.removeFirst(root.count + 1) }
      }
      if thinking {
        value.append(NSAttributedString(
          string: content.text.trimmingCharacters(in: .newlines),
          attributes: [.font: NSFont.systemFont(ofSize: s.font(-1).pointSize), .foregroundColor: s.muted]))
      } else if let userContent, content.text == bubbleMessage.text {
        value.append(userContent)
      } else if staleApproval {
        value.append(NSAttributedString(string: content.text,
          attributes: [.font: s.font(-1), .foregroundColor: s.amber]))
      } else if !content.text.isEmpty {
        value.append(terminalTranscript && content.role == .user
          ? s.highlight(content.text, language: "text") : s.rich(content))
      }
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
      body.attributedStringValue = decorate(value, in: body, style: s)
      body.setAccessibilityLabel(user ? "You" : item.role.rawValue.capitalized)
      let bodyInset = disclosure ? activityInset + (insideGroup ? Measures.stepTextInset - 2 : ActivityRow.iconColumn) : lead
      let measure = w - bodyInset - inset
      let height =
        ceil(
          body.cell!.cellSize(forBounds: NSRect(x: 0, y: 0, width: user ? measure + 4 : measure, height: 1_000_000))
            .height) + 2
      body.isHidden = value.length == 0
      if !body.isHidden {
        let bodyHeight = user ? max(Measures.promptLineHeight + s.size - 15, height - 2) : height
        if user, bodyHeight >= Measures.promptFoldHeight, !open {
          let line = Measures.promptLineHeight + s.size - 15
          let folded = floor(Measures.promptFoldedHeight / line) * line
          let clip = Surface()
          clip.paint(.clear)
          clip.layer?.masksToBounds = true
          clip.put(body, 0, 0, measure + 4, bodyHeight)
          let fade = Surface()
          fade.paint(.clear)
          fade.setSurfaceGradient(from: s.message.withAlphaComponent(0), to: s.message)
          clip.put(fade, 0, folded - 2 * line, measure + 4, 2 * line + 4)
          box.put(clip, bodyInset - 2, y, measure + 4, folded)
          y += folded + 4
        } else {
          box.put(body, user ? bodyInset - 2 : bodyInset, y, user ? measure + 4 : measure, bodyHeight)
          y += bodyHeight
        }
        if user, !item.automation, bodyHeight >= Measures.promptFoldHeight {
          let fold = s.button(open ? "Show less" : "Show full message", nil, toggle)
          fold.alignment = .left
          fold.contentTintColor = s.muted
          y += 4
          box.put(fold, bodyInset, y, ceil(fold.intrinsicContentSize.width), 20)
          y += 20
        }
      }
      if let command, !command.isEmpty {
        if !body.isHidden { y += 6 }
        let surface = Surface()
        surface.paint(s.approvalCodeSurface, s.corner(6))
        let code = MaskingLabel(wrappingLabelWithString: command)
        code.attributedStringValue = s.highlight(command, language: "shell", inlineShell: true)
        code.isSelectable = true
        let width = max(1, w - 2 * inset - 16)
        let height = ceil(code.cell!.cellSize(
          forBounds: NSRect(x: 0, y: 0, width: width, height: 1_000_000)).height)
        surface.put(code, 8, 6, width, height)
        box.put(surface, inset, y, w - 2 * inset, height + 12)
        y += height + 12
      }
    } else {
      body.isHidden = true
    }
    if let render = item.htmlRender {
      body.isHidden = true
      let width = s.htmlAttachmentWidth(available: width, chat: w - 2 * inset)
      let file = FoxKit.Attachment(type: .file, id: render.attachmentId, name: render.title,
        mimeType: "text/html", sizeBytes: 0)
      let preview = AppearanceHTMLView(file, source: remote, style: s)
      box.put(preview, (w - width) / 2, y, width, CGFloat(render.height))
      y += CGFloat(render.height) + 10
    }
    var pictureX = lead
    var pictureRow: CGFloat = 0
    let sentPictures = item.attachments.filter { $0.type == .image && item.sending != true }
    if user, !body.isHidden, !item.attachments.isEmpty { y += Measures.promptAttachmentGap }
    for file in sentPictures {
      let size = pictures?.frame(file.id, maximum: w - lead - inset) ?? NSSize(width: 220, height: 120)
      if pictureX > lead, pictureX + size.width > w - inset {
        pictureX = lead
        y += pictureRow + 8
        pictureRow = 0
      }
      let tile = PictureTile(file.name, style: s) { [weak self] in self?.saveAttachment(file, data: $0) }
      tile.preview.fileDrag = fileDrag(file)
      box.put(tile, pictureX, y, size.width, size.height)
      pictureX += size.width + 8
      pictureRow = max(pictureRow, size.height)
      if let data = pictures?.data(file.id) {
        tile.show(data)
      } else if let remote {
        tile.preview.task = Task { [weak self, weak tile, pictures, resizeOutput] in
          do {
            let data = try await remote.asset(["_tag": "attachment", "attachmentId": file.id])
            if pictures?.store(data, for: file.id) == true, self != nil { resizeOutput?() } else { tile?.show(data) }
          } catch {
            tile?.preview.imagePosition = .noImage
            tile?.preview.alignment = .center
            tile?.preview.title = file.name + " (preview unavailable)"
          }
        }
      }
    }
    y += pictureRow
    if !sentPictures.isEmpty, !user { y += 8 }
    for file in item.attachments where file.id != item.htmlRender?.attachmentId && !sentPictures.contains(file) {
      if item.role == .assistant && file.mimeType.lowercased().hasPrefix("text/html") {
        let previewWidth = s.htmlAttachmentWidth(available: width, chat: w - 2 * inset)
        let preview = AppearanceHTMLView(file, source: remote, style: s)
        box.put(preview, (w - previewWidth) / 2, y, previewWidth, 304)
        y += 314
        continue
      }
      let sending = item.sending == true
      let button = PreviewButton(file.name, style: s)
      button.setAccessibilityLabel(sending ? "Sending attachment" : "Preview " + file.name)
      button.isEnabled = !sending
      if !sending { button.fileDrag = fileDrag(file) }
      let h: CGFloat = 34
      let download = s.button("Download " + file.name, "arrow.down.to.line") { [weak self, weak button] in
        guard let data = button?.data else { return }
        self?.saveAttachment(file, data: data)
      }
      download.isEnabled = false
      if !sending {
        let document = NSImageView(image: NSImage(systemSymbolName: "doc.text", accessibilityDescription: nil) ?? NSImage())
        document.contentTintColor = s.muted
        box.put(document, lead, y + (h - 14) / 2, 14, 14)
      }
      let iconInset: CGFloat = sending ? 0 : 19
      box.put(button, lead + iconInset, y, w - lead - inset - iconInset - (sending ? 0 : 28), h)
      if !sending { box.put(download, w - inset - 24, y + (h - 24) / 2, 24, 24) }
      y += h + 4
      if !sending, let remote {
        button.task = Task { [weak button] in
          do {
            let data = try await remote.asset(["_tag": "attachment", "attachmentId": file.id])
            button?.show(data)
            download.isEnabled = true
          } catch { button?.title = file.name + " (preview unavailable)" }
        }
      }
    }
    if let retry = item.retryAt, item.failureClass == "usage_limit" {
      let label = s.label("Retry after " + retry.formatted(date: .abbreviated, time: .shortened),
        -2, s.amber)
      box.put(label, activityInset + ActivityRow.iconColumn, y, w - activityInset - 20, 20)
      y += 22
    }
    if !activityActions.isEmpty {
      let actionInset = activityInset + (insideGroup ? Measures.stepTextInset : ActivityRow.iconColumn)
      if let note = item.localCopyNote {
        let label = MaskingLabel(wrappingLabelWithString: note)
        label.font = s.font(-2)
        label.textColor = s.muted
        let space = max(1, w - actionInset - 20)
        let tall = ceil(label.cell?.cellSize(forBounds: NSRect(x: 0, y: 0, width: space, height: 1000)).height ?? 18)
        box.put(label, actionInset, y + 2, space, tall)
        y += tall + 4
      }
      var controlX = actionInset
      for (title, icon, action) in activityActions {
        let button = s.button(NativeStrings.text(title), icon, action)
        button.imagePosition = .imageLeading
        button.imageHugsTitle = true
        button.paint(s.panel, s.corner(8), s.line)
        let available = max(1, w - actionInset - 6)
        let size = min(available, ceil(button.intrinsicContentSize.width) + 20)
        if controlX + size > w && controlX > actionInset {
          controlX = actionInset
          y += 30
        }
        box.put(button, controlX, y + 2, size, 26)
        controlX += size + 6
      }
      y += 32
    }
    if question, !inlineQuestion, let answer, !answer.isEmpty {
      let status = s.label(answer, -2, s.muted)
      box.put(status, inset, y + 5, w - 2 * inset, 17)
      y += 24
    } else if question && !inlineQuestion && !item.responses.isEmpty,
      case .approval(_, _, let choices, _) = item.detail {
      let preferred = choices.first(where: { $0.decision == .accept })
      let decline = choices.first(where: { $0.decision == .decline })
      let more = choices.filter { $0.decision != preferred?.decision && $0.decision != decline?.decision }
      var trailing = w - inset
      if !more.isEmpty {
        let menu = NSMenu()
        for choice in more { menu.chatAction(choice.label, enabled: approvalsEnabled) { respond(choice.label) } }
        let button = s.button(NativeStrings.text("More options"), "ellipsis") {}
        button.isEnabled = approvalsEnabled
        button.run = { [weak button] in
          guard let button else { return }
          menu.popUp(positioning: nil, at: NSPoint(x: 0, y: button.bounds.maxY), in: button)
        }
        button.paint(s.canvas, s.corner(8), s.line)
        trailing -= 28
        box.put(button, trailing, y + 6, 28, 28)
        trailing -= 6
      }
      for choice in [preferred, decline].compactMap({ $0 }) {
        let approve = choice.decision == .accept
        let button = s.button(NativeStrings.text(approve ? "Approve" : "Decline")) { respond(choice.label) }
        button.isEnabled = approvalsEnabled
        button.toolTip = NativeStrings.text(choice.label)
        button.paint(approve ? s.accent : s.canvas, s.corner(8), s.line)
        button.contentTintColor = approve ? s.onAccent : s.text
        let size = min(80, max(45, (w - 2 * inset - 42) / 2))
        trailing -= size
        box.put(button, max(inset, trailing), y + 6, size, 28)
        trailing -= 6
      }
      y += 40
    } else if question && !inlineQuestion && !item.responses.isEmpty {
      var left = inset
      y += 9
      for (index, choice) in item.responses.enumerated() {
        let b = s.button(choice) { respond(choice) }
        if case .approval = item.detail, index < 9 {
          b.title = "\(choice) (⌥⌘\(index + 1))"
          b.toolTip = b.title
        }
        b.isEnabled = answer == nil
        let selected = answer == choice
        let primary = selected || (choice == "Allow once" && answer == nil)
        b.contentTintColor = primary ? s.onAccent : s.text
        b.paint(
          primary ? s.accent : s.canvas, s.corner(7), s.accent.withAlphaComponent(0.45))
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
    if item.isAnswer, !thinking, !item.streaming {
      if showsAnswerActions, let proof, let toggleProof {
        y += Measures.proofTopGap
        let card = proof.view(style: s, width: w, expanded: proofOpened, root: root,
          openStep: { [openStep] in openStep?($0) }, openFile: { [openDiff] in openDiff?($0) }, drag: { [weak self] in self?.fileDrag(path: $0) }, toggle: toggleProof)
        box.put(card, 0, y, w, card.frame.height)
        y += card.frame.height
      }
      if showsAnswerActions { answerActionY = y }
      if let toggleDetails {
        y += Measures.detailsTopGap
        if showsAnswerActions { answerActionY = y + (Measures.chatDetailsHeight - 24) / 2 }
        let details = s.button("Chat details", nil, toggleDetails)
        details.image = ChromeGlyph.shared(detailsOpened ? .chevronDown : .chevronRight,
          size: Measures.disclosureSymbol, leading: Measures.detailsSymbolInset, trailing: Measures.symbolTextGap / 2)
        details.imagePosition = .imageLeading
        details.font = s.font(-3)
        details.alignment = .left
        details.contentTintColor = s.muted
        details.setAccessibilityRole(.disclosureTriangle)
        details.setAccessibilityExpanded(detailsOpened)
        details.setChromeFocus(s.accent)
        if !detailsOpened { restingDetails = details }
        let detailsWidth = max(Measures.chatDetailsWidth, ceil(details.intrinsicContentSize.width) + 6)
        box.put(details, 0, y, min(w, detailsWidth), Measures.chatDetailsHeight)
        y += Measures.chatDetailsHeight
        if detailsOpened {
          let date = s.timestampFormat.display(item.createdAt)
          let metadata = s.label(agent + " · " + date, -2, s.muted)
          box.put(metadata, -2, y, w + 2, 18)
          y += 21
          if let tokens = item.contextTokens {
            let count = s.label(tokens.formatted() + " tokens", -3, s.muted)
            box.put(count, -2, y, w + 2, 18)
            y += 21
          }
        }
      } else {
        y += followedByStep ? Measures.stepParagraphGap : Measures.messageGap
      }
    }
    y += inset
    if insideGroup {
      if lastStep { y += Measures.stepTail }
      let background = Surface()
      background.paint(s.stepSurface)
      box.addSubview(background, positioned: .below, relativeTo: nil)
      background.frame = NSRect(x: activityInset, y: groupTop, width: stepWidth, height: y - groupTop)
      let rule = Surface()
      rule.paint(s.stepRule)
      background.put(rule, 0, 0, 1, background.bounds.height)
    }
    if question || user || (open && disclosure && !insideGroup && !thinking) {
      tinted = true
      box.paint(user ? s.message : inlineQuestion ? .clear : s.panel,
        s.corner(user ? Measures.promptRadius : Measures.cardRadius),
        question && !inlineQuestion ? s.line : nil)
    } else if tinted {
      box.paint(.clear)
      tinted = false
    }
    if restingDetails != nil { quiet.settle() }
    let bottom: CGFloat =
      user ? Measures.messageGap
      : disclosure && (!open || insideGroup) ? 0
      : item.isAnswer && !thinking ? (item.streaming && followedByStep ? Measures.stepParagraphGap : 0)
      : followedByStep ? Measures.stepParagraphGap
      : Measures.messageBottomGap
    put(box, x, topGap, w, y)
    if (user || item.role == .assistant), item.proposedPlan != true, !thinking,
      !item.text.isEmpty || !item.attachments.isEmpty {
      let write = clipboardWriter
      copyMessageAction = {
        var content = item
        if user { content.text = item.promptText }
        _ = write(s.messageClipboard(content))
      }
      var actions: [(String, String, () -> Void)] = [
        (user ? "Copy prompt" : "Copy answer", "doc.on.doc", { [weak self] in self?.copyMessage() })
      ]
      if user, let link = item.promptLink {
        actions.append(("Copy prompt link", "link", {
          Handover.board.clearContents()
          Handover.board.setString(link, forType: .string)
        }))
      }
      actions += extraActions
      body.menu = menu
      box.menu = menu
      let actionY = topGap + (answerActionY ?? y)
      if user || answerActionY != nil {
        placeActions(actions, left: left, column: column, y: actionY, style: s)
      }
      if user {
        let date = s.label(s.timestampFormat.clock(item.createdAt), -3, s.muted)
        date.toolTip = s.timestampFormat.display(item.createdAt)
        date.setAccessibilityLabel(date.toolTip)
        timestamp = date
        date.alphaValue = hovering ? 1 : 0
        let timestampWidth = min(column, ceil(date.intrinsicContentSize.width) + 8)
        let first = max(left, left + column - 24 - CGFloat(actions.count - 1) * 32)
        put(date, max(left, first - timestampWidth - 4), actionY + 4, timestampWidth, 16)
      }
    }
    return topGap + y + bottom
  }

  private func placeActions(_ actions: [(String, String, () -> Void)], left: CGFloat, column: CGFloat,
    y actionY: CGFloat, style s: Style) {
    for (index, (title, icon, action)) in actions.enumerated() {
      let button = MessageCopyButton(title: title, target: nil, action: nil)
      button.setAccessibilityLabel(title)
      button.toolTip = title
      button.target = button
      button.action = #selector(ActionButton.invoke)
      button.isBordered = false
      button.image = NSImage(systemSymbolName: icon, accessibilityDescription: nil)
      button.imagePosition = .imageOnly
      button.contentTintColor = s.muted
      button.showOnHover = hovering
      button.focusChanged = { [weak self] focused in
        self?.messageActions.forEach { $0.showOnRowFocus = focused }
      }
      button.run = action
      button.menu = menu
      messageActions.append(button)
      let actionX = max(left, left + column - 24 - CGFloat(index) * 32)
      put(button, actionX, actionY, 24, 24)
    }
  }

  func appendTurnEnd(_ answer: ChatMessage?, below: CGFloat, width: CGFloat, style s: Style, root: String?) -> CGFloat {
    let lane = Measures.chatColumn(in: width, maximum: s.column)
    var y = below
    if let proof, let toggleProof {
      y += Measures.proofTopGap
      let card = proof.view(style: s, width: lane.width, expanded: proofOpened, root: root,
        openStep: { [openStep] in openStep?($0) }, openFile: { [openDiff] in openDiff?($0) },
        drag: { [weak self] in self?.fileDrag(path: $0) }, toggle: toggleProof)
      turnEnd = card
      put(card, lane.minX, y, lane.width, card.frame.height)
      y += card.frame.height
    }
    if let answer {
      let write = clipboardWriter
      let actions = [("Copy answer", "doc.on.doc", { _ = write(s.messageClipboard(answer)) })] + extraActions
      placeActions(actions, left: lane.minX, column: lane.width, y: y, style: s)
      y += 24
    }
    return y
  }

}

@MainActor private func stepCount(_ count: Int) -> String {
  count == 1 ? NativeStrings.text("1 step") : NativeStrings.text("%@ steps").replacingOccurrences(of: "%@", with: String(count))
}
