import AppKit
import SwiftUI

extension Style {
  var softFill: NSColor { text.withAlphaComponent(dark ? 0.035 : 0.05) }
  var softLine: NSColor { text.withAlphaComponent(0.09) }
  var softAccent: NSColor { accent.withAlphaComponent(0.15) }
  var softAccentInk: NSColor {
    let surfaces = [canvas, panel].map { softAccent.laid(over: softFill.laid(over: $0)) }
    return accent.readable(on: surfaces)
  }

  func soft(_ points: CGFloat, _ weight: NSFont.Weight = .regular) -> NSFont { font(points - size, weight) }

  func softLabel(
    _ text: String, _ points: CGFloat, _ weight: NSFont.Weight = .regular, muted: Bool = false,
    wraps: Bool = false
  ) -> NSTextField {
    let field = wraps ? MaskingLabel(wrappingLabelWithString: text) : MaskingLabel(labelWithString: text)
    field.font = soft(points, weight)
    field.textColor = muted ? self.muted : self.text
    field.isSelectable = false
    if !wraps { field.lineBreakMode = .byTruncatingTail }
    return field
  }
}

/// A card without an outline. `add` stacks rows with lines between them; or lay out subviews with `put`.
@MainActor final class SoftCard: Surface {
  static let corner: CGFloat = 12
  private let style: Style
  private let inset: CGFloat
  private lazy var stack: NSStackView = {
    let stack = NSStackView()
    stack.orientation = .vertical
    stack.alignment = .leading
    stack.spacing = 0
    stack.translatesAutoresizingMaskIntoConstraints = false
    addSubview(stack)
    NSLayoutConstraint.activate([
      stack.topAnchor.constraint(equalTo: topAnchor),
      stack.bottomAnchor.constraint(equalTo: bottomAnchor),
      stack.leadingAnchor.constraint(equalTo: leadingAnchor),
      stack.trailingAnchor.constraint(equalTo: trailingAnchor),
    ])
    return stack
  }()

  init(_ style: Style, inset: CGFloat = 14) {
    self.style = style
    self.inset = inset
    super.init(frame: .zero)
    paint(style.softFill, style.corner(Self.corner))
  }

  required init?(coder: NSCoder) { fatalError() }

  func add(_ row: NSView, height: CGFloat? = nil, line: Bool = true) {
    if line, !stack.arrangedSubviews.isEmpty {
      let rule = Surface()
      rule.paint(style.softLine)
      fill(rule)
      rule.heightAnchor.constraint(equalToConstant: 1).isActive = true
    }
    fill(row)
    if let height { row.heightAnchor.constraint(equalToConstant: height).isActive = true }
  }

  private func fill(_ view: NSView) {
    stack.addArrangedSubview(view)
    view.leadingAnchor.constraint(equalTo: stack.leadingAnchor, constant: inset).isActive = true
    view.widthAnchor.constraint(equalTo: stack.widthAnchor, constant: -inset * 2).isActive = true
  }
}

/// A capsule: filled, tinted, or only words.
@MainActor final class SoftButton: ActionButton {
  enum Kind { case primary, second, plain }

  private var style: Style
  let kind: Kind
  private let arrow: NSImage?
  private let side: CGFloat
  private var feel = (hover: false, press: false)
  static let height: CGFloat = 30
  static let large: CGFloat = 36

  /// `height` is 30, or 36 for the one button of a first page, or 24 inside a row.
  init(
    _ title: String, _ kind: Kind = .second, style: Style, arrow: Bool = false,
    height: CGFloat = SoftButton.height, action: @escaping () -> Void
  ) {
    self.style = style
    self.kind = kind
    side = height
    let points: CGFloat = height >= Self.large ? 16 : height < Self.height ? 12 : kind == .plain ? 13 : 14
    self.arrow = arrow ? NSImage(systemSymbolName: "arrow.right", accessibilityDescription: nil)?
      .withSymbolConfiguration(.init(pointSize: points - 1, weight: .semibold)) : nil
    super.init(frame: .zero)
    self.title = title
    isBordered = false
    restyle(style)
    run = action
    target = self
    self.action = #selector(ActionButton.invoke)
    setAccessibilityLabel(title)
    if kind == .primary { keyEquivalent = "\r" }
    interaction = { [weak self] hover, press in
      self?.feel = (hover, press)
      self?.needsDisplay = true
    }
    setContentHuggingPriority(.required, for: .horizontal)
    setContentCompressionResistancePriority(.required, for: .horizontal)
  }

