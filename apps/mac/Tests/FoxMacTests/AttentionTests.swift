import AppKit
import Testing
import UserNotifications

@testable import FoxKit
@testable import FoxMac

@Suite(.serialized) @MainActor struct AttentionTests {
  private func chat(_ id: String, _ status: ChatStatus = .done, parent: String? = nil, failed: Bool? = nil) -> Chat {
    Chat(id: id, projectID: "p", title: "Chat " + id, status: status, updatedAt: .now, parentID: parent, failed: failed)
  }

  private func answer(_ text: String) -> ChatMessage {
    ChatMessage(id: text, role: .assistant, text: text, createdAt: .now)
  }

  @Test func resultNoticeSaysWhatCameOut() {
    func body(_ rows: [ChatMessage], _ kind: AttentionKind = .finished) -> String {
      Attention.words(chat("a"), kind: kind, rows: rows).body
    }
    #expect(body([]) == "The run finished.")
    #expect(body([answer("Old."), answer("## Distance fix\n\n`distance.ts` now uses **Math.abs**. All tests pass.")])
      == "distance.ts now uses Math.abs.")
    #expect(body([answer("- See [the notes](https://example.com/a).\n- Two")]) == "See the notes.")
    #expect(body([answer("# Only a heading")]) == "Only a heading")
    let long = body([answer(String(repeating: "word ", count: 80))])
    #expect(long.count <= 160 && long.hasSuffix("…"))
    var error = ChatMessage(id: "e", role: .tool, text: "Provider error", createdAt: .now, state: .failed,
      detail: .tool(input: nil, output: "\nUsage limit reached\nmore", exitCode: nil))
    error.failureClass = "usage_limit"
    #expect(body([answer("Fine."), error], .failed) == "Usage limit reached")
    #expect(body([answer("Fine.")], .failed) == "The run failed.")
  }

  @Test func onlyPlainRequestsAreAnsweredFromABanner() {
    func category(_ rows: [ChatMessage]) -> String { Attention.words(chat("a", .needsYou), kind: .request, rows: rows).category }
    #expect(category([Answers.approval("a")]) == "approval")
    #expect(category([Answers.approval("a", warning: "Deletes files")]) == "waiting")
    #expect(category([Answers.approval("a"), Answers.approval("b")]) == "waiting")
  }

  @Test func shortQuestionsGetTheirChoicesAsButtons() {
    let row = Answers.question("q", [Answers.pick("one")])
    let actions = Attention.questionActions(row)
    #expect(actions.map(\.title) == ["North ridge", "South lake", "Reply"])
    #expect(actions.last is UNTextInputNotificationAction)
    #expect(Attention.questionActions(Answers.question("q", [Answers.pick("one", text: false)])).count == 2)
    #expect(Attention.questionActions(Answers.question("q", [Answers.pick("one", multiple: true)])).isEmpty)
    #expect(Attention.questionActions(Answers.question("q", [Answers.pick("one"), Answers.pick("two")])).isEmpty)
  }

  @Test func workersOfOneLeadMakeOneNotice() {
    var groups = GroupResults()
    let lead = chat("lead", .working)
    var workers = (0..<4).map { chat("w\($0)", .working, parent: "lead") }
    workers[0].status = .done
    workers[1].status = .done
    #expect(groups.take([(workers[0], .finished), (workers[1], .failed)], chats: [lead] + workers).isEmpty)
    workers[2].status = .done
    workers[3].status = .done
    let notices = groups.take([(workers[2], .finished), (workers[3], .finished)], chats: [lead] + workers)
    #expect(notices.count == 1 && notices[0].chat.id == "lead" && notices[0].kind == .failed)
    #expect(notices[0].body == "3 finished, 1 failed")
    let single = groups.take([(workers[0], .finished)], chats: [lead] + workers)
    #expect(single.count == 1 && single[0].chat.id == "w0" && single[0].body == nil)
    #expect(groups.take([(lead, .finished)], chats: [lead]).first?.chat.id == "lead")
  }

  @Test func menuBarIconIsATemplate() {
    #expect(Attention.fox.isTemplate && Attention.fox.size == NSSize(width: 18, height: 18))
  }

  private func app(_ server: AnswerServer, _ chats: [Chat]) -> Application {
    let app = Application(server: server, live: false)
    app.workspace.connected = true
    app.workspace.update(ShellState(projects: [Project(id: "p", name: "trail-map", path: "/sample/trail-map")], chats: chats))
    return app
  }

  @Test func bannerChoiceIsSent() async throws {
    let server = AnswerServer(["a": [Answers.question("q", [Answers.pick("one")])]])
    let app = app(server, [chat("a", .needsYou), chat("b")])
    defer { app.main.close() }
    let attention = Attention()
    attention.app = app
    for (action, text, wanted) in [("choice-1", nil, "south"), ("reply", "Both, please", "Both, please")] as [(String, String?, String)] {
      attention.pending["n"] = .init(chat: chat("a", .needsYou), kind: .request, request: "q")
      await attention.respond("n", action, text: text)
      guard case .respond("a", "q", let answers) = await server.sent.last else { Issue.record("Not sent"); return }
      #expect(answers == ["one": .text(wanted)])
    }
    attention.pending["n"] = .init(chat: chat("a", .needsYou), kind: .request, request: "older")
    await attention.respond("n", "choice-0")
    #expect(await server.sent.count == 2)
  }

  @Test func alertsListAnswersInPlaceAndGoesOn() async throws {
    let server = AnswerServer(["a": [Answers.approval("one")], "b": [Answers.approval("two")]])
    var first = chat("a", .needsYou), second = chat("b", .needsYou)
    first.requestID = "one"; first.requestAt = .now.addingTimeInterval(-600)
    second.requestID = "two"; second.requestAt = .now.addingTimeInterval(-60)
    let app = app(server, [second, first, chat("c")])
    defer { app.main.close() }
    var opened = [String]()
    let list = AlertsList(app.workspace) { opened.append($0) }
    list.refresh()
    #expect(list.order == ["a", "b", "c"] && list.expanded == "a")
    try await soon("request shown") { list.card.message?.id == "one" }
    let row = try #require(list.rows["b"])
    let tall = list.fullHeight
    list.refresh()
    #expect(list.rows["b"] === row && list.fullHeight == tall)
    app.workspace.open("a")
    app.workspace.layoutSubtreeIfNeeded()
    list.card.approve.performClick(nil)
    #expect(list.order == ["b", "c"] && list.expanded == "b")
    let open = try #require(app.workspace.focused)
    try await soon("next offered in the open chat") { open.composerLine?.kind == .next(1) }
    try await soon("next request shown") { list.card.message?.id == "two" }
    let sent = await server.sent
    guard case .approve("a", "one", .accept, nil) = sent.first, sent.count == 1 else { Issue.record("\(sent)"); return }
    list.activate("c")
    #expect(opened == ["c"])
    list.activate("b")
    #expect(list.expanded == nil)
    list.refresh()
    #expect(list.expanded == nil)
    #expect(list.menu(for: "b").items.map(\.title) == ["Open chat", "Mark as Read", "Mute this chat"])
  }

  @Test func refusedAnswerReturnsToTheList() async throws {
    let server = AnswerServer(["a": [Answers.approval("one")]], refuses: true)
    var waiting = chat("a", .needsYou)
    waiting.requestID = "one"
    let app = app(server, [waiting])
    defer { app.main.close() }
    let list = AlertsList(app.workspace) { _ in }
    list.refresh()
    try await soon("request shown") { list.card.message != nil }
    list.card.decline.performClick(nil)
    #expect(list.order.isEmpty)
    try await soon("back") { list.order == ["a"] && list.rows["a"]?.problem != nil }
  }
}
