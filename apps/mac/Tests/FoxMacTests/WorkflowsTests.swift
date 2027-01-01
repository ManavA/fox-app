import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

actor SampleWorkflows: WorkflowHost {
  private(set) var log = [(method: String, input: [String: JSONValue])]()
  private var refusals = [String: String]()
  private var enabled = true
  private var paused = false
  private var error = "The map server did not answer."
  func fail(_ words: String) { error = words }
  private var listeners = [AsyncThrowingStream<WorkflowUpdate, Error>.Continuation]()
  func refuse(_ method: String, _ words: String?) { refusals[method] = words }
  func turnOff() { enabled = false }
  func pause() { paused = true }
  func calls(_ method: String) -> [[String: JSONValue]] { log.filter { $0.method == method }.map(\.input) }
  var watchers: Int { listeners.count }

  static func at(_ minutes: Double) -> String { Date.now.addingTimeInterval(-minutes * 60).ISO8601Format() }
  static func run(_ id: String, _ workflow: String, _ title: String, _ status: String, detail: String? = nil, result: Any? = nil,
    started: Double, updated: Double, ended: Double? = nil, parent: String? = nil, step: String? = nil) -> [String: Any] {
    ["runId": id, "workflow": workflow, "version": 1, "title": title, "status": status, "detail": detail as Any? ?? NSNull(),
      "result": result ?? NSNull(), "pauses": 0, "retired": false, "resumesAt": NSNull(), "parentRunId": parent as Any? ?? NSNull(),
      "parentStep": step as Any? ?? NSNull(), "startedAt": at(started), "updatedAt": at(updated), "endedAt": ended.map(at) as Any? ?? NSNull()]
  }
  static var question: [String: Any] { ["runId": "release", "name": "publish", "askedAt": at(4),
    "request": ["title": "Publish version 2.4?", "data": ["body": "All **214 tests** passed. The notes name three changes."],
      "links": [["label": "Release notes", "url": "https://example.test/notes"]], "choices": ["Publish", "Hold"],
      "choiceDetails": [["value": "Publish", "description": "Uploads the build for everybody."], ["value": "Hold", "description": "Keeps the build.", "requireReason": true]]] as [String: Any]]
  }
  static var runs: [[String: Any]] {
    [run("price", "watch-page", "Watch the ticket price", "waiting", detail: "sleep 08:00", started: 2000, updated: 50),
      run("release", "release", "Release 2.4", "waiting", detail: "ask publish", started: 30, updated: 4),
      run("triage", "triage", "Sort new issues", "waiting", detail: "agent Codex", started: 9, updated: 1),
      run("map", "check-map", "Check the map data", "paused", detail: "The map server did not answer.", started: 90, updated: 20),
      run("weekly", "report", "Weekly report", "completed", result: "Sent to three people.", started: 500, updated: 480, ended: 480),
      run("old", "report", "Report of last week", "skipped", started: 9000, updated: 9000, ended: 9000)]
  }
  static func step(_ name: String, _ kind: String, _ status: String, detail: String? = nil, thread: String? = nil, result: Any? = nil,
    started: Double, ended: Double? = nil) -> [String: Any] {
    ["name": name, "kind": kind, "status": status, "attempts": status == "failed" ? 3 : 1, "detail": detail as Any? ?? NSNull(),
      "threadId": thread as Any? ?? NSNull(), "environmentId": NSNull(), "result": result ?? NSNull(), "said": NSNull(),
      "startedAt": at(started), "endedAt": ended.map(at) as Any? ?? NSNull()]
  }
  static var steps: [[String: Any]] {
    [step("read version", "step", "completed", started: 30, ended: 30), step("read notes", "step", "completed", started: 30, ended: 30),
    step("write the notes", "agent", "completed", thread: "notes", result: "Three changes, in plain words.", started: 29, ended: 22),
    step("run the tests", "step", "completed", result: ["passed": 214, "failed": 0], started: 22, ended: 5),
    step("publish", "ask", "running", started: 4)]
  }

  func page<T: Decodable & Sendable>(_ method: String, _ input: [String: JSONValue]) async throws -> T {
    log.append((method, input))
    if let words = refusals[method] { throw FoxClientError.rejected(words) }
    let id = input["runId"]?.phrase ?? ""
    let answer: Any
    switch method {
    case "server.getSettings": answer = ["workflowsEnabled": enabled]
    case "server.updateSettings": enabled = true; answer = [String: Any]()
    case "workflows.get":
      let failed = [Self.step("read the map", "step", "failed", detail: error, started: 21, ended: 20)]
      answer = ["run": Self.runs.first { $0["runId"] as? String == id }!, "steps": id == "release" ? Self.steps : id == "map" ? failed : [],
        "references": id == "release" ? [["kind": "pullRequest", "key": "3000", "title": "Draw the legend", "url": "https://github.com/sample/trail-map/pull/3000",
          "state": "merged", "address": ["projectId": "trail-map"]] as [String: Any]] : [], "questions": id == "release" ? [Self.question] : []] as [String: Any]
    case "workflows.getDefinition":
      answer = ["directory": "/sample/workflows", "problems": [Any](), "files": [
        ["name": "release.ts", "source": "export default workflow(\"release\", async (run) => {\n  const notes = await run.agent(\"write the notes\");\n  await run.ask(\"publish\", { choices: [\"Publish\", \"Hold\"] });\n});", "workflows": ["release"], "problems": [Any]()],
        ["name": "map.ts", "source": "export default workflow(\"check-map\"", "workflows": [String](), "problems": [["message": "Expected a closing bracket.", "line": 1] as [String: Any]]],
      ] as [[String: Any]]] as [String: Any]
    default: answer = [String: Any]()
    }
    return try JSONDecoder().decode(T.self, from: JSONSerialization.data(withJSONObject: answer))
  }

  private static func update(_ value: [String: Any]) -> WorkflowUpdate {
    try! JSONDecoder().decode(WorkflowUpdate.self, from: JSONSerialization.data(withJSONObject: value))
  }
  private func add(_ listener: AsyncThrowingStream<WorkflowUpdate, Error>.Continuation) {
    listeners.append(listener)
    listener.yield(Self.update(["workflows": ["release", "report"].map { ["name": $0, "triggers": [String]()] as [String: Any] },
      "runs": Self.runs, "questions": [Self.question]]))
  }
  func change(_ runs: [[String: Any]], removed: [String] = [], closed: [[String: Any]] = []) {
    listeners.forEach { $0.yield(Self.update(["_tag": "Change", "runs": runs, "removed": removed, "questions": [Any](), "closed": closed])) }
  }
  func drop() {
    let all = listeners
    listeners = []
    all.forEach { $0.finish(throwing: FoxClientError.disconnected) }
  }
  nonisolated func workflowUpdates() -> AsyncThrowingStream<WorkflowUpdate, Error> {
    AsyncThrowingStream { listener in Task { await self.add(listener) } }
  }
}

