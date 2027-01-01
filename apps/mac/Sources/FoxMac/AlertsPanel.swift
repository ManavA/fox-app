import AppKit
import FoxKit

protocol ChatModeHost: Sendable { func setInteraction(_ chat: String, _ mode: String) async throws }
extension RemoteServer: ChatModeHost {
  func setInteraction(_ chat: String, _ mode: String) async throws { try await configureChat(chat, interaction: mode) }
}

/// The list under the menu bar item. It becomes key without bringing Fox to the front.
@MainActor
final class AlertsPanel: NSPanel, NSWindowDelegate {
  private weak var app: Application?
  private(set) var list: AlertsList?
  private(set) var closedAt = Date.distantPast

  init(app: Application) {
    self.app = app
    super.init(contentRect: NSRect(x: 0, y: 0, width: AlertsList.width, height: 200),
      styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
    title = NativeStrings.text("Alerts")
    isReleasedWhenClosed = false
    isFloatingPanel = true
    hidesOnDeactivate = false
    isOpaque = false
    backgroundColor = .clear
    hasShadow = true
    level = .popUpMenu
    collectionBehavior = [.moveToActiveSpace, .fullScreenAuxiliary]
    delegate = self
  }

  override var canBecomeKey: Bool { true }

  func present(under button: NSStatusBarButton?) {
    onlyNeeds = false
    present(button.flatMap { view in view.window.map { $0.convertToScreen(view.convert(view.bounds, to: nil)) } },
      on: button?.window?.screen)
  }

  /// The same list with only what waits for the person, at the control in the Fox window.
  func presentNeeds(at anchor: NSRect, on screen: NSScreen?) {
    onlyNeeds = true
    present(anchor, on: screen)
  }

  private var onlyNeeds = false

  private func present(_ anchor: NSRect?, on place: NSScreen?) {
    guard let app else { return }
    title = NativeStrings.text(onlyNeeds ? "Needs you" : "Alerts")
    let list = AlertsList(app.workspace, onlyNeeds: onlyNeeds) { [weak self, weak app] id in
      self?.orderOut(nil)
      app?.attention.open(id)
    }
    list.openConnections = { [weak self, weak app] in
      self?.orderOut(nil)
      app?.openSettings(.computers)
      NSApp.activate()
    }
    self.list = list
    appearance = app.workspace.s.appearance
    contentView = list
    list.resized = { [weak self] in self?.fit() }
    list.refresh()
    let screen = place ?? NSScreen.main
    let room = screen?.visibleFrame ?? .zero
    let x = min(max(room.minX + 8, (anchor?.midX ?? room.maxX) - AlertsList.width / 2), room.maxX - AlertsList.width - 8)
    setFrameTopLeftPoint(NSPoint(x: x, y: (anchor?.minY ?? room.maxY) - 5))
    makeKeyAndOrderFront(nil)
    makeFirstResponder(list)
  }

  func refresh() { list?.refresh() }

  private func fit() {
    guard let list else { return }
    let height = min(list.fullHeight, max(200, ((screen ?? NSScreen.main)?.visibleFrame.height ?? 700) - 40))
    guard abs(frame.height - height) > 0.5 else { return }
    setFrame(NSRect(x: frame.minX, y: frame.maxY - height, width: frame.width, height: height), display: true)
  }

  override func orderOut(_ sender: Any?) {
    super.orderOut(sender)
    closedAt = .now
    list?.close()
    list = nil
  }

  func windowDidResignKey(_ notification: Notification) {
    if attachedSheet == nil { orderOut(nil) }
  }

  override func cancelOperation(_ sender: Any?) { orderOut(nil) }
}

final class AlertsList: Surface {
  static let width: CGFloat = 390
  static let maximum: CGFloat = 560
  private unowned let workspace: Workspace
  private let style: Style
  private let open: (String) -> Void
  private let scroller = OverlayScroll()
  private let document = Surface()
  private let empty: NSTextField
  var emptyText: String { empty.stringValue }
  private var titles = [String: NSTextField]()
  private(set) var rows = [String: AlertRow]()
  private(set) var order = [String]()
  private var answered = [String: String]()
  private(set) var expanded: String?
  private var closedByHand = false
  private(set) var focused: String?
  private var stream: Task<Void, Never>?
  private var requests = [ChatMessage]()
  private var plan: ChatMessage?
  private(set) var card: ComposerRequestCard
  private(set) var fullHeight: CGFloat = 60
  var resized: (() -> Void)?
  var openConnections: (() -> Void)?
  private(set) var connections: ActionButton

