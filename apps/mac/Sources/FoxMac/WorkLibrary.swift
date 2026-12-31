#if !FOX_STORE
  import AppKit
  import FoxKit

  final class WorkLibrary: Surface {
    enum Page: String, CaseIterable {
      case paired = "Paired computers"
      case importing = "Import chats"
    }
    weak var workspace: Workspace?
    let s: Style
    let choice: Choice
    let rows: SettingsRows
    var page: Page
    private var loading: Task<Void, Never>?
    private var busy = false

    init(_ workspace: Workspace, _ page: Page) {
      self.workspace = workspace
      self.page = page
      s = workspace.s
      rows = SettingsRows(s)
      choice = Choice("Chats", Page.allCases.map(\.rawValue), page.rawValue) { _ in }
      super.init(frame: .zero)
      appearance = workspace.appearance
      paint(s.canvas)
      choice.choose = { [weak self] value in
        guard let self, let page = Page(rawValue: value) else { return }
        self.page = page
        render()
      }
      subviews = [choice, rows]
      render()
    }

    required init?(coder: NSCoder) { fatalError() }
    deinit { loading?.cancel() }

    func render() {
      loading?.cancel()
      rows.clear()
      needsLayout = true
      guard let workspace else { return }
      guard workspace.here.connected, let remote = workspace.hereServer as? RemoteServer else {
        rows.text("Connect to a computer to see server results.")
        return
      }
      if page == .importing {
        rows.section("Chat history")
        rows.item(
          "Claude Code and Codex", "Find chat history on this computer.",
          icon: "tray.and.arrow.down",
          controls: [rows.action("Scan", for: "chat history") { [weak self] in self?.scan(remote) }]
        )
        return
      }
      loading = Task { [weak self] in
        async let groups = try? remote.workGroups()
        async let sources = try? remote.pairedAttention()
        let data = await (groups, sources)
        guard !Task.isCancelled else { return }
        self?.showPairedNeeds(data.1, groups: data.0)
      }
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
        rows.action("Open", for: title) { [weak workspace] in workspace?.openPairedChat(url, title: title) }
      ]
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
            "Fox copies chat history into this computer.", verb: "Import"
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
      put(rows, left, 55, width, bounds.height - 65)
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
      panel.title = "Chats"
      panel.contentMinSize = NSSize(width: 500, height: 420)
      let view = WorkLibrary(self, page)
      panel.contentView = view
      workLibrary = panel
      panel.makeKeyAndOrderFront(nil)
    }

    func openPairedChat(_ url: URL, title: String) {
      let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 900, height: 720),
        styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
      window.isReleasedWhenClosed = false
      window.appearanceSource = self.window
      window.title = title
      let browser = Browser(s)
      browser.usesPreviewControls = false
      browser.address.stringValue = url.absoluteString
      window.contentView = browser
      window.center()
      window.makeKeyAndOrderFront(nil)
      browser.loadPage()
      pairedChats.removeAll { !$0.isVisible }
      pairedChats.append(window)
    }
  }
#endif
