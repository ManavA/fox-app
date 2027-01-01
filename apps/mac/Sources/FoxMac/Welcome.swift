import AppKit
import CryptoKit
import FoxKit

final class Welcome: Surface {
  lazy var field: NSSecureTextField = {
    let field = NSSecureTextField()
    field.placeholderString = NativeStrings.text("Paste pairing link")
    field.setAccessibilityLabel(NativeStrings.text("Pairing link"))
    field.target = submit
    field.action = #selector(ActionButton.invoke)
    field.controlSize = .large
    return field
  }()
  static var introduction: String {
    NativeStrings.text("Work with coding agents, review changes and run terminals side by side.")
  }
  let note = MaskingLabel(wrappingLabelWithString: Welcome.introduction)
  let local, pair, submit, back: ActionButton
  let heading: NSTextField
  private let canvas: NSColor
  let log: ActionButton
  var showLog = false { didSet { nameState() } }
  /// The computer has not answered yet, and Fox goes on trying.
  var stalled = false { didSet { nameState() } }
  private func nameState() {
    heading.stringValue = showLog ? NativeStrings.text("Fox couldn’t start") : stalled ? NativeStrings.text("Still connecting") : "Fox"
    needsLayout = true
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
  let progress = MaskingLabel(labelWithString: NativeStrings.text("Starting Fox…"))
  let logo = NSImageView()
  var pairing = false { didSet { needsLayout = true } }
  func labelLocal(_ source: String) {
    let name = NativeStrings.text(source)
    local.title = name
    local.setAccessibilityLabel(name)
    local.toolTip = name
  }
  init(_ s: Style, iconFile: String? = nil) {
    local = s.button(NativeStrings.text("Use Fox on this Mac")) {}
    pair = s.button(NativeStrings.text("Connect to another computer")) {}
    submit = s.button(NativeStrings.text("Connect")) {}
    back = s.button(NativeStrings.text("Back")) {}
    heading = s.label("Fox", 11, nil, .semibold)
    log = s.button(NativeStrings.text("Show log")) {}
    canvas = s.canvas
    super.init(frame: .zero)
    field.font = s.font(-1)
    appearance = s.appearance
    paint(s.canvas)
    let path = iconFile ?? Bundle.main.resourceURL?.appending(path: "AppIcon.icns").path
    logo.image = path.flatMap(NSImage.init(contentsOfFile:)) ?? NSApp?.applicationIconImage
    heading.alignment = .center
    progress.font = s.font(-1)
    progress.alignment = .center
    progress.textColor = s.text
    progress.setAccessibilityLabel(NativeStrings.text("Starting Fox…"))

    note.font = s.font(-1)
    note.alignment = .center
    note.textColor = s.text
    for b in [local, submit] {
      b.paint(s.accent, s.corner(10))
      b.contentTintColor = s.canvas
    }
    for b in [pair, back, log] { b.paint(s.panel, s.corner(10), s.line) }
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
    put(heading, x - 80, y + 81, 460, 36)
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
    if pairing {
      let height = min(36, ceil(field.intrinsicContentSize.height))
      put(field, x, y + 184 + floor((36 - height) / 2), 300, height)
    }
    put(back, x, y + 232, 99, 38)
    put(submit, x + 108, y + 232, 192, 38)
  }
}

#if !FOX_STORE
@MainActor final class Launcher: NSObject, NSApplicationDelegate {
  let main: NSWindow
  private(set) var welcome: Welcome
  private var dress: Data?
  let store: PatientKeys
  lazy var ask: (URL, @escaping () -> Void) -> Void = { [weak self] base, allow in
    if let self { PlainAddress.ask(base, main, allow) }
  }
  private var noteBeforeKeychain: String?
  private var waitsForKeychain = false
  var app: Application?
  private let connectJoinNotices = ConnectJoinNotices()
  var pendingPromptLink: URL?
  private var pendingFolders = [URL]()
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
  private var move: AppMove.Ready?
  private var moveEnded: ((Bool) -> Void)?
  private var moved: AppMove.Ready?
  private var quitsEverything = false
  private var sourceCleared = false
  private var crashNote: CrashNote?
  private var permissionRestartPipe: Pipe?
  private var handoffSettings: DesktopHandoff.Settings?
  private var waitingApp: Application?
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
    self.store = PatientKeys(store)
    dress = UserDefaults.standard.data(forKey: "appearance")
    welcome = Welcome(Style(Preferences.saved(dress)))
    main = window ?? NSWindow(
      contentRect: NSRect(x: 0, y: 0, width: 620, height: 510),
      styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
    super.init()
    self.store.whenSlow { [weak self] in self?.keychainWaits($0) }
  }

