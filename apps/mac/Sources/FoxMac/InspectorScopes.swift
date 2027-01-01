import AppKit
import FoxKit

enum ChangesScope: String, CaseIterable {
  case turn = "Latest turn"
  case chat = "Whole Chat"
  case branch = "Branch"
  case commit = "Commit"
  case staged = "Staged"
  case unstaged = "Unstaged"
  case uncommitted = "Uncommitted"

  var readsWorkingTree: Bool { [.staged, .unstaged, .uncommitted].contains(self) }
}

enum SplitDiff {
  static func columns(_ patch: String) -> (old: String, new: String) {
    var old = [String](), new = [String]()
    var removed = [String](), added = [String]()
    var inHunk = false
    func flush() {
      let count = max(removed.count, added.count)
      old += removed + Array(repeating: "", count: count - removed.count)
      new += added + Array(repeating: "", count: count - added.count)
      removed.removeAll(keepingCapacity: true)
      added.removeAll(keepingCapacity: true)
    }
    for line in patch.components(separatedBy: "\n") {
      if line.hasPrefix("diff --git ") { inHunk = false }
      if inHunk && line.hasPrefix("-") { removed.append(line) }
      else if inHunk && line.hasPrefix("+") { added.append(line) }
      else {
        flush()
        old.append(line)
        new.append(line)
        if line.hasPrefix("@@ ") { inHunk = true }
      }
    }
    flush()
    return (old.joined(separator: "\n"), new.joined(separator: "\n"))
  }
}

extension Inspector {
  func setScope(_ scope: ChangesScope) {
    guard showingChanges else { return }
    previewTask?.cancel()
    proactiveTurnPatch = nil
    selectedPath = nil
    changesScope = scope
    if scope == .branch || scope == .uncommitted {
      workspace?.tabs.changesDiffOptions.defaultScope = scope.rawValue
      selectedCommit = nil
      selectedCommitTitle = nil
    }
    saveChangesSelection()
    if busy {
      forceLoadScope?.cancel()
      let task = loadTask
      forceLoadScope = Task { [weak self] in
        await task?.value
        guard !Task.isCancelled else { return }
        self?.reload()
      }
    } else {
      reload()
    }
  }

  func changesDirectory() async -> String? {
    if let known = await remote.directory(chat) { return known }
    return await (remote as? RemoteServer)?.loadedDirectory(chat)
  }

  func showChangesFailure(_ error: Error) {
    if error as? FoxClientError == .disconnected, waitsForConnection() { return }
    status.stringValue = ""
    let retry = PageControl(s, NativeStrings.text("Try again"), symbol: "arrow.clockwise", look: .primary) { [weak self] in
      self?.reload()
    }
    problem = PageEmpty(s, symbol: "exclamationmark.triangle", NativeStrings.text("Could not load changes"),
      NativeStrings.text(error.localizedDescription), [retry])
  }

