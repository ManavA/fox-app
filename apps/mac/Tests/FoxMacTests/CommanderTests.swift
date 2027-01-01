import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

actor SamplePlans: PlansHost {
  private(set) var list: [String: Any]
  private(set) var log = [(method: String, input: [String: JSONValue])]()
  private var refusal: FoxClientError?
  private var waits = false
  private var listeners = [AsyncThrowingStream<PlanList, Error>.Continuation]()

  init(_ plans: [[String: Any]], workflows: Bool = true, mayApprove: Bool = true, ask: String? = nil, askers: [[String: Any]]? = nil) {
    list = ["plans": plans, "workflows": workflows, "mayApprove": mayApprove]
    if let ask { list["ask"] = ask }
    if let askers { list["askers"] = askers }
  }

  func refuse(_ words: String?) { refusal = words.map { .rejected($0) } }
  func fail(_ error: FoxClientError?) { refusal = error }
  func wait(_ on: Bool) { waits = on }
  func set(_ key: String, _ value: Any?) { list[key] = value; tell() }
  func replace(_ plans: [[String: Any]]) { list["plans"] = plans; tell() }
  private func current() throws -> PlanList { try JSONDecoder().decode(PlanList.self, from: JSONSerialization.data(withJSONObject: list)) }
  private func tell() { for listener in listeners { if let value = try? current() { listener.yield(value) } } }
  private func add(_ listener: AsyncThrowingStream<PlanList, Error>.Continuation) {
    listeners.append(listener)
    do { listener.yield(try current()) } catch { listener.finish(throwing: error) }
  }
  nonisolated func plans(of chat: String?) -> AsyncThrowingStream<PlanList, Error> {
    AsyncThrowingStream { listener in Task { await add(listener) } }
  }

  func page<T: Decodable & Sendable>(_ method: String, _ input: [String: JSONValue]) async throws -> T {
    log.append((method, input))
    while waits { try await Task.sleep(for: .milliseconds(5)) }
    if let refusal { throw refusal }
    if method == "server.updateSettings" { set("workflows", true) }
    return try JSONDecoder().decode(T.self, from: Data("{}".utf8))
  }

  static func check(_ command: String, _ status: String, _ output: String = "") -> [String: Any] {
    ["check": ["type": "command", "command": command], "status": status, "exitCode": status == "passed" ? 0 : 1,
      "output": output, "durationMs": 2400]
  }
  static func result(_ project: String, _ name: String, _ status: String, problem: String? = nil, detail: String? = nil,
    before: [[String: Any]] = [], after: [[String: Any]] = [], tests: [String] = []) -> [String: Any]
  {
    ["project": project, "name": name, "status": status, "problem": problem ?? NSNull(), "detail": detail ?? NSNull(),
      "base": NSNull(), "commit": NSNull(), "threadId": "thread-" + project, "before": before, "after": after,
      "changedTests": tests, "files": NSNull()]
  }
  static func run(_ id: String, kind: String = "run", state: String = "ended", _ apps: [[String: Any]]) -> [String: Any] {
    ["runId": id, "version": 1, "kind": kind, "from": "a", "to": "b", "state": state, "startedAt": SamplePages.ago(1),
      "endedAt": NSNull(), "apps": apps]
  }
  static func plan(_ state: String = "draft", id: String = "plan-1", title: String = "New prices reach the shop", version: Int = 1,
    approved: Int? = nil, look: [String: Any]? = nil, runs: [[String: Any]] = [], thread: String? = "thread-plan") -> [String: Any]
  {
    ["planId": id, "threadId": thread ?? NSNull(), "state": state, "version": version,
      "body": ["title": title, "when": ["project": "prices", "folder": "/sample/prices", "branch": "main", "commits": "local"],
        "task": "Read the new prices and change the shop so that it shows them. Keep the order of the list.",
        "apps": [["project": "shop", "name": "Shop", "folder": "/sample/shop", "prepare": "npm install", "checks": ["npm test"],
          "env": ["SHOP_MODE"], "note": "The prices are in prices.json."],
          ["project": "print", "name": "Price list", "folder": "/sample/price-list", "checks": ["make check", "make spelling"]]],
        "agent": ["instanceId": "codex", "model": "gpt-sample", "options": [["id": "reasoningEffort", "value": "high"]]], "mode": "auto",
        "limits": ["atOnce": 2, "minutes": 30, "runsPerDay": 6]] as [String: Any],
      "approved": approved.map { ["version": $0, "at": SamplePages.ago(2), "by": "Fox"] as [String: Any] } ?? NSNull(),
      "look": look ?? NSNull(), "runs": runs, "updatedAt": SamplePages.ago(1)]
  }
}

