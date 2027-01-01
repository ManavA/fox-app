import Foundation

private struct Request<Input: Encodable>: Encodable {
  let _tag = "Request"
  let id: String
  let tag: String
  let headers: [[String]] = []
  let payload: Input
}

struct Chunk<Value: Decodable>: Decodable { let values: [Value] }
private struct Frame: Decodable {
  struct Exit: Decodable { let _tag: String }
  let _tag: String
  let requestId: String?
  let exit: Exit?
}

package func issueTrackerFailureDetail(_ data: Data) -> String? {
  let exit = (try? JSONDecoder().decode(JSONValue.self, from: data))?.fields["exit"]?.fields
  let failure = exit?["cause"]?.elements.first { $0.fields["_tag"] == .string("Fail") }
  let detail = failure?.fields["error"]?.fields
  if detail?["failure"] == .string(changedOnDisk) { return changedOnDisk }
  if detail?["_tag"] == .string("IssueTrackerConnectionError") { return detail?["detail"]?.string }
  if detail?["_tag"] == .string("FoxError") { return foxReason(detail?["reason"]?.string) }
  if detail?["_tag"] == .string("ThreadTerminalUnavailableError") { return programRefusal(detail?["reason"]?.string) }
  if detail?["_tag"] == .string("SampleProjectError") { return sampleReason(detail?["reason"]?.string) }
  if detail?["_tag"] == .string("SavedPromptError") {
    return detail?["reason"] == .string("unreadable")
      ? "The project has a file with this name that cannot be shown here. Choose another name."
      : "The prompt was not saved. Check the connection and try again."
  }
  // These two send their words as `detail`. `message` is only a getter in the contracts.
  if detail?["_tag"] == .string("ProviderSetupError") || detail?["_tag"] == .string("PlanError") { return detail?["detail"]?.string }
  if detail?["_tag"] == .string("PairingError"), detail?["reason"] == .string("relay_address") {
    return "Enter an address that starts with https://."
  }
  // Its words name a permission by its code. The general text says where to look.
  if detail?["_tag"] == .string("EnvironmentAuthorizationError") { return nil }
  return detail?["message"]?.string.flatMap { $0.isEmpty ? nil : $0 }
}

package let foxNotIndexed = "This project is not indexed in FoxDB."

/// The server sends only the reason. The words are those of `FoxError` in the contracts.
private func foxReason(_ reason: String?) -> String? {
  switch reason {
  case "missing": "The fox CLI is unavailable on this host."
  case "too-old": "The fox CLI on this host is too old."
  case "unindexed": foxNotIndexed
  case "no-commit": "This checkout has no commit yet."
  case "no-git": "This folder is not in a Git repository."
  case "not-found": "The project or thread could not be found."
  case "timed-out": "The fox CLI took too long to answer."
  case "failed": "The fox CLI could not answer."
  default: nil
  }
}

private func sampleReason(_ reason: String?) -> String {
  switch reason {
  case "no-permission": "Fox may not write in this folder. Choose another one."
  case "no-parent": "This folder does not exist."
  case "prices-in-use": "prices.js has changes that are in no commit, or another branch than main is open there. Put that right, then try again."
  default: "The sample project could not be made."
  }
}

package func requestFailure(_ data: Data) -> FoxClientError {
  let exit = (try? JSONDecoder().decode(JSONValue.self, from: data))?.fields["exit"]?.fields
  let failure = exit?["cause"]?.elements.first { $0.fields["_tag"] == .string("Fail") }
  if let detail = failure?.fields["error"]?.fields, detail["_tag"] == .string("ProjectCreateNewError"),
    let reason = detail["reason"]?.string {
    return .projectFolder(reason: detail["folderFailure"]?.string ?? reason,
      message: detail["message"]?.string ?? "", folder: detail["folder"]?.string)
  }
  let unknown = exit?["cause"]?.elements.contains { $0.fields["defect"]?.string?.hasPrefix("Unknown request tag: ") == true }
  return unknown == true ? .unknownRequest : .rejected(issueTrackerFailureDetail(data) ?? "RPC")
}

private func request<T: Encodable>(_ id: String, _ tag: String, _ payload: T) throws -> String {
  String(
    decoding: try JSONEncoder().encode(Request(id: id, tag: tag, payload: payload)), as: UTF8.self)
}

