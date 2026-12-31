import AppKit
import FoxKit

struct GeneralTelemetryHost: Sendable {
  let id: String
  var name: String
  var status: GeneralHostConfiguration.Telemetry?
  var writable: Bool
  var server: RemoteServer?
  var connected = true
  var choice: GeneralTelemetryFleet.Choice?
  var syncWrite: (@Sendable (GeneralTelemetryTier, String) async throws -> GeneralHostConfiguration.Telemetry)?

  var editable: Bool { connected && writable && status != nil && status?.lockedBy == nil }
  var write: (@Sendable (GeneralTelemetryTier, String, Bool) async throws -> GeneralTelemetryTier)?

  var description: String {
    if !connected { return "Offline" }
    guard let status else { return "Telemetry is unavailable on this computer." }
    return [status.effectiveTier.title, status.note ?? (writable ? nil : "Read-only")]
      .compactMap { $0 }.joined(separator: " · ")
  }

  func canChange(to tier: GeneralTelemetryTier) -> Bool {
    guard connected, writable, let status, status.lockedBy == nil, tier != status.configuredTier
    else { return false }
    return status.paused != true || tier != .full || !tier.raises(status.configuredTier)
  }

  func acceptsRaise(from original: GeneralTelemetryHost) -> Bool {
    editable && !(status?.configuredTier == .off && original.status?.configuredTier != .off)
  }

  func shouldWrite(_ tier: GeneralTelemetryTier, approvedRaises: Set<String>) -> Bool {
    guard canChange(to: tier), let status else { return false }
    return !tier.raises(status.configuredTier) || approvedRaises.contains(id)
  }
}

@MainActor
final class GeneralTelemetryFleet {
  struct Choice: Hashable, Sendable {
    let tier: GeneralTelemetryTier
    let timestamp: String?
    var date: Date? {
      guard let timestamp else { return nil }
      if let date = try? Date(timestamp, strategy: .iso8601) { return date }
      return try? Date(timestamp, strategy: .iso8601.time(includingFractionalSeconds: true))
    }
  }

  private(set) var hosts: [String: GeneralTelemetryHost] = [:]
  private var attempts: [String: Set<Choice>] = [:]
  private var observers: [String: Task<Void, Never>] = [:]
  private var writes: [String: Task<Void, Never>] = [:]
  var applying = false
  var local: (() -> Choice?)?
  var save: ((Choice) -> Void)?
  var changed: (() -> Void)?

  deinit {
    observers.values.forEach { $0.cancel() }
    writes.values.forEach { $0.cancel() }
  }

  func watch(_ destination: Destination, server: RemoteServer) {
    let id = destination.environmentID
    guard observers[id] == nil else { return }
    let name = destination.base.host ?? "Computer"
    observers[id] = Task { [weak self] in
      var observation: Task<Void, Never>?
      defer { observation?.cancel() }
      for await event in server.connection() {
        guard let self, !Task.isCancelled else { return }
        observation?.cancel()
        var host = GeneralTelemetryHost(id: id, name: name, writable: false, connected: false)
        if case .ready(let info) = event {
          host.name = info.name
          host.writable = info.permissions.contains("settings:write")
          host.connected = true
          host.server = server
          observation = Task { [weak self] in
            if let config = try? await server.generalHostConfiguration(), !Task.isCancelled {
              self?.accept(config, id: id)
            }
            do {
              for try await event in server.observeGeneralHostConfiguration() {
                guard !Task.isCancelled else { return }
                let config: GeneralHostConfiguration
                if event.telemetryNeedsReload || event.telemetry != nil && event.telemetryChoice == nil {
                  config = (try? await server.generalHostConfiguration()) ?? event
                } else { config = event }
                guard !Task.isCancelled else { return }
                self?.accept(config, id: id)
              }
            } catch {}
          }
        }
        update(host)
      }
    }
  }

