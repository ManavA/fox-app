import AppKit
import FoxKit

extension JSONValue {
  subscript(_ key: String) -> JSONValue? { fields[key] }
}

func settingsDate(_ value: String?) -> Date? {
  guard let value else { return nil }
  let format = ISO8601DateFormatter()
  format.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
  if let date = format.date(from: value) { return date }
  format.formatOptions = [.withInternetDateTime]
  return format.date(from: value)
}

@MainActor func settingsMoment(_ date: Date, day: Date.FormatStyle.DateStyle = .abbreviated,
  time: Date.FormatStyle.TimeStyle = .shortened) -> String {
  date.formatted(Date.FormatStyle(date: day, time: time, locale: NativeStrings.locale))
}

@MainActor func settingsRelativeDate(_ value: String?, now: Date = .now) -> String? {
  guard let date = settingsDate(value) else { return nil }
  let seconds = max(0, now.timeIntervalSince(date))
  if seconds < 60 { return NativeStrings.text("just now") }
  if seconds < 3600 { return NativeStrings.format("%dm ago", Int(seconds / 60)) }
  if seconds < 86_400 { return NativeStrings.format("%dh ago", Int(seconds / 3600)) }
  if seconds < 86_400 * 7 { return NativeStrings.format("%dd ago", Int(seconds / 86_400)) }
  return settingsMoment(date, time: .omitted)
}

func settingsGigabytes(_ bytes: Double) -> String {
  (bytes / 1e9).formatted(.number.precision(.fractionLength(0...1)))
}

extension Settings {
  func hostQueries(_ target: SourceTarget) -> [HostQuery] {
    switch page {
    case .agents: [HostQuery("fox.agents"), HostQuery("savedSkills.list")]
    case .tools: [HostQuery("tools.list"), HostQuery("tools.agentMcpServers"), HostQuery("foxdb.status")]
    case .learning: [HostQuery("skillLearning.view")]
    case .localModels, .decisionEngine: [HostQuery("decisionEngine.status")]
    case .permissions: [HostQuery("computerControl.status")]
    case .computers: [HostQuery("subscribeAuthAccess"), HostQuery("pairing.subscribe"), HostQuery("pairing.memory.subscribe")]
    case .about: [HostQuery("subscribeAuthAccess")]
    case .access: [HostQuery("subscribeAuthAccess"), HostQuery("guestShare.list")]
    case .archived: [HostQuery("orchestration.getArchivedShellSnapshot",
      ["compactShell": .bool(false), "compactIds": .bool(false)])]
    case .scheduling: [HostQuery("scheduledTasks.subscribe")]
    case .maintenance: [HostQuery("server.getStorageCleanupReport")]
    case .diagnostics: [HostQuery("server.getProcessDiagnostics"), HostQuery("server.getResourceTelemetryHistory",
      ["windowMs": .number(300_000), "bucketMs": .number(30_000)])]
    case .voice: [HostQuery("voice.models")]
    default: []
    }
  }

  func buildHostPage(_ host: HostPage) {
    switch page {
    case .agents: providersPage(host)
    case .threads: agentDefaultsPage(host)
    case .tools: toolsPage(host)
    case .learning: learningPage(host)
    case .localModels: localModelsPage(host)
    case .decisionEngine: decisionEnginePage(host)
    case .permissions: computerControlPage(host)
    case .computers: environmentsPage(host)
    case .access: sharingPage(host)
    case .archived: archivedPage(host)
    case .about: aboutPage(host)
    case .browser: browserPage(host)
    case .scheduling: schedulesPage(host)
    case .worktrees: worktreesPage(host)
    case .secrets: secretsPage(host)
    case .maintenance: maintenancePage(host)
    case .labs: labsPage(host)
    case .diagnostics: diagnosticsPage(host)
    case .licenses: licensesPage(host)
    case .voice: voicePage(host)
    #if !FOX_STORE
      case .snapshots: snapshotsPage(host)
    #endif
    default: break
    }
  }

  // MARK: Agent defaults

