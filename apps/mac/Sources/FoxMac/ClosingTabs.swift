import AppKit
import FoxKit

extension Workspace {
  /// Closes a tab. A tab that is one terminal ends the terminal, with the usual question when it is busy
  /// and ten seconds of Undo. Every other tab closes and its work goes on.
  func closeTab(endingTerminal id: String) {
    guard case .pane(let pane)? = tabs.layouts[id], let ref = pane.terminalRef,
      allowsWorkspaceOperation("terminal:operate", for: ref.chatID), !closingTerminals.contains(ref),
      terminals.contains(where: { $0.ref == ref && ["running", "starting"].contains($0.status) })
    else { close(id); return }
    confirmTerminalClose(busyTerminals([ref])) { [weak self] in
      guard let self, tabs.layouts[id] == .pane(pane), let index = tabs.ids.firstIndex(of: id) else { return }
      close(id)
      tabs.forgetClosedTab(id)
      offerTerminalClose([ref]) { [weak self] in
        guard let self else { return false }
        if !tabs.ids.contains(id) { tabs.insert(.pane(pane), at: index, id: id, focused: pane) }
        selectTab(id)
        displayTab()
        return true
      }
    }
  }
}
