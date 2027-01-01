import AppKit
import FoxKit
import FoxTerm

struct TerminalLaunchFailure: Codable {
  let message, directory: String
  let worktree: String?
  let model: FoxModel?
  var stopped: Bool? = nil
  var continues: Bool? = nil
  var startIn: String? = nil
  var projectRoot: String? = nil
  var worktreeFrom: String? = nil
}

extension NSMenu {
  func keepsEnabledStates() {
    autoenablesItems = false
    items.compactMap(\.submenu).forEach { $0.keepsEnabledStates() }
  }
}

/// A server that can make a separate folder copy of a project.
protocol FolderCopyHost: Sendable {
  func createWorktree(_ cwd: String, _ name: String, newRef: String?) async throws -> String
}

extension RemoteServer: FolderCopyHost {}

extension NSMenuItem {
  @MainActor private static var dragKey: UInt8 = 0
  @MainActor private static var stateKey: UInt8 = 0
  @MainActor private static var tintKey: UInt8 = 0
  @MainActor var stateTint: NSColor? {
    get { objc_getAssociatedObject(self, &Self.tintKey) as? NSColor }
    set { objc_setAssociatedObject(self, &Self.tintKey, newValue, .OBJC_ASSOCIATION_RETAIN_NONATOMIC) }
  }
  /// Quiet words at the right end of a row: a time, an age or a short name.
  @MainActor var detailWords: String? {
    get { badge?.stringValue }
    set { badge = newValue.flatMap { $0.isEmpty ? nil : NSMenuItemBadge(string: ScreenMask.plain($0)) } }
  }
  @MainActor var stateWords: String? {
    get { objc_getAssociatedObject(self, &Self.stateKey) as? String }
    set { objc_setAssociatedObject(self, &Self.stateKey, newValue, .OBJC_ASSOCIATION_COPY_NONATOMIC) }
  }
  /// What a drag of this row carries to a pane, the tab strip or another place.
  @MainActor var dragSource: DragSource? {
    get { objc_getAssociatedObject(self, &Self.dragKey) as? DragSource }
    set { objc_setAssociatedObject(self, &Self.dragKey, newValue, .OBJC_ASSOCIATION_RETAIN_NONATOMIC) }
  }
}

enum WorkspaceSplitSurface: String, CaseIterable, Codable {
  case terminal = "Terminal"
  case changes = "Changes"
  case files = "Files"
  case ready = "Ready check"
  case preview = "Preview"
  case output = "Live output"
  case plan = "Plan and tasks"
  case pullRequest = "Pull request"
  case linked = "Linked items"
  case helpers = "Subagents"
  case device = "Device"

  /// The word on the screen. The raw value stays as it is in saved layouts.
  var title: String {
    switch self {
    case .ready: "FoxDB"
    case .preview: "Browser"
    case .helpers: "Helpers"
    default: rawValue
    }
  }

  var symbol: String {
    switch self {
    case .terminal: "terminal"
    case .changes: "arrow.triangle.branch"
    case .files: "folder"
    case .ready: "checklist"
    case .preview: "globe"
    case .output: "apple.terminal"
    case .plan: "doc.text"
    case .pullRequest: "arrow.triangle.pull"
    case .linked: "link"
    case .helpers: "person.2"
    case .device: "iphone"
    }
  }
}

extension Workspace {
  var workspaceLaunchProject: Project? { workspaceLaunchProject(for: hereID) }

  private func workspaceLaunchProject(for chat: String?) -> Project? {
    let draftProject = chat.flatMap { (drafts[$0] ?? owner?.root.workspace.drafts[$0])?.newChat?.projectID }
    let project = draftProject ?? shell.chats.first { $0.id == chat }?.projectID
    let computer = ComputerID.computer(chat)
    return shell.projects.first { $0.id == project }
      ?? shell.projects.first { ComputerID.computer($0.id) == computer && !isScratch($0) }
  }

  func terminalLaunchSelection(_ agent: NativeAgent, project: Project) -> (Provider?, FoxModel?) {
    let installed = here.workspaceCapabilities?.terminalAgents.contains(agent) == true
    let candidates = here.providers.filter { provider in
      guard provider.enabled != false, provider.installed != false || installed,
        here.launchSettings?.providerInstances?[provider.instanceId]?.permits(agent, installed: provider.installed) != false
      else { return false }
      switch agent {
      case .claude: return provider.driver == "claudeAgent" && provider.vendor == nil
      case .deepseek: return provider.driver == "acpRegistry" && provider.vendor == "dsh"
      default: return provider.driver == agent.rawValue
      }
    }
    let configured = here.launchSettings.map { $0.model(for: project) } ?? project.defaultModelSelection
    let remembered = (owner?.root.workspace ?? self).tabs.rememberedTerminalModels
    let preferences = owner?.root.workspace.p ?? p
    let projectSelection = configured.flatMap { model in
      candidates.contains { $0.instanceId == model.instanceId } ? model : nil
    }
    let selection = projectSelection ?? candidates.lazy.compactMap { remembered[$0.instanceId] }.first
    let provider = selection.flatMap { model in candidates.first { $0.instanceId == model.instanceId } }
      ?? candidates.first
    guard let provider else { return (nil, nil) }
    let catalogDefault = provider.models.first { $0.isDefault == true } ?? provider.models.first
    #if FOX_STORE
      let localDefault: String? = nil
    #else
      let localDefault = preferences.agentModels?[provider.instanceId]
    #endif
    guard let model = selection?.model ?? localDefault ?? catalogDefault?.slug else { return (provider, nil) }
    var options = selection?.options ?? []
    #if !FOX_STORE
      if selection == nil { options = preferences.settingOptions(agent: provider.instanceId, model: model) ?? [] }
    #endif
    let descriptors = provider.models.first { $0.slug == model }?.options ?? []
    for option in descriptors where option.id != "variant" && !options.contains(where: { $0.id == option.id }) {
      if let value = option.currentValue ?? option.options?.first(where: { $0.isDefault == true }).map({ .choice($0.id) }),
        value != .choice("t3:default")
      {
        options.append(ModelSetting(option.id, value))
      }
    }
    return (provider, FoxModel(instanceId: provider.instanceId, model: model, options: options.isEmpty ? nil : options))
  }

  func rememberTerminalLaunchModel(_ value: FoxModel) {
    let root = owner?.root.workspace ?? self
    root.tabs.rememberedTerminalModels[value.instanceId] = value
    root.changed?()
  }

