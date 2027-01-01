import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

extension Workspace {
  func flipProjects() { changeList { $0.organize = $0.organize == .project ? .status : .project } }
}

@MainActor private func mixed() -> [Chat] {
  var pinned = sideChat("pinned", "Pinned", ago: 50), grouped = sideChat("grouped", "Grouped", ago: 40)
  pinned.pinnedAt = .now
  grouped.namedGroup = NamedChatGroup(id: "own", name: "Own group")
  var groupedAsk = sideChat("grouped-ask", "Grouped question", .needsYou, ago: 45)
  groupedAsk.namedGroup = grouped.namedGroup
  var done = sideChat("done", "Settled", .done, ago: 90), asleep = sideChat("asleep", "Asleep", ago: 80)
  done.settledOverride = "settled"
  asleep.snoozedUntil = .now.addingTimeInterval(3600)
  var helper = sideChat("helper", "Helper", .working, ago: 5), asking = sideChat("asking", "Asking helper", .needsYou, ago: 6)
  helper.parentID = "lead"
  asking.parentID = "lead"
  var loose = sideChat("loose", "No project", ago: 12)
  loose.projectID = "gone"
  return [pinned, grouped, groupedAsk, done, asleep, sideChat("lead", "Lead", .working, ago: 7), helper, asking, loose,
    sideChat("ask", "Question", .needsYou, ago: 20), sideChat("old", "Long ago", ago: 40 * 86_400),
    sideChat("week", "Some days ago", ago: 3 * 86_400), sideChat("new", "Fresh result", .done)]
}

@MainActor private func mixedStage() -> (Workspace, NSWindow) {
  let (w, window) = sideStage(mixed())
  w.update(.init(projects: w.shell.projects, chats: mixed(), groups: [.init(id: "lead", title: "Lead", workerIDs: ["helper", "asking"])]))
  return (w, window)
}

@MainActor private func shown(_ w: Workspace) -> [String] { w.sidebar.entries.compactMap(\.chat?.id) }
@MainActor private func headings(_ w: Workspace) -> [String] {
  w.sidebar.entries.filter { $0.chat == nil && ($0.agentSection || $0.project != nil || $0.shelf) }.map(\.title)
}
@MainActor private func pick(_ w: Workspace, _ title: String) throws {
  try #require(w.sidebarViewMenu().item(withTitle: title) as? ChatMenuItem).invokeChatAction()
}

@Test @MainActor func aSidebarViewShowsEachChatOnceInEveryCombination() {
  let (w, window) = mixedStage()
  defer { window.close() }
  let all = Set(mixed().map(\.id))
  for organize in SidebarOrganization.allCases {
    for sort in [nil] + SidebarSort.allCases.map(Optional.some) {
      for flags in 0..<16 {
        w.changeList {
          $0 = SidebarView()
          $0.organize = organize
          $0.sort = sort
          $0.hidesFinished = flags & 1 != 0
          $0.hidesHelpers = flags & 2 != 0
          $0.hidesEmptyProjects = flags & 4 != 0
          $0.oneLine = flags & 8 != 0
        }
        w.sidebar.expandedShelves = [w.sidebar.foldKey("Settled"), w.sidebar.foldKey("Snoozed")]
        w.updateSidebar()
        var expected = all
        if flags & 1 != 0 { expected.remove("done") }
        if flags & 2 != 0 { expected.remove("helper") }
        let ids = shown(w), name = "\(organize) \(sort?.rawValue ?? "none") \(flags)"
        #expect(ids.count == expected.count && Set(ids) == expected, "\(name) extra \(Set(ids).subtracting(expected)) missing \(expected.subtracting(ids)) open \(w.tabs.active ?? "none")")
        let first = w.sidebar.entries.first { $0.agentSection || $0.project != nil }
        #expect(first?.name == "Needs you", "\(name)")
      }
    }
  }
}

