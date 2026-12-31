import AppKit
import FoxKit
import FoxTerm

final class AppearanceSample: Surface {
  enum Kind { case prompt, diff, diffAndTerminal, terminal }
  private let style: Style
  private let kind: Kind
  private let prompt = Surface()
  private let diff = Surface()
  private let terminal = Surface()
  private let diffTitle = Surface()

  init(style: Style, kind: Kind, terminalTheme: TerminalTheme? = nil,
    terminalInput: AppearanceTerminalSample? = nil, promptText: String? = nil, promptChanged: ((String) -> Void)? = nil
  ) {
    self.style = style
    self.kind = kind
    let palette = terminalTheme ?? style.terminalTheme
    super.init(frame: .zero)
    switch kind {
    case .prompt: addSubview(prompt)
    case .diff: addSubview(diff)
    case .diffAndTerminal: subviews = [diff, terminal]
    case .terminal: addSubview(terminal)
    }
    prompt.paint(style.settingsControlFill, style.corner(8), style.settingsContrastEdge)
    diff.paint(style.canvas, style.corner(8), style.settingsContrastEdge)
    terminal.paint(NSColor(rgb: Int(palette.background)), style.corner(8), style.settingsContrastEdge)
    for view in subviews { view.layer?.masksToBounds = true }
    if kind == .prompt {
      let sample = AppearancePromptSample()
      sample.isRichText = false
      sample.font = style.promptFont()
      sample.textColor = style.text
      sample.insertionPointColor = style.text
      sample.drawsBackground = false
      sample.textContainerInset = .zero
      sample.textContainer?.lineFragmentPadding = 0
      sample.setAccessibilityLabel("Prompt font preview")
      let text = promptText ?? "Use ◇ frontend-design to fix the flaky test in ◉ surface.test.ts and align the header with ⚛ SettingsPanels.tsx before shipping."
      let contents = NSMutableAttributedString(string: text,
        attributes: [.font: style.promptFont(), .foregroundColor: style.text])
      for (part, color) in [("frontend-design", style.keyword), ("surface.test.ts", style.blue),
        ("SettingsPanels.tsx", style.blue)] {
        let range = (text as NSString).range(of: part)
        if range.location != NSNotFound { contents.addAttribute(.foregroundColor, value: color, range: range) }
      }
      sample.textStorage?.setAttributedString(contents)
      sample.edited = promptChanged
      let scroll = OverlayScroll()
      scroll.drawsBackground = false
      scroll.documentView = sample
      sample.isVerticallyResizable = true
      sample.autoresizingMask = [.width]
      sample.textContainer?.widthTracksTextView = true
      prompt.addSubview(scroll)
    }
    if kind == .diff || kind == .diffAndTerminal {
      let file = NSImageView(image: NSImage(systemSymbolName: "document", accessibilityDescription: nil) ?? NSImage())
      file.contentTintColor = style.blue
      let path = style.label("src/formatUser.ts", -2, style.text, .medium)
      let stats = style.label("", -3, style.muted)
      let counts = NSMutableAttributedString(string: "−1", attributes: [.foregroundColor: style.red])
      counts.append(NSAttributedString(string: "  +1", attributes: [.foregroundColor: style.green]))
      stats.attributedStringValue = counts
      stats.alignment = .right
      diffTitle.put(file, 16, 6, 15, 15)
      diffTitle.put(path, 39, 3, 280, 23)
      diffTitle.put(stats, 0, 3, 44, 23)
      diff.subviews = [
        diffTitle,
        codeLine(" 1  export function formatUser(user: User) {"),
        codeLine("−2    return user.name.toUpperCase();", fill: style.codeRemoved),
        codeLine("+2    return `${user.name} <${user.email}>`; // 00 1lI", fill: style.codeAdded),
        codeLine(" 3  }"),
      ]
    }
    if kind == .terminal || kind == .diffAndTerminal {
      let foreground = NSColor(rgb: Int(palette.foreground))
      let ansi = palette.ansi ?? []
      func ink(_ index: Int) -> NSColor {
        ansi.indices.contains(index) ? NSColor(rgb: Int(ansi[index])) : foreground
      }
      let sample = terminalInput ?? AppearanceTerminalSample()
      let scroll = OverlayScroll()
      if let priorScroll = sample.enclosingScrollView { priorScroll.documentView = nil }
      sample.configure(font: style.terminalFont(), foreground: foreground,
        background: NSColor(rgb: Int(palette.background)), cursor: NSColor(rgb: Int(palette.cursor)),
        colors: [ink(1), ink(2), ink(3), ink(4), ink(6)], lineHeight: terminalLine)
      scroll.drawsBackground = false
      scroll.documentView = sample
      sample.isVerticallyResizable = true
      sample.autoresizingMask = [.width]
      sample.textContainer?.widthTracksTextView = true
      terminal.addSubview(scroll)
    }
  }