  func workspaceLaunchMenu() -> NSMenu {
    let menu = NSMenu()
    menu.appearance = appearance
    let project = workspaceLaunchProject
    let canLaunch = project != nil && allowsWorkspaceOperation("terminal:operate")
    var choices: [(key: String, title: String, agent: NativeAgent?, model: FoxModel?, image: NSImage?)] = [
      ("chat", "Chat", nil, nil, nil)
    ]
    var signIns: [(title: String, image: NSImage?, works: Bool, way: String?)] = []
    if canLaunch {
      choices.append(("terminal", "Terminal", nil, nil, nil))
      let nativeAgents = here.workspaceCapabilities?.terminalAgents ?? []
      for agent in NativeAgent.allCases {
        guard let project else { continue }
        let (provider, selection) = terminalLaunchSelection(agent, project: project)
        let title = provider?.title ?? (agent == .deepseek ? "DeepSeek" : agent.rawValue.capitalized)
        let image = ProviderLogo.image(provider?.driver ?? agent.rawValue, name: title, ink: s.text, dark: s.dark)
        if provider?.auth?.status == "unauthenticated" {
          signIns.append((title, image, canSignIn(provider?.instanceId ?? agent.rawValue, for: project.id),
            setupWay(for: project.id, else: AgentSignInWindow.way)))
          continue
        }
        // An agent whose models are not known yet, or could not be read, still opens with its own default.
        guard selection != nil || nativeAgents.contains(agent) || provider?.installed == true else { continue }
        if agent == .deepseek, here.workspaceCapabilities?.hasAgentInventory == true,
          !nativeAgents.contains(agent) { continue }
        choices.append((agent.rawValue, title, agent, selection, image))
      }
    }
    if let previous = choices.firstIndex(where: { $0.key == tabs.lastLaunch }) {
      choices.insert(choices.remove(at: previous), at: 0)
    }
    let worktreeMenu = NSMenu()
    worktreeMenu.appearance = appearance
    let branch = project.flatMap { launchBranches[$0.id] }
    for choice in choices {
      let launch = { [weak self] in
        guard let self else { return }
        if choice.key == "chat" {
          tabs.lastLaunch = choice.key
          newChat(project?.id)
        } else if let project {
          launchWorkspaceTerminal(project, kind: choice.key, agent: choice.agent, model: choice.model)
        }
      }
      menu.chatAction(choice.title, run: launch)
      menu.items.last?.image = choice.image
      menu.items.last?.dragSource = DragSource(title: choice.title,
        symbol: choice.key == "chat" ? "square.and.pencil" : "terminal") { [weak self] in
        let before = self?.tabs.active
        launch()
        return self?.tabs.active == before && choice.key != "chat" ? nil : self?.tabs.active
      }
      if choice.key != "chat", let project, hereServer is RemoteServer,
        allowsWorkspaceOperation("source-control:write")
      {
        worktreeMenu.chatAction(choice.title) { [weak self] in
          guard let self, let branch = launchBranches[project.id] else { return }
          launchWorkspaceTerminal(project, kind: choice.key, agent: choice.agent,
            model: choice.model, worktreeFrom: branch)
        }
        worktreeMenu.items.last?.image = choice.image
      }
    }
    if canLaunch, here.workspaceCapabilities?.hasAgentInventory == true,
      here.workspaceCapabilities?.terminalAgents.contains(.deepseek) == false, let project
    {
      let configured = here.providers.first { ["dsh", "deepseek"].contains($0.vendor ?? "") && $0.acceptsMessages }
      let installAvailable = here.workspaceCapabilities?.dshInstalled == true
        && allowsWorkspaceOperation("providers:manage") && allowsWorkspaceOperation("settings:write")
      if configured != nil || installAvailable {
        menu.chatAction("DeepSeek") { [weak self] in self?.openDeepSeekChat(project, provider: configured) }
        menu.items.last?.image = ProviderLogo.image(configured?.driver ?? "deepseek",
          name: "DeepSeek", ink: s.text, dark: s.dark)
      }
    }
    for signIn in signIns {
      menu.chatAction(signIn.title, enabled: signIn.works) { [weak self] in self?.owner?.root.showAgentOnboarding() }
      menu.items.last?.image = signIn.image
      menu.items.last?.badge = NSMenuItemBadge(string: NativeStrings.text(signIn.works ? "Sign in" : "Signed out"))
      if !signIn.works { menu.items.last?.toolTip = signIn.way }
    }
    if !worktreeMenu.items.isEmpty {
      let item = NSMenuItem(title: "New folder copy", action: nil, keyEquivalent: "")
      item.submenu = worktreeMenu
      item.isEnabled = branch != nil
      menu.addItem(item)
    }
    return menu
  }

  func showWorkspaceLaunchMenu() {
    showLaunching({ $0.workspaceLaunchMenu() }) { menu in
      self.showWorkspaceMenu(menu, at: self.newTab.isHidden ? self.compactTabs : self.newTab, trailing: false)
    }
  }

  /// Shows the menu in the event of the click. The row for a folder copy wakes up when the branch is known.
  func showLaunching(_ build: @escaping (Workspace) -> NSMenu, _ show: (NSMenu) -> Void) {
    show(build(self))
    workspaceMenu?.refill = { [weak self] in self.map(build) }
    let project = workspaceLaunchProject?.id
    withWorkspaceProjectRef { [weak self] in
      guard let self, project != nil else { return }
      refillLaunchMenu()
    }
  }

  private func openDeepSeekChat(_ project: Project, provider: Provider?) {
    func open(_ selection: FoxModel) {
      newChat(project.id)
      focused?.draft.selection = selection
      focused?.configureModels(here.providers, selection)
    }
    if let provider, let model = provider.models.first {
      open(FoxModel(instanceId: provider.instanceId, model: model.slug))
    } else if let remote = hereServer as? RemoteServer, allowsWorkspaceOperation("providers:manage"),
      allowsWorkspaceOperation("settings:write")
    {
      Task {
        do {
          let instance = try await remote.addInstalledDeepSeek()
          setProviders(try await remote.refreshWorkspaceProvider(instance, cwd: project.path), for: project.id)
          let model = here.providers.first { $0.instanceId == instance }?.models.first?.slug ?? "default"
          open(FoxModel(instanceId: instance, model: model))
        } catch { report(error.localizedDescription) }
      }
    }
  }

  func withWorkspaceProjectRef(_ done: @escaping () -> Void) {
    guard let project = workspaceLaunchProject, let remote = commandServer(for: project.id) as? RemoteServer,
      allowsWorkspaceOperation("source-control:write", for: project.id)
    else { done(); return }
    Task { [weak self] in
      let ref = try? await remote.checkout(project.path).refName
      guard let self, workspaceLaunchProject?.id == project.id else { return }
      launchBranches[project.id] = ref
      done()
    }
  }

