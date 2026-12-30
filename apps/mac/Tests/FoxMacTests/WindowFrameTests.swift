import AppKit
@testable import FoxKit
import Testing

@testable import FoxMac

@Test @MainActor func windowFrameKeepsProjectScopeAndTabActionsTogether() throws {
  let workspace = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
  let trail = Project(id: "trail", name: "trail-map", path: "/sample/trail-map")
  let notes = Project(id: "notes", name: "field-notes", path: "/sample/field-notes")
  let chat = Chat(id: "chat", projectID: trail.id, title: "Fix the distance function",
    status: .idle, updatedAt: .now)
  workspace.update(.init(projects: [trail, notes], chats: [chat]))
  workspace.open(chat.id)
  workspace.setFrameSize(NSSize(width: 1440, height: 900))
  workspace.layoutSubtreeIfNeeded()
  #expect(workspace.undoClose.isHidden)
  #expect(workspace.foxMenu.image?.isTemplate == true)
  #expect(workspace.sidebarListSwitch.toolTip == "Show project folders")
  #expect(workspace.sidebar.usesFolderList == false)
  workspace.sidebarListSwitch.invoke()
  #expect(workspace.sidebar.usesFolderList)
  #expect(workspace.sidebarFilterMenu().items.filter { !$0.isSeparatorItem }.map(\.title)
    == ["Add project", "All projects", "No project", "trail-map", "field-notes"])
  let tab = try #require(workspace.tabs.active)
  #expect(workspace.tabMenu(tab).items.filter { !$0.isSeparatorItem }.map(\.title)
    == ["Rename", "Mark as unread", "Mute", "Close", "Close others"])
  workspace.perform(.mute, on: tab)
  #expect(workspace.p.mutedChats == [chat.id])
  #expect(workspace.tabMenu(tab).items.contains { $0.title == "Unmute" })
  workspace.perform(.mute, on: tab)
  #expect(workspace.p.mutedChats?.isEmpty == true)
  workspace.close(tab)
  workspace.layoutSubtreeIfNeeded()
  #expect(!workspace.undoClose.isHidden)
  workspace.reopenClosedTab()
  workspace.layoutSubtreeIfNeeded()
  #expect(workspace.undoClose.isHidden)
}

@Test @MainActor func windowFrameShelvesStayAtTheBottomAndKeepTheirDisclosure() throws {
  let workspace = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
  let trail = Project(id: "trail", name: "trail-map", path: "/sample/trail-map")
  let idle = Chat(id: "idle", projectID: trail.id, title: "Fix the distance function",
    status: .idle, updatedAt: .now)
  let settled = Chat(id: "settled", projectID: trail.id, title: "Clean up route labels",
    status: .done, updatedAt: .now, settledOverride: "settled")
  workspace.update(.init(projects: [trail], chats: [idle, settled]))
  workspace.open(idle.id)
  workspace.setFrameSize(NSSize(width: 1440, height: 900))
  workspace.layoutSubtreeIfNeeded()
  let sidebar = workspace.sidebar
  let row = try #require(sidebar.entries.firstIndex { $0.name == "Settled" })
  #expect(sidebar.entries[row].countLabel == "1")
  #expect(!sidebar.entries.contains { $0.chat?.id == settled.id })
  let rect = sidebar.table.rect(ofRow: row)
  #expect(abs(sidebar.bounds.height - rect.maxY) <= 8)
  let cell = try #require(sidebar.tableView(sidebar.table, viewFor: nil, row: row))
  try #require(cell.subviews.compactMap { $0 as? SidebarAction }.first).invoke()
  #expect(sidebar.entries.contains { $0.chat?.id == settled.id })
  let restored = try JSONDecoder().decode(Tabs.self, from: JSONEncoder().encode(workspace.tabs))
  #expect(restored.expandedSidebarShelves == ["Settled"])
}

