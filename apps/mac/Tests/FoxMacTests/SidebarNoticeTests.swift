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
    pill.words.invoke()
    #expect(asked.isEmpty)
    #expect(pill.words.label.stringValue == "Waits for 2 chats")
    #expect(!pill.now.isHidden)
    pill.now.invoke()
    #expect(asked == [true])

    let idle = UpdatePill(w.s) { asked.append($0) }
    idle.show(waitingFor: 0)
    idle.words.invoke()
    #expect(asked == [true, false])
    #expect(idle.state == .trying)
    idle.settle()
    #expect(idle.words.label.stringValue == "Waits for running work")

    let counting = UpdatePill(w.s) { asked.append($0) }
    counting.explain("Restarting in 40 s", counting: true)
    #expect(counting.words.label.stringValue == "Restarting in 40 s")
    counting.explain("Fox 9 is ready.", counting: false)
    #expect(counting.words.label.stringValue == "Restart to update")
    #expect(counting.words.toolTip == "Fox 9 is ready.")
  }
#endif
