import AppKit

/// One step over the real screen: the rest is dimmed, a ring marks the place, and a card beside it says what to do.
/// Only the card takes clicks. Everything under the dimmed part stays usable.
@MainActor class TourCoach: Surface {
  enum Side: CaseIterable { case right, below, left, above }

  static let width: CGFloat = 340
  private static let gap: CGFloat = 16, reach: CGFloat = 5

  let onward, leave: SoftButton
  let back: SoftButton?
  /// What Return and the right arrow do while the next step has to wait for a press.
  var press: (() -> Void)?
  let panel = Surface()
  let ring = Surface()
  private let veil = TourVeil(), pointer = TourPointer()
  let title, text, number, missing: NSTextField
  private(set) var ringFrame: NSRect?
  private(set) var side: Side?
  private var timer: Timer?
  private var monitor: Any?
  private var pulsed = false
  var panelFrame: NSRect { panel.frame }
  var words: String { text.stringValue }

  init(_ style: Style, title heading: String, words: String, count: String, onward: String, leave: String, back: Bool) {
    self.onward = SoftButton(NativeStrings.text(onward), .primary, style: style) {}
    self.leave = SoftButton(NativeStrings.text(leave), .plain, style: style) {}
    self.back = back ? SoftButton(NativeStrings.text("Back"), style: style) {} : nil
    title = style.softLabel(heading, 17, .bold, wraps: true)
    text = style.softLabel(words, 14, wraps: true)
    number = style.softLabel(count, 13, .medium)
    missing = style.softLabel("", 14, wraps: true)
    missing.isHidden = true
    super.init(frame: .zero)
    autoresizingMask = [.width, .height]
    layer?.zPosition = 500
    self.onward.keyEquivalent = ""
    title.setAccessibilitySubrole(NSAccessibility.Subrole(rawValue: "AXHeading"))
    for view in [title, number, text, missing, self.leave, self.back, self.onward].compactMap({ $0 }) { panel.addSubview(view) }
    for view in [veil, ring, pointer] as [NSView] { view.setAccessibilityElement(false) }
    for view in [veil, ring, panel, pointer] as [NSView] { addSubview(view) }
    panel.setAccessibilityElement(true)
    panel.setAccessibilityRole(.group)
    panel.setAccessibilityLabel(NativeStrings.text("Walkthrough"))
    update(style)
  }

  required init?(coder: NSCoder) { fatalError() }

  static func ink(_ style: Style) -> NSColor { style.accent.readable(on: [style.canvas, style.panel, style.sidebar], minimum: 3) }

  func update(_ style: Style) {
    appearance = style.appearance
    panel.paint(style.panel, style.corner(14), style.windowLine)
    panel.layer?.masksToBounds = false
    panel.shadow = NSShadow()
    panel.layer?.shadowColor = NSColor.black.cgColor
    panel.layer?.shadowOpacity = style.dark ? 0.6 : 0.28
    panel.layer?.shadowRadius = 20
    panel.layer?.shadowOffset = CGSize(width: 0, height: 6)
    pointer.fill = style.panel
    pointer.line = style.windowLine
    let ink = Self.ink(style)
    veil.corner = style.corner(10)
    veil.shade = NSColor.black.withAlphaComponent(style.dark ? 0.4 : 0.24)
    ring.paint(.clear, style.corner(10), ink)
    ring.layer?.borderWidth = 3
    ring.layer?.masksToBounds = false
    ring.layer?.shadowColor = ink.cgColor
    ring.layer?.shadowOffset = .zero
    ring.layer?.shadowRadius = 9
    ring.layer?.shadowOpacity = 0.35
    for label in [title, text, number, missing] { label.textColor = style.text }
    title.font = style.soft(17, .bold)
    text.font = style.soft(14)
    missing.font = style.soft(14)
    number.font = style.soft(13, .medium)
    for button in [onward, leave, back].compactMap({ $0 }) { button.restyle(style) }
    needsLayout = true
  }

  // MARK: What a step decides

