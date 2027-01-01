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
    return PhoneDevices(access: answer["payload"])
  }
}

/// Fox opens only on private networks. A public, shared or VPN address is a network too, but a closed one.
enum PhoneNetwork: Equatable {
  case none, closed, open

  init(_ addresses: [String]?) {
    guard let addresses, !addresses.isEmpty else { self = .none; return }
    self = addresses.contains(where: Self.isPrivate) ? .open : .closed
  }

  static func isPrivate(_ address: String) -> Bool {
    let fields = address.split(separator: ".", omittingEmptySubsequences: false)
    let bytes = fields.compactMap { UInt8($0) }
    guard fields.count == 4, bytes.count == 4 else { return false }
    return bytes[0] == 10 || (bytes[0] == 172 && (16...31).contains(bytes[1]))
      || (bytes[0] == 192 && bytes[1] == 168)
  }
}

/// How a phone can reach the computer. A nil action means that this app cannot open that way.
@MainActor
struct PhoneRoutes {
  var local: () -> URL? = { nil }
  var network: () -> PhoneNetwork = { .open }
  var openLocal: (() async throws -> Void)?
  var openTailscale: ((Int?) async throws -> Void)?
  /// A phone keeps the address of now.
  var paired: ((PhoneDevices.Device) -> Void)?
  var isPhone: (PhoneDevices.Device) -> Bool = { $0.kind != .other }
}

extension PhoneDevices {
  /// Every device but this one and paired computers.
  init(access snapshot: JSONValue?) {
    let devices = (snapshot?["clientSessions"]?.elements ?? []).filter {
      $0["current"]?.bool != true && $0["pairedComputer"]?.bool != true
    }.compactMap { Device($0) }
    let codes = Set((snapshot?["pairingLinks"]?.elements ?? []).compactMap { $0["id"]?.string })
    self.init(devices, openCodes: codes)
  }
}

extension PhoneDevices.Device {
  init?(_ session: JSONValue) {
    guard let id = session["sessionId"]?.string else { return nil }
    let client = session["client"], os = client?["os"]?.string, label = client?["label"]?.string
    let system = [os, client?["browser"]?.string].compactMap { $0 }.joined(separator: " · ")
    // Phone app 1.0.0 says neither its kind nor its system, and the server takes it for a desktop.
    let oldPhone = os == nil && client?["userAgent"]?.string?.hasPrefix("FoxApp") == true && label != "Fox on this Mac"
    let kind: Kind = switch client?["deviceType"]?.string {
    case "mobile": .phone
    case "tablet": .tablet
    default: oldPhone ? .phone : .other
    }
    self.init(id: id, name: label ?? (system.isEmpty ? session["subject"]?.string : system), kind: kind,
      connected: session["connected"]?.bool != false, added: session["issuedAt"]?.string ?? "")
  }

  /// Whoever used the code of a phone is a phone, whatever it says about itself.
  @MainActor var phoneState: String {
    switch (kind, connected) {
    case (.tablet, true): "Your tablet is connected"
    case (.tablet, false): "Your tablet is paired"
    case (_, true): "Your phone is connected"
    case (_, false): "Your phone is paired"
    }
  }
}

@MainActor
final class PhoneSheet {
  enum Route: Equatable { case local, anywhere }

  let dialog: GeneralDialog
  private let style: Style
  private let host: any PhonePairingHost
  private let routes: PhoneRoutes
  private let alerts: (() -> Void)?
  /// Shows the list of devices, where one can be removed.
  private let devices: (() -> Void)?
  /// A test replaces it.
  var openPage: (URL) -> Void = { Outside.open($0) }
  private let permissions: Set<String>
  private var session: PhoneSession?
  private(set) var route: Route?
  private var address: PhoneAlertsSetup?
  private var code: PhoneCode?
  private var codeBase: URL?
  private var asking = false, restarting = false
  private var stopped = false
  private var codeChoice = 0
  private var problem: String?
  private var previousCodeExpired = false
  private var device: PhoneDevices.Device?
  private var connected: Bool { device?.connected == true }
  var shownDevice: String? { device?.id }
  var onDone: (() -> Void)?
  private var before: Set<String>?
  private var earlier: [PhoneDevices.Device] = []
  private var network = PhoneNetwork.open
  private weak var countdown: NSTextField?
  private weak var copyButton: ActionButton?
  private var tasks: [Task<Void, Never>] = []
  private static let renderer = CIContext(options: [.useSoftwareRenderer: true])

