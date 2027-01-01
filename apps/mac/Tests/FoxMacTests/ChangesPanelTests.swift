import AppKit
@testable import FoxKit

import Testing

@testable import FoxMac

@Suite @MainActor
struct ChangesPanelTests {
  @Test func preservesContextAndPairsSplitRows() throws {
    let lines = ChangesInlineDiff.numberedLines("""
      @@ -10,4 +10,5 @@
       before
      +  let difference = a - b
      -  return abs(a - b)
      +  return abs(difference)
       after
       last
      """, hideWhitespace: false)
    #expect(lines.map(\.text).last == "last")
    let rows = ChangesInlineDiff.splitRows(lines)
    #expect(rows.map { $0.old?.old } == [10, nil, 11, 12, 13])
    #expect(rows.map { $0.new?.new } == [10, 11, 12, 13, 14])
    let changed = try #require(rows[2].old)
    let replacement = try #require(rows[2].new)
    let marks = try #require(ChangesInlineDiff.wordMarks(changed.text, replacement.text))
    #expect((changed.text as NSString).substring(with: marks.old) == "a - b")
    #expect((replacement.text as NSString).substring(with: marks.new) == "difference")
  }

  @Test func whitespaceFilterKeepsSubstantiveChangesAndCoordinates() {
    let patch = """
      @@ -1,3 +1,3 @@
      -let trail = 1
      -let route = 2
      +let trail=1
      +let route = 3
       next
      """
    let lines = ChangesInlineDiff.numberedLines(patch, hideWhitespace: true)
    #expect(lines.map(\.text) == ["let route = 2", "let route = 3", "next"])
    #expect(lines.last?.new == 3)
  }

  @Test func persistedOptionsRoundTrip() throws {
    var original = Tabs()
    original.changesDiffOptions.wrap = false
    original.changesDiffOptions.hideWhitespace = true
    original.changesDiffOptions.hideTests = true
    original.changesDiffOptions.showFileTree = true
    original.comparisonRefs["trail-map"] = "origin/main"
    let saved = try JSONDecoder().decode(Tabs.self, from: JSONEncoder().encode(original))
    #expect(saved.changesDiffOptions.wrap == false)
    #expect(saved.changesDiffOptions.hideWhitespace == true)
    #expect(saved.changesDiffOptions.hideTests)
    #expect(saved.changesDiffOptions.showFileTree)
    #expect(saved.comparisonRefs["trail-map"] == "origin/main")
  }
}

extension ChangesPanelTests {
  @Test func commentSurvivesReopenAndCanBeDeleted() async throws {
    let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1440, height: 900),
      styleMask: .borderless, backing: .buffered, defer: false)
    let server = WorkspacePictureServer()
    let app = Application(server: server, live: false, window: window)
    let workspace = app.workspace
    let project = Project(id: "trail", name: "trail-map", path: "/sample/trail-map")
    let chat = Chat(id: "distance", projectID: project.id, title: "Fix the distance function",
      status: .idle, updatedAt: Date(), model: .init(instanceId: "codex", model: "gpt-5.4"))
    workspace.update(.init(projects: [project], chats: [chat]))
    _ = workspace.tabs.open(chat.id)
    workspace.displayTab()
    workspace.inspectChanges()
    let panel = try #require(workspace.inspector)
    await panel.loadTask?.value
    let pending = panel.inlineTasks.values.map { $0 }
    for task in pending { await task.value }
    let patch = try #require(panel.inlineDiff.patches["distance.ts"])
    let lines = ChangesInlineDiff.numberedLines(patch, hideWhitespace: false)
    #expect(ChangesInlineDiff.commentAttachment(path: "distance.ts", oldSide: false, range: 2...3,
      text: " ", lines: lines) == nil)
    let comment = try #require(ChangesInlineDiff.commentAttachment(path: "distance.ts",
      oldSide: false, range: 2...3, text: "  Add the reverse order case. ", lines: lines))
    let record = try #require(comment.terminalContext)
    #expect(record.filePath == "distance.ts")
    #expect(record.rangeLabel == "+2 to +3")
    #expect(record.text == "Add the reverse order case.")
    let context = try #require(TerminalMessageContext([record]))
    let wire = try #require(JSONSerialization.jsonObject(with: JSONEncoder().encode(context)) as? [String: Any])
    let records = try #require(wire["records"] as? [[String: Any]])
    #expect(records.first?["kind"] as? String == "review-comment")
    #expect(records.first?["terminalId"] == nil)
    #expect(context.referencing(in: "Review").contains("t3-context://v1/review-comment/"))
    let restored = try JSONDecoder().decode(FoxMac.Attachment.self, from: JSONEncoder().encode(comment))
    #expect(restored == comment)
    #expect(panel.inlineDiff.addComment?(comment) == true)
    #expect(workspace.drafts[chat.id]?.files == [comment])
    panel.inlineDiff.setCollapsed(true)
    #expect(panel.inlineDiff.collapsed == ["distance.ts", "preview.html"])
    panel.inlineDiff.setCollapsed(false)
    #expect(panel.inlineDiff.collapsed.isEmpty)
    panel.setSideBySide(true, save: false)
    workspace.layoutSubtreeIfNeeded()
    #expect(panel.inlineDiff.split)
    panel.toggleMaximized()
    #expect(panel.maximized)
    panel.toggleMaximized()
    #expect(!panel.maximized)
    panel.dismiss()
    #expect(workspace.inspector == nil)
    workspace.inspectChanges()
    let reopened = try #require(workspace.inspector)
    #expect(reopened.inlineDiff.draftAttachments?() == [comment])
    reopened.inlineDiff.deleteComment?(comment)
    #expect(workspace.drafts[chat.id]?.files.isEmpty == true)
    reopened.dismiss()
  }
}

