import Foundation

package struct Readiness: Decodable, Sendable {
  package struct Check: Decodable, Sendable { package let status: String }
  package struct Step: Decodable, Sendable {
    package let why: String
    package let command: String?
  }
  package let state: String
  package let branch: String?
  package let callers, radar, tests, notes: Check
  package let next: [Step]
}
package struct ModuleMap: Decodable, Sendable {
  package struct Module: Decodable, Sendable {
    package let id: String
    package let files, symbols: Int
  }
  package struct Edge: Decodable, Sendable {
    package let from, to: String
    package let calls, certain: Int
  }
  package let modules: [Module]
  package let modulesTotal: Int
  package let edges: [Edge]
}
package struct Decisions: Decodable, Sendable {
  package struct Entry: Decodable, Sendable {
    package let title, handle: String
    package let body, author, at: String?
  }
  package let entries: [Entry]
  package let nextCursor: Int?
}
extension RemoteServer {
  private struct Target: Encodable {
    let projectId: String
    let threadId: String?
    let fresh = true
  }
  /// `nil` for a new chat without a message. The server then reads the folder of the project.
  private func startedChat(_ id: String) async -> String? {
    guard draftFolders.withLock({ $0[id] }) != nil else { return id }
    return await link.directory(id) == nil ? nil : id
  }
  package func readiness(_ project: String, _ chat: String) async throws -> Readiness {
    try await read("fox.ready", Target(projectId: project, threadId: startedChat(chat)))
  }
  package func modules(_ project: String, _ chat: String) async throws -> ModuleMap {
    try await read("fox.map", Target(projectId: project, threadId: startedChat(chat)))
  }
  /// The server gives the index five minutes.
  package func indexProject(_ project: String) async throws {
    _ = try await link.response("foxdb.indexProject", ["projectId": project], timeout: .seconds(330))
  }
  package func decisions(
    _ project: String, query: String = "", cursor: Int? = nil, reference: String? = nil
  ) async throws -> Decisions {
    struct Input: Encodable {
      let projectId: String
      let view = "memory"
      let kind = "decision"
      let query: String?
      let cursor: Int?
      let reference: String?
    }
    return try await read(
      "fox.read",
      Input(
        projectId: project, query: query.isEmpty ? nil : String(query.prefix(200)), cursor: cursor,
        reference: reference))
  }
}
