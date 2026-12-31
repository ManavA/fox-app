import AppKit
import Carbon.HIToolbox
import FoxKit
import FoxTerm

private final class QuickTerminalWindow: NSPanel {
  override var canBecomeKey: Bool { true }
  override func performClose(_ sender: Any?) { (contentView as? QuickTerminal)?.close() }
}

final class QuickTerminal: Surface {
  private static weak var active: QuickTerminal?
  private weak var owner: Application?
  private var registration: EventHotKeyRef?
  private var handler: EventHandlerRef?
  private var binding: AttentionShortcut?
  private(set) var registrationMessage: String?

  static let occupiedShortcut = "This shortcut is already used by the system or another app."

  static func conflict(for shortcut: AttentionShortcut) -> String? {
    guard shortcut.modifiers.nonzeroBitCount == 1 else { return nil }
    switch Int(shortcut.modifiers) {
    case shiftKey:
      return "Shift combinations are used for typing and text selection. Add another modifier."
    case cmdKey:
      let actions = ["a": "Select All", "c": "Copy", "f": "Find", "n": "New", "o": "Open",
        "p": "Print", "q": "Quit", "s": "Save", "t": "New Tab", "v": "Paste",
        "w": "Close Window", "x": "Cut", "z": "Undo"]
      if let action = actions[shortcut.key] { return "This shortcut is \(action) in most apps." }
      return ["l", " ", "tab"].contains(shortcut.key) ? occupiedShortcut : nil
    case controlKey where ["c", "d", "z"].contains(shortcut.key):
      return "This shortcut controls running commands in terminals."
    case optionKey where shortcut.key == "tab":
      return "The system uses Alt+Tab to switch apps."
    default:
      return nil
    }
  }

  func set(_ shortcut: AttentionShortcut?, owner: Application) -> Bool {
    self.owner = owner
    registrationMessage = nil
    guard shortcut != binding else { return true }
    guard let shortcut else {
      if let registration { UnregisterEventHotKey(registration) }
      registration = nil
      binding = nil
      close()
      return true
    }
    if let message = Self.conflict(for: shortcut) {
      registrationMessage = message
      return false
    }
    guard shortcut.keyCode < 128, shortcut.modifiers != 0, prepare() else {
      registrationMessage = Self.occupiedShortcut
      return false
    }
    var replacement: EventHotKeyRef?
    guard RegisterEventHotKey(shortcut.keyCode, shortcut.modifiers,
      EventHotKeyID(signature: 0x464F_5854, id: 1), GetApplicationEventTarget(), 0, &replacement) == noErr
    else { registrationMessage = Self.occupiedShortcut; return false }
    if let registration { UnregisterEventHotKey(registration) }
    registration = replacement
    binding = shortcut
    Self.active = self
    return true
  }

  private func prepare() -> Bool {
    if handler != nil { return true }
    var type = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
    return InstallEventHandler(GetApplicationEventTarget(), { _, event, _ in
      var id = EventHotKeyID()
      guard GetEventParameter(event, EventParamName(kEventParamDirectObject), EventParamType(typeEventHotKeyID),
        nil, MemoryLayout<EventHotKeyID>.size, nil, &id) == noErr, id.signature == 0x464F_5854
      else { return OSStatus(eventNotHandledErr) }
      Task { @MainActor in QuickTerminal.active?.toggleFromShortcut() }
      return noErr
    }, 1, &type, nil, &handler) == noErr
  }

  private func toggleFromShortcut() {
    guard let owner else { return }
    let app = owner.children.first { $0.main.isKeyWindow } ?? owner
    toggle(from: app.workspace)
  }

  func toggle(from workspace: Workspace) {
    if presented { close() } else { open(from: workspace) }
  }

  isolated deinit {
    if let registration { UnregisterEventHotKey(registration) }
    if let handler { RemoveEventHandler(handler) }
  }

  private let panel: NSPanel
  private let label: NSTextField
  private let status: NSTextField
  private let hide: ActionButton
  private let rule = Surface()
  private(set) var terminal: TerminalView?
  private(set) var opening: Task<Void, Never>?
  private var projectID: ProjectID?
  private var session: TerminalRef?
  private var closingSession: Task<Void, Never>?
  private weak var source: Workspace?

