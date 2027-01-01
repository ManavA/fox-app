import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

@Suite(.serialized) @MainActor struct NeedsYouTests {
  private static let noon = "2026-12-31T12:00:00Z", later = "2026-12-31T12:10:00Z"

  private func row(_ status: String, _ more: [String: Any] = [:]) throws -> Chat {
    let base: [String: Any] = ["id": "a", "projectId": "p", "title": "Chat", "status": status, "updatedAt": Self.noon,
      "lineage": [String: Any](), "latestRunId": "r", "latestRunCompletedAt": Self.noon]
    let data = try JSONSerialization.data(withJSONObject: base.merging(more) { $1 })
    return try JSONDecoder().decode(WireThread.self, from: data).row
  }
  private func time(_ text: String) -> Date? { try? Date(text, strategy: .iso8601) }

  @Test func aRequestComesFirst() throws {
    let asked: [String: Any] = ["id": "q", "summary": "Which region?", "createdAt": Self.later, "kind": "user_input"]
    let question = try row("waiting", ["pendingRuntimeRequest": asked, "pendingGuestMessageCount": 2])
    #expect(question.need == Need(.question, since: time(Self.later), detail: "Which region?"))
    let command = try row("waiting", ["pendingRuntimeRequest": asked.merging(["kind": "command"]) { $1 }])
    #expect(command.need?.reason == .permission && command.needsYou)
  }

  @Test func aFinishedPlanWaits() throws {
    let plan: [String: Any] = ["interactionMode": "plan", "hasActionableProposedPlan": true]
    let waits = try row("completed", plan)
    #expect(waits.needsYou && waits.need == Need(.plan, since: time(Self.noon)))
    #expect(waits.sidebarRequestDetail == "Plan ready. Start or change it")
    for other in [try row("completed", ["hasActionableProposedPlan": true]), try row("running", plan),
      try row("completed", plan.merging(["settledOverride": "settled"]) { $1 }), try row("interrupted", plan)] {
      #expect(other.need == nil && !other.needsYou)
    }
  }

  @Test func aGuestAndAWorkerElsewhereWait() throws {
    let guest = try row("completed", ["pendingGuestMessageCount": 1, "pendingGuestMessageAt": Self.later, "settledOverride": "settled"])
    #expect(guest.need == Need(.guest, since: time(Self.later)) && guest.need?.asks == true)
    let old = try row("completed", ["pendingGuestMessageCount": 1])
    #expect(old.need == Need(.guest))
    let there = try row("running", ["pendingBackgroundTasks": [["kind": "subagent", "description": "Tests", "needsUserAction": true,
      "needsUserActionAt": Self.later, "asksThere": ["environmentId": "e", "threadId": "t", "label": "Studio"]]]])
    #expect(there.need == Need(.permission, since: time(Self.later), detail: "Tests", computer: "Studio"))
    #expect(there.sidebarRequestDetail == "Needs your approval on Studio")
    let here = try row("running", ["pendingBackgroundTasks": [["kind": "monitor", "description": "Sign in to the shop",
      "needsUserAction": true, "needsUserActionAt": Self.later]]])
    #expect(here.need == Need(.question, since: time(Self.later), detail: "Sign in to the shop"))
    #expect(here.sidebarRequestDetail == "Waits for you · Sign in to the shop")
  }

  @Test func aFailureWaitsUntilItIsSeen() throws {
    let fresh = try row("failed", ["lastError": "\n  The disk is full.\nMore"])
    #expect(fresh.need == Need(.failed, since: time(Self.noon), detail: "The disk is full."))
    #expect(fresh.sidebarRequestDetail == "Stopped: The disk is full." && fresh.failed == true)
    let seen = try row("failed", ["lastVisitedAt": Self.later])
    #expect(seen.need == nil && !seen.needsYou && seen.failed == true)
    #expect(try row("failed", ["lastVisitedAt": "2026-12-31T11:00:00Z"]).needsYou)
  }

  @Test func aLimitWaitsUnlessFoxGoesOnByItself() throws {
    let limit: [String: Any] = ["lastErrorClass": "usage_limit", "lastVisitedAt": Self.later]
    #expect(try row("failed", limit).need?.reason == .limit)
    let alone = limit.merging(["limitRecovery": ["runId": "r", "resetAt": Self.later, "autoResume": true]]) { $1 }
    #expect(try row("failed", alone).need == nil)
  }

  @Test func aRunThatOnlyWaitsForItsWorkersIsWork() throws {
    let waiting = try row("waiting")
    #expect(waiting.status == .working && waiting.need == nil)
  }