  private func accept(_ config: GeneralHostConfiguration, id: String) {
    guard var host = hosts[id], host.connected else { return }
    if let status = config.telemetry { host.status = status }
    if let choice = config.telemetryChoice, let tier = choice.telemetryTier {
      host.choice = Choice(tier: tier, timestamp: choice.telemetryTierUpdatedAt)
    }
    update(host)
  }

  func update(_ host: GeneralTelemetryHost) {
    if !host.connected {
      attempts[host.id] = nil
      writes[host.id]?.cancel()
      writes[host.id] = nil
    }
    hosts[host.id] = host
    sync()
    changed?()
  }

  func sync() {
    guard !applying, let local = local?() else { return }
    let editable = hosts.values.filter(\.editable)
    let sources = ([local] + editable.compactMap(\.choice)).compactMap { choice in
      choice.date.map { (choice, $0) }
    }
    func lower(_ target: Choice) -> Choice? {
      let time = target.date ?? .distantPast
      return sources.filter { target.tier.raises($0.0.tier) && $0.1 >= time }.max {
        if $0.0.tier != $1.0.tier { return $0.0.tier.raises($1.0.tier) }
        return $0.1 < $1.1
      }?.0
    }
    if let choice = lower(local) { save?(choice) }
    for host in editable {
      guard let current = host.choice, let next = lower(current), let timestamp = next.timestamp,
        writes[host.id] == nil, attempts[host.id, default: []].insert(next).inserted else { continue }
      writes[host.id] = Task { [weak self] in
        var status: GeneralHostConfiguration.Telemetry?
        do {
          if let write = host.syncWrite {
            status = try await write(next.tier, timestamp)
          } else if let server = host.server {
            status = try await server.setGeneralTelemetry(next.tier, updatedAt: timestamp, raise: false, syncing: true)
          }
        } catch {}
        guard let self, !Task.isCancelled else { return }
        writes[host.id] = nil
        if var saved = hosts[host.id], saved.choice == current, let status, status.configuredTier == next.tier {
          saved.status = status
          saved.choice = next
          update(saved)
        } else { sync() }
      }
    }
  }

  func waitForWrites() async {
    while let write = writes.values.first { await write.value }
  }
}

private let telemetryGuide = URL(string: "https://github.com/ManavA/fox-app/blob/main/docs/user/telemetry.md")!

extension Settings {
  var generalTelemetryHosts: [GeneralTelemetryHost] {
    let destination = workspace.owner?.destination
    if let root = workspace.owner?.root, workspace.live {
      return root.deviceTelemetryFleet.hosts.values.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
    }
    return [GeneralTelemetryHost(id: destination?.environmentID ?? "current",
      name: destination?.base.host ?? "Connected computer",
      status: generalHost.config?.telemetry, writable: workspace.permissions.contains("settings:write"),
      server: workspace.server as? RemoteServer, connected: workspace.connected)]
      + generalPeerHosts.values.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
  }

  var deviceTelemetryLock: GeneralHostConfiguration.Telemetry? {
    guard workspace.owner?.destination?.local == true || !workspace.live,
      let telemetry = generalHost.config?.telemetry, telemetry.lockedBy != nil else { return nil }
    return telemetry
  }

  func generalTelemetryRows(_ rows: SettingsRows) {
    let local = workspace.p.telemetryTierUpdatedAt == nil ? .off : workspace.p.telemetryTier ?? .off
    let lock = deviceTelemetryLock
    let tier = lock?.effectiveTier ?? local
    let choose = Choice("Telemetry level", GeneralTelemetryTier.allCases.map(\.title), tier.title) {
      [weak self] title in
      guard let next = GeneralTelemetryTier.allCases.first(where: { $0.title == title }) else { return }
      self?.chooseTelemetry(next)
    }
    choose.isEnabled = lock == nil && !generalHost.telemetryWriting
    let extras = NSStackView()
    extras.orientation = .vertical
    extras.alignment = .leading
    extras.spacing = 4
    if let message = generalHost.telemetryMessage {
      let label = NSTextField(wrappingLabelWithString: message)
      label.font = workspace.s.font(-2.5)
      label.textColor = workspace.s.red
      extras.addArrangedSubview(label)
    }
    let hosts = generalTelemetryHosts
    for host in hosts where host.status != nil && (host.status?.effectiveTier != tier || host.status?.paused == true) {
      if lock != nil && host.id == workspace.owner?.destination?.environmentID { continue }
      extras.addArrangedSubview(workspace.s.label(host.name + " · " + host.description, -2.5, workspace.s.muted))
    }
    if choose.isEnabled && hosts.contains(where: { $0.canChange(to: tier) }) {
      let apply = rows.action("Apply everywhere", for: "Send usage data") { [weak self] in self?.chooseTelemetry(tier) }
      extras.addArrangedSubview(apply)
      apply.heightAnchor.constraint(equalToConstant: 26).isActive = true
    }
    rows.item("Send usage data", (lock?.note ?? tier.description) + " Usage data guide",
      controls: [choose], link: ("Usage data guide", telemetryGuide),
      below: extras.arrangedSubviews.isEmpty ? nil : extras)
  }

