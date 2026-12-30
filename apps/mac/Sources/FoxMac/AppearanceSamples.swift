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

  init(style: Style, kind: Kind, terminalTheme: TerminalTheme? = nil,
    promptText: String? = nil, promptChanged: ((String) -> Void)? = nil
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
    prompt.paint(style.canvas, 8, style.line)
    terminal.paint(NSColor(rgb: Int(palette.background)), 8, style.line)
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
      let scroll = NSScrollView()
      scroll.drawsBackground = false
      scroll.documentView = sample
      sample.isVerticallyResizable = true
      sample.autoresizingMask = [.width]
      sample.textContainer?.widthTracksTextView = true
      prompt.addSubview(scroll)
    }
    if kind == .diff || kind == .diffAndTerminal {
      diff.subviews = [
        style.label("◉  src/formatUser.ts", -2, style.text, .medium),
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
      let transcript = [
        (AppearanceTerminalSample.prompt + "vpr dev", ink(6)), ("", foreground),
        ("  VITE v7.1.1   ready in 1.24s", ink(2)), ("", foreground),
        ("  →  Local:    http://127.0.0.1:5173/", ink(6)),
        ("  →  Network:  http://192.0.2.1:5173/", ink(6)), ("", foreground),
        ("  ✓ 85 passed    △ 2 warnings    ✗ 0 failed", ink(2)), ("", foreground),
        ("  READY  watching for changes, press q to quit", ink(2)), ("", foreground),
      ]
      let sample = AppearanceTerminalSample()
      sample.font = style.terminalFont()
      sample.textColor = foreground
      sample.insertionPointColor = NSColor(rgb: Int(palette.cursor))
      sample.promptColor = ink(6)
      sample.setTranscript(transcript, lineHeight: terminalLine)
      let scroll = NSScrollView()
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
    if let fill { label.paint(style.panel.mixed(toward: fill, amount: 0.16)) }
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
    case .diffAndTerminal: height = diffHeight + terminalHeight
    case .terminal: height = terminalHeight
    }
    return NSSize(width: NSView.noIntrinsicMetric, height: height)
  }

  override var fittingSize: NSSize { intrinsicContentSize }

  override func layout() {
    super.layout()
    switch kind {
    case .prompt:
      put(prompt, 0, 0, bounds.width, bounds.height)
      if let sample = prompt.subviews.first { prompt.put(sample, 13, 8, bounds.width - 26, bounds.height - 16) }
    case .diff, .diffAndTerminal:
      put(diff, 0, 0, bounds.width, diffHeight)
      for (index, label) in diff.subviews.enumerated() {
        diff.put(label, 10, index == 0 ? 1 : 29 + CGFloat(index - 1) * line, bounds.width - 20, line)
      }
      if kind == .diffAndTerminal { put(terminal, 0, diffHeight, bounds.width, terminalHeight) }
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

  func setTranscript(_ lines: [(String, NSColor)], lineHeight: CGFloat) {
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
    for (line, color) in lines { append(line + "\n", color: color) }
    appendPrompt()
  }

  private func append(_ text: String, color: NSColor) {
    textStorage?.append(NSAttributedString(string: text, attributes: [
      .font: font ?? NSFont.monospacedSystemFont(ofSize: 13, weight: .regular),
      .foregroundColor: color, .paragraphStyle: lineStyle,
    ]))
  }

  private func appendPrompt() {
    append(Self.prompt, color: promptColor)
    editableStart = (string as NSString).length
    setSelectedRange(NSRange(location: editableStart, length: 0))
    typingAttributes = [
      .font: font ?? NSFont.monospacedSystemFont(ofSize: 13, weight: .regular),
      .foregroundColor: textColor ?? NSColor.labelColor, .paragraphStyle: lineStyle,
    ]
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

  func terminalFont() -> NSFont {
    terminalFamily.flatMap { NSFontManager.shared.font(withFamily: $0, traits: [], weight: 5, size: terminalSize) }
      ?? .monospacedSystemFont(ofSize: terminalSize, weight: .regular)
  }
}

extension Style {
  var glassSurface: NSColor {
    NSWorkspace.shared.accessibilityDisplayShouldReduceTransparency
      ? panel : panel.withAlphaComponent(glassOpacity)
  }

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
