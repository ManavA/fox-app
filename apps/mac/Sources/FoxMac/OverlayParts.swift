import AppKit
import QuartzCore
import SwiftUI

@MainActor enum Overlay {
  static let width: CGFloat = 480
  static let top: CGFloat = 60
  static let corner: CGFloat = 14
  static let inset: CGFloat = 6
  static let field: CGFloat = 32
  static let row: CGFloat = 28
  static let section: CGFloat = 26
  static let footer: CGFloat = 30
  static let list: CGFloat = 420
  static let listTop = inset + field + 6

  static func rowHeight(_ style: Style) -> CGFloat { max(row, style.size + 14) }

  static func frame(_ height: CGFloat, in bounds: NSRect) -> NSRect {
    let width = min(Overlay.width, bounds.width - 24)
    return NSRect(x: floor((bounds.width - width) / 2), y: top, width: width, height: height)
  }

  static func listSpace(in bounds: NSRect) -> CGFloat {
    min(list, max(row * 2, bounds.height - top - 24 - listTop - footer))
  }

  static func paint(_ view: Surface, _ style: Style) {
    view.paintChrome(style.glassSurface(style.overlaySurface), radius: style.corner(corner), edge: style.overlayEdge)
    view.layer?.masksToBounds = false
    view.shadow = shadow(style)
  }

  static func shadow(_ style: Style) -> NSShadow {
    let shadow = NSShadow()
    shadow.shadowColor = NSColor.black.withAlphaComponent(style.dark ? 0.4 : 0.18)
    shadow.shadowBlurRadius = 28
    shadow.shadowOffset = NSSize(width: 0, height: -7)
    return shadow
  }

  static func open(_ view: NSView) {
    guard Motion.runs(in: view), let layer = view.layer else { return }
    Motion.fadeIn(view)
    let move = Motion.appearance("position")
    Motion.offset(layer, move, from: NSValue(point: NSPoint(x: 0, y: -4)), to: NSValue(point: .zero))
  }
}

extension Style {
  var overlaySurface: NSColor {
    guard dark, menuSurface.contrast(with: canvas) < 1.12 else { return menuSurface }
    return canvas.mixed(toward: text, amount: 0.09)
  }
  func glassSurface(_ fill: NSColor) -> NSColor {
    fill.withAlphaComponent(glassSurfaceOpacity)
  }
  var overlayEdge: NSColor { text.withAlphaComponent(dark ? 0.13 : 0.1) }
  var overlayMuted: NSColor { muted.readable(on: [overlaySurface]) }
  var overlayHover: NSColor { overlaySurface.mixed(toward: text, amount: 0.07) }
  var overlayChosen: NSColor {
    guard dark, let hsb = accent.usingColorSpace(.sRGB), hsb.saturationComponent > 0.15 else { return accent }
    let fill = NSColor(hue: hsb.hueComponent, saturation: max(0.56, hsb.saturationComponent),
      brightness: min(0.87, hsb.brightnessComponent), alpha: 1).usingColorSpace(.sRGB) ?? accent
    return fill.contrast(with: overlaySurface) >= 2 ? fill : accent
  }
  var overlayChosenInk: NSColor {
    let fill = overlayChosen, light = NSColor(rgb: 0xffffff), deep = canvas.mixed(toward: NSColor(rgb: 0), amount: 0.4)
    if !dark { return onAccent.readable(on: [fill]) }
    return (light.contrast(with: fill) >= 4.5 ? light : deep).readable(on: [fill])
  }
}

extension SidebarAction {
  func lightOverlay(_ lit: Bool, selected: Bool = false, style: Style, ink: NSColor? = nil) {
    paint(lit ? style.overlayChosen : selected ? style.text.withAlphaComponent(0.07) : .clear, style.corner(7))
    let quiet = lit ? style.overlayChosenInk : style.overlayMuted
    let words = lit ? style.overlayChosenInk : isEnabled ? ink ?? style.text : style.overlayMuted
    label.textColor = words
    if label.attributedStringValue.length > 0 {
      label.attributedStringValue = NSAttributedString(string: label.stringValue, attributes: [
        .font: label.font ?? style.font(-1), .foregroundColor: words,
      ])
      label.lineBreakMode = .byTruncatingTail
    }
    icon.contentTintColor = quiet
    icon.plate = lit && icon.image?.isTemplate == false ? style.overlaySurface : nil
    for view in subviews where view !== label && view !== icon {
      if let text = view as? NSTextField { text.textColor = quiet }
      if let image = view as? NSImageView { image.contentTintColor = quiet }
    }
  }
}

