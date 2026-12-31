import AppKit
import FoxKit

final class ComposerQueue: Surface {
  weak var chat: Conversation?
  private var expanded = false
  private var shown = 0
  private let rule = Surface()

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
    if let edit, !items.contains(where: { $0.runID == edit.run }) {
      var item = ChatMessage.outgoing(id: edit.run, text: edit.text, attachments: [])
      item.runID = edit.run
      item.state = .queued
      items.insert(item, at: 0)
    }
    let limited = !expanded && items.count > 3 ? Array(items.prefix(2)) : items
    var rows = limited.enumerated().map { row($1, position: $0 + 1, of: items.count, editing: $1.runID == edit?.run) }
    if items.count > 3 {
      let title = expanded ? "Show fewer" : "Show \(items.count - 2) more"
      let more = s.button(title) { [weak self] in
        guard let self else { return }
        expanded.toggle()
        self.chat?.refresh()
      }
      more.alignment = .left
      more.contentTintColor = s.muted
      let line = QueueRow()
      line.trailing = [(more, ceil(more.intrinsicContentSize.width) + 8)]
      line.leads = true
      rows.append(line)
    }
    shown = rows.count
    isHidden = rows.isEmpty
    rule.paint(s.composerLine)
    subviews = rows + [rule]
    needsLayout = true
  }

  private func row(_ item: ChatMessage, position: Int, of total: Int, editing: Bool) -> QueueRow {
    guard let chat, let run = item.runID else { return QueueRow() }
    let s = chat.s
    let line = QueueRow()
    let text = item.promptText.split(whereSeparator: \.isNewline).joined(separator: " ")
    let label = s.label(editing ? "Editing in the composer" : text.isEmpty ? "Queued attachment" : text, -2,
      editing ? s.muted : s.composerInk)
    label.toolTip = item.promptText
    line.label = label
    line.icon = NSImageView(image: s.symbol("text.append", size: Measures.compactSymbol) ?? NSImage())
    line.icon?.contentTintColor = s.muted
    line.setAccessibilityLabel("Queued message \(position) of \(total), not sent")
    func control(_ title: String, _ symbol: String, _ action: @escaping () -> Void) -> (NSView, CGFloat) {
      let button = s.button(title, symbol, action)
      button.isEnabled = chat.online && !chat.draft.sending
      button.setInteraction(hover: s.hover, pressed: s.pressed)
      return (button, 24)
    }
    if editing {
      line.trailing = [control("Cancel queued edit", "xmark") { [weak chat] in chat?.cancelQueueEdit() }]
    } else {
      line.trailing = [
        control("Send now", "arrow.up") { [weak chat] in chat?.changeQueuedRun(run, action: .start) },
        control("Edit queued message", "pencil") { [weak chat] in chat?.beginQueueEdit(item) },
        control("Remove queued message", "trash") { [weak chat] in chat?.changeQueuedRun(run, action: .remove) },
      ]
      line.menu = chat.queueControlMenu(for: item)
    }
    line.build()
    return line
  }

  override func layout() {
    super.layout()
    for (index, row) in subviews.compactMap({ $0 as? QueueRow }).enumerated() {
      put(row, 0, 2 + CGFloat(index) * Measures.composerQueueRow, bounds.width, Measures.composerQueueRow)
    }
    put(rule, Measures.composerTextInset, bounds.height - 1, bounds.width - 2 * Measures.composerTextInset,
      Measures.hairline(in: window))
  }
}

private final class QueueRow: Surface {
  var icon: NSImageView?
  var label: NSTextField?
  var trailing = [(NSView, CGFloat)]()
  var leads = false

  func build() { subviews = [icon, label].compactMap { $0 } + trailing.map(\.0) }

  override func layout() {
    super.layout()
    let inset = Measures.composerTextInset
    var right = bounds.width - 10
    for (view, width) in trailing.reversed() {
      put(view, leads ? inset + 18 : right - width, 2, width, 24)
      right -= width + 4
    }
    if let icon { put(icon, inset, 7, 14, 14) }
    if let label {
      let height = ceil(label.fittingSize.height)
      put(label, inset + 20, floor((bounds.height - height) / 2), right - inset - 28, height)
    }
  }
}
