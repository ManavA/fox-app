import AppKit
import FoxKit

extension Conversation {
  func addCheckoutActions(to menu: NSMenu, fileScripts: [ComposerProjectScript] = []) {
    guard let workspace, let path = draft.newChat?.worktreePath ?? draftProject?.path ?? draft.newChat?.folder else { return }
    if let remote = server as? RemoteServer {
      let editors = NSMenu()
      let available = projectTools?.availableEditors ?? []
      let favorite = workspace.p.favoriteDraftEditor
      for editor in available {
        let titles = ["vscode": "Visual Studio Code", "cursor": "Cursor", "zed": "Zed", "finder": "Finder"]
        editors.chatAction(titles[editor] ?? editor.capitalized) { [weak self] in
          self?.openDraftEditor(remote, path: path, editor: editor)
        }
        if editor == favorite {
          editors.items.last?.state = .on
          editors.items.last?.keyEquivalent = "o"
          editors.items.last?.keyEquivalentModifierMask = [.command, .option]
        }
      }
      if !editors.items.isEmpty {
        let favorites = NSMenu()
        for editor in available {
          favorites.chatAction(editor == "vscode" ? "Visual Studio Code" : editor.capitalized) {
            workspace.p.favoriteDraftEditor = editor
            workspace.changed?()
          }
          favorites.items.last?.state = editor == favorite ? .on : .off
        }
        editors.addItem(withTitle: "Favorite editor", action: nil, keyEquivalent: "").submenu = favorites
        menu.addItem(withTitle: "Open In", action: nil, keyEquivalent: "").submenu = editors
      }
      if let project = draftProject, let tools = projectTools {
        addProjectScripts(to: menu, tools: tools, fileScripts: fileScripts, project: project, remote: remote, path: path)
      }
    }
  }

  func draftMachineMenu() -> NSMenu? {
    guard let workspace else { return nil }
    let host = workspace.serverInfo
    let machines = workspace.draftMachines
    guard machines.count > 1 else { return nil }
    let hosts = NSMenu()
    hosts.autoenablesItems = false
    let home = workspace.owner?.root.composerHome ?? workspace.owner?.root
    let available = ([home].compactMap { $0 } + (home?.composerPeers.values.map { $0 } ?? []))
      .filter { $0.workspace.connected && $0.workspace.hasShell }
      .filter { app in Self.projectOn(app.workspace, matching: draftProject) != nil }
    if available.count > 1 {
      hosts.chatAction("Auto balance") { [weak self] in
        guard let self, let target = Self.balancedWorkspace(available.map(\.workspace)) else { return }
        if target !== workspace { moveComposer(to: target, matching: draftProject) }
      }
      hosts.items.last?.image = NSImage(systemSymbolName: "scalemass", accessibilityDescription: nil)
    }
    let addTo = NSMenu()
    for machine in machines.sorted(by: {
      let first = workspace.pinnedDraftMachines.contains($0.environmentId)
      let second = workspace.pinnedDraftMachines.contains($1.environmentId)
      return first != second ? first : $0.label.localizedStandardCompare($1.label) == .orderedAscending
    }) {
      let current = machine.environmentId == host?.environmentID
      let ready = home?.composerPeers[machine.environmentId]?.workspace.connected == true
        || home?.destination?.environmentID == machine.environmentId
      let canConnect = workspace.permissions.contains("access:write") && machine.access == "full"
      let locked = !current && !ready && !canConnect
      hosts.chatAction(machine.label, enabled: !locked) { [weak self] in
        if !current { self?.runDraftOn(machine, addProject: false) }
      }
      hosts.items.last?.image = NSImage(systemSymbolName: current ? "desktopcomputer" : "network", accessibilityDescription: nil)
      hosts.items.last?.state = current ? .on : .off
      if locked { hosts.items.last?.toolTip = "Connect to this computer to run a chat there." }
      if !current && !locked {
        addTo.chatAction(machine.label) { [weak self] in self?.runDraftOn(machine, addProject: true) }
        addTo.items.last?.image = NSImage(systemSymbolName: "desktopcomputer", accessibilityDescription: nil)
      }
      let pinned = workspace.pinnedDraftMachines.contains(machine.environmentId)
      hosts.chatAction((pinned ? "Unpin " : "Pin ") + machine.label) {
        workspace.pinnedDraftMachines.formSymmetricDifference([machine.environmentId])
        workspace.changed?()
      }
      let pin = hosts.items.last
      pin?.image = NSImage(systemSymbolName: pinned ? "pin.slash" : "pin", accessibilityDescription: nil)
      if pin === hosts.items.first(where: { $0.title.hasPrefix("Pin ") || $0.title.hasPrefix("Unpin ") }) {
        pin?.keyEquivalent = "p"
        pin?.keyEquivalentModifierMask = [.option]
      }
    }
    if !addTo.items.isEmpty {
      hosts.addItem(withTitle: "Add to another machine", action: nil, keyEquivalent: "").submenu = addTo
    }
    return hosts
  }

