import Foundation

struct WireChatPlans: Decodable {
  private struct Item: Decodable {
    let id: String?
    let planId: String?
  }
  private struct Snapshot: Decodable { let turnItems: [Item] }
  private struct Event: Decodable {
    let type: String
    let item: Item?
    enum CodingKeys: String, CodingKey { case type, payload }

    init(from decoder: Decoder) throws {
      let values = try decoder.container(keyedBy: CodingKeys.self)
      type = try values.decode(String.self, forKey: .type)
      item = type == "turn-item.updated" ? try values.decode(Item.self, forKey: .payload) : nil
    }
  }

  private enum CodingKeys: String, CodingKey { case projection, event }
  let chat: WireChat
  let planIDs: [String: String]

  init(from decoder: Decoder) throws {
    chat = try WireChat(from: decoder)
    let values = try decoder.container(keyedBy: CodingKeys.self)
    let items = try values.decodeIfPresent(Snapshot.self, forKey: .projection)?.turnItems
      ?? values.decodeIfPresent(Event.self, forKey: .event)?.item.map { [$0] } ?? []
    var ids: [String: String] = [:]
    for item in items {
      if let id = item.id, let plan = item.planId { ids[id] = plan }
    }
    planIDs = ids
  }
}

struct WireEvent: Codable, Sendable {
  enum Keys: CodingKey { case type, payload }
  let type: String
  let message: WireMessage?
  let item: WireItem?
  let run: WireRun?
  let removed: String?
  let request: WireRuntimeRequest?
  let providerTurn: WireProviderTurn?
  let plan: WirePlan?
  private struct Removal: Codable { let messageId: String }
  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: Keys.self)
    type = try c.decode(String.self, forKey: .type)
    plan = type == "plan.updated" ? try c.decode(WirePlan.self, forKey: .payload) : nil
    message = type == "message.updated" ? try c.decode(WireMessage.self, forKey: .payload) : nil
    item = type == "turn-item.updated" ? try c.decode(WireItem.self, forKey: .payload) : nil
    run = type == "run.updated" ? try c.decode(WireRun.self, forKey: .payload) : nil
    request = type == "runtime-request.updated"
      ? try c.decode(WireRuntimeRequest.self, forKey: .payload) : nil
    providerTurn = type == "provider-turn.updated"
      ? try c.decode(WireProviderTurn.self, forKey: .payload) : nil
    removed =
      type == "imported-message.removed"
      ? try c.decode(Removal.self, forKey: .payload).messageId : nil
  }
  func encode(to encoder: Encoder) throws {
    var c = encoder.container(keyedBy: Keys.self)
    try c.encode(type, forKey: .type)
    try c.encodeIfPresent(run, forKey: .payload)
    try c.encodeIfPresent(message, forKey: .payload)
    try c.encodeIfPresent(item, forKey: .payload)
    try c.encodeIfPresent(request, forKey: .payload)
    try c.encodeIfPresent(providerTurn, forKey: .payload)
    try c.encodeIfPresent(plan, forKey: .payload)
    if let removed { try c.encode(Removal(messageId: removed), forKey: .payload) }
  }
}

func date(_ text: String) -> Date {
  (try? Date(text, strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: true)))
    ?? (try? Date(text, strategy: .iso8601)) ?? .distantPast
}

func linePatch(_ oldStr: String, _ newStr: String) -> String? {
  guard oldStr != newStr else { return nil }
  // Trim common edges in linear time. A replacement may contain unchanged interior lines.
  func lines(_ text: String) -> [Substring] {
    if text.isEmpty { return [] }
    var result = text.split(separator: "\n", omittingEmptySubsequences: false)
    if result.last == "" { result.removeLast() }
    return result
  }
  let a = lines(oldStr)
  let b = lines(newStr)
  var start = 0
  while start < min(a.count, b.count), a[start] == b[start] { start += 1 }
  var end = 0
  while end < min(a.count, b.count) - start, a[a.count - end - 1] == b[b.count - end - 1] {
    end += 1
  }
  var result = a[..<start].suffix(3).map { " " + $0 }
  result += a[start..<(a.count - end)].map { "-" + $0 }
  result += b[start..<(b.count - end)].map { "+" + $0 }
  result += a.suffix(end).prefix(3).map { " " + $0 }
  if oldStr.hasSuffix("\n") != newStr.hasSuffix("\n") {
    result.append(newStr.hasSuffix("\n") ? "+ Final newline" : "- Final newline")
  }
  return result.joined(separator: "\n")
}

