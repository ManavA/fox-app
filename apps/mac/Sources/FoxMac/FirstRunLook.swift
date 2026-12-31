import AppKit

/// Light or dark, style and theme in one card.
@MainActor final class FirstRunLookCard: Surface {
  private let strip: FirstRunThemeStrip?
  var themeOffset: CGFloat? { strip?.offset }

  init(
    _ preferences: Preferences, style: Style, showsAll: Bool, offset: CGFloat?, footer: NSView?,
    change: @escaping ((inout Preferences) -> Void) -> Void, toggleAll: @escaping () -> Void
  ) {
    func text(_ source: String) -> String { NativeStrings.text(source) }
    func title(_ source: String) -> NSTextField { style.softLabel(text(source), 12, .semibold, muted: true) }
    func titled(_ source: String, _ view: NSView) -> NSStackView {
      let stack = NSStackView(views: [title(source), view])
      stack.orientation = .vertical
      stack.alignment = .leading
      stack.spacing = 9
      return stack
    }
    let modes = FirstRunChoiceRow(Mode.allCases.map { mode in
      FirstRunChoice(text(mode.rawValue), selected: mode == preferences.mode, style: style, size: FirstRunLookArt.tile) {
        FirstRunLookArt.mode(mode, preferences, $0)
      } action: { change { $0.mode = mode } }
    }, label: text("Light or dark"))
    let looks = FirstRunChoiceRow(AppLook.allCases.map { look in
      FirstRunChoice(text(look.title), selected: look == (preferences.appLook ?? .standard), style: style,
        size: FirstRunLookArt.tile) {
        FirstRunLookArt.look(look, preferences, $0)
      } action: { change { $0.appLook = look } }
    }, label: text("Style"))
    let divider = Surface()
    divider.paint(style.softLine)
    let top = Surface()
    let left = titled("Light or dark", modes), right = titled("Style", looks)

    let all = SoftButton(text(showsAll ? "Fewer themes" : "All themes"), .plain, style: style, height: 24, action: toggleAll)
    all.setAccessibilityValue(showsAll ? "Expanded" : "Collapsed")
    let space = Surface()
    space.setContentHuggingPriority(.init(1), for: .horizontal)
    let note = style.softLabel(preferences.look.hasModes ? "" : text("This theme has one appearance."), 11, muted: true)
    let header = NSStackView(views: [title("Theme"), note, space, all])
    header.alignment = .centerY
    header.spacing = 8
    let themes: NSView
    if showsAll {
      strip = nil
      themes = FirstRunThemeGallery(preferences, style: style) { look in change { $0.look = look } }
    } else {
      let row = FirstRunThemeStrip(preferences, style: style, offset: offset) { look in change { $0.look = look } }
      strip = row
      themes = row
    }
    super.init(frame: .zero)

    for view in [left, divider, right] {
      view.translatesAutoresizingMaskIntoConstraints = false
      top.addSubview(view)
      view.topAnchor.constraint(equalTo: top.topAnchor).isActive = true
      view.bottomAnchor.constraint(equalTo: top.bottomAnchor).isActive = true
    }
    NSLayoutConstraint.activate([
      left.leadingAnchor.constraint(equalTo: top.leadingAnchor),
      divider.widthAnchor.constraint(equalToConstant: 1),
      divider.centerXAnchor.constraint(equalTo: top.centerXAnchor),
      right.trailingAnchor.constraint(equalTo: top.trailingAnchor),
      left.trailingAnchor.constraint(lessThanOrEqualTo: divider.leadingAnchor),
    ])
    let bottom = NSStackView(views: [header, themes])
    bottom.orientation = .vertical
    bottom.alignment = .leading
    bottom.spacing = 9
    header.widthAnchor.constraint(equalTo: bottom.widthAnchor, constant: 6).isActive = true
    themes.widthAnchor.constraint(equalTo: bottom.widthAnchor).isActive = true

    let card = SoftCard(style, inset: 18)
    for (view, under) in [(top, 14), (bottom, 14)] {
      card.add(FirstRunPadding(view, top: 14, bottom: CGFloat(under)))
    }
    if let footer { card.add(footer, height: 44) }
    card.translatesAutoresizingMaskIntoConstraints = false
    addSubview(card)
    NSLayoutConstraint.activate([
      card.topAnchor.constraint(equalTo: topAnchor), card.bottomAnchor.constraint(equalTo: bottomAnchor),
      card.leadingAnchor.constraint(equalTo: leadingAnchor), card.trailingAnchor.constraint(equalTo: trailingAnchor),
    ])
  }

