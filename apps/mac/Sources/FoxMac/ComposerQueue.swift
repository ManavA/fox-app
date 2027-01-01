import AppKit
import FoxKit

extension ChatMessage {
  var queuedForUpdate: Bool { queue?.waitsForUpdate == true && queue?.held != true }

  var queuedStartTitle: String { queuedForUpdate ? "Run now, update later" : "Send now" }
}

final class ComposerQueue: Surface {
  weak var chat: Conversation?
  private(set) var summary = ""
  private(set) var nextPrompt: String?
  private(set) var count = 0
  private var showAll = false
  private var shown = 0
  private var state: State?

  private struct State: Equatable {
    let items: [ChatMessage]
    let edit: QueuedPromptEdit?
    let expanded, showAll, online, sending, changing, joins, canWrite: Bool
  }

  init(_ chat: Conversation) {
    self.chat = chat
    super.init(frame: .zero)
    setAccessibilityLabel("Queued messages")
  }

  required init?(coder: NSCoder) { fatalError() }

  var height: CGFloat { shown == 0 ? 0 : CGFloat(shown) * Measures.composerQueueRow + 5 }

  func update() {
    guard let chat else { return }
    let s = chat.s
    var items = chat.queuedComposerItems
    let edit = chat.draft.queueEdit
    if items.isEmpty && edit == nil {
      showAll = false
    }
    let open = chat.taskProgressLine.expanded
    if !open && edit == nil { showAll = false }
    let next = State(items: items, edit: edit, expanded: open, showAll: showAll, online: chat.online, sending: chat.draft.sending,
      changing: chat.draft.changesQueue, joins: chat.queueJoins, canWrite: chat.mayReply)
    guard next != state else { return }
    state = next
    if let edit, !items.contains(where: { $0.runID == edit.run }) {
      var item = ChatMessage.outgoing(id: edit.run, text: edit.text, attachments: [])
      item.runID = edit.run
      item.state = .queued
      items.insert(item, at: 0)
    }
    var rows = [QueueRow]()
    count = items.count
    nextPrompt = Self.nextPrompt(items, online: chat.online)
    summary = items.isEmpty ? "" : summaryText(items)
    if !open, let edit, let index = items.firstIndex(where: { $0.runID == edit.run }) {
      rows.append(row(items[index], position: index + 1, of: items.count, editing: true))
    } else if open {
      if let bar = bar(chat.queuedComposerItems, editing: edit != nil) { rows.append(bar) }
      let limited = !showAll && edit == nil && items.count > 3 ? Array(items.prefix(2)) : items
      rows += limited.enumerated().map { row($1, position: $0 + 1, of: items.count, editing: $1.runID == edit?.run) }
      if items.count > 3 && edit == nil {
        let title = showAll ? NativeStrings.text("Show fewer")
          : NativeStrings.format("Show %1$@ more", (items.count - 2).formatted(.number.locale(NativeStrings.locale)))
        let more = s.button(title) { [weak self] in
          guard let self else { return }
          showAll.toggle()
          self.chat?.refresh()
        }
        more.alignment = .left
        more.contentTintColor = s.muted
        let line = QueueRow()
        line.trailing = [(more, ceil(more.intrinsicContentSize.width) + 8)]
        line.leads = true
        line.build()
        rows.append(line)
      }
    }
    shown = rows.count
    isHidden = rows.isEmpty
    subviews = rows
    needsLayout = true
  }

  func drop(run: String, by distance: CGFloat) {
    guard let chat, let from = chat.queuedComposerItems.firstIndex(where: { $0.runID == run }) else { return }
    let last = (showAll || chat.draft.queueEdit != nil || chat.queuedComposerItems.count <= 3 ? chat.queuedComposerItems.count : 2) - 1
    chat.moveQueued(from, to: min(last, max(0, from + Int((distance / Measures.composerQueueRow).rounded()))))
  }