  func agentDefaultsPage(_ host: HostPage) {
    let rows = host.rows, scope = host.scope
    let everywhere = scope.group == nil
    if everywhere {
      rows.section("New projects")
      if let root = host.config["newProjectsRoot"]?.string { rows.item("New projects go to", root) }
      host.text(setting: "addProjectBaseDirectory", "Add project opens in",
        "The folder where you start to look for a project. Leave empty for your home folder.", placeholder: "~/")
      scope.toggle("ghqCloneLayout", "Sort clones by website and owner",
        "Clones go to folders like github.com/owner/repo.")
    }
    rows.section("New chats")
    sourceModel(scope, key: "defaultModelSelection", title: "Model",
      description: everywhere ? "For new chats. A project can have its own."
        : "Model for new chats in this project.", agentsOnly: true, empty: "Automatic")
    sourceModel(scope, key: "fallbackModelSelection", title: "Model when the limit is reached",
      description: "For new chats when the usual model has nothing left.",
      agentsOnly: true, empty: "None")
    scope.choice("defaultRuntimeMode", "Permissions",
      everywhere ? "What agents may do in new chats. A project can have its own."
        : "Permissions for new chats in this project.",
      choices: (Self.permissionModes + [("Full access", "full-access")]).map { ($0.0, .string($0.1)) },
      default: .string(workspace.owner?.runsInTheAppSandbox == true ? "approval-required" : "full-access"))
    scope.workPlace(everywhere ? "For new chats. A project can have its own choice."
      : "Where new chats in this project start.")
    if everywhere { snoozeRows(host) }
    rows.section("Usage limits")
    let old = scope.values("autoResumeLimitedThreads", default: .bool(false)).first == .bool(true)
    scope.choice("atUsageLimit", "At a limit", "",
      choices: [("Ask", .string("ask")), ("Continue with another agent", .string("continue")), ("Wait", .string("wait"))],
      default: .string(old ? "wait" : "ask"), width: 224)
    if everywhere {
      rows.section("Agent groups")
      sourceModel(scope, key: "swarmWorkerModelSelection", title: "Swarm workers",
        description: "For workers without a model of their own.",
        agentsOnly: true, empty: "Automatic")
      if host.environments.count > 1 {
        scope.choice("swarmRunOn", "Run workers on",
          "Automatic takes the computer with the most room. Your choice also beats what an agent asks for.",
          choices: [("Automatic", .null)] + zip(distinctDisplayNames(host.environments.map(\.label)), host.environments)
            .map { ($0.0, .string($0.1.id)) },
          default: .null)
      }
      scope.toggle("swarmTellClashes", "Tell both agents about clashes automatically", "")
      scope.toggle("acceptRemoteSwarmWorkers", "Accept workers from paired computers",
        "Every linked computer may start workers here.")
      host.number(setting: "swarmWorkerLimit", "Agents working at once",
        "On this computer. Other tasks wait.",
        range: 1...64, default: 16)
      host.number(setting: "swarmDepthLimit", "Levels of agents in a group",
        "1: only the leading agent starts workers. 2: workers may too.", range: 1...4, default: 2)
    }
    rows.section("Done by itself")
    scope.toggle("sidebarAutoSettleOnMerge", "Merged chats are done",
      "When its pull request is merged. Closing it always marks the chat as done.", default: true)
    let days = scope.values("sidebarAutoSettleAfterDays", default: .null)
    let reason = scope.reason("sidebarAutoSettleAfterDays")
    host.toggle("Quiet chats are done", "After some days without activity.",
      on: days.first?.number != nil, enabled: reason == nil, status: reason) {
      scope.save("sidebarAutoSettleAfterDays", $0 ? .number(7) : .null)
    }
    if days.contains(where: { $0.number != nil }) {
      host.number(setting: "sidebarAutoSettleAfterDays", "Quiet days before a chat is done",
        "Any new activity brings a chat back.", range: 1...90, default: 7)
    }
    scope.toggle("sidebarAutoSettleKeepPullRequests", "Keep chats with an open pull request",
      "Until it is merged or closed.")
    rows.section("Text generation")
    sourceModel(scope, key: "textGenerationModelSelection", title: "Model for titles and short texts",
      description: "Commits and pull requests have their own choice under Git and issues.",
      agentsOnly: false, empty: "Automatic")
    scope.toggle("promptSuggestionsEnabled", "Suggest the next message",
      "In the empty message field after an answer. Not every provider can do it.", default: true)
    host.fold("Advanced", targets: ["Chat title instructions", "Show answers"]) {
      sourceInstructions(scope, key: "threadTitleInstructions", title: "Chat title instructions",
        description: "Extra wishes for chat titles.",
        example: "Keep titles to a few words. Lead with the main subject.")
      if everywhere {
        let turn = scope.values("responseStreamingMode", default: .string("paragraph")).first == .string("turn")
        scope.choice("responseStreamingMode", "Show answers",
          turn ? "Text appears once the agent finishes its turn."
            : "Each paragraph appears when it is complete.",
          choices: [("Wait for the full response", .string("turn")), ("Show finished paragraphs", .string("paragraph"))],
          default: .string("paragraph"), width: 224)
      }
    }
  }

