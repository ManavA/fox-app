import AppKit

final class ChangesRefPicker: Surface, NSSearchFieldDelegate {
  let search = NSSearchField()
  private let scroll = OverlayScroll()
  private let list = Surface()
  private let style: Style
  private let choice: (String?) -> Void
  private let selected: String?
  private var message = "Loading refs…"
  var refs = [String]() {
    didSet { message = "No matching refs."; updateRows() }
  }

  init(_ style: Style, selected: String?, choose: @escaping (String?) -> Void) {
    self.style = style
    self.selected = selected
    choice = choose
    super.init(frame: NSRect(x: 0, y: 0, width: 284, height: 290))
    paint(style.panel)
    search.placeholderString = "Find a ref"
    search.delegate = self
    scroll.drawsBackground = false
    scroll.hasVerticalScroller = true
    scroll.documentView = list
    subviews = [search, scroll]
    updateRows()
  }

  required init?(coder: NSCoder) { fatalError() }

  override func layout() {
    super.layout()
    put(search, 8, 8, bounds.width - 16, 26)
    put(scroll, 4, 41, bounds.width - 8, bounds.height - 45)
    updateRows()
  }

  func showError(_ error: String) { message = error; updateRows() }
  func controlTextDidChange(_ notification: Notification) { updateRows() }

  private func updateRows() {
    let query = search.stringValue
    let filtered = refs.filter { query.isEmpty || $0.localizedCaseInsensitiveContains(query) }
    let choices: [String?] = (query.isEmpty || "Automatic".localizedCaseInsensitiveContains(query) ? [nil] : [])
      + filtered.map(Optional.some)
    let width = max(0, scroll.contentSize.width)
    list.subviews = []
    var y: CGFloat = 0
    for ref in choices {
      let row = style.button(ref ?? "Automatic", ref == selected ? "checkmark" : nil) { [weak self] in
        self?.choice(ref)
      }
      row.alignment = .left
      row.imagePosition = .imageLeading
      row.lineBreakMode = .byTruncatingMiddle
      list.put(row, 4, y, max(0, width - 8), 28)
      y += 28
    }
    if filtered.isEmpty {
      list.put(style.label(message, -2, style.muted), 8, y, max(0, width - 16), 24)
      y += 24
    }
    list.frame = NSRect(x: 0, y: 0, width: width, height: y)
  }
}
