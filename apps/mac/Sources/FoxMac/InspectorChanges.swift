#if !FOX_STORE
  import AppKit
  import FoxKit

  extension Inspector {
    func refreshIndex(_ checkout: Checkout) async {
      localIndex = nil
      unstagedPaths = nil
      serverIndex = nil
      guard checkout.isRepo, let root = checkout.workingTree.rootPath,
        let branch = checkout.refName,
        workspace?.permissions.contains("source-control:write") == true
      else { return }
      if let server = remote as? RemoteServer,
        let paths = try? await server.stagedPaths(in: root, branch: branch)
      {
        serverIndex = (server, root, branch)
        staged = paths
      }
      // Local hunk staging also works with hosts that predate the index RPC.
      guard workspace?.owner?.root.destination?.local == true, root.hasPrefix("/") else { return }
      let index = LocalGitIndex(root: URL(filePath: root), branch: branch)
      guard let files = try? await Task.detached(operation: {
        (staged: try index.stagedPaths(), unstaged: try index.unstagedPaths())
      }).value else { return }
      localIndex = index
      staged = files.staged
      unstagedPaths = files.unstaged
    }

    func clearPatchControls() {
      for view in patchControls.arrangedSubviews { view.removeFromSuperview() }
      localPatch = nil
      needsLayout = true
    }

    func showLocalPatch(_ index: LocalGitIndex, path: String, revision token: Int) {
      clearPatchControls()
      let showing = showStaged
      previewTask = Task { [weak self] in
        guard let self else { return }
        let patch = try? await Task.detached { try index.patch(path, staged: showing) }.value
        guard patchRevision == token, !Task.isCancelled else { return }
        if let patch, !patch.header.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
          localPatch = patch
          show(patch.header + patch.hunks.joined())
        } else if showing {
          show("No staged patch for " + path)
        } else if staged.contains(path) {
          show("No unstaged patch for " + path)
        } else {
          let fallback = try? await remote.patch(cwd, path: path)
          guard patchRevision == token, !Task.isCancelled else { return }
          show(fallback?.isEmpty == false ? fallback! : "No preview for " + path)
        }
        addPatchControls(index, path: path)
      }
    }

    private func addPatchControls(_ index: LocalGitIndex, path: String) {
      patchControls.spacing = 6
      let fileRow = NSStackView()
      fileRow.spacing = 6
      patchControls.orientation = .vertical
      patchControls.alignment = .leading
      patchControls.addArrangedSubview(fileRow)
      let staged = showStaged
      let file = s.button(staged ? "Unstage file" : "Stage file") { [weak self] in
        self?.changeIndex { try index.stageFile(path, staged: !staged) }
      }
      file.isBordered = true
      file.isEnabled =
        staged
        ? self.staged.contains(path)
        : localPatch != nil || !self.staged.contains(path)
      fileRow.addArrangedSubview(file)
      if let patch = localPatch, patch.hunk(0) != nil {
        let labels = patch.hunks.map { String($0.prefix(while: { !$0.isNewline })) }
        let hunks = Choice("Hunk", labels, labels[0]) { _ in }
        hunks.widthAnchor.constraint(lessThanOrEqualToConstant: 125).isActive = true
        let hunkRow = NSStackView(views: [hunks])
        hunkRow.spacing = 6
        patchControls.addArrangedSubview(hunkRow)
        let button = s.button(staged ? "Unstage hunk" : "Stage hunk") { [weak self, weak hunks] in
          guard let hunk = hunks?.indexOfSelectedItem, hunk >= 0 else { return }
          self?.changeIndex {
            try index.stageHunk(hunk, path: path, displayed: patch, staged: !staged)
          }
        }
        button.isBordered = true
        hunkRow.addArrangedSubview(button)
      }
      needsLayout = true
    }

    func changeIndex(_ edit: @escaping @Sendable () throws -> Void) {
      guard workspace?.connected == true,
        workspace?.permissions.contains("source-control:write") == true
      else { return }
      let root = cwd
      run { [self] in
        status.stringValue = "Updating Git…"
        try await Task.detached(operation: edit).value
        await refreshChanges(root)
      }
    }

    func addBranchControls(_ checkout: Checkout) {
      guard let branch = checkout.refName, let server = remote as? RemoteServer else { return }
      let root = cwd
      let actions = NSMenu()
      func add(_ title: String, _ run: @escaping () -> Void) {
        let item = GitMenuItem(
          title: title, action: #selector(GitMenuItem.invoke), keyEquivalent: "")
        item.run = run
        item.target = item
        actions.addItem(item)
      }
      add("Switch branch…") { [weak self] in self?.chooseBranch(server, root: root, current: branch)
      }
      if checkout.hasPrimaryRemote {
        add("Pull…") { [weak self] in
          self?.confirmGit("Pull changes into " + branch + "?", details: root, verb: "Pull") {
            try await server.pullChanges(root)
          }
        }
        add("Push…") { [weak self] in
          self?.confirmGit("Push " + branch + "?", details: root, verb: "Push") {
            try await server.pushChanges(root, branch: branch)
          }
        }
      }
      let menu = NSPopUpButton(frame: .zero, pullsDown: true)
      let title = NSMenuItem(title: "Branch", action: nil, keyEquivalent: "")
      actions.insertItem(title, at: 0)
      menu.menu = actions
      menu.setAccessibilityLabel("Branch actions")
      controls.addArrangedSubview(menu)
    }

    private func chooseBranch(_ server: RemoteServer, root: String, current: String) {
      guard !busy, workspace?.connected == true else { return }
      run { [self] in
        let alternatives = try await server.branches(root).map(\.name).filter { $0 != current }
        guard let first = alternatives.first, let window else {
          status.stringValue = "No other local branches."
          return
        }
        let alert = NSAlert()
        alert.messageText = "Switch branch"
        alert.informativeText = root
        let choice = Choice("Branch", alternatives, first) { _ in }
        choice.frame = NSRect(x: 0, y: 0, width: 330, height: 28)
        alert.accessoryView = choice
        alert.addButton(withTitle: "Switch")
        alert.addButton(withTitle: "Cancel")
        alert.beginSheetModal(for: window) { [weak self] response in
          guard response == .alertFirstButtonReturn, let name = choice.titleOfSelectedItem else {
            return
          }
          self?.runBranchAction { try await server.switchChangeBranch(name, in: root) }
        }
      }
    }

    private func confirmGit(
      _ title: String, details: String, verb: String, _ action: @escaping () async throws -> Void
    ) {
      guard !busy, let window else { return }
      let alert = NSAlert()
      alert.messageText = title
      alert.informativeText = details
      alert.addButton(withTitle: verb)
      alert.buttons[0].keyEquivalent = ""
      alert.addButton(withTitle: "Cancel")
      alert.beginSheetModal(for: window) { [weak self] response in
        if response == .alertFirstButtonReturn { self?.runBranchAction(action) }
      }
    }

    private func runBranchAction(_ action: @escaping () async throws -> Void) {
      guard workspace?.connected == true,
        workspace?.permissions.contains("source-control:write") == true
      else { return }
      let root = cwd
      run { [self] in
        status.stringValue = "Working…"
        try await action()
        await refreshChanges(root)
      }
    }

    func refreshChanges(_ root: String) async {
      if showingChanges, remote is any ChangesReader, changesScope != .staged, changesScope != .unstaged {
        loadReviewScope()
        return
      }
      do {
        let checkout = try await remote.checkout(root)
        await refreshIndex(checkout)
        reset()
        render(checkout)
      } catch {
        status.stringValue = "Git finished. Refresh to reload Changes."
      }
    }

    static func suggestCommit(_ paths: [String]) -> String {
      guard let first = paths.first else { return "" }
      if paths.count == 1 { return "Update " + (first as NSString).lastPathComponent }
      let folder = (first as NSString).deletingLastPathComponent
      if !folder.isEmpty, paths.allSatisfy({ ($0 as NSString).deletingLastPathComponent == folder })
      {
        return "Update " + (folder as NSString).lastPathComponent
      }
      return "Update " + String(paths.count) + " files"
    }
  }

  private final class GitMenuItem: NSMenuItem {
    var run: (() -> Void)?
    @objc func invoke() { run?() }
  }
  final class InspectorHandle: Surface {
    var width: CGFloat = 410
    let resize: (CGFloat) -> Void

    init(_ resize: @escaping (CGFloat) -> Void) {
      self.resize = resize
      super.init(frame: .zero)
      setAccessibilityRole(.slider)
      setAccessibilityLabel("Right panel width")
    }
    required init?(coder: NSCoder) { fatalError() }
    override var acceptsFirstResponder: Bool { true }
    override func resetCursorRects() { addCursorRect(bounds, cursor: .resizeLeftRight) }
    override func mouseDown(with event: NSEvent) { window?.makeFirstResponder(self) }
    override func mouseDragged(with event: NSEvent) {
      guard let parent = superview else { return }
      resize(parent.bounds.maxX - parent.convert(event.locationInWindow, from: nil).x)
    }
    override func keyDown(with event: NSEvent) {
      switch event.keyCode {
      case 123: resize(width + 20)
      case 124: resize(width - 20)
      default: super.keyDown(with: event)
      }
    }
    override func accessibilityValue() -> Any? { Int(width) }
    override func accessibilityPerformIncrement() -> Bool {
      resize(width + 20)
      return true
    }
    override func accessibilityPerformDecrement() -> Bool {
      resize(width - 20)
      return true
    }
  }
#endif
