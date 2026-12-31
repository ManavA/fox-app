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