  @discardableResult
  func launchWorkspaceTerminal(_ project: Project, kind: String, agent: NativeAgent?,
    model: FoxModel?, worktreeFrom: String? = nil
  ) -> Task<Void, Never>? {
    guard allowsWorkspaceOperation("terminal:operate", for: project.id),
      let server = commandServer(for: project.id) else { return nil }
    let id = ComputerID.join(ComputerID.computer(project.id), UUID().uuidString.lowercased())
    let ref = agent.map { TerminalRef(chatID: id, agent: $0) }
      ?? TerminalRef(chatID: id, terminalID: "term-1")
    let pane = Pane.terminal(id, ref.terminalID)
    let draft = Draft(p)
    draft.newChat = NewChatChoices(projectID: project.id, permission: newChatPermission(project),
      branch: nil, worktree: worktreeFrom != nil, worktreePath: nil)
    draft.selection = model
    drafts[id] = draft
    owner?.root.workspace.drafts[id] = draft
    openingTerminals.insert(ref)
    tabs.lastLaunch = kind
    tabs.insert(.pane(pane))
    zoomed = nil
    displayTab()
    focus(pane)
    let remote = server as? any FolderCopyHost
    return Task {
      var worktree: String?
      var failure: TerminalLaunchFailure?
      do {
        if let source = worktreeFrom, let remote {
          worktree = try await makeWorktree(for: draft, id: id, project: project.path, from: source, on: remote)
        }
        try await server.send(.openTerminal(ref, cwd: worktree ?? project.path,
          size: .init(cols: 90, rows: 28), model: model, worktree: worktree, projectRoot: project.path))
      } catch {
        failure = .init(message: error.localizedDescription, directory: worktree ?? project.path,
          worktree: worktree, model: model, projectRoot: project.path,
          worktreeFrom: worktree == nil ? worktreeFrom : nil)
      }
      finishOpening(ref, pane, failure: failure, using: server)
    }
  }

  private func makeWorktree(for draft: Draft?, id: String, project: String, from source: String,
    on remote: any FolderCopyHost
  ) async throws -> String {
    let name = "terminal/\(ComputerID.local(id))"
    let path = try await remote.createWorktree(project, source, newRef: name)
    draft?.newChat?.branch = name
    draft?.newChat?.worktree = true
    draft?.newChat?.worktreePath = path
    return path
  }

  /// The pane was there from the first moment. It gets its terminal, or the reason why there is none.
  func finishOpening(_ ref: TerminalRef, _ pane: Pane, failure: TerminalLaunchFailure?, using server: any FoxServer) {
    openingTerminals.remove(ref)
    let holders = [self] + (owner.map { [$0.root.workspace] + $0.root.children.map(\.workspace) } ?? [])
    guard let holder = holders.first(where: { $0.tabs.presentedTerminal(pane) }) else {
      if failure == nil { Task { try? await server.send(.closeTerminal(ref)) } }
      return
    }
    holder.openingTerminals.remove(ref)
    holder.tabs.terminalLaunchFailures[pane] = failure
    holder.discardTerminalView(pane)
    holder.displayTab()
    holder.changed?()
  }

  /// The server forgot this shell. A new one starts in the pane, below the saved text.
  func reopenLostShell(_ pane: Pane) -> Bool {
    guard let ref = pane.terminalRef, ref.agent == nil, allowsWorkspaceOperation("terminal:operate", for: ref.chatID),
      let server = commandServer(for: ref.chatID), tabs.containing(pane) != nil
    else { return false }
    let project = (drafts[ref.chatID] ?? owner?.root.workspace.drafts[ref.chatID])?.newChat?.projectID
      ?? shell.chats.first { $0.id == ref.chatID }?.projectID
    guard reopenedShells.insert(ref).inserted, let folder = shell.projects.first(where: { $0.id == project }) else {
      offerTerminalRecovery(pane, message: FoxClientError.rejected("Terminal startup").localizedDescription)
      return tabs.terminalLaunchFailures[pane] != nil
    }
    openingTerminals.insert(ref)
    discardTerminalView(pane)
    displayTab()
    Task { await openMounted(ref, chat: ref.chatID, folder: folder, using: server) }
    return true
  }

  func offerTerminalRecovery(_ pane: Pane, message: String) {
    guard here.connected, let ref = pane.terminalRef,
      let tab = tabs.containing(pane), tabs.terminalLaunchFailures[pane] == nil
    else { return }
    let draft = drafts[ref.chatID] ?? owner?.root.workspace.drafts[ref.chatID]
    let checkout = draft?.newChat
    let info = terminals.first { $0.ref == ref }
    guard let directory = info?.cwd ?? checkout?.worktreePath ?? shell.projects.first(where: {
        $0.id == (checkout?.projectID ?? shell.chats.first { $0.id == ref.chatID }?.projectID)
      })?.path
    else { return }
    tabs.terminalLaunchFailures[pane] = .init(message: message, directory: directory,
      worktree: info?.worktreePath ?? checkout?.worktreePath, model: draft?.selection, stopped: ref.agent != nil,
      continues: ref.agent != nil && info?.conversationContinues == true)
    panes.removeValue(forKey: pane)?.removeFromSuperview()
    parked[pane] = nil
    if tabs.active == tab {
      displayTab()
      if selected == pane { focus(pane) }
    } else {
      rebuildStrip()
      changed?()
    }
  }

  @discardableResult
  func retryTerminalLaunch(_ pane: Pane) -> Task<Void, Never>? {
    guard let failure = tabs.terminalLaunchFailures[pane], let ref = pane.terminalRef,
      allowsWorkspaceOperation("terminal:operate", for: ref.chatID),
      let server = commandServer(for: ref.chatID), let tab = tabs.active
    else { return nil }
    return Task {
      do {
        var worktree = failure.worktree
        if worktree == nil, let source = failure.worktreeFrom, let remote = server as? any FolderCopyHost {
          worktree = try await makeWorktree(for: drafts[ref.chatID], id: ref.chatID, project: failure.directory,
            from: source, on: remote)
          tabs.terminalLaunchFailures[pane] = .init(message: failure.message, directory: worktree ?? failure.directory,
            worktree: worktree, model: failure.model, startIn: failure.startIn, projectRoot: failure.projectRoot)
        }
        try await server.send(.openTerminal(ref, cwd: worktree ?? failure.directory, size: .init(cols: 90, rows: 28),
          model: failure.model, worktree: worktree, startIn: failure.startIn, retry: true,
          projectRoot: failure.projectRoot ?? terminalProjectRoot(ref.chatID)))
        tabs.terminalLaunchFailures[pane] = nil
        panes.removeValue(forKey: pane)?.removeFromSuperview()
        parked[pane] = nil
        guard tabs.active == tab else { changed?(); return }
        displayTab()
        focus(pane)
      } catch { report(error.localizedDescription) }
    }
  }

  func openFailedTerminalAsChat(_ pane: Pane) {
    guard let ref = pane.terminalRef, let tab = tabs.active, let layout = tabs.layout,
      tabs.terminalLaunchFailures[pane] != nil
    else { return }
    let chat = Pane.chat(ref.chatID)
    guard tabs.containing(chat) == nil else { open(ref.chatID); return }
    tabs.terminalLaunchFailures[pane] = nil
    tabs.replace(tab, with: layout.replacing(pane, with: .pane(chat)))
    tabs.remember(chat, in: tab)
    displayTab()
    focus(chat)
  }

