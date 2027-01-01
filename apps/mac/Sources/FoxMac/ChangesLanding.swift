import AppKit
import FoxKit

/// What Changes knows about the step that brings the work into the repository.
@MainActor final class ChangesLanding {
  var task: Task<Void, Never>?
  var fade: Task<Void, Never>?
  var moved: Task<Void, Never>?
  var failure: ChangesBar.Failure?
  var visible = false
  var sending = false
  /// The last comments that went to the agent, kept at their lines so each one can be checked.
  var sent = [Attachment]()
  /// The folder of the project when this chat works in a copy of it.
  var projectFolder: String?

  isolated deinit { task?.cancel(); fade?.cancel(); moved?.cancel() }
}

extension Workspace {
  /// Chats whose turn ended or whose folder changed.
  func movedWork(in next: ShellState) -> [String] {
    let old = Dictionary(shell.chats.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
    return next.chats.filter { chat in
      guard let before = old[chat.id] else { return false }
      let worked = before.activeRunID != nil || before.status == .working
      let ended = worked && chat.activeRunID == nil && chat.status != .working
      return ended || before.worktreePath != chat.worktreePath
    }.map(\.id)
  }

  /// The files of this chat moved: a turn ended, or the server saw a change in the folder.
  func changesMoved(in chat: String?) {
    let open = panes.values.compactMap { $0.content as? Inspector } + [overlayInspector].compactMap { $0 }
    for panel in open where panel.chat == chat && panel.showingChanges { panel.changesMoved() }
  }
}

extension Inspector {
  private var lander: (any GitLander)? { remote as? any GitLander }
  var canLand: Bool {
    guard lander != nil, let facts = workspace?.facts(for: chat) else { return false }
    return facts.connected && facts.permissions.contains("source-control:write")
  }

  var landing: Landing? {
    guard canLand, let checkoutStatus else { return nil }
    return Landing(checkoutStatus, copy: landingState.projectFolder != nil)
  }

  private var changedPaths: [String] { checkoutStatus?.workingTree.files.map(\.path) ?? [] }
  private var merges: Bool { checkoutStatus?.sourceControlProvider?.name.lowercased().contains("gitlab") == true }

  func landingTitle(_ step: Landing.Step) -> String {
    let title = switch step {
    case .git(.commit): "Commit"
    case .git(.push): "Push"
    case .git(.commitPush): "Commit & push"
    case .git(.request): merges ? "Create merge request" : "Create pull request"
    case .git(.commitPushRequest): merges ? "Commit, push & create MR" : "Commit, push & create PR"
    case .pull: "Pull"
    case .publish: "Publish repository…"
    case .initialize: "Initialize Git"
    case .addToProject: "Add to project"
    }
    return NativeStrings.text(title)
  }

  func connectLanding() {
    bar.act = { [weak self] in
      guard let self else { return }
      if !reviewComments.isEmpty { sendComments() } else if let main = landing?.main { land(main) }
    }
    bar.more = { [weak self] in self?.showLandingChoices($0) }
    bar.writingChanged = { [weak self] _ in self?.updatePicking() }
    inlineDiff.picked = { [weak self] in self?.updateBar() }
  }

  private func updatePicking() {
    let paths = Set(changedPaths)
    inlineDiff.pickable = paths
    inlineDiff.picking = bar.writing && !paths.isEmpty
  }

