import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

@MainActor enum RaceFixture {
  static let lead = "trail-map"

  static func group(_ stage: String) throws -> WorkGroups.Group {
    let start = ISO8601DateFormatter().string(from: .now.addingTimeInterval(-92))
    func end(_ seconds: Double) -> String { ISO8601DateFormatter().string(from: .now.addingTimeInterval(seconds - 92)) }
    func worker(_ id: String, _ title: String, _ provider: String, _ model: String, _ state: String, line: String? = nil,
      ended: String? = nil, branch: String? = nil) -> String {
      func value(_ text: String?) -> String { text.map { "\"\($0)\"" } ?? "null" }
      return """
        {"workerId":"\(id)","title":"\(title)","environmentId":"local","state":"\(state)","threadId":"\(id)-chat",
         "provider":"\(provider)","model":"\(model)","startedAt":"\(start)","endedAt":\(value(ended)),"reason":null,
         "lastLine":\(value(line)),"branch":\(value(branch)),"pendingRequest":null,"changedFiles":null}
        """
    }
    let running = stage == "running"
    let workers = running
      ? [worker("a", "GPT-5.4", "codex", "gpt-5.4", "working", line: "Reading distance.ts"),
         worker("b", "Claude Opus 4.6", "claudeAgent", "claude-opus-4-6", "working", line: "pnpm test distance"),
         worker("c", "Gemini 3", "gemini", "gemini-3", "queued")]
      : [worker("a", "GPT-5.4", "codex", "gpt-5.4", "done", ended: end(48), branch: "race/a"),
         worker("b", "Claude Opus 4.6", "claudeAgent", "claude-opus-4-6", "done", ended: end(71)),
         stage == "two-passed" ? worker("c", "Gemini 3", "gemini", "gemini-3", "done", ended: end(80))
           : worker("c", "Gemini 3", "gemini", "gemini-3", "failed", line: "Usage limit reached", ended: end(12))]
    func evidence(_ checks: String, _ files: Int, _ lines: Int) -> String {
      #"{"checks":"\#(checks)","failedChecks":\#(checks == "failed" ? #"["test"]"# : "[]"),"callers":null,"files":\#(files),"lines":\#(lines)}"#
    }
    let results = switch stage {
    case "running": "{}"
    case "two-passed": "{\"a\":\(evidence("failed", 3, 52)),\"b\":\(evidence("passed", 2, 18)),\"c\":\(evidence("passed", 1, 9))}"
    case "no-checks": "{\"a\":\(evidence("none", 3, 52)),\"b\":\(evidence("none", 2, 18))}"
    default: "{\"a\":\(evidence("failed", 3, 52)),\"b\":\(evidence("passed", 2, 18))}"
    }
    let kept = stage == "kept"
    let json = """
      {"swarmId":"race:\(lead):prompt","title":"Fix the distance","leadThreadId":"\(lead)","environmentId":"local",
       "createdAt":"\(start)","stoppedAt":null,"workers":[\(workers.joined(separator: ","))],
       "race":{"results":\(results),"suggestion":\(running ? "null" : #"{"workerId":"b","reason":"checks-passed"}"#),
        "kept":\(kept ? "\"b\"" : "null"),"canUndo":\(kept),"cleanupPending":false,"undone":\(stage == "undone"),
        "availableWorkerIds":["a","b","c"]}}
      """
    return try JSONDecoder().decode(WorkGroups.Group.self, from: Data(json.utf8))
  }

  static func card(_ stage: String) throws -> RaceCard {
    let card = RaceCard(try group(stage), style: Style(Preferences()))
    card.update(try group(stage), mayKeep: true)
    card.frame.size = NSSize(width: 640, height: card.height)
    card.layoutSubtreeIfNeeded()
    return card
  }
}

@Suite(.serialized) @MainActor struct RaceCardTests {
  @Test func aRaceKnowsItsMessage() throws {
    #expect(try RaceFixture.group("running").raceMessageIDs == ["prompt", "message:race:trail-map:prompt"])
  }

