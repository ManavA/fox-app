import AppKit
import FoxKit

final class WorkspaceTitleBar: Surface {
  override var mouseDownCanMoveWindow: Bool { false }

  override func mouseDown(with event: NSEvent) {
    guard let window else { return }
    if event.clickCount == 2 {
      switch UserDefaults.standard.string(forKey: "AppleActionOnDoubleClick") {
      case "Minimize": window.performMiniaturize(nil)
      case "None": break
      default: window.performZoom(nil)
      }
    } else {
      window.performDrag(with: event)
    }
  }
}

final class TabScroll: OverlayScroll {
  override var mouseDownCanMoveWindow: Bool { false }

  override func scrollWheel(with event: NSEvent) {
    guard let documentView else { return }
    let delta = abs(event.scrollingDeltaX) > abs(event.scrollingDeltaY)
      ? event.scrollingDeltaX : event.scrollingDeltaY
    let step = event.hasPreciseScrollingDeltas ? 1.0 : 16.0
    let limit = max(0, documentView.frame.width - contentView.bounds.width)
    let x = contentView.bounds.minX - delta * step
    contentView.scroll(to: NSPoint(x: min(limit, max(0, x)), y: 0))
    reflectScrolledClipView(contentView)
  }
}

final class TabStrip: Surface {
  var exited: (() -> Void)?
  override var mouseDownCanMoveWindow: Bool { false }
  override func updateTrackingAreas() {
    super.updateTrackingAreas()
    for area in trackingAreas where area.owner === self { removeTrackingArea(area) }
    addTrackingArea(
      NSTrackingArea(
        rect: .zero, options: [.activeAlways, .mouseEnteredAndExited, .inVisibleRect], owner: self))
  }
  func raise(_ tab: WorkspaceTab) {
    sortSubviews(
      { first, second, context in
        guard let context else { return .orderedSame }
        let raised = Unmanaged<WorkspaceTab>.fromOpaque(context).takeUnretainedValue()
        if first === second { return .orderedSame }
        if first === raised { return .orderedDescending }
        if second === raised { return .orderedAscending }
        return .orderedSame
      }, context: Unmanaged.passUnretained(tab).toOpaque())
  }

  override func mouseExited(with event: NSEvent) { exited?() }
}

final class TabButton: ActionButton {
  weak var workspace: Workspace?
  var tabID = ""
  override var mouseDownCanMoveWindow: Bool { false }
  override var acceptsFirstResponder: Bool { true }
  override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
  override func hitTest(_ point: NSPoint) -> NSView? {
    super.hitTest(point) == nil ? nil : self
  }

  override func mouseDown(with event: NSEvent) {
    highlight(true)
    workspace?.beginDrag(tab: tabID, pane: nil, at: event.locationInWindow)
  }

  override func mouseDragged(with event: NSEvent) {
    workspace?.trackDrag(at: event.locationInWindow)
  }

  override func mouseUp(with event: NSEvent) {
    highlight(false)
    workspace?.endDrag(at: event.locationInWindow)
  }

  override func otherMouseUp(with event: NSEvent) {
    if event.buttonNumber == 2 { workspace?.close(tabID) }
  }

  @objc func activateTab() { workspace?.selectTab(tabID) }

  override func menu(for event: NSEvent) -> NSMenu? { workspace?.tabMenu(tabID) }

  @objc func runTabAction(_ item: NSMenuItem) {
    guard let action = TabAction(rawValue: item.tag) else { return }
    workspace?.perform(action, on: tabID)
  }
}

enum TabAction: Int, CaseIterable {
  case close, closeOthers, closeRight, moveLeft, moveRight, detach, rename, markUnread, mute, closeUnused

  var title: String {
    switch self {
    case .close: "Close"
    case .closeOthers: "Close Others"
    case .closeRight: "Close to the Right"
    case .moveLeft: "Move Tab Left"
    case .moveRight: "Move Tab Right"
    case .detach: "Move to New Window"
    case .rename: "Rename"
    case .markUnread: "Mark as unread"
    case .mute: "Mute"
    case .closeUnused: "Close unused tabs"
    }
  }
}