  private func snoozeRows(_ host: HostPage) {
    let rows = host.rows, scope = host.scope
    let fallback: [JSONValue] = SidebarSnoozePreset.defaults.map { preset in
      preset.kind == "after"
        ? .object(["kind": .string("after"), "minutes": .number(Double(preset.minutes ?? 60))])
        : .object(["kind": .string("at"), "day": .string(preset.day ?? ""), "time": .string(preset.time ?? "")])
    }
    let all = scope.values("snoozePresets", default: .array(fallback))
    let presets = all.first?.elements ?? fallback
    let enabled = scope.reason("snoozePresets") == nil
    func save(_ value: [JSONValue]) { scope.save("snoozePresets", .array(value)) }
    rows.section("Snooze")
    let add = host.button("Add option", for: "snooze", enabled: enabled && presets.count < 8) {
      save(presets + [.object(["kind": .string("after"), "minutes": .number(30)])])
    }
    rows.item("Snooze options",
      "What the snooze menus offer. A weekday means the next one.",
      controls: [scope.reset("snoozePresets", "Snooze options", to: .array(fallback)), add].compactMap { $0 },
      status: all.contains { $0 != all.first } ? "Mixed" : scope.reason("snoozePresets"))
    let days = ["today", "tomorrow", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"]
    for (index, preset) in presets.enumerated() {
      func change(_ value: [String: JSONValue]) {
        var next = presets
        next[index] = .object(value)
        save(next)
      }
      let name = "option \(index + 1)"
      let after = preset["kind"]?.string == "after"
      var controls: [NSView] = [host.choice("When, \(name)",
        [("In", "after")] + days.map { ($0.capitalized, $0) }, selected: after ? "after" : preset["day"]?.string,
        width: 112, enabled: enabled) { value in
        change(value == "after" ? ["kind": .string("after"), "minutes": .number(60)]
          : ["kind": .string("at"), "day": .string(value), "time": .string(preset["time"]?.string ?? "09:00")])
      }]
      if after {
        let minutes = Int(preset["minutes"]?.number ?? 60)
        let unit = minutes.isMultiple(of: 1440) ? 1440 : minutes.isMultiple(of: 60) ? 60 : 1
        controls.append(host.number("Amount, \(name)", value: minutes / unit, range: 1...(525_600 / unit), enabled: enabled) {
          change(["kind": .string("after"), "minutes": .number(Double($0 * unit))])
        })
        controls.append(host.choice("Unit, \(name)", [("minutes", "1"), ("hours", "60"), ("days", "1440")],
          selected: String(unit), width: 104, enabled: enabled) { value in
          change(["kind": .string("after"), "minutes": .number(Double(min(525_600, minutes / unit * (Int(value) ?? 1))))])
        })
      } else {
        let field = host.field("Time, \(name)", value: preset["time"]?.string ?? "", placeholder: "09:00", width: 72,
          enabled: enabled) { change(["kind": .string("at"), "day": preset["day"] ?? .string("today"), "time": .string($0)]) }
        field.accepts = { $0.range(of: #"^([01]\d|2[0-3]):[0-5]\d$"#, options: .regularExpression) != nil }
        controls.append(field)
      }
      controls.append(host.button("Remove", for: name, enabled: enabled && presets.count > 1) {
        var next = presets
        next.remove(at: index)
        save(next)
      })
      let label = after ? NativeStrings.format("In %@", Self.duration(Int(preset["minutes"]?.number ?? 60)))
        : NativeStrings.format("%1$@ at %2$@", NativeStrings.text((preset["day"]?.string ?? "").capitalized), preset["time"]?.string ?? "")
      rows.item(label, controls: controls)
    }
  }

  static func duration(_ minutes: Int) -> String {
    let units = DateComponentsFormatter()
    var calendar = Calendar.current
    calendar.locale = NativeStrings.locale
    units.calendar = calendar
    units.unitsStyle = .full
    units.allowedUnits = minutes.isMultiple(of: 1440) ? .day : minutes.isMultiple(of: 60) ? .hour : .minute
    return units.string(from: TimeInterval(minutes * 60)) ?? ""
  }

  // MARK: Tools

  func toolsPage(_ host: HostPage) {
    let rows = host.rows
    let editable = host.can("providers:manage")
    let listed = host.answer("tools.list")
    let servers = listed?["mcpServers"]?.elements ?? []
    let own = servers.filter { $0["definedBy"]?.string == "settings" }
    toolFailureRows(host, editable: editable)
    projectToolRows(host, editable: editable)
    rows.section("MCP servers", headerAction: host.button("Add server", for: "MCP", enabled: editable) { [weak self] in
      self?.editTool(host)
    })
    if listed == nil {
      if let reason = host.failure("tools.list") { host.unavailable("Couldn't check your MCP servers", reason) }
      else { rows.item("Checking your MCP servers…") }
    } else if own.isEmpty {
      rows.item("No MCP servers", "Add one here, or from the servers your agents use below.")
    }
    let configured = host.settings["mcpServers"]?.fields ?? [:]
    for server in own {
      let name = server["name"]?.string ?? ""
      let on = server["enabled"]?.bool != false
      var controls: [NSView] = [host.button("Remove", for: name, enabled: editable, destructive: true) {
        host.confirm(NativeStrings.format("Remove %@?", name), "New agent sessions will stop using this MCP server.", "Remove") {
          Self.removeTool(name, configured[name]?["transport"], project: nil, patch: ["mcpServers": .object([name: .null])], on: host)
        }
      }]
      if let config = configured[name] {
        controls.append(SettingsSwitch(name, on: on, enabled: editable) { value in
          var next = config.fields
          next["enabled"] = .bool(value)
          host.patch(["mcpServers": .object([name: .object(next)])])
        })
      }
      rows.item(name, server["summary"]?.string ?? "", controls: controls)
    }
    let found = host.answer("tools.agentMcpServers")
    let discovered = found?["servers"]?.elements ?? found?.elements ?? []
    let agents = Array(Set(discovered.flatMap { $0["sources"]?.elements.compactMap { $0["agent"]?.string } ?? [] })).sorted()
    let source = hostState.toolSource.flatMap { agents.contains($0) ? $0 : nil }
    rows.section("Found in your agents", subtitle: "Set up in the agents themselves. Add copies one to Fox; their files stay as they are.")
    if agents.count > 1 {
      rows.item("Show servers from", controls: [host.choice("Show servers from",
        [("All agents", "")] + agents.map { ($0, $0) }, selected: source ?? "") { [weak self] value in
        self?.hostState.toolSource = value.isEmpty ? nil : value
        self?.redrawHostPage()
      }])
    }
    if found == nil {
      if let reason = host.failure("tools.agentMcpServers") { host.unavailable("Couldn't read your agents' configs", reason) }
      else { rows.item("Reading your agents' configs…") }
    } else if discovered.isEmpty {
      rows.item("No MCP servers found",
        "None of Claude, Codex, Grok Build, GitHub Copilot, Kiro, Antigravity or fx names one in its config.")
    }
    for server in discovered {
      let origins = server["sources"]?.elements ?? []
      guard source == nil || origins.contains(where: { $0["agent"]?.string == source }) else { continue }
      let name = server["name"]?.string ?? ""
      let already = servers.contains { $0["name"]?.string == name }
      let unsupported = server["unsupported"].map { $0 != .null } ?? false
      var controls: [NSView] = []
      if !already, !unsupported, let transport = server["transport"], transport["type"] != nil {
        controls.append(host.button("Add", for: name + " to Fox", enabled: editable) {
          host.patch(["mcpServers": .object([name: .object(["enabled": .bool(true), "transport": transport])])])
        })
      }
      let off = host.settings["disabledAgentMcpServers"]?.elements ?? []
      let isOff = off.contains(.string(name))
      if isOff {
        controls.append(host.button("Turn on", for: name, enabled: host.can()) {
          host.patch(host.config["environment"]?["capabilities"]?["agentMcpServerUpdates"]?.bool == true
            ? ["setAgentMcpServerOff": .object(["name": .string(name), "off": .bool(false)])]
            : ["disabledAgentMcpServers": .array(off.filter { $0 != .string(name) })])
        })
      }
      rows.item(name, origins.compactMap { $0["agent"]?.string }.joined(separator: ", "), controls: controls,
        status: isOff ? "Off for agents in Fox." : already ? "Already in Fox." : unsupported ? "Uses SSE, which Fox doesn't support." : nil)
    }
    if let status = host.answer("foxdb.status") {
      let selection = status["selection"]
      if selection?["source"]?.string != "none", status["fox"]?.bool == true || selection != nil {
        rows.section("FoxDB")
        rows.item(selection?["store"]?.string == "separate" ? "Fox keeps its own memory" : "Shared with the FoxDB on this computer",
          status["storePath"]?.string ?? "")
      }
    }
    toolApprovalRows(host)
  }

  private func editTool(_ host: HostPage) {
    guard let window else { return }
    let form = SettingsForm(workspace.s, title: "Add server", language: workspace.p.language)
    let name = form.field("Name")
    let kind = Choice("Type", ["HTTP server", "Command server"], "HTTP server") { _ in }
    form.add("Type", kind, height: 28)
    let target = form.field("URL or command")
    let arguments = form.multiline("Arguments, one per line")
    form.note("Fox runs a command on the connected computer when an agent uses the server.")
    form.present(on: window) {
      let title = name.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
      guard title.range(of: #"^[a-z][a-z0-9_-]*$"#, options: .regularExpression) != nil, title.count <= 48,
        title != "t3-code", title != "t3-code-direct"
      else { return "Start the name with a lowercase letter. Use up to 48 letters, numbers, hyphens or underscores." }
      guard host.settings["mcpServers"]?[title] == nil else { return "Fox already has a server with this name." }
      let input = target.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
      let transport: [String: JSONValue]
      if kind.indexOfSelectedItem == 0 {
        guard let parts = URLComponents(string: input), let url = parts.url, parts.host?.isEmpty == false,
          ["http", "https"].contains(parts.scheme?.lowercased()), parts.user == nil, parts.password == nil,
          parts.query == nil, parts.fragment == nil
        else { return "Enter an HTTP or HTTPS server URL without credentials, a query or a fragment." }
        transport = ["type": .string("http"), "url": .string(url.absoluteString)]
      } else {
        guard !input.isEmpty else { return "Enter the command Fox should run." }
        let values = arguments.string.split(separator: "\n").map { JSONValue.string(String($0)) }
        transport = ["type": .string("stdio"), "command": .string(input), "args": .array(values)]
      }
      host.patch(["mcpServers": .object([title: .object(["enabled": .bool(true), "transport": .object(transport)])])])
      return nil
    }
  }

  // MARK: Learning

  func learningPage(_ host: HostPage) {
    let rows = host.rows
    let view = host.answer("skillLearning.view")
    let mode = view?["mode"]?.string ?? "off"
    let editable = host.can() && view != nil
    func act(_ action: String, _ id: String = "0") {
      host.call("skillLearning.act", ["id": .string(id), "action": .string(action)])
    }
    rows.section("")
    host.toggle("Learning and getting better", on: mode != "off", enabled: editable) {
      host.call("skillLearning.setMode", ["mode": .string($0 ? "ask" : "off")])
    }
    guard let view else {
      if let reason = host.failure("skillLearning.view") { host.unavailable("Fox could not load this page.", reason) }
      return
    }
    let page = LearningPage(view)
    if page.shown.isEmpty {
      rows.item(mode == "off" ? "Turn this on, and Fox suggests a rule here when a check fails. Nothing changes without you."
        : "When a check fails, Fox suggests a rule here and waits for you.")
    }
    func show(_ groups: [LearningPage.Group]) {
      for group in groups {
        rows.section(group.title)
        for row in group.rows {
          var controls: [NSView] = []
          if let thread = row.thread {
            controls.append(host.button("Open its chat", for: row.text) { [weak self] in
              guard let self else { return }
              workspace.open(windowID(thread, on: host.target))
              window?.close()
            })
          }
          controls += row.acts.reversed().map { item in
            host.button(item.label, for: row.text, enabled: editable && !item.disabled) { act(item.action, row.id) }
          }
          rows.item(row.text, details: row.lines, controls: controls, multilineTitle: true)
        }
      }
    }
    show(page.shown)
    guard mode != "off" || !page.advanced.isEmpty else { return }
    rows.section("", gapAfter: 12)
    host.fold("Advanced", targets: ["Test skill changes", "Local model"]) {
      if mode != "off", let tests = view["tests"], tests != .null {
        rows.item(page.pastTasks ?? "")
        let local = view["localModel"]?.string
        rows.item("Local model", local ?? "No local model found")
        let allowed = tests["allowed"]?.bool == true
        func number(_ key: String) -> Int { Int(tests[key]?.number ?? 0) }
        let runs = String(number("runsPerWeek")), minutes = String(number("minutesPerRun"))
        host.toggle("Test skill changes",
          allowed ? NativeStrings.format("%1$@ of %2$@ runs used this week, %3$@ minutes each at most.", String(number("usedThisWeek")), runs, minutes)
            : NativeStrings.format(tests["local"]?.bool == true ? "Uses the local model: at most %1$@ runs a week, %2$@ minutes each."
              : "Uses your Codex subscription: at most %1$@ runs a week, %2$@ minutes each.", runs, minutes),
          on: allowed, enabled: editable) { act($0 ? "allow-tests" : "stop-tests") }
        if let on = tests["local"]?.bool {
          host.toggle("Test with the local model",
            local.map { NativeStrings.format("Runs Codex with %@, not your subscription.", $0) } ?? "No local model found",
            on: on, enabled: editable && (on || local != nil)) { act($0 ? "test-locally" : "test-with-codex") }
        }
        host.toggle("Start tests without asking", "Every change still waits for you.", on: mode == "automatic",
          enabled: editable && (allowed || mode == "automatic")) {
          host.call("skillLearning.setMode", ["mode": .string($0 ? "automatic" : "ask")])
        }
        let writer = tests["improveWriter"]?.bool == true
        host.toggle("Improve how Fox writes changes", "Needs far more past tasks than most people have.", on: writer,
          enabled: editable && (allowed || writer)) { act($0 ? "improve-writer" : "leave-writer") }
      }
      show(page.advanced)
    }
  }

  // MARK: Local models and decision engine

  func localModelsPage(_ host: HostPage) {
    let rows = host.rows
    guard let status = host.answer("decisionEngine.status") else {
      rows.section("Local models")
      if let reason = host.failure("decisionEngine.status") { host.unavailable("Could not load local models.", reason) }
      else { rows.item("Checking this computer…") }
      return
    }
    let hardware = status["hardware"] ?? .null
    let mac = hardware["platform"]?.string == "apple-silicon"
    let memory = hardware["memoryBytes"]?.number
    let runner = status["runner"]?.string ?? "missing"
    let models = (status["models"]?.elements ?? []).filter { $0["entry"]?["ready"]?.bool == true }
    let order = ["fits": 0, "tight": 1, "does-not-fit": 2]
    let sorted = models.enumerated().sorted {
      let left = order[$0.element["fit"]?["rating"]?.string ?? ""] ?? 2
      let right = order[$1.element["fit"]?["rating"]?.string ?? ""] ?? 2
      return left == right ? $0.offset < $1.offset : left < right
    }.map(\.element)
    let fits = sorted.filter { $0["fit"]?["rating"]?.string != "does-not-fit" }
    let large = sorted.filter { $0["fit"]?["rating"]?.string == "does-not-fit" }
    let unavailable = hardware["platform"]?.string == "unsupported" || memory == nil
    var parts = [hardware["chip"]?.string ?? (mac ? "Apple silicon" : nil), hardware["gpuName"]?.string]
    if let memory, let free = hardware["freeMemoryBytes"]?.number {
      parts.append(NativeStrings.format("%1$@ of %2$@ GB graphics memory free", settingsGigabytes(free), settingsGigabytes(memory)))
    }
    if let shown = hardware["systemMemoryBytes"]?.number ?? memory { parts.append(NativeStrings.format("%@ GB memory", settingsGigabytes(shown))) }
    if let disk = hardware["diskBytes"]?.number { parts.append(NativeStrings.format("%@ GB free", settingsGigabytes(disk))) }
    let detail = parts.compactMap { $0 }.joined(separator: " · ")
    rows.section("")
    rows.item("This computer", detail.isEmpty ? "Hardware details unavailable" : detail,
      details: [unavailable ? large.first?["fit"]?["reason"]?.string : nil,
        mac && runner == "missing" ? "This copy of Fox does not include the local model runner." : nil].compactMap { $0 },
      status: status["trialRunning"]?.bool == true ? "Trial running…" : status["trialError"]?.string)
    let groups = [("Small choices", fits.filter { $0["entry"]?["id"]?.string != LocalModelRow.textModel }),
      ("Titles and commit messages", fits.filter { $0["entry"]?["id"]?.string == LocalModelRow.textModel })]
    for (title, models) in groups where !models.isEmpty {
      rows.section(title)
      for model in models { localModel(host, status, model) }
    }
    if !large.isEmpty {
      rows.section("", gapAfter: 12)
      host.fold(unavailable ? "Unavailable" : "Needs a larger computer", id: "larger") {
        for model in large { localModel(host, status, model) }
      }
    }
    rows.section("")
    host.fold("Advanced") {
      let labels = ["missing": "The program that runs local models is missing", "stopped": "The local model is not running",
        "starting": "Runner starting", "running": "Runner running",
        "low-memory": "Runner stopped due to low memory", "failed": "Runner failed"]
      rows.item("Path to llama-server", runner == "missing" && mac ? "" : labels[runner] ?? "",
        controls: [host.field("Path to llama-server on this computer",
          value: status["settings"]?["programPath"]?.string ?? "", width: 280, enabled: manages(host, status)) {
          host.call("decisionEngine.action", ["action": .string("program"), "programPath": $0.isEmpty ? .null : .string($0)])
        }])
    }
    let states = models.compactMap { $0["download"]?["state"]?.string }
    hostState.polls = states.contains("downloading") || states.contains("checking")
      || status["trialRunning"]?.bool == true || runner == "starting"
  }

  private func manages(_ host: HostPage, _ status: JSONValue) -> Bool {
    status["canManage"]?.bool == true && host.can()
  }

  private func localModel(_ host: HostPage, _ status: JSONValue, _ model: JSONValue) {
    let row = LocalModelRow(status: status, model: model)
    let enabled = manages(host, status)
    func send(_ action: String) {
      host.call("decisionEngine.action", ["action": .string(action), "modelId": .string(row.id)])
    }
    var controls: [NSView] = []
    if row.canRemove {
      controls.append(host.button("Remove", for: row.name, enabled: enabled && !row.inUse, destructive: true) {
        host.confirm(NativeStrings.format("Remove %@?", row.name), "You can download it again.", "Remove") { send("remove") }
      })
    }
    if row.canTryAgain {
      controls.append(host.button(row.tryLabel, for: row.name, enabled: enabled && row.canTry) { send("try") })
    }
    if let button = row.button {
      controls.append(host.button(button.title, for: row.name, enabled: button.action == "providers" || enabled && button.enabled) { [weak self] in
        switch button.action {
        case "providers": self?.select(.agents)
        case "enabled": host.call("decisionEngine.action", ["action": .string("enabled"), "enabled": .bool(true)])
        case "select": host.call("decisionEngine.action", ["action": .string("select"),
          "modelId": .string(row.id), "force": .bool(!row.better)])
        default: send(button.action)
        }
      })
    }
    host.rows.item(row.name, row.purpose, details: row.lines, controls: controls, status: row.status)
  }

  func decisionEnginePage(_ host: HostPage) {
    let rows = host.rows
    rows.section("Decision engine")
    let answer = host.answer("decisionEngine.status")
    if answer == nil, let reason = host.failure("decisionEngine.status") {
      host.unavailable("Could not load decision engine settings.", reason)
      return
    }
    let status = answer ?? .null
    let settings = status["settings"] ?? .null
    let enabled = manages(host, status)
    let trials = status["trials"]?.elements ?? []
    let running = status["trialRunning"]?.bool == true
    host.toggle("Use local model decisions", answer == nil || running || !trials.isEmpty ? "" : "No trials yet.",
      on: settings["enabled"]?.bool == true, enabled: enabled,
      status: running ? "Trial running…" : status["trialError"]?.string) {
      host.call("decisionEngine.action", ["action": .string("enabled"), "enabled": .bool($0)])
    }
    hostState.polls = running
    let latest = trials.max { ($0["at"]?.number ?? 0) < ($1["at"]?.number ?? 0) }
    let chosen = settings["modelId"]?.string
    let visible = trials.filter { $0["modelId"]?.string == chosen ?? latest?["modelId"]?.string }
    let kinds = [
      ("worker-question", "Worker questions", "A worker with a hidden question shows up under Needs you."),
      ("lesson-relevance", "Lesson relevance", "Offers the agent a saved lesson that fits, when a chat starts."),
      ("check-focus", "Check focus", "The checks most likely to matter come first."),
    ]
    rows.section("Decision kinds")
    for (kind, title, detail) in kinds {
      let mode = settings["kinds"]?[kind]?.string ?? "auto"
      let trial = visible.first { $0["kind"]?.string == kind }
      let decided = chosen == nil ? nil : trial
      let on = mode == "on" || mode == "auto" && decided?["enabledByTrial"]?.bool == true
      var lines: [String] = []
      if mode == "auto", decided != nil { lines.append(on ? "Turned on by the trial" : "Left off by the trial") }
      if let trial {
        let model = status["models"]?.elements.first { $0["entry"]?["id"] == trial["modelId"] }?["entry"]?["name"]?.string
          ?? "the model"
        lines += DecisionTrialText.lines(trial, model: model,
          expanded: hostState.open.contains("trial|" + kind))
      }
      var controls: [NSView] = []
      if trial != nil {
        controls.append(host.button("Trial details", for: title) { [weak self] in
          if self?.hostState.open.remove("trial|" + kind) == nil { self?.hostState.open.insert("trial|" + kind) }
          self?.redrawHostPage()
        })
      }
      func set(_ mode: String) {
        host.call("decisionEngine.action", ["action": .string("kind"), "kind": .string(kind), "mode": .string(mode)])
      }
      if mode != "auto" { controls.append(host.button("Use trial result", for: title, enabled: enabled) { set("auto") }) }
      controls.append(SettingsSwitch(title, on: on, enabled: enabled) { set($0 ? "on" : "off") })
      rows.item(title, detail, details: lines, controls: controls)
    }
    rows.section("")
    host.fold("Recent decisions") {
      let recent = status["recent"]?.elements ?? []
      if recent.isEmpty { rows.item("No decisions yet.") }
      for item in recent {
        let by = item["by"]?.string
        let sure = Int(((item["confidence"]?.number ?? 0) * 100).rounded())
        rows.item(kinds.first { $0.0 == item["kind"]?.string }?.1 ?? "",
          by == "rules" ? "Rules were enough" : by == "model" ? NativeStrings.format("Model, %@ percent sure", String(sure)) : "Unsure, left as it was")
      }
    }
  }
}

@MainActor
struct LocalModelRow {
  static let textModel = "qwen3.5-4b"
  let id, name, purpose, tryLabel: String
  let lines: [String]
  let status: String?
  let button: (title: String, action: String, enabled: Bool)?
  let canRemove, canTry, canTryAgain, inUse, better: Bool

  init(status all: JSONValue, model: JSONValue) {
    let entry = model["entry"] ?? .null, fit = model["fit"] ?? .null, download = model["download"] ?? .null
    let id = entry["id"]?.string ?? ""
    self.id = id
    name = entry["name"]?.string ?? id
    let text = id == Self.textModel
    let mac = all["hardware"]?["platform"]?.string == "apple-silicon"
    let state = download["state"]?.string ?? "not-installed"
    let installed = state == "installed", busy = state == "downloading" || state == "checking"
    let done = download["downloadedBytes"]?.number ?? 0, total = download["totalBytes"]?.number ?? 0
    let partial = done > 0 && !installed
    let compatible = fit["compatible"]?.bool == true
    let runner = all["runner"]?.string ?? "missing"
    let kinds = all["settings"]?["kinds"]?.fields ?? [:]
    let trials = (all["trials"]?.elements ?? []).filter { $0["modelId"]?.string == id }
    better = trials.contains { $0["enabledByTrial"]?.bool == true }
    let hasKind = kinds.contains { kind, mode in
      mode == .string("on") || mode == .string("auto") && trials.contains {
        $0["kind"]?.string == kind && $0["enabledByTrial"]?.bool == true
      }
    }
    let selected = all["settings"]?["modelId"]?.string == id
    let active = selected && all["settings"]?["enabled"]?.bool == true && hasKind
    let othersBusy = (all["models"]?.elements ?? []).contains {
      ["downloading", "checking"].contains($0["download"]?["state"]?.string)
    }
    canTry = compatible && runner != "missing" && all["trialRunning"]?.bool != true
    tryLabel = mac ? "Try on this Mac" : "Try on this computer"
    canRemove = !busy && (installed || partial)
    canTryAgain = installed && !text && !trials.isEmpty
    inUse = download["inUse"]?.bool == true
    purpose = text ? "Writes chat titles, commit messages and pull requests on this computer."
      : "Finds questions of workers, fitting lessons and the checks that matter."
    if state == "downloading" { button = ("Pause", "cancel", true) }
    else if state == "checking" { button = nil }
    else if installed, runner != "missing" {
      if text { button = ("Providers", "providers", true) }
      else if trials.isEmpty, !active { button = (tryLabel, "try", canTry) }
      else if active { button = ("Turn off", "model-off", true) }
      else { button = ("Turn on", selected && hasKind ? "enabled" : "select", canTry) }
    } else if installed, mac { button = nil }
    else {
      button = (state == "paused" || state == "failed" && partial ? "Resume" : "Download", "download", compatible && !othersBusy)
    }
    let size = (entry["files"]?.elements ?? []).reduce(0) { $0 + ($1["bytes"]?.number ?? 0) }
    let license = entry["license"]?.string ?? ""
    var lines = [settingsGigabytes(size) + " GB · " + (license.lowercased() == "apache-2.0" ? "Apache 2.0" : license)]
    let extra = mac ? 0 : all["runnerDownloadBytes"]?.number ?? 0
    if extra > 0, compatible, !busy {
      lines.append(NativeStrings.format("%@ GB to download", settingsGigabytes(max(0, total - done) + extra)))
    }
    if let reason = fit["reason"]?.string { lines.append(reason) }
    if installed, text {
      lines.append("Choose On this computer under Settings → Providers for each text job you want it to handle.")
    }
    if installed, !trials.isEmpty {
      lines.append(better ? "Better than the rules on this computer"
        : active ? "Not better, turned on manually" : "Not better, left off")
    }
    self.lines = lines
    status = download["error"]?.string ?? (state == "downloading"
      ? NativeStrings.format("%@ percent downloaded", String(total > 0 ? min(100, Int(done / total * 100)) : 0)) : state == "checking" ? "Checking the file" : nil)
  }
}

enum DecisionTrialText {
  @MainActor static func lines(_ trial: JSONValue, model: String, expanded: Bool) -> [String] {
    func number(_ score: JSONValue?, _ key: String) -> Int { Int(score?[key]?.number ?? 0) }
    func total(_ score: JSONValue?) -> Int { number(score, "right") + number(score, "wrong") }
    let held = trial["heldOut"]
    func sum(_ key: String) -> String {
      NativeStrings.format("%1$@ of %2$@", String(number(trial[key], "right") + number(held?[key], "right")), String(total(trial[key]) + total(held?[key])))
    }
    var lines = [NativeStrings.format("With rules: %1$@. With %2$@: %3$@.", sum("rules"), model, sum("model"))]
    guard expanded else { return lines }
    for (title, source) in [(NativeStrings.text("First set"), Optional(trial)), (NativeStrings.text("Independent set"), held)] {
      for (name, score) in [(NativeStrings.text("rules"), source?["rules"]), (model, source?["model"])] {
        lines.append(NativeStrings.format("%1$@, with %2$@: %3$@ of %4$@. %5$@ wrong, %6$@ unsure, %7$@ harmful", title, name,
          String(number(score, "right")), String(total(score)), String(number(score, "wrong")),
          String(number(score, "unsure")), String(number(score, "harmful"))))
      }
      lines.append(NativeStrings.format("%1$@ model calls, %2$@ ms median", String(number(source?["model"], "modelCalls")), String(number(source?["model"], "medianMs"))))
    }
    return lines
  }
}