  /// Shows the next step, unless something runs, asks or was just done.
  func updateBar() {
    guard showingChanges, landingState.task == nil, landingState.fade == nil else { return }
    if case .question = bar.show { return }
    inlineDiff.excluded.formIntersection(changedPaths)
    updatePicking()
    let count = reviewComments.count
    let landing = landing
    bar.hasMore = landing.map { !choices($0).isEmpty } ?? false || count > 0 && reviewRequest != nil
    if count > 0 {
      landingState.visible = true
      bar.present(.ready(writes: false, note: NativeStrings.text("For the agent in this chat"),
        step: count == 1 ? NativeStrings.text("Send 1 comment") : text("Send %@ comments", count),
        enabled: !landingState.sending && workspace?.facts(for: chat).connected == true), failure: landingState.failure)
      return needsLayout = true
    }
    let note: String = switch (landing?.note, landing?.main) {
    case (.diverged, _): text("%@ and its remote have both moved. Rebase or merge first.", branchLabel)
    case (.detached, _): NativeStrings.text("Check out a branch before you commit.")
    case (_, .pull): (checkoutStatus?.behindCount ?? 0) == 1 ? NativeStrings.text("1 commit behind") : text("%@ commits behind", checkoutStatus?.behindCount ?? 0)
    case (_, .git(.push)), (_, .git(.request)): (checkoutStatus?.aheadCount ?? 0) == 0 ? branchLabel
      : checkoutStatus?.aheadCount == 1 ? NativeStrings.text("1 commit to push") : text("%@ commits to push", checkoutStatus?.aheadCount ?? 0)
    case (_, .publish): NativeStrings.text("Only on this computer")
    case (_, .initialize): NativeStrings.text("No repository in this folder")
    default: branchLabel
    }
    let changed = checkoutStatus?.hasWorkingTreeChanges ?? !changedPaths.isEmpty
    let writes: Bool = switch landing?.main {
    case .git(let step): step.commits
    case .addToProject: changed
    default: false
    }
    let none = writes && !changedPaths.isEmpty && inlineDiff.excluded.count == changedPaths.count
    landingState.visible = landing?.main != nil || landing?.note != nil || landingState.failure != nil
    bar.present(.ready(writes: writes, note: note, step: landing?.main.map(landingTitle) ?? "", enabled: !none),
      failure: landingState.failure)
    needsLayout = true
  }

  private func text(_ source: String, _ value: Any) -> String {
    NativeStrings.text(source).replacingOccurrences(of: "%@", with: "\(value)")
  }

  private func choices(_ landing: Landing) -> [Landing.Step] {
    reviewComments.isEmpty ? landing.others : [landing.main].compactMap { $0 } + landing.others
  }

  func showLandingChoices(_ anchor: NSView) {
    guard let workspace, let landing else { return }
    let menu = NSMenu()
    addReviewChoice(to: menu)
    let none = !changedPaths.isEmpty && inlineDiff.excluded.count == changedPaths.count
    for step in choices(landing) {
      let commits = if case .git(let git) = step { git.commits } else { false }
      menu.chatAction(landingTitle(step), enabled: !(commits && none)) { [weak self] in self?.land(step) }
    }
    if let request = checkoutStatus?.pr, request.state == "open" {
      menu.chatAction(text("Open pull request #%@", request.number.map(String.init) ?? "")) { [weak self] in
        self?.openRequest(request.url)
      }
    }
    if checkoutStatus?.hasWorkingTreeChanges ?? !changedPaths.isEmpty, changedPaths.count > 1 {
      let files = NSMenu()
      for path in changedPaths.prefix(200) {
        files.chatAction(path) { [weak self] in
          guard let self else { return }
          inlineDiff.pick(path, inlineDiff.excluded.contains(path))
        }
        files.items.last?.state = inlineDiff.excluded.contains(path) ? .off : .on
      }
      let item = NSMenuItem(title: NativeStrings.text("Files in the commit"), action: nil, keyEquivalent: "")
      item.submenu = files
      menu.addItem(item)
    }
    #if !FOX_STORE
      if let server = remote as? RemoteServer, let branch = checkoutStatus?.refName {
        menu.chatAction(NativeStrings.text("Switch branch…")) { [weak self] in
          if let self { chooseBranch(server, root: cwd, current: branch) }
        }
      }
    #endif
    if menu.items.isEmpty { menu.chatAction(NativeStrings.text("Nothing to do"), enabled: false) {} }
    workspace.showWorkspaceMenu(menu, at: anchor, trailing: true, width: 230)
  }

