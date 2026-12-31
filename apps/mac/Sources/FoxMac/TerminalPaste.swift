import AppKit
import FoxTerm

extension GeneralDialog {
  static func paste(_ style: Style, text: String, canEdit: Bool, answer: @escaping (TerminalView.PasteAnswer) -> Void) -> GeneralDialog {
    let answers: [TerminalView.PasteAnswer] = [.cancel] + (canEdit ? [.edit] : []) + [.paste]
    let dialog = ask(style, title: "Paste this text into the terminal?",
      message: "It has line breaks or control characters, and the program may run each line as you paste.",
      symbol: "doc.on.clipboard", width: 520,
      buttons: [("Cancel", .cancel)] + (canEdit ? [("Edit first", .plain)] : []) + [("Paste", .primary)]) {
      answer($0.map { answers[$0] } ?? .cancel)
    }
    let scroll = NSTextView.scrollableTextView()
    scroll.drawsBackground = false
    scroll.autohidesScrollers = true
    if let preview = scroll.documentView as? NSTextView {
      preview.string = TerminalView.pastePreview(text)
      preview.font = .monospacedSystemFont(ofSize: 11, weight: .regular)
      preview.textColor = style.text
      preview.drawsBackground = false
      preview.isEditable = false
      preview.textContainerInset = NSSize(width: 6, height: 6)
      preview.setAccessibilityLabel(dialog.text("Paste preview"))
    }
    let well = Surface()
    well.paint(style.text.withAlphaComponent(0.06), style.corner(9))
    well.put(scroll, 1, 1, dialog.contentWidth - 2, 114)
    dialog.add(well, height: 116)
    return dialog
  }
}

extension TerminalView {
  func asksPaste(_ style: @escaping () -> Style) {
    askPaste = { [weak self] text, canEdit, answer in
      guard let window = self?.window, window.attachedSheet == nil else { return }
      GeneralDialog.paste(style(), text: text, canEdit: canEdit, answer: answer).present(on: window)
    }
  }
}
