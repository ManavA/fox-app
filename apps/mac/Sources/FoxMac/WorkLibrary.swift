#if !FOX_STORE
  import AppKit
  import FoxKit

  final class WorkLibrary: Surface, NSSearchFieldDelegate {
    enum Page: String, CaseIterable {
      case search = "Chat search"
      case archive = "Archive"
      case needs = "Needs you"
      case groups = "Groups and races"
      case importing = "Import chats"
    }
    weak var workspace: Workspace?
    let s: Style
    let choice: Choice
    let search = NSSearchField()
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
        for chat in hits.prefix(40) { chatButton(chat.id, title: chat.title) }
      } else if page == .needs {
        let local = workspace.shell.chats.filter(\.needsYou)
        rows.text("This environment", heading: true)
        for chat in local {
          chatButton(chat.id, title: chat.title)
          if let pending = chat.pendingSummary { rows.text(pending) }
        }
        if local.isEmpty { rows.text("No chats need attention here.") }
      }
      guard workspace.connected, let remote = workspace.server as? RemoteServer else {
        rows.text("Connect to an environment to see server results.")
        return
      }
      if page == .search && query.count < 2 { return }
      if page == .importing {
        rows.text("Load chat history from Claude Code and Codex projects on this environment.")
        rows.button("Scan for chats") { [weak self] in self?.scan(remote) }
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
              chatButton(match.threadId, title: byID[match.threadId] ?? "Open matching chat")
              rows.text(match.snippet)
            }
          case .archive:
            let archive = try await remote.archivedChats()
            try Task.checkCancellation()
            let matches = archive.filter {
              query.isEmpty || $0.title.localizedStandardContains(query)
            }
            if matches.isEmpty {
              rows.text(query.isEmpty ? "No archived chats." : "No matching archived chats.")
            }
            for chat in matches.prefix(100) {
              rows.text(chat.title)
              rows.button("Restore \(chat.title)") { [weak self] in
                self?.perform {
                  try await remote.send(.unarchive(chat.id))
                }
              }
            }
          case .groups, .needs:
            let groups = try await remote.workGroups()
            try Task.checkCancellation()
            if selected == .needs {
              showRemoteNeeds(groups)
            } else {
              showGroups(groups, remote: remote)
            }
          case .importing: break
          }
        } catch {
          guard !Task.isCancelled else { return }
          rows.text("Fox could not load this list. Check your connection and access.")
        }
      }
    }

    private func chatButton(_ id: String, title: String) {
      rows.button(title) { [weak self] in
        guard let self else { return }
        workspace?.open(id)
        window?.close()
      }
    }

    func showRemoteNeeds(_ groups: WorkGroups) {
      rows.text("Workers on paired computers", heading: true)
      let workers = groups.swarms.flatMap(\.workers).filter { $0.pendingRequest != nil }
      let own = workspace?.owner?.root.destination?.environmentID
      let remote = workers.filter { $0.environmentId != own && own != nil }
      if remote.isEmpty { rows.text("No paired workers need attention.") }
      for worker in remote {
        let machine = groups.computers?.first { $0.environmentId == worker.environmentId }?.label
        rows.text([worker.title, machine].compactMap { $0 }.joined(separator: " · "))
        if let pending = worker.pendingRequest?.summary { rows.text(pending) }
      }
    }

    func showGroups(_ groups: WorkGroups, remote: RemoteServer) {
      rows.text("\(groups.running) of \(groups.limit) workers running")
      if groups.swarms.isEmpty { rows.text("No groups or races.") }
      if let chat = workspace?.current {
        rows.button("Start agent group…") { [weak self] in self?.startGroup(remote, chat: chat.id) }
      }
      for group in groups.swarms.prefix(40) {
        rows.text(group.title, heading: true)
        chatButton(group.leadThreadId, title: "Open lead chat")
        for worker in group.workers {
          let machine =
            worker.environmentId == group.environmentId
            ? nil : groups.computers?.first { $0.environmentId == worker.environmentId }?.label
          let names: [String?] = [worker.title, worker.model, machine, worker.state.capitalized]
          rows.text(names.compactMap { $0 }.joined(separator: " · "))
          if let id = worker.threadId, worker.environmentId == group.environmentId {
            chatButton(id, title: "Open \(worker.title)")
          }
          if let race = group.race, race.kept == nil,
            race.availableWorkerIds?.contains(worker.workerId)
              ?? ((worker.changedFiles?.count ?? 0) > 0)
          {
            rows.button("Keep this result…") { [weak self] in
              self?.confirm(
                "Keep \(worker.title)?", "Fox brings this worker’s changes back to the lead chat.",
                verb: "Keep"
              ) {
                await self?.chooseRace(remote, group, worker: worker.workerId)
              }
            }
          }
        }
        if group.race?.canUndo == true {
          rows.button("Undo kept result…") { [weak self] in
            self?.confirm(
              "Undo the kept result?", "Fox reverses the changes brought back from the worker.",
              verb: "Undo"
            ) {
              await self?.chooseRace(remote, group, worker: nil)
            }
          }
        }
        if group.stoppedAt == nil {
          let computers = groups.computers ?? []
          if !computers.isEmpty {
            let labels = ["Automatic"] + computers.map(\.label)
            let current =
              computers.firstIndex { $0.environmentId == group.runOn }.map { $0 + 1 } ?? 0
            rows.picker(
              "Run new workers on",
              Choice("Worker computer", labels, labels[current]) { [weak self] label in
                guard let self, let index = labels.firstIndex(of: label), index != current else {
                  return
                }
                let host = index == 0 ? nil : computers[index - 1].environmentId
                perform { try await remote.workGroupHost(group.swarmId, host: host) }
              })
          }
          rows.button("Stop group…") { [weak self] in
            self?.confirm(
              "Stop \(group.title)?", "This stops the group’s active workers.", verb: "Stop"
            ) {
              self?.perform { try await remote.stopWorkGroup(group.swarmId) }
            }
          }
        }
      }
      rows.button("Refresh") { [weak self] in self?.render() }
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
            running.map { $0.name + " · " + $0.command }.joined(separator: "\n"),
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
      if candidates.isEmpty { rows.text("No Claude Code or Codex chats found.") }
      for candidate in candidates
      where candidate.sources.contains("codex") || candidate.sources.contains("claudeAgent") {
        rows.text(candidate.title, heading: true)
        let sources = candidate.sources.filter { $0 == "codex" || $0 == "claudeAgent" }
          .map { $0 == "codex" ? "Codex" : "Claude Code" }
        rows.text("\(candidate.threadCount) chats · " + sources.joined(separator: ", "))
        if candidate.alreadyImported { rows.text("This project already has imported chats.") }
        rows.button("Import \(candidate.title)…") { [weak self] in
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
      put(choice, 16, 12, 184, 28)
      if !search.isHidden { put(search, 216, 12, bounds.width - 232, 28) }
      put(rows, 16, 54, bounds.width - 30, bounds.height - 65)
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
