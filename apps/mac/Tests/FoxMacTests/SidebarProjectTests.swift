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
  w.sidebarListSwitch.invoke()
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
