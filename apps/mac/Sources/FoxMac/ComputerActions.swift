import AppKit
import CryptoKit
import FoxKit

extension Application {
  var homeID: String { destination?.environmentID ?? workspace.serverInfo?.environmentID ?? "" }
  var homeName: String {
    record(for: homeID)?.customName ?? record(for: homeID)?.name ?? workspace.serverInfo?.name
      ?? (destination?.local == true ? "This Mac" : destination?.base.host) ?? "This computer"
  }

  var computerRecords: [ComputerRecord] {
    get {
      workspaceDefaults.data(forKey: "computers").flatMap {
        try? JSONDecoder().decode([ComputerRecord].self, from: $0)
      } ?? []
    }
    set { workspaceDefaults.set(try? JSONEncoder().encode(newValue), forKey: "computers") }
  }

  func record(for id: String) -> ComputerRecord? { savedRecords.first { $0.environmentID == id } }

  func changeRecord(_ id: String, _ change: (inout ComputerRecord) -> Void) {
    var records = savedRecords
    if let index = records.firstIndex(where: { $0.environmentID == id }) { change(&records[index]) }
    else {
      var record = ComputerRecord(environmentID: id)
      change(&record)
      records.append(record)
    }
    guard records != savedRecords else { return }
    savedRecords = records
    if destination != nil { computerRecords = records }
  }

  func startComputers() {
    guard let store = pairedSessionStore else { return }
    for peer in pairedEnvironments where peer.environmentID != destination?.environmentID {
      let routes = Self.usableRoutes(of: peer, record(for: peer.environmentID), in: workspaceDefaults)
      let asks = record(for: peer.environmentID)?.paused != true && routes.isEmpty
      addComputer(peer, paused: asks ? true : nil) { try Self.connectComputer(peer, routes, store) }?.asks = asks
      if asks { refreshComputerMarks() }
    }
  }

  private static func connectComputer(_ peer: Destination, _ routes: [URL], _ store: any WorkspaceKeyStore) throws -> RemoteServer {
    try RemoteServer(routes: routes,
      model: FoxModel(instanceId: "codex", model: "default"),
      expectedEnvironmentID: peer.environmentID, store: store)
  }

  @discardableResult
  func addComputer(_ peer: Destination, paused: Bool? = nil, connect: @escaping () throws -> RemoteServer) -> Computer? {
    guard peer.environmentID != homeID else { return nil }
    let old = computers.first { $0.id == peer.environmentID }
    if let old {
      stopComputer(old)
      computers.removeAll { $0 === old }
    }
    let saved = record(for: peer.environmentID)
    let computer = Computer(peer, name: saved?.customName ?? saved?.name ?? peer.base.host ?? "Computer")
    computer.paused = paused ?? (saved?.paused == true)
    let cached = cachedComputer(for: computer.id)
    computer.shell = old?.shell ?? cached?.shell
    computer.lastSeen = old?.lastSeen ?? cached?.lastSeen
    computer.connect = connect
    if !pairedEnvironments.contains(where: { $0.environmentID == peer.environmentID }) {
      pairedEnvironments.append(peer)
    }
    computers.append(computer)
    reopenDrafts(of: computer.id)
    if !computer.paused, let server = try? connect() { startComputer(computer, server) }
    refreshComputerMarks()
    importDrafts(of: computer)
    mergeComputers()
    refreshSettingsComputers()
    return computer
  }

  /// A new chat that was never sent has no row in the sidebar, so its tab comes back.
  private func reopenDrafts(of id: String) {
    let open = [self] + children
    for (chat, draft) in workspace.drafts where ComputerID.computer(chat) == id && draft.newChat != nil && !draft.text.isEmpty {
      guard !open.contains(where: { $0.workspace.tabs.containing(.chat(chat)) != nil }) else { continue }
      let active = workspace.tabs.active
      workspace.tabs.insert(.pane(.chat(chat)))
      if let active { workspace.tabs.active = active }
    }
  }

