import AppKit
import FoxKit

final class TerminalChatDetails: NSScrollView {
  private let rows = Surface()
  private weak var workspace: Workspace?
  private var chat: Chat?
  private(set) var request: Task<Void, Never>?
  private(set) var serverRequest: Task<Void, Never>?
  private var runningGit = false
  private var schedules = [NativeSchedule]()
  private var scheduleError: String?
  private var usage: ComposerContextUsage?
  private var load: TerminalMachineLoad?
  private var taskFolder: TerminalTaskFolder?
  private var tracked = [TerminalTrackedFolder]()
  private var servers = [TerminalDiscoveredServer]()
  private var pinned = [TerminalTrackedFolder]()
  private var expandedRepositories = Set<String>()
  private var visibleServerCount = 4
  private var wasConnected = false
  private var contentHeight: CGFloat = 0
  private struct RenderState: Equatable {
    let project: Project?
    let sideChats: [Chat]
    let limits: Provider.UsageLimits?
    let taskFolder: TerminalTaskFolder?
    let tracked, pinned: [TerminalTrackedFolder]
    let expandedRepositories: Set<String>
    let servers: [TerminalDiscoveredServer]
    let visibleServerCount: Int
    let gitAvailable, canOperate: Bool
    let relatives: [Chat]
    let steps: [PlanStep]
    let schedules: [String]
    let scheduleError: String?
    let context: ComposerContextUsage?
    let load: TerminalMachineLoad?
    let width: CGFloat
    let canvas, text, muted: NSColor
    let font: NSFont
  }
  private var rendered: RenderState?

  init() {
    super.init(frame: .zero)
    documentView = rows
    drawsBackground = false
    hasVerticalScroller = true
    scrollerStyle = .overlay
  }
  required init?(coder: NSCoder) { fatalError() }
  isolated deinit { request?.cancel(); serverRequest?.cancel() }

  func close() {
    request?.cancel()
    request = nil
    serverRequest?.cancel()
    serverRequest = nil
    chat = nil
    rendered = nil
  }

  func show(_ chat: Chat, in workspace: Workspace, width: CGFloat) -> CGFloat {
    let changed = self.chat?.id != chat.id
    if changed {
      close()
      self.chat = chat
      self.workspace = workspace
      schedules = []
      usage = nil
      load = nil
      scheduleError = nil
      taskFolder = nil
      servers = []
      tracked = []
      let key = workspace.terminalRepositoryPinKey(chat.id)
      pinned = workspace.tabs.terminalRepositoryPins[key] ?? []
      expandedRepositories = []
      visibleServerCount = 4
    }
    if changed || workspace.facts(for: chat.id).connected != wasConnected {
      wasConnected = workspace.facts(for: chat.id).connected
      refresh()
      observeServers(workspace, chat: chat.id)
    }
    render(workspace, chat: chat, width: width)
    return contentHeight
  }

  private func refresh() {
    guard let workspace, let chat else { return }
    request?.cancel()
    guard workspace.facts(for: chat.id).connected else { return }
    let remote = workspace.server(for: chat.id) as? RemoteServer
    let reader = workspace.server(for: chat.id) as? any TerminalDetailReader
    let git = workspace.server(for: chat.id) as? any TerminalProjectGit
    request = Task { [weak self] in
      async let usage = try? remote?.composerContextUsage(chat.id)
      async let load = try? remote?.terminalMachineLoad()
      async let folders = try? reader?.terminalTrackedFolders(project: chat.projectID)
      let folder: TerminalTaskFolder?
      if let cwd = await git?.directory(chat.id) {
        folder = try? await reader?.terminalTaskFolder(path: cwd, chat: chat.id)
      } else { folder = nil }
      let tasks: Result<[NativeSchedule], Error>
      do { tasks = .success(try await remote?.schedules().filter { $0.threadId == chat.id } ?? []) }
      catch { tasks = .failure(error) }
      let values = await (usage, load, folders)
      guard let self, !Task.isCancelled, self.chat?.id == chat.id else { return }
      switch tasks {
      case .success(let items): self.schedules = items; scheduleError = nil
      case .failure(let error): scheduleError = error.localizedDescription
      }
      self.usage = values.0
      self.load = values.1
      self.tracked = values.2?.filter { $0.state == "git" && $0.hasCommits != false } ?? []
      self.taskFolder = folder
      self.workspace?.needsLayout = true
    }
  }

