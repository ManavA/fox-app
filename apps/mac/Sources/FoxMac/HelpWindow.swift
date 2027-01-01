import AppKit
import FoxKit

/// The user guide in its own window, so that it stays open beside the work it explains.
final class HelpWindow: NSWindow {
  let guide: HelpView

  init(_ style: Style, guide: HelpGuide = .shared) {
    self.guide = HelpView(style, guide: guide)
    super.init(contentRect: NSRect(x: 0, y: 0, width: 900, height: 660),
      styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
    title = NativeStrings.text("Help")
    isReleasedWhenClosed = false
    contentMinSize = NSSize(width: 460, height: 360)
    contentView = self.guide
    initialFirstResponder = self.guide.field
  }

  override func cancelOperation(_ sender: Any?) { performClose(nil) }

  override func performKeyEquivalent(with event: NSEvent) -> Bool {
    let flags = event.modifierFlags.intersection([.command, .control, .option, .shift])
    if flags == .command, event.charactersIgnoringModifiers == "f" { return makeFirstResponder(guide.field) }
    if flags == .command, event.charactersIgnoringModifiers == "[" { guide.back(); return true }
    return super.performKeyEquivalent(with: event)
  }
}

final class HelpView: Surface, NSTableViewDataSource, NSTableViewDelegate, NSSearchFieldDelegate, NSTextViewDelegate {
  enum Row: Equatable { case part(String), page(HelpGuide.Match) }

  let guide: HelpGuide
  let field = LiteralSearchField(centersSearchText: false)
  let table = NSTableView()
  let text = NSTextView()
  private let list = OverlayScroll()
  private lazy var reader = OverlayScroll.forText(text)
  private let edge = Surface()
  private let languageNote = NSTextField(labelWithString: "")
  private let empty: NSTextField
  private var style: Style
  private(set) var rows = [Row]()
  private(set) var page: HelpGuide.Page?
  private var visited = [String]()
  private var choosing = false
  private var sidebarWidth: CGFloat { min(250, floor(bounds.width * 0.36)) }

  init(_ style: Style, guide: HelpGuide) {
    self.style = style
    self.guide = guide
    empty = style.label("")
    super.init(frame: NSRect(x: 0, y: 0, width: 900, height: 660))
    field.placeholderString = NativeStrings.text("Search help")
    field.setAccessibilityLabel(NativeStrings.text("Search help"))
    field.delegate = self
    table.addTableColumn(NSTableColumn(identifier: .init("page")))
    table.headerView = nil
    table.columnAutoresizingStyle = .noColumnAutoresizing
    table.backgroundColor = .clear
    table.style = .plain
    table.intercellSpacing = .zero
    table.dataSource = self
    table.delegate = self
    table.setAccessibilityLabel(NativeStrings.text("Fox user guide"))
    list.documentView = table
    list.drawsBackground = false
    list.hasVerticalScroller = true
    text.isEditable = false
    text.drawsBackground = false
    text.textContainerInset = NSSize(width: 24, height: 22)
    text.delegate = self
    reader.drawsBackground = false
    empty.alignment = .center
    [list, field, edge, reader, empty, languageNote].forEach(addSubview)
    apply(style)
    find("")
    open("README")
  }

  required init?(coder: NSCoder) { fatalError() }

  func apply(_ style: Style) {
    self.style = style
    paint(style.canvas)
    edge.paint(style.windowLine)
    empty.textColor = style.muted
    empty.font = style.font(-1)
    field.font = style.font(-1)
    languageNote.stringValue = NativeStrings.text("The guide is in English.")
    languageNote.isHidden = NativeStrings.resolvedLanguage == "en"
    languageNote.font = style.font(-1)
    languageNote.textColor = style.muted
    table.reloadData()
    show()
    mark()
    needsLayout = true
  }

  func controlTextDidChange(_ note: Notification) { find(field.stringValue) }

  func control(_ control: NSControl, textView: NSTextView, doCommandBy selector: Selector) -> Bool {
    switch selector {
    case #selector(NSResponder.moveDown(_:)), #selector(NSResponder.moveUp(_:)):
      let down = selector == #selector(NSResponder.moveDown(_:))
      let places = rows.indices.filter { if case .page = rows[$0] { true } else { false } }
      let next = down ? places.first { $0 > table.selectedRow } : places.last { $0 < table.selectedRow }
      if let next { table.selectRowIndexes([next], byExtendingSelection: false); table.scrollRowToVisible(next) }
      return true
    case #selector(NSResponder.insertNewline(_:)):
      if case .page(let match) = rows.first(where: { if case .page = $0 { true } else { false } }), table.selectedRow < 0 {
        open(match.page.id)
      }
      return true
    case #selector(NSResponder.cancelOperation(_:)) where !field.stringValue.isEmpty:
      field.stringValue = ""
      find("")
      return true
    default: return false
    }
  }

