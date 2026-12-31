import AppKit
import FoxKit

extension Inspector {
  func connectChanges() {
    addSubview(diffHeader, positioned: .below, relativeTo: nil)
    inlineDiff.paint(s.canvas)
    inlineDiff.commentSection = { [weak self] in
      guard let self else { return ("branch", "Branch") }
      if changesScope == .turn,
        let checkpoint = reviewTurns.first(where: { $0.appRunOrdinal == selectedTurn }) ?? reviewTurns.first,
        let run = checkpoint.runId
      { return ("turn:" + run, selectedTurn.map { "Turn \($0)" } ?? "Latest turn") }
      if changesScope == .commit, let selectedCommit {
        return ("commit:" + selectedCommit, selectedCommitTitle ?? "Commit")
      }
      return (changesScope == .uncommitted ? "unstaged" : changesScope.rawValue.lowercased(),
        changesScope.rawValue)
    }
    inlineDiff.draftAttachments = { [weak self] in self?.changesDraft?.files ?? [] }
    inlineDiff.addComment = { [weak self] in self?.addChangesComment($0) ?? false }
    inlineDiff.sentComments = { [weak self] in self?.landingState.sent ?? [] }
    inlineDiff.removeSent = { [weak self] note in self?.landingState.sent.removeAll { $0 == note } }
    inlineDiff.deleteComment = { [weak self] in self?.deleteChangesComment($0) }
    inlineDiff.clipboardPath = { [weak self] path in
      guard let self else { return path }
      if turnRepository != nil, turnRepository != "", let turnRepository {
        return Self.changesPath(path, relativeTo: turnRepository)
      }
      if let repo = turnPatch?.repositories?.first(where: { path.hasPrefix($0.name + "/") }) {
        return Self.changesPath(String(path.dropFirst(repo.name.count + 1)), relativeTo: repo.repositoryPath)
      }
      return Self.changesPath(path, relativeTo: cwd)
    }
    inlineDiff.openFile = { [weak self] shown in
      self?.openCurrent(shown) { path, root in
        guard let self, let workspace = self.workspace else { return }
        let line = self.inlineDiff.firstChange(in: shown)
        workspace.inspectFiles(path: root == self.cwd ? path : Self.changesPath(path, relativeTo: root), line: line, chat: self.chat)
      }
    }
    inlineDiff.discard = { [weak self] in self?.discard($0) }
    inlineDiff.canDiscard = { [weak self] in
      guard let self else { return false }
      return changesScope == .uncommitted && canLand && remote is any GitLander
    }
    inlineDiff.loadContext = { [weak self] in self?.loadChangesContext($0) }
    inlineDiff.showTests = { [weak self] in
      self?.workspace?.tabs.changesDiffOptions.hideTests = false
      self?.workspace?.changed?()
      self?.needsLayout = true
    }
  }

  /// Names the file as it is in the folder now. A file that is gone is said, not opened.
  func openCurrent(_ path: String, then open: @escaping @MainActor (_ path: String, _ root: String) -> Void) {
    var name = path, root = cwd
    if let turnRepository, !turnRepository.isEmpty { root = turnRepository }
    else if let reviewRepository, !reviewRepository.isEmpty { root = reviewRepository }
    else if let repository = turnPatch?.repositories?.first(where: { path.hasPrefix($0.name + "/") }) {
      root = repository.repositoryPath
      name = String(path.dropFirst(repository.name.count + 1))
    }
    let full = root == cwd ? name : Self.changesPath(name, relativeTo: root)
    guard let files = remote as? any ProjectFileWriter else { open(name, root); return }
    Task { [weak self, chat] in
      if let file = try? await files.editableFile(full, chat: chat), !file.exists {
        self?.workspace?.report(NativeStrings.text("This file is no longer in the folder."))
      } else { open(name, root) }
    }
  }

  static func changesPath(_ path: String, relativeTo root: String) -> String {
    guard !root.isEmpty, !path.hasPrefix("/"), !path.hasPrefix("\\"),
      !path.dropFirst().hasPrefix(":") else { return path }
    let separator = root.contains("\\") && !root.hasPrefix("/") ? "\\" : "/"
    let name = path.replacingOccurrences(of: "/", with: separator)
    return root + (root.hasSuffix(separator) ? "" : separator) + name
  }

  var changesDraft: Draft? {
    workspace?.owner?.root.workspace.drafts[chat] ?? workspace?.drafts[chat]
  }

  func addChangesComment(_ attachment: Attachment) -> Bool {
    guard let workspace else { return false }
    let draft = workspace.chatDraft(chat)
    guard !draft.sending, !draft.pendingLaunch else { return false }
    let all = draft.files + [attachment]
    guard all.count <= 100, all.reduce(0, { $0 + $1.data.count }) <= 83_886_080 else {
      workspace.report("Limit of 100 files and 80 MB total.")
      return false
    }
    draft.files = all
    draft.visible?.refresh()
    workspace.changed?()
    return true
  }