  required init?(coder: NSCoder) { fatalError() }

  func restyle(_ style: Style) {
    self.style = style
    let points: CGFloat = side >= Self.large ? 16 : side < Self.height ? 12 : kind == .plain ? 13 : 14
    squareCorners = style.terminal
    font = style.soft(points, kind == .plain ? .medium : .semibold)
    contentTintColor = kind == .primary ? style.onAccent : kind == .second ? style.softAccentInk : style.accent
    invalidateIntrinsicContentSize()
    needsDisplay = true
  }

  override var title: String {
    didSet { invalidateIntrinsicContentSize(); needsDisplay = true }
  }
  override var canBecomeKeyView: Bool { isEnabled && !isHiddenOrHasHiddenAncestor }
  override var isEnabled: Bool { didSet { needsDisplay = true } }

  private var words: NSAttributedString {
    let paragraph = NSMutableParagraphStyle()
    paragraph.lineBreakMode = .byTruncatingTail
    return NSAttributedString(string: title, attributes: [
      .font: font ?? .systemFont(ofSize: 14), .foregroundColor: contentTintColor ?? .labelColor,
      .paragraphStyle: paragraph,
    ])
  }

  override var intrinsicContentSize: NSSize {
    let extra = arrow.map { $0.size.width + 8 } ?? 0
    let edge: CGFloat = kind == .plain ? 6 : side < Self.height ? 12 : 15
    return NSSize(width: ceil(words.size().width + extra) + edge * 2, height: side)
  }

  private var shape: NSBezierPath {
    let radius = style.corner(kind == .plain ? 6 : bounds.height / 2)
    return NSBezierPath(roundedRect: bounds, xRadius: radius, yRadius: radius)
  }

  override var focusRingMaskBounds: NSRect { bounds }
  override func drawFocusRingMask() { shape.fill() }

  override func draw(_ dirtyRect: NSRect) {
    NSGraphicsContext.saveGraphicsState()
    defer { NSGraphicsContext.restoreGraphicsState() }
    if !isEnabled { NSGraphicsContext.current?.cgContext.setAlpha(0.4) }
    let strength: CGFloat = feel.press ? 0.2 : feel.hover ? 0.1 : 0
    switch kind {
    case .primary: style.accent.mixed(toward: style.canvas, amount: strength).setFill()
    case .second: style.accent.withAlphaComponent(0.15 + strength / 2).setFill()
    case .plain: style.accent.withAlphaComponent(strength).setFill()
    }
    shape.fill()
    let text = words
    let size = text.size()
    let extra = arrow.map { $0.size.width + 8 } ?? 0
    let width = min(ceil(size.width), max(0, bounds.width - extra - 8))
    let x = floor((bounds.width - width - extra) / 2)
    text.draw(with: NSRect(x: x, y: floor((bounds.height - size.height) / 2), width: width, height: size.height),
      options: [.usesLineFragmentOrigin, .truncatesLastVisibleLine])
    if let arrow, let ink = contentTintColor {
      arrow.softInk(ink).draw(in: NSRect(x: x + width + 8, y: (bounds.height - arrow.size.height) / 2,
        width: arrow.size.width, height: arrow.size.height),
        from: .zero, operation: .sourceOver, fraction: 1, respectFlipped: true, hints: nil)
    }
  }
}

/// The round button that goes one page back.
@MainActor final class SoftBackButton: ActionButton {
  static let side: CGFloat = 30
  private let style: Style
  private var strength: CGFloat = 0.16

  init(_ style: Style, label: String = "Back", action: @escaping () -> Void) {
    self.style = style
    super.init(frame: .zero)
    title = ""
    isBordered = false
    run = action
    target = self
    self.action = #selector(ActionButton.invoke)
    toolTip = label
    setAccessibilityLabel(label)
    interaction = { [weak self] hover, press in
      self?.strength = press ? 0.32 : hover ? 0.24 : 0.16
      self?.needsDisplay = true
    }
    widthAnchor.constraint(equalToConstant: Self.side).isActive = true
    heightAnchor.constraint(equalToConstant: Self.side).isActive = true
  }

