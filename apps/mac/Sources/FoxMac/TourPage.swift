import AppKit

/// A full page of the walkthrough: the recorded example, the end of the short walk, or all cards.
@MainActor final class TourPage: Surface {
  enum Content {
    case ask, changes, last, list
    case card(TourCard, Int)

    var isList: Bool { if case .list = self { true } else { false } }
  }

  private typealias M = FirstRunMeasures
  let content: Content
  private unowned let tour: Tour
  private var style: Style
  private let scroll = OverlayScroll()
  private let document = Surface()
  private var body = Surface()
  private(set) var example: TourExample?
  private var fits: ((CGFloat) -> CGFloat)?
  private var closeButton: ActionButton?
  private var heading: NSTextField?

  init(_ tour: Tour, style: Style, content: Content) {
    self.tour = tour
    self.style = style
    self.content = content
    super.init(frame: .zero)
    scroll.drawsBackground = false
    scroll.contentView.drawsBackground = false
    scroll.automaticallyAdjustsContentInsets = false
    scroll.hasVerticalScroller = true
    scroll.documentView = document
    addSubview(scroll)
    setAccessibilityElement(true)
    setAccessibilityRole(.group)
    setAccessibilityLabel(NativeStrings.text("Walkthrough"))
    draw()
  }

  required init?(coder: NSCoder) { fatalError() }

  override var acceptsFirstResponder: Bool { true }
  override func cancelOperation(_ sender: Any?) { tour.escape() }
  override func keyDown(with event: NSEvent) {
    if event.keyCode == 53 { tour.escape() } else { super.keyDown(with: event) }
  }
  override func performKeyEquivalent(with event: NSEvent) -> Bool {
    if event.type == .keyDown, event.keyCode == 53, window?.attachedSheet == nil {
      tour.escape()
      return true
    }
    return super.performKeyEquivalent(with: event)
  }

  func takeFocus() {
    window?.makeFirstResponder(self)
    guard let heading else { return }
    NSAccessibility.post(element: heading, notification: .layoutChanged)
  }

  func update(_ style: Style) {
    self.style = style
    draw()
  }

  func refresh() { if content.isList { draw() } }

  private var tiles = [TourTile]()

  func announce(_ words: String) {
    NSAccessibility.post(element: self, notification: .announcementRequested, userInfo: [
      .announcement: words, .priority: NSAccessibilityPriorityLevel.high.rawValue,
    ])
  }

  private func draw() {
    let place = scroll.contentView.bounds.minY
    let focused = tiles.first { window?.firstResponder === $0.show }?.card.id
    tiles = []
    paint(style.canvas)
    appearance = style.appearance
    body.removeFromSuperview()
    closeButton?.removeFromSuperview()
    body = Surface()
    document.addSubview(body)
    switch content {
    case .list: drawList()
    case .last: drawLast()
    case .ask, .changes, .card: drawExample()
    }
    let close = SoftCloseButton(NativeStrings.text("Close"), style: style) { [weak self] in self?.pressedClose() }
    addSubview(close)
    closeButton = close
    needsLayout = true
    layoutSubtreeIfNeeded()
    if content.isList { scroll.contentView.scroll(to: NSPoint(x: 0, y: place)) }
    if let focused, let tile = tiles.first(where: { $0.card.id == focused }) { window?.makeFirstResponder(tile.show) }
  }

  func pressedClose() {
    switch content {
    case .ask, .changes: tour.skip()
    case .last: tour.finish()
    case .list, .card: tour.close()
    }
  }

  private func title(_ text: String, _ points: CGFloat = M.title) -> NSTextField {
    let label = style.softLabel(NativeStrings.text(text), points, .bold, wraps: true)
    label.setAccessibilityRole(.staticText)
    label.setAccessibilitySubrole(NSAccessibility.Subrole(rawValue: "AXHeading"))
    return label
  }

  private func words(_ text: String, _ points: CGFloat = M.line) -> NSTextField {
    style.softLabel(text, points, muted: true, wraps: true)
  }

  private func button(
    _ text: String, _ kind: SoftButton.Kind = .second, height: CGFloat = SoftButton.height, _ run: @escaping () -> Void
  ) -> SoftButton {
    let button = SoftButton(NativeStrings.text(text), kind, style: style, height: height, action: run)
    return button
  }

