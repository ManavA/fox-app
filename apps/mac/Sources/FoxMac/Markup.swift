import AppKit
import FoxKit

extension Style {
  func rich(_ message: ChatMessage, asMarkdown: Bool = false) -> NSAttributedString {
    if message.role == .diff { return highlight(message.text, language: "diff") }
    if message.isCommand == true || message.requestKind == "command" {
      return highlight(message.text, language: "shell")
    }
    if message.role == .tool {
      return NSAttributedString(
        string: message.text,
        attributes: [
          .font: font(-1, mono: true), .foregroundColor: muted,
        ])
    }
    let body = NSMutableAttributedString()
    let lines = message.text.trimmingCharacters(in: .newlines).components(separatedBy: "\n")
    let markdown = asMarkdown || message.role != .user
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
        appendTable(rows, separators: separators, to: body)
        gap = true
        continue
      }
      index += 1
      if markdown && line.isEmpty {
        gap = true
        continue
      }
      let paragraph = NSMutableParagraphStyle()
      paragraph.lineSpacing = markdown ? 5 : 3
      paragraph.paragraphSpacingBefore = gap && body.length > 0 ? 9 : 0
      gap = false
      var content = line
      var face = font()
      let heading = markdown ? line.prefix(while: { $0 == "#" }).count : 0
      if (1...6).contains(heading), line.dropFirst(heading).first == " " {
        content = String(line.dropFirst(heading + 1))
        face = font([8, 5, 3, 1, 0, 0][heading - 1], .semibold)
        paragraph.paragraphSpacingBefore = body.length > 0 ? 12 : 0
        paragraph.paragraphSpacing = 6
      } else if markdown,
        let list = Self.listMarker.firstMatch(
          in: line, range: NSRange(line.startIndex..., in: line))
      {
        let input = line as NSString
        let marker = input.substring(with: list.range(at: 2))
        let indent = CGFloat(input.substring(with: list.range(at: 1)).count / 2) * 14
        let bullet =
          switch marker.lowercased() {
          case "- [ ]": "☐"
          case "- [x]": "☑"
          case "-", "*", "+": "•"
          default: marker
          }
        paragraph.firstLineHeadIndent = indent
        paragraph.headIndent =
          indent + max(18, (bullet as NSString).size(withAttributes: [.font: face]).width + 7)
        paragraph.tabStops = [NSTextTab(textAlignment: .left, location: paragraph.headIndent)]
        paragraph.paragraphSpacing = 4
        content = bullet + "\t" + input.substring(from: NSMaxRange(list.range))
      }
      appendLine(content, font: face, paragraph: paragraph, markdown: true, to: body)
    }
    if body.length > 0 { body.deleteCharacters(in: NSRange(location: body.length - 1, length: 1)) }
    if message.streaming {
      body.append(
        NSAttributedString(string: " ▍", attributes: [.font: font(), .foregroundColor: accent]))
    }
    return body
  }

  func searchText(_ item: ChatMessage) -> [String] {
    if item.role == .assistant, !item.text.hasPrefix("<think>"),
      item.text.contains("```") || item.text.contains("![")
    {
      return Block.split(item.text).compactMap { part in
        switch part {
        case .prose(let text):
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
      case .prose(let text):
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

  private static func tableCells(_ line: String) -> [String]? {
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

  private static func isTableSeparator(_ value: String) -> Bool {
    value.contains("-")
      && value.drop(while: { $0 == ":" }).reversed()
        .drop(while: { $0 == ":" }).allSatisfy { $0 == "-" }
  }

  private func appendTable(
    _ rows: [[String]], separators: [String], to body: NSMutableAttributedString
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
    let followsText = body.length > 0
    for (row, cells) in rows.enumerated() {
      for (column, cell) in cells.enumerated() {
        let block = NSTextTableBlock(
          table: table, startingRow: row, rowSpan: 1, startingColumn: column, columnSpan: 1)
        block.setWidth(8, type: .absoluteValueType, for: .padding)
        if column == 0 { block.setWidth(0, type: .absoluteValueType, for: .padding, edge: .minX) }
        block.setWidth(
          row == 0 && followsText ? 17 : 5, type: .absoluteValueType, for: .padding,
          edge: .minY)
        block.setWidth(5, type: .absoluteValueType, for: .padding, edge: .maxY)
        block.setWidth(1, type: .absoluteValueType, for: .border, edge: .maxY)
        block.setBorderColor(line.withAlphaComponent(0.45), for: .maxY)
        let paragraph = NSMutableParagraphStyle()
        paragraph.textBlocks = [block]
        paragraph.alignment = alignments[column]
        paragraph.lineSpacing = 4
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
        var value = String(parsed[run.range].characters)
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
          if ChatLink(link.relativeString) != nil { attrs[.link] = link.relativeString }
        }
        if isCode {
          attrs[.font] = font(-1, mono: true)
          attrs[.foregroundColor] = run.link == nil ? inlineCode : inlineLink
          attrs[.backgroundColor] = inlineCodeSurface
          let code = value.trimmingCharacters(in: .whitespacesAndNewlines)
          value = "\u{2009}" + value + "\u{2009}"
          if code.utf16.count <= 160, code.firstMatch(of: Self.inlineShell) != nil {
            let tokens = highlight(value, language: "shell", inlineShell: true)
            tokens.enumerateAttribute(
              .foregroundColor, in: NSRange(location: 0, length: tokens.length)
            ) { color, range, _ in
              attrs[.foregroundColor] = (color as? NSColor ?? inlineCode).readable(on: [
                inlineCodeSurface
              ])
              let token = (value as NSString).substring(with: range)
              body.append(NSAttributedString(string: token, attributes: attrs))
            }
            continue
          }
          if code.utf16.count <= 160, Self.isInlinePath(code) {
            attrs[.foregroundColor] = blue.readable(on: [inlineCodeSurface])
            if ChatLink(code) != nil { attrs[.link] = code }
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
  static let minimumHeight: CGFloat = 26
  let chevron = NSImageView()
  let verb = NSTextField(labelWithString: "")
  let subject = NSTextField(labelWithString: "")
  private let exit = NSTextField(labelWithString: "")
  static let iconColumn: CGFloat = 18
  private let progress = NSImageView()
  private let duration = NSTextField(labelWithString: "")
  private let additions = NSTextField(labelWithString: "")
  private let deletions = NSTextField(labelWithString: "")
  var metadata: [NSTextField] { [exit, duration, additions, deletions] }

  override var isFlipped: Bool { true }
  override func hitTest(_ point: NSPoint) -> NSView? {
    super.hitTest(point) == nil ? nil : self
  }

  func bind(
    width: CGFloat, style: Style, title: String, value: String? = nil,
    trailing: (String?, String?, String?, String?) = (nil, nil, nil, nil),
    running: Bool = false, open: Bool, toggle: @escaping () -> Void
  ) -> CGFloat {
    isBordered = false
    self.title = ""
    target = self
    action = #selector(ActionButton.invoke)
    run = toggle
    setInteraction(hover: style.hover, pressed: style.pressed)
    let font = style.font(-2)
    let mono = style.font(-2, mono: true)
    subject.font = mono.withSize(mono.pointSize * font.xHeight / mono.xHeight)
    subject.lineBreakMode = .byTruncatingMiddle
    subject.stringValue = String((value ?? "").prefix { !$0.isNewline })
    subject.textColor = style.text
    verb.font = font
    verb.lineBreakMode = .byTruncatingTail
    verb.stringValue = String(title.prefix { !$0.isNewline })
    verb.textColor = style.muted
    let values = [
      (trailing.0, style.red), (trailing.1, style.muted),
      (trailing.2, style.muted), (trailing.3, style.muted),
    ]
    for (label, (text, color)) in zip(metadata, values) {
      label.font = font
      label.stringValue = text ?? ""
      label.textColor = color
      label.lineBreakMode = .byClipping
      label.isHidden = text == nil
    }
    chevron.image = NSImage(
      systemSymbolName: open ? "chevron.down" : "chevron.right", accessibilityDescription: nil
    )?.withSymbolConfiguration(.init(pointSize: 9, weight: .semibold))
    chevron.contentTintColor = style.muted
    let fullTitle =
      ([verb.stringValue, value, running ? "In progress" : nil]
      + metadata.map { $0.isHidden ? nil : $0.stringValue })
      .compactMap { $0 }.joined(separator: ", ")
    toolTip = fullTitle
    setAccessibilityLabel((open ? "Collapse " : "Expand ") + fullTitle)
    setAccessibilityChildren([])

    let height = max(
      Self.minimumHeight, ceil(max(verb.fittingSize.height, subject.fittingSize.height)) + 6)
    let baseline = (height - ceil(verb.fittingSize.height)) / 2 + verb.firstBaselineOffsetFromTop
    func place(_ label: NSTextField, x: CGFloat, width: CGFloat) {
      put(
        label, x, baseline - label.firstBaselineOffsetFromTop, width, ceil(label.fittingSize.height)
      )
    }
    put(chevron, 0, (height - 12) / 2, 12, 12)
    var right = width
    progress.isHidden = !running
    if running {
      progress.image = NSImage(systemSymbolName: "circle.dotted", accessibilityDescription: nil)?
        .withSymbolConfiguration(.init(pointSize: 12, weight: .medium))
      progress.contentTintColor = style.blue
      put(progress, width - 14, (height - 14) / 2, 14, 14)
      right -= 22
    }
    for label in metadata.reversed() where !label.isHidden {
      let natural = ceil(label.intrinsicContentSize.width) + 2
      right -= natural
      place(label, x: right, width: natural)
      right -= 8
    }
    let left = Self.iconColumn
    let verbTextWidth = ceil(verb.intrinsicContentSize.width)
    let subjectX = min(right, left + verbTextWidth + 6)
    place(verb, x: left, width: subjectX - left)
    subject.isHidden = subject.stringValue.isEmpty
    place(subject, x: subjectX, width: right - subjectX)
    return height
  }
}

private final class MessageCopyButton: ActionButton {
  var showOnHover = false { didSet { updateVisibility() } }
  private var focused = false
  private var voiceOverObservation: NSKeyValueObservation?

  override var acceptsFirstResponder: Bool { true }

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
    updateVisibility()
    return true
  }

  override func resignFirstResponder() -> Bool {
    guard super.resignFirstResponder() else { return false }
    focused = false
    updateVisibility()
    return true
  }

  private func updateVisibility() {
    alphaValue = showOnHover || focused || NSWorkspace.shared.isVoiceOverEnabled ? 1 : 0
  }
}

final class MessageRow: Surface {
  var thread: String?
  var openWeb: (() -> Void)?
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
  private var copyButton: MessageCopyButton?
  private var timestamp: NSTextField?
  private var hovering = false
  private var clipboard: (() -> Void)?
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

  func revealSearchMatch(in transcript: Transcript) {
    guard let (view, range) = matchLocation else { return }
    if let text = view as? NSTextView {
      text.scrollRangeToVisible(range)
      text.enclosingScrollView?.scrollToVisible(text.enclosingScrollView?.bounds ?? .zero)
    } else if let label = view as? NSTextField, let cell = label.cell {
      let prefix = label.attributedStringValue.attributedSubstring(
        from: NSRange(location: 0, length: NSMaxRange(range)))
      let probe = cell.copy() as? NSCell
      probe?.attributedStringValue = prefix
      let y = (probe?.cellSize(forBounds: label.bounds).height ?? 0) - (label.font?.pointSize ?? 15)
      label.scrollToVisible(NSRect(x: 0, y: max(0, y), width: label.bounds.width, height: 24))
    }
  }

  func copyMessage() { clipboard?() }

  override func updateTrackingAreas() {
    super.updateTrackingAreas()
    trackingAreas.filter { $0.owner === self }.forEach(removeTrackingArea)
    addTrackingArea(NSTrackingArea(
      rect: .zero, options: [.activeInKeyWindow, .inVisibleRect, .mouseEnteredAndExited], owner: self))
  }

  override func mouseEntered(with event: NSEvent) {
    hovering = true
    copyButton?.showOnHover = true
  }

  override func mouseExited(with event: NSEvent) {
    hovering = false
    copyButton?.showOnHover = false
  }


  func bind(
    _ item: ChatMessage, width: CGFloat, style s: Style, open: Bool, answer: String?,
    agent: String, agentLogo: String = "", root: String?, proposal: ChatMessage?, groupCount: Int?, showGroup: Bool,
    insideGroup: Bool = false, toggleGroup: @escaping () -> Void, failure: String?,
    toggle: @escaping () -> Void, respond: @escaping (String) -> Void, topGap: CGFloat = 0
  ) -> CGFloat {
    searchOffset = 0
    matchLocation = nil
    clipboard = nil
    body.menu = nil
    box.menu = nil
    copyButton?.removeFromSuperview()
    copyButton = nil
    timestamp?.removeFromSuperview()
    timestamp = nil
    for child in box.subviews
    where child !== disclosureButton && child !== groupButton && child !== body {
      child.removeFromSuperview()
    }
    let column = max(0, min(s.column, width - 32))
    var w = column
    let left = floor((width - column) / 2)

    let disclosure =
      item.role == .diff || item.role == .tool
      || (item.role == .assistant && item.text.hasPrefix("<think>"))
    let question = item.role == .question && !item.responses.isEmpty
    let thinking: Bool
    if case .thinking = item.detail { thinking = true }
    else { thinking = item.role == .assistant && item.text.hasPrefix("<think>") }
    let heading = question ? item.approvalHeading(agent) : ""
    let approval = !heading.isEmpty
    let topGap = approval ? max(10, topGap) : topGap
    let user = item.role == .user
    let inset: CGFloat = user ? 10 : question ? 14 : 0
    var bubbleMessage = item
    if user { bubbleMessage.text = item.displayText }
    let userContent = user ? s.rich(bubbleMessage) : nil
    if let userContent {
      let cap = floor(column * 0.75)
      let natural = ceil(userContent.size().width) + 2 * inset + 6
      let attachment = item.attachments.isEmpty ? 0 : min(220, cap)
      w = min(cap, max(natural, attachment))
    }
    let x = user ? left + column - w : left
    var y: CGFloat = inset
    groupButton.isHidden = groupCount == nil
    if let groupCount {
      let height = groupButton.bind(
        width: w, style: s, title: "\(groupCount) steps", open: showGroup, toggle: toggleGroup)
      box.put(groupButton, 0, y, w, height)
      y += height
      if !showGroup {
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
    disclosureButton.isHidden = !disclosure
    let activityInset = insideGroup ? ActivityRow.iconColumn : 0
    if disclosure {
      let (verb, subject) = item.activityTitle
      let relative = subject.map { name in
        guard let root, name.hasPrefix(root + "/") else { return name }
        return String(name.dropFirst(root.count + 1))
      }
      let height = disclosureButton.bind(
        width: w - activityInset, style: s, title: verb, value: relative,
        trailing: item.activityMetadata, running: item.activityInProgress,
        open: open, toggle: toggle)
      box.put(disclosureButton, activityInset, y, w - activityInset, height)
      y += height
      if open { y += 4 }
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
      if case .tool(_, let output, _) = item.detail, let output,
        !output.isEmpty
      {
        content.text = output
        content.isCommand = false
      }
      let value = NSMutableAttributedString()
      var command: String?
      if approval, case .approval(let prompt, let input, _, nil) = item.detail {
        let logo = ProviderLogo.view(ProviderLogo.image(
          agentLogo, name: agent, ink: s.logoInk, dark: s.dark))
        let title = s.label(heading, 1, s.text, .semibold)
        let headingHeight = max(20, ceil(title.fittingSize.height))
        box.put(logo, inset, y + (headingHeight - 16) / 2, 16, 16)
        box.put(title, inset + ActivityRow.iconColumn, y, w - 2 * inset - ActivityRow.iconColumn, headingHeight)
        y += headingHeight + 8
        command = input
        content.requestKind = nil
        content.isCommand = false
        content.text = [prompt == input ? nil : prompt, item.reason, item.directory]
          .compactMap { $0 }.joined(separator: "\n")
        if let root, content.text.hasPrefix(root + "/") { content.text.removeFirst(root.count + 1) }
      }
      if thinking {
        value.append(NSAttributedString(
          string: content.text.trimmingCharacters(in: .newlines),
          attributes: [.font: NSFont.systemFont(ofSize: s.font(-1).pointSize), .foregroundColor: s.muted]))
      } else if let userContent, content.text == bubbleMessage.text {
        value.append(userContent)
      } else if !content.text.isEmpty {
        value.append(s.rich(content))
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
      let bodyInset = disclosure ? ActivityRow.iconColumn + activityInset : inset
      let measure = w - bodyInset - inset
      let height =
        ceil(
          body.cell!.cellSize(forBounds: NSRect(x: 0, y: 0, width: measure, height: 1_000_000))
            .height) + 2
      body.isHidden = value.length == 0
      if !body.isHidden {
        box.put(body, bodyInset, y, measure, height)
        y += height
      }
      if let command, !command.isEmpty {
        if !body.isHidden { y += 6 }
        let surface = Surface()
        surface.paint(s.approvalCodeSurface, 6)
        let code = NSTextField(wrappingLabelWithString: command)
        code.font = s.font(-1, mono: true)
        code.textColor = s.approvalCodeInk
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
    for file in item.attachments {
      if item.role == .assistant && file.mimeType.lowercased().hasPrefix("text/html") {
        let previewWidth = s.htmlAttachmentWidth(available: width, chat: w - 2 * inset)
        let preview = AppearanceHTMLView(file, source: remote, style: s)
        box.put(preview, (w - previewWidth) / 2, y, previewWidth, 304)
        y += 314
        continue
      }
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
          b.title = "\(choice) (⌥⌘\(index + 1))"
          b.toolTip = b.title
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
    if question || user || (open && disclosure && !thinking) {
      tinted = true
      box.paint(
        user ? s.message : s.panel, 10,
        question ? s.accent.withAlphaComponent(0.46) : nil)
    } else if tinted {
      box.paint(.clear)
      tinted = false
    }
    let bottom: CGFloat = disclosure ? (open ? 8 : 0) : 8
    put(box, x, topGap, w, y)
    if (user || item.role == .assistant), !thinking, !item.text.isEmpty || !item.attachments.isEmpty {
      clipboard = {
        let board = NSPasteboard.general
        board.clearContents()
        board.writeObjects([s.messageClipboard(item)])
      }
      let title = user ? "Copy prompt" : "Copy answer"
      let copy = MessageCopyButton(title: title, target: nil, action: nil)
      copy.setAccessibilityLabel(title)
      copy.toolTip = title
      copy.target = copy
      copy.action = #selector(ActionButton.invoke)
      copy.isBordered = false
      copy.image = NSImage(systemSymbolName: "doc.on.doc", accessibilityDescription: nil)
      copy.imagePosition = .imageOnly
      copy.contentTintColor = s.muted
      copy.showOnHover = hovering
      copy.run = { [weak self] in self?.copyMessage() }
      copyButton = copy
      body.menu = menu
      box.menu = menu
      copy.menu = menu
      put(copy, user ? max(0, x - 25) : min(width - 25, x + w), max(0, topGap + y - 22), 25, 23)
      let date = s.label(s.timestampFormat.clock(item.createdAt), -3, s.muted)
      date.toolTip = s.timestampFormat.display(item.createdAt)
      date.setAccessibilityLabel(date.toolTip)
      date.alignment = user ? .right : .left
      timestamp = date
      put(date, x, topGap + y + 3, w, 15)
      y += 17
    }
    return topGap + y + bottom
  }
}
