import AppKit

final class WindowFrameMenu: Surface, NSSearchFieldDelegate {
  private var actions: NSMenu
  private let style: Style
  private let width: CGFloat
  private let search = LiteralSearchField()
  private let glass = NSImageView()
  private var modelRows = [NSMenuItem]()
  private let list = Surface()
  private let scroll = OverlayScroll()
  var selection: (() -> Void)?
  var cancelMenu: (() -> Void)?
  /// Several choices in a row: the menu stays and shows the new state.
  var staysOpen = false
  override var acceptsFirstResponder: Bool { cancelMenu != nil }

  func focusMenu(at index: Int) {
    window?.makeFirstResponder(self)
    highlightRow(index)
  }

  override func keyDown(with event: NSEvent) {
    guard cancelMenu != nil, !highlightedRows.isEmpty else { super.keyDown(with: event); return }
    switch event.keyCode {
    case 53: cancelMenu?()
    case 36, 49, 76: highlightedRows[highlight ?? 0].invoke()
    case 125, 126:
      let count = highlightedRows.count
      let step = event.keyCode == 125 ? 1 : -1
      highlightRow(((highlight ?? 0) + count + step) % count)
    default: super.keyDown(with: event)
    }
  }

  private func highlightRow(_ index: Int) {
    guard highlightedRows.indices.contains(index) else { return }
    highlight = index
    for (offset, row) in highlightedRows.enumerated() {
      row.paint(offset == index || row.accessibilityValue() as? Int == 1 ? style.hover : .clear,
        style.corner(Measures.rowRadius))
    }
    let row = highlightedRows[index]
    row.scrollToVisible(row.bounds)
  }
  var resized: ((NSSize) -> Void)?
  var reloadActions: (() -> NSMenu)?
  private var highlight: Int?
  private var highlightedRows: [SidebarAction] = []

  func focusSearch() {
    if search.superview != nil { window?.makeFirstResponder(search) }
  }

  func refreshActions() {
    if let reloadActions { actions = reloadActions() }
    showMatching(search.stringValue)
  }
  var visibleTitles: [String] { modelRows.filter { !$0.isSeparatorItem }.map(\.title) }

  init(_ menu: NSMenu, style: Style, width: CGFloat, searchProjects: Bool = false) {
    actions = menu
    self.style = style
    self.width = width
    super.init(frame: .zero)
    appearance = style.appearance
    paintHairline(style.panel, radius: Measures.cardRadius, edge: style.windowLine)
    scroll.documentView = list
    scroll.drawsBackground = false
    scroll.automaticallyAdjustsContentInsets = false
    scroll.scrollerStyle = .overlay
    addSubview(scroll)
    if searchProjects {
      search.placeholderString = "Search projects…"
      search.setAccessibilityLabel("Search projects")
      search.focusRingType = .none
      search.isBezeled = false
      (search.cell as? NSSearchFieldCell)?.searchButtonCell = nil
      glass.image = style.symbol("magnifyingglass", size: Measures.compactSymbol)
      glass.contentTintColor = style.muted
      glass.setAccessibilityElement(false)
      addSubview(glass)
      search.drawsBackground = false
      search.font = style.font(-1)
      search.delegate = self
      addSubview(search)
    }
    showMatching("")
  }

  required init?(coder: NSCoder) { fatalError() }

  func controlTextDidChange(_ notification: Notification) { showMatching(search.stringValue) }

  func control(_ control: NSControl, textView: NSTextView, doCommandBy selector: Selector) -> Bool {
    switch selector {
    case #selector(NSResponder.moveDown(_:)), #selector(NSResponder.moveUp(_:)):
      guard !highlightedRows.isEmpty, !textView.hasMarkedText() else { return false }
      let direction = selector == #selector(NSResponder.moveDown(_:)) ? 1 : -1
      let count = highlightedRows.count
      highlight = ((highlight ?? (direction > 0 ? -1 : 0)) + count + direction) % count
      for (index, row) in highlightedRows.enumerated() {
        row.paint(index == highlight || row.accessibilityValue() as? Int == 1 ? style.hover : .clear,
          style.corner(Measures.rowRadius))
        if index == highlight { row.scrollToVisible(row.bounds) }
      }
      return true
    case #selector(NSResponder.insertNewline(_:)):
      guard !textView.hasMarkedText(), let index = highlight ?? highlightedRows.indices.first else { return false }
      highlightedRows[index].invoke()
      return true
    default: return false
    }
  }

  private func invoke(_ item: NSMenuItem) {
    guard item.isEnabled, let action = item.action else { return }
    if staysOpen {
      let place = highlightedRows.firstIndex { $0.accessibilityLabel() == NativeStrings.text(item.title) || $0.accessibilityLabel() == item.title }
      NSApp.sendAction(action, to: item.target, from: item)
      refreshActions()
      highlightRow(min(place ?? 0, highlightedRows.count - 1))
      return
    }
    let toggling = reloadActions != nil && item.title != "Add project" && item.title != "All projects"
      && NSApp?.currentEvent?.type == .leftMouseUp && NSApp?.currentEvent?.modifierFlags.contains(.shift) == true
    if !toggling { selection?() }
    NSApp.sendAction(action, to: item.target, from: item)
    if toggling { refreshActions() }
  }