final class WorkspaceTab: Surface {
  let button = TabButton()
  let close: ActionButton
  let title: NSTextField
  let count: NSTextField
  let mark = NSImageView()
  private var active = false
  private var hovering = false
  private var keyboardFocused = false
  private var showsClose: Bool { active || hovering || keyboardFocused }

  init(_ workspace: Workspace, _ id: String) {
    let s = workspace.s
    title = s.label("", -2)
    count = s.label("", -4)
    close = s.button("Close tab", "xmark") { [weak workspace] in workspace?.close(id) }
    super.init(frame: .zero)
    button.workspace = workspace
    button.tabID = id
    button.responderChanged = { [weak self] focused in self?.updateKeyboardFocus(focused) }
    close.responderChanged = { [weak self] focused in self?.updateKeyboardFocus(focused) }
    button.isBordered = false
    button.title = ""
    button.target = button
    button.action = #selector(TabButton.activateTab)
    title.lineBreakMode = .byTruncatingTail
    count.alignment = .center
    for view in [title, count, mark] { view.setAccessibilityElement(false) }
    button.subviews = [mark, title, count]
    subviews = [button, close]
    setAccessibilityElement(false)
  }

  required init?(coder: NSCoder) { fatalError() }
  override var mouseDownCanMoveWindow: Bool { false }

  func bind(
    _ s: Style, name: String, active: Bool, count total: Int, tooltip: String,
    symbol: String, tint: NSColor, status: String?, showsMark: Bool
  ) {
    self.active = active
    close.isHidden = !showsClose
    let edge = active ? s.tabEdge : nil
    paintChrome(s.chromeFill(selected: active, hovering: false), radius: Measures.rowRadius, edge: edge)
    button.interaction = { [weak self] hover, pressed in
      self?.paintChrome(s.chromeFill(selected: active, hovering: hover, pressing: pressed),
        radius: Measures.rowRadius, edge: edge)
    }
    title.stringValue = name
    title.textColor = active ? s.text : s.muted
    title.font = s.font(-2)
    mark.image = s.symbol(symbol, size: Measures.disclosureSymbol)
    mark.isHidden = !showsMark
    mark.contentTintColor = tint
    count.stringValue = total > 1 ? String(total) : ""
    count.font = s.font(-4, .medium)
    count.textColor = s.muted
    count.paint(s.panel, 4)
    count.isHidden = total < 2
    button.toolTip = tooltip
    toolTip = tooltip
    button.setAccessibilityLabel(
      ([name, status, total > 1 ? "\(total) panes" : nil]
        .compactMap { $0 }).joined(separator: ", "))
    button.setAccessibilityRole(.radioButton)
    button.setAccessibilitySelected(active)
    close.setAccessibilityLabel("Close " + name)
    close.image = s.symbol("xmark", size: Measures.disclosureSymbol)
    close.contentTintColor = s.muted
    button.setChromeFocus(s.accent)
    close.setChromeFocus(s.accent)
    close.setInteraction(hover: s.hover, pressed: s.pressed)
    needsLayout = true
  }

  override func updateTrackingAreas() {
    super.updateTrackingAreas()
    for area in trackingAreas where area.owner === self { removeTrackingArea(area) }
    addTrackingArea(NSTrackingArea(
      rect: .zero, options: [.activeInKeyWindow, .mouseEnteredAndExited, .inVisibleRect],
      owner: self))
  }

  override func mouseEntered(with event: NSEvent) { setHovered(true) }
  override func mouseExited(with event: NSEvent) { setHovered(false) }

  private func setHovered(_ value: Bool) {
    hovering = value
    close.isHidden = !showsClose
    needsLayout = true
  }