  private func summaryText(_ items: [ChatMessage]) -> String {
    let count = NativeStrings.format("%1$@ queued", items.count.formatted(.number.locale(NativeStrings.locale)))
    let held = items.first(where: { $0.queue?.held == true })?.queue
    let detail = held.map { Self.pause($0.heldReason) } ?? nextPrompt
    return [count, detail].compactMap { $0 }.joined(separator: " · ")
  }

  private static func nextPrompt(_ items: [ChatMessage], online: Bool) -> String? {
    guard online, !items.contains(where: { $0.queue?.held == true || $0.queue?.waitsForUpdate == true }),
      let next = items.first, let position = next.queue?.position,
      next.queue?.automatic == false, items.dropFirst().allSatisfy({
        $0.queue?.automatic == false && ($0.queue?.position ?? position) > position
      })
    else { return nil }
    let prompt = next.promptText.split(whereSeparator: \.isNewline).joined(separator: " ")
    return NativeStrings.format("Next: %1$@", prompt.isEmpty ? NativeStrings.text("Queued attachment") : prompt)
  }

  private static func pause(_ reason: String?) -> String {
    switch reason {
    case "stopped": NativeStrings.text("Paused because you stopped the agent")
    case "failed": NativeStrings.text("Paused because the last turn failed")
    case "limit": NativeStrings.text("Paused because the usage limit is reached")
    case "restarted": NativeStrings.text("Paused because Fox restarted")
    case "provider_off": NativeStrings.text("Paused because this agent is turned off")
    case "folder_missing": NativeStrings.text("Paused because the folder copy is not ready")
    case "background_work": NativeStrings.text("Paused because the agent still has work in the background")
    default: NativeStrings.text("Paused")
    }
  }

  private func word(_ title: String, _ symbol: String? = nil, _ run: @escaping () -> Void) -> (NSView, CGFloat) {
    guard let chat else { return (NSView(), 0) }
    let button = chat.s.button(NativeStrings.text(title)) { run() }
    button.isEnabled = chat.mayReply && chat.online && !chat.draft.sending && !chat.draft.changesQueue
    if let reason = chat.replyBlock { button.toolTip = reason }
    button.setInteraction(hover: chat.s.hover, pressed: chat.s.pressed)
    button.contentTintColor = chat.s.muted
    return (button, ceil(button.intrinsicContentSize.width) + 12)
  }

  /// Why the queue waits, and what can happen to all of it.
  private func bar(_ items: [ChatMessage], editing: Bool) -> QueueRow? {
    guard let chat else { return nil }
    let held = items.first { $0.queue?.held == true }?.queue
    let joins = !editing && chat.queueJoins && items.joinableRuns.count > 1
    guard held != nil || joins else { return nil }
    let line = QueueRow()
    if let held {
      let label = chat.s.label(Self.pause(held.heldReason), -2, chat.s.muted)
      label.toolTip = label.stringValue
      line.label = label
      line.icon = NSImageView(image: chat.s.symbol("pause.circle", size: Measures.compactSymbol) ?? NSImage())
      line.icon?.contentTintColor = chat.s.muted
      line.trailing.append(word("Resume") { [weak chat] in chat?.resumeQueue() })
    }
    if joins { line.trailing.append(word("Send all as one") { [weak chat] in chat?.joinQueued() }) }
    line.build()
    return line
  }

