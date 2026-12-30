import AppKit
import FoxKit

enum ChangesScope: String, CaseIterable {
  case turn = "This Turn"
  case chat = "Whole Chat"
  case branch = "Branch Against Base"
  case commit = "One Commit"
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
    cancelDiffFiles()
    forceLoadScope?.cancel()
    changesScope = scope
    proactiveTurnPatch = nil
    selectedPath = nil
    patchText = ""
    show("")
    #if !FOX_STORE
      showStaged = scope == .staged
      clearPatchControls()
    #endif
    if scope.readsWorkingTree {
      if busy {
        let task = loadTask
        forceLoadScope = Task { [weak self] in
          await task?.value
          guard !Task.isCancelled, let self else { return }
          reload()
        }
      } else { reload() }
    } else {
      loadReviewScope()
    }
  }

  func loadReviewScope() {
    if changesScope == .turn, let proactiveTurnPatch {
      reset()
      status.stringValue = changesScope.rawValue
      showReviewPatch(proactiveTurnPatch)
      return
    }
    guard let remote = remote as? RemoteServer else {
      status.stringValue = "This comparison requires a connected server."
      return
    }
    let scope = changesScope
    cancelDiffFiles()
    doc.subviews = []
    controls.arrangedSubviews.forEach { $0.removeFromSuperview() }
    status.stringValue = "Loading changes…"
    needsLayout = true
    previewTask = Task { [weak self, chat, baseRef, selectedCommit] in
      do {
        let patch: String
        var commits: [ReviewCommit]?
        if scope == .chat || scope == .turn {
          patch = try await remote.reviewChatPatch(chat: chat, wholeChat: scope == .chat)
        } else {
          guard let cwd = await remote.directory(chat) else { throw FoxClientError.disconnected }
          if scope == .commit, selectedCommit == nil {
            commits = try await remote.reviewCommits(cwd: cwd, base: baseRef)
            patch = ""
          } else {
            patch = try await remote.reviewPatch(cwd: cwd, base: baseRef, commit: selectedCommit)
          }
        }
        guard let self, !Task.isCancelled else { return }
        status.stringValue = patch.isEmpty ? "No changes in this scope" : scope.rawValue
        if let commits, !commits.isEmpty {
          status.stringValue = "Choose a commit"
          for commit in commits {
            let row = Surface()
            let hidden = NSButton()
            hidden.isHidden = true
            let button = s.button(commit.subject) { [weak self] in
              self?.selectedCommit = commit.sha
              self?.loadReviewScope()
            }
            button.alignment = .left
            row.subviews = [hidden, button, s.label(String(commit.sha.prefix(8)), -4, s.muted)]
            doc.addSubview(row)
          }
        } else {
          showReviewPatch(patch)
          if scope == .commit, let commit = selectedCommit {
            let button = s.button("Choose Another Commit") { [weak self] in
              self?.selectedCommit = nil
              self?.loadReviewScope()
            }
            controls.addArrangedSubview(button)
            status.stringValue = String(commit.prefix(8))
          } else if scope == .branch {
            let button = s.button(baseRef.map { "Base: " + $0 } ?? "Choose Base…") { [weak self] in
              self?.prompt("Compare Against Base", "Enter a branch name.", self?.baseRef ?? "", submit: "Compare") {
                [weak self] name in
                self?.baseRef = name
                self?.loadReviewScope()
              }
            }
            controls.addArrangedSubview(button)
          }
        }
        needsLayout = true
      } catch {
        guard !Task.isCancelled else { return }
        self?.status.stringValue = error.localizedDescription
      }
    }
  }

  private func showReviewPatch(_ patch: String) {
    let files = ChatReviewFile.read(patch)
    let small = files.count <= 10 && files.reduce(0, { $0 + $1.changedLines }) <= 400
    addReviewFiles(files, expanded: small || workspace?.p.diffFilesCollapsed == false)
    show(files.isEmpty ? patch : "")
    needsLayout = true
  }
}
