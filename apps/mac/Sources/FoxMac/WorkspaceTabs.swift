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

  override func rightMouseDown(with event: NSEvent) { showActions() }

  override func keyDown(with event: NSEvent) {
    if event.keyCode == 109 && event.modifierFlags.contains(.shift) { showActions() }
    else { super.keyDown(with: event) }
  }

  private func showActions() {
    guard let workspace else { return }
    workspace.showTabActions(tabID)
  }

}

enum TabAction: Int, CaseIterable {
  case close, closeOthers, closeRight, moveLeft, moveRight, detach, rename, unread, mute, closeUnused

  var title: String {
    switch self {
    case .close: "Close"
    case .closeOthers: "Close others"
    case .closeRight: "Close to the Right"
    case .moveLeft: "Move Tab Left"
    case .moveRight: "Move Tab Right"
    case .detach: "Move to New Window"
    case .rename: "Rename"
    case .unread: "Mark as unread"
    case .mute: "Mute"
    case .closeUnused: "Close unused tabs"
    }
  }
}

final class WorkspaceTab: Surface, NSTextFieldDelegate {
  let button = TabButton()
  let close: ActionButton
  let title: NSTextField
  let mark = NSImageView(), muteMark = NSImageView()
  private var nameField: NSTextField?
  var isEditingName: Bool { nameField?.currentEditor() != nil }
  private var finishName: ((String) -> Void)?
  private let fade = CAGradientLayer()
  private var active = false
  private var hovering = false
  private var showsClose: Bool { active || hovering }

  init(_ workspace: Workspace, _ id: String) {
    let s = workspace.s
    title = s.label("", -2)
    close = s.button("Close tab", "xmark") { [weak workspace] in workspace?.close(id) }
    super.init(frame: .zero)
    button.workspace = workspace
    button.tabID = id
    button.isBordered = false
    button.title = ""
    button.target = button
    button.action = #selector(TabButton.activateTab)
    title.lineBreakMode = .byClipping
    title.wantsLayer = true
    fade.startPoint = CGPoint(x: 0, y: 0.5)
    fade.endPoint = CGPoint(x: 1, y: 0.5)
    fade.colors = [NSColor.white.cgColor, NSColor.white.cgColor, NSColor.clear.cgColor]
    for view in [title, mark, muteMark] { view.setAccessibilityElement(false) }
    button.subviews = [mark, muteMark, title]
    subviews = [button, close]
    setAccessibilityElement(false)
  }

  required init?(coder: NSCoder) { fatalError() }
  override var mouseDownCanMoveWindow: Bool { false }

  func bind(
    _ s: Style, name: String, active: Bool, count total: Int, tooltip: String,
    symbol: String?, tint: NSColor, status: String?, muted: Bool
  ) {
    self.active = active
    close.isHidden = !showsClose
    let background = active ? s.activeTab : s.sidebar
    let edge = active ? s.tabEdge : nil
    paint(background, 6, edge)
    button.interaction = { [weak self] hover, pressed in
      self?.paint(pressed ? s.pressed : hover ? s.hover : background, 6, edge)
    }
    title.stringValue = name
    title.textColor = active ? s.text : s.muted
    title.font = s.font(-2, active ? .medium : .regular)
    mark.image = symbol.flatMap { NSImage(systemSymbolName: $0, accessibilityDescription: nil) }?
      .withSymbolConfiguration(.init(pointSize: 13, weight: .medium))
    mark.isHidden = symbol == nil
    mark.contentTintColor = tint
    muteMark.image = NSImage(systemSymbolName: "bell.slash", accessibilityDescription: nil)?
      .withSymbolConfiguration(.init(pointSize: 13, weight: .regular))
    muteMark.contentTintColor = s.muted
    muteMark.isHidden = !muted
    button.toolTip = tooltip
    toolTip = tooltip
    button.setAccessibilityLabel(
      ([name, status, muted ? "Muted" : nil, total > 1 ? "\(total) panes" : nil]
        .compactMap { $0 }).joined(separator: ", "))
    button.setAccessibilityRole(.radioButton)
    button.setAccessibilitySelected(active)
    close.setAccessibilityLabel("Close " + name)
    close.contentTintColor = s.muted
    close.setInteraction(hover: s.hover, pressed: s.pressed)
    needsLayout = true
  }

