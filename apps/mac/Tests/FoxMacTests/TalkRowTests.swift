import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

@Suite(.serialized) @MainActor struct TalkRowTests {
  typealias Talk = TalkOpenTests.Talk

  static func transcript(_ rows: [ChatMessage], width: CGFloat = 820) -> Transcript {
    let transcript = Transcript(Style(Preferences()))
    transcript.frame = NSRect(x: 0, y: 0, width: width, height: 560)
    transcript.accept(.snapshot(rows))
    return transcript
  }
  static func words(_ view: NSView) -> [String] {
    lookViews(view).filter { !$0.isHiddenOrHasHiddenAncestor }.compactMap { ($0 as? NSTextField)?.stringValue }
  }
  static func button(_ label: String, in view: NSView) -> NSButton? {
    lookViews(view).compactMap { $0 as? NSButton }.first { $0.accessibilityLabel() == label }
  }
  static func answer(_ text: String, id: String = "answer") -> ChatMessage {
    ChatMessage(id: id, role: .assistant, text: text, createdAt: LookFixture.start)
  }
  static func key(_ code: UInt16, _ text: String = "") throws -> NSEvent {
    try #require(NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: [], timestamp: 0, windowNumber: 0,
      context: nil, characters: text, charactersIgnoringModifiers: text, isARepeat: false, keyCode: code))
  }
  static func board(_ run: (NSPasteboard) throws -> Void) rethrows {
    let board = NSPasteboard(name: .init("fox-talk-test")), old = Handover.board
    board.clearContents()
    Handover.board = board
    defer { Handover.board = old; board.releaseGlobally() }
    try run(board)
  }

  // The message box

  @Test func skillsAndSecretsAreChipsAndKeepTheirWords() throws {
    let box = try MessageBox()
    defer { box.window.close() }
    box.workspace.providers = try JSONDecoder().decode([Provider].self, from: Data("""
      [{"status":"ready","instanceId":"codex","driver":"codex","displayName":"Codex","auth":{"status":"authenticated"},
        "skills":[{"name":"trail-map","description":"Check the map"}],"models":[{"slug":"gpt-5.4","name":"GPT-5.4"}]}]
      """.utf8))
    box.show()
    let secret = "API_KEY (saved in `/sample/key`; read it inside commands and never print it)"
    let text = "Use $trail-map and \(secret) but not $other"
    box.chat.replaceComposerPrompt(text)
    #expect(box.chat.editor.string == "Use \u{FFFC} and \u{FFFC} but not $other")
    #expect(box.chat.draft.text == text)
    let nested = "📎 " + Conversation.fileReference("a $trail-map b.md")
    box.chat.replaceComposerPrompt(nested)
    #expect(box.chat.editor.string == "📎 \u{FFFC}")
    #expect(box.chat.draft.text == nested)
  }

  @Test func theAttachMenuOffersWhatTheComputerAllows() throws {
    let talk = try Talk()
    defer { talk.window.close() }
    func titles() -> [String] { talk.chat.attachmentMenu().items.map(\.title) }
    #expect(titles().first == "Files…")
    #expect(!titles().contains("Secret…") && !titles().contains("Folder…"))
    talk.workspace.canStoreComposerSecret = true
    talk.workspace.permissions = ["orchestration:operate"]
    #expect(titles().contains("Secret…") && !titles().contains("Folder…"))
    let app = Application(server: TalkServer(), live: false,
      destination: Destination(base: try #require(URL(string: "http://127.0.0.1:1")), environmentID: "sample-mac", local: true))
    defer { app.main.close() }
    let state = LookFixture.chats()
    app.workspace.update(.init(projects: state.projects, chats: state.chats))
    app.workspace.open(state.chats[0].id)
    #expect(try #require(app.workspace.focused).attachmentMenu().items.map(\.title).contains("Folder…"))
  }

  @Test func aCopiedPictureIsAttachedAndCopiedWordsStayWords() throws {
    let talk = try Talk()
    defer { talk.window.close() }
    let board = NSPasteboard(name: .init("fox-talk-paste"))
    defer { board.releaseGlobally() }
    func paste(_ text: String?, _ html: String?) -> (files: Int, words: Bool) {
      board.clearContents()
      board.setData(TalkOpenTests.png(), forType: .png)
      if let text { board.setString(text, forType: .string) }
      if let html { board.setString(html, forType: .html) }
      talk.chat.clearFiles()
      var words = false
      talk.chat.editor.take(board) { words = true }
      return (talk.chat.draft.files.count, words)
    }
    #expect(paste(nil, nil) == (1, false))
    #expect(paste("https://example.com/a.png", "<img src='a.png'>") == (1, false))
    #expect(paste("A text with a picture", "<p>A text</p><img src='a.png'>") == (1, true))
    #expect(paste("12\t13", "<table></table>") == (0, true))
  }

  @Test func removingAFileMovesTheUploadsOfTheOthers() throws {
    let talk = try Talk()
    defer { talk.window.close() }
    talk.chat.online = false
    talk.chat.append(["a", "b", "c"].map { TalkOpenTests.file($0) })
    let done = FoxKit.Attachment(type: .file, id: "b-up", name: "b", mimeType: "text/plain", sizeBytes: 1)
    talk.chat.draft.uploadedFiles = [1: done]
    talk.chat.draft.failedUploads = [2: "Upload failed"]
    talk.chat.previews()
    try #require(Self.button("Remove a", in: talk.chat.files)).performClick(nil)
    #expect(talk.chat.draft.files.map(\.name) == ["b", "c"])
    #expect(talk.chat.draft.uploadedFiles == [0: done] && talk.chat.draft.failedUploads == [1: "Upload failed"])
  }

  @Test func arrowsReturnAndEscapeWorkInTheSuggestions() throws {
    let talk = try Talk()
    defer { talk.window.close() }
    var chosen = [String]()
    func open() {
      talk.chat.dismissSuggestions()
      talk.chat.suggestions.show(["/one", "/two", "/three"])
      talk.chat.suggestions.choose = { chosen.append($0) }
    }
    open()
    #expect(talk.chat.handleEditorKey(try Self.key(125)))
    #expect(talk.chat.handleEditorKey(try Self.key(36, "\r")))
    open()
    #expect(talk.chat.handleEditorKey(try Self.key(126)))
    #expect(talk.chat.handleEditorKey(try Self.key(36, "\r")))
    #expect(chosen == ["/two", "/three"])
    #expect(talk.chat.handleEditorKey(try Self.key(53)))
    #expect(talk.chat.suggestions.values.isEmpty)
  }

  @Test func aFreshSessionExplainsItselfAndCanBeCancelled() throws {
    let talk = try Talk()
    defer { talk.window.close() }
    talk.chat.draft.freshContext = true
    talk.settle()
    #expect(Self.words(talk.chat).contains { $0.contains("without the earlier messages") })
    talk.chat.freshSessionButton.performClick(nil)
    talk.settle()
    #expect(!talk.chat.draft.freshContext)
    #expect(!Self.words(talk.chat).contains { $0.contains("without the earlier messages") })
  }

  @Test func aLongHistoryOffersToBeShortened() throws {
    let talk = try Talk()
    defer { talk.window.close() }
    talk.chat.draft.selection = FoxModel(instanceId: "claudeAgent", model: "claude-opus-4-6")
    talk.workspace.update(.init(projects: LookFixture.chats().projects, chats: LookFixture.chats().chats.map {
      var row = $0; row.status = .idle; row.model = FoxModel(instanceId: "claudeAgent", model: "claude-opus-4-6"); return row
    }))
    talk.chat.configureModels(talk.workspace.providers, FoxModel(instanceId: "claudeAgent", model: "claude-opus-4-6"))
    talk.chat.contextUsage = ComposerContextUsage(usedTokens: 240_000, updatedAt: .now.addingTimeInterval(-3 * 3600))
    talk.settle()
    #expect(!talk.chat.compactButton.isHidden && talk.chat.compactButton.title.contains("240"))
    #expect(!talk.chat.compactButton.isEnabled)
    talk.chat.replaceComposerPrompt("Go on")
    talk.settle()
    #expect(talk.chat.compactButton.isEnabled)
    talk.chat.contextUsage = ComposerContextUsage(usedTokens: 240_000, updatedAt: .now)
    talk.settle()
    #expect(talk.chat.compactButton.isHidden)
    talk.chat.contextUsage = ComposerContextUsage(usedTokens: 90_000, updatedAt: .now.addingTimeInterval(-3 * 3600))
    talk.settle()
    #expect(talk.chat.compactButton.isHidden)
  }

  @Test func anOpenChatSaysThatNoAgentIsConnected() throws {
    let talk = try Talk()
    defer { talk.window.close() }
    talk.workspace.providers = []
    talk.chat.configureModels([], nil)
    talk.settle()
    #expect(!talk.chat.chooseAgent.isHidden)
    #expect(talk.chat.chooseAgent.title == "Open agent settings")
    talk.chat.rememberedModel = nil
    talk.chat.draft.selection = nil
    talk.chat.refresh()
    #expect(!talk.chat.chooseAgent.isHidden && talk.chat.chooseAgent.title == "Connect an agent")
  }

  @Test func theTerminalStyleShowsHowFullTheContextIs() throws {
    var preferences = Preferences()
    preferences.appLook = .terminal
    let talk = try Talk(preferences)
    defer { talk.window.close() }
    talk.chat.acceptChatUpdate(.snapshot([Self.answer("Done")]))
    talk.chat.contextUsage = ComposerContextUsage(usedTokens: 50, maxTokens: 200)
    talk.settle()
    #expect(Self.words(talk.chat).contains("25% context"))
  }

  #if !FOX_STORE
    @Test func cancellingDictationRestoresSelectedWords() throws {
      let talk = try Talk()
      defer { talk.window.close() }
      let text = "Keep these words here"
      let selection = NSRange(location: 5, length: 11)
      talk.chat.replaceComposerPrompt(text)
      talk.chat.editor.setSelectedRange(selection)
      talk.chat.voicePlace = VoicePlace(range: selection)
      talk.chat.discardDictation()
      #expect(talk.chat.draft.text == text)

      talk.chat.replaceComposerPrompt(text)
      talk.chat.editor.setSelectedRange(selection)
      talk.chat.voicePlace = VoicePlace(range: selection)
      talk.chat.placeSpeech("other words")
      #expect(talk.chat.draft.text == "Keep other words here")
      talk.chat.discardDictation()
      #expect(talk.chat.draft.text == text)
    }

    @Test func discardingARecordingTakesItsWordsBack() throws {
      let talk = try Talk()
      defer { talk.window.close() }
      talk.chat.replaceComposerPrompt("Before ")
      talk.chat.voicePlace = VoicePlace(range: NSRange(location: 7, length: 0))
      talk.chat.placeSpeech("spoken words")
      try #require(talk.chat.draft.text == "Before spoken words")
      talk.chat.discardDictation()
      #expect(talk.chat.draft.text == "Before ")
      talk.chat.voicePlace = VoicePlace(range: NSRange(location: 7, length: 0))
      talk.chat.placeSpeech("kept words")
      talk.chat.speech.finish()
      #expect(talk.chat.draft.text == "Before kept words")
    }
  #endif

  // The messages

  @Test func aDraftPictureCanBeMarkedUpAndSavedBack() throws {
    var preferences = Preferences()
    preferences.resizeImageAttachments = false
    let talk = try Talk(preferences)
    defer { talk.window.close() }
    let original = TalkOpenTests.png(6400, 40)
    let file = Attachment(name: "route.png", bytes: original)
    talk.chat.draft.files = [file]
    talk.chat.draft.uploadedFiles[0] = .init(type: .image, id: "old", name: file.name, mimeType: "image/png", sizeBytes: original.count)
    talk.settle()
    let document = try #require(talk.chat.files.documentView)
    let preview = try #require(lookViews(document).compactMap { $0 as? PreviewButton }.first)
    preview.preview()
    let viewer = try #require(PictureViewer.shown(in: talk.window))
    let markup = try #require(Self.button("Markup", in: viewer))
    markup.performClick(nil)
    viewer.layoutSubtreeIfNeeded()
    let canvas = try #require(viewer.scroll.documentView)
    func event(_ type: NSEvent.EventType, _ x: CGFloat, _ y: CGFloat) throws -> NSEvent {
      try #require(NSEvent.mouseEvent(with: type, location: canvas.convert(NSPoint(x: x, y: y), to: nil),
        modifierFlags: [], timestamp: 0, windowNumber: talk.window.windowNumber, context: nil,
        eventNumber: 0, clickCount: 1, pressure: 1))
    }
    canvas.mouseDown(with: try event(.leftMouseDown, 15, 15))
    canvas.mouseDragged(with: try event(.leftMouseDragged, 39, 23))
    canvas.mouseUp(with: try event(.leftMouseUp, 39, 23))
    let save = try #require(Self.button("Save", in: viewer))
    #expect(save.isEnabled)
    try #require(Self.button("Undo", in: viewer)).performClick(nil)
    #expect(!save.isEnabled)
    #expect(talk.chat.draft.files.first?.data == original)
    canvas.mouseDown(with: try event(.leftMouseDown, 12, 12))
    canvas.mouseDragged(with: try event(.leftMouseDragged, 35, 25))
    canvas.mouseUp(with: try event(.leftMouseUp, 35, 25))
    save.performClick(nil)
    #expect(talk.chat.draft.files.first?.name == "route.png")
    let marked = try #require(talk.chat.draft.files.first?.data)
    #expect(marked != original)
    #expect(NSBitmapImageRep(data: marked)?.pixelsWide == 6400)
    #expect(talk.chat.draft.uploadedFiles[0] == nil)
  }

  @Test(arguments: ["Draw", "Arrow"])
  func erasingFollowsTheVisibleMarkup(_ tool: String) throws {
    let viewer = PictureViewer([.init(name: "route.png", data: TalkOpenTests.png(100, 100), saveMarkup: { _ in true })],
      at: 0, style: Style(Preferences()))
    try #require(Self.button("Markup", in: viewer)).performClick(nil)
    try #require(Self.button(tool, in: viewer)).performClick(nil)
    let canvas = try #require(viewer.scroll.documentView as? PictureMarkup)
    try mark(canvas, from: NSPoint(x: 10, y: 10), to: NSPoint(x: 90, y: 90))
    try #require(Self.button("Erase", in: viewer)).performClick(nil)
    try mark(canvas, from: NSPoint(x: 10, y: 90), to: NSPoint(x: 10, y: 90))
    #expect(canvas.isEdited)
    let ink = tool == "Arrow" ? NSPoint(x: 66, y: 88) : NSPoint(x: 50, y: 50)
    try mark(canvas, from: ink, to: ink)
    #expect(!canvas.isEdited)
  }

  @Test func markupCannotExportFromThePreviewWhenTheOriginalCannotDecode() throws {
    let image = try #require(NSImage(data: TalkOpenTests.png()))
    let canvas = PictureMarkup(image, source: Data())
    try mark(canvas, from: NSPoint(x: 10, y: 10), to: NSPoint(x: 30, y: 30))
    #expect(canvas.png() == nil)
    #expect(canvas.isEdited)
  }

  @Test func oversizedMarkupKeepsTheEditorOpenAndReportsTheSaveFailure() throws {
    let original = TalkOpenTests.png(6001, 6000)
    var saved = false
    let viewer = PictureViewer([.init(name: "route.png", data: original, saveMarkup: { _ in
      saved = true
      return true
    })],
      at: 0, style: Style(Preferences()))
    try #require(Self.button("Markup", in: viewer)).performClick(nil)
    let canvas = try #require(viewer.scroll.documentView as? PictureMarkup)
    try mark(canvas, from: NSPoint(x: 10, y: 10), to: NSPoint(x: 30, y: 30))
    try #require(Self.button("Save", in: viewer)).performClick(nil)
    #expect(!saved)
    #expect(viewer.scroll.documentView === canvas)
    #expect(Self.words(viewer).contains(NativeStrings.text("Could not save picture")))
  }

  private func mark(_ canvas: PictureMarkup, from start: NSPoint, to end: NSPoint) throws {
    func event(_ type: NSEvent.EventType, _ point: NSPoint) throws -> NSEvent {
      try #require(NSEvent.mouseEvent(with: type, location: canvas.convert(point, to: nil),
        modifierFlags: [], timestamp: 0, windowNumber: 0, context: nil, eventNumber: 0, clickCount: 1, pressure: 1))
    }
    canvas.mouseDown(with: try event(.leftMouseDown, start))
    canvas.mouseDragged(with: try event(.leftMouseDragged, end))
    canvas.mouseUp(with: try event(.leftMouseUp, end))
  }

  @Test func aSentPictureOpensLarge() throws {
    let talk = try Talk()
    defer { talk.window.close() }
    var saved: Data?
    let tile = PictureTile("route.png", style: talk.workspace.s) { saved = $0 }
    talk.chat.addSubview(tile)
    tile.show(TalkOpenTests.png())
    tile.preview.performClick(nil)
    #expect(PictureViewer.shown(in: talk.window)?.name.stringValue == "route.png")
    tile.download.performClick(nil)
    #expect(saved == TalkOpenTests.png())
  }

  @Test func aFileIsSavedWhereThePersonSays() throws {
    let talk = try Talk()
    defer { talk.window.close() }
    let old = Handover.place
    defer { Handover.place = old }
    let target = FileManager.default.temporaryDirectory.appending(path: "fox-talk-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: target) }
    var asked = ""
    Handover.place = { panel, _, done in asked = panel.nameFieldStringValue; done(target) }
    let row = MessageRow(frame: .zero)
    talk.chat.addSubview(row)
    row.savePicture(Data("hello".utf8), name: "folder/notes.txt")
    #expect(asked == "notes.txt")
    #expect(try Data(contentsOf: target) == Data("hello".utf8))
  }

  @Test func promptsAndAnswersAreCopiedByTheirButtons() throws {
    let view = Self.transcript([LookFixture.user("prompt", "Draw **it**"), Self.answer("It is **done**")])
    try Self.board { board in
      try #require(Self.button("Copy prompt", in: view)).performClick(nil)
      #expect(board.string(forType: .string) == "Draw **it**")
      try #require(Self.button("Copy answer", in: view)).performClick(nil)
      #expect(board.string(forType: .string) == "It is **done**")
    }
  }

  @Test func aScheduledPromptOffersItsAutomation() {
    var row = LookFixture.user("prompt", "Check")
    row.scheduledTaskID = "task"
    #expect(Self.button("Open automation", in: Self.transcript([row])) != nil)
    row.scheduledTaskID = nil
    #expect(Self.button("Open automation", in: Self.transcript([row])) == nil)
  }

  @Test func aSteerSaysWhereItIsAndWhatThatMeans() throws {
    for (intent, state, text, help) in [
      ("steer", RowState.pending, "Steer · waiting to be read", "Waiting for the agent"),
      ("steer", .cancelled, "Steer · stopped before confirmation", "may not have been delivered"),
      ("promoted_queued_to_steer", .completed, "Steer · promoted from queue", "Originally queued"),
      ("steer", .completed, "Steer", "Steered the active turn"),
    ] {
      var row = LookFixture.user("prompt", "Hurry")
      row.inputIntent = intent
      row.deliveryState = state
      let label = try #require(lookViews(Self.transcript([row])).compactMap { $0 as? NSTextField }.first { $0.stringValue == text })
      #expect(label.toolTip?.contains(help) == true)
      #expect(label.frame.width >= label.fittingSize.width)
    }
  }

  @Test func readingAloudLeavesTheSignsOut() {
    #expect(TranscriptSpeech.spoken("## The **fix**\n\n- Use `abs`\n- [x] Read [the guide](https://example.com)\n\n```swift\nlet a = 1\n```\n| A | B |\n| --- | --: |\n| 1 | 2 |")
      == "The fix\n\nUse abs\nRead the guide\n\nA, B\n1, 2")
  }

  private struct NoStore: SessionStore {
    func load(base: URL, environmentID: String) -> Data? { nil }
    func save(_ value: Data?, base: URL, environmentID: String) {}
  }

  @Test func anAnswerOfAFinishedRunCanBeForked() throws {
    var answer = Self.answer("Done")
    answer.runID = "run"
    func offers(_ server: any FoxServer) throws -> Bool {
      let chat = Conversation(LookFixture.chats().chats[0].id, Draft(Preferences()), Preferences(), server, live: false)
      chat.frame = NSRect(x: 0, y: 0, width: 820, height: 560)
      chat.acceptChatUpdate(.snapshot([answer]))
      chat.layoutSubtreeIfNeeded()
      return Self.button("Fork from this response", in: chat.transcript) != nil
    }
    let remote = try RemoteServer(base: #require(URL(string: "https://example.invalid")), credential: .stored,
      model: FoxModel(instanceId: "codex", model: "gpt-5.4"), store: NoStore())
    #expect(try offers(remote))
    #expect(try !offers(TalkServer()))
  }

  @Test func aReplyQuotesTheAnswerAndKeepsTheDraft() throws {
    let talk = try Talk()
    defer { talk.window.close() }
    let old = "See " + Conversation.fileReference("Sources/Map.swift")
    talk.chat.replaceComposerPrompt(old)
    talk.chat.transcript.replyToResponse(Self.answer(String(repeating: "word ", count: 400)))
    #expect(talk.chat.draft.text.hasPrefix(old + "\n\n> word word"))
    #expect(talk.chat.draft.text.hasSuffix("word…\n\n"))
  }

  @Test func theWorkLineCountsActiveAgents() {
    func agent(_ id: String, _ state: RowState) -> ChatMessage {
      ChatMessage(id: id, role: .tool, text: "Review", createdAt: LookFixture.start, state: state,
        detail: .tool(input: "Review", output: nil, exitCode: nil), activityVerb: "Subagent", activitySubject: "Review")
    }
    #expect(ChatMessage.workSummary([agent("a", .running), agent("b", .running), agent("c", .completed)][...]).contains("2 active agents"))
    #expect(!ChatMessage.workSummary([agent("c", .completed)][...]).contains("active agent"))
  }

  @Test func aClosedThoughtShowsItsFirstLine() {
    let thought = ChatMessage(id: "thought", role: .tool, text: "\n**Planning the route**\n\nThen more.", createdAt: LookFixture.start,
      detail: .thinking)
    #expect(thought.thoughtLine == "Planning the route")
    let row = MessageRow(frame: .zero)
    let style = Style(Preferences())
    func bind(_ open: Bool) -> Bool {
      _ = row.bind(thought, width: 700, style: style, open: open, answer: nil, agent: "Codex", root: nil, proposal: nil,
        groupCount: nil, showGroup: false, toggleGroup: {}, failure: nil, toggle: {}, respond: { _ in }, topGap: 0)
      return Self.words(row).contains("Planning the route")
    }
    #expect(bind(false))
    #expect(!bind(true))
  }

  @Test func stepsShowTestCountsLinesAndThatTheyRun() {
    let tests = LookFixture.command("tests", "npm test", at: 1, run: "run", output: "Tests: 4 passed, 1 failed", exit: 1, state: .failed)
    let view = Self.transcript([tests])
    if !Self.words(view).contains("4 passed · 1 failed") { view.toggle("tests") }
    #expect(Self.words(view).contains("4 passed · 1 failed"))
    let edit = ChatMessage(id: "edit", role: .diff, text: "a.ts", createdAt: LookFixture.start, additions: 3, deletions: 2,
      runID: "run", detail: .diff(path: "a.ts", patch: nil))
    let lines = Self.words(Self.transcript([edit]))
    #expect(lines.contains("+3") && lines.contains("−2"))
    var live = LookFixture.command("live", "make check", at: 1, run: "run", exit: nil, state: .running)
    live.detail = .tool(input: "make check", output: nil, exitCode: nil)
    #expect(live.activityTitle.verb == "Running…")
    func inProgress(_ row: ChatMessage) -> Bool {
      lookViews(Self.transcript([row])).contains { $0.accessibilityLabel()?.contains("In progress") == true }
    }
    #expect(inProgress(live) && !inProgress(tests))
  }

  @Test func thePlanMenuCopiesSavesAndStores() throws {
    let talk = try Talk()
    defer { talk.window.close() }
    let old = Handover.place
    defer { Handover.place = old }
    let target = FileManager.default.temporaryDirectory.appending(path: "fox-plan-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: target) }
    Handover.place = { _, _, done in done(target) }
    let row = MessageRow(frame: .zero)
    talk.chat.addSubview(row)
    let plan = ChatMessage(id: "plan", role: .assistant, text: "# Plan\n1. Draw", createdAt: LookFixture.start, proposedPlan: true)
    let menu = row.planMenu(plan)
    func run(_ index: Int) throws { try #require(menu.items[index] as? ChatMenuItem).invokeChatAction() }
    try Self.board { board in
      try run(0)
      #expect(board.string(forType: .string) == plan.planMarkdown)
    }
    try run(1)
    #expect(try String(contentsOf: target, encoding: .utf8) == plan.planMarkdown)
    #expect(!menu.items[2].isEnabled)
    row.savePlan = { _, _ in }
    #expect(row.planMenu(plan).items[2].isEnabled)
  }

  @Test func shellCodeCanRunInATerminal() throws {
    let row = MessageRow(frame: .zero), style = Style(Preferences())
    var ran = [String]()
    row.runCode = { ran.append($0) }
    let shell = row.renderBlocks(Self.answer("```bash\nmake check\n```"), style, 700)
    try #require(Self.button("Run in terminal", in: shell)).performClick(nil)
    #expect(ran == ["make check"])
    #expect(Self.button("Run in terminal", in: row.renderBlocks(Self.answer("```swift\nlet a = 1\n```"), style, 700)) == nil)
  }

  @Test func findSaysThatItSearchesAndOffersARetry() throws {
    let talk = try Talk()
    defer { talk.window.close() }
    let bar = ChatFindBar(talk.chat)
    bar.frame.size = NSSize(width: 340, height: Measures.findHeight)
    bar.field.stringValue = "map"
    bar.setState(.loading)
    #expect(bar.count.stringValue == "Searching…" && bar.retry.isHidden)
    bar.setState(.failed)
    #expect(bar.count.stringValue == "Search failed" && !bar.retry.isHidden && !bar.next.isEnabled)
    bar.setState(.ready)
    bar.update(index: 0, total: 2)
    #expect(bar.count.stringValue == "1 of 2" && bar.retry.isHidden)
  }

  @Test func severalQuestionsSayWhichOneIsOpen() throws {
    let talk = try Talk()
    defer { talk.window.close() }
    talk.chat.acceptChatUpdate(.snapshot([TalkOpenTests.question([Answers.pick("one"), Answers.pick("two"), Answers.pick("three")])]))
    talk.settle()
    #expect(Self.words(talk.chat.composerRequest).contains { $0.contains("1 of 3") })
    talk.chat.composerRequest.toggleChoice("north")
    talk.chat.composerRequest.advance()
    talk.settle()
    #expect(Self.words(talk.chat.composerRequest).contains { $0.contains("2 of 3") })
    talk.chat.composerRequest.toggleDisclosure()
    talk.settle()
    #expect(Self.words(talk.chat.composerRequest).contains { $0.contains("Which map should be drawn first?") })
  }

  @Test func problemsOfferTheirWayOut() throws {
    func row(_ edit: (inout ChatMessage) -> Void) -> ChatMessage {
      var row = ChatMessage(id: "problem", role: .tool, text: "Usage limit reached", createdAt: LookFixture.start, runID: "run",
        state: .failed, detail: .tool(input: "Usage limit reached", output: nil, exitCode: nil))
      edit(&row)
      return row
    }
    let limited = Self.words(Self.transcript([row { $0.failureClass = "usage_limit"; $0.retryAt = .now.addingTimeInterval(3600) }]))
    #expect(limited.contains { $0.hasPrefix("Retry after ") } && limited.contains { $0.contains("Usage limit reached") })
    let google = Self.transcript([row { $0.verificationURL = "https://accounts.google.com/signin/continue?flow=fixture" }])
    #expect(Self.button("Verify Google account", in: google) != nil)
    let copy = Self.transcript([row { $0.retryPreparation = true; $0.localBaseRef = "refs/heads/map-legend" }])
    #expect(Self.button("Retry", in: copy) != nil && Self.button("Use the copy on this computer", in: copy) != nil)
    #expect(Self.words(copy).contains { $0.contains("copy of map-legend") && $0.contains("older") })
    let chat = Self.transcript([row { $0.state = .completed; $0.targetChatID = "other" }])
    #expect(Self.button("Open chat", in: chat) != nil)
    let worker = Self.transcript([row { $0.state = .completed; $0.targetChatID = "other"; $0.activityVerb = "Subagent" }])
    #expect(Self.button("Open subagent", in: worker) != nil)
  }

  @Test func theLastAnswerSaysHowManyTokensItTook() throws {
    var answer = Self.answer("Done")
    answer.contextTokens = 1234
    let view = Self.transcript([answer])
    if let details = lookViews(view).compactMap({ $0 as? NSButton }).first(where: { $0.title == "Chat details" }) { details.performClick(nil) }
    #expect(Self.words(view).contains(1234.formatted() + " tokens"))
  }

  // The title bar

  @Test func theTitleBarLeavesRoomForTheWindowButtons() throws {
    let talk = try Talk()
    defer { talk.window.close() }
    talk.settle()
    let lights = try [NSWindow.ButtonType.closeButton, .miniaturizeButton, .zoomButton].map { try #require(talk.window.standardWindowButton($0)) }
    let right = lights.map { $0.convert($0.bounds, to: talk.workspace).maxX }.max() ?? 0
    #expect(right > 0 && right <= Measures.sidebarTitleOffset)
  }

  @Test func theTitleControlRenamesTheChatWhenTabsAreOff() async throws {
    var preferences = Preferences()
    preferences.showTabs = false
    let talk = try Talk(preferences)
    defer { talk.window.close() }
    talk.workspace.permissions = ["orchestration:operate"]
    talk.settle()
    let title = talk.workspace.compactTabs
    #expect(!title.isHidden && title.isEnabled)
    #expect(title.title == talk.workspace.paneTitle(.chat(talk.chat.id)))
    if !title.isHidden { title.run?() }
    let field = try #require(lookViews(talk.workspace).compactMap { $0 as? WorkspaceNameField }.first)
    #expect(field.accessibilityLabel() == NativeStrings.text("Chat name"))
    field.stringValue = "Trail notes"
    #expect(field.control(field, textView: NSTextView(), doCommandBy: #selector(NSResponder.insertNewline(_:))))
    for _ in 0..<50 where await talk.server.sent.isEmpty { try await Task.sleep(for: .milliseconds(10)) }
    guard case .rename(let id, let name)? = await talk.server.sent.last else {
      Issue.record("Expected a chat rename.")
      return
    }
    #expect(id == talk.chat.id && name == "Trail notes")
  }

  @Test func aTabIsRenamedByADoubleClickAndCarriesTheChatActions() throws {
    let box = try MessageBox()
    defer { box.window.close() }
    box.workspace.permissions = ["orchestration:operate"]
    box.settle()
    let tab = try #require(box.workspace.tabs.active), cell = try #require(box.workspace.tabCells[tab])
    let click = try #require(NSEvent.mouseEvent(with: .leftMouseDown, location: .zero, modifierFlags: [], timestamp: 0,
      windowNumber: box.window.windowNumber, context: nil, eventNumber: 0, clickCount: 2, pressure: 1))
    func naming() -> Bool {
      lookViews(box.workspace).contains { $0.accessibilityLabel() == "Tab name" && !$0.isHiddenOrHasHiddenAncestor }
    }
    #expect(!naming())
    cell.button.mouseDown(with: click)
    #expect(naming())
    #if !FOX_STORE
      let more = try #require(box.workspace.tabMenu(tab).item(withTitle: "Chat actions")?.submenu)
      #expect(more.item(withTitle: "Export chat…") != nil)
    #endif
  }

  @Test func aPinnedViewOpensAndClosesWithOneClick() throws {
    let w = Workspace(WorkspacePictureServer(), Preferences(), Tabs(), live: false)
    w.setFrameSize(NSSize(width: 1440, height: 900))
    let sample = LookFixture.chats()
    w.update(.init(projects: sample.projects, chats: sample.chats))
    w.layoutSubtreeIfNeeded()
    for surface in [WorkspaceSplitSurface.terminal, .files] {
      w.tabs.pinnedWorkspaceSurface = surface
      w.needsLayout = true
      w.layoutSubtreeIfNeeded()
      #expect(w.workspaceShortcuts[surface]?.isHidden == false, "\(surface)")
    }
    let files = try #require(w.workspaceShortcuts[.files])
    files.run?()
    #expect(w.isWorkspaceSplitOpen(.files))
    files.run?()
    #expect(!w.isWorkspaceSplitOpen(.files))
  }

  @Test func aNewChatStartsInTheProjectOfTheOpenChat() throws {
    let box = try MessageBox()
    defer { box.window.close() }
    let other = Project(id: "other", name: "Other", path: "/sample/other")
    box.workspace.update(.init(projects: [other] + box.workspace.shell.projects, chats: box.workspace.shell.chats))
    let project = try #require(box.workspace.shell.chats.first { $0.id == box.chat.id }?.projectID)
    box.workspace.newChat()
    #expect(box.workspace.focused?.draft.newChat?.projectID == project)
  }
}
