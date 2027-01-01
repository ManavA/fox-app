import Foundation

public enum ApprovalDecision: String, Codable, Sendable {
  case accept, acceptForSession, acceptAlways, decline, cancel
}
public struct ApprovalChoice: Codable, Sendable, Equatable {
  public let decision: ApprovalDecision
  public let label: String
  public let warning, scope: String?
}
public struct Question: Codable, Sendable, Identifiable, Equatable {
  public struct Choice: Codable, Sendable, Equatable {
    public let label, value: String
    public let description: String?
    public var preview: String?
  }
  public let id, text: String
  public let choices: [Choice]
  public let allowsText, multiple: Bool
  public var required: Bool?
  public var minSelections: Int?
  public var initialAnswer: String?
  public var header: String?
}
public enum QuestionAnswer: Codable, Sendable, Equatable {
  case text(String)
  case choices([String])
  public init(from decoder: Decoder) throws {
    let c = try decoder.singleValueContainer()
    if let text = try? c.decode(String.self) {
      self = .text(text)
    } else {
      self = .choices(try c.decode([String].self))
    }
  }
  public func encode(to encoder: Encoder) throws {
    var c = encoder.singleValueContainer()
    switch self {
    case .text(let value): try c.encode(value)
    case .choices(let values): try c.encode(values)
    }
  }
}
public enum RowState: String, Codable, Sendable {
  case idle, pending, queued, running, waiting, completed, failed, cancelled, interrupted
}
public enum RowDetail: Codable, Sendable, Equatable {
  case questions([Question])
  case approval(
    prompt: String, command: String?, choices: [ApprovalChoice], decision: ApprovalDecision?)
  case thinking
  case tool(input: String?, output: String?, exitCode: Int?)
  case diff(path: String, patch: String?)
  case checkpoint(scopeID: String, checkpointID: String)
}
public struct Attachment: Codable, Sendable, Equatable, Identifiable {
  public enum Kind: String, Codable, Sendable {
    case image, file, unknown
    public init(from decoder: Decoder) throws {
      self = Self(rawValue: try decoder.singleValueContainer().decode(String.self)) ?? .unknown
    }
  }
  public let type: Kind
  public let id, name, mimeType: String
  public let sizeBytes: Int
  public init(type: Kind, id: String, name: String, mimeType: String, sizeBytes: Int) {
    self.type = type
    self.id = id
    self.name = name
    self.mimeType = mimeType
    self.sizeBytes = sizeBytes
  }
}
public enum Delivery: Sendable {
  case immediate, queue
  case steer(runID: String)
  var wire: [String: String] {
    switch self {
    case .immediate: ["type": "start_immediately"]
    case .queue: ["type": "queue_after_active"]
    case .steer(let run): ["type": "steer_active", "targetRunId": run]
    }
  }
}
public enum ModelValue: Codable, Sendable, Equatable {
  case choice(String)
  case toggle(Bool)
  public init(from decoder: Decoder) throws {
    let c = try decoder.singleValueContainer()
    if let b = try? c.decode(Bool.self) {
      self = .toggle(b)
    } else {
      self = .choice(try c.decode(String.self))
    }
  }
  public func encode(to encoder: Encoder) throws {
    var c = encoder.singleValueContainer()
    switch self {
    case .choice(let x): try c.encode(x)
    case .toggle(let x): try c.encode(x)
    }
  }
}
public struct ModelSetting: Codable, Sendable, Equatable {
  public let id: String
  public let value: ModelValue
  public init(_ id: String, _ value: ModelValue) {
    self.id = id
    self.value = value
  }
}
public struct Provider: Decodable, Sendable {
  package struct UsageLimits: Decodable, Sendable, Equatable {
    package struct Window: Decodable, Sendable, Equatable {
      package let label: String
      package let usedPercent: Double
      package let resetsAt: String?
      package let id, kind: String?
      package let modelIds: [String]?
      package var windowDurationMins: Int?
      package var overageAllowed: Bool?
    }
    package struct Credits: Decodable, Sendable, Equatable {
      package struct Option: Decodable, Sendable, Equatable {
        package let creditId, label, description: String
        package let availableCount: Int
      }
      package let availableCount: Int
      package let nextCreditId: String?
      package let options: [Option]?
    }
    package var resetCredits: Credits?
    package let windows: [Window]
    package let needsUsageAccess: Bool?
    package let unavailable: Unavailable?
    package let externalUsage: External?
    package var zeroSpendCap: Bool?
    package var credentialFingerprint: String?

    package struct Unavailable: Decodable, Sendable, Equatable {
      package let reason: String?
      package let message: String?
    }
    package struct External: Decodable, Sendable, Equatable {
      package let label: String
      package let url: URL
    }
  }
  package var usageLimits: UsageLimits?