  let onlyNeeds: Bool

  init(_ workspace: Workspace, onlyNeeds: Bool = false, open: @escaping (String) -> Void) {
    self.workspace = workspace
    self.open = open
    self.onlyNeeds = onlyNeeds
    style = workspace.s
    card = ComposerRequestCard(style, standalone: true)
    connections = style.button("") {}
    empty = style.label(NativeStrings.text(onlyNeeds ? "No agent needs you" : "No agent updates"), -1, style.overlayMuted)
    empty.alignment = .center
    super.init(frame: NSRect(x: 0, y: 0, width: Self.width, height: 60))
    paintChrome(style.glassSurface(style.overlaySurface), radius: style.corner(Overlay.corner), edge: style.overlayEdge)
    scroller.drawsBackground = false
    scroller.hasVerticalScroller = true
    scroller.documentView = document
    addSubview(scroller)
    addSubview(empty)
    connections.run = { [weak self] in self?.openConnections?() }
    connections.alignment = .left
    connections.font = style.font(-2)
    connections.contentTintColor = style.overlayMuted
    connections.setInteraction(hover: style.overlayHover, pressed: style.pressed)
    setAccessibilityRole(.list)
    setAccessibilityLabel(NativeStrings.text("Alerts"))
    card.changed = { [weak self] in self?.arrange() }
    card.onOpen = { [weak self] in if let self, let expanded { self.open(expanded) } }
    card.mayImplement = { true }
    card.onImplement = { [weak self] in self?.start($0) }
    card.agentName = { [weak self] in self?.agent ?? "Agent" }
    card.answers({ [weak self] in self.flatMap { list in list.expanded.map { (list.workspace.server(for: $0), $0) } } },
      sent: { [weak self] row in self?.answer(row) },
      accepted: { [weak workspace] chat, row in workspace?.answerAccepted(chat: chat, request: row.id) },
      failed: { [weak self] row, text in self?.restore(row, text) })
  }

  required init?(coder: NSCoder) { fatalError() }
  deinit { stream?.cancel() }
  override var acceptsFirstResponder: Bool { true }

  func close() {
    closed = true
    stream?.cancel()
    stream = nil
  }

  private var agent: String? {
    guard let expanded, let model = chat(expanded)?.model?.instanceId else { return nil }
    return workspace.facts(for: expanded).providers.first { $0.instanceId == model }?.title
  }

  private func chat(_ id: String) -> Chat? { workspace.shell.chats.first { $0.id == id } }

  private static let groups: [(title: String, has: (Chat) -> Bool)] = [
    ("Needs you", { $0.needsYou }),
    ("New results", { $0.status == .done && !$0.belongsToWorkingShelf }),
    ("Working", { $0.belongsToWorkingShelf && !$0.needsYou }),
  ]

  func refresh() {
    let chats = workspace.shell.chats.filter { chat in
      chat.archivedAt == nil && !workspace.isTabMuted(.chat(chat.id))
    }
    answered = answered.filter { id, request in chats.contains { $0.id == id && $0.needsYou && $0.waitKey == request } }
    order = []
    var shown = [(title: String, ids: [String])]()
    let needs = Set(workspace.sidebar.attentionChats.map(\.id))
    for group in Self.groups where !onlyNeeds || group.title == "Needs you" {
      let waits = group.title == "Needs you"
      let list = chats.filter { (waits ? needs.contains($0.id) : group.has($0)) && answered[$0.id] == nil }
        .sorted { waits ? $0.waitingSince < $1.waitingSince : $0.updatedAt > $1.updatedAt }
      guard !list.isEmpty else { continue }
      shown.append((group.title, list.map(\.id)))
      order += list.map(\.id)
      for chat in list {
        let row = rows[chat.id] ?? make(chat.id)
        rows[chat.id] = row
        if let failure = failures[chat.id], failure.since == chat.need?.since { row.problem = failure.words }
        let lead = chat.parentID.flatMap { id in self.chat(id)?.title }
        row.show(chat, lead: lead, place: workspace.markStyle(for: chat.id)?.name, since: since(chat))
      }
    }
    for (id, row) in rows where !order.contains(id) {
      row.removeFromSuperview()
      rows[id] = nil
    }
    sections = shown
    if let focused, !order.contains(focused) { self.focused = nil }
    if let expanded, chat(expanded)?.needsYou != true || rows[expanded] == nil { expand(nil) }
    if expanded == nil, !closedByHand, let first = order.first(where: { chat($0).map(answersHere) == true }) { expand(first) }
    arrange()
  }

