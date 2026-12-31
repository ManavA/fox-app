import AppKit
import CryptoKit
import FoxTerm
import Testing

@testable import FoxKit
@testable import FoxMac

@Test @MainActor func pendingFirstMessageKeepsFrozenPromptAndStash() throws {
  let workspace = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
  workspace.newChat("project")
  let chat = try #require(workspace.focused)
  chat.replaceComposerPrompt("Frozen first prompt")
  chat.draft.pendingFirstMessage = FirstMessage(commandID: "command", chat: chat.id, project: "project",
    model: .init(instanceId: "codex", model: "fixture"), permission: "full-access",
    workspace: .init(worktree: false, branch: nil), messageID: "message", text: chat.draft.text, attachments: [])
  let file = Attachment(name: "notes.txt", text: "Keep this file")
  let stash = StashedPrompt(text: "Different prompt", files: [file], fresh: false)
  workspace.composerStash = [stash]
  chat.restoreStash(stash.id)
  chat.stashPrompt()
  #expect(!chat.append([file]))
  chat.refresh()
  #expect(chat.draft.text == "Frozen first prompt")
  #expect(chat.draft.files.isEmpty)
  #expect(workspace.composerStash == [stash])
  #expect(chat.draftRetry.title == "Retry first message")
  #expect(chat.draftRetry.toolTip == "Frozen first prompt")
}

