import AppKit

/// A dangerous question is never answered by a quick Return: the key presses the safe button.
final class DialogPanel: NSPanel {
  weak var safe: ActionButton?
  var protectsReturn = false

  private func answers(_ event: NSEvent) -> Bool {
    guard protectsReturn, [36, 76].contains(event.keyCode),
      event.modifierFlags.isDisjoint(with: [.command, .control, .option, .shift]) else { return false }
    if !event.isARepeat, let safe, safe.isEnabled { safe.performClick(nil) }
    return true
  }

  override func performKeyEquivalent(with event: NSEvent) -> Bool {
    answers(event) || super.performKeyEquivalent(with: event)
  }

  override func keyDown(with event: NSEvent) {
    if !answers(event) { super.keyDown(with: event) }
  }
}

@MainActor
final class GeneralDialog {
  let panel = DialogPanel(contentRect: NSRect(x: 0, y: 0, width: 520, height: 240),
    styleMask: [.titled, .fullSizeContentView], backing: .buffered, defer: false)
  private let style: Style
  private let language: String?
  private weak var presentingWindow: NSWindow?
  var isPresented: Bool { presentingWindow != nil }
  private let view = GeneralDialogSurface()
  var dropped: (([URL]) -> Bool)? {
    get { view.dropped }
    set {
      view.dropped = newValue
      if newValue != nil { view.registerForDraggedTypes([.fileURL]) }
    }
  }
  private let stack = NSStackView()
  private let scroll = OverlayScroll()
  private let footer = NSStackView()
  private var tile: NSView?
  private var placed = false
  private var leading: CGFloat { tile == nil ? 24 : 88 }
  var contentWidth: CGFloat { width - leading - 28 }
  private var options: [NSButton] = []
  private weak var safe: ActionButton?
  private(set) var answers: [ActionButton] = []
  private var ended: (() -> Void)?
  private var width: CGFloat { panel.contentView?.bounds.width ?? 520 }

  init(_ style: Style, language: String? = nil, width: CGFloat = 520) {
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
    panel.setContentSize(NSSize(width: width, height: 240))
    view.paint(style.glassSurface(style.overlaySurface), style.corner(Overlay.corner), style.overlayEdge)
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

  func text(_ source: String) -> String { NativeStrings.text(source, language: language ?? NativeStrings.choice) }

  func clear() {
    options.removeAll()
    safe = nil
    panel.safe = nil
    panel.protectsReturn = false
    for container in [stack, footer] {
      for child in container.arrangedSubviews {
        container.removeArrangedSubview(child)
        child.removeFromSuperview()
      }
    }
  }

  func icon(_ symbol: String, _ hue: SoftHue) {
    tile?.removeFromSuperview()
    let tile = SoftTile(symbol, hue, side: 52, style: style)
    view.addSubview(tile)
    self.tile = tile
  }

  @discardableResult
  func note(_ text: String, heading: Bool = false) -> NSTextField {
    let label = MaskingLabel(wrappingLabelWithString: self.text(text))
    label.font = heading ? style.soft(tile == nil ? 17 : 15, .semibold) : style.soft(13)
    label.textColor = heading ? style.text : style.overlayMuted
    label.isSelectable = false
    let height = label.cell?.cellSize(forBounds: NSRect(x: 0, y: 0, width: contentWidth, height: 2000)).height ?? 24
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
      attributes: [.font: style.font(-1), .foregroundColor: style.overlayMuted])
    content.append(NSAttributedString(string: self.text(link), attributes: [
      .font: style.font(-1), .link: url,
    ]))
    text.linkTextAttributes = [.foregroundColor: style.overlayMuted, .underlineStyle: NSUnderlineStyle.single.rawValue]
    text.textStorage?.setAttributedString(content)
    let height = content.boundingRect(with: NSSize(width: contentWidth, height: 2000),
      options: [.usesLineFragmentOrigin]).height
    add(text, height: ceil(height) + 6)
  }

