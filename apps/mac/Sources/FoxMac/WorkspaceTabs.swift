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

  /// Which ends are cut off. They fade over ten points.
  private(set) var cut = (left: false, right: false)
  private let fade = CAGradientLayer()

  override func reflectScrolledClipView(_ view: NSClipView) {
    super.reflectScrolledClipView(view)
    updateFade()
  }

  override func layout() {
    super.layout()
    updateFade()
  }

  func updateFade() {
    let room = contentView.bounds, whole = documentView?.frame.width ?? 0
    cut = (room.minX > 0.5, whole - room.maxX > 0.5)
    guard cut.left || cut.right, bounds.width > 20 else { layer?.mask = nil; return }
    wantsLayer = true
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    fade.frame = bounds
    fade.startPoint = CGPoint(x: 0, y: 0.5)
    fade.endPoint = CGPoint(x: 1, y: 0.5)
    let edge = 10 / bounds.width
    fade.locations = [0, NSNumber(value: edge), NSNumber(value: 1 - edge), 1]
    fade.colors = [cut.left ? 0 : 1, 1, 1, cut.right ? 0 : 1].map { NSColor(white: 0, alpha: $0).cgColor }
    layer?.mask = fade
    CATransaction.commit()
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
    if event.clickCount == 2, let workspace, workspace.canPerform(.rename, on: tabID) {
      workspace.perform(.rename, on: tabID)
      return
    }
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

  override func rightMouseDown(with event: NSEvent) {
    workspace?.showTabActions(tabID, at: event.locationInWindow)
  }

  override func becomeFirstResponder() -> Bool {
    let accepted = super.becomeFirstResponder()
    if accepted { (superview as? WorkspaceTab)?.refreshClose() }
    return accepted
  }

  override func resignFirstResponder() -> Bool {
    let resigned = super.resignFirstResponder()
    if resigned { (superview as? WorkspaceTab)?.refreshClose(keyboardFocus: false) }
    return resigned
  }

  override func keyDown(with event: NSEvent) {
    guard let workspace, let index = workspace.tabs.ids.firstIndex(of: tabID) else {
      super.keyDown(with: event)
      return
    }
    let ids = workspace.tabs.ids
    switch event.keyCode {
    case 109 where event.modifierFlags.contains(.shift):
      workspace.showTabActions(tabID)
    case 51, 117:
      let neighbor = index + 1 < ids.count ? ids[index + 1] : index > 0 ? ids[index - 1] : nil
      workspace.close(tabID)
      if let neighbor, let button = workspace.tabCells[neighbor]?.button {
        window?.makeFirstResponder(button)
      }
    case 123, 124:
      let direction = event.keyCode == 123 ? -1 : 1
      if event.modifierFlags.contains(.option) {
        workspace.perform(direction == -1 ? .moveLeft : .moveRight, on: tabID)
      } else {
        let next = ids[(index + direction + ids.count) % ids.count]
        workspace.selectTab(next)
        if let button = workspace.tabCells[next]?.button { window?.makeFirstResponder(button) }
      }
    default: super.keyDown(with: event)
    }
  }

}

struct TerminalClosePrompt {
  let title: String
  let message: String

  init(_ busy: [TerminalInfo]) {
    let labels = busy.map { "“\($0.label)”" }
    title = labels.count == 1 ? "Close terminal \(labels[0])?" : "Close \(labels.count) terminals?"
    message = labels.count == 1
      ? "This stops the running process and clears its history."
      : "This stops their running processes and clears their histories: \(labels.joined(separator: ", "))."
  }
}

enum TabAction: Int, CaseIterable {
  case close, closeOthers, closeRight, moveLeft, moveRight, detach, rename, unread, mute, closeUnused

  static var markUnread: Self { .unread }

