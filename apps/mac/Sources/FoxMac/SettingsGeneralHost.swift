import AppKit
import FoxKit

@MainActor
struct GeneralHostState {
  var server: ObjectIdentifier?
  var config: GeneralHostConfiguration?
  var phones: GeneralPhoneStatus?
  var missingComputerPermissions = false
  var loaded = false
  var writing = false
  var message: String?
  var phoneTests: [String: String] = [:]
}

extension Settings {
  func loadGeneralHost() {
    guard workspace.live, workspace.connected, let server = workspace.server as? RemoteServer else { return }
    let id = ObjectIdentifier(server)
    if generalHost.server != id { generalHost = GeneralHostState(server: id) }
    guard !generalHost.loaded, !generalHost.writing else { return }
    hostTask = Task { [weak self] in
      async let config = try? server.generalHostConfiguration()
      async let phones = try? server.generalPhoneStatus()
      let (configuration, phoneStatus) = await (config, phones)
      let missing = if configuration?.superAgent?.on == true {
        (try? await server.generalComputerPermissionsMissing()) == true
      } else { false }
      guard let self, !Task.isCancelled, page == .general, workspace.connected else { return }
      if let phoneStatus {
        for phone in phoneStatus.phones where phone.confirmedAt != generalHost.phones?.phones
          .first(where: { $0.id == phone.id })?.confirmedAt
        {
          generalHost.phoneTests[phone.id] = nil
        }
      }
      generalHost.config = configuration
      generalHost.phones = phoneStatus
      generalHost.missingComputerPermissions = missing
      generalHost.loaded = true
      refreshGeneralHost()
    }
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

  func generalWrite(_ operation: @escaping (RemoteServer) async throws -> Void) {
    guard workspace.live, workspace.connected, !generalHost.writing,
      let server = workspace.server as? RemoteServer else { return }
    generalHost.writing = true
    generalHost.message = nil
    refreshGeneralHost()
    Task { [weak self] in
      do { try await operation(server) }
      catch { self?.generalHost.message = error.localizedDescription }
      guard let self, (workspace.server as? RemoteServer) === server else { return }
      generalHost.writing = false
      generalHost.loaded = false
      refreshGeneralHost()
    }
  }

  func generalPrivacyRows(_ rows: SettingsRows) {
    rows.section("Privacy & telemetry")
    let telemetry = workspace.connected ? generalHost.config?.telemetry : nil
    let lock = telemetry?.lockedBy != nil
    let pending = workspace.live && workspace.connected && !generalHost.loaded
    let local = workspace.p.telemetryTierUpdatedAt == nil ? .off : workspace.p.telemetryTier ?? .off
    let tier = lock ? telemetry?.effectiveTier ?? local : local
    let choose = Choice("Telemetry level", GeneralTelemetryTier.allCases.map(\.title), tier.title) {
      [weak self] title in
      guard let next = GeneralTelemetryTier.allCases.first(where: { $0.title == title }) else { return }
      self?.chooseTelemetry(next)
    }
    choose.isEnabled = workspace.connected && !pending && !lock && !generalHost.writing
      && workspace.permissions.contains("settings:write") && telemetry != nil
    let guide = "Usage data guide"
    let policy = URL(string: "https://github.com/ManavA/fox-app/blob/main/docs/user/telemetry.md")!
    var description = lock ? telemetry?.note ?? "" : pending ? "Loading…" : tier.description
    if workspace.live && workspace.connected && generalHost.loaded && generalHost.config == nil {
      description = "Could not load telemetry settings."
    }
    let applyAgain = choose.isEnabled && telemetry?.configuredTier != tier
    rows.item("Telemetry", description + " " + guide, controls: [choose],
      link: (guide, policy))
    if applyAgain, let telemetry {
      let note = telemetry.note ?? telemetry.effectiveTier.title
      rows.item(workspace.owner?.destination?.base.host ?? "Connected environment", note,
        controls: [rows.action("Apply everywhere", for: "Telemetry") { [weak self] in
          self?.chooseTelemetry(tier)
        }])
    }
    if let message = generalHost.message { rows.item(message, multilineTitle: true) }

    guard workspace.connected, let mode = generalHost.config?.superAgent else { return }
    rows.section("")
    let localHost: Bool
    #if FOX_STORE
      localHost = false
    #else
      localHost = workspace.owner?.root.localSetup != nil
    #endif
    let available = mode.canChange(local: localHost, settings: workspace.permissions.contains("settings:write"),
      operate: workspace.permissions.contains("orchestration:operate"))
    let hint: String?
    if generalHost.writing { hint = "Answer the question that Fox shows on this computer." }
    else if mode.on && mode.untilQuit == true {
      hint = "It turns off when Fox closes. This computer cannot keep it on safely."
    } else if mode.availability == "managed" {
      hint = "Your organization does not allow Full access."
    } else if !mode.on && !available {
      hint = "You can turn it on only in the Fox desktop app, on the computer it is for."
    } else { hint = nil }
    rows.item("Super agent mode", "Gives every agent all permissions without asking.",
      controls: [SettingsSwitch("Super agent mode", on: mode.on, enabled: available && !generalHost.writing) {
        [weak self] value in
        self?.generalWrite { try await $0.setMacSuperAgent(value) }
      }], status: hint)
    if mode.on && generalHost.missingComputerPermissions {
      rows.item("One step is left: this computer has to allow Fox to use its apps.", controls: [
        rows.action("Set up", for: "computer permissions") { [weak self] in self?.select(.permissions) }
      ], multilineTitle: true)
    }
  }

  private func chooseTelemetry(_ tier: GeneralTelemetryTier) {
    guard let status = generalHost.config?.telemetry, status.lockedBy == nil,
      workspace.permissions.contains("settings:write") else { return }
    let current = workspace.p.telemetryTier ?? .off
    let raise = tier.raises(status.configuredTier)
    guard tier != current || tier != status.configuredTier else { return }
    let apply = { [weak self] in
      self?.generalWrite { [weak self] server in
        let updatedAt = ISO8601DateFormatter().string(from: Date())
        if tier != status.configuredTier {
          _ = try await server.setGeneralTelemetry(tier, updatedAt: updatedAt, raise: raise)
        }
        self?.change {
          $0.telemetryTier = tier
          $0.telemetryTierUpdatedAt = updatedAt
        }
      }
    }
    if tier == .off || tier.raises(current) || raise {
      confirm(tier == .off ? "Turn telemetry off?" : "Use " + tier.title + " telemetry?",
        message: tier == .off ? "Fox will stop sending usage data from this device." : tier.description,
        action: tier == .off ? "Turn off" : "Use " + tier.title) { apply() }
    } else { apply() }
  }
}

extension Settings {
  func generalPhoneRow(_ rows: SettingsRows, _ phone: GeneralPhoneStatus.Phone) {
    let label = phone.label ?? "Phone"
    let status = generalHost.phoneTests[phone.id] ?? (phone.confirmedAt == nil
      ? "Not tested yet" : "Works. The test message arrived.")
    let test = rows.action("Send a test", for: label) { [weak self] in
      self?.generalWrite { [weak self] server in
        let result = try await server.testGeneralPhone(phone.id)
        self?.generalHost.phoneTests[phone.id] = switch result {
        case "sent": "Sent. Look at the phone."
        case "gone": "This phone no longer accepts alerts. Turn them on again on the phone."
        default: "The phone's push service did not take the message. Check that this computer is online and try again."
        }
      }
    }
    let remove = rows.action("Remove", for: label) { [weak self] in
      self?.generalWrite { try await $0.removeGeneralPhone(phone.id) }
    }
    test.isEnabled = !generalHost.writing
    remove.isEnabled = !generalHost.writing && workspace.permissions.contains("orchestration:operate")
    rows.item(label, status, controls: [test, remove])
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
        let picker = GeneralClock(label, clock) { value in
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

private final class GeneralClock: NSDatePicker {
  private let format = DateFormatter()
  private let change: (String) -> Void

  init(_ label: String, _ value: String, _ change: @escaping (String) -> Void) {
    self.change = change
    super.init(frame: .zero)
    format.locale = Locale(identifier: "en_US_POSIX")
    format.dateFormat = "HH:mm"
    datePickerElements = .hourMinute
    dateValue = format.date(from: value) ?? .now
    setAccessibilityLabel(label)
    toolTip = label
    target = self
    action = #selector(save)
  }

  @objc private func save() { change(format.string(from: dateValue)) }
  required init?(coder: NSCoder) { fatalError() }
}
