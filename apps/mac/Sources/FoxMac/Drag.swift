import AppKit
import FoxTerm
import FoxKit

extension Layout {
  func replacing(_ target: Pane, with other: Layout) -> Layout {
    switch self {
    case .pane(let p): return p == target ? other : self
    case .split(let id, let down, let ratio, let a, let b):
      return .split(
        id, down, ratio, a.replacing(target, with: other), b.replacing(target, with: other))
    }
  }
  func swapping(_ first: Pane, _ second: Pane) -> Layout {
    switch self {
    case .pane(let p): return .pane(p == first ? second : p == second ? first : p)
    case .split(let id, let down, let ratio, let a, let b):
      return .split(id, down, ratio, a.swapping(first, second), b.swapping(first, second))
    }
  }
}

enum PaneDrop: Equatable {
  case left, right, top, bottom, swap

  init(at point: NSPoint, in rect: NSRect) {
    let x = (point.x - rect.minX) / max(1, rect.width)
    let y = (point.y - rect.minY) / max(1, rect.height)
    let edges: [(Self, CGFloat)] = [(.left, x), (.right, 1 - x), (.top, y), (.bottom, 1 - y)]
    let closest = edges.min { $0.1 < $1.1 }
    self = closest.flatMap { $0.1 < 0.33 ? $0.0 : nil } ?? .swap
  }

  func preview(in rect: NSRect) -> NSRect {
    switch self {
    case .left, .right:
      let left = floor(rect.width / 2)
      return self == .left
        ? NSRect(x: rect.minX, y: rect.minY, width: left, height: rect.height)
        : NSRect(x: rect.minX + left, y: rect.minY, width: rect.width - left, height: rect.height)
    case .top, .bottom:
      let top = floor(rect.height / 2)
      return self == .top
        ? NSRect(x: rect.minX, y: rect.minY, width: rect.width, height: top)
        : NSRect(x: rect.minX, y: rect.minY + top, width: rect.width, height: rect.height - top)
    case .swap: return rect.insetBy(dx: floor(rect.width * 0.22), dy: floor(rect.height * 0.22))
    }
  }

  func placing(_ moved: Layout, at target: Pane) -> Layout {
    splitting(moved, beside: .pane(target))
  }

  func splitting(_ moved: Layout, beside remaining: Layout) -> Layout {
    let before = self == .left || self == .top
    return .split(
      UUID(), self == .top || self == .bottom, 0.5,
      before ? moved : remaining, before ? remaining : moved)
  }
}

enum WorkspaceDrop: Equatable {
  case reorder, insert(Int), pane(String, Pane, PaneDrop), dock(Pane), window
  case visit, origin, refused(String)

  var isTarget: Bool {
    switch self {
    case .origin, .refused: false
    default: true
    }
  }
}

/// Something that has no pane in this window yet. `open` gives it a tab of its own.
struct DragSource {
  let title: String
  let symbol: String
  var pane: Pane?
  var count = 1
  var blocked: String?
  let open: @MainActor () -> String?
}

final class DragDecoration: Surface {
  override func hitTest(_ point: NSPoint) -> NSView? { nil }
}

@MainActor final class WorkspaceDrag {
  nonisolated static let middle = NSPoint(x: 24, y: 13)
  let tab: String
  let pane: Pane?
  let source: DragSource?
  let before: PaneArrangement
  /// The system draws the picture of a drag that began in a list.
  var pictured = false
  /// The pointer belongs to a drag of another window.
  var visiting = false
  weak var guest: Workspace?
  var held: NSEvent?
  let start: NSPoint
  /// The point of the label that stays under the pointer.
  let grab: NSPoint
  let width: CGFloat
  let offset: CGFloat
  var order: [String]
  var point: NSPoint
  var moving = false
  var inStrip = false
  var drop: WorkspaceDrop?
  var dwell: (tab: String, since: TimeInterval)?
  var timer: Timer?

  init(tab: String, pane: Pane?, source: DragSource? = nil, before: PaneArrangement, point: NSPoint,
    grab: NSPoint, width: CGFloat, offset: CGFloat, order: [String]
  ) {
    self.tab = tab
    self.pane = pane
    self.source = source
    self.before = before
    start = point
    self.grab = grab
    self.point = point
    self.width = width
    self.offset = offset
    self.order = order
  }
}

extension Workspace {
  static let workspaceEvents = NSEvent.addLocalMonitorForEvents(
    matching: [.leftMouseDown, .leftMouseDragged, .leftMouseUp, .rightMouseDown, .otherMouseUp, .keyDown]) {
      value in
      // AppKit delivers local event monitors on the main thread.
      nonisolated(unsafe) let event = value
      let handled = MainActor.assumeIsolated {
        (event.window?.contentView as? Workspace).map { $0.route(event) == nil } ?? false
      }
      return handled ? nil : event
    }

