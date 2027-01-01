import AppKit
import FoxTerm

@MainActor final class WorkspaceMotion {
  private struct Before {
    let tab: String?
    let tabFrame: CGRect?
    let outline: CGRect?
    let sidebar: Bool
    let sidebarShown: Bool
    let shade: Bool
    let chats: [ObjectIdentifier: ChatPlace]
    let visible: Set<Pane>
  }
  private struct ChatPlace {
    let lane, last: CGFloat
    let following, fills: Bool
  }
  unowned let workspace: Workspace
  private var depth = 0
  private var before: Before?
  private(set) var flight: Flight?
  private var revision = 0
  private(set) var sidebarLeaving = false
  private(set) var shadeLeaving = false
  private(set) var held = false
  private(set) var remaining: CGFloat = 1
  private var heldFlight: (flight: Flight, before: Before)?
  private var raised = [NSView]()
  private var shifted: CGFloat = 0
  private var share: CGFloat = 1

  init(_ workspace: Workspace) { self.workspace = workspace }

  var active: Bool { flight != nil }

  func run(_ change: () -> Void) {
    begin()
    change()
    end()
  }

  func begin() {
    depth += 1
    guard depth == 1, !held, Motion.runs(in: workspace), workspace.dragSession?.moving != true else { return }
    let w = workspace
    before = Before(tab: w.tabs.active, tabFrame: w.tabs.active.flatMap { w.tabCells[$0]?.frame },
      outline: outline(), sidebar: !w.rail.isHidden, sidebarShown: w.sidebarShown,
      shade: !w.shade.isHidden, chats: chatPlaces(),
      visible: Set(w.panes.filter { !$0.value.isHidden && !$0.value.leaving }.keys))
    flight = Flight(movers())
  }

  func end() {
    depth -= 1
    guard depth == 0, let before, let flight else { return }
    workspace.layoutSubtreeIfNeeded()
    self.before = nil
    self.flight = nil
    land(flight, before)
    if held {
      heldFlight = (flight, before)
      flight.hold(at: 1)
    } else { play(flight, before) }
  }

  // The new layout is set at once and the pieces stay where they were until the fingers move them.
  func grab(_ change: () -> Void) {
    begin()
    held = before != nil
    remaining = 1
    change()
    end()
  }

  func drag(to value: CGFloat) {
    remaining = value
    heldFlight?.flight.hold(at: value)
  }

  func drop(finished: Bool, revert: () -> Void) {
    guard held, let (flight, before) = heldFlight else {
      if !finished { revert() }
      return
    }
    held = false
    heldFlight = nil
    share = finished ? remaining : 1 - remaining
    defer { share = 1; remaining = 1 }
    for view in raised { view.layer?.removeAnimation(forKey: "motion.level") }
    for host in workspace.panes.values {
      host.layer?.removeAnimation(forKey: "motion.level")
      host.layer?.removeAnimation(forKey: "motion.surface")
    }
    if finished {
      for view in raised { raise(view, 1) }
      play(flight, before)
      settle([], crossfading: false)
    } else {
      flight.release()
      run(revert)
    }
  }

  func shift(_ x: CGFloat) {
    guard Motion.runs(in: workspace), let layer = workspace.canvas.layer else { return }
    shifted = x
    let animation = CABasicAnimation(keyPath: "position")
    animation.fromValue = NSValue(point: CGPoint(x: x, y: 0))
    animation.toValue = NSValue(point: CGPoint(x: x, y: 0))
    animation.isAdditive = true
    animation.duration = 3600
    layer.add(animation, forKey: "motion.shift")
  }

  func releaseShift() {
    guard let layer = workspace.canvas.layer else { return }
    layer.removeAnimation(forKey: "motion.shift")
    Motion.slide(layer, by: CGPoint(x: shifted, y: 0))
    shifted = 0
  }

  // Keeps a pane that the new layout no longer shows until its place is covered.
  func hides(_ host: PaneView, _ hidden: Bool) -> Bool {
    guard hidden, let before, !host.leaving, let pane = host.pane, before.visible.contains(pane) else {
      if !hidden, host.leaving { host.leaving = false }
      return hidden && !host.leaving
    }
    host.leaving = true
    return false
  }

  func retire(_ host: PaneView, _ pane: Pane) {
    guard let before, before.visible.contains(pane) else { return host.removeFromSuperview() }
    host.leaving = true
  }

  func recall(_ host: PaneView) {
    guard host.leaving else { return }
    host.leaving = false
    host.layer?.mask = nil
    host.layer?.removeAnimation(forKey: "motion.leave")
  }

