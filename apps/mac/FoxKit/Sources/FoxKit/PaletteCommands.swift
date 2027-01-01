import Foundation

extension RemoteServer {
  #if os(macOS) && !FOX_STORE
    package func openPalettePortTunnel(_ port: UInt16) async throws -> URLSessionWebSocketTask {
      try await link.openPreviewTunnel(port: port)
    }
  #endif
  private struct CreatedProject: Decodable, Sendable {
    let projectId: String
    let workspaceRoot: String?
    let commitError: String?
  }

  package func ensureScratchProject() async throws -> String {
    let result: CreatedProject = try await read("projects.ensureScratch", [String: String]())
    return result.projectId
  }

  /// With `exact` a taken or bad name fails; without it the computer finds a free name.
  package func createPaletteProject(named name: String, parent: String? = nil, exact: Bool = false) async throws -> (
    id: String, commitError: String?
  ) {
    struct Input: Encodable, Sendable {
      let name: String
      let parentPath: String?
      let exactName: Bool?
    }
    let input = Input(name: name, parentPath: parent, exactName: exact ? true : nil)
    let result: CreatedProject = try await read("projects.createNew", input)
    return (result.projectId, result.commitError)
  }

  package func createProjectFolder(_ name: String, in parent: String?, initializeGit: Bool) async throws -> (
    project: Project, commitError: String?
  ) {
    struct Input: Encodable, Sendable {
      let name: String
      let parentPath: String?
      let initializeGit: Bool
    }
    let result: CreatedProject = try await read("projects.createNew",
      Input(name: name, parentPath: parent, initializeGit: initializeGit))
    guard let path = result.workspaceRoot else { throw FoxClientError.invalidFrame }
    return (Project(id: result.projectId, name: name, path: path), result.commitError)
  }

  package func clonePaletteProject(remoteURL: String, to destination: String) async throws -> String
  {
    struct Input: Encodable, Sendable {
      let projectId, title, createdAt, remoteUrl, destinationPath: String
    }
    let name = destination.split(whereSeparator: { $0 == "/" || $0 == "\\" }).last
    let result: CreatedProject = try await read(
      "projectClone.start",
      Input(
        projectId: UUID().uuidString, title: name.map(String.init) ?? destination,
        createdAt: Date.now.ISO8601Format(), remoteUrl: remoteURL, destinationPath: destination))
    return result.projectId
  }

  package func createGuestLink(for chat: String) async throws -> URL {
    struct Link: Decodable, Sendable { let url: URL }
    let result: Link = try await read("guestShare.create", ["threadId": chat])
    return result.url
  }

  package func updatePaletteProject(_ id: String, title: String? = nil, pinned: Bool? = nil)
    async throws
  {
    struct Input: Encodable, Sendable {
      let type = "project.update"
      let commandId = UUID().uuidString
      let projectId: String
      let title: String?
      let pinned: Bool?
    }
    try await link.call(Wire.dispatch, Input(projectId: id, title: title, pinned: pinned))
  }

  package func restartPaletteSession(for chat: String, provider: String?, path: String?) async throws {
    struct Input: Encodable, Sendable {
      let threadId: String
      let fields = ["providerSessions"]
    }
    struct Projection: Decodable, Sendable {
      struct Session: Decodable, Sendable { let id: String }
      let providerSessions: [Session]
    }
    let result: Projection = try await read("orchestration.getThreadProjection", Input(threadId: chat))
    for session in result.providerSessions {
      try await link.call(Wire.dispatch, [
        "type": "provider-session.detach", "commandId": UUID().uuidString, "threadId": chat,
        "providerSessionId": session.id, "reason": "client-requested",
      ])
    }
    if let provider {
      struct Refresh: Encodable, Sendable {
        let instanceId: String
        let cwd: String?
        let fresh = true
      }
      try await link.call("server.refreshProviders", Refresh(instanceId: provider, cwd: path))
    }
  }
}
