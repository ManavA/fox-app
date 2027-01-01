import AppKit
import FoxKit

struct PageSource {
  let id: String?
  let name: String
  let host: any PagesHost
}

struct PageRowModel {
  struct Action { let title, symbol: String; var question: String?; var danger = false; let run: () -> Void }
  var glyph: String
  var tint: NSColor
  var alert = false
  var title: String
  var number: String
  var added: Int?
  var removed: Int?
  var facts: [(text: String, color: NSColor)]
  var labels: [PageLabel]
  var status: (text: String, color: NSColor)?
  var age: String
  var actions = [Action]()
  var words: String {
    ([title, number] + facts.map(\.text) + labels.map(\.name) + [status?.text].compactMap { $0 }
      + [added.map { "\($0) added, \(removed ?? 0) removed" }].compactMap { $0 } + [age]).joined(separator: ", ")
  }
}

enum PageRow { case heading(String), entry(Int), more, note(String) }

final class PageTable: NSTableView {
  var openRow: ((Int) -> Void)?
  var menuFor: ((Int) -> NSMenu?)?
  var focused: (() -> Void)?
  override func keyDown(with event: NSEvent) {
    if [36, 49, 76].contains(event.keyCode), selectedRow >= 0 { openRow?(selectedRow) } else { super.keyDown(with: event) }
  }
  override func menu(for event: NSEvent) -> NSMenu? {
    let row = row(at: convert(event.locationInWindow, from: nil))
    return row < 0 ? nil : menuFor?(row)
  }
  override func becomeFirstResponder() -> Bool {
    let accepted = super.becomeFirstResponder()
    if accepted { focused?() }
    return accepted
  }
}

final class PageRowBack: NSTableRowView {
  override func drawBackground(in dirtyRect: NSRect) {}
  override func drawSelection(in dirtyRect: NSRect) {}
  override func drawSeparator(in dirtyRect: NSRect) {}
  override var isEmphasized: Bool { get { false } set {} }
  override var isSelected: Bool { didSet { subviews.forEach { $0.needsDisplay = true } } }
}

final class PageItemRow: Surface {
  private let style: Style
  private let model: PageRowModel
  private let open: Bool
  private let press: () -> Void
  private var over = false
  private var quick = [PageControl]()

  init(_ style: Style, _ model: PageRowModel, open: Bool, press: @escaping () -> Void) {
    self.style = style
    self.model = model
    self.open = open
    self.press = press
    super.init(frame: .zero)
    setAccessibilityElement(true)
    setAccessibilityRole(.button)
    setAccessibilityLabel(model.words)
    addTrackingArea(NSTrackingArea(rect: .zero, options: [.mouseEnteredAndExited, .activeInKeyWindow, .inVisibleRect], owner: self))
  }
  required init?(coder: NSCoder) { fatalError() }
  override func accessibilityPerformPress() -> Bool { press(); return true }

  func hover(_ value: Bool) {
    over = value
    quick.forEach { $0.removeFromSuperview() }
    quick = !value ? [] : model.actions.map { action in
      let button = PageControl(style, action.title, look: action.danger ? .danger : .outline) {}
      button.run = { [weak button] in
        if let question = action.question { button?.ask(question, then: action.run) } else { action.run() }
      }
      return button
    }
    quick.forEach(addSubview)
    needsLayout = true
    needsDisplay = true
  }
  override func mouseEntered(with event: NSEvent) { hover(true) }
  override func mouseExited(with event: NSEvent) { hover(false) }

  override func layout() {
    super.layout()
    var x = bounds.width - 14
    for button in quick.reversed() {
      let width = button.intrinsicContentSize.width
      x -= width
      put(button, x, (bounds.height - 26) / 2, width, 26)
      x -= 6
    }
  }