  @discardableResult
  func splitWorkspaceTerminal(source: Pane? = nil, split: Bool = true, down: Bool? = nil) -> Task<Void, Never>? {
    let empty = emptyStandaloneTerminal
    let selectedChat = selected?.chatID ?? contextChat?.id ?? primary?.id
    let target = empty == nil ? (source ?? selected.flatMap { $0.terminalRef == nil ? nil : $0 }
      ?? leaves.first { $0.terminalRef?.chatID == selectedChat && $0.terminalRef != nil }) : nil
    guard let chat = target?.chatID ?? empty?.chatID ?? selectedChat,
      allowsWorkspaceOperation("terminal:operate", for: chat), let server = commandServer(for: chat),
      let tab = tabs.active, let current = tabs.layout, !openingTerminals.contains(where: { $0.chatID == chat }),
      let anchor = target ?? empty ?? current.leaves.first(where: { $0 == .chat(chat) })
    else { return nil }
    let group = target.flatMap { current.terminalGroup(containing: $0) }
    if target != nil && group == nil { return nil }
    let draft = drafts[chat]?.newChat ?? owner?.root.workspace.drafts[chat]?.newChat
    let terminal = target?.terminalRef?.terminalID
    let sourceInfo = terminals.first { $0.ref == target?.terminalRef }
    let knownWorktree = sourceInfo?.worktreePath ?? draft?.worktreePath
    let emptyDirectory = tabs.emptyTerminalDirectories[tab]
    let projectPath = terminalProjectRoot(chat) ?? workspaceLaunchProject(for: chat)?.path
    let grid = (panes[anchor]?.content as? TerminalView)?.terminalSize
    let stack = down ?? (primary != nil && (grid?.cols ?? 160) < 160 && (grid?.rows ?? 0) >= 12)
    let ref = nextShell(in: chat)
    let pane = Pane.terminal(chat, ref.terminalID)
    openingTerminals.insert(ref)
    let updated: Layout
    if let group {
      if split && group.leaves.count < Layout.limit {
        updated = current.replacingGroup(group, with: group.adding(pane, beside: anchor, down: stack))
          .balanced(around: pane, down: stack, keeping: tabs.placedDividers)
      } else {
        tabs.inactiveTerminalGroups.append(group)
        updated = current.replacingGroup(group, with: .pane(pane))
      }
    } else if empty != nil {
      tabs.emptyTerminalDocks.remove(tab)
      tabs.emptyTerminalDirectories[tab] = nil
      updated = .pane(pane)
    } else {
      let below = down ?? hasColumns
      let width = panes[anchor]?.bounds.width ?? canvas.bounds.width
      let dockWidth = tabs.dockWidths[WorkspaceSplitSurface.terminal.rawValue] ?? 480
      let divider = UUID()
      updated = current.replacing(anchor, with: .split(divider, below,
        below ? 0.6 : max(0.4, 1 - dockWidth / max(1, width)), .pane(anchor), .pane(pane)))
    }
    tabs.replace(tab, with: updated)
    tabs.remember(pane, in: tab)
    displayTab()
    focus(pane)
    return Task {
      let remoteWorktree = await (server as? RemoteServer)?.threadWorktree(chat)
      let worktree = knownWorktree ?? remoteWorktree
      let directory: String?
      if let known = sourceInfo?.cwd ?? worktree ?? emptyDirectory { directory = known }
      else if draft != nil { directory = projectPath }
      else if let remote = server as? RemoteServer { directory = await remote.loadedDirectory(chat) ?? projectPath }
      else { directory = projectPath }
      var failure: TerminalLaunchFailure?
      do {
        guard let directory else {
          throw FoxClientError.rejected("Folder unavailable.")
        }
        try await server.send(.openTerminal(ref, cwd: directory, size: .init(cols: 90, rows: 28),
          worktree: worktree, startIn: terminal, projectRoot: projectPath))
      } catch {
        failure = .init(message: error.localizedDescription, directory: directory ?? projectPath ?? "",
          worktree: worktree, model: nil, startIn: terminal, projectRoot: projectPath)
      }
      openingTerminals.remove(ref)
      guard tabs.presentedTerminal(pane) else {
        if failure == nil { Task { try? await server.send(.closeTerminal(ref)) } }
        return
      }
      tabs.terminalLaunchFailures[pane] = failure
      discardTerminalView(pane)
      displayTab()
    }
  }

  private func terminalProjectRoot(_ chat: String) -> String? {
    let draft = drafts[chat]?.newChat ?? owner?.root.workspace.drafts[chat]?.newChat
    let project = draft?.projectID ?? shell.chats.first { $0.id == chat }?.projectID
    return shell.projects.first { $0.id == project }?.path
  }

  func nextShell(in chat: String) -> TerminalRef {
    let ids = Array(openingTerminals) + terminals.map(\.ref)
      + tabs.layouts.values.flatMap(\.leaves).compactMap(\.terminalRef)
      + tabs.inactiveTerminalGroups.flatMap(\.leaves).compactMap(\.terminalRef)
      + tabs.hiddenTerminalLayouts.values.flatMap(\.leaves).compactMap(\.terminalRef)
    let numbers = Set(ids.filter { $0.chatID == chat }.compactMap(\.shellNumber))
    let next = (1...(numbers.count + 1)).first { !numbers.contains($0) } ?? 1
    // A suffix prevents reusing a PTY whose open or close has not reached the session feed.
    return TerminalRef(chatID: chat, terminalID: "term-\(next)-\(UUID().uuidString.lowercased())")
  }

  var workspaceCommandOutput: ChatMessage? {
    (focused ?? primary)?.transcript.items.last { $0.isCommand == true }
  }

  var workspacePlan: ChatMessage? {
    guard let chat = focused ?? primary else { return nil }
    let item = chat.transcript.items.last { $0.proposedPlan == true || $0.planSteps != nil }
    if let plan = chat.composerPlan, plan.createdAt >= (item?.createdAt ?? .distantPast) { return plan }
    return item
  }

  var workspaceSplitSurfaces: [WorkspaceSplitSurface] { splitSurfaces() }

