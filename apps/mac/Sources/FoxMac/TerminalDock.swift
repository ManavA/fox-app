import AppKit
import FoxKit

final class TerminalDock: Surface {
  private weak var workspace: Workspace?
  private let initialStyle: Style
  private let title = NSTextField(labelWithString: "Terminal")
  private let rule = Surface()
  private let focusRule = Surface()
  private let groupStrip = Surface()
  private let groupRule = Surface()
  private var groupButtons = [Pane: ActionButton]()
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
    guard let workspace, let chat = source?.chatID else { return [] }
    let known = Set(workspace.terminals.filter {
      $0.threadId == chat && $0.status != "closed" && ($0.agent != nil || $0.status != "exited")
    }.map { Pane.terminal(chat, $0.terminalId) })
    let saved = workspace.tabs.inactiveTerminalGroups.map {
      $0.leaves.filter { known.contains($0) && !leaves.contains($0) }
    }.filter { !$0.isEmpty }
    let grouped = Set(leaves + saved.flatMap { $0 })
    let ungrouped = workspace.terminals.compactMap { terminal -> [Pane]? in
      let pane = Pane.terminal(terminal.threadId, terminal.terminalId)
      return known.contains(pane) && !grouped.contains(pane) ? [pane] : nil
    }
    let order = Dictionary(workspace.terminals.enumerated().map { ($0.element.ref, $0.offset) },
      uniquingKeysWith: min)
    func firstIndex(_ group: [Pane]) -> Int {
      group.compactMap { $0.terminalRef.flatMap { order[$0] } }.min() ?? order.count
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
    subviews = [title, details, list, split, new, zoom, hide, close, rule, focusRule, detailsBody, groupStrip]
    groupStrip.subviews = [groupRule, filesTab, addGroup]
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
    let chat = source?.chatID.flatMap { id in workspace.shell.chats.first { $0.id == id } }
    let allowed = workspace.allowsWorkspaceOperation("terminal:operate")
    let groups = sessionGroups
    let count = groups.reduce(0) { $0 + $1.count }
    let displaysGroups = files != nil || (isDocked && groups.count > 1)
    listCanPin = rect.width >= 720
    showPinned = listCanPin && count > 1 && workspace.tabs.terminalListPinned && workspace.zoomed == nil
    list.title = rect.width < 272 ? "\(count)" : "\(count) terminals"
    list.setAccessibilityLabel("\(count) terminals")
    list.imagePosition = .imageTrailing
    hide.toolTip = "Hide Terminal (⌘J)"
    hide.setAccessibilityLabel("Hide Terminal")
    zoom.toolTip = expanded ? "Restore panel size" : "Maximize panel"
    zoom.setAccessibilityLabel(zoom.toolTip)
    zoom.image = NSImage(systemSymbolName: expanded ? "arrow.down.right.and.arrow.up.left"
      : "arrow.up.left.and.arrow.down.right", accessibilityDescription: nil)?
      .withSymbolConfiguration(.init(pointSize: 13, weight: .regular))
    split.isEnabled = allowed && leaves.count < 4
    new.isEnabled = allowed
    close.isEnabled = allowed
    details.imagePosition = rect.width < 365 ? .imageOnly : .imageLeading
    details.title = "Chat details"
    details.setAccessibilityValue(showingDetails)
    list.setAccessibilityValue(showPinned)
    let controls: [(ActionButton, CGFloat)] = [
      (details, chat == nil ? 0 : rect.width < 365 ? 24 : 100),
      (list, count > 1 ? (rect.width < 272 ? 38 : 88) : 0), (split, 24), (new, 24),
      (close, count == 1 ? 24 : 0), (zoom, isDocked || expanded ? 32 : 0), (hide, isDocked ? 32 : 0),
    ]
    var x = rect.width - 8 - controls.reduce(0) { $0 + $1.1 }
    for (control, width) in controls {
      control.isHidden = files != nil || width == 0
      control.font = style.font(-3)
      control.contentTintColor = style.muted
      control.setInteraction(hover: style.hover, pressed: style.pressed)
      put(control, x, 4, width, 24)
      x += width
    }
    paint(style.panel)
    title.isHidden = hasRenameField || displaysGroups
    title.font = style.font(-3, .medium)
    title.textColor = style.text
    title.lineBreakMode = .byTruncatingTail
    put(title, 12, 6, max(0, rect.width - 12 - controls.reduce(0) { $0 + $1.1 } - 10), 20)
    focusRule.paint(style.paneFocusInk())
    focusRule.isHidden = files != nil || (workspace.selected.map { !leaves.contains($0) } ?? true)
    put(focusRule, 0, 0, rect.width, 2)
    let detailHeight: CGFloat
    if let chat, files == nil, showingDetails {
      detailHeight = min(rect.height * 0.4, detailsBody.show(chat, in: workspace, width: rect.width))
      put(detailsBody, 0, 32, rect.width, detailHeight)
    } else {
      detailHeight = 0
      detailsBody.close()
    }
    detailsBody.isHidden = detailHeight == 0
    let headerHeight: CGFloat = files == nil ? 32 + detailHeight : 0
    let stripHeight: CGFloat = displaysGroups ? 46 : 0
    let height = headerHeight + stripHeight
    rule.isHidden = files != nil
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
    groupRule.paint(style.line)
    groupStrip.put(groupRule, 0, height - 0.5, width, 0.5)
    let representatives = groups.compactMap { workspace.tabs.focusedTerminal(in: $0) }
    for pane in Array(groupButtons.keys) where !representatives.contains(pane) {
      groupButtons.removeValue(forKey: pane)?.removeFromSuperview()
    }
    var x: CGFloat = 8
    func placeTab(_ tab: ActionButton, selected: Bool, maximum: CGFloat) {
      tab.imagePosition = .imageLeading
      tab.font = style.font(-3, selected ? .medium : .regular)
      tab.contentTintColor = selected ? style.text : style.muted
      tab.setAccessibilityValue(selected)
      tab.paint(selected ? style.activeTab : .clear, 6)
      tab.interaction = { [weak tab] hovered, pressed in
        tab?.paint(selected ? style.activeTab : pressed ? style.pressed : hovered ? style.hover : .clear, 6)
      }
      let width = min(maximum, ceil(tab.cell?.cellSize.width ?? 60) + 14)
      groupStrip.put(tab, x, 10, width, 24)
      x += width + 2
    }
    filesTab.isHidden = filesPane == nil && !canShowFiles
    if !filesTab.isHidden {
      placeTab(filesTab, selected: filesPane != nil, maximum: 64)
    }
    let maximum = max(0, min(160, (width - x - 34) / CGFloat(max(1, representatives.count))))
    for pane in representatives {
      let button = groupButtons[pane] ?? self.button("Terminal", "terminal") { [weak self] in
        guard let self else { return }
        restoreFromFiles()
        activate(pane)
      }
      groupButtons[pane] = button
      button.title = workspace.paneTitle(pane)
      button.setAccessibilityLabel(button.title)
      placeTab(button, selected: filesPane == nil && leaves.contains(pane), maximum: maximum)
    }
    addGroup.contentTintColor = style.muted
    addGroup.setInteraction(hover: style.hover, pressed: style.pressed)
    groupStrip.put(addGroup, x, 10, 24, 24)
  }

