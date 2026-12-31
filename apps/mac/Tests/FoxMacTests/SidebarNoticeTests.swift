import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

@MainActor private func stage(_ chats: [Chat]) -> Workspace {
  let w = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
  w.frame = NSRect(x: 0, y: 0, width: 1000, height: 700)
  w.update(.init(projects: [Project(id: "trail", name: "trail-map", path: "/sample/trail-map")], chats: chats))
  w.layoutSubtreeIfNeeded()
  return w
}

private func chat(_ id: String, _ status: ChatStatus = .idle, folder: String? = nil) -> Chat {
  var chat = Chat(id: id, projectID: "trail", title: id, status: status, updatedAt: .now)
  chat.worktreePath = folder
  return chat
}

private actor Copies: FolderCopyKeeper {
  let files: Int
  var others: [String]
  var removed = [String]()
  init(files: Int, others: [String] = []) { self.files = files; self.others = others }
  func join(_ id: String) { others.append(id) }
  func checkout(_ cwd: String) -> Checkout {
    Checkout(sourceControlProvider: nil, isRepo: true, hasPrimaryRemote: false, isDefaultRef: false, refName: "map-legend",
      workingTree: .init(files: (0..<files).map { .init(path: "f\($0)", insertions: 1, deletions: 0) },
        filesOmitted: false, rootPath: nil), pr: nil)
  }
  func chatsInFolder(_ path: String) -> [ChatID] { ["a"] + others }
  func removesFolderCopies() -> Bool { false }
  func removeFolderCopy(_ path: String, of project: String) { removed.append(project + " " + path) }
}

private actor Work: InterruptedWorkServer {
  struct Away: Error {}
  var log = [String]()
  let failing: String?
  init(failing: String? = nil) { self.failing = failing }
  func interruptedWork() -> [InterruptedWork] { [] }
  func continueWork(_ item: InterruptedWork) throws {
    if item.threadId == failing { throw Away() }
    log.append("continue " + item.threadId)
  }
  func resolveWork(_ item: InterruptedWork) { log.append("resolve " + item.threadId) }
}

private func work(_ id: String) throws -> InterruptedWork {
  try JSONDecoder().decode(InterruptedWork.self, from: Data("""
    {"kind":"chat","threadId":"\(id)","runId":"run-\(id)","title":"\(id)","runtimeMode":"full","interactionMode":"default"}
    """.utf8))
}

@Test @MainActor func theLastChatOfAFolderCopySaysWhatGoes() async throws {
  let w = stage([chat("a", folder: "/copies/a"), chat("b")])
  w.folderCopies = Copies(files: 4)
  let folder = try #require(await w.doomedFolder(w.shell.chats[0]))
  #expect(folder.unsaved == 4 && folder.branch == "map-legend")
  #expect(folder.text == "Its folder copy goes too. 4 uncommitted files will be lost. The branch map-legend stays.")
  w.folderCopies = Copies(files: 0)
  let clean = try #require(await w.doomedFolder(w.shell.chats[0]))
  #expect(clean.text == "Its folder copy goes too. The branch map-legend stays.")
  #expect(!w.mayOwnFolderCopy(w.shell.chats[1]))
}

@Test @MainActor func aSharedFolderCopyIsNeverOffered() async throws {
  let w = stage([chat("a", folder: "/copies/a"), chat("b", folder: "/copies/a")])
  w.folderCopies = Copies(files: 0)
  #expect(!w.mayOwnFolderCopy(w.shell.chats[0]))
  let alone = stage([chat("a", folder: "/copies/a")])
  alone.folderCopies = Copies(files: 0, others: ["hidden"])
  #expect(await alone.doomedFolder(alone.shell.chats[0]) == nil)
}

@Test @MainActor func theFolderCopyStaysWhenAChatJoinedMeanwhile() async throws {
  let w = stage([chat("a", folder: "/copies/a")])
  let copies = Copies(files: 0)
  w.folderCopies = copies
  let folder = try #require(await w.doomedFolder(w.shell.chats[0]))
  await copies.join("late")
  await w.deleteChat(w.shell.chats[0], with: folder).value
  #expect(await copies.removed.isEmpty)
  let own = Copies(files: 0)
  w.folderCopies = own
  await w.deleteChat(w.shell.chats[0], with: folder).value
  #expect(await own.removed == ["/sample/trail-map /copies/a"])
}

@Test @MainActor func interruptedChatsContinueTogetherAndFailuresStay() async throws {
  let w = stage([chat("a"), chat("b")])
  let server = Work(failing: "b")
  w.interruptedServer = server
  w.interrupted = [try work("a"), try work("b")]
  w.layoutSubtreeIfNeeded()
  #expect(!w.interruptedNotice.isHidden)
  #expect(w.interruptedNotice.label.stringValue == "2 chats were interrupted")
  #expect(w.sidebar.frame.minY >= w.interruptedNotice.frame.maxY)
  await w.finishInterrupted(w.interrupted, continuing: true).value
  #expect(await server.log == ["continue a", "resolve a"])
  #expect(w.interrupted.map(\.threadId) == ["b"])
  await w.finishInterrupted(w.interrupted, continuing: false).value
  #expect(await server.log.last == "resolve b")
  w.layoutSubtreeIfNeeded()
  #expect(w.interruptedNotice.isHidden)
}