  private func height(_ label: NSTextField, _ width: CGFloat) -> CGFloat {
    ceil(label.sizeThatFits(NSSize(width: width, height: .greatestFiniteMagnitude)).height)
  }

  /// Puts the buttons in centred rows and returns their height.
  private func place(_ buttons: [SoftButton], y: CGFloat, width: CGFloat) -> CGFloat {
    var rows = [[SoftButton]](), used: CGFloat = 0
    for button in buttons {
      let need = min(width, button.intrinsicContentSize.width)
      if rows.isEmpty || used + 10 + need > width {
        rows.append([button])
        used = need
      } else {
        rows[rows.count - 1].append(button)
        used += 10 + need
      }
    }
    for (index, row) in rows.enumerated() {
      let sizes = row.map { min(width, $0.intrinsicContentSize.width) }
      var x = floor((width - sizes.reduce(0, +) - CGFloat(row.count - 1) * 10) / 2)
      for (button, size) in zip(row, sizes) {
        body.put(button, x, y + CGFloat(index) * 38, size, SoftButton.height)
        x += size + 10
      }
    }
    return CGFloat(rows.count) * 38 - 8
  }

  // MARK: The recorded example

  private func drawExample() {
    let old = example?.state
    let count, name: String, step: TourExample.State
    switch content {
    case .ask: (count, name, step) = ("1", "Ask an agent", old ?? .ready)
    case .changes: (count, name, step) = ("2", "Look at the change", old ?? .answered)
    case .card(let card, _): (count, name, step) = ("", card.title, old ?? .answered)
    default: return
    }
    let number = words(count.isEmpty ? "" : NativeStrings.format("%1$@ of %2$@", count, "3"), 12)
    let heading = title(name)
    self.heading = heading
    let line = words("")
    let chat = TourExample(style, state: step)
    example = chat
    let isWalk = count.isEmpty == false
    let onward = button(isWalk ? "Next" : "Done", .primary) { [weak self] in
      guard let self else { return }
      isWalk ? tour.walkOn() : tour.next()
    }
    let leave = button(isWalk ? "Skip" : "Back to the list", .plain) { [weak self] in
      guard let self else { return }
      isWalk ? tour.skip() : tour.openList()
    }
    for label in [number, heading, line] { label.alignment = .center }
    for view in [number, heading, line, chat, onward, leave] { body.addSubview(view) }
    let asks = count == "1"
    chat.changed = { [weak self, weak chat, weak line, weak onward] in
      guard let self, let chat, let line, let onward else { return }
      let text = switch chat.state {
      case .ready: "Press send. A recorded run answers, marked \"%1$@\". It costs nothing."
      case .working: "The agent is still working. A button for its changes comes when a file changed."
      case .answered where asks: "The agent has answered. Next you see what it changed."
      case .answered: "Press the marked button. It shows what this chat changed."
      case .open, .undone: "Green lines are new, red lines are gone. The arrow beside the file takes the change back."
      }
      line.stringValue = said(text, NativeStrings.text("Example"))
      onward.isEnabled = asks ? chat.state == .answered : [.open, .undone].contains(chat.state)
      onward.keyEquivalent = onward.isEnabled ? "\r" : ""
      NSAccessibility.post(element: line, notification: .announcementRequested, userInfo: [
        .announcement: line.stringValue, .priority: NSAccessibilityPriorityLevel.medium.rawValue,
      ])
      needsLayout = true
    }
    chat.offersChanges = !asks
    chat.changed?()
    fits = { [weak self] width in
      guard let self else { return 0 }
      var y: CGFloat = 0
      if isWalk { body.put(number, 0, 0, width, 16); y = 22 }
      let top = height(heading, width)
      body.put(heading, 0, y, width, top)
      y += top + 8
      let lines = height(line, width)
      body.put(line, 0, y, width, max(38, lines))
      y += max(38, lines) + 16
      let room = chat.height(for: width)
      body.put(chat, 0, y, width, room)
      y += room + 20
      return y + place([onward, leave], y: y, width: width)
    }
  }

  // MARK: The end of the short walk

