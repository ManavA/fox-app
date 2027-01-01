import AppKit

/// A list that scrolls inside its card and fades at the edges. The page sets its height.
@MainActor final class FirstRunScroll: Surface {
  private let content: NSView
  private let scroll = OverlayScroll()
  private let fade = CAGradientLayer()
  private let cap: CGFloat
  private var start: CGFloat?
  private var reveal: NSView?
  private lazy var height = heightAnchor.constraint(equalToConstant: 88)
  var changed: (() -> Void)?
  var offset: CGFloat { scroll.contentView.bounds.minY }
  var shownHeight: CGFloat { height.constant }

  init(_ content: NSView, cap: CGFloat = .infinity, offset: CGFloat = 0, reveal: NSView? = nil) {
    self.content = content
    self.cap = cap
    self.reveal = reveal
    start = offset
    super.init(frame: .zero)
    wantsLayer = true
    scroll.drawsBackground = false
    scroll.contentView.drawsBackground = false
    scroll.hasVerticalScroller = true
    scroll.automaticallyAdjustsContentInsets = false
    content.translatesAutoresizingMaskIntoConstraints = false
    let document = Surface()
    document.translatesAutoresizingMaskIntoConstraints = false
    document.addSubview(content)
    scroll.documentView = document
    addSubview(scroll)
    let clip = scroll.contentView
    NSLayoutConstraint.activate([
      document.topAnchor.constraint(equalTo: clip.topAnchor),
      document.leadingAnchor.constraint(equalTo: clip.leadingAnchor),
      document.widthAnchor.constraint(equalTo: clip.widthAnchor),
      content.topAnchor.constraint(equalTo: document.topAnchor),
      content.bottomAnchor.constraint(equalTo: document.bottomAnchor),
      content.leadingAnchor.constraint(equalTo: document.leadingAnchor),
      content.widthAnchor.constraint(equalTo: document.widthAnchor),
      height,
    ])
    layer?.mask = fade
    clip.postsBoundsChangedNotifications = true
    document.postsFrameChangedNotifications = true
    let center = NotificationCenter.default
    center.addObserver(self, selector: #selector(showFade), name: NSView.boundsDidChangeNotification, object: clip)
    center.addObserver(self, selector: #selector(resized), name: NSView.frameDidChangeNotification, object: document)
  }

  required init?(coder: NSCoder) { fatalError() }

  /// How much taller the page is with all of it shown.
  var hiddenHeight: CGFloat { min(ceil(content.fittingSize.height), cap) - height.constant }

  func fit(_ room: CGFloat) {
    let value = min(ceil(content.fittingSize.height), cap, max(88, floor(room)))
    if height.constant != value { height.constant = value }
  }

  @objc private func resized() {
    changed?()
    showFade()
  }

  override func layout() {
    super.layout()
    put(scroll, 0, 0, bounds.width, bounds.height)
    guard bounds.width > 0 else { return }
    scroll.layoutSubtreeIfNeeded()
    if start != nil || reveal != nil {
      var y = start ?? 0
      if let view = reveal {
        let place = view.convert(view.bounds, to: content)
        if place.maxY > y + bounds.height || place.minY < y { y = place.minY - 30 }
      }
      start = nil
      reveal = nil
      scroll.contentView.scroll(to: NSPoint(x: 0, y: min(max(0, content.frame.height - bounds.height), max(0, y))))
    }
    showFade()
  }

  @objc private func showFade() {
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    fade.frame = bounds
    let above = offset > 2, below = content.frame.height - offset > bounds.height + 2
    let clear = NSColor.clear.cgColor, solid = NSColor.black.cgColor
    let edge = min(0.3, 28 / max(1, bounds.height))
    fade.startPoint = CGPoint(x: 0.5, y: 0)
    fade.endPoint = CGPoint(x: 0.5, y: 1)
    fade.colors = [above ? clear : solid, solid, solid, below ? clear : solid]
    fade.locations = [0, NSNumber(value: edge), NSNumber(value: 1 - edge), 1]
    CATransaction.commit()
  }
}

/// A coloured tile, a name with one line below it, and one control at the right.
@MainActor final class FirstRunRow: Surface {
  private let reason: NSTextField
  private let standard: String
  private let trailing: NSView
  private let check = NSImageView()
  /// The button stays beside the check.
  var goesOn = false {
    didSet { if goesOn != oldValue { grant(granted, popping: false) } }
  }
  private lazy var atEdge = check.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -4)
  private lazy var besideButton = check.trailingAnchor.constraint(equalTo: trailing.leadingAnchor, constant: -8)
  private lazy var wordsEnd = words.trailingAnchor.constraint(lessThanOrEqualTo: check.leadingAnchor, constant: -8)
  private let words: NSStackView
  private let sign = WorkingSign()
  private(set) var granted = false
  var waits = false {
    didSet {
      guard waits != oldValue else { return }
      sign.isHidden = !waits
    }
  }
  var hint: String? {
    didSet {
      reason.stringValue = hint ?? standard
      reason.toolTip = hint
    }
  }

  init(_ style: Style, symbol: String, hue: SoftHue, name: String, reason text: String, trailing: NSView) {
    standard = text
    self.trailing = trailing
    reason = style.softLabel(text, 11, muted: true, wraps: true)
    reason.maximumNumberOfLines = 2
    words = NSStackView()
    super.init(frame: .zero)
    let title = style.softLabel(name, 13, .medium)
    sign.tint = style.accent
    sign.isHidden = true
    sign.widthAnchor.constraint(equalToConstant: 12).isActive = true
    sign.heightAnchor.constraint(equalToConstant: 12).isActive = true
    let second = NSStackView(views: [sign, reason])
    second.spacing = 5
    second.alignment = .centerY
    words.addArrangedSubview(title)
    words.addArrangedSubview(second)
    words.orientation = .vertical
    words.alignment = .leading
    words.spacing = 1
    for label in [title, reason] { label.setContentCompressionResistancePriority(.init(400), for: .horizontal) }
    check.image = NSImage(systemSymbolName: "checkmark.circle.fill", accessibilityDescription: nil)?
      .withSymbolConfiguration(.init(pointSize: 18, weight: .semibold))
    check.contentTintColor = style.green
    check.wantsLayer = true
    check.isHidden = true
    check.setAccessibilityElement(true)
    check.setAccessibilityLabel(name + ": " + NativeStrings.text("Allowed"))
    let tile = SoftTile(symbol, hue, side: 30, style: style)
    for view in [tile, words, trailing, check] {
      view.translatesAutoresizingMaskIntoConstraints = false
      addSubview(view)
      view.centerYAnchor.constraint(equalTo: centerYAnchor).isActive = true
    }
    NSLayoutConstraint.activate([
      tile.leadingAnchor.constraint(equalTo: leadingAnchor),
      words.leadingAnchor.constraint(equalTo: tile.trailingAnchor, constant: 12),
      words.trailingAnchor.constraint(lessThanOrEqualTo: trailing.leadingAnchor, constant: -12),
      trailing.trailingAnchor.constraint(equalTo: trailingAnchor),
      atEdge,
    ])
  }

  required init?(coder: NSCoder) { fatalError() }

  func grant(_ value: Bool, popping: Bool) {
    let fresh = value && !granted
    granted = value
    let stays = value && goesOn
    trailing.isHidden = value && !goesOn
    atEdge.isActive = !stays
    besideButton.isActive = stays
    wordsEnd.isActive = stays
    check.isHidden = !value
    if fresh && popping {
      FirstRunMotion.pop(check)
      NSAccessibility.post(element: check, notification: .announcementRequested,
        userInfo: [.announcement: check.accessibilityLabel() ?? ""])
    }
  }
}

/// One key of the keyboard.
@MainActor final class FirstRunKeyCap: Surface {
  init(_ key: String, style: Style) {
    super.init(frame: .zero)
    let label = style.softLabel(key, 12, .medium)
    label.alignment = .center
    label.translatesAutoresizingMaskIntoConstraints = false
    addSubview(label)
    paint(style.text.withAlphaComponent(style.dark ? 0.1 : 0.08), style.corner(6))
    setAccessibilityElement(false)
    let natural = widthAnchor.constraint(equalToConstant: 24)
    natural.priority = .defaultHigh
    NSLayoutConstraint.activate([
      heightAnchor.constraint(equalToConstant: 24),
      widthAnchor.constraint(greaterThanOrEqualToConstant: 24),
      widthAnchor.constraint(greaterThanOrEqualTo: label.widthAnchor, constant: 12), natural,
      label.centerXAnchor.constraint(equalTo: centerXAnchor),
      label.centerYAnchor.constraint(equalTo: centerYAnchor),
    ])
    setContentHuggingPriority(.required, for: .horizontal)
  }

