import AppKit

final class PermissionList: Surface {
  var rows = [PermissionRow]() {
    didSet {
      subviews = rows
      for row in rows { row.hovered = { [weak self, weak row] in self?.highlight(row) } }
      needsLayout = true
    }
  }
  private(set) var position = 0

  override var acceptsFirstResponder: Bool { true }

  func start(at index: Int) { highlight(rows.indices.contains(index) ? rows[index] : nil) }

  private func highlight(_ row: PermissionRow?) {
    guard let row, let index = rows.firstIndex(where: { $0 === row }) else { return }
    position = index
    for other in rows { other.marked = other === row }
  }

  func move(_ step: Int) {
    var next = position + step
    while rows.indices.contains(next), !rows[next].isEnabled { next += step }
    guard rows.indices.contains(next) else { return }
    highlight(rows[next])
    NSAccessibility.post(element: rows[next], notification: .focusedUIElementChanged)
  }

  override func keyDown(with event: NSEvent) {
    switch event.keyCode {
    case 125: move(1)
    case 126: move(-1)
    case 36, 49, 76: if rows.indices.contains(position), rows[position].isEnabled { rows[position].invoke() }
    default: super.keyDown(with: event)
    }
  }

  override func layout() {
    super.layout()
    for (index, row) in rows.enumerated() { put(row, 0, CGFloat(index) * 44, bounds.width, 44) }
  }
}

final class PermissionRow: ActionButton {
  var hovered: (() -> Void)?
  var marked = false { didSet { light() } }
  private let style: Style
  private let icon = NSImageView()
  private let check = NSImageView()
  private let name, detail: NSTextField

  init(_ title: String, detail text: String, symbol: String, selected: Bool, style: Style, _ action: @escaping () -> Void) {
    self.style = style
    name = style.label(title, -1, style.text, selected ? .medium : .regular)
    detail = style.label(text, -3, style.overlayMuted)
    super.init(frame: .zero)
    self.title = ""
    isBordered = false
    run = action
    target = self
    self.action = #selector(ActionButton.invoke)
    icon.image = style.symbol(symbol, size: Measures.standardSymbol)
    check.image = style.symbol("checkmark", size: Measures.compactSymbol)
    check.isHidden = !selected
    for view in [icon, check, name, detail] { view.setAccessibilityElement(false) }
    subviews = [icon, name, detail, check]
    setAccessibilityLabel(title)
    setAccessibilityHelp(text)
    setAccessibilityRole(.radioButton)
    setAccessibilityValue(selected ? 1 : 0)
    light()
    interaction = { [weak self] hover, _ in if hover { self?.hovered?() } }
  }

  required init?(coder: NSCoder) { fatalError() }

  override var isEnabled: Bool { didSet { light() } }

  private func light() {
    let lit = marked && isEnabled
    paint(lit ? style.overlayChosen : .clear, style.corner(7))
    name.textColor = lit ? style.overlayChosenInk : isEnabled ? style.text : style.overlayMuted
    detail.textColor = lit ? style.overlayChosenInk : style.overlayMuted
    icon.contentTintColor = lit ? style.overlayChosenInk : style.overlayMuted
    check.contentTintColor = lit ? style.overlayChosenInk : style.accent
  }
  override var isFlipped: Bool { true }
  override func hitTest(_ point: NSPoint) -> NSView? { super.hitTest(point) == nil ? nil : self }

  override func layout() {
    super.layout()
    put(icon, 10, 13, 18, 18)
    put(name, 36, 5, bounds.width - 70, 18)
    put(detail, 36, 23, bounds.width - 70, 16)
    put(check, bounds.width - 26, 14, 16, 16)
  }
}
