import AppKit

@MainActor struct Command {
  let group, title, key: String
  let flags: NSEvent.ModifierFlags
  let icon, subtitle, searchTerms: String
  let chatID: String?
  let next: (() -> Palette.Level)?
  var checked = false
  let run: () -> Void
  init(
    _ group: String, _ title: String, _ key: String = "", _ flags: NSEvent.ModifierFlags = .command,
    icon: String = "", subtitle: String = "", searchTerms: String = "", chatID: String? = nil, checked: Bool = false,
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
    next = nil
    self.run = run
  }
  init(
    _ group: String, _ title: String, icon: String = "", subtitle: String = "", searchTerms: String = "",
    next: @escaping () -> Palette.Level
  ) {
    self.group = group
    self.title = title
    self.icon = icon
    self.subtitle = subtitle
    self.searchTerms = searchTerms
    self.next = next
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
  }
  private let root: Level
  private var levels: [(view: Level, query: String, selection: Int)] = []
  private let back = ActionButton()
  private let footer = OverlayFooter()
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
  var used: ((Command) -> Void)?
  var changeShortcut: ((Command) -> Void)?
  var canChangeShortcut: ((Command) -> Bool)?
  var dropChat: ((String, NSPoint) -> Bool)?
  var searchTask: Task<Void, Never>?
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
      hints.append(.init(label: "Open", keys: "↩") { [weak self] in self?.performSelection() })
    }
    footer.show(hints, style: s)
  }
  private var selectedCommand: Command? {
    choices.indices.contains(table.selectedRow) ? choices[table.selectedRow] : nil
  }
  private func editShortcut() {
    guard let item = selectedCommand, canChangeShortcut?(item) == true else { return }
    dismiss?()
    changeShortcut?(item)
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
  deinit { searchTask?.cancel() }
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
  func matching(_ query: String) -> [Command] {
    let terms = query.split(whereSeparator: \.isWhitespace)
    return level.commands.filter { item in
      let index = [item.title, item.group, item.subtitle, item.searchTerms].joined(separator: " ")
      return terms.allSatisfy { index.localizedStandardContains(String($0)) }
    }
  }
  static func ranked(_ commands: [Command], for query: String) -> [Command] {
    let query = query.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !query.isEmpty else { return commands }
    let options: String.CompareOptions = [.caseInsensitive, .diacriticInsensitive]
    func rank(_ command: Command) -> Int {
      guard let match = command.title.range(of: query, options: options.union(.anchored)) else { return 2 }
      return match.upperBound == command.title.endIndex ? 0 : 1
    }
    let ranks = commands.map(rank)
    return (0...2).flatMap { rank in zip(commands, ranks).filter { $0.1 == rank }.map(\.0) }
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
  func escape() {
    if let previous = levels.popLast() {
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
    if let next = item.next {
      searchTask?.cancel()
      levels.append((next(), field.stringValue, table.selectedRow))
      changeLevel()
    } else {
      used?(item)
      dismiss?()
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
    let line = OverlayRow(NativeStrings.text(command.title), detail: NativeStrings.text(command.subtitle),
      symbol: command.icon.isEmpty ? "arrow.turn.down.right" : command.icon, keys: command.shortcut,
      trailing: command.next == nil ? command.checked ? "checkmark" : nil : "chevron.right", style: s,
      aside: command.chatID != nil)
    line.chosen = row == table.selectedRow
    let cell = PaletteCell(line, header: headerHeight(row))
    if cell.header > 0 {
      let heading = s.label(NativeStrings.text(command.group), -3, s.overlayMuted, .medium)
      cell.put(heading, 9, cell.header - 19, (tableColumn?.width ?? 300) - 18, 16)
    }
    return cell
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
