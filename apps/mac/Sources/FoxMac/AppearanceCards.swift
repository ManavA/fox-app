import AppKit

@MainActor final class AppearanceCard: ActionButton {
  override var canBecomeKeyView: Bool { isEnabled && !isHiddenOrHasHiddenAncestor }
  static let edge: CGFloat = 5
  var previewFocus: ((Bool) -> Void)?
  private var mouseInside = false
  private var hoverPreview: Task<Void, Never>?

  init(
    label: String, selected: Bool, style: Style, previewHeight: CGFloat,
    selectedHalves: [Mode] = [], preview: @escaping (NSRect) -> Void,
    action: @escaping () -> Void
  ) {
    super.init(frame: .zero)
    title = ""
    isBordered = false
    setButtonType(.momentaryChange)
    setAccessibilityRole(.radioButton)
    state = selected ? .on : .off
    setAccessibilityLabel(label)
    setAccessibilityValue(selected ? 1 : 0)
    toolTip = label
    target = self
    self.action = #selector(invoke)
    run = action
    let picture = AppearanceCardPicture(NativeStrings.text(label), selected, style, preview, previewHeight, selectedHalves)
    picture.autoresizingMask = [.width, .height]
    addSubview(picture)
    focusRingType = .none
    interaction = { [weak picture] hovering, pressing in picture?.hovering = hovering || pressing }
    responderChanged = { [weak picture] in picture?.focused = $0 }
  }

  static func height(preview: CGFloat, style: Style) -> CGFloat {
    preview + edge * 2 + 4 + ceil(style.font(-3, .semibold).boundingRectForFont.height)
  }

  required init?(coder: NSCoder) { fatalError() }
  override var canBecomeKeyView: Bool { isEnabled && !isHiddenOrHasHiddenAncestor }

  override func mouseEntered(with event: NSEvent) {
    super.mouseEntered(with: event)
    mouseInside = true
    if previewFocus != nil {
      hoverPreview = Task { [weak self] in
        try? await Task.sleep(for: .milliseconds(120))
        guard !Task.isCancelled, let self, mouseInside, window?.isKeyWindow == true else { return }
        previewFocus?(true)
      }
    }
  }

  override func mouseExited(with event: NSEvent) {
    super.mouseExited(with: event)
    mouseInside = false
    hoverPreview?.cancel()
    previewFocus?(false)
  }

  override func resignFirstResponder() -> Bool {
    let resigned = super.resignFirstResponder()
    if resigned && !mouseInside { previewFocus?(false) }
    return resigned
  }

  override func keyDown(with event: NSEvent) {
    hoverPreview?.cancel()
    guard let grid = superview as? AppearanceCardGrid, grid.move(from: self, key: event.keyCode)
    else { super.keyDown(with: event); return }
  }
}

@MainActor private final class AppearanceCardPicture: Surface {
  private static let edge = AppearanceCard.edge
  private let label: String
  private let selected: Bool
  private let style: Style
  private let preview: (NSRect) -> Void
  private let height: CGFloat
  private let selectedHalves: [Mode]
  var hovering = false { didSet { needsDisplay = true } }
  var focused = false { didSet { needsDisplay = true } }

  init(_ label: String, _ selected: Bool, _ style: Style, _ preview: @escaping (NSRect) -> Void, _ height: CGFloat, _ modes: [Mode]) {
    self.label = label
    self.selected = selected
    self.style = style
    self.preview = preview
    self.height = height
    selectedHalves = modes
    super.init(frame: .zero)
    setAccessibilityElement(false)
  }

  required init?(coder: NSCoder) { fatalError() }
  override func hitTest(_ point: NSPoint) -> NSView? { nil }

  override func viewDidMoveToSuperview() {
    super.viewDidMoveToSuperview()
    if let superview { frame = superview.bounds }
  }

