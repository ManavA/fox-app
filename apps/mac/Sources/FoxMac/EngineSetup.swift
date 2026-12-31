#if !FOX_STORE
  import AppKit
  import FoxKit
  import FoxTerm
  import SwiftUI

  extension Notification.Name {
    static let nativeGitHubStatusNeedsRefresh = Self("fox.native.github-status-refresh")
  }

  @MainActor final class EngineSetup: NSObject, NSWindowDelegate {
    private weak var controller: Application?
    private let server: RemoteServer
    private let model: AgentSetupModel
    private lazy var window: NSWindow = {
      let window = NSWindow(
        contentRect: NSRect(x: 0, y: 0, width: 680, height: 640),
        styleMask: [.titled, .closable, .resizable], backing: .buffered, defer: false)
      window.isReleasedWhenClosed = false
      window.delegate = self
      window.contentMinSize = NSSize(width: 460, height: 390)
      window.center()
      return window
    }()
    let permissions = EnginePermissions()
    var hasComputerChannel = false
    var allowControlFromPage: ((ControlYes) -> Void)?
    private var terminal: TerminalRef?
    private var terminalView: TerminalView?
    private var terminalWatch: Task<Void, Never>?
    private var terminalRow: SetupRow?
    private var fromSettings = false
    private var embeddedDisplay: ((NSView) -> Void)?
    private var embeddedSummary: ((Int, Bool) -> Void)?

    init(_ controller: Application, server: RemoteServer, local: Bool) {
      self.controller = controller
      self.server = server
      model = AgentSetupModel(server: server, local: local)
      super.init()
      model.provider = { [weak controller] id in
        controller?.workspace.providers.first { $0.instanceId == id }
      }
      model.runCommand = { [weak self] command, row in self?.run(command, for: row) }
    }

    func firstRunAgents(
      onSummary: ((Int, Bool) -> Void)? = nil, show: @escaping (NSView) -> Void
    ) -> NSView {
      embeddedDisplay = show
      if let onSummary { embeddedSummary = onSummary }
      fromSettings = false
      model.style = controller?.workspace.s
      return NSHostingView(rootView: AgentSetupPage(model: model, embedded: true, onSummary: embeddedSummary))
    }

    func setFirstRunWidth(_ width: CGFloat) {
      if model.width != width { model.width = width }
    }

    func leaveFirstRunAgents() {
      guard embeddedDisplay != nil else { return }
      embeddedDisplay = nil
      embeddedSummary = nil
      model.onboardingQueue.removeAll()
      dismissTerminal()
      model.clear()
    }

    private func displayAfterCommand() {
      if let show = embeddedDisplay { show(firstRunAgents(show: show)) }
      else { displayPage() }
    }

    func manage(_ row: SetupRow, github: GitHubSetup? = nil) {
      guard terminal == nil else { return }
      fromSettings = true
      if row.driver == "github" { model.github = github }
      model.select(row)
      displayPage()
      window.makeKeyAndOrderFront(nil)
    }

    func applyAppearance(_ style: Style) {
      model.style = style
    }

    private func displayPage() {
      model.style = controller?.workspace.s
      window.appearanceSource = controller?.main
      window.title = fromSettings ? model.focused?.title ?? "Agents" : "Agents"
      window.contentView = NSHostingView(
        rootView: AgentSetupPage(
          model: model, focusedOnly: fromSettings,
          done: { [weak self] in self?.window.close() }))
    }

    private func run(_ command: SetupCommand, for row: SetupRow) {
      guard model.local, terminal == nil else { return }
      let ref = TerminalRef(
        chatID: "onboarding-agent-setup", terminalID: "onboarding-" + UUID().uuidString.lowercased()
      )
      let view = TerminalView(frame: .zero)
      terminal = ref
      terminalRow = row
      terminalView = view
      let style = controller?.workspace.s ?? Style(Preferences())
      view.asksPaste { style }
      let stack = SetupTerminalContent(style: style, command: command.text, terminal: view) {
        [weak self] in
        guard let self else { return }
        if fromSettings {
          window.close()
        } else {
          dismissTerminal()
          displayAfterCommand()
        }
      }
      if let embeddedDisplay {
        embeddedDisplay(stack)
        controller?.main.contentView?.layoutSubtreeIfNeeded()
        controller?.main.makeFirstResponder(view)
      } else {
        window.title = row.title + " Setup Terminal"
        window.contentView = stack
        window.makeKeyAndOrderFront(nil)
        window.makeFirstResponder(view)
      }
      let size = view.terminalSize
      let session = server.terminal(ref, size: size)

      Task { [weak self, server] in
        do {
          try await server.openSetupTerminal(
            ref, cwd: NSHomeDirectory(), size: size,
            instanceID: row.driver == "github" ? nil : row.id)
          guard self?.terminal == ref, !Task.isCancelled else {
            try await server.closeSetupTerminal(ref)
            return
          }
          self?.watchTerminal(ref, row: row)
          view.connect(session)
          try await session.write(Data((command.text + "\r").utf8))
        } catch  where !Task.isCancelled {
          guard let self, terminal == ref else { return }
          dismissTerminal()
          if fromSettings {
            window.close()
            controller?.workspace.report("Couldn’t run the command in Fox.")
          } else {
            model.failure = "Couldn’t run the command in Fox."
            displayAfterCommand()
          }
        } catch {}
      }
    }

    func windowWillClose(_ notification: Notification) {
      dismissTerminal()
      model.clear()
      window.contentView = nil
    }

    func close() { window.close() }

    private func dismissTerminal() {
      guard let ref = terminal else { return }
      terminal = nil
      terminalView?.disconnect()
      terminalView = nil
      terminalWatch?.cancel()
      terminalWatch = nil
      let row = terminalRow
      terminalRow = nil
      Task { [server] in
        try? await server.closeSetupTerminal(ref)
        if let row, row.driver == "github" {
          NotificationCenter.default.post(name: .nativeGitHubStatusNeedsRefresh, object: nil)
        } else if let row {
          try? await server.refreshSetupAgent(row.id)
        }
      }
    }

    private func watchTerminal(_ ref: TerminalRef, row: SetupRow) {
      terminalWatch = Task { [server, weak self] in
        do {
          var wasRunning = false
          for try await terminals in server.terminals() {
            guard let self, !Task.isCancelled, terminal == ref else { return }
            let running = terminals.first(where: { $0.ref == ref })?.hasRunningSubprocess == true
            if wasRunning && !running {
              if row.driver == "github" {
                NotificationCenter.default.post(name: .nativeGitHubStatusNeedsRefresh, object: nil)
              } else {
                try? await server.refreshSetupAgent(row.id)
              }
            }
            wasRunning = running
          }
        } catch {}
      }
    }

    func openProject(startingAt path: String? = nil) {
      guard let controller else { return }
      let panel = NSOpenPanel()
      panel.title = "Open Project"
      panel.canChooseFiles = false
      panel.canChooseDirectories = true
      panel.prompt = "Open"
      if let path {
        panel.directoryURL = URL(filePath: (path as NSString).expandingTildeInPath, directoryHint: .isDirectory)
      }
      panel.beginSheetModal(for: controller.main) { [weak controller] answer in
        guard answer == .OK, let folder = panel.url, let controller else { return }
        let workspace = controller.workspace
        if let existing = workspace.ownShell.projects.first(where: { $0.path == folder.path }) {
          workspace.openAddedProject(existing.id)
          return
        }
        let id = UUID().uuidString
        workspace.dispatch(.newProject(id: id, title: folder.lastPathComponent, path: folder.path))
        {
          workspace.openAddedProject(id)
        }
      }
    }

    func allowComputerControl() {
      guard hasComputerChannel else {
        controller?.workspace.report(
          "To enable computer control, quit Fox, choose Stop everything, then reopen Fox.")
        return
      }
      Task { [weak self] in
        guard let self else { return }
        do {
          if try await !server.turnOnMacComputerControl() {
            controller?.workspace.report("Computer control is off.")
          }
        } catch {
          controller?.workspace.report("Couldn’t enable computer control.")
        }
      }
    }

    func disableComputerControl() {
      Task { [weak self] in
        guard let self else { return }
        do { try await server.turnOffMacComputerControl() } catch {
          controller?.workspace.report("Couldn’t turn off computer control.")
        }
      }
    }

    func stopComputerControl() {
      Task { [weak self] in
        guard let self else { return }
        do { try await server.stopMacComputerControl() } catch {
          controller?.workspace.report("Couldn’t reach computer control.")
        }
      }
    }

    static func missingPermissionsPrompt(_ style: Style, open: @escaping () -> Void) -> GeneralDialog {
      GeneralDialog.ask(style, title: "Allow Fox in System Settings",
        message: "Computer control needs Accessibility and Screen Recording on this Mac.", symbol: "hand.raised", width: 460,
        buttons: [("Not Now", .cancel), ("Open Mac Permissions", .primary)]) { if $0 == 1 { open() } }
    }

    func explainComputerPermissions() {
      guard let main = controller?.main, main.isVisible, main.attachedSheet == nil else { return }
      Self.missingPermissionsPrompt(controller?.workspace.s ?? main.dialogStyle) { [weak self] in
        self?.controller?.openSettings(.permissions)
      }.present(on: main)
    }

    func permissionCard(start: String? = nil) { permissions.open(start: start) }

  }

  final class SetupTerminalContent: NSStackView {
    init(style: Style, command: String, terminal: NSView, goBack: @escaping () -> Void) {
      let back = style.button("Back to Agents", "chevron.left", goBack)
      back.imagePosition = .imageLeading
      back.setContentHuggingPriority(.required, for: .horizontal)
      back.setContentCompressionResistancePriority(.required, for: .horizontal)
      let commandLabel = NSTextField(wrappingLabelWithString: command)
      commandLabel.font = .monospacedSystemFont(ofSize: 12, weight: .regular)
      let header = NSStackView(views: [back, commandLabel])
      header.spacing = 12
      header.edgeInsets = NSEdgeInsets(top: 10, left: 12, bottom: 10, right: 12)
      super.init(frame: .zero)
      orientation = .vertical
      alignment = .leading
      spacing = 0
      paint(style.panel)
      addArrangedSubview(header)
      addArrangedSubview(terminal)
      header.widthAnchor.constraint(equalTo: widthAnchor).isActive = true
      terminal.widthAnchor.constraint(equalTo: widthAnchor).isActive = true
    }

    required init(coder: NSCoder) { fatalError() }
  }
#endif
