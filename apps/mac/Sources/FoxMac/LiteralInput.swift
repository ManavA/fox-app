import AppKit

extension NSTextView {
  func useLiteralInput() {
    isAutomaticDashSubstitutionEnabled = false
    isAutomaticQuoteSubstitutionEnabled = false
    isAutomaticTextReplacementEnabled = false
  }
}

private final class LiteralTextCell: NSTextFieldCell {
  override func setUpFieldEditorAttributes(_ textObj: NSText) -> NSText {
    let editor = super.setUpFieldEditorAttributes(textObj)
    (editor as? NSTextView)?.useLiteralInput()
    return editor
  }
}

private final class LiteralSearchCell: NSSearchFieldCell {
  var centersSearchText = false

  override func drawInterior(withFrame cellFrame: NSRect, in controlView: NSView) {
    guard centersSearchText, !isBezeled else {
      super.drawInterior(withFrame: cellFrame, in: controlView)
      return
    }
    searchButtonCell?.draw(withFrame: searchButtonRect(forBounds: cellFrame), in: controlView)
    if !stringValue.isEmpty { cancelButtonCell?.draw(withFrame: cancelButtonRect(forBounds: cellFrame), in: controlView) }
    guard (controlView as? NSControl)?.currentEditor() == nil else { return }
    let value = stringValue.isEmpty
      ? placeholderAttributedString ?? NSAttributedString(string: placeholderString ?? "", attributes: [
        .font: font ?? .systemFont(ofSize: NSFont.systemFontSize), .foregroundColor: NSColor.secondaryLabelColor,
      ])
      : attributedStringValue
    let text = searchTextRect(forBounds: cellFrame)
    let height = ceil(value.size().height)
    value.draw(with: NSRect(x: text.minX, y: floor(cellFrame.midY - height / 2), width: text.width, height: height),
      options: [.usesLineFragmentOrigin, .truncatesLastVisibleLine])
  }

  override func searchTextRect(forBounds rect: NSRect) -> NSRect {
    var text = super.searchTextRect(forBounds: rect)
    guard centersSearchText else { return text }
    let iconEnd = searchButtonCell == nil ? rect.minX : searchButtonRect(forBounds: rect).maxX
    let start = min(text.maxX, max(rect.minX + 10, iconEnd + 6))
    if let font {
      text.size.height = min(text.height, ceil(font.ascender - font.descender + font.leading) + 2)
    }
    return NSRect(x: start, y: floor(rect.midY - text.height / 2), width: text.maxX - start, height: text.height)
  }

  override func edit(withFrame rect: NSRect, in view: NSView, editor: NSText, delegate: Any?, event: NSEvent?) {
    super.edit(withFrame: rect, in: view, editor: editor, delegate: delegate, event: event)
    place(editor, in: rect)
  }

  override func select(withFrame rect: NSRect, in view: NSView, editor: NSText, delegate: Any?, start: Int, length: Int) {
    super.select(withFrame: rect, in: view, editor: editor, delegate: delegate, start: start, length: length)
    place(editor, in: rect)
  }

  private func place(_ editor: NSText, in rect: NSRect) {
    guard centersSearchText, !isBezeled, let clip = editor.superview else { return }
    clip.frame = searchTextRect(forBounds: rect)
  }

  override func setUpFieldEditorAttributes(_ textObj: NSText) -> NSText {
    let editor = super.setUpFieldEditorAttributes(textObj)
    (editor as? NSTextView)?.useLiteralInput()
    return editor
  }
}

final class LiteralTextField: NSTextField {
  override func draw(_ dirtyRect: NSRect) {
    NSGraphicsContext.withoutFontSmoothing { super.draw(dirtyRect) }
  }

  override class var cellClass: AnyClass? {
    get { LiteralTextCell.self }
    set {}
  }
}

final class LiteralSearchField: NSSearchField {
  convenience init(centersSearchText: Bool) {
    self.init(frame: .zero)
    (cell as? LiteralSearchCell)?.centersSearchText = centersSearchText
  }

  override class var cellClass: AnyClass? {
    get { LiteralSearchCell.self }
    set {}
  }
}

import SwiftUI

struct LiteralSearchBox: NSViewRepresentable {
  let prompt: String
  @SwiftUI.Binding var text: String
  var focus = false
  var submit: (() -> Void)?

  init(_ prompt: String, text: SwiftUI.Binding<String>, focus: Bool = false, submit: (() -> Void)? = nil) {
    self.prompt = prompt
    _text = text
    self.focus = focus
    self.submit = submit
  }

  func makeCoordinator() -> Coordinator { Coordinator(self) }

  func makeNSView(context: Context) -> LiteralSearchField {
    let field = LiteralSearchField()
    field.placeholderString = prompt
    field.setAccessibilityLabel(prompt)
    field.delegate = context.coordinator
    field.target = context.coordinator
    field.action = #selector(Coordinator.send)
    field.sendsWholeSearchString = true
    if focus {
      Task { @MainActor [weak field] in
        guard let field else { return }
        field.window?.makeFirstResponder(field)
      }
    }
    return field
  }

  func updateNSView(_ field: LiteralSearchField, context: Context) {
    context.coordinator.parent = self
    if field.stringValue != text, (field.currentEditor() as? NSTextView)?.string != text {
      field.stringValue = text
    }
  }

  final class Coordinator: NSObject, NSSearchFieldDelegate {
    var parent: LiteralSearchBox

    init(_ parent: LiteralSearchBox) { self.parent = parent }

    func controlTextDidChange(_ notification: Notification) {
      guard let field = notification.object as? NSSearchField else { return }
      parent.text = (field.currentEditor() as? NSTextView)?.string ?? field.stringValue
    }

    @objc func send() { parent.submit?() }
  }
}
