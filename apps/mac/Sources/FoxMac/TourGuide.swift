import AppKit

/// Lies over the real screen: a ring around the control of this step, and a small card with the words.
@MainActor final class TourGuide: Surface {
  static let width: CGFloat = 340

  let card: TourCard?
  let step: TourStep
  let onward, leave: SoftButton
  let again: SoftButton
  let extra: SoftButton?
  /// What the last press of the step's own button did.
  var notice: String?
  private unowned let tour: Tour
  private let count: String
  private let panel = Surface(), ring = Surface()
  private var title, text, number, missing: NSTextField
  private weak var host: NSView?
  private var timer: Timer?
  private var monitor: Any?
  private var sawSearch = false
  private var age = 0, steady = 0
  private(set) var ringFrame: NSRect?
  var panelFrame: NSRect { panel.frame }

  init(_ tour: Tour, style: Style, card: TourCard?, step: TourStep, count: String) {
    self.tour = tour
    self.card = card
    self.step = step
    self.count = count
    let last = card.map { $0.steps.last == step } ?? false
    let end = step.place == .end
    onward = SoftButton(NativeStrings.text(end ? "See what else Fox can do" : card == nil ? "Open search" : last ? "Done" : "Next"),
      .primary, style: style) {}
    leave = SoftButton(NativeStrings.text(end ? "Close" : card == nil ? "Skip" : "Back to the list"), .plain, style: style) {}
    again = SoftButton(NativeStrings.text("Show the place again"), style: style, height: 24) {}
    extra = step.button.map { SoftButton(NativeStrings.text($0), style: style) {} }
    title = style.softLabel(NativeStrings.text(card?.title ?? (end ? "That is the short walkthrough" : "Find everything")), 14, .semibold, wraps: true)
    text = style.softLabel(step.words, 13, wraps: true)
    number = style.softLabel(card == nil && !end ? NativeStrings.format("%1$@ of %2$@", "3", "3") : count, 12, muted: true)
    missing = style.softLabel(NativeStrings.text("It is not on the screen now. First choose a project or open a chat."), 12, muted: true, wraps: true)
    super.init(frame: .zero)
    autoresizingMask = [.width, .height]
    layer?.zPosition = 500
    onward.keyEquivalent = ""
    onward.run = { [weak self] in self?.goOn() }
    leave.run = { [weak self] in self?.tour.escape() }
    again.run = { [weak self] in self?.tour.showPlaceAgain() }
    extra?.run = { [weak self] in self?.tour.changePrices() }
    for view in [title, text, number, missing, onward, leave, again, extra].compactMap({ $0 }) { panel.addSubview(view) }
    ring.setAccessibilityElement(false)
    addSubview(ring)
    addSubview(panel)
    panel.setAccessibilityElement(true)
    panel.setAccessibilityRole(.group)
    panel.setAccessibilityLabel(NativeStrings.text("Walkthrough"))
    update(style)
  }

  required init?(coder: NSCoder) { fatalError() }

  func update(_ style: Style) {
    appearance = style.appearance
    panel.paint(style.panel, style.corner(14), style.windowLine)
    panel.layer?.masksToBounds = false
    panel.shadow = NSShadow()
    panel.layer?.shadowColor = NSColor.black.cgColor
    panel.layer?.shadowOpacity = style.dark ? 0.5 : 0.2
    panel.layer?.shadowRadius = 18
    panel.layer?.shadowOffset = CGSize(width: 0, height: 6)
    ring.paint(.clear, style.corner(9), style.accent)
    ring.layer?.borderWidth = 2
    title.textColor = style.text
    text.textColor = style.text
    for label in [number, missing] { label.textColor = style.muted }
    title.font = style.soft(14, .semibold)
    text.font = style.soft(13)
    for label in [number, missing] { label.font = style.soft(12) }
    for button in [onward, leave, again, extra].compactMap({ $0 }) { button.restyle(style) }
    needsLayout = true
  }