  func splitSurfaces(offered: Bool = false) -> [WorkspaceSplitSurface] {
    let here = here
    let reachable = here.connected || offered
    let capabilities = offered && !here.connected ? here.offeredCapabilities : here.workspaceCapabilities
    func allows(_ scope: String) -> Bool {
      offered ? offersWorkspaceOperation(scope) : allowsWorkspaceOperation(scope)
    }
    guard tabs.active != nil else { return [] }
    let standalone = leaves.first?.terminalRef != nil
    let canRead = contextChat != nil && allows("filesystem:read")
    return WorkspaceSplitSurface.allCases.filter { surface in
      if surface == .device {
        return deviceChat.flatMap { deviceCatalog(for: $0)?.state } != nil
      }
      if isWorkspaceSplitOpen(surface) { return surface != .terminal || !standalone }
      switch surface {
      case .terminal:
        return !standalone && (primary != nil || contextChat != nil) && allows("terminal:operate")
      case .changes, .ready: return canRead && server is any ProjectReader
      case .files: return canRead && server is any ProjectFilesReader
      case .preview:
        return selected != nil && allows("preview:operate")
          && (here.destination?.local != false || capabilities?.serverBrowser == true)
      case .output:
        return reachable && workspaceCommandOutput != nil
          && (capabilities?.commandOutputStreaming == true || !live)
      case .plan: return reachable && workspacePlan != nil
      case .pullRequest: return reachable && savedContextChat.flatMap(mainPullRequest) != nil
      case .linked: return reachable && savedContextChat != nil
      case .helpers: return reachable && savedContextChat.map { id in shell.chats.contains { $0.parentID == id } } == true
      case .device: return false
      }
    }
  }

  private var savedContextChat: String? {
    guard !standaloneTerminal, let id = contextChat?.id, shell.chats.contains(where: { $0.id == id }) else { return nil }
    return id
  }
  private var standaloneTerminal: Bool { leaves.first?.terminalRef != nil }

  /// What a saved chat can open later, with the reason why not now.
  private var waitingSplitRows: [(title: String, symbol: String, reason: String)] {
    guard let chat = savedContextChat else { return [] }
    let offered = workspaceSplitSurfaces
    return [(WorkspaceSplitSurface.pullRequest, "No pull request is linked to this chat."), (.helpers, "No helpers yet")]
      .filter { !offered.contains($0.0) && here.connected }
      .map { ($0.0.title, $0.0.symbol, NativeStrings.text($0.1)) }
      + (sideChatRefusal(chat).map { [("Side chat", "bubble.left.and.bubble.right", $0)] } ?? [])
  }

  var workspaceQuickActions: [WorkspaceSplitSurface] { quickActions() }

  func quickActions(offered: Bool = false) -> [WorkspaceSplitSurface] {
    let available = splitSurfaces(offered: offered)
    let hasPlan = available.contains(.plan) && workspacePlan != nil
    let browser = tabs.active.flatMap { browserPreviews[$0] } ?? leaves.first(where: \.isBrowser)
    let host = browser.flatMap { panes[$0] ?? parked[$0] }
    let hasPreview = available.contains(.preview) && (host?.content as? Browser)?.page?.url != nil
    let pinned = tabs.pinnedWorkspaceSurface
    let agentTab = tabs.active.flatMap(tabSubject)?.terminalRef?.agent != nil
    var actions = [WorkspaceSplitSurface]()
    if let pinned, !agentTab, available.contains(pinned),
      !(pinned == .changes && ((chromeChangesCount ?? 0) > 0 || isWorkspaceSplitOpen(.changes))),
      !(pinned == .plan && hasPlan)
    {
      actions.append(pinned)
    }
    if hasPreview && pinned != .preview { actions.append(.preview) }
    if hasPlan { actions.append(.plan) }
    return actions
  }

  var workspaceBesideSurface: Pane? {
    leaves.first { $0.dockSurface != nil || $0.isBrowser }
  }

  func canPresentWorkspaceSurface(_ surface: WorkspaceSplitSurface) -> Bool {
    isWorkspaceSplitOpen(surface) || leaves.count < Layout.limit
      || (surface != .terminal && workspaceBesideSurface != nil)
  }

  func workspaceSplitMenu() -> NSMenu {
    let menu = NSMenu()
    menu.appearance = appearance
    let tab = tabs.active, anchor = selected
    for surface in workspaceSplitSurfaces {
      menu.chatAction(surface.title, enabled: canPresentWorkspaceSurface(surface)) { [weak self] in
        guard let self, returnToSplitTarget(tab, anchor: anchor) else { return }
        toggleWorkspaceSplit(surface)
      }
      let item = menu.items.last
      item?.state = isWorkspaceSplitOpen(surface) ? .on : .off
      item?.image = NSImage(systemSymbolName: surface.symbol, accessibilityDescription: nil)?
        .withSymbolConfiguration(.init(pointSize: 14, weight: .regular))
    }
    if let source = savedContextChat, sideChatRefusal(source) == nil {
      menu.chatAction("Side chat", enabled: leaves.count < Layout.limit) { [weak self] in
        guard let self, returnToSplitTarget(tab, anchor: anchor) else { return }
        startSideChat(from: source)
      }
      menu.items.last?.image = NSImage(systemSymbolName: "bubble.left.and.bubble.right", accessibilityDescription: nil)?
        .withSymbolConfiguration(.init(pointSize: 14, weight: .regular))
    }
    for side in savedContextChat.map(closedSideChats) ?? [] {
      menu.chatAction(ScreenMask.plain(side.title), enabled: leaves.count < Layout.limit) { [weak self] in
        guard let self, let source = side.sideChatParentID, returnToSplitTarget(tab, anchor: .chat(source)) else { return }
        showPanel(.chat(side.id), beside: .chat(source))
      }
      menu.items.last?.detailWords = NativeStrings.menuAge(side.updatedAt)
      menu.items.last?.image = NSImage(systemSymbolName: "arrow.turn.down.right", accessibilityDescription: nil)?
        .withSymbolConfiguration(.init(pointSize: 14, weight: .regular))
    }
    for row in waitingSplitRows {
      menu.chatAction(row.title, enabled: false) {}
      menu.items.last?.toolTip = row.reason
      menu.items.last?.image = NSImage(systemSymbolName: row.symbol, accessibilityDescription: nil)?
        .withSymbolConfiguration(.init(pointSize: 14, weight: .regular))
    }
    if case .terminal = leaves.first, allowsWorkspaceOperation("terminal:operate") {
      if !menu.items.isEmpty { menu.addItem(.separator()) }
      menu.chatAction("Split Terminal") { [weak self] in
        self?.splitWorkspaceTerminal()
      }
      menu.chatAction("New Terminal") { [weak self] in
        self?.splitWorkspaceTerminal(split: false)
      }
    }
    if effectiveZoom != nil {
      menu.chatAction("Restore panel size") { [weak self] in self?.toggleZoom(self?.selected) }
    }
    return menu
  }

  func paneSelectionMenu() -> NSMenu {
    let menu = NSMenu()
    let states = leaves.filter { panes[$0]?.isHidden == true }.map { (pane: $0, state: attention(for: $0)) }
    for (pane, state) in states.filter({ $0.state == .needsYou }) + states.filter({ $0.state != .needsYou }) {
      menu.chatAction(paneTitle(pane)) { [weak self] in self?.focus(pane) }
      menu.items.last?.mark(state, or: pane.symbol, s)
    }
    return menu
  }

