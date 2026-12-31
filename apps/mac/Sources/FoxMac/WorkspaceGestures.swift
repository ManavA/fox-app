import AppKit
import FoxTerm

struct SwipeAxis {
  enum Axis { case undecided, horizontal, vertical }
  private(set) var axis = Axis.undecided
  private(set) var total = CGPoint.zero

  mutating func add(_ x: CGFloat, _ y: CGFloat) {
    total.x += x
    total.y += y
    if axis == .undecided, abs(total.x) + abs(total.y) >= 3 {
      axis = abs(total.x) > 1.7 * abs(total.y) ? .horizontal : .vertical
    }
  }
}

@MainActor final class WorkspaceGestures {
  enum Target { case sidebar, history }
  static let edge: CGFloat = 40
  static let commit: CGFloat = 0.35
  static let historyDistance: CGFloat = 90
  static let monitor = NSEvent.addLocalMonitorForEvents(matching: [.scrollWheel, .magnify]) { value in
    nonisolated(unsafe) let event = value
    let taken = MainActor.assumeIsolated {
      (event.window?.contentView as? Workspace)?.gestures.take(event) == true
    }
    return taken ? nil : event
  }
  unowned let workspace: Workspace
  private var swipe = SwipeAxis()
  private var target: Target?
  private var follows = false
  private var pinch: CGFloat?
  private var consumed = false

  init(_ workspace: Workspace) { self.workspace = workspace }

  private var available: Bool {
    let w = workspace
    return w.palette == nil && w.workspaceMenu == nil && w.dragSession == nil && w.window?.attachedSheet == nil
  }

  func take(_ event: NSEvent) -> Bool {
    if event.type == .magnify {
      return magnify(by: event.magnification, at: event.locationInWindow, phase: event.phase)
    }
    guard event.hasPreciseScrollingDeltas else { return false }
    if !event.momentumPhase.isEmpty { return consumed }
    guard event.modifierFlags.intersection([.shift, .command, .control, .option]).isEmpty else { return false }
    return scroll(x: event.scrollingDeltaX, y: event.scrollingDeltaY, at: event.locationInWindow, phase: event.phase)
  }

  func scroll(x: CGFloat, y: CGFloat, at point: NSPoint, phase: NSEvent.Phase) -> Bool {
    if phase.contains(.began) {
      swipe = SwipeAxis()
      follows = false
      consumed = false
      target = available ? target(at: point) : nil
    }
    guard let target else { return false }
    if phase.contains(.ended) || phase.contains(.cancelled) {
      finish(target, cancelled: phase.contains(.cancelled))
      self.target = nil
      return consumed
    }
    swipe.add(x, y)
    guard swipe.axis == .horizontal else {
      if swipe.axis == .vertical { self.target = nil }
      return false
    }
    move(target)
    if self.target == nil { return false }
    consumed = true
    return true
  }

  private func target(at point: NSPoint) -> Target? {
    let w = workspace
    let place = w.convert(point, from: nil)
    if !w.compact, place.x < (w.sidebarShown ? w.rail.frame.maxX : Self.edge) { return .sidebar }
    guard NSEvent.isSwipeTrackingFromScrollEventsEnabled, w.canvas.frame.contains(place) else { return nil }
    var view = w.hitTest(w.superview?.convert(point, from: nil) ?? point)
    while let current = view, current !== w {
      if current is TerminalView || current is Browser { return nil }
      if let scroll = current as? NSScrollView, let document = scroll.documentView,
        document.frame.width > scroll.contentView.bounds.width + 1 { return nil }
      view = current.superview
    }
    return .history
  }

  private func move(_ target: Target) {
    let w = workspace
    let x = swipe.total.x
    switch target {
    case .sidebar:
      if !follows {
        guard (x > 0) != w.sidebarShown else { self.target = nil; return }
        follows = true
        w.motion.grab { w.toggleSidebar() }
      }
      w.motion.drag(to: 1 - min(1, abs(x) / max(1, w.rail.frame.width)))
    case .history:
      guard w.canNavigateHistory(x > 0 ? -1 : 1) else {
        if !follows { self.target = nil }
        else { w.motion.shift(0) }
        return
      }
      follows = true
      w.motion.shift(x / (1 + abs(x) / 160))
    }
  }

  private func finish(_ target: Target, cancelled: Bool) {
    guard follows else { return }
    follows = false
    let w = workspace
    switch target {
    case .sidebar: w.motion.drop(finished: !cancelled && w.motion.remaining <= 1 - Self.commit) { w.toggleSidebar() }
    case .history:
      let direction = swipe.total.x > 0 ? -1 : 1
      let go = !cancelled && abs(swipe.total.x) >= Self.historyDistance && w.canNavigateHistory(direction)
      w.motion.releaseShift()
      if go { w.navigateHistory(direction) }
    }
  }

  func magnify(by amount: CGFloat, at point: NSPoint, phase: NSEvent.Phase) -> Bool {
    let w = workspace
    if phase.contains(.began) {
      pinch = available && w.leaves.count > 1 ? 0 : nil
      follows = false
    }
    guard let former = pinch else { return false }
    if phase.contains(.ended) || phase.contains(.cancelled) {
      pinch = nil
      guard follows else { return false }
      follows = false
      w.motion.drop(finished: !phase.contains(.cancelled) && w.motion.remaining <= 1 - Self.commit) { w.toggleZoom(w.selected) }
      return true
    }
    let total = former + amount
    pinch = total
    if !follows {
      let zoomed = w.effectiveZoom != nil && w.panes.values.filter { !$0.isHidden }.count == 1
      guard abs(total) > 0.02 else { return true }
      guard (total > 0) != zoomed, let pane = zoomed ? w.selected : w.pane(at: point)?.0 else { pinch = nil; return false }
      follows = true
      w.motion.grab { w.toggleZoom(pane) }
    }
    w.motion.drag(to: 1 - min(1, abs(total) / 0.5))
    return true
  }
}