  init(_ style: Style = Style(Preferences())) {
    panel = QuickTerminalWindow(contentRect: NSRect(x: 0, y: 0, width: 820, height: 380),
      styleMask: [.borderless, .resizable, .nonactivatingPanel], backing: .buffered, defer: false)
    panel.isReleasedWhenClosed = false
    panel.isOpaque = false
    panel.backgroundColor = .clear
    panel.hasShadow = true
    panel.isFloatingPanel = true
    panel.level = .floating
    panel.title = "Quick terminal"
    panel.collectionBehavior = [.moveToActiveSpace, .fullScreenAuxiliary]
    label = style.label("Quick terminal", -2, style.text, .medium)
    status = style.label("", -1, style.muted)
    hide = style.button("Hide quick terminal", "xmark") {}
    super.init(frame: .zero)
    panel.contentView = self
    hide.run = { [weak self] in self?.close() }
    subviews = [label, hide, rule, status]
  }

  required init?(coder: NSCoder) { fatalError() }

  var presented: Bool { panel.isVisible }

  func apply(from workspace: Workspace) {
    guard source === workspace else { return }
    let style = workspace.s
    panel.appearance = workspace.appearance
    paint(style.panel, style.corner(10))
    layer?.maskedCorners = isFlipped ? [.layerMinXMaxYCorner, .layerMaxXMaxYCorner] : [.layerMinXMinYCorner, .layerMaxXMinYCorner]
    layer?.masksToBounds = true
    rule.paint(style.line)
    label.font = style.font(-2, .medium)
    status.font = style.font(-1)
    label.textColor = style.text
    status.textColor = style.muted
    hide.contentTintColor = style.muted
    hide.setInteraction(hover: style.hover, pressed: style.pressed)
    if let terminal {
      PaneView.configureTerminalAppearance(terminal, style: style, preferences: workspace.p)
      workspace.configureTerminalBehavior(terminal, of: session?.chatID)
    }
  }

  func open(from workspace: Workspace, showWindow: Bool = true) {
    if source !== workspace {
      close()
      source = workspace
    }
    apply(from: workspace)
    let style = workspace.s
    let project = workspace.workspaceLaunchProject
    label.stringValue = project?.name ?? "Quick terminal"
    if projectID != project?.id {
      terminal?.disconnect()
      terminal?.removeFromSuperview()
      terminal = nil
    }
    projectID = project?.id
    if showWindow {
      let screen = workspace.window?.screen ?? NSScreen.main
      if let frame = screen?.visibleFrame {
        panel.setFrameTopLeftPoint(NSPoint(x: frame.midX - panel.frame.width / 2, y: frame.maxY))
      }
      let appears = !panel.isVisible
      panel.makeKeyAndOrderFront(nil)
      if appears { slideDown() }
    }
    guard let project else {
      status.stringValue = "Add a project in Fox to use the quick terminal."
      return
    }
    guard workspace.allowsWorkspaceOperation("terminal:operate") else {
      status.stringValue = workspace.here.connected ? "Terminal access is unavailable." : "Connecting…"
      return
    }
    if let terminal {
      panel.makeFirstResponder(terminal)
      return
    }
    let ref = TerminalRef(
      chatID: ComputerID.join(ComputerID.computer(project.id), "quick-terminal"), terminalID: ComputerID.local(project.id))
    session = ref
    status.stringValue = "Opening terminal…"
    opening?.cancel()
    opening = Task { [weak self, weak workspace] in
      guard let self, let workspace else { return }
      do {
        await closingSession?.value
        try Task.checkCancellation()
        try await workspace.server.send(.openTerminal(ref, cwd: project.path, size: .init(cols: 90, rows: 22)))
        guard !Task.isCancelled, session == ref else { return }
        let terminal = TerminalView(frame: .zero)
        PaneView.configureTerminalAppearance(terminal, style: style, preferences: workspace.p)
        terminal.canWrite = { [weak workspace] in workspace?.allowsWorkspaceOperation("terminal:operate") == true }
        terminal.shouldConfirmPaste = { [weak workspace] in workspace?.confirmsTerminalPaste ?? true }
        if let remote = workspace.server(for: ref.chatID) as? RemoteServer {
          terminal.resolveDroppedURL = { url in try await remote.uploadTerminalFile(url, threadID: ref.chatID) }
        }
        terminal.onExit = { [weak self, weak workspace, weak terminal] _ in
          guard let self, let terminal, self.terminal === terminal else { return }
          close()
          guard let workspace else { return }
          workspace.terminals.removeAll { $0.ref == ref }
          closingSession = Task { [weak workspace] in
            guard let workspace else { return }
            do {
              try await workspace.server.send(.closeTerminal(ref))
            } catch {
              workspace.report(error.localizedDescription)
            }
          }
        }
        terminal.onError = { [weak self] error in self?.status.stringValue = error.localizedDescription }
        self.terminal = terminal
        self.apply(from: workspace)
        status.stringValue = ""
        addSubview(terminal)
        needsLayout = true
        layoutSubtreeIfNeeded()
        terminal.connect(workspace.server(for: ref.chatID).terminal(ref, size: terminal.terminalSize))
        if showWindow { panel.makeFirstResponder(terminal) }
      } catch {
        guard !Task.isCancelled, session == ref else { return }
        status.stringValue = error.localizedDescription
      }
    }
  }

