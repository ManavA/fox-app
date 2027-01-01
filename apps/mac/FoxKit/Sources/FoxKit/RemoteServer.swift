import Foundation
import os

public struct FoxModel: Codable, Sendable, Equatable {
  public let instanceId, model: String
  public let options: [ModelSetting]?
  public init(instanceId: String, model: String, options: [ModelSetting]? = nil) {
    self.options = options
    self.instanceId = instanceId
    self.model = model
  }
}

public final class RemoteServer: FoxServer {
  let link: ComputerRouter
  let routes = ComputerRoutes()
  let expectedID: String?
  /// The folders of chats that wait for their first message. The server knows no folder for them yet.
  package let draftFolders = OSAllocatedUnfairLock(initialState: [String: String]())
  private let origin: RemoteServer?
  init(link: Link, expectedID: String?) {
    self.link = ComputerRouter(link, routes: routes)
    self.expectedID = expectedID
    origin = nil
  }
  init(marking server: RemoteServer, as computer: String) {
    link = ComputerRouter(server.link.link, computer: computer)
    expectedID = server.expectedID
    origin = server
  }

  public convenience init(
    pairingLink: URL, model: FoxModel, expectedEnvironmentID: String? = nil,
    store: (any SessionStore)? = nil
  )
    throws
  {
    let endpoint = try Endpoint(link: pairingLink)
    try self.init(
      base: endpoint.base, credential: endpoint.credential, model: model,
      expectedEnvironmentID: expectedEnvironmentID, store: store)
  }

  public convenience init(
    base: URL, credential: FoxCredential, model: FoxModel, expectedEnvironmentID: String? = nil,
    store: (any SessionStore)? = nil
  ) throws {
    self.init(
      auth: SignIn(
        try Endpoint(base: base, credential: credential), expectedID: expectedEnvironmentID,
        store: store),
      model: model, expectedID: expectedEnvironmentID)
  }
  convenience init(auth: SignIn, model: FoxModel, expectedID: String? = nil) {
    self.init(link: Link(auth: auth, model: model), expectedID: expectedID)
  }
  #if os(macOS) && !FOX_STORE
    package func desktopIdle() async -> Bool {
      (try? await link.desktopActivity("GET", handoff: nil)) == true
    }
    package func reserveDesktopHandoff(_ id: UUID) async -> Bool {
      (try? await link.desktopActivity("POST", handoff: id)) == true
    }
    package func releaseDesktopHandoff(_ id: UUID) async {
      _ = try? await link.desktopActivity("DELETE", handoff: id)
    }
  #endif

  public func pairingToken() async throws -> String { try await link.pairingToken() }

  package func scratchWorkspaceRoot() async throws -> String? {
    struct Config: Decodable, Sendable { let scratchWorkspaceRoot: String? }
    let config: Config = try await read(Wire.config, [String: String]())
    return config.scratchWorkspaceRoot
  }

  package func setChatSettled(_ id: String, settled: Bool) async throws {
    var payload = ["type": settled ? "thread.settle" : "thread.unsettle",
      "commandId": UUID().uuidString, "threadId": id]
    if !settled { payload["reason"] = "user" }
    try await link.call(Wire.dispatch, payload)
  }

  package func snoozeChat(_ id: String, until: Date?) async throws {
    var payload = ["type": until == nil ? "thread.unsnooze" : "thread.snooze",
      "commandId": UUID().uuidString, "threadId": id]
    if let until { payload["snoozedUntil"] = until.ISO8601Format() }
    else { payload["reason"] = "user" }
    try await link.call(Wire.dispatch, payload)
  }

  package func testMacComputerControl() async throws -> String? {
    struct Result: Decodable, Sendable { let title: String? }
    let result: Result = try await read("computerControl.test", [String: String]())
    return result.title
  }

  package func phonePairingLink(at base: URL) async throws -> (id: String, url: URL) {
    let code = try await phoneCode(at: base, for: nil)
    return (code.id, code.url)
  }

