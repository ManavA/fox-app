#if FOX_STORE
  import AppKit
  import FoxKit

  @MainActor func checkStore() async throws {
    let launcher = Launcher()
    launcher.showWelcome()
    launcher.main.contentView?.layoutSubtreeIfNeeded()
    launcher.sample(hidden: true)
    guard let app = launcher.app else { throw CheckFailure("The sample did not start") }
    let workspace = app.workspace
    for await state in workspace.server.connection() { app.connection(state); break }
    var shell = workspace.server.shell().makeAsyncIterator()
    guard let state = try await shell.next() else { throw FoxClientError.disconnected }
    workspace.update(state)
    workspace.layoutSubtreeIfNeeded()
    guard state.groups.count == 1, state.groups.first?.workerIDs.count == 2,
      workspace.primary?.files.isHidden == true
    else { throw CheckFailure("Workers of the sample") }
    workspace.inspectChanges()
    guard let changes = workspace.inspector else { throw CheckFailure("Changes did not open") }
    await changes.loadTask?.value
    await changes.previewTask?.value
    let files = changes.inlineDiff.files.map(\.path)
    files.forEach(changes.loadInlinePatch)
    for task in changes.inlineTasks.values { await task.value }
    changes.inlineDiff.layoutSubtreeIfNeeded()
    guard files.count == 2,
      changes.inlineDiff.patches.values.contains(where: { $0.contains("center = anchor") })
    else { throw CheckFailure("Changes: \(files.count) files, \(changes.inlineDiff.patches.count) patches") }
    workspace.inspectDatabase()
    guard let database = workspace.inspector else { throw CheckFailure("FoxDB did not open") }
    await database.loadTask?.value
    guard database.status.stringValue == NativeStrings.text("Saved decisions") else { throw CheckFailure("FoxDB: " + database.status.stringValue) }
    database.dismiss()
    try await workspace.server.send(.approve("chat-0", requestID: "verify", decision: .accept))
    workspace.showPanel(.terminal("chat-0", "sample"))
    workspace.layoutSubtreeIfNeeded()
    guard !launcher.main.isVisible, workspace.leaves.count == 2,
      let next = try await shell.next(), next.chats.first?.status == .done
    else { throw CheckFailure("Approval and split: \(workspace.leaves.count) panes") }
    try checkInterface(app)
    print("Hidden sample, workers, Changes, FoxDB, approval and split passed")
  }
#endif
