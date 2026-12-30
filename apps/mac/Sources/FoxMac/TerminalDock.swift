import AppKit
import FoxKit

final class TerminalDock: Surface {
  private weak var workspace: Workspace?
  private let initialStyle: Style
  private let title = NSTextField(labelWithString: "Terminal")
  private let rule = Surface()
  private let focusRule = Surface()
  private let detailsBody = NSTextField(labelWithString: "")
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
    guard let self, let workspace, let id = workspace.tabs.active else { return }
    workspace.zoomedTerminalTab = workspace.zoomedTerminalTab == id ? nil : id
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
    return workspace.selected.flatMap { leaves.contains($0) ? $0 : nil } ?? leaves.first
  }
  private var sessions: [Pane] {
    guard let workspace, let chat = source?.chatID else { return [] }
    return leaves + workspace.terminals.compactMap { terminal in
      let pane = Pane.terminal(terminal.threadId, terminal.terminalId)
      return terminal.threadId == chat && !leaves.contains(pane) ? pane : nil
    }
  }

  init(_ workspace: Workspace) {
    self.workspace = workspace
    initialStyle = workspace.s
    super.init(frame: .zero)
    subviews = [title, details, list, split, new, zoom, hide, close, rule, focusRule, detailsBody]
    pinnedList.documentView = listRows
    pinnedList.drawsBackground = false
    pinnedList.hasVerticalScroller = true
    workspace.canvas.addSubview(self)
    workspace.canvas.addSubview(pinnedList)
  }

  required init?(coder: NSCoder) { fatalError() }

  private func button(_ title: String, _ image: String, _ run: @escaping () -> Void) -> ActionButton {
    initialStyle.button(title, image, run)
  }

  func remove() {
    pinnedList.removeFromSuperview()
    removeFromSuperview()
  }

  func place(in rect: NSRect, terminals: [Pane]) -> NSRect {
    guard let workspace else { return rect }
    leaves = terminals
    let style = workspace.s
    let expanded = workspace.zoomedTerminalTab != nil && workspace.zoomedTerminalTab == workspace.tabs.active
    let isDocked = workspace.leaves.contains { $0.terminalRef == nil }
    let chat = source?.chatID.flatMap { id in workspace.shell.chats.first { $0.id == id } }
    let allowed = workspace.allowsWorkspaceOperation("terminal:operate")
    let count = sessions.count
    listCanPin = rect.width >= 520
    showPinned = listCanPin && count > 1 && workspace.tabs.terminalListPinned && !expanded
    list.title = "\(count) terminals"
    list.setAccessibilityLabel(list.title)
    list.imagePosition = .imageTrailing
    hide.toolTip = "Hide Terminal (⌘J)"
    hide.setAccessibilityLabel("Hide Terminal")
    zoom.toolTip = expanded ? "Restore panel size" : "Maximize panel"
    zoom.setAccessibilityLabel(zoom.toolTip)
    zoom.image = NSImage(systemSymbolName: expanded ? "arrow.down.right.and.arrow.up.left"
      : "arrow.up.left.and.arrow.down.right", accessibilityDescription: nil)?
      .withSymbolConfiguration(.init(pointSize: 13, weight: .regular))
    split.isEnabled = allowed && workspace.leaves.count < 4
    new.isEnabled = allowed
    close.isEnabled = allowed
    details.imagePosition = .imageLeading
    details.title = "Chat details"
    let controls: [(ActionButton, CGFloat)] = [
      (details, chat == nil || rect.width < 365 ? 0 : 96),
      (list, count > 1 ? 88 : 0), (split, 25), (new, 25),
      (close, count == 1 ? 25 : 0), (zoom, 28), (hide, isDocked ? 28 : 0),
    ]
    var x = rect.width - 8 - controls.reduce(0) { $0 + $1.1 }
    for (control, width) in controls {
      control.isHidden = width == 0
      control.font = style.font(-2)
      control.contentTintColor = style.muted
      control.setInteraction(hover: style.hover, pressed: style.pressed)
      put(control, x, 2, width, 28)
      x += width
    }
    paint(style.panel)
    title.font = style.font(-2, .medium)
    title.textColor = style.text
    title.lineBreakMode = .byTruncatingTail
    put(title, 12, 6, max(0, rect.width - 12 - controls.reduce(0) { $0 + $1.1 } - 10), 20)
    focusRule.paint(style.accent)
    focusRule.isHidden = workspace.selected.map { !leaves.contains($0) } ?? true
    put(focusRule, 0, 0, rect.width, 2)
    let detailHeight: CGFloat = showingDetails && chat != nil ? 26 : 0
    detailsBody.isHidden = detailHeight == 0
    if let chat, detailHeight > 0 {
      detailsBody.stringValue = chat.title
      detailsBody.font = style.font(-2)
      detailsBody.textColor = style.muted
      put(detailsBody, 12, 32, max(0, rect.width - 24), detailHeight)
    }
    let height = 32 + detailHeight
    rule.paint(style.line)
    put(rule, 0, height - 0.5, rect.width, 0.5)
    workspace.canvas.put(self, rect.minX, rect.minY, rect.width, height)
    var room = rect.divided(atDistance: height, from: .minYEdge).remainder
    pinnedList.isHidden = !showPinned
    if showPinned {
      let division = room.divided(atDistance: 176, from: .maxXEdge)
      room = division.remainder
      let sidebar = division.slice
      workspace.canvas.put(pinnedList, sidebar.minX, sidebar.minY, sidebar.width, sidebar.height)
      layoutPinnedList(width: sidebar.width)
    }
    return room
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
    for group in [sessions.filter { leaves.contains($0) }, sessions.filter { !leaves.contains($0) }] where !group.isEmpty {
      if menu.items.last?.isSeparatorItem == false { menu.addItem(.separator()) }
      for pane in group {
        menu.chatAction(workspace?.paneTitle(pane) ?? "Terminal") { [weak self] in self?.activate(pane) }
        menu.items.last?.state = pane == source ? .on : .off
        menu.items.last?.representedObject = actions(for: pane)
      }
    }
    return menu
  }

  private var pinnedNames = [String]()
  private func layoutPinnedList(width: CGFloat) {
    guard let workspace else { return }
    let names = sessions.map(workspace.paneTitle)
    let key = [String(describing: workspace.selected), String(workspace.s.dark)] + names
    guard key != pinnedNames || listRows.frame.width != width else { return }
    pinnedNames = key
    let style = workspace.s
    listRows.subviews = []
    listRows.paint(style.panel)
    let caption = style.label("Terminals", -3, style.muted)
    listRows.put(caption, 8, 5, width - 40, 20)
    let pin = style.button("Pin the terminal list", "pin.fill") { [weak self] in self?.togglePin() }
    listRows.put(pin, width - 30, 0, 28, 28)
    var y: CGFloat = 28
    for pane in sessions {
      let row = style.button(workspace.paneTitle(pane)) { [weak self] in self?.activate(pane) }
      row.alignment = .left
      row.menu = actions(for: pane)
      row.contentTintColor = style.text
      row.paint(pane == workspace.selected ? style.activeTab : .clear, 6)
      listRows.put(row, 6, y, width - 12, 28)
      y += 28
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
    } else if let source, let layout = workspace.tabs.layout {
      workspace.arrangePanes(layout.replacing(source, with: .pane(pane)))
      workspace.focus(pane)
    }
  }
}
