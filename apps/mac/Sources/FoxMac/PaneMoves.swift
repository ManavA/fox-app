import AppKit
import FoxKit

struct ListedTerminal {
  let id, title: String
  let shown: Bool
  let pane: Pane
}

struct PaneMove {
  let before: PaneArrangement
  let after: PaneArrangement
  /// Brings back what came from another window.
  var back: (() -> Void)?
}

extension Workspace {
  func recordMove(from before: PaneArrangement, _ move: () -> Void) {
    guard !recordingMove else { move(); return }
    recordingMove = true
    move()
    recordingMove = false
    let after = tabs.arrangement
    guard !after.sameOrder(as: before) else { return }
    paneMoves.append(PaneMove(before: before, after: after))
    if paneMoves.count > 10 { paneMoves.removeFirst() }
    moveUndoArmed = true
    showMoveNotice()
  }

  var canUndoMove: Bool { paneMoves.last.map { $0.after.panes == tabs.arrangement.panes } ?? false }

  func undoMove() {
    guard canUndoMove, let last = paneMoves.popLast() else { return }
    motion.begin()
    defer { motion.end() }
    hideMoveNotice()
    if let back = last.back { back() } else { tabs.arrangement = last.before }
    zoomed = nil
    displayTab()
    revealActiveTab()
    focus(selected)
    pointerSettles = true
    needsLayout = true
    changed?()
  }

  func takesMoveUndo(_ event: NSEvent) -> Bool {
    let flags = event.modifierFlags.intersection([.command, .shift, .option, .control])
    if flags == .command, event.charactersIgnoringModifiers == "z", palette == nil, page == nil {
      guard moveUndoArmed || !(window?.firstResponder is NSText), canUndoMove else { return false }
      undoMove()
      return true
    }
    if flags.isDisjoint(with: [.command, .control]), event.keyCode != 53 { moveUndoArmed = false }
    return false
  }

  private func showMoveNotice() {
    moveNoticeTimer?.invalidate()
    moveNotice.removeFromSuperview()
    moveNotice.subviews = [
      s.label(NativeStrings.text("Moved."), -2),
      s.button(NativeStrings.text("Undo")) { [weak self] in self?.undoMove() },
    ]
    canvas.addSubview(moveNotice, positioned: .above, relativeTo: nil)
    placeMoveNotice()
    Motion.fadeIn(moveNotice)
    moveNoticeTimer = Timer.scheduledTimer(withTimeInterval: 5, repeats: false) { [weak self] _ in
      MainActor.assumeIsolated { self?.hideMoveNotice() }
    }
  }

  func forgetMove() {
    _ = paneMoves.popLast()
    hideMoveNotice()
  }

  private func hideMoveNotice() {
    moveNoticeTimer?.invalidate()
    moveNoticeTimer = nil
    if moveNotice.superview != nil { Motion.leave(moveNotice) }
  }

  func placeMoveNotice() {
    guard moveNotice.superview === canvas, moveNotice.subviews.count == 2,
      let label = moveNotice.subviews[0] as? NSTextField, let undo = moveNotice.subviews[1] as? ActionButton
    else { return }
    if !canUndoMove { hideMoveNotice(); return }
    label.textColor = s.text
    undo.contentTintColor = s.accent
    let words = ceil(label.intrinsicContentSize.width) + 4
    let button = ceil(undo.intrinsicContentSize.width) + 12
    let width = words + button + 26
    let room = selected.flatMap { panes[$0] }.flatMap { $0.isHidden ? nil : $0.frame } ?? canvas.bounds
    var floor = room.maxY - 16
    if let chat = selected.flatMap({ panes[$0] })?.content as? Conversation, !chat.isHidden, room != canvas.bounds {
      floor = canvas.convert(NSPoint(x: 0, y: chat.noticeFloor(30)), from: chat).y
    }
    canvas.put(moveNotice, (room.midX - width / 2).rounded(.down), (floor - 30).rounded(.down), width, 30)
    moveNotice.paint(s.panel, s.corner(15))
    moveNotice.layer?.zPosition = 3
    moveNotice.layer?.shadowColor = NSColor.black.cgColor
    moveNotice.layer?.shadowOpacity = s.dark ? 0.45 : 0.18
    moveNotice.layer?.shadowRadius = 10
    moveNotice.layer?.shadowOffset = CGSize(width: 0, height: 3)
    moveNotice.put(label, 14, 6, words, 18)
    moveNotice.put(undo, 14 + words, 3, button, 24)
  }