  init(_ style: Style, language: String?, host: any PhonePairingHost, routes: PhoneRoutes,
    permissions: Set<String>, session: PhoneSession? = nil, route: PhoneSheet.Route? = nil, alerts: (() -> Void)? = nil, devices: (() -> Void)? = nil
  ) {
    self.style = style
    self.host = host
    self.routes = routes
    self.permissions = permissions
    self.session = session
    self.alerts = alerts
    self.devices = devices
    dialog = GeneralDialog(style, language: language, width: 440)
    network = routes.network()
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

  func stop() {
    stopped = true
    tasks.forEach { $0.cancel() }
    drop()
  }

  private func drop() {
    guard let code else { return }
    self.code = nil
    Task {
      // A phone can use the code in the moment in which the person closes the sheet.
      if let device = await user(of: code) { return routes.paired?(device) ?? () }
      try? await host.closePhonePairingLink(code.id)
    }
  }

  func step(_ second: Int, now: Date = .now) async {
    guard !stopped, !connected else { return }
    if let waiting = device {
      if second % 2 == 1, let now = try? await host.phoneDevices().devices.first(where: { $0.id == waiting.id }),
        device == waiting, !stopped, !Task.isCancelled, now.connected {
        show(now)
      }
      return
    }
    if network != routes.network() {
      network = routes.network()
      render()
    }
    if before == nil, code == nil, let list = try? await host.phoneDevices() {
      before = Set(list.devices.map(\.id))
      earlier = list.devices.filter(routes.isPhone)
      if !earlier.isEmpty { render() }
    }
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
      guard self.code?.id == code.id else { return }
      previousCodeExpired = true
      drop()
      render()
    }
    if code == nil { await ask(now) }
    if second % 2 == 1, let code, await wasUsed(code) { return }
    count(now)
  }

  /// The code is gone from the server before it expires when a device used it.
  private func user(of code: PhoneCode) async -> PhoneDevices.Device? {
    guard let list = try? await host.phoneDevices(), !list.openCodes.contains(code.id) else { return nil }
    return list.devices.filter { before?.contains($0.id) != true }.max { $0.added < $1.added }
  }

  private func wasUsed(_ code: PhoneCode, for previousChoice: Int? = nil) async -> Bool {
    let choice = previousChoice ?? codeChoice
    guard codeChoice == choice, let device = await user(of: code), !stopped, !Task.isCancelled, codeChoice == choice else { return false }
    self.code = nil
    routes.paired?(device)
    show(device)
    return true
  }

  private func show(_ next: PhoneDevices.Device) {
    device = next
    render()
    NSAccessibility.post(element: dialog.panel, notification: .announcementRequested, userInfo: [
      .announcement: state(next),
      .priority: NSAccessibilityPriorityLevel.high.rawValue,
    ])
  }

  private func state(_ device: PhoneDevices.Device) -> String {
    guard session != nil, device.kind == .other, let name = device.name else { return dialog.text(device.phoneState) }
    return NativeStrings.format(device.connected ? "%@ is connected" : "%@ is paired", name)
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
    guard !stopped, !Task.isCancelled, !asking, problem == nil, let base, permissions.contains("access:write") else { return }
    asking = true
    let wanted = session
    do {
      let next = try await host.phoneCode(at: base, for: wanted)
      if !stopped, self.base == base, session == wanted, !Task.isCancelled {
        code = next
        codeBase = base
      } else { try? await host.closePhonePairingLink(next.id) }
    } catch { problem = "Could not create the pairing code. Try again." }
    asking = false
    if !stopped { render() }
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
    codeChoice += 1
    let choice = codeChoice
    code = nil
    problem = nil
    previousCodeExpired = false
    render()
    tasks.append(Task { [weak self, host] in
      if let old {
        if await self?.wasUsed(old, for: choice) == true { return }
        try? await host.closePhonePairingLink(old.id)
      }
      await self?.step(0)
    })
  }