  func deleteChangesComment(_ attachment: Attachment) {
    guard let draft = changesDraft, !draft.sending,
      let index = draft.files.firstIndex(of: attachment) else { return }
    draft.files.remove(at: index)
    draft.visible?.refresh()
    workspace?.changed?()
  }

  /// Folders of this chat, only when there is more than one.
  func addRepositories(to parent: NSMenu) {
    guard let workspace else { return }
    let menu = NSMenu()
    defer {
      if menu.items.count > 1 {
        let item = NSMenuItem(title: NativeStrings.text("Repository"), action: nil, keyEquivalent: "")
        item.submenu = menu
        parent.addItem(item)
        parent.addItem(.separator())
      }
    }
    if changesScope != .turn && changesScope != .chat {
      for (name, path) in [("Thread folder", nil as String?)] + gitRepositories.map({ ($0.name, Optional($0.path)) }) {
        menu.chatAction(name) { [weak self] in
          guard let self, reviewRepository != path else { return }
          reviewRepository = path
          baseRef = nil
          workspace.tabs.comparisonRefs[chat] = nil
          selectedCommit = nil
          selectedCommitTitle = nil
          setScope(changesScope == .commit ? .branch : changesScope)
        }
        menu.items.last?.state = path == reviewRepository ? .on : .off
      }
      return
    }
    guard let result = turnPatch else { return }
    func item(_ label: String, path: String?) {
      menu.chatAction(label) { [weak self] in
        self?.turnRepository = path
        self?.saveChangesSelection()
        self?.displayTurnRepositories()
      }
      menu.items.last?.state = path == turnRepository ? .on : .off
    }
    item("All repositories", path: nil)
    if !result.diff.isEmpty { item("Thread folder", path: "") }
    for repo in result.repositories ?? [] { item(repo.name, path: repo.repositoryPath) }
  }

  func changesRepositories(_ directory: String) async -> [(path: String, cwd: String, name: String)] {
    guard let reader = remote as? any TerminalDetailReader,
      let project = workspace?.shell.chats.first(where: { $0.id == chat })?.projectID else { return [] }
    if let server = remote as? RemoteServer, let worktree = await server.threadWorktree(chat),
      let task = try? await reader.terminalTaskFolder(path: worktree, chat: chat)
    {
      return task.repositories.filter { $0.worktreePath != directory }.map {
        ($0.repositoryPath, $0.worktreePath, $0.name)
      }
    }
    let folders = (try? await reader.terminalTrackedFolders(project: project)) ?? []
    return folders.filter { $0.state == "git" && $0.hasCommits != false && $0.path != directory }
      .map { ($0.path, $0.path, $0.name) }
  }

  func loadChangesContext(_ path: String) {
    guard inlineDiff.context[path] == nil, !inlineDiff.contextLoading.contains(path) else { return }
    inlineDiff.contextLoading.insert(path)
    inlineDiff.contextErrors[path] = nil
    let token = revision
    contextTasks[path] = Task { [weak self, remote, cwd, chat, reviewSource] in
      guard let self else { return }
      defer {
        if revision == token {
          contextTasks[path] = nil
          inlineDiff.contextLoading.remove(path)
          inlineDiff.needsLayout = true
        }
      }
      do {
        let text: String
        if let server = remote as? any ChangesReader, let reviewSource {
          let old = inlineDiff.patches[path]?.split(separator: "\n")
            .first { $0.hasPrefix("rename from ") }.map { String($0.dropFirst("rename from ".count)) }
          text = try await server.reviewFileContents(cwd: cwd, source: reviewSource,
            oldPath: old ?? path, newPath: path, changeType: reviewFiles[path]?.changeType ?? (old == nil ? "change" : "rename-changed"))
        } else if !(remote is RemoteServer), let files = remote as? any ProjectFilesReader {
          text = try await files.projectFile(path, chat: chat).text
        } else {
          throw FoxClientError.rejected("Unchanged context is unavailable for this selection.")
        }
        guard revision == token, !Task.isCancelled else { return }
        var lines = text.components(separatedBy: "\n")
        if lines.last == "" { lines.removeLast() }
        inlineDiff.context[path] = Dictionary(uniqueKeysWithValues: lines.enumerated().map { ($0.offset + 1, $0.element) })
      } catch {
        guard revision == token, !Task.isCancelled else { return }
        inlineDiff.contextOpened[path] = nil
        inlineDiff.contextErrors[path] = error.localizedDescription
      }
    }
  }
}
