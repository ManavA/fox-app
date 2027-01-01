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
  func address(of id: String) -> URL? {
    let routes = routes(of: id)
    return routeStates[id]?.active.flatMap { routes.contains($0) ? $0 : nil } ?? routes.first
  }

  /// The computer of the window at an address that is still saved.
  var homeDestination: Destination? {
    destination.map { Destination(base: address(of: $0.environmentID) ?? $0.base, environmentID: $0.environmentID, local: $0.local) }
  }

  /// The window opened with a new pairing link. Earlier addresses stay as long as they have a sign-in.
  static func keepPairing(_ base: URL, of id: String, known: [Destination], store: any SessionStore, in defaults: UserDefaults = .standard) async {
    var records = defaults.data(forKey: "computers").flatMap { try? JSONDecoder().decode([ComputerRecord].self, from: $0) } ?? []
    let index = records.firstIndex { $0.environmentID == id }
    let saved = index.flatMap { records[$0].routes } ?? known.filter { $0.environmentID == id && !$0.local }.map(\.base)
    var kept = [URL]()
    for route in saved {
      var gone = false
      do { gone = try await store.load(base: route, environmentID: id) == nil } catch {}
      if !gone { kept.append(route) }
    }
    let routes = RouteKind.adding(base, to: kept)
    if let index { records[index].routes = routes } else {
      var record = ComputerRecord(environmentID: id)
      record.routes = routes
      records.append(record)
    }
    defaults.set(try? JSONEncoder().encode(records), forKey: "computers")
  }

  func addRoute(_ link: URL, to id: String) async throws {
    guard let store = pairedSessionStore, keepsRoutes(id) else { throw FoxClientError.rejected("Pairing is unavailable.") }
    guard pairingRouteComputers.insert(id).inserted else { throw FoxClientError.rejected("Pairing is unavailable.") }
    defer { pairingRouteComputers.remove(id) }
    let base: URL
    do { base = try await RemoteServer.pairRoute(link, environmentID: id, store: store) } catch FoxClientError.environmentChanged {
      throw FoxClientError.rejected("That address reaches a different computer. Add that one by itself.")
    } catch FoxClientError.needsPairing {
      throw FoxClientError.rejected("This code or link no longer works. Create a new one.")
    } catch let error where error is URLError || error as? FoxClientError == .disconnected {
      try Task.checkCancellation()
      await dropUnsaved(link, id)
      throw FoxClientError.rejected("This address does not answer. Check that the computer is on and that this Mac can reach it.")
    }
    guard keepsRoutes(id), !Task.isCancelled else {
      await dropUnsaved(link, id)
      throw CancellationError()
    }
    await saveRoutes(RouteKind.adding(base, to: routes(of: id)), of: id, renewed: base)
  }

  func pairDirectRoute(_ base: URL, to id: String) async throws {
    guard let store = pairedSessionStore, keepsRoutes(id), PlainAddress.accepted(base, in: workspaceDefaults),
      !routes(of: id).contains(where: { RouteKind.same($0, base) }),
      let remote = (computers.first { $0.id == id }?.raw ?? (id == homeID ? workspace.server as? RemoteServer : nil))
    else { throw FoxClientError.rejected("Pairing is unavailable.") }
    guard pairingRouteComputers.insert(id).inserted else { throw FoxClientError.rejected("Pairing is unavailable.") }
    defer { pairingRouteComputers.remove(id) }
    try await remote.pairDirectly(at: base, environmentID: id, store: store)
    guard keepsRoutes(id), !Task.isCancelled else {
      if !routes(of: id).contains(where: { RouteKind.same($0, base) }) {
        try? await store.save(nil, base: base, environmentID: id)
      }
      throw CancellationError()
    }
    await saveRoutes(RouteKind.adding(base, to: routes(of: id)), of: id, renewed: base)
  }

  /// A sign-in at an address that is not in the list is of no use.
  private func dropUnsaved(_ link: URL, _ id: String) async {
    guard let base = try? Destination.origin(link), !routes(of: id).contains(base) else { return }
    try? await pairedSessionStore?.save(nil, base: base, environmentID: id)
  }

  /// The window signed out, so none of its addresses keeps a sign-in.
  func forgetRoutes() async {
    let id = homeID
    for base in routes(of: id) { try? await pairedSessionStore?.save(nil, base: base, environmentID: id) }
    changeRecord(id) { $0.routes = nil }
    routeStates[id] = nil
  }

  /// A person has allowed an address that is not encrypted.
  func allowRoute(_ base: URL, of id: String) async {
    PlainAddress.accept(base, in: workspaceDefaults)
    await saveRoutes(routes(of: id), of: id)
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
    placeComputer(id)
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
      placeComputer(id)
      workspace.needsLayout = true
      redrawRoutes()
    }
  }

  private func placeComputer(_ id: String) {
    guard let computer = computers.first(where: { $0.id == id }), let base = address(of: id) else { return }
    computer.facts.destination = Destination(base: base, environmentID: id, local: false)
  }

  private func redrawRoutes() {
    guard let settings = (preferences as? SettingsWindow)?.settings, settings.page == .computers else { return }
    settings.redrawHostPage()
  }
}
