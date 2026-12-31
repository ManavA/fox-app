import Foundation

package struct NamedChatGroup: Codable, Sendable, Equatable {
  package struct Icon: Codable, Sendable, Equatable {
    package let kind: String
    package let name, color, emoji, text: String?
  }
  package let id, name: String
  package let icon: Icon?

  package init(id: String, name: String, icon: Icon? = nil) {
    self.id = id
    self.name = name
    self.icon = icon
  }
}

extension RemoteServer {
  package func regenerateSidebarTitle(_ chat: String) async throws {
    struct Update: Encodable {
      let type = Wire.threadMetadataUpdate
      let commandId = UUID().uuidString
      let threadId: String
      let regenerateTitle = true
    }
    try await link.call(Wire.dispatch, Update(threadId: chat))
  }

  package func mutateSidebar(_ action: String, chat: String, until: Date? = nil) async throws {
    var input = ["type": action, "threadId": chat, "commandId": UUID().uuidString]
    if let until { input["snoozedUntil"] = ISO8601DateFormatter().string(from: until) }
    if action == "thread.unsettle" || action == "thread.unsnooze" { input["reason"] = "user" }
    try await link.call(Wire.dispatch, input)
  }

  package func undoSidebarSettle(_ chat: String, unsettledAt: Date?) async throws {
    struct Input: Encodable, Sendable {
      let type = "thread.unsettle"
      let reason = "user"
      let commandId = UUID().uuidString
      let threadId: String
      let restoreUnsettledAt: String?
      func encode(to encoder: any Encoder) throws {
        var values = encoder.container(keyedBy: CodingKeys.self)
        try values.encode(type, forKey: .type)
        try values.encode(reason, forKey: .reason)
        try values.encode(commandId, forKey: .commandId)
        try values.encode(threadId, forKey: .threadId)
        try values.encode(restoreUnsettledAt, forKey: .restoreUnsettledAt)
      }
      enum CodingKeys: String, CodingKey { case type, reason, commandId, threadId, restoreUnsettledAt }
    }
    try await link.call(Wire.dispatch,
      Input(threadId: chat, restoreUnsettledAt: unsettledAt?.formatted(.iso8601.time(includingFractionalSeconds: true))))
  }

  package func writeSidebarOrder(_ action: String, chat: String, orderKey: String?) async throws {
    var input = ["type": action, "threadId": chat, "commandId": UUID().uuidString]
    input["orderKey"] = orderKey
    try await link.call(Wire.dispatch, input)
  }

  package func groupChat(_ chat: String, group: NamedChatGroup?, expected: NamedChatGroup?) async throws {
    struct Input: Encodable, Sendable {
      let threadId: String
      let group, expectedGroup: NamedChatGroup?
      func encode(to encoder: any Encoder) throws {
        var values = encoder.container(keyedBy: CodingKeys.self)
        try values.encode("thread.group.set", forKey: .type)
        try values.encode(UUID().uuidString, forKey: .commandId)
        try values.encode(threadId, forKey: .threadId)
        try values.encode(group, forKey: .group)
        try values.encode(expectedGroup, forKey: .expectedGroup)
      }
      enum CodingKeys: String, CodingKey { case type, commandId, threadId, group, expectedGroup }
    }
    try await link.call(Wire.dispatch, Input(threadId: chat, group: group, expectedGroup: expected))
  }
}

package struct SidebarCapabilities: Decodable, Sendable {
  package struct Environment: Decodable, Sendable {
    package struct Capabilities: Decodable, Sendable {
      package let threadWorkspaceMoves, peerLinks, issues: Bool?
    }
    package let capabilities: Capabilities
  }
  package struct Policy: Decodable, Sendable {
    package struct Limits: Decodable, Sendable {
      package let linkedEnvironments, connect: Bool?
    }
    package let limits: Limits?
  }
  package struct Settings: Decodable, Sendable {
    package let guestSharingEnabled, threadGroupsEnabled: Bool?
    package let snoozePresets: [SidebarSnoozePreset]?
  }
  package let settings: Settings?
  package let environment: Environment
  package let managedPolicy: Policy?
}

package struct SidebarMachine: Decodable, Sendable {
  package struct Project: Decodable, Sendable {
    package let id, title, workspaceRoot: String
  }
  package let environmentId, label: String
  package let projectId, reason: String?
  package let projectSelectionRequired: Bool?
  package let projectChoices: [Project]?
}

package struct SidebarSkill: Codable, Sendable, Equatable {
  package var name, description, instructions: String

  package init(name: String, description: String, instructions: String) {
    self.name = name
    self.description = description
    self.instructions = instructions
  }

  package var isValid: Bool {
    name.count <= 64 && name.wholeMatch(of: /[a-z0-9]+(?:-[a-z0-9]+)*/) != nil
      && !description.isEmpty && description.utf16.count <= 1024
      && !instructions.isEmpty && instructions.utf16.count <= 50_000
  }
}

