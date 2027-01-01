import AppKit
import FoxKit

@MainActor struct Command {
  let group, title, key: String
  let flags: NSEvent.ModifierFlags
  let icon, subtitle: String
  var searchTerms: String
  let chatID: String?
  let next: (() -> Palette.Level)?
  var image: NSImage?
  var checked = false
  var valueName = ""
  var replacesPalette = false
  var writeBlock: (() -> String?)?
  let run: () -> Void
  init(
    _ group: String, _ title: String, _ key: String = "", _ flags: NSEvent.ModifierFlags = .command,
    icon: String = "", subtitle: String = "", searchTerms: String = "", chatID: String? = nil, checked: Bool = false,
    image: NSImage? = nil,
    _ run: @escaping () -> Void = {}
  ) {
    self.group = group
    self.title = title
    self.key = key
    self.flags = flags
    self.icon = icon
    self.subtitle = subtitle
    self.searchTerms = searchTerms
    self.chatID = chatID
    self.checked = checked
    self.image = image
    next = nil
    self.run = run
  }
  init(
    _ group: String, _ title: String, icon: String = "", subtitle: String = "", searchTerms: String = "", image: NSImage? = nil,
    valueName: String = "", next: @escaping () -> Palette.Level
  ) {
    self.group = group
    self.title = title
    self.icon = icon
    self.subtitle = subtitle
    self.searchTerms = searchTerms
    self.next = next
    self.image = image
    self.valueName = valueName
    chatID = nil
    key = ""
    flags = []
    run = {}
  }
  var menuKey: String {
    guard flags.contains(.shift) else { return key }
    switch key {
    case "[": return "{"
    case "]": return "}"
    default: return key.uppercased()
    }
  }
  var shortcut: String { shortcutKeys.joined() }
  var shortcutKeys: [String] {
    guard !key.isEmpty else { return [] }
    let display = switch key {
    case String(UnicodeScalar(NSUpArrowFunctionKey)!): "↑"
    case String(UnicodeScalar(NSDownArrowFunctionKey)!): "↓"
    case String(UnicodeScalar(NSF6FunctionKey)!): "F6"
    case "\r": "↩"
    case "\u{1b}": "Esc"
    default: key.uppercased()
    }
    let modifiers: [(NSEvent.ModifierFlags, String)] = [
      (.control, "⌃"), (.option, "⌥"), (.shift, "⇧"), (.command, "⌘"),
    ]
    return modifiers.compactMap { flags.contains($0.0) ? $0.1 : nil } + [display]
  }
}
final class Palette: Surface, NSSearchFieldDelegate, NSTableViewDataSource, NSTableViewDelegate {
  let field = LiteralSearchField()
  let scroll = OverlayScroll()
  let empty = NSTextField(labelWithString: "No matches")
  let table = NSTableView()
  private var s: Style
  struct Level {
    let prompt: String
    let commands: [Command]
    var empty = "No matching results."
    var liveCommands: (() -> [Command])?
  }
  private var root: Level
  private var levels: [(view: Level, query: String, selection: Int)] = []
  private let back = ActionButton()
  private let footer = OverlayFooter()
  private(set) var hints = [OverlayFooter.Hint]()
  private let well = Surface()
  private let glass = NSImageView()
  private var backdrop: PaletteBackdrop?
  private var placed = false
  var centered = false
  var returnToParent: (() -> Void)?
  private var level: Level { levels.last?.view ?? root }
  private var showsBack: Bool { !levels.isEmpty || returnToParent != nil }
  var choices: [Command]
  var dismiss: (() -> Void)?
  var search: ((String) -> Void)?
  /// Commands that only a search shows.
  var more = [Command]()
  var servers = [TerminalDiscoveredServer]() {
    didSet {
      guard level.liveCommands != nil else { return }
      let title = choices.indices.contains(table.selectedRow) ? choices[table.selectedRow].title : nil
      filter()
      if let title, let row = choices.firstIndex(where: { $0.title == title }) { select(row) }
    }
  }
  var serverTask: Task<Void, Never>?
  func further(_ query: String) -> [Command] { Self.matching(more, query) }
  var used: ((Command) -> Void)?
  var paneChanged: (() -> Void)?