/// The mark of a project. A plate behind it keeps its colours readable on a chosen row.
final class MarkView: NSImageView {
  private var bare: NSImage?
  var plate: NSColor? {
    didSet {
      guard plate != oldValue else { return }
      if oldValue == nil { bare = image }
      guard let plate, let bare else {
        image = bare
        return
      }
      image = NSImage(size: NSSize(width: 16, height: 16), flipped: false) { rect in
        plate.setFill()
        NSBezierPath(roundedRect: rect, xRadius: 4, yRadius: 4).fill()
        let scale = min(1, 16 / max(bare.size.width, bare.size.height, 1))
        let size = NSSize(width: bare.size.width * scale, height: bare.size.height * scale)
        bare.draw(in: NSRect(x: (16 - size.width) / 2, y: (16 - size.height) / 2, width: size.width, height: size.height))
        return true
      }
    }
  }
}

extension Overlay {
  static func searchField(_ field: NSSearchField, _ prompt: String, in surface: Surface, style: Style, inset: CGFloat = Overlay.inset) {
    let words = NativeStrings.text(prompt)
    field.placeholderAttributedString = NSAttributedString(string: words, attributes: [
      .font: style.font(-1), .foregroundColor: style.overlayMuted,
    ])
    field.setAccessibilityLabel(words)
    field.font = style.font(-1)
    field.textColor = style.text
    field.isBezeled = false
    (field.cell as? NSSearchFieldCell)?.searchButtonCell = nil
    field.drawsBackground = false
    field.focusRingType = .none
    let well = Surface()
    well.paint(style.text.withAlphaComponent(0.08), style.corner(9))
    surface.put(well, inset, inset, surface.bounds.width - inset * 2, Overlay.field)
    let glass = NSImageView()
    glass.image = style.symbol("magnifyingglass", size: 13)
    glass.contentTintColor = style.overlayMuted
    glass.setAccessibilityElement(false)
    surface.put(glass, inset + 9, inset + 8, 16, 16)
    let height = ceil(field.intrinsicContentSize.height)
    surface.put(field, inset + 31, inset + floor((Overlay.field - height) / 2), surface.bounds.width - inset * 2 - 38, height)
  }

  static func menuPoint(_ menu: NSMenu, under anchor: NSView, trailing: Bool, in view: NSView) -> NSPoint {
    let target = anchor.convert(anchor.bounds, to: view)
    return NSPoint(x: trailing ? target.maxX - menu.size.width : target.minX, y: target.maxY + 4)
  }
}

final class OverlayRow: Surface {
  static let labelX: CGFloat = 33
  let title: NSTextField
  let detail: NSTextField
  private let keys: NSTextField
  private let icon = MarkView()
  private let mark = NSImageView()
  private let style: Style
  private let colored, aside: Bool
  var chosen = false { didSet { if chosen != oldValue { show() } } }
  var dimmed = false { didSet { show() } }
  private var emphasis: NSMutableAttributedString?

  init(_ title: String, detail: String = "", symbol: String = "", image: NSImage? = nil, keys: String = "",
    trailing: String? = nil, style: Style, path: Bool = false, aside: Bool = false
  ) {
    self.style = style
    self.aside = aside
    self.title = style.label(title, -1)
    self.detail = style.label(detail, -2)
    self.keys = style.label(keys, -1)
    colored = image != nil
    super.init(frame: .zero)
    self.detail.lineBreakMode = path ? .byTruncatingMiddle : .byTruncatingTail
    self.detail.isHidden = detail.isEmpty
    self.keys.isHidden = keys.isEmpty
    self.keys.alignment = .right
    self.title.toolTip = title
    self.detail.toolTip = detail.isEmpty ? nil : detail
    icon.image = image ?? style.symbol(symbol, size: 13)
    icon.imageScaling = image == nil ? .scaleNone : .scaleProportionallyDown
    icon.setAccessibilityElement(false)
    mark.image = trailing.flatMap { style.symbol($0, size: 10) }
    mark.isHidden = trailing == nil
    mark.setAccessibilityElement(false)
    subviews = [icon, self.title, self.detail, self.keys, mark]
    show()
  }

