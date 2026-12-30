import AppKit

final class TerminalLaunchPanel: Surface {
  private let heading: NSTextField
  private let detail: NSTextField
  private let retry: ActionButton
  private let openChat: ActionButton

  init(_ style: Style, message: String, stopped: Bool = false, retry: @escaping () -> Void, openChat: @escaping () -> Void) {
    heading = style.label(stopped ? "Terminal stopped" : "The program could not start.", 2, style.text, .medium)
    detail = NSTextField(wrappingLabelWithString: message)
    detail.textColor = style.muted
    detail.font = style.font(-1)
    self.retry = style.button("Try again", "arrow.clockwise", retry)
    self.openChat = style.button("Open a chat instead", nil, openChat)
    super.init(frame: .zero)
    paint(style.canvas)
    subviews = [heading, detail, self.retry, self.openChat]
  }

  required init?(coder: NSCoder) { fatalError() }

  override func layout() {
    super.layout()
    let width = min(380, max(0, bounds.width - 32))
    let x = (bounds.width - width) / 2
    let y = max(24, (bounds.height - 150) / 2)
    put(heading, x, y, width, 30)
    put(detail, x, y + 36, width, 54)
    put(retry, x, y + 94, 82, 30)
    put(openChat, x + 90, y + 94, 150, 30)
  }
}