#if !FOX_STORE
  @Test @MainActor func theUpdateLineRestartsAtOnceOrSaysWhatItWaitsFor() throws {
    let w = stage([chat("a", .working), chat("b", .working), chat("c")])
    var asked = [Bool]()
    let pill = UpdatePill(w.s) { asked.append($0) }
    pill.show(waitingFor: w.updateBlockers)
    #expect(pill.title.stringValue == "Update ready")
    #expect(pill.detail.stringValue == "After 2 chats are done")
    var questions = [Int]()
    pill.ask = { questions.append($0) }
    pill.now.invoke()
    #expect(questions == [2] && asked.isEmpty && pill.state == .ready)
    pill.restartAfterWork()
    pill.show(waitingFor: 1)
    #expect(asked.isEmpty)
    pill.show(waitingFor: 0)
    #expect(asked == [false] && pill.state == .trying)
    pill.settle()
    pill.show(waitingFor: 0)
    #expect(asked == [false] && pill.restartsAfterWork)
    pill.later = .now.addingTimeInterval(60)
    #expect(!pill.restartsAfterWork)
    pill.show(waitingFor: 1)
    pill.begin(force: true)
    #expect(asked == [false, true])
    pill.settle()
    pill.show(waitingFor: 0)
    pill.now.invoke()
    #expect(asked == [false, true, false] && questions == [2])
    pill.settle()
    let question = w.updateQuestion(1)
    let buttons = foxViews(question.panel.contentView!).compactMap { $0 as? ActionButton }
    #expect(buttons.first { $0.keyEquivalent == "\r" }?.attributedTitle.string == "Restart when it is done")
    #expect(buttons.contains { $0.attributedTitle.string == "Restart now" })
    pill.plan = "Restarting in 9 s"
    #expect(pill.detail.stringValue == "Restarting in 9 s")
  }
#endif

@Test @MainActor func undoMergesEqualActionsAndStaysWithTheListClosed() async throws {
  let w = stage([chat("a")])
  var undone = [String]()
  w.presentSidebarUndo(.archived, operations: [{ undone.append("a") }])
  w.presentSidebarUndo(.archived, operations: [{ undone.append("b") }])
  #expect(w.sidebarUndoLabel == "2 chats archived")
  w.toggleSidebar()
  w.layoutSubtreeIfNeeded()
  #expect(w.sidebarUndoLine.superview === w.canvas && !w.sidebarUndoLine.isHidden)
  #expect(w.sidebarUndoLine.frame.maxY <= w.canvas.bounds.height - 16)
  await w.undoSidebarAction()
  #expect(undone == ["b", "a"])
  w.presentSidebarUndo(.archived, operations: [{}])
  w.presentSidebarUndo(.done, operations: [{}])
  #expect(w.sidebarUndoLabel == "Chat marked as done")
}

@Test @MainActor func finishedHelpersFoldAndWaitingOnesStay() throws {
  var shell = ShellState(chats: [chat("lead"), chat("one"), chat("two"), chat("busy", .working), chat("asks", .needsYou)])
  for index in 1..<5 { shell.chats[index].parentID = "lead" }
  shell.groups = [.init(id: "lead", title: "lead", workerIDs: ["one", "two", "busy", "asks"])]
  let w = stage([])
  w.update(shell)
  w.layoutSubtreeIfNeeded()
  #expect(Set(w.sidebar.entries.compactMap(\.chat?.id)) == ["lead", "busy", "asks"])
  let row = try #require(w.sidebar.entries.firstIndex { $0.helpersOf == "lead" })
  #expect(w.sidebar.entries[row].name == "2 helpers done")
  #expect(w.sidebar.entries.first { $0.chat?.id == "lead" }?.summary == "1 working, 1 needs you")
  let cell = try #require(w.sidebar.table.view(atColumn: 0, row: row, makeIfNecessary: true))
  try #require(cell.subviews.compactMap { $0 as? SidebarAction }.first).invoke()
  #expect(w.sidebar.entries.compactMap(\.chat?.id).count == 5)
}

@Test @MainActor func needsYouListsTheLongestWaitFirst() throws {
  var early = chat("early", .needsYou), late = chat("late", .needsYou)
  early.requestAt = .now.addingTimeInterval(-3600)
  late.requestAt = .now.addingTimeInterval(-60)
  var p = Preferences()
  p.sidebarAgentsByState = true
  let w = Workspace(FixtureServer(), p, Tabs(), live: false)
  w.frame = NSRect(x: 0, y: 0, width: 1000, height: 700)
  w.update(.init(projects: [Project(id: "trail", name: "trail-map", path: "/sample/trail-map")], chats: [late, early]))
  #expect(w.sidebar.entries.compactMap(\.chat?.id) == ["early", "late"])
  #expect(w.sidebar.attentionChats.map(\.id) == ["early", "late"])
}

