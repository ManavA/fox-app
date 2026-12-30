import AppKit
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

extension Workspace {
  func drop(_ point: NSPoint, tab: String, pane: Pane?) {
    guard let window, let source = tabs.layouts[tab] else { return }
    let moved = pane.map(Layout.pane) ?? source
    let local = convert(point, from: nil)
    if !bounds.contains(local) {
      owner?.detach(tab, pane, at: window.convertPoint(toScreen: point))
      return
    }
    let x = strip.convert(point, from: nil).x
    let index = Int(max(x, 0) / tabWidth)
    if local.y < 43 {
      if pane == nil {
        tabs.move(tab, to: index)
        rebuildStrip()
        needsLayout = true
        changed?()
        return
      }
      if !tabs.ids.indices.contains(index) || tabs.ids[index] == tab {
        separate(tab, pane)
        return
      }
      let other = tabs.ids[index]
      guard let tree = tabs.layouts[other], let target = tree.leaves.last else { return }
      merge(tab, pane, moved, other, target, false)
      return
    }
    guard let active = tabs.active,
      let (target, view) = panes.first(where: {
        !$0.value.isHidden && $0.value.bounds.contains($0.value.convert(point, from: nil))
      })
    else { return }
    let hit = view.convert(point, from: nil)
    if tab == active, let pane, let tree = tabs.layout, pane != target,
      hit.x < view.bounds.width * 0.75, hit.y < view.bounds.height * 0.75
    {
      tabs.layouts[active] = tree.swapping(pane, target)
      displayTab()
      focus(pane)
    } else {
      merge(tab, pane, moved, active, target, hit.y > view.bounds.height * 0.75)
    }
  }
  func merge(
    _ source: String, _ pane: Pane?, _ moved: Layout, _ dest: String, _ target: Pane, _ down: Bool
  ) {
    guard !moved.leaves.contains(target), let original = tabs.layouts[dest] else { return }
    let tree = source == dest ? pane.flatMap { original.removing($0) } : original
    guard let tree, tree.leaves.count + moved.leaves.count <= 4,
      Set(tree.leaves).isDisjoint(with: moved.leaves)
    else {
      report("Choose a different pane or a tab with room.")
      return
    }
    if source != dest { extract(source, pane) }
    tabs.layouts[dest] = tree.replacing(
      target, with: .split(UUID(), down, 0.5, .pane(target), moved))
    tabs.active = dest
    zoomed = nil
    displayTab()
    focus(moved.leaves.first)
  }
  func extract(_ source: String, _ pane: Pane?) {
    if let pane, let rest = tabs.layouts[source]?.removing(pane) {
      tabs.layouts[source] = rest
      if pane == .chat(source), let index = tabs.ids.firstIndex(of: source) {
        let new = UUID().uuidString
        tabs.layouts[new] = tabs.layouts.removeValue(forKey: source)
        tabs.ids[index] = new
        if tabs.active == source { tabs.active = new }
      }
    } else {
      tabs.close(source)
    }
  }
  func separate(_ tab: String, _ pane: Pane?) {
    guard let pane, (tabs.layouts[tab]?.leaves.count ?? 0) > 1 else { return }
    extract(tab, pane)
    let id = UUID().uuidString
    tabs.open(id)
    tabs.layouts[id] = .pane(pane)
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
  func windowDidResignKey(_ notification: Notification) { root.attention.refresh() }
  func windowWillClose(_ notification: Notification) {
    guard let parent else { return }
    parent.workspace.drafts.merge(workspace.drafts) { original, _ in original }
    parent.children.removeAll { $0 === self }
    parent.scheduleSave()
  }
  func detach(_ tab: String, _ pane: Pane?, at point: NSPoint? = nil) {
    let w = workspace
    guard let tree = w.tabs.layouts[tab] else { return }
    let moved = pane.map(Layout.pane) ?? tree
    if w.tabs.ids.count == 1 && moved == tree {
      if let point { main.setFrameTopLeftPoint(point) }
      return
    }
    var saved = SavedWorkspace(w)
    saved.tabs = Tabs()
    let newID = pane == nil ? tab : UUID().uuidString
    saved.tabs.open(newID)
    saved.tabs.layouts[newID] = moved
    let ids = Set(moved.leaves.compactMap(\.chatID))
    saved.drafts = saved.drafts.filter { ids.contains($0.key) }
    w.extract(tab, pane)
    root.workspace.drafts.merge(w.drafts) { original, _ in original }
    w.displayTab()
    root.spawn(saved, point)
  }
  func spawn(_ saved: SavedWorkspace, _ point: NSPoint?) {
    let child = Application(server: workspace.server, live: workspace.live)
    children.append(child)
    child.parent = self
    child.disconnect = disconnect
    let w = child.workspace
    w.apply(workspace.p)
    w.commands = child.catalog()
    saved.restore(w)
    w.drafts.merge(workspace.drafts) { _, shared in shared }
    w.tabs = saved.tabs
    sync(child)
    child.main.center()
    if let frame = saved.frame { child.main.setFrame(from: frame) }
    if let point { child.main.setFrameTopLeftPoint(point) }
    if workspace.live { child.main.makeKeyAndOrderFront(nil) }
    scheduleSave()
  }
  func sync(_ child: Application) {
    let w = child.workspace
    w.providers = workspace.providers
    w.connected = workspace.connected
    w.permissions = workspace.permissions
    w.terminals = workspace.terminals
    w.status.stringValue = workspace.status.stringValue
    w.update(workspace.shell)
  }
}
