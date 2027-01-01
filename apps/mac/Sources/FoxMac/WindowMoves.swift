import AppKit
import FoxKit

extension WorkspaceDrag {
  /// The number of the front window at a point of the screen, of any app.
  static var windowNumber: (NSPoint) -> Int = { NSWindow.windowNumber(at: $0, belowWindowWithWindowNumber: 0) }
}

extension Application {
  var workspaces: [Workspace] { [root.workspace] + root.children.map(\.workspace) }

  func holder(of pane: Pane, besides own: Workspace) -> Workspace? {
    workspaces.first { $0 !== own && $0.tabs.containing(pane) != nil }
  }

  /// Panes keep their views, drafts and programs when they change the window.
  func carry(_ leaves: [Pane], from w: Workspace, to other: Workspace) {
    let ids = Set(leaves.compactMap(\.chatID))
    other.drafts.merge(w.drafts.filter { ids.contains($0.key) }) { kept, _ in kept }
    root.workspace.drafts.merge(w.drafts) { kept, _ in kept }
    for id in ids { if let title = w.tabs.draftTitles[id] { other.tabs.draftTitles[id] = title } }
    for leaf in leaves {
      if let ref = leaf.terminalRef, w.openingTerminals.remove(ref) != nil { other.openingTerminals.insert(ref) }
      if let failure = w.tabs.terminalLaunchFailures.removeValue(forKey: leaf) { other.tabs.terminalLaunchFailures[leaf] = failure }
      if let address = w.tabs.pageAddresses.removeValue(forKey: leaf) { other.tabs.pageAddresses[leaf] = address }
      if let item = w.tabs.outputItems.removeValue(forKey: leaf) { other.tabs.outputItems[leaf] = item }
      if w.tabs.markedUnread.contains(leaf) { other.tabs.markedUnread.insert(leaf) }
      if w.tabs.mutedTerminals.contains(leaf) { other.tabs.mutedTerminals.insert(leaf) }
      guard let host = w.panes.removeValue(forKey: leaf) ?? w.parked.removeValue(forKey: leaf) else { continue }
      host.removeFromSuperview()
      other.bindPane(host, to: leaf)
      other.parked[leaf] = host
    }
  }

  /// Gives a tab, or one pane of it, to another window as a tab of its own.
  @discardableResult
  func transfer(_ tab: String, _ pane: Pane?, from w: Workspace, to other: Workspace) -> String? {
    guard w !== other, let tree = w.tabs.layouts[tab] else { return nil }
    let part = tree.leaves.count > 1 ? pane : nil
    let moved = part.map(Layout.pane) ?? tree
    guard moved.leaves.allSatisfy({ other.tabs.containing($0) == nil }) else { return nil }
    let id = part == nil ? tab : UUID().uuidString
    let focus = part ?? w.tabs.focused(in: tab)
    let hidden = (w.tabs.hiddenTerminalLayouts[tab], w.tabs.hiddenTerminalFocus[tab])
    let hides = w.tabs.hiddenStandaloneTerminals.contains(tab)
    carry(moved.leaves + (part == nil ? hidden.0?.leaves.filter { !moved.leaves.contains($0) } ?? [] : []), from: w, to: other)
    w.extract(tab, part)
    w.zoomed = nil
    w.displayTab()
    w.changed?()
    other.tabs.insert(moved, id: id, focused: focus)
    if part == nil {
      other.tabs.hiddenTerminalLayouts[id] = hidden.0
      other.tabs.hiddenTerminalFocus[id] = hidden.1
      if hides { other.tabs.hiddenStandaloneTerminals.insert(id) }
    }
    other.zoomed = nil
    other.displayTab()
    other.changed?()
    w.showDraftWithoutTabs()
    return id
  }

  /// The front window, else the first one a person can see. The main window may be closed.
  static func questionWindow(_ windows: [NSWindow], front: NSWindow?) -> NSWindow? {
    let seen = windows.filter { $0.isVisible && !$0.isMiniaturized && $0.attachedSheet == nil }
    return seen.first { $0 === front } ?? seen.first
  }

  /// The window in front takes the answers to a quit.
  var front: Application { root.children.first { $0.main.isKeyWindow } ?? root }

  func moveToMainWindow(_ tab: String) {
    guard let parent, parent.transfer(tab, nil, from: workspace, to: parent.workspace) != nil else { return }
    parent.workspace.focus(parent.workspace.selected)
    if workspace.live { parent.main.makeKeyAndOrderFront(nil) }
    closeWhenEmpty()
  }

  /// The tabs of a window go back to the main window, which goes on showing its own tab.
  func bringTabsHome() {
    guard let parent else { return }
    let home = parent.workspace, shown = home.tabs.active
    for tab in workspace.tabs.ids where !isUntouchedNewChat(tab) {
      parent.transfer(tab, nil, from: workspace, to: home)
    }
    if let shown, home.tabs.active != shown { home.selectTab(shown) }
  }

