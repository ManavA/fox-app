#if FOX_STORE
  import AppKit
  import FoxKit

  @MainActor func checkStore() async throws {
    let launcher = Launcher()
    launcher.showWelcome()
    launcher.main.contentView?.layoutSubtreeIfNeeded()
    launcher.sample(hidden: true)
    guard let workspace = launcher.app?.workspace else { throw FoxClientError.invalidFrame }
    var shell = workspace.server.shell().makeAsyncIterator()
    guard let state = try await shell.next() else { throw FoxClientError.disconnected }
    workspace.update(state)
    workspace.layoutSubtreeIfNeeded()
    guard state.groups.count == 1, state.groups.first?.workerIDs.count == 2,
      workspace.primary?.files.isHidden == true
    else { throw FoxClientError.invalidFrame }
    workspace.inspectChanges()
    guard let changes = workspace.inspector else { throw FoxClientError.invalidFrame }
    await changes.loadTask?.value
    await changes.previewTask?.value
    guard changes.doc.subviews.count == 2,
      (changes.detail.documentView as? NSTextView)?.string.contains("center = anchor") == true
    else { throw FoxClientError.invalidFrame }
    workspace.inspectDatabase()
    guard let database = workspace.inspector else { throw FoxClientError.invalidFrame }
    await database.loadTask?.value
    guard database.status.stringValue.contains("Ready") else { throw FoxClientError.invalidFrame }
    database.dismiss()
    try await workspace.server.send(.approve("chat-0", requestID: "verify", decision: .accept))
    workspace.showPanel(.terminal("chat-0", "sample"))
    workspace.layoutSubtreeIfNeeded()
    guard !launcher.main.isVisible, workspace.leaves.count == 2,
      let next = try await shell.next(), next.chats.first?.status == .done
    else { throw FoxClientError.invalidFrame }
    print("Hidden sample, workers, Changes, FoxDB, approval and split passed")
  }
#endif