  private func chooseTelemetry(_ tier: GeneralTelemetryTier) {
    guard !generalHost.telemetryWriting, deviceTelemetryLock == nil else { return }
    let current = workspace.p.telemetryTier ?? .off
    let hosts = generalTelemetryHosts
    let raises = hosts.filter { host in
      host.canChange(to: tier) && host.status.map { tier.raises($0.configuredTier) } == true
    }
    guard tier != current || hosts.contains(where: { $0.canChange(to: tier) }) else { return }
    if tier == .full, current != .off, !raises.contains(where: { $0.status?.configuredTier == .off }) {
      applyTelemetry(tier, approvedRaises: Set(raises.map(\.id)))
      return
    }
    guard tier == .off || tier.raises(current) || !raises.isEmpty else {
      applyTelemetry(tier, approvedRaises: [])
      return
    }
    guard let window, window.attachedSheet == nil else { return }
    telemetryReview(tier, current: current, hosts: hosts, raises: raises).present(on: window)
  }

  func telemetryReview(_ tier: GeneralTelemetryTier, current: GeneralTelemetryTier,
    hosts: [GeneralTelemetryHost], raises: [GeneralTelemetryHost]
  ) -> GeneralDialog {
    let dialog = GeneralDialog(workspace.s, language: workspace.p.language)
    dialog.note(tier == .off ? "Turn telemetry off?" : NativeStrings.format("Use %@ telemetry?", NativeStrings.text(tier.title)), heading: true)
    dialog.linkedNote(tier == .off ? "Fox will stop sending usage data from this device." : tier.description,
      link: "Usage data guide", url: telemetryGuide)
    let raiseIDs = Set(raises.map(\.id))
    let unchanged = hosts.filter { !$0.canChange(to: tier) && $0.status?.configuredTier != tier }
    var selected: Set<String> = []
    weak var summary: NSTextField?
    let updateSummary = { [weak dialog] in
      let approved = selected
      let affected = (tier == current ? [] : [NativeStrings.text("this device")])
        + hosts.filter { $0.shouldWrite(tier, approvedRaises: approved) }.map(\.name)
      let changed = affected.isEmpty ? "" : NativeStrings.format("Applies to: %@.", affected.joined(separator: ", "))
      let unchanged = unchanged.filter { !raiseIDs.contains($0.id) }.map { $0.name + " (" + $0.description + ")" }
      let omitted = unchanged.isEmpty ? "" : NativeStrings.format("Not changed: %@.", unchanged.joined(separator: ", "))
      if let summary {
        summary.stringValue = [changed, omitted].filter { !$0.isEmpty }.joined(separator: " ")
        dialog?.resizeNote(summary)
      }
    }
    if !raises.isEmpty { dialog.note("Also send more from") }
    for host in raises {
      let id = host.id
      let on = !current.raises(tier) && host.status?.paused != true
      if on { selected.insert(id) }
      _ = dialog.option(host.name, detail: host.status?.note, on: on) { on in
        if on { selected.insert(id) } else { selected.remove(id) }
        updateSummary()
      }
    }
    summary = dialog.note("")
    updateSummary()
    let cancel = dialog.button("Cancel", footer: true) { [weak dialog] in dialog?.close() }
    cancel.keyEquivalent = "\u{1b}"
    let confirm = dialog.button(tier == .off ? "Turn off" : NativeStrings.format("Use %@", NativeStrings.text(tier.title)), primary: true, footer: true) {}
    let disableChecks = { [weak dialog] in dialog?.disableOptions() }
    confirm.run = { [weak self, weak dialog, weak confirm, weak cancel] in
      guard let self, let dialog, !generalHost.telemetryWriting, deviceTelemetryLock == nil else { return }
      confirm?.isEnabled = false
      cancel?.isEnabled = false
      disableChecks()
      applyTelemetry(tier, approvedRaises: selected, reviewed: raises) { [weak dialog] in dialog?.close() }
    }
    dialog.layout()
    return dialog
  }