  required init?(coder: NSCoder) { fatalError() }
}

@MainActor private final class FirstRunPadding: Surface {
  init(_ view: NSView, top: CGFloat, bottom: CGFloat) {
    super.init(frame: .zero)
    view.translatesAutoresizingMaskIntoConstraints = false
    addSubview(view)
    NSLayoutConstraint.activate([
      view.topAnchor.constraint(equalTo: topAnchor, constant: top),
      view.bottomAnchor.constraint(equalTo: bottomAnchor, constant: -bottom),
      view.leadingAnchor.constraint(equalTo: leadingAnchor), view.trailingAnchor.constraint(equalTo: trailingAnchor),
    ])
  }
  required init?(coder: NSCoder) { fatalError() }
}

/// A picture with its name below. The chosen one has a ring.
@MainActor final class FirstRunChoice: ActionButton {
  static let ring: CGFloat = 3
  private let picture: NSSize
  private let style: Style
  private let chosen: Bool
  private let art: (NSRect) -> Void
  private var hovered = false

  init(
    _ name: String, selected: Bool, style: Style, size: NSSize, art: @escaping (NSRect) -> Void,
    action: @escaping () -> Void
  ) {
    picture = size
    self.style = style
    chosen = selected
    self.art = art
    super.init(frame: .zero)
    title = name
    isBordered = false
    run = action
    target = self
    self.action = #selector(ActionButton.invoke)
    toolTip = name
    setAccessibilityRole(.radioButton)
    setAccessibilityLabel(name)
    setAccessibilityValue(selected ? 1 : 0)
    interaction = { [weak self] hover, _ in
      self?.hovered = hover
      self?.needsDisplay = true
    }
    widthAnchor.constraint(equalToConstant: size.width + Self.ring * 2).isActive = true
    heightAnchor.constraint(equalToConstant: size.height + Self.ring * 2 + 20).isActive = true
  }

  required init?(coder: NSCoder) { fatalError() }
  override var isFlipped: Bool { true }
  override var canBecomeKeyView: Bool { isEnabled && !isHiddenOrHasHiddenAncestor }
  private var area: NSRect { NSRect(x: Self.ring, y: Self.ring, width: picture.width, height: picture.height) }
  private func shape(_ rect: NSRect, _ radius: CGFloat) -> NSBezierPath {
    NSBezierPath(roundedRect: rect, xRadius: style.corner(radius), yRadius: style.corner(radius))
  }
  override var focusRingMaskBounds: NSRect { area.insetBy(dx: -Self.ring, dy: -Self.ring) }
  override func drawFocusRingMask() { shape(focusRingMaskBounds, 13).fill() }

  override func draw(_ dirtyRect: NSRect) {
    NSGraphicsContext.saveGraphicsState()
    shape(area, 10).addClip()
    art(area)
    NSGraphicsContext.restoreGraphicsState()
    let edge = shape(area.insetBy(dx: 0.5, dy: 0.5), 9.5)
    style.text.withAlphaComponent(hovered ? 0.35 : 0.14).setStroke()
    edge.stroke()
    if chosen {
      let ring = shape(area.insetBy(dx: -Self.ring + 1, dy: -Self.ring + 1), 12)
      ring.lineWidth = 2
      style.accent.setStroke()
      ring.stroke()
    }
    let paragraph = NSMutableParagraphStyle()
    paragraph.alignment = .center
    paragraph.lineBreakMode = .byTruncatingTail
    (title as NSString).draw(with: NSRect(x: 0, y: area.maxY + 5, width: bounds.width, height: 17),
      options: [.usesLineFragmentOrigin, .truncatesLastVisibleLine], attributes: [
        .font: style.soft(11.5, chosen ? .semibold : .regular), .paragraphStyle: paragraph,
        .foregroundColor: chosen ? style.text : style.muted,
      ])
  }

