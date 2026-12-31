import AppKit
import FoxKit

@MainActor
final class ProjectSettingsSheet: NSObject {
  private let panel: NSPanel
  private let style: Style
  private let stack = NSStackView()
  private let feedback = NSTextField(wrappingLabelWithString: "")
  private var parent: NSWindow?
  var isSaving = false
  private var disabledDuringSave: [NSControl] = []
  private weak var cancelButton: ActionButton?
  private weak var commandTextView: NSTextView?
  private var commandWasEditable = false

  init(_ title: String, _ description: String, style: Style) {
    self.style = style
    panel = NSPanel(contentRect: NSRect(x: 0, y: 0, width: 510, height: 320),
      styleMask: [.titled, .fullSizeContentView], backing: .buffered, defer: false)
    super.init()
    panel.isReleasedWhenClosed = false
    panel.appearance = style.appearance
    panel.backgroundColor = style.canvas
    panel.titleVisibility = .hidden
    panel.titlebarAppearsTransparent = true
    stack.orientation = .vertical
    stack.alignment = .leading
    stack.spacing = 10
    let heading = style.label(title, 3, style.text, .semibold)
    stack.addArrangedSubview(heading)
    if !description.isEmpty {
      let detail = NSTextField(wrappingLabelWithString: description)
      detail.font = style.font(-1)
      detail.textColor = style.muted
      detail.preferredMaxLayoutWidth = 462
      stack.addArrangedSubview(detail)
    }
  }

  func field(_ label: String, _ value: String = "") -> ProjectPickerField {
    let field = ProjectPickerField(frame: .zero)
    field.stringValue = value
    field.delegate = field
    field.setAccessibilityLabel(label)
    field.font = style.font(-1)
    field.textColor = style.text
    field.isBezeled = false
    field.drawsBackground = false
    field.paint(style.settingsControlFill, style.corner(8), style.settingsContrastEdge)
    field.heightAnchor.constraint(equalToConstant: 28).isActive = true
    add(label, field)
    return field
  }

  func commandEditor(_ value: String) -> NSTextView {
    let scroll = NSScrollView()
    scroll.hasVerticalScroller = true
    scroll.drawsBackground = false
    scroll.paint(style.settingsControlFill, style.corner(8), style.settingsContrastEdge)
    scroll.heightAnchor.constraint(equalToConstant: 96).isActive = true
    let editor = ProjectCommandEditor(frame: NSRect(x: 0, y: 0, width: 462, height: 96))
    editor.placeholderColor = style.muted
    editor.setAccessibilityLabel("Command")
    editor.string = value
    editor.font = .monospacedSystemFont(ofSize: style.font(-1).pointSize, weight: .regular)
    editor.textColor = style.text
    editor.insertionPointColor = style.text
    editor.drawsBackground = false
    editor.textContainerInset = NSSize(width: 6, height: 7)
    editor.isRichText = false
    editor.isAutomaticQuoteSubstitutionEnabled = false
    editor.isAutomaticDashSubstitutionEnabled = false
    editor.isAutomaticTextReplacementEnabled = false
    editor.isVerticallyResizable = true
    editor.autoresizingMask = [.width]
    editor.textContainer?.widthTracksTextView = true
    scroll.documentView = editor
    commandTextView = editor
    stack.addArrangedSubview(style.label("Command", -1, style.text))
    block(scroll)
    return editor
  }

  func choice(_ label: String, _ values: [String], _ value: String) -> Choice {
    let control = Choice(label, values, value) { _ in }
    control.useSettingsStyle(style)
    control.heightAnchor.constraint(equalToConstant: 28).isActive = true
    add(label, control)
    return control
  }

  func searchableChoice(_ label: String, _ values: [String], _ value: String) -> NSComboBox {
    let control = NSComboBox()
    control.font = style.font(-1)
    control.textColor = style.text
    control.addItems(withObjectValues: values)
    control.completes = true
    control.numberOfVisibleItems = 12
    control.stringValue = value
    control.setAccessibilityLabel(label)
    control.heightAnchor.constraint(equalToConstant: 28).isActive = true
    add(label, control)
    return control
  }