  private func updateKeyboardFocus(_ focused: Bool) {
    if focused {
      keyboardFocused = true
      close.isHidden = false
      needsLayout = true
      return
    }
    Task { @MainActor [weak self] in
      guard let self else { return }
      let firstResponder = window?.firstResponder
      keyboardFocused = firstResponder === button || firstResponder === close
      close.isHidden = !showsClose
      needsLayout = true
    }
  }

  var preferredWidth: CGFloat {
    let symbol = mark.isHidden ? 0 : Measures.compactSymbol
    let badge: CGFloat = count.isHidden ? 0 : 19
    return min(220, ceil(title.intrinsicContentSize.width) + Measures.tabPadding + Measures.tabCloseGap
      + Measures.disclosureSymbol + Measures.tabPadding + symbol + badge)
  }

  override func layout() {
    super.layout()
    let w = bounds.width
    put(button, 0, 0, w, bounds.height)
    let closeSize = Measures.tabCloseSize
    put(close, w - Measures.tabCloseSlot, Measures.tabCloseInset, closeSize.width, closeSize.height)
    button.put(mark, 8, 7, 14, 15)
    let badgeX = w - (showsClose ? 48 : 23)
    let trailing = count.isHidden ? w - (showsClose ? Measures.tabCloseSlot + 8 : 8) : badgeX - 8
    let titleHeight = ceil(title.fittingSize.height)
    let titleStart = Measures.tabPadding + (mark.isHidden ? 0 : Measures.compactSymbol)
    let titleWidth = max(0, trailing - titleStart)
    button.put(title, titleStart, floor((bounds.height - titleHeight) / 2), titleWidth, titleHeight)
    let badgeHeight = ceil(count.fittingSize.height) + 2
    button.put(count, badgeX, floor((bounds.height - badgeHeight) / 2), 15, badgeHeight)
  }
}

enum TabAttention: Int, Comparable {
  case unread = 1
  case working, failed, needsYou
  static func < (lhs: Self, rhs: Self) -> Bool { lhs.rawValue < rhs.rawValue }

  var label: String {
    switch self {
    case .needsYou: "Needs you"
    case .failed: "Failed"
    case .working: "Working"
    case .unread: "Unread result"
    }
  }
  var symbol: String {
    switch self {
    case .needsYou: "exclamationmark.circle.fill"
    case .failed: "xmark.circle.fill"
    case .working: "circle.dotted"
    case .unread: "checkmark.circle.fill"
    }
  }
  func tint(_ s: Style) -> NSColor {
    switch self {
    case .needsYou: s.amber
    case .failed: s.red
    case .working: s.blue
    case .unread: s.green
    }
  }
}

extension Workspace {
  func paneTitle(_ pane: Pane) -> String {
    switch pane {
    case .chat(let id): tabs.draftTitles[id] ?? shell.chats.first { $0.id == id }?.title ?? owner?.root.archivedPaletteChats[id] ?? "New chat"
    case .terminal(let chat, let id):
      (panes[pane] ?? parked[pane])?.program
        ?? terminals.first { $0.threadId == chat && $0.terminalId == id }?.label
        ?? TerminalRef(chatID: chat, terminalID: id).agent?.rawValue.capitalized ?? "Shell"
    case .web, .browser: (panes[pane] ?? parked[pane])?.browserTitle ?? "Browser"
    }
  }

  func attention(for pane: Pane) -> TabAttention? {
    if case .terminal(let chat, let id) = pane {
      if (panes[pane] ?? parked[pane])?.terminalStopped == true { return .failed }
      if terminals.first(where: { $0.threadId == chat && $0.terminalId == id })?
        .hasRunningSubprocess
        == true
      {
        return .working
      }
    }
    guard case .chat(let id) = pane, let chat = shell.chats.first(where: { $0.id == id }) else {
      return nil
    }
    if chat.status == .needsYou && chat.failed != true { return .needsYou }
    if chat.failed == true { return .failed }
    if chat.status == .working { return .working }
    if chat.status == .done && chat.unread { return .unread }
    return nil
  }

