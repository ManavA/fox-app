import Foundation

public protocol FoxServer: Sendable {
  func connection() -> AsyncStream<ConnectionState>
  func shell() -> AsyncThrowingStream<ShellState, Error>
  func chat(_ id: ChatID) -> AsyncThrowingStream<ChatUpdate, Error>  // snapshot, then changes
  func send(_ command: FoxCommand) async throws
  func providers() async throws -> [Provider]
  func folders(_ partialPath: String) async throws -> [ServerFolder]
  func terminals() -> AsyncThrowingStream<[TerminalInfo], Error>
  func terminal(_ ref: TerminalRef, size: TerminalSize) -> any TerminalSession
}
public protocol TerminalSession: Sendable {
  func events() -> AsyncThrowingStream<TerminalEvent, Error>
  func write(_ bytes: Data) async throws
  func resize(_ size: TerminalSize) async throws
}

package protocol TerminalHistorySession: TerminalSession {
  func clearHistory() async throws
}

public typealias ChatID = String
public typealias ProjectID = String

public struct ServerInfo: Sendable, Equatable {
  public let name, version: String
  public var environmentID = ""
  public var protocolVersion = 2
  public var permissions: Set<String> = []
  public var sessionID: String?
  package var pagedSettledChats = false
  package var commandOutputStreaming = false
  package var activityLines = false
  package var requiredWorktreeBootstrap = false
  package var plans = false
}

public enum ConnectionState: Sendable, Equatable {
  case connecting
  case ready(ServerInfo)
  case waiting(retryAt: Date)
  case needsPairing
  case failed(String)
}

public enum ChatStatus: String, Codable, Sendable, CaseIterable {
  case needsYou, done, working, idle
}

public struct Project: Codable, Sendable, Identifiable, Equatable {
  public internal(set) var id: ProjectID
  public let name, path: String
  package var createdAt: Date?
  package var updatedAt: Date?
  package var pinnedAt: Date?
  package var repositoryKey: String?
  package var repositoryRootPath: String?
  package var repositoryDisplayName: String?
  package var repositoryName: String?
  package var hasCustomTitle: Bool?
  package var archivedAt: Date?
  package var projectIcon: JSONValue?
  package var faviconPath: String?
  package var defaultModelSelection: FoxModel?
  package var defaultThreadEnvMode: String?
  package var scripts: [JSONValue]?
  package var trackedFolders: [JSONValue]?
  package var gitLabIssueBinding: GitLabIssueBinding?
}

package struct GitLabIssueBinding: Codable, Sendable, Equatable {
  package let host: String
  package let scopes: [String]
}

extension Chat {
  /// Snoozed, and nothing new needs the person. A request or a failure after the snooze wakes the chat.
  package var isAsleep: Bool {
    guard let snoozedUntil, snoozedUntil > .now else { return false }
    let asked = needsYou ? requestAt : nil
    let broke = failed == true ? resultAt : nil
    return ![asked, broke].compactMap { $0 }.contains { $0 > snoozedAt ?? .distantPast }
  }
}

public struct Chat: Codable, Sendable, Identifiable, Equatable {
  public internal(set) var id: ChatID
  public internal(set) var projectID: ProjectID
  public var title: String
  public var status: ChatStatus
  public var updatedAt: Date
  public var parentID: ChatID?
  package var sideChatParentID: ChatID?
  public var model: FoxModel?
  public var activeRunID: String?
  public var pendingSummary: String?
  public var unread = false
  public var failed: Bool?
  public var snoozedUntil: Date?
  public var settledOverride: String?
  package var requestID: String?
  package var resultID: String?
  package var interrupted: Bool?
  package var resultAt: Date?
  package var namedGroup: NamedChatGroup?
  package var snoozedAt: Date?
  package var latestUserAuthoredMessageAt: Date?
  package var archivedAt: Date?
  package var createdAt: Date?
  package var monitoring: Bool?
  package var branch: String?
  package var sidebarPullRequests: [SidebarPullRequest]?
  package var sidebarIssues: [SidebarIssue]?
  package var requestAt: Date?
  package var visitedAt: Date?
  package var readyToMerge: Bool?
  package var pinnedAt: Date?
  package var pendingRequestKind: String?
  package var pinOrderKey, activeOrderKey: String?
  package var settledAt, unsettledAt: Date?
  package var worktreePath: String?
  package var limit: ChatLimit?
  package var handoff: ChatHandoff?
  package var guestMessages: Int?
  package var need: Need?
  package var todoProgress: SidebarTaskProgress?
  package var workflowRun: WorkflowOrigin?
  package var runningHelperCount: Int?
  public var needsYou: Bool { status == .needsYou }
}

package struct SidebarTaskProgress: Codable, Sendable, Equatable {
  package let current, total: Int
}