  func replaceCommands(_ commands: [Command], more: [Command]) {
    root = Level(prompt: root.prompt, commands: commands)
    self.more = more
    if levels.isEmpty { search?(field.stringValue) }
  }
  var changeShortcut: ((Command, String) async -> (keys: String?, problem: String?))?
  private(set) var recording: Int?
  private var keyNotes = [String: String]()
  private lazy var recorder = PaletteRecorder { [weak self] event in self?.recorded(event) }
  var canChangeShortcut: ((Command) -> Bool)?
  var dropChat: ((String, NSPoint) -> Bool)?
  var searchTask: Task<Void, Never>?
  var archive: Task<[SavedChat], Never>?
  init(_ s: Style, _ commands: [Command], _ prompt: String) {
    self.s = s
    root = Level(prompt: prompt, commands: commands)
    choices = commands
    super.init(frame: .zero)
    Overlay.paint(self, s)
    let prompt = NativeStrings.text(prompt)
    field.focusRingType = .none
    field.isBezeled = false
    field.drawsBackground = false
    (field.cell as? NSSearchFieldCell)?.searchButtonCell = nil
    field.delegate = self
    field.placeholderString = prompt
    field.setAccessibilityLabel(prompt)
    glass.image = s.symbol("magnifyingglass", size: 13)
    glass.setAccessibilityElement(false)
    styleField()
    table.focusRingType = .none
    table.headerView = nil
    table.style = .plain
    table.backgroundColor = .clear
    table.selectionHighlightStyle = .none
    table.intercellSpacing = .zero
    table.rowHeight = Overlay.rowHeight(s)
    table.addTableColumn(NSTableColumn(identifier: .init("Results")))
    table.columnAutoresizingStyle = .lastColumnOnlyAutoresizingStyle
    table.delegate = self
    table.dataSource = self
    table.target = self
    table.action = #selector(performSelection)
    table.setDraggingSourceOperationMask(.copy, forLocal: true)
    scroll.drawsBackground = false
    scroll.documentView = table
    scroll.hasVerticalScroller = true
    scroll.scrollerStyle = .overlay
    back.title = ""
    back.imagePosition = .imageOnly
    back.image = NSImage(systemSymbolName: "chevron.left", accessibilityDescription: nil)
    back.setAccessibilityLabel(NativeStrings.text("Back"))
    back.isBordered = false
    back.target = back
    back.action = #selector(ActionButton.invoke)
    back.run = { [weak self] in self?.escape() }
    empty.textColor = s.overlayMuted
    empty.font = s.font(-1)
    empty.alignment = .center
    subviews = [well, glass, back, field, scroll, empty, footer]
    filter()
  }
  required init?(coder: NSCoder) { fatalError() }
  private func styleField() {
    well.paint(s.text.withAlphaComponent(0.08), s.corner(9))
    glass.contentTintColor = s.overlayMuted
    back.contentTintColor = s.overlayMuted
    field.font = s.font(-1)
    field.textColor = s.text
  }
  override func performKeyEquivalent(with event: NSEvent) -> Bool {
    if event.type == .keyDown, event.modifierFlags.intersection([.command, .shift, .option, .control]) == .command,
      let number = event.charactersIgnoringModifiers.flatMap(Int.init), (1...9).contains(number) {
      guard choices.indices.contains(number - 1) else { return true }
      select(number - 1)
      performSelection()
      return true
    }
    return super.performKeyEquivalent(with: event)
  }
  override func updateTrackingAreas() {
    super.updateTrackingAreas()
    trackingAreas.filter { $0.owner === self }.forEach(removeTrackingArea)
    addTrackingArea(NSTrackingArea(rect: .zero, options: [.activeInKeyWindow, .inVisibleRect, .mouseMoved], owner: self))
  }
  override func mouseMoved(with event: NSEvent) {
    let point = scroll.convert(event.locationInWindow, from: nil)
    guard scroll.bounds.contains(point) else { return }
    let row = table.row(at: table.convert(event.locationInWindow, from: nil))
    if row >= 0, row != table.selectedRow {
      table.selectRowIndexes(IndexSet(integer: row), byExtendingSelection: false)
    }
  }
  override func viewDidMoveToSuperview() {
    super.viewDidMoveToSuperview()
    if let backdrop { Motion.leave(backdrop) }
    backdrop = nil
    guard let parent = superview else { return }
    let shade = PaletteBackdrop(frame: parent.bounds)
    shade.autoresizingMask = [.width, .height]
    shade.dismiss = { [weak self] in self?.dismiss?() }
    shade.drop = { [weak self] id, point in self?.dropChat?(id, point) == true }
    shade.registerForDraggedTypes([PaletteBackdrop.chatType])
    parent.addSubview(shade, positioned: .below, relativeTo: self)
    backdrop = shade
  }
  func place(in workspace: Surface, width: CGFloat, leading: CGFloat) {
    let space = Overlay.listSpace(in: workspace.bounds)
    var rows: CGFloat = 0
    for index in choices.indices {
      guard rows + rowHeight(index) <= space else { break }
      rows += rowHeight(index)
    }
    rows = max(44, rows)
    let area = Overlay.frame(Overlay.listTop + rows + Overlay.footer, in: workspace.bounds)
    workspace.put(self, area.minX, area.minY, area.width, area.height)
    guard !placed else { return }
    placed = true
    Overlay.open(self)
  }