  func showPaneSelection() {
    showWorkspaceMenu(paneSelectionMenu(), at: switchPane, trailing: true, width: 190)
  }

  func showWorkspaceSplitMenu() {
    showWorkspaceMenu(workspaceSplitMenu(), at: split, trailing: true)
  }

  func showWorkspaceMenu(_ menu: NSMenu, at anchor: NSView, trailing: Bool, width: CGFloat = 164,
    offset: NSPoint = .zero, pointer: NSPoint? = nil
  ) {
    guard !menu.items.isEmpty else { return }
    workspaceMenu?.dismiss()
    guard menu.items.contains(where: { $0.representedObject is WorkspaceMenuRowActions || $0.dragSource != nil }) else {
      menu.keepsEnabledStates()
      menu.appearance = appearance
      shownMenu = menu
      let point = pointer.map { convert($0, from: nil) } ?? Overlay.menuPoint(menu, under: anchor, trailing: trailing, in: self)
      if window?.isVisible == true { menu.popUp(positioning: nil, at: point, in: self) }
      return
    }
    let width = max(width, WorkspaceMenuView.fittingWidth(menu, s))
    let menuView = WorkspaceMenuView(menu, workspace: self, width: width,
      reopen: { [weak self, weak anchor] in
        guard let self, let anchor else { return }
        showWorkspaceMenu(menu, at: anchor, trailing: trailing, width: width, offset: offset, pointer: pointer)
      })
    let target = anchor.convert(anchor.bounds, to: self)
    let location = pointer.map { convert($0, from: nil) }
    let x = location?.x ?? (trailing ? target.maxX - width : target.minX) + offset.x
    let y = min(location?.y ?? target.maxY + 2 + offset.y, bounds.maxY - menuView.frame.height - 4)
    put(menuView, min(bounds.maxX - width - 4, max(4, x)), max(4, y), width, menuView.frame.height)
    workspaceMenu = menuView
    Motion.pop(menuView)
    window?.makeFirstResponder(menuView)
  }

  /// A tab with columns has no room for one more, so a terminal goes below.
  var hasColumns: Bool {
    let room = CGRect(x: 0, y: 0, width: 1000, height: 1000)
    return leaves.contains { (tabs.layout?.frame(of: $0, in: room)?.width ?? room.width) < room.width }
  }

  private func returnToSplitTarget(_ tab: String?, anchor: Pane?) -> Bool {
    guard let tab, let layout = tabs.layouts[tab], anchor.map(layout.leaves.contains) != false else { return false }
    if tabs.active != tab { selectTab(tab) }
    if let anchor, selected != anchor { focus(anchor) }
    return true
  }

  private func openWorkspaceSplitPane(_ surface: WorkspaceSplitSurface) -> Pane? {
    switch surface {
    case .terminal:
      guard tabs.active.map({ !tabs.hiddenStandaloneTerminals.contains($0) }) == true else { return nil }
      return leaves.first { $0.terminalRef != nil }
    case .preview: return leaves.first(where: \.isBrowser)
    default:
      guard let id = contextChat?.id ?? draftWithProject?.id else { return nil }
      return leaves.first { $0 == .dock(surface, id) }
    }
  }

  func isWorkspaceSplitOpen(_ surface: WorkspaceSplitSurface) -> Bool { openWorkspaceSplitPane(surface) != nil }

  func toggleWorkspaceSplit(_ surface: WorkspaceSplitSurface) {
    motion.begin()
    defer { motion.end() }
    if surface == .terminal, let id = tabs.active,
      !leaves.isEmpty, leaves.allSatisfy({ $0.terminalRef != nil })
    {
      if !tabs.hiddenStandaloneTerminals.insert(id).inserted { tabs.hiddenStandaloneTerminals.remove(id) }
      needsLayout = true
      layoutSubtreeIfNeeded()
      if tabs.hiddenStandaloneTerminals.contains(id) { window?.makeFirstResponder(revealTerminal) }
      else { focus(selected) }
      changed?()
      return
    }
    if let open = openWorkspaceSplitPane(surface) {
      switch surface {
      case .terminal:
        guard let id = tabs.active, let layout = tabs.layout else { return }
        let terminals = layout.leaves.filter { if case .terminal = $0 { true } else { false } }
        if let remaining = terminals.reduce(Optional(layout), { tree, pane in tree?.removing(pane) }) {
          tabs.hiddenTerminalLayouts[id] = layout
          tabs.hiddenTerminalFocus[id] = selected
          arrangePanes(remaining)
        }
      case .preview, .device: closePane(open)
      default: (panes[open]?.content as? Inspector)?.dismiss()
      }
      return
    }
    guard workspaceSplitSurfaces.contains(surface), canPresentWorkspaceSurface(surface) else { return }
    switch surface {
    case .terminal:
      if let id = tabs.active, let saved = tabs.hiddenTerminalLayouts.removeValue(forKey: id),
        var remaining = tabs.layout
      {
        let restoredFocus = tabs.hiddenTerminalFocus.removeValue(forKey: id)
        let shells = saved.leaves.filter { if case .terminal = $0 { true } else { false } }
        let original = saved.leaves.filter { !shells.contains($0) }
        if original == remaining.leaves, shells.allSatisfy({ tabs.containing($0) == nil }) {
          arrangePanes(saved)
        } else if let target = selected {
          for shell in shells where tabs.containing(shell) == nil {
            remaining = remaining.adding(shell, beside: target, down: hasColumns)
          }
          arrangePanes(remaining)
        }
        if let restoredFocus, leaves.contains(restoredFocus) { focus(restoredFocus) }
      } else if let chat = contextChat, let pane = drawerPanes[chat.id] {
        showPanel(pane, down: hasColumns)
      } else {
        splitWorkspaceTerminal(split: false)
      }
    default: openWorkspaceSurface(surface)
    }
  }

  /// The panes for the search panel. One that is open gets the keys.
  func paneCommands(_ group: String) -> [Command] {
    let offered = workspaceSplitSurfaces
    let tab = tabs.active, anchor = selected
    let ofDraft = draftSurfaces.filter { !offered.contains($0) }
    return (offered + ofDraft).filter(canPresentWorkspaceSurface).map { surface in
      Command(group, surface.title, icon: surface.symbol, searchTerms: "open show pane panel split beside"
        + (surface == .ready ? " fox ready check callers tests code graph memory decisions index map" : surface == .helpers ? " subagents workers agents group" : surface == .linked || surface == .pullRequest ? " pr issue github link" : "")) { [weak self] in
        guard let self, returnToSplitTarget(tab, anchor: anchor) else { return }
        if let open = openWorkspaceSplitPane(surface) { focus(open) }
        else if ofDraft.contains(surface) { openWorkspaceSurface(surface) }
        else { toggleWorkspaceSplit(surface) }
      }
    }
  }