  private func openList() {
    guard let workspace else { return }
    if showPinned {
      togglePin()
    } else {
      workspace.showWorkspaceMenu(sessionMenu(), at: list, trailing: true, width: 210)
    }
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
        menu.chatAction(workspace?.paneTitle(pane) ?? "Terminal") { [weak self] in self?.activate(pane) }
        menu.items.last?.state = pane == source ? .on : .off
        menu.items.last?.image = NSImage(systemSymbolName: pane.symbol, accessibilityDescription: nil)?
          .withSymbolConfiguration(.init(pointSize: 12, weight: .regular))
        let actions = actions(for: pane)
        if let close = actions.item(withTitle: "Close Terminal") {
          menu.items.last?.representedObject = WorkspaceMenuRowActions(menu: actions, close: close)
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
    let state = PinnedRows(groups: groups, labels: groups.flatMap { $0 }.map(workspace.paneTitle),
      active: source, allowed: allowed, appearance: style.panel, ink: style.text)
    guard state != pinnedRows || listRows.frame.width != width else { return }
    pinnedRows = state
    listRows.subviews = []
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
        let name = workspace.paneTitle(pane)
        let row = style.button(name) { [weak self] in self?.activate(pane) }
        row.alignment = .left
        row.menu = actions(for: pane)
        row.contentTintColor = style.text
        row.paint(pane == source ? style.activeTab : .clear, 6)
        listRows.put(row, 6, y, width - 40, 28)
        let close = style.button("Close Terminal", "xmark") { [weak self] in
          self?.workspace?.closeTerminalFromList(pane)
        }
        close.isEnabled = allowed
        listRows.put(close, width - 34, y, 28, 28)
        y += 28
      }
    }
    listRows.frame = NSRect(x: 0, y: 0, width: width, height: y + 4)
  }

  private func actions(for pane: Pane) -> NSMenu {
    let menu = NSMenu()
    let allowed = workspace?.allowsWorkspaceOperation("terminal:operate") == true
    menu.chatAction("Rename", enabled: allowed) { [weak self] in
      guard let self else { return }
      workspace?.workspaceMenu?.dismiss()
      activate(pane)
      workspace?.panes[pane]?.renameTerminal()
    }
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
    } else if let source, let layout = workspace.tabs.layout,
      let active = layout.terminalGroup(containing: source)
    {
      let index = workspace.tabs.inactiveTerminalGroups.firstIndex { $0.leaves.contains(pane) }
      let saved = index.map { workspace.tabs.inactiveTerminalGroups.remove(at: $0) } ?? .pane(pane)
      guard saved.leaves.count <= 4,
        saved.leaves.allSatisfy({ workspace.tabs.containing($0) == nil })
      else {
        if let index { workspace.tabs.inactiveTerminalGroups.insert(saved, at: index) }
        workspace.report("Close a pane before opening this terminal group.")
        return
      }
      workspace.tabs.inactiveTerminalGroups.append(active)
      workspace.arrangePanes(layout.replacingGroup(active, with: saved))
      workspace.focus(pane)
    }
  }
}
