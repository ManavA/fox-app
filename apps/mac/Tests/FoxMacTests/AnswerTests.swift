import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

@MainActor enum Answers {
  static let session = ApprovalChoice(decision: .acceptForSession, label: "Allow for this chat", warning: nil, scope: nil)
  static let always = ApprovalChoice(decision: .acceptAlways, label: "Always allow in this project", warning: nil,
    scope: "make check in trail-map")
  static let cancel = ApprovalChoice(decision: .cancel, label: "Cancel", warning: nil, scope: nil)

  static func approval(_ id: String, _ command: String = "make check", more: [ApprovalChoice] = [session, always, cancel],
    warning: String? = nil, at seconds: Double = 0) -> ChatMessage {
    ChatMessage(id: id, role: .question, text: "Run the check?", createdAt: LookFixture.start.addingTimeInterval(seconds),
      requestKind: "command", directory: LookFixture.folder, requestID: id, state: .waiting,
      detail: .approval(prompt: "Run the check?", command: command, choices: [
        .init(decision: .accept, label: "Allow once", warning: warning, scope: nil),
        .init(decision: .decline, label: "Decline", warning: nil, scope: nil),
      ] + more, decision: nil))
  }

  static func question(_ id: String, _ list: [Question], at seconds: Double = 0) -> ChatMessage {
    ChatMessage(id: id, role: .question, text: list.first?.text ?? "",
      createdAt: LookFixture.start.addingTimeInterval(seconds), requestID: id, state: .waiting, detail: .questions(list))
  }

  static func pick(_ id: String, multiple: Bool = false, text: Bool = true) -> Question {
    Question(id: id, text: "Which map should be drawn first?", choices: [
      .init(label: "North ridge", value: "north", description: "The short one."),
      .init(label: "South lake", value: "south", description: nil),
    ], allowsText: text, multiple: multiple)
  }