  func step(_ number: Int, _ title: String, done: Bool = false) {
    let row = Surface()
    let ink = done ? style.green : style.overlayMuted
    let badge = style.label(done ? "✓" : String(number), -2, ink, .medium)
    badge.alignment = .center
    badge.paint(ink.withAlphaComponent(0.16), style.corner(10))
    if done { badge.setAccessibilityLabel(text("Done")) }
    row.put(badge, 0, 1, 21, 21)
    row.put(style.label(text(title), 0, style.text, .medium), 30, 0, contentWidth - 30, 24)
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
    caption.textColor = style.overlayMuted
    caption.alignment = .right
    button.put(caption, contentWidth - 188, 3, 188, 20)
    caption.setAccessibilityElement(false)
    func update(_ button: NSButton) {
      let checked = button.state == .on
      button.image = NSImage(systemSymbolName: checked ? "checkmark.circle.fill" : "circle", accessibilityDescription: nil).map { mark in
        let spaced = NSImage(size: NSSize(width: mark.size.width + 6, height: mark.size.height), flipped: false) { _ in
          mark.draw(in: NSRect(origin: .zero, size: mark.size))
          return true
        }
        spaced.isTemplate = true
        return spaced
      }
      button.contentTintColor = checked ? style.accent : style.text
      button.attributedTitle = NSAttributedString(string: button.title, attributes: [
        .font: button.font ?? style.font(-2), .foregroundColor: checked ? style.accent : style.text,
      ])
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
    control.widthAnchor.constraint(equalToConstant: controlWidth ?? contentWidth).isActive = true
    control.heightAnchor.constraint(equalToConstant: height).isActive = true
    (control as? Choice)?.useSettingsStyle(style)
    (control as? SettingsSwitch)?.useTheme(style)
  }

  @discardableResult
  func button(_ title: String, primary: Bool = false, destructive: Bool = false, footer inFooter: Bool = false,
    _ action: @escaping () -> Void) -> ActionButton
  {
    let localized = text(title)
    let button = destructive ? DangerButton(localized, filled: primary, style: style, action: action)
      : SoftButton(localized, primary ? .primary : .second, style: style, action: action)
    if inFooter, !primary, !destructive, ["Cancel", "Close", "Done"].contains(title) {
      button.keyEquivalent = "\u{1b}"
      safe = button
    }
    if destructive {
      button.keyEquivalent = ""
      panel.protectsReturn = true
    }
    if inFooter {
      footer.addArrangedSubview(button)
      button.heightAnchor.constraint(equalToConstant: SoftButton.height).isActive = true
    } else {
      add(button, height: SoftButton.height, width: button.intrinsicContentSize.width)
    }
    return button
  }

  private func guardDanger() {
    panel.protectsReturn = (footer.arrangedSubviews + stack.arrangedSubviews).contains { $0 is DangerButton }
    guard let safe, panel.protectsReturn else {
      panel.safe = nil
      return
    }
    guard panel.safe !== safe else { return }
    safe.takesFocus = true
    panel.safe = safe
    panel.initialFirstResponder = safe
  }

  func layout() {
    guardDanger()
    let above = placed ? max(0, stack.bounds.height - scroll.documentVisibleRect.maxY) : 0
    placed = true
    let bodyHeight = stack.fittingSize.height
    let maximum = max(160, (panel.sheetParent?.contentView?.bounds.height ?? 720) - 104)
    let visible = min(bodyHeight, maximum)
    let body = max(visible, tile == nil ? 0 : 52)
    panel.setContentSize(NSSize(width: width, height: body + 82))
    if let tile { view.put(tile, 20, 20, 52, 52) }
    view.put(scroll, leading, 20 + floor((body - visible) / 2), width - leading - 24, visible)
    stack.frame = NSRect(x: 0, y: 0, width: width - leading - 24, height: bodyHeight)
    stack.scroll(NSPoint(x: 0, y: max(0, bodyHeight - visible - above)))
    let buttonWidth = footer.fittingSize.width
    view.put(footer, width - 20 - buttonWidth, body + 34, buttonWidth, SoftButton.height)
  }

  func present(on window: NSWindow, completion: @escaping () -> Void = {}) {
    layout()
    presentingWindow = window
    window.beginSheet(panel) { [self] _ in
      presentingWindow = nil
      panel.orderOut(nil)
      finish()
      completion()
    }
  }

  private var alone = false

  /// For a question while the main window is away. Returns after the answer.
  func runAlone() {
    layout()
    panel.center()
    alone = true
    NSApp.runModal(for: panel)
    alone = false
    panel.orderOut(nil)
    finish()
  }

  private func finish() {
    let run = ended
    ended = nil
    run?()
  }

  func close() {
    if alone { NSApp.stopModal() }
    else if let presentingWindow { presentingWindow.endSheet(panel, returnCode: .OK) }
    else { finish() }
  }
}

private final class GeneralDialogSurface: Surface {
  var dropped: (([URL]) -> Bool)?
  override func draggingEntered(_ sender: any NSDraggingInfo) -> NSDragOperation {
    dropped != nil && !FileDrop.urls(sender.draggingPasteboard).isEmpty ? .copy : []
  }
  override func performDragOperation(_ sender: any NSDraggingInfo) -> Bool {
    dropped?(FileDrop.urls(sender.draggingPasteboard)) == true
  }
}

private final class GeneralOptionDetail: MaskingLabel {
  override func hitTest(_ point: NSPoint) -> NSView? { nil }
}

extension GeneralDialog {
  enum Kind { case cancel, plain, primary, danger }

