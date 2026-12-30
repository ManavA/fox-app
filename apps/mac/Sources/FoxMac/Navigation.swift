import AppKit
import FoxKit
import WebKit

extension ChatStatus {
  var title: String {
    switch self {
    case .needsYou: "Needs you"
    case .working: "Working"
    case .done: "Done"
    case .idle: "Idle"
    }
  }
  var symbol: String {
    switch self {
    case .needsYou: "questionmark.circle.fill"
    case .working: "circle.dotted"
    case .done: "checkmark.circle"
    case .idle: "circle"
    }
  }
  func tint(_ s: Style) -> NSColor {
    switch self {
    case .needsYou: s.amber
    case .working: s.accent
    case .done: s.green
    case .idle: s.muted
    }
  }
}
private final class ChatCell: NSTableCellView {
  let actions = Surface()
  var tint: ((Bool) -> Void)?
  var buildActions: (() -> Void)?
  weak var time: NSTextField?
  weak var name: NSTextField?
  override func updateTrackingAreas() {
    super.updateTrackingAreas()
    for area in trackingAreas where area.owner === self { removeTrackingArea(area) }
    addTrackingArea(
      NSTrackingArea(
        rect: .zero, options: [.activeInKeyWindow, .inVisibleRect, .mouseEnteredAndExited],
        owner: self))
  }
  override func mouseEntered(with event: NSEvent) { hover(true) }
  override func mouseExited(with event: NSEvent) { hover(false) }
  func hover(_ on: Bool) {
    tint?(on)
    if on {
      buildActions?()
      buildActions = nil
    }
    actions.isHidden = !on
    time?.isHidden = on
    if let name { name.frame.size.width = max(0, bounds.width - name.frame.minX - (on ? 82 : 53)) }
  }
}

final class SidebarSurface: Surface {
  private static let grain = makeGrain(size: 256, alpha: 4)
  private static let t3ChatGrain = makeGrain(size: 128, alpha: 3)
  var t3Chat = false {
    didSet { if oldValue != t3Chat { needsDisplay = true } }
  }

  private static func makeGrain(size: Int, alpha: UInt8) -> CGImage? {
    var seed: UInt32 = 1
    let pixels = (0..<(size * size)).flatMap { _ -> [UInt8] in
      seed = 1_664_525 &* seed &+ 1_013_904_223
      let gray = UInt8(seed >> 24) % (alpha + 1)
      return [gray, gray, gray, alpha]
    }
    guard let provider = CGDataProvider(data: Data(pixels) as CFData),
      let space = CGColorSpace(name: CGColorSpace.sRGB)
    else { return nil }
    return CGImage(
      width: size, height: size, bitsPerComponent: 8, bitsPerPixel: 32,
      bytesPerRow: size * 4, space: space,
      bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue),
      provider: provider, decode: nil, shouldInterpolate: false, intent: .defaultIntent)
  }

  override func draw(_ dirtyRect: NSRect) {
    guard let grain = t3Chat ? Self.t3ChatGrain : Self.grain,
      let context = NSGraphicsContext.current?.cgContext
    else { return }
    context.saveGState()
    defer { context.restoreGState() }
    context.clip(to: bounds.intersection(dirtyRect))
    context.draw(
      grain, in: CGRect(x: 0, y: 0, width: grain.width, height: grain.height), byTiling: true)
  }
}

final class SidebarAction: ActionButton {
  static let iconX: CGFloat = 8
  static let labelX: CGFloat = 30
  let icon = NSImageView()
  let label: NSTextField
  var trailingInset: CGFloat = 26
  init(_ title: String, _ symbol: String?, _ style: Style, _ action: @escaping () -> Void) {
    label = style.label(title, -1, style.sidebarText, .medium)
    super.init(frame: .zero)
    isBordered = false
    self.title = ""
    target = self
    self.action = #selector(ActionButton.invoke)
    run = action
    setAccessibilityLabel(title)
    if let symbol {
      icon.image = NSImage(systemSymbolName: symbol, accessibilityDescription: nil)
    }
    apply(style)
  }
  required init?(coder: NSCoder) { fatalError() }
  func apply(_ style: Style) {
    label.font = style.font(-1, .medium)
    label.textColor = style.sidebarText
    icon.contentTintColor = style.sidebarText
    setInteraction(hover: style.hover, pressed: style.pressed)
  }
  override func layout() {
    super.layout()
    let height = ceil(label.fittingSize.height)
    put(icon, Self.iconX, floor((bounds.height - 16) / 2), 16, 16)
    put(
      label, Self.labelX, floor((bounds.height - height) / 2),
      bounds.width - Self.labelX - trailingInset,
      height)
  }
  override func hitTest(_ point: NSPoint) -> NSView? {
    super.hitTest(point) == nil ? nil : self
  }
}