  override func layout() {
    super.layout()
    let edge = Overlay.inset
    put(well, edge, edge, bounds.width - edge * 2, Overlay.field)
    back.isHidden = !showsBack
    glass.isHidden = showsBack
    put(back, edge + 2, edge + 3, 26, 26)
    put(glass, edge + 9, edge + 8, 16, 16)
    let height = ceil(field.intrinsicContentSize.height)
    put(field, edge + 31, edge + floor((Overlay.field - height) / 2), bounds.width - edge * 2 - 38, height)
    put(scroll, edge, Overlay.listTop, bounds.width - edge * 2,
      max(0, bounds.height - Overlay.listTop - Overlay.footer))
    scroll.tile()
    if let column = table.tableColumns.first, column.width != scroll.contentSize.width {
      column.width = scroll.contentSize.width
      table.reloadData()
    }
    put(empty, 10, Overlay.listTop + 10, bounds.width - 20, 20)
    put(footer, 0, bounds.height - Overlay.footer, bounds.width, Overlay.footer)
    showHints()
  }
  private func showHints() {
    var hints = [OverlayFooter.Hint]()
    if let item = selectedCommand, canChangeShortcut?(item) == true {
      hints.append(.init(label: "Change shortcut", keys: "⌘↩") { [weak self] in self?.editShortcut() })
    }
    if !choices.isEmpty {
      hints.append(.init(label: "Navigate", keys: "↑↓"))
      hints.append(.init(label: "Open", keys: "↩") { [weak self] in self?.performSelection() })
    }
    hints.append(.init(label: showsBack ? "Back" : "Close", keys: "esc") { [weak self] in self?.escape() })
    self.hints = hints
    footer.show(hints, style: s)
  }
  private var selectedCommand: Command? {
    choices.indices.contains(table.selectedRow) ? choices[table.selectedRow] : nil
  }
  private func editShortcut() {
    guard let item = selectedCommand, canChangeShortcut?(item) == true else { return }
    if recorder.superview == nil { addSubview(recorder) }
    recording = table.selectedRow
    keyNotes[item.title] = NativeStrings.text("Press shortcut")
    refreshKeys()
    window?.makeFirstResponder(recorder)
  }

  func recorded(_ event: NSEvent?) {
    guard let recording, choices.indices.contains(recording) else { return }
    let item = choices[recording]
    if let event, event.keyCode != 53 || !event.modifierFlags.isDisjoint(with: [.command, .control, .option, .shift]) {
      guard let key = KeyboardRecorder.recorded(event) else { return }
      finishRecording(item, note: NativeStrings.text("Saving"))
      Task { [weak self] in
        guard let result = await self?.changeShortcut?(item, key) else { return }
        self?.keyNotes[item.title] = result.keys ?? result.problem
        self?.refreshKeys()
      }
    } else { finishRecording(item, note: nil) }
  }

