import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

@Suite(.serialized) @MainActor struct MessageBoxTests {
  @Test func theBoxGrowsWithTheTextAndStopsAtItsShare() throws {
    let box = try MessageBox()
    defer { box.window.close() }
    let rest = box.chat.composer.frame.height
    let end = box.chat.composer.frame.maxY
    box.type("one\ntwo\nthree\nfour\nfive")
    let five = box.chat.composer.frame.height
    #expect(five > rest)
    #expect(box.chat.composer.frame.maxY == end)
    #expect(box.chat.transcript.frame.maxY <= box.chat.composer.frame.minY)
    let line = (1...20).map { "line \($0)" }.joined(separator: "\n")
    box.type(line)
    #expect(box.chat.composer.frame.height <= rest + 157)
    #expect(box.chat.composer.frame.height <= box.chat.bounds.height * 0.4)
    #expect(box.chat.composer.frame.height > five)
    box.window.setContentSize(NSSize(width: 1160, height: 480))
    box.settle()
    #expect(box.chat.composer.frame.height <= max(rest, box.chat.bounds.height * 0.4))
    box.window.setContentSize(NSSize(width: 1160, height: 780))
    box.type("")
    #expect(box.chat.composer.frame.height == rest)
  }

  @Test func usedUpAgentOffersToWaitOrToChange() async throws {
    let box = try MessageBox()
    defer { box.window.close() }
    #expect(box.chat.notice.isHidden)
    box.row { $0.limit = MessageBox.limit() }
    let time = box.workspace.s.timestampFormat.clock(MessageBox.reset)
    #expect(box.chat.notice.notice?.text == "Codex limit reached, free again at \(time)")
    #expect(box.chat.notice.buttons.map(\.title) == ["Wait, then continue", "Continue with Claude", "…"])
    #expect(box.chat.notice.notice?.actions.last?.menu.map(\.0) == ["Continue with Cursor"])
    #expect(box.chat.notice.frame.maxY <= box.chat.composer.frame.minY)
    #expect(box.chat.transcript.frame.maxY <= box.chat.notice.frame.minY)
    try box.press("Wait, then continue")
    #expect(box.chat.notice.notice?.text == "Continues at \(time)")
    await box.until { await box.server.calls == ["wait run true"] && !box.chat.noticeState.busy }
    #expect(await box.server.calls == ["wait run true"])
    try box.press("Cancel")
    #expect(box.chat.notice.buttons.count == 3)
    await box.until { !box.chat.noticeState.busy }
    try box.press("Continue with Claude")
    #expect(box.chat.notice.isHidden)
    await box.until { await box.server.calls.count == 3 }
    #expect(await box.server.calls.suffix(2) == ["wait run false", "continue run claude-opus-4-6"])
  }

  @Test func aRefusedWaitShowsTheChoiceAgain() async throws {
    let box = try MessageBox()
    defer { box.window.close() }
    box.row { $0.limit = MessageBox.limit() }
    await box.server.fail(true)
    try box.press("Wait, then continue")
    await box.until { !box.chat.noticeState.busy }
    #expect(box.chat.notice.buttons.count == 3)
  }