package struct SidebarPullRequest: Codable, Sendable, Equatable {
  package let number: Int
  package let url: String
  package let source: String?
  package var snapshot: Snapshot? = nil
  package var host: String? = nil
  package var repository: String? = nil
  package var linkedAt: String? = nil
  package var watch: Watch? = nil

  package struct Watch: Codable, Sendable, Equatable { package let startedAt: String? }
}

package struct SidebarIssue: Codable, Sendable, Equatable {
  package let displayKey, title, url: String
}

public struct ChatGroup: Codable, Sendable, Identifiable, Equatable {
  public let id, title: String
  public let workerIDs: [ChatID]
}

public struct ShellState: Codable, Sendable, Equatable {
  public package(set) var stale = false
  package var snapshotSequence: Int?
  public var projects: [Project]
  public var chats: [Chat]
  public var groups: [ChatGroup]
  package var olderSettled: OlderSettledShelf?
  public init(projects: [Project] = [], chats: [Chat] = [], groups: [ChatGroup] = []) {
    self.projects = projects
    self.chats = chats
    self.groups = groups
  }
}

public struct PlanStep: Codable, Sendable, Equatable {
  public let id, text, status: String
  public var durationMs: Int?
  public var durationAnchorAt: String?
}

package struct TaskProgress: Equatable {
  package let steps: [PlanStep]
  package let position: Int
  package var current: PlanStep { steps[position - 1] }
  package var total: Int { steps.count }
  package var next: PlanStep? { steps.dropFirst(position).first { $0.status == "pending" } }
}

extension ChatMessage {
  package var taskProgress: TaskProgress? {
    guard taskPlanStatus == nil || taskPlanStatus == "active",
      let planSteps, let index = planSteps.firstIndex(where: { $0.status == "running" })
    else { return nil }
    return TaskProgress(steps: planSteps, position: index + 1)
  }
}

public struct ChatMessage: Codable, Sendable, Identifiable, Equatable {
  public enum Role: String, Codable, Sendable { case user, assistant, system, tool, diff, question }
  public let id: String
  public let role: Role
  public var text: String
  public let createdAt: Date
  public var options: [String] = []
  public var streaming = false
  public var requestKind: String?
  public var reason: String?
  public var directory: String?
  public var additions: Int?
  public var deletions: Int?
  public var duration: TimeInterval?
  public var outputOmitted: Bool?
  public var isCommand: Bool?
  public var requestID: String?
  public var runID: String?
  public var state: RowState = .completed
  public var detail: RowDetail?
  public var attachments: [Attachment] = []
  package var htmlRender: HtmlRenderReference?
  package var proposedPlan: Bool?
  package var planSteps: [PlanStep]?
  package var taskReportingRunID: String?
  package var taskPlanStatus: String?
  package var planID: String?
  package var activityVerb: String?
  package var activitySubject: String?
  package var scheduledTaskID: String?
  package var inputIntent: String?
  package var deliveryState: RowState?
  package var sending: Bool?
  package var responseCapability: String?
  package var supportsFeedback = false
  /// The question came as a message, so the agent does not wait for it.
  package var dismissible: Bool?
  package var mayDismiss: Bool { dismissible == true || responseCapability == "message" }
  package var failureClass: String?
  package var retryAt: Date?
  package var verificationURL: String?
  package var localBaseRef: String?
  package var retryPreparation: Bool?
  package var targetChatID: String?
  package var activityDriver: String?
  package var contextTokens: Int?
  package var assistantPhase: String?
  package var createdFile: Bool?
  package var changedFiles: [String]?
  package var projectedItemID: String?
  package var runState: String?
  package var runStartedAt: Date?
  package var runCompletedAt: Date?
  package var queue: QueuedTurn?
  package var computerStep: ComputerStep?
  package var stepLine: StepLine?
  package var stepPictures: Int?
  /// The agent finished the call, but its result reports an error.
  package var resultFailed: Bool?
}

extension ChatMessage {
  package func composerActivitySummary(_ verb: String, subject: String?) -> Self {
    Self(id: id, role: .tool, text: "", createdAt: createdAt, runID: runID, state: state,
      detail: .tool(input: nil, output: nil, exitCode: nil), activityVerb: verb, activitySubject: subject)
  }

  /// Words of an agent outside a chat, for the text renderer.
  package static func words(_ text: String) -> Self {
    Self(id: "words", role: .assistant, text: text, createdAt: .distantPast)
  }

  package static func outgoing(id: String, text: String, attachments: [Attachment]) -> Self {
    Self(id: id, role: .user, text: text, createdAt: .now, attachments: attachments, sending: true)
  }
}

public enum ChatUpdate: Sendable, Equatable {
  case snapshot([ChatMessage])
  case upsert(ChatMessage)
  case remove(String)
}