  private func finishRecording(_ item: Command, note: String?) {
    recording = nil
    keyNotes[item.title] = note
    refreshKeys()
    window?.makeFirstResponder(field)
  }

  private func refreshKeys() {
    let row = table.selectedRow
    guard row >= 0 else { return }
    table.reloadData(forRowIndexes: [row], columnIndexes: [0])
    showHints()
  }
  private func startsGroup(_ row: Int) -> Bool {
    row == 0 || choices[row - 1].group != choices[row].group
  }
  private func rowHeight(_ row: Int) -> CGFloat {
    table.rowHeight + headerHeight(row)
  }
  private func headerHeight(_ row: Int) -> CGFloat { startsGroup(row) && !choices[row].group.isEmpty ? Overlay.section : 0 }
  func tableView(_ tableView: NSTableView, heightOfRow row: Int) -> CGFloat { rowHeight(row) }
  func apply(_ style: Style) {
    s = style
    Overlay.paint(self, s)
    superview?.needsLayout = true
    styleField()
    empty.textColor = s.overlayMuted
    empty.font = s.font(-1)
    table.rowHeight = Overlay.rowHeight(s)
    needsLayout = true
    let row = table.selectedRow
    table.reloadData()
    select(row)
  }
  deinit {
    searchTask?.cancel()
    serverTask?.cancel()
    archive?.cancel()
  }
  func controlTextDidChange(_ obj: Notification) {
    if levels.isEmpty, let search { search(field.stringValue) } else { filter() }
  }
  func showResults(_ results: [Command], empty message: String = "No matches") {
    choices = results
    empty.stringValue = NativeStrings.text(message)
    empty.isHidden = !results.isEmpty
    needsLayout = true
    superview?.needsLayout = true
    table.reloadData()
    select(0)
    table.setAccessibilityLabel(results.isEmpty ? message : "Search results")
  }
  func append(_ results: [Command], empty message: String) {
    let row = table.selectedRow, place = scroll.contentView.bounds.origin
    choices += results
    empty.stringValue = NativeStrings.text(message)
    empty.isHidden = !choices.isEmpty
    needsLayout = true
    superview?.needsLayout = true
    table.reloadData()
    if row >= 0 { table.selectRowIndexes(IndexSet(integer: row), byExtendingSelection: false) } else { select(0) }
    scroll.contentView.scroll(to: place)
    scroll.reflectScrolledClipView(scroll.contentView)
    table.setAccessibilityLabel(choices.isEmpty ? message : "Search results")
  }
  var values: [Command] { root.commands.filter { !$0.valueName.isEmpty } }
  func matching(_ query: String) -> [Command] {
    Self.matching(level.liveCommands?() ?? level.commands, query)
  }
  private static func matching(_ commands: [Command], _ query: String) -> [Command] {
    commands.filter { item in
      PaletteMatch.rank(item.title, query, also: [item.group, item.subtitle, item.searchTerms, NativeStrings.text(item.title), NativeStrings.text(item.group)]) != nil
    }
  }

  static func values(_ commands: [Command], matching query: String) -> [Command] {
    let terms = query.split(whereSeparator: \.isWhitespace).map(String.init)
    guard query.count >= 2 else { return [] }
    return commands.filter { !$0.valueName.isEmpty }.flatMap { parent -> [Command] in
      (parent.next?().commands ?? []).compactMap { value in
        let title = NativeStrings.text(parent.valueName) + ": " + NativeStrings.text(value.title)
        guard PaletteMatch.rank(title, query) != nil,
          terms.contains(where: { (PaletteMatch.rank(NativeStrings.text(value.title), $0) ?? PaletteMatch.last) < 3 }) else { return nil }
        var match = Command(parent.group, title, icon: value.icon, subtitle: value.subtitle, checked: value.checked, image: value.image, value.run)
        match.writeBlock = value.writeBlock ?? parent.writeBlock
        return match
      }
    }
  }

