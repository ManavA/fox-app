import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

private func project(_ id: String, _ day: Double = 0, archived: Bool = false) -> Project {
  var project = Project(id: id, name: id, path: "/sample/" + id)
  project.createdAt = Date(timeIntervalSince1970: day * 86_400)
  project.archivedAt = archived ? .now : nil
  return project
}

private func chat(_ id: String, _ project: String) -> Chat {
  Chat(id: id, projectID: project, title: id, status: .idle, updatedAt: .now)
}

@MainActor private func stage(_ projects: [Project], _ chats: [Chat]) -> Workspace {
  var preferences = Preferences()
  preferences.sidebarAgentsByState = true
  let w = Workspace(FixtureServer(), preferences, Tabs(), live: false)
  w.frame = NSRect(x: 0, y: 0, width: 1000, height: 700)
  w.connected = true
  w.permissions = ["orchestration:operate", "orchestration:read", "terminal:operate", "terminal:read"]
  w.update(.init(projects: projects, chats: chats))
  w.layoutSubtreeIfNeeded()
  return w
}

@MainActor private func bare(_ w: Workspace) -> [String] { w.sidebar.entries.filter(\.bareProject).map(\.name) }

@Test @MainActor func aSidebarProjectWithoutChatsHasItsOwnSection() throws {
  let w = stage([project("used"), project("fresh"), project("hidden", archived: true)], [chat("one", "used")])
  #expect(bare(w) == ["fresh"])
  let names = w.sidebar.entries.map(\.name)
  let heading = try #require(names.firstIndex(of: "Projects")), idle = try #require(names.firstIndex(of: "Idle"))
  #expect(heading > idle && w.sidebar.entries[heading].count == 1)
  var shell = w.shell
  shell.chats.append(chat("two", "fresh"))
  w.update(shell)
  #expect(bare(w).isEmpty && !w.sidebar.entries.contains { $0.name == "Projects" })
  shell.chats.removeLast()
  w.update(shell)
  #expect(bare(w) == ["fresh"])
}

@Test @MainActor func aSidebarProjectShowsWithoutAnyChatAndOnEveryComputer() {
  let peer = ShellState(projects: [project("away")], chats: []).marked("laptop")
  let w = stage([project("first")] + peer.projects, [])
  #expect(Set(bare(w)) == ["first", "away"] && !w.sidebar.entries.contains { $0.name == "No chats yet" })
}

@Test @MainActor func aSidebarProjectRowStartsAChatByClickAndReturn() throws {
  let w = stage([project("used"), project("fresh")], [chat("one", "used")])
  var made = [String]()
  w.sidebar.create = { made.append($0.id) }
  let row = try #require(w.sidebar.entries.firstIndex { $0.bareProject })
  let cell = try #require(w.sidebar.table.view(atColumn: 0, row: row, makeIfNecessary: true))
  try #require(cell.subviews.compactMap { $0 as? SidebarAction }.first).invoke()
  #expect(w.sidebar.tableView(w.sidebar.table, shouldSelectRow: row))
  #expect(w.sidebar.table.rowKey?(row, false) == true)
  #expect(made == ["fresh", "fresh"])
  let item = try #require(w.sidebar.dragItem(row))
  #expect(item.string(forType: SourceList.projectType) == "fresh")
}

@Test @MainActor func aSidebarProjectMenuNeverDeletes() async throws {
  let w = stage([project("fresh")], [])
  var sent = [[String: JSONValue]]()
  w.sidebarProjectChange = { sent.append($0) }
  let row = try #require(w.sidebar.entries.firstIndex { $0.bareProject })
  let menu = w.sidebar.contextMenu(row)
  for title in ["New chat", "Open terminal", "Show in Finder", "Project settings", "Remove from the list"] {
    #expect(menu.item(withTitle: title) != nil, "\(title)")
  }
  w.removeFromList(w.shell.projects[0])
  for _ in 0..<80 where sent.isEmpty { try await Task.sleep(for: .milliseconds(25)) }
  #expect(sent.count == 1 && sent[0]["type"] == .string("project.update") && sent[0]["archived"] == .bool(true))
}