  var keepsSidebar: Bool { sidebarLeaving || before?.sidebar == true }
  var keepsShade: Bool { shadeLeaving || before?.shade == true }

  private func outline() -> CGRect? {
    let w = workspace
    guard let pane = w.selected, let host = w.panes[pane], !host.isHidden, let line = host.outline else { return nil }
    return CGRect(x: host.frame.minX, y: host.frame.minY, width: line.width, height: line.height)
  }

  private func movers() -> [NSView] {
    let w = workspace
    let chrome = w.subviews.filter { !($0 is Palette || $0 is WorkspaceMenuView || $0 is PaletteBackdrop || $0 is ModelPickerOverlay)
      && $0 !== w.shade && $0 !== w.dropHighlight && $0 !== w.dragPreview && $0 !== w.insertionMark }
    let inner = w.panes.values.filter { !$0.isHidden }.flatMap { [$0.header, $0.content] }
    return chrome + inner + [w.bar.contentView] + w.canvas.subviews + Array(w.tabCells.values) + visibleChats().flatMap(parts)
  }

  private func parts(_ chat: Conversation) -> [NSView] {
    chat.subviews.filter { $0 !== chat.transcript } + chat.composer.subviews
  }

  // The panes that a new pane covers, and the edge from which it comes.
  private func arrivals(_ before: Before, _ flight: Flight) -> (pieces: [Flight.Piece], covered: Set<ObjectIdentifier>) {
    let w = workspace
    guard before.tab == w.tabs.active else { return ([], []) }
    var pieces = [Flight.Piece](), covered = Set<ObjectIdentifier>()
    for (pane, host) in w.panes where !before.visible.contains(pane) && !host.isHidden {
      let place = host.frame
      let old = w.panes.filter { before.visible.contains($0.key) && !$0.value.isHidden }.values.filter {
        flight.start[ObjectIdentifier($0)].map { $0.frame.intersection(place).width > 1 && $0.frame.intersection(place).height > 1 } == true
      }
      guard let near = old.first, let layer = host.layer else { continue }
      old.forEach { covered.insert(ObjectIdentifier($0)) }
      if place.minX >= near.frame.maxX - 1 {
        pieces.append(.init(layer: layer, offset: CGPoint(x: place.width, y: 0), growth: CGSize(width: -place.width, height: 0),
          fades: false, origin: CGPoint(x: place.width, y: 0)))
      } else if place.maxX <= near.frame.minX + 1 {
        pieces.append(.init(layer: layer, offset: .zero, growth: CGSize(width: -place.width, height: 0), fades: false))
      } else if place.minY >= near.frame.maxY - 1 {
        pieces.append(.init(layer: layer, offset: CGPoint(x: 0, y: place.height), growth: CGSize(width: 0, height: -place.height),
          fades: false, origin: CGPoint(x: 0, y: place.height)))
      } else {
        pieces.append(.init(layer: layer, offset: .zero, growth: CGSize(width: 0, height: -place.height), fades: false))
      }
      raise(host, 1.5, for: held ? 3600 : Motion.layoutDuration)
    }
    return (pieces, covered)
  }

  private func visibleChats() -> [Conversation] {
    workspace.panes.values.filter { !$0.isHidden }.compactMap { $0.content as? Conversation }
  }

  private func chatPlaces() -> [ObjectIdentifier: ChatPlace] {
    Dictionary(uniqueKeysWithValues: visibleChats().map { chat in
      (ObjectIdentifier(chat), ChatPlace(
        lane: Measures.chatColumn(in: chat.bounds.width, maximum: chat.transcript.style.column).minX,
        last: chat.transcript.lastLine, following: chat.transcript.following, fills: chat.transcript.fillsView))
    })
  }

