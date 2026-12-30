import Foundation

package struct SettingsLearning: Decodable, Sendable {
  package struct Entry: Decodable, Sendable {
    package let id, name, projectId, status: String
    package let summary, removed, added: String?
    package let writer: Bool?
    package let baseline, candidate, total: Double?
  }
  package struct Lesson: Decodable, Sendable {
    package struct Uses: Decodable, Sendable {
      package let given, givenFailures, heldOut, heldOutFailures: Int
    }
    package let uses: Uses?
    package let id, project, text: String
    package let disabled: Bool
    package let on: Bool?
  }
  package let mode: String
  package let entries: [Entry]
  package let lessons: [Lesson]?
}

package struct SettingsSkill: Decodable, Sendable {
  package let name, description, instructions: String
  package let projectId: String?
}

package struct SettingsComputers: Decodable, Sendable {
  package struct Computer: Decodable, Sendable {
    package let environmentId, label: String
    package let access, status: String?
  }
  package struct Step: Decodable, Sendable {
    package let step: String
    package let code, digits, asked, reason: String?
    package let addresses: [String]?
    package let other: Computer?
    package let confirmed, replaces, linked, showedCode: Bool?
  }
  package let step: Step
  package let computers: [Computer]
}

package struct SettingsMemory: Decodable, Sendable {
  package struct Project: Decodable, Sendable {
    package let projectId, title: String
    package let on: Bool
    package let heldBack: Int
  }
  package struct Computer: Decodable, Sendable {
    package struct Offer: Decodable, Sendable { package let key, label: String }
    package let environmentId: String
    package let syncing: Bool
    package let lastSyncAt, problem: String?
    package let offers: [Offer]
  }
  package let problem: String?
  package let projects: [Project]
  package let allProjects: Bool
  package let computers: [Computer]
}

package struct SettingsClient: Decodable, Sendable {
  package struct Metadata: Decodable, Sendable {
    package let label, os, browser: String?
    package let deviceType: String
  }
  package let sessionId: String
  package let client: Metadata
  package let current, connected: Bool
  package let pairedComputer: Bool?
}

package struct SettingsSharedChat: Decodable, Sendable {
  package let threadId, shareId, title: String
  package let guestName: String?
}

package struct SettingsStorage: Decodable, Sendable {
  package let databaseBytes, reclaimableBytes: Int64
}
package struct SettingsCleanup: Decodable, Sendable {
  package struct Counts: Decodable, Sendable { package let removed, kept, failed: Int }
  package let counts: Counts
  package let bytesFreed: Int64
  package let finishedAt: String
}

package struct SettingsTools: Decodable, Sendable {
  package struct Server: Decodable, Sendable {
    package let name, definedBy: String
    package let summary: String?
    package let enabled: Bool
  }
  package struct Skill: Decodable, Sendable {
    package let name: String
    package let description: String?
    package let enabled: Bool
  }
  package let mcpServers: [Server]
  package let skills: [Skill]
}

package struct SettingsAgentTool: Decodable, Sendable {
  package struct Source: Decodable, Sendable {
    package let agent: String
    package let disabled: Bool?
  }
  package let name: String
  package let unsupported: String?
  package let sources: [Source]
}

extension RemoteServer {
  package func settingsRefreshAgents() async throws -> [Provider] {
    struct Result: Decodable, Sendable { let providers: [Provider] }
    let refreshed: Result = try await read("server.refreshProviders", [String: String]())
    return refreshed.providers
  }

  private func settingsSnapshot<Value: Decodable & Sendable>(_ tag: String) async throws -> Value {
    let data = try await link.snapshot(tag)
    let result = try JSONDecoder().decode(Chunk<Value>.self, from: data)
    guard let value = result.values.first else { throw FoxClientError.invalidFrame }
    return value
  }

  package func settingsLearning() async throws -> SettingsLearning {
    try await read("skillLearning.view", [String: String]())
  }
  package func settingsLearningMode(_ mode: String) async throws {
    try await link.call("skillLearning.setMode", ["mode": mode])
  }
  package func settingsLearningAction(_ action: String, id: String) async throws {
    try await link.call("skillLearning.act", ["action": action, "id": id])
  }
  package func settingsSkills() async throws -> [SettingsSkill] {
    try await read("savedSkills.list", [String: String]())
  }
  package func settingsSaveSkill(
    projectID: String?, name: String, description: String, instructions: String,
    replacing: SettingsSkill?
  ) async throws {
    struct Text: Encodable {
      let name, description, instructions: String
    }
    struct Input: Encodable {
      let projectId: String?
      let skill: Text
      let replaces: Text?

      func encode(to encoder: Encoder) throws {
        enum Key: String, CodingKey { case projectId, skill, replaces }
        var box = encoder.container(keyedBy: Key.self)
        try box.encode(projectId, forKey: .projectId)
        try box.encode(skill, forKey: .skill)
        try box.encode(replaces, forKey: .replaces)
      }
    }
    struct Result: Decodable, Sendable { let _tag: String }
    let result: Result = try await read(
      "savedSkills.save",
      Input(
        projectId: projectID,
        skill: Text(name: name, description: description, instructions: instructions),
        replaces: replacing.map {
          Text(name: $0.name, description: $0.description, instructions: $0.instructions)
        }))
    guard result._tag == "Saved" else { throw FoxClientError.rejected("Skill name conflict") }
  }
  package func settingsRemoveSkill(_ skill: SettingsSkill) async throws {
    try await link.call("savedSkills.remove", ["projectId": skill.projectId, "name": skill.name])
  }

