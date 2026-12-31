import AppKit

final class WorkspaceNotice: Surface {
  let label = NSTextField(wrappingLabelWithString: "")
  let close: ActionButton
  private let style: Style
  private(set) var actions = [ActionButton]()

  init(_ style: Style, dismiss: @escaping () -> Void) {
    self.style = style
    close = style.button("Close message", "xmark", dismiss)
    super.init(frame: .zero)
    label.maximumNumberOfLines = 4
    label.isSelectable = false
    subviews = [label, close]
    isHidden = true
  }

  required init?(coder: NSCoder) { fatalError() }

  func apply(_ style: Style) {
    paint(style.panel, Measures.cardRadius, style.line)
    layer?.shadowColor = NSColor.black.cgColor
    layer?.shadowOpacity = style.dark ? 0.3 : 0.14
    layer?.shadowRadius = 8
    layer?.shadowOffset = CGSize(width: 0, height: 3)
    label.font = style.font(-1)
    label.textColor = style.text
    close.contentTintColor = style.muted
    close.setInteraction(hover: style.hover, pressed: style.pressed)
  }

  func offer(_ choices: [(title: String, run: () -> Void)]) {
    actions.forEach { $0.removeFromSuperview() }
    actions = choices.map { style.button($0.title, nil, $0.run) }
    actions.forEach {
      $0.font = style.font(-1, .medium)
      $0.setInteraction(hover: style.hover, pressed: style.pressed)
      addSubview($0)
    }
  }

  func place(_ text: String, in room: NSRect) {
    isHidden = text.isEmpty
    guard !isHidden else { return }
    if label.stringValue != text { label.stringValue = text }
    let widest = max(0, min(520, room.width - 24))
    let widths = actions.map { ceil($0.intrinsicContentSize.width) + 16 }
    let trailing = 52 + widths.reduce(0) { $0 + $1 + 4 }
    let full = NSSize(width: max(1, widest - trailing), height: 200)
    let text = label.cell?.cellSize(forBounds: NSRect(origin: .zero, size: full)) ?? .zero
    let width = min(widest, ceil(text.width) + trailing + 2)
    let height = max(36, ceil(text.height) + 18)
    frame = NSRect(x: floor(room.midX - width / 2), y: room.minY + 8, width: width, height: height)
    put(label, 14, floor((height - text.height) / 2), width - trailing, ceil(text.height))
    var x = width - 36
    for (action, slot) in zip(actions, widths).reversed() {
      x -= slot
      put(action, x, floor((height - 26) / 2), slot, 26)
      x -= 4
    }
    put(close, width - 32, floor((height - 24) / 2), 24, 24)
  }
}

extension Workspace {
  var noticeChat: String { focused?.id ?? contextChat?.id ?? "" }
  var warning: String { connectionNotice.isEmpty ? chatNotices[noticeChat] ?? "" : connectionNotice }

  func report(_ value: String) { report(value, in: noticeChat) }

  func report(_ value: String, in chat: String) {
    noticeTimers.removeValue(forKey: chat)?.cancel()
    chatNotices[chat] = value.isEmpty ? nil : value
    if !value.isEmpty {
      noticeTimers[chat] = Task { [weak self, noticeLifetime] in
        do { try await Task.sleep(for: noticeLifetime) } catch { return }
        self?.report("", in: chat)
      }
    }
    needsLayout = true
  }

  func reportConnection(_ value: String, actions: [(title: String, run: () -> Void)] = []) {
    connectionNotice = value
    notice.offer(actions)
    needsLayout = true
  }

  func dismissNotice() {
    if connectionNotice.isEmpty { report("", in: noticeChat) } else { reportConnection("") }
  }
}