@Test @MainActor func aSidebarViewKeepsQuestionsOnTopOfFoldedGroups() {
  let (w, window) = mixedStage()
  defer { window.close() }
  w.changeList { $0.organize = .project }
  w.sidebar.toggleProject("trail")
  #expect(["ask", "grouped-ask", "lead", "asking"].allSatisfy(shown(w).contains) && !shown(w).contains("old"), "\(shown(w))")
  w.changeList { $0.organize = .status }
  #expect(shown(w).contains("old"))
  w.changeList { $0.organize = .project }
  #expect(!shown(w).contains("old"))
  let restored = w.tabs.expandedSidebarShelves
  let (again, second) = mixedStage()
  defer { second.close() }
  again.p.list.organize = .project
  again.sidebar.expandedShelves = restored
  again.sidebar.opened = []
  again.update(ShellState())
  again.applyList(again.p.sidebarView)
  again.update(w.shell)
  #expect(!shown(again).contains("old"))
}

@Test @MainActor func aSidebarViewSortsAndOffersOnlyFittingOrders() throws {
  var a = sideChat("a", "Banana", ago: 10), b = sideChat("b", "apple", ago: 20), c = sideChat("c", "Cherry", ago: 30)
  a.createdAt = .now.addingTimeInterval(-900)
  b.createdAt = .now.addingTimeInterval(-800)
  c.createdAt = .now.addingTimeInterval(-700)
  let (w, window) = sideStage([a, b, c])
  defer { window.close() }
  #expect(shown(w) == ["a", "b", "c"] && w.sidebarViewMenu().item(withTitle: "Reset to default") == nil)
  try pick(w, "Name")
  #expect(shown(w) == ["b", "a", "c"] && w.sidebarViewMenu().item(withTitle: "Name")?.state == .on)
  try pick(w, "Created")
  #expect(shown(w) == ["c", "b", "a"])
  try pick(w, "Date")
  #expect(w.sidebarViewMenu().item(withTitle: "By hand") == nil && headings(w).first == "Today")
  let on = w.sidebarViewMenu().items.prefix(5).filter { $0.state == .on }.map(\.title)
  #expect(on == ["Date"])
  try pick(w, "Reset to default")
  #expect(w.p.sidebarView == nil && shown(w) == ["a", "b", "c"])
}