  /// One press. Only a push to the default branch asks first.
  func land(_ step: Landing.Step, asked: Bool = false, newBranch: Bool = false) {
    guard canLand, landingState.task == nil, let lander, let checkout = checkoutStatus else { return }
    let root = cwd, message = bar.message
    let taken = changedPaths.filter { !inlineDiff.excluded.contains($0) }
    let paths = inlineDiff.excluded.isEmpty ? nil : taken
    let project = workspace?.shell.chats.first { $0.id == chat }?.projectID
    func action(_ git: GitStep) -> SourceGitAction {
      SourceGitAction(git, cwd: root, branch: checkout.refName ?? "", project: project, chat: chat,
        message: git.commits ? message : nil, paths: git.commits ? paths : nil, newBranch: newBranch)
    }
    switch step {
    case .publish: publishRepository()
    case .git(let git):
      if !asked, Landing.asks(git, checkout) { ask(git, checkout); return }
      start(title(git)) { panel in
        guard let result = try await panel.follow(lander.land(action(git))) else { throw FoxClientError.disconnected }
        return panel.finished(git, result)
      }
    case .pull:
      start(NativeStrings.text("Pulling…"), stops: false) { panel in
        try await lander.pullChanges(root)
        return .init(text: NativeStrings.text("Up to date"))
      }
    case .initialize:
      start(NativeStrings.text("Initializing Git…"), stops: false) { _ in
        try await lander.initializeGit(root)
        return .init(text: NativeStrings.text("Git is ready"))
      }
    case .addToProject:
      guard let folder = landingState.projectFolder else { return }
      let commits = checkout.hasWorkingTreeChanges ?? !changedPaths.isEmpty
      start(NativeStrings.text("Adding to the project…")) { panel in
        if commits, try await panel.follow(lander.land(action(.commit))) == nil { throw FoxClientError.disconnected }
        let added = try await lander.addToProject(copy: root, branch: checkout.refName ?? "", project: folder)
        let words = (added.files == 1 ? panel.text("Added 1 file to %@", added.branch)
          : NativeStrings.text("Added %1$@ files to %2$@").replacingOccurrences(of: "%1$@", with: String(added.files))
            .replacingOccurrences(of: "%2$@", with: added.branch))
        return .init(text: words, undo: { [weak panel] in
          panel?.start(NativeStrings.text("Undoing…"), stops: false) { panel in
            try await lander.undoAddToProject(project: folder, added)
            return .init(text: NativeStrings.text("Taken back out of the project"))
          }
        })
      }
    }
  }

  /// Puts one file back to the last commit, at once. The bar offers to bring it back.
  func discard(_ path: String) {
    guard changesScope == .uncommitted, let checkout = checkoutStatus, let lander = remote as? any GitLander else { return }
    let old = inlineDiff.patches[path]?.components(separatedBy: "\n").first { $0.hasPrefix("rename from ") }
      .map { String($0.dropFirst("rename from ".count)) }
    let root = cwd, branch = checkout.refName ?? ""
    let name = (path as NSString).lastPathComponent
    start(text("Discarding %@…", name), stops: false, keeps: true) { panel in
      let gone = try await lander.discard([path] + (old.map { [$0] } ?? []), cwd: root, branch: branch)
      return .init(text: panel.text("Discarded %@", name), undo: { [weak panel] in
        panel?.start(NativeStrings.text("Undoing…"), stops: false, keeps: true) { panel in
          try await lander.undoDiscard(gone, cwd: root, branch: branch)
          return .init(text: panel.text("%@ is back", name))
        }
      })
    }
  }

  private func ask(_ git: GitStep, _ checkout: Checkout) {
    let branch = checkout.refName ?? ""
    let back = { [weak self] in
      guard let self else { return }
      bar.present(.ready(writes: false, note: "", step: "", enabled: false))
      updateBar()
    }
    var choices = [ChangesBar.Choice(title: NativeStrings.text("Cancel"), run: back),
      .init(title: text("Push to %@", branch)) { [weak self] in back(); self?.land(.git(git), asked: true) }]
    if git.commits {
      choices.append(.init(title: NativeStrings.text("Use a new branch"), primary: true) { [weak self] in
        back()
        self?.land(.git(git), asked: true, newBranch: true)
      })
    }
    landingState.visible = true
    bar.present(.question(text("Push to %@?", branch), choices))
    needsLayout = true
  }

