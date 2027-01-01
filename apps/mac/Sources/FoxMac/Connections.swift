import AppKit
import FoxKit

extension ConnectedDevice {
  @MainActor var name: String {
    if let label, !label.isEmpty { return label }
    if let browser, let system { return NativeStrings.format("%1$@ on %2$@", browser, system) }
    switch kind {
    case .phone: return NativeStrings.text("Phone")
    case .tablet: return NativeStrings.text("Tablet")
    case .desktop: return system.map { NativeStrings.format("%1$@ on %2$@", NativeStrings.text("Fox app"), $0) } ?? NativeStrings.text("Fox app")
    default: return system ?? browser ?? NativeStrings.text("Unknown device")
    }
  }

  @MainActor var routeName: String? {
    switch route {
    case .computer: NativeStrings.text("This computer")
    case .network: NativeStrings.text("Private network")
    case .tailscale: "Tailscale"
    case .relay: NativeStrings.text("Relay")
    case nil: nil
    }
  }

  @MainActor var access: String {
    let words = scopes.contains("access:write") ? "Can use Fox here and manage devices"
      : scopes.contains("orchestration:operate") ? "Can use Fox here"
      : scopes.contains("terminal:operate") ? "Custom access" : "Can watch"
    return NativeStrings.text(words)
  }

  var computerKind: ComputerKind {
    switch kind {
    case .phone: .phone
    case .tablet: .tablet
    case .browser: .browser
    case .desktop: label == nil ? .app : .init(system: system, name: label ?? "")
    case .app: .app
    }
  }

  /// What tells this device from others with the same name. Empty when its name is enough.
  @MainActor func marks(among devices: [ConnectedDevice]) -> [String] {
    guard devices.contains(where: { $0.id != id && $0.name == name }) else { return [] }
    return [system, browser, address, paired.map { NativeStrings.format("Paired %@", settingsMoment($0)) }].compactMap { $0 }
  }

  @MainActor func state(online: Bool) -> String {
    if trusted, !wasConnected { return NativeStrings.text("Can connect") }
    guard online, connected else { return Connections.away(lastConnected) }
    return [NativeStrings.text("Connected"), routeName].compactMap { $0 }.joined(separator: " · ")
  }
}

/// Everything that is connected to the computer of this app. One subscription serves every window and page.
@MainActor final class Connections {
  struct Entry: Equatable {
    let id, name, state: String
    let connected: Bool
    let kind: ComputerKind
  }

  private(set) var access = AccessList()
  private(set) var devices = [ConnectedDevice]()
  private(set) var paired: JSONValue?
  private(set) var online = false
  private weak var app: Application?
  private var tasks = [String: Task<Void, Never>]()
  private var memory = DeviceMemory()
  private var waiting = Set<String>()
  private struct Note { let device, session, text: String }
  private var held = [Note]()
  /// The lines of the note that is on screen.
  private var shown = [Note]()
  var patience = Duration.seconds(5)
  var isInFront: () -> Bool = { NSApp?.isActive == true }

  static func away(_ date: Date?) -> String {
    guard let date else { return NativeStrings.text("Never connected") }
    return NativeStrings.format("Last seen %@", settingsRelativeDate(date.ISO8601Format()) ?? "")
  }

  isolated deinit { tasks.values.forEach { $0.cancel() } }

  init(_ app: Application) {
    self.app = app
    memory = key.flatMap { app.workspaceDefaults.data(forKey: $0) }
      .flatMap { try? JSONDecoder().decode(DeviceMemory.self, from: $0) } ?? DeviceMemory()
    NotificationCenter.default.addObserver(self, selector: #selector(cameToFront),
      name: NSApplication.didBecomeActiveNotification, object: nil)
  }

  private var key: String? { app?.destination.map { "connectedDevices." + $0.environmentID } }

  /// Called for each new connection. A list that runs already renews itself.
  func follow(_ server: RemoteServer) {
    follow("access") { [weak self] in for try await event in server.accessEvents() { self?.accept(event) } }
    follow("pairing") { [weak self] in
      for try await snapshot in server.pairingSnapshots() {
        self?.paired = snapshot
        self?.changed()
      }
    }
  }

  private func follow(_ name: String, _ run: @escaping @MainActor () async throws -> Void) {
    guard tasks[name] == nil else { return }
    tasks[name] = Task { [weak self] in
      try? await run()
      if !Task.isCancelled { self?.tasks[name] = nil }
    }
  }

