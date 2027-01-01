import AppKit
import FoxKit
import WebKit

extension ChatStatus {
  var title: String {
    switch self {
    case .needsYou: "Needs you"
    case .working: "Working"
    case .done: "New result"
    case .idle: "Idle"
    }
  }
  var symbol: String {
    switch self {
    case .needsYou: "questionmark.circle.fill"
    case .working: "circle.dotted"
    case .done: "checkmark"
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
extension Chat {
  var windowTitleStatus: String? {
    switch pendingRequestKind {
    case "user_input": return "Needs your input"
    case "auth_refresh": return "Needs your input"
    case nil: return status == .working || activeRunID != nil ? "Working" : nil
    default: return "Needs approval"
    }
  }

  var sidebarAttentionReason: String? {
    if failed == true { return "\(title) failed" }
    switch pendingRequestKind {
    case "user_input": return "\(title) has a question"
    case "auth_refresh": return "\(title) needs you to sign in"
    case nil: return nil
    default: return "\(title) asks for permission"
    }
  }

  @MainActor private var needDetail: String? {
    guard let need else { return nil }
    if let computer = need.computer { return said("Needs your approval on %1$@", computer) }
    switch need.reason {
    case .plan: return NativeStrings.text("Plan ready. Start or change it")
    case .guest: return NativeStrings.text("A guest sent a message")
    case .limit: return NativeStrings.text("Usage limit reached")
    case .failed: return need.detail.map { said("Stopped: %1$@", $0) } ?? NativeStrings.text("Stopped with an error")
    case .question, .permission:
      return need.detail.map { said("Waits for you · %1$@", $0) } ?? NativeStrings.text("Waits for something only you can do")
    }
  }

  /// What tells this wait from the next one of the same chat.
  var waitKey: String { requestID ?? resultID ?? "" }

  @MainActor var sidebarRequestDetail: String? {
    let summary = pendingSummary?.trimmingCharacters(in: .whitespacesAndNewlines)
    let text = summary.flatMap { $0.isEmpty ? nil : $0 }
    switch pendingRequestKind {
    case "user_input": return text.map { said("Asks: %1$@", $0) } ?? NativeStrings.text("Asks a question")
    case "command":
      guard let text else { return NativeStrings.text("Wants to run a command") }
      let command = ChatMessage.shellCommand(text)
      return command.readsAsTitle ? command : said("Wants to run %1$@", command)
    case "file-change": return text.map { said("Needs approval: %1$@", $0) } ?? NativeStrings.text("Wants to change files")
    case "file-read": return text.map { said("Needs approval: %1$@", $0) } ?? NativeStrings.text("Wants to read a file")
    case "auth_refresh": return nil
    case nil: return needDetail
    default: return text.map { said("Needs approval: %1$@", $0) } ?? NativeStrings.text("Needs approval")
    }
  }
}

private final class ChatCell: NSTableCellView {
  let actions = Surface()
  var tint: ((Bool) -> Void)?
  var buildActions: (() -> Void)?
  weak var time: NSTextField?
  weak var clock: NSImageView?
  weak var computer: NSImageView?
  weak var mark: NSImageView?
  weak var inlineDetail: NSTextField?
  /// Turns the color of the project on or off.
  var colorProject: ((Bool) -> Void)?
  weak var name: NSTextField?
  weak var taskCount: NSTextField?
  var restingTrailing: CGFloat = 29
  var hoverTrailing: CGFloat = 82
  private var hovering = false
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
  func show(_ mark: NSImage, in icon: NSImageView) {
    icon.image = mark
    let dimmed = ProjectMark.dimmed(mark)
    colorProject = { [weak icon] on in icon?.image = on ? mark : dimmed }
  }
  /// The title takes the room first, and the computer stands right behind it.
  private func placeName() {
    guard let name else { return }
    let trailing = hovering ? hoverTrailing : restingTrailing
    let room = max(0, bounds.width - name.frame.minX - trailing)
    let countRoom = taskCount.map { SourceList.wholeWidth($0) + 5 } ?? 0
    let computerRoom: CGFloat = computer == nil || hovering ? 0 : 18
    let showsCount = !hovering && countRoom > 0
      && room >= SourceList.wholeWidth(name) + computerRoom + countRoom
    taskCount?.isHidden = !showsCount
    let nameRoom = max(0, room - computerRoom - (showsCount ? countRoom : 0))
    name.frame.size.width =
      showsCount || computerRoom > 0 ? min(SourceList.wholeWidth(name), nameRoom) : nameRoom
    if !hovering { computer?.frame.origin.x = name.frame.maxX + 3 }
    if showsCount { taskCount?.frame.origin.x = name.frame.maxX + computerRoom + 5 }
  }
  override func layout() {
    super.layout()
    placeName()
  }
  func hover(_ on: Bool) {
    hovering = on
    tint?(on)
    if on {
      buildActions?()
      buildActions = nil
    }
    actions.isHidden = !on
    time?.isHidden = on
    clock?.isHidden = on
    computer?.isHidden = on
    mark?.isHidden = on
    inlineDetail?.isHidden = on
    placeName()
  }
}

final class SidebarSurface: FileDropSurface {}

@MainActor enum ProjectMark {
  /// Every kind of mark stands in the middle of this square.
  static let box: CGFloat = 16

  static func image(_ project: Project, style: Style, fileImage: NSImage? = nil, size: CGFloat = box) -> NSImage {
    let icon = project.projectIcon?.fields ?? [:]
    if icon.isEmpty {
      if let fileImage, let picture = ProjectPictures.fitted(fileImage, size: size) { return picture }
      if size == box, let picture = ProjectPictures.shared.image(project) { return picture }
    }
    if let name = icon["name"]?.string, let shape = ProjectLucideArtwork.image(name, size: size) {
      let ink = color(project, style: style)
      let image = NSImage(size: shape.size, flipped: false) { rect in
        shape.draw(in: rect)
        ink.setFill()
        rect.fill(using: .sourceIn)
        return true
      }
      image.cacheMode = .never
      return image
    }
    if let emoji = icon["emoji"]?.string {
      return NSImage(size: NSSize(width: size, height: size), flipped: false) { rect in
        draw(emoji, in: rect, font: .systemFont(ofSize: size * 0.75), color: .black)
        return true
      }
    }
    return image(project.name, style: style, text: icon["text"]?.string, color: icon["color"]?.string, size: size)
  }

  /// A chat without a project.
  static func none(_ style: Style) -> NSImage {
    guard let symbol = style.symbol("square.dashed", size: 15) else { return NSImage() }
    let image = NSImage(size: NSSize(width: box, height: box), flipped: false) { rect in
      let size = symbol.size
      symbol.draw(in: NSRect(x: rect.midX - size.width / 2, y: rect.midY - size.height / 2, width: size.width, height: size.height))
      return true
    }
    image.isTemplate = true
    return image
  }

  static func image(_ name: String, style: Style, text: String? = nil, color override: String? = nil, size: CGFloat = box) -> NSImage {
    let ink = color(name, chosen: override, style: style)
    let letters = text ?? initials(name)
    return NSImage(size: NSSize(width: size, height: size), flipped: false) { rect in
      ink.withAlphaComponent(tile).setFill()
      NSBezierPath(roundedRect: rect, xRadius: size / 4, yRadius: size / 4).fill()
      draw(letters, in: rect, font: .systemFont(ofSize: size / 2, weight: .semibold), color: ink)
      return true
    }
  }

  private static func initials(_ name: String) -> String {
    let normalized = name.precomposedStringWithCompatibilityMapping
      .trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    let words = normalized.split(whereSeparator: { !$0.isLetter && !$0.isNumber })
    return words.first.map { word in
      let first = word.first ?? "P"
      guard let scalar = first.unicodeScalars.first else { return "PR" }
      let singleGlyph = (0x3040...0x30FF).contains(scalar.value)
        || (0x3400...0x9FFF).contains(scalar.value) || (0xAC00...0xD7AF).contains(scalar.value)
      if singleGlyph { return String(first) }
      let last = word.dropFirst().first(where: \.isNumber)
        ?? (words.count > 1 ? words.last?.first : word.last) ?? first
      return String(first.uppercased().first ?? first) + String(last.uppercased().first ?? last)
    } ?? "PR"
  }

  /// Centers what is seen of the glyphs, not their line, and makes wide letters fit.
  nonisolated private static func draw(_ text: String, in rect: NSRect, font: NSFont, color: NSColor) {
    guard let context = NSGraphicsContext.current?.cgContext else { return }
    let line = CTLineCreateWithAttributedString(NSAttributedString(string: text, attributes: [.font: font, .foregroundColor: color]))
    context.textMatrix = .identity
    context.textPosition = .zero
    let seen = CTLineGetImageBounds(line, context)
    guard !seen.isNull, seen.width > 0, seen.height > 0 else { return }
    let scale = min(1, rect.width * 0.8 / seen.width)
    context.saveGState()
    context.translateBy(x: rect.midX, y: rect.midY)
    context.scaleBy(x: scale, y: scale)
    context.textPosition = CGPoint(x: -seen.midX, y: -seen.midY)
    CTLineDraw(line, context)
    context.restoreGState()
  }

  private static let tile: CGFloat = 0.14
  /// Name, color on light, color on dark.
  private static let colors: [(String, Int, Int)] = [
    ("gray", 0x4b5563, 0x9ca3af), ("red", 0xdc2626, 0xf87171), ("orange", 0xea580c, 0xfb923c),
    ("amber", 0xd97706, 0xfbbf24), ("yellow", 0xca8a04, 0xfacc15), ("lime", 0x65a30d, 0xa3e635),
    ("green", 0x16a34a, 0x4ade80), ("emerald", 0x059669, 0x34d399), ("teal", 0x0d9488, 0x2dd4bf),
    ("cyan", 0x0891b2, 0x22d3ee), ("sky", 0x0284c7, 0x38bdf8), ("blue", 0x2563eb, 0x60a5fa),
    ("indigo", 0x4f46e5, 0x818cf8), ("violet", 0x7c3aed, 0xa78bfa), ("purple", 0x9333ea, 0xc084fc),
    ("fuchsia", 0xc026d3, 0xe879f9), ("pink", 0xdb2777, 0xf472b6), ("rose", 0xe11d48, 0xfb7185),
  ]
  static let colorNames = colors.map(\.0)

  static func color(_ project: Project, style: Style) -> NSColor {
    color(project.name, chosen: project.projectIcon?["color"]?.string, style: style)
  }

  /// The chosen color, or the one that belongs to the name, readable on its own tile in this theme.
  static func color(_ name: String, chosen: String?, style: Style) -> NSColor {
    let normalized = name.precomposedStringWithCompatibilityMapping
      .trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    let seed = normalized.isEmpty ? "project" : normalized
    let index = chosen.flatMap { name in colors.firstIndex { $0.0 == name } }
      ?? seed.unicodeScalars.reduce(0) { ($0 * 31 + Int($1.value)) % colors.count }
    let grounds = [style.sidebar, style.canvas]
    let base = NSColor(rgb: style.dark ? colors[index].2 : colors[index].1)
    return base.readable(on: grounds + grounds.map { $0.mixed(toward: base, amount: tile) })
  }

  /// A finished chat: no color and little weight, until the pointer is on its row.
  static func dimmed(_ image: NSImage) -> NSImage {
    NSImage(size: image.size, flipped: false) { rect in
      guard let context = NSGraphicsContext.current?.cgContext else { return false }
      context.setAlpha(0.4)
      context.beginTransparencyLayer(auxiliaryInfo: nil)
      context.setAlpha(1)
      image.draw(in: rect)
      context.setBlendMode(.saturation)
      context.setFillColor(gray: 0.5, alpha: 1)
      context.fill(rect)
      context.setBlendMode(.normal)
      image.draw(in: rect, from: .zero, operation: .destinationIn, fraction: 1)
      context.endTransparencyLayer()
      return true
    }
  }
}

final class SidebarAction: ActionButton {
  static let iconX = Measures.rowInset
  static let labelX = iconX + Measures.standardSymbol + 2
  static let projectLabelX: CGFloat = 36
  let icon = MarkView()
  let label: NSTextField
  var trailingInset: CGFloat = 26
  var leadingIconX = SidebarAction.iconX
  var leadingLabelX = SidebarAction.labelX
  var labelVerticalOffset: CGFloat = 0
  var iconSize = Measures.standardSymbol
  /// Set for a row that can be dragged. The click then waits for the button to go up.
  var dragged: ((NSEvent) -> Void)?
  private var pressed: NSEvent?

  override func mouseDown(with event: NSEvent) {
    guard dragged != nil, isEnabled else { return super.mouseDown(with: event) }
    pressed = event
    highlight(true)
  }

  override func mouseDragged(with event: NSEvent) {
    guard let start = pressed else { return super.mouseDragged(with: event) }
    guard hypot(event.locationInWindow.x - start.locationInWindow.x,
      event.locationInWindow.y - start.locationInWindow.y) >= 4 else { return }
    pressed = nil
    highlight(false)
    dragged?(event)
  }

  override func mouseUp(with event: NSEvent) {
    guard pressed != nil else { return super.mouseUp(with: event) }
    pressed = nil
    highlight(false)
    if bounds.contains(convert(event.locationInWindow, from: nil)) { invoke() }
  }

  init(_ title: String, _ symbol: String?, _ style: Style, _ action: @escaping () -> Void) {
    label = style.label(title, -1, style.sidebarText)
    super.init(frame: .zero)
    isBordered = false
    self.title = ""
    target = self
    self.action = #selector(ActionButton.invoke)
    run = action
    setAccessibilityLabel(title)
    if let symbol {
      icon.image = style.symbol(symbol, size: Measures.standardSymbol)
    }
    apply(style)
  }
  required init?(coder: NSCoder) { fatalError() }
  /// The side list is one step smaller than the menus.
  var textStep: CGFloat = -1
  func apply(_ style: Style) {
    label.font = style.font(textStep)
    label.textColor = style.sidebarText
    icon.contentTintColor = style.sidebarMuted
    setInteraction(hover: style.hover, pressed: style.pressed)
  }
  override func layout() {
    super.layout()
    let height = ceil(label.fittingSize.height)
    put(icon, leadingIconX, floor((bounds.height - iconSize) / 2), iconSize, iconSize)
    put(
      label, leadingLabelX, floor((bounds.height - height) / 2) + labelVerticalOffset,
      bounds.width - leadingLabelX - trailingInset,
      height)
  }
  override func hitTest(_ point: NSPoint) -> NSView? {
    super.hitTest(point) == nil ? nil : self
  }
}

final class SidebarTable: NSTableView {
  var focusChanged: ((Bool) -> Void)?
  var rowMenu: ((Int) -> NSMenu)?
  private var closing: (any NSObjectProtocol)?

  override func menu(for event: NSEvent) -> NSMenu? {
    let row = row(at: convert(event.locationInWindow, from: nil))
    guard row >= 0, let rowMenu else { return nil }
    let menu = rowMenu(row)
    guard !menu.items.isEmpty else { return nil }
    if let cell = view(atColumn: 0, row: row, makeIfNecessary: false) as? ChatCell {
      cell.hover(true)
      closing = NotificationCenter.default.addObserver(forName: NSMenu.didEndTrackingNotification, object: menu, queue: .main) { [weak self, weak cell] _ in
        MainActor.assumeIsolated {
          guard let self else { return }
          if let cell, let window = self.window { cell.hover(cell.bounds.contains(cell.convert(window.mouseLocationOutsideOfEventStream, from: nil))) }
          if let closing = self.closing { NotificationCenter.default.removeObserver(closing) }
          self.closing = nil
        }
      }
    }
    return menu
  }
  private var pointerFocus = false

  var rowID: ((Int) -> String?)?
  var renameRow: ((String) -> Void)?
  private var clicked: String?

  /// The field for a new name lies over its row and takes its clicks first.
  override func hitTest(_ point: NSPoint) -> NSView? {
    let inside = superview.map { convert(point, from: $0) } ?? point
    if let field = subviews.first(where: { $0 is WorkspaceNameField && $0.frame.contains(inside) }) { return field.hitTest(inside) ?? field }
    return super.hitTest(point)
  }

  override func mouseDown(with event: NSEvent) {
    pointerFocus = true
    focusChanged?(false)
    let id = rowID?(row(at: convert(event.locationInWindow, from: nil)))
    // The first click can move the row, so a second click counts only on the same chat.
    if event.clickCount == 2, let id, id == clicked, event.modifierFlags.isDisjoint(with: [.command, .shift]) {
      renameRow?(id)
      return
    }
    clicked = id
    super.mouseDown(with: event)
  }

  /// Space looks at the selected worker, Return opens it. False leaves the key to the table.
  var rowKey: ((Int, Bool) -> Bool)?

  override func keyDown(with event: NSEvent) {
    pointerFocus = false
    focusChanged?(true)
    if [49, 36, 76].contains(event.keyCode), selectedRow >= 0, rowKey?(selectedRow, event.keyCode == 49) == true { return }
    super.keyDown(with: event)
  }

  override func becomeFirstResponder() -> Bool {
    let accepted = super.becomeFirstResponder()
    if accepted {
      let mouseDown = NSApp.currentEvent?.type == .leftMouseDown
      focusChanged?(!pointerFocus && !mouseDown)
    }
    return accepted
  }

  override func resignFirstResponder() -> Bool {
    let resigned = super.resignFirstResponder()
    if resigned {
      pointerFocus = false
      focusChanged?(false)
    }
    return resigned
  }
}

final class SourceList: OverlayScroll, NSTableViewDataSource, NSTableViewDelegate {
  var openLinkedItem: ((URL, String) -> Void)?
  let table = SidebarTable()
  struct Entry {
    let name: String
    var chat: Chat?
    var computer: SidebarComputerRow?
    var computerID: String?
    var canReconnect = false
    var sectionKey: String?
    var project: Project?
    var group: NamedChatGroup?
    var fold: String?
    var disclosure: Bool?
    var summary: String?
    var depth: Int?
    var underProject = false
    var count: Int?
    var hiddenProjectChats: Int?
    var shelf = false
    var shelfSpacer = false
    var helpersOf: String?
    var agentSection = false
    var terminalTab: String?
    /// A project without a chat. Its row starts one.
    var bareProject = false
    var gapAbove: CGFloat = 0
    var terminalShown = false
    var scopedEmpty = false
    var quickAction: (() -> Void)?
    var recentSearch = false
    var quickActionSymbol: String?
    var quickActionEnabled = true
    var dropComputer: String? {
      guard let id = chat?.id ?? project?.id ?? group?.id else { return computerID }
      return ComputerID.computer(id) ?? ""
    }
    var isEmptyNotice: Bool {
      scopedEmpty || chat == nil && project == nil && ["No projects yet", "No projects in the list", "No chats yet", "No matching chats"].contains(name)
    }
    var countLabel: String? {
      guard let count = hiddenProjectChats ?? count, count > 0 || shelf else { return nil }
      return String(count)
    }
    // The name is the stored key of a section. People read the title.
    var title: String {
      if agentSection, name == "Done" { return "New results" }
      return shelf && name == "Settled" ? "Done" : name
    }
    @MainActor var accessibilityName: String {
      guard let count = hiddenProjectChats ?? count, count > 0 else { return title }
      if name == "Projects" && agentSection {
        return NativeStrings.text(title) + ", " + NativeStrings.counted(count, one: "1 project", many: "{count} projects")
      }
      return "\(title), \(count) \(count == 1 ? "chat" : "chats")"
    }
  }
  enum Filter: String, CaseIterable {
    case all = "All chats"
    case working = "Working"
    case attention = "Needs you"
    case snoozed = "Snoozed"
    case settled = "Done"

    func includes(_ chat: Chat) -> Bool {
      let snoozed = chat.isAsleep
      switch self {
      case .all: return true
      case .working: return !snoozed && chat.status == .working
      case .attention: return !snoozed && chat.needsYou
      case .snoozed: return snoozed
      case .settled: return !snoozed && chat.settledOverride == "settled" && chat.need?.asks != true
      }
    }
  }
  enum Scope: Equatable {
    case all, noProject, project(String), projects(Set<String>, includesNoProject: Bool)
  }
  var scopeChanged: ((Scope) -> Void)?
  var scope = Scope.all {
    didSet {
      guard oldValue != scope else { return }
      table.deselectAll(nil)
      visibleSettledLimit = 6
      scopeChanged?(scope)
      update(shell, active)
      contentView.scroll(to: .zero)
      reflectScrolledClipView(contentView)
    }
  }
  func scopeContains(_ project: String?) -> Bool {
    switch scope {
    case .all: false
    case .noProject: project == nil
    case .project(let id): project == id
    case .projects(let ids, let scratch): project.map(ids.contains) ?? scratch
    }
  }

  func toggleScopeProject(_ project: String?) {
    var ids = Set<String>()
    var scratch = false
    switch scope {
    case .all: break
    case .noProject: scratch = true
    case .project(let id): ids.insert(id)
    case .projects(let selected, let includesNoProject):
      ids = selected
      scratch = includesNoProject
    }
    if let project {
      if !ids.insert(project).inserted { ids.remove(project) }
    } else { scratch.toggle() }
    scope = ids.isEmpty && !scratch ? .all : .projects(ids, includesNoProject: scratch)
  }

  var filter = Filter.all { didSet { if oldValue != filter { update(shell, active) } } }
  var scratchRoot: String?
  var clearScope: (() -> Void)?
  var chooseRecentSearch: ((String) -> Void)?
  var clearRecentSearches: (() -> Void)?
  private var recentSearches: [String] = []
  private var recentSearchHighlight: Int?
  var showsRecentSearches: Bool { query.isEmpty && !recentSearches.isEmpty }
  var showsScopedEmpty: Bool { entries.contains(where: \.scopedEmpty) }
  var scopeNames: [String] {
    (scopeContains(nil) ? ["No project"] : []) + shell.projects.filter { scopeContains($0.id) }.map(\.name)
  }

  func setRecentSearches(_ queries: [String]) {
    guard recentSearches != queries else { return }
    recentSearches = queries
    recentSearchHighlight = nil
    update(shell, active)
  }

  func moveRecentSearchHighlight(_ offset: Int) -> Bool {
    guard showsRecentSearches else { return false }
    let count = recentSearches.count + 1
    let index = ((recentSearchHighlight ?? (offset > 0 ? -1 : 0)) + offset + count) % count
    recentSearchHighlight = index
    table.selectRowIndexes(IndexSet(integer: index + 1), byExtendingSelection: false)
    table.scrollRowToVisible(index + 1)
    return true
  }

  func activateRecentSearch() -> Bool {
    guard showsRecentSearches, let index = recentSearchHighlight else { return false }
    if recentSearches.indices.contains(index) { chooseRecentSearch?(recentSearches[index]) }
    else { clearRecentSearches?() }
    return true
  }

  private var query = ""
  private var knownProjects = Set<String>()

  private var messageSearchMatches = Set<String>()
  private var searchSnippets = [String: String]()

  private var searchHighlightID: String?
  var highlightedSearchChat: Chat? {
    guard !query.isEmpty, let searchHighlightID else { return nil }
    return entries.first { $0.chat?.id == searchHighlightID }?.chat
  }

  func moveSearchHighlight(_ direction: Int) -> Bool {
    guard !query.isEmpty else { return false }
    let rows = entries.indices.filter { entries[$0].chat != nil }
    guard !rows.isEmpty else { return false }
    let index = rows.firstIndex { entries[$0].chat?.id == searchHighlightID }
    let next = ((index ?? (direction > 0 ? -1 : 0)) + direction + rows.count) % rows.count
    let row = rows[next]
    searchHighlightID = entries[row].chat?.id
    restyleVisibleRows()
    table.scrollRowToVisible(row)
    return true
  }

  func setSearch(_ value: String, messageMatches: Set<String> = [], snippets: [String: String] = [:]) {
    let next = value.trimmingCharacters(in: .whitespacesAndNewlines)
    if next != query { searchHighlightID = nil; recentSearchHighlight = nil }
    query = next
    messageSearchMatches = messageMatches
    searchSnippets = snippets
    update(shell, active)
  }
  var entries = [Entry]()
  var projectOrder = [String]()
  var projectMenuItems: ((Project) -> NSMenu)?
  var projectMoved: ((String, String) -> Void)?
  var chatDropped: ((Chat, SidebarDrop) -> Void)?
  var groupMoved: (([Chat], NamedChatGroup) -> Void)?
  var sidebarAction: ((String, [Chat], NamedChatGroup?) -> Void)?
  static let dragType = NSPasteboard.PasteboardType("com.foxapp.sidebar")
  private var order = SidebarOrder(), settledOrder = SidebarOrder()
  var fullSorts: Int { order.fullSorts + settledOrder.fullSorts }
  var now: () -> Date = { .now }
  var calendar = Calendar.autoupdatingCurrent
  var showFinished: (() -> Void)?
  var bringBack: ((String) -> Void)?
  private var showsRemoved = false
  /// Folding is remembered for each way to organize the list.
  func foldKey(_ name: String) -> String {
    let organize = s.sidebarView.organize
    return organize == .status ? name : organize.rawValue + ":" + name
  }
  private func toggleFold(_ key: String) {
    expandedShelves.formSymmetricDifference([key])
    shelfChanged?(expandedShelves)
  }
  private static func closedKey(_ project: String) -> String { "closed:" + project }
  func revealActive() {
    guard let active, let row = entries.firstIndex(where: { $0.chat?.id == active }) else { return }
    table.scrollRowToVisible(row)
  }
  var expandedShelves = Set<String>()
  var shelfChanged: ((Set<String>) -> Void)?
  var dockShelves = false
  var loadOlderSettled: (() -> Void)?
  var olderSettledLoading = false
  var olderSettledFailed = false
  var olderSettledExhausted = false
  private var previousOlderShelf: OlderSettledShelf?
  private var visibleSettledLimit = 6
  private var computerSettledLimits: [String: Int] = [:]
  var computerOlderShelf: ((String) -> OlderSettledShelf?)?
  var loadComputerSettled: ((String) -> Void)?
  var workspaceTerminalTabs: (() -> [ListedTerminal])?
  var activeTerminalTab: (() -> String?)?
  var chooseTerminalTab: ((String) -> Void)?
  var nextAttention: (() -> Void)?
  var isReachable: ((String) -> Bool)?
  var scrolled: (() -> Void)?
  var showsAttention: Bool {
    let visible = contentView.bounds
    guard entries.contains(where: { $0.name == "Needs you" && $0.agentSection && $0.disclosure == true }) else { return false }
    return entries.indices.contains {
      (entries[$0].chat?.needsYou == true || entries[$0].name == "Needs you" && entries[$0].agentSection)
        && table.rect(ofRow: $0).midY > visible.minY && table.rect(ofRow: $0).midY < visible.maxY
    }
  }
  override func reflectScrolledClipView(_ clipView: NSClipView) {
    super.reflectScrolledClipView(clipView)
    scrolled?()
  }
  /// Everything that counts, lists or jumps to the chats that need the person reads this.
  var attentionChats: [Chat] {
    shell.chats.filter {
      $0.needsYou && $0.archivedAt == nil && isMuted?($0.id) != true && !Filter.snoozed.includes($0) && !Filter.settled.includes($0) && isReachable?($0.id) != false
    }.longestWaitFirst
  }
  var isMuted: ((String) -> Bool)?
  var usesFolderList: Bool { s.sidebarGroupChatsByProject }
  /// True for a chat of the computer that this app runs on.
  var isHere: ((String) -> Bool)?
  private var openHelpers = Set<String>()
  private var dockedShelfRow: Int?
  private var dockedShelfPadding: CGFloat = 0

  override func layout() {
    super.layout()
    layoutShelves()
  }

  func layoutShelves(reloading: Bool = false) {
    let shelfRow = entries.firstIndex(where: \.shelfSpacer)
    let padding = shelfRow.map { start -> CGFloat in
      let before = entries.prefix(start).reduce(CGFloat.zero) { $0 + rowHeight($1) }
      var remaining = floor(contentView.bounds.height - before)
      guard entries.indices.contains(start + 1), remaining >= rowHeight(entries[start + 1]) else { return 1 }
      for entry in entries.dropFirst(start + 1) {
        let height = rowHeight(entry)
        if height > remaining { break }
        remaining -= height
      }
      return max(1, remaining)
    } ?? 0
    guard shelfRow != dockedShelfRow || padding != dockedShelfPadding else { return }
    let changedRows = [dockedShelfRow, shelfRow].compactMap { $0 }.filter { entries.indices.contains($0) }
    dockedShelfRow = shelfRow
    dockedShelfPadding = padding
    guard !reloading else { return }
    NSAnimationContext.runAnimationGroup { context in
      context.duration = 0
      table.noteHeightOfRows(withIndexesChanged: IndexSet(changedRows))
    }
  }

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
  var saveName: ((Chat, String) -> Void)?
  var archivedHits = [SavedChat]()
  var openArchived: ((SavedChat) -> Void)?
  var hasLink: ((Chat) -> Bool)?

  /// Up to five archived chats whose title or messages match.
  static func archivedHits(_ archive: [SavedChat], for query: String, matches: [String], known: Set<String>) -> [SavedChat] {
    let words = query.split(whereSeparator: \.isWhitespace), found = Set(matches)
    return Array(archive.filter { chat in
      !known.contains(chat.id) && (found.contains(chat.id) || words.allSatisfy { chat.title.localizedStandardContains($0) })
    }.prefix(5))
  }
  var glance: ((Chat) -> Void)?
  var renaming: (id: String, field: WorkspaceNameField)?
  var pendingNames = [String: (old: String, new: String)]()

  func nameFrame(_ cell: NSTableCellView) -> NSRect? {
    guard let name = (cell as? ChatCell)?.name else { return nil }
    return table.convert(name.bounds, from: name)
  }
  var settle: ((Chat) -> Void)?
  var snooze: ((Chat) -> Void)?
  var snoozePresets = SidebarSnoozePreset.defaults
  var snoozeSelection: (([Chat], Date) -> Void)?

  static func wholeWidth(_ label: NSTextField) -> CGFloat {
    ceil(max(label.intrinsicContentSize.width, label.attributedStringValue.size().width + 4)) + 5
  }

  /// Projects without a chat, the newest first. A project leaves with its first chat.
  func appendBareProjects(_ projects: [Project], used: Set<String>? = nil, computerID: String? = nil) {
    let used = used ?? usedProjects
    let made = { (project: Project) in project.createdAt ?? project.updatedAt ?? .distantPast }
    let bare = projects.filter {
      $0.archivedAt == nil && !used.contains($0.id) && (query.isEmpty || $0.name.localizedStandardContains(query))
    }.sorted { made($0) > made($1) }
    guard !bare.isEmpty else { return }
    let name = "Projects"
    let key = computerID.map { "computer:" + $0 + ":" + name } ?? name
    let open = !query.isEmpty || filter != .all || !expandedShelves.contains(foldKey(key))
    entries.append(Entry(name: name, sectionKey: key, disclosure: open, count: bare.count, agentSection: true))
    guard open else { return }
    let all = !query.isEmpty || expanded.contains(key)
    entries += bare.prefix(all ? bare.count : 5).map { Entry(name: $0.name, project: $0, bareProject: true) }
    if bare.count > 5, query.isEmpty { entries.append(Entry(name: all ? "Show less" : "Show all", fold: key)) }
  }

  private var usedProjects: Set<String> {
    Set(shell.chats.lazy.filter { $0.archivedAt == nil }.map(\.projectID))
      .union(shell.olderSettled?.counts.filter { $0.count > 0 }.map(\.projectId) ?? [])
  }

  static let countMark = NSUserInterfaceItemIdentifier("count")

  /// The number is smaller than its title, so both stand on the title's baseline.
  static func alignCount(in button: SidebarAction) {
    guard let count = button.subviews.first(where: { $0.identifier == countMark }) else { return }
    let line = { (view: NSView) in
      button.isFlipped ? view.frame.minY + view.firstBaselineOffsetFromTop : view.frame.maxY - view.firstBaselineOffsetFromTop
    }
    count.frame.origin.y += line(button.label) - line(count)
  }

  func snoozeChoices() -> [SidebarSnoozePreset.Choice] {
    SidebarSnoozePreset.choices(snoozePresets, now: .now) + [.init(label: "Until it needs me", date: SidebarSnoozePreset.withoutEnd)]
  }
  var archive: ((Chat) -> Void)?
  var markUnread: ((Chat) -> Void)?
  var popOut: ((Chat) -> Void)?
  var isPoppedOut: ((Chat) -> Bool)?
  var returnToMainWindow: ((Chat) -> Void)?
  var mayWrite: (String?) -> Bool = { _ in true }
  var chatWriteReason: (String) -> String? = { _ in nil }
  var guestWriteReason: (String) -> String? = { _ in nil }
  var showsGuestShare: (Chat) -> Bool = { _ in true }
  var isScratch: ((Project) -> Bool)?
  var computerMark: ((String) -> SidebarComputerMark?)?
  var computerRows: (() -> [SidebarComputerRow])?
  var computerMenuItems: ((String) -> NSMenu)?
  var reconnectComputer: ((String) -> Void)?
  var addComputer: (() -> Void)?

  func toggleComputer(_ id: String) {
    toggleFold(Self.closedKey("computer:" + id))
    update(shell, active)
  }
  private func scratch(_ project: Project) -> Bool { isScratch?(project) ?? (project.path == scratchRoot) }
  var hasRegenerateTitle = false
  var isRegeneratingTitle: ((Chat) -> Bool)?
  var canSaveSkills = false
  var canMoveChats = false
  var canGroupChats = true
  var canHandOffChats = false
  struct Abilities { var group = false, move = false, handOff = false }
  /// What the computer of a chat offers, or nil for the computer of this list.
  var abilities: ((Chat) -> Abilities?)?
  var isInProgram: ((Chat) -> Bool)?
  var hasCopyLink = false
  var confirmDelete = true
  var guestShare: ((Chat) -> Void)?
  var copyChatLocation: ((Chat, Bool) -> Void)?

  static var board = NSPasteboard.general
  static func copy(_ text: String) {
    board.clearContents()
    board.setString(text, forType: .string)
  }

  var create: ((Project) -> Void)?
  var choose: ((Chat) -> Void)?
  var running = [String: String]()
  /// What the working chats do that are not open here.
  var liveLines = [String: String]()
  var pins = Set<String>()
  var sharedPin: ((Chat, Bool) async throws -> Void)?
  var didUnpin: ((Chat, Bool) -> Void)?
  var sharedPinError: ((String) -> Void)?
  private var pendingPins = [String: Bool]()

  func isPinned(_ chat: Chat) -> Bool {
    pendingPins[chat.id] ?? (chat.pinnedAt != nil || pins.contains(chat.id))
  }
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
  static func wakeTime(_ date: Date, now: Date = .now) -> String {
    if date >= Date(timeIntervalSince1970: 253_402_300_799) { return "∞" }
    if date <= now { return "now" }
    let minutes = max(1, Int(floor(date.timeIntervalSince1970 / 60) - floor(now.timeIntervalSince1970 / 60)))
    if minutes < 60 { return "\(minutes)m" }
    if minutes < 1440 { return "\((minutes + 59) / 60)h" }
    return "\((minutes + 1439) / 1440)d"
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
        MainActor.assumeIsolated {
          guard let self else { return }
          self.update(self.shell, self.active)
        }
      }
    }
  }
  private func scheduleWake() {
    wakeTimer?.invalidate()
    let now = Date()
    let midnight = s.sidebarView.organize == .date ? SidebarDays.midnight(after: now, calendar: calendar) : nil
    guard window != nil,
      let next = (shell.chats.compactMap(\.snoozedUntil) + [midnight].compactMap { $0 }).filter({ $0 > now }).min() else { return }
    wakeTimer = Timer.scheduledTimer(withTimeInterval: next.timeIntervalSince(now), repeats: false) { [weak self] _ in
      MainActor.assumeIsolated { if let self { self.update(self.shell, self.active) } }
    }
  }

  func togglePin(_ chat: Chat, confirmed: Bool = false) {
    guard mayWrite(chat.id), pendingPins[chat.id] == nil else { return }
    let pin = !isPinned(chat)
    if !pin, !confirmed, s.confirmThreadUnpin {
      if sharedPin == nil, confirmSettingsUnpin(chat) { return }
      if sharedPin != nil, let window {
        GeneralDialog.ask(s, title: NativeStrings.format("Unpin “%@”?", chat.title), symbol: "pin.slash",
          buttons: [("Cancel", .cancel), ("Unpin", .primary)]) { [weak self] pressed in
          if pressed == 1 { self?.togglePin(chat, confirmed: true) }
        }.present(on: window)
        return
      }
    }
    guard let sharedPin else {
      pins.formSymmetricDifference([chat.id])
      if !pin { didUnpin?(chat, true) }
      update(shell, active)
      pinned?()
      return
    }
    pendingPins[chat.id] = pin
    update(shell, active)
    Task { [weak self] in
      guard let self else { return }
      do {
        try await sharedPin(chat, pin)
        if !pin { didUnpin?(chat, false) }
        pins.remove(chat.id)
        pinned?()
        if shell.chats.first(where: { $0.id == chat.id }).map({ ($0.pinnedAt != nil) == pin }) != false {
          pendingPins.removeValue(forKey: chat.id)
          update(shell, active)
        }
      } catch {
        pendingPins.removeValue(forKey: chat.id)
        update(shell, active)
        sharedPinError?(error.localizedDescription)
      }
    }
  }
  var opened = Set<String>()
  var shell = ShellState()
  private var projectRows = [String: Project]()
  var providers = [String: Provider]()
  var terminalCounts: [String: Int] = [:]
  var isAppearanceSample = false
  var environmentName: String?
  var environmentNamesByChat: [String: String] = [:]
  var branchNames: [String: String] = [:]
  private(set) var active: String?
  var visibleChats = Set<String>()
  private var selecting = false
  private var tableFocused = false
  var s: Style
  init(_ s: Style) {
    self.s = s
    super.init(frame: .zero)
    drawsBackground = false
    hasVerticalScroller = true
    table.style = .plain
    table.focusRingType = .none
    table.focusChanged = { [weak self] focused in
      self?.tableFocused = focused
      self?.restyleVisibleRows()
    }
    table.selectionHighlightStyle = .none
    table.allowsMultipleSelection = true
    table.registerForDraggedTypes([Self.dragType])
    table.setDraggingSourceOperationMask([.move, .copy], forLocal: true)
    table.headerView = nil
    table.backgroundColor = .clear
    table.intercellSpacing = .zero
    let column = NSTableColumn(identifier: .init("Chats"))
    column.resizingMask = .autoresizingMask
    table.addTableColumn(column)
    table.columnAutoresizingStyle = .lastColumnOnlyAutoresizingStyle
    table.menu = NSMenu()
    table.menu?.autoenablesItems = false
    table.menu?.delegate = self
    table.rowMenu = { [weak self] in self?.contextMenu($0) ?? NSMenu() }
    table.rowID = { [weak self] row in
      guard let self, entries.indices.contains(row) else { return nil }
      return entries[row].chat?.id
    }
    table.rowKey = { [weak self] row, space in
      guard let self, entries.indices.contains(row) else { return false }
      if !space, entries[row].bareProject, let project = entries[row].project {
        create?(project)
        return true
      }
      guard let chat = entries[row].chat, chat.parentID != nil else { return false }
      if space { glance?(chat) } else { choose?(chat) }
      return true
    }
    table.renameRow = { [weak self] id in
      guard let self, mayWrite(id) else { return }
      beginRename(id)
    }
    table.delegate = self
    table.dataSource = self
    table.setAccessibilityLabel("Chats and projects")
    documentView = table
  }
  required init?(coder: NSCoder) { fatalError() }
  var inboxReturns: [String: Date] = [:]

  func update(_ shell: ShellState, _ active: String?) {
    if s.sidebarWorkingShelfEnabled && !s.sidebarGroupChatsByProject && !s.sidebarAgentsByState {
      let previous = Set(self.shell.chats.filter(\.belongsToWorkingShelf).map(\.id))
      let current = Set(shell.chats.map(\.id))
      inboxReturns = inboxReturns.filter { current.contains($0.key) }
      for chat in shell.chats where previous.contains(chat.id) && !chat.belongsToWorkingShelf {
        inboxReturns[chat.id] = .now
      }
    } else { inboxReturns.removeAll() }
    let shell = withPendingNames(shell)
    let retainedSelection = table.selectedRowIndexes.count > 1 ? Set(selectedChats.map(\.id)) : []
    self.shell = shell
    for chat in shell.chats where pendingPins[chat.id] == (chat.pinnedAt != nil) {
      pendingPins.removeValue(forKey: chat.id)
    }
    self.active = active
    scheduleWake()
    let flight = ListFlight(self)
    entries = []
    if previousOlderShelf != shell.olderSettled {
      previousOlderShelf = shell.olderSettled
      visibleSettledLimit = 6
      olderSettledFailed = false
      olderSettledExhausted = false
    }
    let realProjects = shell.projects.filter { !scratch($0) }
    projectRows = Dictionary(realProjects.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
    let ids = Set(realProjects.map(\.id))
    let positions = Dictionary(projectOrder.enumerated().map { ($0.element, $0.offset) },
      uniquingKeysWith: { first, _ in first })
    let projects = realProjects.filter { matchesScope($0.id, known: ids) }
      .sorted { (positions[$0.id] ?? Int.max) < (positions[$1.id] ?? Int.max) }
    opened.formUnion(ids.subtracting(knownProjects).filter { !expandedShelves.contains(Self.closedKey($0)) })
    knownProjects = ids
    let projectsByID = Dictionary(projects.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
    let view = s.sidebarView, sort = view.sort(for: shell.chats)
    let projectUse = (view.organize == .project || !view.hidesEmptyProjects) ? usedProjects : []
    let computers = computerRows?() ?? []
    let groupsComputers = !computers.isEmpty && view.groupsComputers(known: computers.count)
    let computerPositions = Dictionary((view.computerOrder ?? []).enumerated().map { ($0.element, $0.offset) },
      uniquingKeysWith: { first, _ in first })
    let sortedComputers = computers.enumerated().sorted {
      (computerPositions[$0.element.id] ?? Int.max, $0.offset)
        < (computerPositions[$1.element.id] ?? Int.max, $1.offset)
    }.map(\.element)
    var currentComputer: SidebarComputerRow?
    let everything = query.isEmpty && filter == .all
    let removed = Set(realProjects.lazy.filter { $0.archivedAt != nil }.map(\.id))
    let sorted = order.sorted(shell.chats, sort.rawValue, key: { .of($0, sort) }).filter { chat in
      guard filter.includes(chat), matchesScope(chat.projectID, known: ids) else { return false }
      if everything, removed.contains(chat.projectID), !chat.needsYou, chat.status != .working, chat.id != active,
        !visibleChats.contains(chat.id) { return false }
      return query.isEmpty || messageSearchMatches.contains(chat.id) || chat.title.localizedStandardContains(query)
        || projectsByID[chat.projectID]?.name.localizedStandardContains(query) == true
    }

    let tree = shell.agentTree
    let teamIDs = Set(tree.map { $0.0.id })
    let matching = Set(sorted.map(\.id))
    let treeParents = Dictionary(uniqueKeysWithValues: tree.compactMap { chat, depth -> (String, String)? in
      guard depth > 0, matching.contains(chat.id), let parent = chat.parentID,
        matching.contains(parent) else { return nil }
      return (chat.id, parent)
    })
    var shelves = Dictionary(uniqueKeysWithValues: sorted.compactMap { chat -> (String, Filter)? in
      if Filter.snoozed.includes(chat) { return (chat.id, .snoozed) }
      if Filter.settled.includes(chat) { return (chat.id, .settled) }
      return nil
    })
    var children: [String: [Chat]] = [:]
    var nested = Set<String>()
    for (chat, _) in tree {
      guard let parent = treeParents[chat.id] else { continue }
      if shelves[chat.id] == nil { shelves[chat.id] = shelves[parent] }
      guard shelves[chat.id] == shelves[parent] else { continue }
      children[parent, default: []].append(chat)
      nested.insert(chat.id)
    }
    // A side chat belongs to its chat and is reached there. One that works, has news or is open also stands here.
    let roots = sorted.filter { !nested.contains($0.id)
      && ($0.sideChatParentID == nil || $0.needsYou || $0.unread || $0.status == .working || $0.id == active || visibleChats.contains($0.id) || !query.isEmpty) }
    let snoozed = roots.filter { shelves[$0.id] == .snoozed }
    let settled = settledOrder.sorted(roots.filter { shelves[$0.id] == .settled }, "settled") { .newest($0.settledAt ?? $0.updatedAt) }
    func unloadedCount(_ shelf: OlderSettledShelf?, chats: [Chat]) -> Int {
      guard !olderSettledExhausted, let shelf else { return 0 }
      let cut = OlderSettledCursor(settledAt: shelf.before).date
      let known = chats.count { $0.settledOverride == "settled" && ($0.settledAt ?? .distantFuture) < cut }
      let remote = shelf.counts.filter {
        matchesScope($0.projectId, known: ids) && !(everything && removed.contains($0.projectId))
      }.reduce(0) { $0 + $1.count }
      return max(0, remote - known)
    }
    let unloaded = unloadedCount(shell.olderSettled, chats: sorted)
    var currentUnloaded = unloaded
    let ordinary = roots.filter { shelves[$0.id] == nil }
    func needs(_ chat: Chat) -> Bool { chat.needsYou || (children[chat.id] ?? []).contains(where: needs) }
    var keptOpen = visibleChats
    if let active { keptOpen.insert(active) }
    for (chat, _) in tree.reversed() where keptOpen.contains(chat.id) {
      if let parent = treeParents[chat.id] { keptOpen.insert(parent) }
    }

    func appendChat(_ chat: Chat, underProject: Bool = false, depth: Int = 0) {
      var summary = searchSnippets[chat.id] ?? chat.sidebarRequestDetail
        ?? chat.pendingSummary ?? (chat.failed == true ? "Failed" : nil)
        ?? (chat.status == .working ? running[chat.id] ?? liveLines[chat.id] : nil)
      if let path = projectsByID[chat.projectID]?.path {
        summary = summary?.replacingOccurrences(of: path + "/", with: "")
      }
      if summary == chat.title || summary == "" { summary = nil }
      let helpers = children[chat.id] ?? []
      if summary == nil { summary = Self.helperSummary(helpers) }
      if currentComputer == nil, chat.needsYou, isReachable?(chat.id) == false {
        summary = NativeStrings.text("%@ is offline").replacing("%@", with: computerMark?(chat.id)?.name ?? NativeStrings.text("Computer"))
      }
      if view.oneLine, query.isEmpty { summary = nil }
      entries.append(Entry(name: chat.title, chat: chat, summary: summary, depth: depth + (currentComputer == nil ? 0 : 1),
        underProject: underProject))
      if view.hidesHelpers, everything {
        for worker in helpers where keptOpen.contains(worker.id) || needs(worker) {
          appendChat(worker, underProject: underProject, depth: depth + 1)
        }
        return
      }
      let done = everything ? helpers.filter { isFinished($0, children) && !keptOpen.contains($0.id) } : []
      let folded = Set(done.map(\.id))
      for worker in helpers where !folded.contains(worker.id) {
        appendChat(worker, underProject: underProject, depth: depth + 1)
      }
      guard !done.isEmpty else { return }
      entries.append(Entry(name: NativeStrings.counted(done.count, one: "1 helper done", many: "{count} helpers done"),
        depth: depth + 1, helpersOf: chat.id))
      if openHelpers.contains(chat.id) {
        done.forEach { appendChat($0, underProject: underProject, depth: depth + 1) }
      }
    }

    func waitOrder(_ rows: [Chat]) -> [Chat] {
      rows.filter { isReachable?($0.id) != false }.longestWaitFirst + rows.filter { isReachable?($0.id) == false }.longestWaitFirst
    }

    func section(_ name: String, _ rows: [Chat], project: Project? = nil, folder: Bool = false,
      shelf: Bool = false, agentSection: Bool = false)
    {
      if rows.isEmpty && !folder && !(shelf && name == "Settled" && currentUnloaded > 0) { return }
      let sectionKey = currentComputer.flatMap { $0.id.isEmpty ? nil : "computer:" + $0.id + ":" + name } ?? name
      let key = project.map { "project:" + $0.id } ?? sectionKey
      let unloaded = currentUnloaded
      let disclosure = project == nil && (folder || shelf || agentSection)
      let filtering = filter != .all || !query.isEmpty
      let open = filtering || (project.map { opened.contains($0.id) }
        ?? (shelf ? expandedShelves.contains(foldKey(sectionKey)) : agentSection ? !expandedShelves.contains(foldKey(sectionKey))
          : !expandedShelves.contains(Self.closedKey(sectionKey))))
      let hiddenProjectChats = project.map { _ in open ? 0 : rows.count(where: { !keptOpen.contains($0.id) }) }
      entries.append(Entry(name: name, sectionKey: sectionKey, project: project, disclosure: disclosure ? open : nil,
        count: rows.count(where: { name != "Needs you" || isReachable?($0.id) != false }) + (name == "Settled" && query.isEmpty ? unloaded : 0), hiddenProjectChats: hiddenProjectChats, shelf: shelf, agentSection: agentSection))
      if folder {
        let first = !entries.dropLast().contains { $0.gapAbove > 0 }
        entries[entries.count - 1].gapAbove = first ? s.compactList ? 8 : 12 : s.compactList ? 4 : 6
      }
      if (disclosure || project != nil) && !open {
        if folder {
          for chat in rows where keptOpen.contains(chat.id) { appendChat(chat, underProject: true) }
        }
        return
      }
      if name == "Settled" && query.isEmpty {
        let computerID = currentComputer?.id
        let limit = computerID.map { computerSettledLimits[$0, default: 6] } ?? visibleSettledLimit
        rows.prefix(limit).forEach { appendChat($0) }
        let hidden = max(0, rows.count - limit)
        let more = hidden + unloaded
        if more > 0 {
          let label = olderSettledLoading ? "Loading" : olderSettledFailed ? "Could not load older chats. Retry"
            : said("Show %1$@ more", String(min(6, more)))
          entries.append(Entry(name: label, quickAction: { [weak self] in
            guard let self, !olderSettledLoading else { return }
            let showing = min(6, hidden)
            if showing > 0 { showLoadedSettled(showing, computerID: computerID) }
            if showing < min(6, more) {
              if let computerID { loadComputerSettled?(computerID) }
              else { loadOlderSettled?() }
            }
          }, quickActionSymbol: "chevron.down", quickActionEnabled: !olderSettledLoading))
        } else if limit > 6 {
          entries.append(Entry(name: "Show less", quickAction: { [weak self] in
            guard let self else { return }
            if let computerID { computerSettledLimits[computerID] = nil }
            else { visibleSettledLimit = 6 }
            update(shell, active)
          }))
        }
        return
      }
      var shown = rows
      let limited = rows.count > 6 && query.isEmpty && (view.organize == .status || view.organize == .project)
      if limited && !expanded.contains(key) {
        shown = Array(rows.prefix(6))
        let visible = rows.dropFirst(6).filter { keptOpen.contains($0.id) }
        for chat in visible.reversed() {
          if let index = shown.lastIndex(where: { !keptOpen.contains($0.id) }) {
            shown[index] = chat
          }
        }
      }
      for chat in shown { appendChat(chat, underProject: folder) }
      if limited {
        entries.append(Entry(
          name: shown.count == rows.count ? "Show less" : said("Show %1$@ more", String(rows.count - shown.count)),
          fold: key))
      }
    }

    if query.isEmpty && filter == .all {
      for tab in workspaceTerminalTabs?() ?? [] {
        entries.append(Entry(name: tab.title, terminalTab: tab.id, terminalShown: tab.shown))
      }
    }
    var finished = !settled.isEmpty || unloaded > 0
    func appendSections(_ ordinary: [Chat], _ projects: [Project], _ snoozed: [Chat], _ settled: [Chat]) {
      let finished = !settled.isEmpty || currentUnloaded > 0
      let waiting = ordinary.filter { (view.organize == .project || !isPinned($0)) && needs($0) }
      let waitingIDs = Set(waiting.map(\.id))
      let resting = ordinary.filter { !waitingIDs.contains($0.id) }
      if view.organize == .project {
        section("Needs you", waitOrder(waiting), agentSection: dockShelves)
        let waitingProjects = Set(waiting.map(\.projectID))
        let byProject = Dictionary(grouping: resting) { ids.contains($0.projectID) ? $0.projectID : nil }
        func pinnedFirst(_ rows: [Chat]) -> [Chat] {
          SidebarDrop.pinnedOrder(rows.filter { isPinned($0) }) + rows.filter { !isPinned($0) }
        }
        if scope == .all || scopeContains(nil) {
          let scratch = byProject[nil] ?? []
          if !scratch.isEmpty {
            section("No project", pinnedFirst(scratch), folder: true)
          }
        }
        for project in projects {
          let chats = byProject[project.id] ?? []
          if !chats.isEmpty || filter == .all && project.archivedAt == nil && (!view.hidesEmptyProjects || projectUse.contains(project.id))
            && (query.isEmpty || project.name.localizedStandardContains(query)) {
            section(project.name, pinnedFirst(chats), project: project, folder: true)
            if chats.isEmpty, query.isEmpty, opened.contains(project.id), !waitingProjects.contains(project.id) {
              entries.append(Entry(name: "New chat", quickAction: { [weak self] in self?.create?(project) },
                quickActionSymbol: "square.and.pencil", quickActionEnabled: mayWrite(project.id)))
            }
          }
        }
      } else {
        let pinned = SidebarDrop.pinnedOrder(ordinary.filter { isPinned($0) })
        if dockShelves { pinned.forEach { appendChat($0) } }
        else { section("Pinned", pinned) }
        section("Needs you", waitOrder(waiting), agentSection: dockShelves)
        let unpinned = resting.filter { !isPinned($0) }
        let single = unpinned.filter { $0.namedGroup == nil }
        let sections = view.organize == .date ? SidebarDays.groups(single, now: now(), calendar: calendar) : settingsInboxSections(single)
        sections.forEach { section($0.title, $0.chats, agentSection: dockShelves) }
        let groups = Dictionary(grouping: unpinned.compactMap { chat in
          chat.namedGroup.map { ($0, chat) }
        }, by: { $0.0.id })
        for members in groups.values.sorted(by: {
          $0[0].0.name.localizedStandardCompare($1[0].0.name) == .orderedAscending
        }) {
          let group = members[0].0
          entries.append(Entry(name: group.name, group: group, count: members.count))
          for (_, chat) in members where !expandedShelves.contains(foldKey("group:" + group.id)) || keptOpen.contains(chat.id)
            || !query.isEmpty || filter != .all
          {
            appendChat(chat, depth: 1)
          }
        }
      }
      if view.organize != .project, filter == .all, !view.hidesEmptyProjects { appendBareProjects(projects, used: projectUse, computerID: currentComputer?.id) }
      section("Snoozed", snoozed, shelf: true)
      if finished, !view.hidesFinished || !everything {
        section("Settled", settled, shelf: true)
      }
    }
    if groupsComputers {
      let computerKey: (String) -> String = { ComputerID.computer($0) ?? "" }
      let ordinaryByComputer = Dictionary(grouping: ordinary) { computerKey($0.id) }
      let projectsByComputer = Dictionary(grouping: projects) { computerKey($0.id) }
      let snoozedByComputer = Dictionary(grouping: snoozed) { computerKey($0.id) }
      let settledByComputer = Dictionary(grouping: settled) { computerKey($0.id) }
      let sortedByComputer = Dictionary(grouping: sorted) { computerKey($0.id) }
      let filtering = !query.isEmpty || filter != .all || scope != .all
      let known = Set(computers.map(\.id))
      let unknown = Set(ordinaryByComputer.keys).union(projectsByComputer.keys)
        .union(snoozedByComputer.keys).union(settledByComputer.keys).subtracting(known)
      let missing = unknown.sorted().map { id in
        let sample = (ordinaryByComputer[id]?.first ?? snoozedByComputer[id]?.first ?? settledByComputer[id]?.first)?.id
        let name = sample.flatMap { computerMark?($0)?.name ?? environmentNamesByChat[$0] }
        return SidebarComputerRow(id: id, name: name ?? NativeStrings.text("Computer"),
          connected: sample.map { isReachable?($0) == true } ?? false)
      }
      for computer in sortedComputers + missing {
        let start = entries.count
        let folded = !filtering && expandedShelves.contains(Self.closedKey("computer:" + computer.id))
        currentComputer = computer
        currentUnloaded = unloadedCount(computerOlderShelf?(computer.id), chats: sortedByComputer[computer.id] ?? [])
        finished = finished || currentUnloaded > 0
        entries.append(Entry(name: computer.name, computer: computer, computerID: computer.id,
          canReconnect: known.contains(computer.id) && !computer.connected && reconnectComputer != nil,
          disclosure: !folded, summary: computer.lastSeenDetail, gapAbove: start == 0 ? 8 : 18))
        if !folded {
          appendSections(ordinaryByComputer[computer.id] ?? [], projectsByComputer[computer.id] ?? [],
            snoozedByComputer[computer.id] ?? [], settledByComputer[computer.id] ?? [])
        }
        if filtering, entries.count == start + 1 {
          entries.removeLast()
          continue
        }
        for index in start..<entries.count { entries[index].computerID = computer.id }
      }
      currentComputer = nil
    } else {
      appendSections(ordinary, projects, snoozed, settled)
    }
    if filter == .all && query.isEmpty && ordinary.isEmpty && snoozed.isEmpty && settled.isEmpty && unloaded == 0 && !realProjects.isEmpty
      && !entries.contains(where: { $0.terminalTab != nil || $0.project != nil || $0.computer != nil }) {
      entries.removeAll()
    }
    if query.isEmpty && filter == .all, !scopeNames.isEmpty, ordinary.isEmpty, snoozed.isEmpty, !groupsComputers || !finished {
      let scopeLabel = scopeNames.count == 1 ? scopeNames[0] : NativeStrings.text("these projects")
      let title = settled.isEmpty && unloaded == 0 ? said("No chats in %1$@ yet", scopeLabel) : said("No active chats in %1$@", scopeLabel)
      entries.removeAll { !$0.shelf && $0.computerID == nil && $0.chat == nil && $0.fold == nil && $0.quickAction == nil && !$0.bareProject }
      entries.insert(contentsOf: [
        Entry(name: title, scopedEmpty: true),
        Entry(name: "Show all projects", quickAction: { [weak self] in self?.clearScope?() }),
      ], at: 0)
    }
    if showsRecentSearches {
      entries = [Entry(name: "Recent searches")] + recentSearches.map { query in
        Entry(name: query, quickAction: { [weak self] in self?.chooseRecentSearch?(query) }, recentSearch: true)
      } + [Entry(name: "Clear search history", quickAction: { [weak self] in self?.clearRecentSearches?() }, recentSearch: true)]
    }
    if !query.isEmpty, !archivedHits.isEmpty {
      entries.append(Entry(name: "Archived"))
      entries += archivedHits.map { chat in
        Entry(name: chat.title, quickAction: { [weak self] in self?.openArchived?(chat) }, quickActionSymbol: "archivebox")
      }
    }
    let hasListContent = entries.contains { $0.computer == nil }
    if !hasListContent, finished, view.hidesFinished {
      entries.append(Entry(name: "Show finished chats", quickAction: { [weak self] in self?.showFinished?() }, quickActionSymbol: "checkmark"))
    }
    let hasContentAfterFinished = hasListContent || (finished && view.hidesFinished)
    if hasContentAfterFinished || removed.isEmpty { showsRemoved = false }
    if !hasContentAfterFinished, everything, removed.count == realProjects.count, !removed.isEmpty {
      if showsRemoved {
        entries.append(Entry(name: "Removed projects"))
        entries += projects.map { project in
          Entry(name: project.name, quickAction: { [weak self] in self?.bringBack?(project.id) },
            quickActionSymbol: "arrow.uturn.backward", quickActionEnabled: mayWrite(project.id))
        }
      } else {
        entries += [Entry(name: "No projects in the list"), Entry(name: "Show removed projects", quickAction: { [weak self] in
          guard let self else { return }
          showsRemoved = true
          update(shell, active)
        }, quickActionSymbol: "folder")]
      }
    }
    if entries.isEmpty {
      let empty = realProjects.isEmpty ? "No projects yet" : "No chats yet"
      entries.append(Entry(name: query.isEmpty && filter == .all ? empty : "No matching chats"))
    }
    if let addComputer, everything, computers.count >= 2 {
      entries.append(Entry(name: "Add a computer", quickAction: addComputer, quickActionSymbol: "plus"))
    }
    if !groupsComputers, dockShelves, let shelf = entries.firstIndex(where: \.shelf) {
      entries.insert(Entry(name: "", shelfSpacer: true), at: shelf)
    }
    selecting = true
    defer { selecting = false }
    defer { flight?.land(self); placeRename() }
    layoutShelves(reloading: true)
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
  private func matchesScope(_ id: String, known: Set<String>) -> Bool {
    switch scope {
    case .all: true
    case .noProject: !known.contains(id)
    case .project(let selected): id == selected
    case .projects(let ids, let scratch): ids.contains(id) || scratch && !known.contains(id)
    }
  }

  private func isFinished(_ chat: Chat, _ children: [String: [Chat]]) -> Bool {
    chat.status != .working && chat.status != .needsYou && !chat.unread && chat.failed != true && chat.activeRunID == nil
      && (children[chat.id] ?? []).allSatisfy { isFinished($0, children) }
  }

  static func helperSummary(_ helpers: [Chat]) -> String? {
    let working = helpers.count { $0.status == .working }, waiting = helpers.count(where: \.needsYou)
    let parts = [
      working == 0 ? nil : NativeStrings.text("{count} working").replacing("{count}", with: String(working)),
      waiting == 0 ? nil : NativeStrings.counted(waiting, one: "1 needs you", many: "{count} need you"),
    ].compactMap { $0 }
    return parts.isEmpty ? nil : parts.joined(separator: ", ")
  }

  func numberOfRows(in tableView: NSTableView) -> Int { entries.count }
  func tableView(_ tableView: NSTableView, heightOfRow row: Int) -> CGFloat {
    row == dockedShelfRow ? dockedShelfPadding : rowHeight(entries[row])
  }
  private func rowHeight(_ entry: Entry) -> CGFloat {
    if entry.shelf || entry.agentSection { return Self.headingHeight + (s.compactList ? 8 : 12) }
    if entry.helpersOf != nil { return s.compactList ? 22 : 24 }
    if entry.isEmptyNotice { return Measures.sidebarEmptyRowHeight }
    if let layout = s.sidebarRowLayout, let chat = entry.chat {
      return max(33, customChatLines(chat, layout: layout).reduce(8) { height, line in
        height + (line.contains { $0 == "title:wrap" } ? 34 : 20)
      })
    }
    let detailHeight = entry.computer == nil ? s.size - 1 : s.size + 6
    return lineHeight + entry.gapAbove + (entry.summary == nil ? 0 : detailHeight)
  }
  static let headingHeight: CGFloat = 22
  private var lineHeight: CGFloat {
    s.compactList ? max(Measures.compactRowHeight, s.size + 9) : max(Measures.sidebarRowHeight, s.size + 13)
  }
  func tableView(_ tableView: NSTableView, shouldSelectRow row: Int) -> Bool {
    return entries[row].chat != nil || entries[row].bareProject
  }
  func showLoadedSettled(_ count: Int, computerID: String? = nil) {
    if let computerID { computerSettledLimits[computerID, default: 6] += min(6, count) }
    else { visibleSettledLimit += min(6, count) }
    update(shell, active)
  }

  func toggleProject(_ id: String) {
    opened.formSymmetricDifference([id])
    if opened.contains(id) == expandedShelves.contains(Self.closedKey(id)) { toggleFold(Self.closedKey(id)) }
    update(shell, active)
    if let i = entries.firstIndex(where: { $0.project?.id == id }) { table.scrollRowToVisible(i) }
  }
  private func restyleVisibleRows() {
    let visible = table.rows(in: table.visibleRect)
    if visible.location != NSNotFound {
      for row in visible.location..<NSMaxRange(visible) {
        (table.view(atColumn: 0, row: row, makeIfNecessary: false) as? ChatCell)?.tint?(false)
      }
    }
  }

  func tableViewSelectionDidChange(_ notification: Notification) {
    restyleVisibleRows()
    guard !selecting, table.selectedRowIndexes.count == 1 else { return }
    let i = table.selectedRow
    // The arrow keys only select a worker, so that Space can show it.
    if NSApp.currentEvent?.type == .keyDown, entries.indices.contains(i), entries[i].chat?.parentID != nil { return }
    if entries.indices.contains(i), let chat = entries[i].chat, isAppearanceSample || chat.id != active || !query.isEmpty { choose?(chat) }
  }
  func tableView(_ tableView: NSTableView, viewFor tableColumn: NSTableColumn?, row: Int) -> NSView?
  {
    let e = entries[row]
    guard !e.shelfSpacer else { return nil }
    let h = rowHeight(e) - e.gapAbove
    let w = tableColumn?.width ?? 250
    let cell = ChatCell(frame: NSRect(x: 0, y: 0, width: w, height: h + e.gapAbove))
    if let action = e.quickAction {
      let button = SidebarAction(NativeStrings.text(e.name), e.quickActionSymbol ?? (e.recentSearch && e.name != "Clear search history" ? "clock" : nil), s, action)
      button.label.font = s.font(-2)
      button.leadingLabelX = button.icon.image == nil ? Measures.rowInset : SidebarAction.projectLabelX
      button.label.textColor = s.sidebarMuted
      button.isEnabled = e.quickActionEnabled
      cell.put(button, 0, 0, w, h)
      return cell
    }
    if let computer = e.computer {
      let open = e.disclosure == true
      let button = SidebarAction(computer.name, open ? "chevron.down" : "chevron.right", s) { [weak self] in
        self?.toggleComputer(computer.id)
      }
      button.leadingLabelX = SidebarAction.projectLabelX
      button.label.font = s.font(-1, .semibold)
      button.setChromeFocus(s.accent)
      button.includesInKeyLoop = true
      if e.gapAbove > 8 {
        let rule = Surface()
        rule.paint(s.sidebarMuted.withAlphaComponent(0.24), 0)
        rule.setAccessibilityElement(false)
        cell.put(rule, 8, h + e.gapAbove / 2, w - 16, 1)
      }
      let words = [computer.name, computer.status, computer.lastSeenWords].compactMap { $0 }.joined(separator: ", ")
      button.setAccessibilityLabel(words)
      button.setAccessibilityExpanded(open)
      button.toolTip = words
      button.label.setAccessibilityElement(false)
      let detailHeight: CGFloat = e.summary == nil ? 0 : s.size + 6
      cell.put(button, 0, detailHeight, w - 48, h - detailHeight)
      if let detail = e.summary {
        let label = s.label(detail, -3.5, s.sidebarMuted)
        label.setAccessibilityElement(false)
        var end = w - 8
        if e.canReconnect {
          let title = NativeStrings.text("Reconnect")
          let reconnect = s.button(title) { [weak self] in self?.reconnectComputer?(computer.id) }
          reconnect.font = s.font(-3.5)
          reconnect.contentTintColor = s.sidebarText
          reconnect.setAccessibilityLabel(title + ", " + computer.name)
          reconnect.toolTip = title + ", " + computer.name
          reconnect.setChromeFocus(s.accent)
          reconnect.includesInKeyLoop = true
          let width = ceil((title as NSString).size(withAttributes: [.font: s.font(-3.5)]).width) + 10
          end -= width
          cell.put(reconnect, end, 0, width, detailHeight)
          end -= 4
        }
        let width = max(0, end - SidebarAction.projectLabelX)
        if label.intrinsicContentSize.width > width, let lastSeen = computer.lastSeen,
          let relative = settingsRelativeDate(lastSeen.ISO8601Format())
        {
          label.stringValue = computer.status + " · " + relative
        }
        cell.put(label, SidebarAction.projectLabelX, 0, width, detailHeight - 2)
      }
      let dot = Surface(frame: .zero)
      dot.paint(computer.connected ? s.green : s.sidebarMuted, 3.5)
      dot.setAccessibilityElement(false)
      cell.put(dot, w - 43, (h + detailHeight - 7) / 2, 7, 7)
      let more = s.button("More", "ellipsis") { [weak self, weak cell] in
        guard let self, let cell, let menu = computerMenuItems?(computer.id) else { return }
        menu.popUp(positioning: nil, at: NSPoint(x: cell.bounds.width - 24, y: 0), in: cell)
      }
      more.setChromeFocus(s.accent)
      more.includesInKeyLoop = true
      more.setAccessibilityLabel(NativeStrings.format("More for %@", computer.name))
      cell.put(more, w - 29, detailHeight + 1, 26, h - detailHeight - 2)
      return cell
    }
    if let terminal = e.terminalTab {
      let selectedGround = s.sidebarSelected
      let button = SidebarAction(e.name, "terminal", s) { [weak self] in self?.chooseTerminalTab?(terminal) }
      button.leadingLabelX = SidebarAction.projectLabelX
      button.label.font = s.font(-2)
      if terminal == activeTerminalTab?() {
        let selected = s.sidebarSelected
        button.paint(selected, Measures.controlRadius)
        button.interaction = { [weak button] _, _ in button?.paint(selected, Measures.controlRadius) }
        button.setAccessibilityValue("Selected")
      } else if e.terminalShown {
        let shown = s.sidebarSelected.withAlphaComponent(s.sidebarSelected.alphaComponent * 0.45)
        button.paint(shown, Measures.controlRadius)
        button.interaction = { [weak button] hovering, _ in button?.paint(hovering ? selectedGround : shown, Measures.controlRadius) }
        button.setAccessibilityValue(NativeStrings.text("Open"))
      }
      cell.put(button, 0, 0, w, h)
      return cell
    }
    if let lead = e.helpersOf {
      let open = openHelpers.contains(lead)
      let button = SidebarAction(e.name, nil, s) { [weak self] in
        guard let self else { return }
        openHelpers.formSymmetricDifference([lead])
        update(shell, active)
      }
      button.leadingLabelX = SidebarAction.projectLabelX + CGFloat(min(4, e.depth ?? 0)) * 16
      button.label.font = s.font(-3)
      button.label.textColor = s.sidebarMuted
      button.setAccessibilityHelp(NativeStrings.text(open ? "Hide the finished helpers" : "Show the finished helpers"))
      cell.put(button, 0, 0, w, h)
      if let icon = s.symbol(open ? "chevron.down" : "chevron.right", size: Measures.foldSymbol) {
        let chevron = NSImageView(image: icon)
        chevron.contentTintColor = s.sidebarMuted
        chevron.setAccessibilityElement(false)
        chevron.autoresizingMask = [.minXMargin]
        button.put(chevron, w - 20, (h - 10) / 2, 10, 10)
      }
      return cell
    }
    if let key = e.fold {
      let b = s.button(NativeStrings.text(e.name)) { [weak self] in
        guard let self else { return }
        expanded.formSymmetricDifference([key])
        update(shell, active)
      }
      b.alignment = .left
      b.font = s.font(-3)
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
      count.identifier = Self.countMark
      let width = ceil(count.intrinsicContentSize.width) + 2
      view.put(count, w - rightInset - width, y, width, height)
      return width + 8
    }
    if let open = e.group.map({ !expandedShelves.contains(foldKey("group:" + $0.id)) }) ?? e.disclosure {
      let folder = e.name == "No project"
      let disclosure = open ? "chevron.down" : "chevron.right"
      let section = e.shelf || e.agentSection
      let high = section ? Self.headingHeight : h
      let button = SidebarAction(section || folder ? NativeStrings.text(e.title) : e.title, section ? nil : folder ? "square.dashed" : disclosure, s) { [weak self] in
        guard let self else { return }
        if let group = e.group {
          toggleFold(foldKey("group:" + group.id))
        } else if section {
          toggleFold(foldKey(e.sectionKey ?? e.name))
        } else {
          toggleFold(Self.closedKey(e.sectionKey ?? e.name))
        }
        update(shell, active)
      }
      if section {
        button.leadingLabelX = Measures.rowInset
        button.label.font = s.font(-3.5)
        button.label.textColor = s.sidebarMuted
        button.isEnabled = e.count != 0 && e.name != "Idle"
      }
      if e.computerID != nil, !section {
        button.label.font = s.font(-3)
        button.label.textColor = s.sidebarMuted
      }
      if folder { button.leadingLabelX = SidebarAction.projectLabelX }
      button.setAccessibilityLabel(e.accessibilityName)
      button.setAccessibilityHelp(open ? "Collapse " + e.title : "Expand " + e.title)
      cell.put(button, 0, 0, w, high)
      if folder, let symbol = s.symbol(disclosure, size: Measures.disclosureSymbol) {
        let chevron = NSImageView(image: symbol)
        chevron.contentTintColor = s.sidebarMuted
        chevron.setAccessibilityElement(false)
        button.put(chevron, w - 22, (h - Measures.disclosureSymbol) / 2,
          Measures.disclosureSymbol, Measures.disclosureSymbol)
      }
      let next = e.agentSection && e.name == "Needs you"
      let showDisclosure = section && e.count != 0 && e.name != "Idle"
      let end: CGFloat = folder || showDisclosure ? next ? 64 : 24 : 12
      if showDisclosure, let icon = s.symbol(disclosure, size: Measures.foldSymbol) {
        let chevron = NSImageView(image: icon)
        chevron.contentTintColor = s.sidebarMuted
        chevron.setAccessibilityElement(false)
        chevron.autoresizingMask = [.minXMargin]
        button.put(chevron, w - end + 4, (high - 10) / 2, 10, 10)
      }
      if next {
        let control = s.button(NativeStrings.text("Next")) { [weak self] in self?.nextAttention?() }
        control.font = s.font(-4)
        control.contentTintColor = s.sidebarMuted
        control.toolTip = NativeStrings.text("Open the next agent that needs you")
        control.setInteraction(hover: s.hover, pressed: s.pressed)
        cell.put(control, w - 43, 1, 37, high - 2)
      }
      button.trailingInset = end + addCount(to: button, rightInset: end, y: floor((high - 18) / 2), height: 18)
      button.layoutSubtreeIfNeeded()
      Self.alignCount(in: button)
      return cell
    }
    if let project = e.project {
      let open = opened.contains(project.id)
      let b = SidebarAction(e.name, nil, s) { [weak self] in
        if e.bareProject { self?.create?(project) } else { self?.toggleProject(project.id) }
      }
      if e.bareProject {
        cell.tint = { [weak self, weak cell, style = s] _ in
          guard let self, let cell else { return }
          let focused = tableFocused && table.selectedRowIndexes.contains(row)
          cell.paint(.clear, style.corner(Measures.rowRadius), focused ? style.accent : nil)
          cell.layer?.borderWidth = focused ? Measures.focusWidth : 0
        }
        cell.tint?(false)
      }
      b.leadingLabelX = SidebarAction.projectLabelX
      b.label.font = s.font(e.computerID == nil ? -2 : -3)
      if e.computerID != nil { b.label.textColor = s.sidebarMuted }
      b.dragged = { [weak self] in self?.dragProject(project.id, with: $0) }
      b.setAccessibilityLabel(e.accessibilityName)
      b.setAccessibilityHelp(NativeStrings.text(e.bareProject ? "Start a chat in this project" : open ? "Collapse project" : "Expand project"))
      b.autoresizingMask = [.width]
      cell.put(b, 0, 0, w, h)
      let badge = NSImageView(image: ProjectMark.image(project, style: s))
      badge.setAccessibilityElement(false)
      b.put(badge, SidebarAction.iconX, floor((h - ProjectMark.box) / 2), ProjectMark.box, ProjectMark.box)
      let chevron = NSImageView()
      chevron.image = s.symbol(open ? "chevron.down" : "chevron.right", size: Measures.disclosureSymbol)
      chevron.contentTintColor = s.sidebarMuted
      chevron.isHidden = e.bareProject
      chevron.autoresizingMask = [.minXMargin]
      b.put(chevron, w - 21, floor((h - 12) / 2), 12, 12)
      let countHeight = s.size + 2
      var markWidth: CGFloat = 0
      if let computer = otherComputer(project.id) {
        let mark = NSImageView(image: computer.image(s.sidebarMuted))
        mark.autoresizingMask = [.minXMargin]
        mark.setAccessibilityElement(false)
        mark.toolTip = computer.detail
        b.put(mark, w - 43, floor((h - 15) / 2), 17, 15)
        b.setAccessibilityLabel(e.accessibilityName + ", on " + computer.detail)
        markWidth = 21
      }
      b.trailingInset =
        26 + markWidth
        + addCount(
          to: b, rightInset: 26 + markWidth, y: floor((h - countHeight) / 2), height: countHeight)
      b.layoutSubtreeIfNeeded()
      Self.alignCount(in: b)
      return cell
    }
    guard let chat = e.chat else {
      let countWidth = addCount(to: cell, rightInset: 9, y: 3, height: 18)
      let label = s.label(NativeStrings.text(e.title), -3, s.sidebarMuted)
      label.setAccessibilityLabel(NativeStrings.text(e.accessibilityName))
      label.autoresizingMask = [.width]
      let height = Measures.sidebarMetaHeight
      let y = e.isEmptyNotice ? h - Measures.sidebarEmptyLabelInset - height : 3
      cell.put(label, Measures.sidebarInset, y, w - 2 * Measures.sidebarInset - countWidth, height)
      return cell
    }
    let selected = chat.id == active || table.selectedRowIndexes.contains(row)
    let inLayout = visibleChats.contains(chat.id)
    cell.tint = { [weak self, weak cell, style = s] hovering in
      guard let self, let cell else { return }
      let activeChat = active == chat.id
      let selected = table.selectedRowIndexes.contains(row)
      let focused = (tableFocused && selected) || (!query.isEmpty && searchHighlightID == chat.id)
      let edge = focused ? style.accent : activeChat ? style.sidebarSelectionEdge : nil
      let fill = activeChat ? style.sidebarSelected
        : selected ? style.sidebarAdditionalSelection
        : style.chromeFill(selected: false, hovering: hovering)
      cell.paint(fill, style.corner(Measures.rowRadius), edge)
      cell.layer?.borderWidth = focused ? Measures.focusWidth : edge == nil ? 0 : 1
      cell.colorProject?(hovering || activeChat || selected || !Filter.settled.includes(chat))
    }
    let titleHeight = s.size + 3, detailHeight = s.size
    let y = h - floor((h - titleHeight - (e.summary == nil ? 0 : detailHeight)) / 2) - titleHeight
    let indent = CGFloat(min(4, e.depth ?? 0)) * 16
    let showStatus = chat.status == .needsYou || chat.status == .working || chat.unread || chat.failed == true
    let state: ChatStatus = chat.unread && chat.status == .idle ? .done : chat.status
    let wake = Filter.snoozed.includes(chat) ? chat.snoozedUntil : nil
    let pin = isPinned(chat)
    let markAtRight = showStatus && !e.underProject && wake == nil
    let trailing: CGFloat = 9
    var timeWidth: CGFloat = 0
    let away = (e.computerID != nil || chat.needsYou) && isReachable?(chat.id) == false
    if let layout = s.sidebarRowLayout {
      placeCustomChat(chat, layout: layout, in: cell, width: w, selected: selected)
    } else {
      if showStatus && (e.underProject || markAtRight) {
        let glyph = chat.failed == true ? "exclamationmark.circle.fill"
          : state == .needsYou ? "exclamationmark.circle" : state.symbol
        let icon = NSImageView(
          image: NSImage(systemSymbolName: glyph, accessibilityDescription: state.title)!)
        icon.contentTintColor = chat.failed == true ? s.red : state.tint(s)
        icon.showsWorking(chat.failed != true && state == .working, tint: state.tint(s))
        icon.setAccessibilityElement(false)
        if markAtRight {
          icon.autoresizingMask = [.minXMargin]
          cell.mark = icon
          cell.put(icon, w - trailing - 16, y + 2, 16, 16)
        } else {
          cell.put(icon, SidebarAction.iconX + indent, y + 2, 16, 16)
        }
      }
      if !e.underProject {
        let project = projectRows[chat.projectID].flatMap { $0.path == scratchRoot ? nil : $0 }
        let icon = NSImageView()
        if let project { cell.show(ProjectMark.image(project, style: s), in: icon) }
        else { icon.image = ProjectMark.none(s) }
        icon.contentTintColor = s.sidebarMuted
        icon.setAccessibilityLabel(project?.name ?? "No project")
        cell.put(icon, SidebarAction.iconX + indent, y + 2, 16, 16)
      }
      let label = s.label(chat.title, -2, selected ? s.sidebarText : s.sidebarChatText, selected ? .medium : .regular)
      label.autoresizingMask = [.width]
      label.setAccessibilityLabel(
        "\(chat.title), \(chat.failed == true ? "Failed" : chat.status.title)"
          + (selected ? ", focused pane" : inLayout ? ", visible pane" : ""))
      cell.name = label
      let titleStart = SidebarAction.projectLabelX + indent
      cell.put(label, titleStart, y, w - titleStart - 12, titleHeight)
      if let progress = sidebarProgress(chat) {
        let count = s.label(progress, -2, s.sidebarMuted)
        cell.taskCount = count
        cell.put(count, titleStart, y, Self.wholeWidth(count), titleHeight)
      }
      if let summary = e.summary {
        let detail = s.label(summary, -3.5, s.sidebarMuted)
        detail.autoresizingMask = [.width]
        var room = w - titleStart - 12
        if markAtRight, chat.needsYou, !away {
          let wait = s.label(Self.age(chat.waitingSince), -4, s.sidebarMuted)
          wait.alignment = .right
          wait.autoresizingMask = [.minXMargin]
          wait.setAccessibilityLabel(NativeStrings.text("Waiting time") + " " + wait.stringValue)
          wait.lineBreakMode = .byClipping
          let width = Self.wholeWidth(wait)
          cell.put(wait, w - trailing - width, y - detailHeight, width, detailHeight)
          room -= width + 4
        }
        cell.put(detail, titleStart, y - detailHeight, room, detailHeight)
      }
      let time = s.label(wake.map { Self.wakeTime($0) } ?? (markAtRight ? "" : Self.age(chat.updatedAt)),
        -4, wake == nil || away ? s.sidebarMuted : s.blue)
      time.alignment = .right
      time.autoresizingMask = [.minXMargin]
      cell.time = time
      time.lineBreakMode = .byClipping
      timeWidth = markAtRight ? 16 : max(23, Self.wholeWidth(time))
      cell.put(time, w - trailing - timeWidth, y + 1, markAtRight ? 0 : timeWidth, s.size + 2)
    }
    let showClock = wake != nil
    var symbolInset: CGFloat = trailing + timeWidth + (showClock ? 10 : 4)
    let computer = e.computerID == nil ? otherComputer(chat.id) : nil
    if let computer, s.sidebarRowLayout == nil {
      let mark = NSImageView(image: computer.image(s.sidebarMuted))
      mark.imageScaling = .scaleProportionallyUpOrDown
      mark.setAccessibilityElement(false)
      mark.toolTip = computer.detail
      cell.computer = mark
      cell.put(mark, w - symbolInset - 15, y + 2, 15, 13)
      cell.name?.setAccessibilityLabel((cell.name?.accessibilityLabel() ?? chat.title) + ", on " + computer.detail)
    }
    if showClock { symbolInset += 14 }
    cell.restingTrailing = max(timeWidth == 0 ? 10 : 29, cell.inlineDetail.map { $0.frame.width + 14 } ?? 0, symbolInset + (pin ? 15 : 0))
    if showClock, let glyph = s.symbol("alarm", size: Measures.foldSymbol) {
      let clock = NSImageView(image: glyph)
      clock.contentTintColor = s.blue
      clock.autoresizingMask = [.minXMargin]
      clock.setAccessibilityLabel("Time until wake")
      cell.put(clock, w - trailing - timeWidth - 10, y + 2, 12, 13)
      cell.clock = clock
    }
    let actionWidth: CGFloat = showClock ? 26 : pin ? 50 : 78
    cell.hoverTrailing = actionWidth + 4 + (pin ? 14 : 0)
    if pin {
      let pinInset = max(symbolInset, actionWidth + 3)
      let marker = s.button("Unpin", "pin") { [weak self] in self?.togglePin(chat) }
      marker.setAccessibilityLabel("Unpin chat")
      marker.image = s.symbol("pin", size: Measures.foldSymbol)
      marker.contentTintColor = s.sidebarMuted
      marker.isEnabled = mayWrite(chat.id)
      marker.autoresizingMask = [.minXMargin]
      cell.put(marker, w - pinInset - 14, y, 14, s.size + 4)
      cell.restingTrailing = max(cell.restingTrailing, pinInset + 16)
      cell.hoverTrailing = max(cell.hoverTrailing, pinInset + 16)
    }
    cell.put(cell.actions, w - actionWidth, y - 3, actionWidth, 24)
    cell.actions.autoresizingMask = [.minXMargin]
    cell.buildActions = { [weak cell, weak self] in
      guard let self, let cell, !isAppearanceSample else { return }
      if showClock {
        let wakeNow = s.button("Wake chat now", "alarm") { [weak self] in self?.snooze?(chat) }
        wakeNow.contentTintColor = s.sidebarMuted
        wakeNow.isEnabled = mayWrite(chat.id)
        cell.actions.put(wakeNow, 0, 0, 26, 26)
        return
      }
      var buttons = [
        settingsArchiveButton(s, chat) { [weak self] in self?.archive?(chat) },
        s.button("More", "ellipsis") { [weak self, weak cell] in
          guard let self, let cell else { return }
          let menu = NSMenu()
          menu.appearance = s.appearance
          menu.autoenablesItems = false
          populate(menu, e)
          menu.popUp(positioning: nil, at: NSPoint(x: cell.bounds.width - 22, y: 0), in: cell)
        },
      ]
      if !pin {
        buttons.insert(s.button("Pin", "pin") { [weak self] in self?.togglePin(chat) }, at: 0)
      }
      for (i, b) in buttons.enumerated() { cell.actions.put(b, CGFloat(i * 25), 0, 25, 26) }
    }
    cell.hover(false)
    cell.toolTip = [chat.title, computer?.detail, e.summary, s.timestampFormat.display(chat.updatedAt)].compactMap { $0 }.joined(
      separator: "\n")
    return cell
  }

  private func otherComputer(_ id: String) -> SidebarComputerMark? {
    isHere?(id) == true ? nil : computerMark?(id)
  }

  private func customChatLines(_ chat: Chat, layout: [String: [String]]) -> [[String]] {
    let fallback = AppearanceSidebarRows.defaults
    let kept = layout["keep"] ?? []
    return AppearanceSidebarRows.lanes.dropLast().compactMap { lane in
      let tokens = (layout[lane] ?? fallback[lane] ?? []).filter {
        let id = AppearanceSidebarRows.id($0)
        return id == "spacer" || id == "projectIcon" || id == "agents"
          || customChatText(chat, token: $0) != nil
      }
      if lane == "top" || kept.contains(lane) || tokens.contains(where: { $0 != "spacer" }) {
        return tokens
      }
      return nil
    }
  }

  private func customChatText(_ chat: Chat, token: String) -> String? {
    switch AppearanceSidebarRows.id(token) {
    case "title": chat.title
    case "projectName": shell.projects.first { $0.id == chat.projectID }?.name
    case "environment": (computerMark?(chat.id)?.name ?? environmentNamesByChat[chat.id] ?? environmentName).map {
      token.hasSuffix(":compact") ? "▣" : $0
    }
    case "branch":
      (branchNames[chat.id] ?? chat.branch).map { token.hasSuffix(":compact") ? "⑂" : $0 }
    case "pullRequest": chat.sidebarPullRequests?.first.map {
      (chat.sidebarPullRequests?.count ?? 1) > 1 ? "\(chat.sidebarPullRequests?.count ?? 0) PRs" : "#\($0.number)"
    }
    case "issues": chat.sidebarIssues?.first.map {
      (chat.sidebarIssues?.count ?? 1) > 1 ? "\(chat.sidebarIssues?.count ?? 0) issues" : $0.displayKey
    }
    case "terminals": terminalCounts[chat.id].map { "›_ \($0)" }
    case "subagents":
      shell.chats.filter { $0.parentID == chat.id && $0.status == .working }.count.nonzeroText
    case "time": chat.failed == true ? "Failed" : chat.status == .idle ? Self.age(chat.updatedAt) : chat.status.title
    default: nil
    }
  }

  private func sidebarProgress(_ chat: Chat) -> String? {
    guard chat.status == .working, let count = chat.todoProgress,
      count.current > 0, count.current <= count.total else { return nil }
    let digits = IntegerFormatStyle<Int>.number.locale(NativeStrings.locale)
    return "\(count.current.formatted(digits))/\(count.total.formatted(digits))"
  }

  private func placeCustomChat(
    _ chat: Chat, layout: [String: [String]], in cell: ChatCell, width: CGFloat, selected: Bool
  ) {
    var y: CGFloat = 4
    let provider = chat.model.flatMap { providers[$0.instanceId] }
    let project = shell.projects.first { $0.id == chat.projectID }
    let lines = customChatLines(chat, layout: layout)
    let showsTime = lines.joined().contains { AppearanceSidebarRows.id($0) == "time" }
    for (row, line) in lines.enumerated() {
      let tokens = row == 0 && !showsTime && (chat.failed == true || chat.status != .idle)
        ? line + ["spacer", "time"] : line
      let height: CGFloat = line.contains("title:wrap") ? 34 : 20
      var views: [(NSView, CGFloat)] = []
      var taskProgress: (index: Int, field: NSTextField, width: CGFloat)?
      var spacers = 0
      for token in tokens {
        let id = AppearanceSidebarRows.id(token)
        let view: NSView
        let preferred: CGFloat
        switch id {
        case "spacer":
          spacers += 1
          views.append((NSView(), 0))
          continue
        case "projectIcon":
          guard let project else { continue }
          let icon = NSImageView()
          cell.show(ProjectMark.image(project, style: s), in: icon)
          view = icon
          preferred = ProjectMark.box
        case "agents":
          guard let provider else { continue }
          view = ProviderLogo.view(provider.icon(s), standaloneName: provider.title)
          preferred = 15
        default:
          guard let text = customChatText(chat, token: token) else { continue }
          let field = s.label(text, id == "title" ? -1 : -3,
            id == "title" ? (selected ? s.sidebarText : s.sidebarChatText) : s.sidebarMuted, selected && id == "title" ? .medium : .regular)
          if token == "title:wrap" {
            field.maximumNumberOfLines = 2
            field.lineBreakMode = .byWordWrapping
          }
          field.toolTip = text
          if !isAppearanceSample && (id == "pullRequest" || id == "issues") {
            let items = id == "pullRequest"
              ? chat.sidebarPullRequests?.map { ("#\($0.number)", $0.url) } ?? []
              : chat.sidebarIssues?.map { ($0.displayKey + " · " + $0.title, $0.url) } ?? []
            let button = s.button(text) {}
            button.font = s.font(-3)
            button.isBordered = false
            button.run = { [weak self, weak button] in
              guard let self, let button else { return }
              if items.count == 1, let url = items.first.flatMap({ webAddress($0.1) }) {
                openLinkedItem?(url, chat.id)
              } else {
                let menu = NSMenu()
                for (label, address) in items {
                  guard let url = webAddress(address) else { continue }
                  menu.chatAction(label) { [weak self] in self?.openLinkedItem?(url, chat.id) }
                }
                menu.popUp(positioning: nil, at: .zero, in: button)
              }
            }
            view = button
            preferred = field.intrinsicContentSize.width + 5
          } else {
            view = field
            preferred = field.intrinsicContentSize.width
          }
        }
        views.append((view, preferred))
        if id == "title", let progress = sidebarProgress(chat) {
          let count = s.label(progress, -1, s.sidebarMuted)
          taskProgress = (views.count, count, Self.wholeWidth(count))
        }
      }
      if let taskProgress, views.reduce(CGFloat.zero, { $0 + $1.1 }) + taskProgress.width
        + CGFloat(views.count) * 6 <= width - 24 {
        views.insert((taskProgress.field, taskProgress.width), at: taskProgress.index)
      }
      let available = max(0, width - 24 - CGFloat(max(0, views.count - 1)) * 6)
      let total = views.reduce(CGFloat.zero) { $0 + $1.1 }
      var x: CGFloat = 12
      for (view, preferred) in views {
        let space = preferred == 0
          ? max(0, available - total) / CGFloat(max(1, spacers))
          : min(preferred, available * preferred / max(1, total))
        cell.put(view, x, y, space, height)
        x += space + 6
      }
      y += height
    }
  }

}

final class DragHandle: Surface {
  var vertical = true
  var rule: NSColor?
  var accent: NSColor?
  var drag: ((CGFloat) -> Void)?
  var resize: ((CGFloat) -> Void)?
  var finish: (() -> Void)?
  var warning: NSColor?
  var closing = false { didSet { if closing != oldValue { needsDisplay = true } } }
  private weak var previousResponder: NSResponder?
  var ratio: CGFloat = 0.5
  var axisOrigin: CGFloat = 0
  var axisLength: CGFloat = 1
  private var hovered = false
  private var dragging = false
  private var grabOffset: CGFloat = 0
  private var keys: Any?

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
  func lookForPointer() {
    guard !dragging else { return }
    hovered = !Pointer.carries && Pointer.isOver(self)
    needsDisplay = true
  }
  var highlighted: Bool { hovered || dragging || window?.firstResponder === self }
  override func becomeFirstResponder() -> Bool { needsDisplay = true; return true }
  override func resignFirstResponder() -> Bool { needsDisplay = true; return true }
  override func mouseDown(with event: NSEvent) {
    guard let resize else { return }
    closing = false
    if event.clickCount == 2 { resize(0.5); return }
    if window?.firstResponder !== self { previousResponder = window?.firstResponder }
    window?.makeFirstResponder(self)
    guard let p = superview?.convert(event.locationInWindow, from: nil) else { return }
    grabOffset = (vertical ? p.x : p.y) - axisOrigin - floor(axisLength * ratio)
    dragging = true
    needsDisplay = true
    let start = ratio
    keys = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] event in
      guard let self, dragging, event.keyCode == 53 else { return event }
      endDrag()
      closing = false
      returnFocus()
      resize(start)
      return nil
    }
  }
  private func endDrag() {
    dragging = false
    keys.map(NSEvent.removeMonitor)
    keys = nil
    needsDisplay = true
  }
  override func viewWillMove(toWindow window: NSWindow?) {
    super.viewWillMove(toWindow: window)
    if window == nil { endDrag() }
  }
  override func mouseDragged(with event: NSEvent) {
    guard let p = superview?.convert(event.locationInWindow, from: nil) else { return }
    let position = vertical ? p.x : p.y
    if dragging { resize?((position - axisOrigin - grabOffset) / max(1, axisLength)) }
    drag?(position)
  }
  override func mouseUp(with event: NSEvent) {
    guard dragging else { return }
    endDrag()
    hovered = bounds.contains(convert(event.locationInWindow, from: nil))
    let closes = closing
    closing = false
    returnFocus()
    if closes { finish?() }
  }
  private func returnFocus() {
    if let previousResponder { window?.makeFirstResponder(previousResponder) }
    if window?.firstResponder === self { window?.makeFirstResponder(nil) }
    previousResponder = nil
  }
  override func keyDown(with event: NSEvent) {
    switch event.keyCode {
    case 123 where vertical, 126 where !vertical: resize?(ratio - 0.05)
    case 124 where vertical, 125 where !vertical: resize?(ratio + 0.05)
    default: super.keyDown(with: event)
    }
  }
  override func draw(_ dirtyRect: NSRect) {
    ((closing ? warning : highlighted ? accent : rule) ?? .separatorColor).setFill()
    let line = highlighted ? 2 : Measures.hairline(in: window)
    (vertical
      ? NSRect(x: floor(bounds.midX), y: 0, width: line, height: bounds.height)
      : NSRect(x: 0, y: floor(bounds.midY), width: bounds.width, height: line)).fill()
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
  let address = LiteralTextField()
  let back, forward, go, reload: ActionButton
  let findField = LiteralSearchField()
  let findResult = NSTextField(labelWithString: "")
  let findPrevious, findNext, closeFind: ActionButton
  private(set) var finding = false
  private var findRevision = 0
  let empty: NSTextField
  let tryAgain: SoftButton
  var page: WKWebView?
  var titleChanged: (() -> Void)?
  let servers = BrowserServers()
  var serverOpened: ((TerminalDiscoveredServer) -> Void)?
  var previewStyle: Style?
  let more: ActionButton
  let progress = Surface()
  let recents = BrowserRecents()
  let sound = PageSound()
  private let pageHost = PageHost()
  private var navigator: PageNavigator?
  private var watches = [NSKeyValueObservation]()
  var loading = false
  var stopped = false { didSet { if stopped != oldValue { showLoading() } } }
  var awaitsTitle = false
  var dialogs = [PageDialog]()
  var dialog: PageDialog? { dialogs.first }
  /// Sign-ins stay after a restart.
  var keepsData = false
  /// A small window that a page opened, such as a sign-in.
  var isPopup = false
  /// The project whose list gets the pages.
  var project: String?
  var openChild: ((PageOpening) -> Browser?)?
  var closed: (() -> Void)?
  var clearing: Task<Void, Never>?
  var chooseFiles = Browser.chooseWithPanel
  var copyPicture = Browser.copyToPasteboard
  var saveFile = Browser.saveWithPanel
  let saveLine = SaveLine()
  /// How often the page has asked. From the second question on a person can stop them.
  var questions = 0
  var quiet = false
  var leaves = false
  var leaving: Task<Void, Never>?
  /// The page that was asked for last, also when it did not answer.
  var wanted: URL?
  /// An address that was asked for and is not there yet.
  var arriving: URL?
  /// The page that stays out of the list after the person cleared it.
  var forgotten: URL?
  var file: PageFile?
  /// Another page opened this one.
  private(set) var isChild = false
  weak var home: Workspace?
  /// The page comes from another computer through a tunnel. Its address ends with the tunnel.
  var foreign = false
  #if FOX_STORE
    var allowsChatPreview = false
  #else
    var console = PreviewConsole()
    var consoleOpen = false
    var consoleView: NSScrollView?
    var consoleButton: ActionButton?
    let toolbarRule = Surface()
    let drawerRule = Surface()
    var sendButton: ActionButton?
    var sendToAgent: ((String) -> Void)?
    let picker = PagePointer()
    var serverWatch: Task<Void, Never>?
    var staleWatch: Task<Void, Never>?
    var keptPlace: CGPoint?
    var isSeen: (Browser) -> Bool = { $0.window?.occlusionState.contains(.visible) == true && !$0.isHiddenOrHasHiddenAncestor }
    var usesPreviewControls = true
  #endif
  init(_ s: Style, _ initial: String = "") {
    reload = s.button(NativeStrings.text("Reload"), "arrow.clockwise") {}
    back = s.button(NativeStrings.text("Back"), "chevron.left") {}
    forward = s.button(NativeStrings.text("Forward"), "chevron.right") {}
    findPrevious = s.button(NativeStrings.text("Previous Match"), "chevron.up") {}
    findNext = s.button(NativeStrings.text("Next Match"), "chevron.down") {}
    closeFind = s.button(NativeStrings.text("Close Find"), "xmark") {}
    go = s.button(NativeStrings.text("Open page"), "arrow.right") {}
    more = s.button(NativeStrings.text("More"), "ellipsis") {}
    #if FOX_STORE
      let addressLabel = NativeStrings.text("Search or enter URL")
      empty = s.label(addressLabel, -1, s.muted)
    #else
      empty = s.label(NativeStrings.text("Enter a web address to begin"), -1, s.muted)
    #endif
    tryAgain = SoftButton(NativeStrings.text("Try again"), style: s) {}
    tryAgain.isHidden = true
    super.init(frame: .zero)
    paint(s.canvas)
    empty.alignment = .center
    empty.maximumNumberOfLines = 0
    empty.lineBreakMode = .byWordWrapping
    tryAgain.run = { [weak self] in self?.loadPage() }
    #if FOX_STORE
      address.placeholderString = addressLabel
      address.setAccessibilityLabel(addressLabel)
    #else
      address.placeholderString = "https://…"
      address.setAccessibilityLabel("Web address")
    #endif
    address.stringValue = initial
    address.target = self
    address.action = #selector(loadPage)
    go.run = { [weak self] in self?.loadPage() }
    reload.run = { [weak self] in
      guard let self else { return }
      if loading { stop() } else { refresh() }
    }
    more.run = { [weak self] in
      guard let self else { return }
      pageMenu().popUp(positioning: nil, at: NSPoint(x: 0, y: more.bounds.height + 4), in: more)
    }
    reload.isEnabled = false
    back.run = { [weak self] in self?.step(-1) }
    forward.run = { [weak self] in self?.step(1) }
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
    previewStyle = s
    #if !FOX_STORE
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
      sendButton = s.button("Point at the page", "cursorarrow.rays") { [weak self] in
        guard let self else { return }
        picker.toggle(page)
      }
      configurePicker()
      refreshConsole()
    #endif
    if !initial.isEmpty { loadPage() }
  }
  func apply(_ style: Style) {
    paint(style.canvas)
    empty.textColor = style.muted
    empty.font = style.font(-1)
    recents.isHidden = true
    showRecents(BrowserHistory.shown, force: true)
    for button in [back, forward, go, reload, more, findPrevious, findNext, closeFind] {
      button.contentTintColor = style.text
    }
    findResult.textColor = style.muted
    findResult.font = style.font(-3)
    previewStyle = style
    #if !FOX_STORE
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
  override func viewDidMoveToWindow() {
    super.viewDidMoveToWindow()
    if window == nil { servers.reset() } else { needsLayout = true }
  }
  @objc func loadPage() { leave { [weak self] in self?.loadAddress() } }

  private func loadAddress() {
    stopped = false
    if hostWorkspace?.here.destination?.local == false { foreign = true }
    #if FOX_STORE
      guard allowsChatPreview else { return }
      guard let url = webAddress(address.stringValue) ?? previewStyle?.browserSearchURL(address.stringValue) else {
        empty.stringValue = "Use an HTTP or HTTPS address"
        empty.isHidden = false
        page?.isHidden = true
        return
      }
      if page == nil { startPage() }
      empty.isHidden = true
      tryAgain.isHidden = true
      page?.isHidden = false
      reload.isEnabled = true
      wanted = url
      arriving = url
      page?.load(URLRequest(url: url))
      needsLayout = true
    #else
      serverWatch?.cancel()
      staleWatch?.cancel()
      guard let url = webAddress(address.stringValue) ?? previewStyle?.browserSearchURL(address.stringValue) else {
        empty.stringValue = "Use an HTTP or HTTPS address"
        empty.isHidden = false
        page?.isHidden = true
        return
      }
      if page == nil { startPage() }
      empty.isHidden = true
      tryAgain.isHidden = true
      page?.isHidden = false
      reload.isEnabled = true
      wanted = url
      arriving = usesPreviewControls ? url : nil
      page?.load(URLRequest(url: url))
    #endif
  }
  /// A page that another page opened keeps its bond with it, which sign-ins need.
  func adopt(_ configuration: WKWebViewConfiguration, _ url: URL?) -> WKWebView {
    isChild = true
    let view = startPage(configuration)
    address.stringValue = url?.absoluteString ?? ""
    empty.isHidden = true
    tryAgain.isHidden = true
    reload.isEnabled = true
    wanted = url
    return view
  }

  /// Ends the page at once, with its scripts and its sound.
  func dropPage() {
    let old = page
    watches = []
    sound.reset()
    #if !FOX_STORE
      picker.stop()
      serverWatch?.cancel()
      staleWatch?.cancel()
    #endif
    old?.uiDelegate = nil
    old?.navigationDelegate = nil
    old?.removeFromSuperview()
    navigator = nil
    page = nil
    questions = 0
    quiet = false
    showLoading()
    DispatchQueue.main.async { withExtendedLifetime(old) {} }
  }

  @discardableResult
  private func startPage(_ opened: WKWebViewConfiguration? = nil) -> WKWebView {
    let settings = opened ?? WKWebViewConfiguration()
    #if FOX_STORE
      let own = true
    #else
      let own = usesPreviewControls
    #endif
    if opened != nil {
      settings.userContentController = WKUserContentController()
    } else if own {
      settings.websiteDataStore = BrowserData.store(keeps: keepsData)
    }
    if own {
      settings.preferences.javaScriptCanOpenWindowsAutomatically = false
      sound.configure(settings.userContentController)
    }
    #if !FOX_STORE
      let observer = own ? PreviewObserver() : nil
      observer?.configure(settings)
      navigator = observer
    #else
      navigator = PageNavigator()
    #endif
    navigator?.browser = self
    let view = WKWebView(frame: .zero, configuration: settings)
    pageHost.browser = self
    view.uiDelegate = pageHost
    view.navigationDelegate = navigator
    let changed: @Sendable () -> Void = { [weak self] in MainActor.assumeIsolated { self?.showLoading() } }
    watches = [
      view.observe(\.isLoading) { _, _ in changed() },
      view.observe(\.estimatedProgress) { _, _ in changed() },
      view.observe(\.canGoBack) { _, _ in changed() },
      view.observe(\.canGoForward) { _, _ in changed() },
      view.observe(\.title) { [weak self] _, _ in MainActor.assumeIsolated { self?.named() } },
    ]
    page = view
    #if !FOX_STORE
      applyBrowserDefaults()
    #endif
    needsLayout = true
    return view
  }

  private func placeEmpty(_ middle: CGFloat) {
    empty.alignment = .center
    let width = bounds.width - 20
    let words = ceil(empty.cell?.cellSize(forBounds: NSRect(x: 0, y: 0, width: width, height: 400)).height ?? 24)
    put(empty, 10, floor(middle - max(24, words) / 2), width, max(24, words))
    let button = ceil(tryAgain.intrinsicContentSize.width)
    put(tryAgain, floor((bounds.width - button) / 2), empty.frame.maxY + 8, button, 28)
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
    if servers.superview == nil { addSubview(servers) }
    watchServers()
    put(back, 6, 7, 26, 26)
    /// A narrow pane shows Forward only when there is a page to go to.
    let tight = width < 365 && page?.canGoForward != true
    forward.isHidden = tight
    put(forward, 34, 7, 26, 26)
    put(reload, tight ? 34 : 62, 7, 26, 26)
    let start: CGFloat = tight ? 64 : 92
    more.isHidden = isPopup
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
          consoleButton.paint(consoleOpen ? style.raised : .clear, style.corner(6))
          consoleButton.setAccessibilitySelected(consoleOpen)
          consoleButton.title =
            width < 365
            ? String(console.entries.count) : "Console (\(console.entries.count))"
          consoleButton.isHidden = console.entries.isEmpty && !consoleOpen
          put(consoleButton, width - consoleWidth - (isPopup ? 10 : 67), 7, consoleWidth, 26)
        }
        if let sendButton {
          sendButton.isEnabled = page?.url != nil
          paintPicker()
          sendButton.isHidden = isPopup
          put(sendButton, width - 62, 7, 26, 26)
        }
        put(more, width - 34, 7, 26, 26)
        go.isHidden = true
        put(address, start, 8, width - start - (isPopup ? 10 : 73) - (consoleButton?.isHidden == false ? consoleWidth : 0), 24)
        placeEmpty((header + height - logHeight) / 2)
        placeServers(from: header, to: height - logHeight)
        if let page { put(page, 0, header, width, height - header - logHeight) }
        put(toolbarRule, 0, header - 1, width, 1)
        placeOver(header)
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
    var end: CGFloat = 36
    #if FOX_STORE
      if !isPopup { end = 64 }
    #else
      more.isHidden = true
    #endif
    put(address, start, 8, width - start - end, 24)
    put(go, width - end + 4, 7, 26, 26)
    put(more, width - 32, 7, 26, 26)
    placeEmpty(bounds.midY + 12)
    placeServers(from: header, to: height)
    if let page { put(page, 0, header, width, height - header) }
    placeOver(header)
  }

  private func placeOver(_ header: CGFloat) {
    progress.isHidden = !loading
    put(progress, 0, header - 2, floor(bounds.width * max(0.04, page?.estimatedProgress ?? 0)), 2)
    if let dialog { put(dialog, 0, header, bounds.width, bounds.height - header) }
  }
}

extension SourceList: NSMenuDelegate {
  func menuNeedsUpdate(_ menu: NSMenu) {
    menu.removeAllItems()
    let index = table.clickedRow
    guard entries.indices.contains(index) else { return }
    if let project = entries[index].project, let projectMenuItems {
      let source = projectMenuItems(project)
      for item in source.items {
        source.removeItem(item)
        menu.addItem(item)
      }
    } else {
      populate(menu, entries[index])
    }
  }
  func contextMenu(_ row: Int) -> NSMenu {
    let menu = NSMenu()
    menu.appearance = s.appearance
    menu.autoenablesItems = false
    guard entries.indices.contains(row) else { return menu }
    if let computer = entries[row].computer, let computerMenuItems { return computerMenuItems(computer.id) }
    if let project = entries[row].project, let projectMenuItems { return projectMenuItems(project) }
    populate(menu, entries[row])
    return menu
  }
  private func populate(_ menu: NSMenu, _ entry: Entry) {
    func add(_ title: String, to menu: NSMenu, enabled: Bool = true, reason: String? = nil) {
      let item = menu.addItem(withTitle: NativeStrings.text(title), action: #selector(contextAction), keyEquivalent: "")
      item.identifier = .init(title)
      item.target = self
      item.representedObject = entry
      item.isEnabled = enabled && reason == nil
      item.toolTip = reason
    }

    func addSubmenu(_ title: String, _ commands: [String], to menu: NSMenu) {
      let submenu = NSMenu(title: NativeStrings.text(title))
      submenu.autoenablesItems = false
      for command in commands { add(command, to: submenu) }
      let item = NSMenuItem(title: NativeStrings.text(title), action: nil, keyEquivalent: "")
      item.submenu = submenu
      menu.addItem(item)
    }

    if let chat = entry.chat {
      let targets = selectedChats.contains { $0.id == chat.id } ? selectedChats : [chat]
      let canWrite = targets.allSatisfy { mayWrite($0.id) }
      let reason = targets.lazy.compactMap { self.chatWriteReason($0.id) }.first
      let running = chat.status == .working || chat.activeRunID != nil
      let can = abilities?(chat)
        ?? Abilities(group: canGroupChats, move: canMoveChats, handOff: canHandOffChats)
      add(isPinned(chat) ? "Unpin" : "Pin", to: menu, enabled: canWrite, reason: reason)
      if snooze != nil || sidebarAction != nil {
        if Filter.snoozed.includes(chat) { add("Wake", to: menu, enabled: canWrite, reason: reason) }
        else {
          let submenu = NSMenu(title: NativeStrings.text("Snooze"))
          for preset in snoozeChoices() {
            submenu.chatAction(preset.label, enabled: canWrite, reason: reason) { [weak self] in
              self?.snoozeSelection?(targets, preset.date)
            }
            if reason == nil, preset.date != SidebarSnoozePreset.withoutEnd { submenu.items.last?.toolTip = preset.date.formatted(date: .abbreviated, time: .shortened) }
          }
          if !submenu.items.isEmpty { submenu.addItem(.separator()) }
          add("Custom…", to: submenu, enabled: canWrite, reason: reason)
          let item = NSMenuItem(title: NativeStrings.text("Snooze"), action: nil, keyEquivalent: "")
          item.submenu = submenu
          item.isEnabled = canWrite && reason == nil
          item.toolTip = reason
          menu.addItem(item)
        }
      }
      if settle != nil || sidebarAction != nil {
        add(chat.settledOverride == "settled" ? "Not done" : "Mark done", to: menu, enabled: canWrite, reason: reason)
      }
      add("Rename…", to: menu, enabled: canWrite, reason: reason)
      add("Archive", to: menu, enabled: canWrite && !running, reason: reason)
      menu.addItem(.separator())
      let more = NSMenu(title: NativeStrings.text("More"))
      more.autoenablesItems = false
      let hasResult = !running && (chat.resultID != nil || chat.status == .done)
      if hasResult { add("Mark unread", to: more, enabled: canWrite, reason: reason) }
      if hasRegenerateTitle {
        let regenerating = isRegeneratingTitle?(chat) == true
        add(regenerating ? "Regenerating…" : "Regenerate title", to: more, enabled: canWrite && !regenerating, reason: reason)
      }
      if canSaveSkills && hasResult { add("Save as skill…", to: more, enabled: canWrite, reason: reason) }
      if can.group {
        add(chat.namedGroup == nil ? "Add to group…" : "Move to group…", to: more, enabled: canWrite, reason: reason)
        if chat.namedGroup != nil { add("Remove from group", to: more, enabled: canWrite, reason: reason) }
      }
      if can.move && chat.parentID == nil {
        add("Move to project…", to: more, enabled: canWrite && !running, reason: reason)
        if shell.projects.contains(where: { $0.id == chat.projectID && scratch($0) }) {
          add("Turn into project", to: more, enabled: canWrite && !running, reason: reason)
        }
      }
      if isPoppedOut?(chat) == true {
        add("Return to main window", to: more)
      } else if popOut != nil {
        add("Pop out into window", to: more)
      }
      let team = shell.team(chat.id)
      if stopGroup != nil, let lead = team.first, team.contains(where: { $0.status == .working || $0.activeRunID != nil }) {
        add("Stop agent group…", to: more, enabled: mayWrite(lead.id), reason: chatWriteReason(lead.id))
      }
      if can.handOff { add("Continue on another computer…", to: more, enabled: canWrite && !running, reason: reason) }
      if let isInProgram {
        add(isInProgram(chat) ? "Continue in Fox view" : "Open in program", to: more, enabled: canWrite, reason: reason)
      }
      if guestShare != nil, showsGuestShare(chat) {
        add("Share with guest…", to: more, enabled: mayWrite(chat.id), reason: guestWriteReason(chat.id))
      }
      if hasLink?(chat) ?? hasCopyLink { add("Copy link", to: more) }
      addSubmenu("Copy other", copyChatLocation == nil ? ["Chat ID"] : ["Chat ID", "Branch", "Path"], to: more)
      more.addItem(.separator())
      add(confirmDelete ? "Delete…" : "Delete", to: more, enabled: canWrite, reason: reason)
      let item = NSMenuItem(title: NativeStrings.text("More"), action: nil, keyEquivalent: "")
      item.submenu = more
      menu.addItem(item)
    } else if entry.project != nil {
      add("New chat", to: menu)
      add("Copy path", to: menu)
    } else if let group = entry.group {
      let chats = shell.chats.filter { $0.namedGroup?.id == group.id }
      let canWrite = chats.allSatisfy { mayWrite($0.id) }
      let reason = chats.lazy.compactMap { self.chatWriteReason($0.id) }.first
      add("New chat in group", to: menu, enabled: canWrite, reason: reason)
      add("Rename group…", to: menu, enabled: canWrite, reason: reason)
      add("Dissolve group", to: menu, enabled: canWrite, reason: reason)
    }
  }
  @objc private func contextAction(_ sender: NSMenuItem) {
    guard let entry = sender.representedObject as? Entry else { return }
    let command = sender.identifier?.rawValue ?? sender.title
    let selection = selectedChats
    if let chat = entry.chat {
      let target = selection.contains { $0.id == chat.id } ? selection : [chat]
      switch command {
      case "Chat ID": Self.copy(ComputerID.local(chat.id))
      case "Branch", "Path": copyChatLocation?(chat, command == "Branch")
      case "Pop out into window": popOut?(chat)
      case "Return to main window": returnToMainWindow?(chat)
      case "Share with guest…": guestShare?(chat)
      case "Stop agent group…": stopGroup?(chat)
      case "Pin", "Unpin": togglePin(chat)
      case "Mark unread": markUnread?(chat)
      case "Rename…": rename?(chat)
      case "Mark done", "Not done":
        if target.count == 1, let settle { settle(chat) }
        else { sidebarAction?(command, target, chat.namedGroup) }
      case "Wake", "In 1 hour":
        if target.count == 1, let snooze { snooze(chat) }
        else { sidebarAction?(command, target, chat.namedGroup) }
      default: sidebarAction?(command, target, chat.namedGroup)
      }
    } else if let project = entry.project {
      if command == "Copy path" { Self.copy(project.path) }
      else { create?(project) }
    } else if let group = entry.group {
      sidebarAction?(command, shell.chats.filter { $0.namedGroup?.id == group.id }, group)
    }
  }

  func tableView(_ tableView: NSTableView, pasteboardWriterForRow row: Int) -> (any NSPasteboardWriting)? {
    dragItem(row)
  }

  func dropTarget(for chat: Chat, row: Int, operation: NSTableView.DropOperation) -> SidebarDrop? {
    let target = placeTarget(for: chat, row: row, operation: operation)
    if case .active = target, !s.sidebarView.takesOrder, !isPinned(chat), !Filter.settled.includes(chat),
      !Filter.snoozed.includes(chat) { return nil }
    return target
  }

  private func placeTarget(for chat: Chat, row: Int, operation: NSTableView.DropOperation) -> SidebarDrop? {
    guard mayWrite(chat.id), query.isEmpty, (0...entries.count).contains(row), chat.status != .working else { return nil }
    let grouped = entries.contains { $0.computer != nil }
    let computer = ComputerID.computer(chat.id) ?? ""
    if entries.indices.contains(row) {
      let target = entries[row].dropComputer
      if (target != nil || grouped) && target != computer { return nil }
    }
    let visible = entries.compactMap(\.chat).filter { $0.id != chat.id
      && (ComputerID.computer($0.id) ?? "") == computer
      && !Filter.settled.includes($0) && !Filter.snoozed.includes($0) && $0.status != .working }
    let active = visible.filter { !isPinned($0) }
    let pinned = visible.filter { isPinned($0) }
    guard entries.indices.contains(row) else {
      return operation == .above ? .active(active, active.count) : nil
    }
    let entry = entries[row]
    if operation == .above, pinned.isEmpty, !isPinned(chat),
      row == entries.firstIndex(where: {
        ($0.dropComputer == computer || !grouped && $0.dropComputer == nil)
          && ($0.chat != nil || $0.agentSection || $0.shelfSpacer)
      })
    {
      return .pinned([], 0)
    }
    if entry.name == "Settled" && entry.shelf || entry.chat.map(Filter.settled.includes) == true {
      return Filter.settled.includes(chat) ? nil : .settled
    }
    if entry.shelfSpacer { return .active(active, active.count) }
    if entry.agentSection && entry.name != "Working" {
      let below = entries.dropFirst(row + 1).first { $0.chat != nil && $0.dropComputer == computer }?.chat?.id
      return .active(active, active.firstIndex { $0.id == below } ?? active.count)
    }
    guard let other = entry.chat, other.id != chat.id, !Filter.snoozed.includes(other),
      other.status != .working else { return nil }
    let isPinned = isPinned(other)
    let eligible = isPinned ? pinned : active
    guard let index = eligible.firstIndex(where: { $0.id == other.id }) else { return nil }
    let insertion = operation == .above ? index : index + 1
    return isPinned ? .pinned(eligible, insertion) : .active(eligible, insertion)
  }

  func projectDropAllowed(_ source: String, row: Int) -> Bool {
    guard entries.indices.contains(row), entries[row].project != nil, !entries[row].bareProject else { return false }
    return entries[row].dropComputer == (ComputerID.computer(source) ?? "")
  }

  func tableView(_ tableView: NSTableView, validateDrop info: any NSDraggingInfo, proposedRow row: Int,
    proposedDropOperation operation: NSTableView.DropOperation) -> NSDragOperation
  {
    guard info.draggingSource as? NSTableView === table, (0...entries.count).contains(row),
      let value = info.draggingPasteboard.pasteboardItems?.first?.string(forType: Self.dragType) else { return [] }
    let entry = entries.indices.contains(row) ? entries[row] : nil
    if value.hasPrefix("project:"),
      projectDropAllowed(String(value.dropFirst(8)), row: row)
    {
      tableView.setDropRow(row, dropOperation: .on)
      return .move
    }
    guard value.hasPrefix("chat:"),
      let chat = shell.chats.first(where: { $0.id == value.dropFirst(5) }), mayWrite(chat.id) else { return [] }
    if let target = entry?.dropComputer, target != (ComputerID.computer(chat.id) ?? "") { return [] }
    if entry?.group != nil {
      tableView.setDropRow(row, dropOperation: .on)
      return .move
    }
    guard let target = dropTarget(for: chat, row: row, operation: operation) else { return [] }
    if case .settled = target { tableView.setDropRow(row, dropOperation: .on) }
    return .move
  }

  func tableView(_ tableView: NSTableView, acceptDrop info: any NSDraggingInfo, row: Int,
    dropOperation operation: NSTableView.DropOperation) -> Bool
  {
    guard info.draggingSource as? NSTableView === table, (0...entries.count).contains(row),
      let items = info.draggingPasteboard.pasteboardItems else { return false }
    let values = items.compactMap { $0.string(forType: Self.dragType) }
    let entry = entries.indices.contains(row) ? entries[row] : nil
    if let project = entry?.project, let value = values.first, value.hasPrefix("project:") {
      let source = String(value.dropFirst(8))
      guard projectDropAllowed(source, row: row) else { return false }
      projectMoved?(source, project.id)
      return true
    }
    let ids = Set(values.filter { $0.hasPrefix("chat:") }.map { String($0.dropFirst(5)) })
    let chats = shell.chats.filter { ids.contains($0.id) }
    guard !chats.isEmpty, chats.allSatisfy({ chat in
      mayWrite(chat.id) && (entry?.dropComputer.map { $0 == (ComputerID.computer(chat.id) ?? "") } ?? true)
    }) else { return false }
    if let group = entry?.group {
      groupMoved?(chats, group)
      return true
    }
    guard let chat = chats.first, chats.count == 1,
      let target = dropTarget(for: chat, row: row, operation: operation) else { return false }
    chatDropped?(chat, target)
    return true
  }

}

private extension Int {
  var nonzeroText: String? { self > 0 ? "⬡ \(self)" : nil }
}
