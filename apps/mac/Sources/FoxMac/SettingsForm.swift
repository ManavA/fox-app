import AppKit

@MainActor
final class SettingsForm {
  let dialog: GeneralDialog
  private let style: Style
  private let verb: String
  private weak var done: NSButton?
  private var problem: NSTextField
  private weak var first: NSView?
  private var save: () -> String? = { nil }
  private var saveAsync: (() async -> String?)?
  private var closed: () -> Void = {}
  private(set) var saved = false
  private(set) var work: Task<Void, Never>?
  private var sending = false
  var isSaving: Bool { sending }
  /// Set by the save: the form stays open until this is done, and shows why it was refused.
  var send: (() async throws -> Void)?
  var second: (title: String, run: () -> Void)?

  init(_ style: Style, title: String, verb: String = "Save", language: String? = NativeStrings.choice, width: CGFloat = 520) {
    self.style = style
    self.verb = verb
    dialog = GeneralDialog(style, language: language, width: width)
    dialog.note(title, heading: true)
    problem = MaskingLabel(wrappingLabelWithString: "")
    problem.font = style.font(-1)
    problem.textColor = style.red
  }

  func rebuild(_ title: String) {
    dialog.clear()
    first = nil
    send = nil
    save = { nil }
    problem = MaskingLabel(wrappingLabelWithString: "")
    problem.font = style.font(-1)
    problem.textColor = style.red
    dialog.note(title, heading: true)
  }

  @discardableResult
  func add(_ label: String, _ control: NSView, height: CGFloat) -> NSView {
    let row = Surface()
    let title = style.label(dialog.text(label), -1, style.muted, .medium)
    title.setAccessibilityElement(false)
    row.put(title, 0, 0, dialog.contentWidth, 19)
    row.put(control, 0, 22, dialog.contentWidth, height)
    (control as? Choice)?.useSettingsStyle(style)
    if !(control is Choice), first == nil { first = control }
    dialog.add(row, height: height + 22)
    return row
  }

  /// An empty block takes no room, its distance to the next one included.
  func block(_ control: NSView, height: CGFloat) {
    dialog.add(control, height: height)
    control.isHidden = height == 0
  }

  func resize(_ control: NSView, to height: CGFloat) {
    control.constraints.first { $0.firstAttribute == .height && $0.secondItem == nil }?.constant = height
    control.isHidden = height == 0
    dialog.layout()
  }

  @discardableResult
  func field(_ label: String, value: String = "", secure: Bool = false) -> NSTextField {
    let input = input(label, value: value, secure: secure)
    add(label, input, height: 28)
    return input
  }

  func input(_ label: String, value: String = "", secure: Bool = false) -> NSTextField {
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
    return input
  }

  func multiline(_ label: String, value: String = "") -> NSTextView {
    let (frame, input) = multilineInput(label, value: value, width: dialog.contentWidth, height: 100)
    if first == nil { first = input }
    add(label, frame, height: 100)
    return input
  }

  func multilineInput(_ label: String, value: String, width: CGFloat, height: CGFloat) -> (Surface, NSTextView) {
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
    frame.put(scroll, 1, 1, width - 2, height - 2)
    return (frame, input)
  }

  func note(_ value: String) { dialog.note(value) }

  func dismiss() { dialog.close() }

  func present(on window: NSWindow, onClose: @escaping () -> Void = {}, save: @escaping () -> String?) {
    closed = onClose
    finish(save)
    show(on: window) { [self] in
      if !saved { closed() }
      self.save = { nil }
      closed = {}
    }
  }

  /// Stays open while `work` runs, and says why when it fails.
  func present(on window: NSWindow, busy: String, check: @escaping () -> String?, work: @escaping () async throws -> Void,
    onEnd: @escaping () -> Void = {}, done: @escaping () -> Void) {
    var task: Task<Void, Never>?
    present(on: window, onClose: {
      task?.cancel()
      onEnd()
    }) { [weak self] in
      guard let self, task == nil else { return "" }
      if let problem = check() { return problem }
      tell(busy, calm: true)
      task = Task {
        defer { task = nil }
        do {
          try await work()
          guard !Task.isCancelled else { return }
          dismiss()
          done()
        } catch {
          if !Task.isCancelled { tell(settingsRefusal(error)) }
        }
      }
      return ""
    }
  }

