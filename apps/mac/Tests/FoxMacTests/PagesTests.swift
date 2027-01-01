import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

actor SamplePages: PagesHost {
  nonisolated let pulls, issues: Int
  var log = [(method: String, input: [String: JSONValue])]()
  var refusals = [String: String]()
  var allowed = false
  var empty = false
  var guide = false
  var kept: String?
  private(set) var held = Set<String>()
  var head = "aaaaaaaa1111"
  func hold(_ methods: Set<String>) { held = methods }
  func push(_ sha: String) { head = sha }
  private func wait(_ method: String) async throws { while held.contains(method) { try await Task.sleep(for: .milliseconds(10)) } }
  var localFiles = [".env", "data/", "tools/local.db"]
  let lines: Int

  init(pulls: Int = 60, issues: Int = 60, lines: Int = 12) {
    self.pulls = pulls
    self.issues = issues
    self.lines = lines
  }
  func refuse(_ method: String, _ words: String?) { refusals[method] = words }
  func allow() { allowed = true }
  func keep(_ words: String?) { kept = words }
  func calls(_ method: String) -> [[String: JSONValue]] { log.filter { $0.method == method }.map(\.input) }

  func page<T: Decodable & Sendable>(_ method: String, _ input: [String: JSONValue]) async throws -> T {
    log.append((method, input))
    try await wait(method)
    if let words = refusals[method] { throw FoxClientError.rejected(words) }
    let answer: Any = switch method {
    case "pullRequests.list": Self.pulls(pulls)
    case "pullRequests.listStats": ["stats": [Any]()]
    case "pullRequests.detail": Self.pull(input["number"]).merging(["headSha": head]) { $1 }
    case "pullRequests.activity": Self.activity()
    case "pullRequests.diff": ["patch": Self.patch(lines), "truncated": false, "nextCursor": NSNull()]
    case "pullRequests.filesViewed": ["files": [["path": "docs/old.md", "state": "viewed"]], "truncated": false]
    case "pullRequests.checkLog": ["log": (1...60).map { "line \($0)" }.joined(separator: "\n"), "detail": NSNull()]
    case "pullRequests.linkedThreads", "issues.linkedThreads": ["threads": [Any]()]
    case "pullRequests.reviewGuide": ["guide": guide ? Self.guide() as Any : NSNull(), "run": NSNull(), "currentHeadSha": "aaaaaaaa1111"]
    case "issues.list": Self.issues(issues)
    case "issues.detail": Self.issue()
    case "server.getUsageSummary": Self.usage(asking: !allowed)
    case "git.preparePullRequestThread": ["branch": "map-legend", "worktreePath": "/sample/worktrees/map-legend"]
    case "git.cleanUp": ["commit": kept == nil ? "aaaaaaaa1111" as Any : NSNull(), "upstream": NSNull(), "folder": kept == nil, "kept": kept as Any? ?? NSNull(),
      "localFiles": kept == "local" ? ["files": localFiles, "count": localFiles.count, "revision": localFiles.joined()] as Any : NSNull()]
    default: [String: Any]()
    }
    return try JSONDecoder().decode(T.self, from: JSONSerialization.data(withJSONObject: answer))
  }

  static let titles = ["Draw the legend beside the map", "Measure distance along the river path instead of the straight line",
    "Read elevation from the new survey", "Keep the chosen trail when the map reloads",
    "Load tiles for the northern valley, the eastern ridge and the old ferry road before the first scroll so that the map never shows a grey square",
    "Name the cabins", "Sort field notes by day"]
  static func ago(_ hours: Int) -> String { Date.now.addingTimeInterval(Double(-hours) * 3600).ISO8601Format() }
  static func person(_ name: String) -> [String: Any] { ["login": name, "name": NSNull(), "avatarUrl": NSNull()] }

  static func pulls(_ count: Int) -> [String: Any] {
    let people = ["mira", "theo", "ana", "sol"]
    let entries = (0..<count).map { index -> [String: Any] in
      var row: [String: Any] = ["provider": "github", "host": "github.com", "projectId": "trail-map", "projectTitle": "trail-map",
        "repository": index % 3 == 0 ? "sample/field-notes" : "sample/trail-map", "number": 3000 - index, "title": titles[index % titles.count],
        "url": "https://github.com/sample/trail-map/pull/\(3000 - index)", "author": person(index % 9 == 0 ? "me" : people[index % 4]),
        "headBranch": "work-\(index)", "baseBranch": "main", "state": index % 11 == 10 ? "merged" : "open", "isDraft": index % 7 == 5,
        "mergeability": index % 13 == 3 ? "conflicting" : "mergeable", "additions": 12 + index * 37 % 900, "deletions": index * 17 % 300,
        "createdAt": ago(index * 5 + 30), "updatedAt": ago(index * 3 + 1), "viewerReviewRequested": index % 8 == 2,
        "labels": index % 2 == 0 ? [["name": "bug", "color": "d73a4a"], ["name": "map", "color": "1d76db"]] : [Any](),
        "checksState": ["passing", "failing", "pending", "passing"][index % 4]]
      if index % 4 == 0 { row["reviewDecision"] = "approved" }
      return row
    }
    return ["viewers": ["github.com": "me"], "providers": [["host": "github.com", "kind": "github", "searchesOnHost": false, "projectCount": 2,
      "configured": true, "detail": NSNull()]], "entries": entries, "errors": [Any](), "truncated": false, "nextCursors": [String: String]()]
  }

  static func pull(_ number: JSONValue?) -> [String: Any] {
    let id = if case .number(let value)? = number { Int(value) } else { 3000 }
    let actions = ["merge", "ready", "draft", "close", "reopen", "enable-auto-merge", "delete-branch"]
    return ["provider": "github", "projectId": "trail-map", "projectTitle": "trail-map", "workspaceRoot": "/sample/trail-map",
      "repository": "sample/trail-map", "number": id, "title": titles[(3000 - id) % titles.count],
      "body": "The map had no legend, so nobody knew what a dotted path means.\n\n- draws it at the lower right\n- hides it below 400 points\n\n```swift\nlet legend = Legend(symbols: map.symbols)\n```",
      "url": "https://github.com/sample/trail-map/pull/\(id)", "author": person("mira"), "state": "open", "isDraft": false,
      "mergeability": "mergeable", "additions": 210, "deletions": 34, "changedFiles": 3, "headBranch": "map-legend", "baseBranch": "main",
      "headSha": "aaaaaaaa1111", "createdAt": ago(60), "updatedAt": ago(2), "mergedAt": NSNull(), "closedAt": NSNull(),
      "reviewers": [person("theo")], "labels": [["name": "map", "color": "1d76db"]],
      "checks": [["name": "Build", "status": "success", "description": "Passed in 3m", "url": "https://example.test/1"],
        ["name": "Map tests", "status": "success", "description": NSNull(), "url": NSNull()]],
      "mergeCapabilities": ["merge": true, "squash": true, "rebase": false], "viewer": "me",
      "capabilities": ["diff": true, "comment": true, "actions": actions, "mergeMethods": ["merge", "squash", "rebase"], "reactions": true,
        "artifacts": true, "labels": true, "viewedFiles": "host", "review": ["inlineComment": true, "reply": true, "resolve": true,
          "verdicts": ["comment", "approve", "request-changes"]], "reviewers": ["request": true, "listCandidates": true],
        "edit": ["changeRequest": true, "comment": true]],
      "viewerPermissions": ["actions": actions, "verdicts": ["comment", "approve", "request-changes"], "comment": true, "resolve": true,
        "requestReviewers": true, "labels": true]]
  }

  static func activity() -> [String: Any] {
    func words(_ id: String, _ who: String, _ body: String, _ hours: Int, _ more: [String: Any] = [:]) -> [String: Any] {
      ["id": id, "author": person(who), "body": body, "createdAt": ago(hours)].merging(more) { $1 }
    }
    return ["comments": [words("c1", "theo", "Reads well. Could the legend remember if it was closed?", 20,
      ["reactions": [["content": "heart", "count": 2, "actors": ["mira"], "viewerHasReacted": false]]]),
      words("r1", "ana", "Good on the phone too.", 9, ["kind": "review", "reviewState": "approved"])],
      "commentCount": 4, "commentsTruncated": false,
      "reviewThreads": [["id": "t1", "path": "Sources/Legend.swift", "line": 3, "side": "right", "isResolved": false, "isOutdated": false,
        "comments": [words("t1c1", "theo", "Take the symbols from the map, not from a copy.", 12)]]],
      "commits": [["oid": "aaaaaaaa1111", "messageHeadline": "Draw the legend", "committedDate": ago(30)]]]
  }

  static func patch(_ lines: Int) -> String {
    let added = (1...lines).map { "+let symbol\($0) = map.symbols[\($0)]" }.joined(separator: "\n")
    return """
      diff --git a/Sources/Legend.swift b/Sources/Legend.swift
      new file mode 100644
      --- /dev/null
      +++ b/Sources/Legend.swift
      @@ -0,0 +1,\(lines) @@
      \(added)
      diff --git a/Sources/Map.swift b/Sources/Map.swift
      --- a/Sources/Map.swift
      +++ b/Sources/Map.swift
      @@ -8,4 +8,5 @@ struct Map {
         let tiles: [Tile]
      -  let scale = 1
      +  let scale: Double
      +  let legend: Legend
         let paths: [Path]
       }
      diff --git a/docs/old.md b/docs/old.md
      --- a/docs/old.md
      +++ b/docs/old.md
      @@ -1,1 +1,1 @@
      -No legend
      +See the legend
      """
  }

  static func guide() -> [String: Any] {
    ["headSha": "aaaaaaaa1111", "generatedAt": ago(1), "stops": [["title": "The legend itself", "summary": "Start here. It is a plain view with one input.",
      "excerpts": [["path": "Sources/Legend.swift", "side": "right", "caption": "The whole view", "start": 1, "end": 12]],
      "files": [Any](), "notes": [Any](), "questions": ["Should it start open on a phone?"]]]]
  }

  static func issues(_ count: Int) -> [String: Any] {
    let entries = (0..<count).map { index -> [String: Any] in
      let number = 900 - index
      let closed = index % 6 == 5
      let labels: [[String: Any]] = index % 2 == 0 ? [["name": "map", "color": "1d76db"]] : []
      let assignees: [[String: Any]] = index % 3 == 0 ? [person("mira")] : []
      var row: [String: Any] = ["tracker": "github", "host": "github.com", "scope": "sample/trail-map", "key": String(number),
        "displayKey": "#" + String(number), "title": titles[(index + 2) % titles.count], "author": person("theo"),
        "url": "https://github.com/sample/trail-map/issues/" + String(number)]
      row["state"] = ["category": closed ? "closed" : "open", "name": closed ? "Closed" : "Open"]
      row["createdAt"] = ago(index * 9 + 20)
      row["updatedAt"] = ago(index * 4 + 1)
      row["closedAt"] = NSNull()
      row["assignees"] = assignees
      row["labels"] = labels
      row["commentCount"] = index % 5
      row["projectId"] = "trail-map"
      row["projectTitle"] = "trail-map"
      return row
    }
    return ["viewers": ["github.com": "me"], "trackers": [["tracker": "github", "host": "github.com", "projectCount": 2, "configured": true, "detail": NSNull()]],
      "entries": entries, "errors": [Any](), "nextCursors": [String: String]()]
  }

  static func issue() -> [String: Any] {
    let row = (issues(1)["entries"] as! [[String: Any]])[0]
    let all = ["setState": true, "comment": true, "edit": true, "labels": true, "assignees": true, "reactions": true]
    return row.merging(["writable": true, "capabilities": all, "viewerPermissions": all, "viewer": "me",
      "states": [["category": "open", "name": "Open"], ["category": "closed", "name": "Closed"]],
      "body": "The survey of this year has other heights than the map. **Example:** the cabin stands at 1,204 m.",
      "comments": [["id": "ic1", "author": person("ana"), "body": "The new file is in the shared folder.", "createdAt": ago(5)]], "commentCount": 1,
      "events": [["id": "e1", "kind": "labeled", "actor": person("theo"), "createdAt": ago(18), "detail": "map"]],
      "linkedPullRequests": [["repository": "sample/trail-map", "number": 2998, "title": titles[2], "url": "https://github.com/sample/trail-map/pull/2998",
        "state": "open", "isDraft": false, "closesIssue": true]]]) { $1 }
  }

  static func usage(asking: Bool) -> [String: Any] {
    let window = UsageWindow(days: 30)
    if asking {
      return ["contractVersion": 6, "buckets": [Any](), "sources": [Any](), "accessRequests": [
        ["provider": "codex", "instanceId": "codex", "driver": "codex", "paths": ["~/.codex"]],
        ["provider": "claude", "instanceId": "claude", "driver": "claudeAgent", "paths": ["~/.claude"]]]]
    }
    let buckets = window.dates.enumerated().flatMap { index, date in
      [("codex", "gpt-5.4", 0.8), ("claude", "claude-opus-4-6", 2.1)].map { provider, model, price -> [String: Any] in
        let count = 20_000 + (index * 7919) % 90_000
        return ["provider": provider, "model": model, "day": window.name(date), "costUsd": price * Double(count) / 40_000, "records": 3,
          "cacheSavingsUsd": 0.4, "unpricedRecords": 0, "categoryCostUsd": ["input": 0.2, "cacheRead": 0.1, "cacheWrite": 0.05, "output": price * Double(count) / 80_000],
          "totals": ["uncachedInputTokens": count, "cachedInputTokens": count * 6, "cacheCreationTokens": count / 3, "outputTokens": count / 5, "reasoningTokens": count / 12]]
      }
    }
    return ["contractVersion": 6, "readAt": ago(0), "buckets": buckets, "sources": [("codex", 14), ("claude", 27)].map { provider, count -> [String: Any] in
      ["status": "ok", "distinctSessions": count, "fingerprint": ["hostId": "studio", "provider": provider, "resolvedHomePath": "~/." + provider, "volumeId": "1"]]
    }]
  }
}

