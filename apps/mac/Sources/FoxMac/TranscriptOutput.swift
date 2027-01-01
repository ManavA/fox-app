import AppKit

@MainActor final class TranscriptOutputState: NSObject, NSTextViewDelegate {
  var raw = false
  var showCommand = false
  var allLines = false
  var showsDetails = false
  fileprivate static let expandLink = URL(string: "fox-output:expand")!
  fileprivate var expand: (() -> Void)?
  fileprivate var openLink: ((ChatLink, Bool) -> Void)?
  fileprivate var actions: (() -> [(String, () -> Void)])?

  func textView(_ view: NSTextView, clickedOnLink link: Any, at charIndex: Int) -> Bool {
    if link as? URL == Self.expandLink, let expand {
      expand()
      return true
    }
    guard let target = ChatLink(attribute: link), let openLink else { return false }
    openLink(target, target.opensAlternate(NSApp.currentEvent))
    return true
  }

  func textView(_ view: NSTextView, menu: NSMenu, for event: NSEvent, at charIndex: Int) -> NSMenu? {
    let actions = actions?() ?? []
    if !actions.isEmpty { menu.insertItem(.separator(), at: 0) }
    for (index, action) in actions.enumerated() {
      let item = ChatMenuItem(title: action.0, action: #selector(ChatMenuItem.invokeChatAction), keyEquivalent: "")
      item.target = item
      item.run = action.1
      menu.insertItem(item, at: index)
    }
    return menu
  }
}

extension MessageRow {
  static let outputInset: CGFloat = 16
  static let shownOutput = 16
  private static let longestOutput: CGFloat = 2400

  func outputCard(
    command: String?, output: String, style s: Style,
    width: CGFloat, state: TranscriptOutputState, resize: @escaping () -> Void,
    status: String? = nil, language: String = "shell", directory: String? = nil
  ) -> Surface {
    let card = Surface()
    let fill = s.terminal ? NSColor.clear : s.softFill
    card.paint(fill, s.corner(Measures.controlRadius))
    let surface = s.terminal ? s.canvas : s.softFill.laid(over: s.canvas)
    let inset = Self.outputInset
    var y: CGFloat = s.terminal ? 0 : 6
    if state.showCommand, let command {
      let label = MaskingLabel(wrappingLabelWithString: "")
      label.attributedStringValue = s.highlight(command, language: language, inlineShell: language == "shell")
      label.isSelectable = true
      let height = ceil(label.cell!.cellSize(
        forBounds: NSRect(x: 0, y: 0, width: max(1, width - 2 * inset - 24), height: 1_000_000)).height)
      card.put(label, inset, y + 4, width - 2 * inset - 24, height)
      y += height + 10
    }
    var lines = output.components(separatedBy: "\n")
    if lines.count > 1, lines.last == "" { lines.removeLast() }
    let clipped = !state.raw && !state.allLines && lines.count > Self.shownOutput
    let gap = "…"
    let shown = clipped ? (lines.prefix(Self.shownOutput / 2) + [gap] + lines.suffix(Self.shownOutput / 2 - 1)).joined(separator: "\n") : output
    let scroll = OverlayScroll.forText()
    let text = scroll.documentView as! NSTextView
    text.isEditable = false
    text.drawsBackground = false
    text.textContainerInset = NSSize(width: inset - 5, height: 4)
    text.delegate = state
    text.linkTextAttributes = [
      .foregroundColor: s.inlineLink.readable(on: [surface]),
      .underlineStyle: NSUnderlineStyle.single.rawValue,
    ]
    state.openLink = { [weak self] in self?.openLink?($0, $1) }
    text.setAccessibilityLabel(NativeStrings.text("Output"))
    let value = state.raw
      ? NSAttributedString(string: shown.monospacedTextPresentation,
        attributes: [.font: s.font(-2, mono: true), .foregroundColor: s.text])
      : s.capturedOutput(shown, on: surface, directory: directory,
        clippedJSON: clipped && Style.isCapturedJSON(output))
    state.expand = clipped ? { [weak state] in
      state?.allLines = true
      resize()
    } : nil
    let storage = NSMutableAttributedString(attributedString: value)
    if clipped {
      let rendered = storage.string as NSString
      var gapStart = 0
      for _ in 0..<(Self.shownOutput / 2) {
        let newline = rendered.range(of: "\n", options: .literal,
          range: NSRange(location: gapStart, length: rendered.length - gapStart))
        guard newline.location != NSNotFound else {
          gapStart = rendered.length
          break
        }
        gapStart = NSMaxRange(newline)
      }
      let range = NSRange(location: gapStart, length: gap.utf16.count)
      if NSMaxRange(range) <= rendered.length, rendered.substring(with: range) == gap {
        let title = NativeStrings.text("Show %@ more lines", String(lines.count - Self.shownOutput + 1))
        storage.replaceCharacters(in: range, with: NSAttributedString(string: title, attributes: [
          .link: TranscriptOutputState.expandLink, .foregroundColor: s.muted.readable(on: [surface]),
          .font: s.font(-2, mono: s.terminal),
        ]))
      }
    }
    text.textStorage?.setAttributedString(decorate(storage, in: text, style: s))
    text.frame.size.width = width
    text.textContainer?.containerSize.width = width - 2 * text.textContainerInset.width
    if let container = text.textContainer { text.layoutManager?.ensureLayout(for: container) }
    let used = text.textContainer.map { text.layoutManager?.usedRect(for: $0).height ?? 0 } ?? 0
    let height = min(clipped || state.allLines ? Self.longestOutput : 380, ceil(used) + 2 * text.textContainerInset.height)
    card.put(scroll, 0, y, width, height)
    scroll.contentView.drawsBackground = false
    scroll.drawsBackground = false
    y += height
    if let status {
      card.put(s.label(status, -2, s.muted), inset, y + 2, width - 2 * inset, 18)
      y += 22
    }
    let copy = s.button(NativeStrings.text("Copy output"), "square.on.square") {
      NSPasteboard.general.clearContents()
      NSPasteboard.general.setString(Style.plainOutput(output), forType: .string)
    }
    copy.imagePosition = .imageOnly
    copy.paint(surface, s.corner(6))
    card.put(copy, width - 28, 4, 24, 24)
    Quiet.attach(card) { [weak copy] in copy.map { [$0] } ?? [] }
    state.actions = {
      var actions = [(NativeStrings.text(state.raw ? "Show formatted" : "Show raw"), {
        state.raw.toggle()
        resize()
      })]
      if let command {
        actions.append((NativeStrings.text("Copy command"), {
          NSPasteboard.general.clearContents()
          NSPasteboard.general.setString(command, forType: .string)
        }))
      }
      return actions
    }
    card.frame.size = NSSize(width: width, height: max(y + (s.terminal ? 2 : 6), 32))
    return card
  }
}

extension Style {
  static func plainOutput(_ source: String) -> String {
    var plain = ""
    readOutput(source) { text, _ in plain += text }
    return plain
  }