  func loadReviewScope() {
    if changesScope == .turn, let proactiveTurnPatch {
      previewTask?.cancel()
      reset()
      displayReviewPatch(proactiveTurnPatch)
      applyInitialDiffExpansion()
      updateChangesStats()
      return
    }
    guard let remote = remote as? any ChangesReader else { return }
    if waitsForConnection() { return }
    previewTask?.cancel()
    reset()
    if workspace?.access(changesScope == .turn || changesScope == .chat ? nil : "filesystem:read", for: chat) == .refused {
      status.stringValue = "This connection cannot read local diffs."
      return
    }
    let scope = changesScope
    let restoreKey = [scope.rawValue, baseRef, selectedCommit, selectedTurn.map(String.init),
      turnRepository, reviewRepository].map { $0 ?? "" }.joined(separator: "\n")
    collapsedByScope[collapseKey] = inlineDiff.collapsed
    let remembered = collapsedByScope[restoreKey]
    inlineDiff.collapsed = remembered ?? []
    collapseKey = restoreKey
    let whitespace = hidesWhitespace
    let token = revision
    status.stringValue = switch scope {
    case .commit: "Loading commit..."
    case .turn, .chat: "Loading checkpoint diff..."
    case .uncommitted: "Loading uncommitted changes..."
    default: "Loading changes..."
    }
    previewTask = Task { [weak self, chat, baseRef, selectedCommit, selectedTurn] in
      guard let self else { return }
      defer { needsLayout = true }
      do {
        guard let directory = await changesDirectory() else { throw FoxClientError.disconnected }
        let original = try await remote.checkout(directory)
        let gitScope = scope != .turn && scope != .chat
        let repositories = gitScope ? await changesRepositories(directory) : []
        let saved = repositories.first { $0.path == reviewRepository }
        let alternative = saved ?? (original.isRepo ? nil : repositories.first)
        let root = alternative?.cwd ?? directory
        let checkout = root == directory ? original : try await remote.checkout(root)
        guard revision == token, !Task.isCancelled else { return }
        if gitScope {
          gitRepositories = repositories
          reviewRepository = alternative?.path
        }
        cwd = root
        refreshCheckMarks()
        let copy = await (remote as? any GitLander)?.threadWorktree(chat)
        let project = workspace?.shell.chats.first { $0.id == chat }?.projectID
        landingState.projectFolder = copy == nil || copy != root ? nil
          : workspace?.shell.projects.first { $0.id == project }?.path
        #if !FOX_STORE
          await refreshIndex(checkout)
          guard revision == token, !Task.isCancelled else { return }
        #endif
        render(checkout, populateFiles: false)
        guard checkout.isRepo || scope == .turn || scope == .chat else {
          status.stringValue = "No repository in this folder"
          return
        }
        var patch = ""
        if scope == .turn || scope == .chat {
          let checkpoints = try await remote.reviewCheckpoints(chat: chat)
          guard revision == token, !Task.isCancelled else { return }
          reviewTurns = checkpoints
          if scope == .turn, let run = wantedRun {
            wantedRun = nil
            guard let ordinal = checkpoints.first(where: { $0.runId == run })?.appRunOrdinal else {
              let path = selectedPath
              setScope(.uncommitted)
              selectedPath = path
              return
            }
            self.selectedTurn = ordinal
            saveChangesSelection()
          }
          guard let turn = checkpoints.first(where: { $0.appRunOrdinal == self.selectedTurn })?.appRunOrdinal ?? checkpoints.first?.appRunOrdinal else {
            status.stringValue = "No completed turns yet."
            return
          }
          let result = try await remote.reviewTurnPatch(chat: chat, turn: turn,
            wholeChat: scope == .chat, ignoreWhitespace: whitespace)
          guard revision == token, !Task.isCancelled else { return }
          turnPatch = result
          displayTurnRepositories()
          if remembered == nil { applyInitialDiffExpansion() }
          return
        } else if scope == .commit, selectedCommit == nil {
          status.stringValue = "Choose a commit"
          return
        } else {
          let source = try await remote.reviewPatch(cwd: root, base: baseRef, commit: selectedCommit,
            workingTree: scope == .uncommitted, ignoreWhitespace: whitespace)
          guard revision == token, !Task.isCancelled else { return }
          reviewSource = source
          patch = source?.diff ?? ""
          if source?.truncated == true {
            diffNotice.stringValue = "This preview exceeds the size limit. Changes shown are incomplete."
          }
        }
        displayReviewPatch(patch)
        if let files = reviewSource?.files, !files.isEmpty {
          reviewFiles = Dictionary(files.map { ($0.path, $0) }, uniquingKeysWith: { first, _ in first })
          inlineDiff.files = files.map { .init(path: $0.path, added: $0.additions, removed: $0.deletions) }
          inlineDiff.rawPatch = ""
          inlineDiff.load = { [weak self] in self?.loadInlinePatch($0) }
        }
        if remembered == nil { applyInitialDiffExpansion() }
        updateChangesStats()
      } catch {
        guard revision == token, !Task.isCancelled else { return }
        showChangesFailure(error)
      }
    }
  }

  /// Waits until the changes settle, then takes in what moved.
  func changesMoved() {
    landingState.moved?.cancel()
    landingState.moved = Task { [weak self] in
      try? await Task.sleep(for: .milliseconds(300))
      guard !Task.isCancelled else { return }
      await self?.refreshQuietly()
    }
  }