@Suite(.serialized) @MainActor struct WorkflowsTests {
  @MainActor struct Stage {
    let base: PageStage, host: SampleWorkflows, page: WorkflowsPage
    var w: Workspace { base.w }
  }
  static func stage(_ host: SampleWorkflows = SampleWorkflows(), size: NSSize = NSSize(width: 1203, height: 800), preferences: Preferences? = nil) async throws -> Stage {
    let base = try await PageStage(size: size)
    if let preferences { base.w.apply(preferences) }
    let page = WorkflowsPage(base.w.s, workspace: base.w, sources: { [PageSource(id: nil, name: "Studio", host: host)] }, cache: nil)
    base.w.pages[.workflows] = page
    base.w.openPage(.workflows)
    try await settle { !page.busy }
    page.layoutSubtreeIfNeeded()
    return Stage(base: base, host: host, page: page)
  }
  static func open(_ stage: Stage, _ id: String) async throws -> WorkflowRunView {
    stage.page.open("run:" + id)
    let view = try #require(stage.page.details.last?.view as? WorkflowRunView)
    try await settle { view.detail != nil }
    return view
  }
  private func titles(_ page: WorkflowsPage) -> [String] {
    page.arrange().compactMap { if case .entry(let index) = $0 { page.model(index).title } else { nil } }
  }