@MainActor struct PageStage {
  let app: Application
  let host: SamplePages
  let cache = PageCache(folder: FileManager.default.temporaryDirectory.appending(path: "fox-pages-" + UUID().uuidString))
  var w: Workspace { app.workspace }

  init(_ host: SamplePages = SamplePages(), size: NSSize = NSSize(width: 1203, height: 800)) async throws {
    NSApplication.shared.setActivationPolicy(.prohibited)
    self.host = host
    let server = FixtureServer(sample: true)
    app = Application(server: server, live: false)
    var stream = server.shell().makeAsyncIterator()
    app.workspace.update(try #require(try await stream.next()))
    app.workspace.connected = true
    app.main.setContentSize(size)
    app.workspace.layoutSubtreeIfNeeded()
    let source = PageSource(id: nil, name: "Studio", host: host)
    app.workspace.pages[.pulls] = PullRequestsPage(app.workspace.s, workspace: app.workspace, sources: { [source] }, cache: cache)
    app.workspace.pages[.issues] = IssuesPage(app.workspace.s, workspace: app.workspace, sources: { [source] }, cache: cache)
  }
  func end() { try? FileManager.default.removeItem(at: cache.folder) }

  func places(_ changed: @escaping (String, Bool) async -> Void = { _, _ in }) throws -> () -> [UsagePlace] {
    let reset = Date.now.addingTimeInterval(3600 * 40).ISO8601Format()
    let providers = try JSONDecoder().decode([Provider].self, from: Data("""
      [{"instanceId":"codex","driver":"codex","displayName":"Codex","models":[],"usageLimits":{"windows":[
      {"label":"5 hours","usedPercent":38,"resetsAt":"\(Date.now.addingTimeInterval(7000).ISO8601Format())","windowDurationMins":300},
      {"label":"Weekly","usedPercent":81,"resetsAt":"\(reset)","windowDurationMins":10080}],"resetCredits":{"availableCount":1}}},
      {"instanceId":"claude","driver":"claudeAgent","displayName":"Claude","models":[],"usageLimits":{"windows":[
      {"label":"Weekly","usedPercent":93,"resetsAt":"\(reset)","windowDurationMins":10080}]}}]
      """.utf8))
    let place = UsagePlace(source: PageSource(id: nil, name: "Studio", host: host), providers: providers, limits: { [] },
      access: { instance, _, allowed in await changed(instance, allowed) }, refreshProviders: {})
    return { [place] }
  }
}

@MainActor func pageViews(_ view: NSView) -> [NSView] { [view] + view.subviews.flatMap(pageViews) }
@MainActor func pageButton(_ view: NSView, _ name: String) -> ActionButton? {
  pageViews(view).lazy.compactMap { $0 as? ActionButton }.first { $0.accessibilityLabel() == name && !$0.isHiddenOrHasHiddenAncestor }
}
@MainActor func pageWords(_ view: NSView) -> String {
  pageViews(view).filter { !$0.isHiddenOrHasHiddenAncestor }.map { view in
    (view as? NSTextField)?.stringValue ?? (view as? NSTextView)?.string ?? view.accessibilityLabel() ?? ""
  }.joined(separator: "\n")
}
@MainActor func settle(_ done: @MainActor () async -> Bool) async throws {
  for _ in 0..<400 { if await done() { return }; try await Task.sleep(for: .milliseconds(10)) }
  Issue.record("It did not settle")
}

@MainActor @Suite(.serialized) struct PagesTests {
  @Test(arguments: [640, 900, 1203]) func theTitleStaysClearOfTheSidebarButton(width: Int) async throws {
    for sidebar in [true, false] {
      let stage = try await PageStage(size: NSSize(width: width, height: 700)); defer { stage.end() }
      let w = stage.w
      w.tabs.sidebar = sidebar
      w.needsLayout = true
      for kind in PageKind.allCases {
        w.openPage(kind)
        w.layoutSubtreeIfNeeded()
        let page = try #require(w.page)
        for view in [page.heading, page.leave] where !view.isHidden {
          #expect(!page.convert(view.frame, to: w).intersects(w.toggle.frame), "\(kind) \(width) \(sidebar)")
        }
        if let folder = ProcessInfo.processInfo.environment["FOX_PARITY_PICTURES"] {
          let rep = try #require(w.bitmapImageRepForCachingDisplay(in: w.bounds))
          w.cacheDisplay(in: w.bounds, to: rep)
          try #require(rep.representation(using: .png, properties: [:]))
            .write(to: URL(filePath: folder).appending(path: "title-\(kind)-\(width)-\(sidebar ? "open" : "closed").png"))
        }
      }
    }
  }

