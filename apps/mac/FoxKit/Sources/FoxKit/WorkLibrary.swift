import Foundation

package struct SavedChat: Decodable, Sendable {
  package let id, title: String
}
package struct ChatSearchMatch: Decodable, Sendable {
  package let threadId, snippet: String
  package let messageId: String?
}
package struct AgentImportCandidate: Decodable, Sendable {
  package let path, title: String
  package let projectId: String?
  package let sources: [String]
  package let lastActiveAt: String?
  package let threadCount: Int
  package let alreadyImported: Bool
}
package struct AgentImportScan: Decodable, Sendable {
  package let candidates: [AgentImportCandidate]
  package var truncated: Bool?
  package init(_ candidates: [AgentImportCandidate], truncated: Bool = false) {
    self.candidates = candidates
    self.truncated = truncated
  }
}
package struct AgentImportCounts: Decodable, Sendable {
  package let importedCount, skippedCount: Int
}

package struct WorkGroups: Decodable, Sendable {
  package struct Computer: Decodable, Sendable { package let environmentId, label: String }
  package struct Group: Decodable, Sendable {
    package struct Worker: Decodable, Sendable {
      package struct Request: Decodable, Sendable { package let summary: String? }
      package struct Changes: Decodable, Sendable { package let count: Int }
      package struct Activity: Decodable, Sendable { package let text: String? }
      package let workerId, title, environmentId, state: String
      package let threadId, model: String?
      package let provider, startedAt, endedAt: String?
      package let reason, lastLine, branch: String?
      package let lastActivity: Activity?
      package let effort: RaceModelEffort?
      package let pendingRequest: Request?
      package let changedFiles: Changes?
    }
    package struct Race: Decodable, Sendable {
      package struct Suggestion: Decodable, Sendable { package let workerId, reason: String }
      package struct Evidence: Decodable, Sendable {
        package let checks: String
        package let failedChecks: [String]?
        package let checkReason: String?
        package let files, lines: Int
      }
      package let results: [String: Evidence?]?
      package let kept: String?
      package let canUndo: Bool
      package let undone, cleanupPending: Bool?
      package let suggestion: Suggestion?
      package let availableWorkerIds: [String]?
    }
    package let swarmId, title, leadThreadId, environmentId: String
    package let createdAt, stoppedAt, runOn: String?
    package let workers: [Worker]
    package let race: Race?
  }
  package let swarms: [Group]
  package let computers: [Computer]?
  package let running, limit: Int
}

extension WorkGroups.Group {
  /// The names the message that asked for this race can have.
  package var raceMessageIDs: [String] {
    guard race != nil else { return [] }
    let prefix = "race:" + ComputerID.local(leadThreadId) + ":"
    let own = swarmId.hasPrefix(prefix) ? [String(swarmId.dropFirst(prefix.count))] : []
    return own + ["message:" + swarmId]
  }
}

extension WorkGroups.Group.Worker {
  package func elapsed(at now: Date = .now) -> TimeInterval? {
    func date(_ value: String?) -> Date? {
      guard let value else { return nil }
      return (try? Date(value, strategy: .iso8601.year().month().day().time(includingFractionalSeconds: true)))
        ?? (try? Date(value, strategy: .iso8601))
    }
    guard let start = date(startedAt) else { return nil }
    return max(0, (date(endedAt) ?? now).timeIntervalSince(start))
  }
}

extension RemoteServer {
  package func watchGroups(of chat: String, racesOnly: Bool) -> AsyncThrowingStream<WorkGroups, Error> {
    struct Input: Encodable, Sendable {
      let threadId: String
      let racesOnly, includeActivity: Bool
    }
    let input = Input(threadId: chat, racesOnly: racesOnly, includeActivity: !racesOnly)
    return AsyncThrowingStream(bufferingPolicy: .bufferingNewest(1)) { sink in
      let frames = AsyncThrowingStream<Data, Error>.makeStream(bufferingPolicy: .bufferingNewest(1))
      let task = Task { [link] in
        await link.subscribe(.decoded("swarm.subscribe", input, reconnect: true, frames.continuation))
        do {
          for try await frame in frames.stream {
            if let last = try JSONDecoder().decode(Chunk<WorkGroups>.self, from: frame).values.last {
              sink.yield(last)
            }
          }
          sink.finish()
        } catch { sink.finish(throwing: error) }
      }
      sink.onTermination = { _ in
        task.cancel()
        frames.continuation.finish()
      }
    }
  }
}