@Test @MainActor func aSidebarViewIsSavedAndOldChoicesStay() throws {
  var old = Preferences()
  old.boringSidebarEnabled = true
  old = try JSONDecoder().decode(Preferences.self, from: JSONEncoder().encode(old))
  let w = Workspace(FixtureServer(), old, Tabs(), live: false)
  #expect(w.sidebar.s.sidebarView.organize == .status && w.p.boringSidebarEnabled == true)
  w.changeList { $0.organize = .date; $0.sort = .name; $0.oneLine = true }
  let saved = try JSONDecoder().decode(Preferences.self, from: JSONEncoder().encode(w.p))
  #expect(saved.list == w.p.list && saved.list.organize == .date && saved.list.sort == .name && saved.list.oneLine)
  let future = try JSONDecoder().decode(SidebarView.self, from: Data(#"{"organize":"color","sort":"name"}"#.utf8))
  #expect(future.organize == .status && future.sort == .name)
}

@Test @MainActor func aSidebarViewByDateChangesAtMidnightInTheTimeZone() throws {
  var calendar = Calendar(identifier: .gregorian)
  calendar.timeZone = try #require(TimeZone(identifier: "Asia/Tokyo"))
  let evening = try #require(calendar.date(from: DateComponents(year: 2026, month: 3, day: 10, hour: 23, minute: 59)))
  func chat(_ id: String, hours: Double) -> Chat {
    Chat(id: id, projectID: "trail", title: id, status: .idle, updatedAt: evening.addingTimeInterval(-hours * 3600))
  }
  let chats = [chat("now", hours: 0), chat("yesterday", hours: 25), chat("week", hours: 24 * 7), chat("older", hours: 24 * 8)]
  func titles(_ now: Date) -> [String] { SidebarDays.groups(chats, now: now, calendar: calendar).map { $0.title + $0.chats.map(\.id).joined() } }
  #expect(titles(evening) == ["Todaynow", "Yesterdayyesterday", "Last 7 daysweek", "Olderolder"])
  let midnight = try #require(SidebarDays.midnight(after: evening, calendar: calendar))
  #expect(midnight.timeIntervalSince(evening) == 60)
  #expect(titles(midnight) == ["Yesterdaynow", "Last 7 daysyesterday", "Olderweekolder"])

  let (w, window) = sideStage(chats)
  defer { window.close() }
  w.sidebar.calendar = calendar
  w.sidebar.now = { evening }
  w.changeList { $0.organize = .date }
  #expect(headings(w) == ["Today", "Yesterday", "Last 7 days", "Older"])
  w.sidebar.now = { midnight }
  w.updateSidebar()
  #expect(headings(w) == ["Yesterday", "Last 7 days", "Older"])
}

@Test @MainActor func aSidebarViewMovesOneChatWithoutSortingAgain() {
  var chats = (0..<500).map { index in sideChat("c\(index)", "Chat \(index)", ago: Double(index) * 4000 + 100) }
  let (w, window) = sideStage(chats)
  defer { window.close() }
  var slowest = Duration.zero
  for organize in SidebarOrganization.allCases {
    for sort in organize.sorts {
      let time = ContinuousClock().measure { w.changeList { $0.organize = organize; $0.sort = sort } }
      slowest = max(slowest, time)
    }
  }
  #expect(slowest < .milliseconds(100), "\(slowest)")
  w.changeList { $0.organize = .list; $0.sort = nil }
  #expect(shown(w).count == 500)
  let sorts = w.sidebar.fullSorts
  chats[400].updatedAt = .now
  w.update(.init(projects: w.shell.projects, chats: chats))
  #expect(shown(w).first == "c400" && shown(w).count == 500 && w.sidebar.fullSorts == sorts)
  chats.remove(at: 3)
  w.update(.init(projects: w.shell.projects, chats: chats))
  #expect(!shown(w).contains("c3") && shown(w).count == 499 && w.sidebar.fullSorts == sorts)
}

@Test @MainActor func aSidebarViewDragSetsTheOrderByHand() async throws {
  let (w, window) = sideStage([sideChat("a", "A", ago: 10), sideChat("b", "B", ago: 20), sideChat("c", "C", ago: 30)])
  defer { window.close() }
  var written = [String]()
  w.sidebarShelfRequest = { _, _, _ in }
  w.sidebarOrderWrite = { kind, id, _ in written.append(kind + " " + id) }
  let chat = try #require(w.shell.chats.first { $0.id == "c" })
  let row = try #require(w.sidebar.entries.firstIndex { $0.chat?.id == "b" })
  let target = try #require(w.sidebar.dropTarget(for: chat, row: row, operation: .above))
  await w.moveSidebarChat(chat, to: target)
  #expect(written == ["thread.active.reorder c"] && w.p.list.sort == .hand)
  w.changeList { $0.sort = .name }
  #expect(w.sidebar.dropTarget(for: chat, row: row, operation: .above) == nil)
}

@Test @MainActor func aSidebarViewMenuStaysOpenAndWorksByKeyboard() throws {
  let (w, window) = mixedStage()
  defer { window.close() }
  let menu = WindowFrameMenu(w.sidebarViewMenu(), style: w.s, width: 232)
  menu.reloadActions = { w.sidebarViewMenu() }
  menu.staysOpen = true
  var closed = false
  menu.cancelMenu = { closed = true }
  menu.focusMenu(at: 0)
  func key(_ code: UInt16) throws {
    menu.keyDown(with: try #require(NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: [], timestamp: 0,
      windowNumber: 0, context: nil, characters: "", charactersIgnoringModifiers: "", isARepeat: false, keyCode: code)))
  }
  try key(125)
  try key(36)
  #expect(w.p.list.organize == .project && !closed && menu.visibleTitles.contains("Reset to default"))
  try key(125)
  try key(36)
  #expect(w.p.list.organize == .date)
  try key(53)
  #expect(closed)
}