@Test @MainActor func linkedChatReusesPeerDraftAfterWindowClose() throws {
  NSApplication.shared.setActivationPolicy(.prohibited)
  let suite = "FoxNativeReviewTests." + UUID().uuidString
  let defaults = try #require(UserDefaults(suiteName: suite))
  defer { defaults.removePersistentDomain(forName: suite) }
  let local = Destination(base: try #require(URL(string: "https://local.example")), environmentID: "local", local: false)
  let peer = Destination(base: try #require(URL(string: "https://peer.example")), environmentID: "peer", local: false)
  let root = Application(server: FixtureServer(), live: false, destination: local, defaults: defaults)
  let key = SymmetricKey(size: .bits256)
  let child = Application(server: FixtureServer(), live: false, destination: peer, workspaceKey: key, defaults: defaults)
  child.composerHome = root
  root.composerPeers[peer.environmentID] = child
  let project = Project(id: "project", name: "Fixture", path: "/fixture")
  let row = Chat(id: "chat", projectID: project.id, title: "Linked", status: .idle, updatedAt: .now)
  root.workspace.p.sideThreadOpenTarget = .main
  root.workspace.openChatLink(.chat(row.id, environment: peer.environmentID), in: "source")
  let chat = try #require(child.workspace.focused)
  chat.replaceComposerPrompt("Keep the linked draft")
  child.workspace.p.language = "fr"
  child.windowWillClose(Notification(name: NSWindow.willCloseNotification, object: child.main))
  root.workspace.openChatLink(.chat(row.id, environment: peer.environmentID), in: "source")
  #expect(root.composerPeers[peer.environmentID] === child)
  #expect(child.workspace.focused?.draft.text == "Keep the linked draft")
  let saved = try SavedWorkspace.open(try #require(defaults.data(forKey: peer.key)), using: key)
  #expect(saved.drafts[row.id]?.text == "Keep the linked draft")
  let preferences = try Preferences.decodeSaved(try #require(defaults.data(forKey: "appearance")))
  #expect(preferences.language == "fr")
  child.applyPairedShell(.init(projects: [project], chats: [row]))
  #expect(child.workspace.focused?.draft.text == "Keep the linked draft")
}

@Test @MainActor func queuedEditRoundTripPreservesBothPrompts() throws {
  let server = FixtureServer()
  let workspace = Workspace(server, Preferences(), Tabs(), live: false)
  let chat = workspace.conversation("chat")
  let queued = ChatMessage(id: "queued", role: .user, text: "Before", createdAt: .now,
    runID: "run", state: .queued)
  chat.online = true
  chat.replaceComposerPrompt("Ordinary unsent draft")
  chat.beginQueueEdit(queued)
  chat.replaceComposerPrompt("Unsent queued revision")
  let data = try JSONEncoder().encode(SavedWorkspace(workspace))
  let saved = try JSONDecoder().decode(SavedWorkspace.self, from: data)
  for stillQueued in [true, false] {
    let reopened = Workspace(server, Preferences(), Tabs(), live: false)
    saved.restore(reopened)
    let composer = reopened.conversation("chat")
    #expect(composer.draft.text == "Ordinary unsent draft")
    composer.acceptChatUpdate(.snapshot(stillQueued ? [queued] : []))
    if stillQueued {
      #expect(composer.draft.text == "Unsent queued revision")
      composer.beginQueueEdit(.init(id: "different", role: .user, text: "Next", createdAt: .now,
        runID: "second", state: .queued))
      #expect(reopened.composerStash.first?.text == "Unsent queued revision")
      composer.cancelQueueEdit()
      #expect(composer.draft.text == "Ordinary unsent draft")
    } else {
      #expect(composer.draft.queueEdit == nil)
      #expect(reopened.composerStash.first?.text == "Unsent queued revision")
    }
  }
}

@Test @MainActor func queuedEditorLocksWhileSaving() {
  let workspace = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
  let chat = workspace.conversation("chat")
  chat.online = true
  chat.beginQueueEdit(.init(id: "queued", role: .user, text: "Before", createdAt: .now,
    runID: "run", state: .queued))
  chat.draft.sending = true
  chat.refresh()
  #expect(!chat.editor.isEditable)
  chat.draft.sending = false
  chat.refresh()
  #expect(chat.editor.isEditable)
}

@Test @MainActor func detachedWindowsShareStashAndRestorePreference() throws {
  NSApplication.shared.setActivationPolicy(.prohibited)
  let root = Application(server: FixtureServer(), live: false)
  root.spawn(SavedWorkspace(root.workspace), nil)
  let child = try #require(root.children.first)
  let item = StashedPrompt(text: "Keep this", files: [.init(name: "notes.txt", text: "Keep this too")], fresh: false)
  child.workspace.composerStash.append(item)
  #expect(root.workspace.composerStash == [item])
  let restore = !root.workspace.p.restore
  child.workspace.performCommand("Reopen tabs and panes at launch")
  #expect(root.workspace.p.restore == restore)
  #expect(child.workspace.p.restore == restore)
  child.windowWillClose(Notification(name: NSWindow.willCloseNotification, object: child.main))
  #expect(SavedWorkspace(root.workspace).composerStash == [item])
}

@Test @MainActor func detachedTerminalUsesHostSettingsAndShortcutContext() throws {
  NSApplication.shared.setActivationPolicy(.prohibited)
  let root = Application(server: FixtureServer(), live: false)
  root.workspace.terminalAppearance = .init(terminalCommandMarks: false, terminalInputHighlighting: false,
    terminalHistoryLines: 900)
  root.spawn(SavedWorkspace(root.workspace), nil)
  let workspace = try #require(root.children.first?.workspace)
  let pane = Pane.terminal("chat", "terminal")
  workspace.tabs.insert(.pane(pane))
  let host = workspace.makePane(pane)
  let terminal = try #require(host.content as? TerminalView)
  #expect(terminal.historyLines == 900)
  #expect(!terminal.commandMarks)
  #expect(!terminal.highlightInput)
  #expect(workspace.keybindingContext["isDesktop"] == true)
  #expect(workspace.keybindingContext["terminalOpen"] == true)
  #expect(workspace.keybindingContext["previewOpen"] == false)
}

@Test @MainActor func zenTextDeltaKeepsUnchangedRunGroups() {
  let transcript = Transcript(Style(Preferences()))
  transcript.setToolCallVisibility(.zen)
  let rows = (0..<200).map { index in
    ChatMessage(id: "answer-\(index)", role: .assistant, text: "First text", createdAt: .now,
      streaming: index == 199, runID: "run-\(index)")
  }
  transcript.accept(.snapshot(rows))
  let before = transcript.groupsUpdated
  var last = rows[199]
  last.text += " more"
  transcript.accept(.upsert(last))
  transcript.flush()
  #expect(transcript.groupsUpdated == before)
  last.streaming = false
  transcript.accept(.upsert(last))
  transcript.flush()
  #expect(transcript.groupsUpdated == before + 1)
  #expect(transcript.items.last?.text == "First text more")
}

#if !FOX_STORE
  @Test @MainActor func migratedDraftRestoresSavedImageAndFileReference() throws {
    NSApplication.shared.setActivationPolicy(.prohibited)
    let handoff = DesktopHandoff(settings: nil, storage: ["t3code:composer-drafts:v1": """
      {"state":{"draftsByThreadKey":{
        "local:pdf":{"prompt":"","files":[
          {"id":"file","name":"notes.pdf","mimeType":"application/pdf","sizeBytes":120,"attachmentId":"uploaded","environmentId":"local"}]},
        "unsent":{"prompt":"Keep this","attachments":[{"name":"image.png","dataUrl":"data:image/png;base64,AQID"}]}},
        "draftThreadsByThreadKey":{"unsent":{"environmentId":"local"}}}}
      """])
    let drafts = handoff.drafts(for: "local")
    #expect(drafts.complete)
    #expect(drafts.threads["pdf"]?.files.first?.legacyFile?.upload?.id == "uploaded")
    let app = Application(server: FixtureServer(), live: false)
    app.workspace.recoveredDrafts = drafts.unsent
    app.restoreRecoveredDraft(at: 0)
    let draft = try #require(app.workspace.focused?.draft)
    #expect(draft.text == "Keep this")
    #expect(draft.files.first?.bytes == Data([1, 2, 3]))
    #expect(app.workspace.recoveredDrafts.isEmpty)
    let malformed = DesktopHandoff(settings: nil, storage: ["t3code:composer-drafts:v1": "{"])
    #expect(!malformed.drafts(for: "local").complete)
  }

  @Test func desktopClientSettingsFileTakesPrecedenceWithoutChromium() throws {
    let root = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    let state = root.appending(path: "profile/userdata")
    try FileManager.default.createDirectory(at: state, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: root) }
    try Data("""
      {"settings":{"language":"fr","confirmTerminalClose":false,"onboardingCompletedAt":"2026-03-01T00:00:00Z"}}
      """.utf8).write(to: state.appending(path: "client-settings.json"))
    let data = try #require(DesktopHandoff.loadClientSettings(["HOME": root.path, "T3CODE_HOME": "~/profile"]))
    for storage in [nil, ["t3code:client-settings:v1": "{\"language\":\"de\",\"confirmTerminalClose\":true}"]] {
      let handoff = DesktopHandoff(settings: nil, storage: storage, clientSettings: data)
      #expect(handoff.preferences(Preferences()).language == "fr")
      #expect(handoff.preferences(Preferences()).confirmTerminalClose == false)
      #expect(handoff.completedOnboarding)
    }
  }
#endif

@Test @MainActor func quickTerminalExitInvalidatesOnlyItsOwnCachedTerminal() async throws {
  let server = FixtureServer()
  let controller = QuickTerminal()
  let workspace = Workspace(server, Preferences(), Tabs(), live: false)
  workspace.update(.init(projects: [.init(id: "project", name: "Field notes", path: "/sample/field-notes")]))
  controller.open(from: workspace, showWindow: false)
  await controller.opening?.value
  let terminal = try #require(controller.terminal)
  terminal.onExit?(0)
  #expect(controller.terminal == nil)
  controller.open(from: workspace, showWindow: false)
  await controller.opening?.value
  let replacement = try #require(controller.terminal)
  #expect(replacement !== terminal)
  var sessions = server.terminals().makeAsyncIterator()
  let active = try await sessions.next()
  #expect(active?.first?.ref == TerminalRef(chatID: "quick-terminal", terminalID: "project"))
  #expect(active?.first?.status == "running")
  terminal.onExit?(1)
  #expect(controller.terminal === replacement)
  controller.close()
}

private actor PausedPaneClose: FoxServer {
  let fixture = FixtureServer()
  private let stream = AsyncStream.makeStream(of: TerminalRef.self)
  private var closeReply: CheckedContinuation<Void, Never>?

  nonisolated func connection() -> AsyncStream<ConnectionState> { fixture.connection() }
  nonisolated func shell() -> AsyncThrowingStream<ShellState, Error> { fixture.shell() }
  nonisolated func chat(_ id: ChatID) -> AsyncThrowingStream<ChatUpdate, Error> { fixture.chat(id) }
  func providers() async throws -> [Provider] { await fixture.providers() }
  func folders(_ partialPath: String) async throws -> [ServerFolder] { await fixture.folders(partialPath) }
  nonisolated func terminals() -> AsyncThrowingStream<[TerminalInfo], Error> { fixture.terminals() }
  nonisolated func terminal(_ ref: TerminalRef, size: TerminalSize) -> any TerminalSession {
    fixture.terminal(ref, size: size)
  }

  func send(_ command: FoxCommand) async throws {
    if case .closeTerminal(let ref) = command {
      await withCheckedContinuation {
        closeReply = $0
        stream.continuation.yield(ref)
      }
    }
  }

  func waitForRequest() async -> TerminalRef? {
    var requests = stream.stream.makeAsyncIterator()
    return await requests.next()
  }

  func reply() {
    closeReply?.resume()
    closeReply = nil
  }
}

@Test(.timeLimit(.minutes(1)))
@MainActor func terminalPaneCloseUsesSourceTabAfterSelectionChanges() async throws {
  let server = PausedPaneClose()
  let workspace = Workspace(server, Preferences(), Tabs(), live: true)
  let pane = Pane.terminal("source", "shell")
  let original = workspace.tabs.insert(.split(UUID(), false, 0.5, .pane(.chat("source")), .pane(pane)))
  let other = workspace.tabs.insert(.pane(.chat("other")))
  workspace.tabs.active = original
  workspace.permissions = ["terminal:operate"]
  workspace.terminals = try JSONDecoder().decode([TerminalInfo].self, from: Data("""
    [{"threadId":"source","terminalId":"shell","cwd":"/sample/field-notes","label":"Shell",
      "status":"running","hasRunningSubprocess":true}]
    """.utf8))
  var confirm: ((Bool) -> Void)?
  workspace.terminalCloseConfirmation = { _, reply in confirm = reply }
  workspace.requestPaneClose(pane)
  workspace.selectTab(other)
  let approve = try #require(confirm)
  approve(true)
  #expect(workspace.tabs.layouts[original]?.leaves == [.chat("source")])
  #expect(workspace.tabs.active == other)
  workspace.finishTerminalClose()
  let ref = await server.waitForRequest()
  #expect(ref == TerminalRef(chatID: "source", terminalID: "shell"))
  await server.reply()
  #expect(workspace.tabs.layouts[original]?.leaves == [.chat("source")])
  #expect(workspace.tabs.layouts[other]?.leaves == [.chat("other")])
  #expect(workspace.tabs.active == other)
}
