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
final class SourceList: NSScrollView, NSTableViewDataSource, NSTableViewDelegate {
  let table = NSTableView()
  struct Entry {
    let name: String
    var chat: Chat?
    var project: Project?
  }
  var entries = [Entry]()
  var choose: ((Chat) -> Void)?
  var opened = Set<String>()
  var shell = ShellState()
  var active: String?
  var s: Style
  init(_ s: Style) {
    self.s = s
    super.init(frame: .zero)
    drawsBackground = false
    hasVerticalScroller = true
    scrollerStyle = .overlay
    table.style = .sourceList
    table.selectionHighlightStyle = .none
    table.headerView = nil
    table.backgroundColor = .clear
    table.intercellSpacing = .zero
    let column = NSTableColumn(identifier: .init("Chats"))
    column.resizingMask = .autoresizingMask
    table.addTableColumn(column)
    table.columnAutoresizingStyle = .lastColumnOnlyAutoresizingStyle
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
    for state in ChatStatus.allCases {
      let rows = shell.chats.filter { $0.status == state }.sorted { $0.updatedAt > $1.updatedAt }
      entries.append(Entry(name: state.title + "   " + String(rows.count)))
      entries += rows.map { Entry(name: $0.title, chat: $0) }
    }
    entries.append(Entry(name: "Projects"))
    for p in shell.projects {
      entries.append(Entry(name: p.name, project: p))
      if opened.contains(p.id) {
        entries += shell.chats.filter { $0.projectID == p.id }.map {
          Entry(name: $0.title, chat: $0)
        }
      }
    }
    table.reloadData()
    if let i = entries.firstIndex(where: { $0.chat?.id == active && active != nil }) {
      table.selectRowIndexes(IndexSet(integer: i), byExtendingSelection: false)
    }
  }
  func numberOfRows(in tableView: NSTableView) -> Int { entries.count }
  func tableView(_ tableView: NSTableView, heightOfRow row: Int) -> CGFloat { max(31, s.size + 16) }
  func tableView(_ tableView: NSTableView, shouldSelectRow row: Int) -> Bool {
    return entries[row].chat != nil
  }
  func toggleProject(_ id: String) {
    opened.formSymmetricDifference([id])
    update(shell, active)
    if let i = entries.firstIndex(where: { $0.project?.id == id }) { table.scrollRowToVisible(i) }
  }
  func tableViewSelectionDidChange(_ notification: Notification) {
    let i = table.selectedRow
    if entries.indices.contains(i), let chat = entries[i].chat, chat.id != active { choose?(chat) }
  }
  func tableView(_ tableView: NSTableView, viewFor tableColumn: NSTableColumn?, row: Int) -> NSView?
  {
    let e = entries[row]
    let status = e.chat?.status
    let group = e.chat == nil && e.project == nil
    let cell = NSTableCellView(
      frame: NSRect(x: 0, y: 0, width: tableColumn?.width ?? 200, height: max(31, s.size + 16)))
    if let project = e.project {
      let expanded = opened.contains(project.id)
      let b = s.button("  " + project.name, expanded ? "folder.fill" : "folder") { [weak self] in
        self?.toggleProject(project.id)
      }
      b.imagePosition = .imageLeading
      b.alignment = .left
      b.setAccessibilityLabel((expanded ? "Collapse " : "Expand ") + project.name)
      b.autoresizingMask = [.width]
      cell.put(b, 4, 0, cell.frame.width - 8, cell.frame.height)
      return cell
    }
    if !group {
      let glyph = status?.symbol ?? "circle"
      let icon = NSImageView(
        image: NSImage(
          systemSymbolName: glyph, accessibilityDescription: status?.title ?? "Project")!)
      icon.contentTintColor = status?.tint(s) ?? s.accent
      cell.put(icon, 5, (cell.frame.height - 16) / 2, 16, 16)
    }
    if let chat = e.chat, chat.id == active {
      cell.paint(s.accent.withAlphaComponent(0.20), s.terminal ? 0 : 7)
    }
    let left: CGFloat = group ? 3 : 26
    let label = s.label(
      e.name, group ? -3 : -2, group ? s.muted : s.text,
      group || e.chat?.id == active ? .semibold : .regular)
    let para = NSMutableParagraphStyle()
    para.lineBreakMode = .byTruncatingTail
    label.attributedStringValue = NSAttributedString(
      string: e.name,
      attributes: [
        .font: label.font!, .foregroundColor: group ? s.muted : s.text, .paragraphStyle: para,
      ])
    label.sizeToFit()
    cell.put(
      label, left, floor((cell.frame.height - label.frame.height) / 2) - (group ? 4 : 0),
      cell.frame.width - left - 4, label.frame.height)
    label.autoresizingMask = [.width]
    cell.toolTip = e.name
    return cell
  }
}

