#if !FOX_STORE
  import AppKit
  import FoxKit
  import FoxTerm
  import SwiftUI

  extension Notification.Name {
    static let nativeGitHubStatusNeedsRefresh = Self("fox.native.github-status-refresh")
    static let nativeAgentCheckChanged = Self("fox.native.agent-check-changed")
  }

  @MainActor final class EngineSetup: NSObject, NSWindowDelegate {
    private weak var controller: Application?
    let server: RemoteServer
    let model: AgentSetupModel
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
    let permissions = EnginePermissions(system: .live)
    private var resuming: Task<Void, Never>?
    var forgetSuperAgent: (@MainActor () async throws -> Void)?
    lazy var superAgent = superAgentFlow()

    private func superAgentFlow() -> SuperAgentFlow {
      let flow = SuperAgentFlow(.init(
        mode: { [server] in try await server.generalHostConfiguration().superAgent },
        turn: { [server] in try await server.setMacSuperAgent($0) },
        states: { [permissions] in await permissions.states() },
        walk: { [permissions] in permissions.walk($0, superAgent: true) },
        leave: { [permissions] in permissions.leave() },
        front: { [weak self] in
          NSApp.activate()
          (NSApp.keyWindow ?? self?.controller?.main)?.makeKeyAndOrderFront(nil)
        },
        canAsk: { [weak self] in self?.hasComputerChannel == true },
        forget: { [weak self] in try await self?.forgetSuperAgent?() },
        keepWish: { [permissions] in permissions.keepWish($0) }))
      permissions.onWalk = { [weak flow] id in
        if let id { flow?.cardMoved(to: id) } else { flow?.cardEnded() }
      }
      return flow
    }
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
      if local || server === controller.workspace.server as? RemoteServer {
        model.openSettings = { [weak self, weak controller] row in
          self?.window.close()
          controller?.openSettings(.agents, target: "Providers", provider: row.id,
            environment: controller?.homeID)
        }
      }
      model.runCommand = { [weak self] command, row in self?.run(command, title: row.title, row: row) }
      model.installDedicatedAgent = { [weak self] command, title in self?.run(command, title: title) }
      permissions.askAnew = { [weak self] answer in
        guard let main = self?.controller?.main, main.isVisible else { return answer(false) }
        Self.openAnewPrompt(self?.controller?.workspace.s ?? main.dialogStyle, answer).present(on: main.attachedSheet ?? main)
      }
    }

    static func openAnewPrompt(_ style: Style, _ answer: @escaping (Bool) -> Void) -> GeneralDialog {
      GeneralDialog.ask(style, title: "Open System Settings again?",
        message: "Fox is not in the list yet. System Settings has to quit and open again to show it.", symbol: "gearshape",
        width: 460, buttons: [("Not Now", .cancel), ("Quit and open again", .primary)]) { answer($0 == 1) }
    }

    func firstRunAgents(
      onSummary: ((Int, Bool) -> Void)? = nil, show: @escaping (NSView) -> Void
    ) -> NSView {
      embeddedDisplay = show
      if let onSummary { embeddedSummary = onSummary }
      fromSettings = false
      model.style = controller?.workspace.s
      model.hidePrivateDetails = controller?.workspace.p.broadcastMode == true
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

    func manage(_ row: SetupRow, github: GitHubSetup? = nil, computer: String? = nil,
      question: AgentSetupModel.Question? = nil) {
      guard terminal == nil else { return }
      let main = server === controller?.workspace.server as? RemoteServer
      if let name = computer ?? (main ? controller?.homeName : nil), !name.isEmpty { model.computer = name }
      fromSettings = true
      if row.driver == "github" { model.github = github }
      model.select(row, signIn: question == nil)
      model.confirming = question
      displayPage()
      window.makeKeyAndOrderFront(nil)
    }

    func applyAppearance(_ style: Style) {
      model.style = style
    }

    private func displayPage() {
      model.style = controller?.workspace.s
      model.hidePrivateDetails = controller?.workspace.p.broadcastMode == true
      window.appearanceSource = controller?.main
      window.title = fromSettings ? model.focused?.title ?? "Agents" : "Agents"
      window.contentView = NSHostingView(
        rootView: AgentSetupPage(
          model: model, focusedOnly: fromSettings,
          done: { [weak self] in self?.window.close() }))
    }

    private func run(_ command: SetupCommand, title: String, row: SetupRow? = nil) {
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
        window.title = title + " Setup Terminal"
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
            instanceID: row?.driver == "github" ? nil : row?.id)
          guard self?.terminal == ref, !Task.isCancelled else {
            try await server.closeSetupTerminal(ref)
            return
          }
          if let row { self?.watchTerminal(ref, row: row) }
          view.connect(session)
          if command.reportsExit {
            view.onExit = { [weak self, weak stack] code in
              guard let self, terminal == ref, code != 0 else { return }
              model.failure = "Couldn’t run the command in Fox."
              stack?.installationFailed(style)
            }
          }
          try await session.write(Data((command.terminalInput + "\r").utf8))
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

    var isShown: Bool { model.focused != nil }

    func close() {
      resuming?.cancel()
      permissions.leave()
      window.close()
    }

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
        controller.workspace.addFolder(folder)
      }
    }

    func allowComputerControl() {
      if !hasComputerChannel, controller?.localSetup === self {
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
      guard let main = controller?.main, main.isVisible, main.attachedSheet == nil, !permissions.isOpen else { return }
      Self.missingPermissionsPrompt(controller?.workspace.s ?? main.dialogStyle) { [weak self] in
        guard let self else { return }
        Task {
          let states = await self.permissions.states()
          self.permissions.walk(["accessibility", "screen-recording"].filter { states[$0] != "Granted" })
        }
      }.present(on: main)
    }

    /// Goes on after the restart that macOS wanted, once the person sees Fox again.
    func resumePermissions() {
      guard let walk = permissions.takeWalk() else { return }
      resuming = Task { [weak self] in
        while !NSApp.isActive {
          try? await Task.sleep(for: .milliseconds(200))
          if Task.isCancelled { return }
        }
        guard let self else { return }
        if walk.superAgent {
          await superAgent.refresh()
          superAgent.set(true)
          return
        }
        let states = await permissions.states()
        let missing = walk.plan.filter { states[$0] != "Granted" }
        if let first = missing.first(where: { $0 == walk.focus }) ?? missing.first { permissions.walk(missing, from: first) }
        else { permissions.closeSettings() }
      }
    }

  }

  final class SetupTerminalContent: NSStackView {
    init(style: Style, command: String, terminal: NSView, goBack: @escaping () -> Void) {
      let back = style.button("Back to Agents", "chevron.left", goBack)
      back.imagePosition = .imageLeading
      back.setContentHuggingPriority(.required, for: .horizontal)
      back.setContentCompressionResistancePriority(.required, for: .horizontal)
      let commandLabel = MaskingLabel(wrappingLabelWithString: command)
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

    func installationFailed(_ style: Style) {
      let note = style.softLabel(NativeStrings.text("Couldn’t run the command in Fox."), 12, muted: true)
      insertArrangedSubview(note, at: 1)
    }

    required init(coder: NSCoder) { fatalError() }
  }
#endif
