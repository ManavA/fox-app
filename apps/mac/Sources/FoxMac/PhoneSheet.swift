import AppKit
import CoreImage.CIFilterBuiltins
import FoxKit

protocol PhonePairingHost: AnyObject, Sendable {
  func phoneAlertsSetup() async throws -> PhoneAlertsSetup
  func phoneCode(at base: URL, for session: PhoneSession?) async throws -> PhoneCode
  func closePhonePairingLink(_ id: String) async throws
  func phoneDevices() async throws -> PhoneDevices
}

extension RemoteServer: PhonePairingHost {
  func phoneDevices() async throws -> PhoneDevices {
    let answer: JSONValue = try await projectSettingsRequest("subscribeAuthAccess", [:])
    let snapshot = answer["payload"]
    let clients: [JSONValue] = snapshot?["clientSessions"]?.elements ?? []
    let sessions = clients.filter {
      $0["current"]?.bool != true && $0["pairedComputer"]?.bool != true
    }
    var waiting = Set<String>()
    let devices = sessions.compactMap { session -> (id: String, name: String)? in
      guard let id = session["sessionId"]?.string else { return nil }
      let client = session["client"]
      let system = [client?["os"]?.string, client?["browser"]?.string].compactMap { $0 }.joined(separator: " · ")
      if session["connected"]?.bool == false { waiting.insert(id) }
      return (id, client?["label"]?.string ?? (system.isEmpty ? session["subject"]?.string ?? id : system))
    }
    let codes: [JSONValue] = snapshot?["pairingLinks"]?.elements ?? []
    return PhoneDevices(devices: devices, openCodes: Set(codes.compactMap { $0["id"]?.string }), waiting: waiting)
  }
}

/// How a phone can reach the computer. A nil action means that this app cannot open that way.
@MainActor
struct PhoneRoutes {
  var local: () -> URL? = { nil }
  var openLocal: (() async throws -> Void)?
  var openTailscale: ((Int?) async throws -> Void)?
  /// A phone keeps the address of now.
  var paired: (() -> Void)?
}

@MainActor
final class PhoneSheet {
  enum Route: Equatable { case local, anywhere }

  let dialog: GeneralDialog
  private let style: Style
  private let host: any PhonePairingHost
  private let routes: PhoneRoutes
  private let alerts: (() -> Void)?
  private let permissions: Set<String>
  private var session: PhoneSession?
  private(set) var route: Route?
  private var address: PhoneAlertsSetup?
  private var code: PhoneCode?
  private var codeBase: URL?
  private var asking = false, restarting = false
  private var problem: String?
  private var device: PhoneDevices.Device?
  private var connected: Bool { device?.connected == true }
  var shownDevice: String? { device?.id }
  private var before: Set<String>?
  private weak var countdown: NSTextField?
  private var tasks: [Task<Void, Never>] = []
  private static let renderer = CIContext(options: [.useSoftwareRenderer: true])

  init(_ style: Style, language: String?, host: any PhonePairingHost, routes: PhoneRoutes,
    permissions: Set<String>, session: PhoneSession? = nil, route: PhoneSheet.Route? = nil, alerts: (() -> Void)? = nil
  ) {
    self.style = style
    self.host = host
    self.routes = routes
    self.permissions = permissions
    self.session = session
    self.alerts = alerts
    dialog = GeneralDialog(style, language: language, width: 440)
    self.route = route ?? (routes.local() == nil ? nil : .local)
  }

  func present(on window: NSWindow, closed: @escaping () -> Void = {}) {
    render()
    dialog.present(on: window) { [weak self] in
      self?.stop()
      closed()
    }
    tasks.append(Task { [weak self] in
      var second = 0
      while !Task.isCancelled {
        await self?.step(second)
        second += 1
        try? await Task.sleep(for: .seconds(1))
      }
    })
  }

  private func stop() {
    tasks.forEach { $0.cancel() }
    drop()
  }

  private func drop() {
    guard let code else { return }
    self.code = nil
    Task { [host] in try? await host.closePhonePairingLink(code.id) }
  }