  public var vendor: String? = nil
  public let status: String?
  public let instanceId, driver: String
  public let displayName: String?
  public var models: [Model]
  package struct SlashCommand: Decodable, Sendable, Equatable {
    package let name: String
    package let description: String?
  }
  package struct Skill: Decodable, Sendable, Equatable {
    package let name: String
    package let description: String?
    package let displayName: String?
    package let shortDescription: String?
    package let enabled: Bool?
    package let userInvocable: Bool?
  }
  package var slashCommands: [SlashCommand]?
  package var skills: [Skill]?
  package var supportsConversationRollback: Bool?
  package var supportedRuntimeModes: [String]?
  package var showInteractionModeToggle: Bool?
  public struct Auth: Decodable, Sendable {
    public let status: String
    package let endpoint: String?
  }
  public var auth: Auth?
  public var installed: Bool?
  public var enabled: Bool?
  package var message: String?
  package var availability: String?
  package var unavailableReason: String?
  package var modelsRetained: Bool?
  package var continuation: Continuation?

  package struct Continuation: Decodable, Sendable, Equatable {
    package let groupKey: String
  }
  package var workspaceSnapshots: [WorkspaceSnapshot]?

  package struct WorkspaceSnapshot: Decodable, Sendable, Equatable {
    package let cwd, checkedAt: String
    package let models: [Model]?
    package let modelsPending: Bool?
  }
  package var subProviders: [SubProvider]?
  package var updateRequiredModels: [UpdateRequiredModel]?

  package struct SubProvider: Decodable, Sendable, Equatable {
    package let name: String
    package let unavailableReason: String?
  }

  package struct UpdateRequiredModel: Decodable, Sendable, Equatable {
    package let slug, name, minVersion: String
  }

  package var supportsTextGeneration: Bool?
  package var investigatesCheckout: Bool?
  package var opensInProgram: Bool?

  package var acceptsMessages: Bool {
    !models.isEmpty && availability != "unavailable" && installed != false && enabled != false
      && auth?.status != "unauthenticated" && status != "disabled" && (status != "error" || modelsRetained == true)
  }

  public struct Model: Decodable, Sendable, Equatable {
    public var shortName: String? = nil
    public var subProvider: String? = nil
    public var isDefault: Bool? = nil
    package var isCustom: Bool? = nil
    public let slug, name: String
    public let capabilities: Capabilities?
    package var notice: String? = nil
    package var description: String? = nil
    package var contextWindowTokens: Int? = nil
    package var isLegacy: Bool? = nil
    package var aliases: [String]? = nil
    package var badge: String? = nil
    package var inputPrice, outputPrice: Double?
    /// The provider asks nothing for it, by its prices or by the name it gives it.
    package var isFree: Bool { inputPrice == 0 && outputPrice == 0 || Self.withoutFree(name) != name }
    package var rowName: String { isFree ? Self.withoutFree(name) : name }
    package static func withoutFree(_ name: String) -> String {
      name.replacingOccurrences(of: #"\s+\(?free\)?$"#, with: "", options: [.regularExpression, .caseInsensitive])
    }
    public var options: [Option] { capabilities?.optionDescriptors ?? [] }
  }
  public struct Capabilities: Decodable, Sendable, Equatable { public let optionDescriptors: [Option]? }
  public struct Option: Decodable, Sendable, Equatable {
    public let id, label, type: String
    public let role: String?
    public let currentValue: ModelValue?
    public let options: [Choice]?
    package var description: String? = nil
    public var promptInjectedValues: [String]? = nil
    public var selectableChoices: [Choice] {
      (options ?? []).filter { promptInjectedValues?.contains($0.id) != true }
    }
  }
  public struct Choice: Decodable, Sendable, Equatable {
    public let id, label: String
    public var description: String? = nil
    public var isDefault: Bool? = nil
  }
}
package struct ProviderPickerPreferences: Decodable, Sendable {
  package struct Favorite: Codable, Sendable {
    package let provider, model: String

    package init(provider: String, model: String) {
      self.provider = provider
      self.model = model
    }
  }

  package struct CatalogOrder: Decodable, Sendable {
    package let hiddenModels, modelOrder: [String]?
  }

  package let favorites: [Favorite]?
  package let providerModelPreferences: [String: CatalogOrder]?
}

package struct ModelPickerSession: Decodable, Sendable {
  struct Thread: Decodable {
    let id: String
    let historyOrigin, activeProviderThreadId: String?
  }

  struct Run: Decodable {
    let status: String
    let providerThreadId: String?
  }

  struct ProviderThread: Decodable {
    let id: String
    let appThreadId, providerSessionId: String?
  }

  struct Session: Decodable {
    struct Capabilities: Decodable {
      struct Sessions: Decodable { let supportsProviderSwitchingViaHandoff: Bool }
      let sessions: Sessions
    }
    let id, status: String
    let capabilities: Capabilities?
  }

  let thread: Thread
  let runs: [Run]
  let providerThreads: [ProviderThread]
  let providerSessions: [Session]

  package var allowsProviderSwitching: Bool {
    let active = runs.last { ["preparing", "starting", "running", "waiting"].contains($0.status) }
    let threadID = active?.providerThreadId ?? thread.activeProviderThreadId
    let attached = providerThreads.first { $0.id == threadID }
      ?? providerThreads.first { $0.appThreadId == thread.id && $0.providerSessionId != nil }
    let session = if let sessionID = attached?.providerSessionId {
      providerSessions.first { $0.id == sessionID }
    } else {
      providerSessions.last { $0.status != "stopped" && $0.status != "error" }
    }
    if let session { return session.capabilities?.sessions.supportsProviderSwitchingViaHandoff == true }
    if active != nil { return false }
    return thread.historyOrigin == "v1_import" || runs.isEmpty
      || providerThreads.contains { $0.id == threadID && $0.appThreadId == thread.id }
  }
}

extension RemoteServer {
  package func pickerSession(threadID: String) async throws -> ModelPickerSession {
    struct Input: Encodable {
      let threadId: String
      let fields = ["runs", "providerThreads", "providerSessions"]
      let acceptPrunedOffWindowMessages = true
    }
    return try await read("orchestration.getThreadProjection", Input(threadId: threadID))
  }