  func route(_ event: NSEvent) -> NSEvent? {
    if event.type == .leftMouseDown || event.type == .keyDown && event.keyCode == 48 {
      // AppKit moves focus after the monitor returns the event.
      Task { [weak self] in self?.focused?.updateStopHint() }
    }
    if let viewer = PictureViewer.shown(in: window) {
      if event.type == .keyDown {
        let flags = event.modifierFlags.intersection([.control, .shift, .command, .option])
        if event.keyCode == 53, flags.isEmpty {
          viewer.dismiss()
          return nil
        }
        if event.keyCode == 48, flags == .control || flags == [.control, .shift] { return nil }
      }
      return event
    }
    if event.type == .leftMouseDragged || event.type == .leftMouseUp {
      guard let drag = dragSession, !drag.pictured else { return event }
      if event.type == .leftMouseDragged {
        trackDrag(at: event.locationInWindow)
        return nil
      }
      if let held = drag.held, !drag.moving {
        clearDrag(drag)
        NSApp.postEvent(event, atStart: true)
        window?.sendEvent(held)
        return nil
      }
      endDrag(at: event.locationInWindow)
      return nil
    }
    if let picker = subviews.compactMap({ $0 as? ModelPickerOverlay }).last {
      if picker.route(event) { return nil }
      if picker.isShown { return event }
    }
    if let workspaceMenu {
      if event.type == .keyDown {
        if event.keyCode == 53 { workspaceMenu.dismiss(); return nil }
        return event
      }
      if !workspaceMenu.bounds.contains(workspaceMenu.convert(event.locationInWindow, from: nil)) {
        let toggle = event.type == .leftMouseDown && workspaceMenu.dismissalTrigger.map {
          !$0.isHiddenOrHasHiddenAncestor && $0.bounds.contains($0.convert(event.locationInWindow, from: nil))
        } == true
        workspaceMenu.dismiss()
        if toggle { return nil }
      } else {
        return event
      }
    }
    if event.type == .keyDown {
      if event.keyCode == 53, dragSession != nil {
        cancelDrag()
        return nil
      }
      if takesMoveUndo(event) { return nil }
      let flags = event.modifierFlags.intersection([.control, .shift, .command, .option])
      let switchesTab = event.keyCode == 48 && (flags == .control || flags == [.control, .shift])
      if !switchesTab, (window?.firstResponder as? TerminalView)?.takesKey(event) == true { return event }
      if event.characters == "+", (flags == .command || flags == [.command, .shift]),
        window?.attachedSheet == nil
      {
        performCommand("Larger Text")
        return nil
      }
      if event.keyCode == 53, sidebar.isRenaming || tabCells.values.contains(where: \.isEditingName)
        || panes.values.contains(where: { ($0.content as? TerminalView)?.isEditingMessage == true })
      {
        return event
      }
      if event.keyCode == 53, flags.isEmpty, handleEscape() { return nil }
      if switchesTab, palette == nil, window?.attachedSheet == nil
      {
        let step = flags.contains(.shift) ? -1 : 1
        if tabs.ids.count == 1 && leaves.count > 1 {
          cycle(step)
        } else {
          cycleTab(step)
        }
        return nil
      }
    } else if event.type == .otherMouseUp {
      let point = convert(event.locationInWindow, from: nil)
      if event.buttonNumber == 2, !bar.isHidden, bar.frame.contains(point),
        let tab = tabs.ids.first(where: { id in
          guard let cell = tabCells[id], !cell.isHidden else { return false }
          return cell.bounds.contains(cell.convert(event.locationInWindow, from: nil))
        })
      {
        close(tab)
        return nil
      }
    } else if palette == nil && !overlay, page == nil, usageSheet == nil, let (pane, host) = pane(at: event.locationInWindow) {
      let inDivider = handles.values.contains {
        $0.frame.contains(canvas.convert(event.locationInWindow, from: nil))
      }
      if !inDivider, event.type == .leftMouseDown, usesWorkspaceTabs, let tab = tabs.active,
        event.modifierFlags.intersection([.command, .shift, .option, .control]) == .command, workspaceMenu == nil
      {
        focus(pane, takingResponder: false, markRead: pane != selected)
        beginDrag(tab: tab, pane: pane, at: event.locationInWindow)
        dragSession?.held = event
        return nil
      }
      if !inDivider {
        let hit = host.hitTest(canvas.convert(event.locationInWindow, from: nil))
        if event.type == .leftMouseDown, hit?.acceptsFirstResponder != true, !(hit is NSControl) {
          focus(pane, markRead: pane != selected)
        } else {
          focus(pane, takingResponder: false, markRead: pane != selected)
        }
      }
    }
    return event
  }

