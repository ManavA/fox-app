import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

@Test @MainActor func emptyComposerWorkspaceActions() async throws {
  let server = FixtureServer(sample: true)
  let workspace = Workspace(server, Preferences(), Tabs(), live: false)
  var stream = server.shell().makeAsyncIterator()
  workspace.update(try #require(try await stream.next()))
  for id in workspace.tabs.ids { workspace.close(id) }
  workspace.commands = [.init("Chat", "New Chat…", "n", [.command]) {}]
  workspace.frame.size = NSSize(width: 1440, height: 900)
  workspace.layout()
  #expect(workspace.start.title == "New chat  ⌘N")
  #expect(workspace.start.isEnabled && workspace.start.contentTintColor == workspace.reopenHint.contentTintColor)
  #expect(workspace.start.frame.height == workspace.reopenHint.frame.height)
  #expect(workspace.recentChats.isHidden)
  workspace.toggleSidebar()
  workspace.layoutSubtreeIfNeeded()
  #expect(!workspace.recentChats.isHidden)
  let recent = workspace.recentChats.subviews.compactMap { $0 as? SidebarAction }
  let newest = workspace.shell.chats.filter { $0.parentID == nil }.sorted { $0.updatedAt > $1.updatedAt }.prefix(5)
  #expect(!recent.isEmpty && recent.map(\.label.stringValue) == newest.map(\.title))
  #expect(workspace.reopenHint.title.hasPrefix("Reopen tab"))
  #expect(workspace.reopenHint.frame.minY == workspace.start.frame.minY)
  workspace.reopenHint.performClick(nil)
  #expect(workspace.tabs.active != nil)
  workspace.closeTabs(workspace.tabs.ids)
  let project = try #require(workspace.shell.projects.first { $0.archivedAt == nil && !workspace.isScratch($0) })
  workspace.layout()
  #expect(!workspace.start.isHidden)
  workspace.start.performClick(nil)
  #expect(workspace.focused?.draft.newChat?.projectID == project.id)
}

@Test @MainActor func composerProjectSearchKeepsOpeningOrder() {
  var pinned = Set(["tools"])
  let projects = [
    DraftProjectRow(id: "a", title: "Trail Map", path: "/work/trail", computer: "Mac", pinned: false),
    DraftProjectRow(id: "tools", title: "Tools", path: "/work/tools", computer: "Linux", pinned: true),
    DraftProjectRow(id: "b", title: "Another", path: "/work/other", computer: "Mac", pinned: false),
  ]
  var selected: String?
  let picker = DraftProjectPicker(Style(Preferences()), rows: projects, selected: "a",
    select: { selected = $0.id }, pin: { pinned.formSymmetricDifference([$0.id]); return pinned.contains($0.id) },
    create: { _ in }, open: {}, scratch: nil)
  picker.search("")
  #expect(picker.visibleRows.map(\.id) == ["a", "tools", "b"])
  #expect(picker.showComputers)
  #expect(projects[0].tooltip == "Trail Map\n/work/trail")
  picker.togglePin(projects[2])
  #expect(pinned.contains("b"))
  #expect(picker.visibleRows.map(\.id) == ["a", "tools", "b"])
  picker.search("OTHER")
  #expect(picker.visibleRows.map(\.id) == ["b"])
  picker.chooseFirst()
  #expect(selected == "b")
  picker.search("missing")
  #expect(picker.emptyLabel.stringValue == "No matching projects.")
  #expect(!picker.emptyLabel.isHidden)
}

@Test @MainActor func draftFeedbackStaysOnPageAndRetries() {
  let workspace = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
  workspace.newChat("project", group: .init(id: "review", name: "Review"))
  guard let draft = workspace.focused else { Issue.record("Draft did not open"); return }
  #expect(draft.draftGroupLabel.stringValue == "In group Review")
  draft.showDraftFailure(.opening)
  #expect(draft.draftFeedbackHeading.stringValue == "Opening draft…")
  var retried = false
  draft.editor.string = "Keep this prompt"
  draft.editor.didChangeText()
  draft.showDraftFailure(.failed("Worktree denied")) { retried = true }
  #expect(draft.draftFeedbackHeading.stringValue == "Couldn’t start a new chat")
  #expect(draft.draftFeedbackDetail.stringValue.contains("The project is still available."))
  #expect(draft.draftFeedbackDetail.stringValue.contains("Worktree denied"))
  draft.draftRetry.performClick(nil)
  #expect(retried)
  #expect(draft.draft.text == "Keep this prompt")
}

@Test func checkoutBranchBadgesAndLaunchStrategies() throws {
  let current = try JSONDecoder().decode(Branch.self,
    from: Data(#"{"name":"main","current":true,"worktreePath":"/project"}"#.utf8))
  let previous = try JSONDecoder().decode(Branch.self,
    from: Data(#"{"name":"feature","current":false,"worktreePath":"/worktree"}"#.utf8))
  let new = try JSONDecoder().decode(Branch.self,
    from: Data(#"{"name":"other","current":false}"#.utf8))
  #expect(current.draftBadge == "Current")
  #expect(previous.draftBadge == "Folder copy")
  #expect(new.draftBadge == "Create folder copy")
  var choices = NewChatChoices(projectID: "p", permission: "full-access")
  choices.pick(previous)
  #expect(choices.worktreePath == "/worktree")
  #expect(choices.branch == "feature")
  #expect(choices.launchWorkspace().type == "existing_worktree")
  choices.pick(new)
  #expect(choices.worktreePath == nil)
  #expect(choices.launchWorkspace().type == "worktree")
  #expect(choices.launchWorkspace().baseRef == "other")
  choices.pick(current)
  #expect(choices.launchWorkspace().type == "root")
  #expect(choices.launchWorkspace().branch == nil)
}

@Test @MainActor func checkoutLoadingAndFailureStayInDraft() async throws {
  let workspace = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
  workspace.newChat("project")
  let chat = try #require(workspace.focused)
  chat.draftBranches = .loading
  #expect(chat.draftBranchMenu().items.contains { $0.title == "Loading…" && !$0.isEnabled })
  chat.draftBranches = .failed("The host refused to list branches.")
  #expect(chat.draftBranchMenu().items.contains { $0.title == "Try again" })
  chat.draft.newChat?.worktree = true
  chat.refresh()
  #expect(chat.checkoutExplanation.stringValue.contains("creates a folder copy"))
}

@Test @MainActor func awayChatRowsAndTriageCopy() throws {
  let now = Date()
  let result = Chat(id: "done", projectID: "project", title: "A finished run",
    status: .done, updatedAt: now, unread: true, resultAt: now)
  #expect(AwayChat(result)?.status == .done)
  #expect(AwayChat(result, ready: true, proof: "Tests passed")?.status == .ready)
  #expect(AwayChat(result, ready: true, proof: "Tests passed")?.proof == "Tests passed")
  #expect(AwayChat(result, visited: now) == nil)
  var failed = result
  failed.failed = true
  #expect(AwayChat(failed)?.status == .failed)
  failed.requestID = "request"
  #expect(AwayChat(failed)?.status == .answer)
  let rows = AwayChatRows(Style(Preferences()))
  var opened: String?
  rows.show([try #require(AwayChat(result))]) { opened = $0 }
  rows.frame.size = NSSize(width: 700, height: 80)
  rows.layout()
  let action = try #require(lookViews(rows).compactMap { $0 as? SidebarAction }.first)
  action.performClick(nil)
  #expect(opened == "done")
  #expect(rows.subviews.compactMap { $0 as? NSTextField }.contains { $0.stringValue == "While you were away" })
  let workspace = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
  workspace.newChat("project")
  let draft = try #require(workspace.focused)
  draft.draft.newChat?.triage = TriageDraft(machine: "Studio", version: "2.0")
  draft.refresh()
  draft.frame.size = NSSize(width: 1100, height: 800)
  draft.layout()
  #expect(draft.heroHeading.stringValue == "What went wrong?")
  #expect(draft.triageMachine.stringValue == "Studio  v2.0")
  draft.online = false
  #expect(draft.triageMachine.stringValue == "Studio  Last known host version 2.0")
  var copied: String?
  draft.copyTriageCommand { copied = $0; return true }
  #expect(copied == "fox-app triage")
  #expect(draft.triageCommand.title == "Copied")
}

@Test @MainActor func promptLinkParsingAndConfirmation() async throws {
  let direct = try #require(URL(string: "fox-app://new?prompt=Try%20this%E2%80%8B&provider=missing"))
  let link = try DraftLink(direct)
  #expect(link.prompt == "Try this")
  #expect(link.removedHiddenCharacters)
  let pr = try DraftLink(try #require(URL(string: "https://example.org/new?pr=org/repo%234")))
  #expect(pr.repository?.key == "github.com/org/repo")
  #expect(pr.pullRequest?.absoluteString == "https://github.com/org/repo/pull/4")
  #expect(throws: DraftLink.Problem.self) {
    try DraftLink(try #require(URL(string: "fox-app://new?repo=invalid&prompt=hello")))
  }
  let workspace = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
  workspace.openedDraftLinks.insert(direct)
  workspace.openDraftLink(direct)
  #expect(workspace.focused?.draftFeedbackHeading.stringValue == "This link is open")
  #expect(workspace.focused?.draftRetry.title == "Open it again")
  workspace.openDraftLink(try #require(URL(string: "fox-app://new?prompt=")))
  #expect(workspace.focused?.draftFeedbackHeading.stringValue == "Could not open the link")
}

@Test @MainActor func composerAttachmentReferencesAndPerFileRetry() async throws {
  let draft = Draft(Preferences())
  let chat = Conversation("draft", draft, Preferences(), FixtureServer(), live: false)
  chat.appendComposerFolder("/project/docs and examples")
  #expect(draft.text.contains("docs%20and%20examples"))
  chat.appendComposerSecret("API_KEY", file: "/host/secrets/files/00112233445566778899aabbccddeeff")
  #expect(draft.text.contains("API_KEY (saved in"))
  #expect(!Conversation.validComposerSecretName("key name"))
  draft.files = [Attachment(name: "one.txt", text: "test"), Attachment(name: "two.png", bytes: Data([1, 2]))]
  do {
    _ = try await chat.uploadComposerFile(1) { _ in throw FoxClientError.rejected("Upload failed") }
    Issue.record("The artificial upload should fail")
  } catch {}
  #expect(draft.failedUploads[1]?.contains("Upload failed") == true)
  let reference = FoxKit.Attachment(type: .image, id: "saved", name: "two.png", mimeType: "image/png", sizeBytes: 2)
  let restored = try await chat.uploadComposerFile(1) { _ in reference }
  let cached = try await chat.uploadComposerFile(1) { _ in throw FoxClientError.invalidFrame }
  #expect(restored == reference)
  #expect(cached == reference)
  #expect(draft.failedUploads.isEmpty)
}

@Test @MainActor func composerQuestionNavigationAndApprovalDecisions() throws {
  let style = Style(Preferences())
  let card = ComposerRequestCard(style)
  let first = Question(id: "units", text: "Which units?", choices: [
    .init(label: "Miles", value: "miles", description: "Use miles."),
  ], allowsText: false, multiple: false, required: true)
  let second = Question(id: "label", text: "Which label?", choices: [], allowsText: true, multiple: false, required: true)
  var question = ChatMessage(id: "q", role: .question, text: first.text, createdAt: .now,
    requestID: "request", state: .waiting, detail: .questions([first, second]))
  question.dismissible = true
  var submitted: [String: QuestionAnswer]?
  var dismissed = false
  card.onAnswer = { _, answer in submitted = answer }
  card.onDismiss = { _ in dismissed = true }
  card.show(question)
  #expect(!card.next.isEnabled)
  card.toggleChoice("miles")
  #expect(card.next.isEnabled)
  card.advance()
  #expect(card.questionIndex == 1)
  card.stepBack()
  #expect(card.questionIndex == 0)
  #expect(card.next.isEnabled)
  card.advance()
  card.answerField.stringValue = "Distance"
  card.controlTextDidChange(Notification(name: NSControl.textDidChangeNotification))
  card.advance()
  #expect(submitted == ["units": .text("miles"), "label": .text("Distance")])
  let tall = card.height
  card.toggleDisclosure()
  #expect(card.height < tall)
  card.dismissQuestion()
  #expect(dismissed)
  let approval = ChatMessage(id: "a", role: .question, text: "Run tests", createdAt: .now,
    requestID: "approval", state: .waiting, detail: .approval(prompt: "Run tests", command: "npm test",
      choices: [.init(decision: .accept, label: "Approve", warning: nil, scope: nil),
        .init(decision: .decline, label: "Decline", warning: nil, scope: nil),
        .init(decision: .cancel, label: "Cancel", warning: nil, scope: nil)], decision: nil))
  card.show(approval)
  var decisions = [ApprovalDecision]()
  card.onApproval = { _, decision in decisions.append(decision) }
  for choice in [ApprovalDecision.accept, .decline, .cancel] { card.approveRequest(choice) }
  #expect(decisions == [.accept, .decline, .cancel])
}

@Test @MainActor func composerStashQueuePlanAndAvailability() async throws {
  let server = FixtureServer(sample: true)
  var shell = server.shell().makeAsyncIterator()
  let state = try #require(try await shell.next())
  let app = Application(server: server, live: false)
  let workspace = app.workspace
  defer { app.main.close() }
  workspace.update(state)
  workspace.newChat(state.projects.first?.id)
  let chat = try #require(workspace.focused)
  chat.replaceComposerPrompt("First prompt")
  chat.draft.freshContext = true
  let stash = try #require(app.catalog().first { $0.group == "Chat" && $0.title == "Stash prompt" })
  stash.run()
  let saved = try #require(workspace.composerStash.first)
  #expect(chat.stashMenu().items.first?.title == "First prompt")
  #expect(chat.stashMenu().items.last?.submenu?.items.map(\.title) == ["First prompt"])
  #expect(chat.draft.text.isEmpty)
  #expect(!chat.draft.freshContext)
  chat.replaceComposerPrompt("Second prompt")
  chat.restoreStash(saved.id)
  #expect(chat.draft.text == "First prompt")
  #expect(chat.draft.freshContext)
  let displaced = try #require(workspace.composerStash.first)
  #expect(displaced.text == "Second prompt")
  chat.deleteStash(displaced.id)
  #expect(workspace.composerStash.isEmpty)
  #expect(app.catalog().contains { $0.group == "Chat" && $0.title == "Show stash" })
  #expect(chat.composerToolsMenu().items.map(\.title).prefix(3) == ["Plan first", "Stash prompt", "Show stash"])
  #expect(chat.permission.toolTip?.contains("Allow commands and edits without prompts") == true)
  chat.selectComposerMode("plan")
  #expect(chat.draft.newChat?.interactionMode == "plan")
  chat.selectComposerMode("default")
  #expect(chat.draft.newChat?.interactionMode == "default")
  chat.draft.newChat?.worktree = true
  chat.draft.sending = true
  #expect(chat.composerAvailability == .preparingWorktree)
  chat.draft.sending = false
  chat.draft.sendHeld = true
  #expect(chat.composerAvailability == .waiting)
  chat.online = false
  #expect(chat.composerAvailability == .disconnected)
  chat.draft.sendHeld = false
  chat.online = true
  let queued = ChatMessage(id: "queued", role: .user, text: "Queued prompt", createdAt: .now,
    runID: "run", state: .queued)
  chat.acceptChatUpdate(.upsert(queued))
  #expect(chat.queueControlMenu(for: queued).items.map(\.title)
    == ["Send now", "Edit queued message", "Remove queued message"])
  chat.beginQueueEdit(queued)
  #expect(chat.draft.text == "Queued prompt")
  chat.replaceComposerPrompt("Edited queued prompt")
  chat.cancelQueueEdit()
  #expect(chat.draft.text == "First prompt")
  #expect(chat.draft.queueEdit == nil)
}

@Test @MainActor func composerTabSidebarAndPanelControls() async throws {
  let server = FixtureServer(sample: true)
  var events = server.shell().makeAsyncIterator()
  var state = try #require(try await events.next())
  let chat = try #require(state.chats.first)
  let workspace = Workspace(server, Preferences(), Tabs(), live: false)
  workspace.frame.size = NSSize(width: 1440, height: 900)
  workspace.update(state)
  workspace.toggleTerminalDrawer()
  let drawer = try #require(workspace.drawerPanes[chat.id])
  #expect(workspace.leaves.contains(drawer))
  workspace.toggleTerminalDrawer()
  #expect(!workspace.leaves.contains(drawer))
  workspace.toggleTerminalDrawer()
  #expect(workspace.leaves.contains(drawer))
  workspace.focus(.chat(chat.id))
  let panel = try #require(workspace.inspector("Files"))
  workspace.layout()
  let before = panel.frame.width
  panel.maximize.performClick(nil)
  workspace.layout()
  #expect(panel.frame.width > before)
  #expect(workspace.panes[.chat(chat.id)]?.isHidden == true)
  panel.maximize.performClick(nil)
  workspace.layout()
  #expect(panel.frame.width == before)
  #expect(workspace.panes[.chat(chat.id)]?.isHidden == false)
  panel.dismiss()
  state.chats = []
  workspace.update(state)
  let launch = workspace.tabLaunchMenu()
  let launchChat = try #require(launch.item(withTitle: "Chat") as? ChatMenuItem)
  launchChat.invokeChatAction()
  workspace.layout()
  let active = try #require(workspace.tabs.active.flatMap { workspace.tabCells[$0] })
  #expect(active.frame.height == 28)
  #expect(active.frame.width == active.preferredWidth)
  #expect(active.frame.width < 115)
  #expect(active.mark.isHidden)
}

@MainActor func twoComputers(_ projects: [Project], _ others: [Project], chats: [Chat] = [],
  server: (any FoxServer)? = nil, local: Bool = false) throws -> Application {
  let destination = Destination(base: try #require(URL(string: "https://home.example")), environmentID: "home", local: local)
  let app = Application(server: server ?? FixtureServer(), live: false, destination: destination,
    defaults: try #require(UserDefaults(suiteName: "FoxTwoComputers." + UUID().uuidString)))
  let peer = Computer(Destination(base: try #require(URL(string: "https://desk.example")), environmentID: "desk", local: false),
    name: "Desk")
  peer.facts.connected = true
  peer.facts.permissions = ["orchestration:operate"]
  peer.receivedShell = true
  peer.shell = ShellState(projects: others).marked("desk")
  app.computers = [peer]
  app.homeShell = ShellState(projects: projects, chats: chats)
  app.workspace.tabs.sidebar = true
  app.mergeComputers()
  return app
}

@Test @MainActor func routeDraftToIsolatedComputerAndResolveScripts() async throws {
  let project = Project(id: "same-project", name: "Trail", path: "/home/trail", repositoryKey: "github.com/demo/trail")
  let other = Project(id: "same-project", name: "Trail", path: "/other/trail", repositoryKey: "github.com/demo/trail")
  let app = try twoComputers([project], [other],
    chats: [.init(id: "same-chat", projectID: project.id, title: "Busy", status: .working, updatedAt: .now)])
  let workspace = app.workspace
  workspace.newChat(project.id)
  let source = try #require(workspace.focused)
  source.replaceComposerPrompt("Use the computer that is free.")
  source.draft.newChat?.permission = "approval-required"
  source.draft.newChat?.interactionMode = "plan"
  #expect(workspace.calmest(workspace.places)?.id == "desk")
  source.moveComposer(to: "desk", matching: project)
  let moved = try #require(workspace.focused)
  #expect(moved.draft.text == "Use the computer that is free.")
  #expect(moved.draftProject?.path == other.path)
  #expect(moved.id == ComputerID.join("desk", source.id))
  #expect(moved.draft === source.draft)
  #expect(moved.draft.newChat?.permission == "approval-required")
  #expect(moved.draft.newChat?.interactionMode == "plan")
  #expect(workspace.tabs.containing(.chat(source.id)) == nil)
  #expect(workspace.drafts[source.id] == nil)
  let config = try JSONDecoder().decode(ComposerProjectTools.self, from: Data("""
    {"availableEditors":["vscode","zed"],"settings":{"defaultProjectScripts":[],"projectSettingsOverrides":{
      "same-project":{"defaultProjectScripts":[{"id":"test","name":"Test","command":"npm test","icon":"test","runOnWorktreeCreate":false}]}
    }}}
    """.utf8))
  #expect(config.availableEditors == ["vscode", "zed"])
  let scripts = config.scripts(other)
  #expect(scripts.map(\.name) == ["Test"])
  #expect(String(decoding: scripts[0].terminalInput, as: UTF8.self) == " npm test\r")
}

@Test @MainActor func composerHidesTranscriptDuplicatesAndFormatsContext() throws {
  let chat = Conversation("chat", Draft(Preferences()), Preferences(), FixtureServer(), live: false)
  let question = Question(id: "q", text: "Units?", choices: [], allowsText: true, multiple: false, required: true)
  let request = ChatMessage(id: "request", role: .question, text: "Units?", createdAt: .now,
    requestID: "runtime-request", state: .waiting, detail: .questions([question]))
  chat.acceptChatUpdate(.snapshot([request]))
  #expect(chat.composerRequest.message?.id == "request")
  #expect(!chat.transcript.items.contains { $0.role == .question })
  #expect(chat.transcript.items.first?.activityVerb == "Input requested")
  let usage = try JSONDecoder().decode(ComposerContextUsage.self, from: Data(#"{"usedTokens":3800,"maxTokens":12000}"#.utf8))
  #expect(usage.percent == 32)
}

@Test @MainActor func awayWindowAndRecordedProof() throws {
  let workspace = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
  let now = Date()
  workspace.awayLastActive = now.addingTimeInterval(-500)
  workspace.becameActiveForComposer(at: now)
  #expect(workspace.awayWindow == nil)
  let previous = now.addingTimeInterval(-2_000)
  workspace.awayLastActive = previous
  workspace.becameActiveForComposer(at: now)
  #expect(workspace.awayWindow == DateInterval(start: previous, end: now))
  let proof = try JSONDecoder().decode(ComposerRunProof.self, from: Data("""
    {"checkpoints":[{"runId":"run","scopeId":"root","status":"ready","completedAt":"2026-12-30T12:00:05Z"}],
     "checkpointScopes":[{"id":"root","cwd":"/project"}],
     "turnItems":[{"type":"file_change","runId":"run","completedAt":"2026-12-30T12:00:01Z"},
       {"type":"command_execution","runId":"run","input":"npm test","cwd":"/project",
        "completedAt":"2026-12-30T12:00:03Z","exitCode":0}]}
    """.utf8))
  #expect(proof.label(for: "run") == "Tests passed")
  #expect(proof.label(for: "other") == nil)
}

@Test @MainActor func composerAttachmentImageWarningAndAudioControl() throws {
  let draft = Draft(Preferences())
  draft.newChat = NewChatChoices(projectID: "project", permission: "full-access")
  let chat = Conversation("draft", draft, Preferences(), FixtureServer(), live: false)
  let bitmap = try #require(NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: 1, pixelsHigh: 1,
    bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB,
    bytesPerRow: 4, bitsPerPixel: 32))
  bitmap.setColor(.red, atX: 0, y: 0)
  let png = try #require(bitmap.representation(using: .png, properties: [:]))
  chat.append([Attachment(name: "one.png", bytes: png)])
  chat.frame.size = NSSize(width: 1080, height: 740)
  chat.layout()
  #expect(chat.isHero)
  #expect(draft.files.first?.mime == "image/png")
  let document = try #require(chat.files.documentView)
  let image = try #require(lookViews(document).compactMap { $0 as? PreviewButton }.first)
  #expect(image.accessibilityHelp() == NativeStrings.text("This image may not be saved with the draft."))
  let wav = Data([
    82, 73, 70, 70, 44, 0, 0, 0, 87, 65, 86, 69, 102, 109, 116, 32, 16, 0, 0, 0,
    1, 0, 1, 0, 64, 31, 0, 0, 128, 62, 0, 0, 2, 0, 16, 0,
    100, 97, 116, 97, 8, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
  ])
  let audio = PreviewButton("message.wav", style: Style(Preferences()))
  audio.show(wav)
  #expect(audio.isAudio)
  #expect(audio.accessibilityLabel() == "Play message.wav")
}

#if !FOX_STORE
  @Test @MainActor func composerVoiceSavingAndDownloadCancellation() async throws {
    #expect(ComposerDictation.status(saving: true, feedback: nil) == "Saving…")
    #expect(ComposerDictation.completionNotice(heardSpeech: false) == "No speech heard")
    #expect(ComposerDictation.completionNotice(heardSpeech: true) == nil)
    let chat = Conversation("draft", Draft(Preferences()), Preferences(), FixtureServer(), live: false)
    chat.pendingVoiceDownload = "sample-model"
    chat.refresh()
    #expect(!chat.cancelVoiceDownload.isHidden)
    var cancelled: String?
    try await chat.cancelVoiceDownloadWith { cancelled = $0 }
    #expect(cancelled == "sample-model")
    #expect(chat.cancelVoiceDownload.isHidden)
  }
#endif

@Test @MainActor func composerQueueRunNowRemoveAndStopReachServer() async throws {
  let server = FixtureServer(sample: true)
  var shells = server.shell().makeAsyncIterator()
  let shell = try #require(try await shells.next())
  let existing = try #require(shell.chats.first)
  let chat = Conversation(existing.id, Draft(Preferences()), Preferences(), server, live: false)
  var events = server.chat(existing.id).makeAsyncIterator()
  _ = try await events.next()
  try await server.send(.deliver(existing.id, text: "First queued", mode: .queue))
  guard case .upsert(let first) = try await events.next(), let firstRun = first.runID else {
    Issue.record("Expected a queued run"); return
  }
  chat.acceptChatUpdate(.upsert(first))
  chat.beginQueueEdit(first)
  chat.replaceComposerPrompt("Edited queued")
  chat.submit()
  guard case .upsert(let edited) = try await events.next() else { Issue.record("Expected edit"); return }
  #expect(edited.text == "Edited queued")
  chat.changeQueuedRun(firstRun, action: .start)
  guard case .upsert(let started) = try await events.next() else { Issue.record("Expected run"); return }
  #expect(started.state == .running)
  try await server.send(.deliver(existing.id, text: "Second queued", mode: .queue))
  guard case .upsert(let second) = try await events.next(), let secondRun = second.runID else {
    Issue.record("Expected a second queued run"); return
  }
  chat.changeQueuedRun(secondRun, action: .remove)
  guard case .upsert(let removed) = try await events.next() else { Issue.record("Expected removal"); return }
  #expect(removed.state == .cancelled)
  chat.working = true
  chat.stopRun()
  #expect(chat.composerAvailability == .stopping)
  #expect(chat.stop.toolTip == "Stopping…")
  for _ in 0..<6 {
    let next = try await shells.next()
    if next?.chats.first(where: { $0.id == existing.id })?.status == .idle { return }
  }
  Issue.record("Stop did not reach the server")
}

@Test @MainActor func composerWaitsForAttachmentBeforeSending() async throws {
  let server = FixtureServer(sample: true)
  var shells = server.shell().makeAsyncIterator()
  let state = try #require(try await shells.next())
  let existing = try #require(state.chats.first)
  let chat = Conversation(existing.id, Draft(Preferences()), Preferences(), server, live: false)
  chat.replaceComposerPrompt("Send this with the file")
  var stream = server.chat(existing.id).makeAsyncIterator()
  _ = try await stream.next()
  chat.draft.loadingFiles = 1
  chat.refresh()
  chat.submit()
  #expect(chat.composerAvailability == .waiting)
  #expect(!chat.draft.sending)
  chat.finishComposerIntake(success: false)
  #expect(chat.composerAvailability == nil)
  #expect(chat.draft.text == "Send this with the file")
  chat.draft.loadingFiles = 1
  chat.refresh()
  chat.submit()
  chat.append([Attachment(name: "test.txt", text: "Fixture text")])
  chat.finishComposerIntake(success: true)
  guard case .upsert(let row) = try await stream.next() else { Issue.record("Expected the held message"); return }
  #expect(row.text == "Send this with the file")
  #expect(row.attachments.map(\.name) == ["test.txt"])
}

@Test @MainActor func linkedDraftShowsRepositoryCloneCheckoutAndFallback() async throws {
  let workspace = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
  workspace.newChat()
  let draft = try #require(workspace.focused)
  let linked = try #require(URL(string: "fox-app://new?repo=org/trail&prompt=Follow%20up&provider=unknown"))
  let payload = try DraftLink(linked)
  let repo = try #require(payload.repository)
  let local = Project(id: "trail", name: "Trail", path: "/fixture/trail", repositoryKey: repo.key)
  var failClone = true
  draft.draftLinkPort = DraftLinkPort(scratch: { "scratch" }, clone: { url in
    #expect(url == repo.url)
    if failClone { throw FoxClientError.rejected("Clone declined") }
    return local
  }, checkout: { _, cwd in
    #expect(cwd == local.path)
    return ("topic", "/fixture/worktree")
  })
  let opening = draft.applyDraftLink(payload, url: linked)
  #expect(draft.draftFeedbackHeading.stringValue == "Opening the link...")
  await opening?.value
  #expect(draft.draftFeedbackHeading.stringValue == "You don’t have org/trail")
  #expect(draft.draftRetry.title == "Clone org/trail")
  #expect(draft.draftLinkAlternative.title == "Use without project")
  let clone = draft.cloneDraftLink(payload, url: linked, repository: repo)
  #expect(draft.draftFeedbackHeading.stringValue == "Cloning org/trail...")
  await clone?.value
  #expect(draft.draftFeedbackHeading.stringValue == "Clone failed")
  failClone = false
  await draft.cloneDraftLink(payload, url: linked, repository: repo)?.value
  #expect(draft.draft.text == "Follow up")
  #expect(draft.draftFeedbackDetail.stringValue.contains("your default model is used"))
  let pointer = try #require(URL(string: "fox-app://new?pr=org/trail%234&prompt=Review"))
  let pull = try DraftLink(pointer)
  await draft.applyDraftLink(pull, url: pointer)?.value
  #expect(draft.draftFeedbackHeading.stringValue == "Check out org/trail#4?")
  #expect(draft.draftRetry.title == "Check out")
  let checkout = draft.checkoutDraftLink(pull, url: pointer, pr: try #require(pull.pullRequest), project: local)
  #expect(draft.draftFeedbackHeading.stringValue == "Checking out...")
  await checkout?.value
  #expect(draft.draft.newChat?.worktreePath == "/fixture/worktree")
  #expect(draft.draft.text.hasSuffix("Review"))
  await draft.applyDraftLink(payload, url: linked, scratch: true)?.value
  #expect(draft.isScratchChat)
}

@Test @MainActor func newChatMatchesShippedContextGeometry() async throws {
  let server = FixtureServer(sample: true)
  let workspace = Workspace(server, Preferences(), Tabs(), live: false)
  var stream = server.shell().makeAsyncIterator()
  let shell = try #require(try await stream.next())
  workspace.update(shell)
  workspace.frame.size = NSSize(width: 1440, height: 900)
  workspace.newChat(try #require(shell.projects.first?.id))
  workspace.layoutSubtreeIfNeeded()
  let chat = try #require(workspace.focused)
  chat.draftBranchName = "main"
  chat.refresh()
  chat.layout()
  #expect(chat.draftFolder.frame.minX - chat.permission.frame.maxX == 4)
  #expect(chat.permission.frame.minX - chat.branch.frame.maxX == 4)
  #expect(chat.permission.frame.width < 120)
  #expect(chat.branch.title == "main")
}

@Test @MainActor func choosingCurrentBranchPreservesNewWorktreeChoice() {
  let workspace = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
  workspace.newChat("trail-map")
  guard let chat = workspace.focused else { Issue.record("Draft did not open"); return }
  chat.draft.newChat?.worktree = true
  chat.selectDraftBranch(nil)
  #expect(chat.draft.newChat?.worktree == true)
  #expect(chat.draft.newChat?.branch == nil)
}

@Test @MainActor func newChatProjectDialogUsesSelectedDestinationAndKeepsErrors() async {
  let project = Project(id: "trail", name: "trail-map", path: "/sample/trail-map")
  var commands: [String] = []
  let dialog = DraftProjectDialog(style: Style(Preferences()), actions: .init(
    root: { "/sample" },
    create: { name in
      commands.append("create " + name)
      throw FoxClientError.rejected("A project with that name exists.")
    },
    clone: { url, path, _ in commands.append("clone " + url + " " + path); return project },
    pick: { project, _ in commands.append("pick " + project.id) }
  ), root: "/sample")
  dialog.open(.newProject, input: "trail-map")
  await dialog.runPrimary()?.value
  #expect(dialog.step == .newProject)
  #expect(dialog.field.stringValue == "trail-map")
  #expect(dialog.statusText == "A project with that name exists.")
  dialog.open(.repository, input: "file:///sample/trail-map")
  #expect(dialog.runPrimary() == nil)
  #expect(dialog.step == .repository)
  #expect(dialog.statusText == "Enter a valid Git clone URL.")
  let url = "https://github.com/studio-mac/trail-map.git"
  dialog.open(.repository, input: url)
  #expect(dialog.runPrimary() == nil)
  #expect(dialog.step == .destination(url))
  #expect(dialog.field.stringValue == "/sample/trail-map")
  await dialog.runPrimary()?.value
  #expect(commands == ["create trail-map", "clone \(url) /sample/trail-map", "pick trail"])
}

@Test @MainActor func newChatMenuControlsChooseEveryPermissionAndSearchRefs() throws {
  let workspace = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
  workspace.newChat("trail-map")
  let chat = try #require(workspace.focused)
  for (index, mode) in NewChatChoices.permissions.enumerated() {
    chat.selectDraftPermission(index)
    #expect(chat.draft.newChat?.permission == mode)
    #expect(chat.permission.title == NewChatChoices.permissionNames[index])
  }
  let branches = try JSONDecoder().decode([Branch].self, from: Data("""
    [{"name":"main","current":true},{"name":"field-notes","current":false}]
    """.utf8))
  chat.draftBranchName = "main"
  chat.draftBranches = .ready(branches)
  let picker = chat.makeDraftBranchPicker()
  picker.search("")
  #expect(picker.visibleTitles == ["main", "field-notes"])
  picker.search("NOTES")
  #expect(picker.visibleTitles == ["field-notes"])
  picker.search("no match")
  #expect(picker.visibleTitles.isEmpty)
}

@Test @MainActor func newChatPermissionChoicesHonorProviderAndManagedPolicy() throws {
  let provider = try JSONDecoder().decode(Provider.self, from: Data("""
    {"status":"ready","instanceId":"claudeAgent","driver":"claudeAgent","models":[
      {"slug":"sonnet","name":"Sonnet"}],
      "supportedRuntimeModes":["approval-required","auto","full-access"]}
    """.utf8))
  let workspace = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
  workspace.providers = [provider]
  workspace.newChat("trail-map")
  let chat = try #require(workspace.focused)
  chat.configureModels([provider], FoxModel(instanceId: "claudeAgent", model: "sonnet"))
  chat.draftPermissionPolicy = .init(organization: "Studio", limits: .init(maxRuntimeMode: "auto"))
  chat.draftPermissionLimits = [.init(mode: "auto", reason: "project-settings")]
  #expect(chat.availableDraftPermissions == [0, 2, 3])
  #expect(chat.draftPermissionDenial(2) == "This project's Claude settings turn auto mode off.")
  #expect(chat.draftPermissionDenial(3) == "Studio limits chats to Auto.")
  chat.selectDraftPermission(0)
  chat.selectDraftPermission(2)
  #expect(chat.draft.newChat?.permission == "approval-required")
  chat.selectDraftPermission(3)
  #expect(chat.draft.newChat?.permission == "approval-required")
}

@Test @MainActor func newWorktreeRemoteBaseSurvivesRestorationAndReachesLaunch() throws {
  let workspace = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
  workspace.newChat("trail-map")
  let chat = try #require(workspace.focused)
  chat.draft.newChat?.worktree = true
  chat.setDraftStartFromRemote(true)
  let ref = try JSONDecoder().decode(Branch.self, from: Data("""
    {"name":"field-notes","current":false,"worktreePath":"/sample/field-notes"}
    """.utf8))
  chat.chooseDraftRef(ref)
  let choices = try #require(chat.draft.newChat)
  let decoded = try JSONDecoder().decode(NewChatChoices.self, from: JSONEncoder().encode(choices))
  #expect(decoded == choices)
  let wire = try JSONDecoder().decode([String: StringOrBool].self,
    from: JSONEncoder().encode(decoded.launchWorkspace()))
  #expect(wire["type"] == .text("worktree"))
  #expect(wire["baseRef"] == .text("field-notes"))
  #expect(wire["startFromOrigin"] == .flag(true))
  #expect(wire["worktreePath"] == nil)
  chat.selectCurrentDraftCheckout()
  #expect(chat.draft.newChat?.startFromOrigin != true)
}

private enum StringOrBool: Decodable, Equatable {
  case text(String), flag(Bool)
  init(from decoder: any Decoder) throws {
    let value = try decoder.singleValueContainer()
    if let string = try? value.decode(String.self) { self = .text(string) }
    else { self = .flag(try value.decode(Bool.self)) }
  }
}

@Test @MainActor func noProjectShortcutUsesScratchAndHidesCheckoutControls() async throws {
  let workspace = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
  workspace.scratchRoot = "/sample/no-project"
  workspace.update(.init(projects: [Project(id: "trail", name: "trail-map", path: "/sample/trail-map")]))
  workspace.newChat("trail")
  let chat = try #require(workspace.focused)
  var calls = 0
  chat.draftLinkPort = .init(scratch: { calls += 1; return "scratch" },
    clone: { _ in throw CancellationError() }, checkout: { _, _ in throw CancellationError() })
  chat.replaceComposerPrompt("Check the route")
  chat.scratchLink.invoke()
  await chat.scratchTask?.value
  #expect(calls == 1)
  #expect(chat.draft.newChat?.projectID == "scratch")
  #expect(chat.draft.newChat?.scratch == true)
  #expect(chat.branch.isHidden && chat.checkout.isHidden)
  #expect(chat.draft.text == "Check the route")
}

@Test @MainActor func newChatRefActionsUseCreateAndCheckoutHandlers() throws {
  var created: String?
  var checkedOut: String?
  let picker = DraftBranchPicker(Style(Preferences()), current: "main", selected: nil, state: .ready([]),
    choose: { _ in }, retry: {}, create: { created = $0 }, checkout: { checkedOut = $0 })
  picker.search("field notes")
  #expect(picker.visibleTitles == ["New branch “field-notes”"])
  picker.chooseHighlighted()
  #expect(created == "field-notes")
  picker.search("gh pr checkout '#42'")
  #expect(picker.visibleTitles.first == "Checkout pull request")
  picker.chooseHighlighted()
  #expect(checkedOut == "42")
  picker.search("main")
  #expect(picker.visibleTitles == ["main"])
}

@Test @MainActor func newChatProjectPickerUsesCurrentMachineRepresentative() {
  let picker = DraftProjectPicker(Style(Preferences()), rows: [
    .init(id: "trail-here", title: "trail-map", path: "/sample/trail-map", computer: "Sample Mac",
      pinned: false, repositoryKey: "sample/trail-map"),
    .init(id: "trail-there", title: "trail-map", path: "/sample/trail-map", computer: "Sample Linux",
      pinned: true, repositoryKey: "sample/trail-map"),
    .init(id: "notes", title: "field-notes", path: "/sample/field-notes", computer: "Sample Linux",
      pinned: false),
  ], selected: "trail-here", select: { _ in }, pin: { _ in nil }, create: { _ in }, open: {}, scratch: nil)
  picker.search("")
  #expect(picker.visibleRows.map(\.id) == ["trail-here", "notes"])
  #expect(picker.visibleRows.first?.pinned == true)
  #expect(picker.showComputers)
}

@Test @MainActor func newChatWorktreeRepositoriesKeepExplicitSelectionAndPlainBase() throws {
  let workspace = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
  let project = Project(id: "trail", name: "trail-map", path: "/sample/trail-map")
  workspace.update(.init(projects: [project]))
  workspace.newChat(project.id)
  let chat = try #require(workspace.focused)
  chat.draft.newChat?.worktree = true
  chat.draftCheckoutIsRepo = false
  chat.draftRepositories = [
    .init(path: "/sample/trail-map/maps", name: "maps", state: "git", hasCommits: true),
    .init(path: "/sample/trail-map/notes", name: "notes", state: "git", hasCommits: true),
  ]
  #expect(chat.selectedDraftRepositories == ["/sample/trail-map/maps", "/sample/trail-map/notes"])
  chat.chooseDraftRepositories([])
  chat.setDraftRepositoryBase(" main ")
  let choices = try #require(chat.draft.newChat)
  let wire = choices.launchWorkspace(defaultBranch: chat.plainDraftWorktreeBase)
  #expect(wire.baseRef == "main")
  #expect(wire.repositories?.isEmpty == true)
  #expect(workspace.p.draftWorktreeRepositories?[project.id] == [])
  chat.chooseDraftRepositories(["/sample/trail-map/notes", "/sample/unknown"])
  #expect(chat.draft.newChat?.repositories == ["/sample/trail-map/notes"])
}

@Test @MainActor func newChatForgeDialogLooksUpAndPublishesWithExplicitChoice() async throws {
  let project = Project(id: "trail", name: "trail-map", path: "/sample/trail-map")
  let forge = DraftForge(kind: "github", label: "GitHub", status: "available", auth: .init(
    status: "authenticated", account: .init(value: "studio-mac")))
  var calls: [String] = []
  let dialog = DraftProjectDialog(style: Style(Preferences()), actions: .init(
    root: { "/sample" }, create: { _ in (project, nil) }, clone: { _, _, _ in project },
    pick: { _, _ in },
    lookup: { provider, repository in
      calls.append("lookup \(provider) \(repository)")
      return .init(provider: provider, nameWithOwner: repository, url: "https://github.com/studio-mac/field-notes",
        sshUrl: "git@github.com:studio-mac/field-notes.git")
    }, publish: { provider, cwd, repository in calls.append("publish \(provider) \(cwd) \(repository)") }
  ), root: "/sample")
  dialog.open(.forge(forge), input: "studio-mac/field-notes")
  await dialog.runPrimary()?.value
  #expect(dialog.field.stringValue == "/sample/field-notes")
  guard case .destination = dialog.step else { Issue.record("Missing clone confirmation"); return }
  dialog.open(.newProject, input: "trail-map")
  dialog.selectPublishForge(forge)
  await dialog.runPrimary()?.value
  #expect(calls == ["lookup github studio-mac/field-notes", "publish github /sample/trail-map studio-mac/trail-map"])
}

@Test @MainActor func newChatRefMenuRefreshesWithoutDiscardingSearch() throws {
  let picker = DraftBranchPicker(Style(Preferences()), current: nil, selected: nil, state: .loading,
    choose: { _ in }, retry: {})
  picker.search("notes")
  #expect(picker.visibleTitles.isEmpty)
  let refs = [
    Branch(name: "main", current: true, worktreePath: nil),
    Branch(name: "field-notes", current: false, worktreePath: nil),
  ]
  picker.update(current: "main", state: .loadingMore(refs))
  #expect(picker.visibleTitles == ["field-notes"])
  picker.update(current: "main", state: .ready(refs))
  #expect(picker.visibleTitles == ["field-notes"])
  picker.update(current: nil, state: .failed("Offline"))
  #expect(picker.visibleTitles == ["Try again"])
}

@Test @MainActor func newChatWorkspaceMenuMarksNewWorktree() throws {
  let workspace = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
  workspace.newChat("trail-map")
  let chat = try #require(workspace.focused)
  let row = try #require(chat.draftCheckoutMenu().items.first { $0.title == "New folder copy" } as? ChatMenuItem)
  row.invokeChatAction()
  #expect(chat.draftCheckoutMenu().items.first { $0.title == "New folder copy" }?.state == .on)
  #expect(chat.draftCheckoutMenu().items.first { $0.title == "Project folder" }?.state == .off)
}

@Test @MainActor func newChatCloneAcceptsPastedCommandsAndShorthand() {
  let project = Project(id: "trail-map", name: "trail-map", path: "/sample/trail-map")
  let dialog = DraftProjectDialog(style: Style(Preferences()), actions: .init(
    root: { "/sample" }, create: { _ in (project, nil) }, clone: { _, _, _ in project },
    pick: { _, _ in }
  ), root: "/sample")
  let url = "https://github.com/sample/trail-map.git"
  for input in ["git clone " + url, "sample/trail-map", "gh repo clone sample/trail-map"] {
    dialog.open(.repository, input: input)
    #expect(dialog.runPrimary() == nil)
    #expect(dialog.step == .destination(url))
    #expect(dialog.field.stringValue == "/sample/trail-map")
  }
}

@Test @MainActor func newChatRegistersExistingFolderBeforeSending() async throws {
  let server = FixtureServer()
  let workspace = Workspace(server, Preferences(), Tabs(), live: false)
  workspace.permissions = ["orchestration:operate"]
  workspace.newChat()
  let chat = try #require(workspace.focused)
  chat.replaceComposerPrompt("Read field-notes")
  await workspace.registerDraftFolder("/sample/field-notes", for: chat)
  var snapshots = server.shell().makeAsyncIterator()
  let shell = try #require(try await snapshots.next())
  let project = try #require(shell.projects.first { $0.name == "field-notes" })
  #expect(project.path == "/sample/field-notes")
  #expect(chat.draft.newChat?.projectID == project.id)
  #expect(chat.draft.text == "Read field-notes")
  #expect(!shell.chats.contains { $0.projectID == project.id })
}

@Test @MainActor func newChatRemembersOptionsAndSendsEachSelectedModel() async throws {
  let server = FixtureServer()
  let workspace = Workspace(server, Preferences(), Tabs(), live: false)
  let project = Project(id: "trail-map", name: "trail-map", path: "/sample/trail-map")
  workspace.update(.init(projects: [project]))
  workspace.serverInfo = .init(name: "Sample Mac", version: "2", requiredWorktreeBootstrap: true)
  workspace.newChat(project.id)
  let chat = try #require(workspace.focused)
  let providers = try JSONDecoder().decode([Provider].self, from: Data("""
    [
      {"instanceId":"codex","displayName":"Codex","driver":"codex","status":"ready","models":[{"slug":"gpt-5.4","name":"GPT-5.4"}]},
      {"instanceId":"claude","displayName":"Claude","driver":"claudeAgent","status":"ready","models":[{"slug":"opus","name":"Opus"}]}
    ]
    """.utf8))
  let codex = FoxModel(instanceId: "codex", model: "gpt-5.4", options: [.init("reasoningEffort", .choice("high"))])
  let claude = FoxModel(instanceId: "claude", model: "opus")
  chat.configureModels(providers, codex)
  chat.changeModel(codex)
  chat.changeModel(claude)
  chat.changeModel(.init(instanceId: codex.instanceId, model: codex.model))
  #expect(chat.draft.selection == codex)
  chat.selectDraftModels([codex, claude])
  chat.draftCheckoutIsRepo = true
  chat.draft.newChat?.branch = "main"
  let choices = try #require(chat.draft.newChat)
  try await chat.sendFirstMessage(choices, text: "Read trail-map", attachments: [])
  var snapshots = server.shell().makeAsyncIterator()
  let shell = try #require(try await snapshots.next())
  let launched = shell.chats.filter { $0.projectID == project.id }
  #expect(launched.count == 2)
  #expect(launched.contains { $0.model == codex })
  #expect(launched.contains { $0.model == claude })
  #expect(chat.draft.newChat?.pendingModelLaunches == nil)
}

@MainActor private final class SwitchingServer: BranchSwitcher {
  var changed = false
  private(set) var switched = [String]()

  func checkout(_ cwd: String) async throws -> Checkout {
    Checkout(sourceControlProvider: nil, isRepo: true, hasPrimaryRemote: false, isDefaultRef: true, refName: "main",
      hasWorkingTreeChanges: changed, workingTree: .init(files: [], filesOmitted: false, rootPath: nil), pr: nil)
  }
  func switchChangeBranch(_ name: String, in directory: String) async throws { switched.append(name + " in " + directory) }
}

@Test @MainActor func aBranchChoiceWaitsForTheFirstMessage() async throws {
  let workspace = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
  let project = Project(id: "trail-map", name: "trail-map", path: "/sample/trail-map")
  workspace.update(.init(projects: [project]))
  workspace.newChat(project.id)
  let chat = try #require(workspace.focused)
  let server = SwitchingServer()
  let topic = Branch(name: "team/topic", current: false, worktreePath: nil, isRemote: true, remoteName: "team")
  chat.chooseDraftRef(topic)
  chat.draftCheckoutIsRepo = true
  chat.refresh()
  #expect(server.switched.isEmpty && chat.draft.newChat?.worktree == false)
  #expect(chat.branch.title == "topic")
  #expect(chat.checkoutExplanation.stringValue == "Fox switches trail-map to topic when you send.")
  #expect(!chat.checkoutExplanation.isHidden)

  let choices = try #require(chat.draft.newChat)
  let clean = try await chat.switchedBranch(choices, on: server)
  #expect(server.switched == ["team/topic in /sample/trail-map"])
  #expect(!clean.worktree && clean.switchTo == nil && clean.branch == nil)

  server.changed = true
  let copy = try await chat.switchedBranch(choices, on: server)
  #expect(server.switched.count == 1)
  #expect(copy.preparesNewWorktree && copy.branch == "team/topic" && copy.startFromOrigin == false)

  server.changed = false
  workspace.update(.init(projects: [project],
    chats: [Chat(id: "other", projectID: project.id, title: "Other", status: .working, updatedAt: .now)]))
  let beside = try await chat.switchedBranch(choices, on: server)
  #expect(server.switched.count == 1 && beside.preparesNewWorktree)

  chat.chooseDraftRef(nil)
  #expect(chat.draft.newChat?.switchTo == nil && chat.checkoutExplanation.isHidden)
}

@Test @MainActor func aReusedCopySwitchesItsOwnFolder() async throws {
  let workspace = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
  let project = Project(id: "trail-map", name: "trail-map", path: "/sample/trail-map")
  workspace.update(.init(projects: [project]))
  workspace.newChat(project.id)
  let chat = try #require(workspace.focused)
  let path = "/sample/worktrees/trail-map"
  let server = SwitchingServer()
  chat.selectDraftBranch(.init(name: "old", current: false, worktreePath: path))
  chat.chooseDraftRef(.init(name: "field-notes", current: false, worktreePath: nil, isDefault: false))
  let next = try await chat.switchedBranch(try #require(chat.draft.newChat), on: server)
  #expect(server.switched == ["field-notes in " + path])
  #expect(next.branch == "field-notes" && next.worktreePath == path)

  chat.chooseDraftRef(.init(name: "main", current: false, worktreePath: nil, isDefault: true))
  #expect(chat.draft.newChat?.switchTo?.folder == project.path && chat.draft.newChat?.worktreePath == nil)
}

@Test @MainActor func newChatProjectDialogUsesSelectedMachine() async throws {
  var calls = [String]()
  func actions(_ host: String) -> DraftProjectDialogActions {
    let project = Project(id: host, name: "trail-map", path: "/sample/\(host)/trail-map")
    return .init(root: { "/sample/\(host)" }, create: { name in
      calls.append(host + " create " + name)
      return (project, nil)
    }, clone: { _, destination, _ in
      calls.append(host + " clone " + destination)
      return project
    }, pick: { project, _ in calls.append("pick " + project.id) })
  }
  let mac = actions("mac")
  let studio = actions("studio")
  let dialog = DraftProjectDialog(style: Style(Preferences()), actions: mac, root: "/sample/mac", machines: [
    .init(label: "Mac", actions: mac), .init(label: "Studio", actions: studio),
  ])
  dialog.open(.newProject, input: "trail-map")
  await dialog.selectMachine(1)?.value
  #expect(dialog.field.stringValue == "trail-map")
  await dialog.runPrimary()?.value
  dialog.open(.repository, input: "sample/field-notes")
  dialog.runPrimary()
  #expect(dialog.field.stringValue == "/sample/studio/field-notes")
  await dialog.runPrimary()?.value
  #expect(calls == ["studio create trail-map", "pick studio", "studio clone /sample/studio/field-notes", "pick studio"])
}

@Test @MainActor func newChatCloneFailureBeforeAcceptanceKeepsTheDestination() async {
  let project = Project(id: "field-notes", name: "field-notes", path: "/sample/field-notes")
  var picked = false
  var dismissed = false
  let dialog = DraftProjectDialog(style: Style(Preferences()), actions: .init(
    root: { "/sample" }, create: { _ in (project, nil) },
    clone: { _, _, _ in throw FoxClientError.rejected("The repository clone stopped.") },
    pick: { _, _ in picked = true }
  ), root: "/sample")
  dialog.dismiss = { dismissed = true }
  dialog.open(.destination("https://github.com/sample/field-notes.git"), input: project.path)
  await dialog.runPrimary()?.value
  #expect(!picked)
  #expect(!dismissed)
  #expect(dialog.field.stringValue == project.path)
  #expect(dialog.statusText == "The repository clone stopped.")
}

@Test @MainActor func newChatMultiModelRetryKeepsUncertainIDsAndUnlocksRejectedModels() async throws {
  let server = DraftServerProbe(FixtureServer())
  let workspace = Workspace(server, Preferences(), Tabs(), live: false)
  let project = Project(id: "trail-map", name: "trail-map", path: "/sample/trail-map")
  workspace.update(.init(projects: [project]))
  workspace.serverInfo = .init(name: "Sample Mac", version: "2", requiredWorktreeBootstrap: true)
  workspace.newChat(project.id)
  let chat = try #require(workspace.focused)
  let models = try JSONDecoder().decode([Provider].self, from: Data("""
    [
      {"instanceId":"codex","displayName":"Codex","driver":"codex","status":"ready","models":[{"slug":"gpt-5.4","name":"GPT-5.4"}]},
      {"instanceId":"claude","displayName":"Claude","driver":"claudeAgent","status":"ready","models":[{"slug":"opus","name":"Opus"}]}
    ]
    """.utf8))
  let codex = FoxModel(instanceId: "codex", model: "gpt-5.4")
  let claude = FoxModel(instanceId: "claude", model: "opus")
  chat.configureModels(models, codex)
  chat.selectDraftModels([codex, claude])
  chat.draftCheckoutIsRepo = true
  chat.draft.newChat?.branch = "main"
  #expect(chat.checkout.title == "New folder copy")
  #expect(!chat.checkout.isEnabled)
  await server.rejectNextWorktreeLaunch()
  await server.dropNextLaunchReply()
  let original = try #require(chat.draft.newChat)
  await #expect(throws: FoxClientError.disconnected) {
    try await chat.sendFirstMessage(original, text: "Read trail-map", attachments: [])
  }
  let pending = try #require(chat.draft.newChat)
  #expect(pending.pendingModelLaunches?.map(\.modelSelection) == [claude])
  #expect(chat.draft.pendingLaunch)
  await #expect(throws: FoxClientError.self) {
    try await chat.sendFirstMessage(pending, text: "Read trail-map", attachments: [])
  }
  #expect(!chat.draft.pendingLaunch)
  #expect(chat.draft.newChat?.selectedModels == [codex])
  let launches = await server.commands.compactMap { command -> FirstMessage? in
    if case .firstMessage(let message) = command { return message }
    return nil
  }
  #expect(launches.map(\.modelSelection) == [codex, claude, claude])
  #expect(launches.dropFirst().first?.commandId == launches.last?.commandId)
  #expect(Set(launches.map(\.threadId)).count == 2)
  #expect(launches.allSatisfy { $0.workspaceStrategy.baseRef == "main" })
}

@Test func newChatCheckoutFileImportsSavedScriptFields() throws {
  let file = """
    {"scripts":[{"name":" Check trail-map ","command":" swift test ","icon":"test",
      "runOnWorktreeCreate":true,"async":false,"stopOnSettle":true}]}
    """
  let script = try #require(try decodeDraftCheckoutScripts(file).first)
  #expect(script.name == "Check trail-map")
  #expect(script.command == "swift test")
  #expect(script.icon == "test")
  #expect(script.runOnWorktreeCreate)
  #expect(script.async == false)
  #expect(script.stopOnSettle == true)
}

@Test @MainActor func newChatProjectAndCloneShowTheirExactDestinationsAndSource() throws {
  let project = Project(id: "trail-map", name: "trail-map", path: "/sample/trail-map")
  let dialog = DraftProjectDialog(style: Style(Preferences()), actions: .init(
    root: { "/sample" }, create: { _ in (project, nil) }, clone: { _, _, _ in project },
    pick: { _, _ in }), root: "/sample")
  func labels(in view: NSView) -> [String] {
    let own = (view as? NSTextField)?.stringValue ?? (view as? OverlayAction)?.row.title.stringValue
    return [own].compactMap { $0 } + view.subviews.flatMap { labels(in: $0) }
  }
  dialog.open(.newProject, input: "Trail Map")
  dialog.layout()
  #expect(labels(in: dialog).contains("Create “Trail Map”"))
  #expect(labels(in: dialog).contains("/sample/trail-map"))
  dialog.open(.repository, input: "sample/field-notes")
  dialog.runPrimary()
  dialog.layout()
  #expect(labels(in: dialog).contains("Repository"))
  #expect(labels(in: dialog).contains("sample/field-notes"))
  #expect(labels(in: dialog).contains("https://github.com/sample/field-notes.git"))
}

@Test @MainActor func newChatHidesDisabledArrowWhileSubmittingOrWaitingForAttachments() throws {
  let workspace = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
  workspace.newChat("trail-map")
  let chat = try #require(workspace.focused)
  #expect(!chat.draftSendArrow.isHidden)
  chat.draft.sending = true
  chat.refresh()
  #expect(chat.draftSendArrow.isHidden)
  #expect(!chat.draftSendSpinner.isHidden)
  chat.draft.sending = false
  chat.draft.heldAttachmentSend = (chat.id, nil, .immediate, nil)
  chat.refresh()
  #expect(chat.draftSendArrow.isHidden)
  chat.draft.heldAttachmentSend = nil
  chat.refresh()
  #expect(!chat.draftSendArrow.isHidden)
  #expect(chat.draftSendSpinner.isHidden)
}

extension DraftServerProbe: DraftWorktreeSettingsReader {
  func draftWorktreesStartFromOrigin(project: String?) async throws -> Bool {
    project == "trail-map"
  }
}

@Test @MainActor func newChatWorktreesUseProjectDefaultsAndRespectAnExplicitOverride() async throws {
  let server = DraftServerProbe(FixtureServer())
  let workspace = Workspace(server, Preferences(), Tabs(), live: false)
  let trail = Project(id: "trail-map", name: "trail-map", path: "/sample/trail-map")
  let notes = Project(id: "field-notes", name: "field-notes", path: "/sample/field-notes")
  workspace.update(.init(projects: [trail, notes]))
  for (project, expected) in [(trail, true), (notes, false)] {
    workspace.newChat(project.id)
    let chat = try #require(workspace.focused)
    chat.draft.selection = .init(instanceId: "codex", model: "gpt-5.4")
    let row = try #require(chat.draftCheckoutMenu().items.first { $0.title == "New folder copy" } as? ChatMenuItem)
    row.invokeChatAction()
    let task = try #require(chat.draftWorktreeDefaultTask)
    #expect(try await task.value == expected)
    if !expected { chat.setDraftStartFromRemote(true) }
    let choices = try #require(chat.draft.newChat)
    try await chat.sendFirstMessage(choices, text: "Read field-notes", attachments: [])
  }
  let messages = await server.commands.compactMap { command -> FirstMessage? in
    if case .firstMessage(let message) = command { return message }
    return nil
  }
  #expect(messages.map(\.projectId) == [trail.id, notes.id])
  for sent in messages {
    let wire = try JSONDecoder().decode([String: StringOrBool].self, from: JSONEncoder().encode(sent.workspaceStrategy))
    #expect(wire["startFromOrigin"] == .flag(true))
  }
}

@Test @MainActor func newChatPermissionsFollowTheProviderChosenInTheOpenPicker() async throws {
  let server = DraftServerProbe(FixtureServer())
  let workspace = Workspace(server, Preferences(), Tabs(), live: false)
  workspace.newChat("trail-map")
  let chat = try #require(workspace.focused)
  let providers = try JSONDecoder().decode([Provider].self, from: Data("""
    [
      {"instanceId":"codex","driver":"codex","status":"ready","supportedRuntimeModes":["auto","full-access"],
       "models":[{"slug":"gpt-5.4","name":"GPT-5.4"}]},
      {"instanceId":"claude","driver":"claudeAgent","status":"ready","supportedRuntimeModes":["approval-required","auto-accept-edits"],
       "models":[{"slug":"opus","name":"Opus"}]}
    ]
    """.utf8))
  chat.configureModels(providers, .init(instanceId: "codex", model: "gpt-5.4"))
  let picker = chat.modelPicker()
  func modes() -> [String] { chat.availableDraftPermissions.map { NewChatChoices.permissionNames[$0] } }
  #expect(chat.permission.title == "Full access")
  #expect(modes() == ["Auto", "Full access"])
  picker.choose(.init(instanceId: "claude", model: "opus"))
  #expect(modes() == ["Supervised", "Auto-accept edits"])
  chat.selectDraftPermission(3)
  #expect(chat.permission.title == "Supervised")
  let section = chat.makeDraftPermissions()
  func findButton(in view: NSView) -> NSButton? {
    if let button = view as? NSButton, button.accessibilityLabel() == "Auto-accept edits" { return button }
    return view.subviews.lazy.compactMap { findButton(in: $0) }.first
  }
  let chosen = try #require(findButton(in: section))
  chosen.performClick(nil)
  #expect(chat.permission.title == "Auto-accept edits")
  let choices = try #require(chat.draft.newChat)
  try await chat.sendFirstMessage(choices, text: "Read trail-map", attachments: [])
  let sent = await server.commands.compactMap { command -> FirstMessage? in
    if case .firstMessage(let message) = command { return message }
    return nil
  }
  #expect(sent.map(\.runtimeMode) == ["auto-accept-edits"])
  #expect(workspace.p.lastDraftPermission == "auto-accept-edits")
}

@Test @MainActor func newChatLocalFolderCreatesOnTheHostAndKeepsTheDraft() async throws {
  let server = DraftServerProbe(FixtureServer())
  let workspace = Workspace(server, Preferences(), Tabs(), live: false)
  workspace.permissions = ["orchestration:operate"]
  workspace.newChat()
  let chat = try #require(workspace.focused)
  chat.replaceComposerPrompt("Read field-notes")
  let folders = ServerFolders(parentPath: "/sample",
    entries: [.init(name: "trail-map", fullPath: "/sample/trail-map")])
  #expect(folders.projectFolder(for: "/sample/field-notes", allowCreation: false) == nil)
  #expect(folders.projectFolder(for: "/sample/trail-map", allowCreation: true)?.creates == false)
  let target = try #require(folders.projectFolder(for: "~/field-notes", allowCreation: true))
  #expect(target.creates)
  await workspace.registerDraftFolder(target.path, for: chat)
  let commands = await server.commands
  guard case .newProject(_, let title, let path, _, let createRoot) = commands.first else {
    Issue.record("Expected a server project registration")
    return
  }
  #expect(title == "field-notes")
  #expect(path == "/sample/field-notes")
  #expect(createRoot == true)
  #expect(chat.draft.text == "Read field-notes")
}

@Test @MainActor func newChatSpeedShowsEverySelectableChoiceWithItsWireValue() throws {
  let fast = try JSONDecoder().decode(Provider.Option.self, from: Data("""
    {"id":"fastMode","label":"Response speed","type":"boolean","currentValue":true}
    """.utf8))
  #expect(fast.pickerValues.map(\.label) == ["Standard", "Fast"])
  #expect(fast.pickerValues.map(\.value) == [.toggle(false), .toggle(true)])
  let tiers = try JSONDecoder().decode(Provider.Option.self, from: Data("""
    {"id":"serviceTier","label":"Response speed","type":"select","promptInjectedValues":["manual"],
      "options":[{"id":"default","label":"Standard"},{"id":"priority","label":"Fast"},
        {"id":"ultrafast","label":"Ultrafast"},{"id":"manual","label":"Manual"}]}
    """.utf8))
  #expect(tiers.pickerValues.map(\.value) == [
    .choice("default"), .choice("priority"), .choice("ultrafast"),
  ])
}

@Test @MainActor func newChatCloneResolvesRelativePathAndStaysOpenUntilItIsDone() async throws {
  let project = Project(id: "field-notes", name: "field-notes", path: "/sample/trail-map/examples")
  let resume = AsyncStream<Void>.makeStream()
  let started = AsyncStream<Void>.makeStream()
  var destination: String?
  var dismissed = false
  var picked = false
  let dialog = DraftProjectDialog(style: Style(Preferences()), actions: .init(
    root: { "/sample" }, create: { _ in (project, nil) },
    clone: { _, path, dialog in
      destination = path
      dialog.cloneStarted {}
      started.continuation.yield(())
      var iterator = resume.stream.makeAsyncIterator()
      _ = await iterator.next()
      return project
    }, pick: { _, _ in picked = true }, activeProjectPath: "/sample/trail-map"
  ), root: "/sample")
  dialog.dismiss = { dismissed = true }
  dialog.open(.destination("https://github.com/sample/field-notes.git"), input: "./examples")
  let task = try #require(dialog.runPrimary())
  var iterator = started.stream.makeAsyncIterator()
  _ = await iterator.next()
  #expect(destination == project.path)
  #expect(!dismissed && !picked)
  resume.continuation.yield(())
  await task.value
  #expect(dismissed && picked)
}

@Test @MainActor func newChatMovesUntypedDraftWithItsSelectedModelAndPermission() throws {
  let project = Project(id: "trail-map", name: "trail-map", path: "/sample/trail-map")
  let target = Project(id: "field-notes", name: "field-notes", path: "/sample/field-notes")
  let workspace = try twoComputers([project], [target]).workspace
  workspace.newChat(project.id)
  let source = try #require(workspace.focused)
  let selection = FoxModel(instanceId: "codex", model: "gpt-5.4",
    options: [.init("effort", .choice("high"))])
  source.draft.selection = selection
  source.draft.newChat?.permission = "approval-required"
  source.moveComposer(to: "desk", matching: target.marked("desk"), exact: true)
  let moved = try #require(workspace.focused)
  #expect(moved.id == ComputerID.join("desk", source.id))
  #expect(moved.draft.selection == selection)
  #expect(moved.draft.newChat?.permission == "approval-required")
  #expect(moved.draft.newChat?.projectID == ComputerID.join("desk", target.id))
}

@Test @MainActor func newChatPinShortcutActsOnHighlightedProject() throws {
  let rows = [
    DraftProjectRow(id: "trail-map", title: "trail-map", path: "/sample/trail-map", computer: "Mac", pinned: false),
    DraftProjectRow(id: "field-notes", title: "field-notes", path: "/sample/field-notes", computer: "Mac", pinned: false),
  ]
  var pinned = ""
  let picker = DraftProjectPicker(Style(Preferences()), rows: rows, selected: rows[0].id,
    select: { _ in }, pin: { pinned = $0.id; return true }, create: { _ in }, open: {}, scratch: nil)
  picker.search("")
  let text = NSTextView()
  _ = picker.control(picker.query, textView: text, doCommandBy: #selector(NSResponder.moveDown(_:)))
  let shortcut = try #require(NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: [.option],
    timestamp: 0, windowNumber: 0, context: nil, characters: "π", charactersIgnoringModifiers: "p",
    isARepeat: false, keyCode: 35))
  #expect(picker.handleProjectShortcut(shortcut))
  #expect(pinned == "field-notes")
}

@Test @MainActor func newChatPreviousWorktreeComesFromMostRecentChatInProject() throws {
  let workspace = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
  let project = Project(id: "trail-map", name: "trail-map", path: "/sample/trail-map")
  workspace.update(.init(projects: [project], chats: [
    .init(id: "recent", projectID: project.id, title: "field-notes", status: .idle, updatedAt: .now,
      branch: nil, worktreePath: "/sample/worktrees/field-notes"),
    .init(id: "unrelated", projectID: "field-notes", title: "trail-map", status: .idle, updatedAt: .distantFuture,
      branch: "unrelated", worktreePath: "/sample/worktrees/unrelated"),
  ]))
  workspace.newChat(project.id)
  let chat = try #require(workspace.focused)
  chat.draftBranches = .ready([.init(name: "unrelated", current: false, worktreePath: "/sample/worktrees/unrelated")])
  let action = try #require(chat.draftCheckoutMenu().item(withTitle: "Previous folder copy") as? ChatMenuItem)
  action.invokeChatAction()
  #expect(chat.draft.newChat?.worktreePath == "/sample/worktrees/field-notes")
  #expect(chat.draft.newChat?.worktree == true)
  #expect(chat.draft.newChat?.branch == nil)
}

@Test @MainActor func newChatPlainFolderKeepsItsMachineChoice() throws {
  let workspace = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
  let project = Project(id: "trail-map", name: "trail-map", path: "/sample/trail-map")
  workspace.update(.init(projects: [project]))
  workspace.serverInfo = .init(name: "Sample Mac", version: "2", environmentID: "sample-mac")
  workspace.draftMachines = [
    .init(environmentId: "sample-mac", label: "Sample Mac", access: "full", status: "connected"),
    .init(environmentId: "sample-linux", label: "Sample Linux", access: "full", status: "connected"),
  ]
  workspace.newChat(project.id)
  let chat = try #require(workspace.focused)
  chat.draftCheckoutIsRepo = false
  chat.refreshDraftControls()
  #expect(chat.checkout.isHidden)
  #expect(chat.branch.isHidden)
  #expect(!chat.draftMachineButton.isHidden)
  #expect(chat.draftMachineButton.title == "Sample Mac")
  #expect(chat.draftMachineMenu()?.item(withTitle: "Sample Linux") != nil)
  #expect(chat.draftCheckoutMenu().item(withTitle: "New folder copy") == nil)
}

@Test @MainActor func newChatRaceUsesTheFirstPromptAndCreatesTheLead() async throws {
  let workspace = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
  let project = Project(id: "trail-map", name: "trail-map", path: "/sample/trail-map")
  workspace.update(.init(projects: [project]))
  workspace.permissions = ["orchestration:operate", "source-control:write"]
  workspace.newChat(project.id)
  let chat = try #require(workspace.focused)
  chat.draft.selection = FoxModel(instanceId: "codex", model: "gpt-5.4")
  chat.draft.newChat?.raceAgents = [
    .init(instanceId: "codex", model: "gpt-5.4", effort: .init(id: "effort", value: "high", label: "High")),
    .init(instanceId: "claude", model: "opus"),
  ]
  #expect(chat.composerToolsMenu().item(withTitle: "Race this task (2)") != nil)
  let choices = try #require(chat.draft.newChat)
  var launch: DraftRaceLaunch?
  try await chat.sendFirstMessage(choices, text: "Map the trail.", attachments: [], sendRace: { launch = $0 })
  let sent = try #require(launch)
  #expect(sent.leadThreadId == chat.id)
  #expect(sent.createThread.projectId == project.id)
  #expect(sent.messageId == choices.messageID)
  #expect(sent.task == "Map the trail.")
  #expect(sent.agents == choices.raceAgents)
  #expect(chat.draft.launched)
  #expect(chat.draft.newChat == nil)
}

@Test @MainActor func newChatRaceCarriesTheTerminalSelection() async throws {
  let workspace = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
  let project = Project(id: "trail-map", name: "trail-map", path: "/sample/trail-map")
  workspace.update(.init(projects: [project]))
  workspace.permissions = ["orchestration:operate", "source-control:write"]
  workspace.newChat(project.id)
  let chat = try #require(workspace.focused)
  chat.draft.selection = FoxModel(instanceId: "codex", model: "gpt-5.4")
  chat.draft.newChat?.raceAgents = [
    .init(instanceId: "codex", model: "gpt-5.4"), .init(instanceId: "claude", model: "opus"),
  ]
  let context = try #require(TerminalMessageContext([
    .init(terminalID: "one", title: "Build", lines: 4...5, text: "error: missing route\n```"),
  ]))
  var launch: DraftRaceLaunch?
  try await chat.sendFirstMessage(try #require(chat.draft.newChat), text: context.referencing(in: "Fix this."),
    attachments: [], context: context, sendRace: { launch = $0 })
  #expect(launch?.task == """
    Fix this. [Build lines 4-5]

    Build lines 4-5:
    ````
    error: missing route
    ```
    ````
    """)
  #expect(chat.draft.launched)
}

@Test @MainActor func newChatNarrowModelPickerHandlesSearchAndEffortKeys() throws {
  let workspace = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
  let project = Project(id: "trail-map", name: "trail-map", path: "/sample/trail-map")
  workspace.update(.init(projects: [project]))
  workspace.newChat(project.id)
  let chat = try #require(workspace.focused)
  let providers = try JSONDecoder().decode([Provider].self, from: Data("""
    [{"instanceId":"codex","driver":"codex","status":"ready","models":[
      {"slug":"gpt-5.4","name":"GPT-5.4"},
      {"slug":"gpt-5.4-mini","name":"GPT-5.4 mini","capabilities":{"optionDescriptors":[
        {"id":"effort","label":"Reasoning","type":"select","role":"reasoning","currentValue":"low",
          "options":[{"id":"low","label":"Low"},{"id":"high","label":"High"}]}
      ]}}
    ]}]
    """.utf8))
  let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 500, height: 600),
    styleMask: [.borderless], backing: .buffered, defer: true)
  window.isReleasedWhenClosed = false
  defer { window.close() }
  window.contentView = workspace
  workspace.frame.size = NSSize(width: 500, height: 600)
  chat.configureModels(providers, .init(instanceId: "codex", model: "gpt-5.4"))
  workspace.layoutSubtreeIfNeeded()
  chat.showModelMenu()
  let menu = try #require(chat.modelPopover)
  menu.layoutSubtreeIfNeeded()
  #expect(menu.bounds.insetBy(dx: 8, dy: 8).contains(menu.panelFrame))
  func searchField(in view: NSView) -> NSTextField? {
    if let field = view as? NSTextField, field.accessibilityLabel() == "Search models" { return field }
    return view.subviews.lazy.compactMap { searchField(in: $0) }.first
  }
  let field = try #require(searchField(in: menu))
  let delegate = try #require(field.delegate)
  let editor = NSTextView()
  editor.string = "gpt-5.4"
  editor.setSelectedRange(NSRange(location: 7, length: 0))
  field.stringValue = editor.string
  delegate.controlTextDidChange?(Notification(name: NSControl.textDidChangeNotification, object: field))
  #expect(delegate.control?(field, textView: editor, doCommandBy: #selector(NSResponder.moveDown(_:))) == true)
  #expect(delegate.control?(field, textView: editor, doCommandBy: #selector(NSResponder.moveDown(_:))) == true)
  #expect(delegate.control?(field, textView: editor, doCommandBy: #selector(NSResponder.insertNewline(_:))) == true)
  #expect(chat.draft.selection?.model == "gpt-5.4-mini")
  #expect(chat.modelPopover?.isShown == false)
  #expect(chat.applyModelShortcut(.next))
  #expect(chat.draft.selection?.options == [.init("effort", .choice("high"))])
}

@Test @MainActor func newChatLongProjectTitleAndNarrowExistingActionFit() throws {
  let workspace = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
  let name = "trail-map and field-notes for the northern route"
  let project = Project(id: "trail-map", name: name, path: "/sample/trail-map")
  workspace.update(.init(projects: [project]))
  workspace.frame.size = NSSize(width: 1440, height: 900)
  workspace.newChat(project.id)
  workspace.layoutSubtreeIfNeeded()
  let chat = try #require(workspace.focused)
  chat.layout()
  #expect(chat.heroProject.frame.width > 290)
  #expect(chat.heroProject.toolTip == name)

  let dialog = DraftProjectDialog(style: Style(Preferences()), actions: .init(
    root: { "/sample" }, create: { _ in (project, nil) }, clone: { _, _, _ in project },
    pick: { _, _ in }), root: "/sample")
  dialog.frame.size = NSSize(width: 500, height: 600)
  dialog.layoutSubtreeIfNeeded()
  let row = try #require(pageViews(dialog).compactMap { $0 as? OverlayAction }.first)
  #expect(row.row.title.stringValue == "Open a folder…")
  #expect(row.row.title.frame.width >= row.row.title.intrinsicContentSize.width)
}

@Test @MainActor func newChatPickerKeepsEverySelectedModelWhenOneChanges() throws {
  let workspace = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
  workspace.serverInfo = .init(name: "Sample Mac", version: "2", requiredWorktreeBootstrap: true)
  workspace.newChat("trail-map")
  let chat = try #require(workspace.focused)
  let providers = try JSONDecoder().decode([Provider].self, from: Data("""
    [{"instanceId":"codex","driver":"codex","status":"ready","models":[
      {"slug":"gpt-5.4","name":"GPT-5.4","capabilities":{"optionDescriptors":[
        {"id":"effort","label":"Reasoning","type":"select","role":"reasoning","currentValue":"low",
          "options":[{"id":"low","label":"Low"},{"id":"high","label":"High"}]}]}},
      {"slug":"gpt-5.4-mini","name":"GPT-5.4 mini"}
    ]}]
    """.utf8))
  let first = FoxModel(instanceId: "codex", model: "gpt-5.4")
  let second = FoxModel(instanceId: "codex", model: "gpt-5.4-mini")
  #expect(ComposerModelPicker.toggling(second, in: [first]) == [first, second])
  #expect(ComposerModelPicker.toggling(second, in: [first, second]) == [first])
  #expect(ComposerModelPicker.toggling(first, in: [first]) == [first])
  chat.configureModels(providers, first)
  let choose = try #require(chat.modelPicker().chooseSeveral)
  choose([first, second])
  #expect(chat.modelControl.accessibilityValue() as? String == "GPT-5.4, 5.4 mini")
  #expect(chat.applyModelShortcut(.next))
  #expect(chat.draft.newChat?.selectedModels == [first.setting("effort", to: .choice("high")), second])
  chat.modelPicker().choose(second)
  #expect(chat.draft.newChat?.selectedModels == nil)
  #expect(chat.draft.selection == second)
  #expect(chat.modelPicker(multiple: ModelPickerMultiple([first])).chooseSeveral == nil)
}

@Test @MainActor func composerModeShortcutRunsPermissionControl() throws {
  let workspace = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
  workspace.newChat("trail-map")
  let chat = try #require(workspace.focused)
  var opened = false
  chat.permission.run = { opened = true }
  chat.permission.isEnabled = true
  #expect(chat.runComposerKeyboardCommand("composer.mode"))
  #expect(opened)
  chat.permission.isEnabled = false
  opened = false
  #expect(!chat.runComposerKeyboardCommand("composer.mode"))
  #expect(!opened)
}

@Test @MainActor func queuedComposerNamesTheChoiceToRunBeforeUpdating() throws {
  let preferences = Preferences()
  let chat = Conversation("chat", Draft(preferences), preferences, FixtureServer(), live: false)
  let longPrompt = String(repeating: "Review every folder. ", count: 25)
  var waiting = ChatMessage.outgoing(id: "one", text: longPrompt, attachments: [])
  waiting.runID = "run-one"
  waiting.state = .queued
  waiting.queue = QueuedTurn(waitsForUpdate: true)
  var ready = ChatMessage.outgoing(id: "two", text: "Open the index", attachments: [])
  ready.runID = "run-two"
  ready.state = .queued
  let runBeforeUpdating = NativeStrings.text("Run now, update later")
  let sendNow = NativeStrings.text("Send now")
  #expect(chat.queueControlMenu(for: waiting).items.first?.title == runBeforeUpdating)
  #expect(chat.queueControlMenu(for: ready).items.first?.title == sendNow)
  chat.queuedComposerItems = [waiting, ready]
  chat.queueList.update()
  chat.taskProgressLine.show(nil, queue: chat.queueList)
  chat.taskProgressLine.reveal()
  chat.queueList.update()
  let labels = chat.queueList.subviews.compactMap { $0 as? QueueRow }.compactMap {
    ($0.trailing.first?.0 as? ActionButton)?.accessibilityLabel()
  }
  #expect(labels == [runBeforeUpdating, sendNow])
  let firstRow = try #require(chat.queueList.subviews.compactMap { $0 as? QueueRow }.first)
  let waitingStatus = NativeStrings.text("Runs after the update")
  #expect(firstRow.label?.stringValue.hasPrefix(waitingStatus) == true)
  waiting.queue?.held = true
  #expect(chat.queueControlMenu(for: waiting).items.first?.title == sendNow)
}

@Test @MainActor func compactOfferHonorsTheReportedCacheLifetime() throws {
  let preferences = Preferences()
  let chat = Conversation("chat", Draft(preferences), preferences, FixtureServer(), live: false)
  let provider = try JSONDecoder().decode(Provider.self, from: Data("""
    {"status":"ready","instanceId":"claude","driver":"claudeAgent","models":[{"slug":"sonnet","name":"Sonnet"}]}
    """.utf8))
  chat.configureModels([provider], FoxModel(instanceId: "claude", model: "sonnet"))
  chat.contextUsage = try JSONDecoder().decode(ComposerContextUsage.self, from: Data("""
    {"usedTokens":238000,"promptCacheTtlMs":300000}
    """.utf8))
  chat.contextUsage?.updatedAt = Date().addingTimeInterval(-600)
  #expect(chat.compactOffer == 238000)
  chat.contextUsage?.updatedAt = Date().addingTimeInterval(-60)
  #expect(chat.compactOffer == nil)
  chat.contextUsage = ComposerContextUsage(usedTokens: 238000, updatedAt: Date().addingTimeInterval(-600))
  #expect(chat.compactOffer == nil)
  chat.contextUsage?.updatedAt = Date().addingTimeInterval(-4800)
  #expect(chat.compactOffer == 238000)
  chat.contextUsage = try JSONDecoder().decode(ComposerContextUsage.self, from: Data("""
    {"usedTokens":238000,"providerInstanceId":"retired"}
    """.utf8))
  chat.contextUsage?.updatedAt = Date().addingTimeInterval(-4800)
  #expect(chat.compactOffer == nil)
}

@Test(arguments: [false, true]) @MainActor func retryUploadNamesTheAttachmentAndCause(image: Bool) async throws {
  let preferences = Preferences()
  let chat = Conversation("chat", Draft(preferences), preferences, FixtureServer(), live: false)
  let file = image ? Attachment(name: "route.png", bytes: LookFixture.picture) : Attachment(name: "route.txt", text: "North")
  chat.draft.files = [file]
  let cause = FoxClientError.rejected("There is no room for this file.")
  do {
    _ = try await chat.uploadComposerFile(0) { _ in throw cause }
    Issue.record("The artificial upload should fail.")
  } catch {}
  chat.refresh()
  let document = try #require(chat.files.documentView)
  let title = NativeStrings.text(image ? "Retry image upload" : "Retry upload")
  let button = try #require(lookViews(document).compactMap { $0 as? ActionButton }.first { $0.accessibilityLabel() == title })
  #expect(button.toolTip?.contains(file.name) == true)
  #expect(button.toolTip?.contains(cause.localizedDescription) == true)
}

@Test @MainActor func theUnsavedImageWarningBelongsToTheImage() throws {
  let workspace = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
  let project = Project(id: "trail", name: "Trail", path: "/sample/trail")
  workspace.update(.init(projects: [project]))
  workspace.newChat(project.id)
  let chat = try #require(workspace.focused)
  chat.draft.files = [Attachment(name: "route.png", bytes: LookFixture.picture), Attachment(name: "route.txt", text: "North")]
  chat.refresh()
  let document = try #require(chat.files.documentView)
  let previews = lookViews(document).compactMap { $0 as? PreviewButton }
  let image = try #require(previews.first { $0.pictureName == "route.png" })
  let file = try #require(previews.first { $0.pictureName == "route.txt" })
  let warning = NativeStrings.text("This image may not be saved with the draft.")
  #expect(image.accessibilityHelp() == warning)
  #expect(file.accessibilityHelp() != warning)
}

@Test @MainActor func eachStashRowOffersItsOwnDeleteAction() throws {
  let workspace = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
  workspace.newChat("trail")
  let chat = try #require(workspace.focused)
  let first = StashedPrompt(text: "Read the map", files: [], fresh: false)
  let second = StashedPrompt(text: "Review the notes", files: [], fresh: false)
  workspace.composerStash = [first, second]
  let menu = chat.stashMenu()
  let index = try #require(menu.items.firstIndex { $0.title == first.title })
  let delete = try #require(menu.item(at: index + 1) as? ChatMenuItem)
  #expect(delete.isAlternate)
  #expect(delete.keyEquivalentModifierMask == [.option])
  if delete.isAlternate { delete.invokeChatAction() }
  #expect(workspace.composerStash.map(\.id) == [second.id])
}