  private func drawLast() {
    let picture = SoftPicture.app(M.appTile, style: style)
    let heading = title("That is the short walkthrough")
    self.heading = heading
    let line = words(NativeStrings.text("Next: your own work, or a look at the rest."))
    for label in [heading, line] { label.alignment = .center }
    let more = button("See what else Fox can do", .primary) { [weak self] in
      self?.tour.seeTheRest()
    }
    var others = [
      button("New project") { [weak self] in self?.tour.startWork { $0.showNewProject() } },
      button("Open a folder") { [weak self] in self?.tour.startWork { $0.openDraftFolder() } },
    ]
    if tour.needsAgent { others.append(button("Connect an agent") { [weak self] in self?.tour.connectAgent() }) }
    let close = button("Close", .plain) { [weak self] in self?.tour.finish() }
    for view in [picture, heading, line, more, close] + others { body.addSubview(view) }
    fits = { [weak self] width in
      guard let self else { return 0 }
      let size = picture.intrinsicContentSize
      body.put(picture, floor((width - size.width) / 2), 0, size.width, size.height)
      var y = size.height + M.underPicture
      let top = height(heading, width)
      body.put(heading, 0, y, width, top)
      y += top + M.underTitle
      let lines = height(line, width)
      body.put(line, 0, y, width, lines)
      y += lines + M.aboveButtons
      y += place([more], y: y, width: width) + 10
      y += place(others, y: y, width: width) + 10
      return y + place([close], y: y, width: width)
    }
  }

  // MARK: All cards

  private func drawList() {
    let heading = title("See what else Fox can do")
    self.heading = heading
    let cards = tour.cards
    let done = cards.filter { tour.progress.seen.contains($0.id) }.count
    let intro = words(NativeStrings.text(
      "Look at these in any order, and come back when you like. Each takes about half a minute. The recorded examples send nothing anywhere."))
    let count = style.softLabel(NativeStrings.format("%1$@ of %2$@ seen.", String(done), String(cards.count)), 13, .medium)
    let again = button("Show the short walkthrough", .second) { [weak self] in self?.tour.startWalk() }
    let note = tour.note.map { style.softLabel($0, 13, .medium, wraps: true) }
    let remove = tour.hasSample ? button("Remove the sample", .plain) { [weak self] in self?.tour.askToRemoveSample() } : nil
    for view in [heading, intro, count, again, note, remove].compactMap({ $0 }) { body.addSubview(view) }
    let groups = tour.groups.map { group, cards in
      let name = title(group.rawValue, 16)
      body.addSubview(name)
      let tiles = cards.map { card in
        TourTile(card, style: style, seen: tour.progress.seen.contains(card.id), isNew: tour.progress.isNew(card),
          waits: tour.preparing == card.id) { [weak self] in
          if let tour = self?.tour, tour.preparing != card.id { tour.open(card) }
        }
      }
      tiles.forEach(body.addSubview)
      self.tiles += tiles
      return (name, tiles)
    }
    fits = { [weak self] width in
      guard let self else { return 0 }
      var y = height(heading, width)
      body.put(heading, 0, 0, width, y)
      y += 8
      let lines = height(intro, min(width, 640))
      body.put(intro, 0, y, min(width, 640), lines)
      y += lines + 14
      let wide = again.intrinsicContentSize.width
      body.put(again, 0, y, min(width, wide), SoftButton.height)
      body.put(count, min(width, wide) + 14, y + 6, max(0, width - wide - 14), 18)
      if let remove {
        let side = remove.intrinsicContentSize.width, free = width - wide - 14 - ceil(count.intrinsicContentSize.width) - 14
        if side > free { y += SoftButton.height + 4 }
        body.put(remove, max(0, width - side), y, min(width, side), SoftButton.height)
      }
      y += SoftButton.height
      if let note {
        let lines = height(note, width)
        body.put(note, 0, y + 12, width, lines)
        y += 12 + lines
      }
      y += 26
      let columns = max(1, Int((width + 12) / 292)), gap: CGFloat = 12
      let side = floor((width - CGFloat(columns - 1) * gap) / CGFloat(columns))
      for (name, tiles) in groups {
        let top = height(name, width)
        body.put(name, 0, y, width, top)
        y += top + 10
        for start in stride(from: 0, to: tiles.count, by: columns) {
          let row = tiles[start..<min(tiles.count, start + columns)]
          let high = row.map { $0.height(for: side) }.max() ?? 0
          for (index, tile) in row.enumerated() { body.put(tile, CGFloat(index) * (side + gap), y, side, high) }
          y += high + gap
        }
        y += 16
      }
      return y
    }
  }