  package func settingsComputers() async throws -> SettingsComputers {
    try await settingsSnapshot("pairing.subscribe")
  }
  package func settingsShowPairingCode() async throws {
    try await link.call("pairing.showCode", [String: String]())
  }
  package func settingsJoinComputer(address: String, code: String) async throws {
    try await link.call("pairing.join", ["address": address, "code": code])
  }
  package func settingsConfirmPairing(access: String) async throws {
    try await link.call("pairing.confirm", ["access": access])
  }
  package func settingsCancelPairing() async throws {
    try await link.call("pairing.cancel", [String: String]())
  }
  package func settingsComputerAccess(_ environmentID: String, access: String) async throws {
    try await link.call("pairing.setAccess", ["environmentId": environmentID, "access": access])
  }
  package func settingsRemoveComputer(_ environmentID: String) async throws {
    try await link.call("pairing.remove", ["environmentId": environmentID])
  }
  package func settingsMemory() async throws -> SettingsMemory {
    try await settingsSnapshot("pairing.memory.subscribe")
  }
  package func settingsSetMemory(_ project: String, enabled: Bool) async throws {
    struct Input: Encodable {
      let projectId: String
      let on: Bool
    }
    try await link.call("pairing.memory.set", Input(projectId: project, on: enabled))
  }
  package func settingsConnectMemory(_ key: String, to project: String) async throws {
    try await link.call("pairing.memory.connect", ["key": key, "projectId": project])
  }
  package func settingsSyncMemory(_ environmentID: String) async throws {
    try await link.call("pairing.memory.syncNow", ["environmentId": environmentID])
  }

  package func settingsClients() async throws -> [SettingsClient] {
    struct Event: Decodable, Sendable {
      struct Snapshot: Decodable, Sendable { let clientSessions: [SettingsClient] }
      let payload: Snapshot
    }
    let event: Event = try await settingsSnapshot("subscribeAuthAccess")
    return event.payload.clientSessions
  }
  package func settingsSharedChats() async throws -> [SettingsSharedChat] {
    struct Value: Decodable, Sendable { let shares: [SettingsSharedChat] }
    let result: Value = try await read("guestShare.list", [String: String]())
    return result.shares
  }

  package func settingsStopSharing(_ chat: SettingsSharedChat) async throws {
    try await link.call(
      Wire.dispatch,
      [
        "type": "thread.guest-share.close", "commandId": UUID().uuidString,
        "threadId": chat.threadId, "shareId": chat.shareId,
      ])
  }

  package func settingsDatabase() async throws -> SettingsStorage? {
    try await settingsSnapshot("server.getDatabaseStorage")
  }
  package func settingsCleanupReport() async throws -> SettingsCleanup? {
    try await settingsSnapshot("server.getStorageCleanupReport")
  }
  package func settingsRunCleanup() async throws -> SettingsCleanup {
    try await read("server.runStorageCleanup", [String: String]())
  }

  package func settingsTools(project: String? = nil) async throws -> SettingsTools {
    let input = project.map { ["projectId": $0] } ?? [:]
    return try await read("tools.list", input)
  }

  package func settingsAddTool(
    _ name: String, url: String? = nil, command: String? = nil, arguments: [String]? = nil
  ) async throws {
    struct Transport: Encodable {
      let type: String
      let url, command: String?
      let args: [String]?
    }
    struct Config: Encodable {
      let enabled = true
      let transport: Transport
    }
    struct Patch: Encodable { let mcpServers: [String: Config] }
    struct Input: Encodable { let patch: Patch }
    let transport = Transport(
      type: url == nil ? "stdio" : "http", url: url, command: command, args: arguments)
    let existing = try await settingsTools()
    guard !existing.mcpServers.contains(where: { $0.name == name }) else {
      throw FoxClientError.rejected("MCP server name conflict")
    }
    try await link.call(
      "server.updateSettings", Input(patch: Patch(mcpServers: [name: Config(transport: transport)]))
    )
  }

  package func settingsRemoveTool(_ name: String) async throws {
    struct Patch: Encodable { let mcpServers: [String: String?] }
    struct Input: Encodable { let patch: Patch }
    try await link.call("server.updateSettings", Input(patch: Patch(mcpServers: [name: nil])))
  }

  package func settingsAgentTools() async throws -> [SettingsAgentTool] {
    struct Value: Decodable, Sendable { let servers: [SettingsAgentTool] }
    let result: Value = try await read("tools.agentMcpServers", [String: String]())
    return result.servers
  }
}