final class DragHandle: Surface {
  var vertical = true
  var drag: ((CGFloat) -> Void)?
  override func resetCursorRects() {
    addCursorRect(bounds, cursor: vertical ? .resizeLeftRight : .resizeUpDown)
  }
  override func mouseDragged(with event: NSEvent) {
    if let p = superview?.convert(event.locationInWindow, from: nil) { drag?(vertical ? p.x : p.y) }
  }
  override func draw(_ dirtyRect: NSRect) {
    NSColor.separatorColor.setFill()
    (vertical
      ? NSRect(x: bounds.midX.rounded(), y: 0, width: 1, height: bounds.height)
      : NSRect(x: 0, y: bounds.midY.rounded(), width: bounds.width, height: 1)).fill()
  }
}

final class TabButton: NSButton {
  var move: ((CGFloat) -> Void)?
  var select: (() -> Void)?
  private var start: CGFloat = 0
  override func mouseDown(with event: NSEvent) { start = event.locationInWindow.x }
  override func mouseDragged(with event: NSEvent) { alphaValue = 0.6 }
  override func mouseUp(with event: NSEvent) {
    alphaValue = 1
    if abs(event.locationInWindow.x - start) > 5 {
      move?(superview!.convert(event.locationInWindow, from: nil).x)
    } else {
      select?()
    }
  }
  @objc func activateTab() { select?() }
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
  let back, go: ActionButton
  let empty: NSTextField
  var page: WKWebView?
  init(_ s: Style, _ initial: String = "") {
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
    back.run = { [weak self] in self?.page?.goBack() }
    if !initial.isEmpty { loadPage() }
  }
  required init?(coder: NSCoder) { fatalError() }
  @objc func loadPage() {
    guard let url = webAddress(address.stringValue) else {
      empty.stringValue = "Use an HTTP or HTTPS address"
      empty.isHidden = false
      page?.isHidden = true
      return
    }
    if page == nil {
      page = WKWebView()
      needsLayout = true
    }
    empty.isHidden = true
    page?.isHidden = false
    page?.load(URLRequest(url: url))
  }
  override func layout() {
    super.layout()
    put(back, 6, 7, 26, 26)
    put(address, 36, 8, bounds.width - 72, 24)
    put(go, bounds.width - 32, 7, 26, 26)
    put(empty, 10, bounds.midY, bounds.width - 20, 24)
    if let page { put(page, 0, 40, bounds.width, bounds.height - 40) }
  }
}

final class TerminalPreview: Surface {
  let console = NSTextField(wrappingLabelWithString: "")
  let caption: NSTextField
  let session: any TerminalSession
  private var watch: Task<Void, Never>?
  init(_ s: Style, _ server: any FoxServer, _ id: String, live: Bool) {
    session = server.terminal(TerminalRef(chatID: id), size: TerminalSize(cols: 80, rows: 24))
    caption = s.label("Read-only terminal preview", -3, s.muted)
    super.init(frame: .zero)
    paint(s.canvas)
    console.font = s.font(-1, mono: true)
    console.textColor = s.text
    console.isSelectable = true
    console.setAccessibilityLabel("Terminal output")
    if live {
      watch = Task { [weak self, session] in
        do {
          for try await event in session.events() {
            guard !Task.isCancelled else { return }
            self?.receive(event)
          }
        } catch { self?.caption.stringValue = error.localizedDescription }
      }
    }
  }
  required init?(coder: NSCoder) { fatalError() }
  deinit { watch?.cancel() }
  func receive(_ event: TerminalEvent) {
    switch event {
    case .snapshot(let data), .output(let data):
      let text = String(decoding: data, as: UTF8.self).replacingOccurrences(
        of: "\u{1b}\\[[0-9;]*m", with: "", options: .regularExpression)
      if case .snapshot = event {
        console.stringValue = text
      } else {
        console.stringValue = String((console.stringValue + text).suffix(8192))
      }
    case .title(let value): caption.stringValue = value + "  ·  Read-only preview"
    case .exit(let code): caption.stringValue = "Exited with status " + String(code)
    }
  }
  override func layout() {
    super.layout()
    put(console, 16, 14, bounds.width - 32, bounds.height - 50)
    put(caption, 16, bounds.height - 30, bounds.width - 32, 22)
  }
}