  private func isUntouchedNewChat(_ tab: String) -> Bool {
    guard let leaves = workspace.tabs.layouts[tab]?.leaves, leaves.count == 1, let id = leaves[0].chatID,
      let draft = workspace.drafts[id], draft.newChat != nil else { return false }
    return draft.text.isEmpty && draft.files.isEmpty && !draft.sending && !draft.pendingLaunch
  }

  func closeWhenEmpty() {
    if parent != nil, workspace.tabs.ids.isEmpty { main.close() }
  }
}

extension Workspace {
  /// Another window of the app under the pointer of a drag that has left this one.
  private func neighbor(at screen: NSPoint) -> Workspace? {
    let number = WorkspaceDrag.windowNumber(screen)
    return owner?.workspaces.first { $0 !== self && $0.window?.windowNumber == number && $0.usesWorkspaceTabs }
  }

  func visitNeighbor(_ drag: WorkspaceDrag, at point: NSPoint) -> Bool {
    guard !drag.pictured, !drag.visiting, let window, let app = owner else { return false }
    let screen = window.convertPoint(toScreen: point)
    guard let guest = neighbor(at: screen), let place = guest.window?.convertPoint(fromScreen: screen) else {
      leaveNeighbor(drag)
      return false
    }
    if drag.guest !== guest {
      leaveNeighbor(drag)
      let shown = drag.pane ?? tabs.focused(in: drag.tab)
      let leaves = drag.pane.map { [$0] } ?? tabs.layouts[drag.tab]?.leaves ?? []
      var source = DragSource(title: drag.source?.title ?? shown.map(paneTitle) ?? "Tab",
        symbol: drag.source?.symbol ?? shown?.symbol ?? "macwindow") { [weak self, weak guest, weak app] in
        guard let self, let guest, let app else { return nil }
        guard let source = drag.source else { return app.transfer(drag.tab, drag.pane, from: self, to: guest) }
        guard let opened = source.open() else { return nil }
        return app.transfer(opened, nil, from: self, to: guest)
      }
      source.count = max(1, leaves.count)
      if leaves.contains(where: { guest.tabs.containing($0) != nil }) { source.blocked = NativeStrings.text("Already open there") }
      guest.beginVisit(source, at: place, grab: drag.grab)
      drag.guest = guest
    }
    guest.trackDrag(at: place)
    return true
  }

  private func beginVisit(_ source: DragSource, at point: NSPoint, grab: NSPoint) {
    beginDrag(source, at: point, grab: grab)
    dragSession?.visiting = true
  }

  func leaveNeighbor(_ drag: WorkspaceDrag) {
    drag.guest?.cancelDrag()
    drag.guest = nil
  }

  func finishVisit(_ drag: WorkspaceDrag, at point: NSPoint) {
    guard let guest = drag.guest, let window, let app = owner,
      let place = guest.window?.convertPoint(fromScreen: window.convertPoint(toScreen: point)) else { return }
    drag.guest = nil
    let theirs = guest.tabs.arrangement, moves = guest.paneMoves.count
    let gone = tabs.arrangement.panes
    guest.endDrag(at: place)
    let carried = Array(gone.subtracting(tabs.arrangement.panes))
    guard !carried.isEmpty else { returnHome(drag); return }
    if live { guest.window?.makeKeyAndOrderFront(nil) }
    guard !(app.parent != nil && tabs.ids.isEmpty) else {
      guest.forgetMove()
      app.closeWhenEmpty()
      return
    }
    guard guest.paneMoves.count > moves || guest.paneMoves.count == 10 else { return }
    let ours = drag.before
    guest.paneMoves[guest.paneMoves.count - 1].back = { [weak self, weak guest, weak app] in
      guard let self, let guest, let app, app.workspaces.contains(where: { $0 === self }) else { return }
      app.carry(carried, from: guest, to: self)
      guest.tabs.arrangement = theirs
      tabs.arrangement = ours
      zoomed = nil
      displayTab()
      changed?()
    }
  }

  /// A row of a list that was let go outside every window of the app.
  func rowDragEnded(_ board: NSPasteboard, at screen: NSPoint, _ operation: NSDragOperation) {
    guard operation == [], owner != nil, !CGEventSource.keyState(.combinedSessionState, key: 53),
      !NSApp.windows.contains(where: { $0.windowNumber == WorkspaceDrag.windowNumber(screen) }),
      let source = source(from: board)
    else { return }
    if palette != nil { hidePalette() }
    openInNewWindow(source, at: screen)
  }

  func openInNewWindow(_ source: DragSource, at screen: NSPoint) {
    guard let owner else { return }
    if let pane = source.pane, let tab = tabs.containing(pane) {
      owner.detach(tab, leaves(in: tab).count > 1 ? pane : nil, at: screen)
      return
    }
    let before = tabs.active
    guard let tab = source.open(), tabs.layouts[tab] != nil else { return }
    owner.detach(tab, nil, at: screen)
    if let before, before != tabs.active, tabs.layouts[before] != nil { selectTab(before) }
  }

  private func leaves(in tab: String) -> [Pane] { tabs.layouts[tab]?.leaves ?? [] }
}