private func request(_ id: String, _ tag: String, json: Data) throws -> String {
  let name = String(decoding: try JSONEncoder().encode(tag), as: UTF8.self)
  return #"{"_tag":"Request","id":"\#(id)","tag":\#(name),"headers":[],"payload":"#
    + String(decoding: json, as: UTF8.self) + "}"
}

private final class Subscription {
  let feed: Feed
  let computer: String?
  var terminals: [TerminalInfo] = []
  var cursor = Cursor()
  var messageSnapshot: WireHistory?
  var size: TerminalSize?
  var id: String = ""
  init(_ feed: Feed, computer: String? = nil) {
    self.feed = feed
    self.computer = computer
  }

  func start(_ shell: ShellProjection, pagedSettledChats: Bool) throws -> String {
    switch feed {
    case .decoded(let tag, let payload, _, _): return try request(id, tag, payload)
    case .commandOutput(let chat, let item, _):
      return try request(id, Wire.commandOutput, ["threadId": chat, "itemId": item])
    case .terminals: return try request(id, Wire.terminals, [String: String]())
    case .shell:
      return try request(
        id, Wire.shell,
        WireShellInput(
          omitOlderSettled: pagedSettledChats ? true : nil,
          afterSequence: shell.cursor.after, eventLogId: shell.cursor.log,
          requestCompletionMarker: true))
    case .chat(let chat, _), .timeline(let chat, _):
      return try request(
        id, Wire.chat,
        WireChatInput(
          threadId: chat, afterSequence: cursor.after, eventLogId: cursor.log,
          requestCompletionMarker: true))
    case .terminal(let ref, let initial, let sink):
      let pans: Bool? = if case .grid = sink { true } else { nil }
      let grid = size ?? initial
      return try request(
        id, Wire.attach,
        WireAttach(
          threadId: ref.chatID, terminalId: ref.terminalID, cwd: shell.directory(ref.chatID),
          cols: grid.cols, rows: grid.rows, resume: cursor.sequence != nil,
          afterSequence: cursor.after, sessionGeneration: cursor.log, pansSharedGrid: pans))
    }
  }

  func apply(
    _ data: Data, shell: inout ShellProjection,
    observers: [UUID: AsyncThrowingStream<ShellState, Error>.Continuation]
  ) throws {
    let decoder = JSONDecoder()
    switch feed {
    case .decoded(_, _, _, let c): c.yield(ComputerID.mark(data, computer))
    case .commandOutput(_, _, let c):
      for frame in try decoder.decode(Chunk<CommandOutputFrame>.self, from: data).values { c.yield(frame) }
    case .terminals(let c):
      for item in try decoder.decode(Chunk<TerminalChange>.self, from: data).values {
        if let all = item.terminals {
          terminals = all
        } else if let terminal = item.terminal {
          if let index = terminals.firstIndex(where: { $0.ref == terminal.ref }) {
            terminals[index] = terminal
          } else { terminals.append(terminal) }
        } else if item.type == "remove" {
          terminals.removeAll { $0.threadId == item.threadId && $0.terminalId == item.terminalId }
        }
      }
      c.yield(terminals)
    case .shell:
      for item in try decoder.decode(Chunk<WireShell>.self, from: data).values {
        if shell.apply(item) { for c in observers.values { c.yield(shell.state) } }
      }
    case .timeline(_, let c):
      for item in try decoder.decode(Chunk<WireChatPlans>.self, from: data).values {
        cursor.changes(item.chat, planIDs: item.planIDs) { c.yield(.change($0.marked(computer))) }
        if item.chat.kind == "synchronized" { c.yield(.stale(false)) }
      }
    case .chat(_, let c):
      for item in try decoder.decode(Chunk<WireChatPlans>.self, from: data).values {
        cursor.changes(item.chat, planIDs: item.planIDs) { c.yield($0.marked(computer)) }
      }
    case .terminal(_, _, let c):
      for item in try decoder.decode(Chunk<WireTerminal>.self, from: data).values {
        if let s = item.snapshot {
          cursor = Cursor(sequence: s.sequence, log: s.sessionGeneration)
          messageSnapshot = s
          c.resize(s.cols, s.rows)
          let bytes = Data(s.history.utf8)
          c.yield(s.incremental == true ? .output(bytes) : .snapshot(bytes))
          if !s.label.isEmpty { c.yield(.title(s.label)) }
          if s.status == "exited" { c.yield(.exit(shellExit(s.exitCode, s.exitSignal))) }
          if s.status == "error" { throw FoxClientError.rejected("Terminal startup") }
          continue
        }
        if let sequence = item.sequence, !cursor.advance(sequence) { continue }
        switch item.type {
        case "activity": c.resize(item.cols, item.rows)
        case "output": if let text = item.data { c.yield(.output(Data(text.utf8))) }
        case "cleared":
          cursor = Cursor()
          c.yield(.snapshot(Data()))
        case "exited", "closed":
          messageSnapshot = nil
          c.yield(.exit(shellExit(item.exitCode, item.exitSignal)))
        case "error": throw FoxClientError.rejected("Terminal")
        default: break
        }
      }
    }
  }
}