  static var keychainWords: String {
    [keychainAsks, keychainAdvice].map { NativeStrings.text($0) }.joined(separator: " ")
  }

  func keychainWaits(_ waits: Bool) {
    waitsForKeychain = waits
    let text = Self.keychainWords
    if waits {
      if noteBeforeKeychain == nil { noteBeforeKeychain = welcome.note.stringValue }
      welcome.note.stringValue = text
      waitingApp?.workspace.reportConnection(text)
      return
    }
    if welcome.note.stringValue == text { welcome.note.stringValue = noteBeforeKeychain ?? Welcome.introduction }
    if let workspace = waitingApp?.workspace, workspace.connectionNotice == text { workspace.reportConnection("") }
    noteBeforeKeychain = nil
  }

  /// Without the key, Fox neither reads nor replaces what it saved before.
  func keyForStart(_ destination: Destination) async -> SymmetricKey? { try? await store.workspaceKey(destination) }

  func startsHere(after state: ConnectionState, previous: Destination?, link: URL?) -> Bool {
    guard state == .needsPairing, link == nil, let previous, !previous.local,
      handoffSettings?.localEnvironmentEnabled != false else { return false }
    return store.lacksSignIn(previous)
  }

  func watchEngine() {
    engine.onExit = { [weak self] in
      guard self?.startingUpdate == false else { return }
      self?.restartEngine()
    }
  }

  func applicationDidFinishLaunching(_ notification: Notification) { takePlace() }

  func openMain(lastScreen: Bool = true) {
    main.title = clientName
    main.isReleasedWhenClosed = false
    main.contentMinSize = NSSize(width: 500, height: 430)
    main.center()
    if waitingApp == nil, !lastScreen || !showLastScreen() {
      main.appearance = welcome.appearance
      main.contentView = welcome
    }
    main.makeKeyAndOrderFront(nil)
    main.displayIfNeeded()
    CATransaction.flush()
    StartClock.drewFirstFrame()
  }

  func openFirstWindow() {
    if Bundle.main.bundleURL.pathExtension == "app" { crashNote = CrashNote.begin() }
    openMain()
    wireWelcome()
    Task { @MainActor [weak self] in self?.startAfterFirstWindow() }
  }

  /// The first window wears the look and the language that the person chose in the workspace.
  private func dressWelcome() {
    let now = UserDefaults.standard.data(forKey: "appearance")
    guard now != dress else { return }
    dress = now
    welcome = Welcome(Style(Preferences.saved(now)))
    wireWelcome()
  }

