import AppKit
import FoxKit

/// Covers the messages while files are held over the chat.
final class DropCover: Surface {
  private let style: Style
  private let title: NSTextField
  private let count: NSTextField
  private let ring = Surface()
  private(set) var shown = false
  var words: String { title.stringValue + " " + count.stringValue }

  init(_ style: Style) {
    self.style = style
    title = style.label("", 1, style.text, .semibold)
    count = style.label("", -1, style.muted)
    super.init(frame: .zero)
    paint(style.canvas.withAlphaComponent(0.8), 0)
    ring.paint(.clear, style.corner(18), style.accent)
    ring.layer?.borderWidth = 2
    title.alignment = .center
    count.alignment = .center
    subviews = [title, count, ring]
    isHidden = true
    setAccessibilityElement(false)
  }
  required init?(coder: NSCoder) { fatalError() }
  override func hitTest(_ point: NSPoint) -> NSView? { nil }

  func show(files: Int, newChat: Bool) {
    title.stringValue = NativeStrings.text(newChat ? "Drop to attach" : "Drop to attach to this chat")
    count.stringValue = files == 0 ? "" : files == 1 ? NativeStrings.text("1 file") : said("%1$@ files", String(files))
    needsLayout = true
    fade(true)
  }
  func hide() { fade(false) }

  private func fade(_ on: Bool) {
    guard shown != on else { return }
    shown = on
    guard Motion.runs(in: self) || Motion.runs(in: superview ?? self) else {
      alphaValue = 1
      isHidden = !on
      return
    }
    if on { alphaValue = 0; isHidden = false }
    NSAnimationContext.runAnimationGroup { context in
      context.duration = Motion.fade
      animator().alphaValue = on ? 1 : 0
    } completionHandler: { [weak self] in
      MainActor.assumeIsolated { if self?.shown == false { self?.isHidden = true } }
    }
  }

  /// `box` is the message box in this view's space.
  func arrange(around box: NSRect, below: Bool) {
    let frame = box.insetBy(dx: -4, dy: -4)
    put(ring, frame.minX, frame.minY, frame.width, frame.height)
    let y = below ? min(bounds.height - 50, frame.maxY + 40) : max(16, floor(frame.minY / 2) - 22)
    put(title, 16, y, bounds.width - 32, 24)
    put(count, 16, y + 24, bounds.width - 32, 20)
  }
}

extension Conversation {
  static let droppable: [NSPasteboard.PasteboardType] = [ProjectFilesView.referenceType, .fileURL, .png, .tiff]
  var takesFiles: Bool { !draft.sending && !draft.pendingLaunch && !isMovedAway && (!composerRequest.questionActive || composerRequest.takesFiles) }

  func holdFiles(_ drag: (any NSDraggingInfo)?) {
    guard let drag, takesFiles, drag.draggingPasteboard.availableType(from: Self.droppable) != nil else {
      dropCover.hide()
      return
    }
    let urls = Self.fileURLs(drag.draggingPasteboard)
    holdFiles(urls.isEmpty ? max(1, drag.draggingPasteboard.pasteboardItems?.count ?? 1)
      : urls.count { !Attachment.isFolder($0) })
  }

  static func fileURLs(_ board: NSPasteboard) -> [URL] {
    board.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL] ?? []
  }

  /// Folders on the page of a new chat become projects. On the message box they are attached.
  func pageTakes(_ board: NSPasteboard, at point: NSPoint) -> Bool {
    draft.newChat != nil && !composer.frame.contains(point) && Self.fileURLs(board).contains(where: Attachment.isFolder)
  }

  private func page(for drag: any NSDraggingInfo) -> NSView? {
    guard pageTakes(drag.draggingPasteboard, at: convert(drag.draggingLocation, from: nil)) else { return nil }
    return sequence(first: superview, next: { $0?.superview }).lazy.compactMap { $0 }
      .first { $0.registeredDraggedTypes.contains(.fileURL) }
  }

  func holdFiles(_ count: Int) {
    if dropCover.superview == nil { addSubview(dropCover) }
    dropCover.show(files: count, newChat: draft.newChat != nil)
    needsLayout = true
  }

  override func draggingEntered(_ sender: any NSDraggingInfo) -> NSDragOperation {
    if pageTakes(sender.draggingPasteboard, at: convert(sender.draggingLocation, from: nil)) {
      dropCover.hide()
      dropPage = page(for: sender)
      return dropPage?.draggingEntered(sender) ?? []
    }
    dropPage?.draggingExited(sender)
    dropPage = nil
    guard takesFiles, sender.draggingPasteboard.availableType(from: Self.droppable) != nil else { return [] }
    holdFiles(sender)
    return .copy
  }
  override func draggingUpdated(_ sender: any NSDraggingInfo) -> NSDragOperation {
    if pageTakes(sender.draggingPasteboard, at: convert(sender.draggingLocation, from: nil)) {
      guard let dropPage else { return draggingEntered(sender) }
      return dropPage.draggingUpdated(sender)
    }
    return dropPage == nil && dropCover.shown ? .copy : draggingEntered(sender)
  }
  override func draggingExited(_ sender: (any NSDraggingInfo)?) {
    holdFiles(nil)
    dropPage?.draggingExited(sender)
    dropPage = nil
  }
  override func draggingEnded(_ sender: any NSDraggingInfo) {
    holdFiles(nil)
    dropPage?.draggingEnded(sender)
    dropPage = nil
  }
  override func performDragOperation(_ sender: any NSDraggingInfo) -> Bool {
    holdFiles(nil)
    if let page = page(for: sender) {
      dropPage = nil
      return page.performDragOperation(sender)
    }
    guard takesFiles else { return false }
    let board = sender.draggingPasteboard
    if let file = board.propertyList(forType: ProjectFilesView.referenceType) as? [String: String],
      let path = file["path"], let chat = file["chat"] { return editor.mention?(chat, path) == true }
    let taken = intake(board)
    if taken { window?.makeFirstResponder(composerRequest.questionActive ? composerRequest.answerField : editor) }
    return taken
  }
}

extension Workspace {
  /// Opens a chat and attaches what was dropped on its row.
  @discardableResult
  func attachDropped(_ board: NSPasteboard, to chat: String) -> Bool {
    guard board.availableType(from: [.fileURL, .png, .tiff]) != nil,
      shell.chats.contains(where: { $0.id == chat }) else { return false }
    open(chat)
    guard let view = focused, view.id == chat, view.takesFiles else { return false }
    return view.intake(board)
  }
}