  private func startComputer(_ computer: Computer, _ server: RemoteServer) {
    computer.attach(server)
    pairedServers[computer.id] = server
    guard let marked = computer.server else { return }
    (workspace.server as? RemoteServer)?.reach(computer.id, through: server)
    computer.tasks = [
      Task { [weak self, weak computer] in
        for await state in server.connection() {
          guard let self, let computer, !Task.isCancelled else { return }
          connection(state, of: computer, marked)
        }
      },
      Task { [weak self, weak computer] in
        do {
          for try await state in server.shell() {
            guard let self, let computer, !Task.isCancelled else { return }
            receive(state, from: computer)
          }
        } catch {}
      },
      Task { [weak self, weak computer] in
        do {
          for try await update in marked.providerUpdates() {
            guard let self, let computer, !Task.isCancelled else { return }
            switch update {
            case .providers(let list): acceptProviders(list, from: computer)
            case .settings(let settings): computer.facts.launchSettings = settings
            case .other: break
            }
          }
        } catch {}
      },
      Task { [weak self, weak computer] in
        do {
          for try await terminals in marked.terminals() {
            guard let self, let computer, !Task.isCancelled else { return }
            computer.terminals = terminals
            mergeTerminals()
          }
        } catch {}
      },
    ]
  }

  private func stopComputer(_ computer: Computer) {
    computer.detach()
    liveLines.stop(computer.id)
    pairedServers[computer.id] = nil
    pairedPermissions[computer.id] = nil
    (workspace.server as? RemoteServer)?.leave(computer.id)
    for app in [self] + children { app.workspace.dropConversations(of: computer.id) }
  }

  func receive(_ state: ShellState, from computer: Computer) {
    workspace.pairedProjectShells[computer.id] = (computer.destination, state)
    computer.shell = state.marked(computer.id)
    if !state.stale {
      computer.receivedShell = true
      computer.lastSeen = .now
      cacheShellsSoon()
    }
    scheduleMerge()
    if let settings = (preferences as? SettingsWindow)?.settings {
      if settings.page == .projects { settings.redrawProjectSettings() }
      if settings.page == .sourceControl { settings.refreshSourceControlEnvironments() }
    }
  }

  func connection(_ state: ConnectionState, of computer: Computer, _ marked: RemoteServer) {
    let wasConnected = computer.facts.connected
    computer.state = state
    followRoutes(of: computer.id, marked)
    if case .ready(let info) = state {
      computer.facts.connected = true
      activityReport.report()
      computer.facts.permissions = info.permissions
      computer.facts.serverInfo = info
      followLines(of: marked, info, computer.id)
      computer.facts.name = record(for: computer.id)?.customName ?? info.name
      pairedPermissions[computer.id] = info.permissions
      changeRecord(computer.id) { $0.name = info.name }
      refreshFacts(of: computer, marked)
    } else {
      if wasConnected {
        computer.lastSeen = .now
        cacheShellsSoon()
      }
      computer.facts.connected = false
      computer.facts.permissions = []
      computer.facts.sidebar = nil
      computer.facts.guestLinksEnabled = nil
      computer.facts.canStoreComposerSecret = false
      pairedPermissions[computer.id] = nil
      computer.terminals = []
      #if !FOX_STORE
        computer.forwards.stopAll()
      #endif
      mergeTerminals()
    }
    refreshComputerMarks()
    if wasConnected != computer.facts.connected { scheduleMerge() }
    computersChanged()
    if !wasConnected, computer.facts.connected {
      for app in [self] + children { app.workspace.connectionArrived(computer.id) }
    }
    refreshSettingsComputers()
  }