  static func window(_ width: CGFloat = 900, _ height: CGFloat = 860) throws -> (LookFixture.Window, Workspace, Conversation) {
    var preferences = Preferences()
    preferences.mode = .dark
    let window = LookFixture.Window(contentRect: NSRect(x: 0, y: 0, width: width, height: height),
      styleMask: [.titled, .fullSizeContentView, .closable, .resizable], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    let workspace = try LookFixture.workspace(window, preferences)
    window.setContentSize(NSSize(width: width, height: height))
    workspace.layoutSubtreeIfNeeded()
    return (window, workspace, try #require(workspace.focused))
  }
}

actor AnswerServer: FoxServer {
  private(set) var sent = [FoxCommand]()
  private var rows = [String: [ChatMessage]]()
  private let refuses: Bool

  init(_ rows: [String: [ChatMessage]] = [:], refuses: Bool = false) {
    self.rows = rows
    self.refuses = refuses
  }
  private func history(_ id: String) -> [ChatMessage] { rows[id] ?? [] }

  nonisolated func connection() -> AsyncStream<ConnectionState> { AsyncStream { $0.finish() } }
  nonisolated func shell() -> AsyncThrowingStream<ShellState, Error> { AsyncThrowingStream { $0.finish() } }
  nonisolated func chat(_ id: ChatID) -> AsyncThrowingStream<ChatUpdate, Error> {
    AsyncThrowingStream { continuation in
      Task { continuation.yield(.snapshot(await history(id))) }
    }
  }
  func send(_ command: FoxCommand) async throws {
    if refuses { throw FoxClientError.rejected("The server said no.") }
    sent.append(command)
  }
  func providers() async throws -> [Provider] { [] }
  func folders(_ partialPath: String) async throws -> [ServerFolder] { [] }
  nonisolated func terminals() -> AsyncThrowingStream<[TerminalInfo], Error> { AsyncThrowingStream { $0.finish() } }
  nonisolated func terminal(_ ref: TerminalRef, size: TerminalSize) -> any TerminalSession { fatalError() }
}

/// Looks at every turn of the main actor, so a measured wait has no pause in it.
@MainActor func briefly(_ what: Comment, limit: Duration = .seconds(10), _ done: () -> Bool) async throws {
  let end = ContinuousClock.now + limit
  while !done() {
    try #require(ContinuousClock.now < end, what)
    await Task.yield()
  }
}

@MainActor func soon(_ what: Comment, _ check: () async throws -> Bool) async throws {
  for _ in 0..<150 {
    if try await check() { return }
    try await Task.sleep(for: .milliseconds(20))
  }
  Issue.record(what)
}

@Suite(.serialized) @MainActor struct AnswerTests {
  private func card(_ row: ChatMessage, standalone: Bool = false) -> ComposerRequestCard {
    let card = ComposerRequestCard(Style(Preferences()), standalone: standalone)
    card.agentName = { "Codex" }
    card.frame = NSRect(x: 0, y: 0, width: 600, height: 300)
    card.show(row)
    card.layoutSubtreeIfNeeded()
    return card
  }

  @Test func widerPermissionsAreInTheMenuAndRunAtOnce() {
    let card = card(Answers.approval("a"))
    var decisions = [ApprovalDecision]()
    card.onApproval = { _, decision in decisions.append(decision) }
    #expect(!card.more.isHidden && !card.approve.isHidden && !card.decline.isHidden)
    let menu = card.moreMenu()
    #expect(menu.items.map(\.title) == ["Allow for this chat", "Always allow in this project", "", "Cancel the request"])
    #expect(menu.items[2].isSeparatorItem)
    #expect(menu.items.map(\.keyEquivalent) == ["3", "4", "", "5"])
    #expect(menu.items[1].toolTip == "make check in trail-map")
    #expect(decisions.isEmpty)
    for index in [0, 1, 3] { menu.performActionForItem(at: index) }
    #expect(decisions == [.acceptForSession, .acceptAlways, .cancel])
    var direct = false
    confirmApproval(Answers.always, in: nil) { direct = true }
    #expect(direct)
    var warned = false
    confirmApproval(.init(decision: .acceptAlways, label: "Always", warning: "Any command", scope: nil), in: nil) { warned = true }
    #expect(!warned)
  }

  @Test func menuShowsOnlyWhatTheRequestCarries() {
    let card = card(Answers.approval("a", more: []))
    #expect(card.more.isHidden && card.moreMenu().items.isEmpty)
  }

  @Test func cardSaysWhoAsksAndShowsTheWarningBeforeTheClick() {
    let card = card(Answers.approval("a", warning: "This deletes files."))
    let words = lookViews(card).compactMap { $0 as? NSTextField }.filter { !$0.isHidden }.map(\.stringValue)
    #expect(words.contains("Codex wants to run a command"))
    #expect(words.contains("This deletes files."))
  }

  @Test func oneClickAnswersANormalQuestion() async throws {
    let card = card(Answers.question("q", [Answers.pick("one"), Answers.pick("two")]))
    var answers = [[String: QuestionAnswer]]()
    card.onAnswer = { answers.append($1) }
    #expect(card.next.isHidden)
    card.toggleChoice("north")
    #expect(card.next.isHidden && card.questionIndex == 0)
    try await soon("second question") { card.questionIndex == 1 }
    card.toggleChoice("south")
    try await soon("sent") { !answers.isEmpty }
    #expect(answers == [["one": .text("north"), "two": .text("south")]])
  }

  @Test func typingOrAnotherQuestionStopsTheTimer() async throws {
    let card = card(Answers.question("q", [Answers.pick("one")]))
    var answers = [[String: QuestionAnswer]]()
    card.onAnswer = { answers.append($1) }
    card.toggleChoice("north")
    card.answerField.stringValue = "Both"
    card.controlTextDidChange(Notification(name: NSControl.textDidChangeNotification))
    #expect(!card.next.isHidden)
    try await Task.sleep(for: .milliseconds(320))
    #expect(answers.isEmpty)
    card.toggleChoice("south")
    card.show(Answers.question("other", [Answers.pick("one")]))
    try await Task.sleep(for: .milliseconds(320))
    #expect(answers.isEmpty)
    card.toggleChoice("south")
    card.enabled = false
    try await Task.sleep(for: .milliseconds(320))
    #expect(answers.isEmpty)
  }

  @Test func severalChoicesWaitForSubmit() async throws {
    let card = card(Answers.question("q", [Answers.pick("one", multiple: true)]))
    var answers = [[String: QuestionAnswer]]()
    card.onAnswer = { answers.append($1) }
    #expect(!card.next.isHidden && !card.next.isEnabled)
    card.toggleChoice("north")
    try await Task.sleep(for: .milliseconds(320))
    #expect(answers.isEmpty && card.next.isEnabled)
    card.advance()
    #expect(answers == [["one": .choices(["north"])]])
  }

  @Test func longChoicesWrapAndScroll() {
    let long = String(repeating: "Draw every path of the northern map and keep the labels. ", count: 4)
    let choices = (0..<8).map { Question.Choice(label: "\($0) " + long, value: "\($0)", description: long) }
    let card = card(Answers.question("q", [Question(id: "one", text: "Which?", choices: choices, allowsText: false, multiple: false)]))
    card.frame.size.height = card.height(for: 600)
    card.layoutSubtreeIfNeeded()
    let rows = lookViews(card).compactMap { $0 as? AnswerRow }
    #expect(rows.count == 8 && rows.allSatisfy { $0.frame.height > 60 && $0.frame.height <= 77 })
    let viewport = rows[0].enclosingScrollView?.frame.height ?? 0
    #expect(viewport - rows[0].frame.minY == ComposerRequestCard.optionMaximum)
  }

  @Test func plainNumberPicksOutsideATextField() async throws {
    let (window, _, chat) = try Answers.window()
    defer { window.close() }
    chat.acceptChatUpdate(.snapshot([Answers.question("q", [Answers.pick("one")])]))
    chat.refresh()
    window.contentView?.layoutSubtreeIfNeeded()
    var answers = [[String: QuestionAnswer]]()
    chat.composerRequest.onAnswer = { answers.append($1) }
    let two = try pressKey("2", code: 19, flags: [], in: window)
    let field = LiteralTextField()
    window.contentView?.addSubview(field)
    try #require(window.makeFirstResponder(field))
    #expect(!chat.composerRequest.performKeyEquivalent(with: two))
    window.makeFirstResponder(nil)
    #expect(window.contentView?.performKeyEquivalent(with: two) == true)
    try await soon("sent") { answers == [["one": .text("south")]] }
  }

  @Test func planStartsWithOneClickAndCommandReturn() throws {
    let (window, _, chat) = try Answers.window()
    defer { window.close() }
    let plan = ChatMessage(id: "plan", role: .assistant,
      text: "## Proposed plan\n\n# Fix the distance\n\n1. Read it.\n2. Change it.\n3. Test it.", createdAt: .now,
      proposedPlan: true, planID: "plan-1")
    #expect(plan.planTitle == "Fix the distance" && plan.planStepCount == 3)
    chat.acceptChatUpdate(.snapshot([LookFixture.user("ask", "Plan it."), plan]))
    chat.refresh()
    window.contentView?.layoutSubtreeIfNeeded()
    let card = chat.composerRequest
    var started = 0
    card.onImplement = { _ in started += 1 }
    #expect(!card.implement.isHidden && card.implement.frame.height == 28)
    card.implement.performClick(nil)
    let key = try pressKey("\r", code: 36, flags: .command, in: window)
    #expect(card.performKeyEquivalent(with: key))
    #expect(started == 2)
    chat.draft.text = "Use meters."
    #expect(!card.performKeyEquivalent(with: key))
    #expect(started == 2)
    card.planShown = { _ in true }
    card.show(plan)
    #expect(card.height(for: 600) == 40)
  }

  private func workers(_ server: AnswerServer) -> WorkerApprovals {
    let view = WorkerApprovals(Style(Preferences()), server: server)
    let chats = ["w1", "w2"].map { Chat(id: $0, projectID: "p", title: "Worker " + $0, status: .needsYou, updatedAt: .now) }
    view.observe(chats, live: false)
    return view
  }

  @Test func workersAreAnsweredOneByOneLongestFirst() async throws {
    let server = AnswerServer()
    let view = workers(server)
    view.accept(.upsert(Answers.approval("new", at: 9)), worker: "w1")
    view.accept(.upsert(Answers.approval("old", at: 1)), worker: "w2")
    view.accept(.upsert(Answers.question("ask", [Answers.pick("one", text: false)], at: 5)), worker: "w1")
    #expect(view.count == 3 && view.current?.row.id == "old")
    #expect(view.card.position?.index == 1 && view.card.position?.count == 3)
    #expect(view.card.source == "Worker w2")
    #expect(view.card.moreMenu().items.map(\.title).contains("Always allow in this project"))
    view.card.approve.performClick(nil)
    #expect(view.current?.row.id == "ask" && view.count == 2)
    view.card.toggleChoice("south")
    try await soon("both answers") { await server.sent.count == 2 }
    #expect(view.current?.row.id == "new")
    let sent = await server.sent
    guard case .approve("w2", "old", .accept, nil) = sent[0], case .respond("w1", "ask", let answers) = sent[1] else {
      Issue.record("\(sent)")
      return
    }
    #expect(answers == ["one": .text("south")])
  }

  @Test func refusedWorkerAnswerComesBack() async throws {
    let view = workers(AnswerServer(refuses: true))
    var said = [String]()
    view.errors = { said.append($0) }
    view.accept(.upsert(Answers.approval("old")), worker: "w1")
    view.card.decline.performClick(nil)
    #expect(view.count == 0 && view.isHidden)
    try await soon("back") { view.count == 1 && !view.isHidden }
    #expect(said.count == 1)
  }

  @Test func nextRequestCanBeShownFirst() {
    let view = workers(AnswerServer())
    view.accept(.upsert(Answers.approval("a", at: 1)), worker: "w1")
    view.accept(.upsert(Answers.approval("b", at: 2)), worker: "w2")
    view.showNext()
    #expect(view.current?.row.id == "b" && view.card.position?.index == 2)
    view.accept(.upsert(Answers.approval("c", at: 0)), worker: "w2")
    #expect(view.current?.row.id == "b")
  }

  @Test func warnedCommandHasNoFavouredAnswer() {
    let card = ComposerRequestCard(Style(Preferences()))
    card.frame.size = NSSize(width: 600, height: 200)
    card.show(Answers.approval("a"))
    let filled = card.approve
    card.show(Answers.approval("b", warning: "This deletes files outside the project."))
    card.frame.size.height = card.height(for: 600)
    card.layoutSubtreeIfNeeded()
    let careful = card.approve
    #expect(careful !== filled && filled.isHidden && !careful.isHidden)
    #expect(careful.contentTintColor == card.decline.contentTintColor && careful.keyEquivalent.isEmpty)
    var answered: ApprovalDecision?
    card.onApproval = { answered = $1 }
    careful.performClick(nil)
    #expect(answered == .accept)
  }
}