package enum RaceDecision: Decodable, Sendable {
  case done, confirmDiscard
  case discard([String])
  case running([ChatRewind.Program])

  package init(from decoder: Decoder) throws {
    let value = try decoder.singleValueContainer()
    if let status = try? value.decode(String.self) {
      switch status {
      case "done": self = .done
      case "confirm-discard": self = .confirmDiscard
      default: throw FoxClientError.invalidFrame
      }
      return
    }
    struct Result: Decodable {
      let discardWorkerIds: [String]?
      let programs: [ChatRewind.Program]?
    }
    let result = try value.decode(Result.self)
    if let programs = result.programs {
      self = .running(programs)
    } else if let ids = result.discardWorkerIds {
      self = .discard(ids)
    } else {
      throw FoxClientError.invalidFrame
    }
  }
}

package struct RaceModelEffort: Codable, Sendable, Equatable {
  package let id, value, label: String

  package init(id: String, value: String, label: String) {
    self.id = id
    self.value = value
    self.label = label
  }
}

extension RemoteServer {
  package func archivedChats() async throws -> [SavedChat] {
    struct Result: Decodable, Sendable { let threads: [SavedChat] }
    let result: Result = try await read(
      "orchestration.getArchivedShellSnapshot",
      [
        "compactShell": false, "compactIds": false,
      ])
    return result.threads.map { SavedChat(id: ComputerID.join(link.computer, $0.id), title: $0.title) }
  }

  package func searchChatHistory(_ query: String, olderSettled: OlderSettledShelf? = nil) async throws
    -> [ChatSearchMatch]
  {
    struct Input: Encodable {
      let query: String
      let olderSettledBefore: String?
      let limit = 30
    }
    struct Result: Decodable, Sendable {
      let matches: [ChatSearchMatch]
      let snapshotSequence: Int?
      let threads: [WireThread]?
    }
    guard (2...200).contains(query.count) else { return [] }
    let result: Result = try await read("orchestration.searchThreads",
      Input(query: query, olderSettledBefore: olderSettled?.before), marking: false)
    if let olderSettled, let sequence = result.snapshotSequence, let threads = result.threads, !threads.isEmpty {
      try Task.checkCancellation()
      try await link.mergeOlderSettled(OlderSettledPage(snapshotSequence: sequence, threads: threads), for: olderSettled)
    }
    guard let computer = link.computer else { return result.matches }
    return result.matches.map { match in
      ChatSearchMatch(threadId: ComputerID.join(computer, match.threadId), snippet: match.snippet,
        messageId: match.messageId)
    }
  }

  package func agentImportScan() async throws -> AgentImportScan {
    try await read("agentSessions.scan", [String: String]())
  }

  package func agentImportCandidates() async throws -> [AgentImportCandidate] { try await agentImportScan().candidates }

  package func importAgentChats(project: String, root: String) async throws -> AgentImportCounts {
    try await read("agentSessions.import", ["projectId": project, "expectedWorkspaceRoot": root])
  }

  package func workGroups() async throws -> WorkGroups {
    let data = try await link.snapshot("swarm.subscribe", ["includeActivity": true])
    guard let first = try JSONDecoder().decode(Chunk<WorkGroups>.self, from: data).values.first
    else { throw FoxClientError.invalidFrame }
    return first
  }

  package func raceChat(
    _ thread: String, task: String, agents: [FoxModel], attachments: [Attachment],
    efforts: [RaceModelEffort?] = []
  ) async throws {
    struct Racer: Encodable {
      let instanceId, model: String
      let effort: RaceModelEffort?
    }
    struct Race: Encodable {
      let leadThreadId, task: String
      let agents: [Racer]
      let attachments: [Attachment]
    }
    guard (2...4).contains(agents.count), !task.isEmpty else { throw FoxClientError.invalidFrame }
    try await link.call(
      "race.start",
      Race(
        leadThreadId: thread, task: task,
        agents: agents.enumerated().map { index, agent in
          Racer(instanceId: agent.instanceId, model: agent.model,
            effort: efforts.indices.contains(index) ? efforts[index] : nil)
        },
        attachments: attachments))
  }

  package func workGroupHost(_ group: String, host: String?) async throws {
    try await link.call("swarm.setRunOn", ["swarmId": group, "runOn": host])
  }

  package func startWorkGroup(_ lead: String, tasks: [String]) async throws {
    struct Input: Encodable {
      struct Task: Encodable { let task: String }
      let leadThreadId: String
      let tasks: [Task]
    }
    try await link.call(
      "swarm.start", Input(leadThreadId: lead, tasks: tasks.map { .init(task: $0) }))
  }

