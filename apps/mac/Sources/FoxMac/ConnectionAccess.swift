import AppKit
import FoxKit

enum ConnectionAccess { case unknown, allowed, refused }

extension ComputerFacts {
  /// The computer has said who it is and what this connection may do.
  var known: Bool { connected && (serverInfo != nil || !permissions.isEmpty) }
}

extension Workspace {
  /// What a chat's computer allows. Before its connection has said so, the answer is unknown and not no.
  func access(_ scope: String? = nil, for chat: String?) -> ConnectionAccess {
    let facts = facts(for: chat)
    guard live else { return facts.connected ? .allowed : .refused }
    guard facts.known else { return .unknown }
    return scope.map(facts.permissions.contains) == false ? .refused : .allowed
  }

  func waitingWords(for chat: String? = nil) -> String {
    NativeStrings.text(facts(for: chat).serverInfo == nil ? "Connecting…" : "Not connected")
  }

  /// Loads what waited for this computer.
  func connectionArrived(_ computer: String?) {
    if hasShell { displayTab() }
    let views = (Array(panes.values) + Array(parked.values)).map(\.content) + [overlayInspector].compactMap { $0 }
    for case let panel as Inspector in views where ComputerID.computer(panel.chat) == computer { panel.connectionArrived() }
    for case let chat as Conversation in panes.values.map(\.content) where ComputerID.computer(chat.id) == computer { chat.watchPlans() }
    for case let browser as Browser in views { browser.needsLayout = true }
    for page in pages.values where page.problem == "offline" || page.busy { page.reload() }
    if usageSheet?.offline == true { usageSheet?.load() }
    if let chat = focused ?? primary { showTightLimit(for: chat) }
    needsLayout = true
  }
}

extension Inspector {
  /// Says that the computer has not answered yet. The panel loads when it does.
  func waitsForConnection() -> Bool {
    guard let workspace, workspace.access(for: chat) == .unknown else {
      waiting = false
      return false
    }
    waiting = true
    previewTask?.cancel()
    let words = workspace.waitingWords(for: chat)
    if let files { files.show(words) } else if let body = workspaceBody as? WorkspaceItemPanel { body.showStatus(words) } else {
      reset()
      status.stringValue = words
    }
    return true
  }

  func connectionArrived() {
    guard showingChanges || waiting || files?.disconnected == true,
      workspace?.access(for: chat) != .unknown else { return }
    waiting = false
    reload()
  }
}
