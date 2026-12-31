import AppKit
import FoxKit

final class Welcome: Surface {
  lazy var field: NSSecureTextField = {
    let field = NSSecureTextField()
    field.placeholderString = "Paste a pairing link"
    field.setAccessibilityLabel("Pairing link")
    field.target = submit
    field.action = #selector(ActionButton.invoke)
    field.controlSize = .large
    return field
  }()
  static let introduction =
    "Work with coding agents, review changes and run terminals side by side."
  let note = NSTextField(wrappingLabelWithString: Welcome.introduction)
  let local, pair, submit, back: ActionButton
  let heading: NSTextField
  private let canvas: NSColor
  let log: ActionButton
  var showLog = false {
    didSet {
      heading.stringValue = showLog ? "Fox couldn’t start" : "Fox"
      needsLayout = true
    }
  }
  var starting = false {
    didSet {
      progressTask?.cancel()
      showProgress = false
      guard starting else { return }
      progressTask = Task { [weak self] in
        do { try await Task.sleep(for: .milliseconds(500)) } catch { return }
        self?.showProgress = true
      }
    }
  }
  private var progressTask: Task<Void, Never>?
  var showProgress = false {
    didSet { needsLayout = true }
  }
  let progress = NSTextField(labelWithString: "Starting Fox…")
  let logo = NSImageView()
  var pairing = false { didSet { needsLayout = true } }
  init(_ s: Style, iconFile: String? = nil) {
    local = s.button("Use Fox on this Mac") {}
    pair = s.button("Connect to another computer") {}
    submit = s.button("Connect") {}
    back = s.button("Back") {}
    heading = s.label("Fox", 11, nil, .semibold)
    log = s.button("Show log") {}
    canvas = s.canvas
    super.init(frame: .zero)
    paint(s.canvas)
    let path = iconFile ?? Bundle.main.resourceURL?.appending(path: "AppIcon.icns").path
    logo.image = path.flatMap(NSImage.init(contentsOfFile:)) ?? NSApp?.applicationIconImage
    heading.alignment = .center
    progress.font = s.font(-1)
    progress.alignment = .center
    progress.textColor = s.text
    progress.setAccessibilityLabel("Starting Fox")

    note.font = s.font(-1)
    note.alignment = .center
    note.textColor = s.text
    for b in [local, submit] {
      b.paint(s.accent, 10)
      b.contentTintColor = s.canvas
    }
    for b in [pair, back, log] { b.paint(s.panel, 10, s.line) }
  }
  required init?(coder: NSCoder) { fatalError() }
  override func viewDidMoveToWindow() {
    super.viewDidMoveToWindow()
    window?.tintTitleBar(canvas)
  }
  override func layout() {
    super.layout()
    let x = floor(bounds.midX - 150)
    let y = floor(bounds.midY - 170)
    put(logo, bounds.midX - 45, y - 8, 90, 90)
    put(heading, x, y + 81, 300, 36)
    put(note, x - 80, y + 122, 460, 55)
    local.isHidden = pairing || starting
    progress.isHidden = pairing || !showProgress
    put(progress, x, y + 187, 300, 34)
    pair.isHidden = pairing
    if pairing { field.isHidden = false }
    submit.isHidden = !pairing
    back.isHidden = !pairing
    put(local, x, y + 184, 300, 40)
    put(pair, x, y + 234, 300, 40)
    log.isHidden = !showLog || pairing
    put(log, x + 90, y + 282, 120, 32)
    if pairing { put(field, x, y + 184, 300, 36) }
    put(back, x, y + 232, 99, 38)
    put(submit, x + 108, y + 232, 192, 38)
  }
}

