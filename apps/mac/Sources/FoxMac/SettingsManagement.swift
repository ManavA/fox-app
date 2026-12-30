#if !FOX_STORE
  import AppKit
  import FoxKit

  extension Settings {
    func flag(
      _ rows: SettingsRows, _ server: RemoteServer, prefs: HostPreferences,
      _ flag: HostPreferences.Flag, _ title: String, _ state: String, icon: String
    ) {
      let projects = scopedProjectIDs
      guard projects.isEmpty || flag.projectScoped, let defaultValue = prefs.value(flag) else { return }
      let overrides = projects.map { prefs.overrideValue(flag, project: $0) }
      let values = Set(overrides.map { $0 ?? defaultValue })
      let on = values == [true] || (values.isEmpty && defaultValue)
      let scope = flag == .autoUpdateProviders ? "providers:manage" : "settings:write"
      if !projects.isEmpty {
        let toggle = SettingsSwitch(title, on: on, enabled: canWriteHostSettings(scope)) {
          [weak self, weak rows] value in
          guard let self, let rows else { return }
          hostAction(rows) { try await server.projectFlag(flag, on: value, projects: projects) }
        }
        let reset = rows.action("Reset", for: title) { [weak self, weak rows] in
          guard let self, let rows else { return }
          hostAction(rows) { try await server.projectFlag(flag, on: nil, projects: projects) }
        }
        let hasOverride = overrides.contains { $0 != nil }
        reset.isEnabled = hasOverride && canWriteHostSettings(scope)
        let status = values.count > 1 ? "Varies by checkout" : hasOverride ? "Project override" : "Inherited from the environment"
        rows.item(title, state, icon: icon, details: [status],
          controls: [reset, toggle])
        return
      }
      rows.toggle(title, state: state, icon: icon, on: on,
        enabled: canWriteHostSettings(scope)) { [weak self, weak rows] value in
        guard let self, let rows else { return }
        hostAction(rows) { try await server.hostFlag(flag, on: value) }
      }
    }

    func showAutoSettle(_ rows: SettingsRows, _ server: RemoteServer, prefs: HostPreferences) {
      guard prefs.sidebarAutoSettleOnMerge != nil else { return }
      let enabled = canWriteHostSettings()
      rows.section("Auto-settle")
      flag(rows, server, prefs: prefs, .sidebarAutoSettleOnMerge, "Auto-settle merged chats",
        "Settle a chat when its pull request merges. Closed pull requests still settle automatically.",
        icon: "checkmark.circle")
      if scopedProject != nil {
        flag(rows, server, prefs: prefs, .sidebarAutoSettleKeepPullRequests, "Keep chats with a PR",
          "Inactivity does not settle chats with a pull request. Merge and close still do.",
          icon: "arrow.triangle.branch")
        return
      }
      let days = prefs.sidebarAutoSettleAfterDays
      rows.toggle("Auto-settle inactive chats",
        state: "Sidebar chats with no activity for this long settle automatically.",
        icon: "clock", on: days != nil, enabled: enabled) { [weak self, weak rows] on in
          guard let self, let rows else { return }
          hostAction(rows) { try await server.hostAutoSettle(days: on ? 7 : nil) }
        }
      guard let days else { return }
      let field = AutoSettleField(days: days) { [weak self, weak rows] days in
        guard let self, let rows else { return }
        hostAction(rows) { try await server.hostAutoSettle(days: days) }
      }
      field.isEnabled = enabled
      rows.item("Days of inactivity before auto-settle", "Any new activity un-settles a chat automatically.",
        icon: "calendar", controls: [field])
      flag(rows, server, prefs: prefs, .sidebarAutoSettleKeepPullRequests, "Keep chats with a PR",
        "Inactivity does not settle chats with a pull request. Merge and close still do.",
        icon: "arrow.triangle.branch")
    }

    func showResponseStreaming(_ rows: SettingsRows, _ server: RemoteServer, prefs: HostPreferences) {
      guard scopedProject == nil else { return }
      guard let value = prefs.responseStreamingMode else { return }
      rows.section("Response streaming")
      let full = "Wait for the full response"
      let paragraphs = "Show finished paragraphs"
      let picker = Choice("Response streaming", [full, paragraphs], value == .turn ? full : paragraphs) {
        [weak self, weak rows] label in
        guard let self, let rows else { return }
        hostAction(rows) { try await server.hostResponseStreaming(label == full ? .turn : .paragraph) }
      }
      picker.isEnabled = canWriteHostSettings()
      rows.picker("Response streaming", picker, state: value == .turn
        ? "Text appears once the agent finishes its turn."
        : "Each paragraph or code block appears as soon as it is complete.",
        icon: "text.bubble")
    }

    func restartPreferences(_ rows: SettingsRows, _ server: RemoteServer, prefs: HostPreferences) {
      rows.section("Updates")
      flag(
        rows, server, prefs: prefs, .enableProviderUpdateChecks,
        "Check provider versions",
        "Check installed provider CLIs for newer available versions and fetch model catalog updates. When off, new models may not appear.",
        icon: "arrow.clockwise")
      flag(
        rows, server, prefs: prefs, .continueThreadsAfterServerUpdate,
        "Continue chats after restarts",
        "Automatically resume interrupted chats after an update, crash, or machine restart on the selected environments.", icon: "arrow.clockwise")
      flag(
        rows, server, prefs: prefs, .terminalHost,
        "Keep terminals running when Fox restarts", "New terminals can survive a server restart.", icon: "terminal")
      rows.section("Background activity")
      flag(
        rows, server, prefs: prefs, .keepAwakeWhileAgentsWork,
        "Keep awake while agents work",
        "Stop the computer from going to sleep while agents are working, and let it sleep once they finish. Closing a laptop lid still puts it to sleep.", icon: "bolt")
    }

    func composerSettings(_ rows: SettingsRows) {
      rows.section("Composer")
      let sendKey = Choice(
        "Send shortcut", ["Return", "⌘ Return"], workspace.p.sendReturn ? "Return" : "⌘ Return"
      ) {
        [weak self] choice in self?.change { $0.sendReturn = choice == "Return" }
      }
      rows.picker(
        "Send shortcut", sendKey, state: "Choose when Enter sends a prompt or inserts a new line.", icon: "return")
      rows.section("Diffs")
      let layout = Choice("Diff layout", DiffLayoutPreference.allCases.map(\.title),
        (workspace.p.diffLayout ?? .stacked).title) { [weak self] label in
        guard let value = DiffLayoutPreference.allCases.first(where: { $0.title == label }) else { return }
        self?.change { $0.diffLayout = value }
      }
      rows.picker("Diff layout", layout,
        state: "Show diffs stacked or side by side. The toggle in the diff toolbar changes this too.",
        icon: "rectangle.split.2x1")
    }

    func showPromptSuggestions(_ rows: SettingsRows, _ server: RemoteServer, prefs: HostPreferences) {
      flag(
        rows, server, prefs: prefs, .promptSuggestionsEnabled, "Suggest next prompt",
        "Show a predicted next message in the empty composer after a turn, for providers that support it. Tab uses it on web and desktop, Space on mobile. Each is an extra cached request on your plan. Open chats may need a restart to pick up a change.",
        icon: "text.bubble")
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
      guard scopedProject == nil else { return }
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
      rows.section("Creation")
      if scopedProject != nil {
        flag(rows, server, prefs: prefs, .newWorktreesStartFromOrigin, "Start from remote",
          "Use the latest commit on the base branch’s tracked remote branch.", icon: "arrow.triangle.branch")
        return
      }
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
      flag(rows, server, prefs: prefs, .newWorktreesStartFromOrigin,
        "Start new worktrees from remote by default",
        "Uses the latest commit of the base branch’s tracked remote branch, even if its name differs. Otherwise uses the same-named branch on origin. Uses your local branch if that remote branch is missing.",
        icon: "arrow.triangle.branch")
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
        rows.item(process.name, "\(cpu)% average CPU, \(memory) memory", icon: "cpu")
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
        let state = "\(task.enabled ? timing : "Paused"), \(task.runCount) runs"
        let history =
          task.lastRunAt.map {
            ["Last run: \(Self.scheduleDate($0)) (\(task.lastRunStatus.capitalized))"]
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

  private final class AutoSettleField: NSTextField, NSTextFieldDelegate {
    private let days: Int
    private let change: (Int) -> Void

    init(days: Int, change: @escaping (Int) -> Void) {
      self.days = days
      self.change = change
      super.init(frame: .zero)
      stringValue = String(days)
      isEditable = true
      isSelectable = true
      isBezeled = true
      setAccessibilityLabel("Days of inactivity before auto-settle")
      delegate = self
    }

    required init?(coder: NSCoder) { fatalError() }

    func controlTextDidEndEditing(_ notification: Notification) {
      guard let value = Int(stringValue), (1...90).contains(value) else {
        stringValue = String(days)
        return
      }
      if value != days { change(value) }
    }

    func control(_ control: NSControl, textView: NSTextView, doCommandBy selector: Selector) -> Bool {
      if selector == #selector(cancelOperation(_:)) {
        textView.string = String(days)
        return true
      }
      return false
    }
  }
#endif