extension WireMessage {
  var row: ChatMessage {
    ChatMessage(
      id: id, role: .init(rawValue: role) ?? .system, text: text, createdAt: date(createdAt),
      streaming: streaming, runID: runId, state: streaming ? .running : .completed,
      attachments: attachments ?? [], scheduledTaskID: scheduledTaskId)
  }
}
extension WireItem {
  var isWorkspacePreparation: Bool {
    if type == "command_execution", case .string("Preparing workspace") = input { return true }
    guard status == "cancelled" else { return false }
    return type == "run_interrupt_request" || type == "run_interrupt_result"
      || (type == "error" && failureField("code") == Wire.workspacePreparationFailure)
  }

  var withdrawnReplyID: String? {
    guard type == "assistant_message", status == "cancelled", text == "",
      textOmitted != true, attachments?.isEmpty != false
    else { return nil }
    return messageId
  }

  private func failureField(_ key: String) -> String? {
    guard case .object(let fields) = failure, case .string(let value) = fields[key] else {
      return nil
    }
    return value
  }

  private var toolPath: String? {
    guard case .object(let arguments) = input else { return nil }
    for key in ["file_path", "path", "filePath"] {
      if case .string(let path) = arguments[key] { return path }
    }
    return nil
  }

  private var errorTitle: String {
    let limit = failureField("class") == "usage_limit"
    let standard = limit ? "Usage limit reached" : "Provider error"
    guard let retry else {
      if limit { return standard }
      let name = title?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
      return name.isEmpty ? standard : name
    }
    let count = retry.maxAttempts.map { "\(retry.attempt)/\($0)" } ?? String(retry.attempt)
    let tries = retry.attempt == 1 ? "retry" : "retries"
    switch status {
    case "running": return "Retrying provider (\(count))"
    case "completed": return "Provider recovered (\(count) \(tries))"
    case "failed": return "\(standard) after \(count) \(tries)"
    default: return "Provider retry stopped (\(count))"
    }
  }

  private var compactionTitle: String {
    switch status {
    case "failed": return "Context compaction failed"
    case "cancelled", "interrupted": return "Context compaction stopped"
    case "pending", "running", "waiting": return "Compacting context"
    default:
      if let beforeTokenCount, let afterTokenCount {
        return
          "Context compacted \(beforeTokenCount.formatted()) → \(afterTokenCount.formatted()) tokens"
      }
      return "Context compacted"
    }
  }

  private var patch: String? {
    if let diffStr, !diffStr.isEmpty { return diffStr }
    guard let oldStr, let newStr else { return nil }
    return linePatch(oldStr, newStr)
  }

