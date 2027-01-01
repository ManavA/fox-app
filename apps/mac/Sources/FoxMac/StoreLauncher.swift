#if FOX_STORE
  import AppKit
  import FoxKit

  @MainActor final class Launcher: NSObject, NSApplicationDelegate {
    let main: NSWindow
    private(set) var welcome: StoreWelcome
    private var dress: Data?
    let store: PatientKeys
    private let defaults: UserDefaults

    init(store: any WorkspaceKeyStore = NativeKeychain(), defaults: UserDefaults = .standard,
      window: NSWindow? = nil
    ) {
      main = window ?? NSWindow(contentRect: NSRect(x: 0, y: 0, width: 680, height: 640),
        styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
      self.store = PatientKeys(store)
      self.defaults = defaults
      dress = defaults.data(forKey: "appearance")
      welcome = StoreWelcome(Style(Preferences.saved(dress)))
      super.init()
      self.store.whenSlow { [weak self] waits in
        guard let self, app == nil else { return }
        welcome.showKeychainWait(waits, recent.first)
      }
    }

    var app: Application?
    #if FOX_STORE_ENGINE
      lazy var engine = Engine()
      var access = FolderAccess.shared
      private var recovery = EngineRecovery()
      private var newFolder: URL?
      private var pendingFolders = [URL]()
      private let localPermissionsKey = "localPermissionsSetUp"
      private var offersPermissionChoice: Bool {
        !defaults.bool(forKey: localPermissionsKey) && !recent.contains(where: \.local)
      }
    #endif
    private let connectJoinNotices = ConnectJoinNotices()
    var pendingPromptLink: URL?
    var task: Task<Void, Never>?
    private var pending: URL?
    private var launched = false
    lazy var ask: (URL, Destination?) -> Void = { [weak self] in self?.confirm($0, previous: $1) }
    private var recent: [Destination] {
      get {
        defaults.data(forKey: "servers").flatMap {
          try? JSONDecoder().decode([Destination].self, from: $0)
        } ?? []
      }
      set { defaults.set(try? JSONEncoder().encode(newValue), forKey: "servers") }
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
      main.isReleasedWhenClosed = false
      main.contentMinSize = NSSize(width: 500, height: 610)
      main.center()
      #if FOX_STORE_ENGINE
        engine.onExit = { [weak self] in self?.engineStopped() }
      #endif
      wireWelcome()
      showWelcome()
      main.makeKeyAndOrderFront(nil)
      launched = true
      #if FOX_STORE_ENGINE
        if !pendingFolders.isEmpty { useThisMac(); return }
      #endif
      if let pending { confirm(pending) } else { resumeLast() }
      pending = nil
    }

    /// The first window wears the look and the language that the person chose in the workspace.
    private func dressWelcome() {
      let now = defaults.data(forKey: "appearance")
      guard now != dress else { return }
      dress = now
      welcome = StoreWelcome(Style(Preferences.saved(now)))
      wireWelcome()
    }

    func wireWelcome() {
      welcome.sample.run = { [weak self] in self?.sample() }
      welcome.pair = { [weak self] in self?.confirm($0) }
      welcome.cancel.run = { [weak self] in self?.showWelcome() }
      #if FOX_STORE_ENGINE
        welcome.offersPermissionChoice = offersPermissionChoice
        welcome.useThisMac = { [weak self] in self?.useThisMac() }
      #endif
      welcome.resume = { [weak self] destination in
        guard let parts = URLComponents(url: destination.base, resolvingAgainstBaseURL: false),
          Destination.allows(parts)
        else { return }
        self?.open(destination)
      }
    }

    func resumeLast() {
      guard let last = recent.first else { return }
      #if FOX_STORE_ENGINE
        if last.local { useThisMac(); return }
      #endif
      guard PlainAddress.accepted(last.base, in: defaults) else { ask(last.base, last); return }
      welcome.showReconnecting(last)
      connect(previous: last)
    }

    #if FOX_STORE_ENGINE
      func useThisMac() {
        access.restore()
        guard access.folders.isEmpty, pendingFolders.isEmpty else { connect(local: true); return }
        let panel = FolderAccess.panel()
        panel.beginSheetModal(for: main) { [weak self] answer in
          if answer == .OK, let folder = panel.url { self?.allow(folder) }
        }
      }

      func allow(_ folder: URL) {
        do {
          try access.keep(folder)
          newFolder = folder
          connect(local: true)
        } catch { welcome.showLocalProblem(error.localizedDescription) }
      }

      private func openFolders(_ folders: [URL]) {
        guard !folders.isEmpty else { return }
        guard let app else {
          let firstDrop = pendingFolders.isEmpty
          pendingFolders += folders
          if launched, firstDrop { useThisMac() }
          return
        }
        if !app.handleDockFolders(folders) { pendingFolders += folders }
      }

      private func engineStopped() {
        guard app == nil || app?.destination?.local == true else { return }
        let pause = recovery.pause()
        showWelcome()
        if let pause { connect(local: true, delay: pause) }
        else { welcome.showLocalProblem(NativeStrings.text("Fox stopped several times. Try again.")) }
      }

      /// The chosen folder becomes the first project, so the first chat has a place to work.
      private func addNewFolder(_ controller: Application) {
        guard let folder = newFolder else { return }
        newFolder = nil
        Task { [weak controller] in
          for _ in 0..<100 {
            guard let workspace = controller?.workspace else { return }
            if workspace.hasShell, !workspace.shell.stale,
              let place = workspace.localComputer, place.id == nil
            {
              workspace.showProjectPanel(input: ProjectFolder.path(in: folder.path, named: ""), place: place, picked: { project in
                let progress = FirstRunProgress(.standard)
                if progress.isComplete { workspace.newChat(project.id) } else { progress.project = project.id }
              })
              return
            }
            try? await Task.sleep(for: .milliseconds(100))
          }
        }
      }
    #endif

    private func open(_ destination: Destination) {
      #if FOX_STORE_ENGINE
        if destination.local { useThisMac(); return }
      #endif
      if PlainAddress.accepted(destination.base, in: defaults) { connect(previous: destination) }
      else { ask(destination.base, destination) }
    }

    private func couldNotResume(_ destination: Destination) -> Bool {
      guard welcome.reconnecting else { return false }
      welcome.showUnreachable(destination, NativeStrings.text("%@ can’t be reached. Check that it is on and that this Mac is on its network.").replacingOccurrences(of: "%@", with: destination.name))
      return true
    }

    func application(_ application: NSApplication, open urls: [URL]) {
      #if FOX_STORE_ENGINE
        openFolders(urls.filter { $0.isFileURL && FileDrop.isFolder($0) })
      #endif
      if let first = urls.first, Workspace.readsLink(first) {
        if let workspace = app?.workspace, workspace.hasShell { workspace.openLink(first) }
        else if let workspace = app?.workspace { workspace.pendingDraftLink = first }
        else { pendingPromptLink = first }
        return
      }
      guard let first = urls.first, let link = try? storeLink(first.absoluteString) else { return }
      if launched { confirm(link) } else { pending = link }
    }

    func confirm(_ link: URL, previous: Destination? = nil) {
      guard main.attachedSheet == nil,
        let base = previous?.base ?? (try? Destination.origin(link))
      else { return }
      main.makeKeyAndOrderFront(nil)
      let trust = "Only connect to a server you trust. It receives your pairing code, messages, selected file contents and terminal input. It can share project data and messages with the AI providers you choose there. Commands run on that server."
      let lines = (base.scheme == "http" ? [NativeStrings.text(PlainAddress.warning)] : []) + [base.absoluteString, NativeStrings.text(trust)]
      GeneralDialog.consent(app?.workspace.s ?? welcome.style, title: said("Connect to %1$@?", base.host ?? ""),
        message: lines.joined(separator: "\n\n"), allow: "Allow and Connect", symbol: "network") { [weak self] allowed in
        guard let self, allowed else { return }
        PlainAddress.accept(base, in: defaults)
        showWelcome()
        connect(previous: previous, link: previous == nil ? link : nil)
      }.present(on: main)
    }

    func showWelcome() {
      task?.cancel()
      app?.saveOpenWorkspaces()
      for child in app?.children ?? [] { child.main.close() }
      app?.closeQuickEntry()
      app?.attention.stop()
      app?.preferences?.close()
      app?.shellTask?.cancel()
      app?.terminalTask?.cancel()
      app = nil
      main.toolbar = nil
      main.styleMask.remove(.fullSizeContentView)
      main.titleVisibility = .visible
      main.title = clientName
      main.subtitle = ""
      NSApp.appearance = nil
      dressWelcome()
      main.appearance = welcome.appearance
      main.contentMinSize = NSSize(width: 500, height: 610)
      main.contentView = welcome
      #if FOX_STORE_ENGINE
        welcome.offersPermissionChoice = offersPermissionChoice
      #endif
      welcome.reset(recent.filter { !$0.local })
      let bar = NSMenu()
      let fox = NSMenu(title: clientName)
      bar.addItem(withTitle: clientName, action: nil, keyEquivalent: "").submenu = fox
      fox.addItem(
        withTitle: "Close", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
      fox.addItem(
        withTitle: "Quit \(clientName)", action: #selector(NSApplication.terminate(_:)),
        keyEquivalent: "q")
      let edit = NSMenu(title: "Edit")
      bar.addItem(withTitle: "Edit", action: nil, keyEquivalent: "").submenu = edit
      for (label, key, action) in [("Paste", "v", "paste:"), ("Select All", "a", "selectAll:")] {
        edit.addItem(withTitle: label, action: NSSelectorFromString(action), keyEquivalent: key)
      }
      NSApp.mainMenu = bar
    }

    func sample(hidden: Bool = false) {
      task?.cancel()
      welcome.secret.stringValue = ""
      let controller = Application(server: FixtureServer(sample: true), window: main)
      controller.disconnect = { [weak self] in self?.showWelcome() }
      app = controller
      controller.start(hidden: hidden)
      task = Task {
        for await state in controller.workspace.server.connection() {
          controller.connection(state)
          return
        }
      }
    }

    /// One computer that does not answer must not keep the window with the others closed.
    private func opening(_ state: ConnectionState, base: URL, previous: Destination?, local: Bool) -> Destination? {
      if case .ready(let info) = state { return Destination(base: base, environmentID: info.environmentID, local: local) }
      guard let previous, state != .connecting, recent.contains(where: { $0.environmentID != previous.environmentID })
      else { return nil }
      return previous
    }

    func connect(local: Bool = false, previous: Destination? = nil, link: URL? = nil, delay: Int = 0) {
      task?.cancel()
      #if FOX_STORE_ENGINE
        if local { welcome.showStarting() }
      #endif
      if !local {
        welcome.show(.connect)
        welcome.note.stringValue = NativeStrings.text("Connecting…")
        if store.waits { welcome.showKeychainWait(true, previous) }
      }
      task = Task { [self] in
        do {
          let model = FoxModel(instanceId: "codex", model: "default")
          let server: RemoteServer
          let base: URL
          #if FOX_STORE_ENGINE
            if delay > 0 { try await Task.sleep(for: .milliseconds(delay)) }
            let host = local ? try await engine.start() : nil
          #else
            let host: (base: URL, environmentID: String, credential: FoxCredential)? = nil
          #endif
          if let host {
            base = host.base
            server = try RemoteServer(base: base, credential: host.credential, model: model,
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
            return
          }
          for await state in server.connection() {
            try Task.checkCancellation()
            if app == nil, let destination = opening(state, base: base, previous: previous, local: local) {
              if link != nil {
                await Application.keepPairing(base, of: destination.environmentID, known: recent, store: store)
                _ = try? await server.changeRoutes(Application.startRoutes(of: destination), environmentID: destination.environmentID, store: store)
              }
              #if FOX_STORE_ENGINE
                var localSettings: JSONValue?
                var permissionProblem: String?
                if local {
                  if offersPermissionChoice, welcome.askFirst.state == .on {
                    do {
                      localSettings = try await server.projectSettingsRequest("server.updateSettings", [
                        "patch": .object(["defaultRuntimeMode": .string("approval-required")]),
                      ])
                    } catch {
                      localSettings = try await server.projectSettingsRequest("server.getSettings", [:])
                      permissionProblem = pageMessage(error)
                    }
                  } else {
                    localSettings = try? await server.projectSettingsRequest("server.getSettings", [:])
                  }
                }
              #endif
              let key = try? await store.workspaceKey(destination)
              try Task.checkCancellation()
              recent = [destination] + recent.filter { $0.base != base && !(local && $0.local) && $0.environmentID != destination.environmentID }.prefix(15)
              let screen = LastScreen.load(destination, store: store)?.1
              let controller = Application(
                server: server, window: main,
                destination: destination, workspaceKey: key, defaults: defaults, lastScreen: screen)
              controller.connectJoinNotices = connectJoinNotices
              controller.pairedEnvironments = recent.filter { !$0.local }
              controller.pairedSessionStore = store
              controller.waitsForHome = !state.isReady
              controller.computersPaired = { [weak self] in
                guard let self else { return }
                recent = recent.filter(\.local) + $0
              }
              controller.openHome = { [weak self] peer in
                self?.showWelcome()
                self?.open(peer)
              }
              controller.disconnect = { [weak self] in self?.showWelcome() }
              controller.signedOut = { [weak self] in
                self?.recent.removeAll { $0 == destination }
                LastScreen.forget(destination)
              }
              controller.workspace.pendingDraftLink = pendingPromptLink
              pendingPromptLink = nil
              app = controller
              #if FOX_STORE_ENGINE
                if local {
                  if let localSettings { controller.workspace.projectDefaults = localSettings.fields }
                  defaults.set(true, forKey: localPermissionsKey)
                }
                controller.folderAccess = access
                controller.shellArrived = { [weak self] in
                  guard let self else { return }
                  let folders = pendingFolders
                  pendingFolders = []
                  openFolders(folders)
                }
              #endif
              controller.start()
              controller.offerFirstRun(upgraded: previous != nil)
              #if FOX_STORE_ENGINE
                if local {
                  addNewFolder(controller)
                  if let permissionProblem { controller.workspace.report(permissionProblem) }
                }
              #endif
            }
            if let app {
              app.connection(state)
              continue
            }
            if let previous, state != .connecting, couldNotResume(previous) {
              if state == .needsPairing {
                welcome.note.stringValue = NativeStrings.text("%@ needs a new pairing link. Create one on that server and paste it above.").replacingOccurrences(of: "%@", with: previous.name)
              }
              return
            }
            #if FOX_STORE_ENGINE
              if local {
                switch state {
                case .needsPairing, .failed:
                  welcome.showLocalProblem(NativeStrings.text("Fox couldn’t open its local session. Try again."))
                  return
                case .waiting, .connecting, .ready: continue
                }
              }
            #endif
            switch state {
            case .needsPairing:
              welcome.note.stringValue = NativeStrings.text("Create a fresh pairing link on this server and try again.")
              return
            case .failed:
              welcome.note.stringValue = NativeStrings.text("Couldn’t connect. Check the address and pairing code.")
              return
            case .waiting:
              welcome.note.stringValue = NativeStrings.waitingForComputer(at: base)
            case .connecting, .ready: break
            }
          }
        } catch {
          #if FOX_STORE_ENGINE
            if local {
              if !Task.isCancelled { welcome.showLocalProblem((error as? EngineError)?.words ?? error.localizedDescription) }
              return
            }
          #endif
          if !Task.isCancelled, previous.map(couldNotResume) != true {
            welcome.note.stringValue = NativeStrings.text("Couldn’t open the session. Unlock your Mac and try again.")
          }
        }
      }
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool)
      -> Bool
    {
      main.makeKeyAndOrderFront(nil)
      return true
    }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
      FileEdit.quit(sender, app?.workspace.s ?? Style(Preferences())) { [weak self] in
        #if FOX_STORE_ENGINE
          if let self, engine.ownsRunningHost {
            app?.saveOpenWorkspaces()
            Task {
              try? await engine.stop()
              sender.reply(toApplicationShouldTerminate: true)
            }
            return .terminateLater
          }
        #endif
        return .terminateNow
      }
    }

    func applicationWillTerminate(_ notification: Notification) {
      app?.saveOpenWorkspaces()
      task?.cancel()
    }
  }
#endif
