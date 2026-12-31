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
    #if !FOX_STORE
      showStaged = scope == .staged
    #endif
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
    previewTask?.cancel()
    reset()
    if workspace?.facts(for: chat).connected == false {
      status.stringValue = "This connection cannot read local diffs."
      return
    }
    if workspace?.live == true, workspace?.allowsWorkspaceOperation("filesystem:read") == false,
      changesScope != .turn, changesScope != .chat
    {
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
        guard let directory = await remote.directory(chat) else { throw FoxClientError.disconnected }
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
          if let run = selectedRun {
            self.selectedTurn = checkpoints.first { $0.runId == run }?.appRunOrdinal ?? self.selectedTurn
            selectedRun = nil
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
        status.stringValue = error.localizedDescription
        status.toolTip = status.stringValue
      }
    }
  }

  func displayReviewPatch(_ patch: String) {
    inlineDiff.setPatch(patch)
    inlineDiff.rawPatch = inlineDiff.files.isEmpty ? patch : ""
    status.stringValue = patch.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
      ? "No net changes in this selection." : "No patch available for this selection."
    needsLayout = true
  }

  func displayTurnRepositories() {
    guard let turnPatch else { return }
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
      status.stringValue = "No net changes in this selection."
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

  private func updateChangesStats() {
    branchStats = inlineDiff.files.reduce(into: (added: 0, removed: 0)) {
      $0.added += $1.added
      $0.removed += $1.removed
    }
  }
}