  func rebuildStrip() {
    let wanted = Set(tabs.ids)
    if let dragSession, Set(dragSession.order) != wanted { cancelDrag() }
    for id in tabCells.keys.filter({ !wanted.contains($0) }) {
      tabCells.removeValue(forKey: id)?.removeFromSuperview()
    }
    for id in tabs.ids {
      guard let pane = tabActionTarget(id), let layout = tabs.layouts[id] else { continue }
      let tab = tabCells[id] ?? WorkspaceTab(self, id)
      if tab.superview == nil { strip.addSubview(tab) }
      tabCells[id] = tab
      let priority = layout.leaves.compactMap { attention(for: $0) }.max()
        ?? (tabs.unreadTabs.contains(id) ? .unread : nil)
      let muted = isTabMuted(pane)
      let tooltip = layout.leaves.map { leaf in
        [paneTitle(leaf), attention(for: leaf)?.label].compactMap { $0 }.joined(separator: " · ")
      }.joined(separator: "\n")
      tab.bind(
        s, name: paneTitle(pane), active: tabs.active == id, count: pane.isConversation ? 1 : layout.leaves.count,
        tooltip: tooltip, symbol: muted ? "bell.slash" : priority?.symbol ?? pane.symbol,
        tint: muted ? s.muted : priority?.tint(s) ?? s.muted, status: muted ? "Muted" : priority?.label,
        showsMark: muted || priority != nil)
      let actions: [TabAction] = [.moveLeft, .moveRight]
      tab.button.setAccessibilityCustomActions(
        actions.filter { canPerform($0, on: id) }.map { action in
          NSAccessibilityCustomAction(name: action.title) { [weak self] in
            guard let self else { return false }
            perform(action, on: id)
            return true
          }
        })
    }
    strip.setAccessibilityRole(.tabGroup)
    strip.setAccessibilityChildren(
      tabs.ids.compactMap { tabCells[$0] }.flatMap { [$0.button, $0.close] })
    needsLayout = true
  }

  func layoutTabs(left: CGFloat, available: CGFloat, showNewTab: Bool) {
    let count = tabs.ids.count
    let hasTabs = usesWorkspaceTabs && count > 0
    bar.isHidden = !hasTabs
    newTab.isHidden = !showNewTab
    tabList.isHidden = true
    let newTabSlot = showNewTab ? Measures.chromeControl + (hasTabs ? 8 : 0) : 0
    let budget = max(0, available - newTabSlot)
    let collapsed = hasTabs && count > 1 && budget < CGFloat(count) * 120
    if collapsed, let active = tabs.active {
      tabList.isHidden = false
      tabSizes = [active: max(0, budget - Measures.chromeControl)]
      for (id, cell) in tabCells { cell.isHidden = id != active }
      let width = max(0, budget - Measures.chromeControl - 8)
      tabCells[active]?.frame = NSRect(x: 0, y: 0, width: width, height: Measures.tabHeight)
      strip.frame = NSRect(x: 0, y: 0, width: width, height: Measures.tabHeight)
      put(bar, left, Measures.tabInset, width, Measures.tabHeight)
      bar.contentView.scroll(to: .zero)
      put(tabList, bar.frame.maxX + 8, Measures.tabInset, Measures.chromeControl, Measures.tabHeight)
      put(newTab, tabList.frame.maxX + 8, Measures.tabInset, Measures.chromeControl, Measures.tabHeight)
      return
    }
    tabCells.values.forEach { $0.isHidden = false }
    let fit = floor(budget / CGFloat(max(1, count)))
    tabWidth = heldTabWidth ?? dragSession?.width ?? max(120, min(220, fit))
    if dragSession == nil && heldTabWidth == nil {
      tabSizes = Dictionary(uniqueKeysWithValues: tabs.ids.map { id in
        let ideal = tabCells[id]?.preferredWidth ?? tabWidth
        let width = count == 1 || titleSizedTab(id) ? min(fit, max(120, ideal + 8)) : tabWidth
        return (id, width)
      })
    }
    let total = tabBoundary(count, order: tabs.ids)
    let viewport = min(budget, total)
    if viewport != lastTabViewport { scrollActiveTab = true }
    lastTabViewport = viewport
    put(bar, left, Measures.tabInset, viewport, Measures.tabHeight)
    put(newTab, left + viewport + (hasTabs ? 8 : 0), Measures.tabInset, Measures.chromeControl, Measures.tabHeight)
    strip.frame = NSRect(x: 0, y: 0, width: total, height: Measures.tabHeight)
    placeTabs()
    if scrollActiveTab, dragSession?.moving != true {
      scrollActiveTab = false
      if let id = tabs.active, let cell = tabCells[id] { cell.scrollToVisible(cell.bounds) }
    }
  }

