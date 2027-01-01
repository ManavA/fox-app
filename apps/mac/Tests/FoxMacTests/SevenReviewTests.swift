import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

/// Starts plans, and refuses the message that follows the change of the mode.
private actor HalfServer: FoxServer, ChatModeHost {
  private nonisolated let base: AnswerServer
  private(set) var modes = [String]()
  init(_ rows: [String: [ChatMessage]]) { base = AnswerServer(rows) }
  func setInteraction(_ chat: String, _ mode: String) async throws { modes.append(mode) }
  func send(_ command: FoxCommand) async throws { throw FoxClientError.rejected("The server said no.") }
  nonisolated func connection() -> AsyncStream<ConnectionState> { base.connection() }
  nonisolated func shell() -> AsyncThrowingStream<ShellState, Error> { base.shell() }
  nonisolated func chat(_ id: ChatID) -> AsyncThrowingStream<ChatUpdate, Error> { base.chat(id) }
  func providers() async throws -> [Provider] { [] }
  func folders(_ path: String) async throws -> [ServerFolder] { [] }
  nonisolated func terminals() -> AsyncThrowingStream<[TerminalInfo], Error> { base.terminals() }
  nonisolated func terminal(_ ref: TerminalRef, size: TerminalSize) -> any TerminalSession { base.terminal(ref, size: size) }
}

