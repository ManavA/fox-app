import AppKit
import FoxKit

final class Welcome: Surface {
  lazy var field: NSSecureTextField = {
    let field = NSSecureTextField()
    field.placeholderString = "Pairing link"
    field.setAccessibilityLabel("Pairing link")
    field.target = submit
    field.action = #selector(ActionButton.invoke)
    field.controlSize = .large
    return field
  }()
  static let introduction =
    "Review code, answer agents and run terminals side by side.\nFox starts its engine on this Mac. To use another computer, paste a link from its Fox Settings → Sharing & access."
  let note = NSTextField(wrappingLabelWithString: Welcome.introduction)
  let local, pair, submit, back: ActionButton
  let heading: NSTextField
  let log: ActionButton
  var showLog = false {
    didSet {
      heading.stringValue = showLog ? "Fox couldn’t start" : "Fox"
      needsLayout = true
    }
  }
  var starting = false {
    didSet {
      local.isEnabled = !starting
      if starting { local.title = "Starting Engine…" }
      needsLayout = true
    }
  }
  let logo = NSImageView()
  var pairing = false { didSet { needsLayout = true } }
  init(_ s: Style, iconFile: String? = nil) {
    local = s.button("Use Fox on this Mac") {}
    pair = s.button("Paste a pairing link") {}
    submit = s.button("Connect") {}
    back = s.button("Back") {}
    heading = s.label("Fox", 11, nil, .semibold)
    log = s.button("Engine Log…") {}
    super.init(frame: .zero)
    paint(s.canvas)
    let path = iconFile ?? Bundle.main.resourceURL?.appending(path: "AppIcon.icns").path
    logo.image = path.flatMap(NSImage.init(contentsOfFile:)) ?? NSApp?.applicationIconImage
    heading.alignment = .center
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
  override func layout() {
    super.layout()
    let x = floor(bounds.midX - 150)
    let y = floor(bounds.midY - 170)
    put(logo, bounds.midX - 45, y - 8, 90, 90)
    put(heading, x, y + 81, 300, 36)
    put(note, x - 80, y + 122, 460, 72)
    local.isHidden = pairing
    pair.isHidden = pairing
    if pairing { field.isHidden = false }
    submit.isHidden = !pairing
    back.isHidden = !pairing
    put(local, x, y + 204, 300, 40)
    put(pair, x, y + 254, showLog ? 154 : 300, 40)
    log.isHidden = !showLog || pairing
    put(log, x + 164, y + 254, 136, 40)
    if pairing { put(field, x, y + 204, 300, 36) }
    put(back, x, y + 252, 99, 38)
    put(submit, x + 108, y + 252, 192, 38)
  }
}

#if !FOX_STORE
@MainActor final class Launcher: NSObject, NSApplicationDelegate {
  let main = NSWindow(
    contentRect: NSRect(x: 0, y: 0, width: 620, height: 510),
    styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
  let welcome = Welcome(Style(Preferences()))
  let store = NativeKeychain()
  var app: Application?
  var task: Task<Void, Never>?
  let engine = Engine()
  var localHost: Engine.Host?
  var retryCount = 0
  var saved: Destination? {
    UserDefaults.standard.data(forKey: "destination").flatMap {
      try? JSONDecoder().decode(Destination.self, from: $0)
    }
  }
  func applicationDidFinishLaunching(_ notification: Notification) {
    main.title = clientName
    main.isReleasedWhenClosed = false
    main.contentMinSize = NSSize(width: 500, height: 430)
    main.center()
    showWelcome()
    main.makeKeyAndOrderFront(nil)
    engine.onExit = { [weak self] in self?.restartEngine() }
    welcome.local.run = { [weak self] in
      guard let self else { return }
      engine.resetRetryLimit()
      retryCount = 0
      connect(local: true, previous: saved?.local == true ? saved : nil)
    }
    welcome.log.run = { [weak self] in
      if let url = self?.engine.logURL { NSWorkspace.shared.activateFileViewerSelecting([url]) }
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
    connect(local: saved?.local ?? true, previous: saved)
  }
  func showWelcome() {
    task?.cancel()
    app?.save()
    for child in app?.children ?? [] { child.main.close() }
    app?.closeQuickEntry()
    app?.attention.stop()
    app?.shellTask?.cancel()
    app?.preferences?.close()
    app = nil
    localHost = nil
    welcome.showLog = false
    welcome.starting = false
    welcome.local.title = "Use Fox on this Mac"
    main.styleMask.remove(.fullSizeContentView)
    main.titleVisibility = .visible
    main.titlebarAppearsTransparent = false
    main.title = clientName
    main.subtitle = ""
    main.contentView = welcome
    if welcome.pairing {
      welcome.field.stringValue = ""
      welcome.field.removeFromSuperview()
    }
    welcome.pairing = false
    welcome.note.stringValue = Welcome.introduction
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
    welcome.pairing = true
    welcome.starting = false
    welcome.local.title = "Use Fox on this Mac"
    welcome.note.stringValue = "Paste a fresh link from Fox Settings → Sharing & access."
    welcome.layoutSubtreeIfNeeded()
    main.makeFirstResponder(welcome.field)
  }
  func connect(local: Bool, previous: Destination? = nil, link: URL? = nil, delay: Int = 0) {
    task?.cancel()
    welcome.showLog = false
    welcome.starting = local
    welcome.note.stringValue = local ? "Getting your workspace ready." : "Connecting…"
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
          if case .ready(let info) = state, app == nil {
            let destination = Destination(
              base: base, environmentID: info.environmentID, local: local)
            let key = try await store.workspaceKey(destination)
            try Task.checkCancellation()
            UserDefaults.standard.set(try JSONEncoder().encode(destination), forKey: "destination")
            let controller = Application(
              server: server, window: main, destination: destination, workspaceKey: key)
            controller.disconnect = { [weak self] in self?.showWelcome() }
            app = controller
            if local { controller.localSetup = EngineSetup(controller, server: server, base: base) }
            controller.start()
            if local, !UserDefaults.standard.bool(forKey: "nativeSetupOffered") {
              UserDefaults.standard.set(true, forKey: "nativeSetupOffered")
              controller.localSetup?.start()
            }
          }
          if let app {
            app.connection(state)
            continue
          }
          switch state {
          case .needsPairing:
            if local { showEngineError("Fox couldn’t open its local session. Try the engine again.") }
            else {
              askForLink()
              if link != nil { welcome.note.stringValue = "That link couldn’t be used. Create a fresh pairing link." }
            }
            return
          case .failed(let text):
            if local { showEngineError(text) } else { welcome.note.stringValue = text }
            return
          case .waiting: welcome.note.stringValue = "Server unavailable. Retrying…"
          case .connecting, .ready: break
          }
        }
      } catch {
        guard !Task.isCancelled else { return }
        if local { showEngineError(error.localizedDescription) }
        else { welcome.note.stringValue = error.localizedDescription }
      }
    }
  }
  func showEngineError(_ message: String) {
    welcome.starting = false
    welcome.note.stringValue = message
    welcome.local.title = "Retry Engine"
    welcome.showLog = true
  }
  func restartEngine() {
    guard app?.destination?.local == true || localHost != nil else { return }
    let previous = saved
    showWelcome()
    retryCount += 1
    connect(local: true, previous: previous, delay: min(4_000, 250 << min(retryCount, 4)))
  }
  func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
    guard engine.mayStopHost else { return .terminateNow }
    let alert = NSAlert()
    alert.messageText = "Quit Fox?"
    alert.informativeText = "Keep agents and terminals running in the background, or end local work and stop the engine."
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
      default: sender.reply(toApplicationShouldTerminate: false)
      }
    }
    return .terminateLater
  }
  func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool
  {
    main.makeKeyAndOrderFront(nil)
    return true
  }
  func applicationWillTerminate(_ notification: Notification) {
    app?.save()
    task?.cancel()
  }
}
#endif