  private var draftSurfaces: [WorkspaceSplitSurface] {
    guard tabs.active != nil, draftWithProject != nil, allowsWorkspaceOperation("filesystem:read"),
      hereServer is any ProjectReader else { return [] }
    return hereServer is any ProjectFilesReader ? [.changes, .files, .ready] : [.changes, .ready]
  }

  func openWorkspaceSurface(_ surface: WorkspaceSplitSurface) {
    switch surface {
    case .changes: inspectChanges()
    case .files: inspectFiles()
    case .ready: inspectDatabase()
    case .preview: showBrowser()
    case .device: showDevicePanel()
    case .terminal: break
    case .output, .plan: inspectWorkspaceItem(surface)
    case .pullRequest: showPullRequest()
    case .linked: showLinkedItems()
    case .helpers: if let chat = restoringInspector?.chatID ?? contextChat?.id { showSubagents(of: chat) }
    }
  }

  private func inspectWorkspaceItem(_ surface: WorkspaceSplitSurface) {
    let initial = surface == .output ? workspaceCommandOutput : workspacePlan
    guard let panel = inspector(surface.rawValue) else { return }
    let body = WorkspaceItemPanel(s)
    panel.workspaceBody = body
    let chat = panel.chat
    let remote = hereServer as? RemoteServer
    let server = hereServer
    if surface == .output, restoringInspector == nil, let pane = panel.dockPane, let initial {
      tabs.outputItems[pane] = initial.id
      changed?()
    }
    let itemID = panel.dockPane.flatMap { tabs.outputItems[$0] } ?? initial?.id
    func show(_ item: ChatMessage) async {
      if surface == .plan {
        body.renderPlan(item)
      } else if let remote {
        do {
          for try await frame in remote.commandOutput(thread: chat, item: item.id) {
            guard !Task.isCancelled else { return }
            body.append(frame)
          }
        } catch {
          if !Task.isCancelled { body.showStatus("Couldn’t load output: " + error.localizedDescription) }
        }
      } else if case .tool(_, let output, _) = item.detail {
        body.showStatus(output ?? (item.streaming ? "" : "No output."))
      }
    }
    panel.reloadAction = { [weak panel] in
      guard let panel else { return }
      panel.previewTask?.cancel()
      panel.previewTask = Task {
        if surface == .output, let remote, let itemID {
          do {
            for try await frame in remote.commandOutput(thread: chat, item: itemID) {
              guard !Task.isCancelled else { return }
              body.append(frame)
            }
          } catch {
            if !Task.isCancelled { body.showStatus("Couldn’t load output: " + error.localizedDescription) }
          }
          return
        }
        if let initial, surface == .output { await show(initial); return }
        if let initial { await show(initial) }
        do {
          for try await update in server.chat(chat) {
            guard !Task.isCancelled else { return }
            let items: [ChatMessage]
            switch update {
            case .snapshot(let rows): items = rows
            case .upsert(let row): items = [row]
            case .remove: continue
            }
            let item = items.last { item in
              surface == .output ? item.isCommand == true : item.proposedPlan == true || item.planSteps != nil
            }
            if let item {
              await show(item)
              if surface == .output { return }
            } else if initial == nil, case .snapshot = update { body.showStatus("Pane unavailable") }
          }
        } catch {
          if !Task.isCancelled { body.showStatus(error.localizedDescription) }
        }
      }
    }
    panel.reload()
  }

}

struct WorkspaceMenuRowActions {
  let menu: NSMenu
  let close: NSMenuItem
  let pane: Pane
  let name: String
  let rename: (String) -> Void
  var drop: ((NSPoint) -> Void)? = nil
}

final class WorkspaceMenuView: Surface {
  weak var workspace: Workspace?
  weak var dismissalTrigger: NSView?
  private weak var previousResponder: NSResponder?
  private var rows: [(item: NSMenuItem, button: ActionButton)] = []
  private var index: Int?
  private let style: Style
  private var parentMenu: (() -> Void)?
  var refill: (() -> NSMenu?)?
  private let reopen: () -> Void

  override var acceptsFirstResponder: Bool { true }

  init(_ menu: NSMenu, workspace: Workspace, width: CGFloat, reopen: @escaping () -> Void) {
    self.workspace = workspace
    style = workspace.s
    self.reopen = reopen
    previousResponder = workspace.window?.firstResponder
    super.init(frame: .zero)
    appearance = workspace.appearance
    Overlay.paint(self, style)
    layer?.zPosition = 10
    setAccessibilityRole(.menu)
    fill(menu, width)
  }

  required init?(coder: NSCoder) { fatalError() }

  /// The row under the keys stays chosen.
  func replaceRows(_ menu: NSMenu) {
    let chosen = index.map { rows[$0].item.title }
    subviews.forEach { $0.removeFromSuperview() }
    rows = []
    fill(menu, max(frame.width, Self.fittingWidth(menu, style)))
    index = chosen.flatMap { title in rows.firstIndex { $0.item.title == title && $0.item.isEnabled } }
    if let index { light(index, true) }
  }

