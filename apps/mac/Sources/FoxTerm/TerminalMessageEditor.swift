import AppKit
import FoxKit

package struct TerminalMessageDraft {
  package let text: String
  package let target: TerminalMessageTarget?

  package init(text: String, target: TerminalMessageTarget?) {
    self.text = text
    self.target = target
  }
}

@MainActor
final class TerminalMessageText: NSTextView {
  var sendOnReturn: () -> Bool = { true }
  var send: (() -> Void)?
  var close: (() -> Void)?
  var files: (([URL]) -> Bool)?
  var image: ((Data) -> Bool)?

  override func keyDown(with event: NSEvent) {
    let flags = event.modifierFlags.intersection([.command, .shift, .control, .option])
    if !hasMarkedText(), event.keyCode == 53 && flags.isEmpty { close?(); return }
    if !hasMarkedText(), event.keyCode == 36 || event.keyCode == 76,
      !flags.contains(.shift), flags == (sendOnReturn() ? [] : [.command])
    {
      send?()
      return
    }
    super.keyDown(with: event)
  }

  override func paste(_ sender: Any?) {
    let board = NSPasteboard.general
    if pasteAttachment(text: board.string(forType: .string),
      urls: { fileURLs(in: board) }, png: { TerminalView.clipboardPNG(board) }) { return }
    super.paste(sender)
  }

  func pasteAttachment(text: String?, urls: () -> [URL]?, png: () -> Data?) -> Bool {
    guard isEditable, text?.isEmpty != false else { return false }
    if let urls = urls(), files?(urls) == true { return true }
    return png().map { image?($0) == true } ?? false
  }

  override func performDragOperation(_ sender: any NSDraggingInfo) -> Bool {
    if let urls = fileURLs(in: sender.draggingPasteboard), files?(urls) == true { return true }
    return super.performDragOperation(sender)
  }

  private func fileURLs(in board: NSPasteboard) -> [URL]? {
    guard let urls = board.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true])
      as? [URL], !urls.isEmpty else { return nil }
    return urls
  }
}

@MainActor
final class TerminalMessageEditor: NSView, NSTextViewDelegate {
  let editor = TerminalMessageText()
  private let scroll = NSScrollView()
  private let feedback = NSTextField(wrappingLabelWithString: "")
  private let send = NSButton(title: "Send", target: nil, action: nil)
  private let insert = NSButton(title: "Insert without sending", target: nil, action: nil)
  private let dismiss = NSButton(title: "Close", target: nil, action: nil)
  private let copy = NSButton(title: "Copy", target: nil, action: nil)
  var changed: ((String) -> Void)?
  var close: (() -> Void)?
  var submit: ((String, Bool) -> Void)?
  var receiveFiles: (([URL]) -> Bool)?
  var receiveImage: ((Data) -> Bool)?
  private var ready = false
  private var writing = false
  var text: String { editor.string }
  override var isFlipped: Bool { true }

  init(text: String) {
    super.init(frame: .zero)
    wantsLayer = true
    editor.delegate = self
    editor.string = text
    editor.isRichText = false
    editor.isAutomaticQuoteSubstitutionEnabled = false
    editor.isAutomaticDashSubstitutionEnabled = false
    editor.font = .monospacedSystemFont(ofSize: 13, weight: .regular)
    editor.setAccessibilityLabel("Terminal message")
    editor.textContainerInset = NSSize(width: 5, height: 4)
    editor.isVerticallyResizable = true
    editor.autoresizingMask = [.width]
    editor.textContainer?.widthTracksTextView = true
    editor.registerForDraggedTypes([.fileURL])
    editor.send = { [weak self] in self?.sendMessage() }
    editor.close = { [weak self] in self?.closeEditor() }
    editor.files = { [weak self] in self?.receiveFiles?($0) == true }
    editor.image = { [weak self] in self?.receiveImage?($0) == true }
    scroll.documentView = editor
    scroll.hasVerticalScroller = true
    scroll.borderType = .noBorder
    scroll.wantsLayer = true
    scroll.layer?.cornerRadius = 8
    scroll.layer?.borderWidth = 1
    feedback.font = .systemFont(ofSize: 11)
    feedback.setAccessibilityRole(.staticText)
    subviews = [scroll, feedback, copy, dismiss, insert, send]
    for button in [copy, dismiss, insert, send] {
      button.target = self
      button.isBordered = false
      button.font = .systemFont(ofSize: 12, weight: .medium)
      button.wantsLayer = true
      button.layer?.cornerRadius = 6
    }
    copy.action = #selector(copyDraft)
    dismiss.action = #selector(closeEditor)
    insert.action = #selector(insertMessage)
    send.action = #selector(sendMessage)
    updateButtons()
  }