  required init?(coder: NSCoder) { fatalError() }
  override var canBecomeKeyView: Bool { isEnabled && !isHiddenOrHasHiddenAncestor }
  override var intrinsicContentSize: NSSize { NSSize(width: Self.side, height: Self.side) }
  private var shape: NSBezierPath {
    let radius = style.corner(bounds.height / 2)
    return NSBezierPath(roundedRect: bounds, xRadius: radius, yRadius: radius)
  }
  override var focusRingMaskBounds: NSRect { bounds }
  override func drawFocusRingMask() { shape.fill() }

  override func draw(_ dirtyRect: NSRect) {
    style.accent.withAlphaComponent(strength).setFill()
    shape.fill()
    guard let arrow = NSImage(systemSymbolName: "arrow.left", accessibilityDescription: nil)?
      .withSymbolConfiguration(.init(pointSize: 14, weight: .semibold)) else { return }
    arrow.softInk(style.softAccentInk).draw(in: NSRect(x: (bounds.width - arrow.size.width) / 2,
      y: (bounds.height - arrow.size.height) / 2, width: arrow.size.width, height: arrow.size.height),
      from: .zero, operation: .sourceOver, fraction: isEnabled ? 1 : 0.4, respectFlipped: true, hints: nil)
  }
}

enum SoftHue: CaseIterable {
  case blue, indigo, purple, pink, red, orange, green, teal, graphite

  var colors: (NSColor, NSColor) {
    let pair: (Int, Int) = switch self {
    case .blue: (0x6fb1ff, 0x2f6bea)
    case .indigo: (0x8f8bff, 0x4b41d6)
    case .purple: (0xc58bff, 0x7c3fe0)
    case .pink: (0xff8fb8, 0xd93a86)
    case .red: (0xff8a7c, 0xd93b3b)
    case .orange: (0xffb45c, 0xec6a1c)
    case .green: (0x66d98c, 0x1f9d57)
    case .teal: (0x5fd8d0, 0x15899c)
    case .graphite: (0x767b86, 0x3b3e47)
    }
    return (NSColor(rgb: pair.0), NSColor(rgb: pair.1))
  }
}

/// A coloured square with one white symbol: 22 or 30 in rows, 52 in cards, 72 on pages.
@MainActor final class SoftTile: Surface {
  private let style: Style
  private let symbol: String
  private let hue: SoftHue
  private let side: CGFloat

  init(_ symbol: String, _ hue: SoftHue, side: CGFloat = 72, style: Style) {
    self.style = style
    self.symbol = symbol
    self.hue = hue
    self.side = side
    super.init(frame: NSRect(x: 0, y: 0, width: side, height: side))
    setAccessibilityElement(false)
    widthAnchor.constraint(equalToConstant: side).isActive = true
    heightAnchor.constraint(equalToConstant: side).isActive = true
  }

  required init?(coder: NSCoder) { fatalError() }
  override var intrinsicContentSize: NSSize { NSSize(width: side, height: side) }

  override func draw(_ dirtyRect: NSRect) {
    let radius = style.corner(side * 16 / 72)
    let shape = NSBezierPath(roundedRect: bounds, xRadius: radius, yRadius: radius)
    var ink = NSColor.white
    if style.terminal {
      style.accent.setFill()
      shape.fill()
      ink = style.onAccent
    } else {
      let (top, bottom) = hue.colors
      NSGradient(starting: top, ending: bottom)?.draw(in: shape, angle: 90)
      let edge = NSBezierPath(roundedRect: bounds.insetBy(dx: 0.5, dy: 0.5), xRadius: radius - 0.5, yRadius: radius - 0.5)
      NSColor.white.withAlphaComponent(0.18).setStroke()
      edge.stroke()
    }
    guard let image = NSImage(systemSymbolName: symbol, accessibilityDescription: nil)?
      .withSymbolConfiguration(.init(pointSize: side * 0.5, weight: .medium)) else { return }
    let scale = min(1, side * 0.62 / max(image.size.width, image.size.height))
    let size = NSSize(width: image.size.width * scale, height: image.size.height * scale)
    image.softInk(ink).draw(in: NSRect(x: (side - size.width) / 2, y: (side - size.height) / 2,
      width: size.width, height: size.height),
      from: .zero, operation: .sourceOver, fraction: 1, respectFlipped: true, hints: nil)
  }
}

