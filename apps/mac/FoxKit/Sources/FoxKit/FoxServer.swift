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
  public let id: ProjectID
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
}

public struct Chat: Codable, Sendable, Identifiable, Equatable {
  public let id: ChatID
  public let projectID: ProjectID
  public var title: String
  public var status: ChatStatus
  public var updatedAt: Date
  public var parentID: ChatID?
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
  public var needsYou: Bool { status == .needsYou }
}

package struct SidebarPullRequest: Codable, Sendable, Equatable {
  package let number: Int
  package let url: String
  package let source: String?
}

package struct SidebarIssue: Codable, Sendable, Equatable {
  package let displayKey, title, url: String
}

public struct ChatGroup: Codable, Sendable, Identifiable, Equatable {
  public let id, title: String
  public let workerIDs: [ChatID]
}

public struct ShellState: Codable, Sendable, Equatable {
  public internal(set) var stale = false
  package var snapshotSequence: Int?
  public var projects: [Project]
  public var chats: [Chat]
  public var groups: [ChatGroup]
  public init(projects: [Project] = [], chats: [Chat] = [], groups: [ChatGroup] = []) {
    self.projects = projects
    self.chats = chats
    self.groups = groups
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
  package var activityVerb: String?
  package var activitySubject: String?
}

extension ChatMessage {
  package static func outgoing(id: String, text: String, attachments: [Attachment]) -> Self {
    Self(id: id, role: .user, text: text, createdAt: .now, attachments: attachments)
  }
}

public enum ChatUpdate: Sendable, Equatable {
  case snapshot([ChatMessage])
  case upsert(ChatMessage)
  case remove(String)
}

public struct FirstMessage: Codable, Sendable {
  public struct Workspace: Codable, Sendable {
    let type: String
    let branch, baseRef: String?

    package init(worktree: Bool, branch: String?) {
      type = worktree ? "worktree" : "root"
      self.branch = worktree ? nil : branch
      baseRef = worktree ? branch : nil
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

  package struct Message: Codable, Sendable {
    package let messageId, text: String
    package let attachments: [Attachment]
  }

  package init(
    commandID: String, chat: String, project: String, model: FoxModel, permission: String,
    workspace: Workspace, messageID: String, text: String, attachments: [Attachment]
  ) {
    commandId = commandID
    threadId = chat
    projectId = project
    let summary = text.split(whereSeparator: \.isWhitespace).joined(separator: " ")
    title = summary.isEmpty ? "New chat" : String(summary.prefix(80))
    modelSelection = model
    runtimeMode = permission
    workspaceStrategy = workspace
    initialMessage = .init(messageId: messageID, text: text, attachments: attachments)
    creationSource = "web"
    interactionMode = "default"
    generateTitle = true
  }
}

public enum FoxCommand: Sendable {
  case firstMessage(FirstMessage)
  case newChat(projectID: ProjectID, id: ChatID, title: String)
  case message(ChatID, text: String)
  case deliver(ChatID, text: String, attachments: [Attachment] = [], mode: Delivery = .immediate, freshContext: Bool? = nil)
  case resume(ChatID, runID: String)
  case editQueued(ChatID, runID: String, text: String)
  case steerQueued(ChatID, runID: String, targetRunID: String)
  case approve(ChatID, requestID: String, decision: ApprovalDecision, feedback: String? = nil)
  case selectModel(ChatID, FoxModel)
  case newProject(id: ProjectID, title: String, path: String, commandID: String? = nil)
  case delete(ChatID)
  case undo(ChatID, scopeID: String, checkpointID: String)
  case markRead(ChatID, Bool)
  case openTerminal(TerminalRef, cwd: String, size: TerminalSize, model: FoxModel? = nil)
  case closeTerminal(TerminalRef)
  case stop(ChatID)
  case respond(ChatID, requestID: String, answers: [String: QuestionAnswer])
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

public enum TerminalEvent: Sendable, Equatable {
  case snapshot(Data)
  case output(Data)
  case title(String)
  case exit(Int)
}