#if !FOX_STORE
@MainActor final class StartingWorkspace: Surface {
  private let tabs: [NSTextField]
  private let heading: NSTextField
  private let status: NSTextField
  private let divider = Surface()
  private let selectionFill = Surface()
  private let selected: Int?
  init(_ style: Style, titles: [String], selection: String, selected: Int?) {
    self.selected = selected
    tabs = titles.map { style.label($0, -2, style.muted) }
    heading = style.label(selection, 3, nil, .semibold)
    status = style.label("Connecting…", -2, style.muted)
    super.init(frame: .zero)
    paint(style.canvas)
    divider.paint(style.line)
    selectionFill.paint(style.message, 6)
    if let selected, tabs.indices.contains(selected) { tabs[selected].textColor = style.text }
    for tab in tabs { tab.lineBreakMode = .byTruncatingTail }
    heading.lineBreakMode = .byTruncatingTail
    setAccessibilityLabel("Restoring workspace")
  }
  required init?(coder: NSCoder) { fatalError() }
  override func layout() {
    super.layout()
    let width = max(0, bounds.width - 48)
    let tabWidth = min(180, width / CGFloat(max(1, tabs.count)))
    if let selected {
      put(selectionFill, 20 + CGFloat(selected) * tabWidth, 10, tabWidth, 28)
    }
    for (index, tab) in tabs.enumerated() {
      put(tab, 28 + CGFloat(index) * tabWidth, 16, max(0, tabWidth - 16), 22)
    }
    put(divider, 0, 47, bounds.width, 1)
    put(heading, 24, 72, width, 30)
    put(status, 24, 108, width, 24)
  }
}

