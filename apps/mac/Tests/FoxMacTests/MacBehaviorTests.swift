import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

@Suite(.serialized) @MainActor struct MacBehaviorTests {
  @Test func quitAsksOnlyWhenWorkWouldGoOn() {
    func next(_ action: QuitAction, _ work: QuitWork, everything: Bool = false, mayStop: Bool = true) -> QuitStep {
      .next(action, mayStop: mayStop, everything: everything, work: work)
    }
    let busy = QuitWork(agents: ["Route"])
    #expect(next(.ask, QuitWork()) == .stop)
    #expect(next(.ask, busy) == .ask)
    #expect(next(.ask, QuitWork(known: false)) == .ask)
    #expect(next(.keep, busy) == .keep && next(.stop, busy) == .stop)
    #expect(next(.keep, busy, everything: true) == .confirmStop)
    #expect(next(.keep, QuitWork(), everything: true) == .stop)
    #expect(next(.ask, busy, everything: true, mayStop: false) == .leave)
  }

  @Test func quitQuestionNamesTheWork() throws {
    let work = QuitWork(agents: ["Route", "Huts", "Photos"], terminals: ["Server"])
    var answers = [String]()
    func parts(stopping: Bool) throws -> (words: String, buttons: [ActionButton], box: ActionButton?) {
      let dialog = quitDialog(Style(Preferences()), work: work, stopping: stopping) { answers.append("\($0) \($1)") }
      let views = pageViews(try #require(dialog.panel.contentView))
      let buttons = views.compactMap { $0 as? ActionButton }
      return (views.compactMap { ($0 as? NSTextField)?.stringValue }.joined(separator: "\n"),
        buttons.filter { $0.accessibilityRole() != .checkBox }, buttons.first { $0.accessibilityRole() == .checkBox })
    }
    let ask = try parts(stopping: false)
    #expect(ask.words.contains("Keep 3 agents and 1 terminal working?"))
    #expect(ask.words.contains("• Route\n• Huts\n• Photos\nand 1 more"))
    #expect(!ask.words.contains("control this computer"))
    #expect(ask.buttons.map(\.title) == ["Cancel", "Stop everything", "Keep working"])
    let box = try #require(ask.box)
    #expect(box.state == .off)
    ask.buttons[2].invoke()
    box.state = .on
    box.invoke()
    ask.buttons[1].invoke()
    #expect(answers == ["keep false", "stop true"])
    #expect(QuitAction.keep.remembered(ticked: false) == nil && QuitAction.keep.remembered(ticked: true) == .keep)
    #expect(QuitAction.stop.remembered(ticked: false) == nil && QuitAction.stop.remembered(ticked: true) == .stop)
    let stop = try parts(stopping: true)
    #expect(stop.words.contains("Stop 3 agents and 1 terminal and quit?"))
    #expect(stop.buttons.map(\.title) == ["Cancel", "Stop everything"] && stop.box == nil)
    let chats = [Chat(id: "a", projectID: "p", title: "Busy", status: .working, updatedAt: .now),
      Chat(id: "b", projectID: "p", title: "Idle", status: .done, updatedAt: .now)]
    #expect(QuitWork(chats: chats, terminals: [], known: true, controlsComputer: false).agents == ["Busy"])
  }

  @Test func crashNoteAppearsOnlyWithoutACleanEnd() throws {
    let name = "answer-" + UUID().uuidString
    let defaults = try #require(UserDefaults(suiteName: name))
    defer { defaults.removePersistentDomain(forName: name) }
    #expect(CrashNote.begin(defaults) == nil)
    CrashNote.end(defaults)
    #expect(CrashNote.begin(defaults) == nil)
    #expect(CrashNote.begin(defaults) != nil)
  }

  @Test func crashReportHidesNamesAndFolders() throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: "answer-" + UUID().uuidString)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: folder) }
    let text = #"{"crashReporterKey" : "ABC-1", "path" : "\/Users\/robin\/Work\/x", "p2" : "/Users/robin/y", "who": "robin"}"#
    try text.write(to: folder.appending(path: "FoxMac-1.ips"), atomically: true, encoding: .utf8)
    try "other".write(to: folder.appending(path: "Other-1.ips"), atomically: true, encoding: .utf8)
    let note = CrashNote(since: .now.addingTimeInterval(-60))
    let report = try #require(note.report(in: folder, home: "/Users/robin", user: "robin"))
    for word in ["robin", "ABC-1"] { #expect(!report.contains(word), "\(word)") }
    #expect(CrashNote(since: .now.addingTimeInterval(60)).report(in: folder) == nil)
  }

  #if !FOX_STORE
    @Test func updateWaitsForQuietAndCountsDown() throws {
      let start = Date(timeIntervalSinceReferenceDate: 800_000_000)
      var wait = UpdateWait()
      wait.used(start)
      #expect(wait.step(start + 599, idle: true) == .wait)
      #expect(wait.step(start + 600, idle: false) == .wait)
      #expect(wait.step(start + 601, idle: true) == .count(60))
      #expect(wait.step(start + 631, idle: true) == .count(30))
      wait.used(start + 632)
      #expect(wait.step(start + 700, idle: true) == .wait)
      #expect(wait.step(start + 1300, idle: true) == .count(60))
      #expect(wait.step(start + 1320, idle: false) == .wait)
      #expect(wait.step(start + 1330, idle: true) == .count(60))
      #expect(wait.step(start + 1390, idle: true) == .restart)
      wait.postpone(start + 1400)
      let later = try #require(wait.later)
      #expect(Calendar.current.component(.hour, from: later) == 22)
      #expect(wait.step(later - 1, idle: true) == .wait)
      #expect(wait.step(later + 1, idle: true) == .count(60))
    }
  #endif

  private func app() async throws -> Application {
    let server = FixtureServer(sample: true)
    var stream = server.shell().makeAsyncIterator()
    let app = Application(server: server, live: false)
    app.workspace.update(try #require(try await stream.next()))
    return app
  }

  private func all(_ menu: NSMenu) -> [NSMenuItem] { menu.items.flatMap { [$0] + ($0.submenu.map(all) ?? []) } }

  @Test func menusAreShortAndKeepEveryKey() async throws {
    let app = try await app()
    defer { app.main.close(); NSApp.mainMenu = nil }
    app.installMenus()
    let bar = try #require(NSApp.mainMenu)
    for menu in bar.items.compactMap(\.submenu) {
      let shown = menu.items.filter { !$0.isHidden && !$0.isSeparatorItem }
      #expect((1...14).contains(shown.count), "\(menu.title) \(shown.count)")
      #expect(menu.items.first?.isSeparatorItem == false, "\(menu.title)")
    }
    let items = all(bar)
    for command in app.workspace.commands where !command.key.isEmpty {
      #expect(items.contains { $0.action == #selector(Application.command(_:)) && app.workspace.commands[$0.tag].title == command.title
        && (!$0.isHidden || $0.allowsKeyEquivalentWhenHidden) }, "\(command.title)")
    }
    let titles = Set(app.workspace.commands.map(\.title))
    let optional: Set = ["Recovered Drafts…", "Fox Connect…", "Close", "Access Settings…", "Privacy Policy…", "Split with Browser",
      "Terminal Layouts…", "Diagnostics…", "Dictate or Stop Dictation", "Allow Computer Control…", "Turn Off Computer Control",
      "Stop Computer Control", "Focus Web Address", "Reload Preview", "Reload Without Cache", "Back in Browser",
      "Forward in Browser", "Paired computers", "Sign Out", "Move to main window", "Check for Updates…"]
    func names(_ entries: [MenuEntry]) -> [String] {
      entries.flatMap { entry -> [String] in
        switch entry {
        case .command(let title): [title]
        case .sub(_, let rest): names(rest)
        default: []
        }
      }
    }
    for title in names(MenuEntry.app) + MenuEntry.bar.flatMap({ names($0.entries) }) where !optional.contains(title) {
      #expect(titles.contains(title), "\(title)")
    }
    let quit = bar.items[0].submenu?.items.last { !$0.isHidden }
    #expect(quit?.keyEquivalent == "q")
  }

  @Test func menuItemsShowTheirState() async throws {
    let app = try await app()
    defer { app.main.close() }
    let w = app.workspace
    w.tabs.sidebar = true
    #expect(app.menuState("Toggle Sidebar").title == (w.compact ? "Show Sidebar" : "Hide Sidebar"))
    #expect(app.menuState("Reopen tabs and panes at launch").checked == w.p.restore)
    #expect(!app.menuState("Unified Diff").enabled)
    #expect(!app.menuState("Wake").enabled && !app.menuState("Dissolve Group").enabled)
    #expect(app.menuState("Sidebar: " + w.sidebar.filter.rawValue).checked == true)
    #expect(app.menuState("New Chat…").enabled)
    let jumps = ["First Message", "Latest Message", "Previous message", "Next message"], chat = try #require(w.focused)
    #expect(jumps.allSatisfy { app.menuState($0).enabled })
    chat.program = ChatProgramView(chat.s, back: {}, again: {})
    #expect(jumps.allSatisfy { !app.menuState($0).enabled }, "The program covers the messages.")
    chat.program = nil
  }

  @Test func commandTooltipIsShort() {
    #expect("make check".commandHint == "make check")
    #expect("for i in 1 2; do\n  echo $i\ndone".commandHint == "for i in 1 2; do…")
    #expect(String(repeating: "x", count: 200).commandHint.count == 60)
  }

  @Test func changeLinesSayWhatTheyCount() throws {
    let (window, _, chat) = try Answers.window()
    defer { window.close() }
    chat.acceptChatUpdate(.snapshot(LookFixture.short()))
    chat.checkoutStatus = try JSONDecoder().decode(Checkout.self, from: Data(#"""
      {"isRepo":true,"hasPrimaryRemote":false,"isDefaultRef":true,"refName":"main",
        "workingTree":{"files":[{"path":"new.txt","insertions":5,"deletions":0},{"path":"a.ts","insertions":0,"deletions":3}]}}
      """#.utf8))
    chat.workspace?.countsInMessageRow = false
    chat.refresh()
    chat.layout()
    #expect(chat.changeInsertions.isHidden && chat.changesLink.isHidden)
    chat.workspace?.countsInMessageRow = true
    chat.layout()
    #expect(chat.changeInsertions.stringValue == "+5" && !chat.changeScope.isHidden)
    #expect(chat.changeScope.stringValue == "in this folder")
    #expect(chat.changeScope.frame.minX >= chat.changeDeletions.frame.maxX)
  }
}
