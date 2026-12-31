import AppKit

@MainActor
final class SettingsForm {
  let dialog: GeneralDialog
  private let style: Style
  private let verb: String
  private let problem: NSTextField
  private weak var first: NSView?
  private var save: () -> String? = { nil }
  private var closed: () -> Void = {}
  private var saved = false
  var second: (title: String, run: () -> Void)?

  init(_ style: Style, title: String, verb: String = "Save", language: String? = NativeStrings.choice) {
    self.style = style
    self.verb = verb
    dialog = GeneralDialog(style, language: language)
    dialog.note(title, heading: true)
    problem = NSTextField(wrappingLabelWithString: "")
    problem.font = style.font(-1)
    problem.textColor = style.red
  }

  func add(_ label: String, _ control: NSView, height: CGFloat) {
    let row = Surface()
    let title = style.label(dialog.text(label), -1, style.muted, .medium)
    title.setAccessibilityElement(false)
    row.put(title, 0, 0, dialog.contentWidth, 19)
    row.put(control, 0, 22, dialog.contentWidth, height)
    (control as? Choice)?.useSettingsStyle(style)
    if !(control is Choice), first == nil { first = control }
    dialog.add(row, height: height + 22)
  }

  func block(_ control: NSView, height: CGFloat) { dialog.add(control, height: height) }

  func resize(_ control: NSView, to height: CGFloat) {
    control.constraints.first { $0.firstAttribute == .height && $0.secondItem == nil }?.constant = height
    dialog.layout()
  }

  @discardableResult
  func field(_ label: String, value: String = "", secure: Bool = false) -> NSTextField {
    let input = secure ? NSSecureTextField(string: value) : LiteralTextField(string: value)
    input.cell = secure ? SettingsSecretCell(textCell: value) : ProjectNameCell(textCell: value)
    input.isEditable = true
    input.isSelectable = true
    input.isBezeled = false
    input.drawsBackground = false
    input.cell?.isScrollable = true
    input.cell?.usesSingleLineMode = true
    input.font = style.font(-1)
    input.textColor = style.text
    input.paint(style.settingsControlFill, style.corner(8), style.settingsContrastEdge)
    input.setAccessibilityLabel(dialog.text(label))
    add(label, input, height: 28)
    return input
  }

  func multiline(_ label: String, value: String = "") -> NSTextView {
    let scroll = NSTextView.scrollableTextView()
    let input = scroll.documentView as! NSTextView
    input.isRichText = false
    input.string = value
    input.font = style.font(-1)
    input.textColor = style.text
    input.insertionPointColor = style.text
    input.drawsBackground = false
    input.textContainerInset = NSSize(width: 5, height: 7)
    input.setAccessibilityLabel(dialog.text(label))
    scroll.drawsBackground = false
    scroll.borderType = .noBorder
    let frame = Surface()
    frame.paint(style.settingsControlFill, style.corner(8), style.settingsContrastEdge)
    frame.put(scroll, 1, 1, dialog.contentWidth - 2, 98)
    if first == nil { first = input }
    add(label, frame, height: 100)
    return input
  }

  func note(_ value: String) { dialog.note(value) }

  func dismiss() { dialog.close() }

  func present(on window: NSWindow, onClose: @escaping () -> Void = {}, save: @escaping () -> String?) {
    closed = onClose
    finish(save)
    dialog.present(on: window) { [self] in if !saved { closed() } }
    if let first { dialog.panel.makeFirstResponder(first) }
  }

  func finish(_ save: @escaping () -> String?) {
    self.save = save
    dialog.add(problem, height: 0)
    if verb != "Done" {
      dialog.button("Cancel", footer: true) { [self] in dialog.close() }.keyEquivalent = "\u{1b}"
    }
    if let second {
      dialog.button(second.title, footer: true) { [self] in
        saved = true
        dialog.close()
        second.run()
      }
    }
    let done = dialog.button(verb, primary: true, footer: true) { [self] in submit() }
    done.keyEquivalent = "\r"
  }

  func submit() {
    if let text = save() {
      problem.stringValue = dialog.text(text)
      dialog.resizeNote(problem)
      NSAccessibility.post(element: problem, notification: .announcementRequested, userInfo: [
        .announcement: problem.stringValue, .priority: NSAccessibilityPriorityLevel.high.rawValue,
      ])
      return
    }
    saved = true
    dialog.close()
  }
}

final class SettingsSecretCell: NSSecureTextFieldCell {
  override func drawingRect(forBounds rect: NSRect) -> NSRect {
    super.drawingRect(forBounds: rect.insetBy(dx: 9, dy: 4))
  }
}