  required init?(coder: NSCoder) { fatalError() }

  static func row(_ name: String, keys: [String], style: Style) -> NSView {
    let space = Surface()
    space.setContentHuggingPriority(.init(1), for: .horizontal)
    let caps = NSStackView(views: keys.map { FirstRunKeyCap($0, style: style) })
    caps.spacing = 4
    caps.setHuggingPriority(.required, for: .horizontal)
    let row = NSStackView(views: [style.softLabel(name, 13, .medium), space, caps])
    row.alignment = .centerY
    row.setAccessibilityElement(true)
    row.setAccessibilityRole(.staticText)
    row.setAccessibilityLabel(name + ": " + keys.joined(separator: " "))
    return row
  }
}

/// Pictures of the iPhone and iPad app in drawn frames.
@MainActor final class FirstRunDevices: Surface {
  private let style: Style
  private let tablet, phone: NSImage?
  static let height: CGFloat = 214
  private lazy var fittedHeight = heightAnchor.constraint(equalToConstant: Self.height)
  var height: CGFloat {
    get { fittedHeight.constant }
    set {
      guard fittedHeight.constant != newValue else { return }
      fittedHeight.constant = newValue
      needsDisplay = true
    }
  }

  init(_ style: Style) {
    self.style = style
    func picture(_ name: String) -> NSImage? {
      AppResources.url(name + (style.dark ? "-dark" : "-light"), "jpg", in: "ProjectArtwork/Phone").flatMap(NSImage.init(contentsOf:))
    }
    tablet = picture("tablet")
    phone = picture("phone")
    super.init(frame: .zero)
    fittedHeight.isActive = true
    setAccessibilityElement(true)
    setAccessibilityRole(.image)
    setAccessibilityLabel(NativeStrings.text("Fox on a tablet and a phone"))
  }