  override func draw(_ dirtyRect: NSRect) {
    let row = superview as? NSTableRowView
    let focus = row?.isSelected == true && (row?.superview.map { window?.firstResponder === $0 } ?? false)
    if open || over || focus {
      (open ? style.pressed : style.hover).setFill()
      let shape = NSBezierPath(roundedRect: bounds.insetBy(dx: 4, dy: 1), xRadius: style.corner(Measures.controlRadius), yRadius: style.corner(Measures.controlRadius))
      shape.fill()
      if focus { style.accent.setStroke(); shape.lineWidth = Measures.focusWidth; shape.stroke() }
    }
    if let glyph = style.mark(model.glyph, size: 14) {
      PageControl.draw(glyph, tint: model.tint, in: NSRect(x: 16, y: 9, width: 16, height: 16))
    }
    if model.alert, let alert = style.mark("exclamationmark.triangle.fill", size: 8) {
      PageControl.draw(alert, tint: style.amber, in: NSRect(x: 25, y: 18, width: 10, height: 10))
    }
    let width = bounds.width, left: CGFloat = 42
    var right = width - 16
    if !quick.isEmpty { right = (quick.map(\.frame.minX).min() ?? right) - 10 }
    else {
      let first = right
      if let removed = model.removed {
        right -= drawPageText("−\(removed.formatted())", style.font(-3, mono: true), style.red, right, 10, 80, right: true) + 6
      }
      if let added = model.added {
        right -= drawPageText("+\(added.formatted())", style.font(-3, mono: true), style.green, right, 10, 80, right: true) + 12
      }
      var end = first
      end -= drawPageText(model.age, style.font(-3), style.muted, end, 30, 70, right: true) + 10
      if let status = model.status {
        end -= drawPageText(status.text, style.font(-3, .medium), status.color, end, 30, 150, right: true) + 10
      }
      drawFacts(from: left, to: end)
    }
    if !quick.isEmpty { drawFacts(from: left, to: right) }
    let number = NSAttributedString(string: model.number, attributes: [.font: style.font(-2)]).size().width + 8
    let used = drawPageText(model.title, style.font(-1, .medium), style.text, left, 7, right - left - number)
    drawPageText(model.number, style.font(-2), style.muted, left + used + 7, 8, number)
  }

  private func drawFacts(from left: CGFloat, to right: CGFloat) {
    var x = left
    for (index, fact) in model.facts.enumerated() where right - x > 30 {
      if index > 0 { x += drawPageText(" · ", style.font(-3), style.muted, x, 30, 14) }
      x += drawPageText(fact.text, style.font(-3), fact.color, x, 30, right - x)
    }
    x += 10
    for label in model.labels.prefix(3) {
      let words = NSAttributedString(string: label.name, attributes: [.font: style.font(-4), .foregroundColor: style.text])
      let wide = ceil(words.size().width) + 20
      guard x + wide < right else { return }
      let pill = NSRect(x: x, y: 29.5, width: wide, height: 15)
      let shape = NSBezierPath(roundedRect: pill, xRadius: style.corner(7.5), yRadius: style.corner(7.5))
      style.windowLine.setStroke()
      shape.lineWidth = Measures.hairline(in: window)
      shape.stroke()
      (PageChip.color(label.color) ?? style.muted).setFill()
      NSBezierPath(ovalIn: NSRect(x: x + 6, y: pill.midY - 3, width: 6, height: 6)).fill()
      words.draw(at: NSPoint(x: x + 15, y: pill.midY - words.size().height / 2))
      x += wide + 5
    }
    if model.labels.count > 3, right - x > 24 {
      drawPageText("+\(model.labels.count - 3)", style.font(-4), style.muted, x, 31, 24)
    }
  }
}

final class PageSplitter: NSView {
  var dragged: ((CGFloat) -> Void)?
  override func resetCursorRects() { addCursorRect(bounds, cursor: .resizeLeftRight) }
  override func mouseDragged(with event: NSEvent) { dragged?(event.locationInWindow.x) }
}

class WorkspacePage: Surface, NSTableViewDataSource, NSTableViewDelegate, NSSearchFieldDelegate {
  weak var workspace: Workspace?
  private(set) var s: Style
  let sources: () -> [PageSource]
  let cache: PageCache?
  let heading: NSTextField
  let field = LiteralSearchField()
  private let fieldSurface = Surface()
  private let glass = NSImageView()
  let table = PageTable()
  let scroll = OverlayScroll()
  let headerRule = Surface()
  private(set) var tools = [PageControl]()
  private(set) var rows = [PageRow]()
  private var empty: PageEmpty?
  private var loadingNote: NSTextField
  private let splitter = PageSplitter()
  private(set) var details = [(id: String, view: PageDetail)]()
  private(set) var current: String?
  private var tabStrip = Surface()
  private var share: CGFloat = 0.52
  var maximized = false { didSet { needsLayout = true } }
  var leading: CGFloat = 20 { didSet { needsLayout = true } }
  lazy var leave = PageControl.icon(s, NativeStrings.text("Back"), "arrow.left") { [weak self] in self?.workspace?.closePage() }
  private var searchTask: Task<Void, Never>?
  private(set) var loadTask: Task<Void, Never>?
  private var clock: Task<Void, Never>?
  private(set) var loadedAt: Date?
  private(set) var busy = false
  var problem: String?

