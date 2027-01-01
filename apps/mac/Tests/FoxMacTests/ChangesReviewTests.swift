import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

@Suite(.serialized) @MainActor struct ChangesReviewTests {
  static func stage(_ fields: [String: Any] = [:], width: CGFloat = 1200) async throws -> (Application, Inspector, SamplePages) {
    let server = LandingServer(ChangesBarTests.samples)
    server.fields.merge(["hasWorkingTreeChanges": false,
      "pr": ["url": "https://github.com/sample/trail-map/pull/3000", "state": "open", "number": 3000]].merging(fields) { $1 }) { $1 }
    let (app, panel) = try await ChangesBarTests.open(server, width: width)
    let host = SamplePages(), w = app.workspace
    w.pages[.pulls] = PullRequestsPage(w.s, workspace: w, sources: { [PageSource(id: nil, name: "Studio", host: host)] },
      cache: PageCache(folder: FileManager.default.temporaryDirectory.appending(path: "fox-review-" + UUID().uuidString)))
    panel.setScope(.branch)
    await panel.previewTask?.value
    try await ChangesBarTests.settle { panel.inlineDiff.excerpt("src/legend.ts") != nil && panel.checkoutStatus?.pr != nil }
    return (app, panel, host)
  }

  static func comment(_ panel: Inspector, _ range: ClosedRange<Int>, _ text: String) throws {
    let lines = try #require(panel.inlineDiff.excerpt("src/legend.ts"))
    let note = try #require(ChangesInlineDiff.commentAttachment(path: "src/legend.ts", oldSide: false, range: range, text: text,
      lines: lines.filter { $0.new.map(range.contains) ?? false }))
    #expect(panel.inlineDiff.addComment?(note) == true)
    panel.updateBar()
  }

  private func row(_ panel: Inspector) -> ChatMenuItem? {
    let menu = NSMenu()
    panel.addReviewChoice(to: menu)
    return menu.items.first as? ChatMenuItem
  }

  @Test func commentsInChangesBecomeTheReviewOfThePullRequest() async throws {
    let (app, panel, host) = try await Self.stage()
    defer { app.main.close() }
    #expect(row(panel) == nil)
    try Self.comment(panel, 11...12, "Sort by name.")
    try Self.comment(panel, 13...13, "Keep the brace.")
    #expect(panel.bar.hasMore)
    let choice = try #require(row(panel))
    #expect(choice.title == "Add to review of #3000" && choice.isEnabled && choice.detail == nil)
    choice.run?()
    let page = try #require(app.workspace.page as? PullRequestsPage)
    let view = try #require(page.details.first?.view as? PullRequestView)
    try await ChangesBarTests.settle { !view.state.pending.isEmpty }
    #expect(view.state.pending.map(\.body) == ["Sort by name.", "Keep the brace."])
    #expect(view.state.pending[0].position == .object(["kind": .string("added"), "newLine": .number(12)]))
    #expect(view.state.pending[0].start == .object(["kind": .string("added"), "newLine": .number(11)]))
    #expect(view.state.pending[1].position == .object(["kind": .string("context"), "oldLine": .number(12), "newLine": .number(13), "side": .string("right")]))
    #expect(view.state.reviewing && view.state.tab == "Code")
    #expect(panel.reviewComments.isEmpty)
    #expect(await host.calls("pullRequests.submitReview").isEmpty)
  }

  @Test func linesThatWereNotPushedStayWithTheAgent() async throws {
    let (app, panel, _) = try await Self.stage(["aheadCount": 1])
    defer { app.main.close() }
    try Self.comment(panel, 11...11, "Sort by name.")
    let choice = try #require(row(panel))
    #expect(!choice.isEnabled && choice.detail == "Push the changes first, so that the lines match.")
    panel.addCommentsToReview()
    #expect(app.workspace.page == nil && panel.reviewComments.count == 1)
  }

  @Test func withoutAnOpenPullRequestThereIsNoSuchChoice() async throws {
    let (app, panel, _) = try await Self.stage(["pr": ["url": "https://github.com/sample/trail-map/pull/3000", "state": "merged", "number": 3000]])
    defer { app.main.close() }
    try Self.comment(panel, 11...11, "Sort by name.")
    #expect(row(panel) == nil)
  }

  @Test func everyVerdictAsksBeforeItGoesOut() async throws {
    let (app, panel, host) = try await Self.stage()
    defer { app.main.close() }
    try Self.comment(panel, 11...11, "Sort by name.")
    panel.addCommentsToReview()
    let page = try #require(app.workspace.page as? PullRequestsPage)
    let view = try #require(page.details.first?.view as? PullRequestView)
    try await ChangesBarTests.settle { !view.state.pending.isEmpty }
    for verdict in ["comment", "request-changes", "approve"] {
      view.state.verdict = verdict
      view.state.editors["review"] = nil
      view.rebuild()
      #expect(view.state.editors["review"]?.question == (view.state.verdict == "approve" ? "Confirm approve?" : "Submit this review?"))
    }
    #expect(await host.calls("pullRequests.submitReview").isEmpty)
  }

  @Test(arguments: [true, false]) func theDiffStaysWhenTheThemeChanges(loaded: Bool) async throws {
    let (app, panel, _) = try await Self.stage()
    defer { app.main.close() }
    let w = app.workspace
    try Self.comment(panel, 11...12, "Sort by name.")
    panel.addCommentsToReview()
    let page = try #require(w.page as? PullRequestsPage)
    func view() -> PullRequestView? { page.details.first?.view as? PullRequestView }
    try await ChangesBarTests.settle { loaded ? view()?.diff != nil : view()?.state.diffLoading == true || view()?.diff != nil }
    var preferences = w.p
    preferences.mode = preferences.mode == .light ? .dark : .light
    w.apply(preferences)
    try await ChangesBarTests.settle { ((w.page as? PullRequestsPage)?.details.first?.view as? PullRequestView)?.diff != nil }
    let after = try #require((w.page as? PullRequestsPage)?.details.first?.view as? PullRequestView)
    try await ChangesBarTests.settle { !after.state.pending.isEmpty }
    #expect(after.state.pending.count == 1 && !after.state.diffLoading)
  }

  @Test func theKeysAskLikeTheButton() async throws {
    _ = NSApplication.shared
    let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 400, height: 200), styleMask: .borderless, backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    defer { window.close() }
    var sent = 0
    let editor = PageEditor(Style(Preferences()), "Words", value: "Good.", action: "Submit review") { _ in sent += 1 }
    editor.question = "Confirm approve?"
    editor.frame = NSRect(x: 0, y: 0, width: 400, height: 200)
    window.contentView?.addSubview(editor)
    window.makeFirstResponder(editor.text)
    let key = try #require(NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: .command, timestamp: 0,
      windowNumber: window.windowNumber, context: nil, characters: "\r", charactersIgnoringModifiers: "\r", isARepeat: false, keyCode: 36))
    #expect(editor.performKeyEquivalent(with: key))
    try await Task.sleep(for: .milliseconds(50))
    #expect(sent == 0)
    #expect(editor.performKeyEquivalent(with: key))
    try await ChangesBarTests.settle { sent == 1 }
    #expect(sent == 1)
  }

  @Test func aCommentWhoseLinesMovedStaysInChanges() async throws {
    let (app, panel, _) = try await Self.stage()
    defer { app.main.close() }
    let lines = try #require(panel.inlineDiff.excerpt("src/legend.ts")).filter { $0.new == 11 }
    let moved = lines.map { ChangesInlineDiff.Line(kind: $0.kind, old: $0.old, new: $0.new, text: "let before = 1") }
    let note = try #require(ChangesInlineDiff.commentAttachment(path: "src/legend.ts", oldSide: false, range: 11...11, text: "Why?", lines: moved))
    #expect(panel.inlineDiff.addComment?(note) == true)
    panel.addCommentsToReview()
    #expect(app.workspace.page == nil && panel.reviewComments.count == 1)
    try Self.comment(panel, 13...13, "Keep the brace.")
    panel.addCommentsToReview()
    try await ChangesBarTests.settle { panel.reviewComments.count == 1 }
    #expect(panel.reviewComments.first?.terminalContext?.text == "Why?")
  }

  private func view(_ app: Application) -> PullRequestView? {
    (app.workspace.page as? PullRequestsPage)?.details.first?.view as? PullRequestView
  }
  private func changeTheme(_ app: Application) {
    var preferences = app.workspace.p
    preferences.mode = preferences.mode == .light ? .dark : .light
    app.workspace.apply(preferences)
  }
  private func reviewed(_ stage: (Application, Inspector, SamplePages)) async throws -> PullRequestView {
    try Self.comment(stage.1, 11...11, "Sort by name.")
    stage.1.addCommentsToReview()
    try await ChangesBarTests.settle { self.view(stage.0)?.state.pending.count == 1 && self.view(stage.0)?.diff != nil }
    return try #require(view(stage.0))
  }

  @Test func typedWordsStayWhenTheThemeChanges() async throws {
    let stage = try await Self.stage()
    defer { stage.0.main.close() }
    let first = try await reviewed(stage)
    let editor = try #require(first.state.editors["review"])
    editor.text.string = "A long summary"
    editor.text.didChangeText()
    changeTheme(stage.0)
    changeTheme(stage.0)
    let after = try #require(view(stage.0))
    #expect(after !== first && after.state.editors["review"]?.text.string == "A long summary")
  }

  @Test func onlyTheSentCommentsLeaveAndNothingGoesOutTwice() async throws {
    let stage = try await Self.stage()
    defer { stage.0.main.close() }
    let first = try await reviewed(stage), host = stage.2
    await host.hold(["pullRequests.submitReview"])
    let sending = Task { try await first.submitReview("Good.") }
    try await ChangesBarTests.settle { first.state.editors["review"] != nil }
    try await Task.sleep(for: .milliseconds(50))
    changeTheme(stage.0)
    let after = try #require(view(stage.0))
    #expect(after.remark("src/legend.ts", false, [.init(kind: "+", old: nil, new: 12, text: "x")], "One more"))
    let again = Task { (try? await after.submitReview("Good.")) != nil }
    try await Task.sleep(for: .milliseconds(50))
    await host.hold([])
    #expect(await again.value == false)
    try await sending.value
    #expect(after.state.pending.map(\.body) == ["One more"] && after.state.reviewing)
    #expect(await host.calls("pullRequests.submitReview").count == 1)
  }

  @Test func aLoadThatTheThemeEndedLeavesNoError() async throws {
    let stage = try await Self.stage()
    defer { stage.0.main.close() }
    let first = try await reviewed(stage), host = stage.2
    await host.hold(["pullRequests.detail", "pullRequests.activity"])
    first.load()
    try await Task.sleep(for: .milliseconds(50))
    changeTheme(stage.0)
    try await Task.sleep(for: .milliseconds(100))
    let after = try #require(view(stage.0))
    #expect(after.state.problem == nil && after.state.problems["activity"] == nil)
    await host.hold([])
  }

  @Test func theCommentsOfAReviewOutliveItsTab() async throws {
    let stage = try await Self.stage()
    defer { stage.0.main.close() }
    _ = try await reviewed(stage)
    let page = try #require(stage.0.workspace.page as? PullRequestsPage), key = try #require(page.current)
    page.closeDetail(key)
    await stage.2.push("bbbbbbbb2222")
    page.open(key)
    let after = try #require(view(stage.0))
    #expect(after.state.pending.map(\.body) == ["Sort by name."] && after.state.reviewing)
    try await ChangesBarTests.settle { after.state.detail?.headSha == "bbbbbbbb2222" }
    #expect(after.state.reviewHead == "aaaaaaaa1111", "They were written on the older commit.")
  }

  @Test func freshCommentsBelongToTheNewestCommit() async throws {
    let (app, panel, host) = try await Self.stage()
    defer { app.main.close() }
    try Self.comment(panel, 13...13, "First look.")
    app.workspace.openPage(.pulls)
    let page = try #require(app.workspace.page as? PullRequestsPage)
    #expect(page.submitted("https://github.com/sample/trail-map/pull/3000"))
    try await ChangesBarTests.settle { self.view(app)?.state.detail != nil && self.view(app)?.state.loading == false }
    await host.push("bbbbbbbb2222")
    panel.addCommentsToReview()
    try await ChangesBarTests.settle { self.view(app)?.state.pending.isEmpty == false }
    let after = try #require(view(app))
    #expect(after.state.detail?.headSha == "bbbbbbbb2222" && after.state.reviewHead == nil)
  }

  @Test func anotherCommitKeepsTheCommentsInChanges() async throws {
    let (app, panel, host) = try await Self.stage(["headSha": "aaaaaaaa1111"])
    defer { app.main.close() }
    try Self.comment(panel, 11...11, "Sort by name.")
    await host.push("bbbbbbbb2222")
    panel.addCommentsToReview()
    try await ChangesBarTests.settle { self.view(app)?.state.detail != nil && self.view(app)?.state.loading == false }
    #expect(view(app)?.state.pending.isEmpty == true && panel.reviewComments.count == 1)
  }

  private func second(_ stage: (Application, Inspector, SamplePages)) throws -> PullRequestView {
    let first = try #require(view(stage.0))
    return PullRequestView(first.page, first.key, first.ref, nil, stage.2)
  }

  @Test func twoViewsShareOneReview() async throws {
    let stage = try await Self.stage()
    defer { stage.0.main.close() }
    let first = try await reviewed(stage)
    let other = try second(stage)
    #expect(other.state.pending.map(\.body) == ["Sort by name."])
    #expect(other.remark("src/legend.ts", false, [.init(kind: "+", old: nil, new: 12, text: "x")], "One more"))
    #expect(first.state.pending.map(\.body) == ["Sort by name.", "One more"])
    try await first.submitReview("Good.")
    #expect(first.state.pending.isEmpty && other.state.pending.isEmpty && !other.state.reviewing)
    #expect(await stage.2.calls("pullRequests.submitReview").count == 1)
  }

  @Test func aReviewOnItsWayIsKnownInAViewOpenedAgain() async throws {
    let stage = try await Self.stage()
    defer { stage.0.main.close() }
    let first = try await reviewed(stage), host = stage.2
    await host.hold(["pullRequests.submitReview"])
    let sending = Task { try await first.submitReview("Good.") }
    try await Task.sleep(for: .milliseconds(50))
    let page = first.page, key = try #require(page.current)
    page.closeDetail(key)
    page.open(key)
    let after = try #require(view(stage.0))
    #expect(after !== first)
    let again = Task { (try? await after.submitReview("Good.")) != nil }
    try await Task.sleep(for: .milliseconds(50))
    await host.hold([])
    #expect(await again.value == false)
    try await sending.value
    #expect(after.state.pending.isEmpty && !after.state.reviewing)
    #expect(await host.calls("pullRequests.submitReview").count == 1)
  }

  @Test func repositoriesWithLikeNamesKeepTheirOwnComments() async throws {
    let stage = try await Self.stage()
    defer { stage.0.main.close() }
    let first = try await reviewed(stage)
    func made(_ repository: String) -> PullRequestView {
      PullRequestView(first.page, ":github.com:\(repository)#7", first.ref, nil, stage.2)
    }
    let one = made("foo-bar/baz"), two = made("foo/bar-baz")
    #expect(one.remark("src/legend.ts", false, [.init(kind: "+", old: nil, new: 12, text: "x")], "Mine"))
    #expect(two.state.pending.isEmpty && made("foo/bar-baz").state.pending.isEmpty && made("foo-bar/baz").state.pending.count == 1)
  }

  @Test func anotherBaseKeepsTheCommentsInChanges() async throws {
    let (app, panel, _) = try await Self.stage()
    defer { app.main.close() }
    try Self.comment(panel, 11...11, "Sort by name.")
    panel.reviewSource = try JSONDecoder().decode(ReviewPatchSource.self, from: Data(
      #"{"kind":"branch-range","baseRef":"origin/develop","diff":"","truncated":false,"files":[]}"#.utf8))
    panel.addCommentsToReview()
    try await ChangesBarTests.settle { self.view(app)?.state.detail != nil }
    try await Task.sleep(for: .milliseconds(50))
    #expect(view(app)?.state.pending.isEmpty == true && panel.reviewComments.count == 1)
  }

  @Test func aPullRequestThatDoesNotLoadKeepsTheCommentsInChanges() async throws {
    let (app, panel, host) = try await Self.stage()
    defer { app.main.close() }
    await host.refuse("pullRequests.detail", "Offline")
    try Self.comment(panel, 11...11, "Sort by name.")
    panel.addCommentsToReview()
    try await ChangesBarTests.settle { self.view(app)?.state.problem != nil }
    #expect(view(app)?.state.pending.isEmpty == true && panel.reviewComments.count == 1)
  }

  @Test func theProjectOfTheChatOpensItsPullRequest() async throws {
    let (app, panel, host) = try await Self.stage()
    defer { app.main.close() }
    let w = app.workspace
    await host.hold(["pullRequests.list"])
    w.update(.init(projects: [Project(id: "other", name: "trail-map", path: "/sample/other"), Project(id: "trail", name: "Maps", path: "/sample/project")],
      chats: w.shell.chats))
    try Self.comment(panel, 11...11, "Sort by name.")
    panel.addCommentsToReview()
    #expect(view(app)?.ref["projectId"] == .string("trail"))
    await host.hold([])
  }
}