  func wireWelcome() {
    welcome.local.run = { [weak self] in
      guard let self else { return }
      engine.resetRetryLimit()
      retryCount = 0
      connect(local: true, previous: saved?.local == true ? saved : nil)
    }
    welcome.log.run = { [weak self] in
      if let url = self?.engine.logURL { Outside.open(url) }
    }
    welcome.pair.run = { [weak self] in self?.askForLink() }
    welcome.submit.run = { [weak self] in
      guard let self else { return }
      let value = welcome.field.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
      welcome.field.stringValue = ""
      guard let url = URL(string: value), value.utf8.count < 16384, (try? Destination.origin(url)) != nil else {
        welcome.note.stringValue = NativeStrings.text("Check the link and try again.")
        return
      }
      connect(local: false, link: url)
    }
    welcome.back.run = { [weak self] in self?.showWelcome() }
  }
  private func showLastScreen() -> Bool {
    guard let destination = saved, let appearance = UserDefaults.standard.data(forKey: "appearance"),
      let preferences = try? Preferences.decodeSaved(appearance), preferences.restore,
      let (key, screen) = LastScreen.load(destination, store: store)
    else { return false }
    let controller = Application(server: WaitingServer(), window: main, destination: destination, workspaceKey: key,
      lastScreen: screen, waiting: true)
    controller.placeWindow()
    waitingApp = controller
    return true
  }
  private func leaveLastScreen() {
    waitingApp?.save()
    waitingApp?.saveTask?.cancel()
    waitingApp = nil
    Motion.starting = false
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
    if saved?.local == false {
      UpdateSwap.markStarted(CommandLine.arguments)
      startedWell()
    }
    updater?.changed = { [weak self] in self?.app?.refreshUpdate() }
    updater?.install = { [weak self] stage, force in
      guard let self else { return false }
      return try await installUpdate(stage, force: force)
    }
    updater?.idle = { [weak self] in
      guard let self, let app else { return false }
      return app.canRestartForUpdate && main.attachedSheet == nil
    }
    updater?.waitsFor = { [weak self] in self?.app?.quitWork.agents.count ?? 0 }
    updater?.start()
    engine.computerWindow = { [weak self] in self?.app?.main }
    engine.computerPermissions = { [weak self] in self?.app?.localSetup?.explainComputerPermissions() }
    goBack()
  }

  /// To the computer of the last time.
  func goBack() {
    guard let previous = saved else {
      if handoffSettings?.localEnvironmentEnabled != false { connect(local: true) }
      return
    }
    connect(local: previous.local, previous: previous)
  }
  private func closeApplication() {
    app?.saveOpenWorkspaces()
    for child in app?.children ?? [] { child.main.close() }
    app?.closeQuickEntry()
    app?.attention.stop()
    app?.shellTask?.cancel()
    app?.preferences?.close()
    app?.localSetup?.close()
    app = nil
  }

  func showWelcome() {
    leaveLastScreen()
    task?.cancel()
    replacing = false
    closeApplication()
    localHost = nil
    dressWelcome()
    welcome.showLog = false
    welcome.stalled = false
    welcome.starting = false
    welcome.labelLocal("Use Fox on this Mac")
    main.styleMask.remove(.fullSizeContentView)
    main.titleVisibility = .visible
    main.title = clientName
    main.subtitle = ""
    NSApp.appearance = nil
    main.appearance = welcome.appearance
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
    if waitingApp != nil { showWelcome() }
    main.contentView = welcome
    welcome.pairing = true
    welcome.stalled = false
    welcome.starting = false
    welcome.labelLocal("Use Fox on this Mac")
    welcome.note.stringValue = NativeStrings.text("Paste a fresh pairing link from the other computer.")
    welcome.layoutSubtreeIfNeeded()
    main.makeFirstResponder(welcome.field)
  }
  private func plainBase(previous: Destination?, link: URL?) -> URL? {
    let base = link.map { try? Destination.origin($0) } ?? previous.flatMap { Application.startRoutes(of: $0).first }
    return base.flatMap { PlainAddress.accepted($0, in: .standard) ? nil : $0 }
  }

