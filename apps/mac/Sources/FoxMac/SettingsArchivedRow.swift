import AppKit

/// An archived chat. A click opens it; the menu holds the rest.
final class ArchivedChatRow: ActionButton {
  private let name, detail: NSTextField
  private let mark = NSImageView()
  private let back: ActionButton
  private let more: ActionButton

  init(_ style: Style, title: String, detail: String, actionName: String? = nil, mark: NSImage? = nil, back: ActionButton, menu: NSMenu, open: @escaping () -> Void) {
    name = style.label(title, -2, style.text)
    self.detail = style.label(detail, -3, style.muted)
    self.back = back
    more = style.button("", "ellipsis") {}
    super.init(frame: .zero)
    self.title = ""
    isBordered = false
    run = open
    target = self
    action = #selector(ActionButton.invoke)
    self.menu = menu
    setAccessibilityLabel([title, detail].joined(separator: ", "))
    setAccessibilityHelp(NativeStrings.text("Opens the chat"))
    more.setAccessibilityLabel(NativeStrings.text("Actions for") + " " + (actionName ?? title))
    more.toolTip = NativeStrings.text("Actions for") + " " + (actionName ?? title)
    more.run = { [weak more] in if let more { menu.popUp(positioning: nil, at: .zero, in: more) } }
    for label in [name, self.detail] {
      label.lineBreakMode = .byTruncatingTail
      label.setAccessibilityElement(false)
    }
    self.mark.image = mark ?? ProjectMark.none(style)
    self.mark.contentTintColor = style.muted
    self.mark.setAccessibilityElement(false)
    subviews = [self.mark, name, self.detail, back, more]
    interaction = { [weak self] over, pressed in self?.paint(over || pressed ? style.hover : .clear) }
    setChromeFocus(style.accent)
  }

  required init?(coder: NSCoder) { fatalError() }
  override var canBecomeKeyView: Bool { !isHiddenOrHasHiddenAncestor }

  override func layout() {
    super.layout()
    let inset = SettingsMeasures.inset, width = ceil(back.intrinsicContentSize.width)
    put(more, bounds.width - inset - 24, floor((bounds.height - 24) / 2), 24, 24)
    put(back, more.frame.minX - width - 8, floor((bounds.height - 24) / 2), width, 24)
    let left = inset + 24
    let space = back.frame.minX - left - 12
    put(mark, inset, floor((bounds.height - 16) / 2), 16, 16)
    let tall = ceil(name.intrinsicContentSize.height)
    let low = detail.stringValue.isEmpty ? 0 : ceil(detail.intrinsicContentSize.height)
    let y = floor((bounds.height - tall - low) / 2)
    put(name, left, y, space, tall)
    put(detail, left, y + tall, space, low)
  }

  override func hitTest(_ point: NSPoint) -> NSView? {
    guard let hit = super.hitTest(point) else { return nil }
    return hit.isDescendant(of: back) || hit.isDescendant(of: more) ? hit : self
  }
}