  override func keyDown(with event: NSEvent) {
    guard let row = superview as? FirstRunChoiceRow, row.move(from: self, key: event.keyCode)
    else { return super.keyDown(with: event) }
  }
}

@MainActor final class FirstRunChoiceRow: Surface {
  static let gap: CGFloat = 5
  let choices: [FirstRunChoice]

  init(_ choices: [FirstRunChoice], label: String, gap: CGFloat = FirstRunChoiceRow.gap) {
    self.choices = choices
    super.init(frame: .zero)
    var last = leadingAnchor
    for (index, choice) in choices.enumerated() {
      choice.translatesAutoresizingMaskIntoConstraints = false
      addSubview(choice)
      choice.topAnchor.constraint(equalTo: topAnchor).isActive = true
      choice.bottomAnchor.constraint(equalTo: bottomAnchor).isActive = true
      choice.leadingAnchor.constraint(equalTo: last, constant: index == 0 ? -FirstRunChoice.ring : gap).isActive = true
      last = choice.trailingAnchor
    }
    last.constraint(equalTo: trailingAnchor, constant: FirstRunChoice.ring).isActive = true
    setAccessibilityElement(true)
    setAccessibilityRole(.radioGroup)
    setAccessibilityLabel(label)
  }

  required init?(coder: NSCoder) { fatalError() }

  func move(from choice: FirstRunChoice, key: UInt16) -> Bool {
    guard let index = choices.firstIndex(of: choice) else { return false }
    if key == 125 || key == 126 {
      let rows = superview?.subviews.compactMap { $0 as? FirstRunChoiceRow } ?? []
      guard rows.count > 1, let place = rows.firstIndex(of: self) else { return false }
      let other = place + (key == 125 ? 1 : -1)
      guard rows.indices.contains(other) else { return true }
      let target = rows[other].choices[min(index, rows[other].choices.count - 1)]
      window?.makeFirstResponder(target)
      target.scrollToVisible(target.bounds)
      target.performClick(nil)
      return true
    }
    let next = key == 123 ? index - 1 : key == 124 ? index + 1 : -1
    guard key == 123 || key == 124 else { return false }
    guard choices.indices.contains(next) else { return true }
    window?.makeFirstResponder(choices[next])
    choices[next].performClick(nil)
    return true
  }
}

/// Themes in one row that scrolls sideways and fades where more follow.
@MainActor final class FirstRunThemeStrip: Surface {
  private let row: FirstRunChoiceRow
  private let scroll = FirstRunSidewaysScroll()
  private let fade = CAGradientLayer()
  private var start: CGFloat?
  private let chosen: Int
  var offset: CGFloat { scroll.contentView.bounds.minX }

