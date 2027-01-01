import AppKit
import CryptoKit
import FoxKit

#if FOX_STORE
  let clientName = "Fox-App"
#else
  let clientName = "Fox"
#endif

@MainActor final class Application: NSObject {
  weak var parent: Application?
  var computers = [Computer]()
  var savedRecords = [ComputerRecord]()
  var computerMarks = [String: SidebarComputerMark]()
  var homeShell: ShellState? {
    didSet { if homeShell?.stale == false { homeLastSeen = .now } }
  }
  private(set) var homeLastSeen: Date?
  var homeTerminals = [TerminalInfo]()
  var mergeTask: Task<Void, Never>?
  var cacheTask: Task<Void, Never>?
  var discardsHomeHistory = false
  var lastMerge = ContinuousClock.now - .seconds(1)
  /// The window can open before its first computer answers.
  var waitsForHome = false
  var computersPaired: (([Destination]) -> Void)?
  var openHome: ((Destination) -> Void)?
  var children = [Application]()
  var restoredWindows = [SavedWorkspace]()
  var connectJoinNotices = ConnectJoinNotices()
  let workspace: Workspace
  var placed = false
  let shelf: ChatShelf
  let waiting: Bool
  lazy var quickTerminal = QuickTerminal()
  let main: NSWindow
  var preferences: NSWindow?
  var firstRun: FirstRunPage?
  lazy var tour = Tour(self)
  #if !FOX_STORE
    var phoneNetworkURL: (() -> URL?)?
    var allowPhoneNetwork: (() async throws -> Void)?
    var allowPhoneTailscale: ((Int?) async throws -> Void)?
    /// Ways into this Mac that the person opened. They stay open until the person closes them.
    var sharedRoutes = (local: false, tailscale: false)
    var closingRoutes: Set<PhoneSheet.Route> = []
    var closePhoneRoute: ((PhoneSheet.Route) async throws -> Void)?
    var phonePaired: (() -> Void)?
    var portNote: String?
  #endif
  private var pendingFirstRun: FirstRunProgress?
  private var pendingWalk = false
  @objc private func rememberComposerActivity() {
    guard NSApp.keyWindow === main else { return }
    workspace.awayLastActive = .now
    scheduleSave()
  }

  @objc private func resumePermissionStatus() {
    if main.isVisible { workspace.becameActiveForComposer() }
    #if !FOX_STORE
      firstRun?.returnedToFox()
      localSetup?.permissions.returned()
    #endif
  }
  func offerFirstRun(upgraded: Bool = false, progress: FirstRunProgress = FirstRunProgress(.standard)) {
    if upgraded && !progress.hasRecord { progress.finish() }
    guard !progress.isComplete else {
      if workspace.hasShell && !workspace.shell.stale { tour.resume() } else { pendingWalk = true }
      return
    }
    if progress.isPaused { offerPausedSetup() }
    else if progress.hasRecord { showFirstRun(progress: progress) }
    else if workspace.hasShell && !workspace.shell.stale {
      openFirstRunIfFresh(progress, shell: workspace.shell)
    } else {
      pendingFirstRun = progress
    }
  }
  func openFirstRunIfFresh(_ progress: FirstRunProgress, shell: ShellState) {
    pendingFirstRun = nil
    if progress.shouldOpen(for: shell) {
      progress.move(to: .welcome)
      showFirstRun(progress: progress)
    } else {
      progress.finish()
      tour.startAfterSetup()
    }
  }
  private func offerPausedSetup() {
    workspace.reportConnection(NativeStrings.text("Setup is not finished."), actions: [
      (NativeStrings.text("Continue setup"), { [weak self] in
        self?.workspace.reportConnection("")
        self?.showFirstRun()
      }),
    ])
  }
  func showFirstRun(progress: FirstRunProgress? = nil) {
    pendingFirstRun = nil
    if firstRun != nil { main.makeKeyAndOrderFront(nil); return }
    let state = progress ?? FirstRunProgress(workspaceDefaults)
    if progress == nil, !state.isPaused { state.project = nil; state.move(to: .welcome) }
    state.move(to: state.step)
    tour.makeRoom()
    preferences?.close()
    let page = FirstRunPage(self, progress: state)
    firstRun = page
    main.contentView = page
    main.tintTitleBar(workspace.s.canvas)
    main.makeKeyAndOrderFront(nil)
  }
  func showAgentOnboarding() {
    agentSetupReturns = workspace.selected != nil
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
    if project != nil || !agentSetupReturns && workspace.focused?.draft.newChat == nil { workspace.newChat(project) }
    else { workspace.focus(workspace.selected) }
    let setupEnded = !agentSetupReturns && workspace.live && FirstRunProgress(.standard).isComplete
    agentSetupReturns = false
    refreshProviders()
    save()
    if setupEnded { tour.startAfterSetup() }
  }
  private var agentSetupReturns = false

  var recentPaletteChats: [String: Date] = [:]
  var archivedPaletteChats: [String: String] = [:]
  var shellTask: Task<Void, Never>?
  var terminalTask: Task<Void, Never>?
  let liveLines = LiveLines()
  lazy var connections = Connections(self)
  private var keybindingsTask: Task<Void, Never>?
  private var providersTask: Task<Void, Never>?
  private var appearanceThemesTask: Task<Void, Never>?
  private var telemetryPolicyTask: Task<Void, Never>?
  private var ownHostTelemetry: GeneralHostConfiguration.Telemetry?
  private var deviceTelemetryID: String?
  deinit {
    mergeTask?.cancel()
    cacheTask?.cancel()
    terminalTask?.cancel()
    shellTask?.cancel()
    keybindingsTask?.cancel()
    providersTask?.cancel()
    telemetryPolicyTask?.cancel()
    appearanceThemesTask?.cancel()
    saveTask?.cancel()
    DistributedNotificationCenter.default().removeObserver(self)
  }
  let workspaceKey: SymmetricKey?
  let workspaceDefaults: UserDefaults
  let destination: Destination?

