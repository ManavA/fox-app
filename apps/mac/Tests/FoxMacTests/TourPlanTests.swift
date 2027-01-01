import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

/// A computer with Commander, and the sample of the walkthrough when `sample` is set.
actor TourPlanServer: FoxServer, ProjectSettingsHost, PlansHost {
  private nonisolated let base = AnswerServer()
  nonisolated let plans: SamplePlans
  private(set) var calls = [(String, [String: JSONValue])]()
  private var refusal: String?
  private var hasPlan = false
  private var waits = false
  private var planID = "plan-1"
  init(_ plans: SamplePlans) { self.plans = plans }
  func refuse(_ words: String?) { refusal = words }
  func wait(_ on: Bool) { waits = on }
  func make(_ id: String) { planID = id }

  nonisolated func plans(of chat: String?) -> AsyncThrowingStream<PlanList, Error> { plans.plans(of: chat) }
  func page<T: Decodable & Sendable>(_ method: String, _ input: [String: JSONValue]) async throws -> T { try await plans.page(method, input) }
  nonisolated func connection() -> AsyncStream<ConnectionState> { base.connection() }
  nonisolated func shell() -> AsyncThrowingStream<ShellState, Error> { base.shell() }
  nonisolated func chat(_ id: ChatID) -> AsyncThrowingStream<ChatUpdate, Error> { base.chat(id) }
  func send(_ command: FoxCommand) async throws { try await base.send(command) }
  func providers() async throws -> [Provider] { [] }
  func folders(_ path: String) async throws -> [ServerFolder] { [] }
  nonisolated func terminals() -> AsyncThrowingStream<[TerminalInfo], Error> { base.terminals() }
  nonisolated func terminal(_ ref: TerminalRef, size: TerminalSize) -> any TerminalSession { base.terminal(ref, size: size) }
  func projectSettingsAsset(_ resource: [String: String]) async throws -> Data { Data() }
  func projectRemovalSnapshot() async throws -> ProjectRemovalSnapshot { throw FoxClientError.invalidFrame }
  func projectSettingsRequest(_ method: String, _ input: [String: JSONValue]) async throws -> JSONValue {
    calls.append((method, input))
    switch method {
    case "sample.plan":
      while waits { try await Task.sleep(for: .milliseconds(5)) }
      if let refusal { throw FoxClientError.rejected(refusal) }
      hasPlan = true
      return .object(["planId": .string(planID)])
    case "sample.status": return .object(["sample": .null, "parentPath": .string("/sample"), "hasPlan": .bool(hasPlan)])
    case "sample.remove":
      hasPlan = false
      return .object(["projectId": .null, "keptFolder": .null, "keptFolders": .array([.string("/sample/shop")])])
    default: throw FoxClientError.unknownRequest
    }
  }
}

