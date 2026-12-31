import AppKit

@MainActor
final class GeneralDialog {
  let panel = NSPanel(contentRect: NSRect(x: 0, y: 0, width: 520, height: 240),
    styleMask: [.titled, .fullSizeContentView], backing: .buffered, defer: false)
  private let style: Style
  private let language: String?
  private weak var presentingWindow: NSWindow?
  var isPresented: Bool { presentingWindow != nil }
  private let view = Surface()
  private let stack = NSStackView()
  private let scroll = OverlayScroll()
  private let footer = NSStackView()
  var contentWidth: CGFloat { width - 52 }
  private var options: [NSButton] = []
  private var width: CGFloat { panel.contentView?.bounds.width ?? 520 }

  init(_ style: Style, language: String? = nil) {
    self.style = style
    self.language = language
    panel.appearance = style.appearance
    panel.titleVisibility = .hidden
    panel.titlebarAppearsTransparent = true
    panel.standardWindowButton(.closeButton)?.isHidden = true
    panel.standardWindowButton(.zoomButton)?.isHidden = true
    panel.standardWindowButton(.miniaturizeButton)?.isHidden = true
    panel.isReleasedWhenClosed = false
    panel.isOpaque = false
    panel.backgroundColor = .clear
    view.paint(style.panel, style.corner(16), style.line)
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

  func text(_ source: String) -> String { NativeStrings.text(source, language: language) }

  func clear() {
    options.removeAll()
    for container in [stack, footer] {
      for child in container.arrangedSubviews {
        container.removeArrangedSubview(child)
        child.removeFromSuperview()
      }
    }
  }

  @discardableResult
  func note(_ text: String, heading: Bool = false) -> NSTextField {
    let label = NSTextField(wrappingLabelWithString: self.text(text))
    label.font = style.font(heading ? 3 : -1, heading ? .semibold : .regular)
    label.textColor = heading ? style.text : style.muted
    let height = label.cell?.cellSize(forBounds: NSRect(x: 0, y: 0, width: width - 52, height: 2000)).height ?? 24
    add(label, height: ceil(height) + 2)
    return label
  }

  func resizeNote(_ label: NSTextField) {
    let height = label.cell?.cellSize(forBounds: NSRect(x: 0, y: 0, width: contentWidth, height: 2000)).height ?? 24
    label.constraints.first { $0.firstAttribute == .height }?.constant = label.stringValue.isEmpty ? 0 : ceil(height) + 2
    layout()
  }

  func linkedNote(_ description: String, link: String, url: URL) {
    let text = NSTextView()
    text.drawsBackground = false
    text.isEditable = false
    text.textContainerInset = .zero
    text.textContainer?.lineFragmentPadding = 0
    text.textContainer?.containerSize = NSSize(width: contentWidth, height: 2000)
    let content = NSMutableAttributedString(string: self.text(description) + " ",
      attributes: [.font: style.font(-1), .foregroundColor: style.muted])
    content.append(NSAttributedString(string: self.text(link), attributes: [
      .font: style.font(-1), .link: url,
    ]))
    text.linkTextAttributes = [.foregroundColor: style.muted, .underlineStyle: NSUnderlineStyle.single.rawValue]
    text.textStorage?.setAttributedString(content)
    let height = content.boundingRect(with: NSSize(width: contentWidth, height: 2000),
      options: [.usesLineFragmentOrigin]).height
    add(text, height: ceil(height) + 6)
  }

  func step(_ number: Int, _ title: String, done: Bool = false) {
    let row = Surface()
    let ink = done ? style.green : style.muted
    let badge = style.label(done ? "✓" : String(number), -2, ink, .medium)
    badge.alignment = .center
    badge.paint(style.panel, style.corner(10), done ? ink : style.line)
    if done { badge.setAccessibilityLabel(text("Done")) }
    row.put(badge, 0, 1, 21, 21)
    row.put(style.label(text(title), 0, style.text, .medium), 30, 0, width - 82, 24)
    add(row, height: 24)
  }

  func option(_ label: String, detail: String?, on: Bool, changed: @escaping (Bool) -> Void) -> NSButton {
    let style = self.style
    let button = style.button(label, nil) {}
    button.setAccessibilityRole(.checkBox)
    button.isBordered = false
    button.alignment = .left
    button.imagePosition = .imageLeading
    button.setButtonType(.toggle)
    button.state = on ? .on : .off
    let caption = GeneralOptionDetail(labelWithString: detail ?? "")
    caption.font = style.font(-2)
    caption.textColor = style.muted
    caption.alignment = .right
    button.put(caption, contentWidth - 188, 3, 188, 20)
    caption.setAccessibilityElement(false)
    func update(_ button: NSButton) {
      let checked = button.state == .on
      button.image = NSImage(systemSymbolName: checked ? "checkmark.square.fill" : "square",
        accessibilityDescription: nil)
      button.contentTintColor = checked ? style.text : style.muted
      button.setAccessibilityValue(checked ? 1 : 0)
    }
    update(button)
    button.run = { [weak button] in
      guard let button else { return }
      update(button)
      changed(button.state == .on)
    }
    options.append(button)
    add(button, height: 24)
    return button
  }

  func disableOptions() { options.forEach { $0.isEnabled = false } }

  func add(_ control: NSView, height: CGFloat, width controlWidth: CGFloat? = nil) {
    stack.addArrangedSubview(control)
    control.widthAnchor.constraint(equalToConstant: controlWidth ?? width - 52).isActive = true
    control.heightAnchor.constraint(equalToConstant: height).isActive = true
    (control as? Choice)?.useSettingsStyle(style, general: true)
    (control as? SettingsSwitch)?.useTheme(style)
  }

  @discardableResult
  func button(_ title: String, primary: Bool = false, destructive: Bool = false, footer inFooter: Bool = false,
    _ action: @escaping () -> Void) -> ActionButton
  {
    let localized = text(title)
    let button = style.button(localized, nil, action)
    let danger = style.dark ? style.red.mixed(toward: NSColor(rgb: 0), amount: 0.35) : style.red
    button.paint(destructive ? danger : primary ? style.text : style.panel, style.corner(8), style.line)
    button.isBordered = false
    button.attributedTitle = NSAttributedString(string: localized, attributes: [
      .font: style.font(-1, .medium), .foregroundColor: destructive ? NSColor.white : primary ? style.canvas : style.text,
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
    presentingWindow = window
    window.beginSheet(panel) { [self] _ in
      presentingWindow = nil
      panel.orderOut(nil)
      completion()
    }
  }

  func close() {
    presentingWindow?.endSheet(panel, returnCode: .OK)
  }
}

private final class GeneralOptionDetail: NSTextField {
  override func hitTest(_ point: NSPoint) -> NSView? { nil }
}

extension GeneralDialog {
  static func confirmation(_ style: Style, title: String, message: String,
    action: String, destructive: Bool = false, language: String? = nil, perform: @escaping () -> Void
  ) -> GeneralDialog {
    let dialog = GeneralDialog(style, language: language)
    dialog.note(title, heading: true)
    if !message.isEmpty { dialog.note(message) }
    let cancel = dialog.button("Cancel", footer: true) { [weak dialog] in dialog?.close() }
    cancel.keyEquivalent = "\u{1b}"
    dialog.button(action, primary: !destructive, destructive: destructive, footer: true) { [weak dialog] in
      dialog?.close()
      perform()
    }
    dialog.layout()
    return dialog
  }
}