  @Test func aPageTakesTheChatAreaAndKeepsItsState() async throws {
    let stage = try await PageStage(); defer { stage.end() }
    let w = stage.w, windows = NSApp.windows.count
    w.openPage(.pulls)
    let page = try #require(w.page as? PullRequestsPage)
    try await settle { !page.busy }
    #expect(NSApp.windows.count == windows)
    #expect(page.superview === w && page.frame.minX == w.canvas.frame.minX && page.frame.height == w.bounds.height)
    #expect(page.heading.stringValue == "Pull requests")
    #expect(w.canvas.isHidden && w.header.isHidden && !w.rail.isHidden)
    #expect(w.footerButtons.allSatisfy(\.isHidden) && !w.pageBack.isHidden && w.pageBack.accessibilityLabel() == "Back")
    page.field.stringValue = "river"
    page.search(now: true)
    try await settle { !page.busy }
    page.open(page.itemID(0))
    let open = page.current
    w.pageBack.invoke()
    #expect(w.page == nil && page.superview == nil && !w.canvas.isHidden && !w.footerButtons[0].isHidden)
    w.openPage(.pulls)
    #expect(w.page === page && page.field.stringValue == "river" && page.current == open && open != nil)
    #expect(w.handleEscape())
    #expect(w.page === page && page.field.stringValue.isEmpty)
    #expect(w.handleEscape())
    #expect(w.page == nil)
  }