  @Test func askingToWorkWithLessRightsNeverOffersWiderAgents() throws {
    let box = try MessageBox()
    defer { box.window.close() }
    box.chat.existingCheckout = try JSONDecoder().decode(ComposerCheckout.self,
      from: Data(#"{"branch":"main","runtimeMode":"approval-required"}"#.utf8))
    box.row { $0.limit = MessageBox.limit() }
    #expect(box.chat.notice.buttons.map(\.title) == ["Wait, then continue"])
  }

  @Test func signedOutAgentKeepsTheMessageAndSendsItAfterSignIn() async throws {
    let box = try MessageBox()
    defer { box.window.close() }
    try box.agents(codex: "unauthenticated")
    #expect(box.chat.notice.notice?.text == "Codex is signed out")
    box.type("Add the legend")
    try box.agents(codex: "authenticated")
    #expect(box.chat.notice.isHidden)
    try await Task.sleep(for: .milliseconds(60))
    #expect(await box.server.calls.isEmpty)
    try box.agents(codex: "unauthenticated")
    box.chat.submit()
    #expect(box.chat.notice.notice?.text == "Sends when Codex is signed in")
    #expect(box.chat.draft.text == "Add the legend")
    try box.agents(codex: "authenticated")
    await box.until { await box.server.calls == ["send Add the legend"] }
    #expect(await box.server.calls == ["send Add the legend"])
  }

  @Test func anEditStopsTheWaitForSignIn() async throws {
    let box = try MessageBox()
    defer { box.window.close() }
    try box.agents(codex: "unauthenticated")
    box.type("Add the legend")
    box.chat.submit()
    box.type("Add the legend and")
    #expect(box.chat.notice.notice?.text == "Codex is signed out")
    try box.agents(codex: "authenticated")
    try await Task.sleep(for: .milliseconds(60))
    #expect(await box.server.calls.isEmpty)
  }

  @Test func aFailedMessageStaysWithItsReason() async throws {
    let box = try MessageBox()
    defer { box.window.close() }
    await box.server.failSend(true)
    box.type("Add the legend")
    box.chat.submit()
    await box.until { box.chat.notice.notice?.kind == .unsent }
    #expect(box.chat.notice.notice?.text.hasPrefix("Not sent: ") == true)
    #expect(box.chat.draft.text == "Add the legend")
    await box.server.failSend(false)
    try box.press("Try again")
    await box.until { box.chat.draft.text.isEmpty }
    #expect(box.chat.notice.isHidden)
  }

  @Test func aMovingChatSaysWhereItGoes() async throws {
    let box = try MessageBox()
    defer { box.window.close() }
    func move(_ state: String, error: String? = nil) {
      box.row { $0.handoff = ChatHandoff(state: state, handoffId: "h", environmentId: "studio", label: "Studio", threadId: "there", lastError: error) }
    }
    move("departing")
    #expect(box.chat.notice.notice?.text == "Moving to Studio…")
    #expect(!box.chat.editor.isEditable)
    move("departed")
    #expect(box.chat.notice.notice?.text == "This chat continues on Studio. This copy is read-only.")
    #expect(box.chat.notice.buttons.map(\.title) == ["Open there"])
    #expect(box.chat.composer.isHidden && box.chat.branch.isHidden)
    #expect(box.chat.notice.frame.maxY > box.chat.bounds.height - 40)
    move("failed", error: "Studio is offline")
    #expect(box.chat.notice.notice?.text == "Could not move to Studio: Studio is offline")
    #expect(box.chat.editor.isEditable && !box.chat.composer.isHidden)
    move("pending")
    try box.press("Keep it here")
    #expect(box.chat.notice.isHidden)
    await box.until { await box.server.calls == ["keep h"] }
    #expect(await box.server.calls == ["keep h"])
  }

  @Test func guestsAndClashesShareTheLine() async throws {
    let box = try MessageBox()
    defer { box.window.close() }
    box.chat.noticeState.share = MessageBox.share("Try the short label")
    box.show()
    #expect(box.chat.notice.notice?.text == "Guest suggests: Try the short label")
    try box.press("Send")
    #expect(box.chat.notice.notice?.kind == .shared)
    await box.until { !box.chat.noticeState.busy }
    let watch = try #require(ClashWatch.of(box.server))
    #expect(ClashWatch.of(box.server) === watch)
    watch.accept([MessageBox.clash])
    box.chat.noticeState.clashes = watch
    box.show()
    #expect(watch.contains("look-0") && !watch.contains("look-1"))
    #expect(box.chat.notice.notice?.text == "Also changed by “Round invoices”: total()")
    watch.accept([])
    box.show()
    try box.press("Stop sharing")
    #expect(box.chat.notice.isHidden)
    await box.until { await box.server.calls.count == 2 }
    #expect(await box.server.calls == ["guest guest true", "stop share"])
  }

  @Test func filesCanBeNamedInANewChat() async throws {
    let box = try MessageBox()
    defer { box.window.close() }
    box.workspace.newChat("trail")
    let fresh = try #require(box.workspace.focused)
    #expect(fresh.draft.newChat != nil)
    fresh.editor.string = "@legendr"
    fresh.editor.setSelectedRange(NSRange(location: 8, length: 0))
    fresh.updateSuggestions()
    await box.until { !fresh.suggestions.values.isEmpty }
    #expect(fresh.suggestions.values == ["@Sources/Map/LegendRow.swift"])
    #expect(await box.server.calls == ["files \(LookFixture.folder) legendr"])
    fresh.editor.string = "@nothing"
    fresh.updateSuggestions()
    await box.until { fresh.suggestions.lineCount == 1 && fresh.suggestions.values.isEmpty }
    #expect(!fresh.suggestions.isHidden)
    box.settle()
    #expect(fresh.suggestions.frame.height == 35)
  }

  @Test func aNewChatAlsoWaitsForSignIn() throws {
    let box = try MessageBox()
    defer { box.window.close() }
    box.workspace.newChat("trail")
    let fresh = try #require(box.workspace.focused)
    try box.agents(codex: "unauthenticated")
    fresh.editor.string = "Add the legend"
    fresh.editor.didChangeText()
    #expect(fresh.send.isEnabled)
    fresh.submit()
    #expect(fresh.notice.notice?.text == "Sends when Codex is signed in")
    #expect(!fresh.draft.sending)
  }

  @Test func filesDropAnywhereOnTheChat() async throws {
    let box = try MessageBox()
    defer { box.window.close() }
    #expect(box.chat.registeredDraggedTypes.contains(.fileURL))
    box.chat.holdFiles(2)
    box.settle()
    #expect(box.chat.dropCover.shown && box.chat.dropCover.words == "Drop to attach to this chat 2 files")
    #expect(box.chat.dropCover.hitTest(NSPoint(x: 40, y: 40)) == nil)
    box.chat.holdFiles(nil)
    #expect(!box.chat.dropCover.shown)
    let file = FileManager.default.temporaryDirectory.appending(path: "legend-\(UUID().uuidString).txt")
    try Data("legend".utf8).write(to: file)
    defer { try? FileManager.default.removeItem(at: file) }
    let board = NSPasteboard(name: .init("fox-message-box-\(UUID().uuidString)"))
    defer { board.releaseGlobally() }
    board.clearContents()
    board.writeObjects([file as NSURL])
    #expect(box.workspace.attachDropped(board, to: "look-0"))
    await box.until { box.chat.draft.files.count == 1 }
    #expect(box.chat.draft.files.map(\.name) == [file.lastPathComponent])
    #expect(!box.workspace.attachDropped(board, to: "missing"))
  }

  @Test func theBranchLineNamesTheRequestAndItsState() throws {
    func words(_ json: String) throws -> RequestWords {
      RequestWords(try JSONDecoder().decode(SidebarPullRequest.self,
        from: Data(#"{"number":2964,"url":"https://example.com/2964","snapshot":\#(json)}"#.utf8)))
    }
    #expect(try words(#"{"state":"open","checksState":"failing"}"#).title == "#2964 checks failing")
    #expect(try words(#"{"state":"open","checksState":"failing"}"#).tone == .failed)
    #expect(try words(#"{"state":"open","checksState":"passing","mergeability":"mergeable"}"#).tone == .ready)
    #expect(try words(#"{"state":"merged","checksState":"failing"}"#) == words(#"{"state":"merged"}"#))
    #expect(try words(#"{"state":"open","checksState":"pending"}"#).tone == .calm)
    let box = try MessageBox()
    defer { box.window.close() }
    try box.row { $0.sidebarPullRequests = [try JSONDecoder().decode(SidebarPullRequest.self,
      from: Data(#"{"number":2964,"url":"https://example.com/2964","snapshot":{"state":"open","checksState":"failing"}}"#.utf8))] }
    #expect(!box.chat.requestLink.isHidden)
    #expect(box.chat.requestLabel.stringValue == "#2964 checks failing")
    #expect(box.chat.requestLink.frame.minX >= box.chat.branch.frame.maxX)
  }

  @Test func movingAsksOnceAndNamesTheComputer() throws {
    let box = try MessageBox()
    defer { box.window.close() }
    let machines = try JSONDecoder().decode([SidebarMachine].self, from: Data("""
      [{"environmentId":"studio","label":"Studio","reason":"Choose a project","projectSelectionRequired":true,
        "projectChoices":[{"id":"a","title":"trail-map","workspaceRoot":"/sample/a"},{"id":"b","title":"maps","workspaceRoot":"/sample/b"}]},
       {"environmentId":"mini","label":"Mini"}]
      """.utf8))
    var moved = [String]()
    let dialog = box.workspace.moveChatDialog(machines) { moved.append($0.label + " " + ($1 ?? "")) }
    let view = try #require(dialog.panel.contentView)
    let button = try #require(lookViews(view).compactMap { $0 as? ActionButton }.first { $0.title == "Move to Studio" })
    button.run?()
    #expect(moved == ["Studio a"])
  }

  @Test func aRaceAndAGroupStartFromTheMessageBox() async throws {
    let box = try MessageBox()
    defer { box.window.close() }
    let menu = NSMenu()
    box.workspace.permissions = []
    box.chat.addTeamItems(to: menu)
    #expect(menu.items.isEmpty)
    box.workspace.permissions = ["orchestration:operate", "source-control:write"]
    box.chat.addTeamItems(to: menu)
    #expect(menu.items.map(\.title).suffix(2) == ["Start a group…", "Race…"])
    #expect(box.chat.teamCommands("Actions").map(\.title) == ["Start a group…", "Race…"])
    box.type("- Rename the legend\n2. Test the labels")
    #expect(Conversation.groupTasks(box.chat.draft.text) == ["Rename the legend", "Test the labels"])
    box.chat.showGroup()
    #expect(box.chat.draftFloatingMenu != nil)
    box.chat.closeDraftFloatingMenu()
    let agents = [GroupPicker.Agent(id: "a", title: "Codex", provider: "codex", model: "gpt-5.4")]
    let tasks = GroupPicker.tasks([.init(text: "Rename the legend ", agent: "a"), .init(text: " ", agent: "a")], agents: agents)
    #expect(tasks == [GroupTask(task: "Rename the legend", provider: "codex", model: "gpt-5.4")])
    await box.server.fail(true)
    box.chat.startGroup(tasks, from: box.chat.draft.text)
    await box.until { !box.chat.draft.sending }
    #expect(!box.chat.draft.text.isEmpty)
    #expect(box.chat.notice.notice?.text.hasPrefix("Group not started: ") == true)
    await box.server.fail(false)
    try box.press("Try again")
    await box.until { box.chat.draft.text.isEmpty }
    #expect(await box.server.calls.last == "group Rename the legend@codex")
    box.type("Fix it")
    box.chat.showDraftRace()
    #expect(box.chat.draftFloatingMenu != nil)
    box.chat.closeDraftFloatingMenu()
    box.chat.startRace("Fix it", agents: [.init(instanceId: "codex", model: "gpt-5.4"), .init(instanceId: "cursor", model: "auto")])
    await box.until { !box.chat.draft.sending }
    #expect(await box.server.calls.last == #"race Fix it ["gpt-5.4", "auto"] []"#)
    #expect(box.chat.draft.text.isEmpty)
  }

  @Test func foldersBecomePathsInTheBoxAndProjectsOnTheNewPage() async throws {
    let box = try MessageBox()
    defer { box.window.close() }
    let folder = FileManager.default.temporaryDirectory.appending(path: "legend-\(UUID().uuidString)", directoryHint: .isDirectory)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: folder) }
    box.chat.add([folder])
    #expect(box.chat.draft.text.contains("[" + folder.lastPathComponent + "](./"))
    #expect(box.chat.draft.files.isEmpty && box.chat.draft.loadingFiles == 0)
    let board = NSPasteboard(name: .init("fox-message-box-\(UUID().uuidString)"))
    defer { board.releaseGlobally() }
    board.clearContents()
    board.writeObjects([folder as NSURL])
    #expect(!box.chat.pageTakes(board, at: NSPoint(x: 5, y: 5)))
    box.workspace.newChat("trail")
    let fresh = try #require(box.workspace.focused)
    box.settle()
    fresh.layoutSubtreeIfNeeded()
    #expect(fresh.pageTakes(board, at: NSPoint(x: 5, y: 5)))
    #expect(!fresh.pageTakes(board, at: NSPoint(x: fresh.composer.frame.midX, y: fresh.composer.frame.midY)))
  }

  @Test func aWaitingPlanStaysInTheChatAndNamesWhatToType() throws {
    let box = try MessageBox()
    defer { box.window.close() }
    var plan = ChatMessage(id: "plan", role: .assistant, text: "1. Rename the legend", createdAt: .now, state: .completed)
    plan.proposedPlan = true
    box.chat.acceptChatUpdate(.snapshot(LookFixture.full() + [plan]))
    box.settle()
    #expect(box.chat.planWaits)
    #expect(box.chat.transcript.items.contains { $0.id == "plan" })
    #expect(box.chat.hint.stringValue == "Say what to change in the plan")
    box.chat.acceptChatUpdate(.upsert(LookFixture.user("later", "Go on", at: 9000)))
    #expect(!box.chat.planWaits && box.chat.hint.stringValue != "Say what to change in the plan")
  }

  @Test func theModelStaysAtTheRightWhileAQuestionIsOpen() throws {
    let box = try MessageBox()
    defer { box.window.close() }
    let ask = ChatMessage(id: "ask", role: .question, text: "Which unit?", createdAt: .now, requestID: "ask", state: .waiting,
      detail: .questions([.init(id: "unit", text: "Which unit?", choices: [
        .init(label: "Kilometers", value: "km", description: nil), .init(label: "Miles", value: "mi", description: nil),
      ], allowsText: true, multiple: true)]))
    box.chat.acceptChatUpdate(.snapshot(LookFixture.full() + [ask]))
    box.settle()
    let button = box.chat.composerRequest.next
    let end = button.isHidden ? box.chat.composer.bounds.width : button.frame.minX
    #expect(box.chat.composerRequest.questionActive)
    #expect(end - box.chat.composerOverflow.frame.maxX < 90)
    #expect(button.isHidden || button.frame.width >= button.intrinsicContentSize.width)
  }

  @Test func aGroupInANewChatSendsTheFirstMessageAndThenStarts() async throws {
    let box = try MessageBox()
    defer { box.window.close() }
    box.workspace.permissions = ["orchestration:operate", "source-control:write"]
    box.workspace.newChat("trail")
    let fresh = try #require(box.workspace.focused)
    box.show()
    #expect(fresh.canStartTeam)
    let tasks = [GroupTask(task: "Rename the legend"), GroupTask(task: "Test the labels")]
    fresh.replaceComposerPrompt("Rename the legend\nTest the labels")
    await box.server.failSend(true)
    fresh.startGroup(tasks, from: fresh.draft.text)
    #expect(fresh.draft.sending)
    await box.until { !fresh.draft.sending }
    #expect(await !box.server.calls.contains { $0.hasPrefix("group") })
    await box.server.failSend(false)
    await box.server.fail(true)
    if fresh.draft.group == nil { fresh.startGroup(tasks, from: fresh.draft.text) } else { fresh.submit() }
    await box.until { fresh.draft.newChat == nil && !fresh.draft.sending }
    let first = try #require(await box.server.calls.last { $0.hasPrefix("first") })
    #expect(first.contains("1. Rename the legend\n2. Test the labels"))
    #expect(await !box.server.calls.contains { $0.hasPrefix("group") })
    var lead = Chat(id: fresh.id, projectID: "trail", title: "Lead", status: .working, updatedAt: .now)
    lead.activeRunID = "run"
    box.state.chats.append(lead)
    box.show()
    await box.until { fresh.draft.group?.reason != nil }
    fresh.refresh()
    #expect(fresh.notice.notice?.kind == .group)
    await box.server.fail(false)
    try #require(fresh.notice.buttons.first).run?()
    await box.until { await box.server.calls.last == "group Rename the legend@,Test the labels@" && fresh.draft.group == nil }
    #expect(await box.server.calls.last == "group Rename the legend@,Test the labels@")
    #expect(fresh.draft.group == nil)
  }

  @Test func commandReturnAcceptsThePlanOnlyWithAnEmptyBox() throws {
    let box = try MessageBox()
    defer { box.window.close() }
    var plan = ChatMessage(id: "plan", role: .assistant, text: "1. Rename the legend", createdAt: .now, state: .completed)
    plan.proposedPlan = true
    box.chat.acceptChatUpdate(.snapshot(LookFixture.full() + [plan]))
    box.settle()
    var accepted = [String]()
    box.chat.composerRequest.onImplement = { accepted.append($0.id) }
    box.window.makeFirstResponder(box.chat.editor)
    let key = try #require(NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: .command, timestamp: 0,
      windowNumber: box.window.windowNumber, context: nil, characters: "\r", charactersIgnoringModifiers: "\r",
      isARepeat: false, keyCode: 36))
    box.type("Keep the old name")
    _ = box.window.performKeyEquivalent(with: key)
    #expect(accepted.isEmpty)
    box.type("")
    #expect(box.window.performKeyEquivalent(with: key))
    #expect(accepted == ["plan"])
  }

  @Test func theModelButtonNamesThinkingAndShowsFast() throws {
    let box = try MessageBox()
    defer { box.window.close() }
    let model = FoxModel(instanceId: "codex", model: "gpt-5.4")
    box.chat.draft.selection = model
    box.chat.refresh()
    box.settle()
    #expect(box.chat.modelControl.title == "GPT-5.4 Medium")
    box.chat.draft.selection = model.setting("serviceTier", to: .choice("fast")).setting("reasoningEffort", to: .choice("high"))
    box.chat.refresh()
    box.settle()
    #expect(box.chat.modelControl.title == "GPT-5.4 High \u{FFFC}")
    #expect((box.chat.modelControl.accessibilityValue() as? String)?.hasSuffix("High · Fast") == true)
    #expect(!box.chat.modelPicker().showsSearch)
    try box.agents(more: (1...7).map { ",{\"slug\":\"m\($0)\",\"name\":\"Model \($0)\"}" }.joined())
    #expect(box.chat.modelPicker().showsSearch)
  }

  @Test func theTeamPanelsAreAsTallAsTheirRows() throws {
    let box = try MessageBox()
    defer { box.window.close() }
    box.workspace.permissions = ["orchestration:operate", "source-control:write"]
    box.type("Fix it")
    box.chat.showDraftRace()
    let race = try #require(box.chat.draftFloatingMenu?.subviews.first)
    #expect(race.frame.height > 200 && race.frame.height < 285)
    box.chat.showGroup()
    let group = try #require(box.chat.draftFloatingMenu?.subviews.first)
    #expect(group.frame.height > 200 && group.frame.height < 285)
  }

  @Test func aUsedUpAgentCanWaitFromItsNotification() async throws {
    let box = try MessageBox()
    defer { box.window.close() }
    box.row { $0.limit = MessageBox.limit() }
    let time = box.workspace.s.timestampFormat.clock(MessageBox.reset)
    let words = Attention.words(box.state.chats[0], kind: .failed, rows: [], agent: "Codex", clock: box.workspace.s.timestampFormat)
    #expect(words.body == "Codex limit reached, free again at \(time)" && words.category == "limit")
    let app = Application(server: box.server, live: false)
    defer { app.main.close() }
    app.workspace.connected = true
    app.workspace.update(ShellState(projects: box.state.projects, chats: box.state.chats))
    let attention = Attention()
    attention.app = app
    attention.pending["n"] = .init(chat: box.state.chats[0], kind: .failed)
    await attention.respond("n", "wait")
    #expect(await box.server.calls.last == "wait run true")
  }
}