  private func stage(_ chats: [Chat], _ rows: [String: [ChatMessage]] = [:]) -> (Application, AnswerServer) {
    let server = AnswerServer(rows)
    let app = Application(server: server, live: false)
    app.workspace.connected = true
    app.workspace.update(ShellState(projects: [Project(id: "p", name: "trail-map", path: "/sample/trail-map")], chats: chats))
    return (app, server)
  }
  private func waiting(_ id: String, _ title: String, _ need: Need, parent: String? = nil) -> Chat {
    var chat = Chat(id: id, projectID: "p", title: title, status: .needsYou, updatedAt: .now, parentID: parent)
    chat.need = need
    chat.requestAt = need.asks ? need.since : nil
    return chat
  }

  @Test func onePlaceShowsWhoWhyAndSinceWhen() async throws {
    let lead = Chat(id: "lead", projectID: "p", title: "New map", status: .working, updatedAt: .now)
    let worker = waiting("w", "Tests", Need(.question, since: .now.addingTimeInterval(-120)), parent: "lead")
    let plan = waiting("plan", "Price list", Need(.plan, since: .now.addingTimeInterval(-3600)))
    let guest = waiting("guest", "Help desk", Need(.guest))
    let done = Chat(id: "done", projectID: "p", title: "Old", status: .done, updatedAt: .now)
    let (app, _) = stage([lead, worker, plan, guest, done])
    let list = AlertsList(app.workspace, onlyNeeds: true) { _ in }
    list.refresh()
    #expect(Set(list.order) == ["w", "plan", "guest"] && list.order.first == "plan")
    #expect(list.rows["w"]?.accessibilityLabel()?.hasPrefix("New map · Tests") == true)
    #expect(list.rows["plan"]?.accessibilityLabel() == "Price list, Plan ready. Start or change it, 1h")
    #expect(list.rows["guest"]?.accessibilityLabel() == "Help desk, A guest sent a message")
    app.workspace.update(ShellState(projects: [], chats: [done]))
    list.refresh()
    #expect(list.order.isEmpty && list.emptyText == "No agent needs you")
  }

  @Test func aPlanStartsFromTheList() async throws {
    var text = ChatMessage(id: "m", role: .assistant, text: "# Price list\n\n1. Read", createdAt: .now)
    text.proposedPlan = true
    text.planID = "the-plan"
    let (app, server) = stage([waiting("plan", "Price list", Need(.plan, since: .now))], ["plan": [text]])
    var opened = [String]()
    let list = AlertsList(app.workspace, onlyNeeds: true) { opened.append($0) }
    list.refresh()
    try await soon("plan shown") { list.card.message?.id == "m" }
    list.frame.size = NSSize(width: AlertsList.width, height: list.fullHeight)
    list.layoutSubtreeIfNeeded()
    let change = list.card.subviews.compactMap { $0 as? NSButton }.first { $0.title == "Open chat" }
    #expect(change?.isHidden == false && (change?.frame.width ?? 0) > 1)
    list.card.implementPlan()
    try await soon("started") { await server.sent.contains { if case .implementPlan("plan", "the-plan", _) = $0 { true } else { false } } }
    #expect(list.order.isEmpty && opened.isEmpty)
  }

  @Test func whatHasNoAnswerHereOpensItsChat() async throws {
    let (app, _) = stage([waiting("f", "Broken", Need(.failed, since: .now, detail: "The disk is full."))])
    var opened = [String]()
    let list = AlertsList(app.workspace, onlyNeeds: true) { opened.append($0) }
    list.refresh()
    #expect(list.expanded == nil)
    list.activate("f")
    #expect(opened == ["f"])
  }

  @Test func theButtonAndTheMenuOpenThePlace() async throws {
    let (app, _) = stage([waiting("a", "One", Need(.question, since: .now))])
    var shown = 0
    let before = app.workspace.current?.id
    app.attention.showNeeds = { _ in shown += 1 }
    app.workspace.needsAttention.invoke()
    #expect(shown == 1 && app.workspace.current?.id == before)
    app.workspace.performCommand("Needs you")
    #expect(shown == 2 && app.menuState("Needs you").enabled)
  }

  @Test func aMutedChatWaitsNowhere() throws {
    let (app, _) = stage([waiting("a", "One", Need(.question, since: .now)), waiting("b", "Two", Need(.question, since: .now))])
    let w = app.workspace
    func offered() -> Set<String> { Set(w.paletteHome([]).filter { $0.group == "Needs you" }.compactMap(\.chatID)) }
    #expect(offered() == ["a", "b"] && app.menuState("Next Chat Needing Attention").enabled)
    w.toggleTabMute(.chat("a"))
    w.toggleTabMute(.chat("b"))
    #expect(w.sidebar.attentionChats.isEmpty && offered().isEmpty && !app.menuState("Next Chat Needing Attention").enabled)
  }

  @Test func aRequestInAPutAwayChatCounts() throws {
    var asks = waiting("a", "One", Need(.permission, since: .now)), plan = waiting("b", "Two", Need(.plan, since: .now))
    asks.settledOverride = "settled"
    plan.settledOverride = "settled"
    let (app, _) = stage([asks, plan])
    #expect(app.workspace.sidebar.attentionChats.map(\.id) == ["a"])
  }
}