  func toggle(_ label: String, _ enabled: Bool) -> SettingsSwitch {
    let control = SettingsSwitch(label, on: enabled) { _ in }
    control.useTheme(style)
    let title = style.label(label, -1, style.text)
    let row = NSStackView(views: [title, NSView(), control])
    row.alignment = .centerY
    row.edgeInsets = NSEdgeInsets(top: 0, left: 12, bottom: 0, right: 12)
    row.paint(style.settingsControlFill, style.corner(8), style.settingsContrastEdge)
    row.heightAnchor.constraint(equalToConstant: 36).isActive = true
    control.widthAnchor.constraint(equalToConstant: 34).isActive = true
    control.heightAnchor.constraint(equalToConstant: 22).isActive = true
    block(row)
    return control
  }

  func check(_ label: String, _ checked: Bool) -> ActionButton {
    let button = ActionButton(title: label, target: nil, action: nil)
    button.setButtonType(.switch)
    button.state = checked ? .on : .off
    stack.addArrangedSubview(button)
    return button
  }

  func add(_ label: String, _ view: NSView) {
    let row = NSStackView(views: [style.label(label, -1, style.text), view])
    row.distribution = .fill
    row.alignment = .centerY
    row.spacing = 12
    stack.addArrangedSubview(row)
    row.widthAnchor.constraint(equalToConstant: 462).isActive = true
    view.widthAnchor.constraint(greaterThanOrEqualToConstant: 190).isActive = true
  }

  func block(_ view: NSView) {
    stack.addArrangedSubview(view)
    view.widthAnchor.constraint(equalToConstant: 462).isActive = true
  }

  @discardableResult func note(_ text: String) -> NSTextField {
    let label = NSTextField(wrappingLabelWithString: text)
    label.font = style.font(-1)
    label.textColor = style.muted
    label.preferredMaxLayoutWidth = 462
    stack.addArrangedSubview(label)
    return label
  }

  func action(_ title: String, destructive: Bool = false, run: @escaping () -> Void) {
    stack.addArrangedSubview(button(title, destructive: destructive, run: run))
  }

  private func button(_ title: String, destructive: Bool = false, run: @escaping () -> Void) -> ActionButton {
    let button = style.button(title, nil, run)
    button.paint(style.settingsControlFill, style.corner(14), style.settingsContrastEdge)
    button.contentTintColor = destructive ? style.red : style.text
    button.widthAnchor.constraint(greaterThanOrEqualToConstant: button.intrinsicContentSize.width + 12).isActive = true
    button.heightAnchor.constraint(equalToConstant: 28).isActive = true
    return button
  }

  func present(on window: NSWindow, submit: String, showsCancel: Bool = true, dismissOnSave: Bool = true, save: @escaping () -> String?) {
    feedback.textColor = style.red
    feedback.font = style.font(-1)
    feedback.preferredMaxLayoutWidth = 462
    if !dismissOnSave {
      feedback.widthAnchor.constraint(equalToConstant: 462).isActive = true
      feedback.heightAnchor.constraint(equalToConstant: 34).isActive = true
    }
    stack.addArrangedSubview(feedback)
    let cancel = button("Cancel") { [weak self] in self?.dismiss() }
    cancel.keyEquivalent = "\u{1b}"
    cancelButton = cancel
    let done = button(submit) { [weak self] in
      guard let self, !isSaving else { return }
      if let error = save() { feedback.stringValue = error }
      else if dismissOnSave { dismiss() }
    }
    done.keyEquivalent = commandTextView == nil ? "\r" : ""
    let footer = NSStackView(views: showsCancel ? [NSView(), cancel, done] : [NSView(), done])
    footer.spacing = 8
    footer.distribution = .fill
    stack.addArrangedSubview(footer)
    footer.widthAnchor.constraint(equalToConstant: 462).isActive = true
    let content = Surface()
    content.paint(style.canvas)
    let scroll = NSScrollView()
    scroll.drawsBackground = false
    scroll.hasVerticalScroller = true
    let body = Surface()
    let height = max(100, stack.fittingSize.height)
    body.frame = NSRect(x: 0, y: 0, width: 510, height: height + 48)
    body.put(stack, 24, 24, 462, height)
    scroll.documentView = body
    let visibleHeight = min(height + 48, 690)
    content.put(scroll, 0, 0, 510, visibleHeight)
    panel.contentView = content
    panel.setContentSize(.init(width: 510, height: visibleHeight))
    parent = window
    window.beginSheet(panel) { [self] _ in parent = nil }
  }