  private func observeServers(_ workspace: Workspace, chat: String) {
    serverRequest?.cancel()
    serverRequest = nil
    servers = []
    guard workspace.facts(for: chat).connected, let reader = workspace.server(for: chat) as? any TerminalDetailReader else { return }
    serverRequest = Task { [weak self] in
      do {
        for try await servers in reader.terminalDiscoveredServers(chat: chat) {
          guard let self, !Task.isCancelled, self.chat?.id == chat else { return }
          self.servers = servers
          self.workspace?.needsLayout = true
        }
      } catch {
        guard !Task.isCancelled else { return }
        self?.workspace?.report(error.localizedDescription)
      }
    }
  }

  private func render(_ workspace: Workspace, chat: Chat, width: CGFloat) {
    let style = workspace.s
    let provider = workspace.facts(for: chat.id).providers.first { $0.instanceId == chat.model?.instanceId }
    let state = RenderState(project: workspace.shell.projects.first { $0.id == chat.projectID },
      sideChats: workspace.shell.chats.filter { $0.sideChatParentID == chat.id },
      limits: provider?.usageLimits, taskFolder: taskFolder, tracked: tracked, pinned: pinned,
      expandedRepositories: expandedRepositories, servers: workspace.facts(for: chat.id).connected ? servers : [],
      visibleServerCount: visibleServerCount,
      gitAvailable: workspace.facts(for: chat.id).connected && workspace.server(for: chat.id) is any TerminalProjectGit,
      canOperate: workspace.allowsWorkspaceOperation("orchestration:operate"),
      relatives: workspace.shell.chats.filter { $0.parentID == chat.id || $0.id == chat.parentID },
      steps: workspace.primary?.composerTaskList == nil ? workspace.workspacePlan?.planSteps ?? [] : [],
      schedules: schedules.map { "\($0.id) \($0.enabled) \($0.title)" },
      scheduleError: scheduleError, context: usage ?? workspace.primary?.contextUsage,
      load: workspace.facts(for: chat.id).connected ? load : nil, width: width,
      canvas: style.canvas, text: style.text, muted: style.muted, font: style.font(-3))
    guard state != rendered else { return }
    rendered = state
    rows.paint(style.canvas)
    var content = [NSView]()
    func label(_ text: String, heading: Bool = false) {
      content.append(style.label(text, -3, heading ? style.text : style.muted, heading ? .medium : .regular))
    }
    func action(_ title: String, symbol: String? = nil, enabled: Bool = true, _ run: @escaping () -> Void) {
      let button = style.button(title, symbol, run)
      if symbol != nil { button.imagePosition = .imageLeading }
      button.alignment = .left
      button.isEnabled = enabled
      button.setInteraction(hover: style.hover, pressed: style.pressed)
      content.append(button)
    }
    if let project = state.project, taskFolder?.projectIsWorktree != false {
      let projectRow = style.button(project.name, "arrow.triangle.branch") {}
      projectRow.imagePosition = .imageLeading
      projectRow.alignment = .left
      projectRow.toolTip = NativeStrings.text("Open Changes")
      projectRow.isEnabled = state.gitAvailable
      projectRow.setInteraction(hover: style.hover, pressed: style.pressed)
      projectRow.run = { [weak workspace] in workspace?.inspectChanges() }
      content.append(projectRow)
    }
    if let project = state.project {
      let repositories = (taskFolder?.repositories ?? []).map { (name: $0.name, path: $0.worktreePath, source: $0.repositoryPath) }
        + pinned.map { (name: $0.name, path: $0.path, source: $0.path) }
      for repo in repositories {
        let expanded = expandedRepositories.contains(repo.path)
        action(repo.name, symbol: expanded ? "chevron.down" : "chevron.right") { [weak self, weak workspace] in
          guard let self else { return }
          if !expandedRepositories.insert(repo.path).inserted { expandedRepositories.remove(repo.path) }
          workspace?.needsLayout = true
        }
        if expanded {
          let row = style.button(NativeStrings.text("Open Changes"), "arrow.triangle.branch") {}
          row.imagePosition = .imageLeading
          row.alignment = .left
          row.isEnabled = state.gitAvailable
          row.setInteraction(hover: style.hover, pressed: style.pressed)
          row.run = { [weak workspace] in workspace?.inspectChanges(repository: repo.source) }
          content.append(row)
          if pinned.contains(where: { $0.path == repo.path }) {
            action("Remove repository", symbol: "xmark") { [weak self] in
              self?.pinned.removeAll { $0.path == repo.path }
              self?.saveRepositoryPins(chat.id)
            }
          }
        }
      }
      if taskFolder != nil && repositories.isEmpty {
        label("This chat has no repository folder copies yet.")
      }
      if taskFolder != nil || !tracked.isEmpty {
        let row = style.button("Other repositories...", "plus") {}
        row.imagePosition = .imageLeading
        row.alignment = .left
        row.isEnabled = workspace.allowsWorkspaceOperation(taskFolder == nil ? "filesystem:read" : "source-control:write")
        row.setInteraction(hover: style.hover, pressed: style.pressed)
        row.run = { [weak self, weak row] in
          if let row { self?.showRepositories(project, chat: chat, anchor: row) }
        }
        content.append(row)
      }
    }
    if !state.servers.isEmpty {
      label("Servers", heading: true)
      for server in state.servers.prefix(visibleServerCount) {
        let row = style.button("localhost:\(server.port)", "globe") {}
        row.imagePosition = .imageLeading
        row.alignment = .left
        row.toolTip = server.processName
        row.isEnabled = workspace.allowsWorkspaceOperation("preview:operate")
        row.setInteraction(hover: style.hover, pressed: style.pressed)
        row.run = { [weak self] in self?.openServer(server) }
        let menu = NSMenu()
        menu.chatAction("Open in browser", enabled: row.isEnabled) { [weak self] in self?.openServer(server, external: true) }
        #if !FOX_STORE
          if let forwards = workspace.forwards(for: chat.id) {
            let forwarding = forwards.localPort(for: server.port) != nil
            menu.chatAction(forwarding ? "Stop forwarding localhost:\(server.port)"
              : "Forward localhost:\(server.port) to this computer", enabled: row.isEnabled) { [weak self] in
              if forwarding { forwards.stop(server.port) }
              else { self?.openServer(server, forwardOnly: true) }
            }
          }
        #endif
        if let pid = server.pid {
          menu.chatAction("Stop localhost:\(server.port)", enabled: workspace.allowsWorkspaceOperation("terminal:operate")) {
            [weak self, weak workspace] in
            guard let self, let reader = workspace?.server(for: chat.id) as? any TerminalDetailReader else { return }
            runAction(scope: "terminal:operate") {
              try await reader.stopTerminalServer(pid: pid, port: server.port)
            }
          }
        }
        row.menu = menu
        content.append(row)
      }
      if servers.count > visibleServerCount {
        action("Show \(servers.count - visibleServerCount) more", symbol: "chevron.down") { [weak self, weak workspace] in
          self?.visibleServerCount = self?.servers.count ?? 4
          workspace?.needsLayout = true
        }
      } else if visibleServerCount > 4 {
        action("Show fewer", symbol: "chevron.up") { [weak self, weak workspace] in
          self?.visibleServerCount = 4
          workspace?.needsLayout = true
        }
      }
    }
    if !schedules.isEmpty || scheduleError != nil {
      label("Automations", heading: true)
      if let scheduleError { label(scheduleError) }
      for schedule in schedules {
        action(schedule.title + (schedule.enabled ? "" : " · paused"),
          enabled: state.canOperate) { [weak self] in
          self?.automationMenu(schedule)
        }
      }
    }
    if !state.relatives.isEmpty {
      label("Agents in this chat", heading: true)
      for relative in state.relatives {
        action(relative.title, symbol: "bubble.left") { [weak workspace] in workspace?.open(relative.id) }
      }
    }
    if !state.sideChats.isEmpty {
      let running = state.sideChats.filter { $0.status == .working }.count
      label(running == 0 ? "Side chats" : "Side chats · \(running) running", heading: true)
      for side in state.sideChats {
        action(side.title, symbol: "bubble.left") { [weak workspace] in workspace?.open(side.id) }
      }
    }
    if !state.steps.isEmpty {
      label("Tasks", heading: true)
      for step in state.steps {
        let status = switch step.status {
        case "completed": "Completed"
        case "running", "inProgress", "in_progress": "Running"
        default: "Pending"
        }
        label("\(step.text) · \(status)")
      }
    }
    if let provider, let limits = state.limits {
      if limits.needsUsageAccess == true {
        if workspace.allowsWorkspaceOperation("providers:manage") {
          action("Limits    Set up", symbol: "chart.bar") { [weak self] in self?.showUsageAccess(provider) }
        } else { label("Limits    Unavailable") }
      } else if let unavailable = limits.unavailable {
        label("Limits    Unavailable")
        if let message = unavailable.message { label(message) }
      } else {
        for window in limits.windows where window.modelIds?.contains(chat.model?.model ?? "") != false {
          label("\(window.label)    \(Int((100 - window.usedPercent).rounded()))% left")
        }
      }
      if let external = limits.externalUsage, ["http", "https"].contains(external.url.scheme?.lowercased() ?? "") {
        action("Open usage", symbol: "arrow.up.right") { Outside.open(external.url) }
      }
    }
    if let context = state.context {
      label("Context window", heading: true)
      let used = context.usedTokens.formatted()
      label(context.maxTokens.map { "\(used) of \($0.formatted()) tokens" } ?? "\(used) tokens used")
    }
    if let load = state.load {
      label("CPU   " + (load.cpuUtilization.map { "\(Int(($0 * 100).rounded()))%" } ?? "Unavailable"))
      label("Memory   " + ByteCountFormatter.string(fromByteCount: load.availableMemoryBytes, countStyle: .memory) + " available")
      if let space = load.diskFreeBytes {
        label("Disk   " + ByteCountFormatter.string(fromByteCount: space, countStyle: .file) + " free")
      }
    }
    rows.subviews = []
    for (index, row) in content.enumerated() {
      rows.put(row, 12, CGFloat(index) * 24 + 4, width - 24, 24)
    }
    contentHeight = CGFloat(content.count) * 24 + (content.isEmpty ? 0 : 8)
    rows.frame = NSRect(x: 0, y: 0, width: width, height: contentHeight)
  }

