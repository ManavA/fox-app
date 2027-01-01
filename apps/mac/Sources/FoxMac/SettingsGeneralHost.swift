import AppKit
import FoxKit

protocol GeneralHostAPI: AnyObject, Sendable {
  func generalHostConfiguration() async throws -> GeneralHostConfiguration
  func observeGeneralHostConfiguration() -> AsyncThrowingStream<GeneralHostConfiguration, Error>
  func generalComputerPermissionsMissing() async throws -> Bool
  func setMacSuperAgent(_ enabled: Bool) async throws
  func generalPhoneStatus() async throws -> GeneralPhoneStatus
  func testGeneralPhone(_ id: String) async throws -> String
  func removeGeneralPhone(_ id: String) async throws
  func setGeneralPhoneOptions(_ options: GeneralPhoneStatus.Options) async throws
  func phoneAlertsSetup() async throws -> PhoneAlertsSetup
  func phonePairingLink(at base: URL) async throws -> (id: String, url: URL)
  func closePhonePairingLink(_ id: String) async throws
}

extension RemoteServer: GeneralHostAPI {}

@MainActor
struct GeneralHostState {
  var server: ObjectIdentifier?
  var config: GeneralHostConfiguration?
  var phones: GeneralPhoneStatus?
  var devices = PhoneDevices([])
  var missingComputerPermissions = false
  var loaded = false
  var writing = false
  var phoneMessage: String?
  var phoneTests: [String: String] = [:]
  var superAgentWriting = false
  var superAgentAsking = false
  var superAgentMessage: String?
  var telemetryWriting = false
  var telemetryMessage: String?

  mutating func acceptPhones(_ status: GeneralPhoneStatus) {
    let previous = Dictionary(uniqueKeysWithValues: (phones?.phones ?? []).map { ($0.id, $0) })
    phoneTests = phoneTests.filter { id, _ in
      status.phones.contains { $0.id == id && $0.confirmedAt == previous[id]?.confirmedAt }
    }
    phones = status
  }
}

extension Settings {
  var generalAPI: (any GeneralHostAPI)? { generalHostAPI ?? workspace.server as? RemoteServer }

  func loadGeneralHost() {
    guard workspace.connected, let server = generalAPI, window?.isVisible != false else { return }
    let id = ObjectIdentifier(server)
    if generalHost.server != id { generalHost = GeneralHostState(server: id) }
    if generalConfigTask == nil {
      generalConfigTask = Task { [weak self] in
        if let config = try? await server.generalHostConfiguration() {
          await self?.acceptGeneralConfiguration(config, from: server)
        }
        do {
          for try await config in server.observeGeneralHostConfiguration() {
            guard !Task.isCancelled else { return }
            await self?.acceptGeneralConfiguration(config, from: server)
          }
        } catch {}
      }
    }
    if generalPhoneRefresh == nil {
      generalPhoneRefresh = Task { [weak self] in
        while !Task.isCancelled {
          let status = try? await server.generalPhoneStatus()
          let devices = try? await (server as? any PhonePairingHost)?.phoneDevices()
          if !Task.isCancelled, let devices { self?.acceptGeneralDevices(devices, from: server) }
          guard !Task.isCancelled, self?.acceptGeneralPhoneStatus(status, from: server) == true else { return }
          do { try await Task.sleep(for: .seconds(4)) } catch { return }
        }
      }
    }
  }

  private func acceptGeneralConfiguration(_ value: GeneralHostConfiguration, from server: any GeneralHostAPI) async {
    let mode = value.superAgent ?? generalHost.config?.superAgent
    let missing = if mode?.on == true {
      (try? await server.generalComputerPermissionsMissing()) == true
    } else { false }
    guard !Task.isCancelled, isGeneralServer(server) else { return }
    let merged = GeneralHostConfiguration(telemetry: value.telemetry ?? generalHost.config?.telemetry, superAgent: mode)
    guard generalHost.config != merged || generalHost.missingComputerPermissions != missing else { return }
    generalHost.config = merged
    generalHost.missingComputerPermissions = missing
    refreshGeneralHost()
  }