  package func stopWorkGroup(_ group: String) async throws {
    try await link.call("swarm.stop", ["swarmId": group])
  }

  package func chooseRace(
    _ group: WorkGroups.Group, worker: String?, discard: [String]? = nil,
    programs: [ChatRewind.Program]? = nil
  ) async throws -> RaceDecision {
    struct Answer: Encodable {
      struct Process: Encodable {
        let pid: Int
        let startedAt: String
      }
      let stop: [Process]
    }
    struct Action: Encodable {
      let type: String
      let workerId: String?
      let discard: Bool?
      let discardWorkerIds: [String]?
      let programsAnswer: Answer?
    }
    struct Input: Encodable {
      let leadThreadId, swarmId: String
      let action: Action
    }
    return try await read(
      "race.action",
      Input(
        leadThreadId: group.leadThreadId,
        swarmId: group.swarmId,
        action: Action(
          type: worker == nil ? "undo" : "keep",
          workerId: worker, discard: worker.map { _ in discard != nil }, discardWorkerIds: discard,
          programsAnswer: programs.map {
            Answer(stop: $0.map { .init(pid: $0.pid, startedAt: $0.startedAt) })
          })))
  }
}

/// One worker's part of a group.
package struct GroupTask: Codable, Equatable, Sendable {
  package let task: String
  package let provider, model: String?

  package init(task: String, provider: String? = nil, model: String? = nil) {
    self.task = task
    self.provider = provider
    self.model = model
  }
}

package protocol TeamServer: Sendable {
  func upload(name: String, mime: String, data: Data) async throws -> Attachment
  func race(_ chat: String, task: String, agents: [DraftRaceAgent], attachments: [Attachment]) async throws
  func startGroup(_ lead: String, tasks: [GroupTask]) async throws
}

extension RemoteServer: TeamServer {
  package func race(_ chat: String, task: String, agents: [DraftRaceAgent], attachments: [Attachment]) async throws {
    try await raceChat(chat, task: task, agents: agents.map { FoxModel(instanceId: $0.instanceId, model: $0.model) },
      attachments: attachments, efforts: agents.map(\.effort))
  }

  package func startGroup(_ lead: String, tasks: [GroupTask]) async throws {
    struct Input: Encodable {
      let leadThreadId: String
      let tasks: [GroupTask]
    }
    try await link.call("swarm.start", Input(leadThreadId: lead, tasks: tasks))
  }
}

package struct PairedAttentionSource: Decodable, Sendable {
  package struct Thread: Decodable, Sendable {
    package let threadId, title: String
    package let failed: Bool?
  }
  package let environmentId, label, status: String
  package let threads: [Thread]
}

extension RemoteServer {
  package func pairedAttention() async throws -> [PairedAttentionSource] {
    struct Result: Decodable { let sources: [PairedAttentionSource] }
    let result: Result = try await read("peerLinks.attention", [String: String]())
    return result.sources
  }
}

package struct DraftRaceAgent: Codable, Equatable, Sendable {
  package typealias Effort = RaceModelEffort

  package let instanceId, model: String
  package var effort: Effort?

  package init(instanceId: String, model: String, effort: Effort? = nil) {
    self.instanceId = instanceId
    self.model = model
    self.effort = effort
  }
}

package struct DraftRaceLaunch: Encodable, Sendable {
  package struct Lead: Encodable, Sendable {
    package let projectId, title: String
    package let modelSelection: FoxModel
    package let runtimeMode: String
    package let interactionMode = "default"
    package let workspaceStrategy: FirstMessage.Workspace
    package let group: NamedChatGroup?
  }

  package let leadThreadId, messageId, task: String
  package let agents: [DraftRaceAgent]
  package let attachments: [Attachment]
  package let createThread: Lead

  package init(_ message: FirstMessage, agents: [DraftRaceAgent]) {
    leadThreadId = message.threadId
    messageId = message.initialMessage.messageId
    let prompt = message.initialMessage.context?.quoted(in: message.initialMessage.text) ?? message.initialMessage.text
    task = prompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? "[User attached one or more files without additional text. Respond using the conversation context and the attached files.]" : prompt
    self.agents = agents
    attachments = message.initialMessage.attachments
    createThread = Lead(projectId: message.projectId, title: message.title,
      modelSelection: message.modelSelection, runtimeMode: message.runtimeMode,
      workspaceStrategy: message.workspaceStrategy, group: message.group)
  }
}

extension RemoteServer {
  package func startDraftRace(_ launch: DraftRaceLaunch) async throws {
    try await link.call("race.start", launch)
  }
}