  struct Landed {
    var text: String
    var open: (() -> Void)?
    var undo: (() -> Void)?
  }

  private func title(_ git: GitStep) -> String {
    NativeStrings.text(git.commits ? "Committing…" : git == .push ? "Pushing…" : "Creating the request…")
  }

  /// Passes on what the server says while it works.
  private func follow(_ events: AsyncThrowingStream<GitEvent, Error>) async throws -> GitResult? {
    for try await event in events {
      switch event {
      case .phase(let phase):
        let words = switch phase {
        case .branch: "Preparing the branch…"
        case .commit: "Committing…"
        case .push: "Pushing…"
        case .pr: "Creating the request…"
        }
        bar.present(.running(NativeStrings.text(words), line: "", since: .now))
      case .hook(let name): bar.output(name)
      case .output(let line): bar.output(line)
      case .finished(let result): return result
      }
    }
    return nil
  }

  private func finished(_ git: GitStep, _ result: GitResult) -> Landed {
    if let url = result.pr.url {
      return .init(text: text(merges ? "Merge request #%@" : "Pull request #%@",
        result.pr.number.map(String.init) ?? ""), open: { [weak self] in self?.openRequest(url) })
    }
    if result.push.status == "pushed" {
      return .init(text: text("Pushed to %@", result.push.upstreamBranch ?? result.push.branch ?? branchLabel))
    }
    if result.commit.status == "created" { return .init(text: text("Committed: %@", result.commit.subject ?? "")) }
    return .init(text: NativeStrings.text("Nothing had to change"))
  }

  private func start(_ title: String, stops: Bool = true, keeps: Bool = false, _ work: @escaping (Inspector) async throws -> Landed) {
    guard landingState.task == nil else { return }
    landingState.fade?.cancel()
    landingState.fade = nil
    landingState.failure = nil
    landingState.visible = true
    let message = bar.message
    bar.stop = stops ? { [weak self] in self?.landingState.task?.cancel() } : nil
    bar.present(.running(title, line: "", since: .now))
    needsLayout = true
    landingState.task = Task { [weak self] in
      guard let self else { return }
      var landed: Landed?
      do {
        landed = try await work(self)
        try Task.checkCancellation()
      } catch {
        if !Task.isCancelled { landingState.failure = failed(error) }
        landed = nil
      }
      landingState.task = nil
      if let landed {
        bar.message = keeps ? message : nil
        if !keeps { inlineDiff.excluded = [] }
        celebrate(landed)
      } else {
        bar.message = message
      }
      await refreshQuietly()
      updateBar()
    }
  }

  /// Says what was done for ten seconds, then the bar shows the next step or goes.
  func celebrate(_ landed: Landed, for time: Duration = .seconds(10)) {
    landingState.visible = true
    bar.present(.done(landed.text, open: landed.open, undo: landed.undo))
    needsLayout = true
    landingState.fade?.cancel()
    landingState.fade = Task { [weak self] in
      try? await Task.sleep(for: time)
      guard !Task.isCancelled, let self else { return }
      landingState.fade = nil
      updateBar()
    }
  }

  private func failed(_ error: Error) -> ChangesBar.Failure {
    guard let failure = error as? GitFailure else {
      return .init(short: error.localizedDescription, full: error.localizedDescription, help: nil)
    }
    if failure.conflict {
      let names = failure.message.components(separatedBy: "\n")
      let lead = NativeStrings.text("Nothing was changed. Both sides edited:")
      return conflictFailure(lead + " " + names.joined(separator: ", "), names)
    }
    let lead = failure.hook.map { text("The %@ hook stopped this.", $0) } ?? failure.message
    let tail = failure.output.map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
    let full = ([lead] + (failure.hook == nil ? [] : [failure.message]) + failure.output).joined(separator: "\n")
    return .init(short: ([lead] + tail.suffix(2)).joined(separator: "\n"), full: full,
      help: agentHelp("Ask the agent to fix it", "Git refused this step. Fix the cause:", String(full.suffix(6_000))))
  }

