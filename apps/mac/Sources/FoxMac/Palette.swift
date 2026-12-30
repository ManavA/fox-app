import AppKit

@MainActor struct Command {
  let group, title, key: String
  let flags: NSEvent.ModifierFlags
  let run: () -> Void
  init(
    _ group: String, _ title: String, _ key: String = "", _ flags: NSEvent.ModifierFlags = .command,
    _ run: @escaping () -> Void
  ) {
    self.group = group
    self.title = title
    self.key = key
    self.flags = flags
    self.run = run
  }
  var menuKey: String {
    guard flags.contains(.shift) else { return key }
    switch key {
    case "[": return "{"
    case "]": return "}"
    default: return key.uppercased()
    }
  }
  var shortcut: String {
    guard !key.isEmpty else { return "" }
    let display = switch key {
    case String(UnicodeScalar(NSUpArrowFunctionKey)!): "↑"
    case String(UnicodeScalar(NSDownArrowFunctionKey)!): "↓"
    case String(UnicodeScalar(NSF6FunctionKey)!): "F6"
    case "\r": "↩"
    case "\u{1b}": "Esc"
    default: key.uppercased()
    }
    return (flags.contains(.control) ? "⌃" : "") + (flags.contains(.option) ? "⌥" : "")
      + (flags.contains(.shift) ? "⇧" : "") + (flags.contains(.command) ? "⌘" : "") + display
  }
}
final class Palette: Surface, NSSearchFieldDelegate, NSTableViewDataSource, NSTableViewDelegate {
  let field = NSSearchField()
  let scroll = OverlayScroll()
  let empty = NSTextField(labelWithString: "No matches")
  let table = NSTableView()
  private var s: Style
  let all: [Command]
  var choices: [Command]
  var dismiss: (() -> Void)?
  var search: ((String) -> Void)?
  var searchTask: Task<Void, Never>?
  init(_ s: Style, _ commands: [Command], _ prompt: String) {
    self.s = s
    all = commands
    choices = commands
    super.init(frame: .zero)
    paint(s.panel, 14, s.line)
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
    scroll.drawsBackground = false
    scroll.documentView = table
    scroll.hasVerticalScroller = true
    scroll.scrollerStyle = .overlay
    NotificationCenter.default.addObserver(
      self, selector: #selector(alignScrolledRows), name: NSScrollView.didEndLiveScrollNotification,
      object: scroll)
    empty.textColor = s.muted
    empty.alignment = .center
    filter()
  }
  required init?(coder: NSCoder) { fatalError() }
  func height(fitting space: CGFloat) -> CGFloat {
    let rows = max(0, min(9, choices.count, Int(floor((space - 68) / table.rowHeight))))
    return 68 + (choices.isEmpty ? 28 : CGFloat(rows) * table.rowHeight)
  }
  override func layout() {
    super.layout()
    put(field, 12, 12, bounds.width - 24, 34)
    put(scroll, 10, 56, bounds.width - 20, bounds.height - 68)
    put(empty, 10, 68, bounds.width - 20, 24)
  }
  @objc private func alignScrolledRows() {
    let clip = scroll.contentView
    let origin = clip.bounds.origin
    let height = table.rowHeight
    clip.scroll(to: NSPoint(x: origin.x, y: (origin.y / height).rounded() * height))
    scroll.reflectScrolledClipView(clip)
  }
  func apply(_ style: Style) {
    s = style
    paint(s.panel, 14, s.line)
    superview?.needsLayout = true
    field.font = s.font()
    empty.textColor = s.muted
    table.rowHeight = max(31, s.size + 16)
    let row = table.selectedRow
    table.reloadData()
    select(row)
  }
  deinit { searchTask?.cancel() }
  func controlTextDidChange(_ obj: Notification) {
    if let search { search(field.stringValue) } else { filter() }
  }
  func showResults(_ results: [Command], empty message: String = "No matches") {
    choices = results
    empty.stringValue = message
    empty.isHidden = !results.isEmpty
    superview?.needsLayout = true
    table.reloadData()
    select(0)
    table.setAccessibilityLabel(results.isEmpty ? message : "Search results")
  }
  func filter() {
    superview?.needsLayout = true
    choices = all.filter {
      field.stringValue.isEmpty
        || ($0.title + " " + $0.group).localizedCaseInsensitiveContains(field.stringValue)
    }
    showResults(choices)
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
      table.view(atColumn: 0, row: i, makeIfNecessary: false)?.paint(
        i == table.selectedRow ? s.sidebarSelected : .clear, 6)
    }
  }
  func control(_ control: NSControl, textView: NSTextView, doCommandBy selector: Selector) -> Bool {
    switch selector {
    case #selector(moveDown(_:)): select(table.selectedRow + 1)
    case #selector(moveUp(_:)): select(table.selectedRow - 1)
    case #selector(insertNewline(_:)): performSelection()
    case #selector(cancelOperation(_:)): dismiss?()
    default: return false
    }
    return true
  }
  @objc func performSelection() {
    guard choices.indices.contains(table.selectedRow) else { return }
    let item = choices[table.selectedRow]
    dismiss?()
    item.run()
  }
  func numberOfRows(in tableView: NSTableView) -> Int { choices.count }
  func tableView(_ tableView: NSTableView, viewFor tableColumn: NSTableColumn?, row: Int) -> NSView?
  {
    let c = choices[row]
    let cell = Surface(
      frame: NSRect(x: 0, y: 0, width: tableColumn?.width ?? 300, height: table.rowHeight))
    if row == table.selectedRow { cell.paint(s.sidebarSelected, 6) }
    let label = s.label(c.title, -1)
    label.autoresizingMask = [.width]
    let detail = s.label(c.shortcut.isEmpty ? c.group : c.shortcut, -2, s.muted)
    detail.alignment = .right
    detail.autoresizingMask = [.minXMargin]
    cell.put(label, 9, 6, cell.frame.width - 124, table.rowHeight - 6)
    cell.put(detail, cell.frame.width - 112, 6, 102, table.rowHeight - 6)
    return cell
  }
}