  func pane(at point: NSPoint) -> (Pane, PaneView)? {
    guard !canvas.isHidden, canvas.bounds.contains(canvas.convert(point, from: nil)) else { return nil }
    return panes.first {
      !$0.value.isHidden && $0.value.bounds.contains($0.value.convert(point, from: nil))
    }
  }

  func beginDrag(tab: String, pane: Pane?, at point: NSPoint) {
    guard usesWorkspaceTabs else { return }
    cancelDrag()
    let offset = strip.convert(point, from: nil).x - (tabCells[tab]?.frame.minX ?? 0)
    let held: NSView? = pane == nil ? tabCells[tab] : pane.flatMap { panes[$0]?.header }
    let grab = held.flatMap { view -> NSPoint? in
      let place = view.convert(point, from: nil)
      return view.bounds.contains(place) ? place : nil
    }
    dragSession = WorkspaceDrag(
      tab: tab, pane: pane, before: tabs.arrangement, point: point, grab: grab ?? WorkspaceDrag.middle, width: tabExtent(tab),
      offset: offset, order: tabs.ids)
  }

  func beginDrag(_ source: DragSource, at point: NSPoint, grab: NSPoint = WorkspaceDrag.middle) {
    if let pane = source.pane, let tab = tabs.containing(pane) {
      beginDrag(tab: tab, pane: pane, at: point)
      return
    }
    guard usesWorkspaceTabs else { return }
    cancelDrag()
    dragSession = WorkspaceDrag(tab: "", pane: nil, source: source, before: tabs.arrangement, point: point,
      grab: grab, width: tabWidth, offset: 0, order: tabs.ids)
  }

  func dragSource(chat id: String) -> DragSource? {
    guard shell.chats.contains(where: { $0.id == id }) || drafts[id]?.newChat != nil else { return nil }
    let pane = Pane.chat(id)
    return DragSource(title: paneTitle(pane), symbol: pane.symbol, pane: pane) { [weak self] in
      guard let self else { return nil }
      if let owner, let other = owner.holder(of: pane, besides: self), let tab = other.tabs.containing(pane) {
        let moved = owner.transfer(tab, pane, from: other, to: self)
        other.owner?.closeWhenEmpty()
        return moved
      }
      open(id)
      return tabs.containing(pane)
    }
  }

  func dragSource(project id: String) -> DragSource? {
    guard let project = shell.projects.first(where: { $0.id == id }) else { return nil }
    return DragSource(title: NativeStrings.text("New chat") + " · " + project.name, symbol: "square.and.pencil") { [weak self] in
      guard let self else { return nil }
      newChat(id)
      return tabs.active
    }
  }

  private func startMoving(_ drag: WorkspaceDrag) {
    drag.moving = true
    Pointer.carries = true
    settlePointer()
    if !drag.pictured { window?.disableCursorRects() }
    if let pane = drag.pane { panes[pane]?.content.alphaValue = 0.45 }
    if !compactTabs.isHidden {
      tabSizes.removeAll()
      needsLayout = true
      layoutSubtreeIfNeeded()
    }
    if drag.pane == nil, let cell = tabCells[drag.tab] { strip.raise(cell) }
    let timer = Timer(timeInterval: 1.0 / 60, repeats: true) { [weak self, weak drag] timer in
      let running = MainActor.assumeIsolated {
        guard let self, let drag, self.dragSession === drag else { return false }
        if self.scrollDuringDrag(drag) || drag.dwell != nil { self.trackDrag(at: drag.point) }
        return true
      }
      if !running { timer.invalidate() }
    }
    drag.timer = timer
    RunLoop.main.add(timer, forMode: .common)
    RunLoop.main.add(timer, forMode: .eventTracking)
  }