  package func closePhonePairingLink(_ id: String) async throws {
    try await link.revokePhoneCredential(id)
  }

  public func signOut() async throws { try await link.signOut() }
  public func revoke(sessionID: String) async throws { try await link.revoke(sessionID) }
  public func refresh() async throws { try await link.refresh() }
  deinit {
    guard origin == nil else { return }
    Task { [link] in await link.close() }
  }

  public func connection() -> AsyncStream<ConnectionState> {
    AsyncStream { c in Task { [link] in await link.watch(c) } }
  }
  public func shell() -> AsyncThrowingStream<ShellState, Error> {
    let states = AsyncThrowingStream(bufferingPolicy: .bufferingNewest(1)) { c in
      Task { [link] in await link.subscribe(.shell(c)) }
    }
    guard let computer = link.computer else { return states }
    return markedStream(states) { $0.marked(computer) }
  }
  public func chat(_ id: ChatID) -> AsyncThrowingStream<ChatUpdate, Error> {
    AsyncThrowingStream { c in Task { [link] in await link.subscribe(.chat(id, c)) } }
  }
  package func workspaceCapabilities() async throws -> WorkspaceCapabilities {
    struct Configuration: Decodable, Sendable {
      struct Environment: Decodable, Sendable { let capabilities: WorkspaceCapabilities }
      let environment: Environment
    }
    let config: Configuration = try await read(Wire.config, [String: String]())
    return config.environment.capabilities
  }

  package func terminalTabTitle(_ ref: TerminalRef) async throws -> String? {
    struct Result: Decodable, Sendable { let title: String? }
    let result: Result = try await read("terminal.inspectTab",
      ["threadId": ref.chatID, "terminalId": ref.terminalID])
    return result.title
  }

  package func terminalTabIsUnused(_ ref: TerminalRef) async throws -> Bool {
    struct Input: Encodable, Sendable {
      let threadId, terminalId: String
      let checkUnused = true
    }
    struct Result: Decodable, Sendable { let unused: Bool? }
    let result: Result = try await read("terminal.inspectTab",
      Input(threadId: ref.chatID, terminalId: ref.terminalID))
    return result.unused == true
  }
  public func send(_ command: FoxCommand) async throws { try await link.dispatch(command) }
  package func registerDraftProject(_ id: String, title: String, path: String, createRoot: Bool = true) async throws -> Project {
    let data = try await link.registerProject(id, title: title, path: path, commandID: id, createRoot: createRoot)
    return try JSONDecoder().decode(ResultFrame<WireProject>.self, from: data).exit.value.row
      .marked(link.computer)
  }

  public func terminal(_ ref: TerminalRef, size: TerminalSize) -> any TerminalSession {
    RemoteTerminal(server: self, ref: ref, size: size)
  }
}

package enum GridEvent: Sendable {
  case size(TerminalSize)
  case terminal(TerminalEvent)
}

package protocol GridSession: TerminalSession {
  func gridEvents() -> AsyncThrowingStream<GridEvent, Error>
  func takeOver(_ size: TerminalSize) async throws
  func reply(_ bytes: Data) async throws
}

enum TerminalSink: Sendable {
  case plain(AsyncThrowingStream<TerminalEvent, Error>.Continuation)
  case grid(AsyncThrowingStream<GridEvent, Error>.Continuation)
  func finish(throwing error: Error?) {
    switch self {
    case .plain(let c): c.finish(throwing: error)
    case .grid(let c): c.finish(throwing: error)
    }
  }
  func yield(_ event: TerminalEvent) {
    switch self {
    case .plain(let c): c.yield(event)
    case .grid(let c): c.yield(.terminal(event))
    }
  }
  func resize(_ cols: Int?, _ rows: Int?) {
    if case .grid(let c) = self, let cols, let rows,
      (1...1000).contains(cols), (1...500).contains(rows)
    {
      c.yield(.size(.init(cols: cols, rows: rows)))
    }
  }
}