  @Test func theKeyboardOpensAndLeavesAPage() async throws {
    let stage = try await PageStage(); defer { stage.end() }
    let w = stage.w
    func key(_ text: String, _ code: UInt16, _ flags: NSEvent.ModifierFlags = []) throws -> NSEvent {
      try #require(NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: flags, timestamp: 0, windowNumber: stage.app.main.windowNumber,
        context: nil, characters: text, charactersIgnoringModifiers: text, isARepeat: false, keyCode: code))
    }
    w.openPage(.pulls)
    let page = try #require(w.page)
    try await settle { !page.busy }
    #expect(stage.app.main.firstResponder === page.table)
    let first = try #require(page.rows.firstIndex { if case .entry = $0 { true } else { false } })
    page.table.selectRowIndexes([first], byExtendingSelection: false)
    page.table.keyDown(with: try key("\r", 36))
    #expect(page.current == page.itemID(0))
    #expect(w.performKeyEquivalent(with: try key("[", 33, .command)))
    #expect(w.page == nil)
    w.openPage(.issues)
    let tab = w.tabs.active
    let chat = try #require(w.shell.chats.first { .chat($0.id) != w.selected })
    w.open(chat.id)
    #expect(w.page == nil && w.tabs.active != tab)
  }

  @Test func aSavedListCanBeReadWhileTheScreenIsLocked() throws {
    let cache = PageCache(folder: URL.temporaryDirectory.appending(path: "fox-pages-" + UUID().uuidString))
    defer { try? FileManager.default.removeItem(at: cache.folder) }
    cache.save(["one"], as: "list")
    let kind = try cache.folder.appending(path: "list.json").resourceValues(forKeys: [.fileProtectionKey]).fileProtection
    #expect(kind != .complete && kind != .completeUnlessOpen)
    #expect(cache.load("list") == ["one"])
  }

  @Test func anUnsentPullRequestCommentComesBackAfterReopening() async throws {
    let stage = try await PageStage()
    defer { stage.end() }
    let source = PageSource(id: nil, name: "Studio", host: stage.host)
    func open(_ key: String) -> PullRequestView {
      let page = PullRequestsPage(stage.w.s, workspace: stage.w, sources: { [source] }, cache: stage.cache)
      return PullRequestView(page, key, [:], nil, stage.host)
    }
    do {
      let view = open("sample/trail-map#3000")
      let editor = view.editor("comment", "Leave a comment", action: "Comment") { _ in }
      editor.text.string = "Still checking the map.\nPlease keep the legend."
      editor.textDidChange(Notification(name: NSText.didChangeNotification, object: editor.text))
    }
    let reopened = open("sample/trail-map#3000")
    let editor = reopened.editor("comment", "Leave a comment", action: "Comment") { _ in }
    #expect(editor.text.string == "Still checking the map.\nPlease keep the legend.")
    let other = open("sample/trail-map#2999")
    #expect(other.editor("comment", "Leave a comment", action: "Comment") { _ in }.text.string.isEmpty)
  }

  @Test func twoThousandRequestsShowFromTheStoreAtOnce() async throws {
    let stage = try await PageStage(SamplePages(pulls: 2_000)); defer { stage.end() }
    stage.cache.save(try JSONDecoder().decode(PullRequestListing.self, from: JSONSerialization.data(withJSONObject: SamplePages.pulls(2_000))), as: "pulls")
    await stage.host.refuse("pullRequests.list", "Slow")
    let clock = ContinuousClock(), start = clock.now
    stage.w.openPage(.pulls)
    let page = try #require(stage.w.page as? PullRequestsPage)
    try await briefly("The saved pull requests never showed") { page.listing != nil }
    stage.w.layoutSubtreeIfNeeded()
    let time = clock.now - start
    print("2,000 pull requests on the page in \(time)")
    #expect(page.table.numberOfRows > 1_500)
    #expect(time < .milliseconds(100))
    try await settle { !page.busy }
    #expect(page.rows.contains { if case .note(let words) = $0 { words == "Slow Showing the last pull requests loaded." } else { false } })
    #expect(pageViews(page.table).count < 400)
  }

  @Test func emptyFailedAndFilteredListsSayWhatToDo() async throws {
    let stage = try await PageStage(SamplePages(pulls: 0, issues: 0)); defer { stage.end() }
    stage.w.openPage(.pulls)
    let page = try #require(stage.w.page as? PullRequestsPage)
    try await settle { !page.busy }
    #expect(pageWords(page).contains("No pull requests") && pageButton(page, "Check again") != nil)
    page.change { $0.draft = "only" }
    try await settle { !page.busy }
    #expect(pageWords(page).contains("Nothing under these filters"))
    page.change { $0.draft = nil; $0.q = "canoe" }
    try await settle { !page.busy }
    #expect(pageWords(page).contains("Nothing matches “canoe”") && pageButton(page, "Clear search") != nil)
    page.change { $0.q = nil }
    await stage.host.refuse("pullRequests.list", "Sign in to GitHub first.")
    page.reload()
    try await settle { !page.busy }
    #expect(pageWords(page).contains("Could not load pull requests") && pageButton(page, "Open settings") != nil && pageButton(page, "Retry") != nil)
    stage.w.openPage(.issues)
    let issues = try #require(stage.w.page)
    try await settle { !issues.busy }
    #expect(pageWords(issues).contains("No issues"))
  }

  @Test func savedViewsAreMadeChangedAndRemoved() async throws {
    let stage = try await PageStage(); defer { stage.end() }
    stage.w.openPage(.pulls)
    let page = try #require(stage.w.page as? PullRequestsPage)
    page.change { $0.involvement = "reviewing" }
    let made = SavedPageView(name: "Mine", preferences: page.view)
    stage.w.p.pullRequestViews = [made]
    try #require(page.viewMenu(page).items.first as? ChatMenuItem).invokeChatAction()
    #expect(pageButton(page, "Mine") != nil)
    page.change { $0.state = "merged" }
    #expect(pageButton(page, "Mine *") != nil)
    try #require(page.viewMenu(page).item(withTitle: "Update saved view") as? ChatMenuItem).invokeChatAction()
    #expect(stage.w.p.pullRequestViews?.first?.preferences.state == "merged")
    let saved = try JSONDecoder().decode(Preferences.self, from: JSONEncoder().encode(stage.w.p))
    #expect(saved.pullRequestViews?.first?.name == "Mine" && saved.pullRequestList?.involvement == "reviewing")
    try #require(page.viewMenu(page).item(withTitle: "Delete view") as? ChatMenuItem).invokeChatAction()
    #expect(stage.w.p.pullRequestViews == [])
  }

  private func open(_ stage: PageStage) async throws -> PullRequestView {
    stage.w.openPage(.pulls)
    let page = try #require(stage.w.page as? PullRequestsPage)
    try await settle { !page.busy }
    page.open(page.itemID(0))
    let view = try #require(page.details.first?.view as? PullRequestView)
    try await settle { view.state.detail != nil && view.state.activity != nil }
    stage.w.layoutSubtreeIfNeeded()
    return view
  }

  @Test func labelsAreWholeAndCodeHasItsBlock() async throws {
    let stage = try await PageStage(); defer { stage.end() }
    let view = try await open(stage)
    for field in pageViews(view).compactMap({ $0 as? NSTextField }) where field.superview is PageFlow {
      #expect(field.frame.width > ceil(field.attributedStringValue.size().width) + 3, "\(field.stringValue)")
    }
    let body = try #require(pageViews(view).compactMap { $0 as? PageMarkdown }.first)
    #expect(!body.string.contains("```") && body.string.contains("let legend = Legend"))
    let at = (body.string as NSString).range(of: "let legend").location
    let paragraph = body.textStorage?.attribute(.paragraphStyle, at: at, effectiveRange: nil) as? NSParagraphStyle
    #expect(paragraph?.textBlocks.isEmpty == false)
    let back = stage.w.pageBack
    back.layoutSubtreeIfNeeded()
    #expect(back.label.frame.width >= ceil(back.label.intrinsicContentSize.width) + 4)
  }

  @Test func mergingAsksFirstAndSendsTheReadVersion() async throws {
    let stage = try await PageStage(); defer { stage.end() }
    let view = try await open(stage)
    try #require(pageButton(view, "Merge")).performClick(nil)
    #expect(await stage.host.calls("pullRequests.runAction").isEmpty)
    let sure = try #require(pageButton(view, "Confirm merge?"))
    sure.performClick(nil)
    try await settle { await !stage.host.calls("pullRequests.runAction").isEmpty }
    let sent = try #require(await stage.host.calls("pullRequests.runAction").first)
    #expect(sent["action"] == .string("merge") && sent["mergeMethod"] == .string("merge") && sent["expectedHeadSha"] == .string("aaaaaaaa1111"))
  }

  @Test func aRefusedActionIsSaidAndNothingChanges() async throws {
    let stage = try await PageStage(); defer { stage.end() }
    let view = try await open(stage)
    await stage.host.refuse("pullRequests.runAction", "You cannot do this here.")
    view.act("close")
    try await settle { view.state.note != nil }
    #expect(pageWords(view).contains("You cannot do this here.") && view.state.detail?.state == "open")
  }

  @Test func theHeadStaysLowAndTheMainStepFollowsTheState() async throws {
    let stage = try await PageStage(); defer { stage.end() }
    let view = try await open(stage)
    #expect(view.head.height(for: view.bounds.width) <= 96)
    #expect(view.head.review.items.isEmpty)
    let detail = try #require(view.state.detail)
    #expect(view.head.tools.items.count == (view.main(detail) == .none ? 1 : 2))
    #expect(view.moreMenu(detail).items.map(\.title).contains("Check out"))
    let top = -view.body.contentInsets.top
    #expect(view.body.contentView.bounds.minY == top)
    view.body.contentView.scroll(to: NSPoint(x: 0, y: top + 300))
    #expect(view.head.frame.minY == -view.head.lead(view.bounds.width))
    view.choose("Code")
    try await settle { view.diff != nil && view.state.viewed != nil }
    #expect(view.head.frame.minY == 0 && pageButton(view, "Review") != nil)
    view.toggleReview()
    #expect(!view.reviewCard.isHidden && view.reviewCard.frame.width == 320 && view.reviewCard.frame.maxX <= view.bounds.width)
    view.cancelOperation(nil)
    #expect(view.reviewCard.isHidden)
  }

  @Test func aFailedCheckOpensTheEndOfItsLog() async throws {
    let stage = try await PageStage(); defer { stage.end() }
    let view = try await open(stage)
    let check = try JSONDecoder().decode(PullRequestCheck.self, from: Data(#"{"name":"unit","status":"failure"}"#.utf8))
    view.toggleLog(check)
    #expect(view.state.logs.keys.contains("unit"))
    try await settle { view.state.logs["unit"].flatMap { $0 } != nil }
    let log = try #require(view.state.logs["unit"].flatMap { $0 })
    #expect(log.hasPrefix("line 21") && log.hasSuffix("line 60"))
    #expect(await stage.host.calls("pullRequests.checkLog").first?["check"] == .string("unit"))
    view.toggleLog(check)
    #expect(view.state.logs.isEmpty)
  }

  @Test func aReviewCarriesItsLineComments() async throws {
    let stage = try await PageStage(); defer { stage.end() }
    let view = try await open(stage)
    view.choose("Code")
    try await settle { view.diff != nil && view.state.viewed != nil }
    #expect(view.diff?.files.map(\.path) == ["Sources/Legend.swift", "Sources/Map.swift", "docs/old.md"])
    #expect(view.diff?.collapsed == ["docs/old.md"])
    let lines = ChangesInlineDiff.numberedLines(view.diff?.patches["Sources/Map.swift"] ?? "", hideWhitespace: false)
    #expect(view.remark("Sources/Map.swift", false, Array(lines[2...3]), "Why a double?"))
    view.state.reviewing = true
    view.state.verdict = "request-changes"
    view.rebuild()
    #expect(pageButton(view, "Submit review")?.isEnabled == false)
    await stage.host.refuse("pullRequests.submitReview", "Try later.")
    await #expect(throws: (any Error).self) { try await view.submitReview("Please keep one scale.") }
    #expect(view.state.pending.count == 1)
    await stage.host.refuse("pullRequests.submitReview", nil)
    try await view.submitReview("Please keep one scale.")
    let sent = try #require(await stage.host.calls("pullRequests.submitReview").last)
    #expect(sent["verdict"] == .string("request-changes"))
    #expect(sent["comments"] == .array([.object(["path": .string("Sources/Map.swift"), "body": .string("Why a double?"),
      "position": .object(["kind": .string("added"), "newLine": .number(10)]), "startPosition": .object(["kind": .string("added"), "newLine": .number(9)])])]))
    #expect(view.state.pending.isEmpty && !view.state.reviewing)
  }

  @Test func viewedMarksGoToTheHostAndComeBackWhenRefused() async throws {
    let stage = try await PageStage(); defer { stage.end() }
    let view = try await open(stage)
    view.choose("Code")
    try await settle { view.state.viewed != nil }
    view.setViewed("Sources/Map.swift", true)
    try await settle { await stage.host.calls("pullRequests.setFilesViewed").count == 1 }
    #expect(view.state.viewed?["Sources/Map.swift"] == "viewed" && view.diff?.collapsed.contains("Sources/Map.swift") == true)
    await stage.host.refuse("pullRequests.setFilesViewed", "No.")
    view.setViewed("Sources/Legend.swift", true)
    try await settle { view.state.note == "No." }
    #expect(view.state.viewed?["Sources/Legend.swift"] != "viewed")
  }

  @Test func aVeryLargeDiffOpensFolded() async throws {
    let stage = try await PageStage(SamplePages(lines: 20_000)); defer { stage.end() }
    let view = try await open(stage)
    let start = ContinuousClock.now
    view.choose("Code")
    try await settle { view.diff != nil }
    stage.w.layoutSubtreeIfNeeded()
    print("A diff of 20,000 lines in \(ContinuousClock.now - start)")
    #expect(view.diff?.collapsed.contains("Sources/Legend.swift") == true)
    #expect(view.diff?.patches["Sources/Legend.swift"] == "Diff too large to display.")
    let diff = try #require(view.diff)
    #expect(pageViews(diff).count < 400)
  }

  @Test func checkingOutStartsAChatInTheWorktree() async throws {
    let stage = try await PageStage(); defer { stage.end() }
    let view = try await open(stage)
    let known = Set(stage.w.drafts.keys)
    let detail = try #require(view.state.detail)
    try #require(view.checkoutMenu(detail).item(withTitle: "In a folder copy") as? ChatMenuItem).invokeChatAction()
    try await settle { stage.w.page == nil }
    let sent = try #require(await stage.host.calls("git.preparePullRequestThread").first)
    #expect(sent["mode"] == .string("worktree") && sent["cwd"] == .string("/sample/trail-map"))
    let id = try #require(stage.w.drafts.keys.first { !known.contains($0) })
    #expect(stage.w.drafts[id]?.newChat?.worktreePath == "/sample/worktrees/map-legend" && stage.w.drafts[id]?.newChat?.branch == "map-legend")
  }

  @Test func issuesChangeStateAndStartAChat() async throws {
    let stage = try await PageStage(); defer { stage.end() }
    stage.w.openPage(.issues)
    let page = try #require(stage.w.page as? IssuesPage)
    try await settle { !page.busy }
    page.open(page.itemID(0))
    let view = try #require(page.details.first?.view as? IssueView)
    try await settle { view.issue != nil }
    let words = pageWords(view)
    #expect(words.contains("theo added map") && words.contains("Closes this issue") && words.contains("The new file is in the shared folder."))
    let issue = try #require(view.issue)
    try #require(view.stateMenu(issue).items.first as? ChatMenuItem).invokeChatAction()
    try await settle { await !stage.host.calls("issues.setState").isEmpty }
    #expect(await stage.host.calls("issues.setState").first?["state"] == .string("Closed"))
    let known = Set(stage.w.drafts.keys)
    try #require(pageButton(view, "Start a chat about it")).invoke()
    #expect(stage.w.page == nil)
    let draft = try #require(stage.w.drafts.first { !known.contains($0.key) }?.value)
    #expect(draft.text.contains("#900") && draft.text.contains("> The survey of this year"))
  }

  @Test func usageAsksBeforeItReads() async throws {
    let stage = try await PageStage(); defer { stage.end() }
    var answers = [String: Bool]()
    let host = stage.host
    stage.w.p.usageMetric = "cost"
    stage.w.openUsage(places: try stage.places { answers[$0] = $1; await host.allow() }, cache: stage.cache)
    let sheet = try #require(stage.w.usageSheet)
    try await settle { sheet.asking }
    let words = pageWords(sheet)
    #expect(words.contains("Show agent usage?") && words.contains("Codex") && words.contains("Claude Code"))
    #expect(pageButton(sheet, "Allow") != nil && pageButton(sheet, "Don't allow") != nil && pageButton(sheet, "Cost") == nil)
    let toggle = try #require(pageViews(sheet).compactMap { $0 as? SettingsSwitch }.first)
    toggle.state = .off
    toggle.change?()
    try #require(pageButton(sheet, "Allow")).invoke()
    try await settle { !sheet.asking && pageButton(sheet, "Cost") != nil && sheet.answers.first?.report.buckets.isEmpty == false }
    #expect(answers == ["codex": false, "claude": true])
    #expect(pageWords(sheet).contains("Daily cost") && pageWords(sheet).contains("gpt-5.4"))
    let bare = sheet.answers.flatMap(\.report.buckets).reduce(0) { $0 + $1.totals.uncachedInputTokens }
    #expect(pageViews(sheet).contains { $0.accessibilityLabel()?.contains("Uncached input \(UsageText.tokens(bare))") == true })
    #expect(pageWords(sheet).contains("27 sessions") && pageButton(sheet, "30 days")?.superview === sheet.card)
    sheet.metric = "tokens"
    #expect(pageWords(sheet).contains("Daily processed tokens") && stage.w.p.usageMetric == "tokens")
    sheet.metric = "limits"
    #expect(pageWords(sheet).contains("Codex · Weekly") && pageWords(sheet).contains("reset credit"))
    #expect(stage.w.handleEscape() && stage.w.usageSheet == nil)
  }

  @Test func usageIsASheetOverThePageThatWasOpen() async throws {
    let stage = try await PageStage(); defer { stage.end() }
    stage.w.openPage(.pulls)
    stage.w.openUsage(places: try stage.places(), cache: stage.cache)
    let sheet = try #require(stage.w.usageSheet)
    #expect(sheet.frame == stage.w.bounds && sheet.card.frame.width == 1080)
    #expect(stage.w.handleEscape())
    #expect(stage.w.usageSheet == nil && stage.w.page != nil)
  }

  @Test func projectFilterKeepsItsMarksApart() throws {
    let workspace = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
    let menu = WindowFrameMenu(workspace.sidebarFilterMenu(), style: workspace.s, width: 280, searchProjects: true)
    let search = try #require(pageViews(menu).compactMap { $0 as? NSSearchField }.first)
    let glass = try #require(menu.subviews.compactMap { $0 as? NSImageView }.first)
    #expect(glass.frame.maxX <= search.frame.minX && (search.cell as? NSSearchFieldCell)?.searchButtonCell == nil)
    let all = try #require(pageViews(menu).compactMap { $0 as? SidebarAction }.first { $0.accessibilityLabel() == "All projects" })
    all.layoutSubtreeIfNeeded()
    let marks = all.subviews.compactMap { $0 as? NSImageView }.filter { $0 !== all.icon }
    #expect(marks.count == 1 && marks[0].frame.minX > all.label.frame.minX + 100)
  }

  @Test func findMarksStayClearOfThePicture() throws {
    let transcript = Transcript(Style(Preferences(), offscreen: true))
    transcript.frame = NSRect(x: 0, y: 0, width: 820, height: 420)
    let file = FoxKit.Attachment(type: .image, id: "map", name: "Map.png", mimeType: "image/png", sizeBytes: 24)
    transcript.accept(.snapshot([ChatMessage(id: "ask", role: .user, text: "Compare the legend with this picture of the legend", createdAt: .now, attachments: [file])]))
    transcript.find("legend")
    transcript.layoutSubtreeIfNeeded()
    let words = try #require(pageViews(transcript).compactMap { $0 as? ChatLinkLabel }.first { $0.stringValue.hasPrefix("Compare") })
    let preview = try #require(pageViews(transcript).first { $0.accessibilityLabel() == "Preview Map.png" })
    let needed = words.cell?.cellSize(forBounds: NSRect(x: 0, y: 0, width: words.frame.width, height: 1_000)).height ?? 0
    #expect(words.frame.height >= floor(needed) && preview.convert(preview.bounds, to: words.superview).minY >= words.frame.maxY + 8)
    let marks = words.findMarks()
    #expect(marks.count == 2 && marks.allSatisfy { words.bounds.contains($0.0) && $0.0.height >= 18 })
    if let folder = ProcessInfo.processInfo.environment["FOX_PAGES_PICTURES"] {
      let image = try #require(transcript.bitmapImageRepForCachingDisplay(in: transcript.bounds))
      transcript.cacheDisplay(in: transcript.bounds, to: image)
      try #require(image.representation(using: .png, properties: [:])).write(to: URL(filePath: folder).appending(path: "find.png"))
    }
  }

  @Test func aRightClickKeepsTheRoundedRow() async throws {
    let stage = try await PageStage(); defer { stage.end() }
    let table = stage.w.sidebar.table
    let row = try #require((0..<table.numberOfRows).first { !stage.w.sidebar.contextMenu($0).items.isEmpty })
    let point = table.convert(NSPoint(x: 40, y: table.rect(ofRow: row).midY), to: nil)
    let event = try #require(NSEvent.mouseEvent(with: .rightMouseDown, location: point, modifierFlags: [], timestamp: 0,
      windowNumber: stage.app.main.windowNumber, context: nil, eventNumber: 0, clickCount: 1, pressure: 1))
    let menu = try #require(table.menu(for: event))
    #expect(menu.items.map(\.title) == stage.w.sidebar.contextMenu(row).items.map(\.title))
    #expect(table.clickedRow == -1)
  }
}