@Test @MainActor func aSidebarShowsTheNewestFiveProjectsAndThenAll() throws {
  let w = stage((1...7).map { project("p\($0)", Double($0)) }, [])
  #expect(bare(w) == ["p7", "p6", "p5", "p4", "p3"])
  let row = try #require(w.sidebar.entries.firstIndex { $0.fold == "Projects" })
  #expect(w.sidebar.entries[row].name == "Show all")
  let cell = try #require(w.sidebar.table.view(atColumn: 0, row: row, makeIfNecessary: true))
  try #require(foxViews(cell).compactMap { $0 as? ActionButton }.first).invoke()
  #expect(bare(w).count == 7 && w.sidebar.entries.contains { $0.name == "Show less" })
}

@Test @MainActor func aSidebarSearchAndFilterFindProjectsWithoutChats() {
  let w = stage((1...7).map { project("p\($0)", Double($0)) } + [project("used")], [chat("one", "used")])
  w.sidebar.setSearch("p1")
  #expect(bare(w) == ["p1"])
  w.sidebar.setSearch("")
  w.sidebar.scope = .project("p2")
  #expect(bare(w) == ["p2"])
  w.sidebar.scope = .all
  w.sidebar.filter = .working
  #expect(bare(w).isEmpty)
}

@Test @MainActor func aSidebarByProjectOffersANewChatUnderAnEmptyProject() throws {
  let w = stage([project("used"), project("fresh"), project("hidden", archived: true)], [chat("one", "used")])
  w.flipProjects()
  w.update(w.shell)
  var made = [String]()
  w.sidebar.create = { made.append($0.id) }
  let names = w.sidebar.entries.map(\.name)
  let row = try #require(names.firstIndex(of: "fresh"))
  try #require(names.count > row + 1, "\(names)")
  #expect(names[row + 1] == "New chat" && names.filter { $0 == "New chat" }.count == 1 && !names.contains("hidden"))
  w.sidebar.entries[row + 1].quickAction?()
  #expect(made == ["fresh"])
}

@MainActor private func wait(_ done: () -> Bool) async throws {
  for _ in 0..<120 where !done() { try await Task.sleep(for: .milliseconds(25)) }
  #expect(done())
}

@Test @MainActor func aRemovedSidebarProjectLeavesWithItsChatsAndUndoBringsBothBack() async throws {
  let w = stage([project("invoice-demo"), project("other")], [chat("one", "invoice-demo"), chat("two", "other")])
  w.open("two")
  var sent = [JSONValue?]()
  w.sidebarProjectChange = { sent.append($0["archived"]) }
  w.removeFromList(w.shell.projects[0])
  try await wait { w.sidebarUndo != nil }
  w.layoutSubtreeIfNeeded()
  #expect(w.sidebarUndoLabel == "invoice-demo removed from the list. The files stay.")
  #expect(!w.sidebarUndoLine.isHidden && w.sidebarUndoLine.superview === w.rail)
  let label = w.sidebarUndoLine.label
  let before = NativeStrings.choice
  defer { NativeStrings.choice = before }
  for language in NativeStrings.languages {
    NativeStrings.choice = language
    w.needsLayout = true
    w.layoutSubtreeIfNeeded()
    label.maximumNumberOfLines = 0
    #expect(label.cell!.cellSize(forBounds: NSRect(x: 0, y: 0, width: label.frame.width, height: 400)).height <= label.frame.height, "\(language)")
  }
  NativeStrings.choice = before
  #expect(w.sidebar.entries.compactMap(\.chat).map(\.id) == ["two"])
  await w.undoSidebarAction()
  #expect(sent == [.bool(true), .bool(false)] && w.sidebarUndo == nil)
  #expect(Set(w.sidebar.entries.compactMap(\.chat).map(\.id)) == ["one", "two"])
}