  func editName(_ style: Style, finish: @escaping (String) -> Void) {
    guard nameField == nil, let window else { return }
    let field = NSTextField(string: title.stringValue)
    field.font = style.font(-2)
    field.textColor = style.text
    field.drawsBackground = false
    field.isBordered = false
    field.focusRingType = .none
    field.paint(style.panel, 4, style.accent)
    field.setAccessibilityLabel("Tab name")
    field.delegate = self
    finishName = finish
    nameField = field
    title.isHidden = true
    addSubview(field)
    needsLayout = true
    layoutSubtreeIfNeeded()
    window.makeFirstResponder(field)
    field.selectText(nil)
  }

  func controlTextDidEndEditing(_ notification: Notification) {
    completeName(save: true)
  }

  func control(_ control: NSControl, textView: NSTextView, doCommandBy selector: Selector) -> Bool {
    if selector == #selector(NSResponder.cancelOperation(_:)) {
      completeName(save: false)
    } else if selector == #selector(NSResponder.insertNewline(_:)) {
      completeName(save: true)
    } else {
      return false
    }
    window?.makeFirstResponder(button)
    return true
  }

  private func completeName(save: Bool) {
    guard let field = nameField else { return }
    nameField = nil
    let finish = finishName
    finishName = nil
    field.delegate = nil
    field.removeFromSuperview()
    title.isHidden = false
    if save { finish?(field.stringValue) }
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

  var preferredWidth: CGFloat {
    let symbol: CGFloat = mark.isHidden ? 0 : 18
    return min(236, max(104, ceil(title.intrinsicContentSize.width) + 39 + symbol + (muteMark.isHidden ? 0 : 20)))
  }

  override func layout() {
    super.layout()
    let w = bounds.width
    put(button, 0, 0, w, bounds.height)
    put(close, w - 25, 3, 22, 23)
    button.put(mark, 12, 7, 14, 15)
    button.put(muteMark, mark.isHidden ? 12 : 32, 7, 14, 15)
    if let nameField { put(nameField, 6, 3, max(0, w - 33), 22) }
    let trailing = w - (showsClose ? 25 : 6)
    let titleHeight = ceil(title.fittingSize.height)
    let titleStart: CGFloat = 12 + (mark.isHidden ? 0 : 20) + (muteMark.isHidden ? 0 : 20)
    let titleWidth = max(0, trailing - titleStart)
    button.put(title, titleStart, floor((bounds.height - titleHeight) / 2), titleWidth, titleHeight)
    let natural = title.intrinsicContentSize.width
    if natural > titleWidth, titleWidth > 0 {
      fade.frame = title.bounds
      fade.locations = [0, NSNumber(value: max(0, 1 - 12 / titleWidth)), 1]
      title.layer?.mask = fade
    } else {
      title.layer?.mask = nil
    }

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
    case .chat(let id): shell.chats.first { $0.id == id }?.title ?? owner?.root.archivedPaletteChats[id] ?? tabs.draftTitles[id] ?? "New chat"
    case .terminal(let chat, let id):
      terminals.first { $0.threadId == chat && $0.terminalId == id }?.label
        ?? (panes[pane] ?? parked[pane])?.program
        ?? TerminalRef(chatID: chat, terminalID: id).agent?.rawValue.capitalized ?? "Shell"
    case .web, .browser: (panes[pane] ?? parked[pane])?.browserTitle ?? "Browser"
    }
  }

  func tabSubject(_ id: String) -> Pane? {
    guard let focused = tabs.focused(in: id) else { return nil }
    if case .terminal(let chat, _) = focused, tabs.layouts[id]?.leaves.contains(.chat(chat)) == true {
      return .chat(chat)
    }
    return focused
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
      guard let pane = tabSubject(id), let layout = tabs.layouts[id] else { continue }
      let tab = tabCells[id] ?? WorkspaceTab(self, id)
      if tab.superview == nil { strip.addSubview(tab) }
      tabCells[id] = tab
      let active = tabs.active == id
      let priority = layout.leaves.compactMap { leaf -> TabAttention? in
        if !active, tabs.markedUnread.contains(leaf) { return max(.unread, attention(for: leaf) ?? .unread) }
        let state = attention(for: leaf)
        return active && state == .unread ? nil : state
      }.max()
      let tooltip = layout.leaves.map { leaf in
        [paneTitle(leaf), attention(for: leaf)?.label].compactMap { $0 }.joined(separator: " · ")
      }.joined(separator: "\n")
      tab.bind(
        s, name: paneTitle(pane), active: active, count: layout.leaves.count,
        tooltip: tooltip, symbol: priority?.symbol,
        tint: priority?.tint(s) ?? s.muted, status: priority?.label, muted: isTabMuted(pane))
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

  func layoutTabs(left: CGFloat, available: CGFloat) {
    let fit = floor(available / CGFloat(max(1, tabs.ids.count)))
    tabWidth = heldTabWidth ?? dragSession?.width ?? max(110, min(220, fit))
    if dragSession == nil && heldTabWidth == nil {
      tabSizes = Dictionary(uniqueKeysWithValues: tabs.ids.map { id in
        let ideal = tabCells[id]?.preferredWidth ?? tabWidth
        return (id, tabs.ids.count <= 3 || titleSizedTab(id) ? ideal + 2 : tabWidth)
      })
    }
    let total = tabBoundary(tabs.ids.count, order: tabs.ids)
    let viewport = min(available, total)
    if viewport != lastTabViewport { scrollActiveTab = true }
    lastTabViewport = viewport
    put(bar, left, 8, viewport, 28)
    put(newTab, bar.frame.maxX, 8, 28, 28)
    strip.frame = NSRect(x: 0, y: 0, width: total, height: 28)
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
        let rect = NSRect(x: x, y: 0, width: tabExtent(id) - 2, height: 28)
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
    return pane.chatID.flatMap { drafts[$0]?.newChat } != nil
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
    guard let id = tabs.active, let index = tabs.ids.firstIndex(of: id) else { return }
    selectTab(tabs.ids[(index + direction + tabs.ids.count) % tabs.ids.count])
  }

  func selectTabNumber(_ number: Int) {
    guard (1...9).contains(number) else { return }
    if number == 9, let last = tabs.ids.last {
      selectTab(last)
    } else if tabs.ids.indices.contains(number - 1) {
      selectTab(tabs.ids[number - 1])
    }
  }

  func canPerform(_ action: TabAction, on id: String) -> Bool {
    guard let index = tabs.ids.firstIndex(of: id) else { return false }
    switch action {
    case .close: return true
    case .closeOthers: return tabs.ids.count > 1
    case .detach: return owner != nil
    case .moveLeft: return index > 0
    case .closeRight, .moveRight: return index < tabs.ids.count - 1
    case .unread, .mute: return tabSubject(id)?.chatID != nil
    case .closeUnused:
      return terminalTab(id) != nil && allowsWorkspaceOperation("terminal:read")
    case .rename:
      switch tabSubject(id) {
      case .chat(let chat): return drafts[chat]?.newChat != nil
        || (allowsWorkspaceOperation("orchestration:operate") && shell.chats.contains { $0.id == chat })
      case .terminal: return terminalTab(id) != nil && allowsWorkspaceOperation("terminal:operate")
      default: return false
      }
    }
  }

  func perform(_ action: TabAction, on id: String) {
    guard canPerform(action, on: id), let index = tabs.ids.firstIndex(of: id) else { return }
    switch action {
    case .close: close(id)
    case .closeOthers: closeOtherTabs(keeping: id)
    case .closeRight: closeTabs(Array(tabs.ids.dropFirst(index + 1)))
    case .moveLeft, .moveRight:
      tabs.move(id, to: index + (action == .moveLeft ? -1 : 1))
      rebuildStrip()
      placeTabs(animated: true)
      revealActiveTab()
      changed?()
    case .detach: owner?.detach(id, nil)
    case .rename:
      guard let pane = tabSubject(id) else { return }
      tabCells[id]?.editName(s) { [weak self] name in self?.renameTab(id, pane: pane, to: name) }
    case .unread:
      guard let pane = tabSubject(id) else { return }
      tabs.markedUnread.insert(pane)
      if tabs.active != id, case .chat(let chat) = pane { markUnread(chat) }
      rebuildStrip()
      changed?()
    case .mute:
      guard let pane = tabSubject(id) else { return }
      toggleTabMute(pane)
    case .closeUnused: closeUnusedTerminalTabs()

    }
  }

  private func closeOtherTabs(keeping id: String) {
    let others = tabs.ids.filter { $0 != id }
    let activeSessions: [(String, TerminalInfo)] = allowsWorkspaceOperation("terminal:operate")
      ? others.compactMap { id in
        guard let ref = terminalTab(id), tabs.layouts[id]?.leaves.count == 1,
          let info = terminals.first(where: { $0.ref == ref && $0.hasRunningSubprocess != nil })
        else { return nil }
        return (id, info)
      } : []
    let busy = activeSessions.filter { $0.1.hasRunningSubprocess == true }
    let confirmed = Set(busy.map { $0.1.ref })
    func closeApproved() {
      guard tabs.ids.contains(id) else { return }
      let rechecked = activeSessions.filter { id, snapshot in
        guard terminalTab(id) == snapshot.ref,
          let current = terminals.first(where: { $0.ref == snapshot.ref })
        else { return false }
        return current.hasRunningSubprocess == false || confirmed.contains(current.ref)
      }
      let skipped = Set(activeSessions.map { $0.0 }).subtracting(rechecked.map { $0.0 })
      if tabs.active != id { selectTab(id) }
      closeTabs(others.filter { !skipped.contains($0) })
      for (_, terminal) in rechecked { dispatch(.closeTerminal(terminal.ref)) }
    }
    guard !busy.isEmpty else { closeApproved(); return }
    guard let window, window.attachedSheet == nil else { return }
    let labels = busy.map { "“\($0.1.label)”" }
    let alert = NSAlert()
    alert.messageText = labels.count == 1 ? "Close terminal \(labels[0])?" : "Close \(labels.count) terminals?"
    alert.informativeText = labels.count == 1
      ? "This stops the running process and clears its history."
      : "This stops their running processes and clears their histories: \(labels.joined(separator: ", "))."
    alert.addButton(withTitle: "Close").hasDestructiveAction = true
    alert.addButton(withTitle: "Cancel").keyEquivalent = "\u{1b}"
    alert.beginSheetModal(for: window) { response in
      if response == .alertFirstButtonReturn { closeApproved() }
    }
  }

  private func closeUnusedTerminalTabs() {
    let candidates = tabs.ids.compactMap { id in
      unusedTerminalCandidate(id).map { (id, $0) }
    }
    guard !candidates.isEmpty else { return }
    Task {
      var unused = [String]()
      for (id, ref) in candidates {
        do {
          let verified: Bool
          if let remote = server as? RemoteServer {
            verified = try await remote.terminalTabIsUnused(ref)
          } else {
            verified = !live && !terminals.contains { $0.ref == ref }
          }
          if verified && unusedTerminalCandidate(id) == ref { unused.append(id) }
        } catch { report(error.localizedDescription) }
      }
      closeTabs(unused)
    }
  }

  private func unusedTerminalCandidate(_ id: String) -> TerminalRef? {
    guard let ref = terminalTab(id), tabs.layouts[id]?.leaves.count == 1,
      !terminals.contains(where: { $0.ref == ref }),
      shell.chats.allSatisfy({ $0.id != ref.chatID }),
      let draft = drafts[ref.chatID], draft.text.isEmpty, draft.files.isEmpty
    else { return nil }
    return ref
  }

  func commitTabVisit(from former: Pane?) {
    guard former != selected else { return }
    if case .chat(let id) = former, tabs.markedUnread.contains(.chat(id)), drafts[id]?.newChat == nil {
      markUnread(id)
    }
    if let pane = selected, tabs.markedUnread.remove(pane) != nil {
      rebuildStrip()
      changed?()
    }
  }

  private func terminalTab(_ id: String) -> TerminalRef? {
    guard case .terminal(let chat, let terminal) = tabSubject(id) else { return nil }
    return TerminalRef(chatID: chat, terminalID: terminal)
  }

  func allowsWorkspaceOperation(_ scope: String) -> Bool {
    connected && (!live || permissions.contains(scope))
  }

  func isTabMuted(_ pane: Pane) -> Bool {
    switch pane {
    case .chat(let chat): return p.mutedChats?.contains(chat) == true
    case .terminal(let chat, _):
      return tabs.mutedTerminals.contains(pane) || p.mutedChats?.contains(chat) == true
    default: return false
    }
  }

  private func toggleTabMute(_ pane: Pane) {
    switch pane {
    case .chat(let chat):
      changePaletteAppearance {
        var chats = $0.mutedChats ?? []
        if !chats.insert(chat).inserted { chats.remove(chat) }
        $0.mutedChats = chats
      }
      for app in [owner?.root].compactMap({ $0 }) + (owner?.root.children ?? []) {
        app.workspace.rebuildStrip()
      }
    case .terminal:
      let workspaces = owner.map { ([$0.root] + $0.root.children).map(\.workspace) } ?? [self]
      let muted = !tabs.mutedTerminals.contains(pane)
      for workspace in workspaces {
        if muted { workspace.tabs.mutedTerminals.insert(pane) }
        else { workspace.tabs.mutedTerminals.remove(pane) }
        workspace.rebuildStrip()
      }
    default: return
    }
    rebuildStrip()
    changed?()
  }

  func renameTab(_ id: String, to name: String) {
    guard let pane = tabSubject(id) else { return }
    renameTab(id, pane: pane, to: name)
  }

  private func renameTab(_ id: String, pane: Pane, to name: String) {
    guard tabs.layouts[id]?.leaves.contains(pane) == true else { return }
    let title = String(name.trimmingCharacters(in: .whitespacesAndNewlines).prefix(128))
      .trimmingCharacters(in: .whitespacesAndNewlines)
    guard paneTitle(pane) != title else { return }
    switch pane {
    case .chat(let chat) where drafts[chat]?.newChat != nil:
      tabs.draftTitles[chat] = title.isEmpty ? nil : title
      rebuildStrip()
      changed?()
    case .chat(let chat):
      if !title.isEmpty, allowsWorkspaceOperation("orchestration:operate") {
        dispatch(.rename(chat, title: title))
      }
    case .terminal(let chat, let terminal):
      guard allowsWorkspaceOperation("terminal:operate") else { return }
      let name = String(title.prefix(64)).trimmingCharacters(in: .whitespacesAndNewlines)
      dispatch(.renameTerminal(.init(chatID: chat, terminalID: terminal), name: name.isEmpty ? nil : name))
    default: break
    }
  }

  func showTabActions(_ id: String) {
    layoutSubtreeIfNeeded()
    guard let cell = tabCells[id] else { return }
    showWorkspaceMenu(tabMenu(id), at: cell, trailing: true, width: 132,
      offset: NSPoint(x: 17, y: -15))
  }

  func tabMenu(_ id: String) -> NSMenu {
    let menu = NSMenu()
    menu.appearance = appearance
    let pane = tabSubject(id)
    for action: TabAction in [.rename, .unread, .mute, .close, .closeOthers, .closeUnused] {
      if action == .closeUnused && !canPerform(action, on: id) { continue }
      if action == .close { menu.addItem(.separator()) }
      let isExplicitlyMuted = pane.map { pane in
        if case .chat(let id) = pane { return p.mutedChats?.contains(id) == true }
        return tabs.mutedTerminals.contains(pane)
      } ?? false
      let title = action == .mute && isExplicitlyMuted ? "Unmute" : action.title
      menu.chatAction(title, enabled: canPerform(action, on: id)) { [weak self] in
        self?.perform(action, on: id)
      }
    }
    return menu
  }

}

extension Pane {
  var symbol: String {
    switch self {
    case .chat: "bubble.left"
    case .terminal: "terminal"
    case .web, .browser: "globe"
    }
  }
}
