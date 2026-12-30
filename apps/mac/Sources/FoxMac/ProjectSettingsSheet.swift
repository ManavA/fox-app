import AppKit
import FoxKit

@MainActor
final class ProjectSettingsSheet: NSObject {
  private let panel: NSPanel
  private let style: Style
  private let stack = NSStackView()
  private let feedback = NSTextField(wrappingLabelWithString: "")
  private var parent: NSWindow?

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
    let field = ProjectPickerField(string: value)
    field.delegate = field
    field.setAccessibilityLabel(label)
    field.font = style.font(-1)
    field.textColor = style.text
    field.isBezeled = false
    field.drawsBackground = false
    field.paint(style.panel, 8, style.muted.withAlphaComponent(0.7))
    field.heightAnchor.constraint(equalToConstant: 28).isActive = true
    add(label, field)
    return field
  }

  func choice(_ label: String, _ values: [String], _ value: String) -> Choice {
    let control = Choice(label, values, value) { _ in }
    control.useSettingsStyle(style, general: true)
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

  func check(_ label: String, _ checked: Bool) -> NSButton {
    let button = NSButton(checkboxWithTitle: label, target: nil, action: nil)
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
    button.paint(style.panel, 8, style.muted.withAlphaComponent(0.7))
    button.contentTintColor = destructive ? style.red : style.text
    button.widthAnchor.constraint(greaterThanOrEqualToConstant: button.intrinsicContentSize.width + 12).isActive = true
    button.heightAnchor.constraint(equalToConstant: 28).isActive = true
    return button
  }

  func present(on window: NSWindow, submit: String, showsCancel: Bool = true, save: @escaping () -> String?) {
    feedback.textColor = style.red
    feedback.font = style.font(-1)
    feedback.preferredMaxLayoutWidth = 462
    stack.addArrangedSubview(feedback)
    let cancel = button("Cancel") { [weak self] in self?.dismiss() }
    cancel.keyEquivalent = "\u{1b}"
    let done = button(submit) { [weak self] in
      guard let self else { return }
      if let error = save() { feedback.stringValue = error }
      else { dismiss() }
    }
    done.keyEquivalent = "\r"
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

  func dismiss() { parent?.endSheet(panel) }
}


final class ProjectPickerField: NSTextField, NSTextFieldDelegate {
  var pickerChange: ((String) -> Void)?

  func controlTextDidChange(_ notification: Notification) { pickerChange?(stringValue) }

  func setPickerValue(_ value: String) {
    stringValue = value
    currentEditor()?.string = value
    pickerChange?(value)
  }
}

final class ProjectPickerList: NSScrollView {
  init(height: CGFloat) {
    super.init(frame: .zero)
    drawsBackground = false
    hasVerticalScroller = true
    heightAnchor.constraint(equalToConstant: height).isActive = true
  }

  required init?(coder: NSCoder) { fatalError() }

  func show(_ rows: [NSView], resetScroll: Bool = true) {
    let body = Surface(frame: NSRect(x: 0, y: 0, width: 452, height: CGFloat(rows.count) * 30))
    for (index, row) in rows.enumerated() { body.put(row, 0, CGFloat(index) * 30, 452, 28) }
    let origin = contentView.bounds.origin
    documentView = body
    contentView.scroll(to: resetScroll ? .zero : origin)
    reflectScrolledClipView(contentView)
  }
}