private struct RemoteTerminal: GridSession, TerminalHistorySession, TerminalMessageSession {
  let server: RemoteServer
  let ref: TerminalRef
  let size: TerminalSize
  func events() -> AsyncThrowingStream<TerminalEvent, Error> {
    AsyncThrowingStream { c in Task { await server.link.subscribe(.terminal(ref, size, .plain(c))) }
    }
  }
  func gridEvents() -> AsyncThrowingStream<GridEvent, Error> {
    AsyncThrowingStream { c in Task { await server.link.subscribe(.terminal(ref, size, .grid(c))) }
    }
  }
  func takeOver(_ size: TerminalSize) async throws {
    try await server.link.resize(ref, size, takeOver: true)
  }
  func reply(_ bytes: Data) async throws {
    try await send(bytes, reply: true)
  }
  func write(_ bytes: Data) async throws {
    try await send(bytes, reply: nil)
  }
  private func send(_ bytes: Data, reply: Bool?) async throws {
    guard let text = String(data: bytes, encoding: .utf8) else {
      throw FoxClientError.unsupportedEncoding
    }
    var chunk = ""
    var length = 0
    for scalar in text.unicodeScalars {
      let width = scalar.utf16.count
      if length + width > Wire.writeLimit {
        try await server.link.call(
          Wire.write,
          WireWrite(threadId: ref.chatID, terminalId: ref.terminalID, data: chunk, reply: reply))
        length = 0
        chunk.removeAll(keepingCapacity: true)
      }
      length += width
      chunk.unicodeScalars.append(scalar)
    }
    if !chunk.isEmpty {
      try await server.link.call(
        Wire.write,
        WireWrite(threadId: ref.chatID, terminalId: ref.terminalID, data: chunk, reply: reply))
    }
  }
  func messageTarget() async -> TerminalMessageTarget? { await server.link.messageTarget(ref) }

  func writeMessage(_ bytes: Data, submit: Bool, target: TerminalMessageTarget) async throws {
    let input = try GuardedTerminalMessage(ref: ref, bytes: bytes, submit: submit, target: target)
    try await server.link.call(Wire.write, input)
  }

  func clearHistory() async throws {
    try await server.link.call("terminal.clear", ["threadId": ref.chatID, "terminalId": ref.terminalID])
  }

  func resize(_ size: TerminalSize) async throws {
    try await server.link.resize(ref, size)
  }
}

// Creation requires explicit nulls for an unbranched workspace. Swift omits nil optionals.
struct WireNull: Codable, Sendable {
  init() {}
  init(from decoder: Decoder) throws {
    guard try decoder.singleValueContainer().decodeNil() else { throw FoxClientError.invalidFrame }
  }
  func encode(to encoder: Encoder) throws {
    var container = encoder.singleValueContainer()
    try container.encodeNil()
  }
}

enum TimelineEvent: Sendable {
  case change(ChatUpdate)
  case stale(Bool)
}
package struct WorkspaceProviderConfiguration: Decodable, Sendable {
  package let providers: [Provider]
  package let settings: WorkspaceLaunchSettings?
}