  private func refreshFacts(of computer: Computer, _ marked: RemoteServer) {
    let session = computer.facts.serverInfo?.sessionID
    func update(_ change: @escaping @MainActor (Computer) async -> Void) {
      Task { [weak self, weak computer] in
        guard let computer else { return }
        await change(computer)
        guard computer.facts.serverInfo?.sessionID == session else { return }
        self?.computersChanged()
      }
    }
    update { computer in
      guard let config = try? await marked.workspaceProviderConfiguration() else { return }
      computer.facts.providers = config.providers
      computer.facts.launchSettings = config.settings
    }
    update { $0.facts.workspaceCapabilities = try? await marked.workspaceCapabilities() }
    update { computer in
      guard let capabilities = try? await marked.sidebarCapabilities(),
        computer.facts.connected, computer.facts.serverInfo?.sessionID == session else { return }
      computer.facts.sidebar = capabilities
      computer.facts.guestLinksEnabled = capabilities.settings?.guestSharingEnabled == true
        && capabilities.managedPolicy?.limits?.connect != false
    }
    update { $0.facts.scratchRoot = (try? await marked.scratchWorkspaceRoot()) ?? $0.facts.scratchRoot }
    update { computer in
      guard computer.facts.permissions.contains("orchestration:operate") else { return }
      computer.facts.canStoreComposerSecret = (try? await marked.composerSecretAvailability()) == true
    }
    update { computer in
      if let value = try? await marked.projectSettingsRequest("server.getSettings", [:]) {
        computer.facts.projectDefaults = value.fields
      }
    }
    update { computer in
      if let value = try? await marked.appearanceTerminalSettings() { computer.facts.terminalAppearance = value }
    }
  }

  private func refreshSettingsComputers() {
    guard let settings = (preferences as? SettingsWindow)?.settings else { return }
    settings.refreshServerRow()
    switch settings.page {
    case .appearance: settings.refreshAppearanceTerminalHosts()
    case .projects: settings.loadProjectSettings()
    case .sourceControl: settings.refreshSourceControlEnvironments()
    case .keyboard:
      settings.loadSharedKeybindings()
      settings.filterShortcuts()
    case .computers: settings.render()
    default: break
    }
  }

  func refreshComputerMarks() {
    guard !computers.isEmpty else { computerMarks = [:]; return }
    let names = [homeName] + computers.map(\.name)
    let letters = SidebarComputerMark.letters(names)
    var marks = ["": SidebarComputerMark(name: homeName, letters: letters[0], label: workspace.connectionLabel,
      connected: workspace.connected)]
    for (computer, letter) in zip(computers, letters.dropFirst()) {
      marks[computer.id] = SidebarComputerMark(name: computer.name, letters: letter, label: computer.label,
        connected: computer.facts.connected)
    }
    computerMarks = marks
  }

  func computersChanged() {
    for app in [self] + children where app.workspace.hasShell {
      app.workspace.displayTab()
      app.workspace.refreshLinkedItems()
      app.workspace.needsLayout = true
      app.workspace.panes.values.forEach { $0.needsLayout = true }
    }
    attention.refresh()
  }

  /// Joins updates that arrive close together, so that many computers cost no more than one.
  func scheduleMerge() {
    guard mergeTask == nil else { return }
    let wait = lastMerge.duration(to: .now)
    if wait >= .milliseconds(120) { mergeComputers(); return }
    mergeTask = Task { [weak self] in
      try? await Task.sleep(for: .milliseconds(120) - wait)
      guard let self, !Task.isCancelled else { return }
      mergeTask = nil
      mergeComputers()
    }
  }

  func mergeComputers() {
    lastMerge = .now
    guard homeShell != nil || computers.contains(where: { $0.shell != nil }) else { return }
    var merged = homeShell ?? ShellState()
    for computer in computers {
      guard let shell = computer.shell else { continue }
      merged.append(shell)
    }
    if waitsForHome, homeShell?.stale != false, !computers.contains(where: \.current) { merged.markStale() }
    workspace.update(merged)
    children.forEach(sync)
    if homeShell?.stale == false || computers.contains(where: \.current) { restoreWorkspaceWindows() }
    attention.refresh()
  }

  func mergeTerminals() {
    let all = homeTerminals + computers.flatMap(\.terminals)
    for app in [self] + children { app.workspace.terminals = all }
  }
}

private struct CachedComputer: Codable {
  var shell: ShellState
  var lastSeen: Date?
}

extension Application {
  private func cacheKey(_ id: String) -> String { "computer.chats." + id }