  required init?(coder: NSCoder) { fatalError() }

  override func draw(_ dirtyRect: NSRect) {
    let scale = min(bounds.width / 304, bounds.height / Self.height)
    guard scale > 0 else { return }
    let x = floor(bounds.midX - 152 * scale)
    let y = floor((bounds.height - Self.height * scale) / 2)
    device(tablet, in: NSRect(x: x, y: y + 4 * scale, width: 270 * scale, height: 205 * scale),
      bezel: 7 * scale, corner: 16 * scale)
    device(phone, in: NSRect(x: x + 212 * scale, y: y + 26 * scale, width: 92 * scale, height: 188 * scale),
      bezel: 4 * scale, corner: 17 * scale)
  }

  private func device(_ image: NSImage?, in frame: NSRect, bezel: CGFloat, corner: CGFloat) {
    func shape(_ rect: NSRect, _ radius: CGFloat) -> NSBezierPath {
      let radius = style.corner(radius)
      return NSBezierPath(roundedRect: rect, xRadius: radius, yRadius: radius)
    }
    NSGraphicsContext.saveGraphicsState()
    let shadow = NSShadow()
    shadow.shadowColor = NSColor.black.withAlphaComponent(style.terminal ? 0 : 0.35)
    shadow.shadowBlurRadius = 12
    shadow.shadowOffset = NSSize(width: 0, height: -4)
    shadow.set()
    NSColor(rgb: 0x0b0b0d).setFill()
    shape(frame, corner).fill()
    NSGraphicsContext.restoreGraphicsState()
    let screen = frame.insetBy(dx: bezel, dy: bezel)
    NSGraphicsContext.saveGraphicsState()
    shape(screen, corner - bezel).addClip()
    NSGraphicsContext.current?.imageInterpolation = .high
    if let image {
      let scale = max(screen.width / image.size.width, screen.height / image.size.height)
      let size = NSSize(width: image.size.width * scale, height: image.size.height * scale)
      image.draw(in: NSRect(x: screen.midX - size.width / 2, y: screen.minY, width: size.width, height: size.height),
        from: .zero, operation: .sourceOver, fraction: 1, respectFlipped: true, hints: nil)
    }
    NSGraphicsContext.restoreGraphicsState()
    NSColor.white.withAlphaComponent(style.dark ? 0.22 : 0.3).setStroke()
    shape(frame.insetBy(dx: 0.5, dy: 0.5), corner - 0.5).stroke()
  }
}