  @Test func anActiveRaceStartsWithOneLineAboveTheWorkerRows() throws {
    let card = try RaceFixture.card("running")
    #expect(card.height < AgentRow.height)
    #expect(card.subviews.compactMap { $0 as? NSButton }.contains { $0.title == "2 agents work, 1 waits" })
  }

  @Test(.enabled(if: ProcessInfo.processInfo.environment["FOX_PROGRESS_PICTURES"] != nil))
  func captureActiveRaceProgress() throws {
    NSApplication.shared.setActivationPolicy(.prohibited)
    let path = try #require(ProcessInfo.processInfo.environment["FOX_PROGRESS_PICTURES"])
    let folder = URL(filePath: path)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    let group = try RaceFixture.group("running")
    for (theme, mode) in [("light", Mode.light), ("dark", Mode.dark)] {
      for width in [CGFloat(620), 360] {
        var preferences = Preferences()
        preferences.mode = mode
        let style = Style(preferences)
        let rect = NSRect(x: 0, y: 0, width: width, height: 220)
        let window = LookFixture.Window(contentRect: rect, styleMask: [.borderless], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        let panel = Surface(frame: rect)
        panel.paint(style.canvas)
        window.contentView = panel
        let card = RaceCard(group, style: style)
        card.update(group, mayKeep: false)
        let disclosure = try #require(card.subviews.compactMap { $0 as? ActionButton }.first)
        for expanded in [false, true] {
          panel.put(card, 10, 10, width - 20, card.height)
          panel.layoutSubtreeIfNeeded()
          let rep = try #require(panel.bitmapImageRepForCachingDisplay(in: rect))
          panel.cacheDisplay(in: rect, to: rep)
          let file = folder.appending(path: "\(theme)-\(Int(width))-race\(expanded ? "-open" : "").png")
          try #require(rep.representation(using: .png, properties: [:])).write(to: file)
          disclosure.performClick(nil)
        }
        window.contentView = nil
      }
    }
  }

  @Test func resultsSayWhatIsNeededToChoose() throws {
    let board = RaceBoard(try RaceFixture.group("finished"), mayKeep: true)
    #expect(board.finished)
    #expect(board.rows.map(\.line) == ["Checks failed: test · 3 files, 52 lines", "Checks passed · 2 files, 18 lines", "Usage limit reached"])
    #expect(board.rows.map(\.badge) == [nil, "Smallest change", nil])
    #expect(board.rows.map(\.mark) == [.failed, .passed, .none])
    #expect(board.rows.map(\.warning) == ["Checks failed: test", nil, nil])
    #expect(board.rows.map(\.canKeep) == [true, true, false])
    #expect(board.rows.map(\.suggested) == [false, true, false])
    #expect(board.rows.map { $0.elapsed.map(WorkerState.time) } == ["48s", "1m 11s", "12s"])
  }

  @Test func theFastestIsChosenAmongResultsThatPassed() throws {
    #expect(try RaceBoard(RaceFixture.group("two-passed"), mayKeep: true).rows.map(\.badge) == [nil, "Fastest", "Smallest change"])
    let none = try RaceBoard(RaceFixture.group("no-checks"), mayKeep: true)
    #expect(none.rows.map(\.badge) == ["Fastest", "Smallest change", nil])
    #expect(none.rows.map(\.mark) == [.unknown, .unknown, .none])
  }

  @Test func onlyTheFailedCheckIsRed() throws {
    let card = try RaceFixture.card("finished")
    let s = Style(Preferences())
    let red = s.red.readable(on: [s.canvas])
    let lines = lookViews(card).compactMap { ($0 as? NSTextField)?.attributedStringValue }.filter { $0.string.contains(" · ") && $0.string.contains("lines") }
    let ink = lines.map { line in
      line.string.indices.filter { line.attribute(.foregroundColor, at: line.string.distance(from: line.string.startIndex, to: $0), effectiveRange: nil) as? NSColor == red }.count
    }.sorted()
    #expect(ink == [0, "Checks failed: test".count])
  }

  @Test func aRunningRaceHasNothingToKeep() throws {
    let board = RaceBoard(try RaceFixture.group("running"), mayKeep: true)
    #expect(!board.finished)
    #expect(board.rows.map(\.line) == ["Reading distance.ts", "pnpm test distance", "Waiting"])
    #expect(board.rows.allSatisfy { !$0.canKeep && $0.badge == nil })
  }

  @Test func withoutAccessNothingCanBeKept() throws {
    #expect(RaceBoard(try RaceFixture.group("finished"), mayKeep: false).rows.allSatisfy { !$0.canKeep })
  }

  @Test func keepingAsksOnceAndNamesEveryCopyItDeletes() async throws {
    let card = try RaceFixture.card("finished")
    var asked = [(String, Int)]()
    var sent = [(String?, [String]?)]()
    card.askToKeep = { name, others, run in asked.append((name, others)); run() }
    card.decide = { _, worker, discard, _ in sent.append((worker, discard)); return .done }
    card.keep("b")
    try await briefly("The race card stayed busy") { !card.busy }
    #expect(asked.map(\.0) == ["Claude Opus 4.6"])
    #expect(asked.map(\.1) == [2])
    #expect(sent.count == 1)
    #expect(sent.first?.0 == "b")
    let deleted = sent.first?.1 ?? []
    #expect(deleted == ["a", "c"])
    #expect(card.problem == nil)
  }

  @Test func runningProgramsAreAskedAboutBeforeTheyStop() async throws {
    let card = try RaceFixture.card("finished")
    let program = ChatRewind.Program(pid: 44, startedAt: "now", name: "node", command: "node dev")
    var answers = [[ChatRewind.Program]?]()
    var question: (() -> Void)?
    card.askToKeep = { _, _, run in run() }
    card.askToStop = { _, run in question = run }
    card.decide = { _, _, _, programs in answers.append(programs); return programs == nil ? .running([program]) : .done }
    card.keep("b")
    try await briefly("The question about running programs never came") { question != nil }
    #expect(answers == [nil])
    question?()
    try await briefly("The race card stayed busy") { !card.busy }
    #expect(answers == [nil, [program]])
  }

  @Test func aFailedKeepSaysWhyAndOffersTheNextStep() async throws {
    let card = try RaceFixture.card("finished")
    let reason = "This branch moved after the race started. Review the worker's changes before applying them."
    card.askToKeep = { _, _, run in run() }
    card.decide = { _, _, _, _ in throw FoxClientError.rejected(reason) }
    let before = card.height
    card.keep("b")
    try await briefly("The race card stayed busy") { !card.busy }
    #expect(card.problem == "The branch changed during the race. Look at the changes before you keep them.")
    #expect(card.height > before)
    let titles = lookViews(card).compactMap { ($0 as? SoftButton)?.title }
    #expect(titles.prefix(2) == ["Try again", "Let the agent merge it"])
  }

  @Test func afterKeepTheCardFoldsToOneLineThatTakesTheChangeOut() throws {
    let card = try RaceFixture.card("kept")
    #expect(card.folded && card.height == 40)
    let words = lookViews(card).compactMap { ($0 as? NSTextField)?.stringValue }
    let buttons = lookViews(card).compactMap { ($0 as? SoftButton)?.title }
    #expect(words.contains("Kept Claude Opus 4.6"))
    #expect(buttons == ["Take the change out"])
  }

  @Test func onlyTheSuggestedResultShowsKeepAtRest() throws {
    let card = try RaceFixture.card("finished")
    let rows = card.subviews.compactMap { $0 as? AgentRow }.sorted { $0.frame.minY < $1.frame.minY }
    #expect(rows.map { $0.extra?.alphaValue } == [0, 1, nil])
  }

  @Test func theActiveCardSitsByTheComposerAndTheResultReturnsToItsMessage() throws {
    let window = LookFixture.Window(contentRect: NSRect(x: 0, y: 0, width: 1000, height: 800),
      styleMask: [.titled], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    defer { window.close() }
    let workspace = try LookFixture.workspace(window, Preferences())
    let chat = try #require(workspace.focused)
    chat.acceptChatUpdate(.snapshot([LookFixture.user("before", "Hello", at: 0), LookFixture.user("prompt", "Fix it", at: 5),
      LookFixture.user("later", "And now?", at: 9)]))
    let without = chat.transcript.sheet.subviews.compactMap { $0 as? MessageRow }.map(\.frame.height).reduce(0, +)
    chat.showRaces([try RaceFixture.group("running")])
    chat.layoutSubtreeIfNeeded()
    #expect(lookViews(chat).allSatisfy { !($0 is RaceCard) })
    chat.taskProgressLine.toggle()
    chat.layoutSubtreeIfNeeded()
    let card = try #require(lookViews(chat.taskProgressLine).compactMap { $0 as? RaceCard }.first)
    #expect(lookViews(chat.transcript).allSatisfy { !($0 is RaceCard) })
    let rows = chat.transcript.sheet.subviews.compactMap { $0 as? MessageRow }.sorted { $0.frame.minY < $1.frame.minY }
    #expect(rows.map(\.frame.height).reduce(0, +) == without)
    chat.showRaces([try RaceFixture.group("kept")])
    #expect(card.superview === rows[1])
    #expect(rows.map(\.frame.height).reduce(0, +) == without + 40 + Measures.messageGap)
    chat.showRaces([])
    #expect(lookViews(chat.transcript).allSatisfy { !($0 is RaceCard) })
  }
}

@MainActor struct UndoWordsTests {
  private func edit(_ id: String, _ path: String, at seconds: Double) -> ChatMessage {
    ChatMessage(id: id, role: .diff, text: path, createdAt: LookFixture.start.addingTimeInterval(seconds), runID: "run",
      detail: .diff(path: path, patch: nil))
  }

  private var items: [ChatMessage] {
    [LookFixture.user("one", "First"), edit("e0", "/a/before.ts", at: 1), LookFixture.user("two", "Second", at: 2),
     edit("e1", "/a/total.ts", at: 3), LookFixture.user("three", "Third", at: 4), edit("e2", "/a/total.ts", at: 5),
     edit("e3", "/a/legend.swift", at: 6), LookFixture.user("four", "Fourth", at: 7)]
  }

  private func plan(_ restore: ChatRewind.Restore?, programs: Int = 0) -> ChatRewind {
    ChatRewind(scope: "s", checkpoint: "c", restore: restore, submodules: [],
      programs: (0..<programs).map { .init(pid: $0 + 2, startedAt: "", name: "node", command: "node") })
  }

  @Test func namesTheTurnsAndFiles() {
    let words = UndoWords(items[2], in: items, plan: plan(.files))
    #expect(words.title == "Undo this turn and the 2 after it?")
    #expect(words.detail.hasPrefix("2 files changed: total.ts, legend.swift."))
    #expect(words.choices == [.chat, .both])
    #expect(UndoWords(items[7], in: items, plan: plan(.files)).title == "Undo this turn?")
  }

  @Test func doesNotOfferFilesItCannotTakeBack() {
    let words = UndoWords(items[4], in: items, plan: plan(nil))
    #expect(words.title == "Undo this turn and the one after it?")
    #expect(words.choices == [.only])
    #expect(words.detail.contains("The files stay as they are."))
    #expect(UndoWords(items[4], in: items, plan: plan(.files, programs: 13)).choices == [.chat])
  }
}

@MainActor struct SubagentFactsTests {
  @Test func whoNeedsYouComesFirst() throws {
    func chat(_ id: String, _ status: ChatStatus, failed: Bool = false) -> Chat {
      var chat = Chat(id: id, projectID: "p", title: id, status: status, updatedAt: .now)
      chat.failed = failed
      chat.createdAt = .now.addingTimeInterval(-65)
      return chat
    }
    var waiting = chat("waiting", .needsYou)
    waiting.pendingSummary = "Run pnpm install?"
    let facts = SubagentFacts.list([chat("done", .done), chat("failed", .idle, failed: true), chat("a-chat", .working), waiting],
      groups: [try RaceFixture.group("running")], results: ["done": "Both directions\nare covered."])
    #expect(facts.map(\.chat.id) == ["waiting", "a-chat", "failed", "done"])
    #expect(facts.map(\.line) == ["Run pnpm install?", "Reading distance.ts", nil, "Both directions are covered."])
    #expect(facts[0].elapsed.map { Int($0) } == 65)
  }
}