package struct SidebarSkillSaveResult: Decodable, Sendable {
  package let _tag: String
  package let current: SidebarSkill?
  package let by: String?
}

extension RemoteServer {
  package func sidebarCapabilities() async throws -> SidebarCapabilities {
    try await read(Wire.config, [String: String]())
  }

  package func moveSidebarChat(_ chat: String, to project: String?) async throws {
    struct Input: Encodable {
      let threadId: String
      let target: [String: String]
    }
    try await link.call("threads.moveWorkspace", Input(threadId: chat,
      target: project.map { ["type": "project", "projectId": $0] } ?? ["type": "scratch"]))
  }

  package func adoptSidebarChat(_ chat: String) async throws {
    try await link.call("projects.createFromThread", ["threadId": chat])
  }

  package func sidebarMachines(for chat: String) async throws -> [SidebarMachine] {
    struct Options: Decodable { let options: [SidebarMachine] }
    let result: Options = try await read("threadHandoff.options", ["threadId": chat])
    return result.options
  }

  package func handOffSidebarChat(_ chat: String, to machine: String, project: String?) async throws {
    var input = ["threadId": chat, "environmentId": machine]
    input["projectId"] = project
    try await link.call("threadHandoff.start", input)
  }

  package func draftSidebarSkill(_ chat: String) async throws -> SidebarSkill {
    try await read("savedSkills.draft", ["threadId": chat])
  }

  package func saveSidebarSkill(_ skill: SidebarSkill, to project: String?, replacing: SidebarSkill?)
    async throws -> SidebarSkillSaveResult
  {
    struct Input: Encodable {
      let project: String?
      let skill: SidebarSkill
      let replacing: SidebarSkill?
      enum CodingKeys: String, CodingKey { case projectId, skill, replaces }
      func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(project, forKey: .projectId)
        try container.encode(skill, forKey: .skill)
        try container.encode(replacing, forKey: .replaces)
      }
    }
    return try await read("savedSkills.save", Input(project: project, skill: skill, replacing: replacing))
  }
}

package struct SidebarSnoozePreset: Decodable, Sendable {
  package let kind: String
  package var minutes: Int? = nil
  package var day, time: String?
  package static let defaults = [
    Self(kind: "after", minutes: 60),
    Self(kind: "after", minutes: 180),
    Self(kind: "at", day: "today", time: "18:00"),
    Self(kind: "at", day: "tomorrow", time: "09:00"),
    Self(kind: "at", day: "monday", time: "09:00"),
  ]

  package struct Choice: Equatable {
    package let label: String
    package let date: Date
  }

  package static func choices(_ settings: [Self], now: Date, calendar: Calendar = .current) -> [Choice] {
    let weekdays = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"]
    let sorted = settings.compactMap { setting -> Choice? in
      if setting.kind == "after", let minutes = setting.minutes, (1...525_600).contains(minutes) {
        let unit = minutes.isMultiple(of: 60) ? "hour" : "minute"
        let count = unit == "hour" ? minutes / 60 : minutes
        return Choice(label: "In \(count) \(unit)" + (count == 1 ? "" : "s"),
          date: now.addingTimeInterval(Double(minutes) * 60))
      }
      guard setting.kind == "at", let day = setting.day, let time = setting.time else { return nil }
      let clock = time.split(separator: ":").compactMap { Int($0) }
      guard clock.count == 2, (0...23).contains(clock[0]), (0...59).contains(clock[1]) else { return nil }
      let ahead: Int
      switch day {
      case "today": ahead = 0
      case "tomorrow": ahead = 1
      default:
        guard let weekday = weekdays.firstIndex(of: day) else { return nil }
        let gap = (weekday + 1 - calendar.component(.weekday, from: now) + 7) % 7
        ahead = gap == 0 ? 7 : gap
      }
      guard let target = calendar.date(byAdding: .day, value: ahead, to: calendar.startOfDay(for: now)) else { return nil }
      let first = calendar.date(bySettingHour: clock[0], minute: clock[1], second: 0, of: target)
      let last = calendar.date(bySettingHour: clock[0], minute: clock[1], second: 0,
        of: target, repeatedTimePolicy: .last)
      guard let date = [first, last].compactMap({ $0 }).first(where: { $0 > now }) else { return nil }
      let label: String
      switch ahead {
      case 0: label = clock[0] < 12 ? "This morning" : clock[0] < 17 ? "This afternoon" : "This evening"
      case 1: label = "Tomorrow"
      default: label = day == "monday" ? "Next week" : (ahead == 7 ? "Next " : "") + day.capitalized
      }
      return Choice(label: label, date: date)
    }.sorted { $0.date < $1.date }
    var seen = Set<Int>()
    return sorted.filter { seen.insert(Int(floor($0.date.timeIntervalSince1970 / 60))).inserted }
  }
}

