import Foundation
import Testing

@testable import FoxKit

// Recorded from the local Replay server. Identifiers and paths replaced, unused fields omitted.
private let frames = #"""
  {"_tag":"Chunk","requestId":"1","values":[{"kind":"snapshot","snapshot":{"schemaVersion":2,"snapshotSequence":3,"threads":[{"id":"t","projectId":"p","title":"Sample chat","lineage":{"parentThreadId":null,"relationshipToParent":null},"status":"idle","updatedAt":"2026-12-29T23:24:58.246Z","pendingRuntimeRequest":null}],"archivedThreads":[],"eventLogId":"3a1c4c0388e7f1a9","projects":[{"id":"p","title":"Sample","workspaceRoot":"/sample"}]}}]}
  {"_tag":"Chunk","requestId":"1","values":[{"kind":"synchronized","eventLogId":"3a1c4c0388e7f1a9"}]}
  {"_tag":"Chunk","requestId":"1","values":[{"threadId":"t","terminalId":"echo","sequence":2,"type":"output","data":"echo $((181+322))ready\r\n"}]}
  {"_tag":"Chunk","requestId":"1","values":[{"threadId":"t","terminalId":"echo","sequence":4,"type":"output","data":"\u001b[?1034hsh-3.2$ echo $((181+322))ready\r\n503ready\r\nsh-3.2$ "}]}
  {"_tag":"Chunk","requestId":"10","values":[{"kind":"snapshot","snapshot":{"schemaVersion":2,"snapshotSequence":48,"threads":[],"archivedThreads":[],"projects":[{"id":"p","title":"Sample","workspaceRoot":"/sample"}]},"resolvedRepositoryIdentityRoots":["/sample"]}]}
  {"_tag":"Chunk","requestId":"3","values":[{"kind":"event","sequence":31,"event":{"type":"message.updated","payload":{"id":"m","role":"user","text":"First sample","streaming":false,"createdAt":"2026-12-29T23:30:23.070Z"}}}]}
  """#.split(separator: "\n").map { Data($0.utf8) }

@Test func replayCursors() throws {
  let decoder = JSONDecoder()
  var shell = ShellProjection()
  for index in [0, 1, 4] {
    let chunk = try decoder.decode(Chunk<WireShell>.self, from: frames[index])
    for item in chunk.values { _ = shell.apply(item) }
  }
  #expect(shell.state.chats.map(\.id) == ["t"])
  #expect(shell.cursor.after == 3)
  let event = try #require(decoder.decode(Chunk<WireChat>.self, from: frames[5]).values.first)
  var cursor = Cursor(sequence: 30, log: "a")
  guard case .upsert(let message) = cursor.apply(event) else {
    Issue.record("Missing message")
    return
  }
  #expect(message.text == "First sample")
  #expect(cursor.apply(event) == nil)
  #expect(cursor.after == 31)
}

@Test func terminalChunks() throws {
  let events = try frames[2...3].flatMap {
    try JSONDecoder().decode(Chunk<WireTerminal>.self, from: $0).values
  }
  #expect(events.map(\.sequence) == [2, 4])
  #expect(events.last?.data?.contains("503ready\r\n") == true)
}

@Test func futureEvents() throws {
  let data = Data(
    #"{"kind":"event","sequence":4,"event":{"type":"future","payload":{"v":1}}}"#.utf8)
  var cursor = Cursor(sequence: 3, log: "a")
  #expect(cursor.apply(try JSONDecoder().decode(WireChat.self, from: data)) == nil)
  #expect(cursor.after == 4)
}

@Test func pairingURLs() throws {
  let parsed = try Endpoint(
    link: #require(URL(string: "https://example.test/api/pair#token=test%2Bvalue")))
  #expect(parsed.base.absoluteString == "https://example.test/api")
  guard case .pairing("test+value") = parsed.credential else {
    Issue.record("Invalid token decoding")
    return
  }
  let other = try #require(URL(string: "https://example.test/"))
  #expect(throws: FoxClientError.invalidEndpoint) {
    try Endpoint(base: other, credential: .desktopBootstrap { "test" })
  }
}

@Test func verifyServerBeforeExchange() throws {
  for version in [nil, Wire.version + 1] {
    let descriptor = WireDescriptor(
      environmentId: "a", label: "Test", serverVersion: "1.0", orchestrationProtocolVersion: version, capabilities: nil
    )
    #expect(throws: FoxClientError.incompatibleServer(version ?? 1)) {
      try descriptor.validate(expectedID: "a")
    }
  }
  let other = WireDescriptor(
    environmentId: "b", label: "Test", serverVersion: "1.0",
    orchestrationProtocolVersion: Wire.version, capabilities: nil)
  #expect(throws: FoxClientError.environmentChanged) { try other.validate(expectedID: "a") }
}

@Test func runtimeRows() throws {
  let edit = Data(
    #"{"id":"edit","type":"file_change","fileName":"math.ts","oldStr":"a\nb\n","newStr":"a\nc\n"}"#
      .utf8)
  let row = try #require(JSONDecoder().decode(WireItem.self, from: edit).row)
  guard case .diff(_, let patch) = row.detail else {
    Issue.record("Missing edit")
    return
  }
  #expect(patch == " a\n-b\n+c")
  for (fields, created) in [
    (#""operation":"create""#, true), (#""operation":"edit""#, false),
    (#""changes":[{"operation":"add"}]"#, true), (#""changes":[{"operation":"update"}]"#, false),
    (#""operation":"create","changes":[{"operation":"add"},{"operation":"add"}]"#, false),
  ] {
    let data = Data(#"{"id":"file","type":"file_change","fileName":"new.ts",\#(fields)}"#.utf8)
    #expect((try JSONDecoder().decode(WireItem.self, from: data).row?.createdFile == true) == created)
  }
  for type in ["approval_request", "reasoning"] {
    let data = Data(
      #"{"id":"i","type":"\#(type)","requestId":"r","prompt":"Check?","text":"Thinking","status":"running"}"#
        .utf8)
    #expect(try JSONDecoder().decode(WireItem.self, from: data).row != nil)
  }
}

#if os(macOS) && !FOX_STORE
  @Test func ownershipEvidence() throws {
    let r = LocalOwner.Record(
      version: 1, port: 18090, pid: 42, ownerId: nil, devUrl: nil, serverVersion: "1",
      startedAt: "2026-01-01T00:00:00.000Z", origin: "http://127.0.0.1:18090", serviceManaged: nil)
    let then = Date(timeIntervalSince1970: 1_767_225_600)
    #expect(try r.verify(processStart: then, listener: 42, lock: 42).port == 18090)
    for (start, pid, lock) in [
      (Optional(then.addingTimeInterval(60)), Int32(42), Optional(Int32(42))), (nil, 42, 42),
      (then, 43, 42), (then, 42, nil),
    ] {
      #expect(throws: FoxClientError.invalidEndpoint) {
        try r.verify(processStart: start, listener: pid, lock: lock)
      }
    }
    #expect(
      try LocalOwner.stateDirectory(
        home: URL(filePath: "/sample"), override: "~/work", development: true
      ).path == "/sample/work/userdata")
  }
#endif

@Test func queuedDelivery() throws {
  let data = Data(
    #"{"kind":"snapshot","snapshotSequence":10,"projection":{"runs":[{"id":"r","status":"queued","userMessageId":"m"}],"messages":[{"id":"m","role":"user","text":"Wait","streaming":false,"runId":"r","createdAt":"2026-01-01T00:00:00.000Z"}],"turnItems":[]}}"#
      .utf8)
  var cursor = Cursor()
  guard case .snapshot(let rows) = cursor.apply(try JSONDecoder().decode(WireChat.self, from: data))
  else {
    Issue.record("No snapshot")
    return
  }
  #expect(rows.first?.state == .queued)
  let change = Data(
    #"{"kind":"event","sequence":11,"event":{"type":"run.updated","payload":{"id":"r","status":"running","userMessageId":"m"}}}"#
      .utf8)
  guard case .upsert(let row) = cursor.apply(try JSONDecoder().decode(WireChat.self, from: change))
  else {
    Issue.record("No promotion")
    return
  }
  #expect(row.state == .running)
}

@MainActor @Test func isolatedCache() async throws {
  let root = URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
    .deletingLastPathComponent().appending(path: ".build/" + UUID().uuidString)
  defer { try? FileManager.default.removeItem(at: root) }
  let key = Data(repeating: 1, count: 32)
  let cache = try SnapshotCache(directory: root, environmentID: "a", key: key)
  let view = ChatViewState("chat")
  let item = ChatMessage(id: "x", role: .assistant, text: "Hi", createdAt: Date())
  try await cache.save([item], id: view.id)
  try await cache.save(ShellState())
  #expect(await cache.shell()?.stale == true)
  let saved = try #require(await cache.messages(view.id))
  view.apply(.snapshot(saved))
  let original = try #require(view.rows.first)
  var next = item
  next.text = "Hi there"
  view.apply(.upsert(next))
  #expect(view.stale && view.rows.first === original && original.message.text == next.text)
  let other = try SnapshotCache(directory: root, environmentID: "b", key: key)
  #expect(await other.messages(view.id) == nil)
  let rotated = try SnapshotCache(
    directory: root, environmentID: "a", key: Data(repeating: 2, count: 32))
  #expect(await rotated.shell() == nil)
}

@Test func sharedSupervisor() async throws {
  let pool = ServerPool()
  let base = try #require(URL(string: "https://example.test"))
  let model = FoxModel(instanceId: "devReplay", model: "multi-turn")
  let first = try await pool.server(
    environmentID: "a", base: base, credential: .stored, model: model)
  let second = try await pool.server(
    environmentID: "a", base: base, credential: .stored, model: model)
  #expect(first === second)
  await pool.notify(.background)
  await pool.notify(.sleep)
  await pool.notify(.wake)
  await pool.notify(.networkChanged)
  var states = first.connection().makeAsyncIterator()
  #expect(await states.next() == .waiting(retryAt: .distantFuture))
  await pool.remove("a")
}

@Test func multipleAnswers() throws {
  let value = WireAnswer(
    type: Wire.runtimeRequestRespond, commandId: "c", threadId: "t", requestId: "r",
    answers: ["a": .text("custom"), "b": .choices([]), "c": .choices(["one", "two"])],
    decision: nil, feedback: nil)
  let data = try JSONEncoder().encode(value)
  let fields = try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
  let answers = try #require(fields["answers"] as? [String: Any])
  #expect(answers["b"] as? [String] == [])
  #expect(answers["c"] as? [String] == ["one", "two"])
  #expect(answers["a"] as? String == "custom")
}

@Test func rollbackRows() throws {
  let input =
    #"{"kind":"snapshot","snapshotSequence":1,"projection":{"runs":[{"id":"r","status":"completed","userMessageId":"m"}],"messages":[{"id":"m","role":"user","text":"Hi","createdAt":"","runId":"r","streaming":false}],"turnItems":[{"id":"i","runId":"r","type":"reasoning","text":"Plan"}]}}"#
  let event =
    #"{"kind":"event","sequence":2,"event":{"type":"run.updated","payload":{"id":"r","status":"rolled_back","userMessageId":"m"}}}"#
  func decode(_ text: String) throws -> WireChat {
    try JSONDecoder().decode(WireChat.self, from: Data(text.utf8))
  }
  var cursor = Cursor()
  _ = cursor.apply(try decode(input))
  var removed = Set<String>()
  cursor.changes(try decode(event)) { if case .remove(let key) = $0 { removed.insert(key) } }
  #expect(removed == ["m", "i"])
  #expect(
    cursor.apply(try decode(input.replacingOccurrences(of: "completed", with: "rolled_back")))
      == .snapshot([]))
}

@MainActor @Test func rejectUnboundPreview() async throws {
  let root = URL(filePath: #filePath).deletingLastPathComponent()
  let cache = try SnapshotCache(
    directory: root, environmentID: "a", key: Data(repeating: 1, count: 32))
  let view = ChatViewState("t")
  view.apply(.snapshot([.init(id: "m", role: .user, text: "old", createdAt: .now)]))
  let server = try RemoteServer(
    base: #require(URL(string: "https://example.test")), credential: .stored,
    model: .init(instanceId: "test", model: "test"), expectedEnvironmentID: "b")
  await view.run(server, cache: cache)
  #expect(view.rows.isEmpty && view.error == .environmentChanged)
}

@Test func workspacePreparationInChat() throws {
  let data = Data(
    #"""
    {"kind":"snapshot","snapshotSequence":1,"projection":{"messages":[
      {"id":"prompt","role":"user","text":"/compact","runId":"compact-run","streaming":false,"createdAt":"2026-04-01T10:00:00Z"},
      {"id":"withdrawn-reply","role":"assistant","text":"","streaming":false,"createdAt":"2026-04-01T10:00:02Z"}
    ],"turnItems":[
      {"id":"preparation","type":"command_execution","input":"Preparing workspace","status":"completed"},
      {"id":"running","type":"command_execution","input":"Preparing workspace","status":"running"},
      {"id":"stop","type":"run_interrupt_request","status":"cancelled"},
      {"id":"stopped","type":"run_interrupt_result","status":"cancelled"},
      {"id":"cancelled-error","type":"error","status":"cancelled","failure":{"code":"workspace_preparation_failed"}},
      {"id":"deferred","type":"command_execution","input":"Preparing workspace","status":"completed","deferredWork":{"cursor":"work","itemCount":2,"lastOrdinal":4}},
      {"id":"checkpoint","type":"checkpoint","scopeId":"scope","checkpointId":"checkpoint"},
      {"id":"command","runId":"run","type":"command_execution","input":"Preparing workspace files","status":"completed"},
      {"id":"failed","type":"error","status":"failed","failure":{"code":"workspace_preparation_failed","message":"Worktree missing"}},
      {"id":"handoff","type":"handoff","status":"completed"},
      {"id":"move","type":"handoff_request","status":"failed","failure":"Could not move chat"},
      {"id":"interrupt","type":"run_interrupt_result","status":"completed"},
      {"id":"compact","runId":"compact-run","type":"compaction","status":"completed"},
      {"id":"compact-stop","runId":"compact-run","type":"run_interrupt_result","status":"completed"},
      {"id":"withdrawn","type":"assistant_message","messageId":"withdrawn-reply","text":"","status":"cancelled"},
      {"id":"race","type":"subagent","status":"running","raceWorker":true},
      {"id":"todo","type":"todo_list","status":"completed"}
    ]}}
    """#.utf8)
  let decoder = JSONDecoder()
  var cursor = Cursor()
  guard case .snapshot(let rows) = cursor.apply(try decoder.decode(WireChat.self, from: data))
  else {
    Issue.record("Missing chat snapshot")
    return
  }
  #expect(
    Set(rows.map(\.id)) == [
      "deferred", "command", "failed", "handoff", "move", "interrupt", "compact", "prompt",
    ])
  #expect(rows.first { $0.id == "deferred" }?.isCommand != true)
  #expect(rows.first { $0.id == "handoff" }?.text == "Context handoff")
  #expect(rows.first { $0.id == "interrupt" }?.text == "Run interrupted")
  #expect(rows.first { $0.id == "compact" }?.text == "Context compacted")

  let event = Data(
    #"""
    {"kind":"event","sequence":2,"event":{"type":"turn-item.updated","payload":
      {"id":"command","runId":"run","type":"command_execution","input":"Preparing workspace","status":"completed"}}}
    """#.utf8)
  #expect(cursor.apply(try decoder.decode(WireChat.self, from: event)) == .remove("command"))
}


@Test func terminalClosePayloadDeletesTheSessionsHistory() throws {
  let ref = TerminalRef(chatID: "trail-map", terminalID: "route-check")
  let data = try JSONEncoder().encode(TerminalCloseInput(ref))
  let fields = try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
  #expect(fields["threadId"] as? String == ref.chatID)
  #expect(fields["terminalId"] as? String == ref.terminalID)
  #expect(fields["deleteHistory"] as? Bool == true)
}

@Test func taskListProjectionRetainsTheChecklist() throws {
  let data = Data(#"""
    {"id":"route-tasks","type":"todo_list","status":"completed","steps":[
     {"id":"check","text":"Check trail-map labels","status":"completed"},
     {"id":"review","text":"Review field-notes","status":"pending"}
    ]}
    """#.utf8)
  let item = try JSONDecoder().decode(WireItem.self, from: data)
  #expect(item.row?.planSteps?.map(\.status) == ["completed", "pending"])
  #expect(item.row?.planSteps?.map(\.text) == ["Check trail-map labels", "Review field-notes"])
}

@Test func guardedTerminalMessageEncodesOneConditionalSubmit() throws {
  let ref = TerminalRef(chatID: "trail-map", terminalID: "field-notes")
  let target = TerminalMessageTarget(pid: 26, generation: "sample", foreground: true, foregroundPid: 52)
  let message = try GuardedTerminalMessage(ref: ref, bytes: Data("line".utf8), submit: true, target: target)
  let payload = try #require(JSONSerialization.jsonObject(with: JSONEncoder().encode(message)) as? [String: Any])
  #expect(payload["threadId"] as? String == "trail-map")
  #expect(payload["terminalId"] as? String == "field-notes")
  #expect(payload["expectedPid"] as? Int == 26)
  #expect(payload["expectedSessionGeneration"] as? String == "sample")
  #expect(payload["expectedForeground"] as? Bool == true)
  #expect(payload["expectedForegroundPid"] as? Int == 52)
  #expect(payload["submit"] as? Bool == true)
  #expect(payload["data"] as? String == "line")
  #expect(throws: FoxClientError.self) {
    try GuardedTerminalMessage(ref: ref, bytes: Data(repeating: 65, count: 65_537), submit: true, target: target)
  }
}

@Test func terminalPathRequiresAnAuthorizedHostPathAndRetainsPosition() throws {
  let target = try #require(TerminalFileLocation("src/field-notes.swift:12:3", cwd: "/sample/trail-map"))
  #expect(target.path == "/sample/trail-map/src/field-notes.swift")
  #expect(target.position?.line == 12 && target.position?.column == 3)
  for invalid in ["Node.js", "file://", "//host/file", "https://example.com/trail-map"] {
    #expect(TerminalFileLocation(invalid, cwd: "/sample/trail-map") == nil)
  }
}

@Test func taskProgressUsesTheReportedRunningStepAndKnownNextStep() throws {
  func progress(_ status: String) throws -> TaskProgress? {
    let data = Data("""
      {"id":"route-tasks","runId":"trail-run","type":"todo_list","status":"completed","steps":[
        {"id":"check","text":"Check trail-map labels","status":"completed","durationMs":42000},
        {"id":"review","text":"Review field notes","status":"\(status)"},
        {"id":"print","text":"Print the map","status":"pending"}
      ]}
      """.utf8)
    return try JSONDecoder().decode(WireItem.self, from: data).row?.taskProgress
  }

  let decoded = try progress("running")
  let active = try #require(decoded)
  #expect(active.position == 2)
  #expect(active.total == 3)
  #expect(active.current.text == "Review field notes")
  #expect(active.next?.text == "Print the map")
  #expect(active.steps.first?.durationMs == 42000)
  #expect(try progress("completed") == nil)
}
