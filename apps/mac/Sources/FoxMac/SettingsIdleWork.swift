import AppKit
import FoxKit

/// What a computer does while nobody watches: a profile and the changes a person made to it.
struct IdleWork {
  static let pauses = ["pauseWhenHostLocked", "pauseWhenHostLowPower", "pauseWhenClientLowPower", "pauseWhenOnBattery"]
  private static let usual: [String: [String: JSONValue]] = [
    "performance": values(git: 15, agents: 60, active: 30, idle: 120, pauses: [true, false, false, false]),
    "balanced": values(git: 30, agents: 300, active: 30, idle: 300, pauses: [true, true, true, false]),
    "battery-saver": values(git: 0, agents: 900, active: 60, idle: 600, pauses: [true, true, true, true]),
  ]
  let profile: String
  private let overrides: [String: JSONValue]

  init(_ saved: JSONValue?) {
    let custom = saved?["profile"]?.string == "custom"
    let name = saved?[custom ? "baseProfile" : "profile"]?.string ?? "balanced"
    profile = Self.usual[name] == nil ? "balanced" : name
    overrides = custom ? saved?["overrides"]?.fields ?? [:] : [:]
  }

  subscript(key: String) -> JSONValue { overrides[key] ?? Self.usual[profile]?[key] ?? .null }

  func setting(_ key: String, _ value: JSONValue) -> JSONValue {
    .object(["schemaVersion": .number(1), "profile": .string("custom"), "baseProfile": .string(profile),
      "overrides": .object(overrides.merging([key: value]) { $1 })])
  }

  private static func values(git: Double, agents: Double, active: Double, idle: Double, pauses on: [Bool]) -> [String: JSONValue] {
    var all: [String: JSONValue] = ["automaticGitFetchInterval": .number(git * 1000),
      "providerHealthRefreshInterval": .number(agents * 1000), "hostPowerMonitorActiveInterval": .number(active * 1000),
      "hostPowerMonitorIdleInterval": .number(idle * 1000)]
    for (key, value) in zip(pauses, on) { all[key] = .bool(value) }
    return all
  }
}

extension Settings {
  func idleWorkRows(_ host: HostPage) {
    let scope = host.scope, saved = scope.values("backgroundActivity", default: .null)
    let work = IdleWork(saved.first), mixed = saved.contains { $0 != saved.first }
    let reason = mixed ? "Mixed" : scope.reason("backgroundActivity")
    func save(_ key: String, _ value: JSONValue) { scope.save("backgroundActivity", work.setting(key, value)) }
    host.fold("Advanced", targets: ["Look for new commits every", "Pause while this computer is locked", "Pause to save power",
      "Pause while your device saves power", "Pause on battery", "Check power every", "Check power every, without a client"]) {
      for (key, title, detail) in [
        ("automaticGitFetchInterval", "Look for new commits every", "In seconds. 0 turns it off."),
        ("hostPowerMonitorActiveInterval", "Check power every", "In seconds, while a device is connected."),
        ("hostPowerMonitorIdleInterval", "Check power every, without a client", "In seconds, while no device is connected."),
      ] {
        host.rows.item(title, detail, controls: [
          host.number(title, value: work[key].number.map { Int($0 / 1000) },
            range: (key == "automaticGitFetchInterval" ? 0 : 5)...86_400, enabled: reason == nil) {
            save(key, .number(Double($0) * 1000))
          },
        ], status: reason)
      }
      for (key, title, detail) in zip(IdleWork.pauses, [
        ("Pause while this computer is locked", ""),
        ("Pause to save power", "While this computer is in Low Power Mode."),
        ("Pause while your device saves power", "While the device you use Fox on is in Low Power Mode."),
        ("Pause on battery", "While this computer or your device runs on battery."),
      ]).map({ ($0, $1.0, $1.1) }) {
        host.toggle(title, detail, on: work[key].bool == true, enabled: reason == nil, status: reason) { save(key, .bool($0)) }
      }
    }
  }

  func toolApprovalRows(_ host: HostPage) {
    let approvals = host.settings["codexMcpToolApprovals"]?.elements ?? []
    guard !approvals.isEmpty else { return }
    let names = Dictionary((host.target?.shell.projects ?? []).map { ($0.id, $0.name) }) { first, _ in first }
    host.rows.section("Tools that no longer ask", headerAction: host.button("Revoke all", for: "tool approvals", enabled: host.can(), destructive: true) {
      host.patch(["revokeCodexMcpToolApprovals": .array(approvals)])
    })
    for approval in approvals {
      let tool = approval["tool"]?.string ?? "", project = approval["projectId"]?.string ?? ""
      let agent = approval["instanceId"]?.string ?? ""
      let name = host.settings["providerInstances"]?[agent]?["displayName"]?.string ?? (agent == "codex" ? "Codex" : agent)
      host.rows.item(tool, [names[project] ?? project, name].joined(separator: " · "), controls: [
        host.button("Revoke", for: tool, enabled: host.can(), destructive: true) {
          host.patch(["revokeCodexMcpToolApprovals": .array([approval])])
        },
      ])
    }
  }

  func measurementRows(_ host: HostPage) {
    let saved = host.settings["observability"]
    host.rows.section("")
    host.fold("Advanced", targets: ["Address for traces", "Address for metrics", "Address for logs"]) {
      for (key, title) in [("otlpTraces", "Address for traces"), ("otlpMetrics", "Address for metrics"), ("otlpLogs", "Address for logs")] {
        let source = host.config["observability"]?[key + "Source"]?.string
        let fixed = source == "environment" || source == "bootstrap"
        let value = (fixed ? host.config["observability"] : saved)?[key + "Url"]?.string ?? ""
        let field = host.field(title, value: value, placeholder: "Off", width: 240, enabled: host.can() && !fixed) {
          host.patch(["observability": .object([key + "Url": .string($0.trimmingCharacters(in: .whitespaces))])])
        }
        field.accepts = { text in
          let text = text.trimmingCharacters(in: .whitespaces)
          return text.isEmpty || URLComponents(string: text).map {
            ["http", "https"].contains($0.scheme?.lowercased()) && $0.host?.isEmpty == false
          } == true
        }
        host.rows.item(title, "OpenTelemetry. Empty sends nothing.", controls: [field],
          status: fixed ? "Set when Fox started." : nil)
      }
    }
  }
}
