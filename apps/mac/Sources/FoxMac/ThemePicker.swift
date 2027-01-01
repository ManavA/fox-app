import AppKit

final class ThemePicker: NSPopUpButton {
  static func groupTitle(_ group: String) -> String {
    ["fox": "Fox", "t3-code": "T3 Code", "classics": "Classics", "vivid": "Vivid",
      "terminal": "Terminal", "accessible": "Accessible"][group] ?? group
  }

  private let choose: (Look) -> Void

  init(_ preferences: Preferences, choose: @escaping (Look) -> Void) {
    self.choose = choose
    super.init(frame: .zero, pullsDown: false)
    setAccessibilityLabel("Theme")
    target = self
    action = #selector(change)
    menu?.autoenablesItems = false

    var group: String?
    for look in Look.allCases {
      if group != look.group {
        if group != nil { menu?.addItem(.separator()) }
        let heading = NSMenuItem(title: NativeStrings.text(Self.groupTitle(look.group)), action: nil, keyEquivalent: "")
        heading.isEnabled = false
        menu?.addItem(heading)
        group = look.group
      }
      var preview = preferences
      preview.look = look
      let style = Style(preview, offscreen: true)
      let colors = [style.sidebar, style.canvas, style.text, style.accent]
      addItem(withTitle: look.label)
      guard let item = itemArray.last else { continue }
      item.indentationLevel = 1
      item.representedObject = look.id
      item.image = NSImage(size: NSSize(width: 40, height: 12), flipped: false) { rect in
        for (index, color) in colors.enumerated() {
          color.setFill()
          NSRect(x: CGFloat(index) * 10, y: 0, width: 10, height: 12).fill()
        }
        style.line.setStroke()
        NSBezierPath(rect: rect.insetBy(dx: 0.5, dy: 0.5)).stroke()
        return true
      }
    }
    select(itemArray.first { $0.representedObject as? String == preferences.look.id })
  }

  required init?(coder: NSCoder) { fatalError() }

  @objc private func change() {
    guard let id = selectedItem?.representedObject as? String, let look = Look(rawValue: id)
    else { return }
    choose(look)
  }
}
