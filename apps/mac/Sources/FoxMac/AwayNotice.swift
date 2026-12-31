import AppKit
import FoxKit

/// One quiet line above a chat whose computer is away.
final class AwayNotice: Surface {
  let label: NSTextField
  let action: ActionButton
  private var style: Style

  init(_ style: Style, connect: @escaping () -> Void) {
    self.style = style
    label = style.label("", -2, style.muted)
    action = style.button("Connect again") { connect() }
    super.init(frame: .zero)
    label.lineBreakMode = .byTruncatingTail
    action.font = style.font(-2)
    action.contentTintColor = style.text
    action.setInteraction(hover: style.hover, pressed: style.pressed)
    subviews = [label, action]
    isHidden = true
  }
  required init?(coder: NSCoder) { fatalError() }

  func show(_ text: String?, action title: String) {
    isHidden = text == nil
    guard let text, label.stringValue != text || action.title != title else { return }
    label.stringValue = text
    label.toolTip = text
    action.title = title
    needsLayout = true
  }

  func applyColumn(_ style: Style) {
    self.style = style
    needsLayout = true
  }

  override func layout() {
    super.layout()
    let lane = Measures.chatColumn(in: bounds.width, maximum: style.column)
    let width = ceil(action.intrinsicContentSize.width) + 16
    let height = ceil(label.fittingSize.height)
    let text = min(ceil(label.cell?.cellSize.width ?? 0) + 6, max(0, lane.width - width - 8))
    put(label, lane.minX, floor((bounds.height - height) / 2), text, height)
    put(action, lane.minX + text + 8, floor((bounds.height - 24) / 2), width, 24)
  }
}

extension Conversation {
  var awayName: String? { online ? nil : workspace?.markStyle(for: id)?.name }

  func refreshAwayNotice() {
    if awayNotice.superview == nil { addSubview(awayNotice) }
    let was = awayNotice.isHidden
    defer { if was != awayNotice.isHidden { needsLayout = true } }
    guard let name = awayName, !isHero else { awayNotice.show(nil, action: ""); return }
    let computer = workspace?.computer(for: id)
    if computer?.asks == true {
      awayNotice.show(name + " is not connected, because the connection is not encrypted.", action: "Connect…")
    } else if computer?.state == .needsPairing, computer?.paused == false {
      awayNotice.show(name + " needs pairing again." + (hasSnapshot ? " You see the last state." : ""), action: "Pair again…")
    } else if computer?.state == .connecting, computer?.receivedShell == false, computer?.paused == false {
      awayNotice.show("Connecting to " + name + "…", action: "Connect again")
    } else {
      awayNotice.show(name + " is offline. " + (hasSnapshot ? "You see the last state." : "Its messages appear when it is back."),
        action: "Connect again")
    }
  }
}