@Suite(.serialized) @MainActor struct TourPlanTests {
  static func stage(_ plans: SamplePlans, plansHere: Bool = true, sample: Bool = true, edition: TourEdition = .direct,
    size: NSSize = NSSize(width: 1203, height: 800), look: Preferences = Preferences(), operates: Bool = true) throws -> (Application, Tour, TourPlanServer)
  {
    let server = TourPlanServer(plans)
    let app = Application(server: server, live: false)
    app.main.setContentSize(size)
    let w = app.workspace
    w.apply(look)
    w.update(.init(projects: [Project(id: "trail", name: "Trail", path: "/sample/trail")]))
    w.permissions = operates ? ["filesystem:read", "orchestration:operate"] : ["filesystem:read"]
    w.connected = true
    w.serverInfo = .init(name: "Studio", version: "2", environmentID: "home", plans: plansHere)
    w.workspaceCapabilities = try JSONDecoder().decode(WorkspaceCapabilities.self, from: Data(#"{"samplePlan":\#(sample)}"#.utf8))
    let tour = Tour(app, try #require(UserDefaults(suiteName: "tour-" + UUID().uuidString)), edition: edition)
    app.tour = tour
    tour.findOffers()
    w.layoutSubtreeIfNeeded()
    return (app, tour, server)
  }
  private func card(_ tour: Tour) throws -> TourCard { try #require(tour.cards.first { $0.id == "commander" }) }
  private func ticked(_ tour: Tour) -> TourGuide? {
    tour.app?.workspace.layoutSubtreeIfNeeded()
    for _ in 0..<3 { tour.guide?.tick(); tour.guide?.layoutSubtreeIfNeeded() }
    return tour.guide
  }

  @Test func commanderIsThereOnlyWhereAComputerHasIt() throws {
    let (app1, none, _) = try Self.stage(SamplePlans([]), plansHere: false)
    defer { withExtendedLifetime(app1) {} }
    #expect(!none.cards.contains { $0.id == "commander" })
    let (app2, full, _) = try Self.stage(SamplePlans([]))
    defer { withExtendedLifetime(app2) {} }
    #expect(try card(full).steps.map(\.place) == [.plan, .planTry, .planOn, .plan])
    for (sample, operates) in [(false, true), (true, false)] {
      let (app3, plain, _) = try Self.stage(SamplePlans([]), sample: sample, operates: operates)
      defer { withExtendedLifetime(app3) {} }
      #expect(try card(plain).steps.map(\.place) == [.plans])
    }
    let (app4, store, _) = try Self.stage(SamplePlans([]), edition: .store)
    defer { withExtendedLifetime(app4) {} }
    #expect(try card(store).needs == "For your own work: a computer with Fox that is connected.")
  }

  @Test func theMarkAndTheWordsSpeakOfTheSameButton() async throws {
    let plans = SamplePlans([SamplePlans.plan()])
    let (app, tour, server) = try Self.stage(plans)
    defer { withExtendedLifetime(app) {} }
    tour.open(try card(tour))
    try await soon("the plan is open") { tour.guide != nil && ticked(tour)?.ringFrame != nil }
    #expect(await server.calls.filter { $0.0 == "sample.plan" }.count == 1)
    tour.next()
    try await soon("Try once is marked") { ticked(tour)?.ringFrame != nil }
    #expect(tour.guide?.words.contains("“Try once”") == true)
    #expect(tour.target(.planTry)?.accessibilityLabel() == "Try once")
    let guide = try #require(ticked(tour)), mark = try #require(guide.ringFrame)
    #expect(guide.side != nil && !guide.panelFrame.intersects(mark))
    tour.next()
    _ = ticked(tour)
    #expect(tour.guide?.words.contains("“Turn on”") == true && tour.target(.planOn)?.accessibilityLabel() == "Turn on")
    await plans.replace([SamplePlans.plan("on", approved: 1)])
    try await soon("the plan is on") { ticked(tour)?.words.contains("“Turn off”") == true }
    try await soon("the other button is marked") { ticked(tour) != nil && tour.target(.planOn)?.accessibilityLabel() == "Turn off" }
    #expect(app.workspace.page is CommanderPage)
  }

  @Test func withoutTheRightTheCardSaysWhatToDo() async throws {
    let (app6, tour, _) = try Self.stage(SamplePlans([SamplePlans.plan()], mayApprove: false, ask: "possible"))
    defer { withExtendedLifetime(app6) {} }
    tour.open(try card(tour), at: 1)
    try await soon("the words are there") { ticked(tour)?.lostWords?.contains("ask for permission in the plan") == true }
    #expect(tour.target(.planTry) == nil)
    let guide = try #require(tour.guide), foot = try #require(tour.planFoot)
    #expect(guide.ringFrame == guide.convert(foot.shownPart, from: foot))
  }

  @Test func thePricesChangeFromTheLastStep() async throws {
    let (app7, tour, server) = try Self.stage(SamplePlans([SamplePlans.plan("on", approved: 1)]))
    defer { withExtendedLifetime(app7) {} }
    tour.open(try card(tour), at: 3)
    try await soon("the last step") { ticked(tour)?.extra?.title == "Change the prices" }
    tour.guide?.extra?.run?()
    try await soon("the change is asked for") { await server.calls.last?.1["change"] == .bool(true) }
    try await soon("it can be pressed again") { tour.guide?.extra?.isEnabled == true }
    await server.refuse("prices.js is in use")
    tour.guide?.extra?.run?()
    try await soon("the reason is shown") { ticked(tour)?.lostWords == "The prices were not changed. prices.js is in use" }
    tour.next()
    #expect(tour.progress.seen == ["commander"])
  }

  @Test func aSampleThatCannotBeMadeSaysSoOnTheList() async throws {
    let (app8, tour, server) = try Self.stage(SamplePlans([]))
    defer { withExtendedLifetime(app8) {} }
    await server.refuse("This folder does not exist.")
    tour.openList()
    tour.open(try card(tour))
    try await soon("the list says why") { tour.page?.content.isList == true && tour.note == "The sample plan could not be made. This folder does not exist." }
    #expect(tour.guide == nil)
  }

  @Test func theSampleCanBeRemoved() async throws {
    let (app9, tour, server) = try Self.stage(SamplePlans([SamplePlans.plan()]))
    defer { withExtendedLifetime(app9) {} }
    #expect(!tour.hasSample)
    tour.open(try card(tour))
    try await soon("the sample is there") { tour.guide != nil && tour.hasSample }
    tour.openList()
    await tour.removeSample()
    #expect(await server.calls.contains { $0.0 == "sample.remove" })
    #expect(!tour.hasSample && tour.note == "Sample project removed. Work that Fox did not make is still in /sample/shop.")
  }

  @Test func leavingWhileTheSampleIsMadeOpensNothing() async throws {
    let (app10, tour, server) = try Self.stage(SamplePlans([SamplePlans.plan()]))
    defer { withExtendedLifetime(app10) {} }
    tour.openList()
    tour.open(try card(tour))
    tour.close()
    try await soon("the answer came") { await server.calls.contains { $0.0 == "sample.plan" } }
    try await Task.sleep(for: .milliseconds(60))
    #expect(tour.guide == nil && tour.page == nil)
  }

  @Test func anErrorOfTheServerHasWords() {
    func words(_ tag: String, _ reason: String) -> String? {
      issueTrackerFailureDetail(Data(#"{"exit":{"_tag":"Failure","cause":[{"_tag":"Fail","error":{"_tag":"\#(tag)","reason":"\#(reason)"}}]}}"#.utf8))
    }
    #expect(words("SampleProjectError", "prices-in-use")?.hasPrefix("prices.js has changes") == true)
    #expect(words("SampleProjectError", "failed") == "The sample project could not be made.")
    #expect(words("SavedPromptError", "unreadable") == "The project has a file with this name that cannot be shown here. Choose another name.")
    #expect(words("SavedPromptError", "files") == "The prompt was not saved. Check the connection and try again.")
  }
}
