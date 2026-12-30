#if !FOX_STORE
  import AppKit
  import FoxKit

  extension Settings {
    func showAdditionalPage() {
      let rows = SettingsRows(workspace.s)
      addSubview(rows)
      switch page {
      case .projects:
        showProjects(rows)
      case .threads:
        showAgentDefaults(rows)
      case .licenses:
        showLicenses(rows)
      case .snapshots:
        showSnapshots(rows)
      default:
        rows.text("Open this page in Web Settings to manage " + page.rawValue.lowercased() + ".")
      }
    }

    private func showProjects(_ rows: SettingsRows) {
      let add = rows.action("Add project", for: "this environment") { [weak self] in
        self?.window?.close()
        self?.workspace.addProject()
      }
      add.isEnabled = workspace.connected
      rows.item("Choose a project", "Choose a project to manage its name, icon, checkouts and actions.",
        icon: "folder", controls: [add])
      let projects = workspace.shell.projects
      guard !projects.isEmpty else { return }
      rows.section("Your projects")
      for project in projects {
        if project.id == projectSelection {
          let rename = rows.action("Rename", for: project.name) { [weak self, weak rows] in
            guard let self, let rows, let server = workspace.server as? RemoteServer else { return }
            prompt("Rename project", "Change how this project appears in Fox.", project.name) {
              [weak self, weak rows] name in
              guard let self, let rows else { return }
              hostAction(rows) { try await server.updatePaletteProject(project.id, title: name) }
            }
          }
          rename.isEnabled = workspace.connected && workspace.permissions.contains("orchestration:operate")
          rows.item(project.name, project.path, icon: "folder.fill", controls: [rename])
        } else {
          let choose = rows.action("Choose", for: project.name) { [weak self] in
            self?.projectSelection = project.id
            self?.render()
          }
          rows.item(project.name, project.path, icon: "folder", controls: [choose])
        }
      }
    }

    func showLocalAgentDefaults(_ rows: SettingsRows) {
      rows.section("New chats")
      let modes = Self.permissionModes
      let selected = modes.first { $0.1 == workspace.p.threadPermissions }?.0 ?? modes[0].0
      let permissions = Choice("Default permissions", modes.map { $0.0 }, selected) { [weak self] name in
        self?.change { $0.threadPermissions = modes.first { $0.0 == name }?.1 }
      }
      rows.picker("Default permissions", permissions, icon: "lock.shield")
      showThreadDefaults(row: { title, control in
        rows.item(title, icon: "cpu", controls: [control])
      }, note: { [weak self] text in
        if self?.workspace.defaultModel == nil { rows.text(text) }
      })
    }

    func showNewProjectDefaults(_ rows: SettingsRows, server: RemoteServer, preferences: HostPreferences) {
      rows.section("New projects")
      let edit = rows.action("Edit", for: "Add project starts in") { [weak self, weak rows] in
        guard let self, let rows, let window else { return }
        let form = SettingsForm(title: "Add project starts in")
        let directory = form.field("Folder", value: preferences.addProjectBaseDirectory ?? "")
        directory.placeholderString = "~/"
        form.note("Leave empty to use ~/ when the Add Project browser opens.")
        form.present(on: window) { [weak self, weak rows] in
          guard let self, let rows else { return nil }
          let value = directory.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
          hostAction(rows) { try await server.setAddProjectBaseDirectory(value) }
          return nil
        }
      }
      edit.isEnabled = canWriteHostSettings()
      let value = preferences.addProjectBaseDirectory ?? ""
      rows.item("Add project starts in", value.isEmpty ? "~/" : value, controls: [edit])
      flag(rows, server, prefs: preferences, .ghqCloneLayout, "Clone into host folders",
        "Clones go to github.com/owner/repo under the folder above, like ghq.", icon: "folder")
    }

    private func showAgentDefaults(_ rows: SettingsRows) {
      if scopedProject == nil { showLocalAgentDefaults(rows) }
      guard workspace.connected, let server = workspace.server as? RemoteServer else {
        rows.item("Connection required", icon: "wifi.slash")
        return
      }
      rows.text("Loading…")
      hostTask = Task { [weak self, weak rows] in
        do {
          let prefs = try await server.hostPreferences()
          guard !Task.isCancelled, let self, let rows else { return }
          rows.clear()
          if scopedProject == nil {
            showNewProjectDefaults(rows, server: server, preferences: prefs)
            showLocalAgentDefaults(rows)
          }
          showAutoSettle(rows, server, prefs: prefs)
          rows.section("Prompts")
          showPromptSuggestions(rows, server, prefs: prefs)
          showResponseStreaming(rows, server, prefs: prefs)
          revealSearchTarget(in: rows)
        } catch {
          guard !Task.isCancelled, let self, let rows else { return }
          rows.clear()
          if scopedProject == nil { showLocalAgentDefaults(rows) }
          rows.item("Settings unavailable", "Check the connection and your access.", icon: "wifi.slash",
            controls: [rows.action("Retry", for: "settings") { [weak self] in self?.render() }])
        }
      }
    }

    private func showLicenses(_ rows: SettingsRows) {
      var found = false
      for (title, file) in [("Fox", "Fox-LICENSE"), ("Ghostty", "Ghostty-LICENSE")] {
        guard let url = Bundle.main.url(forResource: file, withExtension: nil),
          let text = try? String(contentsOf: url, encoding: .utf8)
        else { continue }
        found = true
        rows.section(title)
        rows.text(text)
      }
      if !found { rows.text("License files aren’t available in this build.") }
    }

  }
#endif
