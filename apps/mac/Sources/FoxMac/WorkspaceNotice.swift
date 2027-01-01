import AppKit

final class WorkspaceNotice: Surface {
  let label = MaskingLabel(wrappingLabelWithString: "")
  let close: ActionButton
  private var style: Style
  private var choices = [(title: String, run: () -> Void)]()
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
    self.style = style
    offer(choices)
    Overlay.paint(self, style)
    label.font = style.font(-1)
    label.textColor = style.text
    close.contentTintColor = style.overlayMuted
    close.setInteraction(hover: style.overlayHover, pressed: style.pressed)
  }

  func offer(_ choices: [(title: String, run: () -> Void)]) {
    self.choices = choices
    actions.forEach { $0.removeFromSuperview() }
    actions = choices.map { SoftButton($0.title, .second, style: style, height: 24, action: $0.run) }
    actions.forEach { $0.keyEquivalent = "" }
    actions.forEach { addSubview($0) }
  }

  func place(_ text: String, in room: NSRect, low: Bool = false) {
    isHidden = text.isEmpty
    guard !isHidden else { return }
    if label.stringValue != text { label.stringValue = text }
    let widest = max(0, min(520, room.width - 24))
    let widths = actions.map { ceil($0.intrinsicContentSize.width) }
    let trailing = 52 + widths.reduce(0) { $0 + $1 + 4 }
    let full = NSSize(width: max(1, widest - trailing), height: 200)
    let text = label.cell?.cellSize(forBounds: NSRect(origin: .zero, size: full)) ?? .zero
    let width = min(widest, ceil(text.width) + trailing + 2)
    let height = max(40, ceil(text.height) + 18)
    frame = NSRect(x: floor(room.midX - width / 2), y: low ? room.maxY - height - 16 : room.minY + 8, width: width, height: height)
    put(label, 14, floor((height - text.height) / 2), width - trailing, ceil(text.height))
    var x = width - 36
    for (action, slot) in zip(actions, widths).reversed() {
      x -= slot
      put(action, x, floor((height - 24) / 2), slot, 24)
      x -= 4
    }
    put(close, width - 32, floor((height - 24) / 2), 24, 24)
  }
}

extension Workspace {
  var noticeChat: String { focused?.id ?? contextChat?.id ?? "" }
  var warning: String {
    NativeStrings.text([connectionNotice, showsAlert ? WindowAlert.words(alerts) : "", deviceNote,
      chatNotices[noticeChat] ?? "", walkthroughNotice].first { !$0.isEmpty } ?? "")
  }

  func reportWalkthrough(_ words: String) {
    walkthroughNoticeTimer?.cancel()
    walkthroughNotice = words
    walkthroughNoticeTimer = words.isEmpty ? nil : Task { [weak self, noticeLifetime] in
      do { try await Task.sleep(for: min(noticeLifetime, .seconds(6))) } catch { return }
      self?.reportWalkthrough("")
    }
    needsLayout = true
  }

  /// What this chat has to say comes before news of other chats.
  var showsAlert: Bool { connectionNotice.isEmpty && !alerts.isEmpty && chatNotices[noticeChat] == nil }

  func report(_ value: String) { report(value, in: noticeChat) }

  func report(_ value: String, in chat: String) {
    noticeTimers.removeValue(forKey: chat)?.cancel()
    chatNotices[chat] = value.isEmpty ? nil : Self.joined(chatNotices[chat], value, after: noticeTimes[chat].map { -$0.timeIntervalSinceNow })
    noticeTimes[chat] = value.isEmpty ? nil : .now
    if !value.isEmpty {
      noticeTimers[chat] = Task { [weak self, noticeLifetime] in
        do { try await Task.sleep(for: noticeLifetime) } catch { return }
        self?.report("", in: chat)
      }
    }
    if !alerts.isEmpty { offerNoticeActions() }
    needsLayout = true
  }

  /// A message that came a moment ago has not been read yet, so the next one stands below it. What only said that work goes on makes room.
  static func joined(_ old: String?, _ new: String, after seconds: TimeInterval?) -> String {
    guard let old, let seconds, seconds < 1.5 else { return new }
    let lines = old.components(separatedBy: "\n").filter { $0 != new && !$0.hasSuffix("…") }.suffix(2).map { NativeStrings.text($0) }
    return (lines + [new]).joined(separator: "\n")
  }

  func reportConnection(_ value: String, actions: [(title: String, run: () -> Void)] = []) {
    connectionNotice = value
    connectionActions = actions
    offerNoticeActions()
    needsLayout = true
  }

  func dismissNotice() {
    if !connectionNotice.isEmpty { reportConnection("") }
    else if showsAlert { dropAlerts() }
    else if !deviceNote.isEmpty { showDeviceNote("") }
    else if chatNotices[noticeChat] != nil { report("", in: noticeChat) }
    else { reportWalkthrough("") }
  }
}