  override func draw(_ dirtyRect: NSRect) {
    super.draw(dirtyRect)
    let edge = Self.edge
    let picture = NSRect(x: edge, y: edge, width: bounds.width - edge * 2, height: height)
    preview(picture)
    if selected || hovering || focused {
      let radius = style.corner(13)
      let ring = NSBezierPath(roundedRect: picture.insetBy(dx: -3.5, dy: -3.5), xRadius: radius, yRadius: radius)
      ring.lineWidth = selected ? 2.5 : 1.5
      (selected ? style.accent : focused ? style.text : style.text.withAlphaComponent(0.3)).setStroke()
      ring.stroke()
      if selected && focused {
        let inner = NSBezierPath(roundedRect: picture.insetBy(dx: 1.5, dy: 1.5), xRadius: style.corner(8), yRadius: style.corner(8))
        style.text.setStroke()
        inner.stroke()
      }
    }
    let paragraph = NSMutableParagraphStyle()
    paragraph.alignment = .center
    paragraph.lineBreakMode = .byTruncatingTail
    let words = NSAttributedString(string: label, attributes: [
      .font: style.font(-3, selected ? .semibold : .regular),
      .foregroundColor: selected ? style.text : style.muted, .paragraphStyle: paragraph,
    ])
    let y = picture.maxY + edge + 3
    words.draw(with: NSRect(x: 0, y: y, width: bounds.width, height: bounds.height - y),
      options: [.usesLineFragmentOrigin, .truncatesLastVisibleLine])
    guard !selectedHalves.isEmpty else { return }
    let x = min(bounds.width - 16, (bounds.width + ceil(words.size().width)) / 2 + 5)
    for mode in selectedHalves {
      NSImage(systemSymbolName: mode == .light ? "sun.max.fill" : "moon.fill", accessibilityDescription: nil)?
        .withSymbolConfiguration(.init(pointSize: 9, weight: .semibold))?.softInk(style.accent)
        .draw(in: NSRect(x: x, y: y + 2, width: 11, height: 11), from: .zero, operation: .sourceOver,
          fraction: 1, respectFlipped: true, hints: nil)
    }
  }
}

@MainActor final class AppearanceCardGrid: Surface {
  let cards: [AppearanceCard]
  let height: CGFloat
  let columns: Int
  init(_ cards: [AppearanceCard], height: CGFloat, columns: Int = 3) {
    self.cards = cards
    self.height = height
    self.columns = columns
    super.init(frame: .zero)
    cards.forEach(addSubview)
  }

  required init?(coder: NSCoder) { fatalError() }
  override var intrinsicContentSize: NSSize {
    NSSize(width: NSView.noIntrinsicMetric, height: height)
  }

  override func layout() {
    super.layout()
    let width = floor((bounds.width - CGFloat(columns - 1) * 10) / CGFloat(columns))
    for (index, card) in cards.enumerated() {
      put(card, CGFloat(index) * (width + 10), 0, width, height)
    }
  }

  func move(from card: AppearanceCard, key: UInt16) -> Bool {
    guard let index = cards.firstIndex(of: card) else { return false }
    let target: AppearanceCard?
    switch key {
    case 123: target = index > 0 ? cards[index - 1] : nil
    case 124: target = index + 1 < cards.count ? cards[index + 1] : nil
    case 125, 126:
      let rows = superview?.subviews.compactMap { $0 as? AppearanceCardGrid } ?? []
      guard let row = rows.firstIndex(of: self) else { return false }
      let next = row + (key == 125 ? 1 : -1)
      guard rows.indices.contains(next), !rows[next].cards.isEmpty else { return false }
      target = rows[next].cards[min(index, rows[next].cards.count - 1)]
    default: return false
    }
    guard let target, target.isEnabled else { return false }
    window?.makeFirstResponder(target)
    target.scrollToVisible(target.bounds)
    target.previewFocus?(true)
    if superview is AppearanceModeCards || superview is SettingsLookCards { target.performClick(nil) }
    return true
  }
}

@MainActor final class AppearanceModeCards: Surface {
  static let picture = SettingsMeasures.picture
  private let grid: NSView
  private let height: CGFloat

  init(_ preferences: Preferences, choose: @escaping (Mode) -> Void) {
    let style = Style(preferences)
    var sample = preferences
    sample.mode = .light
    let light = Style(sample, offscreen: true)
    sample.mode = .dark
    let dark = Style(sample, offscreen: true)
    height = AppearanceCard.height(preview: Self.picture, style: style)
    grid = AppearanceCardGrid(Mode.allCases.map { mode in
      AppearanceCard(label: mode.rawValue, selected: mode == preferences.mode, style: style, previewHeight: Self.picture,
        preview: { rect in
          SettingsBackdrop.draw(rect, radius: 10, style: style)
          AppearanceWindowPicture.draw(rect, style: mode == .dark ? dark : light)
          if mode == .system {
            NSGraphicsContext.saveGraphicsState()
            let half = NSBezierPath()
            half.move(to: NSPoint(x: rect.midX + 12, y: rect.minY))
            half.line(to: NSPoint(x: rect.maxX, y: rect.minY))
            half.line(to: NSPoint(x: rect.maxX, y: rect.maxY))
            half.line(to: NSPoint(x: rect.midX - 12, y: rect.maxY))
            half.close()
            half.addClip()
            AppearanceWindowPicture.draw(rect, style: dark)
            NSGraphicsContext.restoreGraphicsState()
          }
        }) { choose(mode) }
    }, height: height)
    super.init(frame: .zero)
    addSubview(grid)
    setAccessibilityLabel(NativeStrings.text("Light or dark"))
  }

