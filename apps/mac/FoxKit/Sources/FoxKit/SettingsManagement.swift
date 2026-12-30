import Foundation

package struct HostPreferences: Decodable, Sendable {
  package enum Flag: String, CaseIterable, Encodable, Sendable {
    case continueThreadsAfterServerUpdate, keepAwakeWhileAgentsWork, terminalHost
    case enableProviderUpdateChecks, autoUpdateProviders, promptSuggestionsEnabled
    case defaultAutoPull, removeAgentCreditsOnMerge, newWorktreesStartFromOrigin
    case sidebarAutoSettleOnMerge, sidebarAutoSettleKeepPullRequests
    case ghqCloneLayout

    package var projectScoped: Bool {
      switch self {
      case .continueThreadsAfterServerUpdate, .defaultAutoPull, .removeAgentCreditsOnMerge,
        .newWorktreesStartFromOrigin, .sidebarAutoSettleOnMerge, .sidebarAutoSettleKeepPullRequests:
        true
      default:
        false
      }
    }
  }

  package struct Cleanup: Decodable, Sendable {
    package let worktreeOnMerge, worktreeOnDelete, worktreeUnchanged: Bool?
    package let worktreeAfterDays, worktreeSettledAfterDays: Int?
  }

  package let continueThreadsAfterServerUpdate, keepAwakeWhileAgentsWork, terminalHost: Bool?
  package let enableProviderUpdateChecks, autoUpdateProviders, promptSuggestionsEnabled: Bool?
  package let defaultAutoPull, removeAgentCreditsOnMerge, newWorktreesStartFromOrigin: Bool?
  package let worktreesDirectory, pullRequestMergeMethod: String?
  package let storageCleanup: Cleanup?
  package let sidebarAutoSettleAfterDays: Int?
  package let sidebarAutoSettleOnMerge, sidebarAutoSettleKeepPullRequests: Bool?
  package let responseStreamingMode: ResponseStreamingMode?
  package let addProjectBaseDirectory: String?
  package let ghqCloneLayout: Bool?
  private let projectSettingsOverrides: [String: [String: JSONValue]]?

  package enum ResponseStreamingMode: String, Decodable, CaseIterable, Sendable {
    case turn, paragraph
  }

  package struct FlagUpdate: Encodable, Sendable {
    package let patch: [String: Bool]

    package init(_ flag: Flag, on: Bool) { patch = [flag.rawValue: on] }
  }

  package struct AutoSettleUpdate: Encodable, Sendable {
    package let patch: [String: Int?]

    package init(days: Int?) throws {
      guard days.map({ (1...90).contains($0) }) ?? true else { throw FoxClientError.invalidFrame }
      patch = ["sidebarAutoSettleAfterDays": days]
    }
  }

  package func value(_ flag: Flag) -> Bool? {
    switch flag {
    case .continueThreadsAfterServerUpdate: continueThreadsAfterServerUpdate
    case .keepAwakeWhileAgentsWork: keepAwakeWhileAgentsWork
    case .terminalHost: terminalHost
    case .enableProviderUpdateChecks: enableProviderUpdateChecks
    case .autoUpdateProviders: autoUpdateProviders
    case .promptSuggestionsEnabled: promptSuggestionsEnabled
    case .sidebarAutoSettleOnMerge: sidebarAutoSettleOnMerge
    case .sidebarAutoSettleKeepPullRequests: sidebarAutoSettleKeepPullRequests
    case .newWorktreesStartFromOrigin: newWorktreesStartFromOrigin
    case .defaultAutoPull: defaultAutoPull
    case .removeAgentCreditsOnMerge: removeAgentCreditsOnMerge
    case .ghqCloneLayout: ghqCloneLayout
    }
  }

  package func overrideValue(_ flag: Flag, project: String) -> Bool? {
    if case .bool(let value) = projectSettingsOverrides?[project]?[flag.rawValue] { return value }
    return nil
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
    try await link.call("server.updateSettings", HostPreferences.FlagUpdate(flag, on: on))
  }

  package func setAddProjectBaseDirectory(_ directory: String) async throws {
    try await link.call("server.updateSettings", ["patch": ["addProjectBaseDirectory": directory]])
  }

  package func projectFlag(_ flag: HostPreferences.Flag, on: Bool?, projects: [String]) async throws {
    guard flag.projectScoped, !projects.isEmpty else { throw FoxClientError.invalidFrame }
    struct Settings: Decodable, Sendable {
      let projectSettingsOverrides: [String: [String: JSONValue]]
    }
    struct Input: Encodable, Sendable {
      let patch: [String: [String: [String: JSONValue]?]]
    }
    let settings: Settings = try await read("server.getSettings", [String: String]())
    let overrides = Dictionary(uniqueKeysWithValues: Set(projects).map { project in
      var override = settings.projectSettingsOverrides[project] ?? [:]
      override[flag.rawValue] = on.map(JSONValue.bool)
      return (project, override.isEmpty ? nil : override)
    })
    try await link.call("server.updateSettings", Input(patch: [
      "projectSettingsOverrides": overrides,
    ]))
  }

  package func hostAutoSettle(days: Int?) async throws {
    try await link.call("server.updateSettings", HostPreferences.AutoSettleUpdate(days: days))
  }

  package func hostResponseStreaming(_ mode: HostPreferences.ResponseStreamingMode) async throws {
    struct Input: Encodable { let patch: [String: String] }
    try await link.call("server.updateSettings", Input(patch: ["responseStreamingMode": mode.rawValue]))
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