  private func codeLine(_ text: String, fill: NSColor? = nil) -> NSTextField {
    let label = style.label("")
    label.attributedStringValue = style.highlight(text, language: "typescript")
    if let fill {
      label.paint(style.panel.mixed(toward: fill, amount: 0.16))
      let mark = Surface()
      mark.paint(fill)
      label.addSubview(mark)
      mark.frame = CGRect(x: 0, y: 0, width: 2, height: line)
    }
    return label
  }

  private var line: CGFloat { max(18, style.monospaceSize + 5) }
  private var diffHeight: CGFloat { 29 + line * 4 + 6 }
  private var terminalLine: CGFloat { max(16, style.terminalFont().pointSize + 4) }
  private var terminalHeight: CGFloat { terminalLine * 12 + 14 }

  override var intrinsicContentSize: NSSize {
    let height: CGFloat
    switch kind {
    case .prompt: height = max(63, style.promptSize * 2.6 + 16)
    case .diff: height = diffHeight
    case .diffAndTerminal: height = diffHeight + 8 + terminalHeight
    case .terminal: height = terminalHeight
    }
    return NSSize(width: NSView.noIntrinsicMetric, height: height)
  }

  override var fittingSize: NSSize { intrinsicContentSize }

  override func layout() {
    super.layout()
    if let stats = diffTitle.subviews.last {
      stats.frame.origin.x = max(0, bounds.width - 58)
    }
    switch kind {
    case .prompt:
      put(prompt, 0, 0, bounds.width, bounds.height)
      if let sample = prompt.subviews.first { prompt.put(sample, 13, 8, bounds.width - 26, bounds.height - 16) }
    case .diff, .diffAndTerminal:
      put(diff, 0, 0, bounds.width, diffHeight)
      for (index, label) in diff.subviews.enumerated() {
        diff.put(label, 10, index == 0 ? 1 : 29 + CGFloat(index - 1) * line, bounds.width - 20, line)
      }
      if kind == .diffAndTerminal { put(terminal, 0, diffHeight + 8, bounds.width, terminalHeight) }
    case .terminal: put(terminal, 0, 0, bounds.width, terminalHeight)
    }
    if let scroll = terminal.subviews.first {
      terminal.put(scroll, 12, 7, bounds.width - 24, terminalHeight - 14)
    }
  }

  required init?(coder: NSCoder) { fatalError() }
}

private final class AppearancePromptSample: NSTextView {
  var edited: ((String) -> Void)?

  override func didChangeText() {
    super.didChangeText()
    edited?(string)
  }
}

final class AppearanceTerminalSample: NSTextView {
  static let prompt = "→ trail-map git:(main) ✗ "
  var promptColor = NSColor.labelColor
  private var editableStart = 0
  private let lineStyle = NSMutableParagraphStyle()

  private var transcriptLength = 0

  func configure(font: NSFont, foreground: NSColor, background: NSColor,
    cursor: NSColor, colors: [NSColor], lineHeight: CGFloat
  ) {
    let (red, green, yellow, blue, cyan) = (colors[0], colors[1], colors[2], colors[3], colors[4])
    let buffer = string as NSString
    let edited = buffer.substring(from: transcriptLength)
    let selection = selectedRange()
    let offset = editableStart - transcriptLength
    let oldLength = transcriptLength
    let quiet = foreground.mixed(toward: background, amount: 0.28).readable(on: [background])
    self.font = font
    textColor = foreground
    insertionPointColor = cursor
    promptColor = cyan
    drawsBackground = false
    isRichText = false
    isAutomaticQuoteSubstitutionEnabled = false
    isAutomaticDashSubstitutionEnabled = false
    isContinuousSpellCheckingEnabled = false
    textContainerInset = .zero
    textContainer?.lineFragmentPadding = 0
    lineStyle.minimumLineHeight = lineHeight
    lineStyle.maximumLineHeight = lineHeight
    setAccessibilityLabel("Terminal font preview")
    textStorage?.mutableString.setString("")
    appendPromptText(colors: (green, cyan, blue, red, yellow))
    append("vpr dev\n\n", color: foreground)
    append("  VITE v7.1.1", color: green)
    append("   ready in ", color: quiet)
    append("1.24s\n\n", color: foreground)
    for (label, url) in [("Local:    ", "http://127.0.0.1:5173/"), ("Network:  ", "http://192.0.2.1:5173/")] {
      append("  →  ", color: green)
      append(label, color: quiet)
      append(url, color: cyan, underline: true)
      append("\n", color: foreground)
    }
    append("\n  ✓ 85 passed", color: green)
    append("    △ 2 warnings", color: yellow)
    append("    ✗ 0 failed\n\n", color: red)
    append("   ", color: foreground)
    append(" READY ", color: background.readable(on: [green]), background: green)
    append(" watching for changes, press ", color: quiet)
    append("q", color: foreground)
    append(" to quit\n\n", color: quiet)
    appendPromptText(colors: (green, cyan, blue, red, yellow))
    transcriptLength = (string as NSString).length
    append(edited, color: foreground)
    editableStart = transcriptLength + offset
    let location = min((string as NSString).length, max(transcriptLength,
      selection.location == NSNotFound ? editableStart : selection.location - oldLength + transcriptLength))
    setSelectedRange(NSRange(location: location, length: min(selection.length, (string as NSString).length - location)))
    resetTypingAttributes()
  }