  var row: ChatMessage? {
    guard let id else { return nil }
    let time = date(startedAt ?? updatedAt ?? "")
    var row = ChatMessage(
      id: id, role: .tool, text: title ?? toolName ?? type ?? "", createdAt: time,
      streaming: streaming ?? false, requestID: requestId, runID: runId,
      state: RowState(rawValue: status ?? "") ?? .idle)
    if isWorkspacePreparation {
      guard let deferredWork else { return nil }
      return ChatMessage(
        id: id, role: .system,
        text: deferredWork.itemCount == 1 ? "1 step" : "\(deferredWork.itemCount) steps",
        createdAt: time, runID: runId, state: row.state)
    }
    switch type {
    case "reasoning":
      row.text = text ?? ""
      row.detail = .thinking
    case "proposed_plan":
      row = ChatMessage(
        id: id, role: .assistant, text: "## Proposed plan\n\n" + (markdown ?? ""),
        createdAt: time, streaming: streaming ?? false, runID: runId, state: row.state,
        proposedPlan: true)
    case "todo_list":
      guard let steps else { return nil }
      row.planSteps = steps
      row.text = "Plan and tasks"
    case "command_execution":
      row.detail = .tool(input: input?.display, output: output?.display, exitCode: exitCode)
    case "dynamic_tool":
      if row.state == .completed, let render = HtmlRenderReference.read(from: output, tool: toolName) {
        return ChatMessage(id: id, role: .assistant, text: "", createdAt: time,
          runID: runId, state: row.state, htmlRender: render)
      }
      let name = toolName ?? title ?? "Tool"
      let verb =
        ["read", "read_file", "fileread", "view_file"].contains(name.lowercased())
        ? "Read" : toolSource?.name ?? "Used"
      row.activityVerb = verb
      row.activitySubject = verb == "Read" ? toolPath ?? title ?? name : title ?? name
      let shown = ComputerStepReader.withoutTyped(self)
      let code = ComputerStepReader.isScript(toolName) ? shown.input?.record?["code"]?.words : nil
      row.detail = .tool(input: code ?? shown.input?.display, output: shown.output?.withoutProtocol.withoutPictures.display, exitCode: nil)
      if FoxTool.id(toolName) != nil, output?.saysFailed() == true { row.resultFailed = true }
      if row.state == .failed || row.resultFailed == true, let words = shown.output?.failureWords() {
        row.detail = .tool(input: code ?? shown.input?.display, output: words, exitCode: nil)
      }
      row.stepPictures = output.map(\.pictures).flatMap { $0 == 0 ? nil : $0 }
    case "file_search", "web_search":
      row.activityVerb = type == "file_search" ? "Searched files" : "Searched the web"
      row.activitySubject = pattern ?? patterns?.joined(separator: ", ") ?? title
      row.detail = .tool(input: row.activitySubject, output: nil, exitCode: nil)
    case "subagent":
      guard raceWorker != true || deferredWork != nil else { return nil }
      let name = title?.replacingOccurrences(
        of: "^Subagent:\\s*", with: "", options: [.regularExpression, .caseInsensitive])
      row.activityVerb = "Subagent"
      if let name, name.hasPrefix("/root/") {
        row.activitySubject =
          (name as NSString).lastPathComponent
          .replacingOccurrences(of: "_", with: " ").capitalized
      } else {
        row.activitySubject = name
      }
      row.detail = .tool(input: prompt, output: result ?? progress, exitCode: nil)
      row.targetChatID = childThreadId
      row.activityDriver = driver
    case "file_change":
      row = ChatMessage(
        id: id, role: .diff, text: diffStr ?? fileName ?? "", createdAt: time, runID: runId,
        state: row.state, detail: .diff(path: fileName ?? (changes?.count == 1 ? changes?.first?.path : nil) ?? "", patch: patch))
      let operation = changes.flatMap { $0.isEmpty ? nil : $0.count == 1 ? $0[0].operation : "" } ?? self.operation
      row.changedFiles = changes.flatMap { $0.count > 1 ? $0.compactMap(\.path) : nil }
      row.createdFile = operation.map { ["create", "add", "added"].contains($0) }
    case "error", "handoff", "handoff_request", "compaction", "run_interrupt_result",
      "notification", "system_notice", "fork", "thread_created":
      let body: String?
      switch type {
      case "error":
        row.text = errorTitle
        body = failureField("message")
        row.failureClass = failureField("class")
        row.retryAt = failureField("resetAt").map(date)
        row.verificationURL = failureField("verificationUrl")
        row.localBaseRef = failureField("localBaseRef")
        row.retryPreparation = failureField("code") == Wire.workspacePreparationFailure
      case "handoff":
        if continuedAfterLimit == true, row.state != .failed, let target = toProviderInstanceId {
          row.text = "Continued with " + target
        } else {
          row.text = "Context handoff"
        }
        body = summary
      case "handoff_request":
        row.text = "Move this chat"
        body = failure?.display ?? acceptedLabel ?? label
      case "compaction":
        row.text = compactionTitle
        body = summary
      case "run_interrupt_result":
        row.text = "Run interrupted"
        body = message
      case "notification":
        row.text = summary ?? row.text
        body = detail
      case "system_notice":
        row.text = message ?? row.text
        body = nil
      case "fork":
        row.text = "Chat forked"
        row.targetChatID = targetThreadId
        body = nil
      default:
        row.text = "Chat created"
        row.targetChatID = targetThreadId
        body = nil
      }
      row.detail = .tool(input: nil, output: body, exitCode: nil)
    case "approval_request":
      let choices =
        options ?? [
          .init(decision: .accept, label: "Allow once", warning: nil, scope: nil),
          .init(
            decision: .acceptForSession, label: "Allow for this chat", warning: nil, scope: nil),
          .init(decision: .decline, label: "Decline", warning: nil, scope: nil),
        ]
      let question = prompt ?? title ?? "Allow this action?"
      row = ChatMessage(
        id: id, role: .question, text: question, createdAt: time, options: choices.map(\.label),
        requestID: requestId, runID: runId, state: row.state,
        detail: .approval(
          prompt: question, command: command?.text, choices: choices, decision: decision))
    case "user_input_request":
      let list = (questions ?? []).map { q in
        Question(
          id: q.id, text: q.question,
          choices: q.options.map {
            .init(label: $0.label, value: $0.value ?? $0.label, description: $0.description, preview: $0.preview)
          }, allowsText: q.allowCustomAnswer ?? true, multiple: q.multiSelect ?? false,
          required: q.required, minSelections: q.minSelections, initialAnswer: q.initialAnswer, header: q.header)
      }
      row = ChatMessage(
        id: id, role: .question, text: list.map(\.text).joined(separator: "\n"), createdAt: time,
        options: list.first?.choices.map(\.label) ?? [], requestID: requestId, runID: runId,
        state: row.state, detail: .questions(list))
      row.dismissible = responseMode == "message" ? true : nil
      if let files = questionAnswer?.attachmentsByQuestionId {
        let ids = list.map(\.id)
        let order = ids + files.keys.filter { !ids.contains($0) }.sorted()
        row.attachments = order.flatMap { files[$0] ?? [] }
      }
    default: return nil
    }
    row.requestKind = requestKind
    row.reason = reason
    row.directory = command?.cwd
    row.additions = additions
    row.deletions = deletions
    #if FOX_STORE
      row.outputOmitted = outputOmitted
    #else
      row.outputOmitted = outputOmitted ?? textOmitted
    #endif
    row.isCommand = type == "command_execution"
    row.stepLine = StepLine(self)
    if let completedAt, startedAt != nil {
      row.duration = max(0, date(completedAt).timeIntervalSince(time))
    }
    return row
  }
}