  private func cachedComputer(for id: String) -> CachedComputer? {
    guard let workspaceKey, let data = workspaceDefaults.data(forKey: cacheKey(id)),
      let bytes = try? AES.GCM.open(.init(combined: data), using: workspaceKey) else { return nil }
    let decoder = JSONDecoder()
    let cache = (try? decoder.decode(CachedComputer.self, from: bytes))
      ?? (try? decoder.decode(ShellState.self, from: bytes)).map { CachedComputer(shell: $0) }
    guard var cache else { return nil }
    cache.shell.markStale()
    cache.shell = cache.shell.marked(id)
    return cache
  }

  func forgetHomeHistory(includingPeers: Bool) {
    discardsHomeHistory = true
    cacheTask?.cancel()
    cacheTask = nil
    if let destination { LastScreen.forget(destination) }
    workspaceDefaults.removeObject(forKey: cacheKey(homeID))
    if includingPeers {
      for computer in computers {
        workspaceDefaults.removeObject(forKey: cacheKey(computer.id))
      }
    }
  }

  func cacheShellsSoon() {
    guard workspaceKey != nil, cacheTask == nil, !discardsHomeHistory else { return }
    cacheTask = Task { [weak self] in
      try? await Task.sleep(for: .seconds(20))
      guard let self, !Task.isCancelled else { return }
      cacheTask = nil
      cacheShells()
    }
  }

  func cacheShells() {
    guard let workspaceKey, !discardsHomeHistory else { return }
    let defaults = workspaceDefaults
    for computer in computers {
      guard var shell = workspace.pairedProjectShells[computer.id]?.1 else { continue }
      shell.olderSettled = nil
      shell.chats = Array(shell.chats.sorted { $0.updatedAt > $1.updatedAt }.prefix(300))
      let cache = CachedComputer(shell: shell, lastSeen: computer.lastSeen)
      guard let bytes = try? JSONEncoder().encode(cache),
        let sealed = try? AES.GCM.seal(bytes, using: workspaceKey).combined else { continue }
      let key = cacheKey(computer.id)
      defaults.set(sealed, forKey: key)
    }
  }

  /// Brings in what an older version of the app saved for this computer.
  private func importDrafts(of computer: Computer) {
    guard record(for: computer.id)?.importedDrafts != true, let store = pairedSessionStore,
      let data = workspaceDefaults.data(forKey: computer.destination.key) else { return }
    let destination = computer.destination
    Task { [weak self] in
      guard let key = try? await store.workspaceKey(destination),
        let saved = try? SavedWorkspace.open(data, using: key) else { return }
      self?.merge(saved, from: destination.environmentID)
    }
  }

  func merge(_ saved: SavedWorkspace, from computer: String) {
    let marked = saved.renaming { ComputerID.computer($0) == nil ? ComputerID.join(computer, $0) : $0 }
    for state in [marked] + (marked.windows ?? []) {
      for (id, draft) in state.drafts where workspace.drafts[id] == nil {
        workspace.drafts[id] = draft.restoreProjectDraft(workspace.p)
      }
      for id in state.tabs.ids where workspace.p.restore || state.tabs.layouts[id]?.leaves.contains(where: { pane in
        pane.chatID.flatMap { state.drafts[$0]?.newChat } != nil
      }) == true {
        guard let layout = state.tabs.layouts[id],
          !layout.leaves.contains(where: { workspace.tabs.containing($0) != nil }) else { continue }
        let active = workspace.tabs.active
        workspace.tabs.insert(layout, focused: state.tabs.focused(in: id))
        if let active { workspace.tabs.active = active }
      }
    }
    workspace.sidebar.pins.formUnion(marked.pins ?? [])
    changeRecord(computer) { $0.importedDrafts = true }
    if workspace.hasShell { workspace.displayTab() }
    scheduleSave()
  }
}