  /// The place of this step in the coordinates of this view.
  func marked() -> NSRect? { nil }
  /// What the card never covers, besides its own place.
  func kept() -> [NSRect] { [] }
  /// What the card covers only when nothing else is free.
  func spared() -> [NSRect] { [] }
  /// More rows of the card, between the words and the buttons. Returns where they end.
  func arrangeMore(_ y: CGFloat, edge: CGFloat, room: CGFloat) -> CGFloat { y }
  func tick() { needsLayout = true }
  var takesKeys: Bool { true }

  // MARK: Life

  func start(in view: NSView) {
    frame = view.bounds
    view.addSubview(self)
    timer = Timer.scheduledTimer(withTimeInterval: 0.15, repeats: true) { [weak self] _ in
      MainActor.assumeIsolated { self?.tick() }
    }
    monitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] event in
      MainActor.assumeIsolated { self?.takes(event) == true } ? nil : event
    }
    announce([title, number, text].map(\.stringValue).filter { !$0.isEmpty }.joined(separator: ". "))
  }

  func stop() {
    timer?.invalidate()
    timer = nil
    monitor.map(NSEvent.removeMonitor)
    monitor = nil
    removeFromSuperview()
  }

  func announce(_ words: String) {
    NSAccessibility.post(element: panel, notification: .announcementRequested, userInfo: [
      .announcement: words, .priority: NSAccessibilityPriorityLevel.high.rawValue,
    ])
  }

  private func takes(_ event: NSEvent) -> Bool {
    guard event.window === window, window?.attachedSheet == nil,
      event.modifierFlags.intersection([.command, .shift, .option, .control]).isEmpty else { return false }
    return key(event.keyCode)
  }

  /// Escape leaves. Return and the arrows go on and back, unless the person writes or uses a control that needs them.
  func key(_ code: UInt16) -> Bool {
    guard takesKeys, !isHidden else { return false }
    let focus = window?.firstResponder
    if (focus as? NSTextView)?.hasMarkedText() == true { return false }
    if code == 53 {
      leave.run?()
      return true
    }
    let isReturn = code == 36 || code == 76
    guard isReturn || code == 123 || code == 124 else { return false }
    let free = switch focus {
    case nil, is NSWindow, is TourPage, is TourCoach, is Workspace, is Settings, is SettingsSwitch: true
    case let text as NSTextView: text.string.isEmpty
    case is NSButton: !isReturn
    default: false
    }
    guard free else { return false }
    if code == 123 {
      guard let back else { return false }
      back.run?()
      return true
    }
    guard let go = onward.isEnabled ? onward.run : press else { return false }
    go()
    return true
  }

  // MARK: Places

  override func layout() {
    super.layout()
    let mark = marked().map { $0.intersection(bounds) }.flatMap { $0.width > 1 && $0.height > 1 ? $0 : nil }
    ringFrame = mark
    ring.isHidden = mark == nil
    veil.isHidden = mark == nil
    put(veil, 0, 0, bounds.width, bounds.height)
    if let mark {
      ring.frame = mark.insetBy(dx: -Self.reach, dy: -Self.reach).intersection(bounds.insetBy(dx: 1, dy: 1))
      veil.hole = ring.frame
      pulse()
    }
    let size = arrange(min(Self.width, bounds.width - 24)), room = bounds.insetBy(dx: 12, dy: 12)
    let found = mark.flatMap { Self.beside($0, size, in: room, keep: kept(), spare: spared()) }
    side = found?.side
    pointer.isHidden = found == nil
    if let found, let mark {
      panel.frame = found.frame
      pointer.place(found.side, at: found.frame, toward: mark)
    } else {
      let bottom = NSRect(x: room.midX, y: room.maxY, width: 0, height: 0)
      let keep = kept() + [mark?.insetBy(dx: -8, dy: -8)].compactMap { $0 }
      panel.frame = NSRect(origin: Self.spot(size, in: room, avoid: keep, near: bottom), size: size)
    }
  }

  /// Beside the mark, where the card covers the least. Nil when no side has room.
  static func beside(_ mark: NSRect, _ size: NSSize, in room: NSRect, keep: [NSRect], spare: [NSRect]) -> (frame: NSRect, side: Side)? {
    var best: (cost: CGFloat, frame: NSRect, side: Side)?
    for (order, side) in Side.allCases.enumerated() {
      let across = side == .above || side == .below
      let low = across ? mark.minX : mark.minY, high = across ? mark.maxX : mark.maxY
      let length = across ? size.width : size.height
      let hold = min(high - low, 44)
      for step in 0...24 {
        let start = low + hold - length + (high - low + length - 2 * hold) * CGFloat(step) / 24
        var origin = switch side {
        case .right: NSPoint(x: mark.maxX + gap, y: start)
        case .left: NSPoint(x: mark.minX - gap - size.width, y: start)
        case .below: NSPoint(x: start, y: mark.maxY + gap)
        case .above: NSPoint(x: start, y: mark.minY - gap - size.height)
        }
        origin = NSPoint(x: floor(origin.x), y: floor(origin.y))
        let frame = NSRect(origin: origin, size: size)
        guard room.contains(frame), !keep.contains(where: frame.intersects) else { continue }
        let covered = spare.reduce(CGFloat(0)) { sum, other in
          let part = frame.intersection(other)
          return sum + (part.isNull ? 0 : part.width * part.height)
        }
        let middle = across ? frame.midX - mark.midX : frame.midY - mark.midY
        let cost = covered * 0.05 + abs(middle) * 0.3 + CGFloat(order) * 4
        if cost < best?.cost ?? .infinity { best = (cost, frame, side) }
      }
    }
    return best.map { ($0.frame, $0.side) }
  }

  /// The free spot that is closest to a place.
  static func spot(_ size: NSSize, in room: NSRect, avoid: [NSRect], near: NSRect) -> NSPoint {
    let wide = max(0, room.width - size.width), high = max(0, room.height - size.height)
    var best = (cost: CGFloat.infinity, point: room.origin)
    for column in 0...24 {
      for row in 0...24 {
        let point = NSPoint(x: floor(room.minX + wide * CGFloat(column) / 24), y: floor(room.minY + high * CGFloat(row) / 24))
        let frame = NSRect(origin: point, size: size)
        let covered = avoid.reduce(CGFloat(0)) { sum, other in
          let part = frame.intersection(other)
          return sum + (part.isNull ? 0 : part.width * part.height)
        }
        let cost = covered * 1000 + hypot(frame.midX - near.midX, frame.midY - near.midY)
        if cost < best.cost { best = (cost, point) }
      }
    }
    return best.point
  }

  private func pulse() {
    guard !pulsed else { return }
    pulsed = true
    guard Motion.enabled, let layer = ring.layer else { return }
    for (path, high) in [("shadowOpacity", 1.0), ("shadowRadius", 18.0), ("borderWidth", 5.0)] {
      let beat = CABasicAnimation(keyPath: path)
      beat.toValue = high
      beat.duration = 0.45
      beat.autoreverses = true
      beat.repeatCount = 3
      beat.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
      layer.add(beat, forKey: "tour." + path)
    }
  }

  func tall(_ label: NSTextField, _ width: CGFloat) -> CGFloat {
    ceil(label.sizeThatFits(NSSize(width: width, height: .greatestFiniteMagnitude)).height)
  }

  private func arrange(_ width: CGFloat) -> NSSize {
    let edge: CGFloat = 16, room = width - 2 * edge
    let counted = number.stringValue.isEmpty ? 0 : ceil(number.sizeThatFits(NSSize(width: 200, height: 20)).width) + 6
    var y = edge
    let top = tall(title, room - counted - 8)
    panel.put(title, edge, y, room - counted - 8, top)
    panel.put(number, width - edge - counted, y + 3, counted, 18)
    y += top + 6
    let lines = tall(text, room)
    panel.put(text, edge, y, room, lines)
    y += lines + 14
    if !missing.isHidden {
      let more = tall(missing, room)
      panel.put(missing, edge, y - 6, room, more)
      y += more + 8
    }
    y = arrangeMore(y, edge: edge, room: room)
    let go = onward.intrinsicContentSize.width, away = leave.intrinsicContentSize.width
    let before = back.map { $0.intrinsicContentSize.width + 8 } ?? 0
    if away + before + go + 8 <= room + 6 {
      panel.put(leave, edge - 6, y, away, 30)
      if let back { panel.put(back, width - edge - go - before, y, before - 8, 30) }
    } else {
      if let back { panel.put(back, width - edge - go - before, y, before - 8, 30) }
      panel.put(leave, edge - 6, y + 36, min(room + 6, away), 30)
    }
    panel.put(onward, width - edge - min(room, go), y, min(room, go), 30)
    return NSSize(width: width, height: leave.frame.maxY + edge - 2)
  }

  override func hitTest(_ point: NSPoint) -> NSView? {
    let found = super.hitTest(point)
    return found?.isDescendant(of: panel) == true ? found : nil
  }
}