  func step(_ second: Int, now: Date = .now) async {
    guard !connected else { return }
    if let waiting = device {
      if second % 2 == 1, let now = try? await host.phoneDevices().devices.first(where: { $0.id == waiting.id }), now.connected {
        show(now)
      }
      return
    }
    if before == nil { before = (try? await host.phoneDevices()).map { Set($0.devices.map(\.id)) } }
    if second % 3 == 0, routes.local() == nil || route == .anywhere {
      let next = try? await host.phoneAlertsSetup()
      if next != address || route == nil {
        address = next
        route = route ?? (tailscale == nil ? .local : .anywhere)
        render()
      }
    }
    if let code, code.expires <= now {
      if await wasUsed(code) { return }
      drop()
    }
    if code == nil { await ask(now) }
    if second % 2 == 1, let code, await wasUsed(code) { return }
    count(now)
  }

  /// The code is gone from the server before it expires when a device used it.
  private func wasUsed(_ code: PhoneCode) async -> Bool {
    guard let before, let list = try? await host.phoneDevices(), !list.openCodes.contains(code.id),
      let device = list.devices.first(where: { !before.contains($0.id) }) else { return false }
    self.code = nil
    routes.paired?()
    show(device)
    return true
  }

  private func show(_ next: PhoneDevices.Device) {
    device = next
    render()
    NSAccessibility.post(element: dialog.panel, notification: .announcementRequested, userInfo: [
      .announcement: NativeStrings.format(next.connected ? "%@ is connected" : "%@ is paired", next.name),
      .priority: NSAccessibilityPriorityLevel.high.rawValue,
    ])
  }

  private var tailscale: URL? {
    guard address?.state == "ready", let url = address?.url, url.scheme == "https",
      url.user == nil, url.password == nil, url.query == nil, url.fragment == nil else { return nil }
    return url
  }

  private var base: URL? {
    switch route {
    case .local: routes.local()
    case .anywhere: tailscale
    case nil: nil
    }
  }

  private func ask(_ now: Date) async {
    guard !asking, problem == nil, let base, permissions.contains("access:write") else { return }
    asking = true
    let wanted = session
    do {
      let next = try await host.phoneCode(at: base, for: wanted)
      if self.base == base, session == wanted, !tasks.contains(where: \.isCancelled) {
        code = next
        codeBase = base
      } else { try? await host.closePhonePairingLink(next.id) }
    } catch { problem = "Could not create the pairing code. Try again." }
    asking = false
    render()
  }

  private func count(_ now: Date) {
    guard let code else { return }
    let left = max(0, Int(code.expires.timeIntervalSince(now).rounded(.up)))
    countdown?.stringValue = NativeStrings.format("Expires in %@", "\(left / 60):" + String(format: "%02d", left % 60))
  }

  private func choose(_ next: Route) {
    guard next != route else { return }
    route = next
    change()
  }

  private func change() {
    let old = code
    code = nil
    problem = nil
    render()
    tasks.append(Task { [weak self, host] in
      if let old {
        if await self?.wasUsed(old) == true { return }
        try? await host.closePhonePairingLink(old.id)
      }
      await self?.step(0)
    })
  }

  func render() {
    dialog.clear()
    if let device {
      dialog.icon(device.connected ? "checkmark" : "iphone", device.connected ? .green : .teal)
      dialog.note(NativeStrings.format(device.connected ? "%@ is connected" : "%@ is paired", device.name), heading: true)
      if !device.connected { dialog.note("Waiting for it to connect. Keep Fox open on it.") }
      dialog.note("You can remove it at any time in Settings, under Connections.")
      if let alerts {
        dialog.button("Set up alerts", footer: true) { [weak self] in
          self?.dialog.close()
          alerts()
        }
      }
      let done = dialog.button("Done", primary: true, footer: true) { [weak self] in self?.dialog.close() }
      done.keyEquivalent = "\r"
      dialog.layout()
      return
    }
    dialog.note(session == nil ? "Use Fox on your phone" : "Open on another device", heading: true)
    if base != nil { dialog.note(session == nil ? "Scan this with the Fox app or the camera." : "Scan this with the camera of the other device.") }
    if permissions.contains("access:write") {
      if session != nil { access() }
      way()
      if base != nil { picture() } else { missing() }
    } else {
      dialog.note("This connection may not add devices. Open this page on the computer that runs Fox.")
    }
    dialog.button("Close", footer: true) { [weak self] in self?.dialog.close() }
    dialog.layout()
    count(.now)
  }

