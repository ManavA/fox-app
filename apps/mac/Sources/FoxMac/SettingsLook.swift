import AppKit

enum AppLook: String, Codable, CaseIterable {
  case standard, monospace, terminal

  var title: String { rawValue.capitalized }
}

enum ChatWidth: String, Codable, CaseIterable {
  case comfortable, wide, full

  var title: String { self == .comfortable ? "Normal" : rawValue.capitalized }

  var column: CGFloat {
    switch self {
    case .comfortable: 736
    case .wide: 1400
    case .full: .greatestFiniteMagnitude
    }
  }
}

extension Preferences {
  var effectiveChatWidth: ChatWidth { chatWidth ?? (wide == false ? .comfortable : .wide) }
}

enum AccentColor: String, Codable, CaseIterable {
  case blue, violet, pink, red, orange, green, gray

  var title: String { rawValue.capitalized }

  var rgb: Int {
    switch self {
    case .blue: 0x2563eb
    case .violet: 0x7c3aed
    case .pink: 0xdb2777
    case .red: 0xdc2626
    case .orange: 0xc2570c
    case .green: 0x15803d
    case .gray: 0x64748b
    }
  }
}

final class SettingsThemeSlot: Surface {
  private let buttons: [ActionButton]
  let idealWidth: CGFloat

  init(style: Style, labels: [String], selected: Int, choose: @escaping (Int) -> Void) {
    buttons = labels.enumerated().map { index, title in
      let button = style.button(title, nil) { choose(index) }
      let active = index == selected
      button.isBordered = false
      button.setAccessibilityRole(.radioButton)
      button.setAccessibilityLabel(title)
      button.setAccessibilityValue(active ? 1 : 0)
      button.font = style.font(-3, .medium)
      button.contentTintColor = active ? style.text : style.muted
      button.paint(active ? style.text.withAlphaComponent(style.dark ? 0.16 : 0.12) : .clear, style.corner(11),
        active ? style.settingsContrastEdge : nil)
      return button
    }
    let widest = labels.map { ($0 as NSString).size(withAttributes: [.font: style.font(-3, .medium)]).width }.max() ?? 0
    idealWidth = max(126, (ceil(widest) + 20) * CGFloat(labels.count) + 4)
    super.init(frame: .zero)
    setAccessibilityRole(.radioGroup)
    setAccessibilityLabel("Use for")
    paint(style.settingsControlFill, style.corner(13), style.settingsContrastEdge)
    subviews = buttons
  }

  override func layout() {
    super.layout()
    let width = (bounds.width - 4) / CGFloat(buttons.count)
    for (index, button) in buttons.enumerated() {
      put(button, 2 + CGFloat(index) * width, 2, width, bounds.height - 4)
    }
  }

  required init?(coder: NSCoder) { fatalError() }
}

final class SettingsLookCards: Surface {
  private let grid: AppearanceCardGrid
  private let height: CGFloat

  init(style: Style, selection: AppLook, choose: @escaping (AppLook) -> Void) {
    height = AppearanceCard.height(preview: AppearanceModeCards.picture, style: style)
    grid = AppearanceCardGrid(AppLook.allCases.map { look in
      let card = AppearanceCard(label: look.title, selected: look == selection, style: style,
        previewHeight: AppearanceModeCards.picture, preview: { Self.draw($0, look: look, style: style) }) { choose(look) }
      card.setAccessibilitySelected(look == selection)
      return card
    }, height: height)
    super.init(frame: .zero)
    addSubview(grid)
    setAccessibilityLabel(NativeStrings.text("Style"))
  }

  required init?(coder: NSCoder) { fatalError() }
  override var intrinsicContentSize: NSSize { NSSize(width: NSView.noIntrinsicMetric, height: height) }

  override func layout() {
    super.layout()
    put(grid, 0, 0, bounds.width, height)
  }

  private static func draw(_ rect: NSRect, look: AppLook, style: Style) {
    SettingsBackdrop.draw(rect, radius: 10, style: style)
    let frame = AppearanceWindowPicture.frame(in: rect)
    let terminal = look == .terminal
    let ink = terminal ? NSColor(rgb: Int(style.terminalTheme.foreground)) : style.text
    let fill = terminal ? NSColor(rgb: Int(style.terminalTheme.background)) : style.canvas
    func words() {
      let font: NSFont = look == .standard ? .systemFont(ofSize: 20, weight: .semibold)
        : .monospacedSystemFont(ofSize: terminal ? 13 : 19, weight: terminal ? .regular : .semibold)
      let text = NSMutableAttributedString(string: terminal ? "> Aa" : "Aa", attributes: [.font: font, .foregroundColor: ink])
      if terminal { text.addAttribute(.foregroundColor, value: style.accent, range: NSRange(location: 0, length: 1)) }
      let size = text.size()
      let extra: CGFloat = terminal ? 9 : 0
      let x = frame.midX - (size.width + extra) / 2, y = frame.midY - size.height / 2 + (terminal ? 0 : 1)
      text.draw(at: NSPoint(x: x, y: y))
      if terminal {
        ink.setFill()
        NSRect(x: x + size.width + 3, y: y + 2, width: 6, height: size.height - 4).fill()
      }
    }
    if terminal {
      fill.setFill()
      frame.fill()
      ink.withAlphaComponent(0.5).setStroke()
      NSBezierPath(rect: frame.insetBy(dx: 0.5, dy: 0.5)).stroke()
      words()
    } else {
      AppearanceWindowPicture.shell(frame, fill: fill, style: style, words)
    }
  }
}
