import AppKit
import FoxKit

/// A sent message being changed in its own place.
@MainActor final class MessageEdit: Surface, NSTextViewDelegate {
  let message: ChatMessage
  let text = Editor(usingTextLayoutManager: false)
  let files: NSButton
  let send: SoftButton
  private let cancel: SoftButton
  private let scroll = OverlayScroll()
  private let s: Style
  private(set) var plan: ChatRewind?
  var resized: (() -> Void)?
  var finish: ((_ text: String, _ files: Bool) -> Void)?
  var close: (() -> Void)?
  let changed: Int

  init(_ message: ChatMessage, changed: Int, style: Style) {
    self.message = message
    self.changed = changed
    s = style
    files = NSButton(checkboxWithTitle: changed == 1 ? NativeStrings.text("Also undo the file changed since then")
      : NativeStrings.text("Also undo the %@ files changed since then", String(changed)), target: nil, action: nil)
    send = SoftButton(NativeStrings.text("Send again"), .primary, style: style, height: 26) {}
    cancel = SoftButton(NativeStrings.text("Cancel"), .plain, style: style, height: 26) {}
    super.init(frame: .zero)
    paint(s.composerSurface, s.corner(Measures.promptRadius), s.composerLine)
    text.string = message.promptText
    text.font = s.promptFont()
    text.textColor = s.text
    text.insertionPointColor = s.text
    text.drawsBackground = false
    text.isRichText = false
    text.allowsUndo = true
    text.delegate = self
    text.textContainerInset = NSSize(width: 7, height: 8)
    text.isVerticallyResizable = true
    text.textContainer?.widthTracksTextView = true
    text.setAccessibilityLabel(NativeStrings.text("Edit message"))
    text.submit = { [weak self] in self?.submit() }
    scroll.documentView = text
    scroll.drawsBackground = false
    scroll.hasVerticalScroller = true
    files.isHidden = true
    files.font = s.font(-2)
    files.attributedTitle = NSAttributedString(string: files.title, attributes: [.font: s.font(-2), .foregroundColor: s.text])
    send.run = { [weak self] in self?.submit() }
    send.isEnabled = false
    cancel.run = { [weak self] in self?.close?() }
    for view in [scroll, files, cancel, send] { addSubview(view) }
  }

  required init?(coder: NSCoder) { fatalError() }

  func ready(_ plan: ChatRewind) {
    self.plan = plan
    files.isHidden = changed == 0 || plan.restore == nil || plan.programs.count > 12
    if !plan.programs.isEmpty {
      files.toolTip = NativeStrings.text("Undoing files stops these programs: %@.", plan.programs.map(\.name).joined(separator: ", "))
    }
    textDidChange(nil)
    needsLayout = true
  }

  private func submit() {
    guard send.isEnabled else { return }
    send.isEnabled = false
    finish?(text.string.trimmingCharacters(in: .whitespacesAndNewlines), !files.isHidden && files.state == .on)
  }

  func textDidChange(_ notification: Notification?) {
    send.isEnabled = plan != nil
      && !(text.string.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && message.attachments.isEmpty)
    if notification != nil { resized?() }
  }

  func textView(_ textView: NSTextView, doCommandBy selector: Selector) -> Bool {
    guard selector == #selector(NSResponder.cancelOperation(_:)) else { return false }
    close?()
    return true
  }

  func height(for width: CGFloat) -> CGFloat {
    let value = NSAttributedString(string: text.string + " ", attributes: [.font: s.promptFont()])
    let needed = value.boundingRect(with: NSSize(width: width - 32, height: 100_000), options: [.usesLineFragmentOrigin]).height
    return min(320, max(40, ceil(needed) + 24)) + 42
  }

  override func layout() {
    super.layout()
    let foot = bounds.height - 38
    put(scroll, 4, 2, bounds.width - 8, max(0, foot - 2))
    text.frame.size.width = scroll.contentSize.width
    text.minSize = scroll.contentSize
    var right = bounds.width - 8
    for button in [send, cancel] {
      let width = ceil(button.intrinsicContentSize.width)
      right -= width
      put(button, right, foot + 4, width, 26)
      right -= 6
    }
    put(files, 12, foot + 6, max(0, right - 18), 22)
  }
}

extension MessageRow {
  func place(_ edit: MessageEdit, width: CGFloat, top: CGFloat, style s: Style) -> CGFloat {
    let lane = Measures.chatColumn(in: width, maximum: s.column)
    let wide = s.terminal ? lane.width : max(min(lane.width, 420), floor(lane.width * 0.75))
    for view in subviews where view !== edit { view.isHidden = true }
    let height = edit.height(for: wide)
    put(edit, lane.maxX - wide, top, wide, height)
    edit.needsLayout = true
    return top + height + Measures.messageGap
  }
}

extension Conversation {
  func edit(_ message: ChatMessage) {
    guard let provider, provider.supportsConversationRollback != false else {
      report?("This agent cannot undo turns of the chat.")
      return
    }
    guard let remote = server as? RemoteServer, canRewind, !chatActionPending else { return }
    let editor = MessageEdit(message, changed: UndoWords.files(from: message, in: transcript.items).count, style: s)
    editor.close = { [weak self] in
      self?.transcript.editing = nil
      self?.window?.makeFirstResponder(self?.editor)
    }
    editor.finish = { [weak self] text, files in self?.sendAgain(editor, text: text, files: files, remote: remote) }
    transcript.editing = editor
    window?.makeFirstResponder(editor.text)
    editor.text.setSelectedRange(NSRange(location: editor.text.string.utf16.count, length: 0))
    changeChat { [id] in
      do { editor.ready(try await remote.inspectRewind(chat: id, message: message.id)) } catch {
        editor.close?()
        throw error
      }
    }
  }

  private func sendAgain(_ editor: MessageEdit, text: String, files: Bool, remote: RemoteServer) {
    guard canRewind, let plan = editor.plan else { return }
    let message = editor.message
    changeChat { [self] in
      var saved = [(FoxKit.Attachment, Data)]()
      do {
        for file in message.attachments { saved.append((file, try await remote.asset(["_tag": "attachment", "attachmentId": file.id]))) }
        let check = try await remote.inspectRewind(chat: id, message: message.id)
        guard check.checkpoint == plan.checkpoint, !files || check == plan, canRewind else {
          throw FoxClientError.rejected(NativeStrings.text("The chat changed in the meantime. Try again."))
        }
        try await remote.rewindChat(id, to: check, restoreFiles: files)
      } catch {
        editor.textDidChange(nil)
        throw error
      }
      transcript.editing = nil
      do {
        let end = ContinuousClock.now + .seconds(60)
        while transcript.items.contains(where: { $0.id == message.id }) || working {
          guard ContinuousClock.now < end else { throw FoxClientError.rejected(NativeStrings.text("The chat was not ready in time. Your message is in the composer.")) }
          try await Task.sleep(for: .milliseconds(100))
        }
        var sent = [FoxKit.Attachment]()
        for (file, data) in saved { sent.append(try await remote.upload(name: file.name, mime: file.mimeType, data: data)) }
        try await remote.send(.deliver(id, text: text, attachments: sent))
        transcript.scrollToEnd()
      } catch {
        (draft.visible ?? self).insertPrompt(text)
        append(saved.map { .init(name: $0.0.name, bytes: $0.1) })
        throw error
      }
    }
  }
}
