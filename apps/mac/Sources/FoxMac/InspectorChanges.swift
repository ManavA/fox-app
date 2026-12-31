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
        workspace?.facts(for: chat).permissions.contains("source-control:write") == true
      else { return }
      if let server = remote as? RemoteServer,
        let paths = try? await server.stagedPaths(in: root, branch: branch)
      {
        serverIndex = (server, root, branch)
        staged = paths
      }
      // Local hunk staging also works with hosts that predate the index RPC.
      guard workspace?.facts(for: chat).destination?.local == true, root.hasPrefix("/") else { return }
      let index = LocalGitIndex(root: URL(filePath: root), branch: branch)
      guard let files = try? await Task.detached(operation: {
        (staged: try index.stagedPaths(), unstaged: try index.unstagedPaths())
      }).value else { return }
      localIndex = index
      staged = files.staged
      unstagedPaths = files.unstaged
    }

    func chooseBranch(_ server: RemoteServer, root: String, current: String) {
      guard !busy, workspace?.facts(for: chat).connected == true else { return }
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

    private func runBranchAction(_ action: @escaping () async throws -> Void) {
      guard workspace?.facts(for: chat).connected == true,
        workspace?.facts(for: chat).permissions.contains("source-control:write") == true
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
#endif
