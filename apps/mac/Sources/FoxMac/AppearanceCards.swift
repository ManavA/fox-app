import AppKit

@MainActor final class AppearanceCard: ActionButton {
  var previewFocus: ((Bool) -> Void)?
  private var mouseInside = false
  private var hoverPreview: Task<Void, Never>?

  init(
    label: String, selected: Bool, style: Style, preview: NSImage, previewHeight: CGFloat,
    selectedHalves: [Mode] = [],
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
    let picture = AppearanceCardPicture(label, style, preview, previewHeight, selectedHalves)
    picture.autoresizingMask = [.width, .height]
    addSubview(picture)
    if selected {
      paint(.clear, style.corner(8), style.accent)
      layer?.borderWidth = 2
    } else if previewHeight > 46 {
      paint(.clear, style.corner(8), style.line)
    }
    interaction = { [weak self] hovering, pressing in
      self?.layer?.backgroundColor = (pressing ? style.pressed : hovering ? style.hover : .clear).cgColor
    }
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
  let label: String
  let style: Style
  let preview: NSImage
  let height: CGFloat
  let selectedHalves: [Mode]

  init(_ label: String, _ style: Style, _ preview: NSImage, _ height: CGFloat, _ modes: [Mode]) {
    self.label = label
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
    preview.draw(in: NSRect(x: 5, y: 5, width: bounds.width - 10, height: height),
      from: .zero, operation: .sourceOver, fraction: 1, respectFlipped: true, hints: nil)
    for mode in selectedHalves {
      let x = mode == .light ? bounds.width - 24 : bounds.width - 14
      let dot = NSBezierPath(ovalIn: NSRect(x: x, y: 12, width: 6, height: 6))
      (mode == .light ? NSColor.white : NSColor.black).setFill()
      dot.fill()
      style.accent.setStroke()
      dot.stroke()
    }
    let paragraph = NSMutableParagraphStyle()
    paragraph.alignment = height > 46 ? .center : .left
    paragraph.lineBreakMode = .byWordWrapping
    let labelWidth = bounds.width - 16
    (label as NSString).draw(in: NSRect(x: 8, y: height + 9, width: labelWidth, height: max(18, bounds.height - height - 10)),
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
    target.previewFocus?(true)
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
        let frame = NSBezierPath(roundedRect: rect.insetBy(dx: 0.5, dy: 0.5), xRadius: style.corner(7), yRadius: style.corner(7))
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
        style: style, preview: preview, previewHeight: 142) { choose(mode) }
      return card
    }, height: 180)
    super.init(frame: .zero)
    addSubview(grid)
    setAccessibilityLabel("Light or dark")
  }

  required init?(coder: NSCoder) { fatalError() }
  override var intrinsicContentSize: NSSize { grid.intrinsicContentSize }
  override func layout() {
    super.layout()
    put(grid, 0, 0, bounds.width, 180)
  }

  private static func windowPreview(_ rect: NSRect, style: Style) {
    func shape(_ x: CGFloat, _ y: CGFloat, _ w: CGFloat, _ h: CGFloat,
      _ color: NSColor, radius: CGFloat = 2) {
      color.setFill()
      NSBezierPath(roundedRect: NSRect(x: x, y: y, width: w, height: h),
        xRadius: style.corner(radius), yRadius: style.corner(radius)).fill()
    }
    style.canvas.setFill()
    rect.fill()
    shape(0, 0, 34, 56, style.sidebar, radius: 0)
    shape(34, 0, 126, 7, style.raised, radius: 0)
    shape(4, 5, 26, 6, style.line, radius: 3)
    shape(5, 6, 24, 4, style.panel)
    shape(5, 13, 25, 4, style.line)
    shape(5, 19, 25, 4, style.line)
    shape(5, 25, 25, 4, style.line)
    shape(74, 6, 40, 6, style.line, radius: 3)
    shape(42, 16, 45, 3, style.line)
    shape(42, 21, 59, 3, style.line)
    shape(118, 5, 31, 27, style.line, radius: 6)
    shape(119, 6, 29, 25, style.raised, radius: 5)
    for row in 0..<3 {
      shape(123, 10 + CGFloat(row) * 6, 3, 2, row == 0 ? style.green : style.line)
      shape(128, 10 + CGFloat(row) * 6, 13, 2, style.line)
    }
    shape(42, 42, 99, 8, style.line, radius: 3)
    shape(43, 43, 97, 6, style.raised)
    shape(45, 45, 36, 2, style.line)
    shape(140, 42, 8, 6, style.accent, radius: 3)
  }
}

@MainActor final class AppearanceThemeCards: OverlayScroll {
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
    content.spacing = 7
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
    let count = max(1, min(maximumColumns, Int((width - 6) / 138)))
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
              xRadius: colors.corner(7), yRadius: colors.corner(7))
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
            for (index, entry) in [1, 3, 2, 4, 5, 6].enumerated() where palette.indices.contains(entry) {
              let color = NSColor(rgb: Int(palette[entry]))
              color.setFill()
              NSBezierPath(ovalIn: NSRect(x: 69 + CGFloat(index) * 12, y: 17, width: 8, height: 8)).fill()
            }
            return true
          }
          let modes: [Mode] = [.light, .dark].filter { owners[$0] == look.id }
          let card = AppearanceCard(label: look.label, selected: owners.isEmpty ? preferences.look == look : !modes.isEmpty,
            style: style, preview: preview, previewHeight: 42, selectedHalves: modes.count == 2 ? [] : modes) {
            [choose] in choose(look)
          }
          card.previewFocus = { [previewTheme] active in previewTheme?(active ? look : nil) }
          return card
        }
        let row = AppearanceCardGrid(cards, height: 75, columns: columns)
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