  required init?(coder: NSCoder) { fatalError() }
  override var intrinsicContentSize: NSSize { grid.intrinsicContentSize }
  override func layout() {
    super.layout()
    put(grid, 0, 0, bounds.width, height)
  }
}

@MainActor enum AppearanceWindowPicture {
  static func frame(in rect: NSRect) -> NSRect {
    let width = min(rect.width - 20, 78), height = rect.height - 16
    return NSRect(x: floor(rect.midX - width / 2), y: rect.minY + 8, width: width, height: height)
  }

  static func shell(_ frame: NSRect, fill: NSColor, style: Style, _ content: () -> Void) {
    let shape = NSBezierPath(roundedRect: frame, xRadius: style.corner(6), yRadius: style.corner(6))
    NSGraphicsContext.saveGraphicsState()
    let shadow = NSShadow()
    shadow.shadowColor = NSColor.black.withAlphaComponent(0.35)
    shadow.shadowBlurRadius = 5
    shadow.shadowOffset = NSSize(width: 0, height: -1.5)
    shadow.set()
    fill.setFill()
    shape.fill()
    NSGraphicsContext.restoreGraphicsState()
    NSGraphicsContext.saveGraphicsState()
    shape.addClip()
    content()
    NSGraphicsContext.restoreGraphicsState()
    let edge = NSBezierPath(roundedRect: frame.insetBy(dx: 0.25, dy: 0.25), xRadius: style.corner(6), yRadius: style.corner(6))
    edge.lineWidth = 0.5
    style.text.withAlphaComponent(0.25).setStroke()
    edge.stroke()
  }

  static func lights(_ frame: NSRect) {
    for (index, color) in [0xff5f57, 0xfebc2e, 0x28c840].enumerated() {
      NSColor(rgb: color).setFill()
      NSBezierPath(ovalIn: NSRect(x: frame.minX + 5 + CGFloat(index) * 5.5, y: frame.minY + 5, width: 3.5, height: 3.5)).fill()
    }
  }

  static func bar(_ x: CGFloat, _ y: CGFloat, _ width: CGFloat, _ height: CGFloat, _ color: NSColor, style: Style) {
    color.setFill()
    NSBezierPath(roundedRect: NSRect(x: x, y: y, width: width, height: height),
      xRadius: style.corner(height / 2), yRadius: style.corner(height / 2)).fill()
  }

  static func draw(_ rect: NSRect, style: Style) {
    let frame = frame(in: rect)
    shell(frame, fill: style.canvas, style: style) {
      let side = floor(frame.width * 0.3)
      style.sidebar.setFill()
      NSRect(x: frame.minX, y: frame.minY, width: side, height: frame.height).fill()
      lights(frame)
      let ink = style.text
      for row in 0..<3 {
        bar(frame.minX + 5, frame.minY + 14 + CGFloat(row) * 6, side - 9, 3, ink.withAlphaComponent(row == 0 ? 0.35 : 0.16), style: style)
      }
      let x = frame.minX + side + 6, width = frame.width - side - 12
      bar(x + width * 0.45, frame.minY + 7, width * 0.55, 7, style.message.mixed(toward: ink, amount: 0.08), style: style)
      bar(x, frame.minY + 19, width * 0.85, 2.5, ink.withAlphaComponent(0.4), style: style)
      bar(x, frame.minY + 24, width * 0.6, 2.5, ink.withAlphaComponent(0.4), style: style)
      bar(x, frame.maxY - 13, width, 8, ink.withAlphaComponent(0.12), style: style)
      style.accent.setFill()
      NSBezierPath(ovalIn: NSRect(x: x + width - 7, y: frame.maxY - 12, width: 6, height: 6)).fill()
    }
  }
}

/// Look and colour scheme side by side, or one above the other when the page is narrow.
@MainActor final class AppearanceFront: Surface, Fitted {
  private let titles: [NSTextField]
  private let looks: SettingsLookCards
  private let modes: AppearanceModeCards
  private let rule = Surface()
  private static let sideBySide: CGFloat = 600