  private func slideDown() {
    guard Motion.enabled else { return }
    let place = panel.frame
    panel.setFrameOrigin(NSPoint(x: place.minX, y: place.minY + 12))
    panel.alphaValue = 0
    NSAnimationContext.runAnimationGroup { context in
      context.duration = 0.16 * Motion.pace
      context.timingFunction = CAMediaTimingFunction(name: .easeOut)
      panel.animator().setFrame(place, display: true)
      panel.animator().alphaValue = 1
    }
  }

  func close() {
    opening?.cancel()
    opening = nil
    terminal?.disconnect()
    terminal?.removeFromSuperview()
    terminal = nil
    panel.orderOut(nil)
    panel.alphaValue = 1
  }

  override func cancelOperation(_ sender: Any?) { close() }

  override func layout() {
    super.layout()
    put(label, 12, 6, max(0, bounds.width - 53), 20)
    put(hide, bounds.width - 34, 2, 28, 28)
    put(rule, 0, 31.5, bounds.width, 0.5)
    put(status, 12, 43, max(0, bounds.width - 24), 24)
    if let terminal {
      put(terminal, 7, 36, max(0, bounds.width - 14), max(0, bounds.height - 42))
    }
  }
}

extension Settings {
  func showQuickTerminalSetting(_ rows: SettingsRows) {
    let shortcut = workspace.p.quickTerminalShortcut
    let title = shortcut?.title ?? "Set shortcut"
    let button = ShortcutButton(title: title, target: nil, action: nil)
    button.toolTip = title
    button.backspaceClears = false
    button.setAccessibilityLabel("Quick terminal shortcut")
    let initialMessage = workspace.owner?.root.quickTerminal.registrationMessage
    let status = NSTextField(wrappingLabelWithString: initialMessage ?? "")
    status.font = workspace.s.font(-3)
    status.textColor = initialMessage == nil ? workspace.s.muted : workspace.s.red
    var shortcutError: String?
    button.recordEvent = { [weak self] event in
      guard let self else { return false }
      let shortcut = event.flatMap(AttentionShortcut.init)
      shortcutError = shortcut.flatMap(QuickTerminal.conflict)
      if shortcutError != nil { return false }
      let saved = saveQuickTerminalShortcut(shortcut)
      if !saved { shortcutError = workspace.owner?.root.quickTerminal.registrationMessage }
      return saved
    }
    let reset: ActionButton? = shortcut.map { _ in
      let control = workspace.s.button("", "arrow.counterclockwise") { [weak self] in
        _ = self?.saveQuickTerminalShortcut(nil)
      }
      control.setAccessibilityLabel("Turn off the quick terminal")
      return control
    }
    let hintColor = workspace.s.muted
    let errorColor = workspace.s.red
    rows.item("Quick terminal",
      "A shortcut that drops a terminal over any app, in the project you have open. Press it again to hide the terminal. Off until you set a shortcut.",
      controls: [button], reset: reset, liveStatus: status)
    button.paint(workspace.s.panel, workspace.s.corner(8), workspace.s.muted.withAlphaComponent(0.6))
    button.recordStatus = { [weak button, weak status, weak rows] message in
      let failed = message == "Could not set shortcut"
      let displayed = failed ? shortcutError ?? QuickTerminal.occupiedShortcut : message
      status?.stringValue = displayed ?? (button?.isRecording == true ? "Press your shortcut. Esc cancels." : "")
      status?.textColor = failed ? errorColor : hintColor
      rows?.needsLayout = true
      rows?.layoutSubtreeIfNeeded()
      if let status, !status.isHidden { status.scrollToVisible(status.bounds) }
    }
  }

  func saveQuickTerminalShortcut(_ shortcut: AttentionShortcut?) -> Bool {
    if workspace.live, let owner = workspace.owner?.root,
      !owner.quickTerminal.set(shortcut, owner: owner)
    { return false }
    change { $0.quickTerminalShortcut = shortcut }
    return true
  }
}