extension Application {
  func pairComputer(_ link: URL) async throws {
    guard let store = pairedSessionStore else { throw FoxClientError.rejected("Pairing is unavailable.") }
    let base = try Destination.origin(link)
    let server = try RemoteServer(pairingLink: link, model: FoxModel(instanceId: "codex", model: "default"),
      store: store)
    let info = try await Self.waitUntilReady(server)
    let peer = Destination(base: base, environmentID: info.environmentID, local: false)
    guard peer.environmentID != homeID else {
      throw FoxClientError.rejected("This is the computer that the window already uses.")
    }
    join(peer, server, name: info.name)
  }

  func join(_ peer: Destination, _ server: RemoteServer, name: String) {
    let known = pairedEnvironments.contains { $0.environmentID == peer.environmentID }
    let routes = known ? RouteKind.adding(peer.base, to: routes(of: peer.environmentID)) : []
    pairedEnvironments.removeAll { $0.environmentID == peer.environmentID }
    pairedEnvironments.append(peer)
    changeRecord(peer.environmentID) {
      $0.name = name
      $0.paused = nil
      $0.routes = routes.count > 1 ? routes : nil
    }
    computersPaired?(pairedEnvironments)
    if runsInTheAppSandbox { refreshCommands() }
    addComputer(peer, paused: false) { server }
    guard routes.count > 1, let store = pairedSessionStore else { return }
    let usable = Self.usableRoutes(of: peer, record(for: peer.environmentID), in: workspaceDefaults)
    Task { _ = try? await server.changeRoutes(usable, environmentID: peer.environmentID, store: store) }
  }

  nonisolated static func waitUntilReady(_ server: RemoteServer) async throws -> ServerInfo {
    try await withThrowingTaskGroup(of: ServerInfo.self) { group in
      group.addTask {
        for await state in server.connection() {
          switch state {
          case .ready(let info): return info
          case .connecting: continue
          case .needsPairing: throw FoxClientError.needsPairing
          case .waiting: throw FoxClientError.disconnected
          case .failed(let error): throw FoxClientError.rejected(error)
          }
        }
        throw FoxClientError.disconnected
      }
      group.addTask {
        try await Task.sleep(for: .seconds(20))
        throw FoxClientError.disconnected
      }
      defer { group.cancelAll() }
      guard let info = try await group.next() else { throw FoxClientError.disconnected }
      return info
    }
  }

  func renameComputer(_ id: String, _ name: String) {
    let clean = String(name.trimmingCharacters(in: .whitespacesAndNewlines).prefix(60))
    guard !clean.isEmpty else { return }
    changeRecord(id) { $0.customName = clean }
    computers.first { $0.id == id }?.facts.name = clean
    if id == homeID { workspace.status.stringValue = clean }
    refreshSettingsComputers()
    refreshComputerMarks()
    mergeComputers()
    computersChanged()
  }

  func pauseComputer(_ id: String) {
    guard let computer = computers.first(where: { $0.id == id }) else {
      if id == homeID { leaveHome(forgetting: false) }
      return
    }
    if computer.facts.connected { computer.lastSeen = .now }
    save()
    cacheShells()
    changeRecord(id) { $0.paused = true }
    computer.paused = true
    stopComputer(computer)
    refreshSettingsComputers()
    refreshComputerMarks()
    mergeTerminals()
    mergeComputers()
    computersChanged()
  }

  func resumeComputer(_ id: String) {
    guard let computer = computers.first(where: { $0.id == id }) else { return }
    let routes = Self.usableRoutes(of: computer.destination, record(for: id), in: workspaceDefaults)
    guard !routes.isEmpty else {
      let base = self.routes(of: id).first ?? computer.destination.base
      askPlain(base, main) { [weak self] in
        guard let self else { return }
        PlainAddress.accept(base, in: workspaceDefaults)
        resumeComputer(id)
      }
      return
    }
    let peer = computer.destination, store = pairedSessionStore
    guard let connect = store.map({ store in { try Self.connectComputer(peer, routes, store) } }) ?? computer.connect else { return }
    changeRecord(id) { $0.paused = nil }
    addComputer(peer, paused: false, connect: connect)
  }

