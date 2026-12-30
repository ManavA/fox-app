import AppKit

@MainActor final class AppearanceCard: ActionButton {
  init(
    label: String, selected: Bool, style: Style, preview: NSImage, previewHeight: CGFloat,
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
    let picture = AppearanceCardPicture(label, style, preview, previewHeight)
    picture.autoresizingMask = [.width, .height]
    addSubview(picture)
    if selected {
      paint(.clear, 8, style.accent)
      layer?.borderWidth = 2
    } else if previewHeight > 46 {
      paint(.clear, 8, style.line)
    }
    interaction = { [weak self] hovering, pressing in
      self?.layer?.backgroundColor = (pressing ? style.pressed : hovering ? style.hover : .clear).cgColor
    }
  }

  required init?(coder: NSCoder) { fatalError() }

  override func keyDown(with event: NSEvent) {
    guard let grid = superview as? AppearanceCardGrid, grid.move(from: self, key: event.keyCode)
    else { super.keyDown(with: event); return }
  }
}

@MainActor private final class AppearanceCardPicture: Surface {
  let label: String
  let style: Style
  let preview: NSImage
  let height: CGFloat

  init(_ label: String, _ style: Style, _ preview: NSImage, _ height: CGFloat) {
    self.label = label
    self.style = style
    self.preview = preview
    self.height = height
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
    preview.draw(in: NSRect(x: 5, y: 5, width: bounds.width - 10, height: height),
      from: .zero, operation: .sourceOver, fraction: 1, respectFlipped: true, hints: nil)
    let paragraph = NSMutableParagraphStyle()
    paragraph.alignment = height > 46 ? .center : .left
    paragraph.lineBreakMode = .byTruncatingTail
    (label as NSString).draw(in: NSRect(x: 8, y: height + 9, width: bounds.width - 16, height: 17),
      withAttributes: [.font: style.font(-2, .medium), .foregroundColor: style.text,
        .paragraphStyle: paragraph])
  }
}

@MainActor private final class AppearanceCardGrid: Surface {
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
    if superview is AppearanceModeCards { target.performClick(nil) }
    return true
  }
}

@MainActor final class AppearanceModeCards: Surface {
  private let grid: NSView

  init(_ preferences: Preferences, choose: @escaping (Mode) -> Void) {
    let style = Style(preferences)
    var sample = preferences
    sample.mode = .light
    let light = Style(sample, offscreen: true)
    sample.mode = .dark
    let dark = Style(sample, offscreen: true)
    grid = AppearanceCardGrid(Mode.allCases.map { mode in
      let preview = NSImage(size: NSSize(width: 160, height: 56), flipped: true) { rect in
        let frame = NSBezierPath(roundedRect: rect.insetBy(dx: 0.5, dy: 0.5), xRadius: 7, yRadius: 7)
        NSGraphicsContext.saveGraphicsState()
        frame.addClip()
        Self.windowPreview(rect, style: mode == .dark ? dark : light)
        if mode == .system {
          NSGraphicsContext.saveGraphicsState()
          NSBezierPath(rect: NSRect(x: rect.midX, y: 0, width: rect.width / 2, height: rect.height)).addClip()
          Self.windowPreview(rect, style: dark)
          NSGraphicsContext.restoreGraphicsState()
        }
        NSGraphicsContext.restoreGraphicsState()
        style.line.setStroke()
        frame.stroke()
        return true
      }
      let card = AppearanceCard(label: mode.rawValue, selected: mode == preferences.mode,
        style: style, preview: preview, previewHeight: 56) { choose(mode) }
      card.isEnabled = preferences.look.hasModes
      return card
    }, height: 92)
    super.init(frame: .zero)
    addSubview(grid)
    setAccessibilityLabel("Light or dark")
  }

  required init?(coder: NSCoder) { fatalError() }
  override var intrinsicContentSize: NSSize { grid.intrinsicContentSize }
  override func layout() {
    super.layout()
    put(grid, 0, 0, bounds.width, 92)
  }