@Test @MainActor func aSidebarViewStandsInThePaletteAndInGeneral() throws {
  let (w, window) = mixedStage()
  defer { window.close() }
  func find(_ words: String) -> Command? {
    w.sidebarViewCommands("Actions").first { ($0.title + " " + $0.searchTerms).localizedCaseInsensitiveContains(words) }
  }
  try #require(find("group by project")).run()
  #expect(w.p.list.organize == .project)
  try #require(find("sort by name")).run()
  #expect(w.p.list.sort == .name)
  let settings = Settings(w)
  settings.select(.general)
  let labels = foxViews(settings).compactMap { ($0 as? NSControl)?.accessibilityLabel() }
  for label in ["Organize chats by", "Sort chats by", "Finished chats", "Helper agents", "Projects without chats", "Two lines per chat"] {
    #expect(labels.contains(label), "\(label)")
  }
}

@Test @MainActor func aSidebarViewCanHideDetailsAndEmptyProjects() {
  var ask = sideChat("ask", "Question", .needsYou)
  ask.pendingSummary = "Wants to run a test"
  let (w, window) = sideStage([ask])
  defer { window.close() }
  var shell = w.shell
  shell.projects.append(Project(id: "fresh", name: "fresh", path: "/sample/fresh"))
  w.update(shell)
  #expect(w.sidebar.entries.first { $0.chat != nil }?.summary != nil && headings(w).contains("fresh"))
  w.changeList { $0.oneLine = true; $0.hidesEmptyProjects = true }
  #expect(w.sidebar.entries.first { $0.chat != nil }?.summary == nil && !headings(w).contains("fresh"))
  w.changeList { $0.organize = .project }
  #expect(headings(w).contains("trail-map") && !headings(w).contains("fresh"))
}

@Test @MainActor func aSidebarViewByProjectLeavesRoomAboveProjects() throws {
  let (w, window) = mixedStage()
  defer { window.close() }
  var shell = w.shell
  shell.projects.append(Project(id: "fresh", name: "fresh", path: "/sample/fresh"))
  w.update(shell)
  w.changeList { $0.organize = .project }
  let table = w.sidebar.table, entries = w.sidebar.entries
  let folders = entries.indices.filter { entries[$0].chat == nil && (entries[$0].project != nil || entries[$0].name == "No project") }
  let chat = try #require(entries.firstIndex { $0.chat != nil && $0.summary == nil })
  let extra = folders.map { table.rect(ofRow: $0).height - table.rect(ofRow: chat).height }
  #expect(extra == [12, 6, 6])
  let top = w.sidebar.frame.minY
  w.changeList { $0.organize = .date }
  w.layoutSubtreeIfNeeded()
  #expect(w.sidebar.frame.minY == top)
}

@Test @MainActor func aSidebarViewMenuShowsItsWordsWhole() {
  let (w, window) = sideStage(mixed())
  defer { window.close() }
  for look in [w.p.appLook, .terminal] {
    var preferences = w.p
    preferences.appLook = look
    w.apply(preferences)
    let menu = WindowFrameMenu(w.sidebarViewMenu(), style: w.s, width: w.sidebarViewWidth)
    menu.layoutSubtreeIfNeeded()
    for row in foxViews(menu).compactMap({ $0 as? SidebarAction }) {
      row.layoutSubtreeIfNeeded()
      let text = (row.label.stringValue as NSString).size(withAttributes: [.font: row.label.font as Any]).width
      #expect(row.label.frame.width >= text + 4, "\(row.label.stringValue)")
    }
  }
}

