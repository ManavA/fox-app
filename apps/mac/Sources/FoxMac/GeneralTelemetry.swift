import AppKit
import FoxKit

struct GeneralTelemetryHost {
  let id: String
  var name: String
  var status: GeneralHostConfiguration.Telemetry?
  var writable: Bool
  var server: RemoteServer?
  var connected = true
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

  func shouldWrite(_ tier: GeneralTelemetryTier, approvedRaises: Set<String>) -> Bool {
    guard canChange(to: tier), let status else { return false }
    return !tier.raises(status.configuredTier) || approvedRaises.contains(id)
  }
}

private let telemetryGuide = URL(string: "https://github.com/ManavA/fox-app/blob/main/docs/user/telemetry.md")!

extension Settings {
  var generalTelemetryHosts: [GeneralTelemetryHost] {
    let destination = workspace.owner?.destination
    return [GeneralTelemetryHost(id: destination?.environmentID ?? "current",
      name: destination?.base.host ?? "Connected environment",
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
    rows.item("Telemetry", (lock?.note ?? tier.description) + " Usage data guide",
      controls: [choose], link: ("Usage data guide", telemetryGuide))
    let hosts = generalTelemetryHosts
    for host in hosts where host.status?.effectiveTier != tier || host.status?.paused == true {
      if host.connected && host.status == nil && hosts.count == 1 { continue }
      if lock != nil && host.id == hosts.first?.id { continue }
      rows.item(host.name, host.description)
    }
    if choose.isEnabled && hosts.contains(where: { $0.canChange(to: tier) }) {
      rows.item("",
        controls: [rows.action("Apply everywhere", for: "Telemetry") { [weak self] in self?.chooseTelemetry(tier) }])
    }
    if let message = generalHost.telemetryMessage { rows.item(message, multilineTitle: true) }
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
    let dialog = GeneralDialog(workspace.s)
    dialog.note(tier == .off ? "Turn telemetry off?" : "Use " + tier.title + " telemetry?", heading: true)
    dialog.note(tier == .off ? "Fox will stop sending usage data from this device." : tier.description)
    dialog.button("Usage data guide") { NSWorkspace.shared.open(telemetryGuide) }
    let raiseIDs = Set(raises.map(\.id))
    let destinations = hosts.filter { $0.canChange(to: tier) && !raiseIDs.contains($0.id) }
    let affected = (tier == current ? [] : ["this device"]) + destinations.map(\.name)
    if !affected.isEmpty { dialog.note("Applies to: " + affected.joined(separator: ", ") + ".") }
    let unchanged = hosts.filter { !$0.canChange(to: tier) && $0.status?.configuredTier != tier }
    if !unchanged.isEmpty {
      dialog.note("Not changed: " + unchanged.map { $0.name + " (" + $0.description + ")" }.joined(separator: ", ") + ".")
    }
    var selected: [(String, NSButton)] = []
    if !raises.isEmpty { dialog.note("Also send more from") }
    for host in raises {
      let label = host.name + " · " + host.description
      let check = dialog.option(label, on: !current.raises(tier) && host.status?.paused != true)
      selected.append((host.id, check))
    }
    dialog.button("Cancel", footer: true) { [weak dialog] in dialog?.close() }.keyEquivalent = "\u{1b}"
    dialog.button(tier == .off ? "Turn off" : "Use " + tier.title, primary: true, footer: true) {
      [weak self, weak dialog] in
      dialog?.close()
      self?.applyTelemetry(tier, approvedRaises: Set(selected.filter { $0.1.state == .on }.map(\.0)))
    }
    dialog.layout()
    return dialog
  }

  func applyTelemetry(_ tier: GeneralTelemetryTier, approvedRaises: Set<String>) {
    guard !generalHost.telemetryWriting, deviceTelemetryLock == nil else { return }
    let targets = generalTelemetryHosts.filter { $0.shouldWrite(tier, approvedRaises: approvedRaises) }
    let updatedAt = Date().ISO8601Format()
    generalHost.telemetryWriting = true
    generalHost.telemetryMessage = nil
    change {
      $0.telemetryTier = tier
      $0.telemetryTierUpdatedAt = updatedAt
    }
    generalTelemetryWrite = Task { [weak self] in
      let failures = await withTaskGroup(of: String?.self) { group in
        for host in targets {
          guard let status = host.status else { continue }
          group.addTask {
            let raise = tier.raises(status.configuredTier)
            do {
              let saved: GeneralTelemetryTier
              if let write = host.write { saved = try await write(tier, updatedAt, raise) }
              else if let server = host.server {
                saved = try await server.setGeneralTelemetry(tier, updatedAt: updatedAt, raise: raise).configuredTier
              } else { return host.name }
              return saved == tier ? nil : host.name
            } catch { return host.name }
          }
        }
        var failures: [String] = []
        for await failed in group { if let failed { failures.append(failed) } }
        return failures.sorted()
      }
      guard let self else { return }
      generalHost.telemetryWriting = false
      generalHost.telemetryMessage = failures.isEmpty ? nil : "Could not save telemetry on " + failures.joined(separator: ", ") + "."
      refreshGeneralHost()
    }
  }
}

extension Settings {
  func loadGeneralPeers() {
    guard generalPeersTask == nil, let owner = workspace.owner?.root else { return }
    let peers = owner.pairedEnvironments.filter { $0.environmentID != owner.destination?.environmentID && !$0.local }
    guard !peers.isEmpty else { return }
    for peer in peers {
      generalPeerHosts[peer.environmentID] = GeneralTelemetryHost(id: peer.environmentID,
        name: peer.base.host ?? "Environment", writable: false, connected: false)
    }
    let servers = owner.pairedServers
    generalPeersTask = Task { [weak self] in
      await withTaskGroup(of: Void.self) { group in
        for peer in peers {
          guard let server = servers[peer.environmentID] else { continue }
          group.addTask { [weak self] in
            await Self.watchGeneralPeer(peer, server: server) { [weak self] in self }
          }
        }
      }
    }
  }

  private static func watchGeneralPeer(_ peer: Destination, server: RemoteServer,
    settings: @escaping @MainActor @Sendable () -> Settings?
  ) async {
    var observe: Task<Void, Never>?
    defer { observe?.cancel() }
    for await connection in server.connection() {
      guard !Task.isCancelled, settings()?.page == .general,
        var host = settings()?.generalPeerHosts[peer.environmentID] else { return }
      observe?.cancel()
      observe = nil
      if case .ready(let info) = connection {
        host.name = info.name
        host.connected = true
        host.writable = info.permissions.contains("settings:write")
        host.server = server
        observe = Task {
          let initial = try? await server.generalHostConfiguration()
          if let initial { settings()?.acceptPeerConfiguration(initial, id: peer.environmentID, server: server) }
          do {
            for try await config in server.observeGeneralHostConfiguration() {
              guard !Task.isCancelled else { return }
              settings()?.acceptPeerConfiguration(config, id: peer.environmentID, server: server)
            }
          } catch {}
        }
      } else {
        host.connected = false
        host.server = nil
      }
      settings()?.generalPeerHosts[peer.environmentID] = host
      settings()?.refreshGeneralHost()
    }
  }

  private func acceptPeerConfiguration(_ config: GeneralHostConfiguration, id: String, server: RemoteServer) {
    guard !Task.isCancelled, page == .general, generalPeerHosts[id]?.server === server,
      let status = config.telemetry, generalPeerHosts[id]?.status != status else { return }
    generalPeerHosts[id]?.status = status
    refreshGeneralHost()
  }
}
