#if FOX_STORE
  import AppKit
  import FoxKit

  @MainActor final class Launcher: NSObject, NSApplicationDelegate {
    let main = NSWindow(
      contentRect: NSRect(x: 0, y: 0, width: 680, height: 640),
      styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false
    )
    let welcome = StoreWelcome()
    let store: PatientKeys
    private let defaults: UserDefaults

    init(store: any WorkspaceKeyStore = NativeKeychain(), defaults: UserDefaults = .standard) {
      self.store = PatientKeys(store)
      self.defaults = defaults
      super.init()
      self.store.whenSlow { [weak self] waits in
        guard let self, app == nil else { return }
        welcome.showKeychainWait(waits, recent.first)
      }
    }

    var app: Application?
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
      welcome.sample.run = { [weak self] in self?.sample() }
      welcome.pair = { [weak self] in self?.confirm($0) }
      welcome.cancel.run = { [weak self] in self?.showWelcome() }
      welcome.resume = { [weak self] destination in
        guard let parts = URLComponents(url: destination.base, resolvingAgainstBaseURL: false),
          Destination.allows(parts)
        else { return }
        self?.open(destination)
      }
      showWelcome()
      main.makeKeyAndOrderFront(nil)
      launched = true
      if let pending { confirm(pending) } else { resumeLast() }
      pending = nil
    }

    func resumeLast() {
      guard let last = recent.first else { return }
      guard PlainAddress.accepted(last.base, in: defaults) else { ask(last.base, last); return }
      welcome.showReconnecting(last)
      connect(previous: last)
    }

    private func open(_ destination: Destination) {
      if PlainAddress.accepted(destination.base, in: defaults) { connect(previous: destination) }
      else { ask(destination.base, destination) }
    }

    private func couldNotResume(_ destination: Destination) -> Bool {
      guard welcome.reconnecting else { return false }
      welcome.showUnreachable(destination, NativeStrings.text("%@ can’t be reached. Check that it is on and that this Mac is on its network.").replacingOccurrences(of: "%@", with: destination.name))
      return true
    }

    func application(_ application: NSApplication, open urls: [URL]) {
      if let first = urls.first, DraftLink.handles(first) {
        if let workspace = app?.workspace, workspace.hasShell { workspace.openDraftLink(first) }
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
      let alert = NSAlert()
      alert.messageText = "Connect to \(base.host ?? "")?"
      alert.informativeText = """
        \(base.absoluteString)

        Only connect to a server you trust. It receives your pairing code, messages, selected file contents and terminal input. It can share project data and messages with the AI providers you choose there. Commands run on that server.
        """
      if base.scheme == "http" {
        alert.informativeText = """
          \(PlainAddress.warning)

          \(alert.informativeText)
          """
      }
      alert.addButton(withTitle: "Cancel")
      alert.addButton(withTitle: "Allow and Connect")
      alert.beginSheetModal(for: main) { [weak self] response in
        guard let self, response == .alertSecondButtonReturn else { return }
        PlainAddress.accept(base, in: defaults)
        showWelcome()
        connect(previous: previous, link: previous == nil ? link : nil)
      }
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
      main.appearance = nil
      main.contentMinSize = NSSize(width: 500, height: 610)
      main.contentView = welcome
      welcome.reset(recent)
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
    private func opening(_ state: ConnectionState, base: URL, previous: Destination?) -> Destination? {
      if case .ready(let info) = state { return Destination(base: base, environmentID: info.environmentID, local: false) }
      guard let previous, state != .connecting, recent.contains(where: { $0.environmentID != previous.environmentID })
      else { return nil }
      return previous
    }

    private func connect(previous: Destination? = nil, link: URL? = nil) {
      task?.cancel()
      welcome.show(.connect)
      welcome.note.stringValue = NativeStrings.text("Connecting…")
      task = Task { [self] in
        do {
          let model = FoxModel(instanceId: "codex", model: "default")
          let server: RemoteServer
          let base: URL
          if let link {
            base = try Destination.origin(link)
            server = try RemoteServer(pairingLink: link, model: model, store: store)
          } else if let previous {
            base = previous.base
            server = try RemoteServer(
              base: base, credential: .stored, model: model,
              expectedEnvironmentID: previous.environmentID, store: store)
          } else {
            return
          }
          for await state in server.connection() {
            try Task.checkCancellation()
            if app == nil, let destination = opening(state, base: base, previous: previous) {
              let key = try? await store.workspaceKey(destination)
              try Task.checkCancellation()
              recent = [destination] + recent.filter { $0.base != base && $0.environmentID != destination.environmentID }.prefix(15)
              let screen = LastScreen.load(destination, store: store)?.1
              let controller = Application(
                server: server, window: main,
                destination: destination, workspaceKey: key, lastScreen: screen)
              controller.connectJoinNotices = connectJoinNotices
              controller.pairedEnvironments = recent
              controller.pairedSessionStore = store
              controller.waitsForHome = !state.isReady
              controller.computersPaired = { [weak self] in self?.recent = $0 }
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
              controller.start()
              controller.offerFirstRun(upgraded: previous != nil)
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
            switch state {
            case .needsPairing:
              welcome.note.stringValue = NativeStrings.text("Create a fresh pairing link on this server and try again.")
              return
            case .failed:
              welcome.note.stringValue = NativeStrings.text("Couldn’t connect. Check the address and pairing code.")
              return
            case .waiting: welcome.note.stringValue = NativeStrings.text("Server unavailable. Retrying…")
            case .connecting, .ready: break
            }
          }
        } catch {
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
      FileEdit.quit(sender, app?.workspace.s ?? Style(Preferences())) { .terminateNow }
    }

    func applicationWillTerminate(_ notification: Notification) {
      app?.saveOpenWorkspaces()
      task?.cancel()
    }
  }
#endif