  private func conflictFailure(_ words: String, _ names: [String]) -> ChangesBar.Failure {
    .init(short: words, full: words, help: agentHelp("Let the agent resolve it",
      "Adding this folder copy to the project would conflict. Merge the branch of the project into this copy and resolve the conflicts:",
      names.joined(separator: "\n")))
  }

  private func agentHelp(_ title: String, _ opening: String, _ quote: String) -> ChangesBar.Choice {
    let request = NativeStrings.text(opening) + "\n\n```\n" + quote + "\n```"
    return .init(title: NativeStrings.text(title)) { [weak self] in self?.askAgent(request) }
  }

  /// Puts the request into the composer. The person reads it and sends it.
  func askAgent(_ request: String) {
    guard let workspace else { return }
    let draft = workspace.chatDraft(chat)
    let text = draft.text.isEmpty ? request : draft.text + "\n\n" + request
    if let view = draft.visible {
      view.replaceComposerPrompt(text)
      workspace.window?.makeFirstResponder(view.editor)
    } else {
      draft.text = text
      workspace.changed?()
    }
  }

  func openRequest(_ raw: String) {
    let name = URL(string: raw)?.pathComponents.dropFirst(2).first
    guard NSApp.currentEvent?.modifierFlags.contains(.command) != true, let workspace,
      workspace.shell.projects.contains(where: { $0.name == name }) else { return Self.openPR(raw) }
    workspace.openPage(.pulls)
    if workspace.page?.submitted(raw) != true { Self.openPR(raw) }
  }
}

extension Inspector {
  var reviewComments: [Attachment] { changesDraft?.files.filter { $0.terminalContext?.filePath != nil } ?? [] }

  /// Sends the comments alone. Words and files the person still writes stay in the composer.
  func sendComments() {
    let comments = reviewComments
    guard let workspace, let draft = changesDraft, draft.newChat == nil, !draft.sending, !landingState.sending,
      let context = TerminalMessageContext(comments.compactMap(\.terminalContext)) else { return }
    let row = workspace.shell.chats.first { $0.id == chat }
    let queue = row?.activeRunID != nil || row?.status == .working
    let server = workspace.server(for: chat)
    landingState.sending = true
    landingState.failure = nil
    bar.stop = nil
    bar.present(.running(NativeStrings.text("Sending…"), line: "", since: nil))
    Task { [weak self, chat] in
      do {
        try await server.send(.deliver(chat, text: context.referencing(in: ""), attachments: [],
          mode: queue ? .queue : .immediate, freshContext: nil, context: context))
        draft.remove(comments)
        draft.visible?.refresh()
        workspace.changed?()
        guard let self else { return }
        landingState.sending = false
        landingState.sent = comments
        inlineDiff.needsLayout = true
        let count = comments.count
        celebrate(.init(text: queue ? NativeStrings.text("Sent. The agent reads it after this step.")
          : count == 1 ? NativeStrings.text("Sent 1 comment") : self.text("Sent %@ comments", count)), for: .seconds(4))
      } catch {
        guard let self else { return }
        landingState.sending = false
        landingState.failure = .init(short: error.localizedDescription, full: error.localizedDescription, help: nil)
        updateBar()
      }
    }
  }
}

extension Draft {
  /// Uploads are kept by position, so they move with the files that stay.
  func remove(_ gone: [Attachment]) {
    var rest = gone, kept = [Int]()
    for (index, file) in files.enumerated() {
      if let match = rest.firstIndex(of: file) { rest.remove(at: match) } else { kept.append(index) }
    }
    let uploads = uploadedFiles, failures = failedUploads
    uploadedFiles = [:]
    failedUploads = []
    for (index, old) in kept.enumerated() {
      uploadedFiles[index] = uploads[old]
      if failures.contains(old) { failedUploads.insert(index) }
    }
    files = kept.map { files[$0] }
  }
}