  var pairedEnvironments: [Destination] = []
  var pairedSessionStore: (any WorkspaceKeyStore)?
  var askPlain: @MainActor (URL, NSWindow, @escaping () -> Void) -> Void = PlainAddress.ask
  var pairedServers: [String: RemoteServer] = [:]
  var routeStates: [String: RouteState] = [:]
  var pairingRouteComputers = Set<String>()
  var pairedPermissions: [String: Set<String>] = [:]
  var disconnect: (() -> Void)?
  var shellArrived: (() -> Void)?
  #if FOX_STORE_ENGINE
    var folderAccess = FolderAccess.shared
  #endif
  #if !FOX_STORE
    let paletteForwards = PalettePortForwards()
    let snapshots = NativeSnapshots()
    var localSetup: EngineSetup?
    private var setups = [ObjectIdentifier: EngineSetup]()
    /// One for each computer, so that Settings, the first start and every chat show the same sign-ins.
    func setup(for server: RemoteServer) -> EngineSetup {
      if let localSetup, server === workspace.server as? RemoteServer { return localSetup }
      if let known = setups[ObjectIdentifier(server)] { return known }
      let current = workspace.root.places.compactMap { workspace.server(for: $0.id.map { ComputerID.join($0, "page") }) as? RemoteServer }
      for (id, old) in setups where !old.isShown && !current.contains(where: { $0 === old.server }) {
        old.model.retire()
        setups[id] = nil
      }
      let made = EngineSetup(self, server: server, local: false)
      setups[ObjectIdentifier(server)] = made
      return made
    }
    var commandControlSetup: EngineSetup? {
      guard workspace.here.canOperate, let server = workspace.commandServer(for: workspace.hereID ?? "") as? RemoteServer
      else { return nil }
      return root.setup(for: server)
    }
    var backgroundServiceRunning: (() -> Bool)?
    var mayStopHost: (() -> Bool)?
    var quitEverything: (() -> Void)?
    #if !FOX_STORE
      var restartMoved: ((AppMove.Ready, @escaping (Bool) -> Void) -> Void)?
    #endif
    var crashNote: CrashNote?
    private var hasTerminalList = false

    var quitWork: QuitWork {
      QuitWork(chats: workspace.ownShell.chats, terminals: homeTerminals,
        known: workspace.connected && workspace.hasShell && !workspace.ownShell.stale && hasTerminalList,
        controlsComputer: localSetup?.hasComputerChannel == true)
    }

    /// The question comes next, so the shortcut need not be held first.
    var quitAsks: Bool {
      QuitStep.next(workspace.p.quitAction ?? .ask, mayStop: mayStopHost?() == true, everything: false, work: quitWork) == .ask
    }

    func rememberQuit(_ choice: QuitAction) {
      for app in [root] + root.children { app.workspace.p.quitAction = choice }
      root.saveDevicePreferences()
    }
    var persistImportedDrafts: (() -> Void)?
    var updateStarted: (() -> Void)?
    var canRestartForUpdate: Bool {
      workspace.connected && workspace.hasShell && !workspace.ownShell.stale && hasTerminalList
        && !workspace.ownShell.chats.contains { $0.status == .working || $0.activeRunID != nil }
        && homeTerminals.allSatisfy { $0.hasRunningSubprocess == false }
        && workspace.pendingChats.isEmpty
        && workspace.drafts.values.allSatisfy { !$0.sending && $0.loadingFiles == 0 }
    }

    private func showRecoveredDrafts() {
      if let parent { parent.showRecoveredDrafts(); return }
      let form = SettingsForm(workspace.s, title: "Recovered drafts", verb: "Done")
      for (index, draft) in workspace.recoveredDrafts.enumerated() {
        let files = draft.files.map(\.name).joined(separator: ", ")
        let label = files.isEmpty ? "Draft \(index + 1)" : "Draft \(index + 1) (\(files))"
        form.multiline(label, value: draft.text).isEditable = false
        form.block(workspace.s.button("Restore Draft") { [weak self, weak form] in
          form?.dismiss()
          self?.restoreRecoveredDraft(at: index)
        }, height: 28)
      }
      form.present(on: main) { nil }
    }

    func restoreRecoveredDraft(at index: Int) {
      guard workspace.recoveredDrafts.indices.contains(index) else { return }
      let draft = workspace.recoveredDrafts[index]
      workspace.newChat()
      guard let composer = workspace.focused, composer.draft.newChat != nil else { return }
      composer.draft.files = draft.files
      composer.replaceComposerPrompt(draft.text)
      workspace.recoveredDrafts.remove(at: index)
      save()
    }

    func superAgentChanged() {
      guard let state = localSetup?.superAgent.state else { return }
      for app in [self] + children {
        app.workspace.superAgentOn = state.on
        for host in app.workspace.panes.values { (host.content as? Conversation)?.refresh() }
      }
      (preferences?.contentView as? Settings)?.superAgentChanged()
    }