  private static func windowPreview(_ rect: NSRect, style: Style) {
    func shape(_ x: CGFloat, _ y: CGFloat, _ w: CGFloat, _ h: CGFloat,
      _ color: NSColor, radius: CGFloat = 2) {
      color.setFill()
      NSBezierPath(roundedRect: NSRect(x: x, y: y, width: w, height: h),
        xRadius: radius, yRadius: radius).fill()
    }
    style.canvas.setFill()
    rect.fill()
    shape(0, 0, 34, 56, style.sidebar, radius: 0)
    shape(34, 0, 126, 7, style.raised, radius: 0)
    shape(3, 4, 25, 6, style.panel)
    shape(7, 6, 15, 2, style.line)
    shape(6, 15, 21, 3, style.line)
    shape(6, 22, 17, 3, style.line)
    shape(42, 15, 41, 3, style.line)
    shape(42, 21, 56, 3, style.line)
    shape(117, 11, 34, 22, style.raised, radius: 7)
    shape(123, 16, 18, 2, style.line)
    shape(123, 22, 14, 2, style.line)
    shape(42, 42, 106, 9, style.raised, radius: 4)
    shape(45, 45, 35, 2, style.line)
    shape(141, 44, 5, 5, style.accent, radius: 3)
  }
}

@MainActor final class AppearanceThemeCards: NSScrollView {
  private let columns: Int
  private let preferences: Preferences
  private let choose: (Look) -> Void
  private let content = NSStackView()
  private var measuredHeight: CGFloat = 0

  init(_ preferences: Preferences, columns: Int = 3, choose: @escaping (Look) -> Void) {
    self.columns = columns
    self.preferences = preferences
    self.choose = choose
    super.init(frame: .zero)
    drawsBackground = false
    hasVerticalScroller = false
    scrollerStyle = .overlay
    verticalScrollElasticity = .none
    content.orientation = .vertical
    content.alignment = .leading
    content.spacing = 8
    content.edgeInsets = NSEdgeInsets(top: 12, left: 12, bottom: 12, right: 12)
    let document = Surface()
    document.addSubview(content)
    documentView = document
    setAccessibilityLabel("Themes")
    filter("")
  }

  func filter(_ query: String) {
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
      let title = style.label(names[id] ?? id, -3, style.muted, .medium)
      if let previous = content.arrangedSubviews.last {
        content.setCustomSpacing(14, after: previous)
      }
      content.addArrangedSubview(title)
      for start in stride(from: 0, to: looks.count, by: columns) {
        let cards = looks[start..<min(start + columns, looks.count)].map { look in
          var sample = preferences
          sample.look = look
          let colors = Style(sample, offscreen: true)
          let preview = NSImage(size: NSSize(width: 148, height: 42), flipped: true) { rect in
            let background = NSBezierPath(roundedRect: rect.insetBy(dx: 0.5, dy: 0.5),
              xRadius: 7, yRadius: 7)
            colors.canvas.setFill()
            background.fill()
            colors.line.setStroke()
            background.stroke()
            let font = colors.font(-1, .semibold)
            let letters = NSMutableAttributedString(string: "Aa",
              attributes: [.font: font, .foregroundColor: colors.text])
            letters.addAttribute(.foregroundColor, value: colors.accent, range: NSRange(location: 1, length: 1))
            letters.draw(at: NSPoint(x: 10, y: 12))
            let palette = colors.terminalTheme.ansi ?? []
            for (index, entry) in [1, 3, 2, 4, 5].enumerated() where palette.indices.contains(entry) {
              let color = NSColor(rgb: Int(palette[entry]))
              color.setFill()
              NSBezierPath(ovalIn: NSRect(x: 80 + CGFloat(index) * 12, y: 17, width: 8, height: 8)).fill()
            }
            return true
          }
          return AppearanceCard(label: look.label, selected: preferences.look == look,
            style: style, preview: preview, previewHeight: 42) { [choose] in choose(look) }
        }
        let row = AppearanceCardGrid(cards, height: 72, columns: columns)
        content.addArrangedSubview(row)
        row.widthAnchor.constraint(equalTo: content.widthAnchor, constant: -24).isActive = true
      }
    }
    if matches.isEmpty { content.addArrangedSubview(style.label("No matching themes", -2, style.muted)) }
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