  static func projectOn(_ workspace: Workspace, matching project: Project?) -> Project? {
    guard let key = project?.repositoryKey else { return nil }
    return workspace.shell.projects.first { $0.repositoryKey == key }
  }

  static func balancedWorkspace(_ choices: [Workspace]) -> Workspace? {
    choices.min { first, second in
      let firstWork = first.shell.chats.count { $0.status == .working }
      let secondWork = second.shell.chats.count { $0.status == .working }
      if firstWork != secondWork { return firstWork < secondWork }
      return (first.serverInfo?.name ?? "") < (second.serverInfo?.name ?? "")
    }
  }

  func loadDraftMachines() {
    guard let workspace, !workspace.loadingDraftMachines, workspace.draftMachines.isEmpty,
      let remote = server as? RemoteServer else { return }
    workspace.loadingDraftMachines = true
    Task { [weak workspace] in
      defer { workspace?.loadingDraftMachines = false }
      guard let workspace else { return }
      let home = workspace.owner?.composerHome ?? workspace.owner?.root
      let connected = ([home].compactMap { $0 } + (home?.composerPeers.values.map { $0 } ?? []))
        .map(\.workspace).filter(\.connected).compactMap(\.serverInfo)
      workspace.draftMachines = (try? await remote.composerMachines()) ?? []
      for peer in connected where !workspace.draftMachines.contains(where: { $0.environmentId == peer.environmentID }) {
        workspace.draftMachines.append(.init(environmentId: peer.environmentID,
          label: peer.name, access: "full", status: "connected"))
      }
      if let host = workspace.serverInfo, !workspace.draftMachines.contains(where: { $0.environmentId == host.environmentID }) {
        workspace.draftMachines.insert(ComposerMachine(environmentId: host.environmentID,
          label: host.name, access: "full", status: "connected"), at: 0)
      }
      workspace.focused?.refresh()
    }
  }

  private func runDraftOn(_ machine: ComposerMachine, addProject: Bool) {
    guard let workspace, let owner = workspace.owner, let remote = server as? RemoteServer,
      !draft.sending, !draft.pendingLaunch else { return }
    let home = owner.root.composerHome ?? owner.root
    let project = draftProject
    showDraftFailure(.notice("Connecting to " + machine.label + "…"))
    Task {
      do {
        let app: Application
        if home.destination?.environmentID == machine.environmentId {
          app = home
        } else if let existing = home.composerPeers[machine.environmentId] {
          app = existing
        } else {
          let pairing = try await remote.pairComposerMachine(machine.environmentId)
          guard pairing.type == "credential", pairing.environmentId == machine.environmentId,
            let credential = pairing.credential,
            let base = pairing.urls.first(where: { url in
              guard let parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
                parts.query == nil, parts.fragment == nil else { return false }
              return Destination.allows(parts)
            }) else {
            throw FoxClientError.rejected("Pair this computer in Connections before running a chat there.")
          }
          let destination = Destination(base: base, environmentID: machine.environmentId, local: false)
          let keychain = NativeKeychain()
          let model = draft.selection ?? FoxModel(instanceId: "codex", model: "")
          let linked = try RemoteServer(base: base, credential: .pairing(credential), model: model,
            expectedEnvironmentID: machine.environmentId, store: keychain)
          guard let info = try await Self.waitForMachine(linked.connection()) else { throw FoxClientError.disconnected }
          let key = try await keychain.workspaceKey(destination)
          let providers = try await linked.providers()
          var shells = linked.shell().makeAsyncIterator()
          let shell = try await shells.next()
          if let existing = home.composerPeers[machine.environmentId] {
            app = existing
          } else {
            app = Application(server: linked, destination: destination, workspaceKey: key,
              defaults: home.workspaceDefaults)
            app.composerHome = home
            app.workspace.serverInfo = info
            app.workspace.permissions = info.permissions
            app.workspace.providers = providers
            if let shell { app.applyPairedShell(shell) }
            home.composerPeers[machine.environmentId] = app
            app.start(hidden: true)
          }
        }
        let target = app.workspace
        if let match = Self.projectOn(target, matching: project) {
          moveComposer(to: target, matching: match, exact: true)
        } else if addProject {
          moveComposer(to: target, matching: nil)
          if let destinationDraft = target.focused { target.chooseDraftFolder(destinationDraft) }
        } else {
          showDraftFailure(.notice("Add this project to " + machine.label + " before running it there."))
          return
        }
        showDraftFailure(nil)
      } catch { draft.visible?.showDraftFailure(.notice(error.localizedDescription)) }
    }
  }