@MainActor struct PlanStage {
  let app: Application
  let host: SamplePlans
  var w: Workspace { app.workspace }
  var page: CommanderPage { w.pages[.commander] as! CommanderPage }

  init(_ host: SamplePlans, server: any FoxServer = FixtureServer(sample: true), size: NSSize = NSSize(width: 1203, height: 800)) async throws {
    NSApplication.shared.setActivationPolicy(.prohibited)
    self.host = host
    app = Application(server: server, live: false)
    var stream = server.shell().makeAsyncIterator()
    app.workspace.update(try #require(try await stream.next()))
    app.workspace.connected = true
    app.workspace.serverInfo = .init(name: "Studio", version: "2", environmentID: "home", plans: true)
    app.main.setContentSize(size)
    let providers = try JSONDecoder().decode([Provider].self, from: Data("""
      [{"instanceId":"codex","driver":"codex","displayName":"Codex","models":[{"slug":"gpt-sample","name":"Sample model","capabilities":
      {"optionDescriptors":[{"id":"reasoningEffort","label":"Thinking","type":"select","options":[{"id":"high","label":"High"}]}]}}]}]
      """.utf8))
    app.workspace.pages[.commander] = CommanderPage(app.workspace.s, workspace: app.workspace) {
      [PlanSource(id: nil, name: "Studio", host: host, providers: providers)]
    }
    app.workspace.layoutSubtreeIfNeeded()
  }

  func open(_ id: String = "plan-1") async throws -> PlanView {
    w.openPage(.commander)
    try await settle { !page.busy }
    page.open(id)
    w.layoutSubtreeIfNeeded()
    return try #require(page.details.first { $0.id == id }?.view as? PlanView)
  }
}

@MainActor @Suite(.serialized) struct CommanderTests {
  private func decoded(_ plan: [String: Any]) throws -> Plan {
    try JSONDecoder().decode(Plan.self, from: JSONSerialization.data(withJSONObject: plan))
  }