    func refreshUpdate() {
      let update = workspace.updater?.state
      if case .ready = update { workspace.readyUpdate = true }
      else { workspace.readyUpdate = false }
      if let updater = workspace.updater {
        let row = workspace.updateRow
        row.plan = updater.countdown != nil ? updater.text
          : updater.wait.later.flatMap { $0 > .now ? NativeStrings.text("After {time}").replacing("{time}", with: $0.formatted(date: .omitted, time: .shortened)) : nil }
        row.later = updater.wait.later
        row.choices = { [weak self, weak updater] in
          guard let self, let updater else { return NSMenu() }
          return updater.menu(workspace.s) { [weak self] in self?.openSettings(.about) }
        }
      }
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
    destination: Destination? = nil, workspaceKey: SymmetricKey? = nil, defaults: UserDefaults = .standard,
    lastScreen: LastScreen? = nil, waiting: Bool = false
  ) {
    self.waiting = waiting
    shelf = ChatShelf(folder: defaults === UserDefaults.standard && workspaceKey != nil
      ? destination.flatMap { place in LastScreen.folder.map { LastScreen.chats(place, in: $0) } } : nil, key: workspaceKey)
    workspaceDefaults = defaults
    let p =
      live
      ? defaults.data(forKey: "appearance").flatMap {
        try? Preferences.decodeSaved($0)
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
    if destination != nil { savedRecords = computerRecords }
    workspace.owner = self
    workspace.sidebar.addComputer = { [weak workspace] in workspace?.addComputer() }
    main.delegate = self
    main.isReleasedWhenClosed = false
    main.contentMinSize = NSSize(width: 400, height: 360)
    if let lastScreen {
      Motion.starting = true
      workspace.recall(lastScreen)
      machine = lastScreen.machine
      if !waiting {
        Task { @MainActor in
          try? await Task.sleep(for: .seconds(3))
          Motion.starting = false
        }
      }
    }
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
      let title = workspace.selected.map(workspace.paneTitle) ?? clientName
      main.title = Self.windowTitle(title, status: workspace.p.screenReaderWindowTitle == true ? workspace.current?.windowTitleStatus : nil)
    }
    applyChromeAppearance()
  }
  static func windowTitle(_ title: String, status: String?) -> String {
    [status, ScreenMask.plain(title)].compactMap { $0 }.joined(separator: " · ")
  }
  private var watchingAppearance = false
  private var shelfFilled = false
  var help: HelpWindow?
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
      setups.values.forEach { $0.applyAppearance(workspace.s) }
    #endif
    firstRun?.updateAppearance(workspace.s)
    tour.updateAppearance(workspace.s)
    help?.appearanceSource = main
    help?.guide.apply(workspace.s)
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
  /// What the person stopped since Fox started, for "Continue everything that I stopped".
  var stoppedRuns = Set<StoppedRun>()
  private let quitShortcutMonitor = QuitShortcutMonitor()
  lazy var deviceTelemetryFleet: GeneralTelemetryFleet = {
    let fleet = GeneralTelemetryFleet()
    fleet.local = { [weak self] in
      guard let self else { return nil }
      let stamp = workspace.p.telemetryTierUpdatedAt
      return .init(tier: stamp == nil ? .off : workspace.p.telemetryTier ?? .off, timestamp: stamp)
    }
    fleet.save = { [weak self] choice in
      guard let self else { return }
      workspace.p.telemetryTier = choice.tier
      workspace.p.telemetryTierUpdatedAt = choice.timestamp
      for child in children {
        child.workspace.p.telemetryTier = choice.tier
        child.workspace.p.telemetryTierUpdatedAt = choice.timestamp
      }
      saveDevicePreferences()
      updateDeviceTelemetry()
    }
    fleet.changed = { [weak self] in
      (self?.preferences?.contentView as? Settings)?.refreshGeneralHost()
    }
    return fleet
  }()

  func updateDeviceTelemetry() {
    guard parent == nil, workspace.live, let server = workspace.server as? RemoteServer else { return }
    let chosen: GeneralTelemetryTier = workspace.p.telemetryTierUpdatedAt == nil ? .off : workspace.p.telemetryTier ?? .off
    let storedLock = UserDefaults.standard.string(forKey: "deviceTelemetryHostLock").flatMap(GeneralTelemetryTier.init)
    let cap = ownHostTelemetry?.paused == true ? .off : storedLock
    let tier = cap.map { chosen.raises($0) ? $0 : chosen } ?? chosen
    if tier != .off, deviceTelemetryID == nil {
      let defaults = UserDefaults.standard
      let id = defaults.string(forKey: "deviceTelemetryID") ?? UUID().uuidString
      defaults.set(id, forKey: "deviceTelemetryID")
      deviceTelemetryID = id
    }
    let choice = DeviceTelemetry(tier: tier, deviceID: deviceTelemetryID,
      version: Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String)
    let peers = Array(pairedServers.values)
    Task {
      await server.setDeviceTelemetry(choice)
      for peer in peers { await peer.setDeviceTelemetry(choice) }
    }
  }

  private func observeDeviceTelemetryPolicy(_ server: RemoteServer) {
    guard destination?.local == true, telemetryPolicyTask == nil else { return }
    telemetryPolicyTask = Task { [weak self] in
      do {
        for try await config in server.observeGeneralHostConfiguration() {
          guard let self, !Task.isCancelled else { return }
          guard let telemetry = config.telemetry else { continue }
          ownHostTelemetry = telemetry
          UserDefaults.standard.set(telemetry.lockedBy == nil ? nil : telemetry.effectiveTier.rawValue,
            forKey: "deviceTelemetryHostLock")
          updateDeviceTelemetry()
        }
      } catch {}
    }
  }