  func render() {
    dialog.clear()
    copyButton = nil
    if let device {
      dialog.icon(device.connected ? "checkmark" : "iphone", device.connected ? .green : .teal)
      let title = state(device)
      dialog.note(title, heading: true)
      if let name = device.name, !title.contains(name) { dialog.note(name) }
      if !device.connected { dialog.note("Waiting for it to connect. Keep Fox open on it.") }
      dialog.note("You can remove it at any time in Settings, under Connections.")
      if let devices {
        dialog.button("Connections") { [weak self] in
          self?.dialog.close()
          devices()
        }
      }
      if let alerts {
        dialog.button("Set up alerts", footer: true) { [weak self] in
          self?.dialog.close()
          alerts()
        }
      }
      dialog.button("Pair another", footer: true) { [weak self] in
        self?.device = nil
        self?.before = nil
        self?.change()
      }
      let done = dialog.button("Done", primary: true, footer: true) { [weak self] in
        guard let self else { return }
        dialog.close()
        onDone?()
      }
      done.keyEquivalent = "\r"
      dialog.layout()
      return
    }
    dialog.note(session == nil ? "Use Fox on your phone" : "Open on another device", heading: true)
    if session == nil { for device in earlier.prefix(3) { dialog.add(PhoneMark(device, style: style), height: 36) } }
    if base != nil, !ScreenMask.on {
      if session == nil {
        if route == .local {
          dialog.note("Same Wi-Fi is ready. Connect both devices to this network.")
        } else {
          dialog.note("The phone needs Tailscale too, signed in to the same account.")
        }
        dialog.note("Open Fox on your phone or scan with its camera.")
      } else {
        dialog.note("Scan this with the camera of the other device.")
      }
    }
    if permissions.contains("access:write") {
      if session != nil { access() }
      if session == nil { dialog.note("No Fox account needed.") }
      way()
      if base == nil { missing() } else if ScreenMask.on { dialog.note(Self.hiddenCode) } else { picture() }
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
    for (index, item) in [("Same Wi-Fi", Route.local), ("Tailscale, from anywhere", .anywhere)].enumerated() {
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
  static let hiddenCode = "The code is hidden. Turn off “Hide private details” in Settings to scan it."

  private func picture() {
    let row = Surface(), side = Self.side, edge = side + 24
    let paper = Surface()
    paper.paint(.white, 14)
    row.put(paper, (dialog.contentWidth - edge) / 2, 4, edge, edge)
    if let code, codeBase == base, let image = Self.image(code.url) {
      let view = NSImageView(image: image)
      view.setAccessibilityLabel(dialog.text("Pairing code for the phone"))
      paper.put(view, 12, 12, side, side)
    } else if problem == nil {
      let spinner = NSProgressIndicator()
      spinner.style = .spinning
      spinner.controlSize = .small
      spinner.setAccessibilityLabel(dialog.text("Creating a pairing code…"))
      paper.put(spinner, (edge - 20) / 2, (edge - 20) / 2, 20, 20)
      spinner.startAnimation(nil)
    }
    let note = style.label("", -1, style.muted)
    note.alignment = .center
    row.put(note, 0, edge + 12, dialog.contentWidth, 20)
    countdown = note
    dialog.add(row, height: edge + 34)
    if session != nil, let code, codeBase == base, code.expires > .now {
      copyButton = dialog.button("Copy link", footer: true) { [weak self] in
        guard let self, !stopped, !ScreenMask.on, self.code?.id == code.id,
          codeBase == base, code.expires > .now else { return }
        SourceList.copy(code.url.absoluteString)
        let copied = dialog.text("Copied")
        copyButton?.title = copied
        copyButton?.setAccessibilityLabel(copied)
      }
    }
    if let problem {
      dialog.note(problem)
      dialog.button("New code") { [weak self] in self?.change() }
    } else if code != nil {
      if previousCodeExpired { dialog.note("The old code expired. Scan the new code.") }
      dialog.note("This code works once.")
    } else {
      dialog.note(previousCodeExpired ? "The pairing code expired." : "Creating a pairing code…")
    }
  }

  private func missing() {
    switch (route, address?.state) {
    case (nil, _):
      let line = Surface()
      let spinner = NSProgressIndicator()
      spinner.style = .spinning
      spinner.controlSize = .small
      spinner.setAccessibilityLabel(dialog.text("Loading…"))
      spinner.startAnimation(nil)
      line.put(spinner, 0, 2, 16, 16)
      line.put(style.label(dialog.text("Loading…"), -1, style.muted), 24, 0, dialog.contentWidth - 24, 20)
      dialog.add(line, height: 20)
    case (.local, _):
      guard network == .open else {
        dialog.note(network == .none ? "This Mac is on no network that a phone can join. Connect it to Wi-Fi, or choose From anywhere."
          : "Fox opens only on private networks, and this Mac is on a public one or a VPN. Turn off the VPN, join a private Wi-Fi, or choose From anywhere.")
        return
      }
      guard let open = routes.openLocal else {
        dialog.note("Fox opens on this network only from the computer that runs it. Choose From anywhere, or open this page there.")
        return
      }
      restart("Fox must restart once to open on this network. It restarts only when no agent is working, and only devices you pair get in.") { try await open() }
    case (.anywhere, "ready") where address?.url == nil:
      dialog.note("Tailscale is getting its address ready.")
    case (_, "no-tailscale"):
      dialog.note("Tailscale, a free app, connects your own devices wherever they are. Install it here and on the phone, and sign in to the same account on both.")
      dialog.button("Get Tailscale") { [weak self] in self?.openPage(URL(string: "https://tailscale.com/download")!) }
    case (_, "tailscale-off"):
      dialog.note("Tailscale is on this computer but not connected. Open it, sign in and turn it on. This page notices by itself.")
    case (_, "no-certificates"):
      dialog.note("Tailscale is connected, but HTTPS is off for your network. On its DNS page, turn on MagicDNS and HTTPS Certificates.")
      dialog.button("Open Tailscale’s DNS page") { [weak self] in self?.openPage(URL(string: "https://login.tailscale.com/admin/dns")!) }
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

/// A phone that is connected or paired, with a green mark.
@MainActor final class PhoneMark: Surface {
  init(_ device: PhoneDevices.Device, style: Style) {
    super.init(frame: .zero)
    let check = Self.check(style)
    let title = style.softLabel(NativeStrings.text(device.phoneState), 13, .medium)
    let words = NSStackView(views: [title] + (device.name.map { [style.softLabel($0, 11, muted: true)] } ?? []))
    words.orientation = .vertical
    words.alignment = .leading
    words.spacing = 1
    let row = NSStackView(views: [check, words])
    row.alignment = .centerY
    row.spacing = 10
    row.translatesAutoresizingMaskIntoConstraints = false
    addSubview(row)
    NSLayoutConstraint.activate([
      row.leadingAnchor.constraint(equalTo: leadingAnchor), row.centerYAnchor.constraint(equalTo: centerYAnchor),
      row.trailingAnchor.constraint(lessThanOrEqualTo: trailingAnchor),
    ])
    setAccessibilityElement(true)
    setAccessibilityRole(.staticText)
    setAccessibilityLabel([NativeStrings.text(device.phoneState), device.name].compactMap { $0 }.joined(separator: ", "))
  }

  required init?(coder: NSCoder) { fatalError() }

  static func check(_ style: Style) -> NSImageView {
    let check = NSImageView()
    check.image = NSImage(systemSymbolName: "checkmark.circle.fill", accessibilityDescription: nil)?
      .withSymbolConfiguration(.init(pointSize: 20, weight: .semibold))
    check.contentTintColor = style.green
    check.setAccessibilityElement(false)
    return check
  }
}

extension Workspace {
  /// Shows the phone sheet, for the whole computer or for one chat or terminal of it. `chat` is an id of this window.
  func openOnDevice(chat: String? = nil, terminal: String? = nil, computer: String? = nil, over other: NSWindow? = nil) {
    guard let window = other ?? window, window.attachedSheet == nil, phoneSheet == nil else { return }
    let app = owner?.root
    let split = ComputerID.split(chat ?? "")
    let target = chat ?? ComputerID.any(computer)
    let peer = self.computer(for: target)
    guard let host = commandServer(for: target) as? any PhonePairingHost else { return }
    let environment = split.computer ?? app?.homeID ?? ""
    let session = chat.map { _ in PhoneSession(environmentID: environment, threadID: split.id, terminalID: terminal) }
    presentPhone(host, permissions: peer?.facts.permissions ?? permissions, routes: phoneRoutes(peer), session: session, on: window)
  }

  func presentPhone(_ host: any PhonePairingHost, permissions: Set<String>, routes: PhoneRoutes,
    session: PhoneSession? = nil, route: PhoneSheet.Route? = nil, on window: NSWindow, alerts: (() -> Void)? = nil
  ) {
    var routes = routes
    let paired = routes.paired
    routes.isPhone = { [weak self] in self?.isPhone($0) ?? ($0.kind != .other) }
    routes.paired = { [weak self] device in
      if session == nil { self?.rememberPhone(device) }
      paired?(device)
    }
    let sheet = PhoneSheet(s, language: p.language, host: host, routes: routes, permissions: permissions,
      session: session, route: route, alerts: alerts, devices: { [weak self] in self?.owner?.root.openSettings(.computers) })
    phoneSheet = sheet
    sheet.present(on: window) { [weak self] in
      let shown = self?.phoneSheet?.shownDevice
      self?.phoneSheet = nil
      self?.owner?.root.connections.sheetClosed(showed: shown)
    }
  }

  /// A phone whose browser asks for the desktop page says that it is a computer. It used the code of a phone, so it is one.
  func isPhone(_ device: PhoneDevices.Device) -> Bool {
    device.kind != .other || phoneMemory.stringArray(forKey: "pairedPhones")?.contains(device.id) == true
  }

  func rememberPhone(_ device: PhoneDevices.Device) {
    let known = phoneMemory.stringArray(forKey: "pairedPhones") ?? []
    phoneMemory.set(Array((known.filter { $0 != device.id } + [device.id]).suffix(50)), forKey: "pairedPhones")
  }

  private var phoneMemory: UserDefaults { owner?.root.workspaceDefaults ?? .standard }

  /// `peer` is another computer of this window; nil is the one it opened with.
  func phoneRoutes(_ peer: Computer?) -> PhoneRoutes {
    let app = owner?.root
    let outside = { [weak app, weak peer] in
      (peer?.facts.destination ?? app?.homeDestination).flatMap {
        ["127.0.0.1", "localhost", "::1", "[::1]"].contains($0.base.host ?? "") ? nil : $0.base
      }
    }
    guard peer == nil else { return PhoneRoutes(local: outside) }
    #if FOX_STORE
      return PhoneRoutes(local: outside)
    #else
      let here = app?.allowPhoneNetwork != nil
      return PhoneRoutes(local: { [weak app] in app?.phoneNetworkURL?() ?? outside() }, network: { here ? PhoneNetwork(Engine.networkAddresses()) : .open },
        openLocal: app?.allowPhoneNetwork, openTailscale: app?.allowPhoneTailscale, paired: { [weak app] _ in app?.phonePaired?() })
    #endif
  }
}