  static func ranked(_ commands: [Command], for query: String) -> [Command] {
    guard !query.allSatisfy(\.isWhitespace) else { return commands }
    var groups = [(name: String, best: Int, rows: [(rank: Int, item: Command)])]()
    for item in commands {
      let also = [item.group, item.subtitle, item.searchTerms]
      let rank = min(PaletteMatch.rank(item.title, query, also: also) ?? PaletteMatch.last,
        PaletteMatch.rank(NativeStrings.text(item.title), query, also: also) ?? PaletteMatch.last)
      if let index = groups.firstIndex(where: { $0.name == item.group }) {
        groups[index].best = min(groups[index].best, rank)
        groups[index].rows.append((rank, item))
      } else { groups.append((item.group, rank, [(rank, item)])) }
    }
    if let actions = groups.first(where: { $0.name == "Actions" })?.best,
      let settings = groups.firstIndex(where: { $0.name == "Settings" }) {
      groups[settings].best = max(groups[settings].best, actions)
      groups.append(groups.remove(at: settings))
    }
    func sorted<T>(_ rows: [T], _ rank: (T) -> Int) -> [T] {
      rows.enumerated().sorted { (rank($0.element), $0.offset) < (rank($1.element), $1.offset) }.map(\.element)
    }
    return sorted(groups) { $0.best }.flatMap { sorted($0.rows) { $0.rank }.map(\.item) }
  }

  func filter() {
    showResults(Self.ranked(matching(field.stringValue), for: field.stringValue), empty: level.empty)
  }
  private func changeLevel(query: String = "", selected: Int = 0) {
    field.stringValue = query
    field.placeholderString = NativeStrings.text(level.prompt)
    field.setAccessibilityLabel(NativeStrings.text(level.prompt))
    if levels.isEmpty, let search { search(query) } else { filter() }
    select(selected)
    window?.makeFirstResponder(field)
  }
  func returnToStart() -> Bool {
    guard !levels.isEmpty else { return false }
    serverTask?.cancel()
    levels = []
    changeLevel()
    return true
  }
  func escape() {
    if let previous = levels.popLast() {
      if previous.view.liveCommands != nil { serverTask?.cancel() }
      changeLevel(query: previous.query, selected: previous.selection)
    } else if let returnToParent {
      returnToParent()
    } else {
      dismiss?()
    }
  }
  func select(_ i: Int) {
    guard !choices.isEmpty else { return }
    let index = min(max(0, i), choices.count - 1)
    table.selectRowIndexes(IndexSet(integer: index), byExtendingSelection: false)
    table.scrollRowToVisible(index)
    if index == 0 { table.scroll(.zero) }
  }
  func tableViewSelectionDidChange(_ notification: Notification) {
    let rows = table.rows(in: table.visibleRect)
    for i in rows.location..<NSMaxRange(rows) {
      (table.view(atColumn: 0, row: i, makeIfNecessary: false) as? PaletteCell)?.row.chosen = i == table.selectedRow
    }
    showHints()
  }
  func control(_ control: NSControl, textView: NSTextView, doCommandBy selector: Selector) -> Bool {
    switch selector {
    case #selector(moveDown(_:)): select(table.selectedRow + 1)
    case #selector(moveUp(_:)): select(table.selectedRow - 1)
    case #selector(insertNewline(_:)):
      if NSApp.currentEvent?.modifierFlags.contains(.command) == true { editShortcut() } else { performSelection() }
    case #selector(cancelOperation(_:)): escape()
    default: return false
    }
    return true
  }
  @objc func performSelection() {
    guard choices.indices.contains(table.selectedRow) else { return }
    let item = choices[table.selectedRow]
    guard item.writeBlock?() == nil else { return }
    if let next = item.next {
      searchTask?.cancel()
      levels.append((next(), field.stringValue, table.selectedRow))
      changeLevel()
    } else {
      used?(item)
      if !item.replacesPalette { dismiss?() }
      item.run()
    }
  }
  func numberOfRows(in tableView: NSTableView) -> Int { choices.count }
  func tableView(_ tableView: NSTableView, pasteboardWriterForRow row: Int) -> NSPasteboardWriting? {
    guard centered, dropChat != nil, let chat = choices[row].chatID else { return nil }
    let item = NSPasteboardItem()
    item.setString(chat, forType: PaletteBackdrop.chatType)
    return item
  }