  func connect(local: Bool, previous: Destination? = nil, link: URL? = nil, delay: Int = 0,
    replacing: Bool = false) {
    if !local, let base = plainBase(previous: previous, link: link) {
      if link == nil { showWelcome() }
      ask(base) { [weak self] in
        PlainAddress.accept(base, in: .standard)
        self?.connect(local: false, previous: previous, link: link)
      }
      return
    }
    task?.cancel()
    self.replacing = replacing
    welcome.showLog = false
    welcome.stalled = false
    welcome.starting = local
    welcome.note.stringValue = local ? Welcome.introduction : NativeStrings.text("Connecting…")
    noteBeforeKeychain = nil
    if waitsForKeychain { keychainWaits(true) }
    task = Task { [self] in
      do {
        if delay > 0 { try await Task.sleep(for: .milliseconds(delay)) }
        let model = FoxModel(instanceId: "codex", model: "default")
        let server: RemoteServer
        let base: URL
        var known = previous
        var otherFolder = false
        if local {
          let host = try await engine.start()
          localHost = host
          known = previous.map { _ in Destination(base: host.base, environmentID: host.environmentID, local: true) }
          otherFolder = previous.map { $0.local && $0.environmentID != host.environmentID } == true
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
            routes: Application.startRoutes(of: previous), model: model,
            expectedEnvironmentID: previous.environmentID, store: store)
        } else {
          throw FoxClientError.invalidEndpoint
        }
        for await state in server.connection() {
          try Task.checkCancellation()
          if app == nil, startsHere(after: state, previous: previous, link: link) {
            if waitingApp != nil { showWelcome() }
            connect(local: true)
            return
          }
          if app == nil || self.replacing, let destination = opening(state, base: base, previous: known, local: local) {
            if link != nil {
              await Application.keepPairing(base, of: destination.environmentID, known: paired, store: store)
              _ = try? await server.changeRoutes(Application.startRoutes(of: destination), environmentID: destination.environmentID, store: store)
            }
            let key = await keyForStart(destination)
            try Task.checkCancellation()
            UserDefaults.standard.set(try JSONEncoder().encode(destination), forKey: "destination")
            let defaults = UserDefaults.standard
            let importKey = "nativeDesktopDraftsImported:" + destination.environmentID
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
            let before = waitingApp ?? (self.replacing ? app : nil)
            let place = otherFolder ? nil : before?.workspace.composerPlace
            let screen = otherFolder ? nil : before?.workspace.lastScreen
            let placed = before?.placed == true
            waitingApp?.save()
            waitingApp?.saveTask?.cancel()
            if self.replacing {
              self.replacing = false
              closeApplication()
            }
            let controller = Application(
              server: server, window: main, destination: destination, workspaceKey: key, lastScreen: screen)
            controller.placed = placed
            waitingApp = nil
            if !local { paired = [destination] + paired.filter { $0.environmentID != destination.environmentID } }
            controller.connectJoinNotices = connectJoinNotices
            controller.pairedEnvironments = paired
            controller.pairedSessionStore = store
            controller.waitsForHome = !state.isReady
            controller.computersPaired = { [weak self] in self?.paired = $0 }
            controller.openHome = { [weak self] peer in
              self?.showWelcome()
              self?.connect(local: false, previous: peer)
            }
            controller.disconnect = { [weak self] in self?.showWelcome() }
            if storage != nil {
              let drafts = handoff.drafts(for: destination.environmentID)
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
            controller.crashNote = crashNote
            crashNote = nil
            controller.mayStopHost = { [weak self] in self?.engine.mayStopHost == true }
            controller.quitEverything = { [weak self] in
              self?.quitsEverything = true
              NSApp.terminate(nil)
            }
            controller.backgroundServiceRunning = { [weak self] in self?.engine.backgroundRunning == true }
            controller.workspace.updater = updater
            controller.refreshUpdate()
            controller.shellArrived = { [weak self] in
              guard let self else { return }
              let folders = pendingFolders
              pendingFolders = []
              openFolders(folders)
              if otherFolder {
                otherFolder = false
                app?.workspace.report("Fox opened a different data folder than last time. It shows the chats and settings of this folder.")
              }
            }
            controller.updateStarted = { [weak self] in
              UpdateSwap.markStarted(CommandLine.arguments)
              self?.startedWell()
            }
            welcome.starting = false
            if local {
              controller.localSetup = EngineSetup(controller, server: server, local: true)
              controller.localSetup?.hasComputerChannel = engine.allowsComputerControl
              if Bundle.main.bundleURL.pathExtension == "app", AppMove.live?.needed != true {
                controller.localSetup?.model.command = engine.command
                engine.command?.refresh()
              }
              controller.localSetup?.allowControlFromPage = { [weak self] yes in self?.engine.allowControlFromPage(yes) }
              controller.phoneNetworkURL = { [weak self] in
                guard let self, let host = localHost else { return nil }
                return engine.localNetworkURL(for: host)
              }
              if engine.mayStopHost {
                controller.allowPhoneNetwork = { [weak self, weak controller] in
                  guard let self, let controller, app === controller else { throw FoxClientError.disconnected }
                  guard Engine.localNetworkAddress() != nil else {
                    throw FoxClientError.rejected("Connect this Mac to a private network and try again.")
                  }
                  try await allowPhonePairing(controller, server: server, destination: destination) { $0.allowLocalNetwork = true }
                }
                controller.sharedRoutes = (engine.opened?.localNetwork == true, engine.opened?.tailscalePort != nil)
                if controller.sharedRoutes.local && !engine.allowLocalNetwork { controller.closingRoutes.insert(.local) }
                if controller.sharedRoutes.tailscale && engine.tailscalePort == nil { controller.closingRoutes.insert(.anywhere) }
                controller.portNote = engine.portNote
                controller.phonePaired = { [engine] in engine.keepPort() }
                let close = { [weak self, weak controller] in
                  while let self, let controller, app === controller, !Task.isCancelled {
                    do {
                      return try await allowPhonePairing(controller, server: server, destination: destination, pairs: false) { _ in }
                    } catch FoxClientError.rejected {
                      try await Task.sleep(for: .seconds(15))
                    }
                  }
                }
                controller.closePhoneRoute = { [weak self, weak controller] route in
                  guard let self, let controller, app === controller else { throw FoxClientError.disconnected }
                  // The choice holds from now on, also when agents keep this server busy.
                  try engine.closeRoute(tailscale: route == .anywhere)
                  let waits = !controller.closingRoutes.isEmpty
                  controller.closingRoutes.insert(route)
                  if !waits { try await close() }
                }
                if !controller.closingRoutes.isEmpty { Task { try? await close() } }
                controller.allowPhoneTailscale = { [weak self, weak controller] port in
                  guard let self, let controller, app === controller else { throw FoxClientError.disconnected }
                  try await allowPhonePairing(controller, server: server, destination: destination) { $0.tailscalePort = port ?? 443 }
                }
              }
              if let key { Task { [engine] in await engine.superAgent.unlock(with: key) } }
              engine.superAgent.warnStillKept = { [weak controller] in
                controller?.workspace.report(NativeStrings.text("It is off now, but it may come back when Fox restarts") + ". "
                  + NativeStrings.text("Fox could not delete your saved permission. Restart Fox and turn it off again."))
              }
              controller.localSetup?.forgetSuperAgent = { [engine] in try await engine.endSuperAgent() }
              controller.localSetup?.superAgent.observe(controller) { $0.superAgentChanged() }
              controller.localSetup?.superAgent.start(server.observeGeneralHostConfiguration())
              controller.localSetup?.permissions.restart = { [weak self] in
                self?.permissionRestart = true
                // A server that goes on keeps what macOS allowed before, and this app cannot ask through it.
                self?.quitsEverything = true
                NSApp.terminate(nil)
              }
              controller.restartMoved = { [weak self] ready, ended in
                self?.move = ready
                self?.moveEnded = ended
                self?.permissionRestart = true
                self?.quitsEverything = true
                NSApp.terminate(nil)
              }
            }
            controller.connection(state)
            controller.start()
            if key == nil {
              controller.workspace.report(NativeStrings.text("Fox could not open your keychain. It does not keep drafts and tabs this time."))
            }
            if let place { controller.workspace.composerPlace = place }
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
            if local { controller.localSetup?.resumePermissions() }
            if resumePhonePairing {
              resumePhonePairing = false
              if let firstRun = controller.firstRun { firstRun.pairPhone() } else { controller.workspace.openOnDevice() }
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
              if link != nil { welcome.note.stringValue = NativeStrings.text("That link couldn’t be used. Create a fresh pairing link.") }
            }
            return
          case .failed(let text):
            if local { showEngineError(text) } else { showConnectionError(text) }
            return
          case .waiting:
            waitingApp?.connection(state)
            welcome.stalled = true
            welcome.note.stringValue = local ? NativeStrings.text("Server unavailable. Retrying…")
              : NativeStrings.waitingForComputer(at: base)
          case .connecting, .ready: break
          }
        }
      } catch {
        guard !Task.isCancelled else { return }
        if self.replacing { restartEngine() }
        else if local { showEngineError((error as? EngineError)?.words ?? error.localizedDescription) }
        else { showConnectionError(error.localizedDescription) }
      }
    }
  }
  /// One computer that does not answer must not keep the window with the others closed.
  private func opening(_ state: ConnectionState, base: URL, previous: Destination?, local: Bool) -> Destination? {
    if case .ready(let info) = state { return Destination(base: base, environmentID: info.environmentID, local: local) }
    guard !replacing, let previous, state != .connecting, paired.contains(where: { $0.environmentID != previous.environmentID })
    else { return nil }
    return previous
  }
  private func allowPhonePairing(
    _ controller: Application, server: RemoteServer, destination: Destination, pairs: Bool = true, open: (Engine) -> Void
  ) async throws {
    guard destination.local, engine.mayStopHost else { throw FoxClientError.disconnected }
    let handoff = UUID()
    guard await server.reserveDesktopHandoff(handoff) else {
      throw FoxClientError.rejected("Fox is busy. Try again after current work finishes.")
    }
    guard app === controller, engine.mayStopHost else {
      await server.releaseDesktopHandoff(handoff)
      throw FoxClientError.disconnected
    }
    do { try await engine.stop() }
    catch {
      await server.releaseDesktopHandoff(handoff)
      throw error
    }
    open(engine)
    engine.resetRetryLimit()
    resumePhonePairing = pairs
    showWelcome()
    connect(local: true, previous: destination)
  }

