#if FOX_STORE
  import AppKit
  import FoxKit

  @MainActor final class Launcher: NSObject, NSApplicationDelegate {
    let main = NSWindow(
      contentRect: NSRect(x: 0, y: 0, width: 680, height: 640),
      styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false
    )
    let welcome = StoreWelcome()
    let store: any WorkspaceKeyStore
    private let defaults: UserDefaults

    init(store: any WorkspaceKeyStore = NativeKeychain(), defaults: UserDefaults = .standard) {
      self.store = store
      self.defaults = defaults
      super.init()
    }

    var app: Application?
    private let connectJoinNotices = ConnectJoinNotices()
    private var pendingPairedProject: String?
    var pendingPromptLink: URL?
    var task: Task<Void, Never>?
    private var pending: URL?
    private var launched = false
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
      welcome.resume = { [weak self] destination in
        guard let parts = URLComponents(url: destination.base, resolvingAgainstBaseURL: false),
          Destination.allows(parts)
        else { return }
        if parts.scheme == "http" {
          self?.confirm(destination.base, previous: destination)
        } else {
          self?.connect(previous: destination)
        }
      }
      showWelcome()
      main.makeKeyAndOrderFront(nil)
      launched = true
      if let pending { confirm(pending) } else { resumeLast() }
      pending = nil
    }

    func resumeLast() {
      guard let last = recent.first else { return }
      welcome.showReconnecting(last)
      connect(previous: last)
    }

    private func couldNotResume(_ destination: Destination) -> Bool {
      guard welcome.reconnecting else { return false }
      welcome.showUnreachable(destination, "\(destination.name) can’t be reached. Check that it is on and that this Mac is on its network.")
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
          The connection to this computer is not encrypted. Use it only in a network you trust.

          \(alert.informativeText)
          """
      }
      alert.addButton(withTitle: "Cancel")
      alert.addButton(withTitle: "Allow and Connect")
      alert.beginSheetModal(for: main) { [weak self] response in
        guard let self, response == .alertSecondButtonReturn else { return }
        showWelcome()
        connect(previous: previous, link: previous == nil ? link : nil)
      }
    }

    func showWelcome() {
      task?.cancel()
      app?.saveOpenWorkspaces()
      for child in app?.children ?? [] { child.main.close() }
      for peer in app?.composerPeers.values.map({ $0 }) ?? [] {
        peer.main.close()
        for child in peer.children { child.main.close() }
      }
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

    private func connect(previous: Destination? = nil, link: URL? = nil) {
      task?.cancel()
      welcome.note.stringValue = "Connecting…"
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
            if case .ready(let info) = state, app == nil {
              let destination = Destination(
                base: base, environmentID: info.environmentID, local: false)
              let key = try await store.workspaceKey(destination)
              try Task.checkCancellation()
              recent = [destination] + recent.filter { $0.base != base }.prefix(7)
              let controller = Application(
                server: server, window: main,
                destination: destination, workspaceKey: key)
              controller.connectJoinNotices = connectJoinNotices
              controller.pairedEnvironments = recent
              controller.pairedSessionStore = store
              controller.openPairedProject = { [weak self] peer, project in
                guard let self else { return }
                showWelcome()
                pendingPairedProject = project
                connect(previous: peer)
              }
              controller.disconnect = { [weak self] in self?.showWelcome() }
              controller.signedOut = { [weak self] in
                self?.recent.removeAll { $0 == destination }
              }
              controller.workspace.pendingDraftLink = pendingPromptLink
              pendingPromptLink = nil
              app = controller
              controller.start()
              if let project = pendingPairedProject {
                pendingPairedProject = nil
                controller.workspace.newChat(project)
              }
              controller.offerFirstRun(upgraded: previous != nil)
            }
            if let app {
              app.connection(state)
              continue
            }
            if let previous, state != .connecting, couldNotResume(previous) {
              if state == .needsPairing {
                welcome.note.stringValue = "\(previous.name) needs a new pairing link. Create one on that server and paste it above."
              }
              return
            }
            switch state {
            case .needsPairing:
              welcome.note.stringValue = "Create a fresh pairing link on this server and try again."
              return
            case .failed:
              welcome.note.stringValue = "Couldn’t connect. Check the address and pairing code."
              return
            case .waiting: welcome.note.stringValue = "Server unavailable. Retrying…"
            case .connecting, .ready: break
            }
          }
        } catch {
          if !Task.isCancelled, previous.map(couldNotResume) != true {
            welcome.note.stringValue = "Couldn’t open the session. Unlock your Mac and try again."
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

    func applicationWillTerminate(_ notification: Notification) {
      app?.saveOpenWorkspaces()
      task?.cancel()
    }
  }
#endif