@MainActor final class Launcher: NSObject, NSApplicationDelegate {
  let main: NSWindow
  let welcome = Welcome(Style(Preferences()))
  let store: any WorkspaceKeyStore
  var app: Application?
  private let connectJoinNotices = ConnectJoinNotices()
  var pendingPromptLink: URL?
  var task: Task<Void, Never>?
  lazy var engine = Engine()
  var localHost: Engine.Host?
  var retryCount = 0
  var recovery = EngineRecovery()
  var instance: AppInstance?
  private var replacing = false
  private lazy var updater = Updater()
  private var updatePipe: Pipe?
  private var updateWorker: Process?
  private var startingUpdate = false
  private var permissionRestart = false
  private var permissionRestartPipe: Pipe?
  private var handoffSettings: DesktopHandoff.Settings?
  private var restoreTask: Task<Void, Never>?
  private var pendingPairedProject: String?
  private var resumePhonePairing = false
  private var paired: [Destination] {
    get {
      guard let data = UserDefaults.standard.data(forKey: "pairedEnvironments") else { return [] }
      return (try? JSONDecoder().decode([Destination].self, from: data)) ?? []
    }
    set { UserDefaults.standard.set(try? JSONEncoder().encode(newValue), forKey: "pairedEnvironments") }
  }
  var saved: Destination? {
    UserDefaults.standard.data(forKey: "destination").flatMap {
      try? JSONDecoder().decode(Destination.self, from: $0)
    }
  }
  init(store: any WorkspaceKeyStore = NativeKeychain(), window: NSWindow? = nil) {
    self.store = store
    main = window ?? NSWindow(
      contentRect: NSRect(x: 0, y: 0, width: 620, height: 510),
      styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
    super.init()
  }

  func watchEngine() {
    engine.onExit = { [weak self] in
      guard self?.startingUpdate == false else { return }
      self?.restartEngine()
    }
  }

  func applicationDidFinishLaunching(_ notification: Notification) { takePlace() }

  func openMain() {
    main.title = clientName
    main.isReleasedWhenClosed = false
    main.contentMinSize = NSSize(width: 500, height: 430)
    main.center()
    main.contentView = welcome
    main.makeKeyAndOrderFront(nil)
  }

  func openFirstWindow() {
    openMain()
    welcome.local.run = { [weak self] in
      guard let self else { return }
      engine.resetRetryLimit()
      retryCount = 0
      connect(local: true, previous: saved?.local == true ? saved : nil)
    }
    welcome.log.run = { [weak self] in
      if let url = self?.engine.logURL { NSWorkspace.shared.open(url) }
    }
    welcome.pair.run = { [weak self] in self?.askForLink() }
    welcome.submit.run = { [weak self] in
      guard let self else { return }
      let value = welcome.field.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
      welcome.field.stringValue = ""
      guard let url = URL(string: value), value.utf8.count < 16384 else {
        welcome.note.stringValue = "Check the link and try again."
        return
      }
      connect(local: false, link: url)
    }
    welcome.back.run = { [weak self] in self?.showWelcome() }
    Task { @MainActor [weak self] in self?.startAfterFirstWindow() }
  }
  private func startAfterFirstWindow() {
    installWelcomeMenu()
    watchEngine()
    if Bundle.main.bundleIdentifier == "com.foxapp.desktop",
      !UserDefaults.standard.bool(forKey: "nativeDesktopSettingsImported") {
      let environment = ProcessInfo.processInfo.environment
      handoffSettings = DesktopHandoff.loadSettings(environment)
      let defaults = UserDefaults.standard
      if let automatic = handoffSettings?.automaticUpdates,
        defaults.object(forKey: "nativeAutomaticDownloads") == nil {
        defaults.set(automatic, forKey: "nativeAutomaticDownloads")
      }
      if let beta = handoffSettings?.betaUpdates, defaults.object(forKey: "nativeUpdateChannel") == nil {
        defaults.set((beta ? UpdateChannel.beta : .latest).rawValue, forKey: "nativeUpdateChannel")
      }
    }
    // An upgraded local build commits after its first usable workspace.
    if saved?.local == false { UpdateSwap.markStarted(CommandLine.arguments) }
    updater?.changed = { [weak self] in self?.app?.refreshUpdate() }
    updater?.install = { [weak self] stage, force in
      guard let self else { return false }
      return try await installUpdate(stage, force: force)
    }
    updater?.start()
    engine.computerWindow = { [weak self] in self?.app?.main }
    engine.computerPermissions = { [weak self] in self?.app?.localSetup?.explainComputerPermissions() }
    let previous = saved
    guard let previous else {
      if handoffSettings?.localEnvironmentEnabled != false { connect(local: true) }
      return
    }
    connect(local: previous.local, previous: previous)
    restoreTask = Task { [weak self] in
      guard let self,
        let appearance = UserDefaults.standard.data(forKey: "appearance"),
        let preferences = try? Preferences.decodeSaved(appearance),
        preferences.restore,
        let data = UserDefaults.standard.data(forKey: previous.key),
        let key = try? await store.workspaceKey(previous)
      else { return }
      let snapshot = await Task.detached(priority: .userInitiated) {
        guard let state = try? SavedWorkspace.open(data, using: key),
          let active = state.tabs.active
        else { return nil as (titles: [String], name: String, selected: Int?)? }
        let titles = state.tabTitles ?? [:]
        let first = max(0, (state.tabs.ids.firstIndex(of: active) ?? 0) - 7)
        let visible = Array(state.tabs.ids.dropFirst(first).prefix(8))
        func title(_ id: String) -> String {
          titles[id] ?? state.tabs.focused(in: id)?.chatID.flatMap { titles[$0] } ?? "Chat"
        }
        return (visible.map(title), title(active), visible.firstIndex(of: active))
      }.value
      guard !Task.isCancelled, app == nil, main.contentView === welcome,
        let snapshot
      else { return }
      main.contentMinSize = NSSize(width: 500, height: 530)
      main.setContentSize(NSSize(width: 1230, height: 820))
      if !main.setFrameUsingName("FoxWorkspace") { main.center() }
      main.contentView = StartingWorkspace(
        Style(preferences), titles: snapshot.titles, selection: snapshot.name,
        selected: snapshot.selected)
    }
  }
  private func closeApplication() {
    app?.saveOpenWorkspaces()
    for child in app?.children ?? [] { child.main.close() }
    for peer in app?.composerPeers.values.map({ $0 }) ?? [] {
      peer.main.close()
      for child in peer.children { child.main.close() }
    }
    app?.closeQuickEntry()
    app?.attention.stop()
    app?.shellTask?.cancel()
    app?.preferences?.close()
    app?.localSetup?.close()
    app = nil
  }

  func showWelcome() {
    restoreTask?.cancel()
    task?.cancel()
    replacing = false
    closeApplication()
    localHost = nil
    welcome.showLog = false
    welcome.starting = false
    welcome.local.title = "Use Fox on this Mac"
    main.styleMask.remove(.fullSizeContentView)
    main.titleVisibility = .visible
    main.title = clientName
    main.subtitle = ""
    NSApp.appearance = nil
    main.appearance = nil
    main.contentView = welcome
    if welcome.pairing {
      welcome.field.stringValue = ""
      welcome.field.removeFromSuperview()
    }
    welcome.pairing = false
    welcome.note.stringValue = Welcome.introduction
    installWelcomeMenu()
  }
  private func installWelcomeMenu() {
    let bar = NSMenu()
    for title in [clientName, "Edit"] {
      let menu = NSMenu(title: title)
      bar.addItem(withTitle: title, action: nil, keyEquivalent: "").submenu = menu
      if title == "Edit" {
        menu.addItem(withTitle: "Paste", action: NSSelectorFromString("paste:"), keyEquivalent: "v")
        menu.addItem(
          withTitle: "Select All", action: NSSelectorFromString("selectAll:"), keyEquivalent: "a")
      } else {
        menu.addItem(
          withTitle: "Close", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        menu.addItem(
          withTitle: "Quit Fox", action: #selector(NSApplication.terminate(_:)),
          keyEquivalent: "q")
      }
    }
    NSApp.mainMenu = bar
  }
  func askForLink() {
    task?.cancel()
    restoreTask?.cancel()
    main.contentView = welcome
    welcome.pairing = true
    welcome.starting = false
    welcome.local.title = "Use Fox on this Mac"
    welcome.note.stringValue = "Paste a fresh pairing link from the other computer."
    welcome.layoutSubtreeIfNeeded()
    main.makeFirstResponder(welcome.field)
  }
  func connect(local: Bool, previous: Destination? = nil, link: URL? = nil, delay: Int = 0,
    replacing: Bool = false) {
    task?.cancel()
    self.replacing = replacing
    welcome.showLog = false
    welcome.starting = local
    welcome.note.stringValue = local ? Welcome.introduction : "Connecting…"
    task = Task { [self] in
      do {
        if delay > 0 { try await Task.sleep(for: .milliseconds(delay)) }
        let model = FoxModel(instanceId: "codex", model: "default")
        let server: RemoteServer
        let base: URL
        if local {
          let host = try await engine.start(expectedID: previous?.environmentID)
          localHost = host
          base = host.base
          server = try RemoteServer(
            base: base, credential: host.credential, model: model,
            expectedEnvironmentID: host.environmentID)
        } else if let link {
          base = try Destination.origin(link)
          server = try RemoteServer(pairingLink: link, model: model, store: store)
        } else if let previous {
          base = previous.base
          server = try RemoteServer(
            base: base, credential: .stored, model: model,
            expectedEnvironmentID: previous.environmentID, store: store)
        } else {
          throw FoxClientError.invalidEndpoint
        }
        for await state in server.connection() {
          try Task.checkCancellation()
          if case .ready(let info) = state, app == nil || self.replacing {
            restoreTask?.cancel()
            let destination = Destination(
              base: base, environmentID: info.environmentID, local: local)
            let key = try await store.workspaceKey(destination)
            try Task.checkCancellation()
            UserDefaults.standard.set(try JSONEncoder().encode(destination), forKey: "destination")
            let defaults = UserDefaults.standard
            let importKey = "nativeDesktopDraftsImported:" + info.environmentID
            var storage: [String: String]?
            var clientSettings: Data?
            if Bundle.main.bundleIdentifier == "com.foxapp.desktop", !defaults.bool(forKey: importKey) {
              let environment = ProcessInfo.processInfo.environment
              let resources = Bundle.main.resourceURL
              (clientSettings, storage) = await Task.detached(priority: .utility) {
                (DesktopHandoff.loadClientSettings(environment),
                  DesktopHandoff.loadStorage(environment, resources: resources))
              }.value
            }
            try Task.checkCancellation()
            let handoff = DesktopHandoff(settings: handoffSettings, storage: storage, clientSettings: clientSettings)
            if storage != nil || clientSettings != nil, defaults.data(forKey: "appearance") == nil {
              defaults.set(try? JSONEncoder().encode(handoff.preferences(Preferences())), forKey: "appearance")
            }
            if self.replacing {
              self.replacing = false
              closeApplication()
            }
            let controller = Application(
              server: server, window: main, destination: destination, workspaceKey: key)
            if !local { paired = [destination] + paired.filter { $0.environmentID != destination.environmentID } }
            controller.connectJoinNotices = connectJoinNotices
            controller.pairedEnvironments = paired
            controller.pairedSessionStore = store
            controller.openPairedProject = { [weak self] peer, project in
              guard let self else { return }
              showWelcome()
              pendingPairedProject = project
              connect(local: false, previous: peer)
            }
            controller.disconnect = { [weak self] in self?.showWelcome() }
            if storage != nil {
              let drafts = handoff.drafts(for: info.environmentID)
              controller.workspace.recoveredDrafts.append(contentsOf: drafts.unsent)
              for (id, message) in drafts.threads {
                guard controller.workspace.drafts[id] == nil else {
                  controller.workspace.recoveredDrafts.append(message)
                  continue
                }
                let draft = Draft(controller.workspace.p)
                draft.text = message.text
                draft.files = message.files
                controller.workspace.drafts[id] = draft
              }
              if drafts.complete {
                controller.persistImportedDrafts = { defaults.set(true, forKey: importKey) }
              }
            }
            controller.workspace.pendingDraftLink = pendingPromptLink
            pendingPromptLink = nil
            app = controller
            controller.backgroundServiceRunning = { [weak self] in self?.engine.backgroundRunning == true }
            controller.workspace.updater = updater
            controller.refreshUpdate()
            controller.updateStarted = { UpdateSwap.markStarted(CommandLine.arguments) }
            welcome.starting = false
            if local {
              controller.localSetup = EngineSetup(controller, server: server, local: true)
              controller.localSetup?.hasComputerChannel = engine.allowsComputerControl
              controller.phoneNetworkURL = { [weak self] in
                guard let self, let host = localHost else { return nil }
                return engine.localNetworkURL(for: host)
              }
              if engine.ownsRunningHost {
                controller.allowPhoneNetwork = { [weak self, weak controller] in
                  guard let self, let controller, app === controller else { throw FoxClientError.disconnected }
                  try await allowPhonePairing(controller, server: server, destination: destination)
                }
              }
              controller.localSetup?.permissions.restart = { [weak self] in
                self?.permissionRestart = true
                NSApp.terminate(nil)
              }
            }
            controller.connection(state)
            controller.start()
            if let project = pendingPairedProject {
              pendingPairedProject = nil
              controller.workspace.newChat(project)
            }
            if let bounds = handoffSettings?.mainWindowBounds, let screen = NSScreen.screens.first,
              let frame = bounds.frame(in: screen.frame, visible: screen.visibleFrame) {
              main.setFrame(frame, display: true)
              if handoffSettings?.mainWindowMaximized == true, !main.isZoomed { main.zoom(nil) }
              main.saveFrame(usingName: "FoxWorkspace")
            }
            if handoffSettings != nil {
              defaults.set(true, forKey: "nativeDesktopSettingsImported")
              handoffSettings = nil
            }
            let upgraded = handoff.completedOnboarding ||
              (defaults.bool(forKey: "nativeDesktopSettingsImported") && defaults.bool(forKey: "nativeSetupOffered"))
            controller.offerFirstRun(upgraded: upgraded)
            if resumePhonePairing {
              resumePhonePairing = false
              controller.firstRun?.pairPhone()
            }
            continue
          }
          if self.replacing {
            switch state {
            case .needsPairing, .failed:
              restartEngine()
              return
            case .waiting, .connecting, .ready: continue
            }
          }
          if let app {
            app.connection(state)
            continue
          }
          switch state {
          case .needsPairing:
            if local { showEngineError("Fox couldn’t open its local session. Try again.") }
            else {
              askForLink()
              if link != nil { welcome.note.stringValue = "That link couldn’t be used. Create a fresh pairing link." }
            }
            return
          case .failed(let text):
            if local { showEngineError(text) } else { showConnectionError(text) }
            return
          case .waiting: welcome.note.stringValue = "Server unavailable. Retrying…"
          case .connecting, .ready: break
          }
        }
      } catch {
        guard !Task.isCancelled else { return }
        if self.replacing { restartEngine() }
        else if local { showEngineError(error.localizedDescription) }
        else { showConnectionError(error.localizedDescription) }
      }
    }
  }
  private func allowPhonePairing(
    _ controller: Application, server: RemoteServer, destination: Destination
  ) async throws {
    guard destination.local, engine.ownsRunningHost, Engine.localNetworkAddress() != nil else {
      throw FoxClientError.rejected("Connect this Mac to a private network and try again.")
    }
    let handoff = UUID()
    guard await server.reserveDesktopHandoff(handoff) else {
      throw FoxClientError.rejected("Fox is busy. Try again after current work finishes.")
    }
    guard app === controller, engine.ownsRunningHost else {
      await server.releaseDesktopHandoff(handoff)
      throw FoxClientError.disconnected
    }
    do { try await engine.stop() }
    catch {
      await server.releaseDesktopHandoff(handoff)
      throw error
    }
    engine.allowLocalNetwork = true
    engine.resetRetryLimit()
    resumePhonePairing = true
    showWelcome()
    connect(local: true, previous: destination)
  }

  func showEngineError(_ message: String) {
    showConnectionError(message)
    welcome.starting = false
    welcome.local.title = "Try again"
    welcome.showLog = true
  }
  private func showConnectionError(_ message: String) {
    restoreTask?.cancel()
    main.contentView = welcome
    welcome.note.stringValue = message
  }
  func restartEngine() {
    guard app?.destination?.local == true || localHost != nil else { return }
    let previous = saved
    if let app {
      task?.cancel()
      app.connection(.waiting(retryAt: .now))
      guard let pause = recovery.pause() else {
        app.workspace.reportConnection("Fox’s server stopped three times in a minute.", actions: [
          ("Start again", { [weak self] in
            self?.recovery.reset()
            self?.restartEngine()
          }),
          ("Show log", { [weak self] in
            if let url = self?.engine.logURL { NSWorkspace.shared.open(url) }
          }),
        ])
        return
      }
      app.workspace.reportConnection("Fox’s server stopped. Starting it again…")
      engine.resetRetryLimit()
      connect(local: true, previous: previous, delay: pause, replacing: true)
      return
    }
    showWelcome()
    retryCount += 1
    connect(local: true, previous: previous, delay: min(4_000, 250 << min(retryCount, 4)))
  }
  private func installUpdate(_ stage: UpdateStage, force: Bool) async throws -> Bool {
    guard let app, !startingUpdate, force || (app.canRestartForUpdate && main.attachedSheet == nil)
    else { return false }
    startingUpdate = true
    defer { startingUpdate = false }
    let target = Bundle.main.bundleURL.standardizedFileURL
    let swap = try await Task.detached(priority: .utility) {
      try UpdateSwap.prepare(stage, target: target, trust: UpdateTrust(running: target))
    }.value
    var armed = false
    defer {
      if !armed { try? FileManager.default.removeItem(at: swap.stage.directory) }
    }
    guard force || (app.canRestartForUpdate && main.attachedSheet == nil) else { return false }
    guard let remote = app.workspace.server as? RemoteServer else { return false }
    // The host accounts for work outside this window, such as scheduled jobs and hidden terminals.
    let handoff = UUID()
    var stoppedHost = false
    if app.destination?.local == true, engine.mayStopHost,
      await remote.reserveDesktopHandoff(handoff) {
      do {
        try await engine.stop()
        stoppedHost = true
      } catch {
        await remote.releaseDesktopHandoff(handoff)
        throw error
      }
    } else if !force {
      // Other owners keep their server. An unreachable or busy host postpones the restart.
      if app.destination?.local == true, engine.mayStopHost { return false }
      guard await remote.desktopIdle() else { return false }
    }
    let pipe = Pipe()
    let child = Process()
    child.executableURL = Bundle.main.executableURL
    child.arguments = [
      "--fox-update-worker", String(swap.stage.directory.lastPathComponent.dropFirst(".fox-replace-".count)),
    ]
    child.standardInput = pipe
    do { try child.run() }
    catch {
      if stoppedHost { restartEngine() }
      throw error
    }
    // Persist drafts synchronously before restarting. A connected external host keeps its work.
    app.saveOpenWorkspaces()
    updatePipe = pipe
    updateWorker = child
    armed = true
    NSApp.terminate(nil)
    return true
  }

  func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
    if updatePipe != nil { return .terminateNow }
    guard engine.mayStopHost else { return .terminateNow }
    switch app?.workspace.p.quitAction ?? .ask {
    case .keep:
      engine.detach()
      return .terminateNow
    case .stop:
      stopForQuit(sender)
      return .terminateLater
    case .ask:
      break
    }
    let alert = NSAlert()
    alert.messageText = "Quit Fox?"
    alert.informativeText = "Keep agents and terminals running in the background, or end local work and shut down the local server."
    alert.addButton(withTitle: "Keep working")
    alert.addButton(withTitle: "Stop everything")
    alert.addButton(withTitle: "Cancel")
    alert.buttons[2].keyEquivalent = "\u{1b}"
    alert.beginSheetModal(for: main) { [weak self] answer in
      guard let self else { sender.reply(toApplicationShouldTerminate: false); return }
      switch answer {
      case .alertFirstButtonReturn:
        engine.detach()
        sender.reply(toApplicationShouldTerminate: true)
      case .alertSecondButtonReturn:
        stopForQuit(sender)
      default:
        permissionRestart = false
        sender.reply(toApplicationShouldTerminate: false)
      }
    }
    return .terminateLater
  }
  private func stopForQuit(_ sender: NSApplication) {
    Task {
      do {
        try await engine.stop()
        sender.reply(toApplicationShouldTerminate: true)
      } catch {
        app?.workspace.report(error.localizedDescription)
        if app == nil { showEngineError(error.localizedDescription) }
        sender.reply(toApplicationShouldTerminate: false)
      }
    }
  }

  func application(_ application: NSApplication, open urls: [URL]) {
    for url in urls where DraftLink.handles(url) {
      if let workspace = app?.workspace, workspace.hasShell { workspace.openDraftLink(url) }
      else if let workspace = app?.workspace { workspace.pendingDraftLink = url }
      else { pendingPromptLink = url }
    }
  }

  func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool
  {
    main.makeKeyAndOrderFront(nil)
    return true
  }
  func applicationWillTerminate(_ notification: Notification) {
    engine.detach()
    app?.saveOpenWorkspaces()
    task?.cancel()
    if permissionRestart, Bundle.main.bundleURL.pathExtension == "app" {
      let pipe = Pipe()
      let restart = Process()
      restart.executableURL = URL(filePath: "/bin/sh")
      restart.arguments = ["-c", "read -r ignored; exec /usr/bin/open -a \"$1\"", "fox-restart", Bundle.main.bundlePath]
      restart.standardInput = pipe
      if (try? restart.run()) != nil { permissionRestartPipe = pipe }
    }
    if let updatePipe, updateWorker?.isRunning == true {
      try? updatePipe.fileHandleForWriting.write(contentsOf: Data([1]))
      // Leave the writer open until exit, so the worker cannot exchange a running bundle.
    }
  }
}
#endif