  private func acceptGeneralDevices(_ list: PhoneDevices, from server: any GeneralHostAPI) {
    guard isGeneralServer(server), generalHost.devices.devices != list.devices else { return }
    generalHost.devices = list
    if generalHost.loaded { refreshGeneralHost() }
  }

  func acceptGeneralPhoneStatus(_ status: GeneralPhoneStatus?, from server: any GeneralHostAPI) -> Bool {
    guard isGeneralServer(server) else { return false }
    if !generalHost.writing && (!generalHost.loaded || status != generalHost.phones) {
      if let status { generalHost.acceptPhones(status) }
      else { generalHost.phones = nil; generalHost.phoneTests.removeAll() }
      generalHost.loaded = true
      refreshGeneralHost()
      generalPhoneDialog?.render()
    }
    return true
  }

  private func isGeneralServer(_ server: any GeneralHostAPI) -> Bool {
    workspace.connected && generalAPI === server
      && generalHost.server == ObjectIdentifier(server)
  }

  func refreshGeneralHost() {
    guard page == .general else { return }
    let position = subviews.compactMap { $0 as? SettingsRows }.first?.contentView.bounds.origin
    render()
    if let position, let rows = subviews.compactMap({ $0 as? SettingsRows }).first {
      layoutSubtreeIfNeeded()
      rows.layoutSubtreeIfNeeded()
      rows.contentView.scroll(to: position)
      rows.reflectScrolledClipView(rows.contentView)
    }
  }

  func generalWrite(_ operation: @escaping (any GeneralHostAPI) async throws -> Void) {
    guard workspace.connected, !generalHost.writing, let server = generalAPI else { return }
    generalHost.writing = true
    generalHost.phoneMessage = nil
    refreshGeneralHost()
    generalPhoneDialog?.render()
    generalPhoneWrite = Task { [weak self] in
      var message: String?
      do { try await operation(server) }
      catch { message = NativeStrings.text(error.localizedDescription) }
      let status = try? await server.generalPhoneStatus()
      guard let self, isGeneralServer(server) else { return }
      generalHost.writing = false
      generalHost.phoneMessage = message
      _ = acceptGeneralPhoneStatus(status, from: server)
      refreshGeneralHost()
      generalPhoneDialog?.render()
    }
  }

  private func setGeneralSuperAgent(_ on: Bool) {
    guard let server = generalAPI, isGeneralServer(server),
      !generalHost.superAgentWriting else { return }
    generalHost.superAgentWriting = true
    generalHost.superAgentAsking = on
    generalHost.superAgentMessage = nil
    refreshGeneralHost()
    generalSuperAgentWrite = Task { [weak self] in
      var message: String?
      do {
        try await server.setMacSuperAgent(on)
        if let status = try? await server.generalHostConfiguration() {
          await self?.acceptGeneralConfiguration(status, from: server)
        }
      } catch { message = NativeStrings.text(error.localizedDescription) }
      guard let self, isGeneralServer(server) else { return }
      generalHost.superAgentWriting = false
      generalHost.superAgentAsking = false
      generalHost.superAgentMessage = message
      refreshGeneralHost()
    }
  }

  func generalPrivacyRows(_ rows: SettingsRows) {
    rows.section("Privacy & telemetry")
    generalTelemetryRows(rows)
    generalToggle(rows, "Hide private details",
      "Hides emails, IP addresses, amounts, keys and passwords that Fox recognizes, also in notifications and window titles. Fox can miss some. Terminals, web pages, buttons, menus with their tooltips, single-line fields and earlier notifications still show everything. Sent and copied text stays unchanged.",
      value: workspace.p.broadcastMode == true, key: \.broadcastMode, defaultValue: false)

    superAgentRow(rows)
  }