extension WireThread {
  var row: Chat {
    let state: ChatStatus
    let need = need
    switch status {
    case _ where need != nil: state = .needsYou
    case "preparing", "starting", "queued", "running", "waiting": state = .working
    case "completed": state = .done
    default: state = .idle
    }
    let completion =
      (latestRunQuiet == true ? lastResultAt : nil) ?? latestRunCompletedAt
    return Chat(
      id: id, projectID: projectId, title: title, status: state, updatedAt: date(updatedAt),
      parentID: lineage.relationshipToParent == "subagent" ? lineage.parentThreadId : nil,
      sideChatParentID: lineage.sideChat == true ? lineage.parentThreadId : nil,
      model: modelSelection, activeRunID: activeRunId,
      pendingSummary: pendingRuntimeRequest?.summary,
      unread: status != "cancelled" && status != "interrupted" && lastVisitedAt != nil
        && date(completion ?? "") > date(lastVisitedAt ?? ""),
      failed: status == "failed" && pendingRuntimeRequest == nil ? true : nil,
      snoozedUntil: snoozedUntil.map(date),
      settledOverride: settledOverride,
      requestID: pendingRuntimeRequest?.id,
      resultID: latestRunId,
      interrupted: status == "interrupted",
      resultAt: completion.map(date), namedGroup: group, snoozedAt: snoozedAt.map(date),
      latestUserAuthoredMessageAt: (latestUserAuthoredMessageAt ?? latestUserMessageAt).map(date),
      archivedAt: archivedAt.map(date), createdAt: createdAt.map(date),
      monitoring: pendingBackgroundTasks?.contains { $0.kind == "monitor" } == true ? true : nil,
      branch: branch,
      sidebarPullRequests: pullRequests?.filter { $0.source != "stack-dismissed" }
        ?? (linkedPullRequest ?? branchPullRequest).map { [$0] },
      sidebarIssues: issues,
      requestAt: need?.asks == true ? need?.since : nil, visitedAt: lastVisitedAt.map(date),
      readyToMerge: pullRequests?.contains(where: \.readyToMerge), pinnedAt: pinnedAt.map(date),
      pendingRequestKind: pendingRuntimeRequest?.kind, pinOrderKey: pinOrderKey,
      activeOrderKey: activeOrderKey, settledAt: settledAt.map(date),
      unsettledAt: unsettledAt.map(date), worktreePath: worktreePath, limit: limit, handoff: handoff,
      guestMessages: pendingGuestMessageCount.flatMap { $0 > 0 ? $0 : nil }, need: need,
      todoProgress: state == .working ? todoProgress : nil, workflowRun: workflowRun,
      runningHelperCount: [
        runningSubagentCount, pendingBackgroundTasks?.filter { $0.kind == "subagent" }.count,
      ].compactMap { $0 }.max())
  }
}
extension WireProject {
  var row: Project {
    Project(id: id, name: title, path: workspaceRoot, createdAt: createdAt.map(date), updatedAt: updatedAt.map(date),
      pinnedAt: pinnedAt.map(date),
      repositoryKey: repositoryIdentity?.origin?.canonicalKey ?? repositoryIdentity?.canonicalKey,
      repositoryRootPath: repositoryIdentity?.rootPath,
      repositoryDisplayName: repositoryIdentity?.groupDisplayName,
      repositoryName: repositoryIdentity?.name, hasCustomTitle: hasCustomTitle,
      archivedAt: archivedAt.map(date), projectIcon: projectIcon, faviconPath: faviconPath,
      defaultModelSelection: defaultModelSelection, defaultThreadEnvMode: defaultThreadEnvMode,
      scripts: scripts, trackedFolders: trackedFolders,
      gitLabIssueBinding: repositoryIdentity?.gitLabIssueBinding)
  }
}