  func confirm(_ title: String, _ message: String, run: @escaping () -> Void) {
    let alert = NSAlert()
    alert.messageText = title
    alert.informativeText = message
    alert.addButton(withTitle: "Cancel")
    alert.addButton(withTitle: "Delete action").hasDestructiveAction = true
    alert.beginSheetModal(for: panel) { if $0 == .alertSecondButtonReturn { run() } }
  }

  func beginSave() {
    isSaving = true
    commandWasEditable = commandTextView?.isEditable == true
    commandTextView?.isEditable = false
    feedback.stringValue = ""
    func controls(in view: NSView) -> [NSControl] {
      if let control = view as? NSControl { return [control] }
      return view.subviews.flatMap(controls(in:))
    }
    disabledDuringSave = controls(in: stack).filter { $0 !== cancelButton && $0.isEnabled }
    disabledDuringSave.forEach { $0.isEnabled = false }
  }

  func finishSave(_ error: String?) {
    isSaving = false
    commandTextView?.isEditable = commandWasEditable
    disabledDuringSave.forEach { $0.isEnabled = true }
    disabledDuringSave.removeAll()
    feedback.stringValue = error ?? ""
    if error == nil { dismiss() }
  }

  func dismiss() { parent?.endSheet(panel) }
}


private final class ProjectCommandEditor: NSTextView {
  var placeholderColor = NSColor.labelColor

  override func didChangeText() {
    super.didChangeText()
    needsDisplay = true
  }

  override func draw(_ dirtyRect: NSRect) {
    super.draw(dirtyRect)
    guard string.isEmpty, let font else { return }
    ("bun test" as NSString).draw(at: NSPoint(x: 11, y: 7),
      withAttributes: [.font: font, .foregroundColor: placeholderColor])
  }
}

final class ProjectPickerField: NSTextField, NSTextFieldDelegate {
  var pickerChange: ((String) -> Void)?
  var pickerMove: ((Int) -> Void)?
  var pickerSubmit: (() -> Void)?

  override init(frame frameRect: NSRect = .zero) {
    super.init(frame: frameRect)
    cell = ProjectNameCell(textCell: "")
  }

  required init?(coder: NSCoder) { fatalError() }

  func control(_ control: NSControl, textView: NSTextView, doCommandBy commandSelector: Selector) -> Bool {
    switch commandSelector {
    case #selector(NSResponder.moveUp(_:)) where pickerMove != nil: pickerMove?(-1)
    case #selector(NSResponder.moveDown(_:)) where pickerMove != nil: pickerMove?(1)
    case #selector(NSResponder.insertNewline(_:)) where pickerSubmit != nil: pickerSubmit?()
    default: return false
    }
    return true
  }

  func controlTextDidChange(_ notification: Notification) { pickerChange?(stringValue) }

  func setPickerValue(_ value: String) {
    stringValue = value
    currentEditor()?.string = value
    pickerChange?(value)
  }
}

final class ProjectPickerList: NSScrollView {
  var didScroll: (() -> Void)?

  init(height: CGFloat) {
    super.init(frame: .zero)
    drawsBackground = false
    hasVerticalScroller = true
    heightAnchor.constraint(equalToConstant: height).isActive = true
  }

  required init?(coder: NSCoder) { fatalError() }

  func show(_ rows: [NSView], resetScroll: Bool = true, rowHeight: CGFloat = 30, width: CGFloat = 452, firstRowGap: CGFloat = 0) {
    let extra = rows.count > 1 ? firstRowGap : 0
    let body = Surface(frame: NSRect(x: 0, y: 0, width: width, height: CGFloat(rows.count) * rowHeight + extra))
    if extra > 0 {
      let divider = Surface()
      divider.paint(NSColor.separatorColor)
      body.put(divider, 8, rowHeight + extra / 2, width - 16, 0.5)
    }
    for (index, row) in rows.enumerated() {
      body.put(row, 0, CGFloat(index) * rowHeight + (index == 0 ? 0 : extra), width, rowHeight - 2)
    }
    let origin = contentView.bounds.origin
    documentView = body
    contentView.scroll(to: resetScroll ? .zero : origin)
    reflectScrolledClipView(contentView)
  }

  override func reflectScrolledClipView(_ clipView: NSClipView) {
    super.reflectScrolledClipView(clipView)
    didScroll?()
  }

  func reveal(_ index: Int, rowHeight: CGFloat) {
    documentView?.scrollToVisible(NSRect(x: 0, y: CGFloat(index) * rowHeight, width: 1, height: rowHeight))
  }
}