/// The numbers are those of the review of 31 December.
@Suite(.serialized) @MainActor struct SevenReviewTests {
  private func failure(_ error: String) -> FoxClientError {
    requestFailure(Data(#"{"_tag":"Exit","requestId":"1","exit":{"_tag":"Failure","cause":[{"_tag":"Fail","error":\#(error)}]}}"#.utf8))
  }
  private func list(_ plans: [[String: Any]]) throws -> PlanList {
    try JSONDecoder().decode(PlanList.self, from: JSONSerialization.data(withJSONObject:
      ["plans": plans, "workflows": true, "mayApprove": true] as [String: Any]))
  }

  // 1
  @Test func aRefusedPlanSaysTheReasonOfTheServer() async throws {
    let host = SamplePlans([SamplePlans.plan()]), stage = try await PlanStage(host), view = try await stage.open()
    await host.fail(failure(#"{"_tag":"PlanError","code":"other-version","detail":"The plan changed."}"#))
    try #require(pageButton(view, "Turn on")).invoke()
    try await settle { view.problem != nil }
    #expect(view.problem == "The plan changed.")
    await host.fail(failure(#"{"_tag":"EnvironmentAuthorizationError","message":"The authenticated token is missing required scope: settings:write.","requiredScope":"settings:write"}"#))
    try #require(pageButton(view, "Turn on")).invoke()
    try await settle { view.problem != nil && view.problem != "The plan changed." }
    #expect(view.problem?.contains("check the access of this device") == true)
  }

  // 1 and 3, over a real connection
  @Test(.enabled(if: ComputerServer.node != nil)) func theReasonComesThroughTheConnection() async throws {
    let server = try await ComputerServer("plans", "Studio")
    defer { server.stop() }
    let client = try server.client()
    try await ready(client)
    let plan = try #require(try list([SamplePlans.plan(version: 2)]).plans.first)
    await #expect(throws: FoxClientError.rejected("The plan changed.")) { try await client.plan("turn-on", plan) }
  }

  // 3
  @Test(.enabled(if: ComputerServer.node != nil && ProcessInfo.processInfo.environment["FOX_SLOW_TESTS"] != nil))
  func aPlanMayTakeLongerThanHalfAMinute() async throws {
    let server = try await ComputerServer("plans", "Studio")
    defer { server.stop() }
    let client = try server.client()
    try await ready(client)
    let plan = try #require(try list([SamplePlans.plan(version: 1)]).plans.first)
    try await client.plan("turn-on", plan)
  }

  // 3
  @Test func anOldErrorGoesWhenThePlanMovesOn() async throws {
    let host = SamplePlans([SamplePlans.plan()]), stage = try await PlanStage(host), view = try await stage.open()
    await host.fail(FoxClientError.disconnected)
    try #require(pageButton(view, "Turn on")).invoke()
    try await settle { view.problem != nil }
    await host.replace([SamplePlans.plan("on", approved: 1)])
    try await settle { pageButton(view, "Turn off") != nil }
    #expect(view.problem == nil)
  }

  // 2
  @Test func commanderIsLiveAgainAsSoonAsItIsBack() async throws {
    let host = SamplePlans([SamplePlans.plan()]), stage = try await PlanStage(host), view = try await stage.open()
    stage.w.closePage()
    try await Task.sleep(for: .milliseconds(50))
    stage.w.openPage(.commander)
    await host.replace([SamplePlans.plan("on", approved: 1)])
    try await settle { pageButton(view, "Turn off") != nil }
  }

  // 4
  @Test func theLineOfAPlanComesWithTheConnection() async throws {
    let server = TourPlanServer(SamplePlans([SamplePlans.plan()]))
    let app = Application(server: server, live: false), w = app.workspace
    w.update(ShellState(projects: [Project(id: "p", name: "trail-map", path: "/sample/trail-map")],
      chats: [Chat(id: "a", projectID: "p", title: "One", status: .idle, updatedAt: .now)]))
    w.open("a")
    let chat = try #require(w.focused)
    chat.watchPlans()
    #expect(chat.planList == nil)
    w.connected = true
    w.serverInfo = .init(name: "Studio", version: "2", environmentID: "home", plans: true)
    w.connectionArrived(nil)
    try await settle { chat.notice.notice?.kind == .plan }
  }

  // 5
  @Test func aPlanThatWaitsForAYesComesBeforeANewerOne() async throws {
    let box = try MessageBox()
    box.chat.planList = try list([SamplePlans.plan("on", id: "b", title: "B", approved: 1),
      SamplePlans.plan("on", id: "a", title: "A", version: 2, approved: 1)])
    box.chat.refreshNotice()
    let notice = try #require(box.chat.notice.notice)
    #expect(notice.text.hasPrefix("A: "))
    #expect(notice.actions.last?.menu.map(\.0) == ["A: On", "B: On"])
  }

  // 6
  @Test func aPlanStaysOpenWhileItsComputerIsAway() async throws {
    let one = SamplePlans([SamplePlans.plan()]), two = SamplePlans([SamplePlans.plan(id: "other", title: "Other")])
    let stage = try await PlanStage(one), w = stage.w
    var away = false
    w.pages[.commander] = CommanderPage(w.s, workspace: w) {
      (away ? [] : [PlanSource(id: nil, name: "Studio", host: one)]) + [PlanSource(id: "b", name: "Laptop", host: two)]
    }
    _ = try await stage.open()
    away = true
    await two.replace([SamplePlans.plan("on", id: "other", title: "Other", approved: 1)])
    try await settle { stage.page.lists["b"]?.plans.first?.state == .on }
    #expect(stage.page.current == "plan-1")
    away = false
    await one.replace([])
    try await settle { stage.page.current == nil }
  }

  // 7
  @Test func aNewLookKeepsTheRunningActionAndItsAnswer() async throws {
    let host = SamplePlans([SamplePlans.plan()]), stage = try await PlanStage(host), view = try await stage.open()
    await host.wait(true)
    try #require(pageButton(view, "Try once")).invoke()
    var look = stage.w.p
    look.mode = look.mode == .dark ? .light : .dark
    stage.page.apply(Style(look))
    let next = try #require(stage.page.details.first?.view as? PlanView)
    #expect(next !== view)
    for name in ["Try once", "Turn on", "Remove"] { #expect(next.control(name)?.isEnabled == false, "\(name)") }
    await host.fail(FoxClientError.rejected("Not now."))
    await host.wait(false)
    try await settle { next.problem == "Not now." }
    #expect(pageWords(next).contains("Not now.") && pageButton(next, "Try once")?.isEnabled == true)
  }

  // 8
  @Test func theQuestionIsSentToThePageThatHasTheAnswer() async throws {
    let stage = try await PlanStage(SamplePlans([SamplePlans.plan()], mayApprove: false, ask: "sent")), view = try await stage.open()
    #expect(pageWords(view).contains("Commander") && pageWords(view).contains("choose Allow"))
  }

  private func queued(_ text: String) -> ChatMessage {
    var row = ChatMessage(id: "q", role: .user, text: text, createdAt: .now, runID: "r", state: .queued)
    row.queue = QueuedTurn(place: 1, held: false, heldReason: nil, joined: false, joinKey: "m")
    return row
  }
  private func queue(_ text: String) throws -> (Application, Conversation) {
    let app = Application(server: AnswerServer(["a": [queued(text)]]), live: false), w = app.workspace
    w.connected = true
    w.update(ShellState(projects: [Project(id: "p", name: "trail-map", path: "/sample/trail-map")],
      chats: [Chat(id: "a", projectID: "p", title: "One", status: .idle, updatedAt: .now)]))
    w.open("a")
    let chat = try #require(w.focused)
    chat.acceptChatUpdate(.snapshot([queued(text)]))
    return (app, chat)
  }

  // 9
  @Test(arguments: [("A", true), ("A\n\nB", false)]) func aSavedEditKnowsWithWhatItBegan(_ now: String, _ goesOn: Bool) throws {
    let (app, chat) = try queue("A")
    chat.beginQueueEdit(queued("A"))
    chat.draft.text = "A2"
    let saved = try JSONDecoder().decode(SavedWorkspace.self, from: JSONEncoder().encode(SavedWorkspace(app.workspace)))
    let next = Application(server: AnswerServer(), live: false), w = next.workspace
    w.connected = true
    saved.restore(w)
    w.update(app.workspace.shell)
    w.open("a")
    let again = try #require(w.focused)
    again.acceptChatUpdate(.snapshot([queued(now)]))
    if goesOn {
      #expect(again.draft.queueEdit?.text == "A" && again.draft.text == "A2")
    } else {
      #expect(again.draft.queueEdit == nil && again.draft.text.isEmpty)
      #expect(w.composerStash.first?.text == "A2")
    }
  }

  private func copyStage(working: Bool) throws -> (Application, Conversation, (Bool) -> Void) {
    let app = Application(server: AnswerServer(), live: false), w = app.workspace
    w.connected = true
    w.projectDefaults = ["secondChatOwnCopy": .bool(true)]
    w.workspaceCapabilities = try JSONDecoder().decode(WorkspaceCapabilities.self, from: Data(#"{"resultHome":true}"#.utf8))
    func show(_ working: Bool) {
      w.update(ShellState(projects: [Project(id: "p", name: "trail-map", path: "/sample/trail-map")],
        chats: [Chat(id: "a", projectID: "p", title: "One", status: working ? .working : .done, updatedAt: .now)]))
    }
    show(working)
    w.newChat("p")
    return (app, try #require(w.focused), show)
  }
  private func branch(_ name: String, current: Bool = false) throws -> Branch {
    try JSONDecoder().decode(Branch.self, from: Data(#"{"name":"\#(name)","current":\#(current),"isDefault":\#(current),"worktreePath":null}"#.utf8))
  }

  // 10
  @Test func aPickedBranchIsTheStartAndNotThePresentFiles() throws {
    let (app, chat, _) = try copyStage(working: true)
    defer { app.main.close() }
    chat.chooseDraftRef(try branch("release"))
    #expect(chat.draft.newChat?.worktree == true && chat.draft.newChat?.branch == "release" && chat.draft.newChat?.includeChanges == nil)
    chat.chooseDraftRef(try branch("main", current: true))
    #expect(chat.draft.newChat?.includeChanges == true && chat.draft.newChat?.worktree == true)
    chat.setDraftStartFromRemote(true)
    #expect(chat.draft.newChat?.startFromOrigin == true && chat.draft.newChat?.includeChanges == nil)
    chat.setDraftStartFromRemote(false)
    #expect(chat.draft.newChat?.startFromOrigin == false && chat.draft.newChat?.includeChanges == true)
  }

  // 11
  @Test func theFolderIsLookedAtAgainUntilThePersonChooses() throws {
    let (app, chat, show) = try copyStage(working: false)
    defer { app.main.close() }
    #expect(chat.draft.newChat?.worktree == false)
    show(true)
    #expect(chat.draft.newChat?.worktree == true && chat.draft.newChat?.includeChanges == true)
    show(false)
    #expect(chat.draft.newChat?.worktree == false && chat.draft.newChat?.includeChanges == nil)
    chat.selectCurrentDraftCheckout()
    show(true)
    #expect(chat.draft.newChat?.worktree == false)
  }

  // 11
  @Test func aSavedDraftKeepsTheChoiceOfThePerson() throws {
    let (app, chat, _) = try copyStage(working: false)
    defer { app.main.close() }
    chat.draft.text = "Later"
    for chosen in [false, true] {
      if chosen { chat.selectCurrentDraftCheckout() }
      let saved = try JSONDecoder().decode(SavedWorkspace.self, from: JSONEncoder().encode(SavedWorkspace(app.workspace)))
      let (next, _, show) = try copyStage(working: false)
      saved.restore(next.workspace)
      next.workspace.open(chat.id)
      show(true)
      #expect(next.workspace.drafts[chat.id]?.newChat?.worktree == !chosen, "\(chosen)")
      next.main.close()
    }
  }

  private func waiting(_ id: String, _ need: Need) -> Chat {
    var chat = Chat(id: id, projectID: "p", title: id, status: .needsYou, updatedAt: .now)
    chat.need = need
    chat.requestAt = need.asks ? need.since : nil
    return chat
  }
  private func needs(_ chats: [Chat], _ server: any FoxServer = AnswerServer()) -> Application {
    let app = Application(server: server, live: false)
    app.workspace.connected = true
    app.workspace.update(ShellState(projects: [Project(id: "p", name: "trail-map", path: "/sample/trail-map")], chats: chats))
    return app
  }

  // 12
  @Test func theCountIsTheLengthOfTheList() {
    var asleep = waiting("asleep", Need(.plan, since: .now))
    asleep.snoozedAt = .now
    asleep.snoozedUntil = .now.addingTimeInterval(3600)
    let app = needs([waiting("muted", Need(.permission, since: .now)), asleep, waiting("open", Need(.question, since: .now))])
    let w = app.workspace
    w.toggleTabMute(.chat("muted"))
    for only in [true, false] {
      let list = AlertsList(w, onlyNeeds: only) { _ in }
      list.refresh()
      #expect(list.order == ["open"] && w.sidebar.attentionChats.map(\.id) == ["open"])
    }
  }

  // 13
  @Test func onlyAWorkerThatAsksNeedsThePerson() throws {
    func row(_ status: String, _ more: [String: Any]) throws -> Chat {
      let base: [String: Any] = ["id": "w", "projectId": "p", "title": "Worker", "status": status, "updatedAt": "2026-12-31T12:00:00Z",
        "lineage": ["parentThreadId": "lead", "relationshipToParent": "subagent"], "latestRunId": "r", "latestRunCompletedAt": "2026-12-31T12:00:00Z"]
      return try JSONDecoder().decode(WireThread.self, from: JSONSerialization.data(withJSONObject: base.merging(more) { $1 })).row
    }
    let failed = try row("failed", [:])
    #expect(failed.need == nil && !failed.needsYou && failed.failed == true && failed.parentID == "lead")
    #expect(try row("failed", ["lastErrorClass": "usage_limit"]).need == nil)
    #expect(try row("completed", ["interactionMode": "plan", "hasActionableProposedPlan": true]).need == nil)
    let asks: [String: Any] = ["id": "q", "summary": "Which?", "createdAt": "2026-12-31T12:00:00Z", "kind": "user_input"]
    #expect(try row("waiting", ["pendingRuntimeRequest": asks]).need?.reason == .question)
  }

  // 14
  @Test(arguments: [true, false]) func aPlanThatDidNotStartComesBackWithTheReason(_ open: Bool) async throws {
    var text = ChatMessage(id: "m", role: .assistant, text: "# Price list\n\n1. Read", createdAt: .now)
    text.proposedPlan = true
    text.planID = "the-plan"
    let chat = waiting("plan", Need(.plan, since: .now))
    let server = HalfServer(["plan": [text]]), app = needs([chat], server)
    var list: AlertsList? = AlertsList(app.workspace, onlyNeeds: true) { _ in }
    list?.refresh()
    try await soon("plan shown") { list?.card.message?.id == "m" }
    list?.card.implementPlan()
    if !open { list?.close(); list = nil }
    try await soon("the mode is back") { await server.modes == ["default", "plan"] }
    if let list {
      try await soon("the row says why") { list.rows["plan"]?.problem == "The server said no." }
      app.workspace.update(ShellState(projects: [], chats: []))
      list.refresh()
      app.workspace.update(ShellState(projects: [], chats: [chat]))
      list.refresh()
      #expect(list.rows["plan"]?.problem == "The server said no.")
    } else {
      try await soon("the window says why") { app.workspace.chatNotices.values.contains { $0.contains("The server said no.") } }
    }
  }

  private func tour(_ plans: SamplePlans, size: NSSize = NSSize(width: 1203, height: 800)) throws -> (Application, Tour, TourPlanServer) {
    try TourPlanTests.stage(plans, size: size)
  }
  private func commander(_ tour: Tour) throws -> TourCard { try #require(tour.cards.first { $0.id == "commander" }) }
  private func ticked(_ tour: Tour) -> TourGuide? {
    tour.app?.workspace.layoutSubtreeIfNeeded()
    for _ in 0..<3 { tour.guide?.tick(); tour.guide?.layoutSubtreeIfNeeded() }
    return tour.guide
  }
  private func all(_ view: NSView) -> [NSView] { [view] + view.subviews.flatMap(all) }

  // 15
  @Test func aSampleThatWasRemovedIsMadeAgain() async throws {
    let plans = SamplePlans([SamplePlans.plan()]), (app, tour, server) = try tour(plans)
    defer { withExtendedLifetime(app) {} }
    tour.open(try commander(tour))
    try await soon("the plan is open") { ticked(tour)?.ringFrame != nil }
    await plans.replace([])
    try await soon("it is gone") { ticked(tour)?.lostWords != nil }
    await plans.replace([SamplePlans.plan(id: "plan-2")])
    await server.make("plan-2")
    tour.showPlaceAgain()
    try await soon("the new one is marked") { tour.plan == "plan-2" && ticked(tour)?.ringFrame != nil }
    await plans.replace([SamplePlans.plan(id: "plan-3")])
    await server.make("plan-3")
    tour.open(try commander(tour), at: 3)
    tour.changePrices()
    try await soon("the card follows the plan that changed") { tour.plan == "plan-3" && ticked(tour)?.ringFrame != nil }
  }

  // 16
  @Test(arguments: [true, false]) func anotherChoiceStopsTheWaitForTheSample(_ walk: Bool) async throws {
    let (app, tour, server) = try tour(SamplePlans([SamplePlans.plan()]))
    defer { withExtendedLifetime(app) {} }
    tour.openList()
    tour.open(try commander(tour))
    if walk { tour.startWalk() } else { tour.open(try #require(tour.cards.first { $0.id == "changes" })) }
    try await soon("the answer came") { await server.calls.contains { $0.0 == "sample.plan" } }
    try await Task.sleep(for: .milliseconds(80))
    #expect(tour.guide == nil && tour.page?.example != nil)
  }

  // 17
  @Test func theFirstLineNamesTheButtonAsItIsShown() throws {
    let file = URL(filePath: #filePath).deletingLastPathComponent().appending(path: "../../Sources/FoxMac/Localization/Localizable.xcstrings")
    let strings = try #require(try JSONDecoder().decode(JSONValue.self, from: Data(contentsOf: file))["strings"]?.fields)
    let lines = strings.filter { $0.key.hasPrefix("Press “%1$@”. A recorded agent answers") }
    #expect(lines.count == 1)
    for (key, value) in lines {
      #expect(key.contains("%1$@"))
      for (language, text) in value["localizations"]?.fields ?? [:] {
        let words = text["stringUnit"]?["value"]?.string ?? ""
        #expect(words.contains("%1$@") && !words.contains("Send"), "\(language)")
      }
    }
  }

  // 18
  @Test func theChangedPartOfTheSampleFitsTheSmallestWindow() {
    let font = NSFont.monospacedSystemFont(ofSize: 12, weight: .regular)
    for (kind, text) in TourExample.lines {
      #expect((" \(kind) \(text)" as NSString).size(withAttributes: [.font: font]).width + 4 <= 370, "\(text)")
    }
  }

  // 19
  @Test func aNewLookDoesNotStopTheSampleRun() async throws {
    let (app, tour, _) = try tour(SamplePlans([]))
    tour.startWalk()
    let page = try #require(tour.page)
    try #require(page.example).send.run?()
    page.update(app.workspace.s)
    #expect(page.example?.state == .working)
    try await soon("the run ends") { page.example?.state == .answered }
  }

  // 20
  @Test func theTileSaysThatItWaits() async throws {
    let (app, tour, server) = try tour(SamplePlans([SamplePlans.plan()]), size: NSSize(width: 500, height: 530))
    defer { withExtendedLifetime(app) {} }
    await server.wait(true)
    tour.openList()
    let page = try #require(tour.page)
    func tile() -> TourTile? { all(page).compactMap { $0 as? TourTile }.first { $0.card.id == "commander" } }
    app.main.makeFirstResponder(tile()?.show)
    try #require(tile()).show.run?()
    #expect(tile()?.show.title == "Preparing the sample…")
    tile()?.show.run?()
    page.refresh()
    #expect(tile()?.show.title == "Preparing the sample…" && app.main.firstResponder === tile()?.show)
    await server.wait(false)
    try await soon("the card opens") { tour.guide != nil }
    #expect(await server.calls.filter { $0.0 == "sample.plan" }.count == 1)
  }

  // 21
  @Test(arguments: [true, false]) func changedPricesSayWhatHappensNext(_ on: Bool) async throws {
    let (app, tour, _) = try tour(SamplePlans([on ? SamplePlans.plan("on", approved: 1) : SamplePlans.plan()]))
    defer { withExtendedLifetime(app) {} }
    tour.open(try commander(tour), at: 3)
    try await soon("the last step") { ticked(tour)?.ringFrame != nil }
    tour.changePrices()
    try await soon("it says so") { ticked(tour)?.lostWords != nil }
    #expect(tour.guide?.lostWords == (on ? "The prices changed. The plan starts within a minute."
      : "The prices changed. The plan is not on, so it does not start."))
  }

  // 22
  @Test(.enabled(if: ComputerServer.node != nil)) func theSampleStaysWithTheComputerThatMadeIt() async throws {
    let other = try await ComputerServer("laptop", "Laptop")
    defer { other.stop() }
    let client = try other.client()
    try await ready(client)
    let (app, tour, home) = try tour(SamplePlans([]))
    let peer = Computer(Destination(base: other.base, environmentID: "laptop", local: false), name: "Laptop")
    peer.attach(client)
    peer.receivedShell = true
    peer.facts.connected = true
    peer.facts.permissions = ["filesystem:read", "orchestration:operate"]
    peer.facts.serverInfo = .init(name: "Laptop", version: "2", environmentID: "laptop", plans: true)
    peer.facts.workspaceCapabilities = app.workspace.workspaceCapabilities
    app.computers = [peer]
    let w = app.workspace
    w.connected = false
    tour.open(try commander(tour), at: 3)
    try await soon("the laptop made it") { tour.plan == ComputerID.join("laptop", "plan-9") && tour.guide != nil }
    w.connected = true
    tour.place(try commander(tour), at: 3)
    tour.changePrices()
    try await soon("the prices changed there") {
      try await other.requests("sample.plan").contains { $0["change"] as? Bool == true }
    }
    #expect(await !home.calls.contains { $0.0 == "sample.plan" })
    await tour.askForSample()
    #expect(tour.samples == ["laptop"])
    await tour.removeSample()
    #expect(try await other.requests("sample.remove").count == 1)
    #expect(await !home.calls.contains { $0.0 == "sample.remove" })
    #expect(!tour.hasSample && tour.plan == nil && tour.note?.contains("/Laptop/shop") == true)
  }

  // 23
  @Test func theChatIsBackAfterAPageOfTheWalkthrough() throws {
    let (app, tour, _) = try tour(SamplePlans([SamplePlans.plan()]))
    let w = app.workspace
    w.update(.init(projects: w.shell.projects, chats: [Chat(id: "one", projectID: "trail", title: "One", status: .done, updatedAt: .now)]))
    w.open("one")
    for id in ["pulls", "usage"] {
      tour.openList()
      tour.open(try #require(tour.cards.first { $0.steps.first?.place == (id == "pulls" ? .pulls : .usage) }))
      #expect(w.page != nil || w.usageSheet != nil, "\(id)")
      tour.next()
      tour.close()
      #expect(w.page == nil && w.usageSheet == nil && w.focused?.id == "one", "\(id)")
    }
    w.openPage(.pulls)
    tour.openList()
    tour.open(try #require(tour.cards.first { $0.steps.first?.place == .usage }))
    tour.close()
    #expect(w.pageKind == .pulls)
  }

  // 24
  @Test func theButtonsOfTheCardTakeTheNewLook() throws {
    let (app, tour, _) = try tour(SamplePlans([]))
    tour.open(try #require(tour.cards.first { $0.steps.first?.place.isInSettings == false && $0.steps.first?.place != .example }))
    let guide = try #require(tour.guide)
    var look = app.workspace.p
    look.appLook = .terminal
    look.mode = .dark
    let style = Style(look)
    guide.update(style)
    #expect(guide.leave.contentTintColor == style.accent && guide.onward.contentTintColor == style.onAccent)
    #expect(guide.leave.squareCorners == style.terminal)
  }
}
