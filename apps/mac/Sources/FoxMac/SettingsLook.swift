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
    case .comfortable: 780
    case .wide: 1100
    case .full: .greatestFiniteMagnitude
    }
  }
}

final class SettingsThemeSlot: NSSegmentedControl {
  private let choose: (Int) -> Void

  init(labels: [String], selected: Int, choose: @escaping (Int) -> Void) {
    self.choose = choose
    super.init(frame: .zero)
    segmentCount = labels.count
    for (index, title) in labels.enumerated() { setLabel(title, forSegment: index) }
    selectedSegment = selected
    trackingMode = .selectOne
    segmentStyle = .rounded
    setAccessibilityLabel("Use for")
    target = self
    action = #selector(changeSlot)
  }

  required init?(coder: NSCoder) { fatalError() }
  @objc private func changeSlot() { choose(selectedSegment) }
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
      button.paint(look == selection ? style.raised : .clear, 6, look == selection ? style.accent : style.line)
      return button
    }
    previews = AppLook.allCases.map { look in
      let terminal = look == .terminal
      let label = NSTextField(labelWithString: terminal ? "> Aa ▉" : "Aa")
      label.font = look == .standard ? .systemFont(ofSize: 12) : .monospacedSystemFont(ofSize: 12, weight: .regular)
      label.textColor = terminal ? NSColor(rgb: Int(style.terminalTheme.foreground)) : style.text
      label.alignment = .center
      if terminal { label.paint(NSColor(rgb: Int(style.terminalTheme.background)), 2, style.line) }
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