  func trackDrag(at point: NSPoint, now: TimeInterval = ProcessInfo.processInfo.systemUptime) {
    guard let drag = dragSession else { return }
    drag.point = point
    if !drag.moving {
      guard drag.pictured || drag.visiting || hypot(point.x - drag.start.x, point.y - drag.start.y) >= 4 else { return }
      startMoving(drag)
    }
    let local = convert(point, from: nil)
    let wholeTab = drag.pane == nil && drag.source == nil
    let stripHit = header.frame.contains(local) && bar.frame.insetBy(dx: -24, dy: -8).contains(local)
    let documentX = strip.convert(point, from: nil).x
    let wasInStrip = drag.inStrip
    drag.inStrip = wholeTab && stripHit && bounds.contains(local)
    let previous = drag.drop
    if bounds.contains(local) { leaveNeighbor(drag) }
    drag.drop = .refused(NativeStrings.text("Not here"))
    if !bounds.contains(local) {
      if visitNeighbor(drag, at: point) { drag.drop = .visit } else if canLeave(drag) { drag.drop = .window }
    } else if page != nil || usageSheet != nil {
      drag.dwell = nil
    } else if drag.inStrip, let index = drag.order.firstIndex(of: drag.tab) {
      let center = documentX - drag.offset + (drag.width - 2) / 2
      var destination = index
      while destination > 0 && center < tabBoundary(destination - 1, order: drag.order) + tabExtent(drag.order[destination - 1]) / 2 {
        destination -= 1
      }
      while destination + 1 < drag.order.count
        && center > tabBoundary(destination + 1, order: drag.order) + tabExtent(drag.order[destination + 1]) / 2
      {
        destination += 1
      }
      if index != destination {
        drag.order.remove(at: index)
        drag.order.insert(drag.tab, at: destination)
      }
      drag.drop = .reorder
      placeTabs(animated: index != destination)
    } else if !wholeTab, header.frame.minY <= local.y && local.y < header.frame.maxY,
      local.x >= bar.frame.minX - 10 && local.x <= split.frame.minX
    {
      let index = tabAt(documentX, order: tabs.ids)
      let place = tabAt(documentX, order: tabs.ids, byMidpoint: true)
      drag.drop = staysAlone(drag, at: place) ? .origin : .insert(place)
      if bar.frame.contains(local), tabs.ids.indices.contains(index), tabs.ids[index] != tabs.active {
        let id = tabs.ids[index]
        if drag.dwell?.tab != id { drag.dwell = (id, now) }
        if let dwell = drag.dwell, now - dwell.since >= 0.5 {
          drag.dwell = nil
          selectTab(id)
          layoutSubtreeIfNeeded()
        }
      } else {
        drag.dwell = nil
      }
    } else if terminalDocks.values.contains(where: { $0.acceptsPaneDrop(at: point) }),
      let pane = drag.pane ?? drag.source?.pane, pane.terminalRef != nil
    {
      drag.drop = .dock(pane)
    } else if canvas.frame.contains(local) {
      if wholeTab, wasInStrip || previous == nil, tabs.active == drag.tab, let index = tabs.ids.firstIndex(of: drag.tab),
        let other = tabs.ids.indices.contains(index - 1) ? tabs.ids[index - 1] : tabs.ids.dropFirst(index + 1).first
      {
        selectTab(other)
        layoutSubtreeIfNeeded()
      }
      if let id = tabs.active, let (target, view) = pane(at: point) {
        let side = PaneDrop(at: view.convert(point, from: nil), in: view.bounds)
        drag.drop = placement(drag, in: id, at: target, on: side)
      }
    }
    if let reason = drag.source?.blocked { drag.drop = .refused(reason) }
    if !bar.frame.contains(local) { drag.dwell = nil }
    if !drag.inStrip && previous == .reorder { placeTabs(animated: true) }
    if !drag.inStrip, previous == nil { placeTabs() }
    drawDrop(drag, local: local)
    guard !drag.pictured else { return }
    if case .refused = drag.drop { NSCursor.operationNotAllowed.set() } else { NSCursor.closedHand.set() }
  }

  private func canLeave(_ drag: WorkspaceDrag) -> Bool {
    owner != nil && !drag.pictured && !drag.visiting
  }

  private func staysAlone(_ drag: WorkspaceDrag, at index: Int) -> Bool {
    guard let pane = drag.pane, tabs.layouts[drag.tab]?.leaves == [pane],
      let old = tabs.ids.firstIndex(of: drag.tab) else { return false }
    return index == old || index == old + 1
  }

  private func scrollDuringDrag(_ drag: WorkspaceDrag) -> Bool {
    let local = convert(drag.point, from: nil)
    guard bounds.contains(local), bar.frame.insetBy(dx: -24, dy: -12).contains(local) else {
      return false
    }
    let edge: CGFloat = 26
    let left = local.x - bar.frame.minX
    let right = bar.frame.maxX - local.x
    let speed =
      left < edge
      ? -min(14, (edge - left) * 0.42)
      : right < edge ? min(14, (edge - right) * 0.42) : 0
    let clip = bar.contentView
    let limit = max(0, strip.frame.width - clip.bounds.width)
    let x = min(limit, max(0, clip.bounds.minX + speed))
    guard x != clip.bounds.minX else { return false }
    clip.scroll(to: NSPoint(x: x, y: 0))
    bar.reflectScrolledClipView(clip)
    return true
  }

