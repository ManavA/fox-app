import AppKit
import CryptoKit
import FoxKit
import Testing

@testable import FoxKit
@testable import FoxMac

private let page = URL(filePath: #filePath).deletingLastPathComponent().appending(path: "../../../../store").standardized

@Test @MainActor func resourcesComeFromOneBundleAndAMissingOneIsNoStop() {
  #expect(AppResources.url("Lucide", "json", in: "ProjectArtwork") != nil)
  #expect(AppResources.url("Localizable", "xcstrings") != nil)
  #expect(AppResources.url("github", "svg", in: "ProjectArtwork/SourceControl", folders: [URL(filePath: "/nowhere")]) == nil)
}

@Test @MainActor func everyPageAndMenuOpens() throws {
  _ = NSApplication.shared
  let app = Application(server: FixtureServer(), live: false)
  defer { app.main.close() }
  try checkInterface(app)
}

@Test func pagesOfTheStoreEditionHaveNoPlaceholder() throws {
  for name in ["privacy-page.txt", "support-page.txt"] {
    #expect(!(try String(contentsOf: page.appending(path: name), encoding: .utf8)).contains("{{"))
  }
}

@Test @MainActor func aMessageGoesAwayByItselfAndTheConnectionComesFirst() async throws {
  _ = NSApplication.shared
  let app = Application(server: FixtureServer(), live: false)
  defer { app.main.close() }
  let workspace = app.workspace
  workspace.noticeLifetime = .milliseconds(30)
  workspace.report("Not saved.")
  #expect(workspace.warning == "Not saved.")
  workspace.reportConnection("Connection lost.")
  #expect(workspace.warning == "Connection lost.")
  workspace.dismissNotice()
  for _ in 0..<50 where !workspace.warning.isEmpty { try await Task.sleep(for: .milliseconds(10)) }
  #expect(workspace.warning.isEmpty)
}

@Test @MainActor func anUnusedNewChatTakesTheAddedProject() throws {
  _ = NSApplication.shared
  let app = Application(server: FixtureServer(), live: false)
  defer { app.main.close() }
  let workspace = app.workspace
  let first = Project(id: "trail", name: "trail-map", path: "/projects/trail-map")
  let added = Project(id: "notes", name: "field-notes", path: "/projects/field-notes")
  workspace.update(.init(projects: [first, added], chats: []))
  workspace.newChat(first.id)
  let count = workspace.tabs.ids.count
  workspace.openAddedProject(added.id)
  #expect(workspace.tabs.ids.count == count)
  #expect(workspace.focused?.draft.newChat?.projectID == added.id)
  workspace.focused?.draft.text = "Started"
  workspace.openAddedProject(first.id)
  #expect(workspace.tabs.ids.count == count + 1)
}

@Test @MainActor func modelRowsKeepTheirPlace() async throws {
  let provider = try #require(await FixtureServer().providers().first)
  func entry(_ slug: String) throws -> ModelPickerEntry {
    let json = Data("{\"slug\":\"\(slug)\",\"name\":\"\(slug)\"}".utf8)
    return ModelPickerEntry(provider: provider, model: try JSONDecoder().decode(Provider.Model.self, from: json))
  }
  let shown = [ModelPickerSection(id: "current", title: "Current models", entries: [try entry("sol"), try entry("terra")])]
  let next = [ModelPickerSection(id: "favorites", title: "Favourites", entries: [try entry("terra")]),
    ModelPickerSection(id: "current", title: "Current models", entries: [try entry("luna"), try entry("sol")])]
  let result = ModelPickerSection.keeping(shown, updatedBy: next)
  #expect(result.flatMap(\.entries).map(\.model.slug) == ["sol", "terra", "luna"])
}

#if !FOX_STORE
  @Test func threeFailuresInAMinuteEndTheRestarts() {
    var recovery = EngineRecovery()
    let start = ContinuousClock.now
    #expect(recovery.pause(after: start) == 0)
    #expect((recovery.pause(after: start + .seconds(5)) ?? 9999) < 2000)
    #expect(recovery.pause(after: start + .seconds(9)) == nil)
    #expect(recovery.pause(after: start + .seconds(80)) == 0)
  }

  @Test @MainActor func theEndOfAServerFromAnEarlierStartIsSeen() async throws {
    let server = Process()
    server.executableURL = URL(filePath: "/bin/sleep")
    server.arguments = ["30"]
    try server.run()
    let engine = Engine(resources: URL(filePath: "/nowhere"), environment: [:])
    var ended = false
    engine.onExit = { ended = true }
    engine.watchJoined(server.processIdentifier)
    server.terminate()
    for _ in 0..<100 where !ended { try await Task.sleep(for: .milliseconds(10)) }
    #expect(ended)
  }

  @Test @MainActor func onlyKeepWorkingLeavesAMarkForTheServer() throws {
    let home = FileManager.default.temporaryDirectory.resolvingSymlinksInPath().appending(path: UUID().uuidString)
    try FileManager.default.createDirectory(at: home, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: home) }
    let engine = Engine(resources: home, environment: ["HOME": home.path])
    let folder = try engine.folder()
    func marks() throws -> [String] {
      try FileManager.default.contentsOfDirectory(atPath: folder.path).filter { $0.hasPrefix("native-engine-keep-") }
    }
    engine.detach()
    #expect(try marks() == [])
    let server = Process()
    server.executableURL = URL(filePath: "/bin/sleep")
    server.arguments = ["30"]
    try server.run()
    defer { server.terminate() }
    engine.child = server
    engine.detach()
    #expect(try marks() == ["native-engine-keep-\(server.processIdentifier)"])
  }

  @MainActor private final class Copy {
    let process = Process()
    private let output = Pipe()
    private var text = ""

    init(_ folder: URL, version: String, choice: String = "useOpen") throws {
      let products = Bundle(for: BundleAnchor.self).bundleURL.deletingLastPathComponent()
      process.executableURL = products.appending(path: "FoxMac")
      process.arguments = ["--hidden-instance-check", folder.path, version, choice]
      process.standardOutput = output
      fcntl(output.fileHandleForReading.fileDescriptor, F_SETFL, O_NONBLOCK)
      try process.run()
    }

    func says(_ word: String) async throws -> Bool {
      for _ in 0..<1200 {
        var bytes = [UInt8](repeating: 0, count: 4096)
        let count = read(output.fileHandleForReading.fileDescriptor, &bytes, bytes.count)
        if count > 0 { text += String(decoding: bytes.prefix(count), as: UTF8.self) }
        if text.split(separator: "\n").contains(Substring(word)) { return true }
        try await Task.sleep(for: .milliseconds(25))
      }
      Issue.record("Expected \(word), got \(text)")
      return false
    }

    func end() { if process.isRunning { process.terminate() } }
  }

  private final class BundleAnchor {}

  @Test @MainActor func aSecondCopyShowsTheFirstOrAsks() async throws {
    let folder = FileManager.default.temporaryDirectory.resolvingSymlinksInPath()
      .appending(path: "fox-copies-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    let first = try Copy(folder, version: "1")
    defer { first.end() }
    #expect(try await first.says("opened"))

    let second = try Copy(folder, version: "1")
    defer { second.end() }
    #expect(try await second.says("left"))
    #expect(try await first.says("shown"))

    let newer = try Copy(folder, version: "2")
    defer { newer.end() }
    #expect(try await newer.says("question other version"))
    #expect(try await newer.says("left"))

    kill(first.process.processIdentifier, SIGSTOP)
    let third = try Copy(folder, version: "1")
    defer { third.end() }
    #expect(try await third.says("question no answer"))
    #expect(try await third.says("left"))
    kill(first.process.processIdentifier, SIGCONT)

    let replacing = try Copy(folder, version: "2", choice: "replace")
    defer { replacing.end() }
    #expect(try await replacing.says("opened"))
    #expect(try await first.says("quit"))
    first.process.waitUntilExit()
  }
#else
  private actor NoSessions: WorkspaceKeyStore {
    func load(base: URL, environmentID: String) async throws -> Data? { nil }
    func save(_ value: Data?, base: URL, environmentID: String) async throws {}
    func workspaceKey(_ destination: Destination) async throws -> SymmetricKey { SymmetricKey(size: .bits256) }
  }

  @Test @MainActor func theStoreEditionGoesBackToItsLastServer() async throws {
    _ = NSApplication.shared
    let suite = "fix9-\(UUID().uuidString)"
    let defaults = try #require(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    let last = Destination(base: URL(string: "http://127.0.0.1:9")!, environmentID: "environment", local: false)
    defaults.set(try JSONEncoder().encode([last]), forKey: "servers")
    let launcher = Launcher(store: NoSessions(), defaults: defaults)
    launcher.showWelcome()
    launcher.resumeLast()
    #expect(launcher.welcome.reconnecting)
    for _ in 0..<300 where launcher.welcome.reconnecting { try await Task.sleep(for: .milliseconds(20)) }
    #expect(!launcher.welcome.again.isHidden)
    #expect(launcher.welcome.note.stringValue.contains("127.0.0.1:9"))
    launcher.task?.cancel()
  }

  @Test @MainActor func aPlainAddressIsAskedOnceAndAgainWhenItChanges() async throws {
    _ = NSApplication.shared
    let suite = "plain-\(UUID().uuidString)"
    let defaults = try #require(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    let old = URL(string: "http://192.168.7.20:3773")!, moved = URL(string: "http://192.168.7.20:3774")!
    func start(_ base: URL) throws -> (asked: [URL], reconnecting: Bool, launcher: Launcher) {
      defaults.set(try JSONEncoder().encode([Destination(base: base, environmentID: "environment", local: false)]), forKey: "servers")
      let launcher = Launcher(store: NoSessions(), defaults: defaults)
      var asked = [URL]()
      launcher.ask = { base, _ in asked.append(base) }
      launcher.showWelcome()
      launcher.resumeLast()
      launcher.task?.cancel()
      return (asked, launcher.welcome.reconnecting, launcher)
    }
    let first = try start(old)
    #expect(first.asked == [old] && !first.reconnecting)
    PlainAddress.accept(old, in: defaults)
    let second = try start(old)
    #expect(second.asked == [] && second.reconnecting)
    second.launcher.welcome.layoutSubtreeIfNeeded()
    #expect(!second.launcher.welcome.cancel.isHidden)
    let third = try start(moved)
    #expect(third.asked == [moved] && !third.reconnecting)
    let here = try start(URL(string: "http://127.0.0.1:9")!)
    #expect(here.asked == [] && here.reconnecting)
    let sealed = try start(URL(string: "https://fox.example.com")!)
    #expect(sealed.asked == [] && sealed.reconnecting)
  }

  @Test @MainActor func aServerThatDoesNotAnswerCanBeLeftAndItsNoteFits() throws {
    let welcome = StoreWelcome()
    welcome.frame = NSRect(x: 0, y: 0, width: 500, height: 610)
    let last = Destination(base: URL(string: "http://a-very-long-name-of-a-computer-in-the-second-office-building.local:3773")!,
      environmentID: "environment", local: false)
    var left = false
    welcome.cancel.run = { left = true }
    welcome.reset([last])
    welcome.showReconnecting(last)
    welcome.layoutSubtreeIfNeeded()
    #expect(!welcome.cancel.isHidden && welcome.bounds.contains(welcome.cancel.frame))
    welcome.cancel.performClick(nil)
    #expect(left)
    welcome.showUnreachable(last, "\(last.name) can’t be reached. Check that it is on and that this Mac is on its network.")
    welcome.layoutSubtreeIfNeeded()
    let shown = welcome.subviews.filter { !$0.isHidden }
    for view in [welcome.note, welcome.again] {
      #expect(welcome.bounds.contains(view.frame))
      #expect(shown.allSatisfy { $0 === view || !$0.frame.intersects(view.frame) })
    }
    #expect(welcome.cancel.isHidden)
  }

  @Test @MainActor func theStoreSelfTestPasses() async throws {
    _ = NSApplication.shared
    try await checkStore()
  }
#endif

@Test @MainActor func aNarrowTableKeepsItsWordsWhole() throws {
  let style = Style(Preferences())
  let text = "| Invoice | Before | Now |\n|---|---:|---:|\n| Credit note of a customer | -40.00 | -40.00 |"
  let message = ChatMessage(id: "table", role: .assistant, text: text, createdAt: .now)
  func column(_ word: String, in value: NSAttributedString) throws -> CGFloat {
    let place = (value.string as NSString).range(of: word).location
    let paragraph = try #require(value.attribute(.paragraphStyle, at: place, effectiveRange: nil) as? NSParagraphStyle)
    return try #require(paragraph.textBlocks.first).contentWidth
  }
  let narrow = style.rich(message, width: 230)
  let word = ("Before" as NSString).size(withAttributes: [.font: style.font(-1, .semibold)]).width
  #expect(try column("Before", in: narrow) >= word)
  #expect(try column("Credit", in: narrow) < column("Credit", in: style.rich(message, width: 600)))
}

@Test @MainActor func aTableWiderThanThePaneScrollsSideways() throws {
  let text = "| Before | Now | Later | Never |\n|---|---:|---:|---:|\n| 100000.00 | -40.00 | 200000.00 | 300000.00 |"
  let message = ChatMessage(id: "table", role: .assistant, text: text, createdAt: .now)
  let row = MessageRow()
  let narrow = row.renderBlocks(message, Style(Preferences()), 180)
  let scroll = try #require(narrow.subviews.compactMap { $0 as? SidewaysScroll }.first)
  #expect(try #require(scroll.documentView).frame.width > scroll.frame.width)
  #expect(row.renderBlocks(message, Style(Preferences()), 700).subviews.allSatisfy { !($0 is SidewaysScroll) })
}

@Test func aNarrowWindowShowsOnePartWithAllItsTerminals() {
  let chat = Pane.chat("a"), first = Pane.terminal("a", "1"), second = Pane.terminal("a", "2")
  let group = Layout.split(UUID(), true, 0.5, .pane(first), .pane(second))
  let split = Layout.split(UUID(), false, 0.5, .pane(chat), group)
  let narrow = CGRect(x: 0, y: 0, width: 700, height: 700)
  #expect(split.presentation(in: narrow, focused: chat) == .pane(chat))
  #expect(split.presentation(in: narrow, focused: second) == group)
  #expect(group.presentation(in: narrow, focused: second) == group)
  #expect(split.presentation(in: CGRect(x: 0, y: 0, width: 760, height: 700), focused: chat) == split)
}

@Test @MainActor func bothSidesOfAPairSayWhatTheyMayDo() {
  #expect(Settings.pairAccessText("Here, Laptop", "workers") == "Here, Laptop can share memory and start workers.")
  #expect(Settings.pairAccessText("On Laptop, this computer", "memory")
    == "On Laptop, this computer can share memory, but cannot start workers.")
  #expect(Settings.pairAccessText("Here, Laptop", nil) == nil)
}

