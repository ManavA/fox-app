import AppKit
import FoxKit
import FoxTerm

/// The program of the agent, in the place of the chat it continues.
final class ChatProgramView: Surface {
  static let bar: CGFloat = 38
  let terminal = TerminalView(frame: NSRect(x: 0, y: 0, width: 580, height: 360))
  let words: NSTextField
  let back: SoftButton
  let again: SoftButton
  private let symbol = NSImageView()
  private let line = Surface()
  private(set) var ended = false
  /// The program ended while Fox waited for the answer to the way back.
  var exited = false

  init(_ style: Style, back goBack: @escaping () -> Void, again startAgain: @escaping () -> Void) {
    words = style.label("This conversation continues in the terminal", -1, style.muted)
    words.lineBreakMode = .byTruncatingTail
    back = SoftButton(NativeStrings.text("Continue in Fox view"), .second, style: style, height: 24, action: goBack)
    again = SoftButton(NativeStrings.text("Try again"), .second, style: style, height: 24, action: startAgain)
    super.init(frame: .zero)
    paint(style.canvas)
    line.paint(style.titlebarLine)
    symbol.image = style.symbol("terminal", size: 13)
    symbol.contentTintColor = style.muted
    symbol.setAccessibilityElement(false)
    again.isHidden = true
    subviews = [terminal, symbol, words, again, back, line]
    setAccessibilityRole(.group)
    setAccessibilityLabel(words.stringValue)
  }
  required init?(coder: NSCoder) { fatalError() }

  func end() {
    ended = true
    words.stringValue = NativeStrings.text("The program exited.")
    setAccessibilityLabel(words.stringValue)
    again.isHidden = false
    needsLayout = true
  }

  func wait(_ busy: Bool) {
    back.isEnabled = !busy
    again.isEnabled = !busy
  }

  override func layout() {
    super.layout()
    let middle = floor((Self.bar - 24) / 2)
    var end = bounds.width - 10
    for button in [back, again] where !button.isHidden {
      let width = ceil(button.intrinsicContentSize.width)
      end -= width
      put(button, end, middle, width, 24)
      end -= 6
    }
    put(symbol, 12, floor((Self.bar - 16) / 2), 16, 16)
    let height = ceil(words.intrinsicContentSize.height)
    put(words, 34, floor((Self.bar - height) / 2), max(0, end - 40), height)
    put(line, 0, Self.bar - 1, bounds.width, 1)
    put(terminal, 8, Self.bar, bounds.width - 8, max(0, bounds.height - Self.bar))
  }
}

extension Conversation {
  var programInfo: TerminalInfo? { workspace?.terminals.first { $0.threadId == id && $0.isChatProgram } }
  var runsInProgram: Bool { programInfo?.isOpen == true }

  /// Why this chat cannot go on in a program, known before the computer is asked.
  private var programObstacle: String? {
    guard let workspace else { return nil }
    guard workspace.allowsWorkspaceOperation("terminal:operate") else { return NativeStrings.text("Terminal access required") }
    let facts = workspace.facts(for: id)
    guard server is any ChatProgramServer, facts.workspaceCapabilities?.threadContinueInTerminal != false else {
      return NativeStrings.text("This computer cannot open a chat in its program.")
    }
    let agent = workspace.shell.chats.first { $0.id == id }?.model?.instanceId ?? draft.selection?.instanceId
    guard let provider = facts.providers.first(where: { $0.instanceId == agent }), !provider.opensChatInProgram else { return nil }
    return said("%1$@ cannot open a chat in its program. Claude Code and Codex can.", provider.displayName ?? provider.title)
  }

  func toggleProgram() {
    if workspace?.isShownInProgram(id) ?? runsInProgram { leaveProgram() } else { openProgram() }
  }

  func openProgram() {
    guard mayReply, draft.newChat == nil, !changingProgram else { return }
    if let programObstacle {
      report?(said("Could not continue in the terminal: %1$@", programObstacle))
      return
    }
    guard let server = server as? any ChatProgramServer else { return }
    let view = program ?? makeProgram()
    view.wait(true)
    changingProgram = true
    refreshNotice()
    Task { [weak self, id, model = draft.selection, size = view.terminal.terminalSize] in
      do {
        try await server.openProgram(id, model: model, size: size)
        guard let self else { return }
        changingProgram = false
        placeProgram(view.ended ? makeProgram() : view, moves: program == nil)
      } catch {
        guard let self else { return }
        changingProgram = false
        view.wait(false)
        report?(said("Could not continue in the terminal: %1$@", programReason(error)))
      }
      self?.refreshNotice()
    }
  }

  func showProgram() {
    guard program == nil else { return }
    placeProgram(makeProgram(), moves: true)
    refreshNotice()
  }

  /// The program may be in the middle of something, so Fox asks unless it is known to rest.
  var asksBeforeReturn: Bool {
    guard program?.ended != true, let info = programInfo else { return program?.ended != true }
    return info.isOpen && info.programStatus == nil
  }

  func leaveProgram() {
    guard mayReply, !changingProgram else { return }
    guard asksBeforeReturn, let window else { returnFromProgram(); return }
    GeneralDialog.confirmation(s, title: NativeStrings.text("Stop the program and continue in Fox view?"), message: "",
      action: "Continue in Fox view", symbol: "terminal") { [weak self] in self?.returnFromProgram() }
      .present(on: window)
  }