@Test @MainActor func windowFrameProjectFilterRestoresAndSearchesTheSameChoices() throws {
  let workspace = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
  let trail = Project(id: "trail", name: "trail-map", path: "/sample/trail-map")
  let notes = Project(id: "notes", name: "field-notes", path: "/sample/field-notes")
  workspace.update(.init(projects: [trail, notes]))
  workspace.sidebarListSwitch.invoke()
  let filter = workspace.sidebarFilterMenu()
  let popup = WindowFrameMenu(filter, style: workspace.s, width: 280, searchProjects: true)
  popup.showMatching(" FieLd ")
  #expect(popup.visibleTitles == ["field-notes"])
  popup.showMatching("unknown")
  #expect(popup.visibleTitles.isEmpty)
  try #require(filter.item(withTitle: "field-notes") as? ChatMenuItem).invokeChatAction()
  try #require(filter.item(withTitle: "No project") as? ChatMenuItem).invokeChatAction()
  #expect(workspace.tabs.sidebarProjectScope == [notes.id])
  #expect(workspace.tabs.sidebarIncludesNoProject)
  let restored = try JSONDecoder().decode(Tabs.self, from: JSONEncoder().encode(workspace.tabs))
  let reopened = Workspace(FixtureServer(), Preferences(), restored, live: false)
  #expect(reopened.sidebar.scopeContains(notes.id))
  #expect(reopened.sidebar.scopeContains(nil))
  #expect(!reopened.sidebar.scopeContains(trail.id))
  try #require(reopened.sidebarFilterMenu().item(withTitle: "All projects") as? ChatMenuItem).invokeChatAction()
  #expect(reopened.sidebar.scope == .all)
  #expect(reopened.tabs.sidebarProjectScope.isEmpty && !reopened.tabs.sidebarIncludesNoProject)
}

@Test @MainActor func windowFrameProjectMenuAndManagedChatActions() throws {
  let workspace = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
  let trail = Project(id: "trail", name: "trail-map", path: "/sample/trail-map")
  let notes = Project(id: "notes", name: "field-notes", path: "/sample/field-notes")
  let finished = Chat(id: "distance", projectID: trail.id, title: "Fix the distance function",
    status: .done, updatedAt: .now, resultID: "finished", resultAt: .now)
  workspace.update(.init(projects: [trail, notes], chats: [finished]))
  workspace.sidebarProjectPin = { _, _ in }
  let project = workspace.sidebarProjectMenu(notes)
  #expect(project.items.prefix(4).map(\.title) == ["Open tabs", "New chat", "Copy path", "Pin project"])
  try #require(project.item(withTitle: "Open tabs") as? ChatMenuItem).invokeChatAction()
  #expect(workspace.focused?.draft.newChat?.projectID == notes.id)
  var pinned = notes
  pinned.pinnedAt = .now
  #expect(workspace.sidebarProjectMenu(pinned).item(withTitle: "Unpin project") != nil)

  let capability = try JSONDecoder().decode(SidebarCapabilities.self, from: Data("""
    {"environment":{"capabilities":{"threadWorkspaceMoves":true,"peerLinks":true}},
     "managedPolicy":{"limits":{"linkedEnvironments":false}},
     "settings":{"threadGroupsEnabled":false,"snoozePresets":[{"kind":"after","minutes":90}]}}
    """.utf8))
  workspace.applySidebarCapabilities(capability)
  workspace.sidebar.canSaveSkills = true
  workspace.sidebar.hasRegenerateTitle = true
  let row = try #require(workspace.sidebar.entries.firstIndex { $0.chat?.id == finished.id })
  let menu = workspace.sidebar.contextMenu(row)
  #expect(menu.item(withTitle: "Continue on another machine…") == nil)
  #expect(menu.item(withTitle: "Save as skill…")?.isEnabled == true)
  #expect(menu.item(withTitle: "Move to project…")?.isEnabled == true)
  #expect(menu.item(withTitle: "Mark unread")?.isEnabled == true)
  #expect(menu.item(withTitle: "Snooze")?.submenu?.items.filter { !$0.isSeparatorItem }.map(\.title)
    == ["In 90 minutes", "Custom…"])
  workspace.connected = false
  let disconnected = workspace.sidebar.contextMenu(row)
  #expect(disconnected.item(withTitle: "Archive")?.isEnabled == false)
  #expect(disconnected.item(withTitle: "Rename…")?.isEnabled == false)
  #expect(disconnected.item(withTitle: "Snooze")?.isEnabled == false)
}

@Test func windowFrameSnoozeResolvesClockAndDurationChoices() throws {
  var calendar = Calendar(identifier: .gregorian)
  calendar.timeZone = try #require(TimeZone(identifier: "America/Los_Angeles"))
  let now = try #require(calendar.date(from: DateComponents(year: 2026, month: 12, day: 30, hour: 20)))
  let choices = SidebarSnoozePreset.choices(SidebarSnoozePreset.defaults, now: now, calendar: calendar)
  #expect(choices.map(\.label) == ["In 1 hour", "In 3 hours", "Tomorrow", "Next week"])
  #expect(choices.first?.date == now.addingTimeInterval(3600))
  #expect(calendar.component(.hour, from: choices[2].date) == 9)
  #expect(calendar.component(.weekday, from: choices[3].date) == 2)
  #expect(SidebarSkill(name: "trail-notes", description: "Summarize a trail", instructions: "Check the map").isValid)
  #expect(!SidebarSkill(name: "Trail notes", description: "Summarize a trail", instructions: "Check the map").isValid)
}