  /// Terminals that do not belong to the chat of their tab. A terminal keeps its row when it moves into a split.
  func listedTerminals() -> [ListedTerminal] {
    return tabs.ids.flatMap { id -> [ListedTerminal] in
      let subject = tabActionTarget(id)
      return (tabs.layouts[id]?.leaves ?? []).compactMap { pane in
        guard let ref = pane.terminalRef else { return nil }
        guard pane == subject || subject?.chatID != ref.chatID else { return nil }
        return ListedTerminal(id: pane == subject ? id : ref.chatID + "/" + ref.terminalID, title: paneTitle(pane),
          shown: id == tabs.active, pane: pane)
      }
    }
  }

  var listedTerminal: String? {
    listedTerminals().first { $0.pane == selected }?.id
  }

  func openListedTerminal(_ id: String) {
    guard let row = listedTerminals().first(where: { $0.id == id }), let tab = tabs.containing(row.pane) else { return }
    if tab != tabs.active { selectTab(tab) }
    focus(row.pane)
  }

  func canSplitPane(_ pane: Pane) -> Bool {
    leaves.count < Layout.limit && allowsWorkspaceOperation("terminal:operate")
      && (pane.terminalRef != nil || workspaceLaunchProject != nil)
  }

  func splitPane(_ pane: Pane, down: Bool = false) {
    guard canSplitPane(pane) else { return }
    focus(pane)
    addTerminal(down: down)
  }

  func movePaneToOwnTab(_ pane: Pane) {
    guard let tab = tabs.containing(pane), (tabs.layouts[tab]?.leaves.count ?? 0) > 1,
      let index = tabs.ids.firstIndex(of: tab) else { return }
    recordMove(from: tabs.arrangement) { separate(tab, pane, at: index + 1) }
  }

  func terminalPlaceItems(_ pane: Pane) -> [NSMenuItem] {
    let menu = NSMenu()
    menu.chatAction(NativeStrings.text("Split right"), enabled: canSplitPane(pane)) { [weak self] in self?.splitPane(pane) }
    menu.chatAction(NativeStrings.text("Close"), enabled: allowsWorkspaceOperation("terminal:operate")) { [weak self] in
      self?.requestPaneClose(pane)
    }
    let items = menu.items
    menu.removeAllItems()
    return items
  }

