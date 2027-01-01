import AppKit
import FoxKit

final class TerminalDock: Surface {
  private weak var workspace: Workspace?
  private let initialStyle: Style
  private let title = TerminalDockTitle(labelWithString: "Terminal")
  private let titleIcon = NSImageView()
  private lazy var closeGroup = button("Close terminal group", "xmark") { [weak self] in
    guard let self else { return }
    workspace?.closeTerminalGroup(leaves)
  }
  private let rule = Surface()
  private let focusRule = Surface()
  private let groupStrip = Surface()
  private let groupScroll = NSScrollView()
  private let groupDocument = Surface()
  private let empty = Surface()
  private let emptyLabel = NSTextField(labelWithString: "No terminal sessions for this chat yet.")
  private lazy var emptyNew = button("New Terminal", "plus") { [weak self] in
    self?.workspace?.splitWorkspaceTerminal(split: false)
  }
  private var groupClose = [Pane: TerminalDockButton]()
  private var rowTargets = [(Pane, NSView)]()
  private var lastSelectedGroup: Pane?
  private let groupRule = Surface()
  private var groupButtons = [Pane: TerminalDockButton]()
  private var filesPane: Pane?
  private lazy var filesTab = button("Files", "doc.on.doc") { [weak self] in self?.openFiles() }
  private lazy var addGroup = button("Add tab", "plus") { [weak self] in self?.showAddGroupMenu() }
  private let detailsBody = TerminalChatDetails()
  private lazy var details = button("Chat details", "info.circle") { [weak self] in
    guard let self else { return }
    showingDetails.toggle()
    workspace?.needsLayout = true
  }
  private lazy var list = button("Terminals", "chevron.down") { [weak self] in self?.openList() }
  private lazy var split = button("Split Terminal", "rectangle.split.2x1") { [weak self] in
    guard let self else { return }
    workspace?.splitWorkspaceTerminal(source: source)
  }
  private lazy var new = button("New Terminal", "plus") { [weak self] in
    guard let self else { return }
    workspace?.splitWorkspaceTerminal(source: source, split: false)
  }
  private lazy var zoom = button("Maximize panel", "arrow.up.left.and.arrow.down.right") { [weak self] in
    guard let self, let workspace, let id = workspace.tabs.active, let source else { return }
    workspace.zoomedTerminalTab = workspace.zoomedTerminalTab == id ? nil : id
    workspace.focus(source)
    workspace.needsLayout = true
  }
  private lazy var hide = button("Hide Terminal", "xmark") { [weak self] in
    self?.workspace?.toggleWorkspaceSplit(.terminal)
  }
  private lazy var close = button("Close Terminal", "trash") { [weak self] in
    if let pane = self?.source { self?.workspace?.requestPaneClose(pane) }
  }
  private let pinnedList = NSScrollView()
  private let listRows = Surface()
  private var showingDetails = false
  private var showPinned = false
  private var listCanPin = false
  private var leaves = [Pane]()
  private var source: Pane? {
    guard let workspace else { return nil }
    return workspace.tabs.focusedTerminal(in: leaves)
  }
  private var sessionGroups: [[Pane]] {
    guard let workspace, let chat = source?.chatID ?? workspace.emptyStandaloneTerminal?.chatID
      ?? workspace.contextChat?.id ?? workspace.primary?.id else { return [] }
    let known = Set(workspace.terminals.filter {
      $0.threadId == chat && !$0.isChatProgram && $0.status != "closed" && ($0.agent != nil || $0.status != "exited" || workspace.terminalDraftNeedsRecovery($0.ref))
        && !workspace.closingTerminals.contains($0.ref)
        && (workspace.tabs.containing(.terminal(chat, $0.terminalId)) == nil
          || leaves.contains(.terminal(chat, $0.terminalId)))
    }.map { Pane.terminal(chat, $0.terminalId) })
    let saved = workspace.tabs.inactiveTerminalGroups.map {
      $0.leaves.filter { pane in
        !leaves.contains(pane) && pane.chatID == chat && (known.contains(pane)
          || workspace.tabs.terminalLaunchFailures[pane] != nil
          || pane.terminalRef.map(workspace.openingTerminals.contains) == true)
      }
    }.filter { !$0.isEmpty }
    let grouped = Set(leaves + saved.flatMap { $0 })
    let ungrouped = workspace.terminals.compactMap { terminal -> [Pane]? in
      let pane = Pane.terminal(terminal.threadId, terminal.terminalId)
      return known.contains(pane) && !grouped.contains(pane) ? [pane] : nil
    }
    let order = Dictionary(workspace.terminals.enumerated().map { ($0.element.ref, $0.offset) },
      uniquingKeysWith: min)
    let savedOrder = workspace.tabs.terminalSurfaceOrder
    func firstIndex(_ group: [Pane]) -> Int {
      savedOrder.firstIndex(where: group.contains)
        ?? (savedOrder.count + (group.compactMap { $0.terminalRef.flatMap { order[$0] } }.min() ?? order.count))
    }
    return ([leaves] + saved + ungrouped).filter { !$0.isEmpty }.sorted {
      firstIndex($0) < firstIndex($1)
    }
  }

