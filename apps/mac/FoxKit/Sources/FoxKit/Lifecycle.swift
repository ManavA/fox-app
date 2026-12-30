import Foundation

public enum ServerSignal: Sendable { case sleep, wake, networkChanged, background, foreground }

extension RemoteServer {
  public func notify(_ signal: ServerSignal) async { await link.notify(signal) }
}

/// Keep one pool per signed-in profile. All windows share its environments.
public actor ServerPool {
  private var entries: [String: RemoteServer] = [:]
  public init() {}
  public func server(
    environmentID: String, base: URL, credential: FoxCredential, model: FoxModel,
    store: (any SessionStore)? = nil
  ) throws -> RemoteServer {
    guard !environmentID.isEmpty else { throw FoxClientError.invalidEndpoint }
    if let existing = entries[environmentID] { return existing }
    let server = try RemoteServer(
      base: base, credential: credential, model: model, expectedEnvironmentID: environmentID,
      store: store)
    entries[environmentID] = server
    return server
  }
  public func remove(_ environmentID: String) async {
    if let old = entries.removeValue(forKey: environmentID) { await old.link.close() }
  }
  public func notify(_ signal: ServerSignal) async {
    for server in entries.values { await server.notify(signal) }
  }
}
