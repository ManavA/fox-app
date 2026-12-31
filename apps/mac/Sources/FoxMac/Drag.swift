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
    self = closest.flatMap { $0.1 < 0.25 ? $0.0 : nil } ?? .swap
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
    case .swap: return rect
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
  case reorder, insert(Int), tab(String, Pane), pane(String, Pane, PaneDrop), window
}

final class DragDecoration: Surface {
  override func hitTest(_ point: NSPoint) -> NSView? { nil }
}

@MainActor final class WorkspaceDrag {
  let tab: String
  let pane: Pane?
  let start: NSPoint
  let width: CGFloat
  let offset: CGFloat
  var order: [String]
  var point: NSPoint
  var moving = false
  var inStrip = false
  var drop: WorkspaceDrop?
  var dwell: (tab: String, since: TimeInterval)?
  var timer: Timer?

  init(tab: String, pane: Pane?, point: NSPoint, width: CGFloat, offset: CGFloat, order: [String]) {
    self.tab = tab
    self.pane = pane
    start = point
    self.point = point
    self.width = width
    self.offset = offset
    self.order = order
  }
}

extension Workspace {
  static let workspaceEvents = NSEvent.addLocalMonitorForEvents(
    matching: [.leftMouseDown, .rightMouseDown, .otherMouseUp, .keyDown]) {
      value in
      // AppKit delivers local event monitors on the main thread.
      nonisolated(unsafe) let event = value
      let handled = MainActor.assumeIsolated {
        (event.window?.contentView as? Workspace).map { $0.route(event) == nil } ?? false
      }
      return handled ? nil : event
    }

  func route(_ event: NSEvent) -> NSEvent? {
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
      if (window?.firstResponder as? TerminalView)?.takesKey(event) == true { return event }
      let flags = event.modifierFlags.intersection([.control, .shift, .command, .option])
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
      if event.keyCode == 48, flags == .control || flags == [.control, .shift],
        palette == nil, window?.attachedSheet == nil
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
    dragSession = WorkspaceDrag(
      tab: tab, pane: pane, point: point, width: tabExtent(tab),
      offset: offset, order: tabs.ids)
  }