  func presentAsync(on window: NSWindow, onClose: @escaping () -> Void = {}, saveAsync: @escaping () async -> String?) {
    self.saveAsync = saveAsync
    present(on: window, onClose: onClose, save: { nil })
  }

  /// Presents a form that is already finished.
  func show(on window: NSWindow, ended: @escaping () -> Void) {
    dialog.present(on: window, completion: ended)
    if let first { dialog.panel.makeFirstResponder(first) }
  }

  func finish(_ save: @escaping () -> String?) {
    self.save = save
    dialog.add(problem, height: 0)
    if verb != "Done" {
      dialog.button("Cancel", footer: true) { [weak self] in self?.dialog.close() }.keyEquivalent = "\u{1b}"
    }
    if let second {
      dialog.button(second.title, footer: true) { [weak self] in
        guard let self else { return }
        saved = true
        dialog.close()
        second.run()
      }
    }
    let done = dialog.button(verb, primary: true, footer: true) { [weak self] in self?.submit() }
    done.keyEquivalent = "\r"
    self.done = done
  }

  func submit() {
    guard !sending else { return }
    if let text = save() {
      if !text.isEmpty { tell(text) }
      return
    }
    if let saveAsync {
      sending = true
      done?.isEnabled = false
      tell("Saving…", calm: true)
      work = Task {
        let problem = await saveAsync()
        if dialog.panel.sheetParent != nil {
          if let problem { tell(problem) } else { end() }
        }
        sending = false
        done?.isEnabled = true
      }
      return
    }
    guard let send else { return end() }
    sending = true
    done?.isEnabled = false
    tell("Saving…", calm: true)
    work = Task {
      do {
        try await send()
        tell("")
        end()
      } catch { tell(Settings.refusal(error)) }
      sending = false
      done?.isEnabled = true
    }
  }

  private func end() {
    saved = true
    dialog.close()
  }

  var problemText: String { problem.stringValue }
  var showsProblem: Bool {
    guard let scroll = problem.enclosingScrollView, let content = scroll.documentView else { return false }
    let line = problem.convert(problem.bounds, to: content), view = scroll.documentVisibleRect
    return line.minY >= view.minY && line.maxY <= view.maxY
  }
  var verbTitle: String {
    get { done?.title ?? "" }
    set {
      done?.title = newValue
      dialog.layout()
    }
  }

  /// A line above the buttons: red for a problem, quiet for a question.
  func tell(_ text: String, calm: Bool = false) {
    problem.stringValue = dialog.text(text)
    problem.textColor = calm ? style.text : style.red
    dialog.resizeNote(problem)
    guard !text.isEmpty else { return }
    dialog.panel.contentView?.layoutSubtreeIfNeeded()
    problem.scrollToVisible(problem.bounds)
    NSAccessibility.post(element: problem, notification: .announcementRequested, userInfo: [
      .announcement: problem.stringValue, .priority: NSAccessibilityPriorityLevel.high.rawValue,
    ])
  }
}

final class SettingsSecretCell: NSSecureTextFieldCell {
  override func drawingRect(forBounds rect: NSRect) -> NSRect {
    super.drawingRect(forBounds: rect.insetBy(dx: 9, dy: 4))
  }
  override func edit(withFrame rect: NSRect, in view: NSView, editor: NSText, delegate: Any?, event: NSEvent?) {
    super.edit(withFrame: rect, in: view, editor: editor, delegate: delegate, event: event)
    editor.superview?.frame = drawingRect(forBounds: rect)
  }
  override func select(withFrame rect: NSRect, in view: NSView, editor: NSText, delegate: Any?, start: Int, length: Int) {
    super.select(withFrame: rect, in: view, editor: editor, delegate: delegate, start: start, length: length)
    editor.superview?.frame = drawingRect(forBounds: rect)
  }
}