  func placeTabs(animated: Bool = false) {
    let drag = dragSession
    let order = drag?.order ?? tabs.ids
    NSAnimationContext.runAnimationGroup { context in
      context.duration =
        animated && !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion ? 0.15 : 0
      context.timingFunction = CAMediaTimingFunction(name: .easeOut)
      for (index, id) in order.enumerated() {
        guard let cell = tabCells[id] else { continue }
        let moving = drag?.moving == true && drag?.pane == nil && drag?.tab == id
        let x: CGFloat
        if let drag, moving && drag.inStrip {
          x = strip.convert(drag.point, from: nil).x - drag.offset
        } else {
          x = tabBoundary(index, order: order)
        }
        let rect = NSRect(x: x, y: 0, width: max(0, tabExtent(id) - 8), height: Measures.tabHeight)
        cell.layer?.zPosition = moving && drag?.inStrip == true ? 1 : 0
        cell.layer?.shadowColor = NSColor.black.cgColor
        cell.layer?.shadowRadius = 4
        cell.layer?.shadowOffset = CGSize(width: 0, height: -2)
        cell.layer?.shadowOpacity = moving && drag?.inStrip == true ? 0.33 : 0
        cell.alphaValue = moving && drag?.inStrip == false ? 0.45 : 1
        if context.duration > 0 && !moving {
          cell.animator().frame = rect
        } else {
          cell.frame = rect
        }
      }
    }
  }

  func titleSizedTab(_ id: String) -> Bool {
    guard let pane = tabs.focused(in: id) else { return false }
    return pane.chatID.flatMap { drafts[$0]?.newChat } != nil || pane.chatID == nil || pane.symbol == "terminal"
  }

  func tabExtent(_ id: String) -> CGFloat { tabSizes[id] ?? tabWidth }

  func tabBoundary(_ index: Int, order: [String]) -> CGFloat {
    order.prefix(index).reduce(CGFloat(0)) { $0 + tabExtent($1) }
  }

  func tabAt(_ x: CGFloat, order: [String], byMidpoint: Bool = false) -> Int {
    var start: CGFloat = 0
    for (index, id) in order.enumerated() {
      let size = tabExtent(id)
      if x < start + (byMidpoint ? size / 2 : size) { return index }
      start += size
    }
    return order.count
  }

  func revealActiveTab() {
    scrollActiveTab = true
    needsLayout = true
  }

  func holdTabWidths() {
    guard let window,
      bar.frame.contains(convert(window.mouseLocationOutsideOfEventStream, from: nil))
    else { return }
    heldTabWidth = tabWidth
  }

  func releaseTabWidths() {
    guard heldTabWidth != nil else { return }
    heldTabWidth = nil
    revealActiveTab()
  }

  func cycleTab(_ direction: Int) {
    guard usesWorkspaceTabs, let id = tabs.active, let index = tabs.ids.firstIndex(of: id) else { return }
    selectTab(tabs.ids[(index + direction + tabs.ids.count) % tabs.ids.count])
  }