  private var sections = [(title: String, ids: [String])]()

  /// A wait says when it began, and nothing when nobody knows.
  private func since(_ chat: Chat) -> Date? {
    if let need = chat.need { return need.since }
    return chat.requestAt ?? chat.updatedAt
  }

  /// A request or a plan is answered here. Everything else has its answer in the chat.
  private func answersHere(_ chat: Chat) -> Bool {
    guard chat.needsYou else { return false }
    return chat.need.map { $0.reason == .plan || chat.requestID != nil } ?? true
  }

  private func make(_ id: String) -> AlertRow {
    let row = AlertRow(style)
    row.clicked = { [weak self] count in
      if count > 1 { self?.open(id) } else { self?.activate(id) }
    }
    row.choices = { [weak self] in self?.menu(for: id) ?? NSMenu() }
    document.addSubview(row)
    return row
  }

  func activate(_ id: String) {
    guard chat(id).map(answersHere) == true else { open(id); return }
    closedByHand = expanded == id
    expand(expanded == id ? nil : id)
    focus(id)
    arrange()
  }

  func menu(for id: String) -> NSMenu {
    let menu = NSMenu()
    menu.appearance = style.appearance
    menu.chatAction(NativeStrings.text("Open chat")) { [weak self] in self?.open(id) }
    menu.chatAction(NativeStrings.text("Mark as Read")) { [weak self] in
      if let self, let chat = chat(id) { workspace.performSidebarAction("Mark as Read", chats: [chat]) }
    }
    menu.chatAction(NativeStrings.text("Mute this chat")) { [weak self] in
      self?.workspace.toggleTabMute(.chat(id))
      self?.refresh()
    }
    return menu
  }

  private func expand(_ id: String?) {
    guard id != expanded else { return }
    stream?.cancel()
    stream = nil
    requests = []
    plan = nil
    card.show(nil)
    if let expanded { rows[expanded]?.open = false }
    expanded = id
    guard let id, let row = rows[id] else { return }
    row.open = true
    row.addSubview(card)
    let facts = workspace.facts(for: id)
    card.enabled = facts.connected
    card.reason = facts.connected ? nil
      : NativeStrings.text("%@ is offline").replacingOccurrences(of: "%@", with: facts.name ?? NativeStrings.text("This computer"))
    let server = workspace.server(for: id)
    stream = Task { [weak self] in
      do {
        for try await change in server.chat(id) {
          guard let self, expanded == id, !Task.isCancelled else { return }
          accept(change)
        }
      } catch {
        if !Task.isCancelled { self?.rows[id]?.problem = error.localizedDescription }
      }
    }
  }

  private func accept(_ change: ChatUpdate) {
    switch change {
    case .snapshot(let all):
      requests = all.filter(\.isOpenRequest)
      plan = all.last { $0.proposedPlan == true || $0.role == .user }.flatMap { $0.proposedPlan == true && !$0.streaming ? $0 : nil }
    case .upsert(let row):
      if let index = requests.firstIndex(where: { $0.id == row.id }) {
        if row.isOpenRequest { requests[index] = row } else { requests.remove(at: index) }
      } else if row.isOpenRequest { requests.append(row) }
    case .remove(let id): requests.removeAll { $0.id == id }
    }
    if case .upsert(let row) = change, row.proposedPlan == true, !row.streaming { plan = row }
    card.show(requests.first ?? (expanded.flatMap(chat)?.need?.reason == .plan ? plan : nil))
    arrange()
  }