  private func fill(_ menu: NSMenu, _ width: CGFloat) {
    var y: CGFloat = 4
    for item in menu.items {
      if item.isSeparatorItem {
        let separator = Surface()
        separator.paint(style.overlayEdge)
        put(separator, 12, y + 4, width - 24, 0.5)
        y += 9
        continue
      }
      let row = WorkspaceMenuButton()
      row.isBordered = false
      row.target = row
      row.action = #selector(ActionButton.invoke)
      row.font = style.font(-1)
      row.contentTintColor = style.text
      row.isEnabled = item.isEnabled
      let rowActions = item.representedObject as? WorkspaceMenuRowActions
      row.drop = rowActions?.drop
      row.toolTip = item.toolTip
      row.setAccessibilityHelp(item.toolTip)
      row.menu = rowActions?.menu ?? item.representedObject as? NSMenu
      row.title = ""
      row.setAccessibilityLabel([item.title, item.stateWords].compactMap { $0 }.joined(separator: ", "))
      row.setAccessibilityRole(.menuItem)
      if rowActions == nil {
        row.interaction = { [weak self, weak row] hover, _ in
          guard let self, let row, let place = rows.firstIndex(where: { $0.button === row }) else { return }
          if hover { move(to: place) } else if index == place { move(to: nil) }
        }
      } else { row.setInteraction(hover: style.overlayHover, pressed: style.pressed) }
      let activeTerminal = rowActions != nil && item.state == .on
      let label = style.label(item.title, rowActions == nil ? -1 : -3,
        rowActions == nil ? (item.isEnabled ? style.text : style.overlayMuted) : (activeTerminal ? style.text : style.overlayMuted),
        activeTerminal ? .medium : .regular)
      label.setAccessibilityElement(false)
      let leading: CGFloat = item.image == nil && rowActions == nil ? 8 : 32
      let badge = item.badge?.stringValue.map { style.label($0, -2, style.overlayMuted) }
      let badgeWidth = badge.map { ceil($0.intrinsicContentSize.width) + 4 } ?? 0
      if badge != nil { label.textColor = style.overlayMuted }
      let trailing: CGFloat = badge != nil ? badgeWidth + 12
        : rowActions == nil && (item.state == .on || item.submenu != nil) ? 30 : 8
      if let badge, let words = item.badge?.stringValue {
        badge.setAccessibilityElement(false)
        row.put(badge, width - 8 - badgeWidth - 10, 5, badgeWidth, 18)
        row.setAccessibilityLabel(item.title + ", " + words)
      }
      if let source = item.dragSource {
        row.source = { [weak self] in
          self?.dismiss()
          return source
        }
      }
      row.put(label, leading, 5, width - leading - trailing - 8, 18)
      if let image = item.image, rowActions == nil {
        let icon = NSImageView(image: image)
        icon.contentTintColor = item.stateTint ?? style.text
        icon.alphaValue = item.badge == nil ? 1 : 0.5
        row.put(icon, 8, 6, 16, 16)
      }
      if item.submenu != nil, let image = NSImage(systemSymbolName: "chevron.right", accessibilityDescription: nil) {
        let chevron = NSImageView(image: image)
        chevron.contentTintColor = style.overlayMuted
        row.put(chevron, width - 26, 6, 12, 16)
      }
      if item.state == .on {
        row.setAccessibilityValue(true)
        if rowActions == nil, let image = NSImage(systemSymbolName: "checkmark", accessibilityDescription: nil) {
          let check = NSImageView(image: image)
          check.contentTintColor = style.text
          row.put(check, width - 29, 6, 14, 16)
        }
      }
      row.run = { [weak self, weak item] in
        guard let self, let item else { return }
        perform(item)
      }
      put(row, 4, y, width - 8, 28)
      if let rowActions {
        let close = style.button("Close Terminal", "xmark") { [weak self] in self?.perform(rowActions.close) }
        close.isEnabled = rowActions.close.isEnabled
        close.menu = rowActions.menu
        row.configureTerminalRow(close: close, icon: item.image, selected: activeTerminal, style: style)
        put(close, 8, y + 3, 22, 22)
        row.rename = { [weak self] in self?.rename(rowActions.pane) }
      }
      rows.append((item, row))
      y += 28
    }
    frame.size = NSSize(width: width, height: y + 4)
  }

  static func fittingWidth(_ menu: NSMenu, _ style: Style) -> CGFloat {
    menu.items.map { item in
      guard let badge = item.badge?.stringValue else { return 0 }
      let words = [(item.title, style.font(-1)), (badge, style.font(-2))]
      return words.reduce(72) { $0 + ceil(($1.0 as NSString).size(withAttributes: [.font: $1.1]).width) }
    }.max() ?? 0
  }

  func rename(_ pane: Pane) {
    guard let entry = rows.first(where: { ($0.item.representedObject as? WorkspaceMenuRowActions)?.pane == pane }),
      let actions = entry.item.representedObject as? WorkspaceMenuRowActions,
      actions.menu.item(withTitle: "Rename")?.isEnabled == true else { return }
    let row = entry.button.frame
    let label = entry.button.subviews.compactMap { $0 as? NSTextField }.first
    let field = WorkspaceNameField(label?.stringValue ?? actions.name,
      label: "Terminal name", style: style, returnFocus: self) {
      [weak label, weak button = entry.button] value in
      actions.rename(value)
      let name = value.trimmingCharacters(in: .whitespacesAndNewlines)
      let display = name.isEmpty ? actions.pane.terminalRef?.shellNumber.map { "Terminal \($0)" } ?? "Terminal" : name
      label?.stringValue = display
      button?.setAccessibilityLabel(display)
    }
    put(field, row.minX + 28, row.minY + 3, row.width - 32, row.height - 6)
    field.begin()
  }

  func dismiss(restoreFocus: Bool = true) {
    let window = window
    if restoreFocus && window?.firstResponder === self { window?.makeFirstResponder(previousResponder) }
    Motion.leave(self, scaling: true)
    workspace?.workspaceMenu = nil
  }

  private func move(to next: Int?) {
    if let index { light(index, false) }
    index = next
    if let next { light(next, true) }
  }

  private func light(_ place: Int, _ on: Bool) {
    let (item, button) = rows[place]
    if item.representedObject is WorkspaceMenuRowActions {
      let rest = item.state == .on ? style.text.withAlphaComponent(0.07) : NSColor.clear
      button.paint(on ? style.text.withAlphaComponent(0.14) : rest, style.corner(7))
      return
    }
    let lit = on && button.isEnabled
    button.paint(lit ? style.overlayChosen : .clear, style.corner(7))
    for view in button.subviews {
      let quiet = !button.isEnabled || item.badge != nil
      if let label = view as? NSTextField { label.textColor = lit ? style.overlayChosenInk : quiet ? style.overlayMuted : style.text }
      if let image = view as? NSImageView { image.contentTintColor = lit ? style.overlayChosenInk : style.text }
    }
  }

  private func perform(_ item: NSMenuItem) {
    if let workspace, let submenu = item.submenu,
      let row = rows.first(where: { $0.item === item })?.button
    {
      let point = row.convert(NSPoint(x: row.bounds.maxX + 2, y: 0), to: nil)
      let parent = reopen
      let refill = refill
      let title = item.title
      dismiss()
      workspace.showWorkspaceMenu(submenu, at: workspace.newTab, trailing: false, pointer: point)
      guard let refill else { workspace.workspaceMenu?.parentMenu = parent; return }
      workspace.workspaceMenu?.refill = { refill()?.item(withTitle: title)?.submenu }
      workspace.workspaceMenu?.parentMenu = { [weak workspace] in
        parent()
        workspace?.workspaceMenu?.refill = refill
        workspace?.refillLaunchMenu()
      }
    } else {
      dismiss()
      if let action = item.action { NSApp.sendAction(action, to: item.target, from: item) }
    }
  }

  override func keyDown(with event: NSEvent) {
    switch event.keyCode {
    case 53: dismiss()
    case 123:
      if let parentMenu { dismiss(); parentMenu() }
    case 36, 49, 124:
      if let index, event.keyCode != 124 || rows[index].item.submenu != nil { perform(rows[index].item) }
    case 125, 126:
      let enabled = rows.indices.filter { rows[$0].item.isEnabled }
      guard !enabled.isEmpty else { return }
      let step = event.keyCode == 125 ? 1 : -1
      let current = index.flatMap { enabled.firstIndex(of: $0) } ?? (step == 1 ? -1 : 0)
      move(to: enabled[(current + step + enabled.count) % enabled.count])
    default: super.keyDown(with: event)
    }
  }
}


private final class WorkspaceMenuButton: TerminalDockButton {
  override func hitTest(_ point: NSPoint) -> NSView? {
    super.hitTest(point) == nil ? nil : self
  }
}
