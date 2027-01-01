import AppKit

/// Every measure and ground colour of the settings window. Another look starts here.
enum SettingsMeasures {
  static let sidebar: CGFloat = 250
  static let navigationRow: CGFloat = 32
  static let resultRow: CGFloat = 45
  static let navigationGap: CGFloat = 7
  static let tile: CGFloat = 22
  static let paneInset: CGFloat = 8
  static let paneCorner: CGFloat = 11
  static let windowCorner: CGFloat = 18
  static let header: CGFloat = 52
  static let column: CGFloat = 760
  static let pageSides: CGFloat = 20
  static let pageTop: CGFloat = 12
  static let inset: CGFloat = 14
  static let row: CGFloat = 40
  static let tallRow: CGFloat = 52
  static let control: CGFloat = 26
  static let titleGap: CGFloat = 9
  static let groupGap: CGFloat = 28
  static let picture: CGFloat = 64
  static let themePicture: CGFloat = 70
  static let ground = [0x3f66b4, 0x2a4684, 0x182a57]
}

extension Style {
  /// The side list and the page stand on the same two paints as in the main window.
  var settingsGround: NSColor { sidebar }
  var settingsPane: NSColor { canvas }
  var settingsEdge: NSColor { settingsContrastEdge ?? text.withAlphaComponent(dark ? 0.2 : 0.16) }
  var settingsShade: NSColor { .black.withAlphaComponent(dark ? 0.5 : 0.22) }
  var settingsRowFont: NSFont { font(-2) }
  var settingsControlFill: NSColor { text.withAlphaComponent(dark ? 0.09 : 0.07) }
  var meterTrack: NSColor { text.withAlphaComponent(0.11) }
  var settingsContrastEdge: NSColor? { sidebarSelectionEdge }

  func settingsCard(_ view: NSView) {
    view.paint(softFill, corner(SoftCard.corner), settingsContrastEdge)
  }
}

extension Settings.Page {
  var hue: SoftHue {
    switch self {
    case .general, .keyboard, .archived, .maintenance, .diagnostics: .graphite
    case .appearance, .threads, .labs: .purple
    case .chat, .about, .browser, .projects, .licenses: .blue
    case .voice, .scheduling: .red
    case .agents, .decisionEngine: .indigo
    case .tools, .sourceControl, .secrets: .orange
    case .learning, .access: .green
    case .localModels, .computers, .worktrees: .teal
    case .permissions: .pink
    #if !FOX_STORE
      case .snapshots: .pink
    #endif
    }
  }

  var tileSymbol: String {
    switch self {
    case .general: "gearshape.fill"
    case .appearance: "paintpalette.fill"
    case .chat: "bubble.left.fill"
    case .agents: "sparkles"
    case .keyboard: "command"
    case .voice: "mic.fill"
    case .about: "info"
    case .access: "person.2.fill"
    case .archived: "archivebox.fill"
    case .secrets: "key.fill"
    case .labs: "flask.fill"
    case .threads: "slider.horizontal.3"
    case .tools: "powerplug.fill"
    case .learning: "graduationcap.fill"
    case .projects, .worktrees: "folder.fill"
    case .computers: "laptopcomputer.and.iphone"
    case .localModels: "cpu.fill"
    case .scheduling: "calendar"
    case .maintenance, .diagnostics: "wrench.and.screwdriver.fill"
    default: icon
    }
  }
}

/// A row that opens and closes the rows below it.
@MainActor final class SettingsFold: ActionButton {
  static let height = SettingsMeasures.row
  private let style: Style
  private let words: NSTextField
  private let arrow = NSImageView()
  private(set) var open: Bool

  init(_ title: String, label: String? = nil, open: Bool, style: Style, change: @escaping () -> Void) {
    self.style = style
    self.open = open
    words = style.label(NativeStrings.text(title), -2, style.text)
    super.init(frame: .zero)
    self.title = ""
    isBordered = false
    run = change
    target = self
    action = #selector(ActionButton.invoke)
    arrow.contentTintColor = style.muted
    arrow.setAccessibilityElement(false)
    words.setAccessibilityElement(false)
    subviews = [words, arrow]
    setAccessibilityLabel(label ?? title)
    interaction = { [weak self] hover, press in
      self?.paint(press || hover ? style.text.withAlphaComponent(press ? 0.07 : 0.035) : .clear)
    }
    show(open)
  }

