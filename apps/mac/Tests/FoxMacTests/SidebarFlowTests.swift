import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

private func asking(_ id: String, _ title: String, ago: TimeInterval) -> Chat {
  var chat = sideChat(id, title, .needsYou, ago: ago)
  chat.requestAt = chat.updatedAt
  chat.requestID = "r-" + id
  chat.pendingRequestKind = "command"
  chat.pendingSummary = "git commit"
  return chat
}

@Test @MainActor func anAcceptedAnswerOffersTheNextWaitingChat() throws {
  let (w, window) = sideStage([asking("a", "First", ago: 60), asking("b", "Second", ago: 30), asking("c", "Third", ago: 10)])
  defer { window.close() }
  w.open("a")
  w.layoutSubtreeIfNeeded()
  let view = try #require(w.focused)
  w.answerAccepted(in: view)
  let line = try #require(view.composerLine)
  #expect(line.kind == .next(2) && line.label.stringValue == "2 waiting" && line.button.title == "Next")
  #expect(line.frame.maxY < view.composer.frame.minY && view.bounds.contains(line.frame))
  #expect(w.focused === view)
  line.button.invoke()
  #expect(w.focused?.id == "b" && view.composerLine == nil)
}

@Test @MainActor func anAcceptedAnswerMovesThePeekOn() async throws {
  let (w, window) = sideStage([asking("a", "First", ago: 60), asking("b", "Second", ago: 30), sideChat("z", "Other")])
  defer { window.close() }
  w.open("z")
  w.peek("a")
  let peek = try #require(w.peek)
  w.answerAccepted(in: peek.view)
  #expect(peek.chat == "a")
  for _ in 0..<40 where peek.chat == "a" { try await Task.sleep(for: .milliseconds(25)) }
  #expect(peek.chat == "b" && w.focused?.id == "z")
}