  private var sessions: [Pane] { sessionGroups.flatMap { $0 } }
  var showsPaneHeaders: Bool { sessions.count > 1 }

  init(_ workspace: Workspace) {
    self.workspace = workspace
    initialStyle = workspace.s
    super.init(frame: .zero)
    subviews = [title, titleIcon, details, list, split, new, zoom, hide, close, rule, focusRule, detailsBody, groupStrip]
    groupScroll.drawsBackground = false
    groupScroll.hasHorizontalScroller = true
    groupScroll.scrollerStyle = .overlay
    groupScroll.documentView = groupDocument
    groupStrip.subviews = [groupScroll, groupRule]
    groupDocument.subviews = [filesTab, addGroup]
    empty.subviews = [emptyLabel, emptyNew]
    workspace.canvas.addSubview(empty)
    groupStrip.setAccessibilityRole(.tabGroup)
    pinnedList.documentView = listRows
    pinnedList.drawsBackground = false
    pinnedList.hasVerticalScroller = true
    workspace.canvas.addSubview(self)
    workspace.canvas.addSubview(pinnedList)
  }

  required init?(coder: NSCoder) { fatalError() }

  private func button(_ title: String, _ image: String, _ run: @escaping () -> Void) -> ActionButton {
    let button = initialStyle.button(title, image, run)
    button.image = button.image?.withSymbolConfiguration(.init(pointSize: 12, weight: .regular))
    return button
  }

  func remove() {
    empty.removeFromSuperview()
    pinnedList.removeFromSuperview()
    removeFromSuperview()
  }