  required init?(coder: NSCoder) { fatalError() }

  private func show() {
    paint(chosen && !dimmed ? style.overlayChosen : .clear, style.corner(7))
    let lit = chosen && !dimmed
    title.textColor = lit ? style.overlayChosenInk : dimmed ? style.overlayMuted : style.text
    if let emphasis {
      emphasis.addAttribute(.foregroundColor, value: title.textColor ?? style.text, range: NSRange(location: 0, length: emphasis.length))
      title.attributedStringValue = emphasis
      title.lineBreakMode = .byTruncatingTail
    }
    for label in [detail, keys] { label.textColor = lit ? style.overlayChosenInk : style.overlayMuted }
    icon.plate = lit && colored ? style.overlaySurface : nil
    if !colored { icon.contentTintColor = lit ? style.overlayChosenInk : style.overlayMuted }
    mark.contentTintColor = lit ? style.overlayChosenInk : style.overlayMuted
  }

  func emphasize(_ query: String) {
    let words = title.stringValue
    let ranges = PaletteMatch.ranges(words, query)
    guard !ranges.isEmpty, let font = title.font else { return }
    let text = NSMutableAttributedString(string: words, attributes: [.font: font])
    let strong = NSFontManager.shared.convert(font, toHaveTrait: .boldFontMask)
    for range in ranges { text.addAttribute(.font, value: strong, range: NSRange(range, in: words)) }
    emphasis = text
    show()
  }

  static func width(of label: NSTextField) -> CGFloat { ceil(label.attributedStringValue.size().width) + 6 }

  override func layout() {
    super.layout()
    func center(_ view: NSView, _ x: CGFloat, _ width: CGFloat, _ height: CGFloat) {
      put(view, x, floor((bounds.height - height) / 2), max(0, width), height)
    }
    center(icon, 9, 16, 16)
    var right = bounds.width - 10
    if !mark.isHidden {
      center(mark, right - 12, 12, 12)
      right -= 18
    }
    if !keys.isHidden {
      let width = Self.width(of: keys)
      center(keys, right - width, width, ceil(keys.intrinsicContentSize.height))
      right -= width + 10
    }
    let space = max(0, right - Self.labelX)
    let wide = Self.width(of: title)
    let wanted = detail.isHidden ? 0 : min(Self.width(of: detail), space * 0.4) + 8
    let titleWidth = min(wide, max(0, space - wanted))
    center(title, Self.labelX, titleWidth, ceil(title.intrinsicContentSize.height))
    let left = Self.labelX + titleWidth + 4
    let start = aside ? max(left, right - Self.width(of: detail)) : left
    center(detail, start, right - start, ceil(detail.intrinsicContentSize.height))
  }
}

final class OverlayAction: ActionButton {
  let row: OverlayRow
  var pointed: (() -> Void)?

  init(_ row: OverlayRow, enabled: Bool = true, action: @escaping () -> Void) {
    self.row = row
    super.init(frame: .zero)
    title = ""
    isBordered = false
    isEnabled = enabled
    row.dimmed = !enabled
    run = action
    target = self
    self.action = #selector(ActionButton.invoke)
    setAccessibilityLabel(row.title.stringValue)
    setAccessibilityHelp(row.detail.stringValue)
    addSubview(row)
    interaction = { [weak self] hover, _ in if hover { self?.pointed?() } }
  }

  required init?(coder: NSCoder) { fatalError() }
  override func layout() {
    super.layout()
    row.frame = bounds
  }
  override func hitTest(_ point: NSPoint) -> NSView? { super.hitTest(point) == nil ? nil : self }
}

final class OverlayFooter: Surface {
  struct Hint {
    let label, keys: String
    var action: (() -> Void)?
  }