@Test @MainActor func aRemovedSidebarProjectKeepsAChatThatNeedsAnAnswer() {
  var asking = chat("asks", "hidden")
  asking.status = .needsYou
  let w = stage([project("hidden", archived: true), project("other")], [asking, chat("quiet", "hidden")])
  #expect(w.sidebar.entries.compactMap(\.chat).map(\.id) == ["asks"])
  w.sidebar.setSearch("quiet")
  #expect(w.sidebar.entries.compactMap(\.chat).map(\.id) == ["quiet"])
}

@Test @MainActor func anEmptySidebarOffersTheRemovedProjects() async throws {
  let w = stage([project("invoice-demo", archived: true)], [chat("one", "invoice-demo")])
  w.newChat()
  w.update(w.shell)
  w.sidebarProjectChange = { _ in }
  #expect(w.sidebar.entries.map(\.name) == ["No projects in the list", "Show removed projects"])
  #expect(w.sidebar.entries[0].isEmptyNotice)
  w.sidebar.entries[1].quickAction?()
  #expect(w.sidebar.entries.map(\.name) == ["Removed projects", "invoice-demo"])
  w.sidebar.entries[1].quickAction?()
  try await wait { w.sidebar.entries.contains { $0.chat?.id == "one" } }
  #expect(w.shell.projects[0].archivedAt == nil)
}

@Test @MainActor func addingTheFolderOfARemovedProjectBringsItBackWithItsChats() async throws {
  let w = stage([project("invoice-demo", archived: true)], [chat("one", "invoice-demo")])
  w.newChat()
  w.update(w.shell)
  var sent = [[String: JSONValue]]()
  w.sidebarProjectChange = { sent.append($0) }
  w.addFolder(URL(filePath: "/sample/invoice-demo", directoryHint: .isDirectory))
  try await wait { w.sidebar.entries.contains { $0.chat?.id == "one" } }
  #expect(sent.count == 1 && sent[0]["projectId"] == .string("invoice-demo") && sent[0]["archived"] == .bool(false))
  #expect(w.shell.projects.count == 1)
  let again = try await w.registerFolder("/sample/invoice-demo/", on: nil, server: w.server)
  #expect(again.id == "invoice-demo" && sent.count == 1)
  let id = try await w.addProject(at: "/sample/fresh", named: "fresh", server: w.server)
  #expect(id != "invoice-demo")
}

@Test @MainActor func aRemovedProjectOfAnotherComputerDoesNotAnswerForThisOne() {
  let peer = ShellState(projects: [project("away", archived: true)], chats: []).marked("laptop")
  let w = stage(peer.projects, [])
  #expect(w.project(at: "/sample/away", on: nil) == nil && w.project(at: "/sample/away", on: "laptop") != nil)
}

@Test @MainActor func titlesThinkingAndFailuresAreTranslated() {
  let keys = ["Archive “%1$@”?", "Archive %1$@ chats?", "Delete “%1$@”?", "Delete %1$@ chats?", "Could not reach the server",
    "Could not reach this address.", "Low", "Medium", "High", "Extra high", "Minimal", "Max", "Ultra", "Context Window",
    "%1$@ removed from the list. The files stay.", "No projects in the list", "Show removed projects"]
  let same: Set = ["Max", "Ultra", "Minimal"]
  for language in NativeStrings.languages where language != "en" {
    for key in keys where !same.contains(key) {
      #expect(NativeStrings.text(key, language: language) != key, "\(key) \(language)")
    }
  }
  let before = NativeStrings.choice
  NativeStrings.choice = "de"
  defer { NativeStrings.choice = before }
  let high = ModelPickerValue(value: .choice("high"), label: "High", detail: "Greater reasoning depth")
  #expect(high.title == "Hoch" && high.thinkingDetail == NativeStrings.text("Takes more time and uses more of your limit."))
  #expect(high.thinkingDetail != "Greater reasoning depth" && said("Delete %1$@ chats?", "3") == "3 Chats löschen?")
}
