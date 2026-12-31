import AppKit
import CryptoKit
import FoxKit

#if FOX_STORE
  let clientName = "FoxApp"
#else
  let clientName = "Fox"
#endif

@MainActor final class Application: NSObject {
  weak var parent: Application?
  weak var composerHome: Application?
  var composerPeers = [String: Application]()
  var children = [Application]()
  var restoredWindows = [SavedWorkspace]()
  let workspace: Workspace
  let main: NSWindow
  var preferences: NSWindow?
  private var quickTerminal: QuickTerminal?
  var firstRun: FirstRunPage?
  #if !FOX_STORE
    var phoneNetworkURL: (() -> URL?)?
    var allowPhoneNetwork: (() async throws -> Void)?
  #endif
  private var pendingFirstRun: FirstRunProgress?
  @objc private func rememberComposerActivity() {
    guard NSApp.keyWindow === main else { return }
    workspace.awayLastActive = .now
    scheduleSave()
  }

  @objc private func resumePermissionStatus() {
    if main.isVisible { workspace.becameActiveForComposer() }
    #if !FOX_STORE
      firstRun?.checkPermissions()
    #endif
  }
  func offerFirstRun(upgraded: Bool = false) {
    let progress = FirstRunProgress(.standard)
    if upgraded && !progress.hasRecord { progress.finish() }
    guard !progress.isComplete else { return }
    if progress.hasRecord { showFirstRun(progress: progress) }
    else if workspace.hasShell && !workspace.shell.stale {
      openFirstRunIfFresh(progress, shell: workspace.shell)
    } else {
      pendingFirstRun = progress
    }
  }
  private func openFirstRunIfFresh(_ progress: FirstRunProgress, shell: ShellState) {
    pendingFirstRun = nil
    if progress.shouldOpen(for: shell) {
      progress.move(to: .look)
      showFirstRun(progress: progress)
    } else {
      progress.finish()
    }
  }
  func showFirstRun(progress: FirstRunProgress? = nil) {
    pendingFirstRun = nil
    if firstRun != nil { main.makeKeyAndOrderFront(nil); return }
    let state = progress ?? FirstRunProgress(.standard)
    if progress == nil { state.project = nil; state.move(to: .look) }
    preferences?.close()
    let page = FirstRunPage(self, progress: state)
    firstRun = page
    main.contentView = page
    main.tintTitleBar(workspace.s.canvas)
    main.makeKeyAndOrderFront(nil)
  }
  func showAgentOnboarding() {
    let progress = FirstRunProgress(.standard)
    progress.project = nil
    progress.move(to: .agents)
    showFirstRun(progress: progress)
  }

  func closeFirstRun(project: String?) {
    #if !FOX_STORE
      localSetup?.leaveFirstRunAgents()
    #endif
    firstRun = nil
    main.contentView = workspace
    if project != nil || workspace.focused?.draft.newChat == nil { workspace.newChat(project) }
    else { workspace.focus(workspace.selected) }
    refreshProviders()
    save()
  }

  var recentPaletteChats: [String: Date] = [:]
  var archivedPaletteChats: [String: String] = [:]
  var shellTask: Task<Void, Never>?
  var terminalTask: Task<Void, Never>?
  deinit {
    terminalTask?.cancel()
    shellTask?.cancel()
    saveTask?.cancel()
    DistributedNotificationCenter.default().removeObserver(self)
  }
  let workspaceKey: SymmetricKey?
  let destination: Destination?
  var disconnect: (() -> Void)?
  #if !FOX_STORE
    let paletteForwards = PalettePortForwards()
    let snapshots = NativeSnapshots()
    var localSetup: EngineSetup?
    private var hasTerminalList = false
    var persistImportedDrafts: (() -> Void)?
    var updateStarted: (() -> Void)?
    var canRestartForUpdate: Bool {
      workspace.connected && workspace.hasShell && !workspace.shell.stale && hasTerminalList
        && !workspace.shell.chats.contains { $0.status == .working || $0.activeRunID != nil }
        && workspace.terminals.allSatisfy { $0.hasRunningSubprocess == false }
        && workspace.pendingChats.isEmpty
        && workspace.drafts.values.allSatisfy { !$0.sending && $0.loadingFiles == 0 }
    }

    private func showRecoveredDrafts() {
      let form = SettingsForm(title: "Recovered drafts", verb: "Done")
      for (index, draft) in workspace.recoveredDrafts.enumerated() {
        let files = draft.files.map(\.name).joined(separator: ", ")
        let label = files.isEmpty ? "Draft \(index + 1)" : "Draft \(index + 1) (\(files))"
        form.multiline(label, value: draft.text).isEditable = false
      }
      form.present(on: main) { nil }
    }