  var name: String { "" }
  var prompt: String { "" }
  var showsSearch: Bool { true }
  func showsTool(_ tool: PageControl) -> Bool { true }
  var query: String { get { "" } set {} }

  init(_ style: Style, workspace: Workspace?, sources: @escaping () -> [PageSource], cache: PageCache?) {
    s = style
    self.workspace = workspace
    self.sources = sources
    self.cache = cache
    heading = style.label("", 0, style.text, .semibold)
    loadingNote = style.label("", -1, style.muted)
    super.init(frame: .zero)
    table.addTableColumn(NSTableColumn(identifier: .init("row")))
    table.headerView = nil
    table.style = .plain
    table.backgroundColor = .clear
    table.intercellSpacing = .zero
    table.focusRingType = .none
    table.dataSource = self
    table.delegate = self
    table.target = self
    table.action = #selector(clicked)
    table.openRow = { [weak self] in self?.activate($0) }
    table.menuFor = { [weak self] row in
      guard let self, case .entry(let index)? = rows.indices.contains(row) ? rows[row] : nil else { return nil }
      return itemMenu(index)
    }
    table.setAccessibilityLabel(name)
    scroll.documentView = table
    scroll.drawsBackground = false
    scroll.hasVerticalScroller = true
    field.delegate = self
    field.focusRingType = .none
    field.isBezeled = false
    field.drawsBackground = false
    (field.cell as? NSSearchFieldCell)?.searchButtonCell = nil
    glass.setAccessibilityElement(false)
    field.sendsWholeSearchString = false
    splitter.setAccessibilityElement(false)
    splitter.dragged = { [weak self] x in
      guard let self else { return }
      let local = convert(NSPoint(x: x, y: 0), from: nil).x
      share = min(0.75, max(0.3, 1 - local / max(1, bounds.width)))
      needsLayout = true
    }
    build()
  }
  required init?(coder: NSCoder) { fatalError() }

  func toolbar() -> [PageControl] { [] }
  func itemMenu(_ index: Int) -> NSMenu? { nil }
  func model(_ index: Int) -> PageRowModel { fatalError() }
  func itemID(_ index: Int) -> String { "" }
  func detail(_ id: String) -> PageDetail? { nil }
  func tabTitle(_ id: String) -> String { id }
  func fetch(more: Bool) async {}
  func arrange() -> [PageRow] { [] }
  func emptyState() -> PageEmpty? { nil }
  func submitted(_ text: String) -> Bool { false }
  var loadingText: String { "Loading…" }
  var moreText: String { "Load more" }

  private func build() {
    paint(s.canvas)
    appearance = s.appearance
    headerRule.paint(s.titlebarLine)
    heading.stringValue = name
    heading.font = s.font(0, .semibold)
    heading.textColor = s.text
    heading.setAccessibilityRole(.staticText)
    field.placeholderString = prompt
    field.setAccessibilityLabel(prompt)
    field.font = s.font(-1)
    field.textColor = s.text
    fieldSurface.paintHairline(s.panel, radius: s.corner(Measures.controlRadius), edge: s.windowLine)
    glass.image = s.symbol("magnifyingglass")
    glass.contentTintColor = s.muted
    field.stringValue = query
    loadingNote.font = s.font(-1)
    loadingNote.textColor = s.muted
    leave = PageControl.icon(s, NativeStrings.text("Back"), "arrow.left") { [weak self] in self?.workspace?.closePage() }
    tools = toolbar()
    subviews = [heading, leave, fieldSurface, glass, field] + tools + [scroll, loadingNote, headerRule, tabStrip, splitter]
    if let shown { addSubview(shown) }
    buildTabs()
    refreshRows()
  }

  func apply(_ style: Style) {
    s = style
    build()
    details = details.map { ($0.id, remade($0.id, $0.view)) }
    show(current)
  }
  private func remade(_ id: String, _ old: PageDetail) -> PageDetail {
    guard let view = detail(id) else { return old }
    view.adopt(old)
    old.removeFromSuperview()
    return view
  }

  func rebuildToolbar() {
    tools.forEach { $0.removeFromSuperview() }
    tools = toolbar()
    tools.forEach(addSubview)
    needsLayout = true
  }