  func showMatching(_ query: String) {
    let query = query.trimmingCharacters(in: .whitespacesAndNewlines)
    modelRows = query.isEmpty ? actions.items : actions.items.filter {
      !$0.isSeparatorItem && $0.title.localizedStandardContains(query)
    }
    list.subviews = []
    highlight = nil
    highlightedRows = []
    var y: CGFloat = 4
    let top: CGFloat = search.superview == nil ? 0 : 30
    if top > 0 {
      put(glass, 12, 8, 16, 16)
      put(search, 31, 7, width - 41, 20)
      let rule = Surface()
      rule.paint(style.accent.withAlphaComponent(0.6))
      list.put(rule, 9, 0, width - 18, Measures.hairline(in: window))
    }
    for item in modelRows {
      if item.isSeparatorItem {
        let rule = Surface()
        rule.paint(style.windowLine)
        list.put(rule, 8, y + 3, width - 16, Measures.hairline(in: window))
        y += 7
        continue
      }
      let model = item as? ChatMenuItem
      let row = SidebarAction(item.title, nil, style) { [weak self] in
        self?.invoke(item)
      }
      row.setAccessibilityLabel(item.title)
      row.isEnabled = item.isEnabled && item.submenu == nil
      row.leadingLabelX = item.image == nil && item.state != .on && item.indentationLevel == 0 ? 8 : 29
      row.trailingInset = item.submenu == nil && item.state != .on ? 8 : 24
      row.icon.image = item.image ?? (item.state == .on ? style.symbol("checkmark") : nil)
      row.apply(style)
      row.label.font = style.font(-2)
      if !item.isEnabled { row.label.textColor = style.muted.withAlphaComponent(0.72) }
      else if item.title == "Delete…" || item.title == "Delete" { row.label.textColor = style.red }
      if item.state == .on {
        row.setAccessibilityValue(1)
        if top > 0 {
          row.interaction = { [weak row, style] _, pressing in
            row?.paint(pressing ? style.pressed : style.hover, style.corner(Measures.rowRadius))
          }
          row.refreshInteraction()
        }
        if item.image != nil, model?.rowActions == nil {
          let check = NSImageView(image: style.symbol("checkmark", size: Measures.foldSymbol)!)
          check.contentTintColor = style.muted
          row.put(check, width - 24, top > 0 ? 11 : 9, 10, 10)
        }
      }
      if item.submenu != nil {
        let arrow = NSImageView(image: style.symbol("chevron.right", size: Measures.foldSymbol)!)
        arrow.contentTintColor = style.muted
        row.put(arrow, width - 23, 9, 9, 10)
      }
      var height = Measures.tabHeight + (top > 0 ? 4 : 0)
      if let detail = model?.detail {
        height = 42
        row.label.font = style.font(-1)
        let subtitle = style.label(detail, -3, style.muted)
        row.put(subtitle, 8, 22, width - 24, 16)
        row.labelVerticalOffset = -8
        row.setAccessibilityHelp(detail)
      }
      let rowWidth = width - 8
      if let menu = model?.rowActions {
        let container = ProjectScopeMenuRow()
        let more = style.button("Project actions for " + item.title, "ellipsis") { [weak container] in
          guard let container else { return }
          menu.popUp(positioning: nil, at: NSPoint(x: rowWidth - 28, y: container.bounds.height), in: container)
        }
        more.contentTintColor = style.muted
        more.setInteraction(hover: style.hover, pressed: style.pressed)
        container.menu = menu
        container.put(row, 0, 0, rowWidth, height)
        container.put(more, rowWidth - 28, 4, 24, 24)
        container.hoverActions = [more]
        row.trailingInset = 30
        if let pin = model?.pinAction {
          let marker = style.button(pin.title + " " + item.title, model?.pinned == true ? "pin.fill" : "pin") {
            pin.invokeChatAction()
          }
          marker.isEnabled = pin.isEnabled
          marker.contentTintColor = style.muted
          marker.setInteraction(hover: style.hover, pressed: style.pressed)
          container.put(marker, rowWidth - 52, 4, 24, 24)
          if model?.pinned != true { container.hoverActions.append(marker) }
          row.trailingInset = 54
        }
        container.updateHover(false)
        list.put(container, 4, y, rowWidth, height)
      } else {
        list.put(row, 4, y, rowWidth, height)
      }
      if row.isEnabled { highlightedRows.append(row) }
      y += height
    }
    if modelRows.isEmpty {
      list.put(style.label("No matching projects", -2, style.muted), 12, y, width - 24, Measures.tabHeight)
      y += Measures.tabHeight
    }
    let height = min(y + 4, top > 0 ? 406 : 520)
    let size = NSSize(width: width, height: height + top)
    list.frame = NSRect(x: 0, y: 0, width: width, height: y + 4)
    scroll.hasVerticalScroller = y + 4 > height
    put(scroll, 0, top, width, height)
    scroll.contentView.scroll(to: .zero)
    setFrameSize(size)
    resized?(size)
  }
}


private final class ProjectScopeMenuRow: Surface {
  var hoverActions: [ActionButton] = []

  override func updateTrackingAreas() {
    super.updateTrackingAreas()
    for area in trackingAreas where area.owner === self { removeTrackingArea(area) }
    addTrackingArea(NSTrackingArea(rect: .zero, options: [.inVisibleRect, .activeAlways, .mouseEnteredAndExited],
      owner: self))
  }

  override func mouseEntered(with event: NSEvent) { updateHover(true) }
  override func mouseExited(with event: NSEvent) { updateHover(false) }

  func updateHover(_ hovering: Bool) {
    for action in hoverActions { action.isHidden = !hovering }
  }
}
