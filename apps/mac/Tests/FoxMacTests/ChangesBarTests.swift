import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

/// A checkout that moves on when the bar lands something.
@MainActor final class LandingServer: FoxServer, ProjectFilesReader, ChangesReader, GitLander {
  nonisolated let base = WorkspacePictureServer()
  var fields: [String: Any] = ["isRepo": true, "hasPrimaryRemote": true, "isDefaultRef": false, "refName": "map-legend",
    "hasUpstream": true, "hasWorkingTreeChanges": true, "aheadCount": 0, "behindCount": 0]
  var patches: [String: String]
  var landed = [SourceGitAction]()
  var sent = [(text: String, mode: String)]()
  var play: (@MainActor (SourceGitAction, AsyncThrowingStream<GitEvent, Error>.Continuation) -> Void)?
  var reads = [String]()
  var pageReads = 0
  var serverReads = 0
  var copyFolder: String?
  var added: Result<GitAdded, Error>?
  var taken = 0
  var thrown = [[String]]()
  var broughtBack = 0
  var turns = [ReviewCheckpoint]()
  var commits = ReviewCommitList(commits: [])
  var extras = [String]()
  var extraFailure: Error?
  var reviewFailure: FoxClientError?
  var sendFailure: Error?
  var waitAfterSideChatFork: (() async -> Void)?
  var waitAfterSideChatSend: (() async -> Void)?
  var sideChatMessage: String?
  var confirmedMessages: [String] = []
  var confirmsSideChat = false
  var turnPatches = [Int: ReviewTurnPatch]()

  init(_ patches: [String: String]) { self.patches = patches }

  nonisolated func connection() -> AsyncStream<ConnectionState> { base.connection() }
  nonisolated func shell() -> AsyncThrowingStream<ShellState, Error> { base.shell() }
  nonisolated func chat(_ id: ChatID) -> AsyncThrowingStream<ChatUpdate, Error> { base.chat(id) }
  func send(_ command: FoxCommand) async throws {
    if case .deliver(_, let text, _, let mode, _, _) = command { sent.append((text, mode.wire["type"] ?? "")) }
    if let sendFailure { throw sendFailure }
  }
  func providers() async throws -> [Provider] { [] }
  func folders(_ partialPath: String) async throws -> [ServerFolder] { [] }
  nonisolated func terminals() -> AsyncThrowingStream<[TerminalInfo], Error> { base.terminals() }
  nonisolated func terminal(_ ref: TerminalRef, size: TerminalSize) -> any TerminalSession { base.terminal(ref, size: size) }
  func directory(_ id: String) async -> String? { "/sample/trail-map" }
  func readiness(_ project: String, _ chat: String) async throws -> Readiness { try await base.readiness(project, chat) }
  func modules(_ project: String, _ chat: String) async throws -> ModuleMap { try await base.modules(project, chat) }
  func decisions(_ project: String, query: String, cursor: Int?, reference: String?) async throws -> Decisions {
    try await base.decisions(project, query: query, cursor: cursor, reference: reference)
  }
  func asset(_ resource: [String: String]) async throws -> Data { try await base.asset(resource) }
  func projectEntries(cwd: String, directory: String?, query: String) async throws -> ProjectFileEntries {
    try await base.projectEntries(cwd: cwd, directory: directory, query: query)
  }
  func projectFile(_ path: String, chat: String) async throws -> (text: String, truncated: Bool) {
    try await base.projectFile(path, chat: chat)
  }
  func openProjectFile(cwd: String, path: String, line: Int?, editor: String) async throws {}