  private func drawDrop(_ drag: WorkspaceDrag, local: NSPoint) {
    insertionMark.isHidden = true
    var note: String?
    if case .refused(let reason) = drag.drop { note = reason }
    dragPreview.isHidden = drag.inStrip || drag.drop == .visit || (drag.pictured && note == nil)
    if !dragPreview.isHidden {
      let pane = drag.pane ?? tabs.focused(in: drag.tab)
      let picture = s.dragPicture(drag.pictured ? "" : drag.source?.title ?? pane.map(paneTitle) ?? "Tab",
        symbol: drag.pictured ? nil : drag.source?.symbol ?? pane?.symbol, note: note)
      let view = dragPreview.subviews.first as? NSImageView ?? NSImageView()
      view.image = picture
      view.setAccessibilityLabel(note)
      let size = picture.size
      dragPreview.put(view, 0, 0, size.width, size.height)
      dragPreview.paint(.clear)
      dragPreview.layer?.zPosition = 5
      dragPreview.layer?.shadowOpacity = s.dark ? 0.45 : 0.18
      dragPreview.layer?.shadowRadius = 10
      dragPreview.layer?.shadowOffset = CGSize(width: 0, height: 3)
      let place = drag.pictured ? NSPoint(x: local.x + 12, y: local.y + 26) : NSPoint(
        x: local.x - min(max(6, drag.grab.x), size.width - 6), y: local.y - min(max(4, drag.grab.y), size.height - 4))
      put(dragPreview, min(bounds.width - size.width, max(0, place.x)),
        max(0, min(bounds.height - size.height, place.y)), size.width, size.height)
    }
    var place: NSRect?
    var words = ""
    switch drag.drop {
    case .pane(_, let target, let side):
      if let host = panes[target] {
        place = convert(side.preview(in: host.frame), from: canvas).insetBy(dx: 4, dy: 4)
        if side == .swap { words = NativeStrings.text(drag.source == nil ? "Change places" : "Open here") }
      }
    case .dock(let pane):
      place = terminalDocks.values.lazy.compactMap { $0.dropFrame(for: pane, at: drag.point, in: self) }.first
    case .reorder, .insert:
      let index: Int
      let order: [String]
      if case .insert(let destination) = drag.drop {
        index = destination
        order = tabs.ids
      } else if let destination = drag.order.firstIndex(of: drag.tab) {
        index = destination
        order = drag.order
      } else { break }
      let boundary = convert(NSPoint(x: tabBoundary(index, order: order), y: 0), from: strip).x
      let x = min(bar.frame.maxX, max(bar.frame.minX, boundary))
      insertionMark.paint(s.accent, s.corner(1))
      insertionMark.layer?.zPosition = 5
      insertionMark.isHidden = false
      put(insertionMark, x - 1, bar.frame.minY, 2, bar.frame.height)
    default: break
    }
    if let place { showDrop(place, words) } else { dropHighlight.isHidden = true }
  }

  private func showDrop(_ rect: NSRect, _ words: String) {
    let label = dropHighlight.subviews.first as? NSTextField ?? s.label("", -1, s.text, .medium)
    label.stringValue = words
    label.isHidden = words.isEmpty
    label.alignment = .center
    label.textColor = s.text
    dropHighlight.paint(s.accent.withAlphaComponent(0.24), s.corner(8), s.accent)
    dropHighlight.layer?.borderWidth = 2
    dropHighlight.layer?.zPosition = 4
    let wasShown = dropHighlight.superview === self && !dropHighlight.isHidden
    dropHighlight.isHidden = false
    guard !wasShown || dropHighlight.frame != rect else { return }
    let flight = wasShown ? Flight([dropHighlight]) : nil
    put(dropHighlight, rect.minX, rect.minY, rect.width, rect.height)
    dropHighlight.put(label, 4, floor(rect.height / 2 - 10), max(0, rect.width - 8), 20)
    guard Motion.runs(in: self) else { return }
    if let flight {
      flight.land([dropHighlight])
      flight.play()
    } else { Motion.fadeIn(dropHighlight) }
  }

  private func clearDrag(_ drag: WorkspaceDrag) {
    drag.timer?.invalidate()
    if drag.moving, !drag.pictured {
      window?.enableCursorRects()
      window?.resetCursorRects()
      NSCursor.arrow.set()
    }
    if let pane = drag.pane { (panes[pane] ?? parked[pane])?.content.alphaValue = 1 }
    dragSession = nil
    if drag.moving {
      Pointer.carries = false
      pointerSettles = true
      needsLayout = true
    }
    dropHighlight.removeFromSuperview()
    dragPreview.removeFromSuperview()
    insertionMark.removeFromSuperview()
    tabCells[drag.tab]?.button.highlight(false)
  }

  func returnHome(_ drag: WorkspaceDrag) {
    guard let home = drag.before.active, home != tabs.active, tabs.layouts[home] != nil else { return }
    selectTab(home)
  }