  /// `answer` runs once after the dialog has closed, with the number of the pressed button or nil.
  static func ask(_ style: Style, title: String, message: String = "", symbol: String = "questionmark",
    hue: SoftHue = .blue, width: CGFloat = 420, buttons: [(title: String, kind: Kind)],
    answer: @escaping (Int?) -> Void
  ) -> GeneralDialog {
    let dialog = GeneralDialog(style, width: width)
    dialog.icon(symbol, hue)
    dialog.note(title, heading: true)
    if !message.isEmpty { dialog.note(message) }
    var pressed: Int?
    dialog.ended = { answer(pressed) }
    dialog.answers = buttons.enumerated().map { index, item in
      let button = dialog.button(item.title, primary: item.kind == .primary || item.kind == .danger,
        destructive: item.kind == .danger, footer: true) { [weak dialog] in
        pressed = index
        dialog?.close()
      }
      if item.kind == .cancel {
        button.keyEquivalent = "\u{1b}"
        dialog.safe = button
      }
      return button
    }
    dialog.layout()
    return dialog
  }

  /// A question about access. Escape declines it and no key allows it.
  static func consent(_ style: Style, title: String, message: String, allow: String, decline: String = "Cancel",
    symbol: String = "lock.shield", answer: @escaping (Bool) -> Void
  ) -> GeneralDialog {
    ask(style, title: title, message: message, symbol: symbol, hue: .orange, width: 460,
      buttons: [(decline, .cancel), (allow, .plain)]) { answer($0 == 1) }
  }

  func well(_ field: NSTextField, label: String) {
    field.font = style.soft(13)
    field.textColor = style.text
    field.isBezeled = false
    field.drawsBackground = false
    field.focusRingType = .none
    field.setAccessibilityLabel(text(label))
    let well = Surface()
    well.paint(style.text.withAlphaComponent(0.08), style.corner(9))
    let height = ceil(field.intrinsicContentSize.height)
    well.put(field, 8, floor((Overlay.field - height) / 2), contentWidth - 16, height)
    add(well, height: Overlay.field)
  }

  static func confirmation(_ style: Style, title: String, message: String,
    action: String, destructive: Bool = false, language: String? = nil, symbol: String? = nil,
    perform: @escaping () -> Void
  ) -> GeneralDialog {
    let dialog = GeneralDialog(style, language: language, width: 420)
    dialog.icon(symbol ?? (action == "Archive" ? "archivebox" : !destructive ? "questionmark"
      : action.hasPrefix("Delete") ? "trash" : "exclamationmark.triangle"), destructive ? .red : .blue)
    dialog.note(title, heading: true)
    if !message.isEmpty { dialog.note(message) }
    dialog.button("Cancel", footer: true) { [weak dialog] in dialog?.close() }
    dialog.button(action, primary: true, destructive: destructive, footer: true) { [weak dialog] in
      dialog?.close()
      perform()
    }
    dialog.layout()
    return dialog
  }

  static func question(_ style: Style, title: String, message: String, initial: String, action: String,
    done: @escaping (String) -> Void
  ) -> (dialog: GeneralDialog, field: LiteralTextField) {
    let dialog = GeneralDialog(style, width: 420)
    dialog.icon("pencil", .blue)
    dialog.note(title, heading: true)
    dialog.note(message)
    let field = LiteralTextField(string: initial)
    dialog.well(field, label: title)
    dialog.button("Cancel", footer: true) { [weak dialog] in dialog?.close() }
    dialog.button(action, primary: true, footer: true) { [weak dialog, weak field] in
      let value = field?.stringValue.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
      guard !value.isEmpty else { return }
      dialog?.close()
      done(value)
    }
    dialog.panel.initialFirstResponder = field
    dialog.layout()
    return (dialog, field)
  }
}