  func applyTelemetry(_ tier: GeneralTelemetryTier, approvedRaises: Set<String>,
    reviewed: [GeneralTelemetryHost]? = nil, completion: @escaping () -> Void = {}
  ) {
    guard !generalHost.telemetryWriting, deviceTelemetryLock == nil else { return }
    let shown = reviewed ?? generalTelemetryHosts
    let original = Dictionary(uniqueKeysWithValues: shown.map { ($0.id, $0) })
    let targets = generalTelemetryHosts.filter { $0.shouldWrite(tier, approvedRaises: approvedRaises) }
    let updatedAt = Date().formatted(.iso8601.time(includingFractionalSeconds: true))
    let fleet = workspace.live ? workspace.owner?.root.deviceTelemetryFleet : nil
    fleet?.applying = true
    generalHost.telemetryWriting = true
    generalHost.telemetryMessage = nil
    change {
      $0.telemetryTier = tier
      $0.telemetryTierUpdatedAt = updatedAt
    }
    if workspace.live { workspace.owner?.root.saveDevicePreferences() }
    generalTelemetryWrite = Task { [weak self] in
      defer {
        fleet?.applying = false
        fleet?.sync()
        completion()
      }
      let failures = await withTaskGroup(of: String?.self) { group in
        for target in targets {
          let id = target.id
          let approved = approvedRaises.contains(id)
          let reviewed = original[id]
          group.addTask { [weak self] in
            let saved = await self?.writeTelemetry(tier, updatedAt: updatedAt,
              id: id, approved: approved, reviewed: reviewed)
            return saved == true ? nil : target.name
          }
        }
        var failures: [String] = []
        for await failed in group { if let failed { failures.append(failed) } }
        return failures.sorted()
      }
      guard let self else { return }
      generalHost.telemetryWriting = false
      generalHost.telemetryMessage = failures.isEmpty ? nil : NativeStrings.format("Not changed: %@.", failures.joined(separator: ", "))
      refreshGeneralHost()
      if let message = generalHost.telemetryMessage, let window {
        NSAccessibility.post(element: window, notification: .announcementRequested,
          userInfo: [.announcement: message, .priority: NSAccessibilityPriorityLevel.high.rawValue])
      }
    }
  }

  private func writeTelemetry(_ tier: GeneralTelemetryTier, updatedAt: String,
    id: String, approved: Bool, reviewed: GeneralTelemetryHost?
  ) async -> Bool {
    guard let current = generalTelemetryHosts.first(where: { $0.id == id }),
      let status = current.status, current.editable else { return false }
    if status.configuredTier == tier { return true }
    let raise = tier.raises(status.configuredTier)
    if raise {
      guard let reviewed, approved, tier.raises(reviewed.status?.configuredTier ?? tier),
        current.acceptsRaise(from: reviewed), current.canChange(to: tier) else { return false }
    }
    do {
      if let write = current.write { return try await write(tier, updatedAt, raise) == tier }
      if let server = current.server {
        return try await server.setGeneralTelemetry(tier, updatedAt: updatedAt, raise: raise).configuredTier == tier
      }
    } catch {}
    return false
  }

}