  func cancelDrag() {
    guard let drag = dragSession else { return }
    leaveNeighbor(drag)
    clearDrag(drag)
    returnHome(drag)
    placeTabs(animated: drag.moving)
    revealActiveTab()
  }

  func endDrag(at point: NSPoint) {
    guard let drag = dragSession else { return }
    if drag.moving { trackDrag(at: point) }
    clearDrag(drag)
    if drag.drop != .reorder { placeTabs() }
    revealActiveTab()
    guard drag.moving else {
      if let pane = drag.pane { focus(pane) } else if drag.source == nil { selectTab(drag.tab) }
      return
    }
    guard let drop = drag.drop, drop.isTarget else { returnHome(drag); return }
    if drop == .visit { finishVisit(drag, at: point); return }
    if case .dock(let pane) = drop {
      let dock = terminalDocks.values.first { $0.acceptsPaneDrop(at: point) }
      recordMove(from: drag.before) { dock?.finishDrag(pane, at: point) }
      return
    }
    let shown = tabs.active
    var tab = drag.tab
    if let source = drag.source {
      guard let opened = source.open(), tabs.layouts[opened] != nil else { returnHome(drag); return }
      tab = opened
    }
    guard let source = tabs.layouts[tab] else { return }
    let moved = drag.pane.map(Layout.pane) ?? source
    switch drop {
    case .reorder:
      recordMove(from: drag.before) {
        if drag.order == tabs.ids { selectTab(tab) }
        if let index = drag.order.firstIndex(of: tab) { tabs.move(tab, to: index) }
        rebuildStrip()
        placeTabs(animated: true)
        changed?()
      }
    case .insert(let index):
      recordMove(from: drag.before) {
        if drag.source != nil {
          tabs.move(tab, to: index)
          rebuildStrip()
          changed?()
        } else { separate(tab, drag.pane, at: index) }
      }
    case .pane(let id, let target, let side):
      recordMove(from: drag.before) {
        if tabs.active != shown, let shown, tabs.layouts[shown] != nil { tabs.active = shown }
        merge(tab, drag.pane, moved, id, target, side)
      }
    case .window:
      if let window { owner?.detach(tab, drag.pane, at: window.convertPoint(toScreen: point)) }
      if drag.source != nil { returnHome(drag) }
    default: break
    }
  }

  private func placement(_ drag: WorkspaceDrag, in dest: String, at target: Pane, on side: PaneDrop) -> WorkspaceDrop {
    guard let original = tabs.layouts[dest] else { return .refused(NativeStrings.text("Not here")) }
    let moved = drag.pane.map { [$0] } ?? tabs.layouts[drag.tab]?.leaves ?? []
    guard !moved.contains(target) else { return .origin }
    let rest = original.leaves.filter { !moved.contains($0) && (side != .swap || $0 != target) }
    let arriving = drag.source?.count ?? moved.count
    guard rest.count + arriving <= Layout.limit else {
      return .refused(String(format: NativeStrings.text("%d panes is the most"), Layout.limit))
    }
    if side != .swap, drag.tab == dest, let pane = drag.pane,
      let next = original.removing(pane)?.replacing(target, with: side.placing(.pane(pane), at: target)),
      next.shape == original.shape
    {
      return .origin
    }
    return .pane(dest, target, side)
  }

  func merge(
    _ source: String, _ pane: Pane?, _ moved: Layout, _ dest: String, _ target: Pane,
    _ side: PaneDrop
  ) {
    guard !moved.leaves.contains(target), let original = tabs.layouts[dest] else { return }
    motion.begin()
    defer { motion.end() }
    let previous = tabs.active
    let former = previous.flatMap(tabSubject)
    let selected = pane ?? tabs.focused(in: source) ?? moved.leaves.first
    if side == .swap {
      if source == dest {
        guard let pane else { return }
        tabs.replace(dest, with: original.swapping(pane, target))
      } else {
        guard let sourceTree = tabs.layouts[source], !sourceTree.leaves.contains(target),
          Set(original.leaves).isDisjoint(with: moved.leaves),
          original.leaves.count - 1 + moved.leaves.count <= Layout.limit
        else { return }
        let replacement =
          pane.map { sourceTree.replacing($0, with: .pane(target)) } ?? .pane(target)
        let focusReplaced = pane == nil || tabs.focused(in: source) == pane
        tabs.replace(source, with: replacement)
        if focusReplaced { tabs.remember(target, in: source) }
        tabs.replace(dest, with: original.replacing(target, with: moved))
      }
    } else {
      let tree = source == dest ? pane.flatMap { original.removing($0) } : original
      guard let tree, tree.leaves.count + moved.leaves.count <= Layout.limit,
        Set(tree.leaves).isDisjoint(with: moved.leaves)
      else { return }
      if source != dest { extract(source, pane) }
      tabs.replace(dest, with: tree.replacing(target, with: side.placing(moved, at: target)))
    }
    tabs.active = dest
    if let selected { tabs.remember(selected, in: dest) }
    zoomed = nil
    displayTab()
    commitTabVisit(from: former, in: previous)
    focus(selected)
  }