@Test @MainActor func archivingTheOpenChatMovesOnAndUndoReturns() async throws {
  let w = stage([chat("chat-1"), chat("chat-2")])
  w.open("chat-1")
  w.performSidebarAction("Archive", chats: [w.shell.chats[0]], archiveConfirmed: true)
  for _ in 0..<100 where w.sidebarUndo == nil { try await Task.sleep(for: .milliseconds(10)) }
  #expect(w.current?.id == "chat-2")
  await w.undoSidebarAction()
  #expect(w.current?.id == "chat-1")
}

@Test @MainActor func theChatMenuStartsWithFiveActionsAndKeepsDeleteInMore() throws {
  let w = stage([chat("a", .working)])
  let row = try #require(w.sidebar.entries.firstIndex { $0.chat?.id == "a" })
  let menu = w.sidebar.contextMenu(row)
  #expect(menu.items.filter { !$0.isSeparatorItem }.map(\.title) == ["Pin", "Snooze", "Mark done", "Rename…", "Archive", "More"])
  #expect(menu.item(withTitle: "Snooze")?.isEnabled == true)
  #expect(menu.item(withTitle: "Archive")?.isEnabled == false)
  #expect(menu.item(withTitle: "More")?.submenu?.items.last?.title.hasPrefix("Delete") == true)
}

@MainActor func foxViews(_ view: NSView) -> [NSView] { [view] + view.subviews.flatMap(foxViews) }

@Test @MainActor func waitingTimesStayWholeAndCountsShareTheBaseline() throws {
  for look in Look.allCases {
    for terminal in [false, true] {
      for (minutes, words) in [(3.0, "3m"), (45, "45m"), (60 * 23, "23h"), (60 * 24 * 40, "40d")] {
        var preferences = Preferences()
        preferences.look = look
        preferences.sidebarAgentsByState = true
        if terminal { preferences.appLook = .terminal }
        let w = Workspace(FixtureServer(), preferences, Tabs(), live: false)
        w.frame = NSRect(x: 0, y: 0, width: 1000, height: 700)
        var row = Chat(id: "a", projectID: "trail", title: "A very long title that has to give way", status: .needsYou,
          updatedAt: .now.addingTimeInterval(-60 * minutes - 5), pendingSummary: "git commit with a very long message",
          pendingRequestKind: "command")
        row.requestAt = row.updatedAt
        w.update(.init(projects: [Project(id: "trail", name: "trail-map", path: "/sample/trail-map")], chats: [row]))
        w.layoutSubtreeIfNeeded()
        let list = w.sidebar
        let cells = list.entries.indices.compactMap { list.table.view(atColumn: 0, row: $0, makeIfNecessary: true) }
        let labels = cells.flatMap(foxViews).compactMap { $0 as? NSTextField }
        let wait = try #require(labels.first { $0.accessibilityLabel()?.hasPrefix("Waiting time") == true })
        #expect(wait.frame.width >= wait.attributedStringValue.size().width + 4, "\(look.id) \(words)")
        let detail = try #require(labels.first { $0.stringValue.contains("git commit") })
        #expect(detail.frame.maxX <= wait.frame.minX)
        let heading = try #require(cells.flatMap(foxViews).compactMap { $0 as? SidebarAction }
          .first { $0.subviews.contains { $0.identifier == SourceList.countMark } })
        let count = try #require(heading.subviews.first { $0.identifier == SourceList.countMark })
        let line = { (view: NSView) in heading.isFlipped ? view.frame.minY + view.firstBaselineOffsetFromTop : view.frame.maxY - view.firstBaselineOffsetFromTop }
        #expect(abs(line(count) - line(heading.label)) < 0.01)
      }
    }
  }
}

@Test @MainActor func onlyTheNewestUndoShowsAndBothUseOnePlace() throws {
  let (w, window) = sideStage([sideChat("a", "First"), sideChat("b", "Second")])
  defer { window.close() }
  w.open("a")
  w.toggleSidebar()
  w.layoutSubtreeIfNeeded()
  func move(_ side: Pane, _ other: Pane) {
    w.recordMove(from: w.tabs.arrangement) {
      if let tab = w.tabs.active { w.tabs.layouts[tab] = .split(UUID(), false, 0.5, .pane(side), .pane(other)) }
    }
    w.displayTab()
    w.layoutSubtreeIfNeeded()
  }
  w.presentSidebarUndo(.archived, operations: [{}])
  w.layoutSubtreeIfNeeded()
  #expect(!w.sidebarUndoLine.isHidden && w.sidebarUndoLine.superview === w.canvas)
  move(.chat("a"), .chat("b"))
  #expect(w.moveNotice.superview === w.canvas && w.sidebarUndo == nil && w.sidebarUndoLine.isHidden)
  let moved = w.moveNotice.frame
  w.presentSidebarUndo(.done, operations: [{}])
  w.layoutSubtreeIfNeeded()
  #expect(w.moveNotice.superview == nil && !w.sidebarUndoLine.isHidden)
  #expect(abs(w.sidebarUndoLine.frame.maxY - moved.maxY) <= 1 && abs(w.sidebarUndoLine.frame.midX - moved.midX) <= 1)
}