public struct TerminalMessageContext: Codable, Sendable, Equatable {
  package struct Record: Codable, Sendable, Equatable {
    let version: Int
    let kind, contextId: String
    package let label: String
    let terminalId, terminalLabel: String?
    let lineStart, lineEnd: Int?
    package let text: String
    package let sectionId, sectionTitle, filePath, rangeLabel: String?
    package let startIndex, endIndex: Int?
    package let diff, fenceLanguage: String?
    var annotationId, pageUrl, pageTitle, comment, targetSummary: String?
    var styleChanges, elementIds: [String]?
    var elements: [PageElement]?
    var regionCount: Int?

    package init(terminalID: String, title: String, lines: ClosedRange<Int>, text: String) {
      version = 1
      kind = "terminal"
      contextId = "terminal_" + UUID().uuidString.lowercased()
      let cleaned = title.components(separatedBy: CharacterSet(charactersIn: "[]\\")
        .union(.whitespacesAndNewlines)).filter { !$0.isEmpty }.joined(separator: " ")
      let title = cleaned.isEmpty ? "Terminal" : Self.limit(cleaned, to: 160)
      terminalLabel = title
      terminalId = terminalID
      lineStart = lines.lowerBound
      lineEnd = lines.upperBound
      let start = lines.lowerBound, end = lines.upperBound
      label = title + (start == end ? " line \(start)" : " lines \(start)-\(end)")
      sectionId = nil
      sectionTitle = nil
      filePath = nil
      rangeLabel = nil
      startIndex = nil
      endIndex = nil
      diff = nil
      fenceLanguage = nil
      self.text = Self.limit(text.replacingOccurrences(of: "\r\n", with: "\n")
        .trimmingCharacters(in: .newlines), to: 64_000)
    }

    package init(reviewSection: String, title: String, path: String, indices: ClosedRange<Int>,
      rangeLabel: String, label: String, text: String, diff: String)
    {
      version = 1
      kind = "review-comment"
      contextId = "review-comment_" + UUID().uuidString.lowercased()
      self.label = Self.limit(label.components(separatedBy: CharacterSet(charactersIn: "[]\\")
        .union(.newlines)).joined(separator: " "), to: 200)
      terminalId = nil
      terminalLabel = nil
      lineStart = nil
      lineEnd = nil
      sectionId = Self.limit(reviewSection, to: 4096)
      sectionTitle = Self.limit(title, to: 2048)
      filePath = Self.limit(path, to: 2048)
      self.rangeLabel = Self.limit(rangeLabel, to: 2048)
      startIndex = indices.lowerBound
      endIndex = indices.upperBound
      self.text = Self.limit(text, to: 16_000)
      self.diff = Self.limit(diff, to: 32_000)
      fenceLanguage = "diff"
    }

    static func limit(_ value: String, to count: Int) -> String {
      if value.utf16.count <= count { return value }
      return String(decoding: value.utf16.prefix(count), as: UTF16.self)
    }

    var reference: String { "[\(label)](t3-context://v1/\(kind)/\(contextId))" }
  }

  let version: Int
  let records: [Record]

  package init?(_ records: [Record]) {
    guard !records.isEmpty else { return nil }
    version = 1
    self.records = records
  }

  package func referencing(in text: String) -> String {
    ([text] + records.map(\.reference)).filter { !$0.isEmpty }.joined(separator: " ")
  }

  package func quoted(in text: String) -> String {
    let prompt = records.reduce(text) { $0.replacingOccurrences(of: $1.reference, with: "[\($1.label)]") }
    let quotes = records.map { record in
      let longest = record.text.matches(of: /`+/).map(\.output.count).max() ?? 0
      let fence = String(repeating: "`", count: max(3, longest + 1))
      return "\(record.label):\n\(fence)\(record.fenceLanguage ?? "")\n\(record.diff ?? record.text)\n\(fence)"
    }
    return ([prompt] + quotes).filter { !$0.isEmpty }.joined(separator: "\n\n")
  }
}

public struct FirstMessage: Codable, Sendable, Equatable {
  public struct Workspace: Codable, Sendable, Equatable {
    let type: String
    let branch, baseRef, worktreePath: String?
    let startFromOrigin: Bool?
    /// The copy starts from the present files of the project folder, uncommitted ones included.
    let includeChanges: Bool?
    package let repositories: [Repository]?
    package struct Repository: Codable, Sendable, Equatable { let path: String }

    package init(worktree: Bool, branch: String?, worktreePath: String? = nil, startFromOrigin: Bool? = nil,
      repositories: [String]? = nil,
      includeChanges: Bool? = nil
    ) {
      type = worktreePath != nil ? "existing_worktree" : worktree ? "worktree" : "root"
      self.worktreePath = worktreePath
      self.branch = type == "worktree" ? nil : branch
      baseRef = type == "worktree" ? branch : nil
      self.startFromOrigin = type == "worktree" ? startFromOrigin : nil
      self.includeChanges = type == "worktree" ? includeChanges : nil
      self.repositories = type == "worktree" ? repositories?.map { Repository(path: $0) } : nil
    }
  }