  func arrangePanes(_ tree: Layout) {
    guard let id = tabs.active, tree != tabs.layout else { return }
    let before = tabs.arrangement
    let moves = Set(tree.leaves) == Set(leaves)
    defer { if moves { recordMove(from: before) {} } }
    motion.begin()
    defer { motion.end() }
    tabs.replace(id, with: tree)
    zoomed = nil
    displayTab()
    focus(selected)
    changed?()
  }

  func extract(_ source: String, _ pane: Pane?) {
    if let pane, let rest = tabs.layouts[source]?.removing(pane) {
      tabs.replace(source, with: rest)
    } else {
      tabs.close(source)
    }
  }

  func separate(_ tab: String, _ pane: Pane?, at index: Int? = nil) {
    guard usesWorkspaceTabs else { return }
    guard let pane, let tree = tabs.layouts[tab] else { return }
    if tree.leaves.count == 1 {
      guard let index, let old = tabs.ids.firstIndex(of: tab) else { return }
      tabs.move(tab, to: index - (index > old ? 1 : 0))
      rebuildStrip()
      changed?()
      return
    }
    motion.begin()
    defer { motion.end() }
    extract(tab, pane)
    tabs.insert(.pane(pane), at: index)
    zoomed = nil
    displayTab()
    focus(pane)
  }
}

extension Application: NSWindowDelegate {
  var root: Application { parent ?? self }
  func windowDidMove(_ notification: Notification) { parent?.scheduleSave() }
  func windowDidResize(_ notification: Notification) { parent?.scheduleSave() }
  func windowDidBecomeKey(_ notification: Notification) {
    installMenus()
    workspace.returnKeys()
    workspace.readFrontChat()
    root.attention.refresh()
  }
  func windowDidResignKey(_ notification: Notification) {
    workspace.cancelDrag()
    workspace.workspaceMenu?.dismiss(restoreFocus: false)
    root.attention.refresh()
  }
  /// Only a person's close asks this, not the end of the app or a change of computer.
  func windowShouldClose(_ sender: NSWindow) -> Bool {
    bringTabsHome()
    return true
  }
  func windowWillClose(_ notification: Notification) {
    guard let parent else { return }
    parent.workspace.drafts.merge(workspace.drafts) { original, _ in original }
    parent.workspace.tabs.includeClosed(workspace.tabs)
    parent.children.removeAll { $0 === self }
    parent.scheduleSave()
  }
  func detach(_ tab: String, _ pane: Pane?, at point: NSPoint? = nil) {
    let w = workspace
    guard let tree = w.tabs.layouts[tab] else { return }
    let moved = pane.map(Layout.pane) ?? tree
    var saved = SavedWorkspace(w)
    saved.frame = nil
    saved.tabs = Tabs()
    saved.tabs.sidebar = false
    let newID = pane == nil ? tab : UUID().uuidString
    saved.tabs.insert(moved, id: newID, focused: pane ?? w.tabs.focused(in: tab))
    saved.tabs.draftTitles = w.tabs.draftTitles
    saved.tabs.markedUnread = w.tabs.markedUnread
    saved.tabs.mutedTerminals = w.tabs.mutedTerminals
    saved.tabs.unreadTabSubjects[newID] = w.tabs.unreadTabSubjects[tab]
    saved.tabs.terminalListPinned = w.tabs.terminalListPinned
    saved.tabs.dockWidths = w.tabs.dockWidths
    saved.tabs.changesDiffOptions = w.tabs.changesDiffOptions
    saved.tabs.comparisonRefs = w.tabs.comparisonRefs
    saved.tabs.pageAddresses = w.tabs.pageAddresses.filter { moved.leaves.contains($0.key) }
    saved.tabs.outputItems = w.tabs.outputItems.filter { moved.leaves.contains($0.key) }
    saved.tabs.confirmTerminalClose = w.tabs.confirmTerminalClose
    saved.tabs.confirmTerminalPaste = w.tabs.confirmTerminalPaste
    saved.tabs.terminalLaunchFailures = w.tabs.terminalLaunchFailures.filter { moved.leaves.contains($0.key) }
    for key in saved.tabs.terminalLaunchFailures.keys { w.tabs.terminalLaunchFailures[key] = nil }
    if pane == nil {
      saved.tabs.hiddenTerminalLayouts[newID] = w.tabs.hiddenTerminalLayouts[tab]
      saved.tabs.hiddenTerminalFocus[newID] = w.tabs.hiddenTerminalFocus[tab]
      if w.tabs.hiddenStandaloneTerminals.contains(tab) { saved.tabs.hiddenStandaloneTerminals.insert(newID) }
    }
    let ids = Set(moved.leaves.compactMap(\.chatID))
    saved.drafts = saved.drafts.filter { ids.contains($0.key) }
    var transferred = [Pane: PaneView]()
    for leaf in moved.leaves {
      if let host = w.panes.removeValue(forKey: leaf) ?? w.parked.removeValue(forKey: leaf) {
        host.removeFromSuperview()
        transferred[leaf] = host
      }
    }
    w.extract(tab, pane)
    root.workspace.drafts.merge(w.drafts) { original, _ in original }
    w.displayTab()
    // Several panes stay beside each other only in a window as wide as the one they come from.
    let size = moved.leaves.count > 1 ? main.contentRect(forFrameRect: main.frame).size : nil
    var corner = point ?? NSPoint(x: main.frame.minX + 28, y: main.frame.maxY - 28)
    if point == nil {
      let corners = ([root] + root.children).map { NSPoint(x: $0.main.frame.minX, y: $0.main.frame.maxY) }
      let limit = (main.screen ?? NSScreen.main)?.visibleFrame
      while corners.contains(corner) {
        let next = NSPoint(x: corner.x + 28, y: corner.y - 28)
        if let limit, next.x > limit.maxX - 96 || next.y < limit.minY + 96 { break }
        corner = next
      }
    }
    root.spawn(saved, corner, size: size, transferring: transferred)
    w.showDraftWithoutTabs()
  }

