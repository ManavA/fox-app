import AppKit
import FoxKit

enum ChatLink: Equatable {
  case web(URL)
  case file(String, line: Int?)
  case chat(String, environment: String?)

  init?(attribute: Any) {
    if let url = attribute as? URL, let file = TranscriptFileLink(url: url) {
      self = .file(file.path, line: file.line)
    } else if let raw = (attribute as? URL)?.absoluteString ?? attribute as? String {
      self.init(raw)
    } else { return nil }
  }

  func opensAlternate(_ event: NSEvent?) -> Bool {
    guard let event else { return false }
    if case .web = self {
      return event.buttonNumber == 2 || !event.modifierFlags.intersection([.command, .option, .shift, .control]).isEmpty
    }
    return event.buttonNumber == 2 || event.modifierFlags.contains(.command)
  }

  init?(_ raw: String) {
    if let url = URL(string: raw) {
      if let link = ChatLink(address: url) { self = link; return }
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
    let authority = host + (url.port.map { ":\($0)" } ?? "")
    let parts = url.path.split(separator: "/").map(String.init)
    func request(_ host: String, _ repository: ArraySlice<String>, _ number: String) -> ChatForgeItem? {
      guard let value = Int(number), value > 0, value <= 9_007_199_254_740_991,
        number.utf8.allSatisfy({ (48...57).contains($0) }) else { return nil }
      return .pullRequest(ChatPullRequestRef(projectId: project, host: host,
        repository: repository.joined(separator: "/").lowercased(), number: value))
    }
    if let marker = parts.indices.first(where: {
      $0 >= 2 && $0 + 2 < parts.count && parts[$0] == "-" && parts[$0 + 1] == "merge_requests"
    }) {
      return request(authority, parts[..<marker], parts[marker + 2])
    }
    if let path = URLComponents(url: url, resolvingAgainstBaseURL: false)?.percentEncodedPath,
      let match = path.firstMatch(of: #/^\/(?!groups\/)([^/]+(?:\/[^/]+)+)\/-\/(?:issues(?:\/incident)?|work_items)\/([0-9]+)(?:\/|$)/#),
      let number = Int(match.2), number > 0, number <= 9_007_199_254_740_991 {
      return .issue(ChatIssueRef(projectId: project, tracker: "gitlab", host: authority,
        scope: match.1.lowercased(), key: String(number)))
    }
    if parts.count >= 5, ["cursor.com", "www.cursor.com"].contains(host),
      parts[0] == "codebase", parts[3] == "pull" {
      return request("origin.cursor.com", parts[1..<3], parts[4])
    }
    if parts.count >= 5, let marker = parts.firstIndex(of: "_git"),
      marker > 0, marker + 3 < parts.count, parts[marker + 2].lowercased() == "pullrequest",
      host == "dev.azure.com" || host.hasSuffix(".visualstudio.com") {
      return request(authority, parts[...(marker + 1)], parts[marker + 3])
    }
    if parts.count >= 4, !["cursor.com", "www.cursor.com"].contains(host) {
      if parts[2] == "pull" || parts[2] == "pulls" && (host == "git.cafe" || host.hasSuffix(".git.cafe"))
        || parts[2] == "pull-requests" && host == "bitbucket.org" {
        return request(authority, parts.prefix(2), parts[3])
      }
      if parts[2] == "issues", ["github.com", "www.github.com"].contains(host),
        let number = Int(parts[3]), number > 0 {
        return .issue(ChatIssueRef(projectId: project, tracker: "github", host: host,
          scope: parts.prefix(2).joined(separator: "/").lowercased(), key: parts[3]))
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
      if usesWorkspaceTabs {
        showPanel(.chat(id))
      } else if let source = current?.id {
        showSideConversation(id, source: source, info: shell.chats.first { $0.id == id })
      }
    } else {
      open(id)
    }
  }

  func openChatLink(_ target: ChatLink, in chat: String, alternate: Bool = false) {
    switch target {
    case .chat(let id, let environment):
      if let id = linkedChat(id, environment: environment, from: chat) { openSideThread(id, alternate: alternate) }
    case .file(let path, let line):
      if (usesWorkspaceTabs && leaves.contains(.chat(chat))) || p.fileLinkOpenTarget == .panel
        || path == "." || path.hasSuffix("/") || path.hasSuffix("\\") {
        inspectFiles(path: path, line: line, chat: chat)
      } else {
        showChatFile(path, line: line, chat: chat)
      }
    case .web(let url):
      if !alternate, p.pullRequestLinksOpenInApp != false, showForgeLink(url, chat: chat) { return }
      if !alternate, p.browserLinkTarget == .app {
        openTerminalWebLink(url, external: false, chat: chat)
        return
      }
      openExternalChatURL(url)
    }
  }

  /// The chat on its computer, or nil after showing it to read or saying why it cannot be opened.
  func linkedChat(_ id: String, environment: String?, from chat: String) -> String? {
    let id = joinedChat(id, environment: environment, from: chat)
    if let environment = ComputerID.computer(id), computer(for: id) == nil {
      readLinkedChat(ComputerID.local(id), on: environment, from: chat)
    } else if ComputerID.computer(id) != nil, !knowsChats(of: id) {
      report("\(computer(for: id)?.name ?? "This computer") is not connected.")
    } else if shell.chats.contains(where: { $0.id == id }) {
      return id
    } else {
      report("This chat is unavailable.")
    }
    return nil
  }

  private func joinedChat(_ id: String, environment: String?, from chat: String) -> String {
    guard let environment else { return ComputerID.join(ComputerID.computer(chat), id) }
    let home = owner?.root.homeID
    return home == nil || environment == home ? id : ComputerID.join(environment, id)
  }

  func openExternalChatURL(_ url: URL) {
    if let externalChatLinkOpen { externalChatLinkOpen(url) }
    else { Outside.open(url) }
  }

  private func showSideConversation(
    _ id: String, source: String, info: Chat?
  ) {
    guard let panel = inspector("Side chat", chatID: source) else { return }
    let conversation = self.conversation(id)
    conversation.online = facts(for: id).connected
    conversation.report = { [weak self] in self?.report($0) }
    if let peerChat = info {
      conversation.activeRunID = peerChat.activeRunID
      conversation.working = peerChat.status == .working
      let agent = peerChat.model?.instanceId ?? ""
      conversation.transcript.setAgent(agent.isEmpty ? "Agent" : agent.capitalized, driver: agent, vendor: nil)
    }
    panel.customContent = conversation
  }

  func forgeProjects(for chat: String) -> [Project] {
    let computer = ComputerID.computer(chat)
    return shell.projects.filter { ComputerID.computer($0.id) == computer }
  }

  func forgeTarget(_ url: URL, projectID: String?, projects: [Project]) -> ChatForgeItem? {
    guard let reference = ChatLink.web(url).forgeItem(project: projectID ?? "") else { return nil }
    let ordered = projects.filter { $0.id == projectID } + projects.filter { $0.id != projectID }
    if case .issue(let ref) = reference {
      guard ref.tracker == "gitlab" else { return projectID == nil ? nil : reference }
      return gitLabIssueTarget(ref, hostname: url.host?.lowercased() ?? ref.host, projects: ordered)
    }
    guard case .pullRequest(let ref) = reference else { return nil }
    let exact = ordered.first { $0.repositoryKey?.lowercased() == "\(ref.host)/\(ref.repository)" }
    let sameHost = ordered.first { $0.repositoryKey?.lowercased().hasPrefix(ref.host + "/") == true }
    let workspaceFolder = ordered.first { $0.id == projectID && $0.repositoryKey == nil }
    guard let project = exact ?? sameHost ?? workspaceFolder else { return nil }
    return ChatLink.web(url).forgeItem(project: project.id)
  }

  private func gitLabIssueTarget(_ ref: ChatIssueRef, hostname: String, projects: [Project]) -> ChatForgeItem? {
    let matches = projects.compactMap { project -> (id: String, binding: GitLabIssueBinding)? in
      guard let binding = project.gitLabIssueBinding,
        binding.host == ref.host || binding.host == hostname else { return nil }
      return (project.id, binding)
    }
    let onAuthority = matches.filter { $0.binding.host == ref.host }
    let bound = onAuthority.isEmpty ? matches : onAuthority
    guard let lender = bound.first(where: { $0.binding.scopes.contains(ref.scope) }) ?? bound.first else { return nil }
    return .issue(ChatIssueRef(projectId: lender.id, tracker: ref.tracker,
      host: lender.binding.host, scope: ref.scope, key: ref.key))
  }

  @discardableResult
  func showForgeLink(_ url: URL, chat: String) -> Bool {
    let project = shell.chats.first { $0.id == chat }?.projectID
    guard let reference = forgeTarget(url, projectID: project, projects: forgeProjects(for: chat)) else { return false }
    if case .pullRequest = reference, showPullRequest(url.absoluteString, chat: chat) { return true }
    guard let panel = inspector(reference.title, chatID: chat) else { return false }
    configureForgePanel(panel, ref: reference, url: url, reader: panel.remote as? any ChatLinkSourceControl)
    return true
  }

  private func configureForgePanel(
    _ panel: Inspector, ref: ChatForgeItem, url: URL, reader: (any ChatLinkSourceControl)?
  ) {
    panel.reloadAction = { [weak panel] in
      panel?.loadLinkedItem(ref, url: url, reader: reader)
    }
    panel.reload()
  }

  func showChatFile(_ path: String, line: Int?, chat: String, remoteReader: (any ProjectFilesReader)? = nil) {
    guard facts(for: chat).connected, let reader = remoteReader ?? (self.server(for: chat) as? any ProjectFilesReader) else {
      report("Connect to the chat's computer to open this file.")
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
      local: remoteReader == nil && facts(for: chat).destination?.local == true, contentsOnly: true,
      writer: remoteReader == nil ? fileWriter(reader, chat: chat) : nil)
    files.favorite = p.favoriteDraftEditor
    files.editorWriteBlock = { [weak self] in self?.fileEditorWriteBlock(chat) }
    if remoteReader == nil, let show = filePageOpener(chat: chat) {
      files.showInBrowser = { [weak panel, weak window] path in
        if let panel { window?.endSheet(panel) }
        show(path)
      }
    }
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

  @discardableResult
  func showSubagents(of chat: String) -> Bool {
    guard let panel = inspector("Subagents", chatID: chat) else { return false }
    panel.reloadAction = { [weak self, weak panel] in
      guard let self, let panel else { return }
      refreshSubagentRoster(panel)
    }
    panel.reload()
    return true
  }

  private func refreshSubagentRoster(_ panel: Inspector) {
    let children = shell.chats.filter { $0.parentID == panel.chat }
    let running = shell.chats.first { $0.id == panel.chat }?.runningHelperCount ?? 0
    panel.updateSubagentRoster(children, running: running)
  }

  func offerChatPanel(previous: Chat? = nil) {
    if let panel = inspector, panel.subagentRoster != nil {
      refreshSubagentRoster(panel)
    }
    guard p.proactivePanelsEnabled == true, here.connected, let chat = current else { return }
    let children = shell.chats.filter { $0.parentID == chat.id }
    let activeChildren = (chat.runningHelperCount ?? 0) > 0 || children.contains { $0.status == .working || $0.needsYou }
    let pullRequests = chat.sidebarPullRequests?.compactMap { entry -> (URL, ChatPullRequestRef)? in
      guard let url = webAddress(entry.url),
        case .pullRequest(let reference) = self.forgeTarget(url, projectID: chat.projectID, projects: self.shell.projects)
      else { return nil }
      return (url, reference)
    } ?? []
    if inspector == nil, workspaceBesideSurface == nil {
      // What opens by itself never takes the keys from a message that a person writes.
      let chosen = selected, keys = window?.firstResponder
      defer {
        if let chosen, inspector != nil, leaves.contains(chosen), selected != chosen {
          focus(chosen)
          if let keys { window?.makeFirstResponder(keys) }
        }
      }
      if activeChildren {
        if offeredChatPanels[chat.id, default: []].insert(.subagents).inserted { showSubagents(of: chat.id) }
      } else {
        let observed = offeredPullRequests[chat.id] ?? []
        let references = Set(pullRequests.map { $0.1 })
        if references.isEmpty {
          offeredPullRequests[chat.id] = nil
        } else if references != observed {
          let opened: Bool
          if references.count > 1 {
            opened = showLinkedItems(chat.id)
          } else if let first = pullRequests.first {
            opened = showForgeLink(first.0, chat: chat.id)
          } else {
            opened = false
          }
          if opened { offeredPullRequests[chat.id] = references }
        }
      }
    }

    guard chat.status == .done, chat.activeRunID == nil, let run = chat.resultID,
      proactiveTurnSeen[chat.id] != run, pullRequests.isEmpty, !activeChildren,
      previous?.id != chat.id || previous?.activeRunID == nil || previous?.activeRunID == run else { return }
    guard inspector == nil else {
      proactiveTurnSeen[chat.id] = run
      return
    }
    let read: (String, String) async throws -> CompletedTurnChanges
    if let proactiveTurnRead { read = proactiveTurnRead }
    else if let remote = server as? RemoteServer {
      read = { try await remote.completedTurnChanges(chat: $0, run: $1) }
    } else { return }
    let prior = proactiveTurnRequest
    if prior?.chat == chat.id, prior?.run == run {
      if prior?.revision != inspectorRevision { proactiveTurnSeen[chat.id] = run }
      if proactiveTurnTask != nil || prior?.revision != inspectorRevision { return }
    }
    proactiveTurnTask?.cancel()
    let revision = inspectorRevision
    proactiveTurnRequest = (chat.id, run, revision)
    proactiveTurnTask = Task { [weak self] in
      defer {
        if self?.proactiveTurnRequest?.revision == revision, self?.proactiveTurnRequest?.run == run {
          self?.proactiveTurnTask = nil
        }
      }
      for delay in [0, 1, 2, 4, 8] {
        if delay > 0 { try? await Task.sleep(for: .seconds(delay)) }
        guard !Task.isCancelled, self?.inspectorRevision == revision else { return }
        let response = try? await read(chat.id, run)
        guard let self, !Task.isCancelled, p.proactivePanelsEnabled == true, here.connected,
          current?.id == chat.id, current?.resultID == run, current?.activeRunID == nil,
          inspector == nil, inspectorRevision == revision else { return }
        switch response {
        case .waiting, nil: continue
        case .belowThreshold:
          proactiveTurnSeen[chat.id] = run
          return
        case .ready(let patch):
          proactiveTurnSeen[chat.id] = run
          guard !patch.isEmpty, let panel = inspector("Changes", chatID: chat.id) else { return }
          panel.showingChanges = true
          panel.changesScope = .turn
          panel.proactiveTurnPatch = patch
          panel.reload()
          return
        }
      }
    }
  }

  var canOpenChatOutput: Bool {
    guard let command = focused?.transcript.outputCommand else { return false }
    return command.activityInProgress || canStreamChatOutput
  }

  private var canStreamChatOutput: Bool {
    here.connected && (!(server is RemoteServer) || here.serverInfo?.commandOutputStreaming == true)
  }

  func showChatOutput() {
    if inspector?.pinnedKind == .output {
      inspector?.dismiss()
      return
    }
    guard canOpenChatOutput, let chat = focused, let panel = inspector("Live output", chatID: chat.id) else { return }
    panel.pinnedKind = .output
    panel.previewLanguage = "text"
    var itemID: String?
    panel.reloadAction = { [weak self, weak chat, weak panel] in
      guard let self, let chat, let panel else { return }
      guard let command = chat.transcript.outputCommand else {
        panel.dismiss()
        return
      }
      guard canStreamChatOutput, let reader = chat.server as? any CommandOutputReader else {
        if itemID != nil {
          panel.previewTask?.cancel()
          itemID = nil
        }
        panel.status.stringValue = "Live output"
        if let output = chat.transcript.liveOutput, panel.patchText != output { panel.show(output) }
        return
      }
      guard command.id != itemID else { return }
      itemID = command.id
      panel.displayCommandOutput(reader.commandOutput(thread: chat.id, item: command.id)) {
        itemID = nil
      }
    }
    panel.reload()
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
    case .preview: toggleChatPreview()
    case .changes: toggleChanges()
    case .files: inspectFiles()
    case .ready: toggleFoxPanel()
    case .output: showChatOutput()
    case .plan: toggleChatPlan()
    }
    inspector?.pinnedKind = pane
  }
}

final class SubagentRow: AgentRow {
  var open: ((Bool) -> Void)?
  private var alternate = false

  override func mouseDown(with event: NSEvent) {
    alternate = event.modifierFlags.contains(.command)
    defer { alternate = false }
    super.mouseDown(with: event)
  }

  override func otherMouseUp(with event: NSEvent) {
    if isEnabled && event.buttonNumber == 2 { open?(true) }
    else { super.otherMouseUp(with: event) }
  }

  @objc override func invoke() { open?(alternate) }
  func apply(_ style: Style) { restyle(style) }
}

/// What one row of the helper list says, from the chat list and the live group.
struct SubagentFacts {
  let chat: Chat
  let state: WorkerState
  let line: String?
  let elapsed: TimeInterval?

  static func list(_ chats: [Chat], groups: [WorkGroups.Group], results: [String: String] = [:],
    now: Date = .now) -> [Self] {
    let workers = Dictionary(groups.flatMap(\.workers).compactMap { worker in worker.threadId.map { ($0, worker) } },
      uniquingKeysWith: { _, latest in latest })
    return chats.map { chat in
      let worker = workers[ComputerID.local(chat.id)]
      let state = worker.map { WorkerState($0.state) } ?? WorkerState(chat)
      let said = [chat.needsYou ? chat.pendingSummary : nil, worker?.reason, worker?.lastActivity?.text,
        worker?.lastLine, results[chat.id]].compactMap { $0 }
        .map { $0.split(whereSeparator: \.isWhitespace).joined(separator: " ") }.first { !$0.isEmpty }
      let running = chat.createdAt.map { (state.active ? now : chat.resultAt ?? chat.updatedAt).timeIntervalSince($0) }
      return .init(chat: chat, state: state, line: said, elapsed: worker?.elapsed(at: now) ?? running.map { max(0, $0) })
    }.enumerated().sorted { first, second in
      (first.element.state.order, first.offset) < (second.element.state.order, second.offset)
    }.map(\.element)
  }
}

extension WorkerState {
  var order: Int {
    switch self {
    case .needsYou: 0
    case .working, .waiting: 1
    case .failed: 2
    case .stopped, .done: 3
    }
  }
}

extension Inspector {
  func displayCommandOutput(
    _ updates: AsyncThrowingStream<CommandOutputFrame, Error>, onFailure: @escaping () -> Void
  ) {
    previewTask?.cancel()
    status.stringValue = "Loading…"
    show("")
    previewTask = Task { [weak self] in
      var tail = ""
      var truncated = false
      do {
        for try await update in updates {
          guard let self, !Task.isCancelled else { return }
          if update.kind == "replace" {
            tail = update.text
            truncated = update.truncated
          } else {
            tail += update.text
            truncated = truncated || update.truncated
          }
          if tail.utf8.count > 240_000 {
            tail = String(decoding: tail.utf8.suffix(240_000), as: UTF8.self)
            truncated = true
          }
          status.stringValue = if truncated { "Earlier output omitted" }
            else if tail.isEmpty && !update.running { "No output." }
            else { "Live output" }
          show(tail)
        }
        if let self, !Task.isCancelled, tail.isEmpty, !truncated {
          status.stringValue = "No output."
        }
      } catch {
        guard let self, !Task.isCancelled else { return }
        onFailure()
        status.stringValue = "Could not load command output. Refresh to retry."
      }
    }
  }
}

final class ChatLinkLabel: MaskingLabel {
  var openLink: ((ChatLink, Bool) -> Void)?

  override func draw(_ dirtyRect: NSRect) {
    for (rect, color) in findMarks() {
      color.setFill()
      NSBezierPath(roundedRect: rect, xRadius: 3, yRadius: 3).fill()
    }
    NSGraphicsContext.withoutFontSmoothing { super.draw(dirtyRect) }
  }

  func findMarks() -> [(NSRect, NSColor)] {
    let text = attributedStringValue
    var ranges = [(NSRange, NSColor)]()
    text.enumerateAttribute(.findMark, in: NSRange(location: 0, length: text.length)) { value, range, _ in
      if let color = value as? NSColor { ranges.append((range, color)) }
    }
    guard !ranges.isEmpty else { return [] }
    let storage = NSTextStorage(attributedString: text)
    let manager = NSLayoutManager()
    let area = cell?.drawingRect(forBounds: bounds) ?? bounds
    let container = NSTextContainer(containerSize: NSSize(width: area.width, height: .greatestFiniteMagnitude))
    container.lineFragmentPadding = 2
    manager.addTextContainer(container)
    storage.addLayoutManager(manager)
    var marks = [(NSRect, NSColor)]()
    for (range, color) in ranges {
      let glyphs = manager.glyphRange(forCharacterRange: range, actualCharacterRange: nil)
      manager.enumerateEnclosingRects(forGlyphRange: glyphs, withinSelectedGlyphRange: NSRange(location: NSNotFound, length: 0),
        in: container) { rect, _ in
        var mark = rect.offsetBy(dx: area.minX, dy: area.minY).insetBy(dx: -1, dy: 2)
        if !self.isFlipped { mark.origin.y = self.bounds.height - mark.maxY }
        marks.append((mark, color))
      }
    }
    return marks
  }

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
      let attribute = storage.attribute(.link, at: index, effectiveRange: nil),
      let target = ChatLink(attribute: attribute) else { return false }
    openLink(target, target.opensAlternate(event))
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

  var changedLines: Int {
    patch.split(separator: "\n").filter {
      ($0.hasPrefix("+") || $0.hasPrefix("-")) && !$0.hasPrefix("+++ ") && !$0.hasPrefix("--- ")
    }.count
  }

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
  func updateSubagentRoster(_ children: [Chat], running: Int = 0) {
    if subagentTask == nil { watchSubagents() }
    guard children != subagentRoster || running != runningHelperCount else { return }
    subagentRoster = children
    runningHelperCount = running
    drawSubagents()
  }

  private func watchSubagents() {
    guard workspace?.live == true, let remote = remote as? RemoteServer else { return }
    subagentTask = Task { [weak self, chat] in
      do {
        for try await list in remote.watchGroups(of: chat, racesOnly: false) {
          guard !Task.isCancelled, let self else { return }
          showSubagentGroups(list)
        }
      } catch {}
    }
    subagentClock = Task { [weak self] in
      while !Task.isCancelled {
        do { try await Task.sleep(for: .seconds(1)) } catch { return }
        guard let self else { return }
        if window?.isVisible == true { tickSubagents() }
      }
    }
  }

  func showSubagentGroups(_ list: WorkGroups) {
    subagentGroups = list.swarms.filter { $0.leadThreadId == ComputerID.local(chat) }
    doc.menu = groupMenu(list.computers ?? [])
    drawSubagents()
  }

  private var subagentFacts: [SubagentFacts] {
    let rows = workspace?.drafts[chat]?.visible?.transcript.items ?? []
    var results = [String: String]()
    for row in rows {
      if let id = row.targetChatID, case .tool(_, let said?, _) = row.detail { results[id] = said }
    }
    return SubagentFacts.list(subagentRoster ?? [], groups: subagentGroups, results: results)
  }

  private func tickSubagents() {
    let facts = Dictionary(uniqueKeysWithValues: subagentFacts.map { ($0.chat.id, $0) })
    for case let row as SubagentRow in doc.subviews {
      if let fact = row.identifier.flatMap({ facts[$0.rawValue] }), fact.state.active { row.tick(fact.elapsed) }
    }
  }

  private func drawSubagents() {
    let facts = subagentFacts
    let listed = facts.filter { $0.state.active }.count
    if runningHelperCount > listed {
      status.stringValue = NativeStrings.text("Working")
    } else {
      status.stringValue = facts.isEmpty ? NativeStrings.text("No helpers yet") : ""
    }
    let existing = Dictionary(uniqueKeysWithValues: doc.subviews.compactMap { view in
      (view as? SubagentRow).flatMap { row in row.identifier.map { ($0.rawValue, row) } }
    })
    let providers = workspace?.facts(for: chat).providers ?? []
    doc.subviews = facts.map { fact -> SubagentRow in
      let id = fact.chat.id
      let row = existing[id] ?? {
        let row = SubagentRow(frame: .zero)
        row.identifier = NSUserInterfaceItemIdentifier(id)
        row.setUp(s)
        row.inset = 8
        row.open = { [weak workspace] alternate in workspace?.openSideThread(id, alternate: alternate) }
        return row
      }()
      let model = fact.chat.model
      let provider = providers.first { $0.instanceId == model?.instanceId }
      row.title = fact.chat.title
      row.show(s, logo: provider?.icon(s, model: model?.model)
        ?? s.providerIcon(driver: model?.instanceId ?? "", name: fact.chat.title, model: model?.model),
        title: fact.chat.title, line: fact.line ?? NativeStrings.text(fact.state.title), state: fact.state,
        elapsed: fact.elapsed)
      if fact.state.active {
        let stop = row.extra ?? SoftButton(NativeStrings.text("Stop"), .second, style: s, height: 24) {}
        stop.setAccessibilityLabel(NativeStrings.text("Stop %@", fact.chat.title))
        stop.run = { [weak self, weak stop] in
          stop?.isEnabled = false
          self?.stopSubagent(id) { stop?.isEnabled = true }
        }
        row.setExtra(stop)
      } else {
        row.setExtra(nil)
      }
      row.menu = doc.menu
      return row
    }
    needsLayout = true
  }

  private func stopSubagent(_ id: String, failed: @escaping () -> Void) {
    guard let server = workspace?.server(for: id) else { return failed() }
    Task { [weak workspace] in
      do { try await server.send(.stop(id)) } catch {
        failed()
        workspace?.report(error.localizedDescription)
      }
    }
  }

  private func groupMenu(_ computers: [WorkGroups.Computer]) -> NSMenu? {
    guard let remote = remote as? RemoteServer,
      let group = subagentGroups.last(where: { $0.race == nil && $0.stoppedAt == nil }) else { return nil }
    let menu = NSMenu()
    func act(_ run: @escaping () async throws -> Void) {
      Task { [weak workspace] in
        do { try await run() } catch { workspace?.report(error.localizedDescription) }
      }
    }
    menu.chatAction(NativeStrings.text("Stop all")) { act { try await remote.stopWorkGroup(group.swarmId) } }
    guard !computers.isEmpty else { return menu }
    let places = NSMenu()
    places.chatAction(NativeStrings.text("Automatic")) { act { try await remote.workGroupHost(group.swarmId, host: nil) } }
    places.items.last?.state = group.runOn == nil ? .on : .off
    for computer in computers {
      places.chatAction(computer.label) {
        act { try await remote.workGroupHost(group.swarmId, host: computer.environmentId) }
      }
      places.items.last?.state = group.runOn == computer.environmentId ? .on : .off
    }
    menu.addItem(withTitle: NativeStrings.text("Run new workers on"), action: nil, keyEquivalent: "").submenu = places
    return menu
  }

  func loadLinkedItem(_ reference: ChatForgeItem, url: URL, reader: (any ChatLinkSourceControl)?) {
    guard !busy else { return }
    reset()
    let outside = s.button("Open in Browser") { Outside.open(url) }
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
      addReviewFiles(files, expanded: workspace?.p.diffFilesCollapsed == false)
      if files.isEmpty, !diff.patch.isEmpty { show(diff.patch) }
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
