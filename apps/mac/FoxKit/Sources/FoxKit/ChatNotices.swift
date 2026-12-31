import Foundation

struct LimitRecovery: Codable, Sendable, Equatable {
  let runId, resetAt: String
  let autoResume: Bool
}

/// A chat that stopped because its agent is used up.
package struct ChatLimit: Codable, Sendable, Equatable {
  package let runID: String
  /// When the agent works again, as far as its maker says so.
  package let resetsAt: Date?
  /// When Fox tries again after "Wait", as the computer wrote it.
  package let retryTime: String
  package let waiting: Bool
  package var retryAt: Date { date(retryTime) }

  package init(runID: String, resetsAt: Date?, retryTime: String, waiting: Bool) {
    self.runID = runID
    self.resetsAt = resetsAt
    self.retryTime = retryTime
    self.waiting = waiting
  }
}

package struct ChatHandoff: Codable, Sendable, Equatable {
  package let state, handoffId, environmentId, label: String
  package let threadId, lastError: String?

  package init(state: String, handoffId: String, environmentId: String, label: String,
    threadId: String? = nil, lastError: String? = nil) {
    self.state = state
    self.handoffId = handoffId
    self.environmentId = environmentId
    self.label = label
    self.threadId = threadId
    self.lastError = lastError
  }

  /// This copy takes no more messages.
  package var closesChat: Bool { state == "departing" || state == "departed" }
}

package struct GuestShare: Codable, Sendable, Equatable {
  package struct Message: Codable, Sendable, Equatable {
    package let id, text, status: String
    package let attachments: [Attachment]?

    package init(id: String, text: String, status: String = "pending", attachments: [Attachment]? = nil) {
      self.id = id
      self.text = text
      self.status = status
      self.attachments = attachments
    }
  }
  package let id, expiresAt: String
  package let guestName: String?
  package let messages: [Message]
  package var expires: Date { date(expiresAt) }
  package var pending: [Message] { messages.filter { $0.status == "pending" } }

  package init(id: String, expiresAt: String, guestName: String? = nil, messages: [Message] = []) {
    self.id = id
    self.expiresAt = expiresAt
    self.guestName = guestName
    self.messages = messages
  }
}

package struct ChatClash: Codable, Sendable, Equatable {
  package struct Side: Codable, Sendable, Equatable {
    package let threadIds: [String]
    package let title, path, before, after: String

    package init(threadIds: [String], title: String, path: String, before: String, after: String) {
      self.threadIds = threadIds
      self.title = title
      self.path = path
      self.before = before
      self.after = after
    }
    package var patch: String {
      guard let lines = linePatch(before, after) else { return "" }
      let rows = lines.split(separator: "\n", omittingEmptySubsequences: false)
      let old = rows.count { !$0.hasPrefix("+") }
      let new = rows.count { !$0.hasPrefix("-") }
      return "@@ -1,\(old) +1,\(new) @@\n" + lines
    }
  }
  package let id, symbol, path: String
  package let left, right: Side

  package init(id: String, symbol: String, path: String, left: Side, right: Side) {
    self.id = id
    self.symbol = symbol
    self.path = path
    self.left = left
    self.right = right
  }

  package func other(than chat: String) -> Side? {
    let local = ComputerID.local(chat)
    return left.threadIds.contains(local) ? right : right.threadIds.contains(local) ? left : nil
  }
}

/// What the line above the message box asks a computer to do.
package protocol ChatNoticeServer: Sendable {
  func setLimitWait(_ chat: String, limit: ChatLimit, waits: Bool) async throws
  func continueAfterLimit(_ chat: String, run: String, with model: FoxModel) async throws
  func guestShare(_ chat: String) async throws -> GuestShare?
  func stopGuestShare(_ chat: String, share: String) async throws
  func answerGuest(_ chat: String, message: String, send: Bool) async throws
  func clashes() -> AsyncThrowingStream<[ChatClash], Error>
  func tellClash(_ id: String) async throws
  func cancelHandoff(_ chat: String, handoff: String) async throws
}

extension WireThread {
  var limit: ChatLimit? {
    guard status == "failed", lastErrorClass == "usage_limit", pendingRuntimeRequest == nil,
      settledOverride != "settled", let run = latestRunId else { return nil }
    let stopped = date(latestRunCompletedAt ?? updatedAt)
    func later(_ text: String?) -> String? { text.flatMap { date($0) > stopped ? $0 : nil } }
    let recovery = limitRecovery?.runId == run ? limitRecovery : nil
    let reset = later(usageLimitResetAt)
    let retry = reset ?? later(recovery?.resetAt)
      ?? stopped.addingTimeInterval(120).formatted(Date.ISO8601FormatStyle(includingFractionalSeconds: true))
    return ChatLimit(runID: run, resetsAt: reset.map(date), retryTime: retry,
      waiting: recovery?.autoResume == true)
  }
}

extension Provider {
  package func usedUp(_ model: String, at now: Date) -> Bool {
    let windows = usageLimits?.windows ?? []
    let plan = driver == "claudeAgent" && windows.contains { $0.id == "five_hour" || $0.id == "seven_day" }
    return windows.contains { window in
      window.usedPercent >= 100 && window.overageAllowed != true && !(plan && window.id == "monthly_spend")
        && window.modelIds?.contains(model) != false
        && window.resetsAt.map { date($0) == .distantPast || date($0) > now } != false
    }
  }