  @Test func aPlanSaysHowItStands() throws {
    let done = SamplePlans.run("r1", [SamplePlans.result("shop", "Shop", "passed")])
    let going = SamplePlans.run("r2", state: "running", [])
    let trial = SamplePlans.run("r3", kind: "try", state: "running", [])
    let moved: [String: Any] = ["problem": "moved", "misses": 1, "held": false]
    let once: [String: Any] = ["problem": "git", "misses": 1, "held": false]
    let held: [String: Any] = ["problem": NSNull(), "misses": 0, "held": true]
    for (plan, workflows, view) in [
      (SamplePlans.plan(), true, Plan.View.draft), (SamplePlans.plan("on", approved: 1), true, .on),
      (SamplePlans.plan("on", approved: 1), false, .blocked), (SamplePlans.plan("on", approved: 1, look: moved), true, .blocked),
      (SamplePlans.plan("on", approved: 1, look: once), true, .on), (SamplePlans.plan("on", approved: 1, look: held), true, .blocked),
      (SamplePlans.plan("paused", approved: 1), true, .paused), (SamplePlans.plan("off", approved: 1, runs: [done]), true, .off),
      (SamplePlans.plan("on", approved: 1, runs: [going, done]), true, .running),
      (SamplePlans.plan("draft", runs: [trial]), true, .trying), (SamplePlans.plan("draft", runs: [trial]), false, .blocked),
    ] { #expect(try decoded(plan).view(workflows: workflows) == view) }
  }

  @Test func aLaterRunOfOneProjectKeepsTheResultOfTheOther() throws {
    let all = SamplePlans.run("r1", [SamplePlans.result("shop", "Shop", "failed"), SamplePlans.result("print", "Price list", "passed-tests-changed")])
    let one = SamplePlans.run("r2", [SamplePlans.result("shop", "Shop", "passed")])
    let plan = try decoded(SamplePlans.plan("on", approved: 1, runs: [one, all]))
    #expect(plan.results.map(\.status) == [.passed, .passedTestsChanged])
    #expect(plan.passed == 1)
    let trial = SamplePlans.run("r3", kind: "try", [SamplePlans.result("shop", "Shop", "unchanged")])
    #expect(try decoded(SamplePlans.plan("on", approved: 1, runs: [trial, one, all])).results.count == 1)
  }

  @Test func theListAndTheCardShowWhatThePersonSaysYesTo() async throws {
    let stage = try await PlanStage(SamplePlans([SamplePlans.plan(), SamplePlans.plan("off", id: "plan-2", title: "Weekly tidy")]))
    let view = try await stage.open()
    #expect(stage.page.model(0).words.contains("New prices reach the shop") && stage.page.model(0).words.contains("Not turned on"))
    let words = pageWords(view)
    for text in ["New commits are on main in the folder of prices", "/sample/prices", "Read the new prices", "Shop", "/sample/shop", "npm install",
      "npm test", "May read SHOP_MODE", "The prices are in prices.json.", "make spelling", "Codex · Sample model · Thinking: High · Auto",
      "2 at a time, 30 min per project, 6 runs in 24 hours", "You add the results yourself."] {
      #expect(words.contains(text), "\(text)")
    }
    #expect(pageButton(view, "Turn on")?.isEnabled == true && pageButton(view, "Try once")?.isEnabled == true)
    #expect(pageButton(view, "Remove") != nil && pageButton(view, "Turn off") == nil && pageButton(view, "Stop") == nil)
  }

  @Test func everyButtonSendsTheVersionThatThePersonSaw() async throws {
    let host = SamplePlans([SamplePlans.plan(version: 3)])
    let stage = try await PlanStage(host), view = try await stage.open()
    try #require(pageButton(view, "Try once")).invoke()
    try await settle { await host.log.count == 1 }
    let first = try #require(await host.log.first)
    #expect(first.method == "plan.action")
    #expect(first.input == ["planId": .string("plan-1"), "version": .number(3), "action": .string("try")])
    await host.replace([SamplePlans.plan(version: 3, runs: [SamplePlans.run("r1", kind: "try", state: "running",
      [SamplePlans.result("shop", "Shop", "working")])])])
    try await settle { pageButton(view, "Stop") != nil }
    #expect(pageWords(view).contains("Trying once") && pageWords(view).contains("Agent is working"))
    #expect(pageButton(view, "Try once")?.isEnabled == false && pageButton(view, "Remove") == nil)
    try #require(pageButton(view, "Stop")).invoke()
    try await settle { await host.log.last?.input["action"] == .string("turn-off") }
    await host.replace([SamplePlans.plan("on", version: 3, approved: 3)])
    try await settle { pageButton(view, "Turn off") != nil }
    #expect(pageButton(view, "Turn on") == nil)
  }

  @Test func theServersRefusalIsShown() async throws {
    let host = SamplePlans([SamplePlans.plan()])
    let stage = try await PlanStage(host), view = try await stage.open()
    await host.refuse("The plan changed. Look at it again first.")
    try #require(pageButton(view, "Turn on")).invoke()
    try await settle { view.problem != nil }
    #expect(pageWords(view).contains("The plan changed. Look at it again first."))
    #expect(pageButton(view, "Turn on")?.isEnabled == true)
  }

  @Test func anAppThatFoxDoesNotKnowMustAskFirst() async throws {
    let host = SamplePlans([SamplePlans.plan()], mayApprove: false, ask: "possible")
    let stage = try await PlanStage(host), view = try await stage.open()
    #expect(pageButton(view, "Turn on") == nil && pageButton(view, "Try once") == nil && pageButton(view, "Remove") == nil)
    #expect(pageWords(view).contains("Fox does not know that this app is yours"))
    try #require(pageButton(view, "Ask for permission")).invoke()
    try await settle { await host.log.last?.method == "plan.access" }
    #expect(await host.log.last?.input == ["action": .string("ask")])
    await host.set("ask", "sent")
    try await settle { pageButton(view, "Ask for permission") == nil }
    #expect(pageWords(view).contains("choose Allow."))
    await host.set("ask", nil)
    try await settle { pageWords(view).contains("This app cannot try plans or turn them on.") }
  }

  @Test func theFoxWindowAnswersAnAppThatAsks() async throws {
    let host = SamplePlans([], askers: [["sessionId": "s1", "label": "Browser", "address": "192.0.2.4"]])
    let stage = try await PlanStage(host)
    stage.w.openPage(.commander)
    try await settle { !stage.page.busy }
    stage.w.layoutSubtreeIfNeeded()
    #expect(pageWords(stage.page).contains("Browser (192.0.2.4) asks to try plans and turn them on."))
    try #require(pageButton(stage.page, "Allow")).invoke()
    try await settle { await host.log.count == 1 }
    #expect(await host.log.first?.input == ["action": .string("allow"), "sessionId": .string("s1")])
  }

  @Test func workflowsAreTurnedOnInThePlan() async throws {
    let host = SamplePlans([SamplePlans.plan()], workflows: false)
    let stage = try await PlanStage(host), view = try await stage.open()
    #expect(pageWords(view).contains("Plans need Workflows, which are off."))
    #expect(pageButton(view, "Turn on")?.isEnabled == false && pageButton(view, "Try once")?.isEnabled == false)
    try #require(pageButton(view, "Turn on Workflows")).invoke()
    try await settle { pageButton(view, "Turn on")?.isEnabled == true }
    #expect(await host.log.first?.input == ["patch": .object(["workflowsEnabled": .bool(true)])])
  }

  @Test func aPausedOrMovedPlanSaysWhy() async throws {
    let moved: [String: Any] = ["problem": "moved", "misses": 1, "held": false]
    let host = SamplePlans([SamplePlans.plan("paused", version: 2, approved: 2)])
    let stage = try await PlanStage(host), view = try await stage.open()
    #expect(pageWords(view).contains("Paused, because the same check failed in two runs."))
    #expect(pageButton(view, "Turn on") != nil)
    await host.replace([SamplePlans.plan("on", version: 2, approved: 1, look: moved)])
    try await settle { pageWords(view).contains("has another folder now.") }
    #expect(pageWords(view).contains("Version 1 goes on until you turn on this version."))
    #expect(pageButton(view, "Turn on") != nil && pageButton(view, "Turn off") != nil)
  }

  @Test func aResultOpensToItsProof() async throws {
    let run = SamplePlans.run("r1", [
      SamplePlans.result("shop", "Shop", "failed", problem: "git", detail: "fatal: no such ref",
        before: [SamplePlans.check("npm test", "passed")], after: [SamplePlans.check("npm test", "failed", "1 test failed: total")]),
      SamplePlans.result("print", "Price list", "passed-tests-changed", tests: ["tests/total.test.js"])])
    let host = SamplePlans([SamplePlans.plan("on", approved: 1, runs: [run])])
    let stage = try await PlanStage(host), view = try await stage.open()
    #expect(pageWords(view).contains("0 of 2 passed") && !pageWords(view).contains("fatal: no such ref"))
    try #require(pageButton(view, "Shop, Checks failed")).invoke()
    stage.w.layoutSubtreeIfNeeded()
    for text in ["Git reported a problem.", "fatal: no such ref", "Before the change", "On the agent's commit"] {
      #expect(pageWords(view).contains(text), "\(text)")
    }
    #expect(!pageWords(view).contains("1 test failed: total"))
    try #require(pageButton(view, "npm test, Failed")).invoke()
    stage.w.layoutSubtreeIfNeeded()
    #expect(pageWords(view).contains("1 test failed: total") && pageWords(view).contains("Exit code 1"))
    try #require(pageButton(view, "Price list, Checks passed, but tests or check settings were changed")).invoke()
    await host.set("workflows", false)
    try await settle { pageWords(view).contains("Plans need Workflows") }
    #expect(pageWords(view).contains("tests/total.test.js") && pageWords(view).contains("1 test failed: total"))
  }

  @Test func changeWritesTheRequestInThePlansChat() async throws {
    let fixture = FixtureServer(sample: true)
    var rows = fixture.shell().makeAsyncIterator()
    let chat = try #require(try await rows.next()?.chats.first)
    let stage = try await PlanStage(SamplePlans([SamplePlans.plan(thread: chat.id)])), view = try await stage.open()
    try #require(pageButton(view, "Change")).invoke()
    #expect(stage.w.page == nil && stage.w.focused?.id == chat.id)
    #expect(stage.w.focused?.draft.text == "Change the plan \"New prices reach the shop\" (plan-1): ")
  }

  @Test func commanderIsOneNamedAndPinnedChat() async throws {
    let fixture = FixtureServer(sample: true), probe = DraftServerProbe(fixture)
    let stage = try await PlanStage(SamplePlans([]), server: probe), w = stage.w
    var pins = [String]()
    w.sidebarShelfRequest = { action, chat, _ in pins.append(action + " " + chat) }
    w.openCommander(on: nil)
    let chat = try #require(w.focused)
    #expect(chat.draft.newChat != nil && chat.draft.text.isEmpty)
    var choices = try #require(chat.draft.newChat)
    choices.projectID = w.shell.projects.first?.id
    chat.draft.selection = .init(instanceId: "codex", model: "gpt-sample")
    try await chat.sendFirstMessage(choices, text: "keep prices equal", attachments: [])
    #expect(await probe.commands.contains {
      if case .firstMessage(let message) = $0 {
        return message.initialMessage.text == Workspace.commanderPrompt + "keep prices equal"
      }
      return false
    })
    try await settle { !pins.isEmpty }
    #expect(pins == ["thread.pin " + chat.id])
    #expect(await probe.commands.contains { if case .rename(chat.id, "Commander") = $0 { true } else { false } })
    w.newChat(choices.projectID)
    choices.commander = nil
    w.focused?.draft.text = "Something else"
    let other = try #require(w.focused)
    other.draft.selection = .init(instanceId: "codex", model: "gpt-sample")
    try await other.sendFirstMessage(choices, text: "Something else", attachments: [])
    try await Task.sleep(for: .milliseconds(80))
    #expect(pins.count == 1)
  }

