import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

@Suite(.serialized) @MainActor struct QueueTests {
  private func snapshot(_ runs: [[String: Any]], _ messages: [[String: Any]]) throws -> [ChatMessage] {
    let at = "2026-12-31T12:00:00Z"
    let item: [String: Any] = ["kind": "snapshot", "snapshotSequence": 1, "projection": ["turnItems": [Any](),
      "runs": runs.map { ["status": "queued", "providerInstanceId": "codex", "modelSelection": ["model": "m"]].merging($0) { $1 } },
      "messages": messages.map { ["role": "user", "streaming": false, "createdAt": at, "createdBy": "user"].merging($0) { $1 } }]]
    var cursor = Cursor()
    let update = cursor.apply(try JSONDecoder().decode(WireChat.self, from: JSONSerialization.data(withJSONObject: item)))
    guard case .snapshot(let rows) = update else { return [] }
    return rows
  }

  @Test func theServerSaysOrderPauseAndWhatCanBeOne() throws {
    func run(_ id: String, _ place: Int, _ more: [String: Any] = [:]) -> [String: Any] {
      ["id": "r" + id, "userMessageId": id, "ordinal": 9 - place, "queuePosition": place].merging(more) { $1 }
    }
    func message(_ id: String, _ text: String, _ more: [String: Any] = [:]) -> [String: Any] {
      ["id": id, "runId": "r" + id, "text": text].merging(more) { $1 }
    }
    let rows = try snapshot([run("c", 3), run("a", 1, ["queueHeld": true, "queueHeldReason": "limit"]), run("b", 2, ["joinedFrom": ["runIds": ["x"], "text": "b", "attachments": []]]),
        run("d", 4, ["modelSelection": ["model": "other"]]), run("e", 5), run("f", 6), run("g", 7), run("h", 8)],
      [message("a", "First"), message("b", "Second"), message("c", "Third"), message("d", "Other model"), message("e", "/compact now"),
        message("f", "From a guest", ["context": ["guest": ["name": "G"], "records": []]]), message("g", "Six"),
        message("h", "Seven", ["delegatedCompletion": ["x": 1]])]).inQueueOrder
    #expect(rows.map(\.id) == ["a", "b", "c", "d", "e", "f", "g", "h"])
    #expect(rows.first?.queue?.held == true && rows.first?.queue?.heldReason == "limit")
    #expect(rows.map { $0.queue?.joined == true } == [false, true, false, false, false, false, false, false])
    #expect(rows.joinableRuns == ["ra", "rb", "rc"])
    let long = String(repeating: "x", count: 70_000)
    #expect(try snapshot([run("a", 1), run("b", 2)], [message("a", long), message("b", long)]).inQueueOrder.joinableRuns.isEmpty)
  }