  required init?(coder: NSCoder) { fatalError() }
  override var intrinsicContentSize: NSSize { NSSize(width: NSView.noIntrinsicMetric, height: Self.height) }
  override func hitTest(_ point: NSPoint) -> NSView? { super.hitTest(point) == nil ? nil : self }

  func show(_ open: Bool) {
    self.open = open
    arrow.image = NSImage(systemSymbolName: open ? "chevron.down" : "chevron.right", accessibilityDescription: nil)?
      .withSymbolConfiguration(.init(pointSize: 11, weight: .semibold))
    setAccessibilityValue(open ? "Expanded" : "Collapsed")
    setAccessibilityExpanded(open)
  }

  override func layout() {
    super.layout()
    let height = ceil(words.intrinsicContentSize.height)
    put(words, 14, floor((bounds.height - height) / 2), max(0, bounds.width - 60), height)
    put(arrow, bounds.width - 30, floor((bounds.height - 14) / 2), 14, 14)
  }
}

/// Back and forward in one capsule.
@MainActor final class SettingsHistory: Surface {
  static let size = NSSize(width: 68, height: 30)
  let back = ActionButton()
  let forward = ActionButton()
  private let rule = Surface()

  init(_ go: @escaping (Int) -> Void) {
    super.init(frame: NSRect(origin: .zero, size: Self.size))
    for (button, symbol, step) in [(back, "chevron.left", -1), (forward, "chevron.right", 1)] {
      button.title = ""
      button.isBordered = false
      button.image = NSImage(systemSymbolName: symbol, accessibilityDescription: nil)?
        .withSymbolConfiguration(.init(pointSize: 13, weight: .medium))
      button.imagePosition = .imageOnly
      button.keyEquivalent = step < 0 ? "[" : "]"
      button.keyEquivalentModifierMask = .command
      button.target = button
      button.action = #selector(ActionButton.invoke)
      button.run = { go(step) }
      addSubview(button)
    }
    addSubview(rule)
  }

  required init?(coder: NSCoder) { fatalError() }

  func show(_ style: Style, canGoBack: Bool, canGoForward: Bool) {
    paint(style.settingsControlFill, style.corner(Self.size.height / 2), style.settingsContrastEdge)
    layer?.masksToBounds = true
    rule.paint(style.text.withAlphaComponent(0.16))
    for (button, name, enabled) in [(back, "Back", canGoBack), (forward, "Forward", canGoForward)] {
      button.isEnabled = enabled
      button.contentTintColor = enabled ? style.text : style.muted
      button.alphaValue = enabled ? 1 : 0.5
      button.toolTip = NativeStrings.text(name)
      button.setAccessibilityLabel(NativeStrings.text(name))
      button.interaction = { [weak button] hover, press in
        guard let button else { return }
        button.paint(button.isEnabled && (hover || press) ? style.text.withAlphaComponent(press ? 0.14 : 0.07) : .clear)
      }
      button.refreshInteraction()
    }
  }

  override func layout() {
    super.layout()
    let half = bounds.width / 2
    put(back, 0, 0, half, bounds.height)
    put(forward, half, 0, half, bounds.height)
    put(rule, half - 0.5, 7, 1, bounds.height - 14)
  }
}

/// The coloured ground behind the small pictures.
@MainActor enum SettingsBackdrop {
  static func draw(_ rect: NSRect, radius: CGFloat, style: Style) {
    let shape = NSBezierPath(roundedRect: rect, xRadius: style.corner(radius), yRadius: style.corner(radius))
    NSGraphicsContext.saveGraphicsState()
    defer { NSGraphicsContext.restoreGraphicsState() }
    shape.addClip()
    if style.terminal {
      style.accent.withAlphaComponent(0.16).setFill()
      rect.fill()
      return
    }
    NSGradient(colors: SettingsMeasures.ground.map { NSColor(rgb: $0) })?.draw(in: rect, angle: 60)
    for (start, width, strength) in [(0.08, 0.2, 0.05), (0.46, 0.13, 0.07), (0.74, 0.24, 0.05)] as [(CGFloat, CGFloat, CGFloat)] {
      let band = NSBezierPath()
      let lean = rect.height * 0.7
      let x = rect.minX + rect.width * start
      band.move(to: NSPoint(x: x + lean, y: rect.minY))
      band.line(to: NSPoint(x: x + lean + rect.width * width, y: rect.minY))
      band.line(to: NSPoint(x: x + rect.width * width - lean * 0.2, y: rect.maxY))
      band.line(to: NSPoint(x: x - lean * 0.2, y: rect.maxY))
      band.close()
      NSColor.white.withAlphaComponent(strength).setFill()
      band.fill()
    }
  }
}

