import AppKit

struct DraftProjectRow {
  let id, title, path, computer: String
  var pinned: Bool
  var image: NSImage? = nil
  var group: String? = nil
  var repositoryKey: String? = nil
  var memberIDs: [String] = []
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
  private var choices = [SidebarAction]()
  private var highlight: Int?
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
    let grouped = Self.group(rows, selected: selected)
    self.rows = grouped.contains(where: { $0.group != nil }) ? grouped
      : grouped.filter { $0.id == selected }
        + grouped.filter { $0.id != selected && $0.pinned }
        + grouped.filter { $0.id != selected && !$0.pinned }
    showComputers = Set(rows.map(\.computer)).count > 1
    let headings = grouped.indices.filter { i in
      grouped[i].group != nil && (i == 0 || grouped[i - 1].group != grouped[i].group)
    }.count
    preferredHeight = min(240, CGFloat(56 + headings * 22 + (max(1, grouped.count) + (scratch == nil ? 1 : 2)) * 30))
    super.init(nibName: nil, bundle: nil)
  }

  private static func group(_ rows: [DraftProjectRow], selected: String?) -> [DraftProjectRow] {
    let byRepository = Dictionary(grouping: rows.filter { $0.group == nil && $0.repositoryKey != nil }, by: \.repositoryKey)
    var seen = Set<String>()
    return rows.compactMap { row in
      guard row.group == nil, let key = row.repositoryKey, let members = byRepository[key], members.count > 1 else { return row }
      guard seen.insert(key).inserted else { return nil }
      var representative = members.first { $0.id == selected } ?? members[0]
      representative.pinned = members.contains { $0.pinned }
      representative.memberIDs = members.map(\.id)
      return representative
    }
  }

  required init?(coder: NSCoder) { fatalError() }

  override func loadView() {
    let surface = draftMenuSurface(style, width: 288, height: preferredHeight)
    surface.paintChrome(style.panel, radius: style.corner(9), edge: style.windowLine.withAlphaComponent(0.58))
    view = surface
    query.placeholderString = "Search projects..."
    query.setAccessibilityLabel("Search projects")
    query.font = style.font(-1)
    query.isBezeled = false
    (query.cell as? NSSearchFieldCell)?.searchButtonCell = nil
    query.drawsBackground = false
    query.focusRingType = .none
    query.delegate = self
    query.target = self
    query.action = #selector(chooseFirst)
    query.sendsWholeSearchString = true
    results.drawsBackground = false
    results.hasVerticalScroller = true
    results.documentView = content
    let icon = NSImageView()
    icon.image = style.symbol("magnifyingglass", size: 13)
    icon.contentTintColor = style.muted
    surface.put(icon, 12, 13, 14, 16)
    surface.put(query, 31, 9, 245, 24)
    let line = Surface()
    line.paint(style.accent.withAlphaComponent(0.65))
    surface.put(line, 12, 42, 264, Measures.hairline(in: surface.window))
    surface.put(results, 4, 48, 280, preferredHeight - 52)
    render("")
  }

  func focusSearch() { view.window?.makeFirstResponder(query) }

  func controlTextDidChange(_ notification: Notification) { search(query.stringValue) }

  func search(_ text: String) {
    _ = view
    query.stringValue = text
    render(text)
  }

  @objc func chooseFirst() {
    guard let index = highlight ?? choices.indices.first, choices.indices.contains(index) else { return }
    choices[index].invoke()
  }

  func control(_ control: NSControl, textView: NSTextView, doCommandBy command: Selector) -> Bool {
    guard !choices.isEmpty, !textView.hasMarkedText() else { return false }
    switch command {
    case #selector(NSResponder.moveDown(_:)), #selector(NSResponder.moveUp(_:)):
      let forward = command == #selector(NSResponder.moveDown(_:))
      let index = ((highlight ?? (forward ? -1 : 0)) + choices.count + (forward ? 1 : -1)) % choices.count
      highlight = index
      choices.forEach { $0.refreshInteraction() }
      choices[index].scrollToVisible(choices[index].bounds)
      return true
    case #selector(NSResponder.insertNewline(_:)):
      chooseFirst()
      return true
    default:
      return false
    }
  }

  func handleProjectShortcut(_ event: NSEvent) -> Bool {
    let modifiers = event.modifierFlags.intersection([.command, .option, .control, .shift])
    let index = highlight ?? 0
    guard modifiers == [.option], event.charactersIgnoringModifiers?.lowercased() == "p",
      visibleRows.indices.contains(index) else { return false }
    togglePin(visibleRows[index])
    highlight = index
    choices.forEach { $0.refreshInteraction() }
    choices[index].scrollToVisible(choices[index].bounds)
    return true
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
    choices.removeAll()
    highlight = 0
    emptyLabel.removeFromSuperview()
    let width: CGFloat = 280
    var y: CGFloat = 0
    var previousGroup: String?
    func addRow(_ button: SidebarAction, selected: Bool = false) {
      let index = choices.count
      button.leadingIconX = 8
      button.leadingLabelX = 31
      button.trailingInset = 8
      button.label.font = style.font(-1, .regular)
      button.label.attributedStringValue = NSAttributedString(string: button.label.stringValue,
        attributes: [.font: style.font(-1, .regular), .foregroundColor: style.text])
      button.label.textColor = style.text
      button.setAccessibilityValue(selected ? 1 : 0)
      button.interaction = { [weak self, weak button, style] hover, pressed in
        let active = selected || self?.highlight == index
        button?.paint(pressed ? style.pressed : active || hover ? style.panel.mixed(toward: style.text, amount: 0.10) : .clear, style.corner(4))
      }
      button.refreshInteraction()
      content.put(button, 0, y, width, 30)
      buttons.append(button)
      choices.append(button)
    }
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
      addRow(button, selected: row.id == selected)
      let pinButton = style.button(row.pinned ? "Unpin project" : "Pin project",
        row.pinned ? "pin.fill" : "pin") { [weak self] in self?.togglePin(row) }
      pinButton.image = style.symbol(row.pinned ? "pin.fill" : "pin", size: 12)
      button.trailingInset = showComputers ? 106 : 29
      pinButton.alphaValue = row.pinned || row.id == selected ? 1 : 0.35
      content.put(pinButton, width - 32, y + 2, 25, 26)
      buttons.append(pinButton)
      if showComputers {
        let badge = style.label(row.computer, -3, style.muted)
        badge.alignment = .right
        badge.toolTip = row.computer
        content.put(badge, width - 108, y + 6, 73, 19)
        buttons.append(badge)
      }
      y += 30
    }
    emptyLabel.isHidden = !visibleRows.isEmpty || term.isEmpty
    if !emptyLabel.isHidden {
      content.put(emptyLabel, 8, y + 5, width - 16, 20)
      y += 30
    }
    if term.isEmpty {
      if let scratch {
        addRow(SidebarAction("Start without a project", "square.dashed", style, scratch))
        y += 30
      }
      let addProject = SidebarAction("Add project", nil, style, add)
      addProject.icon.image = ChromeGlyph.addFolder
      addRow(addProject)
      y += 30
    }
    content.frame.size = NSSize(width: width, height: y)
    results.contentView.scroll(to: .zero)
    results.reflectScrolledClipView(results.contentView)
  }
}