  func selectTabNumber(_ number: Int) {
    guard usesWorkspaceTabs, (1...9).contains(number) else { return }
    if number == 9, let last = tabs.ids.last {
      selectTab(last)
    } else if tabs.ids.indices.contains(number - 1) {
      selectTab(tabs.ids[number - 1])
    }
  }

  func tabActionTarget(_ id: String) -> Pane? {
    guard let leaves = tabs.layouts[id]?.leaves else { return nil }
    return leaves.first(where: \.isConversation) ?? leaves.first {
      if case .terminal = $0 { return true }
      return false
    } ?? tabs.focused(in: id)
  }

  private func tabProjectScope(_ id: String) -> String? {
    let chats = Set(tabs.layouts[id]?.leaves.compactMap(\.chatID) ?? [])
    var projects = Set<String>()
    for chat in chats {
      if let draft = drafts[chat]?.newChat {
        projects.insert(draft.projectID ?? draft.folder ?? scratchRoot ?? "")
      } else if let project = shell.chats.first(where: { $0.id == chat })?.projectID {
        projects.insert(project)
      } else {
        return nil
      }
    }
    return projects.count == 1 ? projects.first : nil
  }

  private func otherTabsInProject(_ id: String) -> [String] {
    guard let project = tabProjectScope(id) else { return [] }
    return tabs.ids.filter { $0 != id && tabProjectScope($0) == project }
  }

  func canPerform(_ action: TabAction, on id: String) -> Bool {
    guard let index = tabs.ids.firstIndex(of: id) else { return false }
    switch action {
    case .close: return true
    case .closeOthers: return !otherTabsInProject(id).isEmpty
    case .detach: return owner != nil
    case .moveLeft: return index > 0
    case .closeRight, .moveRight: return index < tabs.ids.count - 1
    case .mute, .markUnread: return tabActionTarget(id) != nil
    case .closeUnused:
      guard case .terminal = tabActionTarget(id) else { return false }
      return connected && (!live || permissions.contains("terminal:read"))
    case .rename:
      switch tabActionTarget(id) {
      case .chat(let chat):
        return drafts[chat]?.newChat != nil
          || sidebar.canWriteSidebar && shell.chats.contains { $0.id == chat }
      case .terminal:
        return connected && (!live || permissions.contains("terminal:operate"))
      case .browser, .web, nil:
        return false
      }
    }
  }

  private func isTabMuted(_ pane: Pane?) -> Bool {
    if case .chat(let chat) = pane, drafts[chat]?.newChat == nil { return p.mutedChats?.contains(chat) == true }
    return pane.map(tabs.mutedPanes.contains) == true
  }

  func setDraftTabTitle(_ title: String, chat: String) {
    let clean = String(title.trimmingCharacters(in: .whitespacesAndNewlines).prefix(128))
    tabs.draftTitles[chat] = clean.isEmpty ? nil : clean
    rebuildStrip()
    changed?()
  }

  private func standaloneTerminal(in id: String) -> TerminalRef? {
    guard case .pane(.terminal(let chat, let terminal)) = tabs.layouts[id] else { return nil }
    return TerminalRef(chatID: chat, terminalID: terminal)
  }

  private enum TabTerminalState {
    case unknown, ended, idle, busy
  }

  private func terminalStatus(_ ref: TerminalRef) -> TabTerminalState {
    guard let terminal = terminals.first(where: { $0.ref == ref }) else { return .unknown }
    guard terminal.status == "running" || terminal.status == "starting" else { return .ended }
    return terminal.hasRunningSubprocess == true ? .busy : .idle
  }


  private func unusedTerminal(in id: String) -> TerminalRef? {
    guard let ref = standaloneTerminal(in: id), terminalStatus(ref) == .unknown else { return nil }
    if let draft = drafts[ref.chatID],
      !draft.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !draft.files.isEmpty
        || draft.pendingFirstMessage != nil || draft.loadingFiles > 0 || draft.sending
    { return nil }
    return ref
  }

