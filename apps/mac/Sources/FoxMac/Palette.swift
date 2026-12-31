import AppKit

@MainActor struct Command {
  let group, title, key: String
  let flags: NSEvent.ModifierFlags
  let icon, subtitle, searchTerms: String
  let chatID: String?
  let next: (() -> Palette.Level)?
  let run: () -> Void
  init(
    _ group: String, _ title: String, _ key: String = "", _ flags: NSEvent.ModifierFlags = .command,
    icon: String = "", subtitle: String = "", searchTerms: String = "", chatID: String? = nil,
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
    next = nil
    self.run = run
  }
  init(
    _ group: String, _ title: String, icon: String = "", searchTerms: String = "",
    next: @escaping () -> Palette.Level
  ) {
    self.group = group
    self.title = title
    self.icon = icon
    self.searchTerms = searchTerms
    self.next = next
    chatID = nil
    key = ""
    flags = []
    subtitle = ""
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
  private let footer = Surface()
  private var backdrop: PaletteBackdrop?
  private var placed = false
  var centered = false
  var returnToParent: (() -> Void)?
  private var level: Level { levels.last?.view ?? root }
  private var showsBack: Bool { !levels.isEmpty || returnToParent != nil }
  var choices: [Command]
  var dismiss: (() -> Void)?
  var search: ((String) -> Void)?
  var dropChat: ((String, NSPoint) -> Bool)?
  var searchTask: Task<Void, Never>?
  init(_ s: Style, _ commands: [Command], _ prompt: String) {
    self.s = s
    root = Level(prompt: prompt, commands: commands)
    choices = commands
    super.init(frame: .zero)
    paint(s.menuSurface, s.corner(14), s.line)
    layer?.shadowColor = NSColor.black.cgColor
    layer?.shadowOpacity = 0.24
    layer?.shadowRadius = 20
    layer?.shadowOffset = CGSize(width: 0, height: -6)
    field.focusRingType = .none
    field.delegate = self
    field.placeholderString = prompt
    field.setAccessibilityLabel(prompt)
    field.font = s.font()
    field.controlSize = .large
    table.focusRingType = .none
    table.headerView = nil
    table.style = .plain
    table.backgroundColor = .clear
    table.selectionHighlightStyle = .none
    table.intercellSpacing = .zero
    table.rowHeight = max(31, s.size + 16)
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
    back.setAccessibilityLabel("Back")
    back.isBordered = false
    back.target = back
    back.action = #selector(ActionButton.invoke)
    back.run = { [weak self] in self?.escape() }
    empty.textColor = s.muted
    empty.alignment = .center
    subviews = [back, field, scroll, empty, footer]
    filter()
  }
  required init?(coder: NSCoder) { fatalError() }
  override func viewDidMoveToSuperview() {
    super.viewDidMoveToSuperview()
    if let backdrop { Motion.leave(backdrop) }
    backdrop = nil
    guard centered, let parent = superview else { return }
    let shade = PaletteBackdrop(frame: parent.bounds)
    shade.autoresizingMask = [.width, .height]
    shade.paint(s.canvas.withAlphaComponent(s.dark ? 0.22 : 0.16))
    shade.dismiss = { [weak self] in self?.dismiss?() }
    shade.drop = { [weak self] id, point in self?.dropChat?(id, point) == true }
    shade.registerForDraggedTypes([PaletteBackdrop.chatType])
    parent.addSubview(shade, positioned: .below, relativeTo: self)
    backdrop = shade
  }
  func place(in workspace: Surface, width: CGFloat, leading: CGFloat) {
    let height = height(fitting: min(workspace.bounds.height - 64, workspace.bounds.height * Self.share))
    let x = centered ? (workspace.bounds.width - width) / 2 : leading
    let most = min(workspace.bounds.height - 64, workspace.bounds.height * Self.share)
    let y = centered ? max(12, (workspace.bounds.height - most) / 2) : 52
    workspace.put(self, floor(x), floor(y), width, height)
    guard !placed else { return }
    placed = true
    Motion.pop(self)
    if let backdrop { Motion.fadeIn(backdrop) }
  }

  static let share: CGFloat = 0.6

  func height(fitting space: CGFloat) -> CGFloat {
    let chrome: CGFloat = 94
    var rows: CGFloat = 0
    for row in choices.indices {
      let next = rows + rowHeight(row)
      if chrome + next > space { break }
      rows = next
    }
    return max(0, min(space, chrome + max(32, rows)))
  }
  override func layout() {
    super.layout()
    let left: CGFloat = showsBack ? 40 : 14
    back.isHidden = !showsBack
    put(back, 8, 14, 26, 28)
    put(field, left, 13, bounds.width - left - 14, 32)
    let room = max(0, bounds.height - 94)
    put(scroll, 8, 54, bounds.width - 16, listHeight(fitting: room))
    scroll.tile()
    if let column = table.tableColumns.first, column.width != scroll.contentSize.width {
      column.width = scroll.contentSize.width
      table.reloadData()
    }
    put(empty, 10, 59, bounds.width - 20, 24)
    put(footer, 1, bounds.height - 38, bounds.width - 2, 37)
    footer.paint(s.sidebar, s.corner(7))
    footer.subviews = []
    var x: CGFloat = 13
    for (keys, label) in [(["↑", "↓"], "Navigate"), (["Enter"], "Select"),
      (["Esc"], showsBack ? "Back" : "Close")]
    {
      x = putKeys(keys, in: footer, from: x, y: 8)
      let view = s.label(label, -2, s.muted)
      let width = view.intrinsicContentSize.width
      footer.put(view, x + 2, 9, width + 4, 20)
      x += width + 17
    }
  }
  private func listHeight(fitting space: CGFloat) -> CGFloat {
    var height: CGFloat = 0
    for row in choices.indices {
      let bottom = table.rect(ofRow: row).maxY
      if bottom > space { return height > 0 ? height : space }
      height = bottom
    }
    return space
  }
  @discardableResult
  private func putKeys(_ keys: [String], in view: Surface, from left: CGFloat, y: CGFloat) -> CGFloat {
    var x = left
    for key in keys {
      let cap = s.label(key, -3, s.text, .medium)
      cap.alignment = .center
      let width = max(19, cap.intrinsicContentSize.width + 9)
      cap.paint(s.sidebarSelected, s.corner(4))
      view.put(cap, x, y, width, 20)
      x += width + 4
    }
    return x
  }
  private func startsGroup(_ row: Int) -> Bool {
    row == 0 || choices[row - 1].group != choices[row].group
  }
  private func rowHeight(_ row: Int) -> CGFloat {
    table.rowHeight + (choices[row].subtitle.isEmpty ? 0 : 16) + headerHeight(row)
  }
  private func headerHeight(_ row: Int) -> CGFloat { startsGroup(row) ? (row == 0 ? 23 : 33) : 0 }
  func tableView(_ tableView: NSTableView, heightOfRow row: Int) -> CGFloat { rowHeight(row) }
  func apply(_ style: Style) {
    s = style
    paint(s.menuSurface, s.corner(14), s.line)
    superview?.needsLayout = true
    field.font = s.font()
    empty.textColor = s.muted
    table.rowHeight = max(31, s.size + 16)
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
    empty.stringValue = message
    empty.isHidden = !results.isEmpty
    needsLayout = true
    superview?.needsLayout = true
    table.reloadData()
    select(0)
    table.setAccessibilityLabel(results.isEmpty ? message : "Search results")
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
    field.placeholderString = level.prompt
    field.setAccessibilityLabel(level.prompt)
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
  }
  func tableViewSelectionDidChange(_ notification: Notification) {
    let rows = table.rows(in: table.visibleRect)
    for i in rows.location..<NSMaxRange(rows) {
      table.view(atColumn: 0, row: i, makeIfNecessary: false)?.subviews.last?.paint(
        i == table.selectedRow ? s.sidebarSelected : .clear, s.corner(6))
    }
  }
  func control(_ control: NSControl, textView: NSTextView, doCommandBy selector: Selector) -> Bool {
    switch selector {
    case #selector(moveDown(_:)): select(table.selectedRow + 1)
    case #selector(moveUp(_:)): select(table.selectedRow - 1)
    case #selector(insertNewline(_:)): performSelection()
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
    let c = choices[row]
    let width = tableColumn?.width ?? 300
    let cell = Surface(frame: NSRect(x: 0, y: 0, width: width, height: rowHeight(row)))
    let header = headerHeight(row)
    if header > 0 {
      cell.put(s.label(c.group, -2, s.muted, .medium), 9, header - 21, width - 18, 19)
    }
    let content = Surface()
    let height = cell.bounds.height - header
    cell.put(content, 0, header, width, height)
    content.autoresizingMask = [.width]
    if row == table.selectedRow { content.paint(s.sidebarSelected, s.corner(6)) }
    let icon = NSImageView()
    icon.image = NSImage(
      systemSymbolName: c.icon.isEmpty ? "arrow.turn.down.right" : c.icon,
      accessibilityDescription: nil)
    icon.contentTintColor = s.muted
    content.put(icon, 9, floor((height - 15) / 2), 15, 15)
    let keys = c.shortcutKeys
    let reserve = keys.reduce(CGFloat.zero) { sum, key in
      sum + max(19, s.label(key, -3, s.text, .medium).intrinsicContentSize.width + 9) + 4
    } + (c.next == nil ? 0 : 18)
    let label = s.label(c.title, -1)
    label.lineBreakMode = .byTruncatingTail
    let left: CGFloat = 33
    let available = max(0, width - left - reserve - 12)
    label.toolTip = c.title
    let titleHeight = ceil(label.fittingSize.height)
    let subtitle = s.label(c.subtitle, -2, s.muted)
    let subtitleHeight = c.subtitle.isEmpty ? 0 : ceil(subtitle.fittingSize.height) + 2
    let top = floor((height - titleHeight - subtitleHeight) / 2)
    content.put(label, left, top, available, titleHeight)
    if !c.subtitle.isEmpty {
      subtitle.lineBreakMode = .byTruncatingTail
      content.put(subtitle, left, top + titleHeight + 2, available, subtitleHeight - 2)
    }
    putKeys(keys, in: content, from: width - reserve - 7, y: (height - 20) / 2)
    if c.next != nil {
      content.put(s.label("›", 0, s.muted), width - 18, (table.rowHeight - 20) / 2, 15, 20)
    }
    return cell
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
