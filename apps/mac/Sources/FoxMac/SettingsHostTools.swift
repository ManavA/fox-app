import AppKit
import FoxKit

extension Settings {
  struct ToolFailure {
    let name, provider: String
    let project: String?
    let source: String
    let thread, providerThread: String?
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
          thread: failure["signIn"]?["threadId"]?.string,
          providerThread: failure["signIn"]?["providerThreadId"]?.string, canDisable: failure["canDisable"]?.bool == true)
      }
    }
  }

  func requireToolAccess(_ computer: SourceTarget) throws {
    guard let current = projectTargets.first(where: { $0.id == computer.id }), current.host != nil else {
      throw FoxClientError.rejected("Computer disconnected")
    }
    if let reason = workspace.writeBlock(current.permissions, requiring: "settings:write")
      ?? workspace.writeBlock(current.permissions, requiring: "providers:manage")
    {
      throw FoxClientError.rejected(reason)
    }
  }

  static func checkToolLock(_ name: String, on server: any ProjectSettingsHost) async throws {
    let config = try await server.projectSettingsRequest("server.getConfig", [:])
    if let policy = config["managedPolicy"]?.decode(AppearanceTerminalPolicy.self), policy.locks("mcpServers." + name) {
      throw FoxClientError.rejected(NativeStrings.format("Managed by %@.", policy.organization))
    }
  }

  static func toolConfigs(_ settings: [String: JSONValue], _ project: String?) -> [String: JSONValue] {
    if let project { return settings["projectSettingsOverrides"]?[project]?["mcpServers"]?.fields ?? [:] }
    return settings["mcpServers"]?.fields ?? [:]
  }

  static func signOutTool(_ name: String, project: String?, on server: any ProjectSettingsHost) async throws {
    do {
      _ = try await server.projectSettingsRequest("mcpGateway.signOut",
        ["server": .string(name), "removingFrom": project.map(JSONValue.string) ?? .null])
    } catch FoxClientError.unknownRequest {}
  }

  /// A server at an address is signed out first. When that fails, the server stays.
  func removeTool(_ name: String, _ transport: JSONValue?, project: String?, on host: HostPage, computer: SourceTarget) {
    let patch: [String: JSONValue] = project.map { ["removeProjectMcpServer": .object(["projectId": .string($0), "name": .string(name)])] }
      ?? ["mcpServers": .object([name: .null])]
    host.mutate(on: computer) { [weak self] server in
      guard let self else { return }
      try self.requireToolAccess(computer)
      try await Self.checkToolLock(name, on: server)
      let current = try await Self.storedTool(name, project: project, on: server)
      guard current["transport"] == transport else { throw FoxClientError.rejected("This server changed. Reopen it to edit.") }
      try self.requireToolAccess(computer)
      try Task.checkCancellation()
      if transport?["type"]?.string == "http" { try await Self.signOutTool(name, project: project, on: server) }
      _ = try await server.projectSettingsRequest("server.updateSettings", ["patch": .object(patch)])
    }
  }

  static func toolPatch(_ name: String, _ config: JSONValue, project: String?) -> [String: JSONValue] {
    project.map { ["setProjectMcpServer": .object(["projectId": .string($0), "name": .string(name), "server": config])] }
      ?? ["mcpServers": .object([name: config])]
  }

  /// The server as the computer holds it now. It fails when another device removed it.
  static func storedTool(_ name: String, project: String?, on server: any ProjectSettingsHost) async throws -> [String: JSONValue] {
    let settings = try await server.projectSettingsRequest("server.getSettings", [:])
    guard let config = toolConfigs(settings.fields, project)[name]?.fields, config["transport"] != nil else {
      throw FoxClientError.rejected("This server was removed on another device.")
    }
    return config
  }

  private static func keepingStoredSecrets(_ transport: JSONValue) throws -> JSONValue {
    var fields = transport.fields
    func keep(_ value: JSONValue) -> JSONValue {
      var fields = value.fields
      fields["value"] = .string("")
      fields["sensitive"] = .bool(true)
      fields["valueRedacted"] = .bool(true)
      return .object(fields)
    }
    let oauth = transport["oauth"]
    let addresses = [transport["url"], oauth?["issuer"], oauth?["tokenEndpoint"]].compactMap { $0?.string }
    guard !addresses.contains(where: ToolDraft.hasPrivateURLParts) else {
      throw FoxClientError.rejected("Use an address without a user, password, query or fragment.")
    }
    for key in ["env", "headers"] {
      if let entries = fields[key]?.elements {
        fields[key] = .array(entries.map {
          $0["sensitive"]?.bool == true || $0["valueRedacted"]?.bool == true ? keep($0) : $0
        })
      }
    }
    if let oauth, let secret = oauth["clientSecret"], secret != .null {
      var signIn = oauth.fields
      signIn["clientSecret"] = keep(secret)
      fields["oauth"] = .object(signIn)
    }
    return .object(fields)
  }

  func switchTool(_ name: String, project: String?, on value: Bool, host: HostPage, computer: SourceTarget) {
    host.mutate(on: computer) { [weak self] server in
      guard let self else { return }
      try self.requireToolAccess(computer)
      try await Self.checkToolLock(name, on: server)
      var config = try await Self.storedTool(name, project: project, on: server)
      if let transport = config["transport"] { config["transport"] = try Self.keepingStoredSecrets(transport) }
      config["enabled"] = .bool(value)
      try self.requireToolAccess(computer)
      _ = try await server.projectSettingsRequest("server.updateSettings",
        ["patch": .object(Self.toolPatch(name, .object(config), project: project))])
    }
  }

  func toolLock(_ name: String, _ host: HostPage) -> String? {
    guard let policy = host.target.flatMap({ host.scope.configs[$0.id]?.managedPolicy }), policy.locks("mcpServers." + name) else { return nil }
    return NativeStrings.format("Managed by %@.", policy.organization)
  }

  private func signInStatus(_ name: String, project: String?, _ host: HostPage) -> JSONValue? {
    let answer = host.answer("mcpGateway.servers", project.map { ["projectId": .string($0)] } ?? [:])
    guard project == answer?["projectId"]?.string.map(ComputerID.local) else { return nil }
    return answer?["servers"]?.elements.first { $0["name"]?.string == name }
  }

  /// One server of Fox with its sign-in, its switch and Remove.
  func toolRow(_ host: HostPage, _ name: String, address: String, config: JSONValue?, project: Project? = nil) {
    let object = [name, project?.name].compactMap { $0 }.joined(separator: ", ")
    let lock = toolLock(name, host)
    let access = host.writeBlock("providers:manage")
    let reason = lock ?? access ?? host.writeBlock("settings:write")
    let transport = config?["transport"], status = signInStatus(name, project: project?.id, host)
    let place = ["server": JSONValue.string(name)].merging(project.map { ["projectId": .string($0.id)] } ?? [:]) { $1 }
    var controls: [NSView] = [], note = lock
    switch (status?["signIn"]?.string, status?["unavailable"]?.string) {
    case ("signed-in", _):
      controls.append(host.button("Sign out", for: object, reason: access) {
        host.confirm(NativeStrings.format("Sign out of %1$@ on %2$@?", object, host.target?.label ?? ""), "", "Sign out") {
          host.call("mcpGateway.signOut", place)
        }
      })
    case ("signed-out", nil):
      controls.append(host.button("Sign in", for: object, reason: access) { [weak self] in
        self?.signInToTool(name, start: "mcpGateway.signIn.start", complete: "mcpGateway.signIn.complete", place, on: host)
      })
    case ("unreachable", nil):
      note = note ?? "Could not reach it to check for a sign-in."
      controls.append(host.button("Check Again", for: object) { [weak self] in self?.loadHostPage(host.rows, forced: true) })
    case (_, "insecure-address"): note = note ?? "Not encrypted, so Fox sends it no sign-in."
    default: break
    }
    if let config, let computer = host.target {
      controls.append(host.button("Edit", for: object, reason: reason) { [weak self] in
        self?.editTool(host, name, config: config, project: project?.id)
      })
      controls.append(host.button("Remove", for: object, destructive: true, reason: reason) { [weak self] in
        host.confirm(NativeStrings.format("Remove %1$@ from %2$@?", name, computer.label), [project?.name,
          NativeStrings.text("New agent sessions will stop using this MCP server."),
          status?["signIn"]?.string == "signed-in" ? NativeStrings.text("Fox signs out of it first.") : nil,
        ].compactMap { $0 }.joined(separator: "\n"), "Remove") {
          self?.removeTool(name, transport, project: project?.id, on: host, computer: computer)
        }
      })
      let toggle = SettingsSwitch(object, on: config["enabled"]?.bool != false, enabled: reason == nil) { [weak self] on in
        self?.switchTool(name, project: project?.id, on: on, host: host, computer: computer)
      }
      toggle.toolTip = reason
      if let reason { toggle.setAccessibilityHelp(reason) }
      controls.append(toggle)
    }
    let url = transport?["url"]?.string ?? address
    let hidden = transport?["type"]?.string != "stdio" && ToolDraft.hasPrivateURLParts(url)
    let detail = hidden ? NativeStrings.text("Address hidden") : address
    host.rows.item(name, detail, controls: controls, status: note)
  }

  /// The person approves in the browser. The page after that often does not load, so its address is pasted here.
  func signInToTool(_ name: String, start: String, complete: String, _ input: [String: JSONValue], on host: HostPage) {
    host.mutate(failing: "%1$@") { [weak self] server in
      let address = try await server.projectSettingsRequest(start, input)["authorizationUrl"]?.string
      guard let self, let address, let url = URL(string: address), ["http", "https"].contains(url.scheme?.lowercased()),
        let window, window.attachedSheet == nil else { return }
      let form = SettingsForm(workspace.s, title: NativeStrings.format("Sign in to %@", name), verb: "Finish sign-in",
        language: workspace.p.language)
      form.note("Allow access in your browser. It then opens a page that may not load. Copy the address of that page and paste it here.")
      form.dialog.button("Open Sign-in Page") { Outside.open(url) }
      form.dialog.button("Copy link") { SourceList.copy(address) }
      let field = form.field("Address of the page your browser opened", secure: true)
      let pasted = { field.stringValue.trimmingCharacters(in: .whitespacesAndNewlines) }
      form.present(on: window, busy: "Signing in…", check: { pasted().isEmpty ? "Paste the address first." : nil }, work: {
        _ = try await server.projectSettingsRequest(complete, input.merging(["callbackUrl": .string(pasted())]) { $1 })
      }, onEnd: { field.stringValue = "" }, done: { [weak self, weak rows = host.rows] in
        if let rows { self?.loadHostPage(rows, forced: true) }
      })
    }
  }

  func toolFailureRows(_ host: HostPage) {
    let failures = Self.toolFailures(host.config, settings: host.settings)
    guard !failures.isEmpty else { return }
    let rows = host.rows
    rows.section("Needs attention")
    for failure in failures {
      let object = failure.name + ", " + failure.provider
      var controls: [NSView] = []
      if failure.source == "agent", failure.canDisable {
        controls.append(host.button("Turn off", for: object, reason: host.writeBlock("providers:manage") ?? host.writeBlock("settings:write")) {
          host.patch(["setAgentMcpServerOff": .object(["name": .string(failure.name), "off": .bool(true)])])
        })
      }
      if let thread = failure.thread {
        controls.append(host.button("Open chat", for: object) { [weak self] in
          guard let self else { return }
          workspace.open(windowID(thread, on: host.target))
          window?.close()
        })
        if let session = failure.providerThread {
          controls.append(host.button("Sign in", for: object, reason: host.writeBlock("orchestration:operate")) { [weak self] in
            self?.signInToTool(failure.name, start: "provider.mcpSignIn.start", complete: "provider.mcpSignIn.complete",
              ["threadId": .string(thread), "providerThreadId": .string(session), "server": .string(failure.name)], on: host)
          })
        }
      }
      let project = failure.project.flatMap { id in host.target?.shell.projects.first { $0.id == id }?.name }
      let text = NativeStrings.format(failure.thread == nil ? "Failed to start in %@" : "%@ needs a sign-in", failure.provider)
      rows.item(failure.name, [text, project].compactMap { $0 }.joined(separator: " · "), controls: controls)
    }
  }

  func ownTools(of project: Project, _ settings: [String: JSONValue]) -> [(key: String, value: JSONValue)] {
    (settings["projectSettingsOverrides"]?[project.id]?["mcpServers"]?.fields ?? [:])
      .filter { $0.value["transport"] != nil }.sorted { $0.key < $1.key }
  }

  func projectToolRows(_ host: HostPage) {
    let edits = host.config["environment"]?["capabilities"]?["projectMcpServerEdits"]?.bool == true
    var unasked = false
    for project in host.target?.shell.projects ?? [] {
      let own = ownTools(of: project, host.settings)
      guard !own.isEmpty else { continue }
      let query = ["projectId": JSONValue.string(project.id)]
      if host.answer("mcpGateway.servers", query) == nil, host.failure("mcpGateway.servers", query) == nil { unasked = true }
      host.rows.section(NativeStrings.format("MCP servers of %@", project.name), subtitle: "Only agents working in this project get these.")
      for (name, server) in own {
        let transport = server["transport"]
        let address = transport?["url"]?.string
          ?? ([transport?["command"]?.string].compactMap { $0 } + (transport?["args"]?.elements.compactMap(\.string) ?? [])).joined(separator: " ")
        toolRow(host, name, address: address, config: edits ? server : nil, project: project)
      }
    }
    guard unasked, let target = host.target?.id, hostState.askedSignIns.insert(target).inserted else { return }
    loadHostPage(host.rows)
  }
}