  @Test func theViewMenuAndTheSearchOpenCommander() async throws {
    let stage = try await PlanStage(SamplePlans([]))
    let item = try #require(stage.app.catalog().first { $0.group == "View" && $0.title == "Commander" })
    item.run()
    #expect(stage.w.page is CommanderPage)
  }

  @Test func aChatNamesItsPlanAboveTheMessage() async throws {
    let box = try MessageBox()
    box.chat.planList = try JSONDecoder().decode(PlanList.self, from: JSONSerialization.data(withJSONObject:
      ["plans": [SamplePlans.plan()], "workflows": true, "mayApprove": true] as [String: Any]))
    box.chat.refreshNotice()
    let notice = try #require(box.chat.notice.notice)
    #expect(notice.kind == .plan && notice.text == "New prices reach the shop: Not turned on")
    #expect(notice.actions.map(\.title) == ["Show"])
  }

  @Test func showInAChatOpensThePlanOnceItIsThere() async throws {
    let stage = try await PlanStage(SamplePlans([SamplePlans.plan()]))
    stage.w.openPlan("plan-1")
    try await settle { stage.page.current == "plan-1" }
    #expect(stage.w.page is CommanderPage)
  }

  @Test func anEmptyPageOffersCommanderOnce() async throws {
    let host = SamplePlans([]), stage = try await PlanStage(host)
    stage.w.openPage(.commander)
    try await settle { !stage.page.busy }
    func offers() -> Int { pageViews(stage.page).filter { $0.accessibilityLabel() == "Open Commander" && !$0.isHiddenOrHasHiddenAncestor }.count }
    try await settle { offers() == 1 }
    await host.replace([SamplePlans.plan()])
    try await settle { stage.page.rows.count == 1 }
    #expect(offers() == 1 && stage.page.tools.count == 1)
  }

  @Test func aSmallWindowShowsEveryButton() async throws {
    let stage = try await PlanStage(SamplePlans([SamplePlans.plan()], mayApprove: true), size: NSSize(width: 640, height: 480))
    let view = try await stage.open()
    for name in ["Turn on", "Try once", "Change", "Remove"] {
      let button = try #require(pageButton(view, name))
      #expect(view.bounds.contains(button.convert(button.bounds, to: view)), "\(name)")
    }
    #expect(view.body.frame.height > 120)
    let w = stage.w, title = stage.page.heading
    #expect(!title.convert(title.bounds, to: w).intersects(w.toggle.convert(w.toggle.bounds, to: w)))
  }
}