  package func pickerPreferences() async throws -> ProviderPickerPreferences {
    try await read("server.getSettings", [String: String]())
  }

  package func setPickerFavorite(_ favorite: ProviderPickerPreferences.Favorite, enabled: Bool,
    migrating: [ProviderPickerPreferences.Favorite]
  ) async throws {
    struct Change: Encodable {
      let provider, model: String
      let favorite: Bool
    }
    struct Migration: Encodable { let favorites: [ProviderPickerPreferences.Favorite] }
    struct Patch: Encodable {
      let setModelFavorites: [Change]
      let migrateModelPreferences: Migration
    }
    struct Input: Encodable { let patch: Patch }
    try await link.call("server.updateSettings", Input(patch: Patch(
      setModelFavorites: [.init(provider: favorite.provider, model: favorite.model, favorite: enabled)],
      migrateModelPreferences: .init(favorites: migrating))))
  }

  package func pickerProviders(instance: String, cwd: String) async throws -> [Provider] {
    struct Result: Decodable, Sendable { let providers: [Provider] }
    let result: Result = try await read("server.refreshProviders", ["instanceId": instance, "cwd": cwd])
    return result.providers
  }
}

package protocol ServerFolderReader: FoxServer {
  func browseFolders(_ path: String) async throws -> ServerFolders
}

package struct ServerFolders: Decodable, Sendable {
  package let parentPath: String
  package let entries: [ServerFolder]
}
public struct ServerFolder: Decodable, Sendable { public let name, fullPath: String }
public enum NativeAgent: String, Sendable, CaseIterable {
  case claude, codex, opencode, deepseek, antigravity
}
public struct TerminalInfo: Decodable, Sendable, Equatable {
  public internal(set) var threadId: String
  public let terminalId, cwd, status: String
  private var givenLabel: String
  public var label: String {
    guard givenLabel == terminalId else { return givenLabel }
    if let agent { return agent.rawValue.capitalized }
    if let shellNumber = ref.shellNumber { return "Terminal \(shellNumber)" }
    return paneDetail.isEmpty ? "Shell" : paneDetail
  }

  private enum CodingKeys: String, CodingKey {
    case threadId, terminalId, cwd, status, givenLabel = "label", hasRunningSubprocess, interruptedCommand
    case worktreePath, pid, foregroundPid, programName, programStatus, notice
    case nativeSessionAvailable, nativeConversationMissing
  }

  package var paneDetail: String {
    if hasRunningSubprocess == true, let programName { return programName }
    return cwd.split(whereSeparator: { $0 == "/" || $0 == "\\" }).last.map(String.init) ?? cwd
  }