package struct WorkspaceLaunchSettings: Decodable, Sendable {
  package struct Instance: Decodable, Sendable {
    struct Variable: Decodable, Sendable {
      let isLiteral: Bool
      private enum CodingKeys: CodingKey { case value }
      init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        isLiteral = (try? values.decode(String.self, forKey: .value)) != nil
      }
    }

    struct Configuration: Decodable, Sendable {
      let binaryPath, commandPath, setupMode, vendor, serverUrl, authMethod, source: String?
      let commandArgs: [String]?
    }

    let environment: [Variable]?
    let config: Configuration?

    package func permits(_ agent: NativeAgent, installed: Bool?) -> Bool {
      guard environment?.allSatisfy(\.isLiteral) != false else { return false }
      if agent == .claude && config?.vendor != nil { return false }
      if agent == .codex && config?.setupMode == "managed" { return false }
      if agent == .opencode && config?.serverUrl?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false {
        return false
      }
      if agent == .antigravity, let auth = config?.authMethod, auth != "oauth-personal" { return false }
      if agent == .deepseek {
        let executable = config?.commandPath?.split(whereSeparator: { $0 == "/" || $0 == "\\" }).last?
          .trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let args = Array((config?.commandArgs ?? []).prefix { $0 != "--" })
        let usesACP = args.first == "acp" || args.contains("--profile=acp")
          || zip(args, args.dropFirst()).contains { $0 == "--profile" && $1 == "acp" }
        guard config?.source == "local", let executable, ["dsh", "dsh.cmd", "dsh.exe"].contains(executable),
          usesACP else { return false }
      }
      let command = (agent == .deepseek ? config?.commandPath : config?.binaryPath)?
        .trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
      guard installed == false, !command.isEmpty else { return true }
      switch agent {
      case .deepseek: return ["dsh", "deepseek"].contains(command)
      case .antigravity: return ["agy", "antigravity"].contains(command)
      default: return command == agent.rawValue
      }
    }
  }

  package let terminalCommandMarks: Bool?
  package let providerInstances: [String: Instance]?
  package struct ProjectOverride: Decodable, Sendable {
    package let defaultModelSelection: FoxModel?
    package let setsDefaultModel: Bool

    private enum CodingKeys: CodingKey { case defaultModelSelection }

    package init(from decoder: Decoder) throws {
      let values = try decoder.container(keyedBy: CodingKeys.self)
      setsDefaultModel = values.contains(.defaultModelSelection)
      defaultModelSelection = try values.decodeIfPresent(FoxModel.self, forKey: .defaultModelSelection)
    }
  }

  package let defaultModelSelection: FoxModel?
  package let projectSettingsFolded: Bool?
  package let projectSettingsOverrides: [String: ProjectOverride]?

  package func model(for project: Project) -> FoxModel? {
    if let local = projectSettingsOverrides?[ComputerID.local(project.id)], local.setsDefaultModel {
      return local.defaultModelSelection
    }
    return (projectSettingsFolded == true ? nil : project.defaultModelSelection) ?? defaultModelSelection
  }
}

package struct WorkspaceCapabilities: Decodable, Sendable {
  package let commandOutputStreaming: Bool?
  package let serverBrowser: Bool?
  private let nativeTerminalAgents: [String]?
  package let dshInstalled: Bool?
  package let threadContinueInTerminal: Bool?
  package let queueJoin, savedPrompts, resultHome, scheduledTaskWhenAsleep, scheduledTaskCheckChoice, samplePlan, sideChats, threadPullRequestWatch: Bool?
  package var terminalAgents: Set<NativeAgent> {
    Set((nativeTerminalAgents ?? []).compactMap(NativeAgent.init(rawValue:)))
  }
  package var hasAgentInventory: Bool { nativeTerminalAgents != nil }
}

struct TerminalCloseInput: Encodable {
  let threadId, terminalId: String
  let deleteHistory = true

  init(_ ref: TerminalRef) {
    threadId = ref.chatID
    terminalId = ref.terminalID
  }
}

enum Feed: Sendable {
  case decoded(String, any Encodable & Sendable, reconnect: Bool, AsyncThrowingStream<Data, Error>.Continuation)
  case commandOutput(String, String, AsyncThrowingStream<CommandOutputFrame, Error>.Continuation)
  case timeline(String, AsyncThrowingStream<TimelineEvent, Error>.Continuation)
  case terminals(AsyncThrowingStream<[TerminalInfo], Error>.Continuation)
  case shell(AsyncThrowingStream<ShellState, Error>.Continuation)
  case chat(String, AsyncThrowingStream<ChatUpdate, Error>.Continuation)
  case terminal(TerminalRef, TerminalSize, TerminalSink)