  func start(hidden: Bool = false) {
    if parent == nil && workspace.live {
      _ = quickTerminal.set(workspace.p.quickTerminalShortcut, owner: self)
      connectJoinNotices.attach(self)
      startComputers()
      updateDeviceTelemetry()
      if let server = workspace.server as? RemoteServer {
        observeDeviceTelemetryPolicy(server)
        appearanceThemesTask = Task { [weak self] in
          do {
            for try await themes in server.observeAppearanceThemes() {
              guard let self, !Task.isCancelled, (workspace.server as? RemoteServer) === server else { return }
              workspace.acceptAppearanceThemes(themes)
              for child in children { child.workspace.acceptAppearanceThemes(themes) }
              saveDevicePreferences()
            }
          } catch {}
        }
        if let destination { deviceTelemetryFleet.watch(destination, server: server) }
      }
      for peer in pairedEnvironments {
        if let server = pairedServers[peer.environmentID] { deviceTelemetryFleet.watch(peer, server: server) }
      }
    }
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
      if workspace.live, parent == nil { quitShortcutMonitor.install(for: self) }
      if workspace.p.quick == true { quick.configure(self, enabled: true) }
    }
    if !placed { placeWindow() }
    installMenus()
    if workspace.live, parent == nil { activityReport.start() }
    if let server = workspace.server as? RemoteServer, workspace.live {
      providersTask = followProviders(of: server)
      keybindingsTask = Task { [weak self] in
        do {
          for try await config in server.observeSettingsKeybindings() {
            guard let self, !Task.isCancelled, (workspace.server as? RemoteServer) === server else { return }
            let updated = config.fillingMetadata(from: workspace.sharedKeybindings)
            if let settings = preferences?.contentView as? Settings, settings.page == .keyboard {
              settings.applyKeybindings(updated)
            } else {
              workspace.acceptKeybindings(updated)
              if main.isKeyWindow { installMenus() }
            }
          }
        } catch {
          if !Task.isCancelled { self?.workspace.report("Unable to follow changes to shortcuts.") }
        }
      }
    }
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
          if let self, !computers.isEmpty {
            homeShell = shell
            if !shell.stale { waitsForHome = false }
            scheduleMerge()
          } else {
            self?.homeShell = shell
            if !shell.stale { self?.waitsForHome = false }
            workspace?.update(shell)
          }
          if let self {
            if let pendingFirstRun, !shell.stale { openFirstRunIfFresh(pendingFirstRun, shell: shell) }
            if pendingWalk, !shell.stale {
              pendingWalk = false
              tour.resume()
            }
            #if !FOX_STORE
              if persistImportedDrafts != nil { save() }
              if !shell.stale {
                updateStarted?()
                updateStarted = nil
              }
            #endif
            if !shell.stale {
              let arrived = shellArrived
              shellArrived = nil
              arrived?()
            }
            if !shell.stale, !shelfFilled {
              shelfFilled = true
              if self.workspace.p.restore { self.workspace.fillShelf() }
            }
            if computers.isEmpty {
              children.forEach(sync)
              if !shell.stale { restoreWorkspaceWindows() }
            }
          }
          attention?.refresh()
        }
      } catch { if workspace?.connected == true { workspace?.report(error.localizedDescription) } }
    }
    terminalTask = Task { [weak workspace, weak self] in
      guard let server = workspace?.server else { return }
      do {
        for try await info in server.terminals() {
          self?.homeTerminals = info
          self?.mergeTerminals()
          #if !FOX_STORE
            self?.hasTerminalList = true
          #endif
        }
      } catch {
        #if !FOX_STORE
          self?.hasTerminalList = false
        #endif
        self?.homeTerminals = []
        self?.mergeTerminals()
      }
    }
  }
  @objc private func sleeping() {
    save()
    notifyServers(.sleep)
  }
  @objc private func awake() {
    notifyServers(.wake)
  }
  private func notifyServers(_ signal: ServerSignal) {
    let servers = [workspace.server as? RemoteServer].compactMap { $0 } + computers.compactMap(\.raw)
    Task { for server in servers { await server.notify(signal) } }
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
    Task { [weak self, weak workspace] in
      guard let self, let workspace else { return }
      do {
        if let remote = workspace.server as? RemoteServer {
          let session = workspace.serverInfo?.sessionID
          let config = try await remote.workspaceProviderConfiguration()
          guard workspace.connected, workspace.serverInfo?.sessionID == session else { return }
          workspace.providers = config.providers
          workspace.launchSettings = config.settings
          workspace.awaitsAgents = false
        } else {
          workspace.providers = try await workspace.server.providers()
        }
        if let owner = workspace.owner { owner.children.forEach(owner.sync) }
        (preferences as? SettingsWindow)?.settings.refreshAgentAvailability()
        if workspace.hasShell { workspace.displayTab() }
        refillLaunchMenus()
      } catch {
        workspace.awaitsAgents = false
        workspace.report(error.localizedDescription)
      }
    }
  }
  lazy var activityReport = ActivityReport { [weak self] activity in
    guard let self else { return }
    let servers = (workspace.connected ? [workspace.server as? RemoteServer].compactMap { $0 } : [])
      + computers.filter(\.facts.connected).compactMap(\.raw)
    Task { for server in servers { try? await server.report(activity) } }
  }
  var machine = "Server"
  func connection(_ state: ConnectionState) {
    let w = workspace
    let wasConnected = w.connected, wasKnown = w.connected && w.serverInfo != nil
    if let remote = w.server as? RemoteServer, keepsRoutes(homeID) { followRoutes(of: homeID, remote) }
    if case .ready(let info) = state {
      workspace.serverInfo = info
      if let remote = w.server as? RemoteServer { followLines(of: remote, info, "") }
      if let remote = w.server as? RemoteServer, info.permissions.contains("orchestration:operate") {
        Task { [weak w] in w?.canStoreComposerSecret = (try? await remote.composerSecretAvailability()) == true }
      } else {
        w.canStoreComposerSecret = false
      }
      w.connected = true
      w.permissions = permissionsHere(info.permissions)
      w.appearanceStage = Self.appearanceStage(info.version)
      if let remote = w.server as? any ProjectSettingsHost {
        Task { [weak w] in
          if let value = try? await remote.projectSettingsRequest("server.getSettings", [:]), w?.connected == true {
            w?.projectDefaults = value.fields
          }
        }
      }
      if let remote = w.server as? any AppearanceTerminalHost {
        Task { [weak w] in
          guard let value = try? await remote.appearanceTerminalSettings(),
            w?.connected == true, w?.serverInfo?.sessionID == info.sessionID
          else { return }
          w?.terminalAppearance = value
        }
      }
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
      changeRecord(info.environmentID) { $0.name = machine }
      w.status.stringValue = homeName
      w.connectionLabel = "Connected"
      w.needsLayout = true
      w.reportConnection("")
      refreshProviders()
      if parent == nil, w.live {
        activityReport.report()
        if let remote = w.server as? RemoteServer { connections.follow(remote) }
      }
    } else {
      if wasConnected { homeLastSeen = .now }
      w.connected = false
      if parent == nil, w.live { connections.lost() }
      #if !FOX_STORE
        hasTerminalList = false
        paletteForwards.stopAll()
      #endif
      w.permissions.removeAll()
      w.workspaceCapabilities = nil
      w.launchSettings = nil
      w.status.stringValue = homeName
      w.connectionLabel = state == .connecting ? "Connecting…" : "Offline"
      w.needsLayout = true
      switch state {
      case .connecting: if w.connectionNotice.isEmpty, computers.isEmpty { w.reportConnection("Connecting…") }
      case .waiting where !computers.isEmpty: w.reportConnection("")
      case .waiting: w.reportConnection("Connection lost. Retrying… Your drafts are saved.")
      case .needsPairing:
        w.reportConnection("This computer no longer knows this app. Connect again.", actions: [
          (NativeStrings.text("Connect…"), { [weak self] in self?.disconnect?() }),
        ])
      case .failed(let message): w.reportConnection(message)
      case .ready: break
      }
    }
    let arrived = w.connected && !wasKnown
    if wasConnected != w.connected || arrived, let page = preferences?.contentView as? Settings, page.page == .general {
      page.generalConfigTask?.cancel()
      page.generalConfigTask = nil
      page.generalPhoneRefresh?.cancel()
      page.generalPhoneRefresh = nil
      let configuration = destination?.local == true ? page.generalHost.config : nil
      page.generalHost.config = configuration
      page.generalHost.phones = nil
      page.generalHost.loaded = false
      page.generalHost.phoneTests.removeAll()
      page.generalPhoneDialog?.render()
      page.refreshGeneralHost()
    }
    if wasConnected != w.connected || arrived, let settings = (preferences as? SettingsWindow)?.settings {
      if settings.page == .appearance { settings.refreshAppearanceTerminalHosts() }
      if settings.page == .projects { settings.loadProjectSettings() }
      if settings.page == .sourceControl { settings.refreshSourceControlEnvironments() }
      if settings.page == .keyboard {
        settings.loadSharedKeybindings()
        settings.filterShortcuts()
      }
    }
    if !computers.isEmpty { refreshComputerMarks() }
    attention.refresh()
    children.forEach(sync)
    for app in [self] + children {
      for host in app.workspace.panes.values {
        guard let chat = host.content as? Conversation, ComputerID.computer(chat.id) == nil else { continue }
        chat.online = w.connected
      }
      if !computers.isEmpty { app.workspace.updateSidebar() }
      if arrived { app.workspace.connectionArrived(nil) }
    }
  }

  func restoreWorkspaceWindows() {
    let windows = restoredWindows
    restoredWindows = []
    for saved in windows { spawn(saved, nil) }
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
  func saveDevicePreferences() {
    guard destination != nil else { return }
    workspaceDefaults.set(try? JSONEncoder().encode(workspace.p), forKey: "appearance")
  }

  func saveOpenWorkspaces() {
    save()
    cacheShells()
    saveLastScreen()
  }

  func snapshot() -> SavedWorkspace {
    var saved = SavedWorkspace(workspace)
    for child in children {
      saved.drafts.merge(SavedWorkspace(child.workspace).drafts) { original, _ in original }
    }
    let windows = restoredWindows + children.compactMap { child -> SavedWorkspace? in
      var result = SavedWorkspace(child.workspace)
      guard workspace.p.restore || !result.tabs.ids.isEmpty else { return nil }
      result.drafts = [:]
      result.frame = child.main.frameDescriptor
      return result
    }
    saved.windows = windows.isEmpty ? nil : windows
    return saved
  }

  func save() {
    guard let destination else { return }
    let defaults = workspaceDefaults
    saveDevicePreferences()
    guard workspace.hasShell else { return }
    let saved = snapshot()
    if let workspaceKey, let data = try? saved.sealed(using: workspaceKey) {
      defaults.set(data, forKey: destination.key)
      #if !FOX_STORE
        persistImportedDrafts?()
        persistImportedDrafts = nil
      #endif
    }
  }
  func showSettings() { openSettings() }

  func openSettings(
    _ page: Settings.Page? = nil, target: String? = nil, project: String? = nil, provider: String? = nil, environment: String? = nil
  ) {
    for open in [workspace] + children.map(\.workspace) {
      open.workspaceMenu?.dismiss()
      if open.palette != nil { open.hidePalette() }
    }
    let window = (preferences as? SettingsWindow) ?? SettingsWindow(workspace)
    preferences = window
    let settings = window.settings
    if page == .agents {
      settings.hostState.requiresExactProvider = provider != nil
      settings.hostState.exactProviderEnvironment = provider == nil ? nil : environment
    }
    if let provider { settings.hostState.provider = provider }
    if let environment { settings.sourceControl.environment = environment }
    if let page {
      if page == .projects, let project { settings.selectProjectSettings(project) }
      settings.select(page, target: target)
    } else if !window.isVisible {
      settings.render()
    }
    window.present(over: main)
  }
  /// A window that a page opened takes the browser keys while it has the keyboard.
  var popupBrowser: Browser? { (Self.popup() as? PagePopup)?.contentView as? Browser }
  static func keyPopup() -> NSWindow? { NSApp.keyWindow }
  static var popup: @MainActor () -> NSWindow? = keyPopup

  @objc func command(_ item: NSMenuItem) {
    guard workspace.commands.indices.contains(item.tag) else { return }
    let command = workspace.commands[item.tag]
    if let browser = popupBrowser, browser.runs(command.title) { return }
    if let event = NSApp.currentEvent, event.type == .keyDown,
      workspace.sharedKeybindings != nil, KeyboardShortcutRows.resolved(workspace.sharedKeybindings).contains(where: {
        workspace.keybindingCommand($0.command) == command.title
      }) == true
    {
      _ = workspace.runSharedKeybinding(event)
      return
    }
    command.run()
    if command.title == "Confirm Terminal Close" { item.state = workspace.confirmsTerminalClose ? .on : .off }
    if command.title == "Confirm Terminal Paste" { item.state = workspace.confirmsTerminalPaste ? .on : .off }
  }
  func catalog() -> [Command] {
    var items = [Command]()
    func add(
      _ group: String, _ title: String, _ key: String = "",
      _ flags: NSEvent.ModifierFlags = .command,
      _ action: @escaping (Application, Workspace) -> Void
    ) {
      if !workspace.usesWorkspaceTabs {
        let workspaceCommands = ["New Terminal Tab", "Move Pane to New Tab", "Move Pane to New Window",
          "Split…", "Split with Terminal", "Split Down", "Split with Browser",
          "Next Pane", "Previous Pane", "Expand Main Pane", "Shrink Main Pane", "Zoom Pane"]
        if group == "Tab" || workspaceCommands.contains(title) { return }
      }
      items.append(
        Command(group, title, key, flags) { [weak self] in
          guard let self, mayRun(group, title) else { return }
          action(self, self.workspace)
        })
    }
    if parent == nil {
      add("Tab", "Move Tab to New Window") { a, w in if let tab = w.tabs.active { a.detach(tab, nil) } }
    } else {
      add("Tab", "Move to main window") { a, w in if let tab = w.tabs.active { a.moveToMainWindow(tab) } }
    }
    add("Pane", "Move Pane to New Tab", "t", [.control, .option, .command]) { _, w in
      if let pane = w.selected { w.movePaneToOwnTab(pane) }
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
        w.inspector?.setScope(scope)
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
    add("View", "Project Issues…") { _, w in w.openSourceProjectIssues() }
    add("File", "Open Inspected File in Editor") { _, w in w.openInspectedFile() }
    add("File", "Find File…", "p") { _, w in if w.terminal == nil { w.findProjectFile() } }
    add("View", "Search Project…", "f", [.command, .shift]) { _, w in
      if w.terminal == nil { w.findProjectFile(contents: true) }
    }
    add("View", "FoxDB") { _, w in w.toggleFoxPanel() }
    add("View", "Pull requests") { _, w in w.openPage(.pulls) }
    for filter in SourceList.Filter.allCases {
      add("View", "Sidebar: " + filter.rawValue) { _, workspace in workspace.sidebar.filter = filter }
    }
    add("View", "Issues") { _, w in w.openPage(.issues) }
    add("View", "Enter Full Screen", "f", [.command, .control]) { app, _ in app.main.toggleFullScreen(nil) }
    add("View", "Needs you") { _, w in w.showSidebarAttention() }
    add("View", "Commander") { _, w in w.openPage(.commander) }
    add("View", "Workflows") { _, w in w.openPage(.workflows) }
    add("View", "Usage") { _, w in w.openUsage() }
    add("Chat", "Chat Outline") { _, w in w.showChatOutline() }
    add(clientName, "About \(clientName)") { a, _ in a.root.openSettings(.about) }
    #if !FOX_STORE
      add(clientName, "Check for Updates…") { a, w in
        a.root.openSettings(.about)
        if let updater = a.root.workspace.updater, ![.checking, .downloading, .installing].contains(updater.state) {
          updater.retry()
        }
      }
    #endif
    add("Help", "Keyboard shortcuts", "/") { a, _ in a.openKeyboardHelp() }
    add(clientName, "Settings…", ",") { a, _ in a.root.showSettings() }
    add(clientName, "Source Control & Issues Settings…") { a, _ in a.root.openSettings(.sourceControl) }
    #if FOX_STORE
      add(clientName, "Access Settings…") { a, _ in a.root.openSettings(.permissions) }
    #else
      add(clientName, "Diagnostics…") { a, _ in a.root.openSettings(.diagnostics) }
    #endif
    add("Window", "Reopen tabs and panes at launch") { a, w in
      let root = a.root
      let restore = !root.workspace.p.restore
      for app in [root] + root.children {
        var preferences = app.workspace.p
        preferences.restore = restore
        app.workspace.apply(preferences)
      }
      root.saveOpenWorkspaces()
      w.report(restore ? "Reopen tabs and panes is on" : "Reopen tabs and panes is off")
    }
    add("File", "Connect to Server…") { a, _ in a.disconnect?() }
    add("File", "Add Computer…") { _, w in w.addComputer() }
    add("File", "Connections…") { a, _ in a.root.openSettings(.computers) }
    add("File", "Connect a Phone…") { _, w in w.openOnDevice(computer: ComputerID.computer(w.hereID)) }
    if ConnectJoinNotices.configuration() != nil {
      add("File", "Fox Connect…") { app, _ in app.root.connectJoinNotices.showAccount() }
    }
    add("File", "Sign Out") { a, w in
      let target = w.hereID ?? ""
      guard let server = w.commandServer(for: target) as? RemoteServer else { return }
      let peer = ComputerID.computer(target)
      Task {
        do {
          try await server.signOut()
          if let peer { a.root.pauseComputer(peer); return }
          a.root.forgetHomeHistory(includingPeers: true)
          await a.root.forgetRoutes()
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
      add("Chat", "Allow Computer Control…") { a, _ in a.commandControlSetup?.allowComputerControl() }
      add("Chat", "Turn Off Computer Control") { a, _ in a.commandControlSetup?.disableComputerControl() }
      add("Chat", "Stop Computer Control") { a, _ in a.commandControlSetup?.stopComputerControl() }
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
    add("File", "New Chat…", "n") { _, w in w.startNewChat() }
    add("File", "New Window", "n", [.control, .command]) { a, w in a.newWindow(from: w) }
    #if !FOX_STORE
      if !root.workspace.recoveredDrafts.isEmpty {
        add("File", "Recovered Drafts…") { app, _ in app.root.showRecoveredDrafts() }
      }
    #endif
    add("File", "Add Project…") { _, w in w.addProject() }
    add("Chat", "Stop Agent Group…") { _, w in if let id = w.selected?.chatID { w.stopGroup(id) } }
    add("Chat", "Stop everything") { _, w in w.askToStopEverything() }
    add("Chat", "Continue everything that I stopped") { _, w in w.askToContinueStopped() }
    add("Chat", "Rename Chat…") { _, w in
      if let chat = w.shell.chats.first(where: { $0.id == w.selected?.chatID }) { w.rename(chat) }
    }
    add("Chat", "Archive Chat") { _, w in
      w.performSidebarAction("Archive", chats: w.sidebarActionChats)
    }
    for action in ["Mark as Read", "New Group…", "Add to Group…", "Remove from Group",
      "Snooze…", "Wake", "Not done", "Delete…"]
    {
      add("Chat", action) { _, w in w.performSidebarAction(action, chats: w.sidebarActionChats) }
    }
    add("Chat", "Mark done", "s", [.shift, .command]) { _, w in
      w.performSidebarAction("Mark done", chats: w.sidebarActionChats)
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
    if workspace.usesWorkspaceTabs { add("File", "New Tab", "t") { _, w in w.startNewChat() } }
    add("File", workspace.usesWorkspaceTabs ? "Close Tab" : "Close", "w") { a, w in
      if NSApp.currentEvent?.isKeyRepeat == true { return }
      if let key = NSApp.keyWindow, key !== a.main {
        key.performClose(nil)
      } else if a.main.contentView !== w {
        if let page = a.root.tour.page { page.pressedClose() } else { a.main.close() }
      } else if w.palette != nil {
        w.hidePalette()
      } else if w.overlay {
        w.toggleSidebar()
      } else if let usage = w.usageSheet {
        usage.close()
      } else if w.page != nil {
        w.closePage()
      } else if let inspector = w.overlayInspector {
        inspector.dismiss()
      } else if !w.usesWorkspaceTabs {
        a.main.close()
      } else if let zoom = w.effectiveZoom {
        if w.leaves.count > 1, zoom.terminalRef != nil || zoom.dockSurface != nil { w.requestPaneClose(zoom) }
        else { w.toggleZoom(zoom) }
      } else if w.leaves.count > 1, let key = w.selected,
        key.terminalRef != nil || key.dockSurface != nil
      {
        w.requestPaneClose(key)
      } else if let id = w.tabs.active {
        w.closeTab(endingTerminal: id)
      } else {
        a.main.close()
      }
    }
    add("File", "Close Window", "w", [.shift, .command]) { _, _ in NSApp.keyWindow?.performClose(nil) }
    add("Edit", "Find…", "f") { _, w in
      if let page = w.page {
        page.focusSearch()
      } else if let browser = w.focusedBrowser {
        browser.showFind()
      } else if let chat = w.focused, chat.program != nil {
        chat.showFind()
      } else if let key = w.selected, w.terminal != nil {
        w.panes[key]?.search(true)
      } else {
        w.focused?.showFind()
      }
    }
    add("Edit", "Find Next", "g") { _, w in w.stepFind(1) }
    add("Edit", "Find Previous", "g", [.command, .shift]) { _, w in w.stepFind(-1) }
    add("Chat", "Change Chat Detail") { _, w in w.cycleChatDetail() }
    if workspace.usesWorkspaceTabs {
      add("File", "Reopen Closed Tab", "t", [.command, .shift]) { _, w in w.reopenClosedTab() }
    }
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
        if step == 0 { value.fontSizeInterface = nil }
        if let size = value.fontSizeInterface { value.fontSizeInterface = min(22, max(12, size + step)) }
        else { value.size = step == 0 ? 15 : min(22, max(12, value.size + step)) }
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
    add("Chat", "Next Chat Needing Attention", ";") { _, w in w.openNextAttention() }
    for n in 1...9 {
      add("Tab", "Select Tab \(n)", String(n)) { _, w in
        w.selectTabNumber(n)
      }
    }
    add("Chat", "Focus Composer", "l") { a, w in
      if let browser = w.focusedBrowser { a.main.makeFirstResponder(browser.address) }
      else { a.main.makeFirstResponder(w.focused?.program?.terminal ?? w.focused?.editor) }
    }
    add("Chat", "First Message", String(UnicodeScalar(NSUpArrowFunctionKey)!).lowercased()) {
      _, w in w.focused?.transcript.scrollToStart()
    }
    add("Chat", "Previous message", String(UnicodeScalar(NSUpArrowFunctionKey)!), [.option, .command]) { _, w in
      w.focused?.transcript.stepTurn(-1)
    }
    add("Chat", "Next message", String(UnicodeScalar(NSDownArrowFunctionKey)!), [.option, .command]) { _, w in
      w.focused?.transcript.stepTurn(1)
    }
    add("Chat", "Latest Message", String(UnicodeScalar(NSDownArrowFunctionKey)!).lowercased()) {
      _, w in w.focused?.transcript.scrollToEnd()
    }
    add("Chat", "Normal mode") { _, w in w.focused?.selectComposerMode("default") }
    add("Chat", "Plan mode") { _, w in w.focused?.selectComposerMode("plan") }
    add("Chat", "Keep full history") { _, w in w.focused?.toggleComposerFullHistory() }
    add("Chat", "Stash prompt") { _, w in w.focused?.stashPrompt() }
    add("Chat", "Show stash") { _, w in w.focused?.showStash() }
    add("Chat", "Attach Files…", "o") { _, w in w.focused?.pick() }
    add("Chat", "Open in program", "o", [.control, .command]) { _, w in
      if let chat = w.commandChat { w.toggleProgram(of: chat.id) }
    }
    add("Chat", "Remove Attachments") { _, w in w.focused?.clearFiles() }
    #if !FOX_STORE
      add("Chat", "Dictate or Stop Dictation") { _, w in
        guard let chat = w.focused, chat.microphone.isEnabled else { return }
        chat.toggleDictation()
      }
    #endif
    add("Chat", "Choose Agent") { _, w in w.focused?.showModelMenu() }
    add("Chat", "Choose Model", "m", [.shift, .command]) { _, w in
      w.focused?.showModelMenu()
    }
    add("Chat", "Choose Thinking", "e", [.shift, .command]) { _, w in
      w.focused?.showModelMenu(focusThinking: true)
    }
    for shortcut in ModelPickerShortcut.allCases {
      add("Chat", shortcut.title, shortcut.rawValue, shortcut.flags) { _, workspace in
        guard let chat = workspace.focused, let responder = chat.window?.firstResponder as? NSView,
          responder.isDescendant(of: chat) else { return }
        chat.applyModelShortcut(shortcut)
      }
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
    add("Pane", "Undo Pane Move") { _, w in w.undoMove() }
    add("Pane", "Equalize Pane Sizes", "=", [.control, .option, .command]) { _, w in
      w.sizePanes { $0.equalized() }
    }
    for action: TabAction in [.rename, .unread, .mute, .closeOthers, .closeRight, .closeUnused] {
      add("Tab", action.title) { _, w in
        if let id = w.tabs.active { w.perform(action, on: id, pane: w.selected) }
      }
    }
    for surface in WorkspaceSplitSurface.allCases {
      add("Pane", "Pin " + surface.title + " to Toolbar") { _, w in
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
      a.root.quickTerminal.toggle(from: w)
    }
    add("Pane", "Confirm Terminal Close") { _, w in
      w.changePaletteAppearance { $0.confirmTerminalClose = !w.confirmsTerminalClose }
    }
    add("Pane", "Confirm Terminal Paste") { _, w in
      w.changePaletteAppearance { $0.confirmTerminalPaste = !w.confirmsTerminalPaste }
    }
    add("Pane", "Toggle Terminal", "j") { _, w in
      if w.lacksTerminals(w.hereID) { w.explainTerminals(); return }
      if w.usesWorkspaceTabs { w.toggleWorkspaceSplit(.terminal) } else { w.toggleTerminalDrawer() }
    }
    add("Pane", "Zoom Pane", "z", [.control, .option, .command]) { _, w in w.toggleZoom(w.selected) }
    add("Pane", "Toggle Terminal Drawer") { _, w in w.toggleTerminalDrawer() }
    #if !FOX_STORE
      add("Pane", "Split with Browser", "j", [.shift, .command]) { _, w in w.showBrowser() }
    #endif
    for step in [-1, 1] {
      add(
        "Pane", step == 1 ? "Next Pane" : "Previous Pane", String(UnicodeScalar(NSF6FunctionKey)!),
        step == 1 ? [] : [.shift]
      ) { _, w in w.cycleAreas(step) }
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
        w.focusedBrowser?.refresh()
      }
      add("Pane", "Reload Without Cache", "r", [.command, .shift]) { _, w in w.focusedBrowser?.refresh(fresh: true) }
      add("Pane", "Back in Browser", "[") { _, w in w.focusedBrowser?.back.performClick(nil) }
      add("Pane", "Forward in Browser", "]") { _, w in w.focusedBrowser?.forward.performClick(nil) }

    #else
      add(clientName, "Privacy Policy…") { _, w in StoreWelcome.privacy(w.s) }
      if root.destination == nil { items.removeAll { $0.title == "Sign Out" } }
    #endif
    add("Help", "Fox Help") { a, _ in a.root.openHelp() }
    add("Help", "Set Up Fox…") { a, _ in a.root.showFirstRun() }
    add("Help", "Show the walkthrough") { a, _ in a.root.tour.startWalk() }
    add("Help", "See what else Fox can do") { a, _ in a.root.tour.openFromMenu() }
    add("Pane", "Close Split", "w", [.option, .command]) { _, w in w.showPanel(nil) }
    let shared = workspace.sharedKeybindings.map { KeyboardShortcutRows.resolved($0) } ?? []
    let byTitle = Dictionary(grouping: shared) { workspace.keybindingCommand($0.command) }
    return withoutTerminals(items.map { c in
      if let rules = byTitle[c.title] {
          let representative = rules.last {
            $0.whenAst?.matches(["isMac": true]) != false
          }?.shortcut.binding
          return Command(c.group, c.title, representative?.key ?? "",
            NSEvent.ModifierFlags(rawValue: representative?.flags ?? 0), c.run)
      }
      guard let b = workspace.p.shortcuts?[c.title] else { return c }
      return Command(c.group, c.title, b.key, .init(rawValue: b.flags), c.run)
    })
  }
}