package struct SidebarIssues: Decodable, Sendable {
  package struct Entry: Decodable, Sendable {
    package let displayKey, title, projectTitle, url: String
  }
  package struct Failure: Decodable, Sendable {
    package let projectTitle, message: String
  }
  package let entries: [Entry]
  package let errors: [Failure]
  package let nextCursors: [String: String]
}

extension RemoteServer {
  package func sidebarIssues(state: String, query: String?, cursors: [String: String]?) async throws -> SidebarIssues {
    struct Input: Encodable {
      let state: String
      let involvement = "all"
      let limit = 50
      let query: String?
      let cursors: [String: String]?
    }
    return try await read("issues.list", Input(state: state, query: query, cursors: cursors))
  }
}


extension RemoteServer {
  package func renameSidebarTerminal(chat: String, terminal: String, name: String) async throws {
    struct Rename: Encodable {
      let threadId, terminalId, name: String
      enum CodingKeys: String, CodingKey { case threadId, terminalId, name }
      func encode(to encoder: Encoder) throws {
        var fields = encoder.container(keyedBy: CodingKeys.self)
        try fields.encode(threadId, forKey: .threadId)
        try fields.encode(terminalId, forKey: .terminalId)
        try fields.encode(name.isEmpty ? nil : name, forKey: .name)
      }
    }
    try await link.call("terminal.rename", Rename(threadId: chat, terminalId: terminal, name: name))
  }
}

package struct SidebarTerminalInfo: Decodable, Sendable {
  package let title: String?
  package let unused: Bool?

  package init(title: String?, unused: Bool? = nil) {
    self.title = title
    self.unused = unused
  }
}

extension RemoteServer {
  package func inspectSidebarTerminal(_ ref: TerminalRef, checkUnused: Bool) async throws -> SidebarTerminalInfo {
    struct Input: Encodable {
      let threadId, terminalId: String
      let checkUnused: Bool?
    }
    return try await read("terminal.inspectTab", Input(
      threadId: ref.chatID, terminalId: ref.terminalID, checkUnused: checkUnused ? true : nil))
  }

  package func closeSidebarTerminal(_ ref: TerminalRef) async throws {
    struct Input: Encodable {
      let threadId, terminalId: String
      let deleteHistory = true
    }
    try await link.call(Wire.close, Input(threadId: ref.chatID, terminalId: ref.terminalID))
  }
}

package struct OlderSettledShelf: Codable, Sendable, Equatable {
  package struct Count: Codable, Sendable, Equatable {
    package let projectId: String
    package let count: Int
  }
  package let before: String
  package let asOfSequence: Int
  package let counts: [Count]
}

package struct OlderSettledCursor: Codable, Sendable, Equatable {
  package let settledAt: String
  package let threadId: String?

  package init(settledAt: String, threadId: String? = nil) {
    self.settledAt = settledAt
    self.threadId = threadId
  }

  package var date: Date {
    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return formatter.date(from: settledAt) ?? ISO8601DateFormatter().date(from: settledAt) ?? .distantPast
  }
}

struct OlderSettledPage: Decodable, Sendable {
  let snapshotSequence: Int
  let threads: [WireThread]
}

extension RemoteServer {
  package func recoverOlderSidebarChat(_ id: String, shelf: OlderSettledShelf) async throws -> Chat? {
    let page: OlderSettledPage = try await read(
      "orchestration.getThreadFamily", ["threadId": id], marking: false)
    try Task.checkCancellation()
    let merged = try await link.mergeOlderSettled(page, for: shelf, near: id)
    return merged.first { $0.id == id }
  }

  package func olderSidebarChats(
    shelf: OlderSettledShelf, before: OlderSettledCursor, projectIDs: [String]?, limit: Int
  ) async throws -> (chats: [Chat], next: OlderSettledCursor?) {
    struct Input: Encodable, Sendable {
      let before: OlderSettledCursor
      let projectIds: [String]?
      let limit: Int
    }
    let page: OlderSettledPage = try await read("orchestration.getOlderSettledThreads",
      Input(before: before, projectIds: projectIDs, limit: limit), marking: false)
    try Task.checkCancellation()
    let rows = try await link.mergeOlderSettled(page, for: shelf)
    let next = page.threads.count == limit ? page.threads.last.flatMap { thread in
      thread.settledAt.map { OlderSettledCursor(settledAt: $0, threadId: thread.id) }
    } : nil
    return (rows, next)
  }
}