  func place(in rect: NSRect, terminals: [Pane], files: Pane? = nil) -> NSRect {
    guard let workspace else { return rect }
    leaves = terminals
    filesPane = files
    let style = workspace.s
    let expanded = workspace.zoomedTerminalTab != nil && workspace.zoomedTerminalTab == workspace.tabs.active
    let isDocked = workspace.leaves.contains { $0.terminalRef == nil }
    let hasRenameField = source.flatMap { workspace.panes[$0]?.renamingTerminal } == true
    let chat = source?.chatID.flatMap { id in workspace.shell.chats.first { $0.id == id } } ?? workspace.contextChat
    let allowed = workspace.allowsWorkspaceOperation("terminal:operate")
    let groups = sessionGroups
    let count = groups.reduce(0) { $0 + $1.count }
    let displaysGroups = files != nil || groups.count > 1 || (source == nil && !groups.isEmpty)
    listCanPin = rect.width >= 720
    showPinned = listCanPin && count > 1 && workspace.tabs.terminalListPinned
      && workspace.effectiveZoom == nil
    list.title = rect.width < 272 ? "\(count)" : "\(count) terminals"
    list.setAccessibilityLabel("\(count) terminals")
    list.imagePosition = .imageTrailing
    hide.toolTip = isDocked ? "Close pane" : "Hide Terminal (⌘J)"
    hide.setAccessibilityLabel(isDocked ? "Close pane" : "Hide Terminal")
    zoom.toolTip = expanded ? "Restore panel size" : "Maximize panel"
    zoom.setAccessibilityLabel(zoom.toolTip)
    zoom.image = NSImage(systemSymbolName: expanded ? "arrow.down.right.and.arrow.up.left"
      : "arrow.up.left.and.arrow.down.right", accessibilityDescription: nil)?
      .withSymbolConfiguration(.init(pointSize: 13, weight: .regular))
    let opening = workspace.openingTerminals.contains { $0.chatID == (source?.chatID ?? chat?.id) }
    split.isEnabled = allowed && !opening && source != nil
    new.isEnabled = allowed && !opening
    close.isEnabled = allowed && !opening
    details.title = "Chat details"
    details.imagePosition = rect.width < 365 ? .imageOnly : .imageLeading
    details.setAccessibilityValue(showingDetails)
    list.setAccessibilityValue(showPinned)
    let bare = terminals.isEmpty && files == nil && !displaysGroups
    for control in [details, list, split, new, zoom, close] { control.isHidden = true }
    hide.isHidden = !bare
    hide.contentTintColor = style.muted
    hide.setInteraction(hover: style.hover, pressed: style.pressed)
    put(hide, rect.width - 28, 2, 22, 24)
    title.isHidden = !bare
    title.font = style.font(-3)
    title.textColor = style.text
    title.stringValue = "Terminal"
    put(title, 12, 5, max(0, rect.width - 50), 18)
    paint(style.panel)
    let detailHeight: CGFloat
    if let chat, files == nil, showingDetails {
      detailHeight = min(rect.height * 0.4, detailsBody.show(chat, in: workspace, width: rect.width))
      put(detailsBody, 0, bare ? 28 : 0, rect.width, detailHeight)
    } else {
      detailHeight = 0
      detailsBody.close()
    }
    detailsBody.isHidden = detailHeight == 0
    let headerHeight: CGFloat = (bare ? 28 : 0) + detailHeight
    let stripHeight: CGFloat = displaysGroups ? 28 : 0
    let height = headerHeight + stripHeight
    rule.isHidden = headerHeight == 0
    rule.paint(style.line)
    put(rule, 0, headerHeight - 0.5, rect.width, 0.5)
    groupStrip.isHidden = !displaysGroups
    if displaysGroups {
      put(groupStrip, 0, headerHeight, rect.width, stripHeight)
      layoutGroupStrip(groups, width: rect.width, height: stripHeight, style: style)
    }
    workspace.canvas.put(self, rect.minX, rect.minY, rect.width, height)
    var room = rect.divided(atDistance: height, from: .minYEdge).remainder
    pinnedList.isHidden = files != nil || !showPinned
    if !pinnedList.isHidden {
      let division = room.divided(atDistance: 176, from: .maxXEdge)
      room = division.remainder
      let sidebar = division.slice
      workspace.canvas.put(pinnedList, sidebar.minX, sidebar.minY, sidebar.width, sidebar.height)
      layoutPinnedList(width: sidebar.width)
    }
    empty.isHidden = !terminals.isEmpty || files != nil || count > 0
    if !empty.isHidden {
      empty.paint(style.canvas)
      workspace.canvas.put(empty, room.minX, room.minY, room.width, room.height)
      emptyLabel.font = style.font(-2)
      emptyLabel.textColor = style.muted
      emptyLabel.alignment = .center
      emptyLabel.lineBreakMode = .byTruncatingTail
      empty.put(emptyLabel, 8, max(8, room.height / 2 - 28), max(0, room.width - 16), 20)
      emptyNew.imagePosition = .imageLeading
      emptyNew.imageHugsTitle = true
      emptyNew.contentTintColor = style.text
      emptyNew.isEnabled = allowed && !opening
      emptyNew.paint(style.panel, style.corner(8), style.line)
      let width = ceil(emptyNew.intrinsicContentSize.width) + 24
      empty.put(emptyNew, max(0, (room.width - width) / 2), max(30, room.height / 2), width, 28)
    }
    return room
  }

  private var canShowFiles: Bool {
    workspace?.server is any ProjectFilesReader && workspace?.allowsWorkspaceOperation("filesystem:read") == true
  }

  private func openFiles() {
    guard canShowFiles, filesPane == nil, let workspace else { return }
    workspace.toggleWorkspaceSplit(.terminal)
    workspace.inspectFiles()
  }

  private func showAddGroupMenu() {
    guard let workspace else { return }
    let menu = NSMenu()
    menu.chatAction("Terminal", enabled: workspace.allowsWorkspaceOperation("terminal:operate")) { [weak self] in
      guard let self, let workspace = self.workspace, let source else { return }
      restoreFromFiles()
      workspace.splitWorkspaceTerminal(source: source, split: false)
    }
    if filesPane == nil, canShowFiles {
      menu.chatAction("Files") { [weak self] in self?.openFiles() }
    }
    workspace.showWorkspaceMenu(menu, at: addGroup, trailing: false)
  }

  private func restoreFromFiles() {
    guard let workspace, let filesPane else { return }
    workspace.closePane(filesPane)
    workspace.toggleWorkspaceSplit(.terminal)
  }