extension ChangesPanelTests {
  @Test func whitespacePreferenceActsUntilThePanelOverridesIt() {
    let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 800, height: 700),
      styleMask: .borderless, backing: .buffered, defer: false)
    let workspace = Application(server: WorkspacePictureServer(), live: false, window: window).workspace
    let panel = Inspector("Changes", "distance", WorkspacePictureServer(), workspace)
    panel.showingChanges = true
    workspace.inspector = panel
    #expect(panel.hidesWhitespace)
    workspace.tabs.changesDiffOptions.hideWhitespace = false
    #expect(!panel.hidesWhitespace)
    workspace.tabs.changesDiffOptions.hideWhitespace = true
    Settings(workspace).change { $0.diffIgnoreWhitespace = false }
    #expect(workspace.tabs.changesDiffOptions.hideWhitespace == nil)
    #expect(!panel.hidesWhitespace)
  }

  @Test func theWholeChatAsksForEveryTurn() async throws {
    let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 800, height: 700),
      styleMask: .borderless, backing: .buffered, defer: false)
    let app = Application(server: WorkspacePictureServer(), live: false, window: window)
    let reader = ChangesReviewFixture()
    let panel = Inspector("Changes", "distance", reader, app.workspace)
    panel.showingChanges = true
    panel.setScope(.chat)
    await panel.previewTask?.value
    #expect(panel.inlineDiff.files.map(\.path) == ["field-notes/distance.ts"])
    #expect(await reader.calls == ["turn:distance:4:true:true"])
  }

  @Test func scopedReviewLoadsMetadataFilesAndCheckpoints() async throws {
    let server = WorkspacePictureServer()
    let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 800, height: 700),
      styleMask: .borderless, backing: .buffered, defer: false)
    let app = Application(server: server, live: false, window: window)
    let reader = ChangesReviewFixture()
    let panel = Inspector("Changes", "distance", reader, app.workspace)
    panel.showingChanges = true
    panel.baseRef = "origin/main"
    app.workspace.tabs.changesDiffOptions.hideWhitespace = true
    panel.setScope(.branch)
    #expect(panel.status.stringValue == "Loading changes...")
    await panel.previewTask?.value
    #expect(panel.inlineDiff.files.map(\.path) == ["distance.ts"])
    panel.loadInlinePatch("distance.ts")
    await panel.inlineTasks["distance.ts"]?.value
    #expect(panel.inlineDiff.patchErrors["distance.ts"] != nil)
    panel.loadInlinePatch("distance.ts")
    await panel.inlineTasks["distance.ts"]?.value
    #expect(panel.inlineDiff.patchErrors.isEmpty)
    #expect(panel.inlineDiff.patches["distance.ts"]?.contains("Math.abs") == true)
    panel.loadChangesContext("distance.ts")
    await panel.contextTasks["distance.ts"]?.value
    #expect(panel.inlineDiff.context["distance.ts"]?[1] == "// Ridge trail")
    panel.setScope(.uncommitted)
    await panel.previewTask?.value
    #expect(panel.status.stringValue == "No changes")
    panel.selectedTurn = 2
    panel.setScope(.turn)
    await panel.previewTask?.value
    #expect(panel.inlineDiff.files.map(\.path) == ["field-notes/distance.ts"])
    panel.turnRepository = "/sample/field-notes"
    panel.displayTurnRepositories()
    #expect(panel.inlineDiff.files.map(\.path) == ["distance.ts"])
    panel.selectedCommit = "trail-commit"
    panel.setScope(.commit)
    await panel.previewTask?.value
    #expect(panel.inlineDiff.rawPatch == "Binary files differ")
    app.workspace.connected = false
    panel.setScope(.branch)
    #expect(panel.status.stringValue == "This connection cannot read local diffs.")
    let calls = await reader.calls
    #expect(calls == [
      "branch:/sample/trail-map:origin/main:true", "file:branch-range:distance.ts:true",
      "file:branch-range:distance.ts:true", "contents:distance.ts:distance.ts:change",
      "working:/sample/trail-map:origin/main:true", "turn:distance:2:false:true",
      "commit:/sample/trail-map:origin/main:true",
    ])
  }
}

