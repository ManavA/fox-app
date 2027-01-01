import AppKit

/// A step over the real screen of Fox, or over its settings.
@MainActor final class TourGuide: TourCoach {
  let card: TourCard?
  let step: TourStep
  let again: SoftButton
  let extra: SoftButton?
  /// What the last press of the step's own button did.
  var notice: String?
  private weak var tour: Tour?
  private weak var host: NSView?
  private var sawSearch = false
  private var age = 0, steady = 0
  private var shown = false

  init(_ tour: Tour, style: Style, card: TourCard?, step: TourStep, count: String, index: Int) {
    self.tour = tour
    self.card = card
    self.step = step
    let last = card.map { index + 1 == $0.steps.count } ?? false
    let end = step.place == .end
    again = SoftButton(NativeStrings.text("Show the place again"), style: style, height: 24) {}
    extra = step.button.map { SoftButton(NativeStrings.text($0), style: style) {} }
    super.init(style, title: NativeStrings.text(card?.title ?? (end ? "That is the short walkthrough" : "Find everything")),
      words: step.words, count: count, onward: end ? "See what else Fox can do" : last ? "Done" : "Next",
      leave: end ? "Close" : "Skip", back: card == nil ? !end : index > 0)
    again.isHidden = true
    for view in [again, extra].compactMap({ $0 }) { panel.addSubview(view) }
    onward.run = { [weak self] in self?.goOn() }
    leave.run = { [weak self] in self?.tour?.escape() }
    back?.run = { [weak self] in self?.tour?.back() }
    again.run = { [weak self] in self?.tour?.showPlaceAgain() }
    extra?.run = { [weak self] in self?.tour?.changePrices() }
  }

  required init?(coder: NSCoder) { fatalError() }

  override func update(_ style: Style) {
    super.update(style)
    for button in [again, extra].compactMap({ $0 }) { button.restyle(style) }
  }

  func say(_ words: String) {
    notice = words
    needsLayout = true
    announce(words)
  }

  func attach(to view: NSView) {
    host = view
    start(in: view)
    tick()
  }

  override var takesKeys: Bool {
    step.place != .end && tour?.app?.workspace.palette == nil && tour?.app?.workspace.focused?.draftFloatingMenu == nil
  }

  private func goOn() {
    if step.place == .end { tour?.seeTheRest() } else if card == nil { tour?.walkOn() } else { tour?.next() }
  }

  /// Follows the control while the window changes, and goes on when the search was opened.
  override func tick() {
    guard let tour else { return stop() }
    guard let host else { return tour.close() }
    age += 1
    let workspace = tour.app?.workspace, searching = workspace?.palette != nil
    // A menu that the step asks for lies free.
    let choosing = workspace?.workspaceMenu != nil || workspace?.focused?.draftFloatingMenu != nil
    isHidden = (searching || choosing) && !step.place.isInSettings
    if step.place == .search {
      if searching { sawSearch = true }
      else if sawSearch { return workspace?.choseInSearch == true ? tour.found() : tour.walkOn() }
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
    guard steady < 3, case .setting(_, let row) = step.place, let rows, let place = place(of: row, in: rows) else { return }
    if rows.contentView.bounds.insetBy(dx: 0, dy: -1).contains(place) { steady += 1 } else { if rows.reveal(row) { steady = 0 } else {
      rows.documentView?.scrollToVisible(place.insetBy(dx: 0, dy: -40))
      steady = 3
    } }
  }

  private var rows: SettingsRows? { host?.subviews.lazy.compactMap { $0 as? SettingsRows }.first }

  /// A button that this computer does not offer now leaves the heading it belongs to.
  private func place(of row: String, in rows: SettingsRows) -> NSRect? {
    rows.place(of: row) ?? (row == "Connect a phone" ? rows.place(of: "Phones, tablets and browsers") : nil)
  }

  var lostWords: String? { missing.isHidden ? nil : missing.stringValue }

  private var named: NSRect? {
    if case .setting(_, let row) = step.place {
      guard let rows, let place = place(of: row, in: rows) else { return nil }
      return convert(place, from: rows.documentView).intersection(convert(rows.bounds, from: rows))
    }
    guard let tour, let view = tour.target(step.place) else { return nil }
    if !shown {
      shown = true
      if view.enclosingScrollView != nil, view.shownPart.size != view.bounds.size { view.scrollToVisible(view.bounds) }
    }
    return convert(tour.part(of: view, for: step.place), from: view)
  }

  override func marked() -> NSRect? {
    let named = named.flatMap { $0.width > 1 && $0.height > 1 ? $0 : nil }
    // The search opens with a key from everywhere, so its step needs no place.
    let lost = named == nil && step.place != .end && step.place != .search && age > (step.place.isInSettings ? 12 : 1)
    let near = lost ? tour?.nearest(step.place) : nil
    missing.stringValue = notice ?? (lost ? near?.words ?? NativeStrings.text("It is not on the screen now.") : "")
    missing.isHidden = missing.stringValue.isEmpty
    again.isHidden = !lost || near != nil && !step.place.isInSamplePlan
    return named ?? near.map { convert($0.view.shownPart, from: $0.view) }
  }

  private var chat: Conversation? { tour?.app.flatMap { $0.workspace.focused ?? $0.workspace.primary } }

  private func frames(_ views: [NSView]) -> [NSRect] {
    views.filter { $0.superview != nil && !$0.isHiddenOrHasHiddenAncestor && $0.isDescendant(of: host ?? $0) }.map { convert($0.bounds, from: $0) }
  }

  override func kept() -> [NSRect] {
    guard !step.place.isInSettings else { return [] }
    return [NSRect(x: 0, y: 0, width: bounds.width, height: 46)] + frames(chat.map { [$0.composer] } ?? [])
  }

  override func spared() -> [NSRect] {
    guard step.place.isInSettings else {
      let plan = [.planTry, .planOn].contains(step.place) ? tour?.planTarget(.plan) : nil
      return frames((chat.map { [$0.draftStart, $0.heroHeading, $0.heroProject] } ?? []) + [plan].compactMap { $0 })
    }
    guard let rows else { return [] }
    func parts(_ view: NSView) -> [NSView] {
      if view.isHidden { return [] }
      if let label = view as? NSTextField { return label.stringValue.isEmpty ? [] : [label] }
      return view is NSControl ? [view] : view.subviews.flatMap(parts)
    }
    let shown = convert(rows.bounds, from: rows)
    return parts(rows.documentView ?? rows).map { convert($0.bounds, from: $0).intersection(shown) }.filter { !$0.isEmpty }
      + [NSRect(x: 0, y: 0, width: shown.minX, height: bounds.height)]
  }

  override func arrangeMore(_ y: CGFloat, edge: CGFloat, room: CGFloat) -> CGFloat {
    var y = y
    if !again.isHidden {
      panel.put(again, edge, y, min(room, again.intrinsicContentSize.width), 24)
      y += 38
    }
    if let extra {
      panel.put(extra, edge, y, min(room, extra.intrinsicContentSize.width), SoftButton.height)
      y += SoftButton.height + 14
    }
    return y
  }
}