  func paneMenu(_ pane: Pane) -> NSMenu {
    let menu = NSMenu()
    menu.appearance = appearance
    let operate = allowsWorkspaceOperation("terminal:operate")
    func add(_ title: String, enabled: Bool = true, _ run: @escaping () -> Void) {
      menu.chatAction(NativeStrings.text(title), enabled: enabled, run: run)
    }
    add("Split right", enabled: canSplitPane(pane)) { [weak self] in self?.splitPane(pane) }
    add("Split down", enabled: canSplitPane(pane)) { [weak self] in self?.splitPane(pane, down: true) }
    menu.addItem(.separator())
    add(effectiveZoom == nil ? "Zoom pane" : "Show all panes", enabled: leaves.count > 1) { [weak self] in
      self?.toggleZoom(pane)
    }
    add("Move to own tab", enabled: leaves.count > 1) { [weak self] in self?.movePaneToOwnTab(pane) }
    let others = leaves.filter { $0 != pane }
    if !others.isEmpty {
      let swap = NSMenuItem(title: NativeStrings.text("Change places"), action: nil, keyEquivalent: "")
      let places = NSMenu()
      for other in others {
        places.chatAction(paneTitle(other)) { [weak self] in
          guard let self, let tree = tabs.layout else { return }
          arrangePanes(tree.swapping(pane, other))
          focus(pane)
        }
        places.items.last?.image = NSImage(systemSymbolName: other.symbol, accessibilityDescription: nil)
      }
      swap.submenu = places
      menu.addItem(swap)
    }
    menu.addItem(.separator())
    if pane.terminalRef != nil {
      add("Rename", enabled: operate) { [weak self] in self?.panes[pane]?.renameTerminal() }
      if let dock = terminalDocks.values.first(where: { $0.holds(pane) }) {
        for item in dock.extraMenuItems() { menu.addItem(item) }
      }
    } else if let tab = tabs.active, canPerform(.rename, on: tab), renamedPane(tab) == pane {
      add("Rename") { [weak self] in self?.perform(.rename, on: tab) }
    }
    add("Close pane", enabled: pane.terminalRef == nil || operate) { [weak self] in self?.requestPaneClose(pane) }
    return menu
  }

  func styleSwitchPane(hidden: [Pane]) {
    let first = hidden.max { (attention(for: $0)?.rawValue ?? 0) < (attention(for: $1)?.rawValue ?? 0) }
    guard let first else { return }
    let state = attention(for: first)
    let name = paneTitle(first)
    switchPane.title = hidden.count > 1 ? "\(name) +\(hidden.count - 1)" : name
    switchPane.lineBreakMode = .byTruncatingTail
    switchPane.imagePosition = .imageLeading
    switchPane.image = NSImage(systemSymbolName: state?.symbol ?? "chevron.up.chevron.down", accessibilityDescription: nil)?
      .withSymbolConfiguration(.init(pointSize: 11, weight: .medium))
    switchPane.contentTintColor = state?.tint(s) ?? s.muted
    switchPane.toolTip = NativeStrings.text("Switch pane")
    switchPane.setAccessibilityLabel([NativeStrings.text("Switch pane"), name, state?.label].compactMap { $0 }
      .joined(separator: ", "))
    switchPane.font = s.font(-3)
    switchPane.paint(.clear, s.corner(6))
    switchPane.setInteraction(hover: s.hover, pressed: s.pressed)
  }

  func drop(_ source: DragSource, at point: NSPoint) -> Bool {
    beginDrag(source, at: point)
    guard let drag = dragSession else { return false }
    drag.pictured = true
    trackDrag(at: point)
    let lands = drag.drop?.isTarget == true
    endDrag(at: point)
    return lands
  }

  func source(from board: NSPasteboard) -> DragSource? {
    if let chat = board.string(forType: PaletteBackdrop.chatType) { return dragSource(chat: chat) }
    if let project = board.string(forType: SourceList.projectType) { return dragSource(project: project) }
    return nil
  }

  override func draggingEntered(_ info: any NSDraggingInfo) -> NSDragOperation {
    guard let source = source(from: info.draggingPasteboard) else { return acceptsFolders(info) ? .copy : [] }
    beginDrag(source, at: info.draggingLocation)
    dragSession?.pictured = true
    return draggingUpdated(info)
  }

  override func draggingUpdated(_ info: any NSDraggingInfo) -> NSDragOperation {
    guard let drag = dragSession else { return acceptsFolders(info) ? .copy : [] }
    trackDrag(at: info.draggingLocation)
    return drag.drop?.isTarget == true ? .copy : []
  }

  override func draggingExited(_ info: (any NSDraggingInfo)?) { cancelDrag() }

  override func performDragOperation(_ info: any NSDraggingInfo) -> Bool {
    guard dragSession != nil else { return addDroppedFolders(Self.droppedFolders(info)) }
    if palette != nil { hidePalette() }
    endDrag(at: info.draggingLocation)
    return true
  }
}