  func trackDrag(at point: NSPoint, now: TimeInterval = ProcessInfo.processInfo.systemUptime) {
    guard let drag = dragSession else { return }
    drag.point = point
    if !drag.moving {
      guard hypot(point.x - drag.start.x, point.y - drag.start.y) >= 4 else { return }
      drag.moving = true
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
    let local = convert(point, from: nil)
    let stripHit = header.frame.contains(local) && bar.frame.insetBy(dx: -24, dy: -8).contains(local)
    let documentX = strip.convert(point, from: nil).x
    drag.inStrip = drag.pane == nil && stripHit && bounds.contains(local)
    let previous = drag.drop
    drag.drop = nil
    if !bounds.contains(local) {
      drag.drop = .window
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
    } else if drag.pane != nil, header.frame.minY <= local.y && local.y < header.frame.maxY,
      local.x >= bar.frame.minX - 10 && local.x <= split.frame.minX
    {
      let index = tabAt(documentX, order: tabs.ids)
      drag.drop = .insert(tabAt(documentX, order: tabs.ids, byMidpoint: true))
      if bar.frame.contains(local), tabs.ids.indices.contains(index), tabs.ids[index] != drag.tab {
        let id = tabs.ids[index]
        if drag.dwell?.tab != id { drag.dwell = (id, now) }
        if let dwell = drag.dwell, now - dwell.since >= 0.5, let target = tabs.focused(in: id),
          canPlace(drag, in: id, at: target, on: .right)
        {
          drag.drop = .tab(id, target)
        }
      } else {
        drag.dwell = nil
      }
    } else if let id = tabs.active, let (target, view) = pane(at: point) {
      let side = PaneDrop(at: view.convert(point, from: nil), in: view.bounds)
      if canPlace(drag, in: id, at: target, on: side) { drag.drop = .pane(id, target, side) }
    }
    if !bar.frame.contains(local) { drag.dwell = nil }
    if !drag.inStrip && previous == .reorder { placeTabs(animated: true) }
    if !drag.inStrip, previous == nil { placeTabs() }
    drawDrop(drag, local: local)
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
    dropHighlight.isHidden = true
    insertionMark.isHidden = true
    dragPreview.isHidden = drag.inStrip
    if !drag.inStrip {
      let name = (drag.pane ?? tabSubject(drag.tab)).map(paneTitle) ?? "Tab"
      let label = (dragPreview.subviews.first as? NSTextField) ?? s.label("", -2, s.text, .medium)
      label.textColor = s.text
      label.stringValue = name
      label.lineBreakMode = .byTruncatingTail
      let width = min(bounds.width, 176, max(70, ceil(label.intrinsicContentSize.width) + 20))
      dragPreview.put(label, 10, 2, width - 20, 22)
      dragPreview.paint(s.panel, s.corner(6), s.line)
      dragPreview.layer?.zPosition = 5
      dragPreview.layer?.shadowOpacity = 0.27
      dragPreview.layer?.shadowRadius = 5
      put(
        dragPreview, min(bounds.width - width, max(0, local.x + 12)),
        max(0, min(bounds.height - 26, local.y + 13)), width, 26)
    }
    switch drag.drop {
    case .pane(let id, let target, let side):
      let destination = tabs.layouts[id]
      let tree =
        drag.tab == id && side != .swap
        ? drag.pane.flatMap { destination?.removing($0) } : destination
      guard let tree, let source = tabs.layouts[drag.tab] else { break }
      let moved = drag.pane.map(Layout.pane) ?? source
      let movingPane = drag.pane ?? tabs.focused(in: drag.tab) ?? moved.leaves.first
      let combined: Layout
      if side == .swap, drag.tab == id, let pane = drag.pane {
        combined = tree.swapping(pane, target)
      } else {
        combined = tree.replacing(target, with: side == .swap ? moved : side.placing(moved, at: target))
      }
      let sized = presentedRatios(combined, in: canvas.bounds)
      let frame = if sized.presentation(in: canvas.bounds, focused: movingPane) != sized {
        canvas.bounds.divided(atDistance: 30, from: .minYEdge).remainder
      } else {
        moved.leaves.compactMap { sized.frame(of: $0, in: canvas.bounds) }
          .reduce(NSRect.null) { $0.union($1) }
      }
      if !frame.isEmpty { showDrop(convert(frame, from: canvas)) }
    case .tab(let id, _):
      if let cell = tabCells[id] {
        showDrop(cell.convert(cell.bounds, to: self).intersection(bar.frame))
      }
    case .reorder, .insert:
      let index: Int
      let order: [String]
      if case .insert(let destination) = drag.drop {
        index = destination
        order = tabs.ids
      } else {
        guard let destination = drag.order.firstIndex(of: drag.tab) else { return }
        index = destination
        order = drag.order
      }
      let boundary = convert(NSPoint(x: tabBoundary(index, order: order), y: 0), from: strip).x
      let x = min(bar.frame.maxX, max(bar.frame.minX, boundary))
      insertionMark.paint(s.accent, s.corner(1))
      insertionMark.layer?.zPosition = 5
      insertionMark.isHidden = false
      put(insertionMark, x - 1, bar.frame.minY, 2, bar.frame.height)
    default: break
    }
  }

  private func showDrop(_ rect: NSRect) {
    dropHighlight.paint(s.accent.withAlphaComponent(0.21), 0, s.accent)
    dropHighlight.layer?.zPosition = 4
    dropHighlight.isHidden = false
    let flight = dropHighlight.superview === self ? Flight([dropHighlight]) : nil
    put(dropHighlight, rect.minX, rect.minY, rect.width, rect.height)
    guard Motion.runs(in: self) else { return }
    if let flight {
      flight.land([dropHighlight])
      flight.play()
    } else { Motion.fadeIn(dropHighlight) }
  }

  private func clearDrag(_ drag: WorkspaceDrag) {
    drag.timer?.invalidate()
    dragSession = nil
    dropHighlight.removeFromSuperview()
    dragPreview.removeFromSuperview()
    insertionMark.removeFromSuperview()
    tabCells[drag.tab]?.button.highlight(false)
  }

  func cancelDrag() {
    guard let drag = dragSession else { return }
    clearDrag(drag)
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
      if let pane = drag.pane { focus(pane) } else { selectTab(drag.tab) }
      return
    }
    if let pane = drag.pane, pane.terminalRef != nil,
      let dock = terminalDocks.values.first(where: { $0.acceptsPaneDrop(at: point) })
    {
      dock.finishDrag(pane, at: point)
      return
    }
    guard let source = tabs.layouts[drag.tab] else { return }
    let moved = drag.pane.map(Layout.pane) ?? source
    switch drag.drop {
    case .reorder:
      if drag.order == tabs.ids { selectTab(drag.tab) }
      if let index = drag.order.firstIndex(of: drag.tab) { tabs.move(drag.tab, to: index) }
      rebuildStrip()
      placeTabs(animated: true)
      changed?()
    case .insert(let index): separate(drag.tab, drag.pane, at: index)
    case .tab(let id, let target): merge(drag.tab, drag.pane, moved, id, target, .right)
    case .pane(let id, let target, let side): merge(drag.tab, drag.pane, moved, id, target, side)
    case .window:
      if let window { owner?.detach(drag.tab, drag.pane, at: window.convertPoint(toScreen: point)) }
    case nil: break
    }
  }

  private func canPlace(_ drag: WorkspaceDrag, in dest: String, at target: Pane, on side: PaneDrop)
    -> Bool
  {
    guard let original = tabs.layouts[dest], let source = tabs.layouts[drag.tab] else {
      return false
    }
    let moved = drag.pane.map { [$0] } ?? source.leaves
    guard !moved.contains(target) else { return false }
    if side == .swap {
      if drag.tab == dest { return drag.pane != nil }
      return original.leaves.count - 1 + moved.count <= 4
        && !source.leaves.contains(target) && Set(original.leaves).isDisjoint(with: moved)
    }
    let rest = drag.tab == dest ? original.leaves.filter { $0 != drag.pane } : original.leaves
    return rest.count + moved.count <= 4 && Set(rest).isDisjoint(with: moved)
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
          original.leaves.count - 1 + moved.leaves.count <= 4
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
      guard let tree, tree.leaves.count + moved.leaves.count <= 4,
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
    root.attention.refresh()
  }
  func windowDidResignKey(_ notification: Notification) {
    workspace.cancelDrag()
    workspace.workspaceMenu?.dismiss(restoreFocus: false)
    root.attention.refresh()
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
    root.spawn(saved, point, transferring: transferred)
  }
  func spawn(_ saved: SavedWorkspace, _ point: NSPoint?, transferring: [Pane: PaneView] = [:]) {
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
    if saved.frame == nil { child.main.setContentSize(Measures.poppedWindow) }
    child.main.center()
    if let frame = saved.frame { child.main.setFrame(from: frame) }
    if let point { child.main.setFrameTopLeftPoint(point) }
    if workspace.live { child.main.makeKeyAndOrderFront(nil) }
    w.changed?()
    scheduleSave()
  }
  func sync(_ child: Application) {
    let w = child.workspace
    w.providers = workspace.providers
    w.connected = workspace.connected
    w.permissions = workspace.permissions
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