/// A small outlined word such as "Recommended".
@MainActor final class SoftStatus: Surface {
  private let label: NSTextField

  init(_ text: String, style: Style, ink: NSColor? = nil) {
    label = style.softLabel(text, 10, .semibold)
    super.init(frame: .zero)
    let ink = ink ?? style.muted
    label.textColor = ink
    label.alignment = .center
    addSubview(label)
    paint(.clear, style.corner(intrinsicContentSize.height / 2), ink)
    setContentHuggingPriority(.required, for: .horizontal)
    setContentCompressionResistancePriority(.required, for: .horizontal)
  }

  required init?(coder: NSCoder) { fatalError() }

  override var intrinsicContentSize: NSSize {
    let size = label.intrinsicContentSize
    return NSSize(width: ceil(size.width) + 14, height: ceil(size.height) + 4)
  }

  override func layout() {
    super.layout()
    let height = label.intrinsicContentSize.height
    put(label, 5, (bounds.height - height) / 2, bounds.width - 10, height)
  }
}

/// The picture at the top of a page: the fox, or one or two tiles that overlap.
@MainActor final class SoftPicture: Surface {
  private let size: NSSize

  static func fox(_ side: CGFloat, style: Style) -> SoftPicture {
    let view = NSImageView(image: foxImage(side, style: style))
    view.imageScaling = .scaleProportionallyUpOrDown
    return SoftPicture(NSSize(width: side, height: side), [(view, .init(x: 0, y: 0, width: side, height: side))])
  }

  static func tile(_ symbol: String, _ hue: SoftHue, style: Style) -> SoftPicture {
    SoftPicture(NSSize(width: 72, height: 72),
      [(SoftTile(symbol, hue, style: style), .init(x: 0, y: 0, width: 72, height: 72))])
  }

  /// The fox in the tile of the app, with a green check.
  static func app(_ side: CGFloat, style: Style) -> SoftPicture {
    let view = SoftAppTile(foxImage(side * 0.78, style: style), side: side, style: style)
    return SoftPicture(NSSize(width: side + 12, height: side + 8), [(view, .init(x: 0, y: 0, width: side + 12, height: side + 8))])
  }

  /// The first tile lies in front.
  static func tiles(
    _ front: (String, SoftHue), _ back: (String, SoftHue), style: Style
  ) -> SoftPicture {
    let behind = SoftTile(back.0, back.1, side: 66, style: style)
    let gap = Surface()
    gap.paint(style.canvas, style.corner(18))
    let first = SoftTile(front.0, front.1, style: style)
    return SoftPicture(NSSize(width: 120, height: 76), [
      (behind, .init(x: 54, y: 5, width: 66, height: 66)),
      (gap, .init(x: -2, y: 0, width: 76, height: 76)),
      (first, .init(x: 0, y: 2, width: 72, height: 72)),
    ])
  }

  private init(_ size: NSSize, _ views: [(NSView, NSRect)]) {
    self.size = size
    super.init(frame: NSRect(origin: .zero, size: size))
    for (view, frame) in views {
      view.setAccessibilityElement(false)
      put(view, frame.minX, frame.minY, frame.width, frame.height)
    }
    setAccessibilityElement(false)
    widthAnchor.constraint(equalToConstant: size.width).isActive = true
    heightAnchor.constraint(equalToConstant: size.height).isActive = true
  }

  required init?(coder: NSCoder) { fatalError() }
  override var intrinsicContentSize: NSSize { size }