  private func row(_ item: ChatMessage, position: Int, of total: Int, editing: Bool) -> QueueRow {
    guard let chat, let run = item.runID else { return QueueRow() }
    let s = chat.s
    let line = QueueRow()
    let text = item.promptText.split(whereSeparator: \.isNewline).joined(separator: " ")
    let message = editing ? NativeStrings.text("Editing in the composer")
      : text.isEmpty ? NativeStrings.text("Queued attachment") : text
    let update = !editing && item.queuedForUpdate ? NativeStrings.text("Runs after the update") : nil
    let label = s.label([update, message].compactMap { $0 }.joined(separator: " · "), -2,
      editing ? s.muted : s.boxInk)
    label.toolTip = [item.promptText, update].compactMap { $0 }.joined(separator: "\n")
    line.label = label
    line.icon = NSImageView(image: s.symbol("text.append", size: Measures.compactSymbol) ?? NSImage())
    line.icon?.contentTintColor = s.muted
    var spoken = said("Queued message %1$@ of %2$@, not sent", String(position), String(total))
    if !item.attachments.isEmpty, !editing {
      let names = item.attachments.map(\.name).joined(separator: ", ")
      let words = item.attachments.count == 1 ? names : said("%1$@ files", String(item.attachments.count))
      let value = NSMutableAttributedString()
      if let clip = s.symbol("paperclip", size: 10) {
        let mark = NSTextAttachment()
        mark.image = clip
        value.append(NSAttributedString(attachment: mark))
        value.append(NSAttributedString(string: " "))
      }
      value.append(NSAttributedString(string: words))
      value.addAttributes([.font: s.font(-3), .foregroundColor: s.muted], range: NSRange(location: 0, length: value.length))
      let note = s.label("", -3, s.muted)
      note.attributedStringValue = value
      note.lineBreakMode = .byTruncatingMiddle
      note.toolTip = names
      line.files = note
      spoken += ", " + ScreenMask.plain(names)
    }
    if let update { spoken += ", " + update }
    line.setAccessibilityLabel(spoken)
    func control(_ title: String, _ symbol: String, _ action: @escaping () -> Void) -> (NSView, CGFloat) {
      let button = s.button(NativeStrings.text(title), symbol, action)
      button.isEnabled = chat.mayReply && chat.online && !chat.draft.sending
      if let reason = chat.replyBlock { button.toolTip = reason }
      button.setInteraction(hover: s.hover, pressed: s.pressed)
      return (button, 24)
    }
    if editing {
      line.trailing = [control("Cancel queued edit", "xmark") { [weak chat] in chat?.cancelQueueEdit(preserveChanges: true) }]
    } else {
      line.trailing = [
        control(item.queuedStartTitle, "arrow.up") { [weak chat] in chat?.changeQueuedRun(run, action: .start) },
        control("Edit queued message", "pencil") { [weak chat] in chat?.beginQueueEdit(item) },
        control("Remove queued message", "trash") { [weak chat] in chat?.changeQueuedRun(run, action: .remove) },
      ]
      if item.queue?.joined == true, chat.queueJoins {
        line.lasting = word("Undo") { [weak chat] in chat?.splitQueued(run) }
      }
      line.menu = chat.queueControlMenu(for: item)
      if total > 1, chat.online, chat.mayReply {
        line.step = { [weak chat] in chat?.stepQueued(run, by: $0) }
        line.drop = { [weak self] in self?.drop(run: run, by: $0) }
        line.setAccessibilityCustomActions([("Move up", -1), ("Move down", 1)].map { name, by in
          NSAccessibilityCustomAction(name: NativeStrings.text(name)) { [weak chat] in chat?.stepQueued(run, by: by); return true }
        })
      }
      line.quiet = true
      line.open = { [weak chat] in chat?.beginQueueEdit(item) }
    }
    line.build()
    return line
  }

  override func layout() {
    super.layout()
    for (index, row) in subviews.compactMap({ $0 as? QueueRow }).enumerated() {
      put(row, 0, 2 + CGFloat(index) * Measures.composerQueueRow, bounds.width, Measures.composerQueueRow)
    }
  }
}

final class QueueRow: Surface {
  var icon: NSImageView?
  var label: NSTextField?
  var trailing = [(NSView, CGFloat)]()
  /// The files of the message, right behind its words.
  var files: NSTextField?
  /// Stays visible after the controls.
  var lasting: (NSView, CGFloat)?
  var leads = false
  /// The controls appear under the pointer or when the keyboard reaches them.
  var quiet = false
  var open: (() -> Void)?
  /// One place up or down.
  var step: ((Int) -> Void)?
  /// Dropped this far from its place.
  var drop: ((CGFloat) -> Void)?
  private var pressedAt: CGFloat?
  private var moved: CGFloat = 0
  private var pointed = false
  private var focused = Set<ObjectIdentifier>()
  var showsTools: Bool { !quiet || pointed || !focused.isEmpty }