  private func appendPromptText(colors: (NSColor, NSColor, NSColor, NSColor, NSColor)) {
    for (text, color) in zip(["→ ", "trail-map ", "git:(", "main", ") ✗ "],
      [colors.0, colors.1, colors.2, colors.3, colors.4]) {
      append(text, color: color)
    }
  }

  private func append(_ text: String, color: NSColor, background: NSColor? = nil, underline: Bool = false) {
    var attributes: [NSAttributedString.Key: Any] = [
      .font: font ?? NSFont.monospacedSystemFont(ofSize: 13, weight: .regular),
      .foregroundColor: color, .paragraphStyle: lineStyle,
    ]
    if let background { attributes[.backgroundColor] = background }
    if underline { attributes[.underlineStyle] = NSUnderlineStyle.single.rawValue }
    textStorage?.append(NSAttributedString(string: text, attributes: attributes))
  }

  private func appendPrompt() {
    append(Self.prompt, color: promptColor)
    editableStart = (string as NSString).length
    setSelectedRange(NSRange(location: editableStart, length: 0))
    resetTypingAttributes()
  }

  private func resetTypingAttributes() {
    typingAttributes = [
      .font: font ?? NSFont.monospacedSystemFont(ofSize: 13, weight: .regular),
      .foregroundColor: textColor ?? NSColor.labelColor, .paragraphStyle: lineStyle,
    ]
  }

  override func draw(_ dirtyRect: NSRect) {
    super.draw(dirtyRect)
    let end = (string as NSString).length
    guard window?.firstResponder !== self, end == editableStart, end > 0,
      let container = textContainer, let manager = layoutManager
    else { return }
    let last = manager.glyphRange(forCharacterRange: NSRange(location: end - 1, length: 1),
      actualCharacterRange: nil)
    guard last.length > 0 else { return }
    let glyph = manager.boundingRect(forGlyphRange: last, in: container)
    let caret = CGRect(x: glyph.maxX + textContainerOrigin.x + 1,
      y: glyph.minY + textContainerOrigin.y + 2, width: 5, height: max(8, glyph.height - 4))
    insertionPointColor.setStroke()
    NSBezierPath(rect: caret).stroke()
  }

  override func shouldChangeText(in affectedCharRange: NSRange, replacementString: String?) -> Bool {
    guard affectedCharRange.location >= editableStart,
      replacementString?.rangeOfCharacter(from: .controlCharacters) == nil else { return false }
    return super.shouldChangeText(in: affectedCharRange, replacementString: replacementString)
  }

  override func insertNewline(_ sender: Any?) {
    append("\n", color: promptColor)
    appendPrompt()
    scrollRangeToVisible(selectedRange())
  }
}

extension Style {
  func promptFont() -> NSFont {
    promptFamily.flatMap { NSFontManager.shared.font(withFamily: $0, traits: [], weight: 5, size: promptSize) }
      ?? (monospaced ? .monospacedSystemFont(ofSize: promptSize, weight: .regular) : .systemFont(ofSize: promptSize))
  }

  func hintFont() -> NSFont {
    promptFamily == nil && !choseMonospace ? .systemFont(ofSize: promptSize) : promptFont()
  }

  func terminalFont() -> NSFont {
    terminalFamily.flatMap { NSFontManager.shared.font(withFamily: $0, traits: [], weight: 5, size: terminalSize) }
      ?? .monospacedSystemFont(ofSize: terminalSize, weight: .regular)
  }
}

extension Style {
  var menuSurface: NSColor { panel }

  nonisolated static func effortBars(_ word: String) -> String {
    let count = switch word.lowercased() {
    case "none", "minimal": 1
    case "low": 2
    case "medium": 3
    case "high": 4
    default: 5
    }
    return Array(["▂", "▃", "▅", "▆", "█"].prefix(count)).joined()
  }
}