  /// A plan that did not start leaves the list until its mode is back. Then its row says why.
  private var failures = [String: (since: Date?, words: String)]()
  private var closed = false

  private func start(_ row: ChatMessage) {
    guard let id = expanded, let plan = row.planID else { return }
    let server = workspace.server(for: id)
    failures[id] = nil
    let since = chat(id)?.need?.since
    answer(row)
    Task { [weak self, weak workspace] in
      do {
        try await (server as? any ChatModeHost)?.setInteraction(id, "default")
        try await server.send(.implementPlan(id, planID: plan, markdown: row.planMarkdown))
      } catch {
        try? await (server as? any ChatModeHost)?.setInteraction(id, "plan")
        let words = error.localizedDescription
        guard let self, !closed else {
          workspace?.report(words)
          return
        }
        failures[id] = (since, words)
        answered[id] = nil
        refresh()
        arrange()
      }
    }
  }

  private func answer(_ row: ChatMessage) {
    guard let id = expanded, let chat = chat(id) else { return }
    answered[id] = chat.waitKey
    refresh()
  }

  private func restore(_ row: ChatMessage, _ text: String) {
    let chats = answered.keys.filter { chat($0)?.requestID == row.requestID }
    for id in chats { answered[id] = nil }
    refresh()
    for id in chats { rows[id]?.problem = text }
    arrange()
  }

  private func focus(_ id: String?) {
    focused = id
    for (key, row) in rows { row.chosen = key == id }
    if let id, let row = rows[id] {
      row.scrollToVisible(NSRect(x: 0, y: 0, width: row.bounds.width, height: AlertRow.height))
      NSAccessibility.post(element: row, notification: .focusedUIElementChanged)
    }
  }

  override func keyDown(with event: NSEvent) {
    switch event.keyCode {
    case 125, 126:
      guard !order.isEmpty else { return }
      let now = focused.flatMap(order.firstIndex) ?? (event.keyCode == 125 ? -1 : order.count)
      focus(order[min(order.count - 1, max(0, now + (event.keyCode == 125 ? 1 : -1)))])
    case 36, 76:
      if let id = focused ?? order.first { activate(id) }
    default: super.keyDown(with: event)
    }
  }

  private func arrange() {
    let width = Self.width - 16
    var y: CGFloat = 8
    for (title, _) in Self.groups where !sections.contains(where: { $0.title == title }) {
      titles.removeValue(forKey: title)?.removeFromSuperview()
    }
    for section in sections {
      let label = titles[section.title] ?? style.label(NativeStrings.text(section.title), -3, style.overlayMuted, .medium)
      titles[section.title] = label
      document.put(label, 12, y + 4, width - 24, 16)
      y += 24
      for id in section.ids {
        guard let row = rows[id] else { continue }
        let cardHeight = id == expanded && card.message != nil ? card.height(for: width - 12) : 0
        let height = AlertRow.height + (cardHeight > 0 ? cardHeight + 6 : 0)
        document.put(row, 0, y, width, height)
        if cardHeight > 0 { row.put(card, 6, AlertRow.height, width - 12, cardHeight) }
        y += height + 2
      }
      y += 4
    }
    empty.isHidden = !order.isEmpty
    var content = order.isEmpty ? 60 : y + 4
    let count = onlyNeeds ? 0 : workspace.owner?.root.connections.count ?? 0
    connections.isHidden = count == 0
    if count > 0 {
      connections.title = Connections.words(count)
      connections.setAccessibilityLabel(connections.title)
      document.put(connections, 4, content, width - 8, 28)
      content += 36
    }
    document.frame.size = NSSize(width: width, height: content)
    fullHeight = min(Self.maximum, content)
    if frame.height != fullHeight, window == nil { frame.size.height = fullHeight }
    needsLayout = true
    resized?()
  }

  override func layout() {
    super.layout()
    put(scroller, 8, 0, bounds.width - 16, bounds.height)
    put(empty, 12, 21, bounds.width - 24, 18)
  }
}

final class AlertRow: Surface {
  static let height: CGFloat = 46
  private let style: Style
  private let mark = NSImageView()
  private let name, detail, time: NSTextField
  private var hovering = false { didSet { paintRow() } }
  private var line = ""
  private var hue = NSColor.clear
  var chosen = false { didSet { paintRow() } }
  var open = false {
    didSet {
      paintRow()
      setAccessibilityExpanded(open)
    }
  }
  var problem: String? { didSet { showDetail() } }
  var clicked: ((Int) -> Void)?
  var choices: (() -> NSMenu)?