  func connectAgain(_ id: String) {
    let computer = computers.first { $0.id == id }
    guard id == homeID || computer != nil else { return }
    if let computer, computer.paused || computer.raw == nil { resumeComputer(id); return }
    if computer?.state == .needsPairing { workspace.addComputer(); return }
    guard let server = computer?.raw ?? workspace.server as? RemoteServer else { return }
    Task { await server.notify(.networkChanged) }
  }

  /// Drops the pairing on this Mac. Unsent drafts stay and return after pairing again.
  func forgetComputer(_ id: String) {
    guard let computer = computers.first(where: { $0.id == id }) else {
      if id == homeID { leaveHome(forgetting: true) }
      return
    }
    for app in [self] + children {
      let w = app.workspace
      for tab in w.tabs.ids {
        var tree = w.tabs.layouts[tab]
        for pane in tree?.leaves ?? [] where ComputerID.computer(pane.chatID) == id { tree = tree?.removing(pane) }
        if let tree { w.tabs.replace(tab, with: tree) } else { w.tabs.close(tab) }
      }
    }
    let raw = computer.raw, addresses = Set(routes(of: id) + [computer.destination.savedBase])
    routeStates[id] = nil
    stopComputer(computer)
    computers.removeAll { $0 === computer }
    pairedEnvironments.removeAll { $0.environmentID == id }
    workspace.pairedProjectShells[id] = nil
    workspace.seenChats.forget(id)
    shelf.forget(computer: id)
    LastScreen.forget(computer.destination)
    saveLastScreen()
    workspaceDefaults.removeObject(forKey: cacheKey(id))
    savedRecords.removeAll { $0.environmentID == id }
    if destination != nil { computerRecords = savedRecords }
    computersPaired?(pairedEnvironments)
    if runsInTheAppSandbox { refreshCommands() }
    let store = pairedSessionStore
    Task {
      try? await raw?.signOut()
      for base in addresses { try? await store?.save(nil, base: base, environmentID: id) }
    }
    refreshSettingsComputers()
    refreshComputerMarks()
    mergeTerminals()
    mergeComputers()
    save()
  }

  /// The window opens with one computer. When that one leaves, the next one takes its place.
  private func leaveHome(forgetting: Bool) {
    guard let destination, !destination.local,
      let next = computers.first(where: { $0.facts.connected }) ?? computers.first else { return }
    var saved = snapshot()
    saved = saved.opening(on: next.id, instead: homeID, keepingPrevious: !forgetting)
    let previousID = homeID
    let previousRoutes = routes(of: previousID)
    if forgetting {
      forgetHomeHistory(includingPeers: false)
      pairedEnvironments.removeAll { $0.environmentID == previousID }
      savedRecords.removeAll { $0.environmentID == previousID }
      computerRecords = savedRecords
      routeStates[previousID] = nil
    } else {
      changeRecord(previousID) { $0.paused = true }
    }
    computersPaired?(pairedEnvironments)
    if runsInTheAppSandbox { refreshCommands() }
    let store = pairedSessionStore, server = workspace.server as? RemoteServer
    Task { [weak self] in
      guard let self, let store, let key = try? await store.workspaceKey(next.destination),
        let data = try? saved.sealed(using: key) else { return }
      workspaceDefaults.set(data, forKey: next.destination.key)
      if forgetting {
        try? await server?.signOut()
        for base in previousRoutes { try? await store.save(nil, base: base, environmentID: previousID) }
      }
      changeRecord(next.id) { $0.importedDrafts = true }
      openHome?(next.destination)
    }
  }
}

extension Workspace {
  /// One sheet for every way to add a computer: found nearby, by code and address, or by pairing link.
  func addComputer(over other: NSWindow? = nil, closed: @escaping () -> Void = {}) {
    guard let window = other ?? window, window.attachedSheet == nil, pairingForm == nil else { return }
    let app = owner?.root
    let host = connected && permissions.contains("access:write") ? server as? any ProjectSettingsHost : nil
    let link: ((URL) -> Void)? = app?.pairedSessionStore == nil ? nil : { [weak self] url in self?.addComputer(url, over: window) }
    guard host != nil || link != nil else {
      report("Connect to a computer before adding another one.")
      return
    }
    let width = min(520, max(360, window.contentView?.bounds.width ?? 520))
    let form = PairingForm(s, language: p.language, link: link, width: width, hidesDetails: p.broadcastMode == true) { method, input in
      guard let host else { throw FoxClientError.disconnected }
      _ = try await host.projectSettingsRequest(method, input)
    }
    pairingForm = form
    form.present(on: window) { [weak self] in
      self?.pairingForm = nil
      if let host { Task { _ = try? await host.projectSettingsRequest("pairing.cancel", [:]) } }
      closed()
    }
    if let host { form.follow(host) }
  }

