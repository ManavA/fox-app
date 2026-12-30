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
  let snoozed = Chat(id: "snoozed", projectID: trail.id, title: "Review weekend trails",
    status: .idle, updatedAt: .now, snoozedUntil: .now.addingTimeInterval(10_800))
  workspace.update(.init(projects: [trail], chats: [idle, settled, snoozed]))
  workspace.open(idle.id)
  workspace.setFrameSize(NSSize(width: 1440, height: 900))
  workspace.layoutSubtreeIfNeeded()
  let sidebar = workspace.sidebar
  let row = try #require(sidebar.entries.firstIndex { $0.name == "Settled" })
  #expect(sidebar.entries[row].countLabel == "1")
  #expect(!sidebar.entries.contains { $0.chat?.id == settled.id })
  let rect = sidebar.table.rect(ofRow: row)
  let rowView = try #require(sidebar.table.rowView(atRow: row, makeIfNecessary: true))
  #expect(abs(sidebar.bounds.height - rect.maxY) <= 8)
  #expect(rowView.frame == rect)
  let cell = try #require(sidebar.tableView(sidebar.table, viewFor: nil, row: row))
  try #require(cell.subviews.compactMap { $0 as? SidebarAction }.first).invoke()
  #expect(sidebar.entries.contains { $0.chat?.id == settled.id })
  let restored = try JSONDecoder().decode(Tabs.self, from: JSONEncoder().encode(workspace.tabs))
  #expect(restored.expandedSidebarShelves == ["Settled"])
  let snoozedShelf = try #require(sidebar.entries.firstIndex { $0.name == "Snoozed" })
  let shelf = try #require(sidebar.tableView(sidebar.table, viewFor: nil, row: snoozedShelf))
  try #require(shelf.subviews.compactMap { $0 as? SidebarAction }.first).invoke()
  let snoozedRow = try #require(sidebar.entries.firstIndex { $0.chat?.id == snoozed.id })
  let snoozedCell = try #require(sidebar.tableView(sidebar.table, viewFor: nil, row: snoozedRow))
  #expect(snoozedCell.subviews.compactMap { $0 as? NSTextField }.contains { $0.stringValue == "3h" })
  #expect(snoozedCell.subviews.compactMap { $0 as? NSImageView }
    .contains { $0.accessibilityLabel() == "Time until wake" })
  var woke: String?
  sidebar.snooze = { woke = $0.id }
  let hover = try #require(NSEvent.enterExitEvent(with: .mouseEntered, location: .zero, modifierFlags: [],
    timestamp: 0, windowNumber: 0, context: nil, eventNumber: 1, trackingNumber: 1, userData: nil))
  snoozedCell.mouseEntered(with: hover)
  let wake = try #require(snoozedCell.subviews.flatMap(\.subviews).compactMap { $0 as? ActionButton }
    .first { $0.accessibilityLabel() == "Wake chat now" })
  wake.invoke()
  #expect(woke == snoozed.id)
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
  try #require(filter.item(withTitle: "trail-map") as? ChatMenuItem).invokeChatAction()
  #expect(workspace.tabs.sidebarProjectScope == [trail.id])
  try #require(filter.item(withTitle: "trail-map") as? ChatMenuItem).invokeChatAction()
  #expect(workspace.tabs.sidebarProjectScope == [trail.id])
  try #require(filter.item(withTitle: "field-notes") as? ChatMenuItem).invokeChatAction()
  workspace.selectSidebarProject(nil, extending: true)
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
  let filterRow = try #require(workspace.sidebarFilterMenu().item(withTitle: "field-notes") as? ChatMenuItem)
  #expect(filterRow.pinAction?.title == "Pin project")
  #expect(filterRow.rowActions?.item(withTitle: "Open tabs") != nil)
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