actor Link {
  let model: FoxModel
  private var auth: SignIn
  /// Every address of this computer, preferred first. Empty when it has only the one in `auth`.
  private(set) var routes: [SignIn]
  private(set) var refused = Set<URL>()
  private var failed: [URL: ContinuousClock.Instant] = [:]
  private var generation = 0
  private var telemetry: DeviceTelemetry?
  private var shell = ShellProjection()
  private var pagedSettledChats = false
  private let shellKey = UUID()
  private var observers: [UUID: AsyncThrowingStream<ShellState, Error>.Continuation] = [:]
  private var listeners: [UUID: AsyncStream<ConnectionState>.Continuation] = [:]
  private var feeds: [UUID: Subscription] = [:]
  private var socket: URLSessionWebSocketTask?
  private var asleep = false
  private var background = false
  private var paused: CheckedContinuation<Void, Never>?
  private var retry: Task<Void, Error>?
  private var probe: Task<Void, Never>?
  private var runner: Task<Void, Never>?
  private var state: ConnectionState = .connecting {
    didSet { for c in listeners.values { c.yield(state) } }
  }
  private var stopped: FoxClientError?
  private var serial = 0
  private var lastChunk = [String: Data]()
  private var firstChunk = Set<String>()
  func directory(_ id: String) -> String? { shell.directory(id) }
  func threadWorktree(_ id: String) -> String? { shell.worktrees[id] }

  @discardableResult
  func mergeOlderSettled(_ page: OlderSettledPage, for shelf: OlderSettledShelf) throws -> [Chat] {
    guard shell.state.olderSettled == shelf, page.snapshotSequence >= shelf.asOfSequence else {
      throw FoxClientError.rejected("Refresh older chats")
    }
    let rows = shell.mergeOlderSettled(page)
    if !rows.isEmpty {
      for observer in observers.values { observer.yield(shell.state) }
    }
    return rows
  }
  func messageTarget(_ ref: TerminalRef) -> TerminalMessageTarget? {
    guard case .ready = state else { return nil }
    let attached = feeds.values.first { subscription in
      guard case .terminal(let terminal, _, _) = subscription.feed, terminal == ref else { return false }
      return subscription.messageSnapshot != nil
    }
    let summary = feeds.values.lazy.compactMap { $0.terminals.first { $0.ref == ref } }.first
    guard let attached, let snapshot = attached.messageSnapshot, snapshot.status == "running", snapshot.supportsSubmit == true, let pid = snapshot.pid,
      summary == nil || (summary?.status == "running" && summary?.pid == pid)
    else { return nil }
    return .init(pid: pid, generation: attached.cursor.log,
      foreground: summary?.hasRunningSubprocess, foregroundPid: summary?.foregroundPid)
  }

  private var pending: [String: CheckedContinuation<Data, Error>] = [:]
  private var awaitingPong = false

  init(auth: SignIn, model: FoxModel, routes: [SignIn] = []) {
    self.auth = auth
    self.routes = routes
    self.model = model
  }
  private func next() -> String {
    serial += 1
    return String(serial)
  }

  func watch(_ c: AsyncStream<ConnectionState>.Continuation) {
    let key = UUID()
    c.yield(state)
    guard stopped == nil else {
      c.finish()
      return
    }
    listeners[key] = c
    c.onTermination = { [weak self] _ in Task { await self?.remove(key) } }
    connect()
  }

  func subscribe(_ feed: Feed, computer: String? = nil) async {
    if let stopped {
      feed.finish(stopped)
      return
    }
    let key: UUID
    switch feed {
    case .shell(let c):
      let token = UUID()
      observers[token] = c
      c.onTermination = { [weak self] _ in Task { await self?.remove(token) } }
      if shell.cursor.sequence != nil { c.yield(shell.state) }
      if feeds[shellKey] != nil { return }
      key = shellKey
    case .decoded(_, _, _, let c):
      key = UUID()
      c.onTermination = { [weak self] _ in Task { await self?.remove(key) } }
    case .commandOutput(_, _, let c):
      key = UUID()
      c.onTermination = { [weak self] _ in Task { await self?.remove(key) } }
    case .terminals(let c):
      key = UUID()
      c.onTermination = { [weak self] _ in Task { await self?.remove(key) } }
    case .timeline(_, let c):
      key = UUID()
      c.onTermination = { [weak self] _ in Task { await self?.remove(key) } }
    case .chat(_, let c):
      key = UUID()
      c.onTermination = { [weak self] _ in Task { await self?.remove(key) } }
    case .terminal(_, _, let c):
      key = UUID()
      switch c {
      case .plain(let pipe):
        pipe.onTermination = { [weak self] _ in Task { await self?.remove(key) } }
      case .grid(let pipe):
        pipe.onTermination = { [weak self] _ in Task { await self?.remove(key) } }
      }
    }
    let sub = Subscription(feed, computer: computer)
    feeds[key] = sub
    if let socket {
      do { try await start(key, socket) } catch { socket.cancel() }
    } else {
      connect()
    }
  }

  private func remove(_ key: UUID) async {
    if observers.removeValue(forKey: key) != nil {
      if observers.isEmpty {
        shell.state.stale = true
        await remove(shellKey)
      }
      return
    }
    listeners[key] = nil
    guard let sub = feeds.removeValue(forKey: key), let socket, !sub.id.isEmpty else { return }
    try? await socket.send(.string(#"{"_tag":"Interrupt","requestId":"\#(sub.id)"}"#))
  }

  private func finish(_ key: UUID, _ error: Error?) {
    let sub = feeds.removeValue(forKey: key)
    if key == shellKey {
      for c in observers.values { c.finish(throwing: error) }
      observers.removeAll()
    } else {
      sub?.feed.finish(error)
    }
  }

  private func start(_ key: UUID, _ ws: URLSessionWebSocketTask) async throws {
    guard let sub = feeds[key], sub.id.isEmpty else { return }
    // The server starts a lost shell again only in a named folder, and the chat list names it.
    if case .terminal = sub.feed, shell.cursor.sequence == nil, feeds[shellKey] != nil { return }
    sub.id = next()
    let frame = try sub.start(shell, pagedSettledChats: pagedSettledChats)
    try await ws.send(.string(frame))
  }

  func directory(for chat: ChatID) -> String? { shell.directory(chat) }

  // A second observer would only replay the cached list. Keep all observers on one feed.
  func reloadShell() async throws {
    guard let ws = socket, let sub = feeds[shellKey] else {
      throw FoxClientError.disconnected
    }
    let previous = sub.id
    sub.id = ""
    shell.cursor = Cursor()
    do {
      try await ws.send(.string(#"{"_tag":"Interrupt","requestId":"\#(previous)"}"#))
      guard socket === ws else { throw FoxClientError.disconnected }
      try await start(shellKey, ws)
    } catch {
      ws.cancel()
      throw error
    }
  }

  func resize(_ ref: TerminalRef, _ size: TerminalSize, takeOver: Bool? = nil) async throws {
    for sub in feeds.values {
      if case .terminal(let other, _, _) = sub.feed, other == ref { sub.size = size }
    }
    try await call(
      Wire.resize,
      WireResize(
        threadId: ref.chatID, terminalId: ref.terminalID, cols: size.cols, rows: size.rows,
        takeOver: takeOver)
    )
  }

  func call<T: Encodable & Sendable>(_ tag: String, _ payload: T) async throws {
    _ = try await response(tag, payload)
  }
  func response<T: Encodable & Sendable>(_ tag: String, _ payload: T, timeout: Duration = .seconds(30)) async throws -> Data {
    try await send(tag, JSONEncoder().encode(payload), timeout: timeout)
  }
  func send(
    _ tag: String, _ payload: Data, snapshot: Bool = false, timeout: Duration = .seconds(30)
  ) async throws -> Data {
    guard let socket else { throw stopped ?? FoxClientError.disconnected }
    try Task.checkCancellation()
    let id = next()
    let frame = try request(id, tag, json: payload)
    let deadline = Task {
      try await Task.sleep(for: timeout)
      if snapshot { await interrupt(id, socket) } else { fail(id) }
    }
    defer { deadline.cancel() }
    return try await withTaskCancellationHandler {
      try await withCheckedThrowingContinuation { c in
        pending[id] = c
        if snapshot { firstChunk.insert(id) }
        Task {
          do { try await socket.send(.string(frame)) } catch {
            fail(id)
            socket.cancel()
          }
        }
      }
    } onCancel: {
      Task {
        if snapshot { await self.interrupt(id, socket) } else { await self.fail(id) }
      }
    }
  }

  private func interrupt(_ id: String, _ ws: URLSessionWebSocketTask) async {
    guard pending[id] != nil else { return }
    fail(id)
    guard socket === ws else { return }
    try? await ws.send(.string(#"{"_tag":"Interrupt","requestId":"\#(id)"}"#))
  }

  private func fail(_ id: String) {
    firstChunk.remove(id)
    lastChunk[id] = nil
    pending.removeValue(forKey: id)?.resume(throwing: FoxClientError.disconnected)
  }
  func notify(_ signal: ServerSignal) async {
    guard stopped == nil else { return }
    switch signal {
    case .sleep: asleep = true
    case .background: background = true
    case .wake: asleep = false
    case .foreground: background = false
    case .networkChanged: break
    }
    failed = [:]
    retry?.cancel()
    if asleep || background {
      state = .waiting(retryAt: .distantFuture)
      disconnect()
      return
    }
    paused?.resume()
    paused = nil
    guard let socket else { return }
    probe?.cancel()
    awaitingPong = true
    probe = Task {
      do { try await Task.sleep(for: .seconds(3)) } catch { return }
      if awaitingPong && self.socket === socket { socket.cancel() }
    }
    do { try await socket.send(.string(#"{"_tag":"Ping"}"#)) } catch { socket.cancel() }
  }
  private func connect() {
    guard runner == nil else { return }
    runner = Task { await run() }
  }

  private func run() async {
    var delay = 0.25
    while !Task.isCancelled {
      if asleep || background {
        state = .waiting(retryAt: .distantFuture)
        await withCheckedContinuation { paused = $0 }
        guard stopped == nil else { return }
        continue
      }
      state = .connecting
      let began = ContinuousClock.now
      do {
        let (ws, info) = try await open()
        guard stopped == nil else {
          ws.cancel()
          return
        }
        if asleep || background {
          ws.cancel()
          continue
        }
        try await serve(ws, info)
      } catch let failure as FoxClientError where failure != .disconnected {
        state = failure == .needsPairing ? .needsPairing : .failed(failure.localizedDescription)
        close(failure)
        return
      } catch is DecodingError {
        state = .failed("Invalid server response")
        close(.invalidFrame)
        return
      } catch {
        // Transport errors are transient. Pending mutations fail with this socket.
      }
      disconnect()
      guard stopped == nil else { return }
      if asleep || background { continue }
      if began.duration(to: .now) > .seconds(30) { delay = 0.25 }
      let pause = Double.random(in: delay / 2...delay)
      state = .waiting(retryAt: Date().addingTimeInterval(pause))
      retry = Task { try await Task.sleep(for: .seconds(pause)) }
      try? await retry?.value
      retry = nil
      delay = min(delay * 2, 15)
    }
  }

  private func serve(_ ws: URLSessionWebSocketTask, _ info: ServerInfo) async throws {
    #if os(macOS)
      if pagedSettledChats != info.pagedSettledChats {
        pagedSettledChats = info.pagedSettledChats
        shell.cursor = Cursor()
      }
    #endif
    awaitingPong = true
    try await ws.send(.string(#"{"_tag":"Ping"}"#))
    let heartbeat = Task {
      while !Task.isCancelled {
        try await Task.sleep(for: .seconds(15))
        do { try await auth.renewIfNeeded() } catch FoxClientError.needsPairing {
          if routes.count > 1 { ws.cancel() } else { try? await signOut() }
          return
        } catch {
          ws.cancel()
          return
        }
        if awaitingPong {
          ws.cancel()
          return
        }
        awaitingPong = true
        do { try await ws.send(.string(#"{"_tag":"Ping"}"#)) } catch {
          ws.cancel()
          return
        }
      }
    }
    defer {
      heartbeat.cancel()
      ws.cancel()
    }
    while !Task.isCancelled {
      let data: Data
      switch try await ws.receive() {
      case .string(let text): data = Data(text.utf8)
      case .data(let bytes): data = bytes
      @unknown default: continue
      }
      guard !asleep, !background, stopped == nil else { return }
      let frame = try JSONDecoder().decode(Frame.self, from: data)
      if frame._tag == "Pong" {
        probe?.cancel()
        probe = nil
        awaitingPong = false
        if socket == nil {
          socket = ws
          for key in Array(feeds.keys) { try await start(key, ws) }
          state = .ready(info)
        }
        continue
      }
      if frame._tag == "Defect" { throw FoxClientError.disconnected }
      guard let id = frame.requestId else { continue }
      if frame._tag == "Exit" {
        let error: FoxClientError? = frame.exit?._tag == "Success" ? nil : requestFailure(data)
        if let c = pending.removeValue(forKey: id) {
          firstChunk.remove(id)
          let result = lastChunk.removeValue(forKey: id) ?? data
          if let error { c.resume(throwing: error) } else { c.resume(returning: result) }
        } else if let key = feeds.first(where: { $0.value.id == id })?.key {
          finish(key, error)
        }
      } else if frame._tag == "Chunk", firstChunk.remove(id) != nil,
        let c = pending.removeValue(forKey: id)
      {
        c.resume(returning: data)
        try await ws.send(.string(#"{"_tag":"Interrupt","requestId":"\#(id)"}"#))
      } else if frame._tag == "Chunk", pending[id] != nil {
        lastChunk[id] = data
        try await ws.send(.string(#"{"_tag":"Ack","requestId":"\#(id)"}"#))
      } else if frame._tag == "Chunk", let (key, sub) = feeds.first(where: { $0.value.id == id }) {
        do { try sub.apply(data, shell: &shell, observers: observers) } catch {
          finish(key, error)
          try await ws.send(.string(#"{"_tag":"Interrupt","requestId":"\#(id)"}"#))
          continue
        }
        try await ws.send(.string(#"{"_tag":"Ack","requestId":"\#(id)"}"#))
        if key == shellKey, shell.cursor.sequence != nil {
          for waiting in Array(feeds.keys) { try await start(waiting, ws) }
        }
      }
    }
  }
  func signOut() async throws {
    state = .needsPairing
    close(.needsPairing)
    for route in routes where route !== auth { try await route.forget() }
    try await auth.forget()
  }

  var routeState: RouteState {
    if case .ready = state { return .init(active: auth.base, refused: refused) }
    return .init(refused: refused)
  }
  /// True for a route that failed a short while ago. It waits while the others are tried.
  func rests(_ route: SignIn) -> Bool { failed[route.base].map { $0.duration(to: .now) < .seconds(60) } == true }

  private func open() async throws -> (URLSessionWebSocketTask, ServerInfo) {
    let turn = generation
    do {
      let route: SignIn, ws: URLSessionWebSocketTask, info: ServerInfo
      if routes.count > 1 { (route, ws, info) = try await openFirstRoute(turn) }
      else {
        route = routes.first ?? auth
        (ws, info) = try await route.open()
      }
      guard turn == generation else {
        ws.cancel()
        throw FoxClientError.disconnected
      }
      auth = route
      refused.remove(route.base)
      failed[route.base] = nil
      return (ws, info)
    } catch {
      // The addresses changed meanwhile, so this answer says nothing about the ones that remain.
      throw turn == generation ? error : FoxClientError.disconnected
    }
  }

  func refuse(_ route: SignIn, _ turn: Int) { if turn == generation { refused.insert(route.base) } }
  func fail(_ route: SignIn, _ turn: Int) { if turn == generation { failed[route.base] = .now } }

  func changeRoutes(_ fresh: [SignIn], renewed: URL?) async -> Bool {
    guard stopped == nil, let preferred = fresh.first else { return false }
    generation += 1
    failed = [:]
    let old = routes.isEmpty ? [auth] : routes
    routes = fresh.map { route in old.first { $0.base == route.base && route.base != renewed } ?? route }
    refused = refused.filter { base in base != renewed && routes.contains { $0.base == base } }
    if !routes.contains(where: { $0 === auth }) || old.first?.base != preferred.base && auth.base != preferred.base {
      auth = routes[0]
      cut()
    }
    retry?.cancel()
    if let telemetry { for route in routes { await route.setDeviceTelemetry(telemetry) } }
    for route in old where !fresh.contains(where: { $0.base == route.base }) { try? await route.forget() }
    return true
  }
  #if os(macOS) && !FOX_STORE
    func desktopActivity(_ method: String, handoff: UUID?) async throws -> Bool {
      try await auth.desktopActivity(method, handoff: handoff)
    }
  #endif

  func directRouteState() async -> RouteState {
    let current = auth
    let eligible = await current.canPairDirectly
    var state = routeState
    state.canPairDirectly = eligible && current === auth && state.active != nil
    return state
  }

  func pairDirectly(at base: URL, environmentID: String, store: any SessionStore) async throws {
    guard socket != nil else { throw FoxClientError.disconnected }
    try await auth.pairDirectly(at: base, environmentID: environmentID, store: store)
  }

  func pairingToken() async throws -> String { try await auth.pairingToken() }
  func setDeviceTelemetry(_ choice: DeviceTelemetry) async {
    telemetry = choice
    for route in routes where route !== auth { await route.setDeviceTelemetry(choice) }
    await auth.setDeviceTelemetry(choice)
  }
  func phoneCredential(scopes: [String]? = nil) async throws -> SignIn.PhoneCredential { try await auth.phoneCredential(scopes: scopes) }
  func revokePhoneCredential(_ id: String) async throws { try await auth.revokePhoneCredential(id) }
  func revoke(_ id: String) async throws { try await auth.revoke(id) }
  func revokeDevice(_ key: String) async throws { try await auth.revokeDevice(key) }
  func refresh() async throws {
    do { _ = try await auth.refresh() } catch FoxClientError.needsPairing {
      if routes.count > 1 { cut() } else { try await signOut() }
      throw FoxClientError.needsPairing
    }
  }
  func cut() { socket?.cancel() }
  private func disconnect() {
    probe?.cancel()
    probe = nil
    cut()
    shell.state.stale = true
    socket = nil
    for id in Array(pending.keys) { fail(id) }
    for (key, sub) in Array(feeds) {
      if case .decoded(_, _, false, _) = sub.feed {
        finish(key, FoxClientError.disconnected)
        continue
      }
      if case .timeline(_, let c) = sub.feed { c.yield(.stale(true)) }
      sub.id = ""
    }
  }
  func close(_ error: FoxClientError = .disconnected) {
    stopped = error
    runner?.cancel()
    retry?.cancel()
    paused?.resume()
    paused = nil
    disconnect()
    for key in Array(feeds.keys) { finish(key, error) }
    for c in listeners.values { c.finish() }
    feeds.removeAll()
    listeners.removeAll()
  }
}

extension Link {
  func chatPullRequestDiff(_ body: Data) async throws -> ChatPullRequestDiff {
    guard stopped == nil else { throw FoxClientError.disconnected }
    return try await auth.chatPullRequestDiff(body)
  }

  func voiceModels(action: VoiceModelAction?, id: String?) async throws -> VoiceModelCatalog {
    guard stopped == nil else { throw FoxClientError.disconnected }
    return try await auth.voiceModels(action: action, id: id)
  }
  #if os(macOS) && !FOX_STORE
  func openPreviewTunnel(port: UInt16) async throws -> URLSessionWebSocketTask {
    guard stopped == nil else { throw FoxClientError.disconnected }
    return try await auth.openPreviewTunnel(port: port)
  }
  #endif
  func deviceMedia(hubPath: String) async throws -> DeviceMedia {
    guard stopped == nil else { throw FoxClientError.disconnected }
    return try await auth.deviceMedia(hubPath: hubPath)
  }
  func deviceScreenshot(hubPath: String, platform: String, host: String, device: String) async throws -> Data {
    guard stopped == nil else { throw FoxClientError.disconnected }
    return try await auth.deviceScreenshot(hubPath: hubPath, platform: platform, host: host, device: device)
  }
  func download(_ path: String, to file: URL, progress: @Sendable (FileFetchProgress) -> Void) async throws {
    try await auth.download(path, to: file, progress: progress)
  }
  func transfer(_ path: String, bytes: Data? = nil, mime: String? = nil,
    uploadProgress: (@Sendable (Double) -> Void)? = nil
  ) async throws -> Data {
    try await auth.transfer(path, bytes: bytes, mime: mime, uploadProgress: uploadProgress)
  }
}