final class SourceList: OverlayScroll, NSTableViewDataSource, NSTableViewDelegate {
  let table = NSTableView()
  struct Entry {
    let name: String
    var chat: Chat?
    var project: Project?
    var group: NamedChatGroup?
    var fold: String?
    var summary: String?
    var depth: Int?
    var count: Int?
    var countLabel: String? {
      guard let count, count > 0 else { return nil }
      return String(count)
    }
    var accessibilityName: String {
      guard let count, count > 0 else { return name }
      return "\(name), \(count) \(count == 1 ? "chat" : "chats")"
    }
  }
  var entries = [Entry]()
  var projectOrder = [String]()
  var projectMoved: ((String, String) -> Void)?
  var groupMoved: (([Chat], NamedChatGroup) -> Void)?
  var sidebarAction: ((String, [Chat], NamedChatGroup?) -> Void)?
  private let dragType = NSPasteboard.PasteboardType("com.foxapp.sidebar")
  private var foldedGroups = Set<String>()

  var selectedChats: [Chat] {
    var seen = Set<String>()
    return table.selectedRowIndexes.compactMap { index in
      guard entries.indices.contains(index), let chat = entries[index].chat,
        seen.insert(chat.id).inserted else { return nil }
      return chat
    }
  }

  var stopGroup: ((Chat) -> Void)?
  var rename: ((Chat) -> Void)?
  var archive: ((Chat) -> Void)?
  var markUnread: ((Chat) -> Void)?
  var create: ((Project) -> Void)?
  var choose: ((Chat) -> Void)?
  var running = [String: String]()
  var pins = Set<String>()
  var pinned: (() -> Void)?
  private var expanded = Set<String>()
  private static func age(_ date: Date) -> String {
    if date == .distantPast { return "" }
    let minutes = Int(-date.timeIntervalSinceNow / 60)
    if minutes < 1 { return "now" }
    if minutes < 60 { return "\(minutes)m" }
    if minutes < 1440 { return "\(minutes / 60)h" }
    if minutes < 10080 { return "\(minutes / 1440)d" }
    return date.formatted(.dateTime.month(.abbreviated).day())
  }
  private var minute: Timer?
  private var wakeTimer: Timer?
  override func viewDidMoveToWindow() {
    super.viewDidMoveToWindow()
    minute?.invalidate()
    wakeTimer?.invalidate()
    if window != nil {
      scheduleWake()
      minute = Timer.scheduledTimer(withTimeInterval: 60, repeats: true) { [weak self] _ in
        MainActor.assumeIsolated { self?.table.reloadData() }
      }
    }
  }
  private func scheduleWake() {
    wakeTimer?.invalidate()
    let now = Date()
    guard window != nil, let next = shell.chats.compactMap(\.snoozedUntil).filter({ $0 > now }).min() else { return }
    wakeTimer = Timer.scheduledTimer(withTimeInterval: next.timeIntervalSince(now), repeats: false) { [weak self] _ in
      MainActor.assumeIsolated { if let self { self.update(self.shell, self.active) } }
    }
  }