  func find(_ query: String) {
    let words = query.trimmingCharacters(in: .whitespaces)
    if words.isEmpty {
      rows = []
      var part: String?
      for page in guide.pages {
        if let name = page.part, name != part { rows.append(.part(name)) }
        part = page.part ?? part
        rows.append(.page(.init(page: page, line: nil)))
      }
    } else {
      rows = guide.search(words).map(Row.page)
    }
    empty.stringValue = NativeStrings.text(guide.pages.isEmpty ? "The guide is missing in this copy of Fox." : "Nothing found")
    empty.isHidden = !rows.isEmpty
    table.reloadData()
    mark()
  }

  /// Opens a page, and the part of it that a link names.
  func open(_ id: String, section: String? = nil) {
    guard let next = guide.page(id) else { return }
    if let page, page.id != id { visited.append(page.id) }
    page = next
    show()
    mark()
    scroll(to: section)
  }

  func back() {
    guard let last = visited.popLast(), let previous = guide.page(last) else { return }
    page = previous
    show()
    mark()
    scroll(to: nil)
  }

  private func scroll(to section: String?) {
    layoutSubtreeIfNeeded()
    guard let section, let range = place(of: section), let manager = text.layoutManager, let container = text.textContainer else {
      text.scroll(.zero)
      return
    }
    manager.ensureLayout(for: container)
    let glyphs = manager.glyphRange(forCharacterRange: range, actualCharacterRange: nil)
    let top = manager.boundingRect(forGlyphRange: glyphs, in: container).minY + text.textContainerInset.height - 12
    text.scroll(NSPoint(x: 0, y: max(0, top)))
    text.setSelectedRange(NSRange(location: range.location, length: 0))
  }

  func place(of section: String) -> NSRange? {
    let whole = text.string as NSString
    var found: NSRange?
    whole.enumerateSubstrings(in: NSRange(location: 0, length: whole.length), options: .byParagraphs) { line, range, _, stop in
      if let line, HelpGuide.slug(line) == section { found = range; stop.pointee = true }
    }
    return found
  }

  private func mark() {
    choosing = true
    defer { choosing = false }
    guard let row = rows.firstIndex(where: { if case .page(let match) = $0 { match.page.id == page?.id } else { false } }) else {
      table.deselectAll(nil)
      return
    }
    table.selectRowIndexes([row], byExtendingSelection: false)
    table.scrollRowToVisible(row)
  }

  private func show() {
    guard let page else { return }
    text.linkTextAttributes = [.foregroundColor: style.accent, .cursor: NSCursor.pointingHand]
    text.selectedTextAttributes = [.backgroundColor: style.accent.withAlphaComponent(0.3)]
    text.textStorage?.setAttributedString(Self.words(page, guide: guide, style: style))
    text.setAccessibilityLabel(page.title)
  }

  private static let inside = "https://guide.invalid/"

