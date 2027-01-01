import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

@Suite(.serialized) @MainActor struct ChatProgramTests {
  static func open(_ box: MessageBox, status: String = "running", program: String? = nil) throws {
    let state = program.map { #","programStatus":{"state":"\#($0)"}"# } ?? ""
    box.workspace.terminals = try JSONDecoder().decode([TerminalInfo].self, from: Data("""
      [{"threadId":"\(box.chat.id)","terminalId":"agent-session","cwd":"/sample/trail-map","status":"\(status)","label":"codex"\(state)},
       {"threadId":"\(box.chat.id)","terminalId":"term-1","cwd":"/sample/trail-map","status":"running","label":"zsh"}]
      """.utf8))
    box.settle()
  }

  private func started() async throws -> MessageBox {
    let box = try MessageBox()
    box.chat.toggleProgram()
    await box.until { box.chat.program != nil }
    try #require(box.chat.program != nil)
    return box
  }

  @Test func aChatTurnsIntoItsProgramInTheSamePlace() async throws {
    let box = try MessageBox()
    defer { box.window.close() }
    let tab = box.workspace.tabs.active, leaves = box.workspace.leaves
    box.window.makeFirstResponder(box.chat.editor)
    box.chat.toggleProgram()
    #expect(box.chat.notice.notice?.text == "Opening the program…")
    await box.until { box.chat.program != nil }
    let view = try #require(box.chat.program)
    #expect(await box.server.calls == ["open gpt-5.4"])
    #expect(view.frame == box.chat.bounds)
    #expect(view.terminal.frame.minY == ChatProgramView.bar && view.terminal.frame.maxY == view.bounds.maxY)
    #expect(view.back.title == "Continue in Fox view")
    #expect(view.again.isHidden)
    #expect(box.window.firstResponder === view.terminal)
    #expect(box.workspace.tabs.active == tab && box.workspace.leaves == leaves)
    #expect(box.chat.notice.isHidden)
  }

  @Test func theWayBackAsksAndThenShowsTheChat() async throws {
    let box = try await started()
    defer { box.window.close() }
    try Self.open(box)
    #expect(box.chat.asksBeforeReturn)
    try Self.open(box, program: "idle")
    #expect(!box.chat.asksBeforeReturn)
    box.chat.toggleProgram()
    await box.until { box.chat.program == nil }
    #expect(await box.server.calls == ["open gpt-5.4", "close"])
    #expect(box.chat.program == nil)
    #expect(box.window.firstResponder === box.chat.editor)
  }

  @Test func aProgramThatEndsWellGivesTheChatBack() async throws {
    let box = try await started()
    defer { box.window.close() }
    box.chat.program?.terminal.onExit?(0)
    #expect(box.chat.program == nil)
    #expect(await box.server.calls == ["open gpt-5.4"])
  }

  @Test func aProgramThatFailsStaysAndOffersToStartAgain() async throws {
    let box = try await started()
    defer { box.window.close() }
    let view = try #require(box.chat.program)
    view.terminal.onExit?(2)
    box.settle()
    #expect(box.chat.program === view)
    #expect(view.words.stringValue == "The program exited.")
    #expect(!view.again.isHidden && view.again.title == "Try again")
    #expect(!box.chat.asksBeforeReturn)
    view.again.run?()
    await box.until { box.chat.program !== view }
    #expect(box.chat.program?.ended == false)
    #expect(await box.server.calls == ["open gpt-5.4", "open gpt-5.4"])
  }

  @Test func aProgramOpenedElsewhereIsAnnouncedAboveTheMessageBox() async throws {
    let box = try MessageBox()
    defer { box.window.close() }
    try Self.open(box)
    #expect(box.chat.notice.notice?.text == "This conversation continues in the terminal")
    #expect(box.chat.notice.buttons.map(\.title) == ["Show terminal", "Continue in Fox view"])
    try box.press("Show terminal")
    #expect(box.chat.program != nil)
    #expect(await box.server.calls.isEmpty)
    try Self.open(box, status: "exited")
    box.chat.program?.terminal.onExit?(0)
    #expect(box.chat.notice.isHidden)
  }

  @Test func anAgentWithoutAProgramSaysWhy() async throws {
    let box = try MessageBox()
    defer { box.window.close() }
    var said = [String]()
    box.chat.report = { said.append($0) }
    box.row { $0.model = FoxModel(instanceId: "cursor", model: "auto") }
    box.chat.toggleProgram()
    #expect(said == ["Could not continue in the terminal: Cursor cannot open a chat in its program. Claude Code and Codex can."])
    box.row { $0.model = FoxModel(instanceId: "codex", model: "gpt-5.4") }
    box.workspace.workspaceCapabilities = try JSONDecoder().decode(WorkspaceCapabilities.self,
      from: Data(#"{"threadContinueInTerminal":false}"#.utf8))
    box.chat.toggleProgram()
    #expect(said.last == "Could not continue in the terminal: This computer cannot open a chat in its program.")
    #expect(await box.server.calls.isEmpty)
    #expect(box.chat.program == nil)
  }

  @Test func aRefusalKeepsTheChatAndNamesTheReason() async throws {
    let box = try MessageBox()
    defer { box.window.close() }
    var said = [String]()
    box.chat.report = { said.append($0) }
    await box.server.refuseProgram("Turn still running")
    box.chat.toggleProgram()
    await box.until { !said.isEmpty }
    #expect(said == ["Could not continue in the terminal: Turn still running"])
    #expect(box.chat.program == nil && box.chat.notice.isHidden)
  }

  @Test func theProgramComesBackWhenTheChatViewIsMadeAgain() async throws {
    let box = try await started()
    defer { box.window.close() }
    try Self.open(box)
    var changed = box.workspace.p
    changed.mode = changed.mode == .dark ? .light : .dark
    box.workspace.apply(changed)
    box.settle()
    let chat = try #require(box.workspace.focused)
    chat.refresh()
    #expect(chat.program != nil)
    #expect(await box.server.calls == ["open gpt-5.4"])
  }

  @Test func menusAndListsKnowTheProgram() throws {
    let box = try MessageBox()
    defer { box.window.close() }
    func row() throws -> NSMenuItem {
      let sidebar = box.workspace.sidebar
      let index = try #require(sidebar.entries.firstIndex { $0.chat?.id == box.chat.id })
      let more = try #require(sidebar.contextMenu(index).items.first { $0.title == "More" }?.submenu)
      return try #require(more.items.first { ["Open in program", "Continue in Fox view"].contains($0.title) })
    }
    #expect(try row().title == "Open in program")
    try Self.open(box)
    #expect(try row().title == "Continue in Fox view")
    let work = BackgroundWork.find(chats: [], terminals: try JSONDecoder().decode([TerminalInfo].self, from: Data("""
      [{"threadId":"a","terminalId":"agent-session","cwd":"/sample","status":"running","label":"codex","hasRunningSubprocess":true}]
      """.utf8)), shown: [.chat("a")])
    #expect(work.isEmpty)
  }

  @Test func theServerReasonsAreWords() {
    func words(_ reason: String) -> String? {
      issueTrackerFailureDetail(Data(#"{"exit":{"_tag":"Failure","cause":[{"_tag":"Fail","error":{"_tag":"ThreadTerminalUnavailableError","threadId":"a","reason":"\#(reason)"}}]}}"#.utf8))
    }
    #expect(words("turn-running") == "Turn still running")
    #expect(words("no-session") == "No saved session")
    #expect(words("history-unavailable") == "Native history unavailable")
  }

  @Test(.enabled(if: ComputerServer.node != nil)) func theCallsReachTheComputer() async throws {
    let fake = try await ComputerServer("home", "Home")
    defer { fake.stop() }
    let client = try fake.client()
    try await ready(client)
    try await client.openProgram("chat-1", model: FoxModel(instanceId: "codex", model: "gpt-5.6-sol"), size: .init(cols: 90, rows: 30))
    let opened = try #require(try await fake.requests("terminal.continueThread").first)
    #expect(opened["threadId"] as? String == "chat-1" && opened["cols"] as? Int == 90)
    #expect((opened["modelSelection"] as? [String: Any])?["model"] as? String == "gpt-5.6-sol")
    try await client.closeProgram("chat-1")
    #expect(try await fake.requests("terminal.returnThread").count == 1)
    await #expect(throws: FoxClientError.rejected("No saved session")) {
      try await client.openProgram("chat-3", model: nil, size: .init(cols: 90, rows: 30))
    }
  }

  @Test func aLostConnectionLeavesTheProgramOpen() async throws {
    let box = try await started()
    defer { box.window.close() }
    try Self.open(box)
    var said = [String]()
    box.chat.report = { said.append($0) }
    let view = try #require(box.chat.program)
    view.terminal.onError?(FoxClientError.disconnected)
    #expect(!view.ended && view.again.isHidden && said.count == 1)
    #expect(box.chat.asksBeforeReturn)
    view.terminal.onError?(FoxClientError.rejected("RPC"))
    #expect(view.ended)
  }

  @Test func theMenuDoesWhatItSays() async throws {
    let box = try MessageBox()
    defer { box.window.close() }
    try Self.open(box, program: "idle")
    #expect(box.workspace.isShownInProgram(box.chat.id) && box.chat.program == nil)
    box.chat.toggleProgram()
    await box.until { await !box.server.calls.isEmpty }
    #expect(await box.server.calls == ["close"] && box.chat.program == nil)
    try Self.open(box, status: "exited")
    await box.until { !box.chat.changingProgram }
    box.chat.toggleProgram()
    await box.until { box.chat.program != nil }
    #expect(box.workspace.isShownInProgram(box.chat.id))
    box.chat.program?.terminal.onExit?(2)
    #expect(!box.workspace.isShownInProgram(box.chat.id))
    box.chat.toggleProgram()
    await box.until { box.chat.program?.ended == false }
    #expect(await box.server.calls == ["close", "open gpt-5.4", "open gpt-5.4"])
  }

  @Test func aFailedWayBackShowsThatTheProgramEnded() async throws {
    let box = try await started()
    defer { box.window.close() }
    try Self.open(box, program: "idle")
    await box.server.holdClose(true)
    await box.server.fail(true)
    box.chat.toggleProgram()
    try #require(box.chat.changingProgram)
    box.chat.program?.terminal.onExit?(0)
    await box.server.holdClose(false)
    await box.until { !box.chat.changingProgram }
    #expect(box.chat.program?.ended == true && box.chat.program?.again.isHidden == false)
    #expect(box.chat.program?.again.isEnabled == true && !box.chat.asksBeforeReturn)
  }

  @Test func findSearchesTheProgramAndLeavesItsButtonsFree() async throws {
    let box = try MessageBox()
    defer { box.window.close() }
    box.chat.showFind()
    box.chat.toggleProgram()
    await box.until { box.chat.program != nil }
    let view = try #require(box.chat.program)
    #expect(!box.chat.finding && box.window.firstResponder === view.terminal)
    box.chat.showFind()
    box.settle()
    #expect(box.chat.findBar.frame.minY >= ChatProgramView.bar && box.chat.findBar.field.placeholderString == "Find in terminal")
    box.chat.find("legend")
    #expect(view.terminal.searchText == "legend")
    view.terminal.onFindStatus?(2, 5)
    #expect(box.chat.findBar.count.stringValue == "2 of 5" || box.chat.findBar.field.stringValue.isEmpty)
    box.chat.hideFind()
    #expect(view.terminal.searchText.isEmpty && box.window.firstResponder === view.terminal)
  }
}