  private func layoutGroupStrip(_ groups: [[Pane]], width: CGFloat, height: CGFloat, style: Style) {
    guard let workspace else { return }
    groupStrip.paint(style.canvas)
    groupStrip.put(groupScroll, 0, 0, width, height)
    groupRule.paint(style.line)
    groupStrip.put(groupRule, 0, height - 0.5, width, 0.5)
    let representatives = groups.compactMap { workspace.tabs.focusedTerminal(in: $0) }
    for pane in Array(groupButtons.keys) where !representatives.contains(pane) {
      groupButtons.removeValue(forKey: pane)?.removeFromSuperview()
      groupClose.removeValue(forKey: pane)?.removeFromSuperview()
    }
    var x: CGFloat = 8
    func placeTab(_ tab: ActionButton, selected: Bool, maximum: CGFloat) {
      if tab is TerminalDockButton {
        tab.imagePosition = .noImage
      } else { tab.imagePosition = .imageLeading }
      tab.font = style.font(-3)
      tab.contentTintColor = selected ? style.text : style.muted
      tab.setAccessibilityValue(selected)
      tab.paint(selected ? style.hover : .clear, style.corner(6))
      tab.interaction = { [weak tab] hovered, pressed in
        tab?.paint(pressed ? style.pressed : selected || hovered ? style.hover : .clear, style.corner(6))
      }
      let width = min(maximum, ceil(tab.cell?.cellSize.width ?? 60) + (tab is TerminalDockButton ? 30 : 14))
      groupDocument.put(tab, x, 2, width, 24)
      x += width + 2
    }
    filesTab.isHidden = filesPane == nil && !canShowFiles
    if !filesTab.isHidden {
      placeTab(filesTab, selected: filesPane != nil, maximum: 64)
    }
    let allowed = workspace.allowsWorkspaceOperation("terminal:operate")
    var selectedFrame: NSRect?
    for pane in representatives {
      let tab = groupButtons[pane] ?? dragButton { [weak self] in
        guard let self else { return }
        restoreFromFiles()
        activate(pane)
      }
      groupButtons[pane] = tab
      tab.rename = allowed ? { [weak self, weak tab] in
        guard let self, let tab else { return }
        beginRename(pane, over: tab, in: groupDocument)
      } : nil
      let indicator = workspace.terminalIndicator(pane)
      tab.title = workspace.paneTitle(pane) + indicator.suffix
      tab.toolTip = indicator.attention
      tab.setAccessibilityLabel(tab.title)
      tab.image = nil
      tab.alignment = .left
      tab.imagePosition = .noImage
      let selected = filesPane == nil && leaves.contains(pane)
      placeTab(tab, selected: selected, maximum: .greatestFiniteMagnitude)
      tab.alignment = .right
      let close = groupClose[pane] ?? dragButton { [weak self] in
        guard let self, let current = sessionGroups.first(where: { $0.contains(pane) }) else { return }
        self.workspace?.closeTerminalGroup(current)
      }
      groupClose[pane] = close
      tab.contextMenu = { [weak self, weak tab] in
        self?.groupMenu(for: pane) { tab?.rename?() }
      }
      close.contextMenu = tab.contextMenu
      tab.middleClick = close.run
      close.middleClick = close.run
      close.isEnabled = allowed
      close.imagePosition = .imageOnly
      close.toolTip = "Close terminal group"
      close.setAccessibilityLabel("Close \(tab.title)")
      close.contentTintColor = selected ? style.text : style.muted
      close.image = indicator.image
      close.interaction = { [weak close] hovered, pressed in
        close?.image = hovered && allowed
          ? NSImage(systemSymbolName: "xmark", accessibilityDescription: nil)?
            .withSymbolConfiguration(.init(pointSize: 10, weight: .medium))
          : indicator.image
        close?.paint(pressed ? style.pressed : hovered && allowed ? style.hover : .clear, style.corner(6))
      }
      groupDocument.put(close, tab.frame.minX + 3, 3, 22, 22)
      if selected { selectedFrame = tab.frame }
      tab.source = { [weak self] in self?.dragSource(pane) }
      tab.reorders = { [weak self] point in
        guard let self, let target = groupTab(at: point), let button = groupButtons[target] else { return false }
        reorderGroup(pane, relativeTo: target, after: button.convert(point, from: nil).x >= button.bounds.midX)
        return true
      }
    }
    addGroup.contentTintColor = style.muted
    addGroup.setInteraction(hover: style.hover, pressed: style.pressed)
    groupDocument.put(addGroup, x, 2, 24, 24)
    groupDocument.frame.size = NSSize(width: max(width, x + 32), height: height)
    if source != lastSelectedGroup, let selectedFrame {
      groupDocument.scrollToVisible(selectedFrame)
    }
    lastSelectedGroup = source
  }