  private func stage(_ rows: [ChatMessage], joins: Bool = true, width: CGFloat = 1000) throws -> (Application, AnswerServer, Conversation) {
    let server = AnswerServer(["a": rows])
    let app = Application(server: server, live: false)
    app.main.setContentSize(NSSize(width: width, height: 640))
    app.workspace.connected = true
    app.workspace.workspaceCapabilities = try JSONDecoder().decode(WorkspaceCapabilities.self, from: Data(#"{"queueJoin":\#(joins)}"#.utf8))
    app.workspace.update(ShellState(projects: [Project(id: "p", name: "trail-map", path: "/sample/trail-map")],
      chats: [Chat(id: "a", projectID: "p", title: "One", status: .idle, updatedAt: .now)]))
    app.workspace.open("a")
    let chat = try #require(app.workspace.focused)
    chat.acceptChatUpdate(.snapshot(rows))
    app.workspace.layoutSubtreeIfNeeded()
    return (app, server, chat)
  }
  private func row(_ id: String, _ place: Int, held: String? = nil, joined: Bool = false, key: String? = "m") -> ChatMessage {
    var row = ChatMessage(id: id, role: .user, text: "Message " + id, createdAt: .now, runID: "r" + id, state: .queued)
    row.queue = QueuedTurn(place: place, held: held != nil, heldReason: held, joined: joined, joinKey: key, position: place, automatic: false)
    return row
  }
  private func lines(_ chat: Conversation) -> [QueueRow] { chat.queueList.subviews.compactMap { $0 as? QueueRow } }
  private func button(_ chat: Conversation, _ title: String) -> ActionButton? {
    lookViews(chat.queueList).compactMap { $0 as? ActionButton }.first { $0.title == title || $0.accessibilityLabel() == title }
  }

  @Test func theProgressLineShowsTheNextQueuedMessage() throws {
    let (app, _, chat) = try stage([row("b", 6_000_000), row("a", 4_000_000)])
    defer { app.main.close() }
    #expect(chat.queueList.summary == "2 queued · Next: Message a")
    #expect(lines(chat).isEmpty)
    #expect(button(chat, "Send now") == nil)
    try #require(chat.taskProgressLine.subviews.compactMap { $0 as? ActionButton }.first).performClick(nil)
    #expect(lines(chat).filter(\.quiet).compactMap { $0.label?.stringValue } == ["Message a", "Message b"])
    #expect(button(chat, "Send now") != nil)
    try showQueue(chat)
    #expect(chat.queueList.summary == "2 queued · Next: Message a")
    #expect(lines(chat).isEmpty)
  }
  @Test func theQueueDoesNotPredictAnUnconfirmedStart() throws {
    let cases: [([String: Any], String)] = [
      (["ordinal": 1], "1 queued"),
      (["queuePosition": 2_000_000], "1 queued · Next: Check the map"),
      (["queuePosition": 1, "waitsForUpdate": true], "1 queued"),
      (["queuePosition": 1, "queueHeld": true, "queueHeldReason": "stopped"],
        "1 queued · Paused because you stopped the agent"),
      (["queuePosition": 1], "1 queued · Next: Check the map"),
    ]
    let (app, _, chat) = try stage([])
    defer { app.main.close() }
    for (fields, expected) in cases {
      let run = fields.merging(["id": "ra", "userMessageId": "a"]) { $1 }
      let rows = try snapshot([run], [["id": "a", "runId": "ra", "text": "Check the map"]])
      chat.acceptChatUpdate(.snapshot(rows))
      #expect(chat.queueList.summary == expected)
    }
    let mixed = try snapshot(
      [["id": "ra", "userMessageId": "a", "queuePosition": 2_000_000],
       ["id": "rb", "userMessageId": "b", "queuePosition": 4_000_000]],
      [["id": "a", "runId": "ra", "text": "Check the map"],
       ["id": "b", "runId": "rb", "text": "Task done", "delegatedCompletion": ["x": 1]]]
    )
    let automatic = try snapshot(
      [["id": "rb", "userMessageId": "b", "queuePosition": 4_000_000]],
      [["id": "b", "runId": "rb", "text": "Task done", "delegatedCompletion": ["x": 1]]]
    )
    chat.acceptChatUpdate(.snapshot(automatic))
    #expect(chat.queueList.summary == "1 queued")
    chat.acceptChatUpdate(.snapshot(mixed))
    #expect(chat.queueList.summary == "2 queued")
    chat.acceptChatUpdate(.snapshot([row("a", 4_000_000)]))
    chat.online = false
    chat.refresh()
    #expect(chat.queueList.summary == "1 queued")
  }

  private func showQueue(_ chat: Conversation) throws {
    try #require(chat.taskProgressLine.subviews.compactMap { $0 as? ActionButton }.first).performClick(nil)
    chat.layoutSubtreeIfNeeded()
  }

  @Test func aPausedQueueSaysWhyAndGoesOn() async throws {
    let (app, server, chat) = try stage([row("b", 2), row("a", 1, held: "stopped")])
    defer { app.main.close() }
    #expect(chat.queueList.summary == "2 queued · Paused because you stopped the agent")
    try showQueue(chat)
    #expect(lines(chat).compactMap { $0.label?.stringValue }
      == ["Paused because you stopped the agent", "Message a", "Message b"])
    try #require(button(chat, "Resume")).performClick(nil)
    try await soon("resumed") { await server.sent.contains { if case .resumeQueue("a") = $0 { true } else { false } } }
    let words = ["failed", "limit", "restarted", "provider_off", "folder_missing", "background_work", "later kind"].map { reason in
      chat.acceptChatUpdate(.snapshot([row("a", 1, held: reason)]))
      return lines(chat).first?.label?.stringValue ?? ""
    }
    #expect(words == ["Paused because the last turn failed", "Paused because the usage limit is reached", "Paused because Fox restarted",
      "Paused because this agent is turned off", "Paused because the folder copy is not ready",
      "Paused because the agent still has work in the background", "Paused"])
    chat.acceptChatUpdate(.snapshot([row("a", 1)]))
    #expect(lines(chat).count == 1 && button(chat, "Resume") == nil)
  }

  @Test(arguments: [true, false]) func allWaitingMessagesGoAsOne(_ busy: Bool) async throws {
    let (app, server, chat) = try stage([row("a", 1), row("b", 2), row("c", 3, key: nil)])
    defer { app.main.close() }
    if busy { chat.activeRunID = "now" }
    try showQueue(chat)
    try #require(button(chat, "Send all as one")).performClick(nil)
    try await soon("joined") { await server.sent.contains { if case .joinQueued("a", ["ra", "rb"]) = $0 { true } else { false } } }
    try await Task.sleep(for: .milliseconds(60))
    let resumed = await server.sent.contains { if case .resumeQueue = $0 { true } else { false } }
    #expect(resumed == !busy)
  }

  @Test func oneMessageOfferIsOnlyThereWhenItWorks() throws {
    let (app, _, chat) = try stage([row("a", 1), row("b", 2)])
    defer { app.main.close() }
    try showQueue(chat)
    #expect(button(chat, "Send all as one") != nil)
    chat.beginQueueEdit(row("a", 1))
    #expect(chat.draft.queueEdit != nil && button(chat, "Send all as one") == nil)
    chat.cancelQueueEdit()
    chat.acceptChatUpdate(.snapshot([row("a", 1), row("b", 2, key: "other")]))
    #expect(button(chat, "Send all as one") == nil)
    let (old, _, before) = try stage([row("a", 1, joined: true), row("b", 2)], joins: false)
    defer { old.main.close() }
    try showQueue(before)
    #expect(button(before, "Send all as one") == nil && button(before, "Undo") == nil)
  }

  @Test func joinedMessagesCanBeTakenApart() async throws {
    let (app, server, chat) = try stage([row("a", 1, joined: true)])
    defer { app.main.close() }
    try showQueue(chat)
    #expect(button(chat, "Undo")?.alphaValue == 1 && (button(chat, "Undo")?.frame.width ?? 0) > 20)
    try #require(button(chat, "Undo")).performClick(nil)
    try await soon("taken apart") { await server.sent.contains { if case .splitQueued("a", "ra") = $0 { true } else { false } } }
  }

  @Test func aDraggedMessageFollowsThePointer() async throws {
    let (app, server, chat) = try stage([row("a", 1), row("b", 2)])
    defer { app.main.close() }
    try showQueue(chat)
    let line = try #require(lines(chat).first { $0.quiet })
    func mouse(_ type: NSEvent.EventType, _ y: CGFloat) throws -> NSEvent {
      try #require(NSEvent.mouseEvent(with: type, location: NSPoint(x: 50, y: y), modifierFlags: [], timestamp: 0, windowNumber: 0,
        context: nil, eventNumber: 0, clickCount: 1, pressure: 1))
    }
    let start = line.frame
    line.mouseDown(with: try mouse(.leftMouseDown, 300))
    line.mouseDragged(with: try mouse(.leftMouseDragged, 300 - Measures.composerQueueRow))
    #expect(abs(line.frame.minY - start.minY) == Measures.composerQueueRow)
    line.mouseUp(with: try mouse(.leftMouseUp, 300 - Measures.composerQueueRow))
    chat.queueList.layoutSubtreeIfNeeded()
    #expect(lines(chat).first { $0.quiet }?.frame == start)
    try await soon("dropped") { await moves(server) == ["ra>end"] }
  }

  private func moves(_ server: AnswerServer) async -> [String] {
    await server.sent.compactMap { if case .moveQueued("a", let run, let before) = $0 { run + ">" + (before ?? "end") } else { nil } }
  }

  @Test func theOrderChangesByMenuKeysAndPointer() async throws {
    let (app, server, chat) = try stage([row("a", 1), row("b", 2), row("c", 3)])
    defer { app.main.close() }
    try showQueue(chat)
    func waiting() -> [QueueRow] { lines(chat).filter(\.quiet) }
    let menu = try #require(waiting().last?.menu)
    #expect(menu.items.map(\.title).suffix(2) == ["Move up", "Move down"] && menu.items.last?.isEnabled == false)
    (menu.items.dropLast().last as? ChatMenuItem)?.invokeChatAction()
    try await soon("menu") { await moves(server) == ["rc>rb"] }
    let down = try #require(NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: [], timestamp: 0, windowNumber: 0,
      context: nil, characters: "\u{F701}", charactersIgnoringModifiers: "\u{F701}", isARepeat: false, keyCode: 125))
    waiting().first?.keyDown(with: down)
    try await soon("keys") { await moves(server) == ["rc>rb", "ra>rc"] }
    chat.queueList.drop(run: "ra", by: 2 * Measures.composerQueueRow)
    try await soon("pointer") { await moves(server) == ["rc>rb", "ra>rc", "ra>end"] }
    chat.queueList.drop(run: "rb", by: 3)
    try await Task.sleep(for: .milliseconds(60))
    #expect(await moves(server).count == 3)
  }

  @Test func theMenuEditsAndSteersTheQueue() async throws {
    let (app, server, chat) = try stage([row("a", 1)])
    defer { app.main.close() }
    app.workspace.performCommand("Edit Queued Message…")
    #expect(chat.draft.queueEdit != nil)
    chat.activeRunID = "now"
    app.workspace.performCommand("Steer Queued Message")
    try await soon("steered") { await server.sent.contains { if case .steerQueued("a", "ra", "now") = $0 { true } else { false } } }
    let before = await server.sent.count
    app.workspace.performCommand("Steer Queued Message or Zoom Terminal")
    try await soon("steered by the key for both") { await server.sent.count == before + 1 }
  }

  @Test func anEditCanBeCanceledAfterClosingProgress() throws {
    let (app, _, chat) = try stage([row("a", 1), row("b", 2)])
    defer { app.main.close() }
    try showQueue(chat)
    chat.beginQueueEdit(row("a", 1))
    try showQueue(chat)
    #expect(!chat.taskProgressLine.expanded)
    #expect(!chat.queueList.isDescendant(of: chat.taskProgressLine))
    #expect(lines(chat).count == 1)
    try #require(button(chat, "Cancel queued edit")).performClick(nil)
    #expect(chat.draft.queueEdit == nil)
  }

  @Test func anEditSaysWithWhatItBegan() async throws {
    let (app, server, chat) = try stage([row("a", 1)])
    defer { app.main.close() }
    chat.beginQueueEdit(row("a", 1))
    chat.draft.text = "New words"
    chat.submitQueueEdit(try #require(chat.draft.queueEdit))
    try await soon("sent") { await server.sent.contains { if case .editQueued("a", "ra", "New words", "Message a", nil, []) = $0 { true } else { false } } }
  }
}