  private static func foxImage(_ side: CGFloat, style: Style) -> NSImage {
    let source = ProviderLogo.image("fox-app", name: "Fox", ink: style.text, dark: style.dark)
    guard style.terminal else { return source.copy() as? NSImage ?? source }
    let ink = style.accent
    return NSImage(size: NSSize(width: side, height: side), flipped: false) { rect in
      source.draw(in: rect)
      guard let context = NSGraphicsContext.current?.cgContext else { return false }
      context.setBlendMode(.color)
      context.setFillColor(ink.cgColor)
      context.fill(rect)
      context.setBlendMode(.normal)
      source.draw(in: rect, from: .zero, operation: .destinationIn, fraction: 1)
      return true
    }
  }
}

@MainActor private final class SoftAppTile: Surface {
  private let fox: NSImage
  private let side: CGFloat
  private let style: Style

  init(_ fox: NSImage, side: CGFloat, style: Style) {
    self.fox = fox
    self.side = side
    self.style = style
    super.init(frame: .zero)
  }

  required init?(coder: NSCoder) { fatalError() }

  override func draw(_ dirtyRect: NSRect) {
    let tile = NSRect(x: 6, y: 0, width: side, height: side)
    func rounded(_ rect: NSRect, _ radius: CGFloat) -> NSBezierPath {
      NSBezierPath(roundedRect: rect, xRadius: style.corner(radius), yRadius: style.corner(radius))
    }
    let shape = rounded(tile, side * 0.225)
    NSGradient(starting: NSColor(rgb: 0x2a2b38), ending: NSColor(rgb: 0x11121b))?.draw(in: shape, angle: 90)
    NSColor.white.withAlphaComponent(0.16).setStroke()
    rounded(tile.insetBy(dx: 0.5, dy: 0.5), side * 0.225 - 0.5).stroke()
    let part = side * 0.78
    fox.draw(in: NSRect(x: tile.midX - part / 2, y: tile.midY - part / 2, width: part, height: part),
      from: .zero, operation: .sourceOver, fraction: 1, respectFlipped: true, hints: nil)
    let badge = NSRect(x: tile.maxX - 26, y: tile.maxY - 26, width: 32, height: 32)
    style.canvas.setFill()
    rounded(badge.insetBy(dx: -3, dy: -3), 19).fill()
    (style.terminal ? style.accent : NSColor(rgb: 0x2fae62)).setFill()
    rounded(badge, 16).fill()
    guard let check = NSImage(systemSymbolName: "checkmark", accessibilityDescription: nil)?
      .withSymbolConfiguration(.init(pointSize: 15, weight: .bold)) else { return }
    check.softInk(style.terminal ? style.onAccent : .white).draw(in: NSRect(x: badge.midX - check.size.width / 2,
      y: badge.midY - check.size.height / 2, width: check.size.width, height: check.size.height),
      from: .zero, operation: .sourceOver, fraction: 1, respectFlipped: true, hints: nil)
  }
}

extension NSImage {
  func softInk(_ ink: NSColor) -> NSImage {
    let image = NSImage(size: size, flipped: false) { [self] rect in
      draw(in: rect)
      ink.setFill()
      rect.fill(using: .sourceAtop)
      return true
    }
    return image
  }
}

/// The same capsule for SwiftUI pages. `compact` is the size inside a row.
struct SoftButtonStyle: ButtonStyle {
  let style: Style?
  var primary = false
  var compact = true
  @Environment(\.isEnabled) private var enabled

  func makeBody(configuration: Configuration) -> some View {
    let accent = Color(nsColor: style?.accent ?? .controlAccentColor)
    let ink = Color(nsColor: primary ? style?.onAccent ?? .white : style?.softAccentInk ?? .controlAccentColor)
    let shape = RoundedRectangle(cornerRadius: style?.corner(15) ?? 15)
    configuration.label
      .font(Font(style?.soft(compact ? 12 : 14, .semibold) ?? .systemFont(ofSize: 12, weight: .semibold)))
      .lineLimit(1)
      .foregroundStyle(ink)
      .padding(.horizontal, compact ? 11 : 15)
      .frame(height: compact ? 24 : 30)
      .background(shape.fill(accent.opacity((primary ? 1 : 0.15) + (configuration.isPressed ? (primary ? -0.2 : 0.12) : 0))))
      .opacity(enabled ? 1 : 0.45)
      .contentShape(shape)
  }
}