  func say(_ words: String) {
    notice = words
    needsLayout = true
    NSAccessibility.post(element: panel, notification: .announcementRequested, userInfo: [
      .announcement: words, .priority: NSAccessibilityPriorityLevel.high.rawValue,
    ])
  }

  func attach(to view: NSView) {
    host = view
    frame = view.bounds
    view.addSubview(self)
    tick()
    timer = Timer.scheduledTimer(withTimeInterval: 0.25, repeats: true) { [weak self] _ in
      MainActor.assumeIsolated { self?.tick() }
    }
    monitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] event in
      MainActor.assumeIsolated { self?.takes(event) == true } ? nil : event
    }
    NSAccessibility.post(element: panel, notification: .announcementRequested, userInfo: [
      .announcement: [title, text].map(\.stringValue).joined(separator: ". "),
      .priority: NSAccessibilityPriorityLevel.high.rawValue,
    ])
  }

  func stop() {
    timer?.invalidate()
    timer = nil
    monitor.map(NSEvent.removeMonitor)
    monitor = nil
    removeFromSuperview()
  }

  /// Escape leaves the step, unless something above it takes the key first.
  private func takes(_ event: NSEvent) -> Bool {
    guard step.place != .end, event.keyCode == 53, event.window === window, !isHidden, window?.attachedSheet == nil,
      event.modifierFlags.intersection([.command, .shift, .option, .control]).isEmpty,
      (window?.firstResponder as? NSTextView)?.hasMarkedText() != true,
      tour.app?.workspace.focused?.draftFloatingMenu == nil else { return false }
    tour.escape()
    return true
  }

  private func goOn() {
    if step.place == .end { tour.seeTheRest() }
    else if card == nil { tour.app?.workspace.showCommandPalette() } else { tour.next() }
  }

  /// Follows the control while the window changes, and goes on when the search was opened.
  func tick() {
    guard let host else { return tour.close() }
    age += 1
    let searching = tour.app?.workspace.palette != nil
    isHidden = searching && !step.place.isInSettings
    if step.place == .search {
      if searching { sawSearch = true }
      else if sawSearch { return tour.app?.workspace.choseInSearch == true ? tour.found() : tour.walkOn() }
    }
    if superview == nil || step.place.isInSettings && host.subviews.last !== self { host.addSubview(self) }
    if frame.size != host.bounds.size { frame = host.bounds }
    if step.place.isInSettings, tour.settingsClosed { return tour.openList() }
    settle()
    let words = tour.words(of: step)
    if text.stringValue != words { text.stringValue = words }
    needsLayout = true
  }

  /// A settings page fills in when the computer answers, so its row can move away at first.
  private func settle() {
    guard steady < 3, case .setting(_, let row) = step.place, let rows, let place = rows.place(of: row) else { return }
    if rows.contentView.bounds.insetBy(dx: 0, dy: -1).contains(place) { steady += 1 } else { steady = rows.reveal(row) ? 0 : 3 }
  }

  private var rows: SettingsRows? { host?.subviews.lazy.compactMap { $0 as? SettingsRows }.first }

  var words: String { text.stringValue }
  var lostWords: String? { missing.isHidden ? nil : missing.stringValue }

  private func marked() -> NSRect? {
    if case .setting(_, let row) = step.place {
      guard let rows, let place = rows.place(of: row) else { return nil }
      return convert(place, from: rows.documentView).intersection(convert(rows.bounds, from: rows))
    }
    return tour.target(step.place).map { convert($0.bounds, from: $0) }
  }

  private var wantsControl: Bool {
    switch step.place {
    case .split, .tabs, .model, .permission, .race, .memory, .plans, .plan, .planTry, .planOn: true
    default: false
    }
  }

  override func layout() {
    super.layout()
    let mark = marked().flatMap { $0.width > 1 && $0.height > 1 ? $0 : nil }
    ringFrame = mark
    ring.isHidden = mark == nil
    if let mark { ring.frame = mark.insetBy(dx: -4, dy: -4).intersection(bounds.insetBy(dx: 1, dy: 1)) }
    let lost = wantsControl && mark == nil && age > 1
    missing.isHidden = !lost && notice == nil
    if step.place.isInPlans { missing.stringValue = notice ?? NativeStrings.text([.planTry, .planOn].contains(step.place) ? Tour.noButton : "It is not on the screen now.") }
    again.isHidden = !lost
    let size = arrange(min(Self.width, bounds.width - 24))
    var avoid = [mark?.insetBy(dx: -8, dy: -8)].compactMap { $0 }
    avoid.append(NSRect(x: 0, y: 0, width: bounds.width, height: step.place.isInSettings ? 60 : 46))
    if !step.place.isInSettings, let chat = tour.app.flatMap({ $0.workspace.focused ?? $0.workspace.primary }) {
      for view in [chat.composer, chat.draftStart, chat.heroHeading, chat.heroProject] as [NSView]
      where view.superview != nil && !view.isHiddenOrHasHiddenAncestor && view.isDescendant(of: host ?? view) {
        avoid.append(convert(view.bounds, from: view))
      }
    }
    if [.planTry, .planOn].contains(step.place), let plan = tour.planTarget(.plan) { avoid.append(convert(plan.bounds, from: plan)) }
    panel.frame = NSRect(origin: Self.spot(size, in: bounds.insetBy(dx: 12, dy: 12), avoid: avoid, near: mark), size: size)
  }

  /// The free spot that is closest to the control. Without a control it is the lower right corner.
  static func spot(_ size: NSSize, in room: NSRect, avoid: [NSRect], near: NSRect?) -> NSPoint {
    let goal = near.map { NSPoint(x: $0.midX, y: $0.midY) } ?? NSPoint(x: room.maxX, y: room.maxY)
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
        let cost = covered * 1000 + hypot(frame.midX - goal.x, frame.midY - goal.y)
        if cost < best.cost { best = (cost, point) }
      }
    }
    return best.point
  }

  private func arrange(_ width: CGFloat) -> NSSize {
    let edge: CGFloat = 16, room = width - 32
    func tall(_ label: NSTextField, _ width: CGFloat) -> CGFloat {
      ceil(label.sizeThatFits(NSSize(width: width, height: .greatestFiniteMagnitude)).height)
    }
    let counted = number.stringValue.isEmpty ? 0 : ceil(number.sizeThatFits(NSSize(width: 200, height: 20)).width) + 6
    var y = edge
    let top = tall(title, room - counted - 8)
    panel.put(title, edge, y, room - counted - 8, top)
    panel.put(number, width - edge - counted, y + 1, counted, 16)
    y += top + 6
    let words = tall(text, room)
    panel.put(text, edge, y, room, words)
    y += words + 14
    if !missing.isHidden {
      let more = tall(missing, room)
      panel.put(missing, edge, y - 4, room, more)
      if !again.isHidden { panel.put(again, edge, y + more + 4, min(room, again.intrinsicContentSize.width), 24) }
      y += more + (again.isHidden ? 10 : 42)
    }
    if let extra {
      panel.put(extra, edge, y, min(room, extra.intrinsicContentSize.width), SoftButton.height)
      y += SoftButton.height + 12
    }
    let go = onward.intrinsicContentSize.width, back = leave.intrinsicContentSize.width
    if go + back + 8 <= room + 6 {
      panel.put(leave, edge - 6, y, back, 30)
      panel.put(onward, width - edge - go, y, go, 30)
      y += 30
    } else {
      panel.put(onward, edge, y, min(room, go), 30)
      panel.put(leave, edge - 6, y + 34, min(room + 6, back), 30)
      y += 64
    }
    return NSSize(width: width, height: y + edge)
  }

  override func hitTest(_ point: NSPoint) -> NSView? {
    let found = super.hitTest(point)
    return found === self || found?.isDescendant(of: ring) == true ? nil : found
  }
}
