import AppKit
import FoxKit

struct UsageBarReading {
  let label: String
  let used: Double
  let resetsAt: String?
  var minutes: Int?

  func color(_ style: Style) -> NSColor { used >= 90 ? style.red : used >= 75 ? style.amber : style.accent }

  static func rows(providers: [Provider], sources: [NativeUsageSource], model: FoxModel?) -> [Self] {
    let selected = providers.filter { model == nil || $0.instanceId == model?.instanceId }
    let providerRows = selected.flatMap { provider -> [Self] in
      let windows = provider.usageLimits?.windows ?? []
      let label = provider.displayName ?? provider.instanceId
      let own = windows.filter { window in
        guard let ids = window.modelIds, let model else { return true }
        return ids.contains(model.model)
      }
      if model != nil, own.isEmpty, let endpoint = provider.auth?.endpoint {
        return pool(sources.filter { $0.kind == "cliproxy" && $0.origin == endpoint },
          driver: provider.driver, model: model?.model)
      }
      return own.map { Self(label: label + " · " + $0.label, used: $0.usedPercent, resetsAt: $0.resetsAt, minutes: $0.windowDurationMins) }
    }
    let quotaRows = sources.flatMap { source in
      (source.quotaAccounts ?? []).filter { model == nil || $0.providerInstanceId == model?.instanceId }
        .flatMap { account in
          account.windows.map { Self(label: (account.label ?? source.label) + " · " + $0.label,
            used: $0.usedPercent, resetsAt: $0.resetsAt) }
        }
    }
    let allPools = model == nil
      ? sources.filter { $0.kind == "cliproxy" }.flatMap { pool([$0], driver: nil, model: nil) } : []
    return providerRows + quotaRows + allPools
  }

  private static func pool(_ sources: [NativeUsageSource], driver: String?, model: String?) -> [Self] {
    let modelID = model?.replacingOccurrences(of: #"(?i)\[1m\]$|\([^)]*\)$"#, with: "", options: .regularExpression)
    let accounts = sources.flatMap(\.accounts).filter { $0.usageLimits.unavailable == nil && $0.usageLimits.needsUsageAccess != true }
    let hasMatch = modelID.map { id in accounts.contains { $0.models?.contains(id) == true } } ?? false
    let routed = accounts.filter {
      if hasMatch, let modelID { return $0.models?.contains(modelID) ?? ($0.driver == driver) }
      return (driver == nil || $0.driver == driver) && $0.models?.isEmpty != true
    }
    let windows = routed.flatMap { account in
      account.usageLimits.windows.map { (account.driver, $0) }
    }
    let grouped = Dictionary(grouping: windows) { $0.0 + "\0" + ($0.1.id ?? $0.1.label) }
    return grouped.keys.sorted().compactMap { key in
      guard let group = grouped[key], let first = group.first else { return nil }
      let used = group.reduce(0) { $0 + $1.1.usedPercent } / Double(group.count)
      let label = [sources.first?.label, first.1.label, group.count > 1 ? "\(group.count) accounts" : nil]
        .compactMap { $0 }.joined(separator: " · ")
      return Self(label: label, used: used, resetsAt: group.compactMap { $0.1.resetsAt }.min())
    }
  }
}

@MainActor
final class UsageBar: Surface {
  let fillWidth: CGFloat
  let reading: String

  init(_ limit: UsageBarReading, preferences: Preferences, style: Style, width: CGFloat) {
    let percent = preferences.usagePercent(limit.used)
    fillWidth = width * percent / 100
    reading = "\(Int(percent.rounded()))% " + (preferences.usageLimitsShowUsed == true ? "used" : "remaining")
    super.init(frame: NSRect(x: 0, y: 0, width: width, height: 38))
    let title = style.label(limit.label, -1)
    put(title, 0, 0, width - 90, 20)
    let value = style.label(reading, -3, style.muted)
    value.alignment = .right
    put(value, width - 90, 0, 90, 20)
    let track = Surface()
    track.paint(style.meterTrack, style.corner(3), style.settingsContrastEdge)
    put(track, 0, 25, width, 6)
    let fill = Surface()
    fill.paint(limit.color(style), style.corner(3))
    track.put(fill, 0, 0, fillWidth, 6)
    setAccessibilityElement(true)
    setAccessibilityRole(.progressIndicator)
    setAccessibilityLabel(limit.label)
    setAccessibilityValue(reading)
    if let raw = limit.resetsAt, let date = try? Date(raw, strategy: .iso8601) {
      toolTip = "Resets " + style.timestampFormat.display(date)
    }
  }

  required init?(coder: NSCoder) { fatalError() }
}

extension Workspace {
  func showUsageLimits(anchor: NSView? = nil, model: FoxModel? = nil) {
    guard let anchor = anchor ?? footerButtons.last else { return }
    navigationPopover?.close()
    let controller = NSViewController()
    let popover = NSPopover()
    popover.animates = Motion.enabled
    popover.contentViewController = controller
    popover.appearance = appearance
    popover.behavior = .transient
    renderUsageLimits(UsageBarReading.rows(providers: here.providers, sources: [], model: model), in: popover)
    navigationPopover = popover
    popover.show(relativeTo: anchor.bounds, of: anchor, preferredEdge: .maxY)
    guard let server = hereServer as? RemoteServer else { return }
    usageSourcesTask?.cancel()
    usageSourcesTask = Task { [weak self, weak popover] in
      do {
        for try await sources in server.usageLimitSources() {
          guard let self, let popover, popover.isShown, !Task.isCancelled else { return }
          renderUsageLimits(UsageBarReading.rows(providers: here.providers, sources: sources, model: model), in: popover)
          return
        }
      } catch {}
    }
  }

  private func renderUsageLimits(_ windows: [UsageBarReading], in popover: NSPopover) {
    let width: CGFloat = 340
    let height: CGFloat = min(580, max(98, 58 + CGFloat(windows.count) * 57))
    let view = Surface(frame: NSRect(x: 0, y: 0, width: width, height: height))
    view.paint(s.panel)
    view.put(s.label("Usage limits", 1, s.text, .semibold), 16, 14, width - 32, 22)
    if windows.isEmpty {
      view.put(s.label(here.connected ? "No usage limits available" : "Connect to see usage limits", -2, s.muted),
        16, 52, width - 32, 22)
    } else {
      let list = SettingsRows(s)
      list.section("", framed: false)
      for window in windows {
        list.block(UsageBar(window, preferences: p, style: s, width: 290), height: 45, target: window.label)
      }
      view.put(list, 16, 43, width - 28, height - 43)
    }
    popover.contentViewController?.view = view
    popover.contentSize = view.frame.size
  }
}