@Test @MainActor func windowFrameKeyboardSearchAndWaitingPicker() throws {
  let workspace = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
  let trail = Project(id: "trail", name: "trail-map", path: "/sample/trail-map")
  let alpha = Chat(id: "alpha", projectID: trail.id, title: "Trail labels", status: .needsYou, updatedAt: .now)
  let beta = Chat(id: "beta", projectID: trail.id, title: "Trail distances", status: .needsYou,
    updatedAt: .now.addingTimeInterval(-60))
  let idle = Chat(id: "idle", projectID: trail.id, title: "Map", status: .idle, updatedAt: .now)
  workspace.update(.init(projects: [trail], chats: [idle, alpha, beta]))
  workspace.open(idle.id)
  workspace.needsAttention.invoke()
  #expect(workspace.current?.id == idle.id)
  let attention = workspace.sidebarAttentionMenu()
  #expect(attention.items.map(\.title) == [alpha.title, beta.title])
  try #require(attention.item(withTitle: beta.title) as? ChatMenuItem).invokeChatAction()
  #expect(workspace.current?.id == beta.id)
  workspace.open(idle.id)
  workspace.sidebarQuery.stringValue = "Trail"
  workspace.searchSidebar()
  let editor = NSTextView()
  let delegate: any NSTextFieldDelegate = workspace
  #expect(delegate.control?(workspace.sidebarQuery, textView: editor,
    doCommandBy: #selector(NSResponder.moveDown(_:))) == true)
  #expect(workspace.current?.id == idle.id)
  #expect(delegate.control?(workspace.sidebarQuery, textView: editor,
    doCommandBy: #selector(NSResponder.moveDown(_:))) == true)
  #expect(delegate.control?(workspace.sidebarQuery, textView: editor,
    doCommandBy: #selector(NSResponder.insertNewline(_:))) == true)
  #expect(workspace.current?.id == beta.id)
  #expect(workspace.p.sidebarRecentQueries == ["Trail"])
}

@Test @MainActor func windowFrameOnlyClosesServerVerifiedUnusedTerminals() async throws {
  let workspace = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
  let trail = Project(id: "trail", name: "trail-map", path: "/sample/trail-map")
  let chat = Chat(id: "chat", projectID: trail.id, title: "Fix the distance function", status: .idle, updatedAt: .now)
  workspace.update(.init(projects: [trail], chats: [chat]))
  let used = workspace.tabs.insert(.pane(.terminal(chat.id, "idle")))
  let saved = workspace.tabs.insert(.pane(.terminal(chat.id, "saved")))
  let uncertain = workspace.tabs.insert(.pane(.terminal(chat.id, "error")))
  let unused = workspace.tabs.insert(.pane(.terminal(chat.id, "unused")))
  workspace.terminals = try JSONDecoder().decode([TerminalInfo].self, from: Data("""
    [{"threadId":"chat","terminalId":"idle","cwd":"/sample/trail-map","label":"Idle",
      "status":"running","hasRunningSubprocess":false}]
    """.utf8))
  var checked = [String]()
  workspace.sidebarTerminalInspect = { ref, checkUnused in
    #expect(checkUnused)
    checked.append(ref.terminalID)
    if ref.terminalID == "error" { throw FoxClientError.disconnected }
    return .init(title: nil, unused: ref.terminalID == "unused")
  }
  await workspace.closeUnusedWorkspaceTabs()
  #expect(checked == ["saved", "error", "unused"])
  #expect(workspace.tabs.layouts[used] != nil)
  #expect(workspace.tabs.layouts[saved] != nil)
  #expect(workspace.tabs.layouts[uncertain] != nil)
  #expect(workspace.tabs.layouts[unused] == nil)
}

@Test @MainActor func windowFrameCloseOthersWaitsForBusyTerminalConfirmation() async throws {
  let workspace = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
  let project = Project(id: "notes", name: "field-notes", path: "/sample/field-notes")
  let chat = Chat(id: "chat", projectID: project.id, title: "Map notes", status: .idle, updatedAt: .now)
  workspace.update(.init(projects: [project], chats: [chat]))
  let keep = try #require(workspace.tabs.active)
  let idle = workspace.tabs.insert(.pane(.terminal(chat.id, "idle")))
  let busy = workspace.tabs.insert(.pane(.terminal(chat.id, "busy")))
  workspace.terminals = try JSONDecoder().decode([TerminalInfo].self, from: Data("""
    [{"threadId":"chat","terminalId":"idle","cwd":"/sample/field-notes","label":"Idle",
      "status":"running","hasRunningSubprocess":false},
     {"threadId":"chat","terminalId":"busy","cwd":"/sample/field-notes","label":"Shell",
      "status":"running","hasRunningSubprocess":true}]
    """.utf8))
  var approved = false
  var prompts = [[String]]()
  var closed = [String]()
  workspace.sidebarTerminalInspect = { ref, checkUnused in
    #expect(ref.terminalID == "busy")
    #expect(!checkUnused)
    return .init(title: "Trail checks")
  }
  workspace.sidebarTerminalConfirmation = { labels in
    prompts.append(labels)
    return approved
  }
  workspace.sidebarTerminalClose = { closed.append($0.terminalID) }
  await workspace.closeOtherWorkspaceTabs(keeping: keep)
  #expect(workspace.tabs.ids == [keep, idle, busy])
  #expect(closed.isEmpty)
  approved = true
  await workspace.closeOtherWorkspaceTabs(keeping: keep)
  #expect(prompts == [["Trail checks"], ["Trail checks"]])
  #expect(closed == ["idle", "busy"])
  #expect(workspace.tabs.ids == [keep])
  #expect(workspace.tabs.active == keep)
}