@Test @MainActor func searchShowsNewChatInAProjectOnce() throws {
  let workspace = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
  workspace.connected = true
  workspace.update(ShellState(projects: [Project(id: "invoices", name: "invoices", path: "/tmp/invoices")], chats: []))
  workspace.showCommandPalette()
  let palette = try #require(workspace.palette)
  palette.field.stringValue = "invoice"
  palette.controlTextDidChange(Notification(name: NSControl.textDidChangeNotification, object: palette.field))
  let found = palette.choices.filter { $0.title == "New chat in invoices" }
  #expect(found.map(\.group) == ["Projects"])
}

@Test func aProgramEndedByASignalIsNotShownAsPassed() {
  #expect(shellExit(0, nil) == 0)
  #expect(shellExit(2, 0) == 2)
  #expect(shellExit(0, 1) == 129)
}

@Test @MainActor func terminalRowsLoadOrSayWhyNot() async throws {
  func open(_ changes: [String: JSONValue], _ look: AppLook? = nil) async throws -> SettingsPagesFixture {
    var preferences = Preferences()
    preferences.appLook = look
    let fixture = try SettingsPagesFixture(preferences, changes: changes)
    await fixture.open(.appearance)
    #expect(fixture.texts.contains("Loading…"))
    let title = try #require(fixture.views(NSTextField.self).first { $0.stringValue == "Highlight terminal input" })
    let status = try #require(title.superview?.subviews.compactMap { $0 as? NSTextField }.first { $0.stringValue == "Loading…" })
    #expect(status.frame.minY >= title.frame.maxY + 2)
    let blink = try #require(fixture.views(NSTextField.self).first { $0.stringValue == "Blink" })
    let word = ("Blink" as NSString).size(withAttributes: [.font: try #require(blink.font)]).width
    for name in ["Project", "Computer"] {
      let picker = try #require(fixture.views(Choice.self).first { $0.accessibilityLabel() == name })
      #expect(picker.frame.width >= picker.titleWidth)
    }
    #expect(blink.frame.width >= max(word + 4, blink.intrinsicContentSize.width))
    fixture.settings.refreshAppearanceTerminalHosts()
    await fixture.settings.appearanceTerminalLoad?.value
    fixture.settings.layoutSubtreeIfNeeded()
    #expect(!fixture.texts.contains("Loading…"))
    return fixture
  }
  let answered = try await open([:])
  let control = try #require(answered.views(SettingsSwitch.self).first { $0.accessibilityLabel() == "Highlight terminal input" })
  #expect(control.isEnabled)
  let refused = try await open(["terminalFailure": .string("The computer did not answer.")], .terminal)
  #expect(refused.texts.filter { $0 == "The computer did not answer." }.count == 3)
}

extension ProjectSettingsTestHost: AppearanceTerminalHost {
  func appearanceTerminalSettings() async throws -> AppearanceTerminalSettings {
    if case .string(let message)? = configuration["terminalFailure"] {
      throw NSError(domain: "test", code: 1, userInfo: [NSLocalizedDescriptionKey: message])
    }
    return .defaults
  }
  func updateAppearanceTerminalSettings(_ patch: AppearanceTerminalSettings) async throws -> AppearanceTerminalSettings { patch }
}

@Test @MainActor func aChatThatStopsWorkingOrMovesRefreshesItsChanges() {
  func chat(_ id: String, _ status: ChatStatus) -> Chat {
    Chat(id: id, projectID: "p", title: id, status: status, updatedAt: .now)
  }
  let workspace = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
  let project = Project(id: "p", name: "invoices", path: "/sample/invoices")
  workspace.update(ShellState(projects: [project], chats: [chat("a", .working), chat("b", .working), chat("c", .idle)]))
  let next = ShellState(projects: [project], chats: [chat("a", .idle), chat("b", .working), chat("c", .idle)])
  #expect(workspace.movedWork(in: next) == ["a"])
  workspace.update(next)
  #expect(workspace.movedWork(in: next) == [])
  var elsewhere = next
  elsewhere.chats[2].worktreePath = "/sample/copies/invoices"
  #expect(workspace.movedWork(in: elsewhere) == ["c"])
}
