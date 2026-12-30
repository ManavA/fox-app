#if !FOX_STORE
  import AppKit
  import FoxKit

  @MainActor
  final class SettingsRows: NSScrollView {
    private let body = Surface()
    private let style: Style
    private var sections: [Section] = []
    private var current: Section {
      if let section = sections.last { return section }
      self.section("")
      return sections[0]
    }

    private struct Section {
      let title: NSTextField
      let card: Surface
      var items: [SettingsItem] = []
    }

    init(_ style: Style) {
      self.style = style
      super.init(frame: .zero)
      drawsBackground = false
      hasVerticalScroller = true
      autohidesScrollers = true
      documentView = body
    }
    required init?(coder: NSCoder) { fatalError() }

    override func layout() {
      super.layout()
      let width = max(0, min(720, contentSize.width - 12))
      let left = floor((contentSize.width - width) / 2)
      var y: CGFloat = 4
      for section in sections where !section.items.isEmpty {
        if !section.title.stringValue.isEmpty {
          body.put(section.title, left + 8, y, width - 16, 19)
          y += 25
        }
        var rowY: CGFloat = 0
        for (index, item) in section.items.enumerated() {
          let height = item.place(width: width, separated: index > 0)
          section.card.put(item, 0, rowY, width, height)
          rowY += height
        }
        body.put(section.card, left, y, width, rowY)
        y += rowY + 21
      }
      body.setFrameSize(NSSize(width: contentSize.width, height: max(y, contentSize.height)))
    }

    func clear() {
      sections.removeAll()
      body.subviews = []
      contentView.scroll(to: .zero)
      reflectScrolledClipView(contentView)
      needsLayout = true
    }

    func section(_ title: String) {
      let card = Surface()
      card.paint(style.panel, style.terminal ? 0 : 10, style.line.withAlphaComponent(0.19))
      let label = style.label(title, -2, style.muted, .semibold)
      if !title.isEmpty { body.addSubview(label) }
      body.addSubview(card)
      sections.append(Section(title: label, card: card))
    }

    func item(
      _ title: String, _ state: String = "", icon: String = "gearshape", image: NSImage? = nil,
      details: [String] = [], controls: [NSView] = [], multilineTitle: Bool = false
    ) {
      let section = current
      let item = SettingsItem(
        style, title, state, icon: icon, image: image, details: details, controls: controls,
        multilineTitle: multilineTitle)
      section.card.addSubview(item)
      sections[sections.count - 1].items.append(item)
      needsLayout = true
    }

    func text(_ value: String, heading: Bool = false) {
      if heading { section(value) } else { item(value, icon: "info.circle", multilineTitle: true) }
    }

    func action(
      _ verb: String, for object: String, destructive: Bool = false,
      _ run: @escaping () -> Void
    ) -> ActionButton {
      let button = style.button(verb, nil, run)
      button.setAccessibilityLabel(verb + " " + object)
      button.toolTip = verb + " " + object
      button.isBordered = !destructive
      if destructive {
        button.attributedTitle = NSAttributedString(
          string: verb, attributes: [.foregroundColor: style.red, .font: style.font(-2, .medium)])
      }
      return button
    }

    func picker(
      _ title: String, _ choice: Choice, state: String = "", icon: String = "slider.horizontal.3"
    ) {
      item(title, state, icon: icon, controls: [choice])
    }

    func toggle(
      _ title: String, state: String, icon: String = "externaldrive", on: Bool,
      change: @escaping (Bool) -> Void
    ) {
      let control = SettingsSwitch()
      control.setAccessibilityLabel(title)
      control.state = on ? .on : .off
      control.change = { [weak control] in
        guard let control else { return }
        change(control.state == .on)
        control.state = on ? .on : .off
      }
      item(title, state, icon: icon, controls: [control])
    }

    func preview(_ view: SettingsPreview) {
      let section = current
      let row = SettingsItem(
        style, "", "", icon: "", image: nil, details: [], controls: [],
        multilineTitle: false)
      row.preview = view
      row.addSubview(view)
      section.card.addSubview(row)
      sections[sections.count - 1].items.append(row)
      needsLayout = true
    }
  }

  @MainActor
  private final class SettingsSwitch: NSSwitch {
    var change: (() -> Void)?
    init() {
      super.init(frame: .zero)
      target = self
      action = #selector(invoke)
    }
    required init?(coder: NSCoder) { fatalError() }
    @objc private func invoke() { change?() }
  }

  @MainActor
  private final class SettingsItem: Surface {
    private let icon = NSImageView()
    private let title: NSTextField
    private let state: NSTextField
    private let details: [NSTextField]
    private let controls: [NSView]
    private let separator = Surface()
    var preview: SettingsPreview?

    init(
      _ style: Style, _ name: String, _ subtitle: String, icon symbol: String, image: NSImage?,
      details: [String], controls: [NSView], multilineTitle: Bool
    ) {
      title = multilineTitle ? NSTextField(wrappingLabelWithString: name) : style.label(name, -1)
      title.font = style.font(-1)
      title.textColor = style.text
      title.toolTip = name
      state = style.label(subtitle, -2, style.muted)
      state.toolTip = subtitle.isEmpty ? nil : subtitle
      self.details = details.map { value in
        let field = NSTextField(wrappingLabelWithString: value)
        field.font = style.font(-2)
        field.textColor = style.muted
        field.isSelectable = true
        return field
      }
      self.controls = controls
      super.init(frame: .zero)
      icon.image = image ?? NSImage(systemSymbolName: symbol, accessibilityDescription: nil)
      icon.imageScaling = .scaleProportionallyDown
      icon.contentTintColor = style.accent
      icon.setAccessibilityElement(false)
      separator.paint(style.line.withAlphaComponent(0.23))
      subviews = [separator, icon, title, state] + controls + self.details
    }
    required init?(coder: NSCoder) { fatalError() }

    func place(width: CGFloat, separated: Bool) -> CGFloat {
      if let preview {
        put(preview, 7, 5, width - 14, 136)
        return 147
      }
      let left: CGFloat = 43
      let hasState = !state.stringValue.isEmpty
      let titleHeight = ceil(title.font?.boundingRectForFont.height ?? 16) + 2
      let stateHeight = ceil(state.font?.boundingRectForFont.height ?? 15) + 2
      let top: CGFloat = 10
      var right = width - 12
      separator.isHidden = !separated
      put(separator, left, 0, width - left - 12, 1)
      put(icon, 13, 11, 19, 19)
      let controlHeight: CGFloat = 25
      for control in controls.reversed() {
        let intrinsic = control is NSTextField ? 220 : control.intrinsicContentSize.width
        let controlWidth = min(max(36, intrinsic + 6), max(36, floor(width * 0.40)))
        right -= controlWidth
        let center = hasState ? top + titleHeight / 2 + 1 : 22
        let height = control is NSSwitch ? control.intrinsicContentSize.height : controlHeight
        let inset = control is NSSwitch ? 6.0 : 0.0
        put(control, right + inset, floor(center - height / 2), controlWidth - inset, height)
        right -= 7
      }
      let labelWidth = max(1, right - left)
      let lines = title.cell?.cellSize(
        forBounds: NSRect(x: 0, y: 0, width: labelWidth, height: 2000))
      let titleSize = max(titleHeight, ceil(lines?.height ?? 0))
      put(title, left, top, labelWidth, titleSize)
      var y = top + titleSize
      if hasState {
        put(state, left, y, width - left - 12, stateHeight)
        y += stateHeight
      }
      for detail in details {
        let detailWidth = max(1, width - left - 16)
        let size = detail.cell?.cellSize(
          forBounds: NSRect(x: 0, y: 0, width: detailWidth, height: 10_000))
        let detailHeight = max(stateHeight, ceil(size?.height ?? 0))
        y += 7
        put(detail, left, y, detailWidth, detailHeight)
        y += detailHeight
      }
      return max(44, y + 10)
    }
  }

  extension Settings {
    func showHostPage() {
      let rows = SettingsRows(workspace.s)
      addSubview(rows)
      if page == .about {
        let version =
          (Bundle.main.object(forInfoDictionaryKey: "FoxReleaseVersion") as? String)
          ?? (Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String)
        rows.section("Application")
        let build = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String
        let versionLabel = [version, build.map { "Build " + $0 }].compactMap { $0 }
        rows.item(
          "Fox", versionLabel.isEmpty ? "Development build" : versionLabel.joined(separator: " · "),
          icon: "app.fill", image: Bundle.main.bundleIdentifier == nil ? nil : NSApp.applicationIconImage)
        rows.section("Updates")
        if let updater = workspace.updater {
          let action: ActionButton
          switch updater.state {
          case .available:
            action = rows.action("Download", for: "update") { updater.download() }
          case .ready:
            action = rows.action("Update now", for: "Fox") { updater.apply(force: true) }
          default:
            action = rows.action("Check now", for: "updates") { updater.check() }
            action.isEnabled = ![.checking, .downloading, .installing].contains(updater.state)
          }
          rows.item("Software update", updater.state.text, icon: "arrow.down.circle", controls: [action])
          rows.toggle("Automatic downloads", state: "", icon: "arrow.down.to.line",
            on: updater.automatic) { updater.automatic = $0 }
          let choice = Choice("Update channel", ["Stable", "Beta"], updater.channel.title) {
            updater.channel = $0 == "Beta" ? .beta : .latest
          }
          rows.picker("Update channel", choice, icon: "point.3.connected.trianglepath.dotted")
        } else {
          rows.item("Updates", "Download updates from foxapp.us", icon: "arrow.down.circle",
            controls: [rows.action("Visit", for: "Fox website") {
              NSWorkspace.shared.open(URL(string: "https://foxapp.us")!)
            }])
        }
        rows.item("What’s new", icon: "sparkles", controls: [
          rows.action("View", for: "release notes") { NSWorkspace.shared.open(UpdateSource.releases) }
        ])
        rows.section("Resources")
        rows.item(
          "foxapp.us", "News, downloads and help", icon: "globe",
          controls: [
            rows.action("Visit", for: "foxapp.us") {
              NSWorkspace.shared.open(URL(string: "https://foxapp.us")!)
            }
          ])
        let licence = rows.action("View", for: "open-source licences") { [weak self] in
          guard let self, let window, workspace.live else { return }
          let form = SettingsForm(title: "Open-source licences", verb: "Done")
          for (title, file) in [("Fox", "Fox-LICENSE"), ("Ghostty", "Ghostty-LICENSE")] {
            if let url = Bundle.main.url(forResource: file, withExtension: nil),
              let text = try? String(contentsOf: url, encoding: .utf8)
            {
              form.multiline(title, value: text).isEditable = false
            }
          }
          form.present(on: window) { nil }
        }
        rows.item(
          "Open-source licences", "Fox and Ghostty · MIT", icon: "doc.text", controls: [licence])
        return
      }
      guard workspace.connected, let server = workspace.server as? RemoteServer else {
        if page == .chat { composerSettings(rows) }
        if page == .sourceControl { githubCard(rows, github: nil, available: false) }
        rows.section("Environment")
        rows.item(
          "Connection required", "Connect to an environment to load these settings.",
          icon: "wifi.slash",
          controls: [rows.action("Retry", for: "connection") { [weak self] in self?.render() }])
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
            async let prefs = try? server.hostPreferences()
            async let database = server.settingsDatabase()
            async let report = server.settingsCleanupReport()
            let data = try await (database, report, prefs)
            try Task.checkCancellation()
            maintenance(rows, server, database: data.0, report: data.1)
            if let prefs = data.2 {
              restartPreferences(rows, server, prefs: prefs)
            }
          case .learning:
            async let learning = server.settingsLearning()
            async let skills = server.settingsSkills()
            let data = try await (learning, skills)
            try Task.checkCancellation()
            learningPage(rows, server, learning: data.0, skills: data.1)
          case .computers:
            async let computers = try? server.settingsComputers()
            async let memory = try? server.settingsMemory()
            async let clients = try? server.settingsClients()
            async let chats = try? server.settingsSharedChats()
            let data = await (computers, memory, clients, chats)
            try Task.checkCancellation()
            rows.clear()
            if let computers = data.0 {
              environments(rows, server, computers: computers, memory: data.1)
            } else {
              rows.section("Paired computers")
              rows.item("Environments", "Unavailable on this connection.", icon: "desktopcomputer")
            }
            sharing(rows, server, clients: data.2, chats: data.3)
          case .tools:
            async let tools = server.settingsTools()
            async let discovered = server.settingsAgentTools()
            let configured = try await tools
            let agents = try? await discovered
            try Task.checkCancellation()
            toolsPage(rows, server, configured: configured, discovered: agents)
          case .sourceControl:
            async let prefs = try? server.hostPreferences()
            async let github = server.githubSetup()
            let preferences = await prefs
            do {
              let account = try await github
              try Task.checkCancellation()
              rows.clear()
              githubCard(rows, github: account, available: true)
            } catch {
              try Task.checkCancellation()
              rows.clear()
              githubCard(rows, github: nil, available: false)
            }
            if let preferences { sourcePreferences(rows, server, prefs: preferences) }
          case .chat, .worktrees:
            let prefs = try await server.hostPreferences()
            try Task.checkCancellation()
            switch section {
            case .chat: chatPreferences(rows, server, prefs: prefs)
            case .worktrees: worktreePreferences(rows, server, prefs: prefs)
            default: break
            }
          case .scheduling:
            let schedules = try await server.schedules()
            try Task.checkCancellation()
            scheduling(rows, server, schedules: schedules)
          case .diagnostics:
            let data = try await server.hostDiagnostics()
            try Task.checkCancellation()
            diagnostics(rows, data: data)
          default: break
          }
        } catch {
          guard !Task.isCancelled, hostGeneration == generation else { return }
          rows.clear()
          if section == .chat { composerSettings(rows) }
          rows.item(
            "Settings unavailable", "Check the connection and your access.", icon: "wifi.slash",
            controls: [rows.action("Retry", for: "settings") { [weak self] in self?.render() }])
        }
      }
    }

    func toolsPage(
      _ rows: SettingsRows, _ server: RemoteServer,
      configured: SettingsTools, discovered: [SettingsAgentTool]?
    ) {
      rows.clear()
      rows.section("MCP servers")
      for (name, state, http) in [
        ("HTTP server", "Connect to a tool server by URL.", true),
        ("Command server", "Run a tool server on this computer.", false),
      ] {
        rows.item(
          name, state, icon: "plus.circle",
          controls: [
            rows.action("Add", for: name) { [weak self, weak rows] in
              guard let self, let rows else { return }
              editTool(rows, server, http: http)
            }
          ])
      }
      for tool in configured.mcpServers {
        var controls: [NSView] = []
        if tool.definedBy == "settings" {
          controls.append(
            rows.action("Remove", for: tool.name, destructive: true) {
              [weak self, weak rows] in
              guard let self, let rows else { return }
              confirm(
                "Remove \(tool.name)?",
                message: "New agent sessions will stop using this MCP server.", action: "Remove"
              ) {
                self.hostAction(rows) { try await server.settingsRemoveTool(tool.name) }
              }
            })
        }
        rows.item(tool.name, tool.enabled ? "On" : "Off", icon: "server.rack", controls: controls)
      }
      rows.section("Agent MCP servers")
      for tool in discovered ?? [] {
        let state =
          tool.unsupported != nil
          ? "Unsupported transport"
          : tool.sources.allSatisfy({ $0.disabled == true }) ? "Off" : "Available"
        rows.item(tool.name, state, icon: "server.rack")
      }
      if discovered?.isEmpty != false {
        rows.item(
          "Agent configurations",
          discovered == nil ? "Unavailable on this connection." : "No MCP servers found.",
          icon: "server.rack",
          controls: [
            rows.action("Refresh", for: "agent configurations") { [weak self] in self?.render() }
          ])
      }
      rows.section("Skills")
      for skill in configured.skills {
        rows.item(skill.name, skill.description ?? (skill.enabled ? "On" : "Off"), icon: "book")
      }
    }

    func maintenance(
      _ rows: SettingsRows, _ server: RemoteServer, database: SettingsStorage?,
      report: SettingsCleanup?
    ) {
      rows.clear()
      rows.section("Storage")
      if let database {
        rows.item(
          "Database",
          bytes(database.databaseBytes) + " used · " + bytes(database.reclaimableBytes)
            + " reclaimable",
          icon: "internaldrive")
      }
      let state =
        report.map {
          "\($0.counts.removed) removed · \(bytes($0.bytesFreed)) freed · \($0.counts.failed) failed"
        } ?? "No cleanup recorded yet."
      let clean = rows.action("Clean Up", for: "storage", destructive: true) {
        [weak self, weak rows] in
        guard let self, let rows else { return }
        confirm(
          "Clean up storage?", message: "Fox applies the retention rules on this environment.",
          action: "Clean Up"
        ) {
          self.hostAction(rows) { _ = try await server.settingsRunCleanup() }
        }
      }
      rows.item("Storage cleanup", state, icon: "trash", controls: [clean])
    }

    private func bytes(_ count: Int64) -> String {
      ByteCountFormatter.string(fromByteCount: count, countStyle: .file)
    }

    func learningPage(
      _ rows: SettingsRows, _ server: RemoteServer, learning: SettingsLearning,
      skills: [SettingsSkill]
    ) {
      rows.clear()
      rows.section("Preferences")
      let modes = [("Off", "off"), ("Ask first", "ask"), ("Automatic", "automatic")]
      let selection = modes.first { $0.1 == learning.mode }?.0 ?? ""
      let mode = Choice("Improve skills", modes.map { $0.0 }, selection) {
        [weak self, weak rows] label in
        guard let self, let rows, let value = modes.first(where: { $0.0 == label })?.1 else {
          return
        }
        hostAction(rows) { try await server.settingsLearningMode(value) }
      }
      rows.picker(
        "Improve skills", mode, state: "Review improvements learned from past work.", icon: "book")
      rows.section("Rule changes")
      let entries = learning.entries.filter { $0.status != "dismissed" }
      if entries.isEmpty {
        rows.item(
          "No rule changes", "Proposed and applied changes appear here.",
          icon: "list.bullet.rectangle")
      }
      var seen = [String: Set<String>]()
      for entry in entries {
        let title = entry.summary ?? "Rule change"
        var controls: [NSView] = []
        switch entry.status {
        case "ready", "waiting":
          controls.append(ruleButton("Use", title, "keep", entry.id, rows, server))
        case "kept":
          if seen[entry.projectId, default: []].insert(entry.name).inserted {
            controls.append(ruleButton("Undo", title, "undo", entry.id, rows, server))
          }
        default: break
        }
        var details = [entry.removed.map { "Before  " + $0 }, entry.added.map { "After  " + $0 }]
          .compactMap { $0 }
        if let baseline = entry.baseline, let candidate = entry.candidate {
          let total = entry.total.map { " of " + String($0.formatted()) } ?? ""
          details.append(
            "Results  \(baseline.formatted())\(total) before · \(candidate.formatted())\(total) after"
          )
        }
        rows.item(
          title, entry.status.replacingOccurrences(of: "-", with: " ").capitalized,
          icon: "text.badge.checkmark", details: details, controls: controls,
          multilineTitle: true)
      }
      if let lessons = learning.lessons, !lessons.isEmpty {
        rows.section("Learned rules")
        for lesson in lessons {
          let active = lesson.on == true && !lesson.disabled
          var details: [String] = []
          if let uses = lesson.uses {
            details.append("With rule  \(uses.given - uses.givenFailures)/\(uses.given) passed")
            details.append(
              "Without rule  \(uses.heldOut - uses.heldOutFailures)/\(uses.heldOut) passed")
          }
          let control = ruleButton(
            active ? "Undo" : "Use", lesson.text,
            active ? "disable-lesson" : "use-lesson", lesson.id, rows, server)
          rows.item(
            lesson.text, lesson.project + (active ? " · Active" : " · Off"),
            icon: "book", details: details, controls: [control], multilineTitle: true)
        }
      }
      rows.section("Saved skills")
      rows.item(
        "New skill", "Save instructions an agent can reuse.", icon: "plus.circle",
        controls: [
          rows.action("Add", for: "skill") { [weak self, weak rows] in
            guard let self, let rows else { return }
            editSkill(rows, server, skill: nil)
          }
        ])
      for skill in skills {
        let edit = rows.action("Edit", for: skill.name) { [weak self, weak rows] in
          guard let self, let rows else { return }
          editSkill(rows, server, skill: skill)
        }
        let remove = rows.action("Remove", for: skill.name, destructive: true) {
          [weak self, weak rows] in
          guard let self, let rows else { return }
          confirm(
            "Remove \(skill.name)?", message: "The skill will be removed from this environment.",
            action: "Remove"
          ) {
            self.hostAction(rows) { try await server.settingsRemoveSkill(skill) }
          }
        }
        rows.item(skill.name, skill.description, icon: "book", controls: [edit, remove])
      }
    }

    private func ruleButton(
      _ verb: String, _ name: String, _ action: String, _ id: String, _ rows: SettingsRows,
      _ server: RemoteServer
    ) -> ActionButton {
      rows.action(verb, for: name, destructive: verb == "Undo") { [weak self, weak rows] in
        guard let self, let rows else { return }
        if verb == "Undo" {
          confirm("Undo rule change?", message: name, action: "Undo") {
            self.hostAction(rows) { try await server.settingsLearningAction(action, id: id) }
          }
        } else {
          hostAction(rows) { try await server.settingsLearningAction(action, id: id) }
        }
      }
    }

    func sharing(
      _ rows: SettingsRows, _ server: RemoteServer,
      clients: [SettingsClient]?, chats: [SettingsSharedChat]?
    ) {
      rows.section("Sharing & access")
      let devices = (clients ?? []).filter { $0.pairedComputer != true }
      if devices.isEmpty {
        rows.item(
          "Authorized clients",
          clients == nil ? "Unavailable on this connection." : "Devices appear here after pairing.",
          icon: "desktopcomputer")
      }
      for client in devices {
        let name = client.client.label ?? client.client.os ?? client.client.deviceType.capitalized
        let status = client.current ? "This session" : client.connected ? "Connected" : "Offline"
        var controls: [NSView] = []
        if !client.current {
          controls.append(
            rows.action("Revoke", for: name, destructive: true) { [weak self, weak rows] in
              guard let self, let rows else { return }
              confirm(
                "Revoke access for \(name)?", message: "The client will need to pair again.",
                action: "Revoke"
              ) {
                self.hostAction(rows) { try await server.revoke(sessionID: client.sessionId) }
              }
            })
        }
        rows.item(
          name, status, icon: client.client.deviceType == "mobile" ? "iphone" : "desktopcomputer",
          controls: controls)
      }
      rows.section("Shared chats")
      if chats?.isEmpty != false {
        rows.item(
          "Guest links", chats == nil ? "Unavailable on this connection." : "No active links.",
          icon: "link")
      }
      for chat in chats ?? [] {
        let open = rows.action("Open", for: chat.title) { [weak self] in
          self?.workspace.open(chat.threadId)
          self?.window?.close()
        }
        let stop = rows.action("Revoke", for: chat.title, destructive: true) {
          [weak self, weak rows] in
          guard let self, let rows else { return }
          confirm(
            "Revoke access to \(chat.title)?", message: "The guest link will stop working.",
            action: "Revoke"
          ) {
            self.hostAction(rows) { try await server.settingsStopSharing(chat) }
          }
        }
        rows.item(
          chat.title, chat.guestName ?? "Active link", icon: "link", controls: [open, stop])
      }

    }

    func environments(
      _ rows: SettingsRows, _ server: RemoteServer, computers: SettingsComputers,
      memory: SettingsMemory?
    ) {
      rows.section("Paired computers")
      for computer in computers.computers {
        let access = [("Memory", "memory"), ("Workers", "workers"), ("Full access", "full-access")]
        var controls: [NSView] = []
        if let selected = access.first(where: { $0.1 == computer.access })?.0 {
          controls.append(
            Choice("Access for " + computer.label, access.map { $0.0 }, selected) {
              [weak self, weak rows] label in
              guard let self, let rows, let value = access.first(where: { $0.0 == label })?.1,
                label != selected
              else { return }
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
        controls.append(
          rows.action("Remove", for: computer.label, destructive: true) {
            [weak self, weak rows] in
            guard let self, let rows else { return }
            confirm(
              "Remove \(computer.label)?",
              message: "Work and memory will stop syncing with this computer.", action: "Remove"
            ) {
              self.hostAction(rows) {
                try await server.settingsRemoveComputer(computer.environmentId)
              }
            }
          })
        let status =
          computer.status == "on" ? "Connected" : computer.status?.capitalized ?? "Paired"
        rows.item(computer.label, status, icon: "desktopcomputer", controls: controls)
      }
      pairing(rows, server, step: computers.step)
      rows.section("FoxDB memory sync")
      guard let memory, memory.problem == nil else {
        rows.item("Project memory", "Unavailable on this connection.", icon: "externaldrive")
        return
      }
      if memory.projects.isEmpty {
        rows.item(
          "Project memory", "Add a project to share its notes across computers.",
          icon: "externaldrive")
      }
      for project in memory.projects {
        let state =
          project.heldBack > 0
          ? "\(project.heldBack) private notes stay on this computer."
          : project.on ? "Shared computers can edit these notes." : "Notes stay on this computer."
        rows.toggle(project.title, state: state, on: project.on) { [weak self, weak rows] enabled in
          guard let self, let rows else { return }
          hostAction(rows) {
            try await server.settingsSetMemory(project.projectId, enabled: enabled)
          }
        }
      }
      for computer in memory.computers {
        let label =
          computers.computers.first { $0.environmentId == computer.environmentId }?.label
          ?? "Paired computer"
        var actions: [NSView] = []
        if !computer.syncing {
          actions.append(
            rows.action("Sync", for: label) { [weak self, weak rows] in
              guard let self, let rows else { return }
              hostAction(rows) { try await server.settingsSyncMemory(computer.environmentId) }
            })
        }
        let state =
          computer.syncing ? "Syncing" : computer.problem != nil ? "Sync failed" : "Available"
        rows.item(label, state, icon: "arrow.triangle.2.circlepath", controls: actions)
        for offer in computer.offers {
          let projects = memory.projects.map { ($0.title, $0.projectId) }
          let choice = Choice(
            "Match \(offer.label) to a project",
            ["Choose project…"] + projects.map { $0.0 }, "Choose project…"
          ) {
            [weak self, weak rows] title in
            let matches = projects.filter { $0.0 == title }
            guard let self, let rows, matches.count == 1, let id = matches.first?.1 else { return }
            hostAction(rows) { try await server.settingsConnectMemory(offer.key, to: id) }
          }
          rows.item(offer.label, "Shared by " + label, icon: "folder", controls: [choice])
        }
      }
    }

    private func pairing(_ rows: SettingsRows, _ server: RemoteServer, step: SettingsComputers.Step)
    {
      let refresh = rows.action("Refresh", for: "pairing") { [weak self] in self?.render() }
      let cancel = rows.action("Cancel", for: "pairing") { [weak self, weak rows] in
        guard let self, let rows else { return }
        hostAction(rows) { try await server.settingsCancelPairing() }
      }
      switch step.step {
      case "code":
        rows.item(
          step.code.map { "Pairing code  " + $0 } ?? "Pairing code",
          "Enter this code and the address on the other computer.", icon: "link",
          details: step.addresses ?? [], controls: [refresh, cancel])
      case "confirm":
        let title = step.other?.label ?? "Other computer"
        let waiting = step.confirmed == true || (step.showedCode == true && step.asked == nil)
        let state =
          waiting ? "Waiting for the other computer." : "Check the code on both computers."
        var actions: [NSView] = [refresh, cancel]
        var details = step.digits.map { ["Code  " + $0] } ?? []
        if step.replaces == true || step.linked == true {
          details.append("This computer already has a connection with that identity.")
        }
        if !waiting {
          actions.append(
            rows.action("Confirm", for: title) { [weak self, weak rows] in
              guard let self, let rows, let window, workspace.live else { return }
              let labels = ["Memory", "Workers", "Full access"]
              let values = ["memory", "workers", "full-access"]
              let selected = step.asked.flatMap { values.firstIndex(of: $0) } ?? 0
              let access = Choice("Access", labels, labels[selected]) { _ in }
              let form = SettingsForm(title: "Pair with \(title)?", verb: "Pair")
              if let digits = step.digits {
                form.note("Check that \(digits) appears on both computers.")
              }
              form.add("Access for the other computer", access, height: 26)
              form.present(on: window) { [weak self, weak rows] in
                guard let self, let rows, values.indices.contains(access.indexOfSelectedItem) else {
                  return nil
                }
                let value = values[access.indexOfSelectedItem]
                hostAction(rows) { try await server.settingsConfirmPairing(access: value) }
                return nil
              }
            })
        }
        rows.item(title, state, icon: "link", details: details, controls: actions)
      default:
        let state =
          step.step == "failed"
          ? "Pairing failed. Check both computers and try again."
          : step.step == "paired"
            ? "Computer paired." : "Share work and memory with another computer."
        let show = rows.action("Show Code", for: "pairing") { [weak self, weak rows] in
          guard let self, let rows else { return }
          hostAction(rows) { try await server.settingsShowPairingCode() }
        }
        let join = rows.action("Join", for: "computer") { [weak self, weak rows] in
          guard let self, let rows, let window, workspace.live else { return }
          let form = SettingsForm(title: "Join computer", verb: "Join")
          let address = form.field("Computer address")
          let code = NSSecureTextField()
          code.setAccessibilityLabel("Pairing code")
          form.add("Pairing code", code, height: 24)
          form.present(on: window) { [weak self, weak rows] in
            guard let self, let rows else { return nil }
            let endpoint = address.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
            let value = code.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
            guard (1...64).contains(endpoint.count), (1...64).contains(value.count) else {
              return "Enter a computer address and pairing code."
            }
            code.stringValue = ""
            hostAction(rows) {
              try await server.settingsJoinComputer(address: endpoint, code: value)
            }
            return nil
          }
        }
        rows.item("Pair a computer", state, icon: "link", controls: [show, join])
      }
    }

    func confirm(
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
          rows.item(
            "Change unconfirmed", "Refresh before trying again.", icon: "exclamationmark.circle",
            controls: [rows.action("Refresh", for: "settings") { [weak self] in self?.render() }])
        }
      }
    }
  }
#endif
