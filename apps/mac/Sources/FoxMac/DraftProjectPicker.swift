import AppKit

struct DraftProjectRow {
  let id, title, path, computer: String
  var pinned: Bool
  var image: NSImage? = nil
  var group: String? = nil
  var tooltip: String { "\(title)\n\(path)" }
}

final class DraftProjectPicker: NSViewController, NSSearchFieldDelegate {
  private let style: Style
  private var rows: [DraftProjectRow]
  private let selected: String?
  private let select: (DraftProjectRow) -> Void
  private let pin: (DraftProjectRow) -> Bool?
  private let add: () -> Void
  private let scratch: (() -> Void)?
  let query = LiteralSearchField()
  private let results = OverlayScroll()
  private let content = Surface()
  private var buttons = [NSView]()
  private(set) var visibleRows = [DraftProjectRow]()
  lazy var emptyLabel = style.label("No matching projects.", -1, style.muted)
  let showComputers: Bool
  let preferredHeight: CGFloat

  init(_ style: Style, rows: [DraftProjectRow], selected: String?,
    select: @escaping (DraftProjectRow) -> Void, pin: @escaping (DraftProjectRow) -> Bool?,
    add: @escaping () -> Void, scratch: (() -> Void)?
  ) {
    self.style = style
    self.selected = selected
    self.select = select
    self.pin = pin
    self.add = add
    self.scratch = scratch
    self.rows = rows.contains(where: { $0.group != nil }) ? rows
      : rows.filter { $0.id == selected }
        + rows.filter { $0.id != selected && $0.pinned }
        + rows.filter { $0.id != selected && !$0.pinned }
    showComputers = Set(rows.map(\.computer)).count > 1
    let headings = rows.indices.filter { i in
      rows[i].group != nil && (i == 0 || rows[i - 1].group != rows[i].group)
    }.count
    preferredHeight = min(240, CGFloat(42 + headings * 22 + (max(1, rows.count) + (scratch == nil ? 1 : 2)) * 28))
    super.init(nibName: nil, bundle: nil)
  }

  required init?(coder: NSCoder) { fatalError() }

  override func loadView() {
    let surface = Surface(frame: NSRect(x: 0, y: 0, width: 288, height: preferredHeight))
    view = surface
    surface.appearance = style.appearance
    surface.paint(style.panel, 12)
    query.placeholderString = "Search projects..."
    query.setAccessibilityLabel("Search projects")
    query.font = style.font(-1)
    query.delegate = self
    query.target = self
    query.action = #selector(chooseFirst)
    query.sendsWholeSearchString = true
    results.drawsBackground = false
    results.hasVerticalScroller = true
    results.documentView = content
    surface.put(query, 8, 6, 272, 27)
    surface.put(results, 4, 38, 280, preferredHeight - 42)
    render("")
  }

  override func viewDidAppear() {
    super.viewDidAppear()
    view.window?.makeFirstResponder(query)
  }

  func controlTextDidChange(_ notification: Notification) { search(query.stringValue) }

  func search(_ text: String) {
    _ = view
    query.stringValue = text
    render(text)
  }

  @objc func chooseFirst() {
    guard let row = visibleRows.first else { return }
    select(row)
  }

  func togglePin(_ row: DraftProjectRow) {
    guard let index = rows.firstIndex(where: { $0.id == row.id }),
      let value = pin(rows[index]) else { return }
    rows[index].pinned = value
    search(query.stringValue)
  }

  private func render(_ text: String) {
    let term = text.trimmingCharacters(in: .whitespacesAndNewlines)
    visibleRows = rows.filter {
      term.isEmpty || [$0.title, $0.path, $0.computer].contains { $0.localizedStandardContains(term) }
    }
    buttons.forEach { $0.removeFromSuperview() }
    buttons.removeAll()
    let width: CGFloat = 280
    var y: CGFloat = 0
    var previousGroup: String?
    for row in visibleRows {
      if let group = row.group, group != previousGroup {
        let heading = style.label(group, -3, style.muted, .semibold)
        content.put(heading, 8, y + 3, width - 16, 18)
        buttons.append(heading)
        y += 22
      }
      previousGroup = row.group
      let button = SidebarAction(row.title, nil, style) { [weak self] in self?.select(row) }
      button.icon.image = row.image ?? ProjectMark.image(row.title, style: style)
      button.toolTip = row.tooltip
      if row.id == selected { button.paint(style.raised, 6) }
      let pinButton = style.button(row.pinned ? "Unpin project" : "Pin project",
        row.pinned ? "pin.fill" : "pin") { [weak self] in self?.togglePin(row) }
      pinButton.keyEquivalent = "p"
      pinButton.keyEquivalentModifierMask = [.option]
      if row.id != (visibleRows.first?.id ?? "") { pinButton.keyEquivalent = "" }
      let badgeWidth: CGFloat = showComputers ? 78 : 0
      content.put(button, 0, y, width - 28 - badgeWidth, 28)
      content.put(pinButton, width - 28, y, 28, 28)
      buttons += [button, pinButton]
      if showComputers {
        let badge = style.label(row.computer, -3, style.muted)
        badge.alignment = .right
        badge.toolTip = row.computer
        content.put(badge, width - 28 - badgeWidth, y + 6, badgeWidth - 4, 19)
        buttons.append(badge)
      }
      y += 28
    }
    emptyLabel.isHidden = !visibleRows.isEmpty
    if !emptyLabel.isHidden {
      content.put(emptyLabel, 8, y + 5, width - 16, 20)
      y += 28
    }
    if term.isEmpty {
      if let scratch {
        let button = SidebarAction("Start without a project", "square.dashed", style, scratch)
        content.put(button, 0, y, width, 28)
        buttons.append(button)
        y += 28
      }
      let button = SidebarAction("Add project", "folder.badge.plus", style, add)
      content.put(button, 0, y, width, 28)
      buttons.append(button)
      y += 28
    }
    content.frame.size = NSSize(width: width, height: y)
    results.contentView.scroll(to: .zero)
    results.reflectScrolledClipView(results.contentView)
  }
}