  private func saveRepositoryPins(_ chat: String) {
    guard let workspace else { return }
    workspace.tabs.terminalRepositoryPins[workspace.terminalRepositoryPinKey(chat)] = pinned
    workspace.needsLayout = true
    workspace.changed?()
  }

  private func showRepositories(_ project: Project, chat: Chat, anchor: NSView) {
    guard let workspace else { return }
    let menu = NSMenu()
    let paths = Set((taskFolder?.repositories.map(\.repositoryPath) ?? []) + pinned.map(\.path) + [project.path])
    for folder in tracked where !paths.contains(folder.path) {
      menu.chatAction(folder.name) { [weak self, weak workspace] in
        guard let self, let workspace else { return }
        if taskFolder != nil, let reader = workspace.server(for: chat.id) as? any TerminalDetailReader {
          runAction(scope: "source-control:write") { [weak self] in
            try await reader.addTerminalWorktree(chat: chat.id, repository: folder.path)
            self?.refresh()
          }
        } else {
          pinned.append(folder)
          expandedRepositories.insert(folder.path)
          saveRepositoryPins(chat.id)
        }
      }
    }
    if menu.items.isEmpty { menu.chatAction("No other repositories", enabled: false) {} }
    workspace.showWorkspaceMenu(menu, at: anchor, trailing: false, width: 220)
  }