  static func words(_ page: HelpGuide.Page, guide: HelpGuide, style: Style) -> NSAttributedString {
    let result = NSMutableAttributedString()
    var block = [String]()
    func flush() {
      guard block.contains(where: { !$0.isEmpty }) else { block = []; return }
      let source = block.joined(separator: "\n").replacing(/\]\(((?:\.\/)?[\w-]+\.md(?:#[^)]*)?|#[^)]*)\)/) { "](\(inside)?\($0.1))" }
      if result.length > 0 { result.append(NSAttributedString(string: "\n")) }
      result.append(style.rich(.page(source), asMarkdown: true))
      block = []
    }
    for line in page.text.components(separatedBy: "\n") {
      guard let match = line.firstMatch(of: /^!\[([^\]]*)\]\(\.\/([^)]+)\)$/) else { block.append(line); continue }
      flush()
      guard let picture = guide.folder.flatMap({ NSImage(contentsOf: $0.appending(path: String(match.2))) }) else { continue }
      let size = picture.size, scale = min(1, 560 / max(1, size.width))
      picture.size = NSSize(width: size.width * scale, height: size.height * scale)
      picture.accessibilityDescription = String(match.1)
      let attachment = NSTextAttachment()
      attachment.image = picture
      result.append(NSAttributedString(string: "\n"))
      let line = NSMutableAttributedString(attachment: attachment), space = NSMutableParagraphStyle()
      space.paragraphSpacingBefore = 12
      line.addAttribute(.paragraphStyle, value: space, range: NSRange(location: 0, length: line.length))
      result.append(line)
      result.append(NSAttributedString(string: "\n"))
    }
    flush()
    result.enumerateAttribute(.link, in: NSRange(location: 0, length: result.length)) { value, range, _ in
      let address = (value as? URL)?.absoluteString ?? value as? String ?? ""
      if address.hasPrefix(inside) {
        let link = String(address.dropFirst(inside.count + 1))
        result.removeAttribute(.toolTip, range: range)
        if let id = HelpGuide.target(link)?.page, guide.page(id) == nil {
          result.removeAttribute(.link, range: range)
          result.removeAttribute(.underlineStyle, range: range)
          result.addAttribute(.foregroundColor, value: style.text, range: range)
        } else {
          result.addAttribute(.link, value: link, range: range)
        }
      } else if webAddress(address) == nil {
        result.removeAttribute(.link, range: range)
      }
    }
    return result
  }

  func textView(_ textView: NSTextView, clickedOnLink link: Any, at index: Int) -> Bool {
    let address = (link as? URL)?.absoluteString ?? link as? String ?? ""
    if let target = HelpGuide.target(address) {
      open(target.page ?? page?.id ?? "README", section: target.section)
    } else if let url = webAddress(address) {
      Outside.open(url)
    }
    return true
  }

  func numberOfRows(in tableView: NSTableView) -> Int { rows.count }

  func tableView(_ tableView: NSTableView, heightOfRow row: Int) -> CGFloat {
    switch rows[row] {
    case .part: style.size + 18
    case .page(let match): match.line == nil ? style.size + 14 : 2 * style.size + 18
    }
  }

  func tableView(_ tableView: NSTableView, shouldSelectRow row: Int) -> Bool { if case .page = rows[row] { true } else { false } }

  func tableView(_ tableView: NSTableView, rowViewForRow row: Int) -> NSTableRowView? { HelpRow(style) }

  func tableView(_ tableView: NSTableView, viewFor tableColumn: NSTableColumn?, row: Int) -> NSView? {
    let view = Surface(), width = sidebarWidth, height = style.size + 6
    switch rows[row] {
    case .part(let name):
      let label = style.label(name, -2, style.muted, .semibold)
      view.put(label, 12, 10, width - 20, height)
      view.setAccessibilityLabel(name)
    case .page(let match):
      let label = style.label(match.page.title, -1)
      label.usesSingleLineMode = true
      label.lineBreakMode = .byTruncatingTail
      label.cell?.isScrollable = false
      label.cell?.truncatesLastVisibleLine = true
      label.toolTip = match.page.title
      view.put(label, 12, 4, width - 20, height)
      if let line = match.line { view.put(style.label(line, -2, style.muted), 12, 4 + height, width - 20, height) }
    }
    return view
  }

  func tableViewSelectionDidChange(_ notification: Notification) {
    guard !choosing, rows.indices.contains(table.selectedRow), case .page(let match) = rows[table.selectedRow],
      match.page.id != page?.id else { return }
    if let page { visited.append(page.id) }
    page = match.page
    show()
    scroll(to: nil)
  }

  override func layout() {
    super.layout()
    let side = sidebarWidth
    put(field, 10, 12, side - 20, 28)
    put(list, 0, 50, side, bounds.height - 50)
    if let column = table.tableColumns.first, column.width != side {
      column.width = side
      table.reloadData()
      mark()
    }
    put(edge, side, 0, 1, bounds.height)
    let width = bounds.width - side - 1
    let inset = max(24, (width - 720) / 2)
    let top: CGFloat = languageNote.isHidden ? 0 : 20
    put(languageNote, side + 1 + inset, 15, max(0, width - inset - 8), 20)
    put(reader, side + 1, top, width, bounds.height - top)
    text.textContainerInset.width = inset
    put(empty, 8, 66, side - 16, 40)
  }
}

private final class HelpRow: NSTableRowView {
  private let style: Style

  init(_ style: Style) {
    self.style = style
    super.init(frame: .zero)
  }

  required init?(coder: NSCoder) { fatalError() }

  override func drawSelection(in dirtyRect: NSRect) {
    style.sidebarSelected.setFill()
    NSBezierPath(roundedRect: bounds.insetBy(dx: 5, dy: 1), xRadius: style.corner(6), yRadius: style.corner(6)).fill()
  }

  override var interiorBackgroundStyle: NSView.BackgroundStyle { .normal }
}

extension Application {
  func openHelp(_ id: String? = nil) {
    let open = (NSApp.keyWindow as? SettingsWindow)?.settings.page
    let id = id ?? HelpGuide.id(page: workspace.pageKind, usage: workspace.usageSheet != nil, settings: open)
    let window = help ?? HelpWindow(workspace.s)
    if help == nil { window.center() }
    help = window
    window.appearanceSource = main
    window.guide.open(id)
    window.makeKeyAndOrderFront(nil)
  }
}

extension Workspace {
  func helpResults(_ phrase: String) -> [Command] {
    guard phrase.count >= 3 else { return [] }
    return HelpGuide.shared.search(phrase).prefix(5).map { match in
      Command("Help", match.page.title, icon: "questionmark.circle", subtitle: match.line ?? "") { [weak self] in
        self?.owner?.root.openHelp(match.page.id)
      }
    }
  }
}
