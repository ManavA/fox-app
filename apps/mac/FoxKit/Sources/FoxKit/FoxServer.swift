import Foundation
public protocol FoxServer: Sendable {
  func connection() -> AsyncStream<ConnectionState>            // connecting, ready(ServerInfo), waiting(retryAt), needsPairing, failed
  func shell() -> AsyncThrowingStream<ShellState, Error>       // projects, chats, groups with status: needsYou, done, working, idle
  func chat(_ id: ChatID) -> AsyncThrowingStream<ChatUpdate, Error> // snapshot, then changes
  func send(_ command: FoxCommand) async throws                // new chat, message, stop, answer, rename, archive ...
  func terminal(_ ref: TerminalRef, size: TerminalSize) -> any TerminalSession
}
public protocol TerminalSession: Sendable {
  func events() -> AsyncThrowingStream<TerminalEvent, Error>   // snapshot(Data), output(Data), title, exit(code)
  func write(_ bytes: Data) async throws
  func resize(_ size: TerminalSize) async throws
}

public typealias ChatID = String
public typealias ProjectID = String

public struct ServerInfo: Sendable, Equatable {
  public let name, version: String
}

public enum ConnectionState: Sendable, Equatable {
  case connecting, ready(ServerInfo), waiting(retryAt: Date), needsPairing, failed(String)
}

public enum ChatStatus: String, Sendable, CaseIterable {
  case needsYou, done, working, idle
}

public struct Project: Sendable, Identifiable, Equatable {
  public let id: ProjectID
  public let name, path: String
}

public struct Chat: Sendable, Identifiable, Equatable {
  public let id: ChatID
  public let projectID: ProjectID
  public var title: String
  public var status: ChatStatus
  public var updatedAt: Date
  public var parentID: ChatID?
}

public struct ChatGroup: Sendable, Identifiable, Equatable {
  public let id, title: String
  public let workerIDs: [ChatID]
}

public struct ShellState: Sendable, Equatable {
  public var projects: [Project]
  public var chats: [Chat]
  public var groups: [ChatGroup]
  public init(projects: [Project] = [], chats: [Chat] = [], groups: [ChatGroup] = []) {
    self.projects = projects
    self.chats = chats
    self.groups = groups
  }
}

public struct ChatMessage: Sendable, Identifiable, Equatable {
  public enum Role: String, Sendable { case user, assistant, system, tool, diff, question }
  public let id: String
  public let role: Role
  public var text: String
  public let createdAt: Date
  public var options: [String] = []
  public var streaming = false
}

public enum ChatUpdate: Sendable, Equatable {
  case snapshot([ChatMessage])
  case upsert(ChatMessage)
  case remove(String)
}

public enum FoxCommand: Sendable {
  case newChat(projectID: ProjectID, id: ChatID, title: String)
  case message(ChatID, text: String)
  case stop(ChatID)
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
  case snapshot(Data), output(Data), title(String), exit(Int)
}