  /// The agents that can take over a chat whose agent is used up, the strongest first.
  package static func continuations(_ providers: [Provider], after source: String, permission: String?,
    interaction: String?, now: Date = .now) -> [(name: String, model: FoxModel)] {
    let account = providers.first { $0.instanceId == source }?.usageLimits?.credentialFingerprint
    let ranked = providers.enumerated().compactMap { index, provider -> (Int, Int, String, FoxModel)? in
      guard provider.instanceId != source, provider.enabled != false, provider.installed != false,
        provider.status == "ready", provider.auth?.status == "authenticated", provider.availability != "unavailable",
        permission == nil || permission == "full-access"
          || provider.supportedRuntimeModes?.contains(permission ?? "") == true,
        interaction != "plan" || provider.showInteractionModeToggle == true,
        provider.usageLimits?.zeroSpendCap != true,
        account == nil || provider.usageLimits?.credentialFingerprint != account else { return nil }
      let models = provider.models.filter {
        $0.isCustom != true && $0.isLegacy != true && !provider.usedUp($0.slug, at: now)
      }
      let sol = provider.driver == "codex" ? models.filter {
        $0.slug.range(of: #"^gpt-[\d.]+-sol$"#, options: .regularExpression) != nil
      }.max { $0.slug.compare($1.slug, options: .numeric) == .orderedAscending } : nil
      let strong = models.filter {
        $0.slug.range(of: #"(?:^|[-/])(mini|nano|lite|flash|haiku|luna)(?:[-.]|$)"#,
          options: [.regularExpression, .caseInsensitive]) == nil
      }
      guard let model = sol ?? strong.first(where: { $0.badge == "new" }) ?? strong.first(where: { $0.isDefault == true })
        ?? strong.first ?? models.first(where: { $0.isDefault == true }) ?? models.first else { return nil }
      let rank = sol != nil ? 0 : strong.contains(model) ? (model.badge == "new" ? 1 : 2) : 3
      return (rank, index, provider.displayName ?? provider.instanceId,
        FoxModel(instanceId: provider.instanceId, model: model.slug))
    }
    return ranked.sorted { ($0.0, $0.1) < ($1.0, $1.1) }.map { ($0.2, $0.3) }
  }
}

extension RemoteServer: ChatNoticeServer {
  package func setLimitWait(_ chat: String, limit: ChatLimit, waits: Bool) async throws {
    struct Input: Encodable {
      struct Recovery: Encodable {
        let runId, resetAt: String
        let autoResume: Bool
      }
      let type = Wire.threadMetadataUpdate
      let commandId = UUID().uuidString
      let threadId: String
      let limitRecovery: Recovery
    }
    try await link.call(Wire.dispatch, Input(threadId: chat,
      limitRecovery: .init(runId: limit.runID, resetAt: limit.retryTime, autoResume: waits)))
  }

  package func continueAfterLimit(_ chat: String, run: String, with model: FoxModel) async throws {
    try await link.call(Wire.dispatch, LimitContinuation(chat: chat, run: run, model: model))
  }

  package func guestShare(_ chat: String) async throws -> GuestShare? {
    struct Input: Encodable {
      let threadId: String
      let fields = [String]()
    }
    struct Result: Decodable, Sendable {
      struct Thread: Decodable { let guestShare: GuestShare? }
      let thread: Thread
    }
    let result: Result = try await read("orchestration.getThreadProjection", Input(threadId: chat))
    return result.thread.guestShare
  }

  package func stopGuestShare(_ chat: String, share: String) async throws {
    try await link.call(Wire.dispatch, ["type": "thread.guest-share.close", "commandId": UUID().uuidString,
      "threadId": chat, "shareId": share])
  }

  package func answerGuest(_ chat: String, message: String, send: Bool) async throws {
    let id = UUID().uuidString
    guard send else {
      try await link.call(Wire.dispatch, ["type": "thread.guest-message.dismiss", "commandId": id,
        "threadId": chat, "guestMessageId": message])
      return
    }
    struct Input: Encodable {
      let type = Wire.messageDispatch
      let commandId, messageId, threadId, guestMessageId: String
      let text = ""
      let attachments = [String]()
      let dispatchMode = ["type": "queue_after_active"]
      let createdBy = "user"
      let creationSource = "web"
    }
    try await link.call(Wire.dispatch, Input(commandId: id, messageId: id, threadId: chat, guestMessageId: message))
  }

  package func clashes() -> AsyncThrowingStream<[ChatClash], Error> {
    struct List: Decodable { let clashes: [ChatClash]? }
    return decodedStream("swarm.subscribe", ["clashesOnly": true]) {
      try JSONDecoder().decode(Chunk<List>.self, from: $0).values.map { $0.clashes ?? [] }
    }
  }

  package func tellClash(_ id: String) async throws { try await link.call("swarm.tellClash", ["id": id]) }

  package func cancelHandoff(_ chat: String, handoff: String) async throws {
    try await link.call("threadHandoff.cancel", ["threadId": chat, "handoffId": handoff])
  }
}

struct LimitContinuation: Encodable, Sendable {
  static let prompt = "Continue the unfinished task. Check the current state before acting. Do not repeat commands that already ran or assume an interrupted command made no changes."
  let type = Wire.messageDispatch
  let commandId = UUID().uuidString
  let messageId = UUID().uuidString
  let threadId, manualContinuationOfRunId: String
  let modelSelection: FoxModel
  let text = Self.prompt
  let attachments = [String]()
  let dispatchMode = Delivery.immediate.wire
  let createdBy = "user"
  let creationSource = "web"

  init(chat: String, run: String, model: FoxModel) {
    threadId = chat
    manualContinuationOfRunId = run
    modelSelection = model
  }
}
