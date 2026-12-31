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