  func superAgentRow(_ rows: SettingsRows) {
    #if !FOX_STORE
      if workspace.owner?.destination?.local == true, let flow = workspace.owner?.root.localSetup?.superAgent {
        superAgentRow(rows, flow)
        return
      }
    #endif
    guard workspace.connected, workspace.owner?.runsInTheAppSandbox != true,
      let mode = generalHost.config?.superAgent else { return }
    rows.section("")
    let localHost: Bool
    #if FOX_STORE
      localHost = false
    #else
      localHost = workspace.owner?.destination?.local == true && workspace.owner?.root.localSetup != nil
    #endif
    let available = mode.canChange(local: localHost, settings: workspace.permissions.contains("settings:write"),
      operate: workspace.permissions.contains("orchestration:operate"))
    let state = SuperAgentState(on: mode.on, available: available, managed: mode.availability == "managed",
      asking: generalHost.superAgentAsking, untilQuit: mode.untilQuit == true,
      here: localHost)
    rows.item("Super agent mode", SuperAgentState.summary,
      controls: [SettingsSwitch("Super agent mode", on: mode.on, enabled: available && !generalHost.superAgentWriting) {
        [weak self] value in
        self?.setGeneralSuperAgent(value)
      }], status: generalHost.superAgentMessage ?? state.hint)
    if mode.on && generalHost.missingComputerPermissions {
      rows.item("One step is left: this computer has to allow Fox to use its apps.", controls: [
        rows.action("Set up", for: "computer permissions") { [weak self] in self?.select(.permissions) }
      ], multilineTitle: true)
    }
  }

  #if !FOX_STORE
    func superAgentRow(_ rows: SettingsRows, _ flow: SuperAgentFlow) {
      superAgentRow(rows, flow.state) { flow.set($0) }
    }

    func superAgentRow(_ rows: SettingsRows, _ state: SuperAgentState, set: @escaping (Bool) -> Void) {
      rows.section("")
      rows.item("Super agent mode", SuperAgentState.summary,
        controls: [SettingsSwitch("Super agent mode", on: state.switched, enabled: state.usable && !state.asking, change: set)], status: state.hint)
    }

    func superAgentChanged() {
      if page == .general { refreshGeneralHost() }
      if page == .permissions { redrawHostPage() }
    }
  #endif


}

extension Settings {
  func generalPhoneTestStatus(_ phone: GeneralPhoneStatus.Phone) -> String {
    generalHost.phoneTests[phone.id] ?? (phone.confirmedAt == nil
      ? "Not tested yet" : "Works. The test message arrived.")
  }

  func sendGeneralPhoneTest(_ phone: GeneralPhoneStatus.Phone) {
    guard !generalHost.writing, workspace.connected, generalAPI != nil else { return }
    generalHost.phoneTests[phone.id] = "Sent. Look at the phone."
    generalWrite { [weak self] server in
      let result = (try? await server.testGeneralPhone(phone.id)) ?? "failed"
      guard let self, isGeneralServer(server) else { return }
      generalHost.phoneTests[phone.id] = switch result {
      case "sent": "Sent. Look at the phone."
      case "gone": "This phone no longer accepts alerts. Turn them on again on the phone."
      default: "The phone’s push service did not take the message. Check that this computer is online and try again."
      }
    }
  }

  func generalPhoneTestColor(_ phone: GeneralPhoneStatus.Phone) -> NSColor {
    if let test = generalHost.phoneTests[phone.id] {
      return test == "Sent. Look at the phone." ? workspace.s.muted : workspace.s.red
    }
    return phone.confirmedAt == nil ? workspace.s.muted : workspace.s.green
  }

  func generalPhoneRow(_ rows: SettingsRows, _ phone: GeneralPhoneStatus.Phone) {
    let label = phone.label ?? "Phone"
    let test = rows.action("Send a test", for: label) { [weak self] in
      self?.sendGeneralPhoneTest(phone)
    }
    let remove = rows.action("Remove", for: label) { [weak self] in
      self?.generalWrite { try await $0.removeGeneralPhone(phone.id) }
    }
    test.isEnabled = !generalHost.writing
    remove.isEnabled = !generalHost.writing && workspace.permissions.contains("orchestration:operate")
    let color = generalPhoneTestColor(phone)
    let image = NSImage(systemSymbolName: "circle.fill", accessibilityDescription: nil)?
      .withSymbolConfiguration(.init(pointSize: 7, weight: .regular).applying(.init(paletteColors: [color])))
    rows.item(phone.current ? NativeStrings.format("%@ (this phone)", label) : label, generalPhoneTestStatus(phone),
      image: image, controls: [test, remove], stateColor: color == workspace.s.green ? color : workspace.s.muted)
  }