  func showEngineError(_ message: String) {
    showConnectionError(message)
    welcome.starting = false
    welcome.labelLocal("Try again")
    welcome.showLog = true
  }
  private func showConnectionError(_ message: String) {
    if waitingApp != nil { showWelcome() }
    main.contentView = welcome
    welcome.stalled = false
    welcome.note.stringValue = NativeStrings.text(message)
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
            if let url = self?.engine.logURL { Outside.open(url) }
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
    FileEdit.quit(sender, app?.workspace.s ?? Style(Preferences()), stayed: { [weak self] in self?.stayOpen() }) { [weak self] in self?.quitReply(sender) ?? .terminateNow }
  }

  private func quitReply(_ sender: NSApplication) -> NSApplication.TerminateReply {
    if updatePipe != nil { return .terminateNow }
    // macOS itself quits Fox for some permissions, and opens it again.
    let everything = quitsEverything || app?.localSetup?.permissions.isOpen == true
      || app?.localSetup?.superAgent.state.asking == true
    quitsEverything = false
    switch QuitStep.next(app?.workspace.p.quitAction ?? .ask, mayStop: engine.mayStopHost, everything: everything,
      work: app?.quitWork ?? QuitWork(known: false)) {
    case .leave:
      guard move != nil else { return .terminateNow }
      finishMove(sender, restarts: false)
      return .terminateLater
    case .keep:
      engine.detach()
      return .terminateNow
    case .stop:
      stopForQuit(sender)
      return .terminateLater
    case .ask, .confirmStop: break
    }
    let dialog = { [weak self] (answer: @escaping (QuitChoice) -> Void) in
      quitDialog(self?.app?.workspace.s ?? Style(Preferences()), work: self?.app?.quitWork ?? QuitWork(known: false),
        stopping: everything) { choice, ticked in
        self?.rememberQuit(choice, ticked: ticked, everything: everything)
        answer(choice)
      }
    }
    guard let host = Application.questionWindow([main] + (app?.children.map(\.main) ?? []), front: sender.keyWindow) else {
      NSApp.activate()
      var choice = QuitChoice.cancel
      dialog { choice = $0 }.runAlone()
      switch choice {
      case .keep:
        engine.detach()
        return .terminateNow
      case .stop:
        stopForQuit(sender)
        return .terminateLater
      case .cancel: return .terminateCancel
      }
    }
    dialog { [weak self] choice in
      guard let self else { sender.reply(toApplicationShouldTerminate: false); return }
      switch choice {
      case .keep:
        engine.detach()
        sender.reply(toApplicationShouldTerminate: true)
      case .stop: stopForQuit(sender)
      case .cancel: sender.reply(toApplicationShouldTerminate: false)
      }
    }.present(on: host)
    return .terminateLater
  }

