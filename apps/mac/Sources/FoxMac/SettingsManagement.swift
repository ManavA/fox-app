#if !FOX_STORE
  import AppKit
  import FoxKit

  extension Settings {
    private func flag(
      _ rows: SettingsRows, _ server: RemoteServer, prefs: HostPreferences,
      _ flag: HostPreferences.Flag, _ title: String, _ state: String, icon: String
    ) {
      guard let on = prefs.value(flag) else { return }
      rows.toggle(title, state: state, icon: icon, on: on) { [weak self, weak rows] value in
        guard let self, let rows else { return }
        hostAction(rows) { try await server.hostFlag(flag, on: value) }
      }
    }

    func restartPreferences(_ rows: SettingsRows, _ server: RemoteServer, prefs: HostPreferences) {
      rows.section("Server restart")
      flag(
        rows, server, prefs: prefs, .continueThreadsAfterServerUpdate,
        "Resume chats", "Continue active chats after a server update.", icon: "arrow.clockwise")
      flag(
        rows, server, prefs: prefs, .terminalHost,
        "Keep terminals alive", "New terminals can survive a server restart.", icon: "terminal")
      rows.section("Power")
      flag(
        rows, server, prefs: prefs, .keepAwakeWhileAgentsWork,
        "Keep computer awake", "Stay awake while an agent is working.", icon: "bolt")
    }

    func chatPreferences(_ rows: SettingsRows, _ server: RemoteServer, prefs: HostPreferences) {
      rows.clear()
      composerSettings(rows, server: server, prefs: prefs)
    }

    func composerSettings(
      _ rows: SettingsRows, server: RemoteServer? = nil, prefs: HostPreferences? = nil
    ) {
      rows.section("Composer")
      let sendKey = Choice(
        "Send message with", ["Return", "⌘ Return"], workspace.p.sendReturn ? "Return" : "⌘ Return"
      ) {
        [weak self] choice in self?.change { $0.sendReturn = choice == "Return" }
      }
      rows.picker(
        "Send message with", sendKey, state: "Shift-Return adds a new line.", icon: "return")
      if let server, let prefs {
        flag(
          rows, server, prefs: prefs, .promptSuggestionsEnabled,
          "Prompt suggestions", "Ask supported agents to suggest a next message.",
          icon: "text.bubble")
      }
      rows.section("New threads")
      let modes = Self.permissionModes
      let selected = modes.first { $0.1 == workspace.p.threadPermissions }?.0 ?? modes[0].0
      rows.picker(
        "Default permissions",
        Choice("Default permissions", modes.map { $0.0 }, selected) { [weak self] name in
          self?.change { $0.threadPermissions = modes.first { $0.0 == name }?.1 }
        },
        icon: "lock.shield")
      showThreadDefaults(row: { name, control in
        rows.item(name, icon: name == "Default agent" ? "person.crop.circle" : "cpu",
          controls: [control])
      }, note: { [weak self] text in
        if self?.workspace.defaultModel == nil { rows.text(text) }
      })
    }

    func githubCard(_ rows: SettingsRows, github: GitHubSetup?, available: Bool) {
      rows.section("Accounts")
      let account = SetupRow(github: github)
      let action = rows.action(available ? account.actionTitle : "Retry", for: "GitHub") {
        [weak self] in
        if available { self?.manageSetup(account, github: github) } else { self?.render() }
      }
      rows.item(
        "GitHub", available ? account.status : "GitHub status is unavailable.",
        icon: account.symbol, controls: [action])
    }

    func sourcePreferences(_ rows: SettingsRows, _ server: RemoteServer, prefs: HostPreferences) {
      rows.section("Repositories")
      flag(
        rows, server, prefs: prefs, .defaultAutoPull,
        "Automatic pull", "Pull changes when a project is eligible for an update.",
        icon: "arrow.down")
      rows.section("Pull requests")
      flag(
        rows, server, prefs: prefs, .removeAgentCreditsOnMerge,
        "Remove agent credits", "Remove agent credits from pull request merge messages.",
        icon: "person.crop.circle")
      let methods = [
        "Server default": "", "Merge": "merge", "Squash": "squash", "Rebase": "rebase",
        "Fast-forward": "fast-forward",
      ]
      let selected =
        methods.first { $0.value == (prefs.pullRequestMergeMethod ?? "") }?.key ?? "Server default"
      let choice = Choice(
        "Merge method", ["Server default", "Merge", "Squash", "Rebase", "Fast-forward"], selected
      ) {
        [weak self, weak rows] title in
        guard let self, let rows, let method = methods[title] else { return }
        hostAction(rows) { try await server.mergeMethod(method.isEmpty ? nil : method) }
      }
      rows.picker(
        "Merge method", choice, state: "Default for pull requests on this environment.",
        icon: "arrow.triangle.merge")
    }

    func worktreePreferences(_ rows: SettingsRows, _ server: RemoteServer, prefs: HostPreferences) {
      rows.clear()
      rows.section("Checkout location")
      let directory = prefs.worktreesDirectory ?? ""
      let edit = rows.action("Edit", for: "worktrees folder") { [weak self, weak rows] in
        guard let self, let rows, let window, workspace.live else { return }
        let form = SettingsForm(title: "Worktrees folder")
        let field = form.field("Folder on the connected computer", value: directory)
        form.note("Leave blank to use the default folder.")
        form.present(on: window) { [weak self, weak rows] in
          guard let self, let rows else { return nil }
          let value = field.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
          hostAction(rows) { try await server.worktreeDirectory(value) }
          return nil
        }
      }
      rows.item(
        "Worktrees folder", directory.isEmpty ? "Default location" : directory, icon: "folder",
        controls: [edit])
      rows.section("Cleanup")
      if let cleanup = prefs.storageCleanup {
        for (key, title, on) in [
          ("worktreeOnMerge", "After a pull request merges", cleanup.worktreeOnMerge),
          ("worktreeOnDelete", "After a chat is deleted", cleanup.worktreeOnDelete),
          ("worktreeUnchanged", "When a worktree is unchanged", cleanup.worktreeUnchanged),
        ] {
          guard let on else { continue }
          rows.toggle(
            title, state: "Remove eligible worktrees during cleanup.", icon: "trash", on: on
          ) {
            [weak self, weak rows] value in
            guard let self, let rows else { return }
            hostAction(rows) { try await server.worktreeCleanup(key, on: value) }
          }
        }
        for (key, title, days, minimum) in [
          ("worktreeAfterDays", "Inactive worktrees", cleanup.worktreeAfterDays, 1),
          ("worktreeSettledAfterDays", "Settled chats", cleanup.worktreeSettledAfterDays, 0),
        ] {
          let edit = rows.action("Edit", for: title) { [weak self, weak rows] in
            guard let self, let rows, let window, workspace.live else { return }
            let form = SettingsForm(title: title)
            let field = form.field("Days to keep a worktree", value: days.map(String.init) ?? "")
            form.note("Leave blank to keep these worktrees.")
            form.present(on: window) { [weak self, weak rows] in
              guard let self, let rows else { return nil }
              let text = field.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
              let number = Int(text)
              guard text.isEmpty || number.map({ (minimum...3650).contains($0) }) == true else {
                return "Enter a number of days or leave the field blank."
              }
              hostAction(rows) { try await server.worktreeRetention(key, days: number) }
              return nil
            }
          }
          let status =
            days.map { $0 == 0 ? "Remove at the next cleanup" : "Keep for \($0) days" }
            ?? "Keep indefinitely"
          rows.item(title, status, icon: "calendar", controls: [edit])
        }
      }
      let clean = rows.action("Clean Up", for: "worktrees", destructive: true) {
        [weak self, weak rows] in
        guard let self, let rows else { return }
        confirm(
          "Run storage cleanup?",
          message: "Fox applies this environment’s retention rules, including worktrees.",
          action: "Clean Up"
        ) {
          self.hostAction(rows) { _ = try await server.settingsRunCleanup() }
        }
      }
      rows.item(
        "Storage cleanup", "Apply the current retention rules now.", icon: "internaldrive",
        controls: [clean])
    }

    func diagnostics(_ rows: SettingsRows, data: HostDiagnostics) {
      rows.clear()
      rows.section("Server")
      rows.item(
        "Resource use", "\(data.retainedSampleCount) samples in the selected window",
        icon: "waveform.path.ecg",
        controls: [
          rows.action("Refresh", for: "resource use") { [weak self] in self?.render() }
        ])
      rows.section("Processes")
      if data.topProcesses.isEmpty {
        rows.item(
          "No samples yet", "Processes appear once the server collects resource data.", icon: "cpu")
      }
      for process in data.topProcesses.prefix(12) {
        let cpu = process.avgCpuPercent.formatted(.number.precision(.fractionLength(1)))
        let memory = ByteCountFormatter.string(
          fromByteCount: process.currentRssBytes, countStyle: .memory)
        rows.item(process.name, "\(cpu)% average CPU · \(memory) memory", icon: "cpu")
      }
    }

    func scheduling(_ rows: SettingsRows, _ server: RemoteServer, schedules: [NativeSchedule]) {
      rows.clear()
      rows.section("Scheduled tasks")
      let add = rows.action("Add", for: "scheduled task") { [weak self, weak rows] in
        guard let self, let rows else { return }
        editSchedule(rows, server, task: nil)
      }
      let available = !workspace.shell.projects.isEmpty && workspace.defaultModel != nil
      add.isEnabled = available
      rows.item(
        "New scheduled task",
        available
          ? "Run an agent prompt on an interval." : "Open a project and choose a default agent.",
        icon: "clock.badge.plus", controls: [add])
      for task in schedules {
        let pause = rows.action(task.enabled ? "Pause" : "Resume", for: task.title) {
          [weak self, weak rows] in
          guard let self, let rows else { return }
          hostAction(rows) { try await server.enableSchedule(task.id, enabled: !task.enabled) }
        }
        let run = rows.action("Run", for: task.title) { [weak self, weak rows] in
          guard let self, let rows else { return }
          hostAction(rows) { try await server.runSchedule(task.id) }
        }
        let remove = rows.action("Remove", for: task.title, destructive: true) {
          [weak self, weak rows] in
          guard let self, let rows else { return }
          confirm(
            "Remove \(task.title)?", message: "Future runs will be cancelled.", action: "Remove"
          ) {
            self.hostAction(rows) { try await server.deleteSchedule(task.id) }
          }
        }
        var actions: [NSView] = [run, pause, remove]
        if task.schedule.type == "interval", let every = task.schedule.everyMs, every >= 60_000,
          every % 60_000 == 0, ["root", "existing_worktree"].contains(task.workspaceStrategy.type)
        {
          actions.insert(
            rows.action("Edit", for: task.title) { [weak self, weak rows] in
              guard let self, let rows else { return }
              editSchedule(rows, server, task: task)
            }, at: 0)
        }
        let timing =
          task.schedule.everyMs.map { "Every \($0 / 60_000) min" }
          ?? (task.schedule.type == "webhook" ? "Webhook" : "Fixed time")
        let state = "\(task.enabled ? timing : "Paused") · \(task.runCount) runs"
        let history =
          task.lastRunAt.map {
            ["Last run  \(Self.scheduleDate($0)) · \(task.lastRunStatus.capitalized)"]
          } ?? []
        rows.item(task.title, state, icon: "clock", details: history, controls: actions)
      }
    }

    private static func scheduleDate(_ raw: String) -> String {
      let format = ISO8601DateFormatter()
      format.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
      if let date = format.date(from: raw) {
        return date.formatted(date: .abbreviated, time: .shortened)
      }
      format.formatOptions = [.withInternetDateTime]
      return format.date(from: raw)?.formatted(date: .abbreviated, time: .shortened) ?? raw
    }

    private func editSchedule(_ rows: SettingsRows, _ server: RemoteServer, task: NativeSchedule?) {
      guard let window, workspace.live, let model = task?.modelSelection ?? workspace.defaultModel
      else { return }
      let projectList = workspace.shell.projects
      guard let first = projectList.first else { return }
      let form = SettingsForm(title: task == nil ? "Schedule task" : "Edit scheduled task")
      let title = form.field("Name", value: task?.title ?? "")
      let prompt = form.multiline("Prompt", value: task?.prompt ?? "")
      let interval = form.field(
        "Minutes between runs", value: String((task?.schedule.everyMs ?? 3_600_000) / 60_000))
      let project = Choice("Project", projectList.map(\.name), first.name) { _ in }
      if let task {
        if let index = projectList.firstIndex(where: { $0.id == task.projectId }) {
          project.selectItem(at: index)
        }
        project.isEnabled = false
      }
      form.add("Project", project, height: 25)
      form.present(on: window) { [weak self, weak rows] in
        guard let self, let rows else { return nil }
        let name = title.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
        let text = prompt.string.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !name.isEmpty, !text.isEmpty, let minutes = Int(interval.stringValue),
          (1...525_600).contains(minutes), projectList.indices.contains(project.indexOfSelectedItem)
        else { return "Enter a name, prompt and a positive interval in minutes." }
        let id = task?.projectId ?? projectList[project.indexOfSelectedItem].id
        hostAction(rows) {
          try await server.saveSchedule(
            task, title: name, prompt: text, minutes: minutes,
            project: id, model: model)
        }
        return nil
      }
    }
  }
#endif
