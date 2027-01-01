import AppKit
import FoxKit

extension Settings {
  struct ToolFailure {
    let name, provider: String
    let project: String?
    let source: String
    let thread: String?
    let canDisable: Bool
  }

  static func toolFailures(_ config: [String: JSONValue], settings: [String: JSONValue]) -> [ToolFailure] {
    (config["providers"]?.elements ?? []).filter { $0["enabled"]?.bool != false }.flatMap { provider in
      (provider["mcpStartupFailures"]?.elements ?? []).compactMap { failure in
        let name = failure["name"]?.string ?? "", project = failure["projectId"]?.string
        let source = failure["definedBy"]?.string ?? ""
        if source == "agent" {
          if settings["disabledAgentMcpServers"]?.elements.contains(.string(name)) == true { return nil }
        } else {
          let own = project.flatMap { settings["projectSettingsOverrides"]?[$0]?["mcpServers"]?[name] }
          if (own?["enabled"] ?? settings["mcpServers"]?[name]?["enabled"])?.bool == false { return nil }
        }
        return ToolFailure(name: name, provider: ProviderSummary(provider).name, project: project, source: source,
          thread: failure["signIn"]?["threadId"]?.string, canDisable: failure["canDisable"]?.bool == true)
      }
    }
  }

  /// A server at an address is signed out first. When that fails, the server stays.
  static func removeTool(_ name: String, _ transport: JSONValue?, project: String?, patch: [String: JSONValue], on host: HostPage) {
    let signsOut = transport?["type"]?.string == "http"
    host.mutate { server in
      if signsOut {
        do {
          _ = try await server.projectSettingsRequest("mcpGateway.signOut",
            ["server": .string(name), "removingFrom": project.map(JSONValue.string) ?? .null])
        } catch FoxClientError.unknownRequest {}
      }
      _ = try await server.projectSettingsRequest("server.updateSettings", ["patch": .object(patch)])
    }
  }

  func toolFailureRows(_ host: HostPage, editable: Bool) {
    let failures = Self.toolFailures(host.config, settings: host.settings)
    guard !failures.isEmpty else { return }
    let rows = host.rows
    rows.section("Needs attention")
    for failure in failures {
      var controls: [NSView] = []
      if failure.source == "agent", failure.canDisable {
        controls.append(host.button("Turn off", for: failure.name, enabled: editable && host.can()) {
          host.patch(["setAgentMcpServerOff": .object(["name": .string(failure.name), "off": .bool(true)])])
        })
      }
      if let thread = failure.thread {
        controls.append(host.button("Open chat", for: failure.name) { [weak self] in
          guard let self else { return }
          workspace.open(windowID(thread, on: host.target))
          window?.close()
        })
      }
      let project = failure.project.flatMap { id in host.target?.shell.projects.first { $0.id == id }?.name }
      let text = NativeStrings.format(failure.thread == nil ? "Failed to start in %@" : "%@ needs a sign-in", failure.provider)
      rows.item(failure.name, [text, project].compactMap { $0 }.joined(separator: " · "), controls: controls)
    }
  }

  func projectToolRows(_ host: HostPage, editable: Bool) {
    let rows = host.rows
    let edits = host.config["environment"]?["capabilities"]?["projectMcpServerEdits"]?.bool == true
    for project in host.target?.shell.projects ?? [] {
      let own = (host.settings["projectSettingsOverrides"]?[project.id]?["mcpServers"]?.fields ?? [:])
        .filter { $0.value["transport"] != nil }.sorted { $0.key < $1.key }
      guard !own.isEmpty else { continue }
      rows.section(NativeStrings.format("MCP servers of %@", project.name), subtitle: "Only agents working in this project get these.")
      for (name, server) in own {
        let place: [String: JSONValue] = ["projectId": .string(project.id), "name": .string(name)]
        let transport = server["transport"]
        let address = transport?["url"]?.string
          ?? ([transport?["command"]?.string].compactMap { $0 } + (transport?["args"]?.elements.compactMap(\.string) ?? [])).joined(separator: " ")
        rows.item(name, address, controls: !edits ? [] : [
          host.button("Remove", for: name, enabled: editable && host.can(), destructive: true) {
            host.confirm(NativeStrings.format("Remove %@?", name), "New agent sessions will stop using this MCP server.", "Remove") {
              Self.removeTool(name, transport, project: project.id, patch: ["removeProjectMcpServer": .object(place)], on: host)
            }
          },
          SettingsSwitch(name, on: server["enabled"]?.bool != false, enabled: editable && host.can()) { on in
            var next = server.fields
            next["enabled"] = .bool(on)
            host.patch(["setProjectMcpServer": .object(place.merging(["server": .object(next)]) { $1 })])
          },
        ])
      }
    }
  }
}