@MainActor final class SettingsFoxTile: Surface {
  private let style: Style
  private let fox: SoftPicture

  init(_ style: Style) {
    self.style = style
    fox = SoftPicture.fox(24, style: style)
    super.init(frame: .zero)
    addSubview(fox)
    setAccessibilityElement(false)
  }

  required init?(coder: NSCoder) { fatalError() }
  override func draw(_ dirtyRect: NSRect) { SettingsBackdrop.draw(bounds, radius: bounds.width * 0.24, style: style) }

  override func layout() {
    super.layout()
    put(fox, (bounds.width - 24) / 2, (bounds.height - 24) / 2, 24, 24)
  }
}

extension Surface {
  /// Shows where a search landed, then fades.
  func lightOnce(_ style: Style) {
    paint(style.softAccent)
    Task { [weak self] in
      try? await Task.sleep(for: .milliseconds(900))
      guard let self, let layer else { return }
      if Motion.enabled {
        let fade = CABasicAnimation(keyPath: "backgroundColor")
        fade.fromValue = layer.backgroundColor
        fade.duration = 0.7
        layer.add(fade, forKey: "light")
      }
      layer.backgroundColor = NSColor.clear.cgColor
    }
  }
}

extension Style {
  func resetButton(_ setting: String, _ action: @escaping () -> Void) -> ActionButton {
    let words = NativeStrings.text("Reset to default")
    let button = button("", "arrow.counterclockwise", action)
    button.setAccessibilityLabel(NativeStrings.text(setting) + ": " + words)
    button.toolTip = words
    return button
  }
}

enum ComputerKind {
  case laptop, desktop, server, pc, phone, tablet, browser, app

  init(system: String?, name: String = "", browser: String? = nil) {
    let system = (system ?? "").lowercased(), name = name.lowercased()
    self = if ["ios", "ipados", "android"].contains(system) || name.contains("phone") { .phone }
      else if browser != nil { .browser }
      else if name.contains("book") || name.contains("laptop") { .laptop }
      else if system == "linux" { .server }
      else if system.hasPrefix("win") { .pc }
      else { .desktop }
  }

  private var symbol: String {
    switch self {
    case .laptop: "laptopcomputer"
    case .desktop: "desktopcomputer"
    case .server: "server.rack"
    case .pc: "pc"
    case .phone: "iphone"
    case .tablet: "ipad"
    case .browser: "globe"
    case .app: "app.connected.to.app.below.fill"
    }
  }

  @MainActor func image(_ style: Style, connected: Bool = false) -> NSImage? {
    guard let symbol = NSImage(systemSymbolName: symbol, accessibilityDescription: nil)?
      .withSymbolConfiguration(.init(pointSize: 14, weight: .regular).applying(.init(paletteColors: [style.text]))) else { return nil }
    let fill = style.settingsControlFill, corner = style.corner(8), dot = style.green
    return NSImage(size: NSSize(width: 28, height: 28), flipped: false) { frame in
      fill.setFill()
      NSBezierPath(roundedRect: frame, xRadius: corner, yRadius: corner).fill()
      let size = symbol.size
      symbol.draw(in: NSRect(x: (28 - size.width) / 2, y: (28 - size.height) / 2, width: size.width, height: size.height))
      if connected {
        NSGraphicsContext.current?.compositingOperation = .clear
        NSBezierPath(ovalIn: NSRect(x: 18, y: 0, width: 10, height: 10)).fill()
        NSGraphicsContext.current?.compositingOperation = .sourceOver
        dot.setFill()
        NSBezierPath(ovalIn: NSRect(x: 19.5, y: 1.5, width: 7, height: 7)).fill()
      }
      return true
    }
  }
}