  private nonisolated static func waitForMachine(_ states: AsyncStream<ConnectionState>) async throws -> ServerInfo? {
    for await state in states {
      switch state {
      case .ready(let info): return info
      case .connecting: continue
      case .needsPairing: throw FoxClientError.needsPairing
      case .waiting: throw FoxClientError.disconnected
      case .failed(let error): throw FoxClientError.rejected(error)
      }
    }
    return nil
  }

  func moveComposer(to target: Workspace, matching project: Project?, exact: Bool = false) {
    guard !draft.sending, !draft.pendingLaunch, !switchingDraftBranch else { return }
    guard !draft.text.contains("read it inside commands and never print it)") else {
      showDraftFailure(.notice("Remove host-specific secret references before moving the draft."))
      return
    }
    let destination = exact ? project : Self.projectOn(target, matching: project)
    guard let source = workspace, var choices = draft.newChat else { return }
    if source === target {
      if let destination { setDraftFolder(destination.path) }
      return
    }
    choices.projectID = destination?.id
    choices.folder = nil
    choices.scratch = nil
    choices.branch = nil
    choices.worktreePath = nil
    choices.startFromOrigin = nil
    choices.repositories = nil
    if !target.providers.isEmpty {
      func isAvailable(_ model: FoxModel) -> Bool {
        target.providers.contains { $0.acceptsMessages && $0.instanceId == model.instanceId
          && $0.models.contains { $0.slug == model.model } }
      }
      if let agents = choices.raceAgents {
        let available = agents.filter { agent in isAvailable(.init(instanceId: agent.instanceId, model: agent.model)) }
        choices.raceAgents = available.count > 1 ? available : nil
      }
      let matchingModels = (choices.selectedModels ?? []).filter(isAvailable)
      choices.selectedModels = matchingModels.count > 1 && target.serverInfo?.requiredWorktreeBootstrap == true
        ? matchingModels : nil
      let primary = matchingModels.first ?? draft.selection.flatMap { isAvailable($0) ? $0 : nil }
      draft.selection = primary ?? target.defaultModel
    }
    draft.newChat = choices
    draft.registeredFolder = false
    draft.uploadedFiles.removeAll()
    draft.failedUploads.removeAll()
    let pane = Pane.chat(id)
    if let tab = source.tabs.containing(pane) {
      if let remaining = source.tabs.layouts[tab]?.removing(pane) {
        source.tabs.replace(tab, with: remaining)
      } else {
        source.tabs.close(tab)
      }
    }
    source.drafts[id] = nil
    source.owner?.root.workspace.drafts[id] = nil
    source.displayTab()
    source.focus(source.selected, takingResponder: false)
    source.changed?()
    target.drafts[id] = draft
    target.owner?.root.workspace.drafts[id] = draft
    target.open(id)
    target.changed?()
    target.window?.makeKeyAndOrderFront(nil)
  }

  func loadProjectTools() {
    guard projectToolsTask == nil, projectTools == nil, let remote = server as? RemoteServer else { return }
    projectToolsTask = Task { [weak self] in
      let result = try? await remote.composerProjectTools()
      self?.projectTools = result
      self?.projectToolsTask = nil
    }
  }

  private func addProjectScripts(to menu: NSMenu, tools: ComposerProjectTools, fileScripts: [ComposerProjectScript],
    project: Project, remote: RemoteServer, path: String
  ) {
    let scripts = NSMenu()
    let canEdit = workspace?.permissions.isSuperset(of: ["settings:write", "orchestration:operate"]) == true
    let configured = tools.scripts(project)
    for script in configured {
      let row = NSMenu()
      row.chatAction("Run", enabled: workspace?.permissions.contains("terminal:operate") == true) { [weak self] in
        self?.runDraftScript(script, remote: remote, path: path)
      }
      row.chatAction("Edit…", enabled: canEdit) { [weak self] in
        self?.editDraftScript(script, project: project, remote: remote)
      }
      row.chatAction("Delete…", enabled: canEdit) { [weak self] in
        self?.deleteDraftScript(script, project: project, remote: remote)
      }
      scripts.addItem(withTitle: script.name, action: nil, keyEquivalent: "").submenu = row
    }
    let importable = fileScripts.filter { script in
      !configured.contains { $0.command == script.command || $0.name.lowercased() == script.name.lowercased() }
    }
    if !importable.isEmpty {
      if !configured.isEmpty { scripts.addItem(.separator()) }
      let label = scripts.addItem(withTitle: "From t3.json", action: nil, keyEquivalent: "")
      label.isEnabled = false
      for script in importable {
        scripts.chatAction(script.name, enabled: canEdit) { [weak self] in
          self?.saveDraftScripts(project, remote: remote) { current in
            current.contains { $0.command == script.command || $0.name.lowercased() == script.name.lowercased() }
              ? current : current + [script]
          }
        }
      }
    }
    scripts.chatAction("Add script…", enabled: canEdit) { [weak self] in
      self?.editDraftScript(nil, project: project, remote: remote)
    }
    menu.addItem(withTitle: "Project scripts", action: nil, keyEquivalent: "").submenu = scripts
  }