  private func land(_ flight: Flight, _ before: Before) {
    let w = workspace
    var entering = [ObjectIdentifier: CGPoint]()
    let sidebar = !w.rail.isHidden && w.sidebarShown
    if sidebar && !before.sidebar { entering[ObjectIdentifier(w.rail)] = CGPoint(x: -w.rail.frame.width, y: 0) }
    if let panel = w.overlayInspector, flight.start[ObjectIdentifier(panel)] == nil {
      entering[ObjectIdentifier(panel)] = CGPoint(x: panel.frame.width, y: 0)
    }
    if before.tab == w.tabs.active {
      for (pane, host) in w.panes where !before.visible.contains(pane) { entering[ObjectIdentifier(host)] = .zero }
    } else {
      for host in w.panes.values { entering[ObjectIdentifier(host)] = .zero }
    }
    var leaving = w.canvas.subviews.compactMap { $0 as? PaneView }.filter(\.leaving)
    if before.tab != w.tabs.active, w.contentReady {
      for host in leaving {
        host.leaving = false
        host.removeFromSuperview()
      }
      leaving = []
    }
    let (arriving, covered) = arrivals(before, flight)
    let moving = visibleChats().filter { chat in
      before.chats[ObjectIdentifier(chat)] != nil && !w.panes.values.contains { $0.content === chat && covered.contains(ObjectIdentifier($0)) }
    }
    // What stands in a pane counts from the pane, so it travels only with a pane that was there before.
    let settled = w.panes.values.filter { host in
      if let chat = host.content as? Conversation { return !moving.contains { $0 === chat } }
      return flight.start[ObjectIdentifier(host.content)] == nil || covered.contains(ObjectIdentifier(host))
    }
    let resting = Set((visibleChats().filter { chat in !moving.contains { $0 === chat } }.flatMap(parts)
      + settled.flatMap { [$0.header, $0.content] }).map(ObjectIdentifier.init))
    // The bar may stay wide for names that still travel, but it never cuts a name while it grows.
    let widened = (flight.start[ObjectIdentifier(w.bar)]?.frame.width ?? 0) <= w.bar.frame.width
    let rigid = Set((w.tabCells.values.map { $0 as NSView } + w.panes.values.map(\.content) + (widened ? [w.bar, w.bar.contentView] : [])).map(ObjectIdentifier.init))
    flight.land(movers().filter { ($0 as? PaneView)?.leaving != true && !resting.contains(ObjectIdentifier($0)) },
      entering: entering, rigid: rigid, still: covered)
    arriving.forEach(flight.append)
    if sidebar != before.sidebarShown, let name = w.sidebarName.layer {
      flight.append(.init(layer: name, offset: CGPoint(x: w.rail.frame.width, y: 0), growth: .zero, fades: true, leaves: !sidebar))
    }
    for host in w.panes.values where !host.isHidden && !host.leaving {
      guard let old = flight.start[ObjectIdentifier(host)], let layer = host.layer, let surface = host.content.layer?.backgroundColor,
        old.frame.width > host.frame.width || old.frame.height > host.frame.height
      else { continue }
      Motion.keep(layer, "backgroundColor", surface, for: held ? 3600 : Motion.layoutDuration, key: "motion.surface")
    }
    w.liftTravelingTab(flight)
    for chat in moving {
      guard let old = before.chats[ObjectIdentifier(chat)], let layer = chat.transcript.layer else { continue }
      let lane = Measures.chatColumn(in: chat.bounds.width, maximum: chat.transcript.style.column).minX
      let rise = old.following && chat.transcript.following && (old.fills || chat.transcript.fillsView)
        ? old.last - chat.transcript.lastLine : 0
      if lane != old.lane || rise != 0 {
        flight.append(.init(layer: layer, offset: CGPoint(x: old.lane - lane, y: rise), growth: .zero, fades: false))
      }
    }
    sidebarLeaving = before.sidebar && !w.sidebarShown
    shadeLeaving = before.shade && !w.overlay
    raised = []
    let switched = before.tab != w.tabs.active
    for host in w.panes.values where !host.isHidden && !host.leaving {
      host.layer?.masksToBounds = true
      if before.visible.contains(where: { w.panes[$0] === host }) {
        raised.append(host)
        raise(host, 1, for: held ? 3600 : Motion.layoutDuration)
      }
    }
    for host in leaving where switched {
      raise(host, 2, for: 1)
      uncoverComposer(host)
    }
    settle(leaving, crossfading: switched)
  }

  // Both chats have the message field in one place. The old chat fades above it, so the field itself never leaves.
  private func uncoverComposer(_ host: PaneView) {
    guard let old = host.content as? Conversation, !old.isHero,
      let next = workspace.panes.values.first(where: { !$0.isHidden && !$0.leaving && $0.frame == host.frame })?.content as? Conversation,
      !next.isHero
    else { return }
    let top = min(old.convert(old.composer.bounds, from: old.composer).minY, next.convert(next.composer.bounds, from: next.composer).minY)
    let mask = CALayer()
    mask.backgroundColor = NSColor.black.cgColor
    mask.frame = CGRect(x: 0, y: 0, width: host.bounds.width, height: host.convert(CGPoint(x: 0, y: top), from: old).y)
    host.layer?.mask = mask
  }