  func shownAgain() {
    window?.makeFirstResponder(table)
    if loadedAt.map({ Date.now.timeIntervalSince($0) > 30 }) ?? true { reload() }
    clock?.cancel()
    clock = Task { [weak self] in
      while !Task.isCancelled {
        try? await Task.sleep(for: .seconds(60))
        guard let self, !Task.isCancelled else { return }
        if window != nil, !busy { reload() }
      }
    }
  }
  var offlineWords: String { workspace?.root.waitingWords() ?? NativeStrings.text("Not connected") }
  func hidden() { clock?.cancel(); clock = nil }

  func reload() { start(more: false) }
  func refreshAll(_ method: String) {
    let hosts = sources()
    Task { [weak self] in
      for source in hosts { try? await source.host.write(method, [:]) }
      self?.reload()
    }
  }
  func loadMore() { if !busy { start(more: true) } }
  private func start(more: Bool) {
    loadTask?.cancel()
    busy = true
    refreshRows()
    loadTask = Task { [weak self] in
      await self?.fetch(more: more)
      guard let self, !Task.isCancelled else { return }
      busy = false
      loadedAt = .now
      refreshRows()
    }
  }

  func refreshRows() {
    let place = scroll.contentView.bounds.origin
    let selected = table.selectedRow
    rows = arrange()
    table.reloadData()
    if rows.indices.contains(selected) { table.selectRowIndexes([selected], byExtendingSelection: false) }
    scroll.contentView.scroll(to: place)
    scroll.reflectScrolledClipView(scroll.contentView)
    empty?.removeFromSuperview()
    empty = nil
    let hasEntries = rows.contains { if case .entry = $0 { true } else { false } }
    loadingNote.stringValue = !hasEntries && busy ? loadingText : ""
    if !hasEntries, !busy, let view = emptyState() {
      empty = view
      addSubview(view, positioned: .below, relativeTo: splitter)
    }
    needsLayout = true
  }

  @objc private func clicked() { if table.clickedRow >= 0 { activate(table.clickedRow) } }
  func activate(_ row: Int) {
    guard rows.indices.contains(row) else { return }
    switch rows[row] {
    case .entry(let index): open(itemID(index))
    case .more: loadMore()
    case .heading, .note: break
    }
  }

  private var shown: PageDetail? { details.first { $0.id == current }?.view }

  func open(_ id: String) {
    if !details.contains(where: { $0.id == id }) {
      guard let view = detail(id) else { return }
      details.append((id, view))
      if details.count > 8, let old = details.first(where: { $0.id != id })?.id { drop(old) }
    }
    show(id)
  }
  private func show(_ id: String?) {
    details.forEach { if $0.id != id { $0.view.removeFromSuperview() } }
    current = id
    if let shown {
      addSubview(shown, positioned: .below, relativeTo: splitter)
      shown.appeared()
    }
    buildTabs()
    table.reloadData()
    needsLayout = true
  }
  private func drop(_ id: String) {
    details.first { $0.id == id }?.view.removeFromSuperview()
    details.removeAll { $0.id == id }
  }
  func closeDetail(_ id: String) {
    drop(id)
    if current == id { show(details.last?.id) } else { buildTabs(); needsLayout = true }
    if current == nil { maximized = false; window?.makeFirstResponder(table) }
  }
  private func buildTabs() {
    tabStrip.subviews = []
    tabStrip.paint(s.canvas)
    guard let current else { return }
    for (id, _) in details {
      let tab = PageControl(s, tabTitle(id), look: .quiet) { [weak self] in self?.show(id) }
      tab.on = id == current
      let close = PageControl.icon(s, "Close \(tabTitle(id))", "xmark") { [weak self] in self?.closeDetail(id) }
      tabStrip.addSubview(tab)
      tabStrip.addSubview(close)
    }
    let grow = PageControl.icon(s, maximized ? "Show the list" : "Fill the page",
      maximized ? "arrow.down.right.and.arrow.up.left" : "arrow.up.left.and.arrow.down.right") { [weak self] in
      self?.maximized.toggle()
      self?.buildTabs()
    }
    tabStrip.addSubview(grow)
  }

  func escape() -> Bool {
    if let editor = window?.firstResponder as? NSTextView, editor.isDescendant(of: self), !editor.isFieldEditor, editor.isEditable {
      window?.makeFirstResponder(table)
      return true
    }
    if !field.stringValue.isEmpty { field.stringValue = ""; search(now: true); return true }
    return false
  }
  func focusSearch() { if showsSearch, !field.isHidden { window?.makeFirstResponder(field) } }