  func runKeyboardProjectScript(_ id: String) -> Bool {
    guard workspace?.permissions.contains("terminal:operate") == true,
      let project = draftProject, let remote = server as? RemoteServer,
      let script = projectTools?.scripts(project).first(where: { $0.id == id }),
      let path = draft.newChat?.worktreePath ?? draftProject?.path else { return false }
    runDraftScript(script, remote: remote, path: path)
    return true
  }

  func cycleKeyboardComposerHost() -> Bool {
    guard let workspace, let owner = workspace.owner else { return false }
    let home = owner.composerHome ?? owner.root
    let available = ([home] + home.composerPeers.values.sorted {
      ($0.destination?.environmentID ?? "") < ($1.destination?.environmentID ?? "")
    }).filter { $0.workspace.connected && $0.workspace.hasShell
      && Self.projectOn($0.workspace, matching: draftProject) != nil }
    guard available.count > 1, let index = available.firstIndex(where: { $0.workspace === workspace }) else {
      loadDraftMachines()
      return false
    }
    moveComposer(to: available[(index + 1) % available.count].workspace, matching: draftProject)
    return true
  }

  private func runDraftScript(_ script: ComposerProjectScript, remote: RemoteServer, path: String) {
    guard let workspace, online else { return }
    let size = TerminalSize(cols: 90, rows: 28)
    let terminal = TerminalRef(chatID: id, terminalID: UUID().uuidString)
    Task {
      do {
        try await remote.send(.openTerminal(terminal, cwd: path, size: size))
        try await remote.terminal(terminal, size: size).write(script.terminalInput)
        if workspace.focused?.id == id {
          workspace.showPanel(.terminal(id, terminal.terminalID), down: true)
        }
      } catch { draft.visible?.showDraftFailure(.notice(error.localizedDescription)) }
    }
  }

  private func editDraftScript(_ entry: ComposerProjectScript?, project: Project, remote: RemoteServer) {
    guard let window else { return }
    let form = SettingsForm(s, title: entry == nil ? "Add project script" : "Edit project script", verb: "Save")
    let name = form.field("Name", value: entry?.name ?? "")
    let command = form.multiline("Command", value: entry?.command ?? "")
    form.present(on: window) { [weak self] in
      let title = name.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
      let input = command.string.trimmingCharacters(in: .whitespacesAndNewlines)
      guard !title.isEmpty, !input.isEmpty else { return "Enter a name and command." }
      var edited = entry ?? ComposerProjectScript(id: UUID().uuidString, name: title, command: input)
      edited.name = title
      edited.command = input
      self?.saveDraftScripts(project, remote: remote) { current in
        current.filter { $0.id != edited.id } + [edited]
      }
      return nil
    }
  }

  private func deleteDraftScript(_ script: ComposerProjectScript, project: Project, remote: RemoteServer) {
    guard let window else { return }
    let alert = NSAlert()
    alert.messageText = "Delete “" + script.name + "”?"
    alert.addButton(withTitle: "Cancel")
    alert.addButton(withTitle: "Delete")
    alert.beginSheetModal(for: window) { [weak self] response in
      guard response == .alertSecondButtonReturn else { return }
      self?.saveDraftScripts(project, remote: remote) { $0.filter { $0.id != script.id } }
    }
  }

  private func saveDraftScripts(_ project: Project, remote: RemoteServer,
    update: @escaping ([ComposerProjectScript]) -> [ComposerProjectScript]
  ) {
    Task {
      do {
        let current = try await remote.composerProjectTools()
        try await remote.setComposerScripts(update(current.scripts(project)), project: project.id, selected: current)
        projectTools = try await remote.composerProjectTools()
      } catch { draft.visible?.showDraftFailure(.notice(error.localizedDescription)) }
    }
  }

  func openFavoriteDraftEditor() {
    guard draft.newChat != nil, let workspace, let remote = server as? RemoteServer,
      let path = draft.newChat?.worktreePath ?? draftProject?.path ?? draft.newChat?.folder,
      let editors = projectTools?.availableEditors,
      let editor = workspace.p.favoriteDraftEditor.flatMap({ editors.contains($0) ? $0 : nil }) ?? editors.first else { return }
    openDraftEditor(remote, path: path, editor: editor)
  }

  private func openDraftEditor(_ remote: RemoteServer, path: String, editor: String) {
    Task {
      do { try await remote.openDraftEditor(path, editor: editor) }
      catch { draft.visible?.showDraftFailure(.notice(error.localizedDescription)) }
    }
  }
}
