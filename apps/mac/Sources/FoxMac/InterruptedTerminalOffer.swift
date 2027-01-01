import AppKit
import FoxKit

final class InterruptedTerminalOffer: Surface {
  private let label = MaskingLabel(labelWithString: "")
  private let rule = Surface()
  private var command: String?
  private var busy = false
  private var handled = false
  private lazy var run = style.button("Run again") { [weak self] in self?.perform(.run) }
  private lazy var dismiss = style.button("Dismiss", "xmark") { [weak self] in self?.perform(.dismiss) }
  private var style: Style
  private let respond: (InterruptedTerminalAction) -> Task<Bool, Never>?

  init(_ style: Style, respond: @escaping (InterruptedTerminalAction) -> Task<Bool, Never>?) {
    self.style = style
    self.respond = respond
    super.init(frame: .zero)
    subviews = [label, run, dismiss, rule]
    label.lineBreakMode = .byTruncatingTail
  }
  required init?(coder: NSCoder) { fatalError() }

  func update(_ command: String, style: Style) {
    if self.command != command {
      self.command = command
      handled = false
      label.stringValue = "\(command) was running"
    }
    self.style = style
    isHidden = handled
    label.font = style.font(-2)
    label.textColor = style.muted
    paint(style.panel)
    rule.paint(style.line)
    for control in [run, dismiss] {
      control.contentTintColor = style.text
      control.setInteraction(hover: style.hover, pressed: style.pressed)
    }
  }

  func clear() {
    command = nil
    isHidden = true
  }

  private func perform(_ action: InterruptedTerminalAction) {
    guard !busy, let task = respond(action) else { return }
    let sent = command
    busy = true
    run.isEnabled = false
    dismiss.isEnabled = false
    Task {
      let success = await task.value
      busy = false
      run.isEnabled = true
      dismiss.isEnabled = true
      if success, command == sent {
        handled = true
        isHidden = true
        superview?.needsLayout = true
      }
    }
  }

  override func layout() {
    super.layout()
    put(label, 8, 6, bounds.width - 120, 18)
    put(run, bounds.width - 106, 3, 74, 24)
    put(dismiss, bounds.width - 30, 3, 24, 24)
    put(rule, 0, 29.5, bounds.width, 0.5)
  }
}