  func togglePin(_ chat: Chat, confirmed: Bool = false) {
    if !confirmed && pins.contains(chat.id) && s.confirmThreadUnpin && confirmSettingsUnpin(chat) { return }
    pins.formSymmetricDifference([chat.id])
    update(shell, active)
    pinned?()
  }
  var opened = Set<String>()
  var shell = ShellState()
  var providers = [String: Provider]()
  private(set) var active: String?
  var visibleChats = Set<String>()
  private var selecting = false
  var s: Style
  init(_ s: Style) {
    self.s = s
    super.init(frame: .zero)
    drawsBackground = false
    hasVerticalScroller = true
    table.style = .plain
    table.focusRingType = .none
    table.selectionHighlightStyle = .none
    table.allowsMultipleSelection = true
    table.registerForDraggedTypes([dragType])
    table.setDraggingSourceOperationMask(.move, forLocal: true)
    table.headerView = nil
    table.backgroundColor = .clear
    table.intercellSpacing = .zero
    let column = NSTableColumn(identifier: .init("Chats"))
    column.resizingMask = .autoresizingMask
    table.addTableColumn(column)
    table.columnAutoresizingStyle = .lastColumnOnlyAutoresizingStyle
    table.menu = NSMenu()
    table.menu?.delegate = self
    table.delegate = self
    table.dataSource = self
    table.setAccessibilityLabel("Chats and projects")
    documentView = table
  }
  required init?(coder: NSCoder) { fatalError() }
  func update(_ shell: ShellState, _ active: String?) {
    let retainedSelection = table.selectedRowIndexes.count > 1 ? Set(selectedChats.map(\.id)) : []
    self.shell = shell
    self.active = active
    scheduleWake()
    entries = []
    let sorted = shell.chats.sorted { $0.updatedAt > $1.updatedAt }
    let rootChats = sorted.filter { $0.parentID == nil }
    func section(_ name: String, _ rows: [Chat], project: Project? = nil) {
      if rows.isEmpty && project == nil { return }
      let key = project.map { "project:" + $0.id } ?? name
      entries.append(
        Entry(name: name, project: project, count: rows.count))
      if let project, !opened.contains(project.id) { return }
      var shown = rows
      if rows.count > 6 && !expanded.contains(key) {
        shown = Array(rows.prefix(6))
        let visible = rows.dropFirst(6).filter { $0.id == active || visibleChats.contains($0.id) }
        for chat in visible.reversed() {
          if let index = shown.lastIndex(where: { $0.id != active && !visibleChats.contains($0.id) }
          ) {
            shown[index] = chat
          }
        }
      }
      for chat in shown {
        var summary = chat.pendingSummary ?? (chat.status == .working ? running[chat.id] : nil)
        if let path = shell.projects.first(where: { $0.id == chat.projectID })?.path {
          summary = summary?.replacingOccurrences(of: path + "/", with: "")
        }
        entries.append(
          Entry(
            name: chat.title, chat: chat,
            summary: summary == chat.title || summary == "" ? nil : summary))
      }
      if rows.count > 6 {
        entries.append(
          Entry(
            name: shown.count == rows.count ? "Show less" : "Show \(rows.count - shown.count) more",
            fold: key))
      }
    }
    let now = Date()
    let snoozed = rootChats.filter { $0.snoozedUntil.map { $0 > now } == true }
    let snoozedIDs = Set(snoozed.map(\.id))
    let settled = rootChats.filter { $0.settledOverride == "settled" && !snoozedIDs.contains($0.id) }
    let setAside = snoozedIDs.union(settled.map(\.id))
    let groups = Dictionary(grouping: rootChats.filter {
      $0.namedGroup != nil && !setAside.contains($0.id)
    }, by: { $0.namedGroup?.id ?? "" })
    let ordinary = rootChats.filter { $0.namedGroup == nil && !setAside.contains($0.id) }
    settingsInboxSections(ordinary).forEach { section($0.title, $0.chats) }
    for (_, members) in groups.sorted(by: {
      ($0.value.first?.namedGroup?.name ?? "").localizedStandardCompare($1.value.first?.namedGroup?.name ?? "") == .orderedAscending
    }) {
      guard let group = members.first?.namedGroup else { continue }
      entries.append(Entry(name: group.name, group: group, count: members.count))
      for chat in members where !foldedGroups.contains(group.id) || chat.id == active {
        entries.append(Entry(name: chat.title, chat: chat, depth: 1))
      }
    }
    section("Snoozed", snoozed)
    section("Settled", settled)
    let tree = shell.agentTree
    let grouped = Set(tree.map { $0.0.id })
    let ungrouped = sorted.filter { $0.parentID != nil && !grouped.contains($0.id) }
    if !tree.isEmpty || !ungrouped.isEmpty {
      entries.append(Entry(name: "Agent groups"))
      for (chat, depth) in tree + ungrouped.map({ ($0, 0) }) {
        entries.append(
          Entry(
            name: chat.title, chat: chat,
            summary: chat.parentID == nil ? "Lead chat" : "Worker chat", depth: depth))
      }
    }
    entries.append(Entry(name: "Projects"))
    let positions = Dictionary(projectOrder.enumerated().map { ($0.element, $0.offset) },
      uniquingKeysWith: { first, _ in first })
    let projects = shell.projects.sorted { (positions[$0.id] ?? Int.max) < (positions[$1.id] ?? Int.max) }
    for p in projects {
      section(
        p.name, rootChats.filter { $0.projectID == p.id }, project: p)
    }
    selecting = true
    defer { selecting = false }
    table.reloadData()
    if !retainedSelection.isEmpty {
      let ids = Set(entries.compactMap(\.chat).map(\.id))
      let restored = retainedSelection.intersection(ids)
      var found = Set<String>()
      table.selectRowIndexes(IndexSet(entries.indices.filter {
        guard let id = entries[$0].chat?.id else { return false }
        return restored.contains(id) && found.insert(id).inserted
      }), byExtendingSelection: false)
    } else if let i = entries.firstIndex(where: { $0.chat?.id == active && active != nil }) {
      table.selectRowIndexes(IndexSet(integer: i), byExtendingSelection: false)
    } else {
      table.deselectAll(nil)
    }
  }
  func numberOfRows(in tableView: NSTableView) -> Int { entries.count }
  func tableView(_ tableView: NSTableView, heightOfRow row: Int) -> CGFloat {
    max(33, s.size + 18) + (entries[row].summary == nil ? 0 : s.size + 3)
  }
  func tableView(_ tableView: NSTableView, shouldSelectRow row: Int) -> Bool {
    return entries[row].chat != nil
  }
  func toggleProject(_ id: String) {
    opened.formSymmetricDifference([id])
    update(shell, active)
    if let i = entries.firstIndex(where: { $0.project?.id == id }) { table.scrollRowToVisible(i) }
  }
  func tableViewSelectionDidChange(_ notification: Notification) {
    guard !selecting else { return }
    let visible = table.rows(in: table.visibleRect)
    if visible.location != NSNotFound {
      for row in visible.location..<NSMaxRange(visible) {
        (table.view(atColumn: 0, row: row, makeIfNecessary: false) as? ChatCell)?.tint?(false)
      }
    }
    guard table.selectedRowIndexes.count == 1 else { return }
    let i = table.selectedRow
    if entries.indices.contains(i), let chat = entries[i].chat, chat.id != active { choose?(chat) }
  }
  func tableView(_ tableView: NSTableView, viewFor tableColumn: NSTableColumn?, row: Int) -> NSView?
  {
    let e = entries[row]
    let h = self.tableView(tableView, heightOfRow: row)
    let w = tableColumn?.width ?? 250
    let cell = ChatCell(frame: NSRect(x: 0, y: 0, width: w, height: h))
    if let key = e.fold {
      let b = s.button(e.name) { [weak self] in
        guard let self else { return }
        expanded.formSymmetricDifference([key])
        update(shell, active)
      }
      b.alignment = .left
      b.contentTintColor = s.accent
      cell.put(b, 12, 0, w - 16, h)
      return cell
    }
    func addCount(to view: NSView, rightInset: CGFloat, y: CGFloat, height: CGFloat) -> CGFloat {
      guard let digits = e.countLabel else { return 0 }
      let count = s.label(digits, -4, s.sidebarMuted)
      count.alignment = .right
      count.lineBreakMode = .byClipping
      count.setAccessibilityElement(false)
      count.autoresizingMask = [.minXMargin]
      let width = ceil(count.intrinsicContentSize.width) + 2
      view.put(count, w - rightInset - width, y, width, height)
      return width + 8
    }
    if let group = e.group {
      let open = !foldedGroups.contains(group.id)
      let button = SidebarAction(group.name, open ? "chevron.down" : "chevron.right", s) { [weak self] in
        guard let self else { return }
        foldedGroups.formSymmetricDifference([group.id])
        update(shell, active)
      }
      button.setAccessibilityLabel(e.accessibilityName)
      button.setAccessibilityHelp(open ? "Collapse group" : "Expand group")
      cell.put(button, 0, 0, w, h)
      button.trailingInset = 12 + addCount(to: button, rightInset: 12, y: 8, height: 18)
      return cell
    }
    if let project = e.project {
      let open = opened.contains(project.id)
      let b = SidebarAction(e.name, nil, s) { [weak self] in
        self?.toggleProject(project.id)
      }
      b.setAccessibilityLabel(e.accessibilityName)
      b.setAccessibilityHelp(open ? "Collapse project" : "Expand project")
      b.autoresizingMask = [.width]
      cell.put(b, 0, 0, w, h)
      let badge = Surface()
      badge.paint(s.sidebarSelected, 4)
      let words = project.name.split(whereSeparator: { !$0.isLetter && !$0.isNumber })
      let initials =
        words.count > 1
        ? words.prefix(2).compactMap(\.first).map(String.init).joined()
        : String(words.first?.prefix(2) ?? project.name.prefix(2))
      let label = s.label(initials.uppercased(), -5, s.sidebarText, .semibold)
      label.font = s.font(-5, .semibold).withSize(9)
      label.alignment = .center
      label.lineBreakMode = .byClipping
      badge.put(label, -2, 2, 24, 14)
      b.put(badge, SidebarAction.iconX - 2, floor((h - 16) / 2), 20, 16)
      let chevron = NSImageView()
      chevron.image = NSImage(
        systemSymbolName: open ? "chevron.down" : "chevron.right",
        accessibilityDescription: nil)
      chevron.contentTintColor = s.sidebarMuted
      chevron.autoresizingMask = [.minXMargin]
      b.put(chevron, w - 21, floor((h - 12) / 2), 12, 12)
      let countHeight = s.size + 2
      b.trailingInset =
        26
        + addCount(
          to: b, rightInset: 26, y: floor((h - countHeight) / 2), height: countHeight)
      return cell
    }
    guard let chat = e.chat else {
      let countWidth = addCount(to: cell, rightInset: 9, y: 3, height: 18)
      let label = s.label(e.name, -3, s.sidebarMuted, .semibold)
      label.setAccessibilityLabel(e.accessibilityName)
      label.autoresizingMask = [.width]
      cell.put(label, 8, 3, w - 17 - countWidth, 18)
      return cell
    }
    let selected = chat.id == active || table.selectedRowIndexes.contains(row)
    let inLayout = visibleChats.contains(chat.id)
    cell.tint = { [weak self, weak cell, style = s] hovering in
      let selected = self?.active == chat.id || self?.table.selectedRowIndexes.contains(row) == true
      cell?.paint(hovering ? style.hover : selected ? style.sidebarSelected : .clear, 8)
    }
    let y = h - floor((max(33, s.size + 18) + s.size + 4) / 2)
    let indent = CGFloat(min(4, e.depth ?? 0)) * 16
    let left = SidebarAction.labelX + indent
    if chat.status == .needsYou || chat.status == .working || chat.unread || chat.failed == true {
      let glyph =
        chat.failed == true ? "exclamationmark.circle.fill"
        : chat.unread && chat.status == .done ? "checkmark.circle.fill" : chat.status.symbol
      let icon = NSImageView(
        image: NSImage(systemSymbolName: glyph, accessibilityDescription: chat.status.title)!)
      icon.contentTintColor = chat.failed == true ? s.red : chat.status.tint(s)
      icon.setAccessibilityElement(false)
      cell.put(icon, SidebarAction.iconX + indent, y + 2, 16, 16)
    } else {
      let id = chat.model?.instanceId ?? ""
      let provider = providers[id]
      let name = provider?.title ?? (id.isEmpty ? "Agent" : id)
      let image = provider?.icon(s) ?? s.providerIcon(driver: id, name: name)
      let icon = ProviderLogo.view(image, standaloneName: name)
      cell.put(icon, SidebarAction.iconX + indent, y + 2, 16, 16)
    }
    let label = s.label(
      chat.title, -1, s.sidebarText, selected || chat.unread ? .semibold : inLayout ? .medium : .regular)
    label.autoresizingMask = [.width]
    label.setAccessibilityLabel(
      "\(chat.title), \(chat.failed == true ? "Failed" : chat.status.title)"
        + (selected ? ", focused pane" : inLayout ? ", visible pane" : ""))
    cell.name = label
    cell.put(label, left, y, w - left - 53, s.size + 4)
    if let summary = e.summary {
      let detail = s.label(summary, -3, s.sidebarMuted)
      detail.autoresizingMask = [.width]
      cell.put(detail, left, 5, w - left - 12, s.size + 1)
    }
    let time = s.label(Self.age(chat.updatedAt), -4, s.sidebarMuted)
    time.alignment = .right
    time.autoresizingMask = [.minXMargin]
    cell.time = time
    cell.put(time, w - 54, y + 1, 45, s.size + 2)
    let pin = pins.contains(chat.id)
    cell.put(cell.actions, w - 80, y - 3, 78, 26)
    cell.actions.autoresizingMask = [.minXMargin]
    cell.buildActions = { [weak cell, weak self] in
      guard let self, let cell else { return }
      let buttons = [
        s.button(pin ? "Unpin" : "Pin", pin ? "pin.slash" : "pin") { [weak self] in
          self?.togglePin(chat)
        },
        settingsArchiveButton(s, chat) { [weak self] in self?.archive?(chat) },
        s.button("More", "ellipsis") { [weak self, weak cell] in
          guard let self, let cell else { return }
          let menu = NSMenu()
          populate(menu, e)
          menu.popUp(positioning: nil, at: NSPoint(x: cell.bounds.width - 22, y: 0), in: cell)
        },
      ]
      for (i, b) in buttons.enumerated() { cell.actions.put(b, CGFloat(i * 25), 0, 25, 26) }
    }
    cell.hover(false)
    cell.toolTip = [chat.title, e.summary, s.timestampFormat.display(chat.updatedAt)].compactMap { $0 }.joined(
      separator: "\n")
    return cell
  }
}