    func refreshUpdate() {
      let update = workspace.updater?.state
      if case .ready = update { workspace.readyUpdate = true }
      else { workspace.readyUpdate = false }
      if let settings = preferences?.contentView as? Settings, settings.page == .about {
        settings.render()
      }
    }
  #endif
  #if FOX_STORE
    var signedOut: (() -> Void)?
  #endif
  var saveTask: Task<Void, Never>?
  init(
    server: any FoxServer, live: Bool = true, window: NSWindow? = nil,
    destination: Destination? = nil, workspaceKey: SymmetricKey? = nil
  ) {
    let defaults = UserDefaults.standard
    let decoder = JSONDecoder()
    let p =
      live
      ? defaults.data(forKey: "appearance").flatMap {
        try? decoder.decode(Preferences.self, from: $0)
      } ?? Preferences() : Preferences()
    self.destination = destination
    self.workspaceKey = workspaceKey
    workspace = Workspace(server, p, Tabs(), live: live)
    if let destination {
      workspace.p.origin = destination.base.absoluteString
      if let workspaceKey, let data = defaults.data(forKey: destination.key) {
        if let saved = try? SavedWorkspace.open(data, using: workspaceKey) {
          saved.restore(workspace)
          restoredWindows = saved.windows ?? []
        }
      }
    }
    main =
      window
      ?? NSWindow(
        contentRect: NSRect(x: 0, y: 0, width: 1230, height: 820),
        styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered,
        defer: false
      )
    super.init()
    workspace.owner = self
    main.delegate = self
    main.isReleasedWhenClosed = false
    main.contentMinSize = NSSize(width: 500, height: 530)
    main.contentView = workspace
    main.collectionBehavior.insert(.fullScreenPrimary)
    if main.styleMask.contains(.titled) {
      main.styleMask.insert(.fullSizeContentView)
      main.titleVisibility = .hidden
      main.titlebarAppearsTransparent = true
      main.titlebarSeparatorStyle = .none
    }
    main.title = clientName
    workspace.commands = catalog()
    workspace.changed = { [weak self] in
      guard let self else { return }
      scheduleSave()
      main.title = workspace.selected.map(workspace.paneTitle) ?? clientName

    }
    applyChromeAppearance()
  }
  private var watchingAppearance = false
  func applyChromeAppearance(refreshSettings: Bool = true) {
    let appearance = workspace.appearance
    main.appearance = appearance
    if watchingAppearance, NSApp.appearance?.name != appearance?.name {
      NSApp.appearance = appearance
    }
    main.attachedSheet?.appearanceSource = main
    for child in main.childWindows ?? [] { child.appearanceSource = main }
    preferences?.appearanceSource = main
    preferences?.attachedSheet?.appearanceSource = preferences
    let settings = preferences?.contentView as? Settings
    #if !FOX_STORE
      localSetup?.applyAppearance(workspace.s)
      settings?.remoteSetup?.applyAppearance(workspace.s)
    #endif
    firstRun?.updateAppearance(workspace.s)
    if refreshSettings { settings?.render() }
  }
  private var quickEntry: QuickEntry?
  var quick: QuickEntry {
    if let quickEntry { return quickEntry }
    let entry = QuickEntry()
    entry.panel.appearanceSource = root.main
    quickEntry = entry
    return entry
  }
  func closeQuickEntry() {
    quickEntry?.configure(nil, enabled: false)
    quickEntry?.panel.close()
    quickEntry = nil
  }
  let attention = Attention()
  func start(hidden: Bool = false) {
    if workspace.live, parent == nil {
      watchingAppearance = true
      applyChromeAppearance()
      DistributedNotificationCenter.default().addObserver(
        self, selector: #selector(appearanceChanged), name: .init("AppleInterfaceThemeChangedNotification"),
        object: nil, suspensionBehavior: .deliverImmediately)
    }
    NotificationCenter.default.addObserver(
      self, selector: #selector(resumePermissionStatus),
      name: NSApplication.didBecomeActiveNotification, object: nil)
    if !hidden {
      workspace.becameActiveForComposer()
      NotificationCenter.default.addObserver(self, selector: #selector(rememberComposerActivity),
        name: NSApplication.willResignActiveNotification, object: nil)
      attention.start(self)
      if workspace.p.quick == true { quick.configure(self, enabled: true) }
    }
    main.setContentSize(NSSize(width: 1230, height: 820))
    installMenus()
    main.center()
    #if !FOX_STORE
      if workspace.p.restore { main.setFrameUsingName("FoxWorkspace") }
    #endif
    main.setFrameAutosaveName("FoxWorkspace")
    let center = NSWorkspace.shared.notificationCenter
    center.addObserver(
      self, selector: #selector(sleeping), name: NSWorkspace.willSleepNotification, object: nil)
    center.addObserver(
      self, selector: #selector(awake), name: NSWorkspace.didWakeNotification, object: nil)
    center.addObserver(
      self, selector: #selector(accessibilityChanged),
      name: NSWorkspace.accessibilityDisplayOptionsDidChangeNotification, object: nil)
    if let remote = workspace.server as? RemoteServer {
      Task { [weak workspace] in workspace?.scratchRoot = try? await remote.scratchWorkspaceRoot() }
    }
    shellTask = Task { [weak workspace, weak attention, weak self] in
      guard let server = workspace?.server else { return }
      do {
        for try await shell in server.shell() {
          guard !Task.isCancelled else { return }
          workspace?.update(shell)
          if let self {
            if let pendingFirstRun, !shell.stale { openFirstRunIfFresh(pendingFirstRun, shell: shell) }
            #if !FOX_STORE
              if persistImportedDrafts != nil { save() }
              if !shell.stale {
                updateStarted?()
                updateStarted = nil
              }
            #endif
            children.forEach(sync)
            for saved in restoredWindows { spawn(saved, nil) }
            restoredWindows = []
          }
          attention?.refresh()
        }
      } catch { if workspace?.connected == true { workspace?.report(error.localizedDescription) } }
    }
    terminalTask = Task { [weak workspace, weak self] in
      guard let server = workspace?.server else { return }
      do {
        for try await info in server.terminals() {
          workspace?.terminals = info
          self?.children.forEach { $0.workspace.terminals = info }
          #if !FOX_STORE
            self?.hasTerminalList = true
          #endif
        }
      } catch {
        #if !FOX_STORE
          self?.hasTerminalList = false
        #endif
        workspace?.terminals = []
        self?.children.forEach { $0.workspace.terminals = [] }
      }
    }
  }
  @objc private func sleeping() {
    save()
    if let server = workspace.server as? RemoteServer { Task { await server.notify(.sleep) } }
  }
  @objc private func awake() {
    if let server = workspace.server as? RemoteServer { Task { await server.notify(.wake) } }
  }
  @objc private func accessibilityChanged() {
    for app in [self] + children { app.workspace.apply(app.workspace.p) }
  }
  @objc func appearanceChanged() {
    for app in [self] + children where app.workspace.p.mode == .system {
      app.workspace.apply(app.workspace.p)
    }
  }
  func refreshProviders() {
    Task { [weak workspace] in
      guard let workspace else { return }
      do {
        if let remote = workspace.server as? RemoteServer {
          let session = workspace.serverInfo?.sessionID
          let config = try await remote.workspaceProviderConfiguration()
          guard workspace.connected, workspace.serverInfo?.sessionID == session else { return }
          workspace.providers = config.providers
          workspace.launchSettings = config.settings
        } else {
          workspace.providers = try await workspace.server.providers()
        }
        if let owner = workspace.owner { owner.children.forEach(owner.sync) }
        if workspace.hasShell { workspace.displayTab() }
      } catch { workspace.report(error.localizedDescription) }
    }
  }
  var machine = "Server"
  func connection(_ state: ConnectionState) {
    let w = workspace
    if case .ready(let info) = state {
      workspace.serverInfo = info
      if let remote = w.server as? RemoteServer, info.permissions.contains("orchestration:operate") {
        Task { [weak w] in w?.canStoreComposerSecret = (try? await remote.composerSecretAvailability()) == true }
      } else {
        w.canStoreComposerSecret = false
      }
      w.connected = true
      w.permissions = info.permissions
      if let remote = w.server as? RemoteServer {
        Task { [weak w] in
          guard let capabilities = try? await remote.workspaceCapabilities(), w?.connected == true,
            w?.serverInfo?.sessionID == info.sessionID
          else { return }
          w?.workspaceCapabilities = capabilities
          w?.needsLayout = true
        }
      }
      #if FOX_STORE
        machine = info.name
      #else
        machine =
          ["localhost", "127.0.0.1", "::1"].contains(destination?.base.host ?? "")
          ? (Host.current().localizedName ?? info.name) : info.name
      #endif
      w.status.stringValue = machine + " (Connected)"
      w.status.toolTip = info.name + " " + info.version
      w.report("")
      refreshProviders()
    } else {
      w.connected = false
      #if !FOX_STORE
        hasTerminalList = false
        paletteForwards.stopAll()
      #endif
      w.permissions.removeAll()
      w.workspaceCapabilities = nil
      w.launchSettings = nil
      w.status.stringValue = machine + " (Offline)"
      switch state {
      case .connecting: if w.warning.isEmpty { w.report("Connecting…") }
      case .waiting: w.report("Connection lost. Retrying… Your drafts are saved.")
      case .needsPairing: w.report("Pair again from File → Connect to Server…")
      case .failed(let message): w.report(message)
      case .ready: break
      }
    }
    attention.refresh()
    children.forEach(sync)
    for host in w.panes.values { (host.content as? Conversation)?.online = w.connected }
  }
  func scheduleSave() {
    if let parent {
      parent.scheduleSave()
      return
    }
    guard destination != nil else { return }
    saveTask?.cancel()
    saveTask = Task { [weak self] in
      do { try await Task.sleep(for: .milliseconds(350)) } catch { return }
      self?.save()
    }
  }
  func save() {
    guard let destination else { return }
    let defaults = UserDefaults.standard
    defaults.set(try? JSONEncoder().encode(workspace.p), forKey: "appearance")
    guard workspace.hasShell else { return }
    var saved = SavedWorkspace(workspace)
    for child in children {
      saved.drafts.merge(SavedWorkspace(child.workspace).drafts) { original, _ in original }
    }
    let windows = children.compactMap { child -> SavedWorkspace? in
      var result = SavedWorkspace(child.workspace)
      guard workspace.p.restore || !result.tabs.ids.isEmpty else { return nil }
      result.drafts = [:]
      result.frame = child.main.frameDescriptor
      return result
    }
    saved.windows = windows.isEmpty ? nil : windows
    if let workspaceKey, let data = try? saved.sealed(using: workspaceKey) {
      defaults.set(data, forKey: destination.key)
      #if !FOX_STORE
        persistImportedDrafts?()
        persistImportedDrafts = nil
      #endif
    }
  }
  func showSettings() { openSettings() }

  func openSettings(_ page: Settings.Page? = nil, target: String? = nil, project: String? = nil) {
    if preferences == nil {
      let window = NSWindow(
        contentRect: NSRect(x: 0, y: 0, width: 570, height: 275),
        styleMask: [.titled, .closable], backing: .buffered, defer: false)
      window.appearanceSource = main
      window.title = "Settings"
      window.isReleasedWhenClosed = false
      window.center()
      preferences = window
    }
    let settings = preferences?.contentView as? Settings ?? Settings(workspace)
    if let page {
      #if !FOX_STORE
        if let project { settings.projectSelection = project }
      #endif
      settings.select(page, target: target)
    } else if preferences?.contentView === settings, preferences?.isVisible == false {
      settings.render()
    }
    if preferences?.contentView !== settings { preferences?.contentView = settings }
    preferences?.makeKeyAndOrderFront(nil)
  }
  @objc func command(_ item: NSMenuItem) {
    let command = workspace.commands[item.tag]
    command.run()
    if command.title == "Confirm Terminal Close" { item.state = workspace.tabs.confirmTerminalClose ? .on : .off }
    if command.title == "Confirm Terminal Paste" { item.state = workspace.tabs.confirmTerminalPaste ? .on : .off }
  }
  func installMenus() {
    #if !FOX_STORE
      root.snapshots.configure(root)
    #endif
    let bar = NSMenu()
    func menu(_ title: String) -> NSMenu {
      let displayedTitle = NativeStrings.text(title)
      let m = NSMenu(title: displayedTitle)
      bar.addItem(withTitle: displayedTitle, action: nil, keyEquivalent: "").submenu = m
      for (index, c) in workspace.commands.enumerated() where c.group == title {
        let item = m.addItem(
          withTitle: NativeStrings.text(c.title), action: #selector(command(_:)), keyEquivalent: c.menuKey)
        item.keyEquivalentModifierMask = c.flags
        item.target = self
        item.tag = index
        if c.title == "Confirm Terminal Close" { item.state = workspace.tabs.confirmTerminalClose ? .on : .off }
        if c.title == "Confirm Terminal Paste" { item.state = workspace.tabs.confirmTerminalPaste ? .on : .off }
      }
      return m
    }
    let app = menu(clientName)
    let services = NSMenu(title: "Services")
    app.addItem(withTitle: "Services", action: nil, keyEquivalent: "").submenu = services
    NSApp.servicesMenu = services
    app.addItem(.separator())
    app.addItem(
      withTitle: "Hide \(clientName)", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h"
    )
    app.addItem(
      withTitle: "Quit \(clientName)", action: #selector(NSApplication.terminate(_:)),
      keyEquivalent: "q")
    _ = menu("File")
    let edit = menu("Edit")
    for (title, key, action) in [
      ("Undo", "z", "undo:"), ("Redo", "Z", "redo:"), ("Cut", "x", "cut:"), ("Copy", "c", "copy:"),
      ("Paste", "v", "paste:"), ("Select All", "a", "selectAll:"),
    ] {
      edit.addItem(withTitle: title, action: NSSelectorFromString(action), keyEquivalent: key)
    }
    for group in ["View", "Chat", "Tab", "Pane", "Terminal"] { _ = menu(group) }
    let windows = menu("Window")
    windows.addItem(
      withTitle: "Enter Full Screen", action: #selector(NSWindow.toggleFullScreen(_:)),
      keyEquivalent: "f"
    ).keyEquivalentModifierMask = [.command, .control]
    windows.addItem(
      withTitle: "Minimize", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
    windows.addItem(
      withTitle: "Zoom", action: #selector(NSWindow.performZoom(_:)), keyEquivalent: "")
    NSApp.helpMenu = menu("Help")
    NSApp.windowsMenu = windows
    NSApp.mainMenu = bar
  }
  func toggleQuickTerminal(from workspace: Workspace) {
    if let quickTerminal, quickTerminal.presented {
      quickTerminal.close()
    } else {
      let panel = quickTerminal ?? QuickTerminal(workspace.s)
      quickTerminal = panel
      panel.open(from: workspace)
    }
  }

  func catalog() -> [Command] {
    var items = [Command]()
    func add(
      _ group: String, _ title: String, _ key: String = "",
      _ flags: NSEvent.ModifierFlags = .command,
      _ action: @escaping (Application, Workspace) -> Void
    ) {
      items.append(
        Command(group, title, key, flags) { [weak self] in
          guard let self else { return }
          action(self, self.workspace)
        })
    }
    add("Tab", "Move Tab to New Window") { a, w in if let tab = w.tabs.active { a.detach(tab, nil) }
    }
    add("Pane", "Move Pane to New Tab", "t", [.control, .option, .command]) { _, w in
      if let tab = w.tabs.active { w.separate(tab, w.selected) }
    }
    add("Pane", "Move Pane to New Window") { a, w in
      if let tab = w.tabs.active { a.detach(tab, w.selected) }
    }
    add("View", "Changes or Split Terminal", "d") { _, w in
      if w.terminal != nil { w.addTerminal() } else { w.toggleChanges() }
    }
    add("View", "Changes") { _, w in w.toggleChanges() }
    for scope in ChangesScope.allCases {
      add("View", "Changes: " + scope.rawValue) { _, w in
        if w.inspector?.showingChanges != true { w.inspectChanges() }
        if let panel = w.inspector {
          panel.scopeControl.selectItem(withTitle: scope.rawValue)
          panel.setScope(scope)
        }
      }
    }
    add("View", "Changes Actions…") { _, w in
      w.inspector?.showChangesCommands()
    }
    add("View", "Unified Diff") { _, w in
      if w.inspector?.showingChanges == true { w.inspector?.setSideBySide(false) }
    }
    add("View", "Side-by-Side Diff") { _, w in
      if w.inspector?.showingChanges == true { w.inspector?.setSideBySide(true) }
    }
    add("View", "Files") { _, w in w.inspectFiles() }
    add("File", "Open Inspected File in Editor") { _, w in w.openInspectedFile() }
    add("File", "Find File…", "p") { _, w in if w.terminal == nil { w.findProjectFile() } }
    add("View", "Search Project…", "f", [.command, .shift]) { _, w in
      if w.terminal == nil { w.findProjectFile(contents: true) }
    }
    add("View", "FoxDB") { _, w in w.inspectDatabase() }
    add(clientName, "Settings…", ",") { a, _ in a.root.showSettings() }
    add("File", "Connect to Server…") { a, _ in a.disconnect?() }
    add("File", "Sign Out") { a, w in
      guard let server = w.server as? RemoteServer else { return }
      Task {
        do {
          try await server.signOut()
          #if FOX_STORE
            a.root.signedOut?()
          #else
            UserDefaults.standard.removeObject(forKey: "destination")
          #endif
          a.disconnect?()
        } catch { w.report(error.localizedDescription) }
      }
    }
    #if !FOX_STORE
      add("Chat", "Allow Computer Control…") { a, _ in a.root.localSetup?.allowComputerControl() }
      add("Chat", "Turn Off Computer Control") { a, _ in a.root.localSetup?.disableComputerControl() }
      add("Chat", "Stop Computer Control") { a, _ in a.root.localSetup?.stopComputerControl() }
    #endif
    add("File", "Quick Entry…") { a, _ in
      a.root.quick.app = a.root
      a.root.quick.show(a.workspace.selected?.chatID)
    }
    add("File", "Open in Favorite Editor", "o", [.command, .option]) { _, w in
      w.focused?.openFavoriteDraftEditor()
    }
    add("File", "Open Prompt Link…") { _, w in w.askForDraftLink() }
    add("Chat", "Start triage") { _, w in w.startTriageDraft() }
    add("File", "New Chat…", "n") { _, w in
      w.newChat()
    }
    #if !FOX_STORE
      if !root.workspace.recoveredDrafts.isEmpty {
        add("File", "Recovered Drafts…") { app, _ in app.root.showRecoveredDrafts() }
      }
    #endif
    add("File", "Add Project…") { _, w in w.addProject() }
    add("Chat", "Stop Agent Group…") { _, w in if let id = w.selected?.chatID { w.stopGroup(id) } }
    add("Chat", "Rename Chat…") { _, w in
      if let chat = w.shell.chats.first(where: { $0.id == w.selected?.chatID }) { w.rename(chat) }
    }
    add("Chat", "Archive Chat") { _, w in
      w.performSidebarAction("Archive", chats: w.sidebarActionChats)
    }
    for action in ["Mark as Read", "New Group…", "Add to Group…", "Remove from Group",
      "Snooze…", "Wake", "Unsettle", "Delete…"]
    {
      add("Chat", action) { _, w in w.performSidebarAction(action, chats: w.sidebarActionChats) }
    }
    add("Chat", "Settle", "s", [.shift, .command]) { _, w in
      w.performSidebarAction("Settle", chats: w.sidebarActionChats)
    }
    for action in ["Rename Group…", "Dissolve Group"] {
      add("Chat", action) { _, w in
        guard let group = w.sidebarActionChats.first?.namedGroup else { return }
        w.performSidebarAction(action, chats: w.shell.chats.filter { $0.namedGroup?.id == group.id }, group: group)
      }
    }
    add("Chat", "Restore Last Archived Chat") { _, w in w.restoreLast() }
    add("Pane", "Codex Terminal") { _, w in w.addTerminal(agent: .codex) }
    add("Pane", "Claude Code Terminal") { _, w in w.addTerminal(agent: .claude) }
    add("File", "New Tab", "t") { _, w in w.newChat() }
    add("File", "Close Tab", "w") { a, w in
      if NSApp.currentEvent?.isARepeat == true { return }
      if let key = NSApp.keyWindow, key !== a.main {
        key.performClose(nil)
      } else if w.palette != nil {
        w.hidePalette()
      } else if w.overlay {
        w.toggleSidebar()
      } else if w.terminal == nil, let inspector = w.inspector {
        inspector.dismiss()
      } else if let zoom = w.effectiveZoom {
        w.toggleZoom(zoom)
      } else if w.terminal != nil, w.leaves.count > 1, let key = w.selected {
        w.closePane(key)

      } else if let id = w.tabs.active {
        w.close(id)
      } else {
        a.main.close()
      }
    }
    add("File", "Close Window", "w", [.shift, .command]) { _, _ in NSApp.keyWindow?.close() }
    add("Edit", "Find…", "f") { _, w in
      if let browser = w.focusedBrowser {
        browser.showFind()
      } else if let key = w.selected, w.terminal != nil {
        w.panes[key]?.search(true)
      } else {
        w.focused?.showFind()
      }
    }
    add("Edit", "Find Next", "g") { _, w in w.stepFind(1) }
    add("Edit", "Find Previous", "g", [.command, .shift]) { _, w in w.stepFind(-1) }
    add("File", "Reopen Closed Tab", "t", [.command, .shift]) { _, w in w.reopenClosedTab() }
    add("Terminal", "Clear Screen", "l", [.control]) { _, w in w.terminal?.clearScreen(nil) }
    add("Terminal", "Clear History", "k") { _, w in
      if let terminal = w.terminal { terminal.clearHistory(nil) } else { w.showPalette() }
    }
    add("Terminal", "Clear Terminal Search") { _, w in
      if let key = w.selected { w.panes[key]?.search(false) }
    }
    add("Terminal", "Terminal Copy Mode") { _, w in w.terminal?.enterCopyMode(nil) }
    #if !FOX_STORE
      add("Terminal", "Terminal Layouts…") { _, w in w.showTerminalLayouts() }
    #endif
    add("Terminal", "Rename Terminal…") { _, w in
      if let pane = w.selected { w.panes[pane]?.renameTerminal() }
    }

    add("View", "Command Palette…", "p", [.command, .shift]) { _, w in w.showPalette() }
    add("View", "Search…") { a, w in
      a.main.makeKeyAndOrderFront(nil)
      w.showPalette()
    }
    add("View", "Toggle Sidebar", "b") { _, w in w.toggleSidebar() }
    for (title, key, step) in [
      ("Larger Text", "=", 1), ("Smaller Text", "-", -1), ("Actual Size", "0", 0),
    ] {
      add("View", title, key) { _, w in
        if let terminal = w.terminal {
          var value = w.p
          value.terminalFontSize = step == 0 ? 14 : min(32, max(9, terminal.fontSize + step))
          #if FOX_STORE
            w.apply(value)
          #else
            w.applySettings(value)
          #endif
          return
        }
        if let browser = w.focusedBrowser { browser.zoomPage(step); return }
        var value = w.p
        value.size = step == 0 ? 15 : min(22, max(12, value.size + step))
        w.apply(value)
      }
    }
    add("View", "Focus Sidebar", "1", [.control, .command]) { a, w in
      w.tabs.sidebar = true
      w.overlay = w.compact
      w.needsLayout = true
      w.layoutSubtreeIfNeeded()
      if w.rail.isHidden { w.showPalette() } else { a.main.makeFirstResponder(w.sidebar.table) }
    }
    add("View", "Widen Sidebar") { _, w in
      w.tabs.sideWidth = min(380, w.tabs.sideWidth + 20)
      w.needsLayout = true
    }
    add("View", "Narrow Sidebar") { _, w in
      w.tabs.sideWidth = max(195, w.tabs.sideWidth - 20)
      w.needsLayout = true
    }
    add("Chat", "Next Chat Needing Attention", ";") { _, w in
      if let next = w.shell.chats.first(where: { $0.status == .needsYou && $0.id != w.current?.id })
      {
        w.open(next.id)
      }
    }
    for n in 1...9 {
      add("Tab", "Select Tab \(n)", String(n)) { _, w in
        w.selectTabNumber(n)
      }
    }
    add("Chat", "Focus Composer", "l") { a, w in
      if let browser = w.focusedBrowser { a.main.makeFirstResponder(browser.address) }
      else { a.main.makeFirstResponder(w.focused?.editor) }
    }
    add("Chat", "First Message", String(UnicodeScalar(NSUpArrowFunctionKey)!).lowercased()) {
      _, w in w.focused?.transcript.scrollToStart()
    }
    add("Chat", "Latest Message", String(UnicodeScalar(NSDownArrowFunctionKey)!).lowercased()) {
      _, w in w.focused?.transcript.scrollToEnd()
    }
    add("Chat", "Attach Files…", "o") { _, w in w.focused?.pick() }
    add("Chat", "Remove Attachments") { _, w in w.focused?.clearFiles() }
    add("Chat", "Choose Agent") { _, w in w.focused?.showModelMenu() }
    add("Chat", "Choose Model", "m", [.shift, .command]) { _, w in
      w.focused?.showModelMenu()
    }
    add("Chat", "Send", "\r") { _, w in w.focused?.submit() }
    add("Chat", "Queue Message") { _, w in w.focused?.submit(queue: true) }
    add("Chat", "Edit Queued Message…", String(UnicodeScalar(NSUpArrowFunctionKey)!), [.option]) {
      _, w in w.focused?.editQueue()
    }
    add("Chat", "Steer Message", "\r", [.control]) { _, w in
      if let chat = w.focused, !chat.steerDraft(), chat.draft.text.isEmpty { chat.steerQueue() }
    }
    add("Chat", "Steer Queued Message or Zoom Terminal", "\r", [.command, .shift]) { _, w in
      if w.terminal != nil { w.toggleZoom(w.selected) } else { w.focused?.steerQueue() }
    }
    add("Chat", "Steer Queued Message") { _, w in w.focused?.steerQueue() }
    add("Chat", "Stop Run", "\u{1b}", []) { _, w in _ = w.handleEscape() }
    add("Chat", "Mark as Unread") { _, w in
      if let chat = w.focused { w.markUnread(chat.id) }
    }
    add("Chat", "Copy Message") { _, w in w.focused?.transcript.copyFocusedMessage() }
    add("Chat", "Open Worker Request") { _, w in w.focused?.workerApprovals.openFirst() }
    add("Chat", "Resume Chat") { _, w in w.focused?.resume() }
    add("Chat", "Previous Prompt") { _, w in _ = w.focused?.navigateHistory(-1) }
    add("Chat", "Next Prompt") { _, w in _ = w.focused?.navigateHistory(1) }
    add("Chat", "Show Suggestions") { _, w in w.focused?.updateSuggestions(force: true) }
    add("Chat", "Stop", ".") { _, w in w.focused?.stopRun() }
    for direction in [-1, 1] {
      let key = direction < 0 ? "[" : "]"
      add("Tab", direction < 0 ? "Previous Tab" : "Next Tab", key, [.shift, .command]) { _, w in
        w.cycleTab(direction)
      }
      let move: TabAction = direction < 0 ? .moveLeft : .moveRight
      let shortcut = Binding.moveTab(direction)
      add("Tab", move.title, shortcut.key, NSEvent.ModifierFlags(rawValue: shortcut.flags)) {
        _, w in
        if let id = w.tabs.active { w.perform(move, on: id) }
      }
      add(
        "Pane", direction < 0 ? "Shrink Focused Pane" : "Expand Focused Pane", key, [.option, .command]
      ) { _, w in
        guard let pane = w.selected else { return }
        w.sizePanes { $0.resizing(pane, by: CGFloat(direction) * 0.05) }
      }
    }
    add("Pane", "Swap with Next Pane", "x", [.control, .option, .command]) { _, w in
      guard let tree = w.tabs.layout, tree.leaves.count > 1,
        let pane = w.selected, let index = tree.leaves.firstIndex(of: pane)
      else { return }
      w.arrangePanes(tree.swapping(pane, tree.leaves[(index + 1) % tree.leaves.count]))
    }
    for (name, arrow, side): (String, Int, PaneDrop) in [
      ("Left", NSLeftArrowFunctionKey, .left), ("Right", NSRightArrowFunctionKey, .right),
      ("Top", NSUpArrowFunctionKey, .top), ("Bottom", NSDownArrowFunctionKey, .bottom),
    ] {
      add("Pane", "Move Pane to " + name, String(UnicodeScalar(arrow)!), [.control, .option, .command]) {
        _, w in
        guard let pane = w.selected, let rest = w.tabs.layout?.removing(pane) else { return }
        w.arrangePanes(side.splitting(.pane(pane), beside: rest))
      }
    }
    add("Pane", "Equalize Pane Sizes", "=", [.control, .option, .command]) { _, w in
      w.sizePanes { $0.equalized() }
    }
    for action: TabAction in [.rename, .unread, .mute, .closeOthers, .closeRight, .closeUnused] {
      add("Tab", action.title) { _, w in
        if let id = w.tabs.active { w.perform(action, on: id) }
      }
    }
    for surface in WorkspaceSplitSurface.allCases {
      add("Pane", "Pin " + surface.rawValue + " to Toolbar") { _, w in
        w.tabs.pinnedWorkspaceSurface = surface
        w.needsLayout = true
        w.changed?()
      }
    }
    add("Pane", "Unpin Split Shortcut") { _, w in
      w.tabs.pinnedWorkspaceSurface = nil
      w.needsLayout = true
      w.changed?()
    }
    add("Pane", "Split…", "\\") { _, w in w.showPalette(panes: true) }
    add("Pane", "Split with Terminal") { _, w in w.addTerminal() }
    add("Pane", "Split Down", "d", [.shift, .command]) { _, w in w.addTerminal(down: true) }
    add("Pane", "New Terminal Tab", "t", [.option, .command]) { _, w in w.addTerminal(tab: true) }
    add("Pane", "Quick Terminal", "j", [.control, .option, .command]) { a, w in
      a.root.toggleQuickTerminal(from: w)
    }
    add("Pane", "Confirm Terminal Close") { _, w in
      w.tabs.confirmTerminalClose.toggle()
      w.changed?()
    }
    add("Pane", "Confirm Terminal Paste") { _, w in
      w.tabs.confirmTerminalPaste.toggle()
      w.changed?()
    }
    add("Pane", "Toggle Terminal", "j") { _, w in w.toggleWorkspaceSplit(.terminal) }
    add("Pane", "Zoom Pane", "z", [.control, .option, .command]) { _, w in w.toggleZoom(w.selected) }
    #if !FOX_STORE
      add("Pane", "Split with Browser", "j", [.shift, .command]) { _, w in w.showBrowser() }
    #endif
    for step in [-1, 1] {
      add(
        "Pane", step == 1 ? "Next Pane" : "Previous Pane", String(UnicodeScalar(NSF6FunctionKey)!),
        step == 1 ? [] : [.shift]
      ) { _, w in w.cycle(step) }
    }
    #if !FOX_STORE
      add("Pane", "Focus Web Address", "l", [.command, .option]) { _, w in
        if w.selected?.isBrowser == true {
          w.focus(w.selected)
        } else if let browser = w.leaves.first(where: \.isBrowser) {
          w.focus(browser)
        }
      }
      add("Pane", "Reload Preview", "r") { _, w in
        if let key = w.selected { (w.panes[key]?.content as? Browser)?.page?.reload() }
      }
      add("Pane", "Back in Browser", "[") { _, w in w.focusedBrowser?.back.performClick(nil) }
      add("Pane", "Forward in Browser", "]") { _, w in w.focusedBrowser?.forward.performClick(nil) }

    #else
      add(clientName, "Privacy Policy…") { _, _ in StoreWelcome.privacy() }
      if root.destination == nil { items.removeAll { $0.title == "Sign Out" } }
    #endif
    add("Help", "Set Up Fox…") { a, _ in a.root.showFirstRun() }
    add("Pane", "Close Split", "w", [.option, .command]) { _, w in w.showPanel(nil) }
    return items.map { c in
      guard let b = workspace.p.shortcuts?[c.title] else { return c }
      return Command(c.group, c.title, b.key, .init(rawValue: b.flags), c.run)
    }
  }
}
