import AppKit
import FoxKit

enum ChatLink: Equatable {
  case web(URL)
  case file(String, line: Int?)
  case chat(String, environment: String?)

  init?(_ raw: String) {
    if let url = URL(string: raw) {
      let parts = url.path.split(separator: "/").map(String.init)
      if url.scheme == "t3-thread" {
        switch (url.host, parts.count) {
        case ("v1", 1): self = .chat(parts[0], environment: nil)
        case ("v2", 2): self = .chat(parts[1], environment: parts[0])
        default: return nil
        }
        return
      }
      if url.host == "app.t3.codes", parts.count == 3, parts[0] == "threads" {
        self = .chat(parts[2], environment: parts[1])
        return
      }
    }
    if let url = webAddress(raw) {
      self = .web(url)
      return
    }
    let decoded = raw.removingPercentEncoding ?? raw
    let value: String
    if let url = URL(string: raw), url.isFileURL {
      value = url.path + (url.fragment.map { "#" + $0 } ?? "")
    } else {
      value = decoded
    }
    guard !value.isEmpty, !value.hasPrefix("//"), !value.contains(where: \.isNewline),
      let match = value.wholeMatch(of: /^([^:#]+)(?::([0-9]+)(?::[0-9]+)?|#L([0-9]+)(?:-L[0-9]+)?)?$/)
    else { return nil }
    self = .file(String(match.1), line: Int(match.2 ?? match.3 ?? ""))
  }

  var isForgeItem: Bool { forgeItem(project: "") != nil }

  func forgeItem(project: String) -> ChatForgeItem? {
    guard case .web(let url) = self, let host = url.host?.lowercased() else { return nil }
    let parts = url.path.split(separator: "/").map(String.init)
    if host == "github.com", parts.count >= 4, let number = Int(parts[3]), number > 0 {
      let repository = parts.prefix(2).joined(separator: "/")
      if parts[2] == "pull" {
        return .pullRequest(ChatPullRequestRef(projectId: project, host: host, repository: repository, number: number))
      }
      if parts[2] == "issues" {
        return .issue(ChatIssueRef(projectId: project, tracker: "github", host: host, scope: repository, key: parts[3]))
      }
    }
    if host == "linear.app", parts.count >= 3, parts[1] == "issue" {
      return .issue(ChatIssueRef(projectId: project, tracker: "linear", host: host, scope: parts[0], key: parts[2]))
    }
    return nil
  }
}

enum ProactiveChatPanel: Hashable {
  case subagents, pullRequest, changes

  static func choose(subagents: Bool, pullRequest: Bool, files: Int, lines: Int) -> Self? {
    if subagents { return .subagents }
    if pullRequest { return .pullRequest }
    return files >= 3 || lines >= 50 ? .changes : nil
  }
}

extension Workspace {
  func openSideThread(_ id: String, alternate: Bool = false) {
    if (p.sideThreadOpenTarget ?? .panel).opensInPanel(alternate: alternate), selected != nil {
      showPanel(.chat(id))
    } else {
      open(id)
    }
  }

  func openChatLink(_ target: ChatLink, in chat: String, alternate: Bool = false) {
    switch target {
    case .chat(let id, let environment):
      if let environment, let current = owner?.root.destination?.environmentID, environment != current {
        openPairedChat(id, environment: environment, source: chat, alternate: alternate)
      } else if shell.chats.contains(where: { $0.id == id }) {
        openSideThread(id, alternate: alternate)
      } else {
        report("This chat is unavailable.")
      }
    case .file(let path, let line):
      if p.fileLinkOpenTarget == .panel || inspector?.files?.superview != nil || path == "." || path.hasSuffix("/") {
        inspectFiles(path: path, line: line, chat: chat)
      } else {
        showChatFile(path, line: line, chat: chat)
      }
    case .web(let url):
      if target.isForgeItem && p.pullRequestLinksOpenInApp != false {
        showForgeLink(url, chat: chat)
      } else {
        NSWorkspace.shared.open(url)
      }
    }
  }

  private func openPairedChat(_ id: String, environment: String, source: String, alternate: Bool) {
    guard let root = owner?.root, let server = root.pairedServers[environment],
      let peer = root.pairedEnvironments.first(where: { $0.environmentID == environment }),
      root.pairedPermissions[environment] != nil else {
      report("Connect the linked environment to open this chat.")
      return
    }
    guard (p.sideThreadOpenTarget ?? .panel).opensInPanel(alternate: alternate) else {
      for app in [root] + root.children where app.destination?.environmentID == environment {
        app.workspace.open(id)
        app.main.makeKeyAndOrderFront(nil)
        return
      }
      let app = Application(server: server, live: live, destination: peer)
      app.workspace.pendingChats.insert(id)
      app.workspace.open(id)
      app.workspace.connected = true
      app.workspace.permissions = root.pairedPermissions[environment] ?? []
      if let shell = root.workspace.pairedProjectShells[environment]?.1 { app.workspace.update(shell) }
      root.retainLinkedChatWindow(app)
      if live {
        app.main.center()
        app.main.makeKeyAndOrderFront(nil)
      }
      return
    }
    guard let panel = inspector("Side chat", chatID: source) else { return }
    let conversation = Conversation(id, Draft(p), p, server, live: live)
    conversation.online = true
    conversation.report = { [weak self] in self?.report($0) }
    if let peerChat = root.workspace.pairedProjectShells[environment]?.1.chats.first(where: { $0.id == id }) {
      conversation.activeRunID = peerChat.activeRunID
      conversation.working = peerChat.status == .working
      let agent = peerChat.model?.instanceId ?? ""
      conversation.transcript.setAgent(agent.isEmpty ? "Agent" : agent.capitalized, driver: agent, vendor: nil)
    }
    panel.customContent = conversation
  }

  func showForgeLink(_ url: URL, chat: String) {
    guard let project = shell.chats.first(where: { $0.id == chat })?.projectID,
      let reference = ChatLink.web(url).forgeItem(project: project),
      let panel = inspector(reference.title, chatID: chat)
    else {
      report("Connect and open a project chat to view this link.")
      return
    }
    panel.reloadAction = { [weak panel] in
      guard let panel else { return }
      panel.loadLinkedItem(reference, url: url, reader: panel.remote as? any ChatLinkSourceControl)
    }
    panel.reload()
  }

  func showChatFile(_ path: String, line: Int?, chat: String) {
    guard connected, let reader = server as? any ProjectFilesReader else {
      report("Connect to the chat's environment to open this file.")
      return
    }
    guard let window else { return }
    let panel = NSPanel(contentRect: NSRect(x: 0, y: 0, width: 860, height: 570),
      styleMask: [.titled, .closable, .resizable], backing: .buffered, defer: false)
    panel.appearance = s.appearance
    panel.title = (path as NSString).lastPathComponent
    let scene = Surface()
    panel.contentView = scene
    let files = ProjectFilesView(reader, chat: chat, style: s,
      local: owner?.root.destination?.local == true, contentsOnly: true)
    scene.put(files, 0, 0, 860, 526)
    files.autoresizingMask = [.width, .height]
    let close = s.button("Done") { [weak panel, weak window] in
      if let panel { window?.endSheet(panel) }
    }
    close.keyEquivalent = "\u{1b}"
    scene.put(close, 774, 532, 68, 28)
    close.autoresizingMask = [.minXMargin, .minYMargin]
    window.beginSheet(panel)
    files.reload(path: path, line: line)
  }

  func offerChatPanel(checkout: Checkout? = nil) {
    guard p.proactivePanelsEnabled == true, connected, inspector == nil, let chat = current else { return }
    let children = shell.chats.filter { $0.parentID == chat.id }
    let pullRequest = chat.sidebarPullRequests?.first.flatMap { webAddress($0.url) }
      ?? checkout?.pr.flatMap { webAddress($0.url) }
    let files = checkout?.workingTree.files ?? []
    guard let kind = ProactiveChatPanel.choose(
      subagents: children.contains { $0.status == .working || $0.needsYou },
      pullRequest: pullRequest != nil, files: files.count,
      lines: files.reduce(0) { $0 + $1.insertions + $1.deletions }
    ), offeredChatPanels[chat.id, default: []].insert(kind).inserted else { return }
    switch kind {
    case .subagents:
      guard let panel = inspector("Subagents", chatID: chat.id) else { return }
      panel.status.stringValue = "Subagents"
      for child in children {
        panel.line(child.title) { [weak self] in self?.openSideThread(child.id) }
      }
    case .pullRequest:
      if let pullRequest { showForgeLink(pullRequest, chat: chat.id) }
    case .changes:
      inspectChanges()
    }
  }

  func togglePinnedChatPane() {
    let pane = p.pinnedWorkspacePane ?? .none
    if inspector?.pinnedKind == pane {
      inspector?.dismiss()
      return
    }
    switch pane {
    case .none: return
    case .terminal:
      if let terminal = leaves.first(where: { if case .terminal = $0 { return true }; return false }) {
        closePane(terminal)
      } else { addTerminal() }
    case .preview:
      if let browser = leaves.first(where: \.isBrowser) { closePane(browser) }
      else { showBrowser() }
    case .changes: toggleChanges()
    case .files: inspectFiles()
    case .ready: inspectDatabase()
    case .output, .plan:
      guard let panel = inspector(pane.title) else { return }
      panel.status.stringValue = pane.title
      panel.reloadAction = { [weak self, weak panel] in
        guard let self, let panel else { return }
        let messages = (panes[.chat(panel.chat)]?.content as? Conversation)?.transcript.items ?? []
        let text: String
        if pane == .plan {
          text = messages.last { $0.text.hasPrefix("## Proposed plan") }?.text ?? "No plan yet."
        } else {
          text = messages.filter { $0.role == .tool }.map(\.text).joined(separator: "\n\n")
        }
        let visible = text.isEmpty ? "No live output yet." : text
        if panel.patchText != visible { panel.show(visible) }
      }
      panel.reload()
    }
    inspector?.pinnedKind = pane
  }
}

final class ChatLinkLabel: NSTextField {
  var openLink: ((ChatLink, Bool) -> Void)?

  override func mouseDown(with event: NSEvent) {
    if followLink(event) { return }
    super.mouseDown(with: event)
  }

  override func otherMouseDown(with event: NSEvent) {
    if event.buttonNumber == 2, followLink(event) { return }
    super.otherMouseDown(with: event)
  }

  private func followLink(_ event: NSEvent) -> Bool {
    guard let openLink else { return false }
    let storage = NSTextStorage(attributedString: attributedStringValue)
    let manager = NSLayoutManager()
    let rect = cell?.drawingRect(forBounds: bounds) ?? bounds
    let container = NSTextContainer(containerSize: NSSize(width: rect.width, height: .greatestFiniteMagnitude))
    container.lineFragmentPadding = 0
    manager.addTextContainer(container)
    storage.addLayoutManager(manager)
    var point = convert(event.locationInWindow, from: nil)
    point.x -= rect.minX
    point.y = isFlipped ? point.y - rect.minY : rect.maxY - point.y
    guard manager.usedRect(for: container).contains(point) else { return false }
    let glyph = manager.glyphIndex(for: point, in: container)
    guard glyph < manager.numberOfGlyphs else { return false }
    let index = manager.characterIndexForGlyph(at: glyph)
    guard index < storage.length,
      let raw = storage.attribute(.link, at: index, effectiveRange: nil) as? String,
      let target = ChatLink(raw) else { return false }
    openLink(target, event.buttonNumber == 2 || event.modifierFlags.contains(.command))
    return true
  }
}

enum ChatForgeItem {
  case pullRequest(ChatPullRequestRef)
  case issue(ChatIssueRef)

  var title: String {
    switch self {
    case .pullRequest(let ref): "Pull request #\(ref.number)"
    case .issue(let ref): "Issue \(ref.key)"
    }
  }
}

struct ChatReviewFile {
  let name, patch: String

  static func read(_ patch: String) -> [Self] {
    var files = [Self]()
    var lines = [Substring]()
    func flush() {
      guard let header = lines.first, header.hasPrefix("diff --git ") else { return }
      let after = lines.first { $0.hasPrefix("+++ b/") }
      let before = lines.first { $0.hasPrefix("--- a/") }
      let name = (after ?? before).map { String($0.dropFirst(6)) } ?? String(header.dropFirst(11))
      files.append(Self(name: name, patch: lines.joined(separator: "\n")))
    }
    for line in patch.split(separator: "\n", omittingEmptySubsequences: false) {
      if line.hasPrefix("diff --git ") {
        flush()
        lines.removeAll(keepingCapacity: true)
      }
      lines.append(line)
    }
    flush()
    return files
  }
}

extension Inspector {
  func loadLinkedItem(_ reference: ChatForgeItem, url: URL, reader: (any ChatLinkSourceControl)?) {
    guard !busy else { return }
    reset()
    let outside = s.button("Open in Browser") { NSWorkspace.shared.open(url) }
    controls.addArrangedSubview(outside)
    guard let reader else {
      status.stringValue = "Linked items are unavailable on this connection."
      return
    }
    if case .pullRequest(let ref) = reference {
      controls.addArrangedSubview(s.button("Code") { [weak self] in
        self?.loadPullRequestCode(ref, reader: reader, cursor: nil)
      })
    }
    run { [self] in
      let detail: ChatLinkedItemDetail
      switch reference {
      case .pullRequest(let ref): detail = try await reader.chatPullRequest(ref)
      case .issue(let ref): detail = try await reader.chatIssue(ref)
      }
      guard !Task.isCancelled else { return }
      status.stringValue = detail.title
      previewLanguage = "markdown"
      show(detail.body.isEmpty ? "No description." : detail.body)
    }
  }

  func loadPullRequestCode(_ ref: ChatPullRequestRef, reader: any ChatLinkSourceControl, cursor: String?) {
    guard !busy else { return }
    if cursor == nil {
      doc.subviews = []
      selectedPath = nil
      show("")
    }
    status.stringValue = "Loading changes…"
    run { [self] in
      let diff = try await reader.chatPullRequestDiff(ref, cursor: cursor)
      guard !Task.isCancelled else { return }
      let files = ChatReviewFile.read(diff.patch)
      status.stringValue = files.isEmpty ? "No changes" : "Code"
      if diff.truncated { status.stringValue += " · Some changes were omitted" }
      previewLanguage = "diff"
      if let previous = doc.subviews.last, previous.identifier?.rawValue == "more" {
        previous.removeFromSuperview()
      }
      for file in files {
        line(file.name) { [weak self] in
          guard let self else { return }
          let closing = selectedPath == file.name
          selectedPath = closing ? nil : file.name
          show(closing ? "" : file.patch)
        }
      }
      if workspace?.p.diffFilesCollapsed == false, let first = files.first, selectedPath == nil {
        selectedPath = first.name
        show(first.patch)
      }
      if let next = diff.nextCursor, next != cursor {
        line("Load more files") { [weak self] in
          self?.loadPullRequestCode(ref, reader: reader, cursor: next)
        }
        doc.subviews.last?.identifier = NSUserInterfaceItemIdentifier("more")
      }
      needsLayout = true
    }
  }
}
