import AppKit

final class TerminalLaunchPanel: Surface {
  private let heading: NSTextField
  private let detail: NSTextField
  private let verb: String
  private lazy var retry = style.button(verb) { [weak self] in self?.retryLaunch() }

  private func retryLaunch() {
    guard retry.isEnabled, let task = retryAction() else { return }
    retrying = true
    retry.isEnabled = false
    Task {
      await task.value
      retrying = false
      retry.isEnabled = canRetry
    }
  }
  var canRetry = true { didSet { retry.isEnabled = canRetry && !retrying } }
  private var retrying = false
  private let retryAction: () -> Task<Void, Never>?
  private let style: Style
  private let openChat: ActionButton?

  init(_ style: Style, message: String, stopped: Bool = false, continues: Bool = false, retry: @escaping () -> Task<Void, Never>?, openChat: (() -> Void)?) {
    heading = style.label(stopped ? "Terminal stopped" : "The program could not start.", 2, style.text, .medium)
    detail = MaskingLabel(wrappingLabelWithString: message)
    detail.textColor = style.muted
    detail.font = style.font(-1)
    self.style = style
    verb = NativeStrings.text(continues ? "Continue conversation" : "Try again")
    self.retryAction = retry
    self.openChat = openChat.map { style.button("Open a chat instead", nil, $0) }
    super.init(frame: .zero)
    paint(style.canvas)
    heading.isHidden = openChat == nil
    subviews = [heading, detail, self.retry] + [self.openChat].compactMap { $0 }
  }

  required init?(coder: NSCoder) { fatalError() }

  private func height(_ width: CGFloat) -> CGFloat {
    ceil(detail.cell?.cellSize(forBounds: NSRect(x: 0, y: 0, width: max(1, width), height: .greatestFiniteMagnitude)).height ?? 0)
  }

  override func layout() {
    super.layout()
    let width = min(380, max(0, bounds.width - 32))
    let x = (bounds.width - width) / 2
    if let openChat {
      let words = height(width)
      let y = max(8, (bounds.height - words - 96) / 2)
      put(heading, x, y, width, 30)
      put(detail, x, y + 36, width, words)
      let wide = max(82, ceil(retry.intrinsicContentSize.width) + 20)
      put(retry, x, y + words + 46, wide, 30)
      put(openChat, x + wide + 8, y + words + 46, max(150, ceil(openChat.intrinsicContentSize.width) + 20), 30)
    } else {
      let words = height(bounds.width - 24)
      let y = max(0, bounds.height - words - 42)
      put(detail, 12, y, bounds.width - 24, words)
      put(retry, 8, y + words + 6, max(82, ceil(retry.intrinsicContentSize.width) + 20), 28)
    }
  }
}