  func search(now: Bool = false) {
    let text = field.stringValue
    searchTask?.cancel()
    query = text
    refreshRows()
    searchTask = Task { [weak self] in
      if !now { try? await Task.sleep(for: .milliseconds(300)) }
      if !Task.isCancelled { self?.reload() }
    }
  }
  func controlTextDidChange(_ obj: Notification) {
    if submitted(field.stringValue) { field.stringValue = query; return }
    search()
  }
  func control(_ control: NSControl, textView: NSTextView, doCommandBy selector: Selector) -> Bool {
    switch selector {
    case #selector(NSResponder.moveDown(_:)), #selector(NSResponder.insertNewline(_:)):
      window?.makeFirstResponder(table)
      if table.selectedRow < 0, let first = rows.firstIndex(where: { if case .entry = $0 { true } else { false } }) {
        table.selectRowIndexes([first], byExtendingSelection: false)
      }
    case #selector(NSResponder.cancelOperation(_:)):
      if !escape() { workspace?.closePage() }
    default: return false
    }
    return true
  }

  func numberOfRows(in tableView: NSTableView) -> Int { rows.count }
  func tableView(_ tableView: NSTableView, heightOfRow row: Int) -> CGFloat {
    switch rows[row] { case .heading: 34; case .entry: 52; case .more, .note: 44 }
  }
  func tableView(_ tableView: NSTableView, rowViewForRow row: Int) -> NSTableRowView? { PageRowBack() }
  func tableView(_ tableView: NSTableView, shouldSelectRow row: Int) -> Bool {
    switch rows[row] { case .entry, .more: true; default: false }
  }
  func tableView(_ tableView: NSTableView, viewFor column: NSTableColumn?, row: Int) -> NSView? {
    switch rows[row] {
    case .heading(let title):
      let view = Surface()
      let label = s.label(title, -2, s.muted, .medium)
      view.put(label, 16, 12, max(100, tableView.bounds.width - 32), 18)
      return view
    case .entry(let index):
      return PageItemRow(s, model(index), open: itemID(index) == current) { [weak self] in self?.activate(row) }
    case .more:
      let view = PageFlow([PageControl(s, busy ? "Loading more" : moreText) { [weak self] in self?.loadMore() }])
      let box = Surface()
      box.put(view, 16, 8, 320, 28)
      return box
    case .note(let text):
      let box = Surface()
      let label = s.label(text, -2, s.amber)
      label.toolTip = text
      box.put(label, 16, 12, max(100, tableView.bounds.width - 32), 20)
      return box
    }
  }

  override func layout() {
    super.layout()
    let bar = Measures.toolbarHeight, width = bounds.width
    leave.isHidden = leading <= 20
    if !leave.isHidden { put(leave, leading, 8, 28, 28) }
    let titleX = leading + (leave.isHidden ? 0 : 36)
    put(heading, titleX, floor((bar - ceil(heading.fittingSize.height)) / 2), max(80, width - titleX - 20), ceil(heading.fittingSize.height))
    put(headerRule, 0, bar - Measures.hairline(in: window), width, Measures.hairline(in: window))
    let covers = shown != nil && (maximized || width < 720)
    let side: CGFloat = shown == nil ? 0 : covers ? width : floor(width * share)
    let list = width - side
    ([fieldSurface, glass, field, scroll, loadingNote] + tools + [empty].compactMap { $0 }).forEach { $0.isHidden = covers }
    let search = showsSearch && !covers
    [fieldSurface, glass, field].forEach { $0.isHidden = !search }
    let available = tools.filter { showsTool($0) }
    for tool in tools { tool.isHidden = covers || !available.contains(tool) }
    let total = available.reduce(CGFloat(0)) { $0 + $1.intrinsicContentSize.width + 6 }
    let narrow = search && list - 32 - total < 180
    var x = narrow ? 16 : list - 16 - total + 6
    let toolsY = bar + (narrow ? 46 : 10)
    let fieldWidth = narrow ? list - 32 : list - 32 - total
    put(fieldSurface, 16, bar + 10, fieldWidth, 28)
    put(glass, 24, bar + 16, 16, 16)
    put(field, 44, bar + 14, fieldWidth - 34, 20)
    for tool in available {
      let wide = tool.intrinsicContentSize.width
      put(tool, x, toolsY, wide, 28)
      x += wide + 6
    }
    let top = search || !available.isEmpty ? toolsY + 38 : bar
    put(scroll, 0, top, list, bounds.height - top)
    table.sizeLastColumnToFit()
    if !loadingNote.stringValue.isEmpty { put(loadingNote, 20, top + 12, list - 40, 20) }
    if let empty {
      let tall = empty.height(for: list)
      put(empty, 0, top + max(24, (bounds.height - top - tall) * 0.36), list, tall)
    }
    tabStrip.isHidden = shown == nil
    splitter.isHidden = shown == nil || covers
    if let shown {
      put(tabStrip, list, bar, side, 40)
      let items = tabStrip.subviews
      var x: CGFloat = 10
      let room = max(60, (side - 60) / CGFloat(max(1, details.count)) - 30)
      for index in stride(from: 0, to: items.count - 1, by: 2) {
        let wide = min(room, items[index].intrinsicContentSize.width)
        tabStrip.put(items[index], x, 6, wide, 28)
        tabStrip.put(items[index + 1], x + wide, 6, 24, 28)
        x += wide + 28
      }
      if let last = items.last { tabStrip.put(last, side - 38, 6, 28, 28) }
      put(shown, list, bar + 40, side, bounds.height - bar - 40)
      put(splitter, list - 3, bar, 7, bounds.height - bar)
    }
  }
  override func draw(_ dirtyRect: NSRect) {
    super.draw(dirtyRect)
    guard shown != nil, !splitter.isHidden else { return }
    s.windowLine.setFill()
    NSRect(x: splitter.frame.midX, y: Measures.toolbarHeight, width: Measures.hairline(in: window),
      height: bounds.height - Measures.toolbarHeight).fill()
  }
}