  required init?(coder: NSCoder) { nil }

  override func layout() {
    super.layout()
    let narrow = bounds.width < 276
    let width = max(0, bounds.width - 16)
    let hasStatus = !feedback.stringValue.isEmpty
    let bottom = max(0, bounds.height - (narrow ? 60 : 32))
    let editHeight = max(0, bottom - 8 - (hasStatus ? 24 : 0))
    scroll.frame = NSRect(x: 8, y: 8, width: width, height: editHeight)
    feedback.frame = NSRect(x: 8, y: 10 + editHeight, width: width, height: 22)
    let firstRow = narrow ? bottom : bottom + 2
    let lastRow = narrow ? bottom + 28 : firstRow
    var right = bounds.width - 8
    func place(_ button: NSButton, width: CGFloat, row: CGFloat) {
      button.frame = NSRect(x: max(8, right - width), y: row, width: min(width, max(0, right - 8)), height: 24)
      right -= width + 4
    }
    place(send, width: 48, row: lastRow)
    place(insert, width: 140, row: lastRow)
    if narrow { right = bounds.width - 8 }
    place(dismiss, width: 44, row: firstRow)
    if !copy.isHidden { place(copy, width: 42, row: firstRow) }
  }

  func insertPathsAtSelection() -> (String) -> Bool {
    let range = editor.selectedRange()
    let selected = (text as NSString).substring(with: range)
    return { [weak self] paths in
      guard let self, superview != nil else { return false }
      let current = text as NSString
      let from = min(range.location, current.length)
      let available = NSRange(location: from, length: min(range.length, current.length - from))
      let replacement = current.substring(with: available) == selected
        ? available : NSRange(location: from, length: 0)
      editor.insertText(paths, replacementRange: replacement)
      return true
    }
  }

  func apply(_ colors: (background: NSColor, foreground: NSColor, line: NSColor, muted: NSColor)) {
    layer?.backgroundColor = colors.background.cgColor
    scroll.layer?.borderColor = colors.line.cgColor
    editor.backgroundColor = colors.background
    editor.textColor = colors.foreground
    editor.insertionPointColor = colors.foreground
    feedback.textColor = colors.muted
    for button in [copy, dismiss, insert, send] { button.contentTintColor = colors.foreground }
    for button in [insert, send] {
      button.layer?.borderColor = colors.line.cgColor
      button.layer?.borderWidth = 1
    }
    send.layer?.backgroundColor = colors.foreground.withAlphaComponent(0.10).cgColor
  }

  @objc private func closeEditor() { if !writing { close?() } }
  @objc private func insertMessage() { if insert.isEnabled { submit?(text, false) } }
  @objc private func sendMessage() { if send.isEnabled { submit?(text, true) } }
  @objc private func copyDraft() {
    NSPasteboard.general.clearContents()
    NSPasteboard.general.setString(text, forType: .string)
  }

  func textDidChange(_ notification: Notification) {
    updateButtons()
    changed?(text)
  }
  func status(_ text: String) {
    feedback.stringValue = text
    needsLayout = true
  }
  func setReady(_ ready: Bool) { self.ready = ready; updateButtons() }
  func setPending(_ pending: Bool) { writing = pending; updateButtons() }
  private func updateButtons() {
    editor.isEditable = !writing
    send.isEnabled = ready && !writing && !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    insert.isEnabled = send.isEnabled
    dismiss.isEnabled = !writing
    copy.isHidden = ready || text.isEmpty
    needsLayout = true
  }
}
