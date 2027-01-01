import Foundation

/// What an address of a computer is.
package enum RouteKind: Sendable {
  case here, lan, tailscale, vpn, other

  package init(_ base: URL) {
    let host = (base.host ?? "").lowercased().trimmingCharacters(in: CharacterSet(charactersIn: "[]."))
    let parts = host.split(separator: ".", omittingEmptySubsequences: false).compactMap { UInt8($0) }
    if host == "localhost" || host == "::1" || parts.count == 4 && parts[0] == 127 { self = .here }
    else if host.hasSuffix(".ts.net") || host.hasPrefix("fd7a:115c:a1e0:") { self = .tailscale }
    else if parts.count == 4 {
      switch (parts[0], parts[1]) {
      case (100, 64...127): self = .vpn
      case (10, _), (192, 168), (169, 254), (172, 16...31): self = .lan
      default: self = .other
      }
    } else if host.contains(":") {
      let first = host.split(separator: ":", omittingEmptySubsequences: false).first.flatMap { UInt16($0, radix: 16) } ?? 0
      self = first & 0xfe00 == 0xfc00 || first & 0xffc0 == 0xfe80 ? .lan : .other
    } else {
      self = [".local", ".lan", ".home.arpa"].contains(where: host.hasSuffix) || !host.contains(".") ? .lan : .other
    }
  }

  /// The newest pairing comes first.
  package static func adding(_ base: URL, to routes: [URL]) -> [URL] { [base] + routes.filter { !same($0, base) } }

  package static func same(_ a: URL, _ b: URL) -> Bool {
    func key(_ url: URL) -> String {
      let scheme = url.scheme?.lowercased() ?? ""
      return [scheme, url.host?.lowercased() ?? "", String(url.port ?? (scheme == "https" ? 443 : 80)),
        url.path.trimmingCharacters(in: CharacterSet(charactersIn: "/"))].joined(separator: "|")
    }
    return key(a) == key(b)
  }
}

package struct RouteState: Equatable, Sendable {
  package var active: URL?
  package var refused = Set<URL>()
  package var canPairDirectly = false
  package init(active: URL? = nil, refused: Set<URL> = []) {
    self.active = active
    self.refused = refused
  }
}

extension RemoteServer {
  /// Uses the first of these addresses at which the computer answers.
  package convenience init(routes bases: [URL], model: FoxModel, expectedEnvironmentID: String, store: any SessionStore) throws {
    let routes = try bases.map { try Self.route($0, expectedEnvironmentID, store) }
    guard let first = routes.first else { throw FoxClientError.invalidEndpoint }
    self.init(link: Link(auth: first, model: model, routes: routes), expectedID: expectedEnvironmentID)
  }

  private static func route(_ base: URL, _ id: String, _ store: any SessionStore) throws -> SignIn {
    SignIn(try Endpoint(base: base, credential: .stored), expectedID: id, store: store)
  }

  package func routeState() async -> RouteState { await link.link.directRouteState() }

  package func pairDirectly(at base: URL, environmentID: String, store: any SessionStore) async throws {
    try await link.link.pairDirectly(at: base, environmentID: environmentID, store: store)
  }

  /// False when this connection has ended and a new one is needed.
  package func changeRoutes(_ bases: [URL], renewed: URL? = nil, environmentID: String, store: any SessionStore) async throws -> Bool {
    let fresh = try bases.map { try Self.route($0, environmentID, store) }
    return await link.link.changeRoutes(fresh, renewed: renewed)
  }

  /// Pairs one more address of a computer that is known already. Another computer never sees the code of the link.
  package static func pairRoute(_ link: URL, environmentID: String, store: any SessionStore) async throws -> URL {
    let endpoint = try Endpoint(link: link)
    let route = SignIn(endpoint, expectedID: environmentID, store: store)
    let (socket, _) = try await route.open()
    // The connection ends with its sign-in.
    defer { withExtendedLifetime(route) { socket.cancel() } }
    guard await socket.answers() else { throw FoxClientError.disconnected }
    return endpoint.base
  }
}

extension URLSessionWebSocketTask {
  /// A server can answer every other question and still refuse this kind of connection.
  func answers() async -> Bool {
    let limit = Task {
      try await Task.sleep(for: .seconds(6))
      cancel()
    }
    defer { limit.cancel() }
    do {
      try await send(.string(#"{"_tag":"Ping"}"#))
      _ = try await receive()
      return true
    } catch {
      cancel()
      return false
    }
  }
}

extension Link {
  /// How long the preferred addresses may stay silent before another one that answers is used.
  static let patience = Duration.milliseconds(1200)

  func openFirstRoute(_ turn: Int) async throws -> (SignIn, URLSessionWebSocketTask, ServerInfo) {
    let routes = routes.filter { !rests($0) } + routes.filter(rests)
    return try await withThrowingTaskGroup(of: (Int, Bool).self) { group in
      defer { group.cancelAll() }
      for (index, route) in routes.enumerated() { group.addTask { (index, await route.answers()) } }
      group.addTask {
        try? await Task.sleep(for: Self.patience)
        return (-1, true)
      }
      var answers = [Int: Bool](), tried = Set<Int>(), patient = true
      func next() -> Int? {
        for index in routes.indices where !tried.contains(index) {
          if answers[index] == true { return index }
          if answers[index] == nil, patient { return nil }
        }
        return nil
      }
      while answers.count < routes.count, let (answered, yes) = try await group.next() {
        if answered < 0 { patient = false } else { answers[answered] = yes }
        while let index = next() {
          tried.insert(index)
          let route = routes[index]
          do {
            let (ws, info) = try await route.open()
            if await ws.answers() { return (route, ws, info) }
            fail(route, turn)
          } catch FoxClientError.needsPairing { refuse(route, turn) }
          catch FoxClientError.incompatibleServer(let version) { throw FoxClientError.incompatibleServer(version) }
          catch {
            try Task.checkCancellation()
            fail(route, turn)
          }
        }
      }
      throw routes.allSatisfy({ refused.contains($0.base) }) ? FoxClientError.needsPairing : .disconnected
    }
  }
}
