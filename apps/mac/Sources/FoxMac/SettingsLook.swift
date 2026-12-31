import AppKit

enum AppLook: String, Codable, CaseIterable {
  case standard, monospace, terminal

  var title: String { rawValue.capitalized }
}

enum ChatWidth: String, Codable, CaseIterable {
  case comfortable, wide, full

  var title: String { rawValue.capitalized }

  var column: CGFloat {
    switch self {
    case .comfortable: 736
    case .wide: 1400
    case .full: .greatestFiniteMagnitude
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
      button.paint(active ? style.raised : .clear, style.corner(5), active ? style.line : nil)
      return button
    }
    let widest = labels.map { ($0 as NSString).size(withAttributes: [.font: style.font(-3, .medium)]).width }.max() ?? 0
    idealWidth = max(126, (ceil(widest) + 20) * CGFloat(labels.count) + 4)
    super.init(frame: .zero)
    setAccessibilityRole(.radioGroup)
    setAccessibilityLabel("Use for")
    paint(style.panel.mixed(toward: style.text, amount: 0.14), style.corner(7))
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
  private let buttons: [ActionButton]
  private let previews: [NSTextField]
  private let captions: [NSTextField]

  init(style: Style, selection: AppLook, choose: @escaping (AppLook) -> Void) {
    buttons = AppLook.allCases.map { look in
      let button = style.button("", nil) { choose(look) }
      button.isBordered = false
      button.setAccessibilityLabel(look.title)
      button.setAccessibilitySelected(look == selection)
      button.paint(look == selection ? style.raised : .clear, style.corner(6), look == selection ? style.accent : style.line)
      return button
    }
    previews = AppLook.allCases.map { look in
      let terminal = look == .terminal
      let label = NSTextField(labelWithString: terminal ? "> Aa ▉" : "Aa")
      label.font = look == .standard ? .systemFont(ofSize: 12) : .monospacedSystemFont(ofSize: 12, weight: .regular)
      label.textColor = terminal ? NSColor(rgb: Int(style.terminalTheme.foreground)) : style.text
      label.alignment = .center
      if terminal { label.paint(NSColor(rgb: Int(style.terminalTheme.background)), style.corner(2), style.line) }
      return label
    }
    captions = AppLook.allCases.map { look in
      let label = style.label(look.title, -3)
      label.alignment = .center
      return label
    }
    super.init(frame: .zero)
    setAccessibilityLabel("Look")
  }

  required init?(coder: NSCoder) { fatalError() }
  override var intrinsicContentSize: NSSize { NSSize(width: NSView.noIntrinsicMetric, height: 62) }

  override func layout() {
    super.layout()
    let width = floor((bounds.width - 16) / 3)
    for index in buttons.indices {
      let button = buttons[index]
      put(button, CGFloat(index) * (width + 8), 0, width, bounds.height)
      button.put(previews[index], 8, 8, width - 16, 24)
      button.put(captions[index], 4, 36, width - 8, 17)
    }
  }
}