  @Test func aPauseThatEndsByItselfWaitsForNobody() throws {
    func node(_ resumesAt: String?) throws -> WorkflowNode {
      var child = SampleWorkflows.run("child", "check-map", "Check the map data", "paused", started: 9, updated: 2, parent: "lead")
      child["resumesAt"] = resumesAt as Any? ?? NSNull()
      let list: [String: Any] = ["workflows": [Any](), "questions": [Any](),
        "runs": [SampleWorkflows.run("lead", "release", "Release 2.4", "waiting", detail: "agent Codex", started: 10, updated: 1), child]]
      let decoded = try JSONDecoder().decode(WorkflowList.self, from: JSONSerialization.data(withJSONObject: list))
      return try #require(WorkflowNode.tree(decoded).first)
    }
    #expect(try node(nil).needsPerson && node(nil).state.word == "Needs you")
    #expect(try !node(SampleWorkflows.at(-60)).needsPerson && node(SampleWorkflows.at(-60)).state.word == "Working")
  }

  @Test func whatNeedsThePersonComesFirst() async throws {
    let stage = try await Self.stage(); defer { stage.base.end() }
    #expect(titles(stage.page) == ["Release 2.4", "Check the map data", "Sort new issues", "Watch the ticket price", "Weekly report"])
    #expect((0..<5).map { stage.page.model($0).status?.text } == ["Needs you", "Paused", "Working", "Sleeping", "Finished"])
    stage.page.showWaiting(true)
    #expect(titles(stage.page) == ["Check the map data", "Publish version 2.4?"], "A paused run waits for the person too.")
    await stage.host.change([SampleWorkflows.run("map", "check-map", "Check the map data", "completed", started: 90, updated: 0, ended: 0)],
      closed: [["runId": "release", "name": "publish"]])
    try await settle { titles(stage.page).isEmpty }
    #expect(pageWords(stage.page).contains("Nothing waits on you."))
  }

  @Test func theFilterCountsOnlyWhatItDoes() async throws {
    let stage = try await Self.stage(); defer { stage.base.end() }
    func badge() -> Int? { pageViews(stage.page).lazy.compactMap { $0 as? PageControl }.first { $0.caption == "Filter" }?.badge }
    let menu = stage.page.filterMenu()
    func press(_ menu: NSMenu, _ title: String) -> Bool {
      for item in menu.items {
        if item.title == title, let item = item as? ChatMenuItem { item.run?(); return true }
        if let inner = item.submenu, press(inner, title) { return true }
      }
      return false
    }
    #expect(press(menu, "Show 1 skipped"))
    #expect(badge() == 1)
    stage.page.showWaiting(true)
    #expect(badge() == 0)
  }

  private func editor(_ view: NSView) -> PageEditor? { pageViews(view).lazy.compactMap { $0 as? PageEditor }.first }
  private func type(_ words: String, in view: NSView) throws {
    let editor = try #require(editor(view))
    editor.text.string = words
    editor.text.didChangeText()
  }

  @Test func theChoiceAboveTheFieldTakesTheTypedReason() async throws {
    let stage = try await Self.stage(); defer { stage.base.end() }
    let view = try await Self.open(stage, "release")
    try #require(pageButton(view, "Add a reason for Publish")).invoke()
    try type("Ship after five.", in: view)
    try #require(pageButton(view, "Publish")).invoke()
    try await settle { await stage.host.calls("workflows.answer").count == 1 }
    #expect(await stage.host.calls("workflows.answer").last?["reason"] == .string("Ship after five."))
    try await settle { editor(view) == nil }
  }

  @Test func aTypedReasonOutlivesOtherAnswersAndResume() async throws {
    let stage = try await Self.stage(); defer { stage.base.end() }
    let view = try await Self.open(stage, "release")
    try #require(pageButton(view, "Hold")).invoke()
    try type("Wait for the notes.", in: view)
    view.send("workflows.resume", ["runId": .string("release")], "No.")
    try await settle { await stage.host.calls("workflows.resume").count == 1 && pageButton(view, "Stop")?.isEnabled == true }
    #expect(editor(view)?.text.string == "Wait for the notes.")
    let other = try JSONDecoder().decode(WorkflowQuestion.self, from: JSONSerialization.data(withJSONObject:
      SampleWorkflows.question.merging(["name": "tell"]) { $1 }))
    view.answer(other, "Publish")
    try await settle { await stage.host.calls("workflows.answer").count == 1 && pageButton(view, "Stop")?.isEnabled == true }
    #expect(editor(view)?.text.string == "Wait for the notes.")
  }

