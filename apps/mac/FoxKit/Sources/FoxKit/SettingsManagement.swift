import Foundation

package struct HostPreferences: Decodable, Sendable {
  package enum Flag: String, Encodable, Sendable {
    case continueThreadsAfterServerUpdate, keepAwakeWhileAgentsWork, terminalHost
    case enableProviderUpdateChecks, autoUpdateProviders, promptSuggestionsEnabled
    case defaultAutoPull, removeAgentCreditsOnMerge
  }

  package struct Cleanup: Decodable, Sendable {
    package let worktreeOnMerge, worktreeOnDelete, worktreeUnchanged: Bool?
    package let worktreeAfterDays, worktreeSettledAfterDays: Int?
  }

  package let continueThreadsAfterServerUpdate, keepAwakeWhileAgentsWork, terminalHost: Bool?
  package let enableProviderUpdateChecks, autoUpdateProviders, promptSuggestionsEnabled: Bool?
  package let defaultAutoPull, removeAgentCreditsOnMerge: Bool?
  package let worktreesDirectory, pullRequestMergeMethod: String?
  package let storageCleanup: Cleanup?

  package func value(_ flag: Flag) -> Bool? {
    switch flag {
    case .continueThreadsAfterServerUpdate: continueThreadsAfterServerUpdate
    case .keepAwakeWhileAgentsWork: keepAwakeWhileAgentsWork
    case .terminalHost: terminalHost
    case .enableProviderUpdateChecks: enableProviderUpdateChecks
    case .autoUpdateProviders: autoUpdateProviders
    case .promptSuggestionsEnabled: promptSuggestionsEnabled
    case .defaultAutoPull: defaultAutoPull
    case .removeAgentCreditsOnMerge: removeAgentCreditsOnMerge
    }
  }
}

package struct HostDiagnostics: Decodable, Sendable {
  package struct Process: Decodable, Sendable {
    package let name: String
    package let avgCpuPercent: Double
    package let currentRssBytes: Int64
  }
  package let retainedSampleCount: Int
  package let topProcesses: [Process]
}

package struct NativeSchedule: Decodable, Sendable {
  package struct Timing: Codable, Sendable {
    package let type: String
    package let everyMs: Int?

    package init(minutes: Int) {
      type = "interval"
      everyMs = minutes * 60_000
    }
  }
  package struct Checkout: Codable, Sendable {
    package let type: String
    let branch, worktreePath, baseBranch: String?

    package static let root = Self(type: "root", branch: nil, worktreePath: nil, baseBranch: nil)
  }
  package let id, title, prompt, projectId: String
  package let threadId, threadMode, sendMode: String?
  package let enabled: Bool
  package let schedule: Timing
  package let workspaceStrategy: Checkout
  package let modelSelection: FoxModel
  package let runtimeMode, interactionMode, lastRunStatus: String
  package let nextRunAt, lastRunAt: String?
  package let runCount: Int
}

extension RemoteServer {
  package func hostPreferences() async throws -> HostPreferences {
    struct Config: Decodable { let settings: HostPreferences }
    let config: Config = try await read("server.getConfig", [String: String]())
    return config.settings
  }

  package func hostFlag(_ flag: HostPreferences.Flag, on: Bool) async throws {
    struct Input: Encodable { let patch: [String: Bool] }
    try await link.call("server.updateSettings", Input(patch: [flag.rawValue: on]))
  }

  package func mergeMethod(_ method: String?) async throws {
    struct Input: Encodable { let patch: [String: String?] }
    try await link.call("server.updateSettings", Input(patch: ["pullRequestMergeMethod": method]))
  }

  package func worktreeDirectory(_ directory: String) async throws {
    struct Input: Encodable { let patch: [String: String] }
    try await link.call("server.updateSettings", Input(patch: ["worktreesDirectory": directory]))
  }

  package func worktreeCleanup(_ key: String, on: Bool) async throws {
    struct Input: Encodable { let patch: [String: [String: Bool]] }
    guard ["worktreeOnMerge", "worktreeOnDelete", "worktreeUnchanged"].contains(key) else {
      throw FoxClientError.invalidFrame
    }
    try await link.call("server.updateSettings", Input(patch: ["storageCleanup": [key: on]]))
  }

  package func worktreeRetention(_ key: String, days: Int?) async throws {
    struct Input: Encodable { let patch: [String: [String: Int?]] }
    guard ["worktreeAfterDays", "worktreeSettledAfterDays"].contains(key) else {
      throw FoxClientError.invalidFrame
    }
    try await link.call("server.updateSettings", Input(patch: ["storageCleanup": [key: days]]))
  }

  package func hostDiagnostics() async throws -> HostDiagnostics {
    try await read("server.getResourceTelemetryHistory", ["windowMs": 300_000, "bucketMs": 30_000])
  }

  package func schedules() async throws -> [NativeSchedule] {
    struct Result: Decodable { let tasks: [NativeSchedule] }
    let data = try await link.snapshot("scheduledTasks.subscribe")
    return try JSONDecoder().decode(Chunk<Result>.self, from: data).values.first?.tasks ?? []
  }

  package func enableSchedule(_ id: String, enabled: Bool) async throws {
    struct Input: Encodable {
      let id: String
      let enabled: Bool
    }
    try await link.call("scheduledTasks.setEnabled", Input(id: id, enabled: enabled))
  }

  package func deleteSchedule(_ id: String) async throws {
    try await link.call("scheduledTasks.delete", ["id": id])
  }

  package func runSchedule(_ id: String) async throws {
    try await link.call("scheduledTasks.runNow", ["id": id])
  }

  package func saveSchedule(
    _ existing: NativeSchedule?, title: String, prompt: String, minutes: Int, project: String,
    model: FoxModel
  ) async throws {
    struct Input: Encodable {
      let commandId = UUID().uuidString
      let id, threadId, threadMode, sendMode: String?
      let requireExisting: Bool
      let title, prompt, projectId: String
      let enabled: Bool
      let schedule: NativeSchedule.Timing
      let workspaceStrategy: NativeSchedule.Checkout
      let modelSelection: FoxModel
      let runtimeMode, interactionMode: String
    }
    guard (1...525_600).contains(minutes), existing?.schedule.type != "webhook",
      existing?.workspaceStrategy.type == nil || existing?.workspaceStrategy.type == "root"
        || existing?.workspaceStrategy.type == "existing_worktree"
    else { throw FoxClientError.invalidFrame }
    try await link.call(
      "scheduledTasks.upsert",
      Input(
        id: existing?.id, threadId: existing?.threadId, threadMode: existing?.threadMode,
        sendMode: existing?.sendMode, requireExisting: existing != nil, title: title,
        prompt: prompt, projectId: project, enabled: existing?.enabled ?? true,
        schedule: .init(minutes: minutes), workspaceStrategy: existing?.workspaceStrategy ?? .root,
        modelSelection: existing?.modelSelection ?? model,
        runtimeMode: existing?.runtimeMode ?? "approval-required",
        interactionMode: existing?.interactionMode ?? "default"))
  }
}