  func tableView(_ tableView: NSTableView, draggingSession session: NSDraggingSession,
    willBeginAt screenPoint: NSPoint, forRowIndexes rowIndexes: IndexSet
  ) {
    alphaValue = 0.15
  }

  func tableView(_ tableView: NSTableView, draggingSession session: NSDraggingSession,
    endedAt screenPoint: NSPoint, operation: NSDragOperation
  ) {
    alphaValue = 1
    (tableView.window?.contentView as? Workspace)?.rowDragEnded(session.draggingPasteboard, at: screenPoint, operation)
  }

  func tableView(_ tableView: NSTableView, viewFor tableColumn: NSTableColumn?, row: Int) -> NSView?
  {
    let command = choices[row]
    let reason = command.writeBlock?()
    let line = OverlayRow(NativeStrings.text(command.title), detail: reason ?? NativeStrings.text(command.subtitle),
      symbol: command.icon.isEmpty ? "arrow.turn.down.right" : command.icon, image: command.image, keys: keyNotes[command.title] ?? command.shortcut,
      trailing: command.next == nil ? command.checked ? "checkmark" : nil : "chevron.right", style: s,
      aside: command.chatID != nil)
    line.dimmed = reason != nil
    line.emphasize(field.stringValue)
    line.chosen = row == table.selectedRow
    let cell = PaletteCell(line, header: headerHeight(row))
    if cell.header > 0 {
      let heading = s.label(NativeStrings.text(command.group), -3, s.overlayMuted, .medium)
      cell.put(heading, 9, cell.header - 19, (tableColumn?.width ?? 300) - 18, 16)
    }
    return cell
  }
}

private final class PaletteRecorder: NSView {
  private let take: (NSEvent?) -> Void
  init(_ take: @escaping (NSEvent?) -> Void) {
    self.take = take
    super.init(frame: .zero)
    setAccessibilityElement(true)
    setAccessibilityLabel(NativeStrings.text("Press shortcut"))
  }
  required init?(coder: NSCoder) { fatalError() }
  override var acceptsFirstResponder: Bool { true }
  override func keyDown(with event: NSEvent) { take(event) }
  override func performKeyEquivalent(with event: NSEvent) -> Bool {
    guard window?.firstResponder === self else { return false }
    take(event)
    return true
  }
  override func resignFirstResponder() -> Bool {
    take(nil)
    return super.resignFirstResponder()
  }
}

private final class PaletteCell: Surface {
  let row: OverlayRow
  let header: CGFloat
  init(_ row: OverlayRow, header: CGFloat) {
    self.row = row
    self.header = header
    super.init(frame: .zero)
    addSubview(row)
  }
  required init?(coder: NSCoder) { fatalError() }
  override func layout() {
    super.layout()
    put(row, 0, header, bounds.width, bounds.height - header)
  }
}

final class PaletteBackdrop: Surface {
  static let chatType = NSPasteboard.PasteboardType("com.foxapp.palette-chat")
  var dismiss: (() -> Void)?
  var drop: ((String, NSPoint) -> Bool)?
  override func mouseDown(with event: NSEvent) { dismiss?() }
  private var workspace: Workspace? {
    sequence(first: self as NSView, next: \.superview).lazy.compactMap { $0 as? Workspace }.first
  }
  override func draggingEntered(_ sender: NSDraggingInfo) -> NSDragOperation {
    guard sender.draggingSource is NSTableView else { return [] }
    return workspace?.draggingEntered(sender) ?? .copy
  }
  override func draggingUpdated(_ sender: NSDraggingInfo) -> NSDragOperation {
    guard sender.draggingSource is NSTableView else { return [] }
    return workspace?.draggingUpdated(sender) ?? .copy
  }
  override func draggingExited(_ sender: NSDraggingInfo?) { workspace?.draggingExited(sender) }
  override func performDragOperation(_ sender: NSDraggingInfo) -> Bool {
    guard sender.draggingSource is NSTableView, let window,
      let chat = sender.draggingPasteboard.string(forType: Self.chatType) else { return false }
    if let workspace, workspace.dragSession != nil { return workspace.performDragOperation(sender) }
    return drop?(chat, window.convertPoint(toScreen: sender.draggingLocation)) == true
  }
}