  func finish(_ error: Error?) {
    switch self {
    case .decoded(_, _, _, let c): c.finish(throwing: error)
    case .commandOutput(_, _, let c): c.finish(throwing: error)
    case .terminals(let c): c.finish(throwing: error)
    case .shell(let c): c.finish(throwing: error)
    case .timeline(_, let c): c.finish(throwing: error)
    case .chat(_, let c): c.finish(throwing: error)
    case .terminal(_, _, let c): c.finish(throwing: error)
    }
  }
}

extension ComputerRouter {
  func registerProject(_ id: String, title: String, path: String, commandID: String, createRoot: Bool?) async throws -> Data {
    struct Input: Encodable {
      let type = "project.create"
      let commandId, projectId, title, workspaceRoot: String
      let createWorkspaceRootIfMissing: Bool?
      let defaultModelSelection: WireNull?
    }
    return try await response(Wire.mutate, Input(commandId: commandID, projectId: id, title: title,
      workspaceRoot: path, createWorkspaceRootIfMissing: createRoot,
      defaultModelSelection: createRoot == true ? WireNull() : nil))
  }

  func dispatch(_ command: FoxCommand) async throws {
    let key = UUID().uuidString
    switch command {
    case .firstMessage(let input):
      try await call("orchestration.launchThread", input)
    case .newChat(let project, let id, let title):
      try await call(
        Wire.dispatch,
        WireCreate(
          type: Wire.threadCreate, commandId: key, threadId: id, projectId: project, title: title,
          createdBy: "user", creationSource: "web", modelSelection: model,
          runtimeMode: "approval-required", interactionMode: "default", branch: WireNull(),
          worktreePath: WireNull()))
    case .newProject(let id, let title, let path, let commandID, let createRoot):
      _ = try await registerProject(id, title: title, path: path, commandID: commandID ?? key, createRoot: createRoot)
    case .selectModel(let id, let selection):
      struct Selection: Encodable {
        let type = Wire.threadModelSelectionSet
        let commandId, threadId: String
        let modelSelection: FoxModel
      }
      try await call(
        Wire.dispatch, Selection(commandId: key, threadId: id, modelSelection: selection))
    case .approve(let id, let request, let decision, let feedback):
      try await call(
        Wire.dispatch,
        WireAnswer(
          type: Wire.runtimeRequestRespond, commandId: key, threadId: id, requestId: request,
          answers: nil, decision: decision, feedback: feedback))
    case .changeQueued(let id, let run, let action):
      try await call(Wire.dispatch, ["type": "queued-run." + action.rawValue, "commandId": key, "threadId": id, "runId": run])
    case .editQueued(let id, let run, let text, let expected, let files, let baseline):
      try await call(Wire.dispatch, WireQueuedEdit(threadId: id, commandId: key, runId: run, text: text,
        expectedText: expected, attachments: files, expectedAttachments: baseline))
    case .resumeQueue(let id):
      try await call(Wire.dispatch, ["type": "queue.resume", "commandId": key, "threadId": id])
    case .moveQueued(let id, let run, let before):
      try await call(Wire.dispatch, ["type": .string("queued-run.reorder"), "commandId": .string(key), "threadId": .string(id), "runId": .string(run),
        "beforeRunId": before.map(JSONValue.string) ?? .null] as [String: JSONValue])
    case .joinQueued(let id, let runs):
      try await call(Wire.dispatch, ["type": .string("queued-runs.join"), "commandId": .string(key), "threadId": .string(id),
        "runIds": .array(runs.map(JSONValue.string))] as [String: JSONValue])
    case .splitQueued(let id, let run):
      try await call(Wire.dispatch, ["type": "queued-run.split", "commandId": key, "threadId": id, "runId": run])
    case .steerQueued(let id, let run, let target):
      try await call(
        Wire.dispatch,
        [
          "type": Wire.queuedMessagePromoteToSteer, "threadId": id, "commandId": key,
          "queuedRunId": run, "targetRunId": target,
        ])
    case .delete(let id):
      try await call(
        Wire.dispatch, WireAction(type: Wire.threadDelete, commandId: key, threadId: id))
    case .markRead(let id, let read):
      var fields = [
        "type": read ? Wire.threadVisit : Wire.threadMarkUnread, "commandId": key, "threadId": id,
      ]
      if read {
        fields["visitedAt"] = Date().ISO8601Format(
          Date.ISO8601FormatStyle(includingFractionalSeconds: true))
      }
      try await call(Wire.dispatch, fields)
    case .undo(let id, let scope, let checkpoint):
      struct Rollback: Encodable {
        let type = Wire.checkpointRollback
        let commandId, threadId, scopeId, checkpointId: String
        let restoreFiles = true
      }
      try await call(
        Wire.dispatch,
        Rollback(commandId: key, threadId: id, scopeId: scope, checkpointId: checkpoint))
    case .openTerminal(let ref, let cwd, let size, let selection, let worktree, let startIn, let retry, let projectRoot):
      var env: [String: String] = [:]
      env["T3CODE_PROJECT_ROOT"] = projectRoot
      env["T3CODE_WORKTREE_PATH"] = worktree.flatMap { $0.isEmpty ? nil : $0 }
      struct Open: Encodable {
        let threadId, terminalId, cwd: String
        let cols, rows: Int
        let nativeAgentAction: String?
        let nativeModelSelection: FoxModel?
        let worktreePath: String?
        let startIn: String?
        let env: [String: String]?
      }
      try await call(
        Wire.open,
        Open(
          threadId: ref.chatID, terminalId: ref.terminalID, cwd: cwd, cols: size.cols,
          rows: size.rows, nativeAgentAction: ref.agent == nil ? nil : (retry ? "retry" : "start"),
          nativeModelSelection: selection, worktreePath: worktree, startIn: startIn, env: env.isEmpty ? nil : env))
    case .closeTerminal(let ref):
      try await call(Wire.close, TerminalCloseInput(ref))
    case .interruptedTerminalCommand(let ref, let action):
      try await call("terminal.interruptedCommand", [
        "threadId": ref.chatID, "terminalId": ref.terminalID, "action": action.rawValue,
      ])
    case .renameTerminal(let ref, let name):
      try await call("terminal.rename", [
        "threadId": Optional(ref.chatID), "terminalId": Optional(ref.terminalID), "name": name,
      ])
    case .message(let id, let text):
      try await dispatch(.deliver(id, text: text))
    case .implementPlan(let id, let plan, let markdown):
      let message = WireSend(type: Wire.messageDispatch, commandId: key, threadId: id, createdBy: "user",
        creationSource: "web", messageId: UUID().uuidString, text: "PLEASE IMPLEMENT THIS PLAN:\n" + markdown,
        attachments: [], dispatchMode: Delivery.immediate.wire, freshContext: nil, manualContinuationOfRunId: nil, context: nil)
      try await call(Wire.dispatch, PlanImplementationMessage(message: message, planId: plan))
    case .deliver(let id, let text, let attachments, let mode, let freshContext, let context):
      try await call(
        Wire.dispatch,
        WireSend(
          type: Wire.messageDispatch, commandId: key, threadId: id, createdBy: "user",
          creationSource: "web", messageId: UUID().uuidString, text: text, attachments: attachments,
          dispatchMode: mode.wire, freshContext: freshContext, manualContinuationOfRunId: nil, context: context))
    case .resume(let id, let run):
      try await call(
        Wire.dispatch,
        WireSend(
          type: Wire.messageDispatch, commandId: key, threadId: id, createdBy: "user",
          creationSource: "web", messageId: UUID().uuidString, text: "", attachments: [],
          dispatchMode: Delivery.immediate.wire, freshContext: nil, manualContinuationOfRunId: run, context: nil))
    case .dismissQuestion(let id, let request):
      try await call(Wire.dispatch, ["type": "thread.user-input.dismiss", "threadId": id,
        "commandId": key, "requestId": request])
    case .answer(let id, let request, let answers):
      try await dispatch(
        .respond(id, requestID: request, answers: answers.mapValues(QuestionAnswer.text)))
    case .respondWithFiles(let id, let request, let answers, let files):
      try await call(
        Wire.dispatch,
        WireAnswer(
          type: Wire.runtimeRequestRespond, commandId: key, threadId: id, requestId: request,
          answers: answers, attachmentsByQuestionId: files, decision: nil, feedback: nil))
    case .respond(let id, let request, let answers):
      try await call(
        Wire.dispatch,
        WireAnswer(
          type: Wire.runtimeRequestRespond, commandId: key, threadId: id, requestId: request,
          answers: answers, decision: nil, feedback: nil))
    case .rename(let id, let title):
      try await call(
        Wire.dispatch,
        WireRename(type: Wire.threadMetadataUpdate, commandId: key, threadId: id, title: title))
    case .archive(let id):
      try await call(
        Wire.dispatch, WireAction(type: Wire.threadArchive, commandId: key, threadId: id))
    case .unarchive(let id):
      try await call(
        Wire.dispatch, WireAction(type: Wire.threadUnarchive, commandId: key, threadId: id))
    case .stop(let id):
      try await call(Wire.dispatch, WireAction(type: Wire.threadStop, commandId: key, threadId: id))
    }
  }
}

