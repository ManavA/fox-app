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

@MainActor enum ProjectMark {
  static func image(_ name: String, style: Style) -> NSImage {
    let normalized = name.precomposedStringWithCompatibilityMapping
      .trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    let colors = [
      0x6b7280, 0xef4444, 0xf97316, 0xf59e0b, 0xeab308, 0x84cc16,
      0x22c55e, 0x10b981, 0x14b8a6, 0x06b6d4, 0x0ea5e9, 0x3b82f6,
      0x6366f1, 0x8b5cf6, 0xa855f7, 0xd946ef, 0xec4899, 0xf43f5e,
    ]
    let seed = normalized.isEmpty ? "project" : normalized
    let index = seed.unicodeScalars.reduce(0) { ($0 * 31 + Int($1.value)) % colors.count }
    let color = NSColor(rgb: colors[index])
    let words = name.split(whereSeparator: { !$0.isLetter && !$0.isNumber })
    let initials = (words.count > 1
      ? String(words.prefix(2).compactMap(\.first))
      : String(words.first?.prefix(2) ?? name.prefix(2))).uppercased()
    let ink = color.readable(on: [style.sidebar])
    return NSImage(size: NSSize(width: 16, height: 14), flipped: true) { rect in
      color.withAlphaComponent(0.2).setFill()
      NSBezierPath(roundedRect: rect, xRadius: 3, yRadius: 3).fill()
      let paragraph = NSMutableParagraphStyle()
      paragraph.alignment = .center
      (initials as NSString).draw(in: rect.offsetBy(dx: 0, dy: 2), withAttributes: [
        .font: NSFont.systemFont(ofSize: 8, weight: .semibold),
        .paragraphStyle: paragraph, .foregroundColor: ink,
      ])
      return true
    }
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
    var fold: String?
    var summary: String?
    var depth: Int?
    var underProject = false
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
  enum Filter: String, CaseIterable {
    case all = "All chats"
    case working = "Working"
    case attention = "Needs you"
    case snoozed = "Snoozed"
    case settled = "Settled"

    func includes(_ chat: Chat) -> Bool {
      let snoozed = chat.snoozedUntil.map { $0 > .now } ?? false
      switch self {
      case .all: return true
      case .working: return !snoozed && chat.status == .working
      case .attention: return !snoozed && chat.needsYou
      case .snoozed: return snoozed
      case .settled: return !snoozed && chat.settledOverride == "settled"
      }
    }
  }
  enum Scope: Equatable {
    case all, noProject, project(String)
  }
  var scope = Scope.all { didSet { if oldValue != scope { update(shell, active) } } }
  var filter = Filter.all { didSet { if oldValue != filter { update(shell, active) } } }
  var scratchRoot: String?
  private var query = ""
  private var knownProjects = Set<String>()

  func setSearch(_ value: String) {
    query = value.trimmingCharacters(in: .whitespacesAndNewlines)
    update(shell, active)
  }
  var entries = [Entry]()
  var stopGroup: ((Chat) -> Void)?
  var rename: ((Chat) -> Void)?
  var settle: ((Chat) -> Void)?
  var snooze: ((Chat) -> Void)?
  var archive: ((Chat) -> Void)?
  var markUnread: ((Chat) -> Void)?
  var popOut: ((Chat) -> Void)?
  var copyChatLocation: ((Chat, Bool) -> Void)?

  static func copy(_ text: String) {
    NSPasteboard.general.clearContents()
    NSPasteboard.general.setString(text, forType: .string)
  }

  var create: ((Project) -> Void)?
  var choose: ((Chat) -> Void)?
  var running = [String: String]()
  var pins = Set<String>()
  var pinned: (() -> Void)?
  private var expanded = Set<String>()
  static func age(_ date: Date) -> String {
    if date == .distantPast { return "" }
    let minutes = Int(-date.timeIntervalSinceNow / 60)
    if minutes < 1 { return "now" }
    if minutes < 60 { return "\(minutes)m" }
    if minutes < 1440 { return "\(minutes / 60)h" }
    if minutes < 10080 { return "\(minutes / 1440)d" }
    return date.formatted(.dateTime.month(.abbreviated).day())
  }
  private var minute: Timer?
  override func viewDidMoveToWindow() {
    super.viewDidMoveToWindow()
    minute?.invalidate()
    if window != nil {
      minute = Timer.scheduledTimer(withTimeInterval: 60, repeats: true) { [weak self] _ in
        MainActor.assumeIsolated {
          guard let self else { return }
          self.update(self.shell, self.active)
        }
      }
    }
  }
  func togglePin(_ chat: Chat) {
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
    self.shell = shell
    self.active = active
    entries = []
    let realProjects = shell.projects.filter { $0.path != scratchRoot }
    let ids = Set(realProjects.map(\.id))
    let projects = realProjects.filter { matchesScope($0.id, known: ids) }
    opened.formUnion(ids.subtracting(knownProjects))
    knownProjects = ids
    let projectsByID = Dictionary(projects.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
    let sorted = shell.chats.filter { chat in
      guard filter.includes(chat), matchesScope(chat.projectID, known: ids) else { return false }
      return query.isEmpty || chat.title.localizedStandardContains(query)
        || projectsByID[chat.projectID]?.name.localizedStandardContains(query) == true
    }.sorted { $0.updatedAt > $1.updatedAt }
    let rootChats = sorted.filter { $0.parentID == nil }
    func section(_ name: String, _ rows: [Chat], project: Project? = nil) {
      if rows.isEmpty && project == nil { return }
      let key = project.map { "project:" + $0.id } ?? name
      entries.append(
        Entry(name: name, project: project, count: rows.count))
      if let project, !opened.contains(project.id), query.isEmpty { return }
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
            summary: summary == chat.title || summary == "" ? nil : summary, underProject: project != nil))
      }
      if rows.count > 6 {
        entries.append(
          Entry(
            name: shown.count == rows.count ? "Show less" : "Show \(rows.count - shown.count) more",
            fold: key))
      }
    }
    section("Needs you", rootChats.filter(Filter.attention.includes))
    section("Pinned", rootChats.filter { pins.contains($0.id) && !Filter.attention.includes($0) })
    let unpinned = rootChats.filter { !pins.contains($0.id) }
    for category in [Filter.working, .snoozed, .settled] {
      section(category.rawValue, unpinned.filter(category.includes))
    }
    let included = Set(sorted.map(\.id))
    let tree = shell.agentTree.filter { included.contains($0.0.id) }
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
    let ordinary = rootChats.filter { !Filter.snoozed.includes($0) && !Filter.settled.includes($0) }
    let scratch = ordinary.filter { !ids.contains($0.projectID) }
    section("No project", scratch)
    for project in projects {
      let chats = ordinary.filter { $0.projectID == project.id }
      if !chats.isEmpty || filter == .all && (query.isEmpty || project.name.localizedStandardContains(query)) {
        section(project.name, chats, project: project)
      }
    }
    if entries.isEmpty {
      let empty = shell.projects.contains { $0.path != scratchRoot } ? "No chats yet" : "No projects yet"
      entries.append(Entry(name: query.isEmpty && filter == .all ? empty : "No matching chats"))
    }
    selecting = true
    defer { selecting = false }
    table.reloadData()
    if let i = entries.firstIndex(where: { $0.chat?.id == active && active != nil }) {
      table.selectRowIndexes(IndexSet(integer: i), byExtendingSelection: false)
    } else {
      table.deselectAll(nil)
    }
  }
  private func matchesScope(_ id: String, known: Set<String>) -> Bool {
    switch scope {
    case .all: true
    case .noProject: !known.contains(id)
    case .project(let selected): id == selected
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
    if let project = e.project {
      let open = opened.contains(project.id)
      let b = SidebarAction(e.name, nil, s) { [weak self] in
        self?.toggleProject(project.id)
      }
      b.setAccessibilityLabel(e.accessibilityName)
      b.setAccessibilityHelp(open ? "Collapse project" : "Expand project")
      b.autoresizingMask = [.width]
      cell.put(b, 0, 0, w, h)
      let badge = NSImageView(image: ProjectMark.image(project.name, style: s))
      badge.setAccessibilityElement(false)
      b.put(badge, SidebarAction.iconX, floor((h - 14) / 2), 16, 14)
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
      if ["No projects yet", "No chats yet", "No matching chats"].contains(e.name) {
        label.alignment = .center
        label.font = s.font(-3)
      }
      label.setAccessibilityLabel(e.accessibilityName)
      label.autoresizingMask = [.width]
      cell.put(label, 8, 3, w - 17 - countWidth, 18)
      return cell
    }
    let selected = chat.id == active
    let inLayout = visibleChats.contains(chat.id)
    cell.tint = { [weak cell, style = s] hovering in
      cell?.paint(hovering ? style.hover : selected ? style.sidebarSelected : .clear, 6,
        selected ? style.tabEdge : nil)
    }
    let y = h - floor((max(33, s.size + 18) + s.size + 4) / 2)
    let indent = CGFloat(min(4, e.depth ?? 0)) * 16
    let left = SidebarAction.labelX + indent + (e.underProject ? 6 : 0)
    if chat.status == .needsYou || chat.status == .working || chat.unread || chat.failed == true {
      let glyph =
        chat.failed == true ? "exclamationmark.circle.fill"
        : chat.unread && chat.status == .done ? "checkmark.circle.fill" : chat.status.symbol
      let icon = NSImageView(
        image: NSImage(systemSymbolName: glyph, accessibilityDescription: chat.status.title)!)
      icon.contentTintColor = chat.failed == true ? s.red : chat.status.tint(s)
      icon.setAccessibilityElement(false)
      cell.put(icon, SidebarAction.iconX + indent, y + 2, 16, 16)
    } else if !e.underProject {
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
    cell.put(label, left, y, w - left - 35, s.size + 4)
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
        s.button("Archive", "archivebox") { [weak self] in self?.archive?(chat) },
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
    cell.toolTip = [chat.title, e.summary, chat.updatedAt.formatted()].compactMap { $0 }.joined(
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
final class Browser: Surface, NSTextFieldDelegate {
  let address = NSTextField()
  let back, go, reload: ActionButton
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
    back = s.button("Back", "chevron.left") {}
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
    for button in [back, go, reload] { button.contentTintColor = style.text }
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
      guard let url = webAddress(address.stringValue) else {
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
        needsLayout = true
      }
      empty.isHidden = true
      page?.isHidden = false
      reload.isEnabled = true
      page?.load(URLRequest(url: url))
    #endif
  }
  override func layout() {
    super.layout()
    let width = bounds.width
    let height = bounds.height
    put(back, 6, 7, 26, 26)
    put(reload, 35, 7, 26, 26)
    let header: CGFloat = 40
    #if !FOX_STORE
      if usesPreviewControls {
        let logHeight = consoleOpen ? min(145, floor(height / 3)) : 0
        let consoleWidth: CGFloat = width < 365 ? 54 : 100
        back.isEnabled = page?.canGoBack == true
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
        put(address, 65, 8, width - 110 - consoleWidth, 24)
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
    put(address, 65, 8, width - 101, 24)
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
    guard entry.chat != nil || entry.project != nil else { return }
    var titles =
      entry.chat.map { [pins.contains($0.id) ? "Unpin" : "Pin", "Rename…", "Mark as Unread", "Archive"] } ?? [
        "New Chat", "Copy Project Path"
      ]
    if let chat = entry.chat {
      if settle != nil { titles.append(chat.settledOverride == "settled" ? "Move to active" : "Settle") }
      if snooze != nil {
        titles.append(Filter.snoozed.includes(chat) ? "Unsnooze" : "Snooze for one hour")
      }
    }
    if entry.depth != nil { titles.append("Stop Agent Group…") }
    if entry.chat != nil {
      titles.append("Copy Chat ID")
      if copyChatLocation != nil { titles += ["Copy Chat Branch", "Copy Chat Path"] }
      if popOut != nil { titles.append("Pop Out into Window") }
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
      if sender.title == "Copy Chat ID" {
        Self.copy(chat.id)
      } else if sender.title == "Copy Chat Branch" || sender.title == "Copy Chat Path" {
        copyChatLocation?(chat, sender.title == "Copy Chat Branch")
      } else if sender.title == "Pop Out into Window" {
        popOut?(chat)
      } else if sender.title == "Stop Agent Group…" {
        stopGroup?(chat)
      } else if ["Pin", "Unpin"].contains(sender.title) {
        togglePin(chat)
      } else if sender.title == "Mark as Unread" {
        markUnread?(chat)
      } else if ["Settle", "Move to active"].contains(sender.title) {
        settle?(chat)
      } else if ["Unsnooze", "Snooze for one hour"].contains(sender.title) {
        snooze?(chat)
      } else if sender.title == "Archive" {
        archive?(chat)
      } else {
        rename?(chat)
      }
    } else if let project = entry.project {
      if sender.title == "Copy Project Path" { Self.copy(project.path) }
      else { create?(project) }
    }
  }
}