@Test func computerGroupingDefaultsAndPersistsAnOverride() throws {
  var view = SidebarView()
  #expect(!view.groupsComputers(known: 0))
  #expect(!view.groupsComputers(known: 1))
  #expect(view.groupsComputers(known: 2))
  view.groupsByComputer = false
  view.computerOrder = ["peer", ""]
  let read = try JSONDecoder().decode(SidebarView.self, from: JSONEncoder().encode(view))
  #expect(!read.groupsComputers(known: 2))
  #expect(read.computerOrder == ["peer", ""])
  view.groupsByComputer = true
  #expect(view.groupsComputers(known: 1))
  let old = try JSONDecoder().decode(SidebarView.self, from: Data(#"{"oneLine":true}"#.utf8))
  #expect(old.oneLine && old.groupsComputers(known: 2))
}

@Test @MainActor func computerGroupingKeepsDuplicateChatNumbersDistinct() {
  let home = sideChat("42", "Home chat")
  let peer = sideChat(ComputerID.join("peer", "42"), "Peer chat")
  let (w, window) = sideStage([home, peer])
  defer { window.close() }
  w.sidebar.computerRows = {
    [.init(id: "", name: "Home", connected: true), .init(id: "peer", name: "Peer", connected: false)]
  }
  w.updateSidebar()
  #expect(w.sidebar.entries.compactMap(\.computer?.id) == ["", "peer"])
  #expect(shown(w) == [home.id, peer.id])
  w.sidebar.toggleComputer("peer")
  #expect(shown(w) == [home.id])
  w.sidebar.setSearch("Peer chat")
  #expect(shown(w) == [peer.id])
  w.sidebar.setSearch("")
  #expect(shown(w) == [home.id])
  w.sidebar.toggleComputer("peer")
  w.changeList { $0.computerOrder = ["peer", ""] }
  #expect(shown(w) == [peer.id, home.id])
  w.changeList { $0.groupsByComputer = false }
  #expect(Set(shown(w)) == [home.id, peer.id])
}

@Test @MainActor func addingAComputerFromTheListRequiresTwoKnownComputers() {
  let (workspace, window) = sideStage([])
  defer { window.close() }
  let home = SidebarComputerRow(id: "", name: "Home", connected: true)
  let away = SidebarComputerRow(id: "away", name: "Away", connected: false)
  var computers = [home]
  workspace.sidebar.computerRows = { computers }
  var additions = 0
  workspace.sidebar.addComputer = { additions += 1 }
  workspace.updateSidebar()
  #expect(!workspace.sidebar.entries.contains { $0.name == "Add a computer" })

  computers.append(away)
  workspace.updateSidebar()
  workspace.sidebar.entries.first { $0.name == "Add a computer" }?.quickAction?()
  #expect(additions == 1)

  workspace.changeList { $0.groupsByComputer = false }
  #expect(workspace.sidebar.entries.contains { $0.name == "Add a computer" })
}

@Test @MainActor func computerGroupingMetrics() {
  for count in [1, 2, 6] {
    let computers = (0..<count).map { index in
      SidebarComputerRow(id: index == 0 ? "" : "computer-\(index)", name: "Computer \(index + 1)", connected: true)
    }
    let chats = (0..<300).map { index -> Chat in
      let computer = computers[index % count].id
      return sideChat(ComputerID.join(computer.isEmpty ? nil : computer, String(index / count)),
        "Chat \(index + 1)", ago: Double(index))
    }
    let (w, window) = sideStage([])
    defer { window.close() }
    w.sidebar.computerRows = { computers }
    w.changeList { $0.organize = .list }
    let clock = ContinuousClock()
    let start = clock.now
    w.update(.init(projects: [], chats: chats))
    let first = start.duration(to: clock.now)
    let warm = clock.now
    for _ in 0..<10 { w.updateSidebar() }
    let mean = warm.duration(to: clock.now) / 10
    #expect(shown(w).count == chats.count)
    #expect(w.sidebar.entries.compactMap(\.computer?.id).count == (count > 1 ? count : 0))
    print("Sidebar computers=\(count) chats=\(chats.count) first=\(first) mean=\(mean)")
  }
}

@Test @MainActor func computerGroupingRoutesPeerHistoryAndProjectDrags() throws {
  let peerID = ComputerID.join("peer", "notes")
  let home = Project(id: "trail", name: "Home project", path: "/work/trail")
  let peer = Project(id: peerID, name: "Peer project", path: "/work/notes")
  let shelf = try JSONDecoder().decode(OlderSettledShelf.self, from: Data("""
    {"before":"2026-10-10T10:20:00.000Z","asOfSequence":42,
     "counts":[{"projectId":"notes","count":3}]}
    """.utf8)).marked("peer")
  let (w, window) = sideStage([])
  defer { window.close() }
  w.sidebar.computerRows = {
    [.init(id: "", name: "Home", connected: true), .init(id: "peer", name: "Peer", connected: true)]
  }
  w.sidebar.computerOlderShelf = { $0 == "peer" ? shelf : nil }
  var request: String?
  w.sidebar.loadComputerSettled = { request = $0 }
  w.changeList { $0.organize = .project }
  w.update(.init(projects: [home, peer]))
  let peerRow = try #require(w.sidebar.entries.firstIndex { $0.project?.id == peerID })
  #expect(w.sidebar.projectDropAllowed(ComputerID.join("peer", "another"), row: peerRow))
  #expect(!w.sidebar.projectDropAllowed(home.id, row: peerRow))
  w.sidebar.scope = .project(peerID)
  w.sidebar.expandedShelves.insert(w.sidebar.foldKey("computer:peer:Settled"))
  w.updateSidebar()
  let done = try #require(w.sidebar.entries.first { $0.name == "Settled" })
  #expect(done.computerID == "peer")
  #expect(done.count == 3)
  let load = try #require(w.sidebar.entries.first { $0.name == "Show 3 more" }?.quickAction)
  load()
  #expect(request == "peer")
}

@Test @MainActor func computerGroupingKeepsActionsForHiddenFinishedAndRemovedProjects() throws {
  let (w, window) = sideStage([])
  defer { window.close() }
  w.sidebar.computerRows = {
    [.init(id: "", name: "Home", connected: true), .init(id: "peer", name: "Peer", connected: false)]
  }
  w.sidebar.reconnectComputer = { _ in }
  var settled = sideChat("42", "Review", .done)
  settled.settledOverride = "settled"
  w.changeList { $0.hidesFinished = true }
  w.update(.init(projects: w.shell.projects, chats: [settled]))
  #expect(w.sidebar.entries.contains { $0.name == "Show finished chats" })
  var removed = try #require(w.shell.projects.first)
  removed.archivedAt = .now
  w.update(.init(projects: [removed]))
  let showRemoved = try #require(w.sidebar.entries.first { $0.name == "Show removed projects" }?.quickAction)
  showRemoved()
  #expect(w.sidebar.entries.contains { $0.name == removed.name })
  #expect(w.sidebar.entries.compactMap(\.computer?.id) == ["", "peer"])
}

@Test @MainActor func computerRowsKeepAwayChatsReadableAndReconnectInTheHeader() throws {
  NSApplication.shared.setActivationPolicy(.prohibited)
  let peer = sideChat(ComputerID.join("peer", "42"), "Peer chat")
  let (w, window) = sideStage([sideChat("42", "Home chat")], width: 760)
  defer { window.close() }
  var computers = [SidebarComputerRow(id: "", name: "Home", connected: true)]
  w.sidebar.computerRows = { computers }
  w.updateSidebar()
  #expect(w.sidebar.entries.compactMap(\.computer?.id).isEmpty)
  computers.append(.init(id: "peer", name: "Peer", connected: false, lastSeen: .now.addingTimeInterval(-3600)))
  w.sidebar.isReachable = { ComputerID.computer($0) == nil }
  var reconnected: [String] = []
  w.sidebar.reconnectComputer = { reconnected.append($0) }
  var shell = w.shell
  shell.chats.append(peer)
  w.update(shell)
  let table = w.sidebar.table
  let header = try #require(w.sidebar.entries.firstIndex { $0.computer?.id == "peer" })
  let row = try #require(w.sidebar.entries.firstIndex { $0.chat?.id == peer.id })
  let column = NSTableColumn(identifier: NSUserInterfaceItemIdentifier("narrow"))
  column.width = 228
  let headerView = try #require(w.sidebar.tableView(table, viewFor: column, row: header))
  let rowView = try #require(w.sidebar.tableView(table, viewFor: nil, row: row))
  #expect(w.sidebar.entries[header].gapAbove > 12)
  #expect(rowView.alphaValue == 1)
  #expect(!w.sidebar.entries.contains { $0.name == "Reconnect" })
  let detail = try #require(foxViews(headerView).compactMap { $0 as? NSTextField }
    .first { $0.stringValue.hasPrefix("Away") })
  #expect(detail.intrinsicContentSize.width <= detail.frame.width)
  let reconnect = try #require(foxViews(headerView).compactMap { $0 as? ActionButton }
    .first { $0.accessibilityLabel()?.contains("Reconnect") == true })
  reconnect.performClick(nil)
  #expect(reconnected == ["peer"])
}