  private func beginRename(_ pane: Pane, over anchor: NSView, in container: NSView) {
    guard let workspace else { return }
    let field = WorkspaceNameField(workspace.paneTitle(pane), label: "Terminal name",
      style: workspace.s, returnFocus: anchor) { [weak workspace] name in
      workspace?.renameDockTerminal(pane, name: name)
    }
    container.put(field, anchor.frame.minX, anchor.frame.minY, anchor.frame.width, 24)
    field.begin()
  }

  private func dragButton(_ run: @escaping () -> Void) -> TerminalDockButton {
    let row = TerminalDockButton()
    row.handlesFirstClick = true
    row.run = run
    row.target = row
    row.action = #selector(ActionButton.invoke)
    row.isBordered = false
    return row
  }

  func acceptsPaneDrop(at point: NSPoint) -> Bool {
    guard filesPane == nil else { return false }
    return !isHidden && bounds.contains(convert(point, from: nil))
      || !pinnedList.isHidden && pinnedList.bounds.contains(pinnedList.convert(point, from: nil))
  }

  func dropFrame(for pane: Pane, at point: NSPoint, in view: NSView) -> NSRect? {
    guard acceptsPaneDrop(at: point) else { return nil }
    if let target = groupTab(at: point), let tab = groupButtons[target] { return tab.convert(tab.bounds, to: view) }
    if !pinnedList.isHidden, pinnedList.bounds.contains(pinnedList.convert(point, from: nil)) {
      return pinnedList.convert(pinnedList.bounds, to: view)
    }
    return groupStrip.isHidden ? convert(bounds, to: view) : groupStrip.convert(groupStrip.bounds, to: view)
  }

  func holds(_ pane: Pane) -> Bool { leaves.contains(pane) }

  func extraMenuItems() -> [NSMenuItem] {
    guard let workspace else { return [] }
    let menu = NSMenu()
    let allowed = workspace.allowsWorkspaceOperation("terminal:operate")
    menu.chatAction(NativeStrings.text("New terminal"), enabled: allowed) { [weak self] in
      guard let self else { return }
      self.workspace?.splitWorkspaceTerminal(source: source, split: false)
    }
    if sessions.count > 1 {
      let list = NSMenuItem(title: NativeStrings.text("Terminals"), action: nil, keyEquivalent: "")
      list.submenu = sessionMenu()
      menu.addItem(list)
    }
    if workspace.leaves.contains(where: { $0.terminalRef == nil }) {
      menu.chatAction(NativeStrings.text("Hide terminal")) { [weak self] in
        self?.workspace?.toggleWorkspaceSplit(.terminal)
      }
    }
    menu.chatAction(NativeStrings.text("Chat details")) { [weak self] in
      guard let self else { return }
      showingDetails.toggle()
      self.workspace?.needsLayout = true
    }
    menu.items.last?.state = showingDetails ? .on : .off
    let items = menu.items
    menu.removeAllItems()
    return items
  }

  private func dragSource(_ pane: Pane) -> DragSource? {
    guard let workspace else { return nil }
    return DragSource(title: workspace.paneTitle(pane), symbol: pane.symbol, pane: pane) { [weak workspace] in
      guard let workspace else { return nil }
      let groups = workspace.tabs.inactiveTerminalGroups
      let group = groups.first { $0.leaves.contains(pane) } ?? .pane(pane)
      workspace.tabs.inactiveTerminalGroups.removeAll { $0.leaves.contains(pane) }
      return workspace.tabs.insert(group, focused: pane)
    }
  }

  private func groupTab(at point: NSPoint) -> Pane? {
    groupButtons.first { pane, tab in
      !groupStrip.isHidden && groupScroll.bounds.contains(groupScroll.convert(point, from: nil))
        && (tab.bounds.contains(tab.convert(point, from: nil))
          || groupClose[pane].map { $0.bounds.contains($0.convert(point, from: nil)) } == true)
    }?.key
  }

  func reorderGroup(_ pane: Pane, relativeTo target: Pane, after: Bool) {
    guard let workspace, workspace.allowsWorkspaceOperation("terminal:operate") else { return }
    let groups = sessionGroups
    guard let from = groups.firstIndex(where: { $0.contains(pane) }),
      let to = groups.firstIndex(where: { $0.contains(target) }), from != to else { return }
    var ordered = groups
    let group = ordered.remove(at: from)
    ordered.insert(group, at: to - (from < to ? 1 : 0) + (after ? 1 : 0))
    let members = Set(groups.flatMap { $0 })
    workspace.tabs.terminalSurfaceOrder.removeAll(where: members.contains)
    workspace.tabs.terminalSurfaceOrder.append(contentsOf: ordered.compactMap(\.first))
    workspace.needsLayout = true
    workspace.changed?()
  }