  package let hasRunningSubprocess: Bool?
  package var interruptedCommand: String?
  package let worktreePath: String?
  package struct ProgramStatus: Decodable, Sendable, Equatable {
    package let state: String
    package let progress: Int?
    package let message: String?
  }
  package struct Notice: Decodable, Sendable, Equatable {
    package let kind: String
    package let title: String?
  }
  package private(set) var pid: Int?
  package private(set) var foregroundPid: Int?
  package private(set) var programName: String?
  package private(set) var programStatus: ProgramStatus?
  package private(set) var notice: Notice?
  private var nativeSessionAvailable, nativeConversationMissing: Bool?
  /// A stopped agent whose conversation the server can open again.
  package var conversationContinues: Bool { nativeSessionAvailable == true && nativeConversationMissing != true }
  init(
    threadId: String, terminalId: String, cwd: String, label: String, status: String,
    hasRunningSubprocess: Bool? = nil, interruptedCommand: String? = nil, worktreePath: String? = nil
  ) {
    self.threadId = threadId
    self.terminalId = terminalId
    self.cwd = cwd
    self.givenLabel = label
    self.status = status
    self.hasRunningSubprocess = hasRunningSubprocess
    self.interruptedCommand = interruptedCommand
    self.worktreePath = worktreePath
  }
  public var ref: TerminalRef { .init(chatID: threadId, terminalID: terminalId) }
  public var agent: NativeAgent? { ref.agent }

  package func withLabel(_ label: String) -> Self {
    var copy = self
    copy.givenLabel = label
    return copy
  }
}
extension TerminalRef {
  package var shellNumber: Int? {
    let match = terminalID.wholeMatch(of: /(?i)term(?:inal)?-([0-9]+)(?:-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})?/)
    return match.flatMap { Int($0.1) }
  }

  public init(chatID: String, agent: NativeAgent) {
    self.init(
      chatID: chatID, terminalID: "native-\(agent.rawValue)-\(UUID().uuidString.lowercased())")
  }
  public var agent: NativeAgent? {
    let parts = terminalID.split(separator: "-", maxSplits: 2)
    guard parts.count == 3, parts[0] == "native", UUID(uuidString: String(parts[2])) != nil else {
      return nil
    }
    return NativeAgent(rawValue: String(parts[1]))
  }
}
struct WireCommandText: Codable {
  let text: String
  let cwd: String?
}
package enum JSONValue: Codable, Equatable, Sendable {
  case string(String)
  case bool(Bool)
  case number(Double)
  case array([Self])
  case object([String: Self])
  case null
  package init(from decoder: Decoder) throws {
    let c = try decoder.singleValueContainer()
    if c.decodeNil() {
      self = .null
    } else if let s = try? c.decode(String.self) {
      self = .string(s)
    } else if let b = try? c.decode(Bool.self) {
      self = .bool(b)
    } else if let n = try? c.decode(Double.self) {
      self = .number(n)
    } else if let a = try? c.decode([Self].self) {
      self = .array(a)
    } else {
      self = .object(try c.decode([String: Self].self))
    }
  }
  package func encode(to encoder: Encoder) throws {
    var c = encoder.singleValueContainer()
    switch self {
    case .null: try c.encodeNil()
    case .string(let x): try c.encode(x)
    case .number(let x): try c.encode(x)
    case .bool(let x): try c.encode(x)
    case .array(let x): try c.encode(x)
    case .object(let x): try c.encode(x)
    }
  }
  package var display: String? {
    if case .string(let s) = self { return s }
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
    return (try? encoder.encode(self)).flatMap { String(data: $0, encoding: .utf8) }
  }
}

package struct HtmlRenderReference: Codable, Equatable, Sendable {
  package let attachmentId: String
  package let title: String
  package let height: Int

  static func read(from output: JSONValue?, tool: String?) -> Self? {
    let name = tool?.lowercased() ?? ""
    guard name == "execute" || name == "html_render" || name.hasSuffix("__html_render"),
      case .object(let body) = output else { return nil }
    if case .bool(true) = body["isError"] { return nil }
    guard case .object(let render) = body["htmlRender"],
      case .string(let id) = render["attachmentId"], (1...256).contains(id.count),
      case .string(let title) = render["title"],
      case .number(let height) = render["height"], height.isFinite else { return nil }
    let nameForDisplay = String(title.trimmingCharacters(in: .whitespacesAndNewlines).prefix(200))
    return Self(attachmentId: id, title: nameForDisplay.isEmpty ? "HTML" : nameForDisplay,
      height: Int(max(80, min(2000, height)).rounded()))
  }
}

package struct TerminalMachineLoad: Decodable, Sendable, Equatable {
  package let cpuUtilization: Double?
  package let availableMemoryBytes: Int64
  package let diskFreeBytes: Int64?
}

extension RemoteServer {
  package func terminalMachineLoad() async throws -> TerminalMachineLoad {
    try await read("server.getHostResources", [String: String]())
  }
}
