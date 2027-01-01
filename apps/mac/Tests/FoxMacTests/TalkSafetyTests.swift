import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

@Suite(.serialized) @MainActor struct TalkSafetyTests {
  typealias Talk = TalkOpenTests.Talk

  @Test func reopeningAQueuedEditKeepsItsFileRemovals() throws {
    let talk = try Talk()
    defer { talk.window.close() }
    let queued = TalkOpenTests.queued(["first.pdf", "second.pdf"])
    talk.chat.acceptChatUpdate(.snapshot([queued]))
    talk.chat.beginQueueEdit(queued)
    talk.chat.removeComposerFile(0)
    talk.chat.append([TalkOpenTests.file("third.txt")])
    let saved = try #require(SavedWorkspace(talk.workspace).drafts[talk.chat.id]?.queueEdit)
    talk.chat.cancelQueueEdit()
    talk.chat.draft.pendingQueueEdit = saved
    talk.chat.acceptChatUpdate(.snapshot([queued]))
    #expect(talk.chat.fileDraft.files.map(\.name) == ["second.pdf", "third.txt"])
  }

  @Test func theStashKeepsASecretReferenceOnItsOriginalComputer() throws {
    let talk = try Talk()
    defer { talk.window.close() }
    talk.chat.appendComposerSecret("SAMPLE", file: "/sample/reference")
    let text = talk.chat.draft.text
    try #require(!text.isEmpty)
    talk.chat.stashPrompt()
    talk.workspace.serverInfo = .init(name: "Other computer", version: "2", environmentID: "other-computer")
    talk.chat.takeFromStash()
    #expect(talk.chat.draft.text.isEmpty)
    try #require(talk.workspace.composerStash.first?.text == text)
    talk.workspace.serverInfo = .init(name: "Sample Mac", version: "2", environmentID: "sample-mac")
    talk.chat.takeFromStash()
    #expect(talk.chat.draft.text == text)
    #expect(talk.workspace.composerStash.isEmpty)
  }

  @Test func escapeClosesStatusOnlySuggestions() throws {
    let talk = try Talk()
    defer { talk.window.close() }
    talk.chat.suggestions.explain("Searching files…")
    #expect(talk.chat.handleEditorKey(try TalkRowTests.key(53)))
    #expect(talk.chat.suggestions.isHidden)
    talk.chat.suggestions.explain("No matches")
    #expect(talk.workspace.handleEscape())
    #expect(talk.chat.suggestions.isHidden)
  }

  @Test func aHeldSendDoesNotAnswerAQuestionThatArrives() async throws {
    let talk = try Talk()
    defer { talk.window.close() }
    talk.chat.replaceComposerPrompt("My next message")
    let complete = talk.chat.filePickerCompletion()
    talk.chat.submit()
    try #require(talk.chat.draft.heldAttachmentSend != nil)
    let question = Question(id: "one", text: "Any notes?", choices: [], allowsText: true, multiple: false, required: false)
    talk.chat.acceptChatUpdate(.snapshot([TalkOpenTests.question([question])]))
    talk.settle()
    complete([])
    try await Task.sleep(for: .milliseconds(80))
    #expect(await talk.server.sent.isEmpty)
    #expect(talk.chat.draft.text == "My next message")
  }

  @Test func anAnswerResolvedElsewhereLeavesItsUnsentDraftInTheStash() throws {
    let talk = try Talk()
    defer { talk.window.close() }
    let row = TalkOpenTests.question()
    talk.chat.acceptChatUpdate(.snapshot([row]))
    talk.settle()
    let answer = try #require(talk.chat.draft.answerDrafts[row.id])
    let question = try #require(talk.chat.composerRequest.question)
    answer.written[question.id] = "Keep these notes"
    talk.chat.append([TalkOpenTests.file("answer.txt")])
    var resolved = row
    resolved.state = .completed
    talk.chat.acceptChatUpdate(.upsert(resolved))
    let stashed = talk.workspace.composerStash.first
    #expect(stashed?.text.contains("Keep these notes") == true)
    #expect(stashed?.files.map(\.name) == ["answer.txt"])
  }

  @Test func aReadOnlyChatCannotStopOrEditItsQueue() async throws {
    let state = LookFixture.chats(), server = TalkServer()
    let window = LookFixture.Window(contentRect: NSRect(x: 0, y: 0, width: 800, height: 560),
      styleMask: [.titled, .closable], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    let workspace = Workspace(server, Preferences(), Tabs(), live: true)
    window.contentView = workspace
    defer { window.close() }
    workspace.permissions = ["orchestration:read"]
    workspace.update(.init(projects: state.projects, chats: state.chats))
    workspace.open(state.chats[0].id)
    let chat = try #require(workspace.focused)
    let queued = TalkOpenTests.queued()
    chat.acceptChatUpdate(.snapshot([queued]))
    chat.refresh()
    #expect(!chat.stop.isEnabled)
    let plan = try #require(chat.composerToolsMenu().item(withTitle: "Plan mode"))
    #expect(!plan.isEnabled && plan.toolTip == "This device may only read here.")
    chat.beginQueueEdit(queued)
    #expect(chat.draft.queueEdit == nil)
    chat.replaceComposerPrompt("Keep my draft")
    chat.submit()
    try await Task.sleep(for: .milliseconds(80))
    #expect(await server.sent.isEmpty)
    #expect(chat.draft.text == "Keep my draft")
  }

  @Test func aLongQuestionCanScrollToItsLastLine() throws {
    let talk = try Talk(width: 600)
    defer { talk.window.close() }
    let text = "Read this list:\n```\n" + (1...40).map { "line \($0)" }.joined(separator: "\n") + "\n```\nLast line?"
    let row = TalkOpenTests.question([Question(id: "one", text: text, choices: [], allowsText: true, multiple: false)])
    talk.chat.acceptChatUpdate(.snapshot([row]))
    let card = talk.chat.composerRequest
    card.frame.size = NSSize(width: 450, height: 145)
    card.layoutSubtreeIfNeeded()
    let body = try #require(lookViews(card).compactMap { $0 as? NSTextField }.first { $0.stringValue.contains("Last line?") })
    let scroll = try #require(body.enclosingScrollView)
    let document = try #require(scroll.documentView)
    #expect(document.frame.height > scroll.contentSize.height)
    let end = body.convert(NSRect(x: 0, y: body.bounds.maxY - 16, width: 10, height: 16), to: document)
    document.scrollToVisible(end)
    #expect(document.visibleRect.contains(end))
  }

  @Test func escapeStopsOnlyWhenItsHintIsAvailable() throws {
    let box = try MessageBox()
    defer { box.window.close() }
    box.row { $0.status = .working }
    box.type("Keep typing")
    box.window.makeFirstResponder(box.chat.stop)
    box.chat.refresh()
    let guessed = box.chat.stop.toolTip == "Stop (Esc twice)"
    #expect(box.workspace.handleEscape() == guessed)
    box.chat.disarmEscape()
    box.chat.showFind()
    box.chat.refresh()
    #expect(box.chat.stop.toolTip == "Stop")
    #expect(box.workspace.handleEscape())
    #expect(!box.chat.finding && !box.chat.escapeArmed)
  }
}
