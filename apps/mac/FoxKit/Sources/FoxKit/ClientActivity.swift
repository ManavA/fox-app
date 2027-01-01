import Foundation

/// Tells a server that a person is at this app. Without it the server looks for changes only when asked,
/// so a server that starts in a terminal stays unknown.
package struct ClientActivity: Encodable, Sendable, Equatable {
  package struct Scope: Encodable, Sendable, Equatable { let type: String }

  package static let interval: TimeInterval = 75
  private static let lease: TimeInterval = 120

  let clientId: String
  let clientKind = "desktop-renderer"
  package let visible, focused, recentlyInteracted: Bool
  package let appState: String
  let scopes = [Scope(type: "provider-status")]
  let ttlMs = Int(lease * 1000)
  let observedAt: String

  package init(client: String, visible: Bool, active: Bool, idle: TimeInterval, now: Date = .now) {
    clientId = client
    self.visible = visible
    focused = active
    recentlyInteracted = active && idle <= Self.lease
    appState = active ? "active" : visible ? "inactive" : "background"
    observedAt = now.formatted(.iso8601)
  }
}

extension RemoteServer {
  package func report(_ activity: ClientActivity) async throws {
    try await link.call("server.reportClientActivity", activity)
  }
}