struct WireRepositoryIdentity: Codable, Sendable {
  struct Origin: Codable, Sendable {
    let canonicalKey: String
    let displayName: String?
    let remoteUrl: String?
  }
  let canonicalKey: String
  let origin: Origin?
  let rootPath: String?
  let displayName: String?
  let name: String?

  struct Locator: Codable, Sendable { let remoteUrl: String }
  let provider: String?
  let locator: Locator?
  let webUrl: String?

  var groupDisplayName: String? {
    if let origin { return origin.displayName ?? origin.canonicalKey }
    return displayName
  }

  var gitLabIssueBinding: GitLabIssueBinding? {
    func address(_ key: String) -> (host: String, scope: String)? {
      let parts = key.lowercased().split(separator: "/", maxSplits: 1)
      guard parts.count == 2 else { return nil }
      let host = parts[0] == "altssh.gitlab.com" ? "gitlab.com" : String(parts[0])
      let scope = String(parts[1])
      return (host, scope.hasSuffix(".git") ? String(scope.dropLast(4)) : scope)
    }
    func httpOrigin(_ value: String?) -> URLComponents? {
      guard let value, let url = URLComponents(string: value),
        let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https",
        let host = url.host?.lowercased() else { return nil }
      var origin = URLComponents()
      origin.scheme = scheme
      origin.host = host
      if url.port != (scheme == "https" ? 443 : 80) { origin.port = url.port }
      return origin
    }
    guard provider == "gitlab", let primary = address(canonicalKey) else { return nil }
    var scopes = [primary.scope]
    if let origin, let upstream = address(origin.canonicalKey), upstream.host == primary.host,
      upstream.scope != primary.scope {
      let originURL = httpOrigin(origin.remoteUrl)
      let primaryURL = httpOrigin(locator?.remoteUrl) ?? httpOrigin(webUrl)
      if originURL == nil || originURL == primaryURL ||
        (primaryURL == nil && originURL?.port == nil && originURL?.host == primary.host) {
        scopes.append(upstream.scope)
      }
    }
    return GitLabIssueBinding(host: primary.host, scopes: scopes)
  }
}

struct Cursor {
  private(set) var hidden: Set<String> = []
  private(set) var rowIDs: [String: Set<String>] = [:]
  private(set) var queued: Set<String> = []
  private(set) var userRows: [String: ChatMessage] = [:]
  private var inputItems: [String: WireItem] = [:]
  private var taskPlans: [String: WirePlan] = [:]
  private var taskItems: [String: WireItem] = [:]
  private var requestCapabilities: [String: WireResponseCapability] = [:]
  private var requests: [String: ChatMessage] = [:]
  private var attempts: [String: String] = [:]
  private var turns: [String: WireProviderTurn] = [:]
  private var usageByAttempt: [String: [String: Int]] = [:]
  private var replies: [String: ChatMessage] = [:]
  private var replyItems: [String: WireItem] = [:]
  private var runRows: [String: WireRun] = [:]
  private var queueMarks: [String: (mayJoin: Bool, records: Int, automatic: Bool)] = [:]
  private var compactPrompts: Set<String> = []
  private var compactions: Set<String> = []
  private var compactStops: [String: String] = [:]
  private var steps = ComputerStepReader()
  private struct TerminalInRun: Hashable { let run: String?; let terminal: String }
  private var entered = [TerminalInRun: (id: String, time: Date, command: String)]()
  private struct TerminalCursor: Hashable { let terminal: String; let cursor: String }
  private var enteredAtCursor = [TerminalCursor: String]()
  private var waitingOn = [String: String]()
  var sequence: Int?
  var log: String?
  init(sequence: Int? = nil, log: String? = nil) {
    self.sequence = sequence
    self.log = log
  }
  var after: Int? { log == nil ? nil : sequence }
  mutating func advance(_ next: Int?) -> Bool {
    guard let next, next > (sequence ?? -1) else { return false }
    sequence = next
    return true
  }
}

