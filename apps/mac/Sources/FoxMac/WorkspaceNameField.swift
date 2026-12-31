import AppKit

final class WorkspaceNameField: NSTextField, NSTextFieldDelegate {
  private var finish: ((String) -> Void)?
  private weak var returnFocus: NSView?

  init(_ value: String, label: String, style: Style, returnFocus: NSView,
    finish: @escaping (String) -> Void
  ) {
    self.finish = finish
    self.returnFocus = returnFocus
    super.init(frame: .zero)
    stringValue = value
    font = style.font(-2)
    textColor = style.text
    isEditable = true
    isSelectable = true
    isBordered = false
    drawsBackground = false
    focusRingType = .none
    usesSingleLineMode = true
    cell?.wraps = false
    cell?.isScrollable = true
    paint(style.panel, style.corner(4), style.accent)
    setAccessibilityLabel(label)
    delegate = self
  }

  required init?(coder: NSCoder) { fatalError() }

  func begin() {
    window?.makeFirstResponder(self)
    (currentEditor() as? NSTextView)?.selectAll(nil)
  }

  func controlTextDidEndEditing(_ notification: Notification) { complete(save: true) }

  func control(_ control: NSControl, textView: NSTextView, doCommandBy selector: Selector) -> Bool {
    let cancel = selector == #selector(NSResponder.cancelOperation(_:))
    guard cancel || selector == #selector(NSResponder.insertNewline(_:)) else { return false }
    let window = window
    complete(save: !cancel)
    if let returnFocus { window?.makeFirstResponder(returnFocus) }
    return true
  }

  private func complete(save: Bool) {
    let callback = finish
    finish = nil
    delegate = nil
    removeFromSuperview()
    if save { callback?(stringValue) }
  }
}
