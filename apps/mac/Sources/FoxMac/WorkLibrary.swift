#if !FOX_STORE
  import AppKit
  import FoxKit

  final class WorkLibrary: Surface, NSSearchFieldDelegate {
    enum Page: String, CaseIterable {
      case search = "Chat search"
      case archive = "Archived"
      case needs = "Needs you"
      case groups = "Groups and races"
      case importing = "Import chats"
    }
    weak var workspace: Workspace?
    let s: Style
    let choice: Choice
    let search = LiteralSearchField()
    let rows: SettingsRows
    var page: Page
    private var loading: Task<Void, Never>?
    private var busy = false

    init(_ workspace: Workspace, _ page: Page) {
      self.workspace = workspace
      self.page = page
      s = workspace.s
      rows = SettingsRows(s)
      choice = Choice("Chats and groups", Page.allCases.map(\.rawValue), page.rawValue) { _ in }
      super.init(frame: .zero)
      appearance = workspace.appearance
      paint(s.canvas)
      search.delegate = self
      search.placeholderString = "Search chat titles and messages"
      search.setAccessibilityLabel("Search chats")
      choice.choose = { [weak self] value in
        guard let self, let page = Page(rawValue: value) else { return }
        self.page = page
        render()
      }
      subviews = [choice, search, rows]
      render()
    }

    required init?(coder: NSCoder) { fatalError() }
    deinit { loading?.cancel() }
    func controlTextDidChange(_ message: Notification) { render() }

    func render() {
      loading?.cancel()
      rows.clear()
      let searchable = page == .search || page == .archive
      search.isHidden = !searchable
      needsLayout = true
      guard let workspace else { return }
      let query = search.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
      if page == .search {
        let hits = workspace.shell.chats.filter {
          query.isEmpty || $0.title.localizedStandardContains(query)
        }
        rows.section("Chats")
        if hits.isEmpty {
          rows.item("No matching chats", "Search by title or message.", icon: "magnifyingglass")
        }
        for chat in hits.prefix(40) { chatRow(chat.id, title: chat.title) }
      } else if page == .needs {
        let local = workspace.shell.chats.filter(\.needsYou)
        rows.text("This environment", heading: true)
        for chat in local {
          chatRow(chat.id, title: chat.title, state: chat.pendingSummary ?? "Waiting for a reply")
        }
        if local.isEmpty { rows.text("No chats need attention here.") }
      }
      guard workspace.here.connected, let remote = workspace.hereServer as? RemoteServer else {
        rows.text("Connect to an environment to see server results.")
        return
      }
      if page == .search && query.count < 2 { return }
      if page == .importing {
        rows.section("Chat history")
        rows.item(
          "Claude Code and Codex", "Find chat history on this environment.",
          icon: "tray.and.arrow.down",
          controls: [rows.action("Scan", for: "chat history") { [weak self] in self?.scan(remote) }]
        )
        return
      }
      let selected = page
      loading = Task { [weak self] in
        guard let self else { return }
        do {
          switch selected {
          case .search:
            try await Task.sleep(for: .milliseconds(180))
            let matches = try await remote.searchChatHistory(String(query.prefix(200)))
            try Task.checkCancellation()
            let byID = Dictionary(
              uniqueKeysWithValues: workspace.shell.chats.map { ($0.id, $0.title) })
            if !matches.isEmpty { rows.text("Matching messages", heading: true) }
            for match in matches {
              chatRow(
                match.threadId, title: byID[match.threadId] ?? "Matching chat", state: match.snippet
              )
            }
          case .archive:
            let archive = try await remote.archivedChats()
            try Task.checkCancellation()
            let matches = archive.filter {
              query.isEmpty || $0.title.localizedStandardContains(query)
            }
            self.showArchive(matches, server: remote, searching: !query.isEmpty)
          case .groups:
            let groups = try await remote.workGroups()
            try Task.checkCancellation()
            showGroups(groups, remote: remote)
          case .needs:
            async let groups = try? remote.workGroups()
            async let sources = try? remote.pairedAttention()
            let data = await (groups, sources)
            try Task.checkCancellation()
            showPairedNeeds(data.1, groups: data.0)
          case .importing: break
          }
        } catch {
          guard !Task.isCancelled else { return }
          rows.text("Fox could not load this list. Check your connection and access.")
        }
      }
    }

    func showArchive(_ chats: [SavedChat], server: RemoteServer, searching: Bool = false) {
      rows.section("Archived chats")
      if chats.isEmpty {
        rows.item(
          searching ? "No matching chats" : "No archived chats",
          searching
            ? "Try a different title."
            : "Restore archived chats here to return them to your workspace.",
          icon: "archivebox")
      }
      for chat in chats.prefix(100) {
        let restore = rows.action("Restore", for: chat.title) { [weak self] in
          self?.perform { try await server.send(.unarchive(chat.id)) }
        }
        rows.item(chat.title, "Archived", icon: "archivebox", controls: [restore])
      }
    }

    private func openAction(_ id: String, title: String) -> ActionButton {
      rows.action("Open", for: title) { [weak self] in
        guard let self else { return }
        workspace?.open(id)
        window?.close()
      }
    }

    private func chatRow(_ id: String, title: String, state: String = "Chat") {
      rows.item(title, state, icon: "bubble.left", controls: [openAction(id, title: title)])
    }

    func showPairedNeeds(_ sources: [PairedAttentionSource]?, groups: WorkGroups?) {
      rows.section("Paired computers")
      let listed = Set(
        (sources ?? []).flatMap { source in
          source.threads.map { PeerChat(environment: source.environmentId, thread: $0.threadId) }
        })
      for source in sources ?? [] {
        for thread in source.threads {
          let open = peerChatAction(
            thread.threadId, environment: source.environmentId, title: thread.title)
          rows.item(
            thread.title,
            source.label + (thread.failed == true ? " (Failed)" : " (Waiting for a reply)"),
            icon: "bubble.left",
            controls: open)
        }
        switch source.status {
        case "limited":
          rows.item(
            source.label, "Only delegated worker requests are available with this access.",
            icon: "lock")
        case "unavailable":
          rows.item(source.label, "Could not check this computer.", icon: "wifi.slash")
        case "partial":
          rows.item(
            source.label, "Some requests could not be loaded.", icon: "exclamationmark.circle")
        default: break
        }
      }
      let remote = (groups?.swarms ?? []).flatMap { group in
        group.workers.filter { $0.environmentId != group.environmentId && $0.pendingRequest != nil }
      }
      var shown = listed
      for worker in remote {
        if let id = worker.threadId,
          !shown.insert(PeerChat(environment: worker.environmentId, thread: id)).inserted
        {
          continue
        }
        let machine = groups?.computers?.first { $0.environmentId == worker.environmentId }?.label
        let open =
          worker.threadId.map {
            peerChatAction($0, environment: worker.environmentId, title: worker.title)
          } ?? []
        rows.item(
          worker.title,
          [machine ?? "Paired computer", worker.pendingRequest?.summary].compactMap { $0 }
            .joined(separator: ", "), icon: "bubble.left", controls: open)
      }
      if sources == nil || groups == nil {
        rows.item(
          "Some computers could not be checked", "Check the connection and access.",
          icon: "wifi.slash",
          controls: [
            rows.action("Refresh", for: "paired computers") { [weak self] in self?.render() }
          ])
      } else if listed.isEmpty, remote.isEmpty,
        sources?.allSatisfy({ $0.status == "ready" }) == true
      {
        rows.item(
          "Nothing waiting", "Requests from paired computers appear here.",
          icon: "checkmark.circle")
      }
    }

    private struct PeerChat: Hashable {
      let environment, thread: String
    }

    private func peerChatAction(_ thread: String, environment: String, title: String) -> [NSView] {
      guard let workspace, let destination = workspace.here.destination else { return [] }
      let url = destination.base.appending(component: "linked")
        .appending(component: destination.environmentID).appending(component: environment)
        .appending(component: thread)
      return [
        rows.action("Open", for: title) { [weak self] in
          guard let self, let window else { return }
          let browser = Browser(s)
          browser.usesPreviewControls = false
          browser.address.stringValue = url.absoluteString
          window.contentView = browser
          browser.loadPage()
        }
      ]
    }

    func showGroups(_ groups: WorkGroups, remote: RemoteServer) {
      rows.section("Workers")
      let state = "\(groups.running) of \(groups.limit) workers running"
      let refresh = rows.action("Refresh", for: "groups and races") { [weak self] in self?.render()
      }
      if let chat = workspace?.current {
        let start = rows.action("Start", for: "agent group") { [weak self] in
          self?.startGroup(remote, chat: chat.id)
        }
        rows.item("New group", state, icon: "person.2", controls: [refresh, start])
      } else {
        rows.item(
          "Groups and races", groups.swarms.isEmpty ? "Open a chat to start a group." : state,
          icon: "person.2", controls: [refresh])
      }
      for group in groups.swarms.prefix(40) {
        rows.section(group.race == nil ? "Agent group" : "Race")
        var leadActions: [NSView] = [openAction(group.leadThreadId, title: group.title)]
        if group.race?.canUndo == true {
          leadActions.append(
            rows.action("Undo", for: "kept result", destructive: true) { [weak self] in
              self?.confirm(
                "Undo the kept result?", "Fox reverses the changes brought back from the worker.",
                verb: "Undo"
              ) {
                await self?.chooseRace(remote, group, worker: nil)
              }
            })
        }
        if group.stoppedAt == nil {
          leadActions.append(
            rows.action("Stop", for: group.title, destructive: true) { [weak self] in
              self?.confirm(
                "Stop \(group.title)?", "This stops the group’s active workers.", verb: "Stop"
              ) {
                self?.perform { try await remote.stopWorkGroup(group.swarmId) }
              }
            })
        }
        let lead = workspace?.shell.chats.first { $0.id == group.leadThreadId }
        let instance = lead?.model?.instanceId ?? ""
        let provider = workspace?.here.providers.first { $0.instanceId == instance }
        rows.item(
          group.title, group.stoppedAt == nil ? "Lead chat" : "Lead chat (Stopped)",
          image: provider?.icon(s) ?? s.providerIcon(driver: instance, name: group.title),
          controls: leadActions)
        for worker in group.workers {
          let machine =
            groups.computers?.first { $0.environmentId == worker.environmentId }?.label
            ?? (worker.environmentId == group.environmentId ? "This computer" : "Paired computer")
          let state = [machine, worker.state.capitalized, worker.duration].compactMap { $0 }
            .joined(separator: ", ")
          let provider = workspace?.here.providers.first { $0.instanceId == worker.provider }
          var actions: [NSView] = []
          if let id = worker.threadId, worker.environmentId == group.environmentId {
            actions.append(openAction(id, title: worker.title))
          }
          if let race = group.race, race.kept == nil,
            race.availableWorkerIds?.contains(worker.workerId)
              ?? ((worker.changedFiles?.count ?? 0) > 0)
          {
            actions.append(
              rows.action("Keep", for: worker.title) { [weak self] in
                self?.confirm(
                  "Keep \(worker.title)?",
                  "Fox brings this worker’s changes back to the lead chat.",
                  verb: "Keep"
                ) {
                  await self?.chooseRace(remote, group, worker: worker.workerId)
                }
              })
          }
          let details = worker.pendingRequest?.summary.map { [$0] } ?? []
          rows.item(
            worker.title, state, image: provider?.icon(s, model: worker.model)
              ?? s.providerIcon(driver: worker.provider ?? "", name: worker.title, model: worker.model),
            details: details, controls: actions)
        }
        let computers = groups.computers ?? []
        if group.stoppedAt == nil && !computers.isEmpty {
          let labels = ["Automatic"] + computers.map(\.label)
          let current = computers.firstIndex { $0.environmentId == group.runOn }.map { $0 + 1 } ?? 0
          let choice = Choice("Worker computer", labels, labels[current]) { [weak self] label in
            guard let self, let index = labels.firstIndex(of: label), index != current else {
              return
            }
            let host = index == 0 ? nil : computers[index - 1].environmentId
            perform { try await remote.workGroupHost(group.swarmId, host: host) }
          }
          rows.picker(
            "Worker computer", choice, state: "Where new workers run", icon: "desktopcomputer")
        }
      }
    }

    private func startGroup(_ server: RemoteServer, chat: String) {
      guard let window, !busy else { return }
      let alert = NSAlert()
      alert.messageText = "Start agent group"
      alert.informativeText =
        "Describe one worker task per line. Fox runs each task in a separate checkout."
      alert.addButton(withTitle: "Start Group")
      alert.buttons[0].keyEquivalent = ""
      alert.addButton(withTitle: "Cancel")
      let scroll = NSTextView.scrollableTextView()
      scroll.frame = NSRect(x: 0, y: 0, width: 390, height: 130)
      guard let text = scroll.documentView as? NSTextView else { return }
      text.isRichText = false
      text.setAccessibilityLabel("Worker tasks")
      alert.accessoryView = scroll
      alert.beginSheetModal(for: window) { [weak self] result in
        guard let self, result == .alertFirstButtonReturn else { return }
        let tasks = text.string.split(whereSeparator: \.isNewline)
          .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }
        guard (1...4).contains(tasks.count) else {
          rows.text("Enter one to four worker tasks to start the group.")
          return
        }
        perform { try await server.startWorkGroup(chat, tasks: tasks) }
      }
    }

    private func chooseRace(
      _ server: RemoteServer, _ group: WorkGroups.Group, worker: String?,
      discard: [String]? = nil, programs: [ChatRewind.Program]? = nil
    ) async {
      guard !busy else { return }
      busy = true
      do {
        let outcome = try await server.chooseRace(
          group, worker: worker, discard: discard, programs: programs)
        busy = false
        switch outcome {
        case .done: render()
        case .confirmDiscard:
          rows.text("Fox could not identify the changes it would discard. Refresh the race first.")
        case .discard(let ids):
          guard discard == nil, !ids.isEmpty,
            ids.allSatisfy({ id in
              group.workers.contains { $0.workerId == id && $0.workerId != worker }
            })
          else {
            rows.text("The race changed. Refresh to see the current results.")
            return
          }
          let titles = group.workers.filter { ids.contains($0.workerId) }.map(\.title)
          confirm("Discard these results?", titles.joined(separator: "\n"), verb: "Discard Results")
          {
            await self.chooseRace(server, group, worker: worker, discard: ids, programs: programs)
          }
        case .running(let running):
          guard !running.isEmpty, running.count <= 12,
            running.allSatisfy({ $0.pid > 1 }), programs != running
          else {
            rows.text("Fox could not safely confirm which running programs to stop.")
            return
          }
          confirm(
            "Stop these programs?",
            running.map { $0.name + ": " + $0.command }.joined(separator: "\n"),
            verb: "Stop and Continue"
          ) {
            await self.chooseRace(
              server, group, worker: worker, discard: discard, programs: running)
          }
        }
      } catch {
        busy = false
        rows.text("Fox could not confirm the race change. Refresh before retrying.")
      }
    }

    func showCandidates(_ candidates: [AgentImportCandidate], server: RemoteServer) {
      rows.clear()
      rows.section("Chat history")
      let scan = rows.action("Scan", for: "chat history") { [weak self] in self?.scan(server) }
      rows.item(
        "Claude Code and Codex",
        candidates.isEmpty ? "No importable chats found." : "Choose a project to import.",
        icon: "tray.and.arrow.down", controls: [scan])
      for candidate in candidates
      where candidate.sources.contains("codex") || candidate.sources.contains("claudeAgent") {
        let sources = candidate.sources.filter { $0 == "codex" || $0 == "claudeAgent" }
          .map { $0 == "codex" ? "Codex" : "Claude Code" }
        let state =
          "\(candidate.threadCount) chats from " + sources.joined(separator: ", ")
          + (candidate.alreadyImported ? " (Previously imported)" : "")
        let action = rows.action("Import", for: candidate.title) { [weak self] in
          guard let self, let workspace else { return }
          confirm(
            "Import chats for \(candidate.title)?",
            "Fox copies chat history into this environment.", verb: "Import"
          ) {
            self.run {
              let project =
                candidate.projectId
                ?? workspace.shell.projects.first(where: { $0.path == candidate.path })?.id
              let id = project ?? UUID().uuidString
              if project == nil {
                try await server.send(
                  .newProject(id: id, title: candidate.title, path: candidate.path))
              }
              let result = try await server.importAgentChats(project: id, root: candidate.path)
              return "Imported \(result.importedCount) chats. Skipped \(result.skippedCount)."
            }
          }
        }
        rows.item(candidate.title, state, icon: "folder", controls: [action])
      }
    }

    private func scan(_ server: RemoteServer) {
      loading?.cancel()
      rows.clear()
      rows.text("Scanning…")
      loading = Task { [weak self] in
        do {
          let candidates = try await server.agentImportCandidates()
          try Task.checkCancellation()
          self?.showCandidates(candidates, server: server)
        } catch {
          if !Task.isCancelled { self?.rows.text("Fox could not scan for chats.") }
        }
      }
    }

    private func confirm(
      _ title: String, _ info: String, verb: String, action: @escaping () async -> Void
    ) {
      guard let window, !busy else { return }
      let alert = NSAlert()
      alert.messageText = title
      alert.informativeText = info
      alert.addButton(withTitle: "Cancel")
      alert.addButton(withTitle: verb)
      alert.beginSheetModal(for: window) {
        if $0 == .alertSecondButtonReturn { Task { await action() } }
      }
    }

    private func perform(_ action: @escaping () async throws -> Void) {
      run {
        try await action()
        return nil
      }
    }

    private func run(_ action: @escaping () async throws -> String?) {
      guard !busy else { return }
      busy = true
      Task {
        defer { busy = false }
        do {
          if let result = try await action() {
            rows.clear()
            rows.text(result)
          } else {
            render()
          }
        } catch {
          rows.text("Fox could not confirm the change. Refresh before trying again.")
        }
      }
    }

    override func layout() {
      super.layout()
      let width = min(744, bounds.width - 24)
      let left = floor((bounds.width - width) / 2)
      put(choice, left + 10, 14, 164, 27)
      if !search.isHidden { put(search, left + width - 260, 14, 248, 27) }
      put(rows, left, 55, width, bounds.height - 65)
    }
  }

  extension WorkGroups.Group.Worker {
    fileprivate var duration: String? {
      guard let startedAt else { return nil }
      let format = ISO8601DateFormatter()
      func date(_ value: String) -> Date? {
        format.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let result = format.date(from: value) { return result }
        format.formatOptions = [.withInternetDateTime]
        return format.date(from: value)
      }
      guard let start = date(startedAt) else { return nil }
      let elapsed = max(0, (endedAt.flatMap(date) ?? .now).timeIntervalSince(start))
      let units = DateComponentsFormatter()
      units.allowedUnits = elapsed >= 3600 ? [.hour, .minute] : [.minute, .second]
      units.unitsStyle = .abbreviated
      return units.string(from: elapsed)
    }
  }

  extension Workspace {
    func openWorkLibrary(_ page: WorkLibrary.Page) {
      guard live else { return }
      let panel =
        workLibrary
        ?? NSWindow(
          contentRect: NSRect(x: 0, y: 0, width: 620, height: 590),
          styleMask: [.titled, .closable, .resizable], backing: .buffered, defer: false)
      if workLibrary == nil { panel.center() }
      panel.isReleasedWhenClosed = false
      panel.appearanceSource = window
      panel.title = "Chats and groups"
      panel.contentMinSize = NSSize(width: 500, height: 420)
      let view = WorkLibrary(self, page)
      panel.contentView = view
      workLibrary = panel
      panel.makeKeyAndOrderFront(nil)
      if !view.search.isHidden { panel.makeFirstResponder(view.search) }
    }
  }
#endif
