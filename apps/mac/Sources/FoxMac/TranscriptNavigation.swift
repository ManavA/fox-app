import AppKit
import FoxKit

@MainActor
final class TranscriptNavigation: Surface {
  private weak var transcript: Transcript?
  private let previous, next, marks: ActionButton
  private let style: Style

  init(_ transcript: Transcript) {
    self.transcript = transcript
    style = transcript.style
    previous = style.button("Previous turn", "chevron.up") { [weak transcript] in
      transcript?.stepTurn(-1)
    }
    next = style.button("Next turn", "chevron.down") { [weak transcript] in transcript?.stepTurn(1)
    }
    marks = style.button("Turn landmarks", "line.3.horizontal.decrease") {}
    super.init(frame: .zero)
    setAccessibilityLabel("Turn navigation")
    marks.run = { [weak self] in self?.showLandmarks() }
    for (index, button) in [previous, marks, next].enumerated() {
      button.contentTintColor = style.muted
      button.setInteraction(hover: style.hover, pressed: style.pressed)
      put(button, 0, CGFloat(index * 32), 24, 24)
    }
  }

  required init?(coder: NSCoder) { fatalError() }

  override func updateTrackingAreas() {
    super.updateTrackingAreas()
    trackingAreas.filter { $0.owner === self }.forEach(removeTrackingArea)
    addTrackingArea(
      NSTrackingArea(
        rect: .zero,
        options: [.inVisibleRect, .activeInKeyWindow, .mouseEnteredAndExited], owner: self))
  }

  override func mouseEntered(with event: NSEvent) { transcript?.setTurnPreview(true) }
  override func mouseExited(with event: NSEvent) { transcript?.setTurnPreview(false) }

  private func showLandmarks() {
    guard let transcript else { return }
    transcript.setTurnPreview(false)
    let menu = NSMenu()
    for item in transcript.items where item.role == .user {
      let summary = item.promptText.split(whereSeparator: \.isWhitespace).joined(separator: " ")
      let title =
        summary.isEmpty ? item.attachments.first?.name ?? "Message" : String(summary.prefix(84))
      menu.chatAction(title) { [weak transcript] in transcript?.scrollToMessage(item.id) }
      menu.items.last?.toolTip = "Jump to message"
    }
    menu.popUp(positioning: nil, at: NSPoint(x: marks.bounds.maxX, y: marks.bounds.midY), in: marks)
  }
}

@MainActor
final class TranscriptTurnPreview: Surface {
  private let prompt, answer: NSTextField

  init(style: Style) {
    prompt = style.label("", -1, style.text, .semibold)
    answer = NSTextField(wrappingLabelWithString: "")
    answer.font = style.font(-2)
    answer.textColor = style.muted
    answer.maximumNumberOfLines = 2
    super.init(frame: .zero)
    setAccessibilityLabel("Turn preview")
    paintChrome(style.panel, radius: style.corner(Measures.cardRadius), edge: style.windowLine)
    layer?.shadowColor = NSColor.black.cgColor
    layer?.shadowOpacity = style.dark ? 0.4 : 0.22
    layer?.shadowOffset = CGSize(width: 0, height: -5)
    layer?.shadowRadius = 10
  }

  required init?(coder: NSCoder) { fatalError() }

  func bind(_ text: String, answer response: String?, width: CGFloat) {
    prompt.stringValue = text
    answer.stringValue = response ?? ""
    put(prompt, 12, 9, width - 24, 18)
    put(answer, 12, 29, width - 24, response == nil ? 0 : 34)
  }
}