  private var files: [[String: Any]] {
    patches.keys.sorted().map { path in
      let lines = (patches[path] ?? "").split(separator: "\n")
      return ["path": path, "insertions": lines.filter { $0.hasPrefix("+") && !$0.hasPrefix("+++") }.count,
        "deletions": lines.filter { $0.hasPrefix("-") && !$0.hasPrefix("---") }.count]
    }
  }
  func checkout(_ cwd: String) async throws -> Checkout {
    var value = fields
    value["workingTree"] = ["files": fields["hasWorkingTreeChanges"] as? Bool == true ? files : []]
    return try JSONDecoder().decode(Checkout.self, from: JSONSerialization.data(withJSONObject: value))
  }
  func patch(_ cwd: String, path: String) async throws -> String { patches[path] ?? "" }
  func reviewCommits(cwd: String, base: String?) async throws -> ReviewCommitList { commits }
  func reviewPatch(cwd: String, base: String?, commit: String?, workingTree: Bool, ignoreWhitespace: Bool) async throws -> ReviewPatchSource? {
    if let reviewFailure { throw reviewFailure }
    let list = files.map { ["path": $0["path"]!, "additions": $0["insertions"]!, "deletions": $0["deletions"]!] }
    return try JSONDecoder().decode(ReviewPatchSource.self, from: JSONSerialization.data(withJSONObject: [
      "kind": workingTree ? "working-tree" : "branch-range", "baseRef": "main", "diff": "", "truncated": false, "files": list,
    ] as [String: Any]))
  }
  func reviewFilePatch(cwd: String, source: ReviewPatchSource, file: ReviewFileStat, ignoreWhitespace: Bool) async throws -> String {
    reads.append(file.path)
    return patches[file.path] ?? ""
  }
  func reviewFileContents(cwd: String, source: ReviewPatchSource, oldPath: String, newPath: String, changeType: String) async throws -> String { "" }
  func discard(_ paths: [String], cwd: String, branch: String) async throws -> GitDiscarded {
    thrown.append(paths)
    return GitDiscarded(files: paths.map { .init(path: $0, index: nil, work: nil) })
  }
  func undoDiscard(_ discarded: GitDiscarded, cwd: String, branch: String) async throws { broughtBack += discarded.files.count }
  func reviewCheckpoints(chat: String) async throws -> [ReviewCheckpoint] { turns }
  func reviewTurnPatch(chat: String, turn: Int, wholeChat: Bool, ignoreWhitespace: Bool) async throws -> ReviewTurnPatch {
    guard let patch = turnPatches[turn] else { throw FoxClientError.disconnected }
    return patch
  }

  nonisolated func land(_ action: SourceGitAction) -> AsyncThrowingStream<GitEvent, Error> {
    AsyncThrowingStream { sink in
      Task { @MainActor in
        self.landed.append(action)
        self.play?(action, sink)
      }
    }
  }
  func pullChanges(_ directory: String) async throws { fields["behindCount"] = 0 }
  func initializeGit(_ cwd: String) async throws { fields["isRepo"] = true }
  func threadWorktree(_ id: String) async -> String? { copyFolder }
  func addToProject(copy: String, branch: String, project: String) async throws -> GitAdded {
    guard let added else { throw FoxClientError.disconnected }
    return try added.get()
  }
  func undoAddToProject(project: String, _ added: GitAdded) async throws { taken += 1 }

  static func result(push: String? = nil, url: String? = nil) throws -> GitResult {
    var value: [String: Any] = ["branch": [String: String](), "commit": ["status": "created", "subject": "Name the legend"],
      "push": ["status": "skipped_not_requested"], "pr": [String: String]()]
    if let push { value["push"] = ["status": "pushed", "branch": "map-legend", "upstreamBranch": push] }
    if let url { value["pr"] = ["url": url, "number": 2965] as [String: Any] }
    return try JSONDecoder().decode(GitResult.self, from: JSONSerialization.data(withJSONObject: value))
  }
}

@Suite(.serialized) @MainActor struct ChangesBarTests {
  static let samples = [
    "src/legend.ts": """
      diff --git a/src/legend.ts b/src/legend.ts
      --- a/src/legend.ts
      +++ b/src/legend.ts
      @@ -10,4 +10,5 @@
       export function legend(map: TrailMap) {
      -  return map.trails.map((trail) => trail.name);
      +  const shown = map.trails.filter((trail) => trail.visible);
      +  return shown.map((trail) => ({ name: trail.name, color: trail.color }));
       }
       
      """,
    "src/map.ts": """
      diff --git a/src/map.ts b/src/map.ts
      --- a/src/map.ts
      +++ b/src/map.ts
      @@ -1,3 +1,4 @@
       import { trails } from "./trails";
      +import { legend } from "./legend";
       
       export const map = new TrailMap(trails);
      """,
  ]