struct TerminalChange: Decodable {
  let type: String
  let terminals: [TerminalInfo]?
  let terminal: TerminalInfo?
  let threadId, terminalId: String?
}
struct ResultFrame<Value: Decodable>: Decodable {
  struct Exit: Decodable { let value: Value }
  let exit: Exit
}
extension RemoteServer {
  public func terminals() -> AsyncThrowingStream<[TerminalInfo], Error> {
    let lists = AsyncThrowingStream(bufferingPolicy: .bufferingNewest(1)) { c in
      Task { [link] in await link.subscribe(.terminals(c)) }
    }
    guard let computer = link.computer else { return lists }
    return markedStream(lists) { $0.map { $0.marked(computer) } }
  }
  public func providers() async throws -> [Provider] {
    try await workspaceProviderConfiguration().providers
  }
  package func workspaceProviderConfiguration() async throws -> WorkspaceProviderConfiguration {
    try await read(Wire.config, [String: String]())
  }
  public func turnItem(_ chat: ChatID, id: String) async throws -> ChatMessage? {
    struct Detail: Decodable { let item: WireItem? }
    let data = try await link.response(Wire.turnItem, ["threadId": chat, "itemId": id])
    let item = try JSONDecoder().decode(ResultFrame<Detail>.self, from: data).exit.value.item
    guard item?.id == id else { return nil }
    return item?.row
  }
  public func folders(_ partialPath: String) async throws -> [ServerFolder] {
    try await browseFolders(partialPath).entries
  }

  package func browseFolders(_ partialPath: String) async throws -> ServerFolders {
    try await read(Wire.browse, ["partialPath": partialPath])
  }
}

extension RemoteServer: ServerFolderReader {}

struct PlanImplementationMessage: Encodable, Sendable {
  let message: WireSend
  let planId: String
  private enum CodingKeys: String, CodingKey { case sourcePlanRef }
  private struct Reference: Encodable { let threadId, planId: String }

  func encode(to encoder: Encoder) throws {
    try message.encode(to: encoder)
    var values = encoder.container(keyedBy: CodingKeys.self)
    try values.encode(Reference(threadId: message.threadId, planId: planId), forKey: .sourcePlanRef)
  }
}
