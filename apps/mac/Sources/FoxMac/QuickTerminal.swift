import AppKit
import FoxKit
import FoxTerm

private final class QuickTerminalWindow: NSPanel {
  override var canBecomeKey: Bool { true }
}

final class QuickTerminal: Surface {
  private let panel: NSPanel
  private let label: NSTextField
  private let status: NSTextField
  private let hide: ActionButton
  private let rule = Surface()
  private(set) var terminal: TerminalView?
  private(set) var opening: Task<Void, Never>?
  private var projectID: ProjectID?
  private var session: TerminalRef?
  private var openedSession: TerminalRef?
  private weak var source: Workspace?

  init(_ style: Style) {
    panel = QuickTerminalWindow(contentRect: NSRect(x: 0, y: 0, width: 820, height: 380),
      styleMask: [.borderless, .resizable, .nonactivatingPanel], backing: .buffered, defer: false)
    panel.isReleasedWhenClosed = false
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

  func open(from workspace: Workspace, showWindow: Bool = true) {
    if source !== workspace {
      close()
      source = workspace
      openedSession = nil
    }
    let style = workspace.s
    panel.appearance = workspace.appearance
    paint(style.panel)
    rule.paint(style.line)
    label.textColor = style.text
    status.textColor = style.muted
    hide.contentTintColor = style.muted
    hide.setInteraction(hover: style.hover, pressed: style.pressed)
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
      panel.makeKeyAndOrderFront(nil)
    }
    guard let project else {
      status.stringValue = "Add a project in Fox to use the quick terminal."
      return
    }
    guard workspace.allowsWorkspaceOperation("terminal:operate") else {
      status.stringValue = workspace.connected ? "Terminal access is unavailable." : "Connecting…"
      return
    }
    if let terminal { panel.makeFirstResponder(terminal); return }
    let ref = TerminalRef(chatID: "quick-terminal", terminalID: project.id)
    session = ref
    status.stringValue = "Opening terminal…"
    opening?.cancel()
    opening = Task { [weak self, weak workspace] in
      guard let self, let workspace else { return }
      do {
        try Task.checkCancellation()
        if openedSession != ref && !workspace.terminals.contains(where: { $0.ref == ref }) {
          try await workspace.server.send(.openTerminal(ref, cwd: project.path, size: .init(cols: 90, rows: 22)))
        }
        openedSession = ref
        guard !Task.isCancelled, session == ref else { return }
        let terminal = TerminalView(frame: .zero)
        terminal.theme = style.terminalTheme
        terminal.canWrite = { [weak workspace] in workspace?.allowsWorkspaceOperation("terminal:operate") == true }
        terminal.shouldConfirmPaste = { [weak workspace] in workspace?.tabs.confirmTerminalPaste ?? true }
        if let remote = workspace.server as? RemoteServer {
          terminal.resolveDroppedURL = { url in try await remote.uploadTerminalFile(url, threadID: ref.chatID) }
        }
        terminal.onExit = { [weak self, weak workspace] _ in
          self?.openedSession = nil
          self?.close()
          workspace?.dispatch(.closeTerminal(ref))
        }
        terminal.onError = { [weak self] error in self?.status.stringValue = error.localizedDescription }
        self.terminal = terminal
        status.stringValue = ""
        addSubview(terminal)
        needsLayout = true
        layoutSubtreeIfNeeded()
        terminal.connect(workspace.server.terminal(ref, size: terminal.terminalSize))
        if showWindow { panel.makeFirstResponder(terminal) }
      } catch {
        guard !Task.isCancelled, session == ref else { return }
        status.stringValue = error.localizedDescription
      }
    }
  }

  func close() {
    opening?.cancel()
    opening = nil
    terminal?.disconnect()
    terminal?.removeFromSuperview()
    terminal = nil
    panel.orderOut(nil)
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