extension NSView {
  /// What can be seen of the view itself. `visibleRect` reaches past the bounds of a view that does not clip.
  var shownPart: NSRect { visibleRect.intersection(bounds) }
}

/// Dims all but the place of the step.
@MainActor private final class TourVeil: NSView {
  var hole = NSRect.zero { didSet { if hole != oldValue { needsDisplay = true } } }
  var corner: CGFloat = 10 { didSet { needsDisplay = true } }
  var shade = NSColor.black { didSet { needsDisplay = true } }
  override var isFlipped: Bool { true }

  override func draw(_ dirtyRect: NSRect) {
    let path = NSBezierPath(rect: bounds)
    path.append(NSBezierPath(roundedRect: hole, xRadius: corner, yRadius: corner))
    path.windingRule = .evenOdd
    shade.setFill()
    path.fill()
  }
}

/// The tip of the card. It covers the line of the card where the two meet.
@MainActor private final class TourPointer: NSView {
  private static let depth: CGFloat = 9, half: CGFloat = 10
  var fill = NSColor.white { didSet { needsDisplay = true } }
  var line = NSColor.black { didSet { needsDisplay = true } }
  private var side = TourCoach.Side.below { didSet { needsDisplay = true } }
  override var isFlipped: Bool { true }

  func place(_ side: TourCoach.Side, at card: NSRect, toward mark: NSRect) {
    self.side = side
    let depth = Self.depth + 1, half = Self.half
    func along(_ low: CGFloat, _ high: CGFloat, _ from: CGFloat, _ to: CGFloat) -> CGFloat {
      let middle = (max(low, from) + min(high, to)) / 2
      return min(max(middle, low + 14 + half), high - 14 - half) - half
    }
    frame = switch side {
    case .right: NSRect(x: card.minX - Self.depth, y: along(card.minY, card.maxY, mark.minY, mark.maxY), width: depth, height: 2 * half)
    case .left: NSRect(x: card.maxX - 1, y: along(card.minY, card.maxY, mark.minY, mark.maxY), width: depth, height: 2 * half)
    case .below: NSRect(x: along(card.minX, card.maxX, mark.minX, mark.maxX), y: card.minY - Self.depth, width: 2 * half, height: depth)
    case .above: NSRect(x: along(card.minX, card.maxX, mark.minX, mark.maxX), y: card.maxY - 1, width: 2 * half, height: depth)
    }
  }

  override func draw(_ dirtyRect: NSRect) {
    let w = bounds.width, h = bounds.height
    let points: [NSPoint] = switch side {
    case .right: [.init(x: w, y: 0), .init(x: 0, y: h / 2), .init(x: w, y: h)]
    case .left: [.init(x: 0, y: 0), .init(x: w, y: h / 2), .init(x: 0, y: h)]
    case .below: [.init(x: 0, y: h), .init(x: w / 2, y: 0), .init(x: w, y: h)]
    case .above: [.init(x: 0, y: 0), .init(x: w / 2, y: h), .init(x: w, y: 0)]
    }
    let path = NSBezierPath()
    path.move(to: points[0])
    path.line(to: points[1])
    path.line(to: points[2])
    fill.setFill()
    path.fill()
    line.setStroke()
    path.stroke()
  }
}