class PageDetail: Surface {
  func adopt(_ old: PageDetail) {}
  func appeared() {}
}

enum PageKind: CaseIterable { case pulls, issues, workflows, commander }

extension Workspace {
  var pageSources: [PageSource] {
    root.places.compactMap { place in
      guard live ? place.facts.known : place.facts.connected, let host = server(for: place.id.map { ComputerID.join($0, "page") }) as? any PagesHost
      else { return nil }
      return PageSource(id: place.id, name: place.name, host: host)
    }
  }
  var pageCache: PageCache? { pageFolder(.cachesDirectory) }
  /// Words of the person that were not sent yet. macOS may empty the cache, so they have their own place.
  var pageDrafts: PageCache? { pageFolder(.applicationSupportDirectory) }
  private func pageFolder(_ place: FileManager.SearchPathDirectory) -> PageCache? {
    guard live, let id = owner?.destination?.environmentID,
      let folder = FileManager.default.urls(for: place, in: .userDomainMask).first else { return nil }
    let safe = id.filter { $0.isLetter || $0.isNumber || $0 == "-" }
    return PageCache(folder: folder.appending(path: (Bundle.main.bundleIdentifier ?? "Fox") + "/pages/" + safe))
  }

  func openPage(_ kind: PageKind) {
    guard pageKind != kind else { page?.focusSearch(); return }
    usageSheet?.close()
    if palette != nil { hidePalette() }
    overlay = false
    page?.hidden()
    page?.removeFromSuperview()
    pageKind = kind
    pageTab = tabs.active
    let view = pages[kind] ?? makePage(kind)
    pages[kind] = view
    addSubview(view, positioned: .below, relativeTo: shade)
    addSubview(notice, positioned: .above, relativeTo: view)
    needsLayout = true
    layoutSubtreeIfNeeded()
    view.shownAgain()
  }

  func makePage(_ kind: PageKind) -> WorkspacePage {
    let sources = { [weak self] in self?.pageSources ?? [] }
    switch kind {
    case .pulls: return PullRequestsPage(s, workspace: self, sources: sources, cache: pageCache)
    case .issues: return IssuesPage(s, workspace: self, sources: sources, cache: pageCache)
    case .workflows: return WorkflowsPage(s, workspace: self, sources: sources, cache: nil)
    case .commander: return CommanderPage(s, workspace: self) { [weak self] in self?.planSources ?? [] }
    }
  }

  func closePage(focusing: Bool = true) {
    guard let page else { return }
    page.hidden()
    page.removeFromSuperview()
    pageKind = nil
    needsLayout = true
    layoutSubtreeIfNeeded()
    if focusing { focus(selected) }
  }

  func startPageChat(_ text: String, project: String, branch: String? = nil, folder: String? = nil) {
    newChat(project) { draft in
      draft.text = text
      guard let branch else { return }
      draft.newChat?.branch = folder == nil ? nil : branch
      draft.newChat?.worktree = folder != nil
      draft.newChat?.worktreePath = folder
      draft.worktreeManuallyChosen = true
    }
  }
}
