import AppKit
import FoxKit

/// A chat at the right edge of the window, to answer it without leaving the page behind it.
final class ChatPeek: Surface {
  static let width: CGFloat = 560
  static let header: CGFloat = 56

  private(set) var chat: String
  private(set) var view: Conversation
  let title, reason, place: NSTextField
  private(set) var next: SoftButton
  private(set) var open: SoftButton
  private let card = Surface(), rule = Surface(), outside = ActionButton()
  private unowned let workspace: Workspace
  private weak var before: NSResponder?

  init(_ workspace: Workspace, chat: String) {
    let s = workspace.s
    self.workspace = workspace
    self.chat = chat
    view = workspace.peekConversation(chat)
    title = s.softLabel("", 14, .semibold)
    reason = s.softLabel("", 12, muted: true)
    place = s.softLabel("", 12, muted: true)
    next = SoftButton("", style: s) {}
    open = SoftButton("", style: s) {}
    before = workspace.window?.firstResponder
    super.init(frame: .zero)
    outside.title = ""
    outside.isBordered = false
    outside.target = outside
    outside.action = #selector(ActionButton.invoke)
    outside.setAccessibilityLabel(NativeStrings.text("Close"))
    outside.run = { [weak workspace] in workspace?.closePeek() }
    subviews = [outside, card]
    setAccessibilityRole(.group)
    apply(s)
  }
  required init?(coder: NSCoder) { fatalError() }

  func apply(_ s: Style) {
    outside.paint(NSColor.black.withAlphaComponent(s.dark ? 0.34 : 0.16))
    card.paint(s.canvas, s.corner(14), s.windowLine)
    rule.paint(s.softLine)
    title.textColor = s.text
    for label in [reason, place] { label.textColor = s.muted }
    next = SoftButton(NativeStrings.text("Next"), .second, style: s, height: 24) { [weak workspace] in workspace?.peekNextAttention() }
    open = SoftButton(NativeStrings.text("Open"), .plain, style: s, height: 24) { [weak self] in
      guard let self else { return }
      let id = self.chat
      workspace.closePeek(restoring: false)
      workspace.open(id)
    }
    card.subviews = [view, title, reason, place, next, open, rule]
    refresh()
  }

  func show(_ id: String) {
    guard id != chat else { return }
    view.removeFromSuperview()
    chat = id
    view = workspace.peekConversation(id)
    card.addSubview(view, positioned: .below, relativeTo: nil)
    refresh()
    layoutSubtreeIfNeeded()
    window?.makeFirstResponder(view.editor)
  }

  func refresh() {
    guard let info = workspace.shell.chats.first(where: { $0.id == chat }) else { return }
    let waiting = workspace.sidebar.attentionChats
    title.stringValue = info.title
    reason.stringValue = info.needsYou
      ? info.pendingSummary ?? info.sidebarAttentionReason ?? NativeStrings.text("Needs you")
      : NativeStrings.text(info.status == .working ? "Working" : "Nothing to answer")
    if let index = waiting.firstIndex(where: { $0.id == chat }) {
      place.stringValue = NativeStrings.text("{index} of {count}")
        .replacing("{index}", with: String(index + 1)).replacing("{count}", with: String(waiting.count))
      next.isEnabled = waiting.count > 1
    } else {
      place.stringValue = waiting.isEmpty ? "" : NativeStrings.text("{count} waiting").replacing("{count}", with: String(waiting.count))
      next.isEnabled = !waiting.isEmpty
    }
    setAccessibilityLabel(info.title + ", " + reason.stringValue)
    workspace.fillPeek(view)
    needsLayout = true
  }

  func restoreFocus() {
    guard let window, let before = before as? NSView, before.window === window else { return }
    window.makeFirstResponder(before)
  }

  override func layout() {
    super.layout()
    put(outside, 0, 0, bounds.width, bounds.height)
    let width = bounds.width * 0.9 < Self.width ? floor(bounds.width * 0.9) : Self.width
    put(card, bounds.width - width - 8, 8, width, bounds.height - 16)
    let openWidth = open.intrinsicContentSize.width, nextWidth = next.intrinsicContentSize.width
    let placeWidth = ceil(place.intrinsicContentSize.width) + 6
    var right = width - 12
    for (control, size) in [(open as NSView, openWidth), (next, nextWidth)] {
      right -= size
      card.put(control, right, 16, size, 24)
      right -= 4
    }
    right -= placeWidth + 4
    card.put(place, right, 20, placeWidth, 16)
    card.put(title, 16, 10, max(40, right - 26), 19)
    card.put(reason, 16, 30, max(40, right - 26), 17)
    card.put(rule, 0, Self.header - 1, width, 1)
    card.put(view, 1, Self.header, width - 2, bounds.height - 16 - Self.header - 1)
  }
}

extension Workspace {
  /// Opens the next waiting chat at the side, or goes on to the one after it.
  func peekNextAttention() {
    guard let next = nextAttention(after: peek?.chat ?? current?.id) else {
      reportBriefly(NativeStrings.text("No agent needs you"))
      return
    }
    peek(next.id)
  }

  func peek(_ chat: String) {
    if peek == nil, leaves.contains(.chat(chat)) { focus(.chat(chat)); return }
    if let peek { peek.show(chat); return }
    parked.removeValue(forKey: .chat(chat))?.removeFromSuperview()
    let sheet = ChatPeek(self, chat: chat)
    peek = sheet
    addSubview(sheet)
    sheet.frame = bounds
    sheet.layoutSubtreeIfNeeded()
    Motion.fadeIn(sheet)
    window?.makeFirstResponder(sheet.view.editor)
  }

  func closePeek(restoring: Bool = true) {
    guard let sheet = peek else { return }
    if restoring { sheet.restoreFocus() }
    peek = nil
    sheet.removeFromSuperview()
    changed?()
  }

  /// Escape first ends what is open inside the chat, then the peek.
  func escapePeek() -> Bool {
    guard let peek, palette == nil else { return false }
    if !peek.view.suggestions.values.isEmpty { peek.view.dismissSuggestions() } else { closePeek() }
    return true
  }

  func peekConversation(_ chat: String) -> Conversation {
    parked.removeValue(forKey: .chat(chat))?.removeFromSuperview()
    return conversation(chat)
  }

  func fillPeek(_ view: Conversation) {
    let info = shell.chats.first { $0.id == view.id }
    let place = facts(for: view.id)
    view.online = place.connected
    view.activeRunID = info?.activeRunID
    let instance = info?.model?.instanceId ?? ""
    let provider = place.providers.first { $0.instanceId == instance }
    view.transcript.setAgent(provider?.title ?? view.rememberedModel?.title ?? (instance.isEmpty ? "Agent" : instance),
      driver: provider?.driver ?? view.rememberedModel?.driver ?? instance,
      vendor: provider?.vendor ?? view.rememberedModel?.vendor)
    view.transcript.root = shell.projects.first { $0.id == info?.projectID }?.path
    view.openAgentSettings = { [weak self] in self?.owner?.openSettings(.agents) }
    view.configureModels(place.providers, info?.model)
    view.refresh()
    view.working = info?.status == .working
    view.updateResume(info)
  }
}