  init(_ style: Style) {
    self.style = style
    name = style.label("", -1, style.text, .medium)
    detail = style.label("", -2, style.overlayMuted)
    time = style.label("", -3, style.overlayMuted)
    time.alignment = .right
    super.init(frame: .zero)
    for view in [mark, name, detail, time] { addSubview(view) }
    setAccessibilityElement(true)
    setAccessibilityRole(.button)
  }

  required init?(coder: NSCoder) { fatalError() }

  func show(_ chat: Chat, lead: String? = nil, place: String?, since: Date?) {
    let kind: (String, NSColor) = chat.failed == true ? ("xmark.circle", style.red)
      : chat.needsYou ? ("exclamationmark.circle", style.amber)
      : chat.status == .done ? ("checkmark.circle", style.green) : ("circle.dotted", style.blue)
    mark.image = style.symbol(kind.0, size: 15)
    hue = kind.1
    paintRow()
    // The chat that a worker works for comes first, because that is the one the person knows.
    name.stringValue = [lead, chat.title].compactMap { $0 }.joined(separator: " · ")
    line = [place, chat.sidebarRequestDetail ?? chat.pendingSummary].compactMap { $0 }.joined(separator: " · ")
      .replacingOccurrences(of: "\n", with: " ")
    time.stringValue = since.map { SourceList.age($0) } ?? ""
    showDetail()
    setAccessibilityLabel([name.stringValue, line, time.stringValue].filter { !$0.isEmpty }.joined(separator: ", "))
    needsLayout = true
  }

  private func showDetail() {
    detail.stringValue = problem ?? line
    paintRow()
    detail.isHidden = detail.stringValue.isEmpty
    toolTip = detail.stringValue
    needsLayout = true
  }

  private func paintRow() {
    let lit = chosen && !open
    let ink = lit ? style.overlayChosenInk : style.overlayMuted
    paint(lit ? style.overlayChosen : open ? style.softFill : hovering ? style.text.withAlphaComponent(0.07) : .clear, style.corner(9))
    name.textColor = lit ? style.overlayChosenInk : style.text
    time.textColor = ink
    detail.textColor = lit ? ink : problem == nil ? ink : style.red.readable(on: [style.overlaySurface])
    mark.contentTintColor = lit ? ink : hue
  }

  override func layout() {
    super.layout()
    let right = ceil(time.intrinsicContentSize.width) + 4
    let title = ceil(name.intrinsicContentSize.height), text = detail.isHidden ? 0 : ceil(detail.intrinsicContentSize.height)
    let y = floor((Self.height - title - text) / 2)
    put(mark, 12, floor((Self.height - 16) / 2), 16, 16)
    put(name, 38, y, bounds.width - 38 - right - 18, title)
    put(detail, 38, y + title, bounds.width - 50, text)
    put(time, bounds.width - right - 12, y, right, title)
  }

  override func updateTrackingAreas() {
    super.updateTrackingAreas()
    trackingAreas.forEach(removeTrackingArea)
    addTrackingArea(NSTrackingArea(rect: .zero, options: [.mouseEnteredAndExited, .activeAlways, .inVisibleRect], owner: self))
  }
  override func mouseEntered(with event: NSEvent) { hovering = true }
  override func mouseExited(with event: NSEvent) { hovering = false }
  override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
  override func mouseDown(with event: NSEvent) {}
  override func mouseUp(with event: NSEvent) {
    let point = convert(event.locationInWindow, from: nil)
    if bounds.contains(point), point.y <= Self.height { clicked?(event.clickCount) }
  }
  override func menu(for event: NSEvent) -> NSMenu? { choices?() }
  override func accessibilityPerformPress() -> Bool { clicked?(1); return true }
  override func accessibilityPerformShowMenu() -> Bool {
    choices?().popUp(positioning: nil, at: NSPoint(x: 38, y: Self.height), in: self) ?? false
  }
}