  init(_ preferences: Preferences, style: Style, offset: CGFloat?, choose: @escaping (Look) -> Void) {
    let built = [.fox] + Look.settingsChoices.filter { $0 != .fox }
    let looks = built.contains(preferences.look) ? built : [preferences.look] + built
    chosen = looks.firstIndex(of: preferences.look) ?? 0
    start = offset
    row = FirstRunChoiceRow(looks.map { FirstRunLookArt.choice($0, preferences, style, choose) },
      label: NativeStrings.text("Theme"))
    super.init(frame: .zero)
    wantsLayer = true
    scroll.drawsBackground = false
    scroll.contentView.drawsBackground = false
    let document = Surface()
    for view in [document, row] { view.translatesAutoresizingMaskIntoConstraints = false }
    document.addSubview(row)
    scroll.documentView = document
    NSLayoutConstraint.activate([
      document.topAnchor.constraint(equalTo: scroll.contentView.topAnchor),
      document.leadingAnchor.constraint(equalTo: scroll.contentView.leadingAnchor),
      row.topAnchor.constraint(equalTo: document.topAnchor),
      row.bottomAnchor.constraint(equalTo: document.bottomAnchor),
      row.leadingAnchor.constraint(equalTo: document.leadingAnchor, constant: FirstRunChoice.ring),
      row.trailingAnchor.constraint(equalTo: document.trailingAnchor, constant: -FirstRunChoice.ring),
    ])
    addSubview(scroll)
    heightAnchor.constraint(equalToConstant: FirstRunLookArt.theme.height + FirstRunChoice.ring * 2 + 20).isActive = true
    fade.startPoint = CGPoint(x: 0, y: 0.5)
    fade.endPoint = CGPoint(x: 1, y: 0.5)
    layer?.mask = fade
    scroll.contentView.postsBoundsChangedNotifications = true
    NotificationCenter.default.addObserver(self, selector: #selector(showFade),
      name: NSView.boundsDidChangeNotification, object: scroll.contentView)
  }

  required init?(coder: NSCoder) { fatalError() }

  override func layout() {
    super.layout()
    put(scroll, -FirstRunChoice.ring, 0, bounds.width + FirstRunChoice.ring, bounds.height)
    guard bounds.width > 0 else { return }
    scroll.layoutSubtreeIfNeeded()
    let room = max(0, row.frame.maxX - scroll.contentView.bounds.width)
    if let from = start {
      start = nil
      scroll.contentView.scroll(to: NSPoint(x: min(room, from), y: 0))
    } else if offset == 0, chosen > 2 {
      let frame = row.choices[chosen].frame
      scroll.contentView.scroll(to: NSPoint(x: min(room, max(0, frame.midX - bounds.width / 2)), y: 0))
    }
    showFade()
  }

  @objc private func showFade() {
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    fade.frame = bounds.insetBy(dx: -FirstRunChoice.ring, dy: 0)
    let clear = NSColor.clear.cgColor, solid = NSColor.black.cgColor
    let more = row.frame.maxX - offset > scroll.contentView.bounds.width + 2
    fade.colors = [offset > 2 ? clear : solid, solid, solid, more ? clear : solid]
    let edge = 36 / max(72, fade.frame.width)
    fade.locations = [0, NSNumber(value: edge), NSNumber(value: 1 - edge), 1]
    CATransaction.commit()
  }
}

/// Every theme, by group, four in a row.
@MainActor final class FirstRunThemeGallery: OverlayScroll {
  static let height: CGFloat = 250
  private let list = Surface()
  private weak var chosen: FirstRunChoice?

  init(_ preferences: Preferences, style: Style, choose: @escaping (Look) -> Void) {
    super.init(frame: .zero)
    drawsBackground = false
    hasVerticalScroller = true
    list.translatesAutoresizingMaskIntoConstraints = false
    documentView = list
    let names = ["fox": "Fox", "t3-code": "T3 Code", "classics": "Classics",
      "vivid": "Vivid", "terminal": "Terminal", "accessible": "Accessible"]
    let groups = Dictionary(grouping: Look.settingsChoices, by: \.group)
    var last = list.topAnchor
    var gap: CGFloat = 0
    func add(_ view: NSView, inset: CGFloat = 0) {
      view.translatesAutoresizingMaskIntoConstraints = false
      list.addSubview(view)
      view.topAnchor.constraint(equalTo: last, constant: gap).isActive = true
      view.leadingAnchor.constraint(equalTo: list.leadingAnchor, constant: inset).isActive = true
      last = view.bottomAnchor
    }
    for id in ["fox", "t3-code", "classics", "vivid", "terminal", "accessible"] {
      guard let looks = groups[id] else { continue }
      add(style.softLabel(NativeStrings.text(names[id] ?? id), 11, .medium, muted: true))
      gap = 6
      for start in stride(from: 0, to: looks.count, by: 4) {
        let choices = looks[start..<min(start + 4, looks.count)].map { look in
          let choice = FirstRunLookArt.choice(look, preferences, style, choose)
          if look == preferences.look { chosen = choice }
          return choice
        }
        add(FirstRunChoiceRow(choices, label: names[id] ?? id, gap: 16), inset: FirstRunChoice.ring)
      }
      gap = 14
    }
    list.bottomAnchor.constraint(equalTo: last, constant: 6).isActive = true
    NSLayoutConstraint.activate([
      list.topAnchor.constraint(equalTo: contentView.topAnchor),
      list.leadingAnchor.constraint(equalTo: contentView.leadingAnchor),
      list.widthAnchor.constraint(equalTo: contentView.widthAnchor),
      heightAnchor.constraint(equalToConstant: Self.height),
    ])
    setAccessibilityLabel(NativeStrings.text("Theme"))
  }

