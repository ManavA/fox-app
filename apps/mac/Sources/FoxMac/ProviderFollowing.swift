import AppKit
import FoxKit

extension Application {
  func followProviders(of server: RemoteServer) -> Task<Void, Never> {
    Task { [weak self] in
      do {
        for try await update in server.providerUpdates() {
          guard let self, !Task.isCancelled, (workspace.server as? RemoteServer) === server else { return }
          switch update {
          case .providers(let list): acceptProviders(list)
          case .settings(let settings): workspace.launchSettings = settings
          case .other: break
          }
        }
      } catch {}
    }
  }

  func acceptProviders(_ list: [Provider]) {
    let same = workspace.providers.offersSame(as: list)
    workspace.providers = list
    if !list.isEmpty { workspace.awaitsAgents = false }
    (preferences as? SettingsWindow)?.settings.refreshAgentAvailability()
    guard !same else { return showTightLimits() }
    children.forEach(sync)
    if workspace.hasShell { workspace.displayTab() }
    refillLaunchMenus()
  }

  func acceptProviders(_ list: [Provider], from computer: Computer) {
    let same = computer.facts.providers.offersSame(as: list)
    computer.facts.providers = list
    guard !same else { return showTightLimits() }
    computersChanged()
    refillLaunchMenus()
  }

  private func showTightLimits() {
    for child in children { child.workspace.providers = workspace.providers }
    for w in ([self] + children).map(\.workspace) { if let chat = w.focused ?? w.primary { w.showTightLimit(for: chat) } }
  }

  func refillLaunchMenus() {
    for app in [self] + children { app.workspace.refillLaunchMenu() }
  }
}

extension [Provider] {
  func offersSame(as other: [Provider]) -> Bool {
    count == other.count && zip(self, other).allSatisfy { $0.offersSame(as: $1) }
  }
}

extension Workspace {
  /// Fills an open menu again. It waits while a button is down, so that no row moves under a click.
  func refillLaunchMenu() {
    guard let view = workspaceMenu, view.refill != nil else { return }
    if NSEvent.pressedMouseButtons != 0, live {
      DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) { [weak self] in self?.refillLaunchMenu() }
      return
    }
    guard let menu = view.refill?() else { return }
    view.replaceRows(menu)
    view.setFrameOrigin(NSPoint(x: view.frame.minX, y: max(4, min(view.frame.minY, bounds.maxY - view.frame.height - 4))))
  }
}