  func lost() {
    guard online else { return }
    online = false
    changed()
  }

  func accept(_ event: JSONValue) {
    access.apply(event)
    guard access.received else { return }
    online = true
    devices = access.devices
    let before = memory
    let arrivals = memory.arrivals(devices)
    if memory != before, let key { app?.workspaceDefaults.set(try? JSONEncoder().encode(memory), forKey: key) }
    for device in arrivals { tell(device, device.label == nil && device.kind == .phone ? "Your phone is connected" : "%@ is connected") }
    let silent = devices.filter { !$0.current && $0.kind != .app && !$0.wasConnected }.map(\.id)
    if event["type"]?.string == "clientUpserted" {
      for id in silent where !waiting.contains(id) { expect(id) }
    }
    waiting = Set(silent)
    changed()
  }

  /// An app connects right after it pairs, so only one that stays away needs this hint.
  private func expect(_ id: String) {
    Task { [weak self, patience] in
      try? await Task.sleep(for: patience)
      guard let self, let device = devices.first(where: { $0.id == id }), !device.wasConnected else { return }
      tell(device, "%@ is paired. Open Fox on it to connect.")
    }
  }

  private func changed() {
    guard let app else { return }
    for window in [app] + app.children { window.workspace.needsLayout = true }
    if let settings = (app.preferences as? SettingsWindow)?.settings, [.computers, .access].contains(settings.page) {
      settings.redrawHostPage()
    }
    app.attention.connectionsChanged()
  }

  // MARK: The note

  private func tell(_ device: ConnectedDevice, _ words: String) {
    let text = NativeStrings.format(words, device.name)
    let note = Note(device: device.id, session: device.session, text: text)
    guard let app, !([app] + app.children).contains(where: { $0.workspace.phoneSheet != nil }) else {
      held = Self.joined(held, [note])
      return
    }
    show([note])
  }

  /// The newest words about a device replace the older ones.
  private static func joined(_ old: [Note], _ new: [Note]) -> [Note] {
    old.filter { note in !new.contains { $0.device == note.device } } + new
  }

  private func show(_ notes: [Note]) {
    guard isInFront() else {
      Task { [weak self] in
        guard let self else { return }
        if await app?.attention.postConnection(notes.map(\.text).joined(separator: "\n")) == true { return }
        if isInFront() { show(notes) } else { held = Self.joined(held, notes) }
      }
      return
    }
    let windows = app.map { [$0] + $0.children } ?? []
    guard let workspace = (windows.first { $0.main.isKeyWindow } ?? windows.first)?.workspace else { return }
    shown = Self.joined(workspace.deviceNote.isEmpty ? [] : shown, notes)
    workspace.showDeviceNote(shown.map(\.text).joined(separator: "\n"))
  }

  /// `shown` is the device that the sheet has named itself.
  func sheetClosed(showed session: String?) {
    held.removeAll { $0.session == session }
    release()
  }

  @objc private func cameToFront() {
    guard let app, !([app] + app.children).contains(where: { $0.workspace.phoneSheet != nil }) else { return }
    release()
  }

  private func release() {
    let notes = held.filter { note in devices.contains { $0.id == note.device } }
    held = []
    if !notes.isEmpty { show(notes) }
  }

  // MARK: The short list

  /// Without the Fox app of a computer that the list names anyway.
  var others: [ConnectedDevice] {
    let names = Set(((app?.computers.map(\.name) ?? []) + pairs.compactMap { $0["label"]?.string }).map { "Fox on " + $0 })
    let hosts = Set(app?.computers.compactMap(\.destination.base.host) ?? [])
    return devices.filter { device in
      !device.current && device.kind != .app
        && !(device.kind == .desktop && (names.contains(device.label ?? "") || hosts.contains(device.address ?? "")))
    }
  }