  private func access() {
    guard let session else { return }
    let watch = "Watch only", control = session.terminalID == nil ? "Allow replies" : "Allow terminal control"
    let titles = permissions.contains(session.controlScope) ? [watch, control] : [watch]
    let picker = Choice(dialog.text("Access"), titles.map(dialog.text), dialog.text(session.control ? control : watch)) { [weak self] title in
      guard let self, self.session?.control != (title == dialog.text(control)) else { return }
      self.session?.control = title == dialog.text(control)
      change()
    }
    dialog.add(picker, height: 28)
    dialog.note(session.control
      ? session.terminalID == nil ? "It can manage chats and projects, send messages, and approve requests on this computer."
        : "It can read chats and run commands in terminals on this computer."
      : session.terminalID == nil ? "It can read all chats and see the settings of this computer."
        : "It can read all chats, watch terminals and see the settings of this computer.")
  }

  private func way() {
    let row = Surface(), width = (dialog.contentWidth - 8) / 2
    for (index, item) in [("Same Wi-Fi", Route.local), ("From anywhere", .anywhere)].enumerated() {
      let button = SoftButton(dialog.text(item.0), route == item.1 ? .primary : .second, style: style) { [weak self] in
        self?.choose(item.1)
      }
      button.setAccessibilityRole(.radioButton)
      button.setAccessibilityValue(route == item.1 ? 1 : 0)
      row.put(button, CGFloat(index) * (width + 8), 0, width, SoftButton.height)
    }
    dialog.add(row, height: SoftButton.height)
  }

  private static let side: CGFloat = 196

  private func picture() {
    let row = Surface(), side = Self.side, edge = side + 24
    let paper = Surface()
    paper.paint(.white, 14)
    row.put(paper, (dialog.contentWidth - edge) / 2, 4, edge, edge)
    if let code, codeBase == base, let image = Self.image(code.url) {
      let view = NSImageView(image: image)
      view.setAccessibilityLabel(dialog.text("Pairing code for the phone"))
      paper.put(view, 12, 12, side, side)
    }
    let note = style.label("", -1, style.muted)
    note.alignment = .center
    row.put(note, 0, edge + 12, dialog.contentWidth, 20)
    countdown = note
    dialog.add(row, height: edge + 34)
    if let problem {
      dialog.note(problem)
      dialog.button("New code") { [weak self] in self?.change() }
    } else if route == .anywhere {
      dialog.note("The phone needs Tailscale too, signed in to the same account.")
    }
  }

  private func missing() {
    switch (route, address?.state) {
    case (nil, _): dialog.note("Loading…")
    case (.local, _):
      guard let open = routes.openLocal else {
        dialog.note("Fox opens on this network only from the computer that runs it. Choose From anywhere, or open this page there.")
        return
      }
      restart("Fox must restart once to open on this network. It restarts only when no agent is working, and only devices you pair get in.") { try await open() }
    case (_, "no-tailscale"):
      dialog.note("Tailscale, a free app, connects your own devices wherever they are. Install it here and on the phone, and sign in to the same account on both.")
      dialog.button("Get Tailscale") { Outside.open(URL(string: "https://tailscale.com/download")!) }
    case (_, "tailscale-off"):
      dialog.note("Tailscale is on this computer but not connected. Open it, sign in and turn it on. This page notices by itself.")
    case (_, "no-certificates"):
      dialog.note("Tailscale is connected, but HTTPS is off for your network. On its DNS page, turn on MagicDNS and HTTPS Certificates.")
      dialog.button("Open Tailscale’s DNS page") { Outside.open(URL(string: "https://login.tailscale.com/admin/dns")!) }
    case (_, .some):
      guard let open = routes.openTailscale else {
        dialog.note("Tailscale is ready. Open this page on the computer that runs Fox to share it with your own devices.")
        return
      }
      let port = address?.servePort
      restart("Fox must restart once to share itself through Tailscale. It restarts only when no agent is working, and only devices you pair get in.") { try await open(port) }
    case (_, nil): dialog.note("Loading…")
    }
  }