struct ShellProjection {
  var cursor = Cursor()
  var state = ShellState()
  var worktrees: [String: String] = [:]
  private var changedRows: [String: Int] = [:]
  func directory(_ id: String) -> String? {
    let project = state.chats.first { $0.id == id }?.projectID
    return worktrees[id] ?? state.projects.first { $0.id == project }?.path
  }
  mutating func mergeOlderSettled(_ page: OlderSettledPage) -> [Chat] {
    var rows = Dictionary(state.chats.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
    return page.threads.compactMap { item in
      if let row = rows[item.id] { return row }
      guard (changedRows[item.id] ?? 0) <= page.snapshotSequence else { return nil }
      let row = item.row
      rows[item.id] = row
      state.chats.append(row)
      worktrees[item.id] = item.worktreePath
      return row
    }
  }

  mutating func apply(_ item: WireShell) -> Bool {
    if item.kind == "synchronized" {
      if let log = item.eventLogId { cursor.log = log }
      _ = cursor.advance(item.throughSequence)
      let changed = state.stale
      state.stale = false
      return changed
    }
    if let s = item.snapshot {
      // Repository identity refreshes carry no chat rows and do not move the replay cursor.
      guard item.resolvedRepositoryIdentityRoots == nil else { return false }
      cursor = Cursor(sequence: s.snapshotSequence, log: s.eventLogId)
      state = ShellState(projects: s.projects.map(\.row), chats: s.threads.map(\.row))
      state.olderSettled = s.olderSettled
      changedRows.removeAll(keepingCapacity: true)
      worktrees.removeAll(keepingCapacity: true)
      for thread in s.threads { worktrees[thread.id] = thread.worktreePath }
    } else {
      guard cursor.advance(item.sequence) else { return false }
      switch item.kind {
      case "thread.updated", "thread.removed":
        guard item.location == "active", let id = item.threadId ?? item.thread?.id else {
          return false
        }
        if state.olderSettled != nil { changedRows[id] = item.sequence }
        worktrees[id] = item.thread?.worktreePath
        if let i = state.chats.firstIndex(where: { $0.id == id }) {
          if let t = item.thread { state.chats[i] = t.row } else { state.chats.remove(at: i) }
        } else if let t = item.thread {
          state.chats.append(t.row)
        }
      case "project.updated", "project.removed":
        guard let id = item.projectId ?? item.project?.id else { return false }
        state.projects.removeAll { $0.id == id }
        if let p = item.project { state.projects.append(p.row) }
      default: return false
      }
    }
    state.snapshotSequence = cursor.sequence
    var children: [String: [String]] = [:]
    for row in state.chats { if let p = row.parentID { children[p, default: []].append(row.id) } }
    state.groups = state.chats.compactMap { row in
      children[row.id].map { ChatGroup(id: row.id, title: row.title, workerIDs: $0) }
    }
    return true
  }
}

extension Cursor {
  mutating func changes(_ item: WireChat, planIDs: [String: String] = [:], emit: (ChatUpdate) -> Void) {
    if let change = apply(item, planIDs: planIDs, remove: emit) { emit(change) }
  }
  mutating func apply(_ item: WireChat, planIDs: [String: String] = [:], remove: (ChatUpdate) -> Void = { _ in }) -> ChatUpdate? {
    if item.kind == "synchronized" {
      if let id = item.eventLogId { log = id }
      return nil
    }
    if let p = item.projection {
      self = Cursor(sequence: item.snapshotSequence)
      queued = Set((p.runs ?? []).filter { $0.status == "queued" }.map(\.userMessageId))
      hidden = Set((p.runs ?? []).filter { $0.status == "rolled_back" }.map(\.id))
      compactions = Set(p.turnItems.filter { $0.type == "compaction" }.compactMap(\.runId))
      for request in p.runtimeRequests ?? [] {
        requestCapabilities[request.id] = request.responseCapability
      }
      for turn in p.providerTurns ?? [] { recordUsage(turn) }
      for run in p.runs ?? [] {
        attempts[run.id] = run.activeAttemptId
        runRows[run.id] = run
      }
      for item in p.turnItems where item.type == "user_message" {
        if let id = item.messageId { inputItems[id] = item }
      }
      for item in p.turnItems where item.type == "assistant_message" {
        if let id = item.messageId { replyItems[id] = item }
      }
      for plan in p.plans ?? [] where plan.kind == "todo_list" { taskPlans[plan.id] = plan }
      for item in p.turnItems where item.type == "todo_list" {
        if let id = item.planId { taskItems[id] = item }
      }
      let withdrawn = Set(p.turnItems.compactMap(\.withdrawnReplyID))
      let messages = p.messages.filter { !withdrawn.contains($0.id) }.compactMap {
        visible(project($0))
      }
      let rows = messages + p.turnItems.compactMap { item in
        let row = project(item)
        return visible(withPlan(row, id: item.planId ?? item.id.flatMap { planIDs[$0] }))
      }
      return .snapshot(rows.sorted { $0.createdAt < $1.createdAt })
    }
    guard advance(item.sequence), let event = item.event else { return nil }
    if let id = event.removed {
      userRows[id] = nil
      inputItems[id] = nil
      replies[id] = nil
      replyItems[id] = nil
      queued.remove(id)
      return .remove(id)
    }
    if let run = event.run {
      let id = run.userMessageId
      runRows[run.id] = run
      if attempts[run.id] != run.activeAttemptId {
        attempts[run.id] = run.activeAttemptId
        updateReplies(run: run.id, emit: remove)
      }
      if run.status == "rolled_back" {
        hidden.insert(run.id)
        queued.remove(id)
        for key in rowIDs.removeValue(forKey: run.id) ?? [] {
          userRows[key] = nil
          inputItems[key] = nil
          replies[key] = nil
          replyItems[key] = nil
          remove(.remove(key))
        }
        return nil
      }
      if run.status == "queued" {
        queued.insert(id)
      } else { queued.remove(id) }
      if var row = userRows[id] {
        row.state = RowState(rawValue: run.status) ?? .completed
        applyRun(run, to: &row)
        userRows[id] = row
        return visible(row).map(ChatUpdate.upsert)
      }
    }
    if let request = event.request {
      let capability = request.responseCapability
      requestCapabilities[request.id] = capability
      guard var row = requests[request.id], row.responseCapability != capability.type
        || row.supportsFeedback != (capability.supportsFeedback == true) else { return nil }
      row.responseCapability = capability.type
      row.supportsFeedback = capability.supportsFeedback == true
      requests[request.id] = row
      return visible(row).map(ChatUpdate.upsert)
    }
    if let turn = event.providerTurn {
      let previousAttempt = turns[turn.id]?.runAttemptId
      recordUsage(turn)
      for (run, attempt) in attempts where attempt == turn.runAttemptId {
        updateReplies(run: run, emit: remove)
      }
      if let previousAttempt, previousAttempt != turn.runAttemptId {
        for (run, attempt) in attempts where attempt == previousAttempt { updateReplies(run: run, emit: remove) }
      }
      return nil
    }
    if let plan = event.plan, plan.kind == "todo_list" {
      taskPlans[plan.id] = plan
      guard let item = taskItems[plan.id] else { return nil }
      let row = project(item, remove: remove)
      return visible(withPlan(row, id: plan.id)).map(ChatUpdate.upsert)
    }
    if let message = event.message { return visible(project(message)).map(ChatUpdate.upsert) }
    if let item = event.item {
      if item.type == "user_message", let id = item.messageId {
        inputItems[id] = item
        guard var row = userRows[id] else { return nil }
        applyInput(item, to: &row)
        userRows[id] = row
        return visible(row).map(ChatUpdate.upsert)
      }
      if let reply = item.withdrawnReplyID {
        if let run = replies.removeValue(forKey: reply)?.runID { rowIDs[run]?.remove(reply) }
        replyItems[reply] = nil
        return .remove(reply)
      }
      if item.type == "assistant_message", let id = item.messageId {
        replyItems[id] = item
        return replies[id].flatMap { visible($0) }.map(ChatUpdate.upsert)
      }
      let planID = item.planId ?? item.id.flatMap { planIDs[$0] }
      if item.type == "todo_list", let planID { taskItems[planID] = item }
      let projected = project(item, remove: remove)
      if let row = visible(withPlan(projected, id: planID)) { return .upsert(row) }
      if let id = item.id, let run = item.runId, rowIDs[run]?.remove(id) != nil {
        return .remove(id)
      }
    }
    return nil
  }