  private func showUsageAccess(_ provider: Provider) {
    guard let workspace, let window, window.attachedSheet == nil,
      let remote = workspace.server(for: chat?.id) as? RemoteServer else { return }
    GeneralDialog.ask(workspace.s, title: "Show agent usage?", message: "Fox reads these from each agent, system-wide.",
      symbol: "gauge.with.dots.needle.33percent", width: 460,
      buttons: [("Cancel", .cancel), ("Don’t allow", .plain), ("Allow", .plain)]) { [weak self] pressed in
      guard let self, let pressed, pressed > 0 else { return }
      runAction(scope: "providers:manage") {
        try await remote.setTerminalUsageAccess(instance: provider.instanceId, driver: provider.driver,
          allow: pressed == 2)
        workspace.setProviders(try await remote.providers(), for: self.chat?.id)
        workspace.needsLayout = true
      }
    }.present(on: window)
  }

  private func openServer(_ server: TerminalDiscoveredServer, external: Bool = false, forwardOnly: Bool = false) {
    guard let chat = chat?.id else { return }
    workspace?.openTerminalWebLink(server.url, external: external, forwardOnly: forwardOnly, port: server.port, chat: chat)
  }
}

extension Workspace {
  func openTerminalWebLink(_ url: URL, external: Bool, forwardOnly: Bool = false, port: UInt16? = nil, chat: String? = nil) {
    guard ["http", "https"].contains(url.scheme?.lowercased() ?? "") else { return }
    let target = chat ?? hereID
    let facts = facts(for: target)
    let mayPreview = facts.connected && (!live || facts.permissions.contains("preview:operate"))
    let terminalLink = port == nil
    let host = url.host?.lowercased()
    let loopback = ["localhost", "127.0.0.1", "::1", "[::1]"].contains(host)
    let canPreview: Bool
    #if FOX_STORE
      canPreview = false
    #else
      canPreview = !loopback || mayPreview && (facts.destination?.local != false || facts.workspaceCapabilities?.serverBrowser == true)
    #endif
    if terminalLink, !canPreview || external {
      openExternalChatURL(url)
      return
    }
    let prefersOutside = external || terminalLink && (p.browserLinkTarget ?? .system) == .system
    let open: @MainActor @Sendable (URL) -> Void = { [weak workspace = self] url in
      guard let workspace else { return }
      guard !forwardOnly else { return }
      #if !FOX_STORE
        if !prefersOutside, (terminalLink ? canPreview : mayPreview),
          let browser = workspace.showBrowser()
        {
          browser.address.stringValue = url.absoluteString
          browser.loadPage()
          return
        }
      #endif
      if terminalLink { workspace.openExternalChatURL(url) }
      else { Outside.open(url) }
    }
    guard loopback else {
      if !forwardOnly { open(url) }
      return
    }
    if facts.destination?.local != false && !forwardOnly { open(url); return }
    #if !FOX_STORE
      if let target, let remote = commandServer(for: target) as? RemoteServer, let forwards = forwards(for: target),
        let port = port ?? UInt16(exactly: url.port ?? (url.scheme == "https" ? 443 : 80)), port != 0
      {
        let useLocal: @MainActor @Sendable (UInt16) -> Void = { local in
          var parts = URLComponents(url: url, resolvingAgainstBaseURL: false)
          parts?.host = "127.0.0.1"
          parts?.port = Int(local)
          if let url = parts?.url { open(url) }
        }
        if let local = forwards.localPort(for: port) { useLocal(local); return }
        Task { [weak workspace = self] in
          guard let workspace else { return }
          guard (try? await remote.previewTunnelAllowed()) == true else {
            if terminalLink { workspace.openExternalChatURL(url) }
            else { workspace.report("The preview tunnel is unavailable on this computer.", in: target) }
            return
          }
          forwards.start(port, server: remote, ready: useLocal) { [weak workspace] message in
            if terminalLink { workspace?.openExternalChatURL(url) }
            else { workspace?.report(message, in: target) }
          }
        }
        return
      }
    #endif
    if terminalLink { openExternalChatURL(url) }
    else { report("This server runs on another computer.") }
  }
}