  /// Reads the open scope again and swaps only the files whose patch changed. Place, folds and comments stay.
  func refreshQuietly() async {
    await previewTask?.value
    guard showingChanges, landingState.task == nil, !busy, let remote = remote as? any ChangesReader,
      proactiveTurnPatch == nil else { return }
    guard changesScope != .staged, changesScope != .unstaged else { return reload() }
    guard workspace?.facts(for: chat).connected != false else { return }
    if problem != nil || cwd.isEmpty || waiting { reload(); return }
    let scope = changesScope, token = revision, whitespace = hidesWhitespace, root = cwd
    let commit = selectedCommit, base = baseRef, turnWanted = selectedTurn
    func current() -> Bool { revision == token && changesScope == scope && !Task.isCancelled }
    guard let checkout = try? await remote.checkout(root), current() else { return }
    #if !FOX_STORE
      await refreshIndex(checkout)
      guard current() else { return }
    #endif
    let stats = branchStats
    render(checkout, populateFiles: false)
    branchStats = stats
    do {
      if scope == .turn || scope == .chat {
        let checkpoints = try await remote.reviewCheckpoints(chat: chat)
        guard current(), let turn = checkpoints.first(where: { $0.appRunOrdinal == turnWanted })?.appRunOrdinal
          ?? checkpoints.first?.appRunOrdinal else { return }
        let result = try await remote.reviewTurnPatch(chat: chat, turn: turn, wholeChat: scope == .chat,
          ignoreWhitespace: whitespace)
        guard current() else { return }
        reviewTurns = checkpoints
        turnPatch = result
        displayTurnRepositories()
        return
      }
      guard scope != .commit else { return }
      let source = try await remote.reviewPatch(cwd: root, base: base, commit: commit,
        workingTree: scope == .uncommitted, ignoreWhitespace: whitespace)
      guard current() else { return }
      guard let source, let files = source.files, !files.isEmpty else {
        reviewSource = source
        reviewFiles = [:]
        displayReviewPatch(source?.diff ?? "")
        updateChangesStats()
        return
      }
      let known = Set(files.map(\.path))
      let open = files.filter { inlineDiff.patches[$0.path] != nil && !inlineDiff.collapsed.contains($0.path) }
      let fresh = try await withThrowingTaskGroup(of: (String, String).self) { group in
        var read = [String: String](), rest = open[...]
        func next() {
          guard let file = rest.popFirst() else { return }
          group.addTask {
            (file.path, try await remote.reviewFilePatch(cwd: root, source: source, file: file, ignoreWhitespace: whitespace))
          }
        }
        for _ in 0..<6 { next() }
        while let (path, patch) = try await group.next() { read[path] = patch; next() }
        return read
      }
      guard current() else { return }
      for path in inlineDiff.patches.keys where fresh[path] == nil { inlineDiff.patches[path] = nil }
      for (path, patch) in fresh where inlineDiff.patches[path] != patch {
        inlineDiff.patches[path] = patch
        inlineDiff.context[path] = nil
        inlineDiff.contextOpened[path] = nil
      }
      inlineDiff.patchErrors = inlineDiff.patchErrors.filter { known.contains($0.key) }
      reviewSource = source
      reviewFiles = Dictionary(files.map { ($0.path, $0) }, uniquingKeysWith: { first, _ in first })
      inlineDiff.rawPatch = ""
      inlineDiff.load = { [weak self] in self?.loadInlinePatch($0) }
      inlineDiff.files = files.map { .init(path: $0.path, added: $0.additions, removed: $0.deletions) }
      updateChangesStats()
      needsLayout = true
    } catch { return }
  }

  func displayReviewPatch(_ patch: String) {
    inlineDiff.setPatch(patch)
    inlineDiff.rawPatch = inlineDiff.files.isEmpty ? patch : ""
    status.stringValue = patch.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
      ? "No changes" : "No patch available for this selection."
    needsLayout = true
  }

  func displayTurnRepositories() {
    guard let turnPatch else { return }
    refreshCheckMarks()
    let repositories = turnPatch.repositories ?? []
    branchStats = (0, 0)
    if turnRepository == "" {
      displayReviewPatch(turnPatch.diff)
    } else if let repository = repositories.first(where: { $0.repositoryPath == turnRepository }) {
      displayReviewPatch(repository.diff)
    } else {
      inlineDiff.setPatch(turnPatch.diff)
      for repository in repositories {
        let section = ChangesInlineDiff(s)
        section.setPatch(repository.diff)
        for file in section.files {
          let path = repository.name + "/" + file.path
          inlineDiff.files.append(.init(path: path, added: file.added, removed: file.removed))
          inlineDiff.patches[path] = section.patches[file.path]
        }
      }
      inlineDiff.rawPatch = inlineDiff.files.isEmpty ? turnPatch.diff : ""
      status.stringValue = "No changes"
    }
    updateChangesStats()
    needsLayout = true
  }

  func saveChangesSelection() {
    guard let workspace else { return }
    var options = workspace.tabs.changesDiffOptions
    var scopes = options.scopes ?? [:]
    var selections = options.selections ?? [:]
    scopes[chat] = changesScope.rawValue
    selections[chat] = .init(turn: selectedTurn, commit: selectedCommit,
      commitTitle: selectedCommitTitle, gitRepository: reviewRepository, turnRepository: turnRepository)
    options.scopes = scopes
    options.selections = selections
    workspace.tabs.changesDiffOptions = options
    workspace.changed?()
  }

  func updateChangesStats() {
    branchStats = inlineDiff.files.reduce(into: (added: 0, removed: 0)) {
      $0.added += $1.added
      $0.removed += $1.removed
    }
  }
}