  private func addComputer(_ url: URL, over window: NSWindow) {
    guard let app = owner?.root else { return }
    let pair = { [weak self] in
      self?.report("Connecting…")
      Task {
        do {
          try await app.pairComputer(url)
          self?.report("")
        } catch { self?.report(error.localizedDescription) }
      }
    }
    guard let base = try? Destination.origin(url), !PlainAddress.accepted(base, in: app.workspaceDefaults) else {
      _ = pair()
      return
    }
    DispatchQueue.main.async {
      app.askPlain(base, window) {
        PlainAddress.accept(base, in: app.workspaceDefaults)
        _ = pair()
      }
    }
  }

  func computerMenu(_ id: String) -> NSMenu {
    let menu = NSMenu()
    menu.appearance = appearance
    menu.autoenablesItems = false
    guard let app = owner?.root else { return menu }
    let peer = app.computers.first { $0.id == id }
    let name = peer?.name ?? app.homeName
    if let peer {
      menu.chatAction(peer.label, enabled: false) {}
      menu.addItem(.separator())
    }
    menu.chatAction("New chat on " + name, enabled: mayOperate(peer.map { ComputerID.join($0.id, "chat") })) {
      [weak self] in self?.newChat(on: peer?.id)
    }
    menu.chatAction("Add project") { [weak self] in
      guard let self, let place = places.first(where: { $0.id == peer?.id }) else { return }
      showProjectPanel(place: place)
    }
    menu.chatAction("Rename…") { [weak self, weak app] in
      self?.prompt("Rename computer", "The name is only used on this Mac.", name) { app?.renameComputer(id, $0) }
    }
    if let peer, peer.paused || peer.state == .needsPairing {
      menu.chatAction(peer.paused ? "Connect" : "Pair again…") { [weak self, weak app] in
        if peer.paused { app?.resumeComputer(id) } else { self?.addComputer() }
      }
    }
    let mayLeave = peer != nil || app.destination?.local == false && !app.computers.isEmpty
    if mayLeave, peer?.paused != true {
      menu.chatAction("Disconnect") { [weak app] in app?.pauseComputer(id) }
    }
    if mayLeave {
      menu.chatAction("Remove…") { [weak self] in self?.confirmForget(id, name: name) }
    }
    return menu
  }

  func confirmForget(_ id: String, name: String, over other: NSWindow? = nil) {
    guard let window = other ?? window else { return }
    GeneralDialog.confirmation(s, title: NativeStrings.format("Remove %@?", name),
      message: NativeStrings.format("Its chats leave this window and stay on %@. Unsent drafts return when you pair again.", name),
      action: "Remove", destructive: true) { [weak self] in self?.owner?.root.forgetComputer(id) }
      .present(on: window)
  }

  func computersMenu() -> NSMenu {
    let menu = NSMenu()
    menu.appearance = appearance
    guard let app = owner?.root else { return menu }
    let rows = [(app.homeID, app.homeName, connected)]
      + app.computers.map { ($0.id, $0.name, $0.facts.connected) }
    for (id, name, connected) in rows {
      let item = NSMenuItem(title: name, action: nil, keyEquivalent: "")
      item.image = app.computerMarks[id == app.homeID ? "" : id]?.image(connected ? s.text : s.muted)
        ?? s.symbol("desktopcomputer")
      item.submenu = computerMenu(id)
      menu.addItem(item)
    }
    menu.addItem(.separator())
    menu.chatAction("Add computer…") { [weak self] in self?.addComputer() }
    return menu
  }
}
