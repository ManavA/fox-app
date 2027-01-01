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
    let rows: SettingsRows
    var page: Page
    private var loading: Task<Void, Never>?

    init(_ workspace: Workspace, _ page: Page) {
      self.workspace = workspace
      self.page = page
      s = workspace.s
      rows = SettingsRows(s)
      super.init(frame: .zero)
      appearance = workspace.appearance
      paint(s.canvas)
      addSubview(rows)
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

    override func layout() {
      super.layout()
      let width = min(744, bounds.width - 24)
      let left = floor((bounds.width - width) / 2)
      put(rows, left, 14, width, bounds.height - 24)
    }
  }

  extension Workspace {
    func openWorkLibrary(_ page: WorkLibrary.Page) {
      guard live else { return }
      if page == .importing {
        showImport()
        return
      }
      let panel =
        workLibrary
        ?? NSWindow(
          contentRect: NSRect(x: 0, y: 0, width: 620, height: 590),
          styleMask: [.titled, .closable, .resizable], backing: .buffered, defer: false)
      if workLibrary == nil { panel.center() }
      panel.isReleasedWhenClosed = false
      panel.appearanceSource = window
      panel.title = page.rawValue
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
      window.title = ScreenMask.plain(title)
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
