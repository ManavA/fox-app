import AppKit

final class WindowFrameMenu: Surface, NSSearchFieldDelegate {
  private let actions: NSMenu
  private let style: Style
  private let width: CGFloat
  private let search = NSSearchField()
  private var modelRows = [NSMenuItem]()
  private let list = Surface()
  private let scroll = NSScrollView()
  var selection: (() -> Void)?
  var resized: ((NSSize) -> Void)?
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
    guard selector == #selector(NSResponder.insertNewline(_:)),
      let item = modelRows.first(where: { !$0.isSeparatorItem && $0.isEnabled && $0.submenu == nil })
    else { return false }
    invoke(item)
    return true
  }

  private func invoke(_ item: NSMenuItem) {
    guard let action = item.action else { return }
    selection?()
    NSApp.sendAction(action, to: item.target, from: item)
  }

  func showMatching(_ query: String) {
    let query = query.trimmingCharacters(in: .whitespacesAndNewlines)
    modelRows = query.isEmpty ? actions.items : actions.items.filter {
      !$0.isSeparatorItem && $0.title.localizedStandardContains(query)
    }
    list.subviews = []
    var y: CGFloat = 4
    let top: CGFloat = search.superview == nil ? 0 : 30
    if top > 0 { put(search, 10, 5, width - 20, 24) }
    for item in modelRows {
      if item.isSeparatorItem {
        let rule = Surface()
        rule.paint(style.windowLine)
        list.put(rule, 8, y + 3, width - 16, Measures.hairline(in: window))
        y += 7
        continue
      }
      let row = SidebarAction(item.title, nil, style) { [weak self] in
        self?.invoke(item)
      }
      row.setAccessibilityLabel(item.title)
      row.isEnabled = item.isEnabled && item.submenu == nil
      row.leadingLabelX = item.image == nil && item.state != .on ? 8 : 29
      row.icon.image = item.image ?? (item.state == .on ? style.symbol("checkmark") : nil)
      row.apply(style)
      row.label.font = style.font(-2)
      if item.title == "Delete…" || item.title == "Delete" { row.label.textColor = style.red }
      if item.state == .on {
        row.setAccessibilityValue(1)
        if top > 0 {
          row.paint(style.hover, Measures.rowRadius)
        } else if item.image != nil {
          let check = NSImageView(image: style.symbol("checkmark", size: Measures.foldSymbol)!)
          check.contentTintColor = style.muted
          row.put(check, width - 24, 9, 10, 10)
        }
      }
      if item.submenu != nil {
        let arrow = NSImageView(image: style.symbol("chevron.right", size: Measures.foldSymbol)!)
        arrow.contentTintColor = style.muted
        row.put(arrow, width - 23, 9, 9, 10)
        row.label.textColor = style.text
      }
      list.put(row, 4, y, width - 8, Measures.tabHeight)
      y += Measures.tabHeight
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