  /// A single "Quit and Stop Everything" is never remembered.
  private func rememberQuit(_ choice: QuitChoice, ticked: Bool, everything: Bool) {
    if choice == .cancel {
      stayOpen()
      app?.localSetup?.permissions.restartCancelled()
      return
    }
    guard !everything else { return }
    let action = choice == .keep ? QuitAction.keep : .stop
    if let kept = action.remembered(ticked: ticked) { app?.rememberQuit(kept) }
  }

  private func stopForQuit(_ sender: NSApplication) {
    Task {
      do {
        try await engine.stop()
        if move != nil { finishMove(sender, restarts: true) } else { sender.reply(toApplicationShouldTerminate: true) }
      } catch {
        app?.front.workspace.report(error.localizedDescription)
        if app == nil { showEngineError((error as? EngineError)?.words ?? error.localizedDescription) }
        stayOpen(failed: true)
        sender.reply(toApplicationShouldTerminate: false)
      }
    }
  }

  /// The last step before Fox quits: its work has stopped, and nobody can cancel any more.
  private func finishMove(_ sender: NSApplication, restarts: Bool) {
    guard let move else { return sender.reply(toApplicationShouldTerminate: true) }
    Task {
      let done = await Task.detached { (try? move.finish()) != nil }.value
      if done {
        self.move = nil
        moved = move
      } else {
        stayOpen(failed: true)
        if restarts { restartEngine() }
      }
      sender.reply(toApplicationShouldTerminate: done)
    }
  }