@Test @MainActor func aMissingComputerNeverUsesTheHomeServer() {
  NSApplication.shared.setActivationPolicy(.prohibited)
  let (w, window) = sideStage([sideChat("42", "Home chat")])
  defer { window.close() }
  let rejectsRemovedChat = w.server(for: ComputerID.join("removed", "42")) is WaitingServer
  #expect(rejectsRemovedChat)
}

@Test @MainActor func sidebarChatTextContrastInBuiltInThemes() {
  for look in Look.allCases + [.classic] {
    for mode in [Mode.light, .dark] {
      for appLook in [AppLook.standard, .terminal] {
        var preferences = Preferences()
        preferences.look = look
        preferences.mode = mode
        preferences.appLook = appLook
        let style = Style(preferences)
        for ground in [style.sidebar, style.hover, style.sidebarSelected, style.sidebarAdditionalSelection] {
          for text in [style.sidebarText, style.sidebarChatText, style.sidebarMuted] {
            #expect(text.contrast(with: ground) >= 4.5, "\(look.id) \(mode) \(appLook)")
          }
        }
      }
    }
  }
}

@Test @MainActor func flatListPinAndProjectDropsStayOnTheirComputer() throws {
  NSApplication.shared.setActivationPolicy(.prohibited)
  let peerProject = ComputerID.join("peer", "trail")
  var peer = Chat(id: ComputerID.join("peer", "42"), projectID: peerProject, title: "Same name",
    status: .idle, updatedAt: .now)
  peer.pinnedAt = .now
  let home = sideChat("42", "Same name")
  let (w, window) = sideStage([home, peer])
  defer { window.close() }
  var shell = w.shell
  shell.projects.append(Project(id: peerProject, name: "Peer project", path: "/work/peer"))
  w.sidebar.computerRows = {
    [.init(id: "", name: "Home", connected: true), .init(id: "peer", name: "Peer", connected: true)]
  }
  w.changeList { $0.groupsByComputer = false }
  w.update(shell)
  let pin = try #require(w.sidebar.entries.firstIndex { $0.chat?.id == peer.id })
  let pinDestination = w.sidebar.dropTarget(for: home, row: pin, operation: .above) != nil
  #expect(!pinDestination)
  w.changeList { $0.organize = .project }
  let project = try #require(w.sidebar.entries.firstIndex { $0.project?.id == peerProject })
  #expect(!w.sidebar.projectDropAllowed("trail", row: project))
}