  func show(_ hints: [Hint], style: Style) {
    subviews = []
    var x = bounds.width - 12
    for hint in hints.reversed() {
      let words = NativeStrings.text(hint.label) + "  " + hint.keys
      let button = style.button(words, nil) { hint.action?() }
      button.toolTip = nil
      button.font = style.font(11 - style.size)
      button.contentTintColor = style.overlayMuted
      button.isEnabled = hint.action != nil
      button.attributedTitle = NSAttributedString(string: words, attributes: [
        .font: style.font(11 - style.size), .foregroundColor: style.overlayMuted,
      ])
      button.setAccessibilityLabel(NativeStrings.text(hint.label))
      let width = ceil(button.attributedTitle.size().width) + 6
      x -= width
      put(button, x, floor((bounds.height - 18) / 2), width, 18)
      x -= 10
    }
  }
}

final class DangerButton: ActionButton {
  private let style: Style
  private let filled: Bool
  private var strength: CGFloat = 0

  init(_ title: String, filled: Bool, style: Style, action: @escaping () -> Void) {
    self.style = style
    self.filled = filled
    super.init(frame: .zero)
    self.title = title
    isBordered = false
    font = style.soft(14, .semibold)
    run = action
    target = self
    self.action = #selector(ActionButton.invoke)
    setAccessibilityLabel(title)
    if filled { keyEquivalent = "\r" }
    interaction = { [weak self] hover, press in
      self?.strength = press ? 0.2 : hover ? 0.1 : 0
      self?.needsDisplay = true
    }
    setContentHuggingPriority(.required, for: .horizontal)
    setContentCompressionResistancePriority(.required, for: .horizontal)
  }

  required init?(coder: NSCoder) { fatalError() }
  override var canBecomeKeyView: Bool { isEnabled && !isHiddenOrHasHiddenAncestor }

  private var fill: NSColor {
    filled ? style.red.mixed(toward: NSColor(rgb: 0), amount: style.dark ? 0.3 : 0.08) : style.text.withAlphaComponent(0.08)
  }
  private var words: NSAttributedString {
    let tint = style.overlaySurface.mixed(toward: style.text, amount: 0.08)
    let ink = filled ? NSColor(rgb: 0xffffff).readable(on: [fill]) : style.red.readable(on: [tint])
    return NSAttributedString(string: title, attributes: [.font: font ?? .systemFont(ofSize: 14), .foregroundColor: ink])
  }
  private var shape: NSBezierPath {
    let radius = style.corner(bounds.height / 2)
    return NSBezierPath(roundedRect: bounds, xRadius: radius, yRadius: radius)
  }
  override var intrinsicContentSize: NSSize {
    NSSize(width: ceil(words.size().width) + 30, height: SoftButton.height)
  }
  override var focusRingMaskBounds: NSRect { bounds }
  override func drawFocusRingMask() { shape.fill() }

  override func draw(_ dirtyRect: NSRect) {
    NSGraphicsContext.saveGraphicsState()
    defer { NSGraphicsContext.restoreGraphicsState() }
    if !isEnabled { NSGraphicsContext.current?.cgContext.setAlpha(0.4) }
    (filled ? fill.mixed(toward: style.canvas, amount: strength) : style.text.withAlphaComponent(0.08 + strength / 2)).setFill()
    shape.fill()
    let text = words, size = text.size()
    text.draw(at: NSPoint(x: floor((bounds.width - size.width) / 2), y: floor((bounds.height - size.height) / 2)))
  }
}

struct ThinScrollers: NSViewRepresentable {
  func makeNSView(context: Context) -> NSView { Probe() }
  func updateNSView(_ view: NSView, context: Context) { (view as? Probe)?.apply() }

  private final class Probe: NSView {
    private var watch: NSKeyValueObservation?
    override func viewDidMoveToWindow() {
      super.viewDidMoveToWindow()
      watch = enclosingScrollView?.observe(\.scrollerStyle) { [weak self] scroll, _ in
        MainActor.assumeIsolated { if scroll.scrollerStyle != .overlay { self?.apply() } }
      }
      apply()
    }
    func apply() {
      guard let scroll = enclosingScrollView else { return }
      if scroll.scrollerStyle != .overlay { scroll.scrollerStyle = .overlay }
      scroll.autohidesScrollers = true
      scroll.verticalScroller?.controlSize = .small
    }
  }
}