  init(_ style: Style, looks: SettingsLookCards, modes: AppearanceModeCards) {
    titles = ["Style", "Light or dark"].map { style.label(NativeStrings.text($0), -3, style.muted, .semibold) }
    self.looks = looks
    self.modes = modes
    super.init(frame: .zero)
    rule.paint(style.settingsContrastEdge ?? style.softLine)
    subviews = titles + [looks, modes, rule]
  }

  required init?(coder: NSCoder) { fatalError() }

  private var caption: CGFloat { ceil(titles[0].intrinsicContentSize.height) + 5 }
  func height(for width: CGFloat) -> CGFloat {
    let one = caption + modes.intrinsicContentSize.height
    return width < Self.sideBySide ? one * 2 + 18 : one
  }

  override func layout() {
    super.layout()
    let stacked = bounds.width < Self.sideBySide
    let gap: CGFloat = 36
    let width = stacked ? bounds.width : floor((bounds.width - gap) / 2)
    let tall = modes.intrinsicContentSize.height
    let x = stacked ? 0 : width + gap, y = stacked ? caption + tall + 18 : 0
    put(titles[0], 0, 0, width - 6, caption - 5)
    put(looks, -AppearanceCard.edge, caption, width + AppearanceCard.edge * 2, tall)
    put(titles[1], x, y, width - 6, caption - 5)
    put(modes, x - AppearanceCard.edge, y + caption, width + AppearanceCard.edge * 2, tall)
    rule.isHidden = stacked
    put(rule, floor(bounds.width / 2), 0, 1, bounds.height)
  }
}

@MainActor final class AppearanceThemeCards: OverlayScroll, Fitted {
  private let maximumColumns: Int
  private var columns: Int
  private var query = ""
  private var hasCustomMatch = false
  private let preferences: Preferences
  private let terminalNote: Bool
  private let owners: [Mode: String]
  private let choose: (Look) -> Void
  private let previewTheme: ((Look?) -> Void)?
  private let content = NSStackView()
  private var measuredHeight: CGFloat = 0
  private static let picture = SettingsMeasures.themePicture

  private static func draw(_ rect: NSRect, colors: Style, style: Style) {
    let shape = NSBezierPath(roundedRect: rect, xRadius: style.corner(10), yRadius: style.corner(10))
    NSGraphicsContext.saveGraphicsState()
    shape.addClip()
    colors.canvas.setFill()
    rect.fill()
    let side = floor(rect.width * 0.24)
    colors.sidebar.setFill()
    NSRect(x: rect.minX, y: rect.minY, width: side, height: rect.height).fill()
    for row in 0..<4 {
      AppearanceWindowPicture.bar(rect.minX + 7, rect.minY + 10 + CGFloat(row) * 10, side - 14, 4,
        row == 1 ? colors.accent : colors.sidebarText.withAlphaComponent(0.28), style: colors)
    }
    let x = rect.minX + side + 10
    let letters = NSMutableAttributedString(string: "Aa", attributes: [
      .font: NSFont.systemFont(ofSize: 17, weight: .semibold), .foregroundColor: colors.text,
    ])
    letters.addAttribute(.foregroundColor, value: colors.accent, range: NSRange(location: 1, length: 1))
    letters.draw(at: NSPoint(x: x, y: rect.minY + 8))
    AppearanceWindowPicture.bar(rect.maxX - 38, rect.minY + 13, 28, 10,
      colors.message.mixed(toward: colors.text, amount: 0.06), style: colors)
    let palette = colors.terminalTheme.ansi ?? []
    for (index, entry) in [1, 3, 2, 4, 5, 6].enumerated() where palette.indices.contains(entry) {
      NSColor(rgb: Int(palette[entry])).setFill()
      NSBezierPath(ovalIn: NSRect(x: x + CGFloat(index) * 11, y: rect.maxY - 18, width: 7, height: 7)).fill()
    }
    NSGraphicsContext.restoreGraphicsState()
    let edge = NSBezierPath(roundedRect: rect.insetBy(dx: 0.5, dy: 0.5), xRadius: style.corner(9.5), yRadius: style.corner(9.5))
    style.text.withAlphaComponent(0.14).setStroke()
    edge.stroke()
  }