  private func raise(_ view: NSView, _ level: CGFloat, for duration: CFTimeInterval = Motion.layoutDuration) {
    let animation = CABasicAnimation(keyPath: "zPosition")
    animation.fromValue = level
    animation.toValue = level
    animation.duration = duration
    view.layer?.add(animation, forKey: "motion.level")
  }

  private func play(_ flight: Flight, _ before: Before) {
    flight.play(from: share)
    glideTab(before)
    glideOutline(before)
    if before.shade != workspace.overlay, let layer = workspace.shade.layer {
      if workspace.overlay { Motion.fadeIn(workspace.shade) }
      else {
        let fade = Motion.appearance("opacity")
        fade.fromValue = 1
        fade.toValue = 0
        fade.duration = Motion.layoutDuration
        layer.add(fade, forKey: "motion.leave")
      }
    }
    FrameMeter.shared?.watch(Motion.layoutDuration)
  }

  private func glideTab(_ before: Before) {
    let w = workspace
    guard let id = w.tabs.active, let start = before.tabFrame, let cell = w.tabCells[id],
      start != cell.frame, !cell.isHidden, cell.layer?.animation(forKey: "motion.lift.surface") == nil, let layer = cell.layer, let strip = w.strip.layer, start.width > 0
    else { return }
    let shape = CALayer()
    shape.frame = cell.frame
    shape.backgroundColor = layer.backgroundColor
    shape.cornerRadius = layer.cornerRadius
    shape.borderColor = layer.borderColor
    shape.borderWidth = layer.borderWidth
    Motion.conceal(layer, ["backgroundColor", "borderColor"])
    Motion.glide(shape, in: strip, from: start)
  }

  private func glideOutline(_ before: Before) {
    let w = workspace
    guard before.tab == w.tabs.active, let start = before.outline, let end = outline(), start != end,
      let pane = w.selected, let edge = w.panes[pane]?.outlineLayer, let canvas = w.canvas.layer
    else { return }
    let shape = CALayer()
    shape.frame = end
    shape.backgroundColor = edge.backgroundColor
    shape.borderColor = edge.borderColor
    shape.borderWidth = edge.borderWidth
    shape.cornerRadius = edge.cornerRadius
    shape.zPosition = 3
    Motion.conceal(edge, ["opacity"])
    Motion.glide(shape, in: canvas, from: start, below: false)
  }

  private func settle(_ leaving: [PaneView], crossfading: Bool) {
    revision += 1
    let turn = revision
    Task { @MainActor [weak self, weak workspace] in
      while self?.held == true { try? await Task.sleep(for: .milliseconds(16)) }
      if crossfading {
        for _ in 0..<6 {
          guard let workspace, !workspace.contentReady else { break }
          try? await Task.sleep(for: .milliseconds(16))
        }
        for host in leaving where host.leaving {
          let fade = Motion.appearance("opacity")
          fade.fromValue = 1
          fade.toValue = 0
          fade.fillMode = .forwards
          fade.isRemovedOnCompletion = false
          host.layer?.add(fade, forKey: "motion.leave")
        }
        try? await Task.sleep(for: .seconds(Motion.fade))
      } else {
        try? await Task.sleep(for: .seconds(Motion.layoutDuration))
      }
      guard let workspace else { return }
      for host in leaving where host.leaving {
        host.leaving = false
        host.layer?.mask = nil
        host.layer?.removeAnimation(forKey: "motion.leave")
        host.layer?.removeAnimation(forKey: "motion.level")
        if let pane = host.pane, workspace.panes[pane] === host { workspace.needsLayout = true }
        else if host.superview === workspace.canvas { host.removeFromSuperview() }
      }
      guard let self, turn == revision else { return }
      if !held { finishChrome() }
    }
  }

  func finishChrome() {
    guard sidebarLeaving || shadeLeaving else { return }
    sidebarLeaving = false
    shadeLeaving = false
    workspace.needsLayout = true
  }
}

extension Workspace {
  var sidebarShown: Bool { overlay || !compact && tabs.sidebar }

  var contentReady: Bool {
    leaves.allSatisfy { pane in
      guard let host = panes[pane], !host.isHidden else { return true }
      if let chat = host.content as? Conversation { return chat.isHero || chat.transcript.receivedInitialSnapshot }
      if let terminal = host.content as? TerminalView { return terminal.hasPicture }
      return true
    }
  }
}