  @Test func aTouchedPullRequestOpensOnTheComputerOfItsRun() async throws {
    let stage = try await PageStage(); defer { stage.end() }
    let w = stage.w, pages = SamplePages(), host = SampleWorkflows()
    w.pages[.pulls] = PullRequestsPage(w.s, workspace: w, sources: { [PageSource(id: nil, name: "Studio", host: stage.host), PageSource(id: "lab", name: "Lab", host: pages)] }, cache: nil)
    let page = WorkflowsPage(w.s, workspace: w, sources: { [PageSource(id: "lab", name: "Lab", host: host)] }, cache: nil)
    w.openPage(.pulls)
    let pulls = try #require(w.page as? PullRequestsPage)
    try await settle { pulls.listing != nil && !pulls.busy }
    w.pages[.workflows] = page
    w.openPage(.workflows)
    try await settle { page.list != nil }
    page.open("run:release")
    let view = try #require(page.details.last?.view as? WorkflowRunView)
    try await settle { view.detail != nil }
    try #require(pageButton(view, "Draw the legend · merged")).invoke()
    let opened = try #require((w.page as? PullRequestsPage)?.details.last?.view as? PullRequestView)
    #expect(opened.ref["projectId"] == .string(ComputerID.join("lab", "trail-map")))
  }

  @Test func aLongResultCanBeReadToItsEnd() async throws {
    let words = String(repeating: "The server did not answer. ", count: 40) + "Last line."
    let host = SampleWorkflows()
    await host.fail(words)
    let stage = try await Self.stage(host); defer { stage.base.end() }
    let view = try await Self.open(stage, "map")
    func told() -> String { pageViews(view).compactMap { ($0 as? WorkflowStepRow)?.told.stringValue }.joined() }
    #expect(!told().contains("Last line."))
    try #require(pageButton(view, "Show more")).invoke()
    #expect(told().contains("Last line."))
    try #require(pageButton(view, "Show less")).invoke()
    #expect(!told().contains("Last line."))
  }

  @Test func theListFollowsTheRunsAndComesBackAfterALoss() async throws {
    let stage = try await Self.stage(); defer { stage.base.end() }
    await stage.host.change([SampleWorkflows.run("release", "release", "Release 2.4", "completed", started: 30, updated: 0, ended: 0)],
      removed: ["triage"], closed: [["runId": "release", "name": "publish"]])
    try await settle { stage.page.list?.questions.isEmpty == true }
    #expect(titles(stage.page) == ["Check the map data", "Watch the ticket price", "Release 2.4", "Weekly report"])
    await stage.host.drop()
    try await settle { stage.page.problem != nil }
    #expect(titles(stage.page).count == 4, "The last answer stays.")
    stage.page.reload()
    try await settle { await stage.host.watchers == 1 && stage.page.problem == nil }
    stage.w.closePage()
    stage.w.openPage(.workflows)
    try await settle { await stage.host.watchers == 2 }
  }

  @Test func aRunShowsItsStepsAndAQuestionIsAnsweredWithAReason() async throws {
    let stage = try await Self.stage(); defer { stage.base.end() }
    let view = try await Self.open(stage, "release")
    let words = pageWords(view)
    for part in ["Release 2.4", "Publish version 2.4?", "Uploads the build for everybody.", "write the notes", "passed: 214", "read version, read notes", "Draw the legend · merged"] {
      #expect(words.contains(part), "\(part)")
    }
    try #require(pageButton(view, "Hold")).invoke()
    #expect(await stage.host.calls("workflows.answer").isEmpty)
    #expect(pageWords(view).contains("Hold needs a reason."))
    let editor = try #require(pageViews(view).lazy.compactMap { $0 as? PageEditor }.first)
    editor.text.string = "Wait for the notes."
    editor.text.didChangeText()
    await stage.host.refuse("workflows.answer", "Already answered")
    editor.submit()
    try await settle { pageWords(view).contains("Already answered") }
    #expect(pageViews(view).lazy.compactMap { $0 as? PageEditor }.first?.text.string == "Wait for the notes.")
    await stage.host.refuse("workflows.answer", nil)
    pageViews(view).lazy.compactMap { $0 as? PageEditor }.first?.submit()
    try await settle { await stage.host.calls("workflows.answer").count == 2 }
    #expect(await stage.host.calls("workflows.answer").last == ["runId": .string("release"), "name": .string("publish"), "choice": .string("Hold"), "reason": .string("Wait for the notes.")])
  }