@Test @MainActor func windowFrameShelvingAdvancesOnlyAfterSave() async throws {
  let workspace = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
  let trail = Project(id: "trail", name: "trail-map", path: "/sample/trail-map")
  let alpha = Chat(id: "alpha", projectID: trail.id, title: "Trail labels", status: .idle, updatedAt: .now)
  let beta = Chat(id: "beta", projectID: trail.id, title: "Trail distances", status: .idle,
    updatedAt: .now.addingTimeInterval(-60))
  workspace.update(.init(projects: [trail], chats: [alpha, beta]))
  workspace.open(alpha.id)
  var fail = true
  var requests = [String]()
  let until = Date.now.addingTimeInterval(3600)
  workspace.sidebarShelfRequest = { action, id, date in
    #expect(id == alpha.id)
    #expect(workspace.current?.id == alpha.id)
    #expect(date == (action == "thread.snooze" ? until : nil))
    requests.append(action)
    if fail { throw FoxClientError.disconnected }
  }
  await workspace.saveSidebarShelf("thread.settle", chats: [alpha])
  #expect(workspace.current?.id == alpha.id)
  fail = false
  await workspace.saveSidebarShelf("thread.settle", chats: [alpha])
  #expect(workspace.current?.id == beta.id)
  workspace.open(alpha.id)
  await workspace.saveSidebarShelf("thread.snooze", chats: [alpha], until: until)
  #expect(workspace.current?.id == beta.id)
  #expect(requests == ["thread.settle", "thread.settle", "thread.snooze"])
}

@Test @MainActor func windowFrameActiveUnreadIsSentWhenLeavingTheTab() async throws {
  let server = FixtureServer()
  try await server.send(.newProject(id: "sample-trail", title: "trail-map", path: "/sample/trail-map"))
  try await server.send(.newChat(projectID: "sample-trail", id: "alpha", title: "Trail labels"))
  try await server.send(.newChat(projectID: "sample-trail", id: "beta", title: "Trail distances"))
  let snapshots = server.shell()
  var observer = snapshots.makeAsyncIterator()
  let initial = try #require(try await observer.next())
  var state = initial
  state.chats = initial.chats.filter { $0.projectID == "sample-trail" }
  state.projects = initial.projects.filter { $0.id == "sample-trail" }
  let workspace = Workspace(server, Preferences(), Tabs(), live: false)
  workspace.update(state)
  workspace.open("alpha")
  let tab = try #require(workspace.tabs.active)
  workspace.perform(.markUnread, on: tab)
  #expect(workspace.tabs.unreadTabs == [tab])
  var before = server.shell().makeAsyncIterator()
  #expect(try await before.next()?.chats.first { $0.id == "alpha" }?.unread == false)
  workspace.open("beta")
  let changed = try await withThrowingTaskGroup(of: Bool.self) { group in
    group.addTask {
      for try await shell in snapshots {
        if shell.chats.first(where: { $0.id == "alpha" })?.unread == true { return true }
      }
      return false
    }
    group.addTask {
      try await Task.sleep(for: .seconds(2))
      return false
    }
    let change = try await group.next() ?? false
    group.cancelAll()
    return change
  }
  #expect(changed)
  workspace.selectTab(tab)
  #expect(workspace.tabs.unreadTabs.isEmpty)
}

@Test func windowFrameWaitingRowsDescribeThePendingRequest() throws {
  let decoder = JSONDecoder()
  for (kind, summary, detail, reason) in [
    ("user_input", "Which units?", "Asks: Which units?", "Trail map has a question"),
    ("command", "git diff --stat", "Wants to run git diff --stat", "Trail map asks for permission"),
  ] {
    let wire = try decoder.decode(WireThread.self, from: Data("""
      {"id":"chat","projectId":"trail","title":"Trail map","status":"waiting","updatedAt":"2026-12-30T10:20:00Z",
       "lineage":{},"pendingRuntimeRequest":{"id":"request","kind":"\(kind)","summary":"\(summary)",
       "createdAt":"2026-12-30T10:20:00Z"}}
      """.utf8))
    #expect(wire.row.sidebarRequestDetail == detail)
    #expect(wire.row.sidebarAttentionReason == reason)
  }
}
