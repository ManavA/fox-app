import AppKit
@testable import FoxKit
import Testing

@testable import FoxMac

@MainActor
struct ChatSettingsTests {
  @Test func chatRowsFollowShippedOrderAndRevealAdvanced() throws {
    let workspace = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
    let settings = Settings(workspace)
    settings.frame = NSRect(x: 0, y: 0, width: 1078, height: 758)
    settings.select(.chat)
    settings.layoutSubtreeIfNeeded()
    let rows = try #require(settings.subviews.compactMap { $0 as? SettingsRows }.first)
    let titles = [
      "Show formatting while you type", "Send with", "Make large pictures smaller", "Message field Advanced",
      "Messages while an agent works", "Open subagents and side chats in", "Open file links in",
      "Tabs", "Always show a pane", "Open chats at your last message", "How much text to show", "Agent steps in chats",
      "Show changes", "Ignore spaces in changes", "Files in changes start", "Colors for changes",
      "Open side panels by themselves",
      "Open pull requests and issues in Fox", "Screen reader announcements", "Chat state in the window title",
    ]
    let offsets = try titles.map { title in try #require(rows.scrollOffset(for: title), Comment(rawValue: title)) }
    #expect(offsets == offsets.sorted())
    #expect(rows.scrollOffset(for: "Show skills in the / menu") == nil)
    settings.select(.chat, target: "Show skills in the / menu")
    let expanded = try #require(settings.subviews.compactMap { $0 as? SettingsRows }.first)
    #expect(expanded.scrollOffset(for: "Show skills in the / menu") != nil)
    settings.change { $0.showTabs = false }
    let classic = try #require(settings.subviews.compactMap { $0 as? SettingsRows }.first)
    #expect(classic.scrollOffset(for: "Always show a pane") == nil)
  }
}

extension ChatSettingsTests {
  @Test func chatOpenTargetsDiffDefaultsAndProactivePriority() throws {
    #expect(SideThreadTarget.panel.opensInPanel(alternate: false))
    #expect(!SideThreadTarget.panel.opensInPanel(alternate: true))
    #expect(!SideThreadTarget.main.opensInPanel(alternate: false))
    #expect(SideThreadTarget.main.opensInPanel(alternate: true))
    #expect(ChatLink("Sources/route.swift:42:7") == .file("Sources/route.swift", line: 42))
    #expect(ChatLink("https://github.com/fox/trail-map/pull/2")?.isForgeItem == true)
    #expect(ChatLink("https://github.com/fox/trail-map")?.isForgeItem == false)
    #expect(ChatLink("https://gitlab.example/fox/maps/trail-map/-/merge_requests/2")?.isForgeItem == true)
    #expect(ChatLink("https://github.example/fox/trail-map/pull/2")?.isForgeItem == true)
    #expect(ChatLink("javascript:alert(1)") == nil)
    #expect(ProactiveChatPanel.choose(subagents: true, pullRequest: true, files: 4, lines: 100) == .subagents)
    #expect(ProactiveChatPanel.choose(subagents: false, pullRequest: true, files: 4, lines: 100) == .pullRequest)
    #expect(ProactiveChatPanel.choose(subagents: false, pullRequest: false, files: 3, lines: 0) == .changes)
    #expect(ProactiveChatPanel.choose(subagents: false, pullRequest: false, files: 2, lines: 50) == .changes)
    #expect(ProactiveChatPanel.choose(subagents: false, pullRequest: false, files: 2, lines: 49) == nil)
  }
}

extension ChatSettingsTests {
  @Test func chatControlsSaveEveryValueAndResetDeviceDefaultsWhileDisconnected() throws {
    let workspace = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
    let settings = Settings(workspace)
    settings.select(.chat, target: "Show skills in the / menu")

    func find<T: NSView>(_ type: T.Type, label: String, in view: NSView) -> T? {
      if let control = view as? T, control.accessibilityLabel() == label { return control }
      return view.subviews.lazy.compactMap { find(type, label: label, in: $0) }.first
    }
    func set(_ label: String, _ enabled: Bool) throws {
      let control = try #require(find(SettingsSwitch.self, label: label, in: settings))
      control.state = enabled ? .on : .off
      control.change?()
    }
    func choose(_ label: String, _ value: String) throws {
      let control = try #require(find(Choice.self, label: label, in: settings))
      try #require(control.item(withTitle: value) != nil)
      control.selectItem(withTitle: value)
      control.change()
    }

    try set("Show formatting while you type", false)
    try choose("Send with", "⌘ + Enter for multiline prompts")
    #expect(workspace.p.effectiveSendShortcut == .multiline)
    #expect(FollowUpBehavior.help(for: workspace.p.effectiveSendShortcut).contains("⌘ + Enter / ⌘ + Shift + Enter"))
    try choose("Send with", "⌘ + Enter always")
    try set("Make large pictures smaller", false)
    try set("Show skills in the / menu", false)
    try choose("Messages while an agent works", "Queue")
    try choose("Open subagents and side chats in", "Main view")
    try choose("Open file links in", "Side panel")
    for pane in PinnedChatPane.allCases {
      try choose("Always show a pane", pane.title)
      #expect(workspace.p.pinnedWorkspacePane == pane)
    }
    try set("Tabs", false)
    try set("Open chats at your last message", true)
    try choose("How much text to show", "Every step")
    try choose("Agent steps in chats", "Zen")
    try choose("Show changes", DiffLayoutPreference.split.title)
    try set("Ignore spaces in changes", false)
    try choose("Files in changes start", "Expanded")
    try choose("Colors for changes", "Blue & orange")
    try set("Open side panels by themselves", true)
    try set("Open pull requests and issues in Fox", false)
    try choose("Screen reader announcements", "Everything")
    try set("Chat state in the window title", true)

    let data = try JSONEncoder().encode(workspace.p)
    let saved = try JSONDecoder().decode(Preferences.self, from: data)
    #expect(saved.richTextComposer == false)
    #expect(saved.sendShortcut == .modifier)
    #expect(saved.resizeImageAttachments == false)
    #expect(saved.showSkillsInSlashMenu == false)
    #expect(saved.followUpBehavior == .queue)
    #expect(saved.sideThreadOpenTarget == .main)
    #expect(saved.fileLinkOpenTarget == .panel)
    #expect(saved.showTabs == false && saved.pinnedWorkspacePane == .plan)
    #expect(saved.openChatAtLastMessage == true)
    #expect(saved.chatDetail == .normal)
    #expect(saved.toolCallVisibility == .zen)
    #expect(saved.diffLayout == .split && saved.diffIgnoreWhitespace == false)
    #expect(saved.diffFilesCollapsed == false && saved.diffColors == .blueOrange)
    #expect(saved.proactivePanelsEnabled == true && saved.pullRequestLinksOpenInApp == false)
    #expect(saved.screenReaderAnnouncements == .everything && saved.screenReaderWindowTitle == true)

    let resetLabels = [
      "Show formatting while you type", "Send with", "Make large pictures smaller", "Show skills in the / menu",
      "Messages while an agent works", "Open subagents and side chats in", "Open file links in",
      "Open chats at your last message", "How much text to show", "Agent steps in chats", "Show changes",
      "Ignore spaces in changes", "Files in changes start", "Colors for changes", "Open side panels by themselves",
      "Open pull requests and issues in Fox", "Screen reader announcements", "Chat state in the window title",
    ]
    for name in resetLabels {
      let label = name + ": Reset to default"
      let button = try #require(find(ActionButton.self, label: label, in: settings))
      button.run?()
      #expect(find(ActionButton.self, label: label, in: settings) == nil)
    }
  }
}

extension ChatSettingsTests {
  @Test func linkAndPinnedPaneActionsUseTheChatAndItsCheckout() async throws {
    let fixture = FixtureServer(sample: true)
    let workspace = Workspace(fixture, Preferences(), Tabs(), live: false)
    let shell = try JSONDecoder().decode(ShellState.self, from: Data(
      """
      {"projects":[{"id":"trail-map","name":"trail-map","path":"/sample/trail-map"},
      {"id":"field-notes","name":"field-notes","path":"/sample/field-notes"}],
      "chats":[{"id":"trail-map","projectID":"trail-map","title":"Check the trail",
      "status":"idle","updatedAt":0,"unread":false},
      {"id":"field-notes","projectID":"field-notes","parentID":"trail-map","title":"Review field notes",
      "status":"working","updatedAt":0,"unread":false}],"groups":[],"stale":false}
      """.utf8))
    workspace.connected = true
    workspace.update(shell)
    let home = try #require(workspace.tabs.active)

    workspace.openSideThread("field-notes", alternate: true)
    #expect(workspace.tabs.active != home)
    workspace.close(try #require(workspace.tabs.active))
    workspace.selectTab(home)
    workspace.openSideThread("field-notes")
    #expect(workspace.tabs.active == home)
    #expect(workspace.leaves == [.chat("trail-map"), .chat("field-notes")])
    workspace.focus(.chat("trail-map"))
    workspace.p.pinnedWorkspacePane = .files
    workspace.togglePinnedChatPane()
    #expect(workspace.inspector?.pinnedKind == .files)
    workspace.togglePinnedChatPane()
    #expect(workspace.inspector == nil)

    workspace.openChatLink(.file("Sources/MapCamera.swift", line: 8), in: "trail-map")
    #expect(workspace.inspector?.chat == "trail-map")
    #expect(workspace.inspector?.files != nil)

    workspace.inspectChanges()
    let inspector = try #require(workspace.inspector)
    await inspector.loadTask?.value
    let auto = inspector.expandedDiffPaths
    #expect(auto.count > 1)
    let path = try #require(auto.sorted().first)
    inspector.toggleDiff(path)
    #expect(inspector.expandedDiffPaths == auto.subtracting([path]))
    workspace.p.diffFilesCollapsed = false
    inspector.reload()
    await inspector.loadTask?.value
    #expect(inspector.expandedDiffPaths == auto)
    inspector.dismiss()

    workspace.p.proactivePanelsEnabled = true
    workspace.offerChatPanel()
    #expect(workspace.inspector?.titleLabel.stringValue == "Helpers")
    workspace.inspector?.dismiss()
    workspace.offerChatPanel()
    #expect(workspace.inspector == nil)
  }

  @Test func classicLayoutAndPinChangesUpdateTheVisibleWorkspace() throws {
    let workspace = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
    workspace.frame.size = NSSize(width: 1440, height: 900)
    workspace.update(try JSONDecoder().decode(ShellState.self, from: Data(
      #"{"projects":[],"chats":[{"id":"trail-map","projectID":"trail-map","title":"Check the trail","status":"idle","updatedAt":0,"unread":false}],"groups":[],"stale":false}"#.utf8)))
    workspace.showPanel(.chat("field-notes"))
    workspace.layoutSubtreeIfNeeded()
    let settings = Settings(workspace)
    settings.change { $0.pinnedWorkspacePane = .files }
    workspace.layoutSubtreeIfNeeded()
    #expect(workspace.pinnedChatPane.title == "Files")
    settings.change { $0.showTabs = false }
    workspace.layoutSubtreeIfNeeded()
    #expect(workspace.newTab.isHidden)
    #expect(workspace.leaves == [.chat("field-notes")])
    settings.change { $0.showTabs = true }
    #expect(workspace.leaves.contains(.chat("trail-map")))
  }

  @Test func linkReferencesAndStatusTransitionsMatchTheirConsumers() throws {
    #expect(ChatLink("t3-thread://v1/trail-map") == .chat("trail-map", environment: nil))
    #expect(ChatLink("t3-thread://v2/field-notes/trail-map") == .chat("trail-map", environment: "field-notes"))
    #expect(ChatLink("https://app.t3.codes/threads/field-notes/trail-map") == .chat("trail-map", environment: "field-notes"))
    let link = try #require(ChatLink("https://github.com/fox/trail-map/pull/2"))
    guard case .pullRequest(let ref) = link.forgeItem(project: "trail-map") else {
      Issue.record("Expected a pull request reference")
      return
    }
    #expect(ref == ChatPullRequestRef(projectId: "trail-map", host: "github.com", repository: "fox/trail-map", number: 2))
    #expect(ProjectFilesView.relativePath("/sample/trail-map/Sources/route.swift", cwd: "/sample/trail-map")
      == "Sources/route.swift")
    let files = ChatReviewFile.read("""
      diff --git a/route.swift b/route.swift
      --- a/route.swift
      +++ b/route.swift
      @@ -1 +1 @@
      -old
      +new
      diff --git a/notes.md b/notes.md
      --- a/notes.md
      +++ /dev/null
      """)
    #expect(files.map(\.name) == ["route.swift", "notes.md"])
    var previous = try JSONDecoder().decode(Chat.self, from: Data(
      #"{"id":"trail-map","projectID":"trail-map","title":"Check the trail","status":"idle","updatedAt":0,"unread":false}"#.utf8))
    var next = previous
    next.status = .working
    #expect(ScreenReaderAnnouncements.statusChange(from: previous, to: next) == "Working")
    previous = next
    next.status = .needsYou
    next.requestID = "approval-1"
    next.pendingRequestKind = "command"
    #expect(ScreenReaderAnnouncements.statusChange(from: previous, to: next) == "Needs approval")
    previous = next
    #expect(ScreenReaderAnnouncements.statusChange(from: previous, to: next) == nil)
    next.requestID = "approval-2"
    #expect(ScreenReaderAnnouncements.statusChange(from: previous, to: next) == "Needs approval")
    next.requestID = "input-1"
    next.pendingRequestKind = "user_input"
    #expect(ScreenReaderAnnouncements.statusChange(from: previous, to: next) == "Needs your input")
    previous = next
    next.status = .done
    next.requestID = nil
    next.pendingRequestKind = nil
    #expect(ScreenReaderAnnouncements.statusChange(from: previous, to: next) == "New result")
  }
}

extension ChatSettingsTests {
  @Test func linkedItemActionsLoadOverviewCodeAndErrorsFromTheEnvironment() async throws {
    let remote = FixtureServer()
    let workspace = Workspace(remote, Preferences(), Tabs(), live: false)
    workspace.update(.init(projects: [Project(id: "trail-map", name: "trail-map", path: "/sample/trail-map")],
      chats: [Chat(id: "trail-map", projectID: "trail-map", title: "Check the trail", status: .idle, updatedAt: .now)]))
    let inspector = Inspector("Pull request #2", "trail-map", remote, workspace)
    workspace.inspector = inspector
    let reference = ChatPullRequestRef(projectId: "trail-map", host: "github.com",
      repository: "fox/trail-map", number: 2)
    let url = try #require(URL(string: "https://github.com/fox/trail-map/pull/2"))
    let reader = ChatLinkFixture()
    inspector.loadLinkedItem(.pullRequest(reference), url: url, reader: reader)
    await inspector.loadTask?.value
    #expect(await reader.requestedPullRequest == reference)
    #expect(inspector.status.stringValue == "Check the north ridge")
    let code = try #require(inspector.controls.arrangedSubviews.compactMap { $0 as? ActionButton }.first { $0.title == "Code" })
    code.run?()
    await inspector.loadTask?.value
    #expect(inspector.expandedDiffPaths.isEmpty)
    let file = try #require(inspector.doc.subviews.first as? InspectorDiffFile)
    #expect(file.path == "route.swift")
    file.disclosure?.run?()
    #expect(file.renderedPatch.contains("+northRidge"))
    file.disclosure?.run?()
    #expect(inspector.expandedDiffPaths.isEmpty)
    workspace.p.diffFilesCollapsed = false
    code.run?()
    await inspector.loadTask?.value
    #expect(inspector.expandedDiffPaths == ["route.swift", "notes.md"])
    let notes = try #require(inspector.doc.subviews.last as? InspectorDiffFile)
    #expect(!notes.renderedPatch.contains("+  field notes"))
    Settings(workspace).change { $0.diffIgnoreWhitespace = false }
    #expect(notes.renderedPatch.contains("+  field notes"))
    #expect(inspector.expandedDiffPaths == ["route.swift", "notes.md"])

    let issue = ChatIssueRef(projectId: "field-notes", tracker: "github", host: "github.com",
      scope: "fox/field-notes", key: "4")
    inspector.loadLinkedItem(.issue(issue), url: url, reader: reader)
    await inspector.loadTask?.value
    #expect(await reader.requestedIssue == issue)
    #expect(inspector.status.stringValue == FoxClientError.disconnected.localizedDescription)

    inspector.loadLinkedItem(.issue(issue), url: url, reader: nil)
    #expect(inspector.status.stringValue == "Linked items are unavailable on this connection.")
  }
}

private actor ChatLinkFixture: ChatLinkSourceControl {
  private(set) var requestedPullRequest: ChatPullRequestRef?
  private(set) var requestedIssue: ChatIssueRef?

  func chatPullRequest(_ ref: ChatPullRequestRef) throws -> ChatLinkedItemDetail {
    requestedPullRequest = ref
    return try JSONDecoder().decode(ChatLinkedItemDetail.self, from: Data(
      #"{"title":"Check the north ridge","body":"Update the distance in trail-map."}"#.utf8))
  }

  func chatIssue(_ ref: ChatIssueRef) throws -> ChatLinkedItemDetail {
    requestedIssue = ref
    throw FoxClientError.disconnected
  }

  func chatPullRequestDiff(_ ref: ChatPullRequestRef, cursor: String?) throws -> ChatPullRequestDiff {
    guard ref == requestedPullRequest, cursor == nil else { throw FoxClientError.invalidFrame }
    return try JSONDecoder().decode(ChatPullRequestDiff.self, from: Data(
      #"{"patch":"diff --git a/route.swift b/route.swift\n--- a/route.swift\n+++ b/route.swift\n@@ -1 +1 @@\n-old\n+northRidge\ndiff --git a/notes.md b/notes.md\n--- a/notes.md\n+++ b/notes.md\n@@ -1 +1 @@\n-field notes\n+  field notes","truncated":false,"nextCursor":null}"#.utf8))
  }
}


extension ChatSettingsTests {
  @Test func proactiveChangesWaitForTheCompletedTurnAndShowItsDiff() async throws {
    var settings = Preferences()
    settings.proactivePanelsEnabled = true
    let workspace = Workspace(FixtureServer(sample: true), settings, Tabs(), live: false)
    workspace.connected = true
    var reads = [String]()
    workspace.proactiveTurnRead = { chat, run in
      reads.append(chat + "/" + run)
      guard run == "ridge" else { return .belowThreshold }
      return .ready("diff --git a/route.swift b/route.swift\n--- a/route.swift\n+++ b/route.swift\n@@ -1 +1 @@\n-old\n+ridge")
    }
    func update(_ state: String, _ run: String, completed: Bool) throws {
      let details = completed ? #""resultID":"\#(run)""# : #""activeRunID":"\#(run)""#
      workspace.update(try JSONDecoder().decode(ShellState.self, from: Data(
        #"""
        {"projects":[{"id":"trail-map","name":"trail-map","path":"/sample/trail-map"}],"chats":[
        {"id":"trail-map","projectID":"trail-map","title":"Check the trail","status":"\#(state)",
        "updatedAt":0,"unread":false,\#(details)}],"groups":[],"stale":false}
        """#.utf8)))
    }
    try update("working", "short", completed: false)
    await workspace.changesTask?.value
    #expect(workspace.inspector == nil && reads.isEmpty)
    try update("done", "short", completed: true)
    await workspace.proactiveTurnTask?.value
    #expect(workspace.inspector == nil && reads == ["trail-map/short"])
    try update("working", "ridge", completed: false)
    #expect(workspace.inspector == nil)
    try update("done", "ridge", completed: true)
    await workspace.proactiveTurnTask?.value
    #expect(reads == ["trail-map/short", "trail-map/ridge"])
    #expect(workspace.inspector?.changesScope == .turn)
    #expect(workspace.inspector?.expandedDiffPaths == ["route.swift"])
    workspace.inspector?.dismiss()
    workspace.offerChatPanel()
    #expect(workspace.inspector == nil)
  }

  @Test func narrowChatRowsPreserveTheTitleAndSelectionAndThemedChoicesInvoke() throws {
    var preferences = Preferences()
    preferences.sendShortcut = .multiline
    let settings = Settings(Workspace(FixtureServer(), preferences, Tabs(), live: false))
    settings.frame.size = SettingsWindow.minimumSize
    settings.select(.chat)
    settings.layoutSubtreeIfNeeded()
    func descendants(_ view: NSView) -> [NSView] {
      [view] + view.subviews.flatMap(descendants)
    }
    let views = descendants(settings)
    let send = try #require(views.compactMap { $0 as? ChatSettingsChoice }.first { $0.accessibilityLabel() == "Send with" })
    #expect(send.frame.width >= 240)
    let menu = send.choices()
    #expect(menu.visibleTitles == SendShortcut.allCases.map(\.title))
    let enter = try #require(descendants(menu).compactMap { $0 as? ActionButton }.first { $0.accessibilityLabel() == "Enter" })
    enter.run?()
    #expect(settings.workspace.p.effectiveSendShortcut == .enter)
    settings.layoutSubtreeIfNeeded()
    let name = "Open side panels by themselves"
    let title = try #require(descendants(settings).compactMap { $0 as? NSTextField }.first { $0.stringValue == name })
    #expect(title.frame.width >= title.intrinsicContentSize.width || title.frame.height >= 30)
    let advanced = try #require(descendants(settings).compactMap { $0 as? SettingsFold }.first)
    #expect(advanced.frame.width >= 300)
    advanced.run?()
    #expect(settings.composerAdvancedExpanded)
  }

  @Test func screenReaderTitleDistinguishesInputApprovalAndSettled() {
    var chat = Chat(id: "trail-map", projectID: "trail-map", title: "Check the trail",
      status: .needsYou, updatedAt: .now)
    chat.pendingRequestKind = "command"
    #expect(chat.windowTitleStatus == "Needs approval")
    chat.pendingRequestKind = "user_input"
    #expect(chat.windowTitleStatus == "Needs your input")
    chat.pendingRequestKind = nil
    chat.status = .working
    #expect(chat.windowTitleStatus == "Working")
    chat.status = .done
    #expect(chat.windowTitleStatus == nil)
    chat.status = .idle
    #expect(chat.windowTitleStatus == nil)
  }
}


extension ChatSettingsTests {
  #if !FOX_STORE
    @Test func generalLinksFollowTheBrowserSettingAndCanStillOpenOutside() throws {
      let workspace = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
      workspace.frame.size = NSSize(width: 1200, height: 760)
      workspace.connected = true
      let chat = Chat(id: "trail", projectID: "", title: "Trail", status: .idle, updatedAt: .now)
      workspace.update(.init(projects: [], chats: [chat]))
      workspace.open(chat.id)
      let settings = Settings(workspace)
      settings.select(.browser)
      let route = try #require(pageViews(settings).compactMap { $0 as? Choice }
        .first { $0.accessibilityLabel() == "Open links in" })
      let address = try #require(URL(string: "http://127.0.0.1:9/guide"))
      var outside = [URL]()
      workspace.externalChatLinkOpen = { outside.append($0) }
      workspace.openChatLink(.web(address), in: chat.id)
      #expect(outside == [address])
      route.selectItem(withTitle: "Fox")
      route.change()
      workspace.openChatLink(.web(address), in: chat.id)
      #expect(workspace.focusedBrowser?.wanted == address)
      #expect(outside == [address])
      workspace.openChatLink(.web(address), in: chat.id, alternate: true)
      #expect(outside == [address, address])
      let publicLink = try #require(URL(string: "https://handbook.example.test/guide"))
      workspace.connected = false
      workspace.openChatLink(.web(publicLink), in: chat.id)
      #expect(workspace.focusedBrowser?.wanted == publicLink)
      #expect(outside == [address, address])
    }
  #endif

  @Test func supportedForgeLinksOpenInFoxUnlessModifiedOrDisabled() throws {
    let workspace = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
    workspace.frame.size = NSSize(width: 1440, height: 900)
    workspace.connected = true
    workspace.update(.init(projects: [Project(id: "trail-map", name: "trail-map", path: "/sample/trail-map")],
      chats: [Chat(id: "trail-map", projectID: "trail-map", title: "Check the trail", status: .idle, updatedAt: .now)]))
    let url = try #require(URL(string: "https://gitlab.example/fox/maps/trail-map/-/merge_requests/2"))
    var external = [URL]()
    workspace.externalChatLinkOpen = { external.append($0) }
    workspace.layoutSubtreeIfNeeded()
    let transcript = try #require(workspace.focused?.transcript)
    transcript.accept(.snapshot([ChatMessage(id: "link", role: .assistant,
      text: "[Review the merge request](\(url.absoluteString))", createdAt: .now)]))
    transcript.flush()
    func prose(in view: NSView) -> TranscriptText? {
      view as? TranscriptText ?? view.subviews.lazy.compactMap { prose(in: $0) }.first
    }
    let rendered = try #require(prose(in: transcript.sheet))
    let link = try #require(rendered.textStorage?.attribute(.link, at: 0, effectiveRange: nil))
    #expect(rendered.textView(rendered, clickedOnLink: link, at: 0))
    #expect(workspace.inspector?.titleLabel.stringValue == "Pull request #2 for Check the trail")
    workspace.inspector?.dismiss()
    let event = try #require(NSEvent.mouseEvent(with: .leftMouseDown, location: .zero,
      modifierFlags: .command, timestamp: 0, windowNumber: 0, context: nil, eventNumber: 0,
      clickCount: 1, pressure: 1))
    let target = try #require(ChatLink(attribute: link))
    rendered.openLink?(target, target.opensAlternate(event))
    #expect(external == [url])
    #expect(workspace.inspector == nil)
    Settings(workspace).change { $0.pullRequestLinksOpenInApp = false }
    workspace.openChatLink(.web(url), in: "trail-map")
    #expect(external == [url, url])
    #expect(workspace.inspector == nil)
  }

  @Test func zenShowsTheStreamingAnswerAndKeepsTheFinalAnswer() {
    let transcript = Transcript(Style(Preferences()))
    transcript.frame = NSRect(x: 0, y: 0, width: 820, height: 480)
    transcript.setToolCallVisibility(.zen)
    let tool = ChatMessage(id: "tool", role: .tool, text: "Check trail-map", createdAt: .now, runID: "ridge")
    let earlier = ChatMessage(id: "earlier", role: .assistant, text: "I will check the ridge.", createdAt: .now, runID: "ridge")
    var answer = ChatMessage(id: "answer", role: .assistant, text: "The ridge is 6.4 km.", createdAt: .now, streaming: true, runID: "ridge")
    transcript.accept(.snapshot([tool, earlier, answer]))
    transcript.flush()
    func answers(in view: NSView) -> [String] {
      if let text = view as? NSTextView { return [text.string] }
      if let field = view as? NSTextField { return [field.stringValue] }
      return view.subviews.flatMap { answers(in: $0) }
    }
    #expect(answers(in: transcript.sheet).contains { $0.hasPrefix(answer.text) })
    #expect(!answers(in: transcript.sheet).contains(earlier.text))
    answer.streaming = false
    transcript.accept(.upsert(answer))
    transcript.flush()
    #expect(answers(in: transcript.sheet).contains(answer.text))
  }

  @Test func whitespaceFilteringPreservesRealEditsWithinTheSameHunk() {
    let patch = """
      @@ -1,2 +1,2 @@
      -old
      -same
      +new
      +  same
      """
    let visible = DiffWhitespace.filtered(patch)
    #expect(visible.contains("-old\n+new\n   same"))
    #expect(!visible.contains("+  same"))
    #expect(patch.contains("+  same"))
    let noNewline = #"""
      @@ -1 +1 @@
      -same
      \ No newline at end of file
      +  same
      \ No newline at end of file
      """#
    let rendered = DiffWhitespace.filtered(noNewline)
    #expect(!rendered.contains("+  same") && !rendered.contains("-same"))
    #expect(rendered.contains("\n   same\n"))
  }
}

extension ChatSettingsTests {
  @Test func chatCheckerActivityDefaultsAndSkillTrigger() throws {
    let trigger = try #require(Conversation.suggestionToken("Check $route", at: 12))
    #expect(trigger.0 == "$route")
    #expect(trigger.1 == NSRange(location: 6, length: 6))
    #expect(ChatDetail.normal.showsSteps)
    #expect(DiffLayoutPreference.split.title == "Split")
    var thought = ChatMessage(id: "thought", role: .tool, text: "Check the route", createdAt: .now)
    thought.detail = .thinking
    #expect(!ToolCallVisibility.hideAll.hidesWork(thought))
    #expect(!ToolCallVisibility.hideSuccessful.hidesWork(thought))
  }

  @Test func chatCheckerJPEGKeepsItsFormatAndName() throws {
    let source = try #require(NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: 2200,
      pixelsHigh: 10, bitsPerSample: 8, samplesPerPixel: 3, hasAlpha: false,
      isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0))
    let bytes = try #require(source.representation(using: .jpeg, properties: [:]))
    let scaled = Attachment(name: "trail-map.jpg", bytes: bytes).scaledImage()
    #expect(scaled.name == "trail-map.jpg")
    #expect(scaled.mime == "image/jpeg")
    #expect(NSBitmapImageRep(data: scaled.data)?.pixelsWide == 2000)
  }

  @Test func chatCheckerSettingsRetainTheOpenConversation() throws {
    let workspace = Workspace(FixtureServer(sample: true), Preferences(), Tabs(), live: false)
    workspace.open("trail-map")
    let conversation = try #require(workspace.focused)
    let settings = Settings(workspace)
    settings.select(.chat)
    settings.change { $0.diffColors = .blueOrange }
    #expect(workspace.focused === conversation)
    settings.change { $0.richTextComposer = false }
    #expect(workspace.focused === conversation)
  }
}

extension ChatSettingsTests {
  @Test func chatCheckerMarkdownBlocksKeepEditableSource() throws {
    let editor = Editor()
    let style = Style(Preferences())
    let source = "- Check the trail\n> Read the field notes\n```swift\nlet distance = 6.4\n```"
    editor.setPrompt(source, style: style)
    #expect(editor.promptText == source)
    let manager = try #require(editor.layoutManager)
    let code = (source as NSString).range(of: "let distance").location
    #expect(manager.temporaryAttribute(.backgroundColor, atCharacterIndex: code, effectiveRange: nil) != nil)
    #expect(editor.markdownMarkers.map(\.symbol) == ["•", "│"])
    editor.showsMarkdown = false
    editor.styleMarkdown(style)
    #expect(editor.markdownMarkers.isEmpty)
    #expect(manager.temporaryAttribute(.backgroundColor, atCharacterIndex: code, effectiveRange: nil) == nil)
  }

  @Test func chatCheckerPinnedOutputRequiresACommand() throws {
    let workspace = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
    workspace.frame.size = NSSize(width: 1440, height: 900)
    let project = Project(id: "trail-map", name: "trail-map", path: "/sample/trail-map")
    let row = Chat(id: "trail-map", projectID: project.id, title: "Check the trail", status: .idle, updatedAt: .now)
    workspace.update(.init(projects: [project], chats: [row]))
    workspace.open("trail-map")
    let chat = try #require(workspace.focused)
    workspace.p.pinnedWorkspacePane = .output
    workspace.connected = true
    workspace.layoutSubtreeIfNeeded()
    #expect(workspace.pinnedChatPane.isHidden)
    workspace.togglePinnedChatPane()
    #expect(workspace.inspector == nil)

    var command = ChatMessage(id: "command", role: .tool, text: "Check the trail", createdAt: .now)
    command.isCommand = true
    command.detail = .tool(input: "check trail-map", output: "6.4 km", exitCode: 0)
    chat.transcript.accept(.snapshot([command]))
    workspace.layoutSubtreeIfNeeded()
    #expect(!workspace.pinnedChatPane.isHidden)
    workspace.togglePinnedChatPane()
    #expect(workspace.inspector?.pinnedKind == .output)
    #expect(workspace.inspector?.patchText.contains("6.4 km") == true)
    chat.transcript.accept(.snapshot([]))
    workspace.layoutSubtreeIfNeeded()
    #expect(workspace.pinnedChatPane.isHidden)
    #expect(workspace.inspector == nil)
  }
}

extension ChatSettingsTests {
  @Test func chatSkillsWorkIndependentlyOfTheSlashSwitch() throws {
    let chat = Conversation("trail-map", Draft(Preferences()), Preferences(), FixtureServer(), live: false)
    let providers = try JSONDecoder().decode([Provider].self, from: Data(
      #" [{"instanceId":"codex","driver":"codex","displayName":"Codex","models":[{"slug":"gpt-5.4","name":"GPT-5.4"}],"skills":[{"name":"trail-map","description":"Check the trail map"}],"slashCommands":[{"name":"compact"}]}] "#.utf8))
    chat.configureModels(providers, FoxModel(instanceId: "codex", model: "gpt-5.4"))
    func type(_ text: String) {
      chat.editor.setPrompt(text, style: chat.s)
      chat.editor.setSelectedRange(NSRange(location: (text as NSString).length, length: 0))
      chat.updateSuggestions()
    }
    for enabled in [true, false] {
      chat.showSkillsInSlashMenu = enabled
      type("/")
      #expect(chat.suggestions.values.contains("/skill:trail-map") == enabled)
      #expect(chat.suggestions.values.contains("/compact"))
      type("Check $trail")
      #expect(chat.suggestions.values == ["$trail-map"])
      chat.suggestions.choose?("$trail-map")
      #expect(chat.editor.promptText == "Check $trail-map ")
    }
  }

  @Test func chatOffersAKnownConversationANewPullRequest() throws {
    let workspace = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
    workspace.connected = true
    workspace.p.proactivePanelsEnabled = true
    let project = Project(id: "trail-map", name: "trail-map", path: "/sample/trail-map")
    var chat = Chat(id: "trail-map", projectID: project.id, title: "Check the trail", status: .idle, updatedAt: .now)
    let first = SidebarPullRequest(number: 2, url: "https://github.com/fox/trail-map/pull/2", source: nil)
    let second = SidebarPullRequest(number: 3, url: "https://github.com/fox/trail-map/pull/3", source: nil)
    chat.sidebarPullRequests = [first]
    workspace.update(.init(projects: [project], chats: [chat]))
    #expect(workspace.inspector?.titleLabel.stringValue.contains("#2") == true)
    workspace.inspector?.dismiss()
    workspace.offerChatPanel()
    #expect(workspace.inspector == nil)
    chat.sidebarPullRequests = [first, second]
    workspace.update(.init(projects: [project], chats: [chat]))
    let panel = try #require(workspace.inspector)
    let list = try #require(panel.customContent as? LinkedItemsPanel)
    let labels = list.rows.compactMap { $0.accessibilityLabel() }
    #expect(labels.count == 2)
    #expect(labels.contains { $0.contains("#2") })
    #expect(labels.contains { $0.contains("#3") })
    panel.dismiss()
    chat.sidebarPullRequests = [second, first]
    workspace.update(.init(projects: [project], chats: [chat]))
    #expect(workspace.inspector == nil)
  }

  @Test func chatRestoresHistoryAndAppliesLastPromptWhenReturningFromTheEnd() throws {
    let workspace = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
    workspace.frame.size = NSSize(width: 1440, height: 900)
    let project = Project(id: "trail-map", name: "trail-map", path: "/sample/trail-map")
    workspace.update(.init(projects: [project], chats: ["trail-map", "field-notes"].map {
      Chat(id: $0, projectID: project.id, title: $0, status: .idle, updatedAt: .now)
    }))
    workspace.open("trail-map")
    workspace.layoutSubtreeIfNeeded()
    let chat = try #require(workspace.focused)
    chat.transcript.accept(.snapshot((0..<24).map {
      ChatMessage(id: "row-\($0)", role: $0.isMultiple(of: 2) ? .user : .assistant,
        text: "Check the trail map and field notes.", createdAt: .now)
    }))
    chat.transcript.scrollToMessage("row-4")
    let previous = chat.transcript.contentView.bounds.minY
    #expect(previous > 0 && !chat.transcript.following)
    let settings = Settings(workspace)
    settings.select(.chat)
    settings.change { $0.openChatAtLastMessage = true }
    workspace.open("field-notes")
    workspace.open("trail-map")
    workspace.layoutSubtreeIfNeeded()
    #expect(workspace.focused === chat)
    #expect(abs(chat.transcript.contentView.bounds.minY - previous) < 1)
    chat.transcript.scrollToEnd()
    let end = chat.transcript.contentView.bounds.minY
    #expect(chat.transcript.following)
    workspace.open("field-notes")
    workspace.open("trail-map")
    workspace.layoutSubtreeIfNeeded()
    #expect(chat.transcript.contentView.bounds.minY > end)
    #expect(!chat.transcript.following)
  }

  @Test func chatUsesShippedFrenchLabelsHelpAndPickerValues() throws {
    let previous = NativeStrings.choice
    NativeStrings.choice = "en"
    defer { NativeStrings.choice = previous }
    let workspace = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
    workspace.p.language = "fr"
    workspace.p.diffLayout = .split
    let settings = Settings(workspace)
    settings.select(.chat)
    func descendants(_ view: NSView) -> [NSView] { [view] + view.subviews.flatMap(descendants) }
    let views = descendants(settings)
    let text = views.compactMap { ($0 as? NSTextField)?.stringValue }
    #expect(text.contains(NativeStrings.text("Show formatting while you type", language: "fr")))
    #expect(text.contains("Affiche le Markdown mis en forme pendant la saisie."))
    let picker = try #require(views.compactMap { $0 as? ChatSettingsChoice }.first {
      $0.accessibilityLabel() == NativeStrings.text("Show changes", language: "fr")
    })
    #expect(picker.shownTitle == NativeStrings.text("Split", language: "fr"))
    #expect(picker.shownTitle != "Split")
  }
}

extension ChatSettingsTests {
  @Test func chatCommandOutputHandlesStreamReplacementAppendAndFailure() async throws {
    let fixture = FixtureServer()
    let workspace = Workspace(fixture, Preferences(), Tabs(), live: false)
    let panel = Inspector("Live output", "trail-map", fixture, workspace)
    panel.previewLanguage = "text"
    let first = AsyncThrowingStream<CommandOutputFrame, Error>.makeStream()
    var failures = 0
    panel.displayCommandOutput(first.stream) { failures += 1 }
    #expect(panel.status.stringValue == "Loading…")
    first.continuation.yield(.init(kind: "append", text: "old output", truncated: false, running: true))
    first.continuation.yield(.init(kind: "replace", text: "trail-map: ", truncated: true, running: true))
    first.continuation.yield(.init(kind: "append", text: "6.4 km", truncated: false, running: false))
    first.continuation.finish()
    await panel.previewTask?.value
    #expect(panel.patchText == "trail-map: 6.4 km")
    #expect(panel.status.stringValue == "Earlier output omitted")
    #expect(failures == 0)

    let second = AsyncThrowingStream<CommandOutputFrame, Error>.makeStream()
    panel.displayCommandOutput(second.stream) { failures += 1 }
    second.continuation.finish(throwing: FoxClientError.disconnected)
    await panel.previewTask?.value
    #expect(failures == 1)
    #expect(panel.status.stringValue.contains("Refresh to retry"))

    let empty = AsyncThrowingStream<CommandOutputFrame, Error>.makeStream()
    panel.displayCommandOutput(empty.stream) { failures += 1 }
    empty.continuation.finish()
    await panel.previewTask?.value
    #expect(panel.status.stringValue == "No output.")
    #expect(panel.patchText.isEmpty)
    #expect(failures == 1)
  }

  @Test func answerFirstShowsShortGroupsAndFoldsLongOnes() throws {
    let transcript = Transcript(Style(Preferences()))
    transcript.frame.size = NSSize(width: 900, height: 820)
    let commands = (0..<8).map {
      ChatMessage(id: "step-\($0)", role: .tool, text: "Check trail-map step \($0)", createdAt: .now,
        isCommand: true, runID: "trail-map", detail: .tool(input: "check route-\($0)", output: "OK", exitCode: 0))
    }
    let answer = ChatMessage(id: "answer", role: .assistant, text: "The trail is 6.4 km.",
      createdAt: .now, runID: "trail-map")
    transcript.accept(.snapshot(Array(commands.prefix(5))))
    #expect(transcript.groupIsOpen(0))
    transcript.accept(.snapshot(commands))
    #expect(!transcript.groupIsOpen(0))
    transcript.accept(.snapshot(commands + [answer]))
    #expect(transcript.sheet.subviews.compactMap { $0 as? MessageRow }.count == 1)
    transcript.toggleRun("trail-map")
    #expect(!transcript.groupIsOpen(0))
    transcript.toggleGroup(commands[0].id)
    #expect(transcript.groupIsOpen(0))
    #expect(transcript.sheet.subviews.compactMap { $0 as? MessageRow }.count == commands.count + 1)
    transcript.setChatDetail(.normal)
    #expect(commands.allSatisfy { transcript.detailIsOpen($0) })
  }

  @Test func chatAdvancedPreservesTheScrollPositionAndMultilineChoiceFitsIntermediateWidths() throws {
    var preferences = Preferences()
    preferences.sendShortcut = .multiline
    let settings = Settings(Workspace(FixtureServer(), preferences, Tabs(), live: false))
    settings.frame.size = NSSize(width: 820, height: 640)
    settings.select(.chat)
    settings.layoutSubtreeIfNeeded()
    func descendants(_ view: NSView) -> [NSView] { [view] + view.subviews.flatMap(descendants) }
    func rows() throws -> SettingsRows {
      try #require(settings.subviews.compactMap { $0 as? SettingsRows }.first)
    }
    let original = try rows()
    let send = try #require(descendants(original).compactMap { $0 as? ChatSettingsChoice }
      .first { $0.accessibilityLabel() == "Send with" })
    let width = (SendShortcut.multiline.title as NSString).size(withAttributes: [.font: try #require(send.font)]).width
    #expect(send.frame.width >= width + 32)
    original.contentView.scroll(to: NSPoint(x: 0, y: 163))
    original.reflectScrolledClipView(original.contentView)
    for expanded in [true, false] {
      let advanced = try #require(descendants(try rows()).compactMap { $0 as? SettingsFold }.first)
      advanced.performClick(nil)
      settings.layoutSubtreeIfNeeded()
      #expect(settings.composerAdvancedExpanded == expanded)
      let current = try rows()
      #expect(current === original)
      #expect(current.contentView.bounds.minY == 163)
    }
  }

  @Test func chatOversizedJPEGIsReencodedAtFullDimensionsWithResizeOff() throws {
    let source = try #require(NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: 2200,
      pixelsHigh: 10, bitsPerSample: 8, samplesPerPixel: 3, hasAlpha: false,
      isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0))
    let bytes = try #require(source.representation(using: .jpeg, properties: [:]))
    var oversized = bytes
    oversized.append(Data(count: 10_485_760))
    var preferences = Preferences()
    preferences.resizeImageAttachments = false
    let workspace = Workspace(FixtureServer(sample: true), preferences, Tabs(), live: false)
    workspace.open("trail-map")
    let composer = try #require(workspace.focused)
    #expect(composer.append([Attachment(name: "field-notes.jpg", bytes: bytes)]))
    #expect(composer.draft.files.first?.data == bytes)
    #expect(composer.append([Attachment(name: "trail-map.jpg", bytes: oversized)]))
    let fitted = try #require(composer.draft.files.first { $0.name == "trail-map.jpg" })
    #expect(fitted.data.count <= 10_485_760)
    #expect(fitted.mime == "image/jpeg")
    #expect(NSBitmapImageRep(data: fitted.data)?.pixelsWide == 2200)
  }

  @Test func chatGitLabIssueLinksUseTheMatchingProject() async throws {
    let server = FixtureServer()
    let workspace = Workspace(server, Preferences(), Tabs(), live: false)
    workspace.connected = true
    let decoder = JSONDecoder()
    let trail = try decoder.decode(WireProject.self, from: Data(
      #"{"id":"trail-map","title":"trail-map","workspaceRoot":"/sample/trail-map","repositoryIdentity":{"canonicalKey":"gitlab.example/maps/trail-map","provider":"gitlab"}}"#.utf8)).row
    let notes = try decoder.decode(WireProject.self, from: Data(
      #"{"id":"field-notes","title":"field-notes","workspaceRoot":"/sample/field-notes","repositoryIdentity":{"canonicalKey":"gitlab.example/maps/north/field-notes","provider":"gitlab","origin":{"canonicalKey":"another.example/maps/field-notes"}}}"#.utf8)).row
    let chat = Chat(id: "trail-map", projectID: trail.id, title: "Check the trail", status: .idle, updatedAt: .now)
    let projects = [trail, notes]
    workspace.update(.init(projects: projects, chats: [chat]))
    var external = [URL]()
    workspace.externalChatLinkOpen = { external.append($0) }
    let reader = ChatLinkFixture()
    for route in ["issues/42", "issues/incident/42", "work_items/42"] {
      let url = try #require(URL(string: "https://gitlab.example/maps/north/field-notes/-/" + route))
      let target = try #require(workspace.forgeTarget(url, projectID: chat.projectID, projects: projects))
      workspace.openChatLink(.web(url), in: chat.id)
      let panel = try #require(workspace.inspector)
      #expect(panel.titleLabel.stringValue == "Issue 42 for Check the trail")
      panel.loadLinkedItem(target, url: url, reader: reader)
      await panel.loadTask?.value
      #expect(await reader.requestedIssue == ChatIssueRef(projectId: notes.id, tracker: "gitlab",
        host: "gitlab.example", scope: "maps/north/field-notes", key: "42"))
      panel.dismiss()
    }
    #expect(external.isEmpty)
    let origin = try #require(URL(string: "https://another.example/maps/field-notes/-/issues/42"))
    let group = try #require(URL(string: "https://gitlab.example/groups/maps/-/work_items/42"))
    let issue = try #require(URL(string: "https://gitlab.example/maps/north/field-notes/-/issues/42"))
    workspace.openChatLink(.web(origin), in: chat.id)
    workspace.openChatLink(.web(group), in: chat.id)
    workspace.openChatLink(.web(issue), in: chat.id, alternate: true)
    workspace.p.pullRequestLinksOpenInApp = false
    workspace.openChatLink(.web(issue), in: chat.id)
    #expect(external == [origin, group, issue, issue])
    #expect(workspace.inspector == nil)
  }

  @Test func projectedHelpersOpenThePanelBeforeTheirChatsArrive() throws {
    var preferences = Preferences()
    preferences.proactivePanelsEnabled = true
    let workspace = Workspace(FixtureServer(), preferences, Tabs(), live: false)
    workspace.connected = true
    let project = Project(id: "trail-map", name: "Trail map", path: "/sample/trail-map")
    let base = """
      {"id":"lead","projectId":"trail-map","title":"Check the trail",
      "status":"running","updatedAt":"2026-01-01T00:00:00Z","lineage":{},
      "pendingBackgroundTasks":[{"kind":"subagent","description":"Read the map"}],
      "runningSubagentCount":2}
      """
    let shell = try JSONDecoder().decode(WireThread.self, from: Data(base.utf8))
    workspace.update(.init(projects: [project], chats: [shell.row]))
    let panel = try #require(workspace.inspector)
    #expect(panel.titleLabel.stringValue == "Helpers")
    #expect(panel.status.stringValue != "No helpers yet")
    #if !FOX_STORE
    #expect(workspace.commandPaletteActions().contains { $0.title == "Show helpers" })
    #endif
  }

  @Test func proactivePullRequestsOfferEachLinkedRequest() throws {
    var preferences = Preferences()
    preferences.proactivePanelsEnabled = true
    let workspace = Workspace(FixtureServer(), preferences, Tabs(), live: false)
    workspace.connected = true
    let project = Project(id: "trail-map", name: "Trail map", path: "/sample/trail-map")
    var chat = Chat(id: "lead", projectID: project.id, title: "Check the trail", status: .working, updatedAt: .now)
    chat.sidebarPullRequests = [
      .init(number: 2, url: "https://example.com/maps/trail/pull/2", source: "manual"),
      .init(number: 7, url: "https://example.com/maps/trail/pull/7", source: "manual"),
    ]
    workspace.update(.init(projects: [project], chats: [chat]))
    let panel = try #require(workspace.inspector)
    let list = try #require(panel.customContent as? LinkedItemsPanel)
    #expect(list.rows.map { $0.accessibilityLabel()?.contains("#2") == true } == [true, false])
    #expect(list.rows.last?.accessibilityLabel()?.contains("#7") == true)
  }

  @Test func chatProactiveSubagentsFollowTheRosterAndMiddleClickSwitchesDestination() throws {
    var preferences = Preferences()
    preferences.proactivePanelsEnabled = true
    preferences.sideThreadOpenTarget = .panel
    let workspace = Workspace(FixtureServer(), preferences, Tabs(), live: false)
    workspace.connected = true
    let project = Project(id: "trail-map", name: "trail-map", path: "/sample/trail-map")
    let parent = Chat(id: "trail-map", projectID: project.id, title: "Check the trail", status: .working, updatedAt: .now)
    var child = Chat(id: "verify", projectID: project.id, title: "Verify trail-map", status: .working, updatedAt: .now)
    child.parentID = parent.id
    var next = Chat(id: "notes", projectID: project.id, title: "Read field-notes", status: .working, updatedAt: .now)
    next.parentID = parent.id
    workspace.update(.init(projects: [project], chats: [parent, child]))
    let panel = try #require(workspace.inspector)
    workspace.update(.init(projects: [project], chats: [parent, child, next]))
    #expect(workspace.inspector === panel)
    #expect(panel.doc.subviews.compactMap { ($0 as? ActionButton)?.title } == [child.title, next.title])
    workspace.update(.init(projects: [project], chats: [parent]))
    #expect(panel.status.stringValue == "No helpers yet")
    #expect(panel.doc.subviews.isEmpty)
    workspace.update(.init(projects: [project], chats: [parent, child]))
    let row = try #require(panel.doc.subviews.compactMap { $0 as? ActionButton }.first)
    let event = try #require(CGEvent(mouseEventSource: nil, mouseType: .otherMouseUp,
      mouseCursorPosition: .zero, mouseButton: .center))
    row.otherMouseUp(with: try #require(NSEvent(cgEvent: event)))
    #expect(workspace.current?.id == child.id)
  }
}
