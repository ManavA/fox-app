import AppKit

final class SettingsSwitch: NSButton {
  static let size = NSSize(width: 34, height: 20)
  static let outset: CGFloat = 1
  var change: (() -> Void)?
  var reportsAvailability = false
  private var track = NSColor.controlAccentColor
  private var thumb = NSColor.white
  private var offTrack = NSColor.gray
  private var offThumb = NSColor.white
  private var disabledTrack = NSColor.gray

  init() {
    super.init(frame: .zero)
    setButtonType(.toggle)
    isBordered = false
    title = ""
    target = self
    action = #selector(invoke)
    setAccessibilityRole(.checkBox)
    setAccessibilitySubrole(.switch)
  }

  convenience init(
    _ label: String, on: Bool, enabled: Bool = true,
    change: @escaping (Bool) -> Void
  ) {
    self.init()
    setAccessibilityLabel(label)
    state = on ? .on : .off
    isEnabled = enabled
    self.change = { [weak self] in
      guard let self else { return }
      change(state == .on)
    }
  }

  required init?(coder: NSCoder) { fatalError() }

  private var square = false

  func useTheme(_ style: Style) {
    square = style.terminal
    let accent = style.settingsControlAccent
    track = reportsAvailability ? style.panel.mixed(toward: accent, amount: 0.66) : accent
    let white = NSColor(rgb: 0xffffff)
    thumb = white.contrast(with: track) >= 1.8 ? white : style.canvas
    offTrack = style.canvas.mixed(toward: style.text, amount: style.dark ? 0.24 : 0.3)
    offThumb = style.dark ? NSColor.white.withAlphaComponent(0.82) : .white
    disabledTrack = offTrack.withAlphaComponent(0.5)
    needsDisplay = true
  }

  override var intrinsicContentSize: NSSize {
    NSSize(width: Self.size.width + Self.outset * 2, height: Self.size.height + Self.outset * 2)
  }
  override var canBecomeKeyView: Bool { isEnabled && !isHiddenOrHasHiddenAncestor }
  override var focusRingMaskBounds: NSRect { trackRect }

  override func drawFocusRingMask() { trackPath.fill() }

  private var trackRect: NSRect {
    NSRect(x: bounds.midX - Self.size.width / 2, y: bounds.midY - Self.size.height / 2,
      width: Self.size.width, height: Self.size.height)
  }

  private var trackPath: NSBezierPath {
    NSBezierPath(roundedRect: trackRect, xRadius: square ? 0 : Self.size.height / 2, yRadius: square ? 0 : Self.size.height / 2)
  }

  override func draw(_ dirtyRect: NSRect) {
    let on = state == .on
    (on ? track.withAlphaComponent(isEnabled || reportsAvailability ? 1 : 0.45)
      : isEnabled || reportsAvailability ? offTrack : disabledTrack).setFill()
    trackPath.fill()
    let diameter = Self.size.height - 4
    (on ? thumb : offThumb).setFill()
    let knob = NSRect(x: on ? trackRect.maxX - diameter - 2 : trackRect.minX + 2,
      y: trackRect.midY - diameter / 2, width: diameter, height: diameter)
    (square ? NSBezierPath(rect: knob) : NSBezierPath(ovalIn: knob)).fill()
  }

  @objc private func invoke() { change?() }
}