  private func withPlan(_ projected: ChatMessage?, id: String?) -> ChatMessage? {
    guard var row = projected else { return nil }
    if row.proposedPlan == true { row.planID = id }
    if row.planSteps != nil, let id, let plan = taskPlans[id] {
      row.planSteps = plan.steps ?? row.planSteps
      row.taskReportingRunID = plan.reportedByRunId
      row.taskPlanStatus = plan.status
    }
    return row
  }

  private mutating func visible(_ value: ChatMessage?) -> ChatMessage? {
    guard var row = value else { return nil }
    if let request = row.requestID, row.role == .question {
      row.responseCapability = requestCapabilities[request]?.type
      row.supportsFeedback = requestCapabilities[request]?.supportsFeedback == true
      requests[request] = row
    }
    guard let run = row.runID else { return row }
    guard !hidden.contains(run) else { return nil }
    rowIDs[run, default: []].insert(row.id)
    if row.role == .assistant {
      row.assistantPhase = replyItems[row.id]?.phase
      row.projectedItemID = replyItems[row.id]?.id
      row.contextTokens = contextTokens(run)
      replies[row.id] = row
    }
    return row
  }

  private func contextTokens(_ run: String) -> Int? {
    guard let attempt = attempts[run], let counts = usageByAttempt[attempt], !counts.isEmpty else { return nil }
    return counts.values.reduce(0, +)
  }