private actor ChangesReviewFixture: ChangesReader {
  let server = WorkspacePictureServer()
  var calls = [String]()
  var failFile = true

  func directory(_ id: String) async -> String? { await server.directory(id) }
  func checkout(_ cwd: String) async throws -> Checkout { try await server.checkout(cwd) }
  func patch(_ cwd: String, path: String) async throws -> String { try await server.patch(cwd, path: path) }
  func readiness(_ project: String, _ chat: String) async throws -> Readiness { try await server.readiness(project, chat) }
  func modules(_ project: String, _ chat: String) async throws -> ModuleMap { try await server.modules(project, chat) }
  func decisions(_ project: String, query: String, cursor: Int?, reference: String?) async throws -> Decisions {
    try await server.decisions(project, query: query, cursor: cursor, reference: reference)
  }
  func asset(_ resource: [String: String]) async throws -> Data { try await server.asset(resource) }

  func reviewCommits(cwd: String, base: String?) async throws -> ReviewCommitList { .init(commits: []) }

  func reviewPatch(cwd: String, base: String?, commit: String?, workingTree: Bool,
    ignoreWhitespace: Bool) async throws -> ReviewPatchSource?
  {
    let kind = workingTree ? "working" : commit == nil ? "branch" : "commit"
    calls.append("\(kind):\(cwd):\(base ?? ""):\(ignoreWhitespace)")
    if workingTree { return nil }
    let json = commit == nil
      ? """
        {"kind":"branch-range","baseRef":"origin/main","headRef":"main","diff":"","truncated":false,
        "patchesDeferred":true,"files":[{"path":"distance.ts","additions":2,"deletions":1}]}
        """
      : #"{"kind":"commit","headRef":"trail-commit","diff":"Binary files differ","truncated":false}"#
    return try JSONDecoder().decode(ReviewPatchSource.self, from: Data(json.utf8))
  }

  func reviewFilePatch(cwd: String, source: ReviewPatchSource, file: ReviewFileStat,
    ignoreWhitespace: Bool) async throws -> String
  {
    calls.append("file:\(source.kind):\(file.path):\(ignoreWhitespace)")
    if failFile {
      failFile = false
      throw FoxClientError.rejected("Could not read patch.")
    }
    return try await patch(cwd, path: file.path)
  }

  func reviewFileContents(cwd: String, source: ReviewPatchSource, oldPath: String,
    newPath: String, changeType: String) async throws -> String
  {
    calls.append("contents:\(oldPath):\(newPath):\(changeType)")
    return "// Ridge trail\n\nexport function distance(a: number, b: number) { return Math.abs(a - b); }"
  }

  func reviewCheckpoints(chat: String) async throws -> [ReviewCheckpoint] {
    try JSONDecoder().decode([ReviewCheckpoint].self, from: Data(
      #"[{"appRunOrdinal":4,"status":"completed","runId":"latest"},{"appRunOrdinal":2,"status":"completed","runId":"ridge"}]"#.utf8))
  }

  func reviewTurnPatch(chat: String, turn: Int, wholeChat: Bool, ignoreWhitespace: Bool) async throws -> ReviewTurnPatch {
    calls.append("turn:\(chat):\(turn):\(wholeChat):\(ignoreWhitespace)")
    let patch = try await patch("/sample/field-notes", path: "distance.ts")
    let json: [String: Any] = ["diff": "", "repositories": [
      ["name": "field-notes", "repositoryPath": "/sample/field-notes", "diff": patch],
    ]]
    return try JSONDecoder().decode(ReviewTurnPatch.self, from: JSONSerialization.data(withJSONObject: json))
  }
}