final class DragHandle: Surface {
  var vertical = true
  var rule: NSColor?
  var accent: NSColor?
  var drag: ((CGFloat) -> Void)?
  var resize: ((CGFloat) -> Void)?
  var ratio: CGFloat = 0.5
  var axisOrigin: CGFloat = 0
  var axisLength: CGFloat = 1
  private var hovered = false
  private var dragging = false
  private var grabOffset: CGFloat = 0

  override var acceptsFirstResponder: Bool { resize != nil }
  override var mouseDownCanMoveWindow: Bool { false }
  override func resetCursorRects() {
    addCursorRect(bounds, cursor: vertical ? .resizeLeftRight : .resizeUpDown)
  }
  override func updateTrackingAreas() {
    super.updateTrackingAreas()
    for area in trackingAreas where area.owner === self { removeTrackingArea(area) }
    addTrackingArea(
      NSTrackingArea(
        rect: .zero, options: [.activeInKeyWindow, .mouseEnteredAndExited, .inVisibleRect],
        owner: self))
  }
  override func mouseEntered(with event: NSEvent) { hovered = true; needsDisplay = true }
  override func mouseExited(with event: NSEvent) { hovered = false; needsDisplay = true }
  override func becomeFirstResponder() -> Bool { needsDisplay = true; return true }
  override func resignFirstResponder() -> Bool { needsDisplay = true; return true }
  override func mouseDown(with event: NSEvent) {
    guard let resize else { return }
    window?.makeFirstResponder(self)
    if event.clickCount == 2 { resize(0.5); return }
    guard let p = superview?.convert(event.locationInWindow, from: nil) else { return }
    grabOffset = (vertical ? p.x : p.y) - axisOrigin - floor(axisLength * ratio)
    dragging = true
    needsDisplay = true
  }
  override func mouseDragged(with event: NSEvent) {
    guard let p = superview?.convert(event.locationInWindow, from: nil) else { return }
    let position = vertical ? p.x : p.y
    if dragging { resize?((position - axisOrigin - grabOffset) / max(1, axisLength)) }
    drag?(position)
  }
  override func mouseUp(with event: NSEvent) { dragging = false; needsDisplay = true }
  override func keyDown(with event: NSEvent) {
    switch event.keyCode {
    case 123 where vertical, 126 where !vertical: resize?(ratio - 0.05)
    case 124 where vertical, 125 where !vertical: resize?(ratio + 0.05)
    default: super.keyDown(with: event)
    }
  }
  override func draw(_ dirtyRect: NSRect) {
    let highlighted = hovered || dragging || window?.firstResponder === self
    ((highlighted ? accent : rule) ?? .separatorColor).setFill()
    (vertical
      ? NSRect(x: floor(bounds.midX), y: 0, width: 1, height: bounds.height)
      : NSRect(x: 0, y: floor(bounds.midY), width: bounds.width, height: 1)).fill()
  }
}