  package let commandId, threadId, projectId, title: String
  package let modelSelection: FoxModel
  package let runtimeMode: String
  package let workspaceStrategy: Workspace
  package let initialMessage: Message
  let creationSource: String
  let interactionMode: String
  let generateTitle: Bool
  let registerCommander: Bool?
  let group: NamedChatGroup?

  package struct Message: Codable, Sendable, Equatable {
    package let messageId, text: String
    package let attachments: [Attachment]
    let context: TerminalMessageContext?
  }

  package init(
    commandID: String, chat: String, project: String, model: FoxModel, permission: String,
    workspace: Workspace, messageID: String, text: String, attachments: [Attachment],
    group: NamedChatGroup? = nil, interaction: String = "default", context: TerminalMessageContext? = nil,
    registerCommander: Bool? = nil
  ) {
    commandId = commandID
    threadId = chat
    projectId = project
    let summary = text.split(whereSeparator: \.isWhitespace).joined(separator: " ")
    title = summary.isEmpty ? "New chat" : String(summary.prefix(80))
    modelSelection = model
    runtimeMode = permission
    workspaceStrategy = workspace
    self.group = group
    initialMessage = .init(messageId: messageID, text: text, attachments: attachments, context: context)
    creationSource = "web"
    interactionMode = interaction
    generateTitle = true
    self.registerCommander = registerCommander
  }
}

public enum QueuedRunAction: String, Sendable {
  case start
  case remove = "cancel"
}

public enum FoxCommand: Sendable {
  case firstMessage(FirstMessage)
  case changeQueued(ChatID, runID: String, action: QueuedRunAction)
  case newChat(projectID: ProjectID, id: ChatID, title: String)
  case message(ChatID, text: String)
  case implementPlan(ChatID, planID: String, markdown: String)
  case deliver(ChatID, text: String, attachments: [Attachment] = [], mode: Delivery = .immediate, freshContext: Bool? = nil, context: TerminalMessageContext? = nil)
  case resume(ChatID, runID: String)
  /// `expected` is the text when the edit began. The server refuses the edit when it has changed since.
  /// Without `attachments` the message keeps its files.
  case editQueued(ChatID, runID: String, text: String, expected: String? = nil,
    attachments: [Attachment]? = nil, expectedAttachments: [String]? = nil)
  case resumeQueue(ChatID)
  case moveQueued(ChatID, runID: String, before: String?)
  case joinQueued(ChatID, runIDs: [String])
  case splitQueued(ChatID, runID: String)
  case steerQueued(ChatID, runID: String, targetRunID: String)
  case dismissQuestion(ChatID, requestID: String)
  case approve(ChatID, requestID: String, decision: ApprovalDecision, feedback: String? = nil)
  case selectModel(ChatID, FoxModel)
  case newProject(id: ProjectID, title: String, path: String, commandID: String? = nil, createRoot: Bool? = nil)
  case delete(ChatID)
  case undo(ChatID, scopeID: String, checkpointID: String)
  case markRead(ChatID, Bool)
  case openTerminal(TerminalRef, cwd: String, size: TerminalSize, model: FoxModel? = nil, worktree: String? = nil, startIn: String? = nil, retry: Bool = false, projectRoot: String? = nil)
  case closeTerminal(TerminalRef)
  case interruptedTerminalCommand(TerminalRef, action: InterruptedTerminalAction)
  case renameTerminal(TerminalRef, name: String?)
  case stop(ChatID)
  case respond(ChatID, requestID: String, answers: [String: QuestionAnswer])
  case respondWithFiles(ChatID, requestID: String, answers: [String: QuestionAnswer], files: [String: [Attachment]])
  case answer(ChatID, requestID: String, answers: [String: String])
  case rename(ChatID, title: String)
  case archive(ChatID)
  case unarchive(ChatID)
}

public struct TerminalRef: Sendable, Hashable {
  public let chatID: ChatID
  public let terminalID: String
  public init(chatID: ChatID, terminalID: String = "default") {
    self.chatID = chatID
    self.terminalID = terminalID
  }
}

public struct TerminalSize: Sendable, Equatable {
  public let cols, rows: Int
  public init(cols: Int, rows: Int) {
    self.cols = cols
    self.rows = rows
  }
}

public enum InterruptedTerminalAction: String, Sendable {
  case run, dismiss
}

public enum TerminalEvent: Sendable, Equatable {
  case snapshot(Data)
  case output(Data)
  case title(String)
  case exit(Int)
}
