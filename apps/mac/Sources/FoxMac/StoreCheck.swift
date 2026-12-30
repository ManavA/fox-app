#if FOX_STORE
  import AppKit
  import FoxKit

  @MainActor func checkStore() async throws {
    let launcher = Launcher()
    launcher.showWelcome()
    launcher.main.contentView?.layoutSubtreeIfNeeded()
    launcher.sample()
    guard let workspace = launcher.app?.workspace else { throw FoxClientError.invalidFrame }
    var shell = workspace.server.shell().makeAsyncIterator()
    guard let state = try await shell.next() else { throw FoxClientError.disconnected }
    workspace.update(state)
    workspace.layoutSubtreeIfNeeded()
    try await workspace.server.send(.approve("chat-0", requestID: "verify", decision: .accept))
    workspace.showPanel(.terminal("chat-0", "sample"))
    workspace.layoutSubtreeIfNeeded()
    guard !launcher.main.isVisible, workspace.leaves.count == 2,
      let next = try await shell.next(), next.chats.first?.status == .done
    else { throw FoxClientError.invalidFrame }
    print("Hidden sample, approval and split passed")
  }
#endif