extension TerminalChatDetails {
  private func runAction(scope: String, _ run: @escaping () async throws -> Void) {
    guard !runningGit, workspace?.allowsWorkspaceOperation(scope) == true else { return }
    runningGit = true
    workspace?.report("Working…")
    Task { [weak self] in
      defer { self?.runningGit = false }
      do { try await run(); self?.workspace?.report("") }
      catch { self?.workspace?.report(error.localizedDescription) }
    }
  }

  private func automationMenu(_ schedule: NativeSchedule) {
    guard let workspace, let remote = workspace.server(for: chat?.id) as? RemoteServer,
      workspace.allowsWorkspaceOperation("orchestration:operate")
    else { return }
    let menu = NSMenu()
    menu.chatAction("Run now") { [weak self] in
      Task {
        do {
          try await remote.runSchedule(schedule.id)
          self?.refresh()
        } catch { self?.workspace?.report(error.localizedDescription) }
      }
    }
    menu.chatAction(schedule.enabled ? "Pause" : "Resume") { [weak self] in
      Task {
        do {
          try await remote.enableSchedule(schedule.id, enabled: !schedule.enabled)
          self?.refresh()
        } catch { self?.workspace?.report(error.localizedDescription) }
      }
    }
    #if !FOX_STORE
      menu.chatAction("Manage scheduled tasks") { [weak workspace] in workspace?.owner?.openSettings(.scheduling) }
    #endif
    menu.popUp(positioning: nil, at: convert(window?.mouseLocationOutsideOfEventStream ?? .zero, from: nil), in: self)
  }
}


extension Workspace {
  fileprivate func terminalRepositoryPinKey(_ chat: String) -> String {
    (serverInfo?.environmentID ?? "") + ":" + chat
  }
}