  init(_ preferences: Preferences, columns: Int = 3, terminalNote: Bool = false, owners: [Mode: String] = [:],
    previewTheme: ((Look?) -> Void)? = nil, choose: @escaping (Look) -> Void) {
    self.maximumColumns = columns
    self.columns = columns
    self.preferences = preferences
    self.terminalNote = terminalNote
    self.owners = owners
    self.choose = choose
    self.previewTheme = previewTheme
    super.init(frame: .zero)
    drawsBackground = false
    hasVerticalScroller = false
    scrollerStyle = .overlay
    verticalScrollElasticity = .none
    content.orientation = .vertical
    content.alignment = .leading
    content.spacing = 6
    content.edgeInsets = NSEdgeInsets(top: 0, left: 0, bottom: 0, right: 0)
    let document = Surface()
    document.addSubview(content)
    documentView = document
    setAccessibilityLabel("Themes")
    filter("")
  }

  func groupOffset(_ title: String) -> CGFloat? {
    layoutSubtreeIfNeeded()
    guard let label = content.arrangedSubviews.compactMap({ $0 as? NSTextField }).first(where: {
      $0.stringValue == title
    }) else { return nil }
    return documentView?.convert(label.bounds, from: label).minY
  }

  func height(for width: CGFloat) -> CGFloat {
    let count = max(1, min(maximumColumns, Int((width + 6) / 132)))
    if columns != count {
      columns = count
      filter(query, hasCustomMatch: hasCustomMatch)
    }
    return measuredHeight
  }

  func filter(_ query: String, hasCustomMatch: Bool = false) {
    self.query = query
    self.hasCustomMatch = hasCustomMatch
    for view in content.arrangedSubviews { view.removeFromSuperview() }
    let style = Style(preferences)
    let names = ["fox": "Fox", "t3-code": "T3 Code", "classics": "Classics",
      "vivid": "Vivid", "terminal": "Terminal", "accessible": "Accessible"]
    let terms = query.split(whereSeparator: \.isWhitespace)
    let matches = Look.settingsChoices.filter { look in
      let searchable = look.label + " " + (names[look.group] ?? look.group)
      return terms.allSatisfy { searchable.localizedStandardContains(String($0)) }
    }
    let groups = Dictionary(grouping: matches, by: \.group)
    for id in ["fox", "t3-code", "classics", "vivid", "terminal", "accessible"] {
      guard let looks = groups[id] else { continue }
      let title = style.label(names[id] ?? id, -3, style.muted, .semibold)
      let heading = NSStackView(views: [title])
      heading.edgeInsets.left = AppearanceCard.edge - 2
      if let previous = content.arrangedSubviews.last {
        content.setCustomSpacing(14, after: previous)
      }
      content.addArrangedSubview(heading)
      for start in stride(from: 0, to: looks.count, by: columns) {
        let cards = looks[start..<min(start + columns, looks.count)].map { look in
          var sample = preferences
          sample.look = look
          let colors = Style(sample, offscreen: true)
          let modes: [Mode] = [.light, .dark].filter { owners[$0] == look.id }
          let card = AppearanceCard(label: look.label, selected: owners.isEmpty ? preferences.look == look : !modes.isEmpty,
            style: style, previewHeight: Self.picture, selectedHalves: modes.count == 2 ? [] : modes,
            preview: { Self.draw($0, colors: colors, style: style) }) {
            [choose] in choose(look)
          }
          card.previewFocus = { [previewTheme] active in previewTheme?(active ? look : nil) }
          return card
        }
        let row = AppearanceCardGrid(cards, height: AppearanceCard.height(preview: Self.picture, style: style), columns: columns)
        content.addArrangedSubview(row)
        row.widthAnchor.constraint(equalTo: content.widthAnchor, constant: 0).isActive = true
      }
      if id == "terminal" && terminalNote && query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
        let note = "Your terminal: no Ghostty look was found on this computer. You can import an iTerm2 color file instead."
        content.addArrangedSubview(style.label(note, -3, style.muted))
      }
    }
    if matches.isEmpty && !hasCustomMatch { content.addArrangedSubview(style.label("No theme has that name.", -2, style.muted)) }
    measuredHeight = content.fittingSize.height
    invalidateIntrinsicContentSize()
    contentView.scroll(to: .zero)
    needsLayout = true
  }

  required init?(coder: NSCoder) { fatalError() }

  override var intrinsicContentSize: NSSize { NSSize(width: NSView.noIntrinsicMetric, height: measuredHeight) }

  override func layout() {
    super.layout()
    guard let documentView, let content = documentView.subviews.first else { return }
    let height = content.fittingSize.height
    documentView.setFrameSize(NSSize(width: contentSize.width, height: height))
    documentView.put(content, 0, 0, contentSize.width, height)
  }
}
