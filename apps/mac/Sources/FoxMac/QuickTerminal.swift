import AppKit
import Carbon.HIToolbox
import FoxKit
import FoxTerm

@MainActor
final class QuickTerminal {
  private static weak var active: QuickTerminal?
  private weak var owner: Application?
  private var registration: EventHotKeyRef?
  private var handler: EventHandlerRef?
  private var binding: AttentionShortcut?
  private var panel: NSPanel?
  private(set) var pane: PaneView?
  private var target: TerminalRef?
  private var opening = false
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
      panel?.orderOut(nil)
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
      Task { @MainActor in QuickTerminal.active?.toggle() }
      return noErr
    }, 1, &type, nil, &handler) == noErr
  }

  func toggle() {
    if let panel, panel.isVisible {
      if panel.isKeyWindow { panel.orderOut(nil) }
      else { NSApplication.shared.activate(); panel.makeKeyAndOrderFront(nil) }
      return
    }
    guard let owner else { return }
    let workspace = (owner.children.first { $0.main.isKeyWindow } ?? owner).workspace
    guard !opening, workspace.connected, let project = workspace.quickTerminalProject
    else {
      if !opening { workspace.report("Open a project to use the quick terminal.") }
      return
    }
    let ref = TerminalRef(chatID: "quick-terminal", terminalID: project.id)
    if target == ref, pane?.workspace === workspace, let pane {
      present(pane, workspace: workspace)
      return
    }
    opening = true
    Task { [weak self, weak workspace] in
      guard let self else { return }
      defer { opening = false }
      guard let workspace else { return }
      do {
        if workspace.live {
          try await workspace.server.send(.openTerminal(ref, cwd: project.path, size: .init(cols: 100, rows: 24)))
        }
        guard binding != nil else { return }
        let pane = workspace.makePane(.terminal(ref.chatID, ref.terminalID))
        pane.folder = project.name
        cache(pane, target: ref)
        present(pane, workspace: workspace)
      } catch {
        workspace.report(error.localizedDescription)
      }
    }
  }

  func cache(_ pane: PaneView, target: TerminalRef) {
    self.pane = pane
    self.target = target
    if let view = pane.content as? TerminalView {
      let titleExit = view.onExit
      view.onExit = { [weak self, weak pane] code in
        titleExit?(code)
        guard let self, let pane, self.pane === pane else { return }
        self.pane = nil
        self.target = nil
      }
    }
  }

  private func present(_ pane: PaneView, workspace: Workspace) {
    let screen = (NSScreen.screens.first { NSMouseInRect(NSEvent.mouseLocation, $0.frame, false) } ?? NSScreen.main)?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1000, height: 600)
    let width = min(960, screen.width * 0.8)
    let height = min(420, screen.height * 0.55)
    let frame = NSRect(x: screen.midX - width / 2, y: screen.maxY - height - 12, width: width, height: height)
    let window = panel ?? NSPanel(contentRect: frame, styleMask: [.titled, .closable, .resizable, .utilityWindow],
      backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    window.level = .floating
    window.collectionBehavior = [.moveToActiveSpace, .fullScreenAuxiliary]
    window.title = "Quick terminal"
    window.appearance = workspace.appearance
    window.contentView = pane
    window.setFrame(frame, display: true)
    pane.close.run = { [weak window] in window?.orderOut(nil) }
    window.makeFirstResponder(pane.content)
    NSApplication.shared.activate()
    window.makeKeyAndOrderFront(nil)
    panel = window
  }

  isolated deinit {
    if let registration { UnregisterEventHotKey(registration) }
    if let handler { RemoveEventHandler(handler) }
  }
}

extension Workspace {
  var quickTerminalProject: Project? {
    let projectID = contextChat?.projectID ?? focused?.draft.newChat?.projectID
    return shell.projects.first { $0.id == projectID } ?? orderedSettingsProjects.first { $0.path != scratchRoot }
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
    button.paint(workspace.s.panel, 8, workspace.s.muted.withAlphaComponent(0.6))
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