  var entries: [Entry] {
    guard let app else { return [] }
    var computers = app.computers.map { computer in
      Entry(id: computer.id, name: computer.name, state: computer.facts.connected ? NativeStrings.text("Connected")
        : computer.state == .needsPairing || computer.paused || computer.lastSeen == nil ? NativeStrings.text(computer.label)
        : Self.away(computer.lastSeen), connected: computer.facts.connected, kind: .init(system: nil, name: computer.name))
    }
    for pair in pairs {
      let id = pair["environmentId"]?.string ?? "", on = online && pair["status"]?.string == "on"
      let name = pair["label"]?.string ?? NativeStrings.text("Computer")
      computers.append(Entry(id: id, name: name, state: on ? NativeStrings.text("Connected")
        : settingsDate(pair["lastSeenAt"]?.string).map { Self.away($0) } ?? NativeStrings.text("Offline"),
        connected: on, kind: .init(system: pair["os"]?.string, name: name)))
    }
    let others = others
    return others.map {
      Entry(id: $0.id, name: $0.name, state: ([$0.state(online: online)] + $0.marks(among: others)).joined(separator: " · "), connected: online && $0.connected, kind: $0.computerKind)
    } + computers.sorted { $0.connected && !$1.connected }
  }

  private var pairs: [JSONValue] {
    (paired?["computers"]?.elements ?? []).filter { pair in app?.computers.contains { $0.id == pair["environmentId"]?.string } != true }
  }

  var isEmpty: Bool { others.isEmpty && app?.computers.isEmpty != false && pairs.isEmpty }

  /// How many devices and computers are connected now.
  var count: Int {
    (app?.computers.count(where: \.facts.connected) ?? 0)
      + (online ? others.count(where: \.connected) + pairs.count { $0["status"]?.string == "on" } : 0)
  }

  static func words(_ count: Int) -> String {
    count == 1 ? NativeStrings.text("1 device connected") : NativeStrings.format("%d devices connected", count)
  }
}

extension Workspace {
  func offerNoticeActions() {
    updateAlertTimer()
    notice.offer(!connectionNotice.isEmpty ? connectionActions : showsAlert ? alertActions : deviceNote.isEmpty ? [] : [
      (NativeStrings.text("Connections"), { [weak self] in
        self?.showDeviceNote("")
        self?.owner?.root.openSettings(.computers)
      }),
    ])
  }

  func showDeviceNote(_ text: String) {
    deviceNote = text
    deviceNoteTimer?.cancel()
    offerNoticeActions()
    needsLayout = true
    guard !text.isEmpty else { return }
    if let window {
      NSAccessibility.post(element: window, notification: .announcementRequested, userInfo: [
        .announcement: text, .priority: NSAccessibilityPriorityLevel.high.rawValue,
      ])
    }
    deviceNoteTimer = Task { [weak self] in
      do { try await Task.sleep(for: .seconds(6)) } catch { return }
      self?.showDeviceNote("")
    }
  }

  func placeConnections(_ connections: Connections?) {
    connectionsButton.isHidden = connections?.isEmpty != false || page != nil
    guard let connections, !connectionsButton.isHidden else { return }
    let count = connections.count
    let words = count == 0 ? NativeStrings.text("Nothing else connected") : Connections.words(count)
    connectionsButton.toolTip = words
    connectionsButton.setAccessibilityLabel(NativeStrings.text("Connections") + ", " + words)
    connectionsDot.isHidden = count == 0
    connectionsDot.paint(s.green, 3.5, s.sidebar)
    connectionsButton.put(connectionsDot, Measures.sidebarFooterButton - 11, 4, 7, 7)
  }

  func connectionsMenu() -> NSMenu {
    let menu = NSMenu()
    menu.appearance = appearance
    guard let root = owner?.root else { return menu }
    for entry in root.connections.entries {
      menu.chatAction(entry.name) { [weak root] in root?.openConnection(entry.id) }
      (menu.items.last as? ChatMenuItem)?.detail = entry.state
    }
    menu.addItem(.separator())
    menu.chatAction("Connect a phone") { [weak self] in self?.openOnDevice() }
    menu.chatAction("Open Connections") { [weak root] in root?.openSettings(.computers) }
    return menu
  }

  func showConnections() {
    showSidebarPopup(connectionsMenu(), anchor: connectionsButton, width: 280)
  }
}

extension Application {
  func openConnection(_ id: String) {
    openSettings(.computers)
    (preferences as? SettingsWindow)?.settings.showConnection(id)
  }
}

extension Settings {
  /// Opens one entry of the page, closes the others and scrolls to it.
  func showConnection(_ id: String) {
    let fold = Self.connectionFold(id)
    hostState.open = hostState.open.filter { !$0.hasPrefix(Self.connectionFold("")) }.union([fold])
    targetRow = fold
    redrawHostPage()
  }
}