@Test @MainActor func backOpensAChatWhoseTabWasClosed() throws {
  let (w, window) = sideStage([sideChat("a", "First"), sideChat("b", "Second", ago: 60)])
  defer { window.close() }
  w.open("a")
  w.open("b")
  w.close(try #require(w.tabs.containing(.chat("a"))))
  #expect(w.canNavigateHistory(-1))
  w.navigateHistory(-1)
  #expect(w.focused?.id == "a")
  w.navigateHistory(1)
  #expect(w.focused?.id == "b")
}

@Test @MainActor func backShowsAnArchivedChatWithRestoreAndSkipsADeletedOne() async throws {
  let window = LookFixture.Window(contentRect: NSRect(x: 0, y: 0, width: 1000, height: 700),
    styleMask: [.titled, .fullSizeContentView, .resizable], backing: .buffered, defer: false)
  window.isReleasedWhenClosed = false
  let app = Application(server: FixtureServer(), live: false, window: window)
  defer { window.close() }
  let w = app.workspace
  let kept = sideChat("kept", "Kept")
  let projects = [Project(id: "trail", name: "trail-map", path: "/sample/trail-map")]
  w.connected = true
  w.update(.init(projects: projects, chats: [sideChat("old", "Old", ago: 90), sideChat("gone", "Gone", ago: 60), kept]))
  w.archiveLookup = { _ in [SavedChat(id: "old", title: "Old")] }
  for id in ["old", "gone", "kept"] { w.open(id) }
  w.update(.init(projects: projects, chats: [kept]))
  #expect(w.tabs.containing(.chat("old")) == nil)
  w.navigateHistory(-1)
  for _ in 0..<80 where w.focused?.id != "old" { try await Task.sleep(for: .milliseconds(25)) }
  #expect(w.focused?.id == "old")
  w.layoutSubtreeIfNeeded()
  #expect(w.focused?.composerLine?.kind == .archived && w.focused?.composerLine?.button.title == "Restore")
  w.update(.init(projects: projects, chats: [kept, sideChat("old", "Old")]))
  w.layoutSubtreeIfNeeded()
  #expect(w.focused?.composerLine == nil)
}

@Test @MainActor func spaceLooksAtAWorkerAndReturnKeepsIt() throws {
  var worker = sideChat("worker", "Check the tiles", .working)
  worker.parentID = "lead"
  let (w, window) = sideStage([sideChat("lead", "Lead", .working), worker])
  defer { window.close() }
  w.open("lead")
  let row = try #require(w.sidebar.entries.firstIndex { $0.chat?.id == "worker" })
  window.makeFirstResponder(w.sidebar.table)
  #expect(w.sidebar.table.rowKey?(row, true) == true)
  let peek = try #require(w.peek)
  let card = try #require(peek.view.superview)
  #expect(peek.glance && window.firstResponder === peek && w.focused?.id == "lead")
  #expect(abs(card.frame.width - w.canvas.frame.width * 0.8) < 2 && abs(card.frame.height - w.canvas.frame.height * 0.8) < 2)
  #expect(w.escapePeek() && w.peek == nil && window.firstResponder === w.sidebar.table)
  w.peek("worker", glance: true)
  w.peek?.open.invoke()
  #expect(w.peek == nil && w.focused?.id == "worker")
  let lead = try #require(w.sidebar.entries.firstIndex { $0.chat?.id == "lead" })
  #expect(w.sidebar.table.rowKey?(lead, true) == false)
}

@Test @MainActor func archivedChatsFollowTheSearchResults() throws {
  let archive = (1...7).map { SavedChat(id: "old\($0)", title: "Trail legend \($0)") } + [SavedChat(id: "text", title: "Notes")]
  let hits = SourceList.archivedHits(archive, for: "legend trail", matches: ["text"], known: ["old1"])
  #expect(hits.map(\.id) == ["old2", "old3", "old4", "old5", "old6"])
  #expect(SourceList.archivedHits(archive, for: "river", matches: ["text"], known: []).map(\.id) == ["text"])
  let (w, window) = sideStage([sideChat("a", "First")])
  defer { window.close() }
  var opened = [String]()
  w.sidebar.openArchived = { opened.append($0.id) }
  w.sidebar.archivedHits = [archive[0]]
  w.sidebar.setSearch("legend")
  #expect(w.sidebar.entries.map(\.name) == ["Archived", "Trail legend 1"])
  w.sidebar.entries[1].quickAction?()
  #expect(opened == ["old1"])
  w.sidebar.setSearch("")
  #expect(!w.sidebar.entries.contains { $0.name == "Archived" })
}

@Test @MainActor func aSnoozeWithoutEndWakesWhenTheChatNeedsThePerson() {
  var row = sideChat("a", "First", .working)
  row.snoozedAt = .now.addingTimeInterval(-60)
  row.snoozedUntil = SidebarSnoozePreset.withoutEnd
  #expect(SourceList.Filter.snoozed.includes(row))
  row.status = .needsYou
  row.requestAt = .now.addingTimeInterval(-90)
  #expect(SourceList.Filter.snoozed.includes(row))
  row.requestAt = .now
  #expect(!SourceList.Filter.snoozed.includes(row) && SourceList.Filter.attention.includes(row))
  row.status = .idle
  row.resultAt = .now
  #expect(SourceList.Filter.snoozed.includes(row))
  row.failed = true
  #expect(!SourceList.Filter.snoozed.includes(row))
  let (w, window) = sideStage([])
  defer { window.close() }
  #expect(w.sidebar.snoozeChoices().last?.label == "Until it needs me")
}

@Test @MainActor func workWithoutATabStandsInOneList() throws {
  var worker = sideChat("worker", "Worker", .working)
  worker.parentID = "lead"
  let (w, window) = sideStage([sideChat("shown", "Shown", .working), sideChat("lead", "Lead", .working), worker, sideChat("idle", "Idle")])
  defer { window.close() }
  w.open("shown")
  w.terminals = try ["true", "false"].enumerated().map { index, busy in
    try JSONDecoder().decode(TerminalInfo.self, from: Data(#"{"threadId":"idle","terminalId":"t\#(index)","cwd":"/sample","status":"running","label":"pnpm dev","hasRunningSubprocess":\#(busy)}"#.utf8))
  }
  w.needsLayout = true
  w.layoutSubtreeIfNeeded()
  #expect(w.backgroundWork.map(\.name) == ["Lead", "pnpm dev"])
  #expect(!w.backgroundLine.isHidden && w.backgroundLine.label.stringValue == "2 running in the background")
  #expect(w.backgroundLine.frame.height == 28 && w.backgroundLine.frame.minY >= w.sidebar.frame.maxY)
  try #require(w.backgroundWork.count == 2)
  let list = w.backgroundList()
  #expect(list.groups.count == 1 && list.groups[0].rows.map(\.name.stringValue) == ["Lead", "pnpm dev"])
  #expect(list.groups[0].rows[0].stop.alphaValue == 0)
  list.groups[0].rows[0].hover(true)
  #expect(list.groups[0].rows[0].stop.alphaValue == 1)
  list.groups[0].rows[1].open.invoke()
  #expect(w.selected == .terminal("idle", "t0") && w.backgroundWork.map(\.name) == ["Lead"])
  w.open("lead")
  w.layoutSubtreeIfNeeded()
  #expect(w.backgroundLine.isHidden)
}

@Test @MainActor func aChatLinkOpensItsChatInFox() throws {
  let link = try #require(ChatLink.address(environment: "studio", chat: "a/b c"))
  #expect(link == "fox-app://chat/studio/a%2Fb%20c")
  #expect(ChatLink(link) == .chat("a/b c", environment: "studio"))
  let address = try #require(URL(string: link)), prompt = try #require(URL(string: "fox-app://new?prompt=x"))
  #expect(ChatLink.handles(address) && !ChatLink.handles(prompt))
  #expect(Workspace.readsLink(address) && Workspace.readsLink(prompt))
  let shared = try #require(Workspace.palettePromptLink("Fix a + b", repositoryKey: "github.com/sample/trail", provider: "codex", model: "gpt-5.4"))
  #expect(shared.absoluteString.hasPrefix("fox-app://new?prompt="))
  let read = try DraftLink(shared)
  #expect(read.prompt == "Fix a + b" && read.repository?.name == "sample/trail" && read.model == "gpt-5.4")
  let (w, window) = sideStage([sideChat("a", "First"), sideChat("b", "Second", ago: 60)])
  defer { window.close() }
  #expect(w.chatLink(w.shell.chats[0]) == nil)
  w.serverInfo = .init(name: "Studio", version: "2", environmentID: "studio")
  #expect(w.chatLink(w.shell.chats[0]) == "fox-app://chat/studio/a")
  w.open("a")
  let second = try #require(w.chatLink(w.shell.chats[1]))
  w.openLink(try #require(URL(string: second)))
  #expect(w.focused?.id == "b")
}

@Test @MainActor func withoutTabsTheOpenListLeavesADraftReadyToType() throws {
  let (w, window) = sideStage([sideChat("a", "First"), sideChat("b", "Second", ago: 60)])
  defer { window.close() }
  w.draftsWithoutTabs = true
  w.open("a")
  w.closeTabs(w.tabs.ids)
  let draft = try #require(w.focused)
  #expect(draft.draft.newChat != nil && window.firstResponder === draft.editor)
  w.closeTabs(w.tabs.ids)
  #expect(w.focused?.id == draft.id)
  w.toggleSidebar()
  w.closeTabs(w.tabs.ids)
  w.layoutSubtreeIfNeeded()
  #expect(w.tabs.ids.isEmpty && !w.recentChats.isHidden && w.recentChats.subviews.count == 2)
}

@Test @MainActor func onePlaceBuildsAndReadsFoxLinks() async throws {
  let message = ChatMessage(id: "m", role: .user, text: "Plan a + b", createdAt: .now)
  let link = try #require(message.promptLink.flatMap(URL.init(string:)))
  #expect(Workspace.readsLink(link) && link == Workspace.palettePromptLink("Plan a + b", repositoryKey: nil, provider: nil, model: nil))
  let (w, window) = sideStage([sideChat("a", "First")])
  defer { window.close() }
  w.openLink(link)
  #expect(w.focused?.draft.newChat != nil)
  try await soon("prompt placed") { w.focused?.draft.text == "Plan a + b" }
}
