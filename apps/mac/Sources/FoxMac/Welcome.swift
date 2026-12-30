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
    "Review code, answer agents and run terminals side by side.\nOpen Fox on this Mac to connect locally. For another computer, copy a link from its Fox Settings → Sharing & access."
  let note = NSTextField(wrappingLabelWithString: Welcome.introduction)
  let local, pair, submit, back: ActionButton
  let heading: NSTextField
  let logo = NSImageView()
  var pairing = false { didSet { needsLayout = true } }
  init(_ s: Style) {
    local = s.button("Use Fox on this Mac") {}
    pair = s.button("Paste a pairing link") {}
    submit = s.button("Connect") {}
    back = s.button("Back") {}
    heading = s.label("Fox Native", 11, nil, .semibold)
    super.init(frame: .zero)
    paint(s.canvas)
    logo.image =
      Bundle.main.url(forResource: "AppIcon", withExtension: "icns").flatMap(
        NSImage.init(contentsOf:)) ?? NSApp.applicationIconImage
    heading.alignment = .center
    note.font = s.font(-1)
    note.alignment = .center
    note.textColor = s.text
    for b in [local, submit] {
      b.paint(s.accent, 10)
      b.contentTintColor = s.canvas
    }
    for b in [pair, back] { b.paint(s.panel, 10, s.line) }
  }
  required init?(coder: NSCoder) { fatalError() }
  override func layout() {
    super.layout()
    let x = floor(bounds.midX - 150)
    let y = floor(bounds.midY - 170)
    put(logo, bounds.midX - 45, y - 8, 90, 90)
    put(heading, x, y + 81, 300, 36)
    put(note, x - 80, y + 128, 460, 70)
    local.isHidden = pairing
    pair.isHidden = pairing
    if pairing { field.isHidden = false }
    submit.isHidden = !pairing
    back.isHidden = !pairing
    put(local, x, y + 204, 300, 40)
    put(pair, x, y + 254, 300, 40)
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
  var localOwner: LocalOwner?
  var saved: Destination? {
    UserDefaults.standard.data(forKey: "destination").flatMap {
      try? JSONDecoder().decode(Destination.self, from: $0)
    }
  }
  func applicationDidFinishLaunching(_ notification: Notification) {
    main.title = "Fox Native"
    main.isReleasedWhenClosed = false
    main.contentMinSize = NSSize(width: 500, height: 430)
    main.center()
    showWelcome()
    main.makeKeyAndOrderFront(nil)
    welcome.local.run = { [weak self] in self?.connect(local: true) }
    welcome.pair.run = { [weak self] in self?.askForLink(nil) }
    welcome.submit.run = { [weak self] in
      guard let self else { return }
      let value = welcome.field.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
      welcome.field.stringValue = ""
      guard let url = URL(string: value), value.utf8.count < 16384 else {
        welcome.note.stringValue = "Check the link and try again."
        return
      }
      connect(local: localOwner != nil, link: url)
    }
    welcome.back.run = { [weak self] in self?.showWelcome() }
    if let saved { connect(local: saved.local, previous: saved) }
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
    localOwner = nil
    main.styleMask.remove(.fullSizeContentView)
    main.titleVisibility = .visible
    main.titlebarAppearsTransparent = false
    main.title = "Fox Native"
    main.subtitle = ""
    main.contentView = welcome
    if welcome.pairing {
      welcome.field.stringValue = ""
      welcome.field.removeFromSuperview()
    }
    welcome.pairing = false
    welcome.note.stringValue = Welcome.introduction
    let bar = NSMenu()
    for title in ["Fox Native", "Edit"] {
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
          withTitle: "Quit Fox Native", action: #selector(NSApplication.terminate(_:)),
          keyEquivalent: "q")
      }
    }
    NSApp.mainMenu = bar
  }
  func askForLink(_ owner: LocalOwner?) {
    task?.cancel()
    localOwner = owner
    welcome.pairing = true
    welcome.note.stringValue =
      owner == nil
      ? "Paste a fresh link from Fox Settings → Sharing & access."
      : "Fox is running on this Mac. Paste a link from its Access settings to pair this app."
    welcome.layoutSubtreeIfNeeded()
    main.makeFirstResponder(welcome.field)
  }
  func connect(local: Bool, previous: Destination? = nil, link: URL? = nil) {
    task?.cancel()
    welcome.note.stringValue = local ? "Looking for Fox on this Mac…" : "Connecting…"
    task = Task { [self] in
      do {
        let owner =
          local
          ? try await LocalOwner.discover(
            expectedID: localOwner?.environmentID ?? previous?.environmentID) : nil
        try Task.checkCancellation()
        if local && owner == nil { throw FoxClientError.invalidEndpoint }
        let model = FoxModel(instanceId: "codex", model: "default")
        let server: RemoteServer
        let base: URL
        if let link {
          let address = try Destination.origin(link)
          if let owner {
            guard ["127.0.0.1", "localhost"].contains(address.host),
              address.port == owner.base.port, address.path.isEmpty, address.scheme == "http"
            else { throw FoxClientError.environmentChanged }
            var canonical = URLComponents(url: link, resolvingAgainstBaseURL: false)
            canonical?.host = owner.base.host
            guard let target = canonical?.url else { throw FoxClientError.invalidEndpoint }
            base = owner.base
            server = try RemoteServer(
              pairingLink: target, model: model, expectedEnvironmentID: owner.environmentID,
              store: store)
          } else {
            base = address
            server = try RemoteServer(pairingLink: link, model: model, store: store)
          }
        } else {
          guard let url = owner?.base ?? previous?.base,
            let id = owner?.environmentID ?? previous?.environmentID
          else { throw FoxClientError.invalidEndpoint }
          base = url
          server = try RemoteServer(
            base: base, credential: .stored, model: model, expectedEnvironmentID: id, store: store)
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
            controller.start()
          }
          if let app {
            app.connection(state)
            continue
          }
          switch state {
          case .needsPairing:
            askForLink(owner)
            if link != nil {
              welcome.note.stringValue = "That link couldn’t be used. Create a fresh pairing link."
            }
            return
          case .failed(let text):
            welcome.note.stringValue = text
            return
          case .waiting: welcome.note.stringValue = "Server unavailable. Retrying…"
          case .connecting, .ready: break
          }
        }
      } catch {
        guard !Task.isCancelled else { return }
        welcome.note.stringValue =
          local && link == nil && error as? FoxClientError == .invalidEndpoint
          ? "No verified Fox server found. Open Fox and try again, or paste a pairing link."
          : error.localizedDescription
      }
    }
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
