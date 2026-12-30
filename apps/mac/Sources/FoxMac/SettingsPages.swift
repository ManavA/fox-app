#if !FOX_STORE
  import AppKit
  import FoxKit

  @MainActor
  final class SettingsRows: NSScrollView {
    private let body = Surface()
    private let stack = NSStackView()
    private let style: Style

    init(_ style: Style) {
      self.style = style
      super.init(frame: .zero)
      drawsBackground = false
      hasVerticalScroller = true
      autohidesScrollers = true
      documentView = body
      stack.orientation = .vertical
      stack.alignment = .leading
      stack.spacing = 9
      stack.translatesAutoresizingMaskIntoConstraints = false
      body.addSubview(stack)
      NSLayoutConstraint.activate([
        stack.leadingAnchor.constraint(equalTo: body.leadingAnchor, constant: 2),
        stack.trailingAnchor.constraint(equalTo: body.trailingAnchor, constant: -6),
        stack.topAnchor.constraint(equalTo: body.topAnchor, constant: 3),
      ])
    }
    required init?(coder: NSCoder) { fatalError() }

    override func layout() {
      super.layout()
      fit()
    }

    private func fit() {
      let width = contentSize.width
      body.setFrameSize(NSSize(width: width, height: body.frame.height))
      body.layoutSubtreeIfNeeded()
      body.setFrameSize(NSSize(width: width, height: stack.fittingSize.height + 8))
    }

    func clear() {
      for view in stack.arrangedSubviews {
        stack.removeArrangedSubview(view)
        view.removeFromSuperview()
      }
    }

    func text(_ value: String, heading: Bool = false) {
      let field = NSTextField(wrappingLabelWithString: value)
      field.font = style.font(heading ? 0 : -1, heading ? .semibold : .regular)
      field.textColor = heading ? style.text : style.muted
      field.maximumNumberOfLines = 0
      field.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
      field.isSelectable = true
      if heading, let previous = stack.arrangedSubviews.last {
        stack.setCustomSpacing(17, after: previous)
      }
      control(field)
    }

    func control(_ view: NSView) {
      stack.addArrangedSubview(view)
      view.widthAnchor.constraint(lessThanOrEqualTo: stack.widthAnchor).isActive = true
      needsLayout = true
    }

    func picker(_ title: String, _ choice: Choice) {
      let row = NSStackView(views: [style.label(title, -1), choice])
      row.spacing = 12
      row.distribution = .fill
      choice.widthAnchor.constraint(equalToConstant: 232).isActive = true
      control(row)
      row.widthAnchor.constraint(equalTo: stack.widthAnchor).isActive = true
    }

    func button(_ title: String, _ run: @escaping () -> Void) {
      let button = style.button(title, nil, run)
      button.isBordered = true
      control(button)
    }

    func toggle(_ title: String, on: Bool, change: @escaping (Bool) -> Void) {
      let button = ActionButton(checkboxWithTitle: title, target: nil, action: nil)
      button.state = on ? .on : .off
      button.target = button
      button.action = #selector(ActionButton.invoke)
      button.run = { [weak button] in
        guard let button else { return }
        change(button.state == .on)
        button.state = on ? .on : .off
      }
      control(button)
    }
  }

  extension Settings {
    func showHostPage() {
      let rows = SettingsRows(workspace.s)
      addSubview(rows)
      if page == .about {
        let version =
          Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String
        rows.text(version.map { "Fox \($0)" } ?? "Fox development build", heading: true)
        if workspace.connected, let server = workspace.status.toolTip { rows.text(server) }
        if let build = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String {
          rows.text("Build " + build)
        }
        return
      }
      if page == .sharing {
        rows.text("Session permissions", heading: true)
        rows.text(
          workspace.permissions.isEmpty
            ? "No permissions reported." : workspace.permissions.sorted().joined(separator: ", "))
      }
      guard workspace.connected, let server = workspace.server as? RemoteServer else {
        rows.text("Connect to an environment to view these settings.")
        return
      }
      rows.text("Loading…")
      let section = page
      let generation = hostGeneration
      hostTask = Task { [weak self, weak rows] in
        guard let self, let rows else { return }
        do {
          switch section {
          case .maintenance:
            async let database = server.settingsDatabase()
            async let report = server.settingsCleanupReport()
            let data = try await (database, report)
            try Task.checkCancellation()
            maintenance(rows, server, database: data.0, report: data.1)
          case .learning:
            async let learning = server.settingsLearning()
            async let skills = server.settingsSkills()
            let data = try await (learning, skills)
            try Task.checkCancellation()
            learningPage(rows, server, learning: data.0, skills: data.1)
          case .sharing:
            let clients = try await server.settingsClients()
            let shared = try? await server.settingsSharedChats()
            try Task.checkCancellation()
            sharing(rows, server, clients: clients, chats: shared)
          case .environments:
            let computers = try await server.settingsComputers()
            let memory = try? await server.settingsMemory()
            try Task.checkCancellation()
            environments(rows, server, computers: computers, memory: memory)
          case .tools:
            async let tools = server.settingsTools()
            async let discovered = server.settingsAgentTools()
            let configured = try await tools
            let agents = try? await discovered
            try Task.checkCancellation()
            toolsPage(rows, server, configured: configured, discovered: agents)
          default: break
          }
        } catch {
          guard !Task.isCancelled, hostGeneration == generation else { return }
          rows.clear()
          rows.text("Fox could not load these settings. Check your connection and access.")
          rows.button("Retry") { [weak self] in self?.render() }
        }
      }
    }

    func toolsPage(
      _ rows: SettingsRows, _ server: RemoteServer,
      configured: SettingsTools, discovered: [SettingsAgentTool]?
    ) {
      rows.clear()
      rows.text("MCP servers", heading: true)
      rows.button("Add HTTP server…") { [weak self, weak rows] in
        guard let self, let rows else { return }
        editTool(rows, server, http: true)
      }
      rows.button("Add command server…") { [weak self, weak rows] in
        guard let self, let rows else { return }
        editTool(rows, server, http: false)
      }
      if configured.mcpServers.isEmpty { rows.text("No configured MCP servers.") }
      for tool in configured.mcpServers {
        rows.text(tool.name + (tool.enabled ? " · On" : " · Off"))
        if tool.definedBy == "settings" {
          rows.button("Remove \(tool.name)…") { [weak self, weak rows] in
            guard let self, let rows else { return }
            confirm(
              "Remove \(tool.name)?",
              message: "New agent sessions will stop using this MCP server.", action: "Remove"
            ) {
              self.hostAction(rows) { try await server.settingsRemoveTool(tool.name) }
            }
          }
        }
      }
      rows.text("Agent MCP servers", heading: true)
      if let discovered {
        if discovered.isEmpty { rows.text("No MCP servers found in agent configurations.") }
        for tool in discovered {
          let status =
            tool.unsupported != nil
            ? " · Unsupported transport"
            : tool.sources.allSatisfy({ $0.disabled == true }) ? " · Off" : ""
          rows.text(tool.name + status)
        }
      } else {
        rows.text("Agent configurations are unavailable on this connection.")
      }
      rows.text("Skills", heading: true)
      if configured.skills.isEmpty { rows.text("No skills available.") }
      for skill in configured.skills {
        rows.text(skill.name + (skill.enabled ? " · On" : " · Off"))
        if let description = skill.description { rows.text(description) }
      }
      rows.button("Refresh") { [weak self] in self?.render() }
    }

    func maintenance(
      _ rows: SettingsRows, _ server: RemoteServer, database: SettingsStorage?,
      report: SettingsCleanup?
    ) {
      rows.clear()
      if let database {
        rows.text("Database", heading: true)
        rows.text(
          bytes(database.databaseBytes) + " used. " + bytes(database.reclaimableBytes)
            + " reclaimable.")
      }
      rows.text("Storage cleanup", heading: true)
      if let report {
        rows.text(
          "Last cleanup removed \(report.counts.removed) items and freed \(bytes(report.bytesFreed))."
        )
        if report.counts.failed > 0 {
          rows.text("\(report.counts.failed) items could not be cleaned up.")
        }
      } else {
        rows.text("No cleanup recorded.")
      }
      rows.button("Clean up now…") { [weak self, weak rows] in
        guard let self, let rows else { return }
        confirm(
          "Clean up storage?", message: "Fox applies the retention rules on this environment.",
          action: "Clean Up"
        ) {
          self.hostAction(rows) { _ = try await server.settingsRunCleanup() }
        }
      }
    }

    private func bytes(_ count: Int64) -> String {
      ByteCountFormatter.string(fromByteCount: count, countStyle: .file)
    }

    func learningPage(
      _ rows: SettingsRows, _ server: RemoteServer, learning: SettingsLearning,
      skills: [SettingsSkill]
    ) {
      rows.clear()
      let modes = [("Off", "off"), ("Ask first", "ask"), ("Automatic", "automatic")]
      let selection = modes.first { $0.1 == learning.mode }?.0 ?? ""
      rows.picker(
        "Improve skills",
        Choice("Improve skills", modes.map { $0.0 }, selection) { [weak self, weak rows] label in
          guard let self, let rows, let mode = modes.first(where: { $0.0 == label })?.1 else {
            return
          }
          hostAction(rows) { try await server.settingsLearningMode(mode) }
        })
      rows.text("Rule changes", heading: true)
      let entries = learning.entries.filter { $0.status != "dismissed" }
      if entries.isEmpty { rows.text("No rule changes yet.") }
      var seen = [String: Set<String>]()
      for entry in entries {
        rows.text(
          entry.name + " · " + entry.status.replacingOccurrences(of: "-", with: " ").capitalized)
        if let summary = entry.summary { rows.text(summary) }
        if let removed = entry.removed { rows.text("Before: " + removed) }
        if let added = entry.added { rows.text("After: " + added) }
        switch entry.status {
        case "ready", "waiting":
          ruleButton("Use it", "keep", entry.id, rows, server)
        case "kept":
          if seen[entry.projectId, default: []].insert(entry.name).inserted {
            ruleButton("Undo", "undo", entry.id, rows, server)
          }
        default: break
        }
      }
      if let lessons = learning.lessons, !lessons.isEmpty {
        rows.text("Learned rules", heading: true)
        for lesson in lessons {
          rows.text(lesson.project)
          rows.text(lesson.text)
          if lesson.on == true && !lesson.disabled {
            ruleButton("Turn off", "disable-lesson", lesson.id, rows, server)
          } else {
            ruleButton("Use rule", "use-lesson", lesson.id, rows, server)
          }
        }
      }
      rows.text("Saved skills", heading: true)
      rows.button("New skill…") { [weak self, weak rows] in
        guard let self, let rows else { return }
        editSkill(rows, server, skill: nil)
      }
      if skills.isEmpty { rows.text("No saved skills.") }
      for skill in skills {
        rows.text(skill.name, heading: true)
        rows.text(skill.description)
        rows.button("Edit \(skill.name)…") { [weak self, weak rows] in
          guard let self, let rows else { return }
          editSkill(rows, server, skill: skill)
        }
        rows.button("Remove \(skill.name)…") { [weak self, weak rows] in
          guard let self, let rows else { return }
          confirm(
            "Remove \(skill.name)?", message: "The skill will be removed from this environment.",
            action: "Remove"
          ) {
            self.hostAction(rows) { try await server.settingsRemoveSkill(skill) }
          }
        }
      }
    }

    private func ruleButton(
      _ title: String, _ action: String, _ id: String, _ rows: SettingsRows, _ server: RemoteServer
    ) {
      rows.button(title) { [weak self, weak rows] in
        guard let self, let rows else { return }
        hostAction(rows) { try await server.settingsLearningAction(action, id: id) }
      }
    }

    func sharing(
      _ rows: SettingsRows, _ server: RemoteServer,
      clients: [SettingsClient], chats: [SettingsSharedChat]?
    ) {
      rows.clear()
      rows.text("Session permissions", heading: true)
      rows.text(workspace.permissions.sorted().joined(separator: ", "))
      rows.text("Authorized clients", heading: true)
      if clients.isEmpty { rows.text("No authorized clients shown.") }
      for client in clients where client.pairedComputer != true {
        let name = client.client.label ?? client.client.os ?? client.client.deviceType.capitalized
        rows.text(
          name
            + (client.current
              ? " · This session" : client.connected ? " · Connected" : " · Offline"))
        guard !client.current else { continue }
        rows.button("Revoke \(name)…") { [weak self, weak rows] in
          guard let self, let rows else { return }
          confirm(
            "Revoke access for \(name)?", message: "The client will need to pair again.",
            action: "Revoke"
          ) {
            self.hostAction(rows) { try await server.revoke(sessionID: client.sessionId) }
          }
        }
      }
      rows.text("Shared chats", heading: true)
      guard let chats else {
        rows.text("Shared chats are unavailable on this connection.")
        return
      }
      if chats.isEmpty { rows.text("No active guest links.") }
      for chat in chats {
        rows.button(chat.title) { [weak self] in
          self?.workspace.open(chat.threadId)
          self?.window?.close()
        }
        if let guest = chat.guestName { rows.text(guest + " is a guest.") }
        rows.button("Stop sharing…") { [weak self, weak rows] in
          guard let self, let rows else { return }
          confirm(
            "Stop sharing this chat?", message: "The guest link will stop working.",
            action: "Stop Sharing"
          ) {
            self.hostAction(rows) { try await server.settingsStopSharing(chat) }
          }
        }
      }
    }

    func environments(
      _ rows: SettingsRows, _ server: RemoteServer, computers: SettingsComputers,
      memory: SettingsMemory?
    ) {
      rows.clear()
      rows.text("Paired computers", heading: true)
      if computers.computers.isEmpty { rows.text("No paired computers.") }
      for computer in computers.computers {
        let access = [("Memory", "memory"), ("Workers", "workers"), ("Full access", "full-access")]
        rows.text(
          [computer.label, computer.status?.capitalized].compactMap { $0 }.joined(separator: " · "))
        if let selected = access.first(where: { $0.1 == computer.access })?.0 {
          rows.picker(
            "Access for " + computer.label,
            Choice(
              "Access for " + computer.label, access.map { $0.0 }, selected
            ) { [weak self, weak rows] label in
              guard let self, let rows, let value = access.first(where: { $0.0 == label })?.1 else {
                return
              }
              if label == selected { return }
              confirm(
                "Change access for \(computer.label)?",
                message: "Allow \(label.lowercased()) access to this computer.",
                action: "Change Access"
              ) {
                self.hostAction(rows) {
                  try await server.settingsComputerAccess(computer.environmentId, access: value)
                }
              }
            })
        }
        rows.button("Remove \(computer.label)…") { [weak self, weak rows] in
          guard let self, let rows else { return }
          confirm(
            "Remove \(computer.label)?",
            message: "Work and memory will stop syncing with this computer.", action: "Remove"
          ) {
            self.hostAction(rows) {
              try await server.settingsRemoveComputer(computer.environmentId)
            }
          }
        }
      }
      pairing(rows, server, step: computers.step)
      rows.text("FoxDB memory sync", heading: true)
      guard let memory else {
        rows.text("Memory sync is unavailable on this connection.")
        return
      }
      if memory.problem != nil {
        rows.text("This environment cannot share memory right now.")
        return
      }
      rows.text("Paired computers with sharing enabled can change and delete shared project notes.")
      if memory.projects.isEmpty { rows.text("There are no projects on this computer.") }
      for project in memory.projects {
        rows.toggle(project.title, on: project.on) { [weak self, weak rows] enabled in
          guard let self, let rows else { return }
          hostAction(rows) {
            try await server.settingsSetMemory(project.projectId, enabled: enabled)
          }
        }
        if project.heldBack > 0 {
          rows.text("\(project.heldBack) private notes stay on this computer.")
        }
      }
      for computer in memory.computers {
        let label =
          computers.computers.first { $0.environmentId == computer.environmentId }?.label
          ?? "Paired computer"
        if computer.syncing {
          rows.text("\(label) is syncing.")
        } else {
          if computer.problem != nil { rows.text("Could not sync with \(label).") }
          rows.button("Sync with \(label)") { [weak self, weak rows] in
            guard let self, let rows else { return }
            hostAction(rows) { try await server.settingsSyncMemory(computer.environmentId) }
          }
        }
        for offer in computer.offers {
          let projects = memory.projects.map { ($0.title, $0.projectId) }
          rows.text("\(label) shares \(offer.label).")
          let choice = Choice(
            "Match \(offer.label) to a project", ["Choose project…"] + projects.map { $0.0 },
            "Choose project…"
          ) {
            [weak self, weak rows] title in
            let matches = projects.filter { $0.0 == title }
            guard let self, let rows, matches.count == 1, let id = matches.first?.1 else { return }
            hostAction(rows) { try await server.settingsConnectMemory(offer.key, to: id) }
          }
          rows.control(choice)
        }
      }
    }

    private func pairing(_ rows: SettingsRows, _ server: RemoteServer, step: SettingsComputers.Step)
    {
      switch step.step {
      case "code":
        if let code = step.code { rows.text("Pairing code: \(code)", heading: true) }
        rows.text("Enter this code and the address on the other computer.")
        for address in step.addresses ?? [] { rows.text(address) }
      case "confirm":
        if let other = step.other, let digits = step.digits {
          rows.text("Check the code on \(other.label): \(digits)", heading: true)
        }
        if step.replaces == true || step.linked == true {
          rows.text("This computer already has a connection with that identity.")
        }
        if step.confirmed == true || (step.showedCode == true && step.asked == nil) {
          rows.text("Waiting for the other computer.")
        } else {
          let labels = ["Memory", "Workers", "Full access"]
          let values = ["memory", "workers", "full-access"]
          let selected = step.asked.flatMap { values.firstIndex(of: $0) } ?? 0
          let access = Choice("Access for the other computer", labels, labels[selected]) { _ in }
          rows.control(access)
          rows.button("Confirm pairing…") { [weak self, weak rows, weak access] in
            guard let self, let rows, let access,
              values.indices.contains(access.indexOfSelectedItem)
            else { return }
            let index = access.indexOfSelectedItem
            confirm(
              "Pair with \(step.other?.label ?? "this computer")?",
              message:
                "Confirm the displayed code matches and grant \(labels[index].lowercased()) access.",
              action: "Pair"
            ) {
              self.hostAction(rows) {
                try await server.settingsConfirmPairing(access: values[index])
              }
            }
          }
        }
      default:
        rows.text("Pair another computer", heading: true)
        if step.step == "failed" {
          rows.text("Pairing failed. Check both computers and try again.")
        }
        if step.step == "paired" { rows.text("Computer paired.") }
        rows.button("Show pairing code") { [weak self, weak rows] in
          guard let self, let rows else { return }
          hostAction(rows) { try await server.settingsShowPairingCode() }
        }
        let address = NSTextField()
        address.placeholderString = "Computer address"
        address.setAccessibilityLabel("Computer address")
        rows.control(address)
        let code = NSSecureTextField()
        code.placeholderString = "Pairing code"
        code.setAccessibilityLabel("Pairing code")
        rows.control(code)
        rows.button("Join computer") { [weak self, weak rows, weak address, weak code] in
          guard let self, let rows, let address, let code else { return }
          let endpoint = address.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
          let value = code.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
          guard (1...64).contains(endpoint.count), (1...64).contains(value.count) else {
            rows.text("Enter a computer address and pairing code.")
            return
          }
          code.stringValue = ""
          hostAction(rows) { try await server.settingsJoinComputer(address: endpoint, code: value) }
        }
      }
      if step.step == "confirm" || step.step == "code" {
        rows.button("Cancel pairing") { [weak self, weak rows] in
          guard let self, let rows else { return }
          hostAction(rows) { try await server.settingsCancelPairing() }
        }
      }
      rows.button("Refresh computers") { [weak self] in self?.render() }
    }

    private func confirm(
      _ title: String, message: String, action: String, perform: @escaping () -> Void = {}
    ) {
      guard let window, workspace.live else { return }
      let alert = NSAlert()
      alert.messageText = title
      alert.informativeText = message
      alert.addButton(withTitle: action)
      if action != "Done" {
        alert.addButton(withTitle: "Cancel")
        alert.buttons[0].keyEquivalent = ""
        alert.buttons[1].keyEquivalent = "\u{1b}"
      }
      alert.beginSheetModal(for: window) { result in
        if result == .alertFirstButtonReturn { perform() }
      }
    }

    func hostAction(_ rows: SettingsRows, perform: @escaping () async throws -> Void) {
      let generation = hostGeneration
      rows.clear()
      rows.text("Saving…")
      Task { [weak self, weak rows] in
        do {
          try await perform()
          guard let self, hostGeneration == generation else { return }
          render()
        } catch {
          guard let self, let rows, hostGeneration == generation else { return }
          rows.clear()
          rows.text("Fox could not confirm the change. Refresh to check the current settings.")
          rows.button("Refresh") { [weak self] in self?.render() }
        }
      }
    }
  }
#endif