  var title: String {
    switch self {
    case .close: "Close"
    case .closeOthers: "Close others"
    case .closeRight: "Close to the right"
    case .moveLeft: "Move tab left"
    case .moveRight: "Move tab right"
    case .detach: "Move to new window"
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
  let count: NSTextField
  private var paneMarks = [NSImageView]()
  let mark = NSImageView(), muteMark = NSImageView(), computerMark = NSImageView()
  private var asked: Bool?
  /// A tab is as wide as its active name needs, so that it keeps its width when it becomes active.
  private var widestFont: NSFont?

  /// One small jump when an agent begins to need the person.
  private func hop() {
    guard Motion.runs(in: self) else { return }
    mark.wantsLayer = true
    let jump = CAKeyframeAnimation(keyPath: "transform.translation.y")
    jump.values = [0, mark.superview?.isFlipped == true ? -2 : 2, 0]
    jump.duration = 0.18 * Motion.pace
    jump.timingFunctions = Array(repeating: CAMediaTimingFunction(name: .easeInEaseOut), count: 2)
    mark.layer?.add(jump, forKey: "needsYou")
  }
  private var nameField: NSTextField?
  var isEditingName: Bool { nameField?.currentEditor() != nil }
  private var finishName: ((String) -> Void)?
  private var active = false
  private var hovering = false
  private var keyboardFocus = false
  private var showsClose: Bool { active || hovering || keyboardFocus }

  func refreshClose(keyboardFocus: Bool = true) { updateKeyboardFocus(keyboardFocus) }

  init(_ workspace: Workspace, _ id: String) {
    let s = workspace.s
    title = s.label("", -2)
    count = s.label("", -4)
    close = s.button("Close tab", "xmark") { [weak workspace] in workspace?.closeTab(endingTerminal: id) }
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
    title.cell?.truncatesLastVisibleLine = true
    count.alignment = .center
    for view in [title, count, mark, muteMark, computerMark] { view.setAccessibilityElement(false) }
    button.subviews = [mark, muteMark, computerMark, title, count]
    subviews = [button, close]
    setAccessibilityElement(false)
  }

  required init?(coder: NSCoder) { fatalError() }
  override var mouseDownCanMoveWindow: Bool { false }

  func bind(
    _ s: Style, name: String, active: Bool, count total: Int, tooltip: String,
    symbol: String?, tint: NSColor, status: String?, muted: Bool, panes: [(Pane, TabAttention?)] = [],
    computer: SidebarComputerMark? = nil
  ) {
    self.active = active
    close.isHidden = !showsClose
    let edge = active ? s.tabEdge : nil
    let background = s.chromeFill(selected: active, hovering: false)
    paint(background, s.corner(6), edge)
    button.interaction = { [weak self] hover, pressed in
      self?.paint(s.chromeFill(selected: active, hovering: hover, pressing: pressed), s.corner(6), edge)
    }
    let shown = total > 1 ? panes.prefix(4) : []
    while paneMarks.count > shown.count { paneMarks.removeLast().removeFromSuperview() }
    while paneMarks.count < shown.count {
      let view = NSImageView()
      view.setAccessibilityElement(false)
      button.addSubview(view)
      paneMarks.append(view)
    }
    for (view, (pane, state)) in zip(paneMarks, shown) {
      view.image = NSImage(systemSymbolName: pane.symbol, accessibilityDescription: nil)?
        .withSymbolConfiguration(.init(pointSize: 11, weight: .regular))
      view.contentTintColor = state?.tint(s) ?? s.muted
    }
    count.stringValue = total > 4 ? "+\(total - 4)" : String(total)
    count.font = s.font(-4, .medium)
    count.paint(s.panel, s.corner(4))
    count.textColor = s.muted
    count.isHidden = total < 5
    title.stringValue = name
    title.textColor = active ? s.text : s.muted
    title.font = s.font(-3, active ? .medium : .regular)
    widestFont = s.font(-3, .medium)
    let asks = symbol == TabAttention.needsYou.symbol
    if asks, asked == false { hop() }
    asked = asks
    mark.image = symbol.flatMap { NSImage(systemSymbolName: $0, accessibilityDescription: nil) }?
      .withSymbolConfiguration(.init(pointSize: 13, weight: .medium))
    mark.isHidden = symbol == nil
    mark.contentTintColor = tint
    mark.showsWorking(symbol == TabAttention.working.symbol, tint: tint)
    muteMark.image = NSImage(systemSymbolName: "bell.slash", accessibilityDescription: nil)?
      .withSymbolConfiguration(.init(pointSize: 13, weight: .regular))
    muteMark.contentTintColor = s.muted
    muteMark.isHidden = !muted
    computerMark.isHidden = computer == nil
    computerMark.image = computer?.image(active ? s.text : s.muted)
    button.toolTip = tooltip
    toolTip = tooltip
    button.setAccessibilityLabel(
      ([name, computer?.detail, status, muted ? "Muted" : nil, total > 1 ? "\(total) panes" : nil]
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

  func editName(_ style: Style, initial: String? = nil, finish: @escaping (String) -> Void) {
    guard nameField == nil, let window else { return }
    let field = NSTextField(string: initial ?? title.stringValue)
    field.font = style.font(-2)
    field.textColor = style.text
    field.drawsBackground = false
    field.isBordered = false
    field.focusRingType = .none
    field.usesSingleLineMode = true
    field.cell?.wraps = false
    field.cell?.isScrollable = true
    field.paint(style.panel, style.corner(4), style.accent)
    field.setAccessibilityLabel("Tab name")
    field.delegate = self
    finishName = finish
    nameField = field
    title.isHidden = true
    addSubview(field)
    needsLayout = true
    layoutSubtreeIfNeeded()
    window.makeFirstResponder(field)
    field.currentEditor()?.selectAll(nil)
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

  private func updateKeyboardFocus(_ focused: Bool) {
    if focused {
      keyboardFocus = true
      close.isHidden = false
      needsLayout = true
      return
    }
    Task { @MainActor [weak self] in
      guard let self else { return }
      let firstResponder = window?.firstResponder
      keyboardFocus = firstResponder === button || firstResponder === close
      close.isHidden = !showsClose
      needsLayout = true
    }
  }

  var preferredWidth: CGFloat {
    let symbol: CGFloat = (mark.isHidden ? 0 : 20) + (computerMark.isHidden ? 0 : 22)
    let labelWidth = (title.stringValue as NSString).size(withAttributes: [.font: widestFont ?? NSFont.systemFont(ofSize: 12)]).width
    let badge: CGFloat = count.isHidden ? 0 : 32
    let marks = CGFloat(paneMarks.count) * 15
    let decorated = symbol + badge + marks > 0 || !muteMark.isHidden
    return max(decorated ? 96 : Measures.tabMinimumWidth, min(title.font?.isFixedPitch == true ? Measures.tabMaximumMonoWidth : Measures.tabMaximumWidth,
      ceil(labelWidth) + 20 + Measures.tabCloseSlot + Measures.tabCloseGap
        + symbol + badge + (muteMark.isHidden ? 0 : 20)) + marks)
  }

  private func fadeTitle(until end: CGFloat) {
    let length = (title.stringValue as NSString).size(withAttributes: [.font: title.font ?? NSFont.systemFont(ofSize: 12)]).width
    guard end < title.bounds.width, length + 4 > end, title.bounds.width > 0 else {
      title.layer?.mask = nil
      return
    }
    title.wantsLayer = true
    let mask = title.layer?.mask as? CAGradientLayer ?? CAGradientLayer()
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    mask.frame = title.bounds
    mask.startPoint = CGPoint(x: 0, y: 0.5)
    mask.endPoint = CGPoint(x: 1, y: 0.5)
    mask.colors = [NSColor.black.cgColor, NSColor.black.cgColor, NSColor.clear.cgColor]
    mask.locations = [0, NSNumber(value: max(0, end - Measures.tabFade) / title.bounds.width),
      NSNumber(value: max(0, end) / title.bounds.width)]
    title.layer?.mask = mask
    CATransaction.commit()
  }

  override func layout() {
    super.layout()
    let w = bounds.width
    put(button, 0, 0, w, bounds.height)
    let closeSize = Measures.tabCloseSize
    put(close, w - Measures.tabCloseSlot, (bounds.height - closeSize.height) / 2, closeSize.width, closeSize.height)
    let closeEdge = w - Measures.tabCloseSlot - Measures.tabCloseGap
    let showsMarks = w >= 88
    let showsPanes = w >= 60 + CGFloat(paneMarks.count) * 15 + (mark.isHidden ? 0 : 20)
    let showsCount = w >= 120 && !count.isHidden
    let badgeWidth = ceil(count.intrinsicContentSize.width) + 6
    let badgeX = showsClose ? closeEdge - badgeWidth : w - 10 - badgeWidth
    let trailing = showsCount ? badgeX - 8 : w - 10
    button.put(mark, 8, 7, 14, 15)
    button.put(muteMark, mark.isHidden ? 8 : 28, 7, showsMarks ? 14 : 0, 15)
    if let nameField { put(nameField, 6, 3, max(0, w - 33), 22) }
    let titleHeight = ceil(title.fittingSize.height)
    var leading: CGFloat = (mark.isHidden ? 0 : 20) + (muteMark.isHidden ? 0 : 20)
    button.put(computerMark, 8 + leading, floor((bounds.height - 15) / 2), showsMarks ? 17 : 0, 15)
    if !computerMark.isHidden { leading += 22 }
    if !showsMarks { leading = mark.isHidden ? 0 : 20 }
    for view in paneMarks {
      button.put(view, 8 + leading, 7, showsPanes ? 14 : 0, 15)
      if showsPanes { leading += 15 }
    }
    let titleStart = 10 + leading
    let titleWidth = max(0, trailing + 2 - titleStart)
    button.put(title, titleStart, floor((bounds.height - titleHeight) / 2), titleWidth, titleHeight)
    fadeTitle(until: showsClose && !showsCount ? closeEdge - titleStart : titleWidth)
    let badgeHeight = ceil(count.fittingSize.height) + 2
    button.put(count, badgeX, floor((bounds.height - badgeHeight) / 2), showsCount ? badgeWidth : 0, badgeHeight)
  }
}

enum TabAttention: Int, Comparable {
  case unread = 1
  case working, subprocess, failed, needsYou
  static func < (lhs: Self, rhs: Self) -> Bool { lhs.rawValue < rhs.rawValue }

  var label: String {
    switch self {
    case .needsYou: "Needs you"
    case .failed: "Failed"
    case .working: "Working"
    case .subprocess: "Running process"
    case .unread: "Unread"
    }
  }
  var symbol: String {
    switch self {
    case .needsYou: "exclamationmark.circle.fill"
    case .failed: "xmark.circle.fill"
    case .working: "circle.dotted"
    case .subprocess: "circle.fill"
    case .unread: "checkmark.circle.fill"
    }
  }
  func tint(_ s: Style) -> NSColor {
    switch self {
    case .needsYou: s.amber
    case .failed: s.red
    case .working: s.blue
    case .subprocess: s.green
    case .unread: s.green
    }
  }
}

extension NSMenuItem {
  /// The state of a tab or pane in front of its name, also for VoiceOver.
  @MainActor func mark(_ state: TabAttention?, or symbol: String?, _ s: Style) {
    guard let state else {
      image = symbol.flatMap { NSImage(systemSymbolName: $0, accessibilityDescription: nil) }
      return
    }
    stateWords = NativeStrings.text(state.label)
    stateTint = state.tint(s)
    image = NSImage(systemSymbolName: state.symbol, accessibilityDescription: nil)
  }
}

extension Workspace {
  func paneTitle(_ pane: Pane) -> String {
    switch pane {
    case .chat(let id): return shell.chats.first { $0.id == id }?.title ?? owner?.root.archivedPaletteChats[id] ?? tabs.draftTitles[id] ?? NativeStrings.text("New chat")
    case .terminal(let chat, let id):
      if let host = panes[pane] ?? parked[pane], host.terminalStopped { return host.program }
      return terminals.first { $0.threadId == chat && $0.terminalId == id }?.label
        ?? (panes[pane] ?? parked[pane])?.program
        ?? TerminalRef(chatID: chat, terminalID: id).agent?.rawValue.capitalized
        ?? TerminalRef(chatID: chat, terminalID: id).shellNumber.map { "Terminal \($0)" } ?? "Shell"
    case .dock(let surface, _): return NativeStrings.text(surface.title)
    case .web, .browser: return (panes[pane] ?? parked[pane])?.browserTitle ?? "Browser"
    }
  }

  func tabSubject(_ id: String) -> Pane? {
    guard let focused = tabs.focused(in: id) else { return nil }
    let leaves = tabs.layouts[id]?.leaves ?? []
    if let chat = focused.chatID, leaves.contains(.chat(chat)) { return .chat(chat) }
    if let chat = leaves.first(where: { if case .chat = $0 { return true }; return false }) {
      return chat
    }
    return tabs.terminalOwner(in: id) ?? leaves.first(where: { $0.terminalRef != nil }) ?? focused
  }

  /// The pane whose name the tab shows: the first chat, else the first terminal. A click on another pane does not change it.
  func tabFace(_ id: String) -> Pane? {
    let leaves = tabs.layouts[id]?.leaves ?? []
    return leaves.first(where: \.isConversation) ?? leaves.first { $0.terminalRef != nil } ?? tabSubject(id)
  }

  func renamedPane(_ id: String) -> Pane? {
    guard let face = tabFace(id), face.isConversation || face.terminalRef != nil else { return tabSubject(id) }
    return face
  }

  /// The strongest state of all panes. A pane in use does not count as unread.
  func attention(inTab id: String) -> TabAttention? {
    (tabs.layouts[id]?.leaves ?? []).compactMap { paneState($0, in: id) }.max()
  }

  func paneState(_ pane: Pane, in id: String) -> TabAttention? {
    let state = attention(for: pane)
    return state == .unread && id == tabs.active && pane == tabs.focused(in: id) ? nil : state
  }

  func attention(for pane: Pane) -> TabAttention? {
    if case .terminal(let chat, let id) = pane {
      if lacksTerminals(chat) { return nil }
      if tabs.terminalLaunchFailures[pane] != nil || (panes[pane] ?? parked[pane])?.terminalStopped == true {
        return .failed
      }
      let info = terminals.first { $0.threadId == chat && $0.terminalId == id }
      let report = info?.programStatus?.state ?? info?.notice?.kind
      if report == "done" {
        if pane == selected { tabs.seenResults.insert(pane) }
        if !tabs.seenResults.contains(pane) { return .unread }
      } else if tabs.seenResults.contains(pane) { tabs.seenResults.remove(pane) }
      switch report {
      case "blocked", "bell", "message": return .needsYou
      case "error": return .failed
      case "working": return .working
      default: break
      }
      if info?.hasRunningSubprocess == true { return .subprocess }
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
      if let cell = tabCells.removeValue(forKey: id) { Motion.leave(cell) }
    }
    let severalComputers = Set(tabs.ids.compactMap { tabSubject($0)?.chatID }.map { ComputerID.computer($0) }).count > 1
    for id in tabs.ids {
      guard let pane = tabSubject(id), let layout = tabs.layouts[id] else { continue }
      let tab = tabCells[id] ?? WorkspaceTab(self, id)
      if tab.superview == nil { strip.addSubview(tab) }
      tabCells[id] = tab
      let active = tabs.active == id
      let state = attention(inTab: id)
      let priority = if !active, tabs.markedUnread.contains(tabs.unreadTabSubjects[id] ?? pane) {
        max(.unread, state ?? .unread)
      } else {
        state
      }
      let tooltip = layout.leaves.map { leaf in
        [paneTitle(leaf), leaf.chatID.flatMap { self.markStyle(for: $0)?.detail }, attention(for: leaf)?.label].compactMap { $0 }.joined(separator: " · ")
      }.joined(separator: "\n")
      let title = if s.terminal, let index = tabs.ids.firstIndex(of: id) {
        "\(index + 1)  " + paneTitle(tabFace(id) ?? pane)
      } else { paneTitle(tabFace(id) ?? pane) }
      tab.bind(
        s, name: title, active: active, count: layout.leaves.count,
        tooltip: tooltip, symbol: priority?.symbol,
        tint: priority?.tint(s) ?? s.muted, status: priority?.label, muted: isTabMuted(pane),
        panes: layout.leaves.map { ($0, paneState($0, in: id)) },
        computer: severalComputers ? pane.chatID.flatMap { markStyle(for: $0) } : nil)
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
    if let active = tabs.active { for (pane, host) in panes { host.attention = paneState(pane, in: active) } }
    strip.setAccessibilityRole(.tabGroup)
    strip.setAccessibilityChildren(
      tabs.ids.compactMap { tabCells[$0] }.flatMap { [$0.button, $0.close] })
    needsLayout = true
  }

  var preferredTabsWidth: CGFloat {
    tabs.ids.reduce(0) { $0 + (tabCells[$1]?.preferredWidth ?? Measures.tabMinimumWidth) + Measures.tabGap }
  }

  private var compactTabsTitle: String {
    let name = tabs.active.flatMap { tabCells[$0]?.title.stringValue } ?? ""
    return tabs.ids.count > 1 ? name + " (\(tabs.ids.count))" : name
  }

  var compactTabsWidth: CGFloat {
    ceil((compactTabsTitle as NSString).size(withAttributes: [.font: compactTabs.font ?? s.font(-2)]).width) + 32
  }

  func layoutTabs(left: CGFloat, available: CGFloat, showNewTab: Bool) {
    let count = tabs.ids.count
    let hasTabs = usesWorkspaceTabs && count > 0
    bar.isHidden = !hasTabs
    newTab.isHidden = !showNewTab
    compactTabs.isHidden = true
    let newTabSlot = showNewTab ? Measures.chromeControl : 0
    let budget = max(0, available - newTabSlot)
    if !usesWorkspaceTabs, page == nil, case .chat? = selected, let selected, let tab = tabs.active {
      let title = paneTitle(selected)
      compactTabs.title = title
      compactTabs.toolTip = NativeStrings.text("Rename Chat…")
      compactTabs.setAccessibilityLabel(title)
      compactTabs.setAccessibilityHelp(compactTabs.toolTip)
      compactTabs.imagePosition = .noImage
      compactTabs.contentTintColor = s.text
      compactTabs.alignment = .left
      compactTabs.lineBreakMode = .byTruncatingTail
      compactTabs.isEnabled = canPerform(.rename, on: tab, pane: selected)
      compactTabs.isHidden = false
      put(bar, left, Measures.tabInset, 0, Measures.tabHeight)
      put(compactTabs, left, Measures.tabInset, min(available, max(120, ceil(compactTabs.intrinsicContentSize.width) + 16), 280),
        Measures.tabHeight)
      return
    }
    compactTabs.isEnabled = true
    compactTabs.toolTip = NativeStrings.text("Workspace tabs")
    compactTabs.setAccessibilityLabel(compactTabs.toolTip)
    compactTabs.setAccessibilityHelp(nil)
    if hasTabs, compact, tabs.active != nil, dragSession?.moving != true {
      bar.isHidden = true
      tabCells.values.forEach { $0.isHidden = true }
      newTab.isHidden = true
      compactTabs.isHidden = false
      compactTabs.title = compactTabsTitle
      compactTabs.contentTintColor = s.text
      compactTabs.imagePosition = .imageTrailing
      compactTabs.imageHugsTitle = true
      compactTabs.alignment = .left
      compactTabs.lineBreakMode = .byTruncatingTail
      put(bar, left, Measures.tabInset, 0, Measures.tabHeight)
      put(compactTabs, left, Measures.tabInset, min(available, ceil(compactTabs.intrinsicContentSize.width) + 8),
        Measures.tabHeight)
      return
    }
    compactTabs.title = ""
    compactTabs.contentTintColor = s.muted
    compactTabs.imagePosition = .imageOnly
    tabCells.values.forEach { $0.isHidden = false }
    let ideals = tabs.ids.map { (tabCells[$0]?.preferredWidth ?? Measures.tabMinimumWidth) + Measures.tabGap }
    var fit = ideals.max() ?? Measures.tabMinimumWidth
    let whole = ideals.reduce(0, +)
    if whole > budget {
      var room = budget
      for (index, ideal) in ideals.sorted().enumerated() {
        fit = floor(room / CGFloat(count - index))
        if ideal > fit { break }
        room -= ideal
      }
      fit = max(Measures.tabMinimumWidth, fit)
    }
    tabWidth = heldTabWidth ?? dragSession?.width ?? (whole > budget || count == 0 ? fit : floor(whole / CGFloat(count)))
    if dragSession == nil && heldTabWidth == nil {
      let next = Dictionary(uniqueKeysWithValues: zip(tabs.ids, ideals.map { min(fit, $0) }))
      let steady = next.merging(tabSizes, uniquingKeysWith: max).filter { next[$0.key] != nil }
      let holds = titleWatch.pointerInside && steady.values.reduce(0, +) <= budget
      tabSizes = holds ? steady : next
    }
    let total = tabBoundary(count, order: tabs.ids)
    let viewport = min(budget, total)
    if viewport != lastTabViewport { scrollActiveTab = true }
    if total <= budget { bar.contentView.scroll(to: .zero) }
    lastTabViewport = viewport
    put(bar, left, Measures.tabInset, max(0, viewport - Measures.tabGap), Measures.tabHeight)
    put(newTab, left + viewport, Measures.tabInset, Measures.chromeControl, Measures.tabHeight)
    strip.frame = NSRect(x: 0, y: 0, width: max(0, total - Measures.tabGap), height: Measures.tabHeight)
    placeTabs()
    bar.updateFade()
    if scrollActiveTab, dragSession?.moving != true {
      scrollActiveTab = false
      if let id = tabs.active, let cell = tabCells[id] { cell.scrollToVisible(cell.bounds) }
    }
  }

  func placeTabs(animated: Bool = false) {
    let drag = dragSession
    let order = drag?.order ?? tabs.ids
    let cells = order.compactMap { tabCells[$0] }
    let flight = animated && Motion.runs(in: self) ? Flight(cells) : nil
    do {
      for (index, id) in order.enumerated() {
        guard let cell = tabCells[id] else { continue }
        let moving = drag?.moving == true && drag?.pane == nil && drag?.tab == id
        let x: CGFloat
        if let drag, moving && drag.inStrip {
          x = strip.convert(drag.point, from: nil).x - drag.offset
        } else {
          x = tabBoundary(index, order: order)
        }
        let rect = NSRect(x: x, y: 0, width: max(0, tabExtent(id) - Measures.tabGap), height: Measures.tabHeight)
        cell.layer?.zPosition = moving && drag?.inStrip == true ? 1 : 0
        cell.layer?.shadowColor = NSColor.black.cgColor
        cell.layer?.shadowRadius = 4
        cell.layer?.shadowOffset = CGSize(width: 0, height: -2)
        cell.layer?.shadowOpacity = moving && drag?.inStrip == true ? 0.33 : 0
        cell.alphaValue = moving && drag?.inStrip == false ? 0.45 : 1
        cell.frame = rect
      }
    }
    if let moving = drag.flatMap({ tabCells[$0.tab] }), let layer = moving.layer, drag?.moving == true, drag?.pane == nil,
      drag?.inStrip == true {
      Motion.lift(layer, liftedTab(moving), for: 3600)
    } else {
      for cell in cells where cell.layer?.animation(forKey: "motion.lift.surface")?.duration == 3600 {
        cell.layer.map(Motion.lower)
      }
    }
    if let flight {
      flight.land(cells.filter { $0 !== drag.flatMap { tabCells[$0.tab] } }, rigid: Set(cells.map(ObjectIdentifier.init)))
      liftTravelingTab(flight)
      flight.play()
    }
  }

  func liftedTab(_ cell: WorkspaceTab) -> NSColor {
    s.chromeFill(selected: true, hovering: false).laid(over: s.titlebarSurface)
  }

  // Of tabs that change places, the one that goes the longest way passes over the others.
  func liftTravelingTab(_ flight: Flight) {
    let ways = tabCells.values.compactMap { cell in
      flight.pieces.first { $0.layer === cell.layer }.map { (cell, $0.offset.x) }
    }
    guard ways.contains(where: { $0.1 > 1 }), ways.contains(where: { $0.1 < -1 }),
      let (cell, _) = ways.max(by: { abs($0.1) < abs($1.1) }), let layer = cell.layer
    else { return }
    Motion.lift(layer, liftedTab(cell), for: Motion.layoutDuration)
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

  private func isUnassignedDraftTab(_ id: String) -> Bool {
    guard case .pane(.chat(let chat)) = tabs.layouts[id], let draft = drafts[chat]?.newChat else { return false }
    return draft.projectID == nil && draft.folder == nil
  }

  private func closeOtherTabIDs(keeping id: String) -> [String] {
    if let project = tabProjectScope(id) {
      return tabs.ids.filter {
        $0 != id && (tabProjectScope($0) == project || isUnassignedDraftTab($0)
          || tabs.terminalOwner(in: $0) != nil && tabProjectScope($0) == nil)
      }
    }
    guard (tabs.layouts[id]?.leaves.compactMap(\.chatID).count ?? 0) <= 1 else { return [] }
    return tabs.ids.filter { $0 != id }
  }

  private func tabWriteBlock(_ action: TabAction, on id: String, pane: Pane? = nil) -> String? {
    switch action {
    case .rename:
      guard case .chat(let chat) = pane ?? renamedPane(id), drafts[chat]?.newChat == nil else { return nil }
      return chatWriteBlock(chat)
    case .unread:
      return (pane ?? tabSubject(id))?.chatID.flatMap { chatWriteBlock($0) }
    default:
      return nil
    }
  }

  func canPerform(_ action: TabAction, on id: String, pane: Pane? = nil) -> Bool {
    guard tabWriteBlock(action, on: id, pane: pane) == nil, let index = tabs.ids.firstIndex(of: id) else { return false }
    switch action {
    case .close: return true
    case .closeOthers: return !closeOtherTabIDs(keeping: id).isEmpty
    case .detach: return owner != nil
    case .moveLeft: return index > 0
    case .closeRight, .moveRight: return index < tabs.ids.count - 1
    case .unread, .mute: return (pane ?? tabSubject(id))?.chatID != nil
    case .closeUnused:
      return terminalTab(id).map { allowsWorkspaceOperation("terminal:read", for: $0.chatID) } == true
    case .rename:
      switch pane ?? renamedPane(id) {
      case .chat(let chat): return drafts[chat]?.newChat != nil
        || (mayOperate(chat) && shell.chats.contains { $0.id == chat })
      case .terminal(let chat, _): return allowsWorkspaceOperation("terminal:operate", for: chat)
      default: return false
      }
    }
  }

  func setDraftTabTitle(_ title: String, chat: String) {
    let clean = String(title.trimmingCharacters(in: .whitespacesAndNewlines).prefix(128))
    tabs.draftTitles[chat] = clean.isEmpty ? nil : clean
    rebuildStrip()
    changed?()
  }

  func perform(_ action: TabAction, on id: String, pane: Pane? = nil) {
    guard canPerform(action, on: id, pane: pane), let index = tabs.ids.firstIndex(of: id) else { return }
    switch action {
    case .close: closeTab(endingTerminal: id)
    case .closeOthers:
      if sidebarTerminalConfirmation != nil { Task { await closeOtherWorkspaceTabs(keeping: id) } }
      else { closeOtherTabs(keeping: id) }
    case .closeRight: closeTabs(Array(tabs.ids.dropFirst(index + 1)))
    case .moveLeft, .moveRight:
      tabs.move(id, to: index + (action == .moveLeft ? -1 : 1))
      rebuildStrip()
      placeTabs(animated: true)
      revealActiveTab()
      changed?()
    case .detach: owner?.detach(id, nil)
    case .rename:
      guard let pane = pane ?? renamedPane(id) else { return }
      if !bar.isHidden, tabCells[id]?.isHidden == false {
        tabCells[id]?.editName(s, initial: paneTitle(pane)) { [weak self] name in self?.renameTab(id, pane: pane, to: name) }
      } else {
        let label = NativeStrings.text(usesWorkspaceTabs ? "Tab name" : "Chat name")
        let field = WorkspaceNameField(paneTitle(pane), label: label, style: s,
          returnFocus: compactTabs) { [weak self] name in self?.renameTab(id, pane: pane, to: name) }
        addSubview(field, positioned: .above, relativeTo: compactTabs)
        field.frame = bar.frame.union(compactTabs.frame)
        field.begin()
      }
    case .unread:
      guard let pane = pane ?? tabSubject(id) else { return }
      tabs.unreadTabs.insert(id)
      tabs.markedUnread.insert(pane)
      tabs.unreadTabSubjects[id] = pane
      if tabs.active != id, case .chat(let chat) = pane { markUnread(chat) }
      rebuildStrip()
      changed?()
    case .mute:
      guard let pane = pane ?? tabSubject(id) else { return }
      toggleTabMute(pane)
    case .closeUnused: Task { await closeUnusedWorkspaceTabs() }

    }
  }

  func requestPaneClose(_ pane: Pane) {
    guard tabs.containing(pane) != nil else { return }
    guard pane.terminalRef != nil else { closePane(pane); return }
    if !removeUnlaunchedTerminalPane(pane) { closeTerminalGroup([pane]) }
  }

  private func removeUnlaunchedTerminalPane(_ pane: Pane) -> Bool {
    guard tabs.terminalLaunchFailures.removeValue(forKey: pane) != nil || lacksTerminals(pane.chatID) else { return false }
    removeTerminalPane(pane)
    return true
  }

  /// Everything beside the chosen pane. Running terminals ask as they do alone.
  func closeOtherPanes() {
    guard let selected else { return }
    let others = leaves.filter { $0 != selected }
    others.filter { $0.terminalRef == nil }.forEach(closePane)
    closeTerminalGroup(others.filter { $0.terminalRef != nil && !removeUnlaunchedTerminalPane($0) })
  }

  func closeTerminalFromList(_ pane: Pane) {
    closeTerminalGroup([pane])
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


  func closeUnusedWorkspaceTabs() async {
    let candidates = tabs.ids.compactMap { id in unusedTerminalCandidate(id).map { (id, $0) } }
      .filter { allowsWorkspaceOperation("terminal:read", for: $0.1.chatID) }
    var checked = Set<String>()
    for (id, ref) in candidates {
      let unused: Bool
      if let inspect = sidebarTerminalInspect { unused = (try? await inspect(ref, true))?.unused == true }
      else if let remote = server as? RemoteServer { unused = (try? await remote.terminalTabIsUnused(ref)) == true }
      else { unused = !live && !shell.chats.contains { $0.id == ref.chatID } && drafts[ref.chatID] != nil }
      if unused { checked.insert(id) }
    }
    closeTabs(candidates.compactMap { id, ref in
      facts(for: ref.chatID).connected && checked.contains(id) && unusedTerminalCandidate(id) == ref ? id : nil
    })
  }

  func closeOtherWorkspaceTabs(keeping target: String) async {
    guard !closingOtherTabs, tabs.layouts[target] != nil else { return }
    closingOtherTabs = true
    defer { closingOtherTabs = false }
    let project = tabProjectScope(target)
    let others = closeOtherTabIDs(keeping: target).compactMap { id in tabs.layouts[id].map { (id, $0) } }
    func canOperate() -> Bool { allowsWorkspaceOperation("terminal:operate", for: project) }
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
      guard tabs.layouts[id] == layout, closeOtherTabIDs(keeping: target).contains(id) else { continue }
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
    closeTabs(approvedTabs)
  }

  private func confirmSidebarTerminalClose(_ labels: [String]) async -> Bool {
    if !confirmsTerminalClose { return true }
    if let confirm = sidebarTerminalConfirmation { return await confirm(labels) }
    guard let window, window.attachedSheet == nil, let first = labels.first else { return false }
    let title = labels.count == 1 ? said("Close terminal \"%1$@\"?", first) : said("Close %1$@ terminals?", String(labels.count))
    let message = labels.count == 1 ? NativeStrings.text("This stops the running process and clears its history.")
      : said("This stops their running processes and clears their histories: %1$@.", labels.map { "\"\($0)\"" }.joined(separator: ", "))
    return await withCheckedContinuation { continuation in
      GeneralDialog.ask(s, title: title, message: message, symbol: "terminal", hue: .red,
        buttons: [("Cancel", .cancel), ("Close", .danger)]) { continuation.resume(returning: $0 == 1) }.present(on: window)
    }
  }

  private func closeOtherTabs(keeping id: String) {
    let others = closeOtherTabIDs(keeping: id)
    func sessions(in tab: String) -> Set<TerminalRef> {
      guard let ref = tabs.terminalOwner(in: tab)?.terminalRef else { return [] }
      return [ref]
    }
    let mayEnd = { [weak self] (ref: TerminalRef) in self?.allowsWorkspaceOperation("terminal:operate", for: ref.chatID) == true }
    let candidates = others.map { tab in
      (id: tab, layout: tabs.layouts[tab], refs: sessions(in: tab))
    }
    let running = Set(terminals.filter { $0.status == "running" || $0.status == "starting" }.map(\.ref))
      .filter(mayEnd)
    let confirmed = busyTerminals(running.intersection(candidates.flatMap(\.refs)))
    let approved = Set(confirmed.map(\.ref))
    let confirm = { [weak self] (promptSessions: [TerminalInfo]) in
      self?.confirmTerminalClose(promptSessions) { [weak self] in
        guard let self, tabs.ids.contains(id) else { return }
        let closing = candidates.filter { candidate in
          guard let layout = candidate.layout, tabs.layouts[candidate.id] == layout,
            candidate.refs == sessions(in: candidate.id)
          else { return false }
          return busyTerminals(candidate.refs.filter(mayEnd)).allSatisfy { approved.contains($0.ref) }
        }
        if let active = tabs.active, closing.contains(where: { $0.id == active }) { selectTab(id) }
        let live = running.intersection(closing.flatMap(\.refs)).filter(mayEnd).subtracting(closingTerminals)
        let snapshots = closing.compactMap { candidate -> (id: String, layout: Layout, index: Int, focus: Pane?, refs: Set<TerminalRef>)? in
          guard !candidate.refs.isDisjoint(with: live), let layout = candidate.layout,
            let index = tabs.ids.firstIndex(of: candidate.id) else { return nil }
          return (candidate.id, layout, index, tabs.focused(in: candidate.id), candidate.refs)
        }
        closeTabs(closing.map(\.id))
        for snapshot in snapshots { tabs.forgetClosedTab(snapshot.id) }
        offerTerminalClose(live) { [weak self] restored in
          guard let self else { return false }
          for snapshot in snapshots where !snapshot.refs.isDisjoint(with: restored) && !tabs.ids.contains(snapshot.id) {
            tabs.insert(snapshot.layout, at: snapshot.index, id: snapshot.id, focused: snapshot.focus)
          }
          displayTab()
          return true
        }
      }
    }
    if let remote = server as? RemoteServer, confirmsTerminalClose, confirmed.count > 1 {
      Task {
        let sessions = await withTaskGroup(of: (Int, TerminalInfo).self) { tasks in
          for (index, session) in confirmed.enumerated() {
            tasks.addTask {
              let title = (try? await remote.terminalTabTitle(session.ref)) ?? session.label
              return (index, session.withLabel(title))
            }
          }
          var results = [(Int, TerminalInfo)]()
          for await session in tasks { results.append(session) }
          return results.sorted { $0.0 < $1.0 }.map { $0.1 }
        }
        confirm(sessions)
      }
    } else {
      confirm(confirmed)
    }
  }

  func busyTerminals(_ refs: Set<TerminalRef>) -> [TerminalInfo] {
    terminals.filter { refs.contains($0.ref) && $0.hasRunningSubprocess == true }
  }

  /// One terminal closes without a question, because its program goes on until the time for Undo is over.
  func confirmTerminalClose(_ busy: [TerminalInfo], approved: @escaping () -> Void) {
    guard confirmsTerminalClose, busy.count > 1 else { approved(); return }
    let prompt = TerminalClosePrompt(busy)
    if let terminalCloseConfirmation {
      terminalCloseConfirmation(prompt) { if $0 { approved() } }
      return
    }
    guard let window, window.attachedSheet == nil else { return }
    GeneralDialog.confirmation(s, title: prompt.title, message: prompt.message, action: "Close", destructive: true,
      symbol: "terminal", perform: approved).present(on: window)
  }

  private func unusedTerminalCandidate(_ id: String) -> TerminalRef? {
    guard let ref = standaloneTerminal(in: id), !terminals.contains(where: { $0.ref == ref })
    else { return nil }
    if let draft = drafts[ref.chatID],
      !draft.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !draft.files.isEmpty
        || draft.pendingLaunch || draft.loadingFiles > 0 || draft.sending
    { return nil }
    return ref
  }

  func commitTabVisit(from former: Pane?, in previous: String?) {
    guard previous != tabs.active else { return }
    let departed = previous.flatMap { tabs.unreadTabSubjects[$0] } ?? former
    if case .chat(let id) = departed, tabs.markedUnread.contains(.chat(id)), drafts[id]?.newChat == nil {
      markUnread(id)
    }
    let arriving = tabs.active.flatMap { tabs.unreadTabSubjects.removeValue(forKey: $0) ?? tabSubject($0) }
    if let pane = arriving, tabs.markedUnread.remove(pane) != nil {
      rebuildStrip()
      changed?()
    }
  }

  private func terminalTab(_ id: String) -> TerminalRef? {
    guard case .terminal(let chat, let terminal) = tabSubject(id) else { return nil }
    return TerminalRef(chatID: chat, terminalID: terminal)
  }

  func allowsWorkspaceOperation(_ scope: String) -> Bool { allowsWorkspaceOperation(scope, for: hereID) }

  func allowsWorkspaceOperation(_ scope: String, for chat: String?) -> Bool {
    let facts = facts(for: chat)
    return facts.connected && (!live || facts.permissions.contains(scope))
  }

  func offersWorkspaceOperation(_ scope: String) -> Bool {
    !live || (here.connected ? here.permissions : here.offeredPermissions).contains(scope)
  }

  func isTabMuted(_ pane: Pane) -> Bool {
    switch pane {
    case .chat(let chat):
      let saved = p.mutedChats ?? []
      return saved.contains(mutedChatKey(chat)) || saved.contains(chat)
    case .terminal:
      return tabs.mutedTerminals.contains(pane)
    default: return false
    }
  }

  private func mutedChatKey(_ chat: String) -> String {
    guard let environment = facts(for: chat).serverInfo?.environmentID, !environment.isEmpty else { return chat }
    return "\(environment.utf8.count):\(environment)\(chat)"
  }

  func toggleTabMute(_ pane: Pane) {
    switch pane {
    case .chat(let chat):
      let key = mutedChatKey(chat)
      let mute = !isTabMuted(pane)
      changePaletteAppearance {
        var chats = $0.mutedChats ?? []
        chats.remove(chat)
        if mute { chats.insert(key) } else { chats.remove(key) }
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

  func renameTab(_ id: String, pane: Pane, to name: String) {
    guard tabs.layouts[id]?.leaves.contains(pane) == true else { return }
    let title = String(name.trimmingCharacters(in: .whitespacesAndNewlines).prefix(128))
      .trimmingCharacters(in: .whitespacesAndNewlines)
    guard paneTitle(pane) != title else { return }
    switch pane {
    case .chat(let chat) where drafts[chat]?.newChat != nil:
      tabs.draftTitles[chat] = title.isEmpty ? nil : title
      panes[pane]?.name(paneTitle(pane), folder: panes[pane]?.folder ?? "")
      rebuildStrip()
      changed?()
    case .chat(let chat):
      if !title.isEmpty, chatWriteBlock(chat) == nil, allowsWorkspaceOperation("orchestration:operate", for: chat) {
        dispatch(.rename(chat, title: title), for: chat)
      }
    case .terminal(let chat, let terminal):
      guard allowsWorkspaceOperation("terminal:operate", for: chat) else { return }
      let name = String(title.prefix(64)).trimmingCharacters(in: .whitespacesAndNewlines)
      dispatch(.renameTerminal(.init(chatID: chat, terminalID: terminal), name: name.isEmpty ? nil : name), for: chat)
    default: break
    }
  }

  func showTabActions(_ id: String, at point: NSPoint? = nil) {
    layoutSubtreeIfNeeded()
    guard let cell = tabCells[id] else { return }
    showWorkspaceMenu(tabMenu(id), at: cell, trailing: false, width: 172, pointer: point)
  }

  func showCompactTabMenu() {
    showLaunching({ $0.compactTabMenu() }) { showWorkspaceMenu($0, at: compactTabs, trailing: false, width: 230) }
  }

  func compactTabMenu() -> NSMenu {
    let menu = NSMenu()
    menu.appearance = appearance
    let states = tabs.ids.map { (id: $0, state: attention(inTab: $0)) }
    for (id, state) in states.filter({ $0.state == .needsYou }) + states.filter({ $0.state != .needsYou }) {
      let title = tabSubject(id).map(paneTitle) ?? "Tab"
      menu.chatAction(title) { [weak self] in self?.selectTab(id) }
      menu.items.last?.state = id == tabs.active ? .on : .off
      menu.items.last?.mark(state, or: tabSubject(id)?.symbol, s)
    }
    if !tabs.ids.isEmpty { menu.addItem(.separator()) }
    let launch = NSMenuItem(title: "New tab", action: nil, keyEquivalent: "")
    launch.submenu = workspaceLaunchMenu()
    menu.addItem(launch)
    if let active = tabs.active {
      for action: TabAction in [.rename, .unread, .mute, .close, .closeOthers, .closeUnused]
        where canPerform(action, on: active) || tabWriteBlock(action, on: active) != nil
      {
        let muted = tabSubject(active).map(isTabMuted) ?? false
        menu.chatAction(action == .mute && muted ? "Unmute" : action.title, reason: tabWriteBlock(action, on: active)) { [weak self] in
          self?.perform(action, on: active)
        }
      }
    }
    if !tabs.recentlyClosed.isEmpty {
      menu.chatAction("Reopen tab") { [weak self] in self?.reopenClosedTab() }
    }
    return menu
  }

  func tabMenu(_ id: String) -> NSMenu {
    let menu = NSMenu()
    menu.appearance = appearance
    let pane = tabSubject(id)
    for action: TabAction in [.rename, .unread, .mute, .detach, .close, .closeOthers, .closeRight, .closeUnused] {
      if action == .closeUnused && !canPerform(action, on: id) { continue }
      if action == .detach {
        guard let owner else { continue }
        menu.chatAction(owner.parent == nil ? action.title : "Move to main window") { [weak owner] in
          guard let owner else { return }
          if owner.parent == nil { owner.detach(id, nil) } else { owner.moveToMainWindow(id) }
        }
        continue
      }
      if action == .close { menu.addItem(.separator()) }
      let isExplicitlyMuted = pane.map(isTabMuted) ?? false
      let title = action == .mute && isExplicitlyMuted ? "Unmute" : action.title
      menu.chatAction(title, enabled: canPerform(action, on: id), reason: tabWriteBlock(action, on: id)) { [weak self] in
        self?.perform(action, on: id)
      }
    }
    #if !FOX_STORE
      if let pane, pane.isConversation,
        let chat = (panes[pane] ?? parked[pane])?.content as? Conversation, chat.draft.newChat == nil
      {
        let more = NSMenuItem(title: NativeStrings.text("Chat actions"), action: nil, keyEquivalent: "")
        more.submenu = chat.chatActionsMenu()
        menu.insertItem(more, at: min(3, menu.items.count))
      }
    #endif
    return menu
  }

}

extension Pane {
  var isConversation: Bool {
    if case .chat = self { return true }
    return false
  }

  var dockSurface: WorkspaceSplitSurface? {
    guard case .dock(let surface, _) = self else { return nil }
    return surface
  }

  var terminalRef: TerminalRef? {
    guard case .terminal(let chat, let terminal) = self else { return nil }
    return TerminalRef(chatID: chat, terminalID: terminal)
  }

  var symbol: String {
    switch self {
    case .chat: "bubble.left"
    case .terminal: "terminal"
    case .web, .browser: "globe"
    case .dock(let surface, _): surface.symbol
    }
  }
}

/// Tabs keep their widths while the pointer is in the title bar, so that nothing moves away under a click.
@MainActor final class TitleWatch: NSResponder {
  private weak var workspace: Workspace?
  private var area: NSTrackingArea?

  init(_ workspace: Workspace) {
    self.workspace = workspace
    super.init()
  }
  required init?(coder: NSCoder) { fatalError() }

  var pointerInside: Bool {
    guard let workspace, let window = workspace.window, let area else { return false }
    return area.rect.contains(workspace.convert(Pointer.place(window), from: nil))
  }

  func place(_ rect: NSRect) {
    guard let workspace, rect != area?.rect else { return }
    if let area { workspace.removeTrackingArea(area) }
    let next = NSTrackingArea(rect: rect, options: [.activeInKeyWindow, .mouseEnteredAndExited], owner: self)
    workspace.addTrackingArea(next)
    area = next
  }

  override func mouseExited(with event: NSEvent) { workspace?.needsLayout = true }
}