  private func restart(_ text: String, _ open: @escaping () async throws -> Void) {
    dialog.note(text)
    if let problem { dialog.note(problem) }
    dialog.button(restarting ? "Restarting Fox…" : "Allow and restart Fox", primary: true) { [weak self] in
      guard let self, !restarting else { return }
      restarting = true
      problem = nil
      render()
      Task { [weak self] in
        do {
          try await open()
          self?.dialog.close()
        } catch {
          self?.restarting = false
          if case FoxClientError.rejected(let reason) = error { self?.problem = reason }
          else { self?.problem = error.localizedDescription }
          self?.render()
        }
      }
    }.isEnabled = !restarting
  }

  private static func image(_ url: URL) -> NSImage? {
    let code = CIFilter.qrCodeGenerator()
    code.message = Data(url.absoluteString.utf8)
    code.correctionLevel = "M"
    guard let output = code.outputImage?.transformed(by: .init(scaleX: 8, y: 8)),
      let image = renderer.createCGImage(output, from: output.extent) else { return nil }
    return NSImage(cgImage: image, size: NSSize(width: side, height: side))
  }
}

extension Workspace {
  /// Shows the phone sheet, for the whole computer or for one chat or terminal of it. `chat` is an id of this window.
  func openOnDevice(chat: String? = nil, terminal: String? = nil, over other: NSWindow? = nil) {
    guard let window = other ?? window, window.attachedSheet == nil, phoneSheet == nil else { return }
    let app = owner?.root
    let split = ComputerID.split(chat ?? "")
    let peer = app?.computers.first { $0.id == split.computer }
    guard let host = (peer?.server ?? server) as? any PhonePairingHost else { return }
    let environment = split.computer ?? app?.homeID ?? ""
    let session = chat.map { _ in PhoneSession(environmentID: environment, threadID: split.id, terminalID: terminal) }
    presentPhone(host, permissions: peer?.facts.permissions ?? permissions, routes: phoneRoutes(peer), session: session, on: window)
  }

  func presentPhone(_ host: any PhonePairingHost, permissions: Set<String>, routes: PhoneRoutes,
    session: PhoneSession? = nil, route: PhoneSheet.Route? = nil, on window: NSWindow, alerts: (() -> Void)? = nil
  ) {
    let sheet = PhoneSheet(s, language: p.language, host: host, routes: routes, permissions: permissions,
      session: session, route: route, alerts: alerts)
    phoneSheet = sheet
    sheet.present(on: window) { [weak self] in
      let shown = self?.phoneSheet?.shownDevice
      self?.phoneSheet = nil
      self?.owner?.root.connections.sheetClosed(showed: shown)
    }
  }

  /// `peer` is another computer of this window; nil is the one it opened with.
  func phoneRoutes(_ peer: Computer?) -> PhoneRoutes {
    let app = owner?.root
    let base = peer?.facts.destination?.base ?? app?.destination?.base
    let outside = base.flatMap { ["127.0.0.1", "localhost", "::1", "[::1]"].contains($0.host ?? "") ? nil : $0 }
    guard peer == nil else { return PhoneRoutes(local: { outside }) }
    #if FOX_STORE
      return PhoneRoutes(local: { outside })
    #else
      return PhoneRoutes(local: { [weak app] in app?.phoneNetworkURL?() ?? outside },
        openLocal: app?.allowPhoneNetwork, openTailscale: app?.allowPhoneTailscale, paired: app?.phonePaired)
    #endif
  }
}