  required init?(coder: NSCoder) { fatalError() }

  override func layout() {
    super.layout()
    guard let choice = chosen, bounds.width > 0 else { return }
    chosen = nil
    list.layoutSubtreeIfNeeded()
    let place = choice.convert(choice.bounds, to: list)
    if place.maxY > bounds.height {
      contentView.scroll(to: NSPoint(x: 0, y: min(place.minY - 30, max(0, list.frame.height - bounds.height))))
    }
  }
}

private final class FirstRunSidewaysScroll: NSScrollView {
  override func scrollWheel(with event: NSEvent) {
    if abs(event.scrollingDeltaY) > abs(event.scrollingDeltaX) { nextResponder?.scrollWheel(with: event) }
    else { super.scrollWheel(with: event) }
  }
}

@MainActor enum FirstRunLookArt {
  static let tile = NSSize(width: 82, height: 74)
  static let theme = NSSize(width: 122, height: 70)

  static func choice(
    _ look: Look, _ preferences: Preferences, _ style: Style, _ choose: @escaping (Look) -> Void
  ) -> FirstRunChoice {
    var sample = preferences
    sample.look = look
    let colors = Style(sample, offscreen: true)
    return FirstRunChoice(look.label, selected: look == preferences.look, style: style, size: theme) {
      Self.theme(colors, $0)
    } action: { choose(look) }
  }

  private static func box(_ rect: NSRect, _ color: NSColor, _ radius: CGFloat = 0) {
    color.setFill()
    NSBezierPath(roundedRect: rect, xRadius: radius, yRadius: radius).fill()
  }

  private static func desk(_ rect: NSRect) {
    NSGradient(colors: [NSColor(rgb: 0x5b7fd6), NSColor(rgb: 0x5a4fb0), NSColor(rgb: 0xc2688c)])?
      .draw(in: rect, angle: 65)
  }

  private static func window(_ rect: NSRect, _ s: Style, square: Bool = false) {
    let corner: CGFloat = square ? 0 : 5
    NSGraphicsContext.saveGraphicsState()
    NSBezierPath(roundedRect: rect, xRadius: corner, yRadius: corner).addClip()
    box(rect, s.canvas)
    let side = NSRect(x: rect.minX, y: rect.minY, width: 16, height: rect.height)
    box(side, s.sidebar.mixed(toward: s.text, amount: 0.07))
    for (index, color) in [0xff5f57, 0xfebc2e, 0x28c840].enumerated() {
      box(NSRect(x: rect.minX + 3 + CGFloat(index) * 4, y: rect.minY + 3.5, width: 2.6, height: 2.6), NSColor(rgb: color), 1.3)
    }
    for index in 0..<3 {
      box(NSRect(x: rect.minX + 3, y: rect.minY + 11 + CGFloat(index) * 6, width: 10, height: 2.5),
        s.text.withAlphaComponent(index == 0 ? 0.5 : 0.22), square ? 0 : 1)
    }
    let x = side.maxX + 5
    box(NSRect(x: rect.maxX - 23, y: rect.minY + 6, width: 18, height: 7), s.message, square ? 0 : 3)
    box(NSRect(x: x, y: rect.minY + 17, width: 26, height: 2.5), s.text.withAlphaComponent(0.45), 1)
    box(NSRect(x: x, y: rect.minY + 22, width: 18, height: 2.5), s.text.withAlphaComponent(0.25), 1)
    let field = NSRect(x: x, y: rect.maxY - 11, width: rect.maxX - x - 5, height: 7)
    box(field, s.text.withAlphaComponent(0.12), square ? 0 : 3)
    box(NSRect(x: field.maxX - 6, y: field.minY + 1.5, width: 4, height: 4), s.accent, square ? 0 : 2)
    NSGraphicsContext.restoreGraphicsState()
  }

