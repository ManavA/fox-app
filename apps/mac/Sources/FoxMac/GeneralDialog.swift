import AppKit

@MainActor
final class GeneralDialog {
  let panel = NSPanel(contentRect: NSRect(x: 0, y: 0, width: 520, height: 240),
    styleMask: [.titled, .fullSizeContentView], backing: .buffered, defer: false)
  private let style: Style
  private let view = Surface()
  private let stack = NSStackView()
  private let scroll = NSScrollView()
  private let footer = NSStackView()
  private var width: CGFloat { panel.contentView?.bounds.width ?? 520 }

  init(_ style: Style) {
    self.style = style
    panel.appearance = style.appearance
    panel.titleVisibility = .hidden
    panel.titlebarAppearsTransparent = true
    panel.standardWindowButton(.closeButton)?.isHidden = true
    panel.standardWindowButton(.zoomButton)?.isHidden = true
    panel.standardWindowButton(.miniaturizeButton)?.isHidden = true
    panel.isReleasedWhenClosed = false
    panel.isOpaque = false
    panel.backgroundColor = .clear
    view.paint(style.panel, 16, style.line)
    view.layer?.masksToBounds = true
    panel.contentView = view
    stack.orientation = .vertical
    stack.alignment = .leading
    stack.spacing = 10
    scroll.drawsBackground = false
    scroll.hasVerticalScroller = true
    scroll.autohidesScrollers = true
    scroll.documentView = stack
    footer.orientation = .horizontal
    footer.alignment = .centerY
    footer.spacing = 8
    view.addSubview(scroll)
    view.addSubview(footer)
  }

  func clear() {
    for container in [stack, footer] {
      for child in container.arrangedSubviews {
        container.removeArrangedSubview(child)
        child.removeFromSuperview()
      }
    }
  }

  @discardableResult
  func note(_ text: String, heading: Bool = false) -> NSTextField {
    let label = NSTextField(wrappingLabelWithString: NativeStrings.text(text))
    label.font = style.font(heading ? 3 : -1, heading ? .semibold : .regular)
    label.textColor = heading ? style.text : style.muted
    let height = label.cell?.cellSize(forBounds: NSRect(x: 0, y: 0, width: width - 52, height: 2000)).height ?? 24
    add(label, height: ceil(height) + 2)
    return label
  }

  func step(_ number: Int, _ title: String) {
    let row = Surface()
    let badge = style.label(String(number), -2, style.muted, .medium)
    badge.alignment = .center
    badge.paint(style.panel, 10, style.line)
    row.put(badge, 0, 1, 21, 21)
    row.put(style.label(NativeStrings.text(title), 0, style.text, .medium), 30, 0, width - 82, 24)
    add(row, height: 24)
  }

  func option(_ label: String, on: Bool) -> NSButton {
    let style = self.style
    let row = Surface()
    let button = style.button("", nil) {}
    button.setAccessibilityRole(.checkBox)
    button.setAccessibilityLabel(label)
    button.isBordered = false
    button.imagePosition = .imageOnly
    button.state = on ? .on : .off
    func update(_ button: NSButton) {
      let checked = button.state == .on
      button.image = NSImage(systemSymbolName: checked ? "checkmark.square.fill" : "square",
        accessibilityDescription: nil)
      button.contentTintColor = checked ? style.accent : style.muted
      button.setAccessibilityValue(checked ? 1 : 0)
    }
    update(button)
    button.run = { [weak button] in
      guard let button else { return }
      button.state = button.state == .on ? .off : .on
      update(button)
    }
    row.put(button, 0, 0, 24, 24)
    row.put(style.label(label, -1), 30, 0, width - 82, 24)
    add(row, height: 24)
    return button
  }

  func add(_ control: NSView, height: CGFloat, width controlWidth: CGFloat? = nil) {
    stack.addArrangedSubview(control)
    control.widthAnchor.constraint(equalToConstant: controlWidth ?? width - 52).isActive = true
    control.heightAnchor.constraint(equalToConstant: height).isActive = true
    (control as? Choice)?.useSettingsStyle(style, general: true)
    (control as? SettingsSwitch)?.useTheme(style, general: true)
  }

  @discardableResult
  func button(_ title: String, primary: Bool = false, footer inFooter: Bool = false,
    _ action: @escaping () -> Void) -> ActionButton
  {
    let localized = NativeStrings.text(title)
    let button = style.button(localized, nil, action)
    button.paint(primary ? style.text : style.panel, 8, style.line)
    button.isBordered = false
    button.attributedTitle = NSAttributedString(string: localized, attributes: [
      .font: style.font(-1, .medium), .foregroundColor: primary ? style.canvas : style.text,
    ])
    if inFooter {
      footer.addArrangedSubview(button)
      button.widthAnchor.constraint(equalToConstant: button.intrinsicContentSize.width + 12).isActive = true
      button.heightAnchor.constraint(equalToConstant: 30).isActive = true
    } else {
      add(button, height: 30, width: button.intrinsicContentSize.width + 12)
    }
    return button
  }

  func layout() {
    let bodyHeight = stack.fittingSize.height
    let maximum = max(160, (panel.sheetParent?.contentView?.bounds.height ?? 720) - 104)
    let visible = min(bodyHeight, maximum)
    panel.setContentSize(NSSize(width: width, height: visible + 88))
    view.put(scroll, 24, 22, width - 48, visible)
    stack.frame = NSRect(x: 0, y: 0, width: width - 48, height: bodyHeight)
    let buttonWidth = footer.fittingSize.width
    view.put(footer, width - 24 - buttonWidth, visible + 42, buttonWidth, 30)
  }

  func present(on window: NSWindow, completion: @escaping () -> Void = {}) {
    layout()
    window.beginSheet(panel) { [self] _ in
      panel.orderOut(nil)
      completion()
    }
  }

  func close() {
    panel.sheetParent?.endSheet(panel)
  }
}

extension Settings {
  func confirmGeneral(
    _ title: String, message: String, action: String, perform: @escaping () -> Void
  ) {
    guard let window, window.attachedSheet == nil else { return }
    generalConfirmation(title, message: message, action: action, perform: perform).present(on: window)
  }

  func generalConfirmation(
    _ title: String, message: String, action: String, perform: @escaping () -> Void
  ) -> GeneralDialog {
    let dialog = GeneralDialog(workspace.s)
    dialog.note(title, heading: true)
    dialog.note(message)
    let cancel = dialog.button("Cancel", footer: true) { [weak dialog] in dialog?.close() }
    cancel.keyEquivalent = "\u{1b}"
    dialog.button(action, primary: true, footer: true) { [weak dialog] in
      dialog?.close()
      perform()
    }
    dialog.layout()
    return dialog
  }
}
