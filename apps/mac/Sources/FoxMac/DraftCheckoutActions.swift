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
        editors.addItem(withTitle: NativeStrings.text("Favorite editor"), action: nil, keyEquivalent: "").submenu = favorites
        menu.addItem(withTitle: NativeStrings.text("Open In"), action: nil, keyEquivalent: "").submenu = editors
      }
      if let project = draftProject, let tools = projectTools {
        addProjectScripts(to: menu, tools: tools, fileScripts: fileScripts, project: project, remote: remote, path: path)
      }
    }
  }

  func draftMachineMenu() -> NSMenu? {
    guard let workspace else { return nil }
    let here = workspace.environment(of: id)
    let machines = workspace.draftComputers(for: id)
    guard machines.count > 1 else { return nil }
    let hosts = NSMenu()
    hosts.autoenablesItems = false
    hosts.addItem(withTitle: NativeStrings.text("Run on"), action: nil, keyEquivalent: "").isEnabled = false
    let available = placesWithProject
    let balancing = draft.newChat?.balancesMachine == true
    if available.count > 1 {
      hosts.chatAction("Auto balance", enabled: canBalanceDraft) { [weak self] in
        guard let self, let target = workspace.calmest(available) else { return }
        moveComposer(to: target.id, matching: draftProject, balancing: true)
      }
      hosts.items.last?.image = NSImage(systemSymbolName: "scalemass", accessibilityDescription: nil)
      hosts.items.last?.state = balancing ? .on : .off
    }
    let addTo = NSMenu(), pins = NSMenu()
    let pinned = workspace.pinnedDraftMachines
    let ordered = machines.sorted { first, second in
      let a = pinned.contains(first.environmentId), b = pinned.contains(second.environmentId)
      return a == b ? first.label.localizedStandardCompare(second.label) == .orderedAscending : a
    }
    for (index, machine) in ordered.enumerated() {
      if index > 0, pinned.contains(ordered[index - 1].environmentId), !pinned.contains(machine.environmentId) { hosts.addItem(.separator()) }
      let isPinned = pinned.contains(machine.environmentId)
      let togglePin: () -> Void = { [weak workspace] in
        workspace?.pinnedDraftMachines.formSymmetricDifference([machine.environmentId])
        workspace?.changed?()
      }
      pins.chatAction(machine.label, run: togglePin)
      pins.items.last?.state = isPinned ? .on : .off
      let current = machine.environmentId == here
      let ready = machine.environmentId == workspace.environment(of: nil)
        || workspace.computers.contains { $0.id == machine.environmentId && $0.facts.connected }
      let canConnect = place.permissions.contains("access:write") && machine.access == "full"
      let locked = !current && !ready && !canConnect
      hosts.chatAction(machine.label, enabled: !locked) { [weak self] in
        guard let self else { return }
        if current {
          if balancing { moveComposer(to: ComputerID.computer(id), matching: draftProject) }
        } else {
          runDraftOn(machine, addProject: false)
        }
      }
      hosts.items.last?.image = NSImage(systemSymbolName: current ? "desktopcomputer" : "network", accessibilityDescription: nil)
      hosts.items.last?.state = current && !balancing ? .on : .off
      if locked { hosts.items.last?.toolTip = NativeStrings.text("Connect to this computer to run a chat there.") }
      let pin = NativeStrings.text(isPinned ? "Unpin" : "Pin")
      hosts.chatAction(pin + " · " + machine.label, run: togglePin)
      hosts.items.last?.isAlternate = true
      hosts.items.last?.keyEquivalentModifierMask = .option
      hosts.items.last?.image = NSImage(systemSymbolName: isPinned ? "pin.slash" : "pin", accessibilityDescription: nil)
      if !current && !locked {
        addTo.chatAction(machine.label) { [weak self] in self?.runDraftOn(machine, addProject: true) }
        addTo.items.last?.image = NSImage(systemSymbolName: "desktopcomputer", accessibilityDescription: nil)
      }
    }
    hosts.addItem(.separator())
    hosts.addItem(withTitle: NativeStrings.text("Pinned computers"), action: nil, keyEquivalent: "").submenu = pins
    if !addTo.items.isEmpty {
      hosts.addItem(withTitle: NativeStrings.text("Add project to another computer…"), action: nil, keyEquivalent: "").submenu = addTo
    }
    return hosts
  }

  private var canBalanceDraft: Bool {
    draft.newChat != nil && draft.files.isEmpty && draft.loadingFiles == 0
      && !draft.sending && !draft.pendingLaunch && !switchingDraftBranch
  }

  func moveBalancedDraftForSend() -> Conversation? {
    guard canBalanceDraft, let choices = draft.newChat, choices.balancesMachine == true,
      choices.branch == nil, choices.switchTo == nil, choices.worktreePath == nil,
      choices.triage == nil, choices.repositories == nil, choices.selectedModels == nil, choices.includeChanges != true,
      choices.raceAgents == nil, !draft.worktreeManuallyChosen,
      let workspace, let target = workspace.calmest(placesWithProject),
      target.id != ComputerID.computer(id) else { return nil }
    moveComposer(to: target.id, matching: draftProject, balancing: true)
    guard let moved = draft.visible, moved !== self else { return nil }
    return moved
  }

  /// The connected computers that hold the project of this draft.
  private var placesWithProject: [Workspace.Place] {
    guard let workspace else { return [] }
    return workspace.places.filter { place in
      guard place.facts.connected, let project = workspace.project(on: place.id, like: draftProject) else { return false }
      return workspace.chatWriteBlock(project.id) == nil
    }
  }

  func loadDraftMachines() {
    guard let workspace, !workspace.loadingDraftMachines, workspace.draftMachines.isEmpty,
      let remote = server as? RemoteServer else { return }
    workspace.loadingDraftMachines = true
    Task { [weak workspace] in
      defer { workspace?.loadingDraftMachines = false }
      guard let workspace else { return }
      workspace.draftMachines = (try? await remote.composerMachines()) ?? []
      workspace.focused?.refresh()
    }
  }

  private func runDraftOn(_ machine: ComposerMachine, addProject: Bool) {
    guard let workspace, let owner = workspace.owner, let remote = server as? RemoteServer,
      !draft.sending, !draft.pendingLaunch else { return }
    let root = owner.root
    let project = draftProject
    let id = machine.environmentId
    showDraftFailure(.notice(said("Connecting to %1$@…", machine.label)))
    Task {
      do {
        let target = id == root.homeID ? nil : id
        if let target, root.computers.first(where: { $0.id == target })?.facts.connected != true {
          let pairing = try await remote.pairComposerMachine(id)
          guard pairing.type == "credential", pairing.environmentId == id,
            let credential = pairing.credential, let store = root.pairedSessionStore,
            let base = PlainAddress.usable(pairing.urls, in: root.workspaceDefaults) else {
            throw FoxClientError.rejected(NativeStrings.text("Add this computer before running a chat there."))
          }
          let linked = try RemoteServer(base: base, credential: .pairing(credential),
            model: draft.selection ?? FoxModel(instanceId: "codex", model: ""),
            expectedEnvironmentID: id, store: store)
          let info = try await Application.waitUntilReady(linked)
          root.join(Destination(base: base, environmentID: id, local: false), linked, name: info.name)
          for _ in 0..<100 where root.computers.first(where: { $0.id == target })?.current != true {
            try await Task.sleep(for: .milliseconds(100))
          }
          root.mergeComputers()
        }
        if let match = workspace.project(on: target, like: project) {
          moveComposer(to: target, matching: match, exact: true)
        } else if addProject {
          moveComposer(to: target, matching: nil)
          if let moved = workspace.focused { workspace.chooseDraftFolder(moved) }
        } else {
          showDraftFailure(.notice(said("Add this project to %1$@ before running it there.", machine.label)))
          return
        }
        draft.visible?.showDraftFailure(nil)
      } catch { draft.visible?.showDraftFailure(.notice(error.localizedDescription)) }
    }
  }

  func moveComposer(to computer: String?, matching project: Project?, exact: Bool = false, balancing: Bool = false) {
    guard !draft.sending, !draft.pendingLaunch, !switchingDraftBranch else { return }
    guard !draft.text.contains("read it inside commands and never print it)") else {
      showDraftFailure(.notice(NativeStrings.text("Remove host-specific secret references before moving the draft.")))
      return
    }
    guard let workspace, var choices = draft.newChat else { return }
    let destination = exact ? project : workspace.project(on: computer, like: project)
    if computer == ComputerID.computer(id) {
      if let destination { setDraftFolder(destination.path) }
      if (choices.balancesMachine == true) != balancing {
        draft.newChat?.balancesMachine = balancing ? true : nil
        refresh()
        workspace.changed?()
      }
      return
    }
    choices.balancesMachine = balancing ? true : nil
    choices.projectID = destination?.id
    choices.folder = nil
    choices.scratch = nil
    choices.branch = nil
    choices.worktreePath = nil
    choices.startFromOrigin = nil
    choices.repositories = nil
    let target = workspace.facts(for: ComputerID.join(computer, id))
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
      draft.selection = primary ?? target.defaultModel(workspace.root.p)
    }
    draft.newChat = choices
    draft.registeredFolder = false
    draft.dropUploads()
    workspace.draftMachines = []
    let next = workspace.rekeyDraft(id, to: computer)
    workspace.open(next)
    workspace.changed?()
    if let moved = workspace.focused { workspace.window?.makeFirstResponder(moved.editor) }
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
    let canEdit = place.permissions.isSuperset(of: ["settings:write", "orchestration:operate"])
    let configured = tools.scripts(project)
    for script in configured {
      let row = NSMenu()
      row.chatAction("Run", enabled: place.permissions.contains("terminal:operate")) { [weak self] in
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
      let label = scripts.addItem(withTitle: NativeStrings.text("From t3.json"), action: nil, keyEquivalent: "")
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
    menu.addItem(withTitle: NativeStrings.text("Project scripts"), action: nil, keyEquivalent: "").submenu = scripts
  }

  func runKeyboardProjectScript(_ id: String) -> Bool {
    guard place.permissions.contains("terminal:operate"),
      let project = draftProject, let remote = server as? RemoteServer,
      let script = projectTools?.scripts(project).first(where: { $0.id == id }),
      let path = draft.newChat?.worktreePath ?? draftProject?.path else { return false }
    runDraftScript(script, remote: remote, path: path)
    return true
  }

  func cycleKeyboardComposerHost() -> Bool {
    guard let workspace else { return false }
    let available = placesWithProject.sorted { workspace.environment(of: ComputerID.any($0.id)) < workspace.environment(of: ComputerID.any($1.id)) }
    guard available.count > 1, let index = available.firstIndex(where: { $0.id == ComputerID.computer(id) }) else {
      loadDraftMachines()
      return false
    }
    moveComposer(to: available[(index + 1) % available.count].id, matching: draftProject)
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
    GeneralDialog.ask(s, title: said("Delete “%1$@”?", script.name), symbol: "trash", hue: .red,
      buttons: [("Cancel", .cancel), ("Delete", .danger)]) { [weak self] pressed in
      guard pressed == 1 else { return }
      self?.saveDraftScripts(project, remote: remote) { $0.filter { $0.id != script.id } }
    }.present(on: window)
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

extension Workspace {
  func project(on computer: String?, like project: Project?) -> Project? {
    guard let key = project?.repositoryKey else { return nil }
    return shell.projects.first { $0.repositoryKey == key && ComputerID.computer($0.id) == computer }
  }

  /// The computer with the fewest running chats.
  func calmest(_ choices: [Place]) -> Place? {
    let running = Dictionary(grouping: shell.chats.lazy.filter { $0.status == .working }.map(\.id)) {
      ComputerID.computer($0) ?? ""
    }.mapValues(\.count)
    return choices.min { first, second in
      let a = running[first.id ?? ""] ?? 0, b = running[second.id ?? ""] ?? 0
      return a == b ? first.name < second.name : a < b
    }
  }

  func draftComputers(for id: String) -> [ComposerMachine] {
    let own = places.filter(\.facts.connected).compactMap { place -> ComposerMachine? in
      let environment = environment(of: ComputerID.join(place.id, id))
      guard !environment.isEmpty else { return nil }
      return .init(environmentId: environment, label: place.name, access: "full", status: "connected")
    }
    let known = Set(own.map(\.environmentId))
    return own + draftMachines.filter { !known.contains($0.environmentId) }
  }
}