@Test @MainActor func theHomeComputerKeepsItsSavedShelfFolds() throws {
  NSApplication.shared.setActivationPolicy(.prohibited)
  var settled = sideChat("42", "Completed")
  settled.settledOverride = "settled"
  let (w, window) = sideStage([settled])
  defer { window.close() }
  w.sidebar.computerRows = { [.init(id: "", name: "Home", connected: true)] }
  w.changeList { $0.organize = .status }
  w.sidebar.expandedShelves.insert(w.sidebar.foldKey("Settled"))
  w.updateSidebar()
  #expect(w.sidebar.entries.contains { $0.chat?.id == settled.id })
}

@Test @MainActor func privateSidebarHidesComputerNamesAndTheCustomRowAddress() throws {
  NSApplication.shared.setActivationPolicy(.prohibited)
  let suite = "FoxPrivateSidebar." + UUID().uuidString
  let defaults = try #require(UserDefaults(suiteName: suite))
  let base = try #require(URL(string: "https://sample-computer.example"))
  let home = Destination(base: base, environmentID: "home", local: false)
  let app = Application(server: FixtureServer(), live: false, destination: home, defaults: defaults)
  defer { app.main.close(); defaults.removePersistentDomain(forName: suite) }
  let w = app.workspace
  app.changeRecord("home") { $0.customName = "Private name" }
  var preferences = w.p
  preferences.broadcastMode = true
  w.apply(preferences)
  w.update(.init(chats: [sideChat("42", "Sample chat")]))
  w.changeList { $0.groupsByComputer = true }
  #expect(w.sidebar.entries.compactMap(\.computer?.name) == ["Computer 1"])
  #expect(w.sidebar.environmentName == nil)
}