  func finishDrag(_ pane: Pane, at point: NSPoint) {
    guard let workspace else { return }
    let group = groupTab(at: point)
    let pinned = !pinnedList.isHidden ? rowTargets.first { _, row in
      pinnedList.bounds.contains(pinnedList.convert(point, from: nil))
        && row.bounds.contains(row.convert(point, from: nil))
    }?.0 : nil
    let overStrip = !groupStrip.isHidden && groupStrip.bounds.contains(groupStrip.convert(point, from: nil))
    let overList = !pinnedList.isHidden && pinnedList.bounds.contains(pinnedList.convert(point, from: nil))
    let overTerminal = workspace.pane(at: point)?.0
    workspace.workspaceMenu?.dismiss(restoreFocus: false)
    if let target = group ?? pinned {
      if !sessionGroups.contains(where: { $0.contains(pane) && $0.contains(target) }) {
        move(pane, toGroupContaining: target)
      }
    } else if let target = overTerminal, leaves.contains(target), let host = workspace.panes[target] {
      move(pane, toGroupContaining: target, side: PaneDrop(at: host.convert(point, from: nil), in: host.bounds))
    } else if overStrip || overList || bounds.contains(convert(point, from: nil)) {
      move(pane, toGroupContaining: nil)
    }
  }

  private func bindDrag(_ row: ActionButton, pane: Pane) {
    (row as? TerminalDockButton)?.source = { [weak self] in self?.dragSource(pane) }
  }

  func move(_ pane: Pane, toGroupContaining target: Pane?, side: PaneDrop = .bottom) {
    guard let workspace, workspace.allowsWorkspaceOperation("terminal:operate"),
      let tab = workspace.tabs.active, let layout = workspace.tabs.layout, let source,
      let active = layout.terminalGroup(containing: source),
      let from = sessionGroups.first(where: { $0.contains(pane) }),
      pane != target, target != nil || from.count > 1
    else { return }
    let destination = target.flatMap { target in sessionGroups.first { $0.contains(target) } }
    let sameGroup = target.map(from.contains) == true
    guard sameGroup || side == .swap || (destination?.count ?? 0) < Layout.limit else { return }
    var parked = workspace.tabs.inactiveTerminalGroups
    func tree(for representative: Pane) -> Layout {
      if active.leaves.contains(representative) { return active }
      return parked.first { $0.leaves.contains(representative) } ?? .pane(representative)
    }
    let origin = tree(for: pane)
    let receiving = target.map(tree)
    parked.removeAll { $0.leaves.contains(pane) || $0 == receiving }
    let remaining = origin.removing(pane)
    let next: Layout
    if let target, let receiving {
      if side == .swap {
        if sameGroup {
          next = origin.swapping(pane, target)
        } else {
          next = receiving.replacing(target, with: .pane(pane))
          parked.append(origin.replacing(pane, with: .pane(target)))
        }
      } else {
        guard let base = sameGroup ? remaining : receiving else { return }
        next = base.replacing(target, with: side.placing(.pane(pane), at: target))
        if !sameGroup, let remaining { parked.append(remaining) }
      }
    } else {
      next = .pane(pane)
      if let remaining { parked.append(remaining) }
    }
    if origin != active && receiving != active { parked.append(active) }
    if !sameGroup {
      if side == .swap, let target {
        workspace.tabs.terminalSurfaceOrder = workspace.tabs.terminalSurfaceOrder.map {
          $0 == pane ? target : $0 == target ? pane : $0
        }
      } else {
        workspace.tabs.terminalSurfaceOrder = workspace.tabs.terminalSurfaceOrder.compactMap {
          $0 == pane ? remaining?.leaves.first : $0
        }
      }
    }
    workspace.tabs.inactiveTerminalGroups = parked
    workspace.tabs.replace(tab, with: layout.replacingGroup(active, with: next))
    workspace.tabs.remember(pane, in: tab)
    workspace.displayTab()
    workspace.focus(pane)
  }

  private func openList() {
    guard let workspace else { return }
    if workspace.workspaceMenu?.dismissalTrigger === list {
      workspace.workspaceMenu?.dismiss()
    } else if showPinned {
      togglePin()
    } else {
      workspace.showWorkspaceMenu(sessionMenu(), at: list, trailing: true, width: 210)
      workspace.workspaceMenu?.dismissalTrigger = list
    }
  }