func webAddress(_ input: String) -> URL? {
  guard let url = URL(string: input), let scheme = url.scheme?.lowercased(),
    ["https", "http"].contains(scheme), let host = url.host, !host.isEmpty, url.user == nil,
    url.password == nil
  else { return nil }
  return url
}
final class Browser: Surface, NSSearchFieldDelegate {
  let address = NSTextField()
  let back, forward, go, reload: ActionButton
  let findField = NSSearchField()
  let findResult = NSTextField(labelWithString: "")
  let findPrevious, findNext, closeFind: ActionButton
  private(set) var finding = false
  private var findRevision = 0
  let empty: NSTextField
  var page: WKWebView?
  var titleChanged: (() -> Void)?
  #if !FOX_STORE
    var previewStyle: Style?
    var console = PreviewConsole()
    var consoleOpen = false
    var consoleView: NSScrollView?
    var consoleButton: ActionButton?
    let toolbarRule = Surface()
    let drawerRule = Surface()
    var sendButton: ActionButton?
    var sendToAgent: ((String) -> Void)?
    private var previewObserver: PreviewObserver?
    var usesPreviewControls = true
  #endif
  init(_ s: Style, _ initial: String = "") {
    reload = s.button("Reload", "arrow.clockwise") {}
    back = s.button(NativeStrings.text("Back"), "chevron.left") {}
    forward = s.button(NativeStrings.text("Forward"), "chevron.right") {}
    findPrevious = s.button(NativeStrings.text("Previous Match"), "chevron.up") {}
    findNext = s.button(NativeStrings.text("Next Match"), "chevron.down") {}
    closeFind = s.button("Close Find", "xmark") {}
    go = s.button("Open page", "arrow.right") {}
    empty = s.label("Enter a web address to begin", -1, s.muted)
    super.init(frame: .zero)
    paint(s.canvas)
    empty.alignment = .center
    address.placeholderString = "https://…"
    address.setAccessibilityLabel("Web address")
    address.stringValue = initial
    address.target = self
    address.action = #selector(loadPage)
    go.run = { [weak self] in self?.loadPage() }
    reload.run = { [weak self] in self?.page?.reload() }
    reload.isEnabled = false
    back.run = { [weak self] in self?.page?.goBack() }
    forward.run = { [weak self] in self?.page?.goForward() }
    back.isEnabled = false
    forward.isEnabled = false
    findField.placeholderString = NativeStrings.text("Find in Page")
    findField.setAccessibilityLabel(NativeStrings.text("Find in Page"))
    findField.delegate = self
    findField.target = self
    findField.action = #selector(findFromField)
    findPrevious.run = { [weak self] in self?.stepFind(-1) }
    findNext.run = { [weak self] in self?.stepFind(1) }
    closeFind.run = { [weak self] in self?.showFind(false) }
    findResult.textColor = s.muted
    findResult.font = s.font(-3)
    #if !FOX_STORE
      previewStyle = s
      toolbarRule.paint(s.line.withAlphaComponent(0.3))
      drawerRule.paint(s.line.withAlphaComponent(0.3))
      let log = NSTextView.scrollableTextView()
      if let text = log.documentView as? NSTextView {
        text.isEditable = false
        text.font = s.font(-2, mono: true)
        text.textColor = s.text
        text.backgroundColor = s.panel
        text.textContainerInset = NSSize(width: 10, height: 10)
        text.setAccessibilityLabel("Browser console errors")
      }
      consoleView = log
      consoleButton = s.button("Console") { [weak self] in
        guard let self else { return }
        consoleOpen.toggle()
        refreshConsole()
        needsLayout = true
      }
      sendButton = s.button("Send to Agent", "paperplane") { [weak self] in self?.sendPreview() }
      refreshConsole()
    #endif
    if !initial.isEmpty { loadPage() }
  }
  func apply(_ style: Style) {
    paint(style.canvas)
    empty.textColor = style.muted
    empty.font = style.font(-1)
    for button in [back, forward, go, reload, findPrevious, findNext, closeFind] {
      button.contentTintColor = style.text
    }
    findResult.textColor = style.muted
    findResult.font = style.font(-3)
    #if !FOX_STORE
      previewStyle = style
      toolbarRule.paint(style.line.withAlphaComponent(0.3))
      drawerRule.paint(style.line.withAlphaComponent(0.3))
      for button in [consoleButton, sendButton].compactMap({ $0 }) {
        button.contentTintColor = style.text
      }
      if let text = consoleView?.documentView as? NSTextView {
        text.font = style.font(-2, mono: true)
        text.textColor = style.text
        text.backgroundColor = style.panel
      }
      refreshConsole()
    #endif
    needsLayout = true
  }
  required init?(coder: NSCoder) { fatalError() }
  @objc func loadPage() {
    #if !FOX_STORE
      guard let url = webAddress(address.stringValue) ?? previewStyle?.browserSearchURL(address.stringValue) else {
        empty.stringValue = "Use an HTTP or HTTPS address"
        empty.isHidden = false
        page?.isHidden = true
        return
      }
      if page == nil {
        if usesPreviewControls {
          let config = WKWebViewConfiguration()
          let observer = PreviewObserver()
          observer.browser = self
          observer.configure(config)
          let browser = WKWebView(frame: .zero, configuration: config)
          browser.navigationDelegate = observer
          previewObserver = observer
          page = browser
        } else {
          page = WKWebView()
        }
        applyBrowserDefaults()
        needsLayout = true
      }
      empty.isHidden = true
      page?.isHidden = false
      reload.isEnabled = true
      page?.load(URLRequest(url: url))
    #endif
  }
  func showFind(_ visible: Bool = true) {
    guard let page else { return }
    finding = visible
    findRevision += 1
    needsLayout = true
    layoutSubtreeIfNeeded()
    window?.makeFirstResponder(visible ? findField : page)
  }

