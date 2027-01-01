import AppKit
import FoxKit

extension Application {
  static func savedRoutes(of peer: Destination, _ record: ComputerRecord?) -> [URL] {
    guard !peer.local, let routes = record?.routes, !routes.isEmpty else { return [peer.base] }
    return routes
  }

  /// The addresses that Fox may use: a person has allowed each one that is not encrypted.
  static func usableRoutes(of peer: Destination, _ record: ComputerRecord?, in defaults: UserDefaults) -> [URL] {
    savedRoutes(of: peer, record).filter { PlainAddress.accepted($0, in: defaults) }
  }

  /// For the connection that opens the window, before there is a window.
  static func startRoutes(of peer: Destination, in defaults: UserDefaults = .standard) -> [URL] {
    let records = defaults.data(forKey: "computers").flatMap { try? JSONDecoder().decode([ComputerRecord].self, from: $0) } ?? []
    let routes = usableRoutes(of: peer, records.first { $0.environmentID == peer.environmentID }, in: defaults)
    return routes.isEmpty ? [peer.base] : routes
  }

  private func peer(_ id: String) -> Destination? {
    computers.first { $0.id == id }?.destination ?? (destination?.environmentID == id ? destination : nil)
  }

  /// This Mac has no address to choose.
  func keepsRoutes(_ id: String) -> Bool { pairedSessionStore != nil && peer(id).map { !$0.local } == true }

  func routes(of id: String) -> [URL] { peer(id).map { Self.savedRoutes(of: $0, record(for: id)) } ?? [] }

  /// Where Fox reaches this computer now, or would try first.
  func address(of id: String) -> URL? { routeStates[id]?.active ?? routes(of: id).first }

  func addRoute(_ link: URL, to id: String) async throws {
    guard let store = pairedSessionStore, keepsRoutes(id) else { throw FoxClientError.rejected("Pairing is unavailable.") }
    let base: URL
    do { base = try await RemoteServer.pairRoute(link, environmentID: id, store: store) } catch FoxClientError.environmentChanged {
      throw FoxClientError.rejected("That address reaches a different computer. Add that one by itself.")
    }
    guard keepsRoutes(id) else {
      try? await store.save(nil, base: base, environmentID: id)
      throw FoxClientError.disconnected
    }
    await saveRoutes(RouteKind.adding(base, to: routes(of: id)), of: id, renewed: base)
  }

  func moveRouteUp(_ base: URL, of id: String) async {
    var next = routes(of: id)
    guard let index = next.firstIndex(of: base), index > 0 else { return }
    next.swapAt(index, index - 1)
    await saveRoutes(next, of: id)
  }

  func removeRoute(_ base: URL, of id: String) async {
    let next = routes(of: id).filter { $0 != base }
    guard !next.isEmpty else { return }
    await saveRoutes(next, of: id)
  }

  private func saveRoutes(_ next: [URL], of id: String, renewed: URL? = nil) async {
    guard let store = pairedSessionStore, let peer = peer(id) else { return }
    let gone = routes(of: id).filter { !next.contains($0) }
    changeRecord(id) { $0.routes = next }
    let computer = computers.first { $0.id == id }
    let usable = Self.usableRoutes(of: peer, record(for: id), in: workspaceDefaults)
    if let server = computer.map(\.raw) ?? workspace.server as? RemoteServer, !usable.isEmpty {
      let alive = (try? await server.changeRoutes(usable, renewed: renewed, environmentID: id, store: store)) == true
      if !alive, renewed != nil {
        if computer == nil { openHome?(peer) } else if computer?.paused == false { resumeComputer(id) }
      }
      followRoutes(of: id, server)
    }
    for base in gone { try? await store.save(nil, base: base, environmentID: id) }
    redrawRoutes()
  }

  /// Called with each change of a connection.
  func followRoutes(of id: String, _ server: RemoteServer) {
    Task { [weak self] in
      let state = await server.routeState()
      guard let self, routeStates[id] != state else { return }
      routeStates[id] = state
      if let computer = computers.first(where: { $0.id == id }) {
        computer.facts.destination = Destination(base: state.active ?? computer.destination.base, environmentID: id, local: false)
      }
      workspace.needsLayout = true
      redrawRoutes()
    }
  }

  private func redrawRoutes() {
    guard let settings = (preferences as? SettingsWindow)?.settings, settings.page == .computers else { return }
    settings.redrawHostPage()
  }
}