  func groupMenu(for pane: Pane, rename: @escaping () -> Void) -> NSMenu? {
    let groups = sessionGroups
    guard let index = groups.firstIndex(where: { $0.contains(pane) }) else { return nil }
    let menu = NSMenu()
    let allowed = workspace?.allowsWorkspaceOperation("terminal:operate") == true
    menu.chatAction("Rename", enabled: allowed, run: rename)
    menu.chatAction("Close", enabled: allowed) { [weak self] in
      self?.workspace?.closeTerminalGroup(groups[index])
    }
    menu.chatAction("Close others", enabled: allowed && groups.count > 1) { [weak self] in
      self?.workspace?.closeTerminalGroup(groups.enumerated().filter { $0.offset != index }.flatMap(\.element))
    }
    menu.chatAction("Close to the right", enabled: allowed && index < groups.count - 1) { [weak self] in
      self?.workspace?.closeTerminalGroup(groups.dropFirst(index + 1).flatMap { $0 })
    }
    menu.chatAction("Close all", enabled: allowed) { [weak self] in
      self?.workspace?.closeTerminalGroup(groups.flatMap { $0 })
    }
    return menu
  }

  func sessionMenu() -> NSMenu {
    let menu = NSMenu()
    if listCanPin {
      menu.chatAction("Pin the terminal list") { [weak self] in self?.togglePin() }
      menu.items.last?.state = workspace?.tabs.terminalListPinned == true ? .on : .off
      menu.addItem(.separator())
    }
    for group in sessionGroups where !group.isEmpty {
      if menu.items.last?.isSeparatorItem == false { menu.addItem(.separator()) }
      for pane in group {
        let indicator = workspace?.terminalIndicator(pane)
        let name = workspace?.paneTitle(pane) ?? "Terminal"
        menu.chatAction(name + (indicator?.suffix ?? "")) { [weak self] in self?.activate(pane) }
        menu.items.last?.state = pane == source ? .on : .off
        menu.items.last?.image = indicator?.image
        menu.items.last?.toolTip = indicator?.attention
        let actions = actions(for: pane) { [weak self] in
          self?.workspace?.workspaceMenu?.rename(pane)
        }
        if let close = actions.item(withTitle: "Close Terminal") {
          menu.items.last?.representedObject = WorkspaceMenuRowActions(menu: actions, close: close,
            pane: pane, name: name, rename: { [weak workspace] value in workspace?.renameDockTerminal(pane, name: value) }, drop: { [weak self] point in self?.finishDrag(pane, at: point) })
        }
      }
    }
    return menu
  }

  private struct PinnedRows: Equatable {
    let groups: [[Pane]]
    let labels: [String]
    let active: Pane?
    let allowed: Bool
    let appearance, ink: NSColor
  }

  private var pinnedRows: PinnedRows?
  private func layoutPinnedList(width: CGFloat) {
    guard let workspace else { return }
    let style = workspace.s
    let groups = sessionGroups
    let allowed = workspace.allowsWorkspaceOperation("terminal:operate")
    let state = PinnedRows(groups: groups, labels: groups.flatMap { $0 }.map { workspace.paneTitle($0) + workspace.terminalIndicator($0).suffix },
      active: source, allowed: allowed, appearance: style.panel, ink: style.text)
    guard state != pinnedRows || listRows.frame.width != width else { return }
    pinnedRows = state
    listRows.subviews = []
    rowTargets = []
    listRows.paint(style.panel)
    let caption = style.label("Terminals", -3, style.muted)
    listRows.put(caption, 8, 5, width - 40, 20)
    let pin = style.button("Pin the terminal list", "pin.fill") { [weak self] in self?.togglePin() }
    pin.setAccessibilityValue(true)
    listRows.put(pin, width - 30, 0, 28, 28)
    var y: CGFloat = 28
    for (index, group) in groups.enumerated() {
      if index > 0 {
        let divider = Surface()
        divider.paint(style.line)
        listRows.put(divider, 8, y + 3, width - 16, 0.5)
        y += 7
      }
      for pane in group {
        let indicator = workspace.terminalIndicator(pane)
        let name = workspace.paneTitle(pane) + indicator.suffix
        let row = dragButton { [weak self] in self?.activate(pane) }
        bindDrag(row, pane: pane)
        row.title = name
        row.setAccessibilityLabel(name)
        row.toolTip = indicator.attention
        row.font = style.font(-3, pane == source ? .medium : .regular)
        rowTargets.append((pane, row))
        row.menu = actions(for: pane) { [weak self, weak row] in
          if let self, let row { beginRename(pane, over: row, in: listRows) }
        }
        row.rename = allowed ? { [weak self, weak row] in
          if let self, let row { beginRename(pane, over: row, in: listRows) }
        } : nil
        row.title = ""
        let ink = pane == source ? style.text : style.muted
        let title = style.label(name, -3, ink, pane == source ? .medium : .regular)
        title.setAccessibilityElement(false)
        row.put(title, 30, 5, width - 48, 18)
        listRows.put(row, 6, y, width - 12, 28)
        let close = style.button("Close Terminal", "xmark") { [weak self] in
          self?.workspace?.closeTerminalFromList(pane)
        }
        close.isEnabled = allowed
        close.menu = row.menu
        row.configureTerminalRow(close: close, icon: indicator.image, selected: pane == source, style: style)
        listRows.put(close, 10, y + 3, 22, 22)
        y += 28
      }
    }
    listRows.frame = NSRect(x: 0, y: 0, width: width, height: y + 4)
  }