  func generalPhoneOptions(_ rows: SettingsRows, _ saved: GeneralPhoneStatus.Options) {
    let enabled = workspace.permissions.contains("settings:write") && !generalHost.writing
    let save: (@escaping (inout GeneralPhoneStatus.Options) -> Void) -> Void = { [weak self] edit in
      self?.generalWrite { server in
        var next = saved
        edit(&next)
        try await server.setGeneralPhoneOptions(next)
      }
    }
    let title = "Chats that alert the phone"
    let chat = Choice(title, ["All chats", "Pinned chats"], saved.chats == "pinned" ? "Pinned chats" : "All chats") {
      value in save { $0.chats = value == "Pinned chats" ? "pinned" : "all" }
    }
    chat.isEnabled = enabled
    rows.item(title, "One message for each event. The chat you have open and use stays quiet.", controls: [chat])
    let needed = "Phone: only when a chat needs you"
    rows.item(needed, "Approvals, questions and failures. Finished turns stay quiet.",
      controls: [SettingsSwitch(needed, on: saved.onlyWhenNeeded, enabled: enabled) { on in
        save { $0.onlyWhenNeeded = on }
      }])
    let contents = "Phone: show what the agent wrote"
    rows.item(contents,
      "Puts the start of the answer or question on the lock screen, where others can read it. Off, the message has only the chat's title and state.",
      controls: [SettingsSwitch(contents, on: saved.showContents, enabled: enabled) { on in
        save { $0.showContents = on }
      }])
    let quiet = "Phone: quiet hours"
    let quietToggle = SettingsSwitch(quiet, on: saved.quietHours != nil, enabled: enabled) { on in
      save { $0.quietHours = on ? .init(start: "22:00", end: "07:00", timeZone: TimeZone.current.identifier) : nil }
    }
    var quietControls: [NSView] = []
    if let hours = saved.quietHours {
      for (label, clock, key) in [
        ("Quiet from", hours.start, \GeneralPhoneStatus.Options.QuietHours.start),
        ("Quiet until", hours.end, \GeneralPhoneStatus.Options.QuietHours.end),
      ] {
        let picker = GeneralClock(label, clock, workspace.s) { value in
          save {
            $0.quietHours?[keyPath: key] = value
            $0.quietHours?.timeZone = TimeZone.current.identifier
          }
        }
        picker.isEnabled = enabled
        quietControls.append(picker)
      }
    }
    quietControls.append(quietToggle)
    rows.item(quiet, "Nothing is sent in these hours, and it does not follow later.", controls: quietControls)
  }
}

typealias GeneralClockTheme = Style

final class GeneralClock: NSDatePicker {
  private let save: (String) -> Void
  private static let zone = TimeZone(secondsFromGMT: 0)!
  private static var clockCalendar: Calendar {
    var value = Calendar(identifier: .gregorian)
    value.timeZone = zone
    return value
  }

  init(_ label: String, _ value: String, _ style: GeneralClockTheme, _ save: @escaping (String) -> Void) {
    self.save = save
    super.init(frame: .zero)
    let parts = value.split(separator: ":").compactMap { Int($0) }
    let hour = parts.first ?? 0
    let minute = parts.dropFirst().first ?? 0
    timeZone = Self.zone
    calendar = Self.clockCalendar
    locale = Locale(identifier: "en_GB")
    datePickerStyle = .textFieldAndStepper
    datePickerElements = .hourMinute
    dateValue = Date(timeIntervalSince1970: TimeInterval(hour * 3600 + minute * 60))
    setAccessibilityLabel(NativeStrings.text(label))
    toolTip = NativeStrings.text(label)
    font = style.font(-1)
    textColor = style.text
    backgroundColor = style.panel
    drawsBackground = true
    isBezeled = false
    isBordered = false
    paint(style.panel, style.corner(8), style.line)
    target = self
    action = #selector(commit)
  }

  @objc private func commit() {
    let parts = Self.clockCalendar.dateComponents([.hour, .minute], from: dateValue)
    save(String(format: "%02d:%02d", parts.hour ?? 0, parts.minute ?? 0))
  }

  required init?(coder: NSCoder) { fatalError() }
}
