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
      "Rich text composer", "Send shortcut", "Resize image attachments", "Advanced",
      "Follow-up behavior", "Open subagents and side chats in", "Open file links in",
      "Tabs", "Pin a pane", "Open chats at your last message", "Chat detail", "Tool calls in chat",
      "Diff layout", "Hide whitespace changes", "Default diff file state", "Diff colors",
      "Open subagents, pull requests, and changes panels proactively",
      "Open pull requests and issues in Fox", "Screen reader announcements", "Screen reader window title",
    ]
    let offsets = try titles.map { title in try #require(rows.scrollOffset(for: title), Comment(rawValue: title)) }
    #expect(offsets == offsets.sorted())
    #expect(rows.scrollOffset(for: "Show skills in slash menu") == nil)
    #expect(settings.fallback == nil)
    settings.select(.chat, target: "Show skills in slash menu")
    let expanded = try #require(settings.subviews.compactMap { $0 as? SettingsRows }.first)
    #expect(expanded.scrollOffset(for: "Show skills in slash menu") != nil)
    settings.change { $0.showTabs = false }
    let classic = try #require(settings.subviews.compactMap { $0 as? SettingsRows }.first)
    #expect(classic.scrollOffset(for: "Pin a pane") == nil)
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
    settings.select(.chat, target: "Show skills in slash menu")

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

    try set("Rich text composer", false)
    try choose("Send shortcut", "⌘ + Enter for multiline prompts")
    #expect(workspace.p.effectiveSendShortcut == .multiline)
    #expect(FollowUpBehavior.help(for: workspace.p.effectiveSendShortcut).contains("for multiline prompts"))
    try choose("Send shortcut", "⌘ + Enter always")
    try set("Resize image attachments", false)
    try set("Show skills in slash menu", false)
    try choose("Follow-up behavior", "Queue")
    try choose("Open subagents and side chats in", "Main view")
    try choose("Open file links in", "Side panel")
    for pane in PinnedChatPane.allCases {
      try choose("Pin a pane", pane.title)
      #expect(workspace.p.pinnedWorkspacePane == pane)
    }
    try set("Tabs", false)
    try set("Open chats at your last message", true)
    try choose("Chat detail", "Brief")
    try choose("Tool calls in chat", "Zen")
    try choose("Diff layout", DiffLayoutPreference.split.title)
    try set("Hide whitespace changes by default", false)
    try choose("Default diff file state", "Expanded")
    try choose("Diff colors", "Blue & orange")
    try set("Open subagents, pull requests, and changes panels proactively", true)
    try set("Open pull requests and issues in Fox", false)
    try choose("Screen reader announcements", "Everything")
    try set("Screen reader window title", true)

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
    #expect(saved.chatDetail == .brief)
    #expect(saved.toolCallVisibility == .zen)
    #expect(saved.diffLayout == .split && saved.diffIgnoreWhitespace == false)
    #expect(saved.diffFilesCollapsed == false && saved.diffColors == .blueOrange)
    #expect(saved.proactivePanelsEnabled == true && saved.pullRequestLinksOpenInApp == false)
    #expect(saved.screenReaderAnnouncements == .everything && saved.screenReaderWindowTitle == true)
    #expect(settings.scopeBar == nil)

    let resetLabels = [
      "rich text composer", "send shortcut", "image attachment resizing", "skills in slash menu",
      "follow-up behavior", "where subagents and side chats open", "where file links open",
      "open chats at your last message", "chat detail", "tool calls in chat", "diff layout",
      "diff whitespace changes", "default diff file state", "diff colors", "proactive panels",
      "open pull requests and issues in fox", "screen reader announcements", "screen reader window title",
    ]
    for name in resetLabels {
      let label = "Reset " + name + " to default"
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

    workspace.p.fileLinkOpenTarget = .panel
    workspace.openChatLink(.file("Sources/MapCamera.swift", line: 8), in: "trail-map")
    #expect(workspace.inspector?.chat == "trail-map")
    #expect(workspace.inspector?.files != nil)

    workspace.inspectChanges()
    let inspector = try #require(workspace.inspector)
    await inspector.loadTask?.value
    #expect(inspector.selectedPath == nil)
    workspace.p.diffFilesCollapsed = false
    inspector.reload()
    await inspector.loadTask?.value
    let expanded = try #require(inspector.selectedPath)
    await inspector.previewTask?.value
    #expect(!inspector.patchText.isEmpty)
    inspector.toggleDiff(expanded)
    #expect(inspector.selectedPath == nil && inspector.patchText.isEmpty)
    inspector.dismiss()

    workspace.p.proactivePanelsEnabled = true
    workspace.offerChatPanel()
    #expect(workspace.inspector?.status.stringValue == "Subagents")
    workspace.inspector?.dismiss()
    workspace.offerChatPanel()
    #expect(workspace.inspector == nil)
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
    #expect(ScreenReaderAnnouncements.statusChange(from: .idle, to: .working) == "The agent started working.")
    #expect(ScreenReaderAnnouncements.statusChange(from: .working, to: .needsYou) == "The agent needs your attention.")
    #expect(ScreenReaderAnnouncements.statusChange(from: .working, to: .done) == "The agent finished.")
    #expect(ScreenReaderAnnouncements.statusChange(from: .working, to: .working) == nil)
  }
}

extension ChatSettingsTests {
  @Test func linkedItemActionsLoadOverviewCodeAndErrorsFromTheEnvironment() async throws {
    let remote = FixtureServer()
    let workspace = Workspace(remote, Preferences(), Tabs(), live: false)
    let inspector = Inspector("Pull request #2", "trail-map", remote, workspace)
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
    #expect(inspector.selectedPath == nil)
    let file = try #require(inspector.doc.subviews.first as? ActionButton)
    #expect(file.title == "route.swift")
    file.run?()
    #expect(inspector.patchText.contains("+northRidge"))
    file.run?()
    #expect(inspector.patchText.isEmpty)
    workspace.p.diffFilesCollapsed = false
    code.run?()
    await inspector.loadTask?.value
    #expect(inspector.selectedPath == "route.swift")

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
      #"{"patch":"diff --git a/route.swift b/route.swift\n--- a/route.swift\n+++ b/route.swift\n@@ -1 +1 @@\n-old\n+northRidge","truncated":false,"nextCursor":null}"#.utf8))
  }
}