  @Test func aPausedRunGoesOnAndStopAsksFirst() async throws {
    let stage = try await Self.stage(); defer { stage.base.end() }
    let view = try await Self.open(stage, "map")
    #expect(pageWords(view).contains("try 3"))
    try #require(pageButton(view, "Resume")).invoke()
    try await settle { await stage.host.calls("workflows.resume").count == 1 }
    try await settle { pageButton(view, "Stop")?.isEnabled == true }
    try #require(pageButton(view, "Stop")).invoke()
    #expect(await stage.host.calls("workflows.cancel").isEmpty)
    let sheet = try #require(stage.base.app.main.attachedSheet)
    #expect(pageButton(try #require(sheet.contentView), "Stop run") != nil)
    #expect(pageWords(try #require(sheet.contentView)).contains("Stop Check the map data?"))
    stage.base.app.main.endSheet(sheet)
  }

  @Test func workflowsThatAreOffCanBeTurnedOnHere() async throws {
    let host = SampleWorkflows()
    await host.turnOff()
    let stage = try await Self.stage(host); defer { stage.base.end() }
    #expect(await host.watchers == 0)
    try #require(pageButton(stage.page, "Turn on Workflows")).invoke()
    try await settle { stage.page.list != nil }
    #expect(await host.calls("server.updateSettings").first == ["patch": .object(["workflowsEnabled": .bool(true)])])
  }

  @Test func theFilesShowTheirTextAndTheirProblems() async throws {
    let stage = try await Self.stage(); defer { stage.base.end() }
    stage.page.open("definitions")
    let view = try #require(stage.page.details.last?.view as? WorkflowFilesView)
    try await settle { view.files != nil }
    #expect(pageWords(view).contains("Line 1: Expected a closing bracket.") && !pageWords(view).contains("export default"))
    view.toggle("release.ts")
    #expect(pageWords(view).contains("export default workflow(\"release\""))
    #expect(pageButton(view, "Open in editor") != nil)
  }

  @Test func theMenuOpensThePage() async throws {
    let stage = try await PageStage(); defer { stage.end() }
    #expect(stage.w.commands.contains { $0.title == "Workflows" && $0.group == "View" })
  }

  @Test(.enabled(if: ParityPictures.folder != nil)) func pictures() async throws {
    let root = URL(filePath: try #require(ParityPictures.folder))
    for name in ["light", "dark", "strong"] {
      for width in [900, 1203, 1920] {
        var preferences = Preferences()
        preferences.mode = name == "light" ? .light : .dark
        if name == "strong" { preferences.chooseTheme(try #require(Look.allCases.first { $0.id == "fox-synthwave" }), for: .dark) }
        let stage = try await Self.stage(size: NSSize(width: width, height: 760), preferences: preferences)
        defer { stage.base.end() }
        func shot(_ part: String) throws {
          stage.w.layoutSubtreeIfNeeded()
          let rep = try #require(stage.w.bitmapImageRepForCachingDisplay(in: stage.w.bounds))
          stage.w.cacheDisplay(in: stage.w.bounds, to: rep)
          try #require(rep.representation(using: .png, properties: [:])).write(to: root.appending(path: "workflows-\(part)-\(name)-\(width).png"))
        }
        try shot("list")
        _ = try await Self.open(stage, "release")
        try shot("run")
        _ = try await Self.open(stage, "map")
        try shot("paused")
        stage.page.open("definitions")
        let files = try #require(stage.page.details.last?.view as? WorkflowFilesView)
        try await settle { files.files != nil }
        files.toggle("release.ts")
        try shot("files")
      }
    }
  }
}