  private func returnFromProgram() {
    guard mayReply, !changingProgram, let server = server as? any ChatProgramServer else { return }
    changingProgram = true
    program?.wait(true)
    refreshNotice()
    Task { [weak self, id] in
      do {
        try await server.closeProgram(id)
        self?.changingProgram = false
        self?.removeProgram()
      } catch {
        self?.changingProgram = false
        self?.program?.wait(false)
        if self?.program?.exited == true { self?.program?.end() }
        if let self { report?(said("Could not return to Fox: %1$@", programReason(error))) }
      }
      self?.refreshNotice()
    }
  }

  private func programReason(_ error: Error) -> String {
    if case FoxClientError.rejected(let reason) = error, reason != "RPC" { return NativeStrings.text(reason) }
    return error.localizedDescription
  }

  /// A chat view that is made again, for a new theme or tab, shows the program it showed before.
  func restoreProgram() {
    guard draft.showsProgram, program == nil, !changingProgram, runsInProgram else { return }
    placeProgram(makeProgram(), moves: false)
  }

  private func makeProgram() -> ChatProgramView {
    let view = ChatProgramView(s, back: { [weak self] in self?.leaveProgram() }, again: { [weak self] in self?.openProgram() })
    let terminal = view.terminal
    if let workspace {
      PaneView.configureTerminalAppearance(terminal, style: s, preferences: workspace.p)
      workspace.configureTerminalBehavior(terminal, of: id)
      workspace.linkTerminalFiles(terminal, .init(chatID: id, terminalID: TerminalRef.chatProgram))
    }
    terminal.menuWords = { NativeStrings.text($0) }
    terminal.shouldConfirmPaste = { [weak self] in self?.workspace?.confirmsTerminalPaste ?? true }
    terminal.canWrite = { [weak self, weak view] in
      view?.ended == false && self?.workspace?.allowsWorkspaceOperation("terminal:operate") == true
    }
    terminal.onExit = { [weak self, weak view] code in
      guard let self, let view, view === program else { return }
      guard !changingProgram else { view.exited = true; return }
      if code == 0 { removeProgram() } else { view.end() }
      refreshNotice()
    }
    terminal.onError = { [weak self, weak view] error in
      guard let self, let view, view === program, !changingProgram else { return }
      // Only these two say that the program is gone. Others, such as a lost connection, leave it running.
      if [.rejected("Terminal startup"), .rejected("RPC")].contains(error as? FoxClientError) { view.end() }
      else { report?(error.localizedDescription) }
    }
    view.frame = bounds
    view.layoutSubtreeIfNeeded()
    return view
  }

  private func placeProgram(_ view: ChatProgramView, moves: Bool) {
    let focus = window?.firstResponder as? NSView
    let takesFocus = focus == nil || focus === window?.contentView || focus?.isDescendant(of: self) == true
      || workspace?.selected == .chat(id) && focus?.isDescendant(of: workspace?.sidebar ?? self) == true
    hideFind()
    program?.removeFromSuperview()
    program = view
    draft.showsProgram = true
    view.frame = bounds
    addSubview(view)
    view.layoutSubtreeIfNeeded()
    let ref = TerminalRef(chatID: id, terminalID: TerminalRef.chatProgram)
    if live {
      view.terminal.connect(server.terminal(ref, size: view.terminal.terminalSize))
    }
    if moves {
      Motion.fadeIn(view)
      if let layer = view.layer, Motion.runs(in: view) { Motion.slide(layer, by: CGPoint(x: 0, y: 16)) }
    }
    if takesFocus { window?.makeFirstResponder(view.terminal) }
  }

  private func removeProgram() {
    draft.showsProgram = false
    guard let view = program else { return }
    let focus = window?.firstResponder as? NSView
    let hadFocus = focus?.isDescendant(of: view) == true || finding && focus?.isDescendant(of: findBar) == true
    hideFind()
    program = nil
    view.terminal.disconnect()
    Motion.leave(view)
    if hadFocus { window?.makeFirstResponder(editor) }
    needsLayout = true
  }

  func programNotice() -> ChatNotice? {
    guard program == nil, draft.newChat == nil else { return nil }
    if changingProgram {
      return ChatNotice(kind: .program, text: NativeStrings.text(runsInProgram ? "Returning to Fox…" : "Opening the program…"),
        symbol: "terminal")
    }
    guard runsInProgram else { return nil }
    return ChatNotice(kind: .program, text: NativeStrings.text("This conversation continues in the terminal"),
      symbol: "terminal", actions: [
        .init(title: NativeStrings.text("Show terminal")) { [weak self] in self?.showProgram() },
        .init(title: NativeStrings.text("Continue in Fox view")) { [weak self] in self?.leaveProgram() },
      ])
  }
}

extension Workspace {
  /// Opens the chat of a menu row first, so that its program appears in its place.
  func toggleProgram(of chat: String) {
    if let reason = chatWriteBlock(chat) { report(reason); return }
    if focused?.id != chat { open(chat) }
    guard let view = focused, view.id == chat else { return }
    view.toggleProgram()
  }

  func showProgram(of chat: String) {
    if focused?.id != chat { open(chat) }
    if let view = focused, view.id == chat { view.showProgram() }
  }

  func isShownInProgram(_ chat: String) -> Bool {
    if let view = (panes[.chat(chat)]?.content as? Conversation)?.program { return !view.ended }
    return terminals.contains { $0.threadId == chat && $0.isChatProgram && $0.isOpen }
  }
}