  private func stayOpen(failed: Bool = false) {
    permissionRestart = false
    guard let move else { return }
    self.move = nil
    Task.detached { move.discard() }
    moveEnded?(failed)
  }

  private func startedWell() {
    guard !sourceCleared, Bundle.main.bundleURL.pathExtension == "app" else { return }
    sourceCleared = true
    Task.detached(priority: .utility) {
      AppMove.clearSource(CommandLine.arguments, bundle: Bundle.main.bundleURL)
      AppMove.tidy(URL(filePath: "/Applications")) { try FileManager.default.trashItem(at: $0, resultingItemURL: nil) }
    }
  }

  func application(_ application: NSApplication, open urls: [URL]) {
    openFolders(urls.filter { $0.isFileURL && $0.hasDirectoryPath })
    for url in urls where Workspace.readsLink(url) {
      if let workspace = app?.workspace, workspace.hasShell { workspace.openLink(url) }
      else if let workspace = app?.workspace { workspace.pendingDraftLink = url }
      else { pendingPromptLink = url }
    }
  }

  /// A folder dropped on the Dock icon. It waits until the window has its projects.
  private func openFolders(_ folders: [URL]) {
    guard !folders.isEmpty else { return }
    guard let app, app.workspace.hasShell, app.workspace.connected else { pendingFolders += folders; return }
    main.makeKeyAndOrderFront(nil)
    guard app.destination?.local == true else {
      app.workspace.report(NativeStrings.text("This window works on another computer. Add the folder there."))
      return
    }
    for folder in folders { app.workspace.addFolder(folder) }
  }

  func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool
  {
    main.makeKeyAndOrderFront(nil)
    return true
  }
  func applicationWillTerminate(_ notification: Notification) {
    engine.detach()
    CrashNote.end()
    app?.saveOpenWorkspaces()
    waitingApp?.save()
    task?.cancel()
    if permissionRestart, !Outside.recordsOnly, Bundle.main.bundleURL.pathExtension == "app" {
      let pipe = Pipe()
      let restart = Process()
      restart.executableURL = URL(filePath: "/bin/sh")
      restart.arguments = ["-c", "read -r ignored; app=$1; shift; exec /usr/bin/open -a \"$app\" --args \"$@\"", "fox-restart",
        moved?.target.path ?? Bundle.main.bundlePath] + (moved?.move.startArguments ?? [])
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