  static func mode(_ mode: Mode, _ preferences: Preferences, _ rect: NSRect) {
    var sample = preferences
    sample.appLook = .standard
    if !sample.look.hasModes { sample.look = .fox }
    sample.mode = .light
    let light = Style(sample, offscreen: true)
    sample.mode = .dark
    let dark = Style(sample, offscreen: true)
    desk(rect)
    let frame = rect.insetBy(dx: 9, dy: 11)
    window(frame, mode == .dark ? dark : light)
    if mode == .system {
      NSGraphicsContext.saveGraphicsState()
      NSBezierPath(rect: NSRect(x: rect.midX, y: rect.minY, width: rect.width / 2, height: rect.height)).addClip()
      window(frame, dark)
      NSGraphicsContext.restoreGraphicsState()
    }
  }

  static func look(_ look: AppLook, _ preferences: Preferences, _ rect: NSRect) {
    var sample = preferences
    sample.appLook = look
    let s = Style(sample, offscreen: true)
    box(rect, s.canvas.mixed(toward: s.text, amount: 0.04))
    let words = look == .terminal ? ">_" : "Aa"
    let font: NSFont = look == .standard ? .systemFont(ofSize: 27, weight: .semibold)
      : .monospacedSystemFont(ofSize: 25, weight: look == .terminal ? .bold : .medium)
    let text = NSAttributedString(string: words, attributes: [
      .font: font, .foregroundColor: look == .terminal ? s.accent : s.text,
    ])
    let size = text.size()
    text.draw(at: NSPoint(x: rect.midX - size.width / 2, y: rect.midY - size.height / 2 - 5))
    let bars: [CGFloat] = [18, 11, 15]
    var x = rect.midX - 25
    for (index, width) in bars.enumerated() {
      box(NSRect(x: x, y: rect.maxY - 17, width: width, height: 4),
        index == 1 ? s.accent : s.text.withAlphaComponent(0.25), look == .terminal ? 0 : 2)
      x += width + 3
    }
  }

  static func theme(_ s: Style, _ rect: NSRect) {
    box(rect, s.canvas)
    let ink: [NSAttributedString.Key: Any] = [.font: s.soft(18, .semibold), .foregroundColor: s.text]
    ("Aa" as NSString).draw(at: NSPoint(x: rect.minX + 11, y: rect.minY + 11), withAttributes: ink)
    box(NSRect(x: rect.maxX - 43, y: rect.minY + 12, width: 20, height: 20), s.message, s.corner(5))
    box(NSRect(x: rect.maxX - 38, y: rect.minY + 21, width: 10, height: 2.5), s.text.withAlphaComponent(0.6), 1)
    box(NSRect(x: rect.maxX - 19, y: rect.minY + 12, width: 9, height: 20), s.accent, s.corner(3))
    let palette = s.terminalTheme.ansi ?? []
    var x = rect.minX + 11
    for entry in [1, 3, 2, 6, 4, 5] where palette.indices.contains(entry) {
      box(NSRect(x: x, y: rect.maxY - 23, width: 13, height: 13), NSColor(rgb: Int(palette[entry])), s.corner(6.5))
      x += 11
    }
    box(NSRect(x: x, y: rect.maxY - 23, width: 13, height: 13), s.text, s.corner(6.5))
  }
}