  private func actions(for pane: Pane, rename: @escaping () -> Void) -> NSMenu {
    let menu = NSMenu()
    let allowed = workspace?.allowsWorkspaceOperation("terminal:operate") == true
    menu.chatAction("Rename", enabled: allowed) { rename() }
    menu.chatAction("Close Terminal", enabled: allowed) { [weak self] in
      self?.workspace?.workspaceMenu?.dismiss()
      self?.workspace?.closeTerminalFromList(pane)
    }
    return menu
  }

  private func togglePin() {
    guard let workspace else { return }
    workspace.tabs.terminalListPinned.toggle()
    workspace.needsLayout = true
    workspace.changed?()
  }

  private func activate(_ pane: Pane) {
    guard let workspace else { return }
    if let id = workspace.tabs.containing(pane) {
      if id != workspace.tabs.active { workspace.tabs.remember(pane, in: id); workspace.selectTab(id) }
      else { workspace.focus(pane) }
    } else if let layout = workspace.tabs.layout, let id = workspace.tabs.active {
      let active = source.flatMap { layout.terminalGroup(containing: $0) }
      guard let target = active ?? workspace.emptyStandaloneTerminal.map(Layout.pane)
        ?? (workspace.contextChat?.id ?? workspace.primary?.id).map({ .pane(.chat($0)) }) else { return }
      let index = workspace.tabs.inactiveTerminalGroups.firstIndex { $0.leaves.contains(pane) }
      let saved = index.map { workspace.tabs.inactiveTerminalGroups.remove(at: $0) } ?? .pane(pane)
      guard saved.leaves.count <= Layout.limit,
        saved.leaves.allSatisfy({ workspace.tabs.containing($0) == nil })
      else {
        if let index { workspace.tabs.inactiveTerminalGroups.insert(saved, at: index) }
        workspace.report("Close a pane before opening this terminal group.")
        return
      }
      if let active {
        workspace.tabs.inactiveTerminalGroups.append(active)
        workspace.arrangePanes(layout.replacingGroup(active, with: saved))
      } else {
        workspace.tabs.emptyTerminalDocks.remove(id)
        workspace.tabs.emptyTerminalDirectories[id] = nil
        let next = if target.leaves.first?.terminalRef != nil { saved }
          else { layout.replacingGroup(target, with: .split(UUID(), false, 0.6, target, saved)) }
        workspace.arrangePanes(next)
      }
      workspace.focus(pane)
    }
  }
}

extension ActionButton {
  func configureTerminalRow(close: ActionButton, icon: NSImage?, selected: Bool, style: Style) {
    let base = selected ? style.sidebarSelected : NSColor.clear
    let cross = NSImage(systemSymbolName: "xmark", accessibilityDescription: nil)?
      .withSymbolConfiguration(.init(pointSize: 10, weight: .medium))
    close.image = icon
    close.contentTintColor = selected ? style.text : style.muted
    paint(base, style.corner(4))
    interaction = { [weak self, weak close] hovered, pressed in
      self?.paint(pressed ? style.pressed : hovered ? style.hover : base, style.corner(4))
      if let close, close.isEnabled { close.image = hovered ? cross : icon }
    }
    close.interaction = { [weak close] hovered, pressed in
      guard let close, close.isEnabled else { return }
      close.image = hovered ? cross : icon
      close.paint(pressed ? style.pressed : hovered ? style.hover : .clear, style.corner(4))
    }
  }
}
