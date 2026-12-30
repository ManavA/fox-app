import Foundation

package struct TerminalTaskFolder: Decodable, Sendable, Equatable {
  package struct Repository: Decodable, Sendable, Equatable {
    package let repositoryPath, worktreePath, name: String
  }
  package let projectPath: String
  package let projectIsWorktree: Bool
  package let repositories: [Repository]
}

package struct TerminalTrackedFolder: Codable, Sendable, Equatable {
  package let name, path, state: String
  package let hasCommits: Bool?
}

package struct TerminalDiscoveredServer: Decodable, Sendable, Equatable {
  struct Owner: Decodable, Sendable, Equatable { let threadId: String }
  package let url: URL
  package let port: UInt16
  package let processName: String?
  package let pid: Int?
  let terminal, agent: Owner?
}

package struct TerminalUsageLimits: Decodable, Sendable, Equatable {
  package struct Window: Decodable, Sendable, Equatable {
    package let label: String
    package let usedPercent: Double
    package let modelIds: [String]?
    package let resetsAt: String?
  }
  package struct External: Decodable, Sendable, Equatable {
    package let label: String
    package let url: URL
  }
  package struct Unavailable: Decodable, Sendable, Equatable {
    package let message: String?
  }
  package let windows: [Window]
  package let externalUsage: External?
  package let unavailable: Unavailable?
  package let needsUsageAccess: Bool?
}

package protocol TerminalDetailReader: Sendable {
  func terminalTaskFolder(path: String, chat: String) async throws -> TerminalTaskFolder?
  func terminalTrackedFolders(project: String) async throws -> [TerminalTrackedFolder]
  func addTerminalWorktree(chat: String, repository: String) async throws
  func terminalDiscoveredServers(chat: String) -> AsyncThrowingStream<[TerminalDiscoveredServer], Error>
  func stopTerminalServer(pid: Int, port: UInt16) async throws
}

extension RemoteServer: TerminalDetailReader {
  package func terminalTaskFolder(path: String, chat: String) async throws -> TerminalTaskFolder? {
    struct Result: Decodable { let taskFolder: TerminalTaskFolder? }
    let result: Result = try await read("workspace.taskFolder", ["worktreePath": path, "threadId": chat])
    return result.taskFolder
  }

  package func terminalTrackedFolders(project: String) async throws -> [TerminalTrackedFolder] {
    struct Result: Decodable { let folders: [TerminalTrackedFolder] }
    let result: Result = try await read("workspace.listFolders", ["projectId": project])
    return result.folders
  }

  package func addTerminalWorktree(chat: String, repository: String) async throws {
    try await link.call("workspace.addTaskFolderRepository", ["threadId": chat, "repositoryPath": repository])
  }

  package func terminalDiscoveredServers(chat: String) -> AsyncThrowingStream<[TerminalDiscoveredServer], Error> {
    struct Result: Decodable, Sendable { let servers: [TerminalDiscoveredServer] }
    return AsyncThrowingStream(bufferingPolicy: .bufferingNewest(1)) { continuation in
      let frames = AsyncThrowingStream<Data, Error>.makeStream(bufferingPolicy: .bufferingNewest(1))
      let task = Task { [link] in
        await link.subscribe(.setup("subscribeDiscoveredLocalServers", .init(), frames.continuation))
        do {
          for try await frame in frames.stream {
            for result in try JSONDecoder().decode(Chunk<Result>.self, from: frame).values {
              continuation.yield(result.servers.filter {
                $0.terminal?.threadId == chat || $0.agent?.threadId == chat
              })
            }
          }
          continuation.finish()
        } catch { continuation.finish(throwing: error) }
      }
      continuation.onTermination = { _ in
        task.cancel()
        frames.continuation.finish()
      }
    }
  }

  package func stopTerminalServer(pid: Int, port: UInt16) async throws {
    try await link.call("preview.stopLocalServer", ["pid": pid, "port": Int(port)])
  }
}

extension RemoteServer {
  package func setTerminalUsageAccess(instance: String, driver: String, allow: Bool) async throws {
    struct Config: Decodable {
      struct Settings: Decodable { let providerInstances: [String: [String: JSONValue]] }
      let settings: Settings
    }
    let config: Config = try await read(Wire.config, [String: String]())
    var settings = config.settings.providerInstances[instance] ?? ["driver": .string(driver)]
    settings["usageAccess"] = .string(allow ? "allowed" : "denied")
    try await link.call("server.updateSettings", JSONValue.object([
      "patch": .object([:]),
      "providerInstanceMutation": .object([
        "operation": .string("upsert"), "instanceId": .string(instance), "instance": .object(settings),
      ]),
    ]))
  }
}