  @objc private func findFromField() { stepFind(1) }

  func stepFind(_ direction: Int) {
    guard let page else { return }
    if !finding { showFind(); return }
    findRevision += 1
    let revision = findRevision
    let query = findField.stringValue
    findResult.stringValue = ""
    guard !query.isEmpty else { return }
    let options = WKFindConfiguration()
    options.backwards = direction < 0
    options.wraps = true
    page.find(query, configuration: options) { [weak self] result in
      guard let self, findRevision == revision else { return }
      findResult.stringValue = result.matchFound ? "" : NativeStrings.text("No matches")
    }
  }

  func control(_ control: NSControl, textView: NSTextView, doCommandBy selector: Selector) -> Bool {
    guard control === findField, selector == #selector(cancelOperation(_:)) else { return false }
    showFind(false)
    return true
  }

  func zoomPage(_ step: Int) {
    guard let page else { return }
    page.pageZoom = step == 0 ? 1 : min(3, max(0.5, page.pageZoom + Double(step) * 0.1))
  }

  override func layout() {
    super.layout()
    let width = bounds.width
    let height = bounds.height
    put(back, 6, 7, 26, 26)
    put(forward, 34, 7, 26, 26)
    put(reload, 62, 7, 26, 26)
    back.isEnabled = page?.canGoBack == true
    forward.isEnabled = page?.canGoForward == true
    for view in [findField, findResult, findPrevious, findNext, closeFind] { view.isHidden = !finding }
    if finding {
      put(findField, 8, 43, width - 179, 25)
      put(findResult, width - 164, 43, 79, 25)
      put(findPrevious, width - 83, 42, 25, 26)
      put(findNext, width - 56, 42, 25, 26)
      put(closeFind, width - 29, 42, 25, 26)
    }
    let header: CGFloat = finding ? 74 : 40
    #if !FOX_STORE
      if usesPreviewControls {
        let logHeight = consoleOpen ? min(145, floor(height / 3)) : 0
        let consoleWidth: CGFloat = width < 365 ? 54 : 100
        if let consoleButton, let style = previewStyle {
          consoleButton.paint(consoleOpen ? style.raised : .clear, 6)
          consoleButton.setAccessibilitySelected(consoleOpen)
          consoleButton.title =
            width < 365
            ? String(console.entries.count) : "Console (\(console.entries.count))"
          put(consoleButton, width - consoleWidth - 39, 7, consoleWidth, 26)
        }
        if let sendButton {
          sendButton.isEnabled = page?.url != nil
          sendButton.contentTintColor =
            sendButton.isEnabled ? previewStyle?.text : previewStyle?.muted
          put(sendButton, width - 34, 7, 26, 26)
        }
        go.isHidden = true
        put(address, 92, 8, width - 137 - consoleWidth, 24)
        put(empty, 10, (header + height - logHeight) / 2 - 12, width - 20, 24)
        if let page { put(page, 0, header, width, height - header - logHeight) }
        put(toolbarRule, 0, header - 1, width, 1)
        if let consoleView {
          consoleView.isHidden = logHeight == 0
          drawerRule.isHidden = logHeight == 0
          if logHeight > 0 {
            put(consoleView, 0, height - logHeight, width, logHeight)
            put(drawerRule, 0, height - logHeight, width, 1)
          }
        }
        return
      }
    #endif
    put(address, 92, 8, width - 128, 24)
    put(go, width - 32, 7, 26, 26)
    put(empty, 10, bounds.midY, width - 20, 24)
    if let page { put(page, 0, header, width, height - header) }

  }
}