  override func layout() {
    super.layout()
    guard bounds.width > 0 else { return }
    put(scroll, 0, 0, bounds.width, bounds.height)
    if let closeButton { put(closeButton, bounds.width - 46, 14, 30, 28) }
    let width = min(content.isList ? 912 : M.lookWidth, max(260, bounds.width - 2 * M.sideRoom))
    let high = fits?(width) ?? 0
    let edge: CGFloat = content.isList ? 54 : M.edge + 24
    let tall = max(bounds.height, high + 2 * edge)
    document.frame = NSRect(x: 0, y: 0, width: bounds.width, height: tall)
    document.put(body, floor((bounds.width - width) / 2), content.isList ? edge : floor((tall - high) / 2), width, high)
  }
}

/// One feature on the page.
@MainActor final class TourTile: Surface {
  let card: TourCard
  let show: SoftButton
  let mark: SoftStatus?
  private let tile: SoftTile
  private let title, text: NSTextField
  private let needs: NSTextField?
  private let edge: CGFloat = 14

  init(_ card: TourCard, style: Style, seen: Bool, isNew: Bool, waits: Bool = false, action: @escaping () -> Void) {
    self.card = card
    tile = SoftTile(card.symbol, card.hue, side: 34, style: style)
    title = style.softLabel(NativeStrings.text(card.title), 14, .semibold, wraps: true)
    text = style.softLabel(NativeStrings.text(card.text), 13, wraps: true)
    needs = card.needs.map { style.softLabel(NativeStrings.text($0), 12, muted: true, wraps: true) }
    show = SoftButton(NativeStrings.text(waits ? "Preparing the sample…" : "Show me"), style: style, height: 24, action: action)
    mark = seen ? SoftStatus("✓ " + NativeStrings.text("Seen"), style: style)
      : isNew ? SoftStatus(NativeStrings.text("New"), style: style, ink: style.softAccentInk) : nil
    super.init(frame: .zero)
    paint(style.softFill, style.corner(SoftCard.corner))
    show.setAccessibilityLabel(show.title + ": " + NativeStrings.text(card.title))
    mark?.setAccessibilityElement(true)
    mark?.setAccessibilityRole(.staticText)
    mark?.setAccessibilityLabel(NativeStrings.text(seen ? "Seen" : "New"))
    for view in [tile, title, text, needs, show, mark].compactMap({ $0 }) { addSubview(view) }
  }

  required init?(coder: NSCoder) { fatalError() }

  private func lines(_ label: NSTextField, _ width: CGFloat) -> CGFloat {
    ceil(label.sizeThatFits(NSSize(width: width, height: .greatestFiniteMagnitude)).height)
  }

  func height(for width: CGFloat) -> CGFloat {
    let room = width - 2 * edge
    return edge + max(34, lines(title, room - 46)) + 10 + lines(text, room)
      + (needs.map { 6 + lines($0, room) } ?? 0) + 12 + 24 + edge
  }

  override func layout() {
    super.layout()
    let room = bounds.width - 2 * edge
    put(tile, edge, edge, 34, 34)
    let top = max(34, lines(title, room - 46))
    let words = lines(title, room - 46)
    put(title, edge + 46, edge + floor((top - words) / 2), room - 46, words)
    var y = edge + top + 10
    put(text, edge, y, room, lines(text, room))
    y += lines(text, room) + 6
    if let needs { put(needs, edge, y, room, lines(needs, room)) }
    let size = min(room, show.intrinsicContentSize.width)
    put(show, edge, bounds.height - edge - 24, size, 24)
    if let mark {
      let size = mark.intrinsicContentSize
      put(mark, bounds.width - edge - size.width, bounds.height - edge - 12 - size.height / 2, size.width, size.height)
    }
  }
}

@MainActor final class SoftCloseButton: ActionButton {
  init(_ label: String, style: Style, action: @escaping () -> Void) {
    super.init(frame: .zero)
    title = ""
    isBordered = false
    squareCorners = style.terminal
    image = style.symbol("xmark", label: label)
    imagePosition = .imageOnly
    contentTintColor = style.muted
    toolTip = label
    setAccessibilityLabel(label)
    run = action
    target = self
    self.action = #selector(ActionButton.invoke)
  }

  required init?(coder: NSCoder) { fatalError() }
  override var canBecomeKeyView: Bool { isEnabled && !isHiddenOrHasHiddenAncestor }
}