  private mutating func recordUsage(_ turn: WireProviderTurn) {
    if let previous = turns[turn.id]?.runAttemptId { usageByAttempt[previous]?[turn.id] = nil }
    turns[turn.id] = turn
    guard let attempt = turn.runAttemptId, let usage = turn.turnTokenUsage, usage.usageStatus == "complete",
      let input = usage.inputTokens, let output = usage.outputTokens else { return }
    usageByAttempt[attempt, default: [:]][turn.id] = input + output
  }

  private mutating func updateReplies(run: String, emit: (ChatUpdate) -> Void) {
    let tokens = contextTokens(run)
    for id in rowIDs[run] ?? [] {
      guard var reply = replies[id], reply.contextTokens != tokens else { continue }
      reply.contextTokens = tokens
      replies[id] = reply
      emit(.upsert(reply))
    }
  }
  private static func terminalCursor(_ result: JSONValue?, depth: Int = 0) -> String? {
    guard depth < 5, let result else { return nil }
    if let cursor = result.record?["cursor"]?.words { return cursor }
    if let wrapped = result.record?["structuredContent"] ?? result.record?["content"] ?? result.record?["text"] {
      return terminalCursor(wrapped, depth: depth + 1)
    }
    if let parts = result.entries {
      return parts.lazy.compactMap { terminalCursor($0, depth: depth + 1) }.first
    }
    if case .string(let text) = result, let nested = try? JSONDecoder().decode(JSONValue.self, from: Data(text.utf8)) {
      return terminalCursor(nested, depth: depth + 1)
    }
    return nil
  }

  private mutating func project(
    _ item: WireItem, remove: (ChatUpdate) -> Void = { _ in }
  ) -> ChatMessage? {
    guard let run = item.runId, compactPrompts.contains(run) else {
      var row = item.row
      row?.computerStep = steps.read(item)
      if var step = row, case .fox(let tool, let command)? = step.stepLine,
        let input = item.input?.record, let terminal = (input["args"]?.record ?? input)["terminalId"]?.words
      {
        let fields = input["args"]?.record ?? input
        let key = TerminalInRun(run: item.runId, terminal: terminal)
        if tool == "t3_terminal_type", let command, step.state == .completed, step.resultFailed != true {
          if entered[key].map({ $0.id == step.id || $0.time <= step.createdAt }) ?? true {
            entered[key] = (step.id, step.createdAt, command)
          }
          if let cursor = Self.terminalCursor(item.output) {
            enteredAtCursor[.init(terminal: terminal, cursor: cursor)] = command
          }
        }
        if tool == "t3_terminal_wait" {
          if waitingOn[step.id] == nil {
            if let after = fields["after"]?.words {
              waitingOn[step.id] = enteredAtCursor[.init(terminal: terminal, cursor: after)]
            } else if let previous = entered[key], previous.time <= step.createdAt {
              waitingOn[step.id] = previous.command
            }
          }
          step.stepLine = .fox(tool: tool, about: waitingOn[step.id])
        }
        row = step
      }
      return row
    }
    if item.type == "compaction" {
      compactions.insert(run)
      if let stop = compactStops.removeValue(forKey: run) {
        rowIDs[run]?.remove(stop)
        remove(.remove(stop))
      }
    } else if item.type == "run_interrupt_result" {
      if compactions.contains(run) { return nil }
      if !item.isWorkspacePreparation { compactStops[run] = item.id }
    }
    return item.row
  }

  private mutating func project(_ message: WireMessage) -> ChatMessage {
    var row = message.row
    if row.role == .user {
      if let run = row.runID, row.attachments.isEmpty,
        row.text.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == "/compact"
      {
        compactPrompts.insert(run)
      }
      queueMarks[row.id] = (message.mayJoin, message.context?.records?.count ?? 0, message.automaticQueueDelivery)
      if queued.contains(row.id) { row.state = .queued }
      if let id = row.runID, let run = runRows[id] { applyRun(run, to: &row) }
      if let item = inputItems[row.id] { applyInput(item, to: &row) }
      userRows[row.id] = row
    }
    return row
  }

  private func applyInput(_ item: WireItem, to row: inout ChatMessage) {
    row.scheduledTaskID = item.scheduledTaskId ?? row.scheduledTaskID
    row.inputIntent = item.inputIntent
    row.deliveryState = RowState(rawValue: item.status ?? "")
  }

  private func applyRun(_ run: WireRun, to row: inout ChatMessage) {
    row.runState = run.status
    row.runStartedAt = run.startedAt.map(date)
    row.runCompletedAt = run.completedAt.map(date)
    let mark = queueMarks[row.id]
    row.queue = run.queued(row, mayJoin: mark?.mayJoin == true, records: mark?.records ?? 0, automatic: mark?.automatic)
  }
}