  /// A window of its own with a new chat, beside the one it was asked from.
  func newWindow(from w: Workspace) {
    var saved = SavedWorkspace(w)
    (saved.windows, saved.frame, saved.tabs, saved.drafts) = (nil, nil, Tabs(), [:])
    saved.tabs.sidebar = w.tabs.sidebar
    saved.tabs.sideWidth = w.tabs.sideWidth
    saved.tabs.projectOrder = w.tabs.projectOrder
    let corner = NSPoint(x: main.frame.minX + 28, y: main.frame.maxY - 28)
    let child = root.spawn(saved, corner, size: main.contentRect(forFrameRect: main.frame).size)
    child.workspace.newChat(w.current?.projectID)
  }

  @discardableResult
  func spawn(_ saved: SavedWorkspace, _ point: NSPoint?, size: NSSize? = nil, transferring: [Pane: PaneView] = [:]) -> Application {
    let child = Application(server: workspace.server, live: workspace.live)
    children.append(child)
    child.parent = self
    child.disconnect = disconnect
    let w = child.workspace
    w.apply(workspace.p)
    w.sharedKeybindings = workspace.sharedKeybindings
    w.commands = child.catalog()
    saved.restore(w)
    w.drafts.merge(workspace.drafts) { _, shared in shared }
    w.tabs = saved.tabs
    for (pane, host) in transferring {
      w.bindPane(host, to: pane)
      w.parked[pane] = host
    }
    sync(child)
    w.focus(w.selected, markRead: false)
    if saved.frame == nil {
      var size = size ?? (w.isTerminalWindow ? Measures.poppedTerminal : Measures.poppedWindow)
      if let room = (main.screen ?? NSScreen.main)?.visibleFrame.size {
        size = NSSize(width: min(size.width, room.width), height: min(size.height, room.height))
      }
      child.main.setContentSize(size)
    }
    child.main.center()
    if let frame = saved.frame { child.main.setFrame(from: frame) }
    if let point {
      child.main.setFrameTopLeftPoint(point)
      if size != nil, let room = (main.screen ?? NSScreen.main)?.visibleFrame {
        let frame = child.main.frame
        child.main.setFrameOrigin(NSPoint(x: max(room.minX, min(frame.minX, room.maxX - frame.width)),
          y: max(room.minY, min(frame.minY, room.maxY - frame.height))))
      }
    }
    if workspace.live { child.main.makeKeyAndOrderFront(nil) }
    w.changed?()
    scheduleSave()
    return child
  }
  func sync(_ child: Application) {
    let w = child.workspace
    w.providers = workspace.providers
    w.connected = workspace.connected
    w.permissions = workspace.permissions
    #if !FOX_STORE
      w.superAgentOn = workspace.superAgentOn
    #endif
    w.serverInfo = workspace.serverInfo
    w.workspaceCapabilities = workspace.workspaceCapabilities
    w.launchSettings = workspace.launchSettings
    w.terminalAppearance = workspace.terminalAppearance
    w.scratchRoot = workspace.scratchRoot
    w.terminals = workspace.terminals
    w.status.stringValue = workspace.status.stringValue
    w.update(workspace.shell)
  }
}