  func build() {
    subviews = [icon, label, files].compactMap { $0 } + trailing.map(\.0) + [lasting?.0].compactMap { $0 }
    guard quiet else { return }
    for (view, _) in trailing {
      view.alphaValue = 0
      (view as? ActionButton)?.responderChanged = { [weak self, weak view] on in
        guard let self, let view else { return }
        if on { focused.insert(ObjectIdentifier(view)) } else { focused.remove(ObjectIdentifier(view)) }
        reveal()
      }
    }
  }

  func point(_ on: Bool) {
    guard pointed != on else { return }
    pointed = on
    reveal()
  }

  private func reveal() {
    let alpha: CGFloat = showsTools ? 1 : 0
    if Motion.runs(in: self) {
      NSAnimationContext.runAnimationGroup { context in
        context.duration = 0.12
        trailing.forEach { $0.0.animator().alphaValue = alpha }
      }
    } else { trailing.forEach { $0.0.alphaValue = alpha } }
    needsLayout = true
  }

  override func updateTrackingAreas() {
    super.updateTrackingAreas()
    guard quiet, !trackingAreas.contains(where: { $0.owner === self }) else { return }
    addTrackingArea(NSTrackingArea(rect: .zero, options: [.mouseEnteredAndExited, .activeInActiveApp, .inVisibleRect], owner: self))
    if let window, bounds.contains(convert(window.mouseLocationOutsideOfEventStream, from: nil)), window.isKeyWindow { point(true) }
  }
  override func mouseEntered(with event: NSEvent) { point(true) }
  override func mouseExited(with event: NSEvent) { point(false) }
  override func mouseDown(with event: NSEvent) {
    if event.clickCount == 2, let open { open(); return }
    guard drop != nil else { super.mouseDown(with: event); return }
    pressedAt = event.locationInWindow.y
    moved = 0
  }
  override func mouseDragged(with event: NSEvent) {
    guard let pressedAt, let host = superview else { super.mouseDragged(with: event); return }
    let distance = pressedAt - event.locationInWindow.y
    guard moved != 0 || abs(distance) > 4 else { return }
    let by = (distance - moved) * (host.isFlipped ? 1 : -1)
    moved = distance
    setFrameOrigin(NSPoint(x: frame.minX, y: frame.minY + by))
    alphaValue = 0.8
  }
  override func mouseUp(with event: NSEvent) {
    guard pressedAt != nil else { super.mouseUp(with: event); return }
    pressedAt = nil
    alphaValue = 1
    superview?.needsLayout = true
    let distance = moved
    moved = 0
    if distance != 0 { drop?(distance) }
  }
  override func keyDown(with event: NSEvent) {
    guard let step, event.modifierFlags.intersection([.command, .option, .control, .shift]).isEmpty,
      let by = [125: 1, 126: -1][Int(event.keyCode)] else { super.keyDown(with: event); return }
    step(by)
  }

  override func layout() {
    super.layout()
    let inset = Measures.composerTextInset
    var edge = bounds.width - 10
    if let (view, width) = lasting {
      put(view, edge - width, 2, width, 24)
      edge -= width + 4
    }
    var right = edge
    for (view, width) in trailing.reversed() {
      put(view, leads ? inset + 18 : right - width, 2, width, 24)
      right -= width + 4
    }
    if !showsTools { right = edge }
    if let icon { put(icon, inset, 7, 14, 14) }
    if let label {
      let height = ceil(label.fittingSize.height)
      let space = right - inset - 28
      let note = files.map { min(ceil($0.fittingSize.width) + 4, max(60, space * 0.4)) } ?? 0
      let words = note == 0 ? space : min(ceil(label.fittingSize.width) + 2, space - note - 8)
      put(label, inset + 20, floor((bounds.height - height) / 2), words, height)
      if let files {
        let low = ceil(files.fittingSize.height)
        put(files, inset + 28 + words, floor((bounds.height - low) / 2), note, low)
      }
    }
  }
}
