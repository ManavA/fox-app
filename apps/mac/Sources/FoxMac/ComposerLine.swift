import AppKit
import FoxKit

/// One line with one action above the message box. It lies over the end of the chat, so nothing moves.
final class ComposerLine: Surface {
  static let height: CGFloat = 30
  enum Kind: Equatable { case next(Int), archived }
  let kind: Kind
  let label: NSTextField
  let button: SoftButton
  var ends: Timer?

  init(_ kind: Kind, _ s: Style, _ action: @escaping () -> Void) {
    self.kind = kind
    let words: String, verb: String
    switch kind {
    case .next(let count):
      words = NativeStrings.text("{count} waiting").replacing("{count}", with: String(count))
      verb = NativeStrings.text("Next")
    case .archived:
      words = NativeStrings.text("This chat is archived")
      verb = NativeStrings.text("Restore")
    }
    label = s.label(words, -2, s.text)
    button = SoftButton(verb, .plain, style: s, height: 24, action: action)
    super.init(frame: .zero)
    if case .next = kind { button.toolTip = NativeStrings.text("Next") + " (⌘;)" }
    button.setAccessibilityLabel(verb + ", " + words)
    paint(s.panel, s.corner(Self.height / 2))
    layer?.masksToBounds = false
    layer?.shadowColor = NSColor.black.cgColor
    layer?.shadowOpacity = s.dark ? 0.45 : 0.18
    layer?.shadowRadius = 10
    layer?.shadowOffset = CGSize(width: 0, height: 3)
    subviews = [label, button]
  }
  required init?(coder: NSCoder) { fatalError() }

  var width: CGFloat { ceil(label.intrinsicContentSize.width) + button.intrinsicContentSize.width + 26 }

  override func layout() {
    super.layout()
    let verb = button.intrinsicContentSize.width, high = ceil(label.fittingSize.height)
    put(label, 12, floor((bounds.height - high) / 2), max(0, bounds.width - verb - 20), high)
    put(button, bounds.width - verb - 4, floor((bounds.height - 24) / 2), verb, 24)
  }
}

extension Conversation {
  var hasNothingToAnswer: Bool { pendingComposerRequests.allSatisfy { draft.answers[$0.id] != nil } }

  func showComposerLine(_ line: ComposerLine?) {
    composerLine?.ends?.invalidate()
    if let old = composerLine { Motion.leave(old) }
    composerLine = line
    guard let line else { return }
    addSubview(line)
    placeComposerLine()
    Motion.fadeIn(line)
  }

  func placeComposerLine() {
    guard let line = composerLine else { return }
    line.isHidden = !composerRequest.isHidden || isHero
    let width = min(bounds.width - 24, line.width)
    put(line, floor(composer.frame.midX - width / 2), composer.frame.minY - ComposerLine.height - 12, width, ComposerLine.height)
    if subviews.last !== line { addSubview(line, positioned: .above, relativeTo: nil) }
  }
}

extension Workspace {
  /// The server took the answer of this chat. The peek goes on, the open chat stays and offers the next one.
  func answerAccepted(in view: Conversation, request: String? = nil) {
    guard view.pendingComposerRequests.allSatisfy({ $0.id == request || view.draft.answers[$0.id] != nil }) else { return }
    if let peek, peek.view === view {
      guard !peek.glance else { return }
      let chat = peek.chat
      Task { [weak self] in
        try? await Task.sleep(for: .milliseconds(250))
        guard let self, let peek = self.peek, peek.chat == chat, peek.view.hasNothingToAnswer,
          let next = waiting(after: chat).first else { return }
        peek.show(next.id)
      }
      return
    }
    let count = waiting(after: view.id).count
    guard count > 0 else { return }
    let line = ComposerLine(.next(count), s) { [weak self, weak view] in
      guard let self, let view else { return }
      view.showComposerLine(nil)
      if let next = waiting(after: view.id).first { open(next.id) }
    }
    view.showComposerLine(line)
    line.ends = Timer.scheduledTimer(withTimeInterval: 4, repeats: false) { [weak view, weak line] _ in
      MainActor.assumeIsolated {
        guard let view, let line, view.composerLine === line else { return }
        view.showComposerLine(nil)
      }
    }
  }

  /// The answer was given outside the chat, such as in the list of alerts.
  func answerAccepted(chat id: String, request: String) {
    let shown = panes.values.lazy.filter { !$0.isHidden }.compactMap { $0.content as? Conversation }
    if let view = peek?.view.id == id ? peek?.view : shown.first(where: { $0.id == id }) { answerAccepted(in: view, request: request) }
  }

  /// The waiting chats in the order of Next, without the one just answered.
  func waiting(after id: String) -> [Chat] {
    let all = sidebar.attentionChats
    guard let index = all.firstIndex(where: { $0.id == id }) else { return all }
    return Array(all[(index + 1)...] + all[..<index])
  }

  func isArchived(_ id: String) -> Bool {
    owner?.root.archivedPaletteChats[id] != nil && !shell.chats.contains { $0.id == id }
  }

  /// An archived chat can be read. It says so and offers the way back.
  func refreshArchivedLines() {
    for case let view as Conversation in panes.values.compactMap(\.content) {
      let archived = isArchived(view.id)
      guard archived != (view.composerLine?.kind == .archived) else { continue }
      if !archived { view.showComposerLine(nil); continue }
      view.showComposerLine(ComposerLine(.archived, s) { [weak self] in self?.restoreArchived(view.id) })
    }
  }

  func restoreArchived(_ id: String) {
    let server = server(for: id)
    Task { [weak self] in
      do { try await server.send(.unarchive(id)) } catch { self?.report(error.localizedDescription) }
    }
  }
}