  static func open(_ server: LandingServer, width: CGFloat = 1200, window given: NSWindow? = nil) async throws -> (Application, Inspector) {
    _ = NSApplication.shared
    let window = given ?? NSWindow(contentRect: NSRect(x: 0, y: 0, width: width, height: 800), styleMask: .borderless,
      backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    let app = Application(server: server, live: false, window: window)
    let w = app.workspace
    w.permissions = ["source-control:write", "filesystem:read"]
    let project = Project(id: "trail", name: "trail-map", path: "/sample/project")
    let chat = Chat(id: "distance", projectID: project.id, title: "Name the map legend", status: .idle, updatedAt: Date(),
      model: .init(instanceId: "codex", model: "gpt-5.4"))
    w.update(.init(projects: [project], chats: [chat]))
    _ = w.tabs.open(chat.id)
    w.displayTab()
    w.inspectChanges()
    let panel = try #require(w.inspector)
    panel.setScope(.uncommitted)
    await panel.forceLoadScope?.value
    await panel.previewTask?.value
    w.layoutSubtreeIfNeeded()
    for _ in 0..<40 where panel.inlineDiff.patches.count < server.patches.count { try await Task.sleep(for: .milliseconds(10)) }
    w.layoutSubtreeIfNeeded()
    return (app, panel)
  }
  static func settle(_ check: @MainActor () -> Bool) async throws {
    for _ in 0..<300 where !check() { try await Task.sleep(for: .milliseconds(10)) }
    #expect(check())
  }
  private func step(_ panel: Inspector) -> String? {
    if case .ready(_, _, let step, _) = panel.bar.show { step } else { nil }
  }

  @Test func onePressCommitsPushesAndOpensTheRequest() async throws {
    let server = LandingServer(Self.samples)
    let (app, panel) = try await Self.open(server)
    defer { app.main.close() }
    #expect(!panel.bar.isHidden && step(panel) == "Commit, push & create PR")
    server.play = { action, sink in
      sink.yield(.phase(.push))
      server.fields.merge(["hasWorkingTreeChanges": false, "pr": ["url": "https://github.com/ridge/trail-map/pull/2965", "state": "open", "number": 2965]]) { $1 }
      if let result = try? LandingServer.result(push: "origin/map-legend", url: "https://github.com/ridge/trail-map/pull/2965") {
        sink.yield(.finished(result))
      }
      sink.finish()
    }
    panel.bar.act?()
    if case .running = panel.bar.show {} else { Issue.record("The press showed nothing") }
    try await Self.settle { if case .done("Pull request #2965", _?, _) = panel.bar.show { true } else { false } }
    #expect(server.landed.map(\.action) == [.commitPushRequest])
    #expect(server.landed[0].commitMessage == nil && server.landed[0].filePaths == nil)
    panel.landingState.fade?.cancel()
    panel.landingState.fade = nil
    panel.updateBar()
    panel.layoutSubtreeIfNeeded()
    #expect(panel.bar.isHidden)
  }

  @Test func aFailedHookShowsItsReasonAndKeepsTheMessage() async throws {
    let server = LandingServer(Self.samples)
    let (app, panel) = try await Self.open(server)
    panel.bar.message = "Name the legend"
    server.play = { _, sink in
      sink.finish(throwing: GitFailure(message: "git commit failed", hook: "pre-commit", output: ["lint", "src/legend.ts:12 unused variable", "1 problem"]))
    }
    panel.bar.act?()
    try await Self.settle { panel.bar.failure != nil && panel.landingState.task == nil }
    #expect(panel.bar.message == "Name the legend")
    #expect(panel.bar.failure?.short == "The pre-commit hook stopped this.\nsrc/legend.ts:12 unused variable\n1 problem")
    #expect(panel.bar.failure?.full.contains("lint") == true)
    #expect(step(panel) == "Commit, push & create PR")
    panel.bar.failure?.help?.run()
    #expect(app.workspace.drafts["distance"]?.text.contains("unused variable") == true)
    #expect(server.sent.isEmpty)
  }

  @Test func onlyTheTickedFilesGoIn() async throws {
    let server = LandingServer(Self.samples)
    let (app, panel) = try await Self.open(server)
    defer { app.main.close() }
    panel.bar.setWriting(true)
    panel.layoutSubtreeIfNeeded()
    #expect(panel.inlineDiff.picking)
    panel.inlineDiff.pick("src/map.ts", false)
    panel.bar.act?()
    try await Self.settle { !server.landed.isEmpty }
    #expect(server.landed[0].filePaths == ["src/legend.ts"])
    panel.landingState.task?.cancel()
    try await Self.settle { panel.landingState.task == nil }
    panel.inlineDiff.pick("src/legend.ts", false)
    panel.inlineDiff.pick("src/map.ts", false)
    guard case .ready(_, _, _, false) = panel.bar.show else { Issue.record("Commit runs without a file: \(panel.bar.show) \(panel.inlineDiff.excluded)"); return }
  }

  @Test func theDefaultBranchAsksAndOffersANewBranch() async throws {
    let server = LandingServer(Self.samples)
    server.fields.merge(["isDefaultRef": true, "refName": "main"]) { $1 }
    let (app, panel) = try await Self.open(server)
    defer { app.main.close() }
    panel.bar.act?()
    guard case .question("Push to main?", let choices) = panel.bar.show else { Issue.record("No question"); return }
    #expect(choices.map(\.title) == ["Cancel", "Push to main", "Use a new branch"])
    #expect(choices.map(\.primary) == [false, false, true])
    #expect(server.landed.isEmpty)
    choices[2].run()
    try await Self.settle { !server.landed.isEmpty }
    #expect(server.landed[0].featureBranch == true && server.landed[0].action == .commitPush)
    panel.landingState.task?.cancel()
  }

  @Test func commentsAreSentFromTheDiffAndTheDraftStays() async throws {
    let server = LandingServer(Self.samples)
    let (app, panel) = try await Self.open(server)
    let draft = app.workspace.chatDraft("distance")
    draft.text = "half a thought"
    let lines = ChangesInlineDiff.numberedLines(Self.samples["src/legend.ts"] ?? "", hideWhitespace: false)
    for number in [11, 12] {
      let note = try #require(ChangesInlineDiff.commentAttachment(path: "src/legend.ts", oldSide: false, range: number...number,
        text: "Sort by name.", lines: lines.filter { $0.new == number }, section: ("unstaged", "Uncommitted")))
      #expect(panel.inlineDiff.addComment?(note) == true)
    }
    panel.updateBar()
    #expect(step(panel) == "Send 2 comments")
    panel.bar.act?()
    try await Self.settle { server.sent.count == 1 && draft.files.isEmpty }
    #expect(server.sent[0].mode == "start_immediately" && server.sent[0].text.contains("review-comment"))
    #expect(draft.text == "half a thought")
    #expect(server.landed.isEmpty)
  }

  @Test func aMoveSwapsOnlyWhatChanged() async throws {
    let server = LandingServer(Self.samples)
    let (app, panel) = try await Self.open(server)
    panel.inlineDiff.toggle("src/map.ts")
    let before = panel.inlineDiff.patches["src/legend.ts"]
    server.reads = []
    app.workspace.changesMoved(in: "distance")
    try await Self.settle { server.reads == ["src/legend.ts"] }
    #expect(panel.inlineDiff.patches["src/legend.ts"] == before)
    server.patches["src/legend.ts"] = before?.replacingOccurrences(of: "visible", with: "open")
    server.patches["src/new.ts"] = "@@ -0,0 +1 @@\n+export {};"
    app.workspace.changesMoved(in: "distance")
    try await Self.settle { panel.inlineDiff.files.count == 3 }
    #expect(panel.inlineDiff.patches["src/legend.ts"]?.contains("trail.open") == true)
    #expect(panel.inlineDiff.collapsed == ["src/map.ts"])
    #expect(panel.status.isHidden)
  }

  @Test func aCopyIsAddedAndTakenBack() async throws {
    let server = LandingServer(Self.samples)
    server.fields["hasPrimaryRemote"] = false
    server.copyFolder = "/sample/trail-map"
    server.added = .success(try JSONDecoder().decode(GitAdded.self, from: Data(
      #"{"branch":"main","before":"aaa","after":"bbb","files":3,"conflicts":[]}"#.utf8)))
    let (app, panel) = try await Self.open(server)
    defer { app.main.close() }
    #expect(step(panel) == "Add to project")
    server.play = { _, sink in
      if let result = try? LandingServer.result() { sink.yield(.finished(result)) }
      sink.finish()
    }
    panel.bar.act?()
    var undo: (() -> Void)?
    try await Self.settle { if case .done("Added 3 files to main", _, let back?) = panel.bar.show { undo = back; return true } else { return false } }
    #expect(server.landed.map(\.action) == [.commit])
    try await Self.settle { panel.landingState.task == nil }
    undo?()
    try await Self.settle { server.taken == 1 }
  }

  @Test func oneFileIsDiscardedAndComesBack() async throws {
    let server = LandingServer(Self.samples)
    let (app, panel) = try await Self.open(server)
    defer { app.main.close() }
    #expect(panel.inlineDiff.canDiscard?() == true)
    panel.bar.message = "Name the legend"
    panel.inlineDiff.excluded = ["src/map.ts"]
    panel.inlineDiff.discard?("src/map.ts")
    await panel.landingState.task?.value
    #expect(server.thrown == [["src/map.ts"]])
    guard case .done(let words, _, let undo?) = panel.bar.show else { Issue.record("no undo"); return }
    #expect(words == "Discarded map.ts" && panel.bar.message == "Name the legend" && panel.inlineDiff.excluded == ["src/map.ts"])
    undo()
    await panel.landingState.task?.value
    #expect(server.broughtBack == 1)
    panel.setScope(.branch)
    #expect(panel.inlineDiff.canDiscard?() == false)
  }

  @Test func aStepOpensItsOwnTurn() async throws {
    let server = LandingServer(Self.samples)
    let (app, panel) = try await Self.open(server)
    defer { app.main.close() }
    func turn(_ n: Int) -> ReviewCheckpoint { .init(appRunOrdinal: n, status: "completed", runId: "run-\(n)") }
    server.turns = [turn(5), turn(4)]
    server.turnPatches = [4: .init(diff: "diff --git a/src/map.ts b/src/map.ts\n--- a/src/map.ts\n+++ b/src/map.ts\n@@ -1 +1 @@\n-one\n+four\n", repositories: nil)]
    app.workspace.inspectChanges(run: "run-4", path: "src/map.ts")
    await panel.forceLoadScope?.value
    await panel.previewTask?.value
    #expect(panel.changesScope == .turn && panel.selectedTurn == 4 && panel.scopeTitle == "Turn 4")
    #expect(panel.inlineDiff.files.map(\.path) == ["src/map.ts"])
    app.workspace.inspectChanges(run: "run-9", path: "src/map.ts")
    await panel.forceLoadScope?.value
    await panel.previewTask?.value
    #expect(panel.changesScope == .uncommitted && panel.selectedPath == "src/map.ts")
  }

  @Test(arguments: [false, true]) func openDiffInTheChatShowsTheTurnOfItsRow(_ fromLink: Bool) async throws {
    let server = LandingServer(Self.samples)
    let (app, panel) = try await Self.open(server)
    defer { app.main.close() }
    func turn(_ n: Int) -> ReviewCheckpoint { .init(appRunOrdinal: n, status: "completed", runId: "run-\(n)") }
    server.turns = [turn(5), turn(4)]
    server.turnPatches = [4: .init(diff: "diff --git a/src/map.ts b/src/map.ts\n--- a/src/map.ts\n+++ b/src/map.ts\n@@ -1 +1 @@\n-one\n+four\n", repositories: nil)]
    let chat = try #require(app.workspace.primary)
    let edit = ChatMessage(id: "edit", role: .diff, text: "src/map.ts", createdAt: .now, runID: "run-4", state: .completed,
      detail: .diff(path: "src/map.ts", patch: "@@ -1 +1 @@\n-one\n+four"))
    chat.transcript.accept(.snapshot([LookFixture.user("ask", "Edit the map", at: 0, run: "run-4"), edit]))
    chat.transcript.setChatDetail(.everything)
    app.workspace.layoutSubtreeIfNeeded()
    var rows = lookViews(chat.transcript).compactMap { $0 as? MessageRow }
    rows.sort { $0.frame.minY < $1.frame.minY }
    let openDiff = rows.last?.openDiff
    if fromLink {
      let link = try #require(TranscriptFileLink("src/map.ts"))
      let menu = app.workspace.transcriptFileMenu(link, root: "/sample/project", changed: true, run: "run-4")
      let index = menu.indexOfItem(withTitle: "Open diff")
      try #require(index >= 0)
      menu.performActionForItem(at: index)
    } else {
      try #require(openDiff != nil)
      openDiff?("src/map.ts")
    }
    await panel.forceLoadScope?.value
    await panel.previewTask?.value
    #expect(panel.changesScope == .turn && panel.selectedTurn == 4 && panel.selectedPath == "src/map.ts")
    #expect(panel.inlineDiff.files.map(\.path) == ["src/map.ts"])
  }

  @Test func theFieldIsNeverCrushed() {
    let bar = ChangesBar(Style(Preferences(), offscreen: true))
    bar.hasMore = true
    bar.present(.ready(writes: true, note: "", step: "Commit, push & create PR", enabled: true))
    #expect(bar.height(420) == 44 && bar.height(280) == 78)
    bar.frame = NSRect(x: 0, y: 0, width: 280, height: 78)
    bar.layoutSubtreeIfNeeded()
    #expect(bar.field.frame.width > 200 && bar.field.superview !== bar)
    bar.present(.running("Pushing…", line: "", since: nil))
    #expect(bar.field.isHiddenOrHasHiddenAncestor)
    bar.present(.done("Pushed", open: nil, undo: {}))
    #expect(bar.subviews.compactMap { $0 as? SoftButton }.map(\.title) == ["Undo"])
  }
}