  func closeUnusedWorkspaceTabs() async {
    guard connected, !live || permissions.contains("terminal:read"), let inspect = sidebarTerminalInspect else { return }
    let candidates = tabs.ids.compactMap { id in unusedTerminal(in: id).map { (id, $0) } }
    var checked = Set<String>()
    for (id, ref) in candidates {
      if (try? await inspect(ref, true))?.unused == true { checked.insert(id) }
    }
    guard connected else { return }
    closeTabs(candidates.compactMap { id, ref in
      checked.contains(id) && unusedTerminal(in: id) == ref ? id : nil
    })
  }

  func closeOtherWorkspaceTabs(keeping target: String) async {
    guard !closingOtherTabs, tabs.layouts[target] != nil else { return }
    closingOtherTabs = true
    defer { closingOtherTabs = false }
    let project = tabProjectScope(target)
    let others = otherTabsInProject(target).compactMap { id in tabs.layouts[id].map { (id, $0) } }
    func canOperate() -> Bool { connected && (!live || permissions.contains("terminal:operate")) }
    let operate = canOperate()
    let busy = operate ? others.compactMap { standaloneTerminal(in: $0.0) }.filter {
      terminalStatus($0) == .busy
    } : []
    if !busy.isEmpty {
      var labels: [String] = []
      for ref in busy {
        let info = try? await sidebarTerminalInspect?(ref, false)
        labels.append(info?.title ?? "Terminal")
      }
      guard await confirmSidebarTerminalClose(labels) else { return }
    }
    let approved = Set(busy)
    var closed = Set<TerminalRef>()
    var failed = Set<TerminalRef>()
    var closing = [(String, Layout)]()
    for (id, layout) in others {
      guard tabs.layouts[target] != nil, tabProjectScope(target) == project else { break }
      guard tabs.layouts[id] == layout, tabProjectScope(id) == project else { continue }
      if operate, let ref = standaloneTerminal(in: id) {
        let state = terminalStatus(ref)
        if state == .busy || state == .idle {
          guard canOperate(), state != .busy || approved.contains(ref), !failed.contains(ref) else { continue }
          if !closed.contains(ref) {
            do {
              if let close = sidebarTerminalClose { try await close(ref) }
              else if live { try await server.send(.closeTerminal(ref)) }
              closed.insert(ref)
            } catch {
              failed.insert(ref)
              report(error.localizedDescription)
              continue
            }
          }
        }
      }
      closing.append((id, layout))
    }
    let approvedTabs = closing.compactMap { id, layout in tabs.layouts[id] == layout ? id : nil }
    if let active = tabs.active, approvedTabs.contains(active), tabs.layouts[target] != nil { selectTab(target) }
    removeTabs(approvedTabs)
  }

  private func confirmSidebarTerminalClose(_ labels: [String]) async -> Bool {
    if p.confirmTerminalClose == false { return true }
    if let confirm = sidebarTerminalConfirmation { return await confirm(labels) }
    guard let window, window.attachedSheet == nil, let first = labels.first else { return false }
    let alert = NSAlert()
    alert.alertStyle = .warning
    alert.messageText = labels.count == 1 ? "Close terminal \"\(first)\"?" : "Close \(labels.count) terminals?"
    alert.informativeText = labels.count == 1 ? "This stops the running process and clears its history."
      : "This stops their running processes and clears their histories: "
        + labels.map { "\"\($0)\"" }.joined(separator: ", ") + "."
    alert.addButton(withTitle: "Close").hasDestructiveAction = true
    alert.addButton(withTitle: "Cancel").keyEquivalent = "\u{1b}"
    return await withCheckedContinuation { continuation in
      alert.beginSheetModal(for: window) { continuation.resume(returning: $0 == .alertFirstButtonReturn) }
    }
  }

