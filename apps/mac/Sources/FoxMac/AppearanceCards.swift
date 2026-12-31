import AppKit

@MainActor final class AppearanceCard: ActionButton {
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
    return true
  }
}

/// Light or dark and the style, side by side, or one above the other when the page is narrow.
@MainActor final class AppearanceFront: Surface, Fitted {
  private let titles: [NSTextField]
  private let modes, styles: FirstRunChoiceRow
  private let rule = Surface()

  init(_ preferences: Preferences, style: Style, change: @escaping ((inout Preferences) -> Void) -> Void) {
    titles = ["Light or dark", "Style"].map { style.label(NativeStrings.text($0), -3, style.muted, .semibold) }
    modes = FirstRunChoiceRow(Mode.allCases.map { mode in
      FirstRunChoice(NativeStrings.text(mode.rawValue), selected: mode == preferences.mode, style: style, size: FirstRunLookArt.tile) {
        FirstRunLookArt.mode(mode, preferences, $0)
      } action: { change { $0.mode = mode } }
    }, label: NativeStrings.text("Light or dark"))
    let selected = preferences.appLook ?? (style.terminal ? .terminal : .standard)
    styles = FirstRunChoiceRow(AppLook.allCases.map { look in
      FirstRunChoice(NativeStrings.text(look.title), selected: look == selected, style: style, size: FirstRunLookArt.tile) {
        FirstRunLookArt.look(look, preferences, $0)
      } action: { change { $0.appLook = look } }
    }, label: NativeStrings.text("Style"))
    super.init(frame: .zero)
    rule.paint(style.settingsContrastEdge ?? style.softLine)
    subviews = titles + [modes, styles, rule]
  }

  required init?(coder: NSCoder) { fatalError() }

  private var caption: CGFloat { ceil(titles[0].intrinsicContentSize.height) + 6 }
  private func stacks(_ width: CGFloat) -> Bool { width < modes.fittingSize.width + styles.fittingSize.width + 48 }
  func height(for width: CGFloat) -> CGFloat {
    let one = caption + modes.fittingSize.height
    return stacks(width) ? one * 2 + 14 : one
  }

  override func layout() {
    super.layout()
    let stacked = stacks(bounds.width)
    let first = modes.fittingSize, second = styles.fittingSize
    let x = stacked ? 0 : bounds.width - second.width
    let y = stacked ? caption + first.height + 14 : 0
    put(titles[0], 0, 0, first.width, caption - 6)
    put(modes, 0, caption, first.width, first.height)
    put(titles[1], x, y, second.width, caption - 6)
    put(styles, x, y + caption, second.width, second.height)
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
    NSGraphicsContext.saveGraphicsState()
    NSBezierPath(roundedRect: rect, xRadius: style.corner(10), yRadius: style.corner(10)).addClip()
    FirstRunLookArt.theme(colors, rect)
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
      let title = style.label(NativeStrings.text(names[id] ?? id), -3, style.muted, .semibold)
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
        let note = NativeStrings.text(
          "Your terminal: no Ghostty look was found on this computer. You can import an iTerm2 color file instead.")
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