  func terminalOutput(_ source: String, on surface: NSColor) -> NSAttributedString {
    let face = font(-2, mono: true)
    let strong = NSFontManager.shared.convert(face, toHaveTrait: .boldFontMask)
    let palette = terminalTheme.ansi ?? []
    let value = NSMutableAttributedString()
    Self.readOutput(source) { text, look in
      let ink = switch look.ink {
      case .palette(let index) where palette.indices.contains(index): NSColor(rgb: Int(palette[index]))
      case .rgb(let rgb): NSColor(rgb: rgb)
      default: look.faint ? muted : self.text
      }
      value.append(NSAttributedString(string: text.monospacedTextPresentation, attributes: [
        .font: look.bold ? strong : face, .foregroundColor: ink.readable(on: [surface]),
      ]))
    }
    return value
  }

  struct OutputLook {
    enum Ink { case plain, palette(Int), rgb(Int) }
    var ink = Ink.plain
    var bold = false
    var faint = false

    mutating func apply(_ codes: [Int]) {
      var i = 0
      while i < codes.count {
        switch codes[i] {
        case 0: self = Self()
        case 1: bold = true
        case 2: faint = true
        case 22: (bold, faint) = (false, false)
        case 30...37: ink = .palette(codes[i] - 30)
        case 90...97: ink = .palette(codes[i] - 82)
        case 39: ink = .plain
        case 38, 48:
          let foreground = codes[i] == 38
          if i + 2 < codes.count, codes[i + 1] == 5 {
            if foreground { ink = Self.indexed(codes[i + 2]) }
            i += 2
          } else if i + 4 < codes.count, codes[i + 1] == 2 {
            if foreground { ink = .rgb((codes[i + 2] & 255) << 16 | (codes[i + 3] & 255) << 8 | codes[i + 4] & 255) }
            i += 4
          }
        default: break
        }
        i += 1
      }
    }

    private static func indexed(_ n: Int) -> Ink {
      if n < 16 { return .palette(max(0, n)) }
      if n > 231 { let v = 8 + (min(n, 255) - 232) * 10; return .rgb(v << 16 | v << 8 | v) }
      func level(_ x: Int) -> Int { x == 0 ? 0 : 55 + 40 * x }
      let c = n - 16
      return .rgb(level(c / 36) << 16 | level(c / 6 % 6) << 8 | level(c % 6))
    }
  }

  /// Calls back for each piece of text with its colours. A line that a program wrote over keeps only its last state.
  private static func readOutput(_ source: String, _ piece: (String, OutputLook) -> Void) {
    let normal = source.replacingOccurrences(of: "\r\n", with: "\n")
    guard normal.contains("\u{1B}") || normal.contains("\r") else { return piece(normal, OutputLook()) }
    var look = OutputLook()
    let lines = normal.split(separator: "\n", omittingEmptySubsequences: false)
    for (index, line) in lines.enumerated() {
      let last = line.split(separator: "\r").last ?? ""
      var rest = last[...]
      while let escape = rest.firstMatch(of: /\x1B(?:\[([0-9;:?<=>]*)[ -\/]*([@-~])|\][^\x07\x1B]*(?:\x07|\x1B\\)?|[@-Z\\^_])/) {
        if escape.range.lowerBound > rest.startIndex { piece(String(rest[..<escape.range.lowerBound]), look) }
        if escape.2 == "m" { look.apply((escape.1 ?? "").split(whereSeparator: { ";:".contains($0) }).map { Int($0) ?? 0 }.ifEmpty([0])) }
        rest = rest[escape.range.upperBound...]
      }
      if !rest.isEmpty { piece(String(rest), look) }
      if index < lines.count - 1 { piece("\n", look) }
    }
  }
}

private extension Array {
  func ifEmpty(_ other: [Element]) -> [Element] { isEmpty ? other : self }
}