  func perform(_ action: TabAction, on id: String) {
    guard canPerform(action, on: id), let index = tabs.ids.firstIndex(of: id) else { return }
    switch action {
    case .close: close(id)
    case .closeOthers: Task { await closeOtherWorkspaceTabs(keeping: id) }
    case .closeRight: closeTabs(Array(tabs.ids.dropFirst(index + 1)))
    case .moveLeft, .moveRight:
      tabs.move(id, to: index + (action == .moveLeft ? -1 : 1))
      rebuildStrip()
      placeTabs(animated: true)
      revealActiveTab()
      changed?()
    case .detach: owner?.detach(id, nil)
    case .markUnread:
      tabs.unreadTabs.insert(id)
      if id != tabs.active, case .chat(let chat) = tabActionTarget(id) { markUnread(chat) }
      rebuildStrip()
      changed?()
    case .closeUnused:
      Task { await closeUnusedWorkspaceTabs() }
    case .mute:
      guard let pane = tabActionTarget(id) else { return }
      guard case .chat(let chat) = pane, drafts[chat]?.newChat == nil else {
        tabs.mutedPanes.formSymmetricDifference([pane])
        rebuildStrip()
        changed?()
        return
      }
      var muted = p.mutedChats ?? []
      muted.formSymmetricDifference([chat])
      if let root = owner?.root {
        for application in [root] + root.children {
          application.workspace.p.mutedChats = muted
          application.workspace.rebuildStrip()
        }
        root.scheduleSave()
        root.attention.refresh()
      } else {
        p.mutedChats = muted
        rebuildStrip()
        changed?()
      }
    case .rename:
      guard let pane = tabActionTarget(id) else { return }
      switch pane {
      case .chat(let chat):
        if drafts[chat]?.newChat != nil {
          prompt("Rename tab", "Choose a name for this tab.", paneTitle(pane), submit: "Rename") {
            [weak self] in self?.setDraftTabTitle($0, chat: chat)
          }
        } else if let chat = shell.chats.first(where: { $0.id == chat }) {
          rename(chat)
        }
      case .terminal(let chat, let terminal):
        prompt("Rename terminal", "Choose a name for this terminal.", paneTitle(pane), submit: "Rename") { [weak self] name in
          guard let self else { return }
          let title = String(name.prefix(64)).trimmingCharacters(in: .whitespacesAndNewlines)
          runSidebarRequest {
            if let remote = self.server as? RemoteServer {
              try await remote.renameSidebarTerminal(chat: chat, terminal: terminal, name: title)
            }
            (self.panes[pane] ?? self.parked[pane])?.terminalTitle(title.isEmpty ? "Shell" : title)
            self.rebuildStrip()
            self.updateSidebar()
          }
        }
      case .browser, .web: break
      }
    }
  }

  func tabMenu(_ id: String) -> NSMenu {
    let menu = NSMenu()
    menu.autoenablesItems = false
    menu.appearance = appearance
    var actions: [TabAction] = [.rename, .markUnread, .mute, .close, .closeOthers]
    if canPerform(.closeUnused, on: id) { actions.append(.closeUnused) }
    for action in actions {
      if action == .close { menu.addItem(.separator()) }
      let binding = commands.first { $0.title == action.title }
      let muted = isTabMuted(tabActionTarget(id))
      let title = action == .mute && muted ? "Unmute" : action == .closeOthers ? "Close others" : action.title
      let item = menu.addItem(
        withTitle: title, action: #selector(TabButton.runTabAction(_:)),
        keyEquivalent: binding?.key ?? "")
      item.keyEquivalentModifierMask = binding?.flags ?? []
      item.target = tabCells[id]?.button
      item.tag = action.rawValue
      item.isEnabled = canPerform(action, on: id)
    }
    return menu
  }
}

extension Pane {
  var isConversation: Bool {
    if case .chat = self { return true }
    return false
  }

  var symbol: String {
    switch self {
    case .chat: "bubble.left"
    case .terminal: "terminal"
    case .web, .browser: "globe"
    }
  }
}