extension SourceList: NSMenuDelegate {
  func menuNeedsUpdate(_ menu: NSMenu) {
    menu.removeAllItems()
    let index = table.clickedRow
    guard entries.indices.contains(index) else { return }
    populate(menu, entries[index])
  }
  private func populate(_ menu: NSMenu, _ entry: Entry) {
    guard entry.chat != nil || entry.project != nil || entry.group != nil else { return }
    var titles = entry.chat.map {
      let snoozed = $0.snoozedUntil.map { $0 > Date() } == true
      return [pins.contains($0.id) ? "Unpin" : "Pin", "Rename…", "Mark as Unread", "Mark as Read",
        "Archive", "New Group…", "Add to Group…", "Remove from Group",
        snoozed ? "Wake" : "Snooze…", $0.settledOverride == "settled" ? "Unsettle" : "Settle", "Delete…"]
    } ?? (entry.group == nil ? ["New Chat"] : ["Rename Group…", "Dissolve Group"])
    if entry.chat?.parentID != nil || entry.depth != nil && entry.chat?.namedGroup == nil {
      titles.append("Stop Agent Group…")
    }
    for title in titles {
      let item = menu.addItem(withTitle: title, action: #selector(contextAction), keyEquivalent: "")
      item.target = self
      item.representedObject = entry
    }
  }
  @objc private func contextAction(_ sender: NSMenuItem) {
    guard let entry = sender.representedObject as? Entry else { return }
    if let chat = entry.chat {
      if sender.title == "Stop Agent Group…" {
        stopGroup?(chat)
      } else if ["Pin", "Unpin"].contains(sender.title) {
        togglePin(chat)
      } else if sender.title == "Mark as Unread" {
        markUnread?(chat)
      } else if sender.title == "Rename…" {
        rename?(chat)
      } else {
        let selection = selectedChats
        let target = selection.contains { $0.id == chat.id } ? selection : [chat]
        sidebarAction?(sender.title, target, chat.namedGroup)
      }
    } else if let project = entry.project {
      create?(project)
    } else if let group = entry.group {
      sidebarAction?(sender.title, shell.chats.filter { $0.namedGroup?.id == group.id }, group)
    }
  }

  func tableView(_ tableView: NSTableView, pasteboardWriterForRow row: Int) -> (any NSPasteboardWriting)? {
    let entry = entries[row]
    guard let value = entry.chat.map({ "chat:" + $0.id }) ?? entry.project.map({ "project:" + $0.id }) else { return nil }
    let item = NSPasteboardItem()
    item.setString(value, forType: dragType)
    return item
  }

  func tableView(_ tableView: NSTableView, validateDrop info: any NSDraggingInfo, proposedRow row: Int,
    proposedDropOperation operation: NSTableView.DropOperation) -> NSDragOperation
  {
    guard info.draggingSource as? NSTableView === table, entries.indices.contains(row),
      let items = info.draggingPasteboard.pasteboardItems, let value = items.first?.string(forType: dragType),
      (entries[row].group != nil && value.hasPrefix("chat:") || entries[row].project != nil && value.hasPrefix("project:"))
    else { return [] }
    tableView.setDropRow(row, dropOperation: .on)
    return .move
  }

  func tableView(_ tableView: NSTableView, acceptDrop info: any NSDraggingInfo, row: Int,
    dropOperation operation: NSTableView.DropOperation) -> Bool
  {
    guard entries.indices.contains(row), let items = info.draggingPasteboard.pasteboardItems else { return false }
    let values = items.compactMap { $0.string(forType: dragType) }
    if let group = entries[row].group {
      let ids = Set(values.filter { $0.hasPrefix("chat:") }.map { String($0.dropFirst(5)) })
      groupMoved?(shell.chats.filter { ids.contains($0.id) }, group)
      return !ids.isEmpty
    }
    if let project = entries[row].project, let value = values.first, value.hasPrefix("project:") {
      projectMoved?(String(value.dropFirst(8)), project.id)
      return true
    }
    return false
  }

}
