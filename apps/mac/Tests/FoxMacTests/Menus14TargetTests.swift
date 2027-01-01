import AppKit
import Testing
import FoxTerm
@testable import FoxKit
@testable import FoxMac

@MainActor @Suite(.serialized) struct Menus14TargetTests {
  private func stage() -> (Application, Workspace, TargetServer, TargetSheetWindow) {
    let server = TargetServer()
    let window = TargetSheetWindow(contentRect: NSRect(x: 0, y: 0, width: 1100, height: 700),
      styleMask: [.titled], backing: .buffered, defer: true)
    window.isReleasedWhenClosed = false
    let app = Application(server: server, live: false, window: window)
    let workspace = app.workspace
    workspace.connected = true
    workspace.permissions = ["orchestration:read", "orchestration:operate"]
    var first = Project(id: "p", name: "Trails", path: "/sample/trails")
    var second = Project(id: "q", name: "Maps", path: "/sample/maps")
    first.repositoryKey = "github.com/hills/trails"
    second.repositoryKey = "github.com/hills/maps"
    var a = Chat(id: "a", projectID: "p", title: "Trails", status: .done, updatedAt: .now)
    a.worktreePath = "/copies/trails"
    var b = Chat(id: "b", projectID: "q", title: "Maps", status: .done, updatedAt: .now)
    a.sidebarPullRequests = [SidebarPullRequest(number: 1, url: "https://github.com/hills/trails/pull/1", source: nil)]
    b.sidebarPullRequests = [SidebarPullRequest(number: 2, url: "https://github.com/hills/maps/pull/2", source: nil)]
    workspace.update(ShellState(projects: [first, second], chats: [a, b]))
    workspace.open("a")
    workspace.layoutSubtreeIfNeeded()
    return (app, workspace, server, window)
  }

  @Test func aPullRequestWriteStaysWithTheFocusedSplit() async throws {
    let (app, w, server, window) = stage()
    defer { withExtendedLifetime(app) {} }
    w.showPanel(.chat("b"))
    try #require(w.leaves.contains(.chat("b")))
    w.focus(.chat("a"))
    w.showCommandPalette()
    let palette = try #require(w.palette)
    palette.field.stringValue = "Link a pull request to this chat"
    palette.search?(palette.field.stringValue)
    w.focus(.chat("b"), takingResponder: false)
    try #require(w.selected == .chat("b"))
    palette.select(try #require(palette.choices.firstIndex { $0.title == "Link a pull request to this chat…" }))
    palette.performSelection()
    let panel = try #require(window.attachedSheet)
    let fields = window.views(NSTextField.self, in: panel).filter(\.isEditable)
    let field = try #require(fields.first)
    field.stringValue = "#42"
    w.focus(.chat("a"))
    try window.click("Link", in: panel)
    for _ in 0..<40 {
      if await !server.links.isEmpty { break }
      try await Task.sleep(for: .milliseconds(5))
    }
    #expect(await server.links.first?["threadId"] == .string("b"))
    #expect(await server.links.first?["repository"] == .string("hills/maps"))
  }

  @Test func aViewerCanSeeLinksAndCannotOpenTheWriteForm() throws {
    let (app, w, _, _) = stage()
    defer { withExtendedLifetime(app) {} }
    w.showPanel(.chat("b"))
    w.permissions = ["orchestration:read"]
    let rows = w.commandPaletteActions()
    #expect(!rows.contains { $0.title == "Link a pull request to this chat…" })
    let next = try #require(rows.first { $0.title == "Show linked items" }?.next)
    let items = next()
    #expect(items.commands.map(\.title) == ["#2"])
  }

  #if !FOX_STORE
    private func previewWorkspace(_ left: ComputerServer, _ right: ComputerServer) async throws
      -> (Application, Workspace, Computer)
    {
      let first = try left.client(), second = try right.client()
      try await ready(first)
      try await ready(second)
      let origin = try #require(URL(string: "http://192.0.2.20"))
      let defaultsName = "menus-preview-" + UUID().uuidString
      let defaults = try #require(UserDefaults(suiteName: defaultsName))
      let window = TargetSheetWindow(contentRect: NSRect(x: 0, y: 0, width: 1100, height: 700),
        styleMask: [.titled], backing: .buffered, defer: true)
      let app = Application(server: first, window: window,
        destination: Destination(base: origin, environmentID: "left", local: false), defaults: defaults)
      let w = app.workspace
      let computer = Computer(Destination(base: origin, environmentID: "right", local: false), name: "Right")
      computer.attach(second)
      computer.facts.connected = true
      computer.facts.permissions = ["terminal:operate", "orchestration:operate"]
      app.computers.append(computer)
      w.connected = true
      w.permissions = computer.facts.permissions
      let a = "chat-1", b = ComputerID.join("right", "chat-1")
      w.update(.init(projects: [Project(id: "p", name: "Trails", path: "/sample/trails")],
        chats: [a, b].map { Chat(id: $0, projectID: "p", title: $0, status: .done, updatedAt: .now) }))
      w.open(a)
      w.layoutSubtreeIfNeeded()
      w.showPanel(.chat(b))
      try #require(w.selected == .chat(b))
      return (app, w, computer)
    }

    private func openPorts(_ w: Workspace) throws -> Palette {
      w.showCommandPalette()
      let palette = try #require(w.palette)
      palette.search?("Forwarded ports")
      palette.select(try #require(palette.choices.firstIndex { $0.title == "Forwarded ports" }))
      palette.performSelection()
      return palette
    }

    private func waitFor(_ ready: () async throws -> Bool) async throws {
      for _ in 0..<100 {
        if try await ready() { return }
        try await Task.sleep(for: .milliseconds(10))
      }
    }

    @Test func theSetupSearchResultOpensTheSetupPage() throws {
      let server = try RemoteServer(base: URL(string: "http://127.0.0.1:9")!, credential: .bearer("fixture"),
        model: FoxModel(instanceId: "fixture", model: "default"))
      let window = TargetSheetWindow(contentRect: NSRect(x: 0, y: 0, width: 1000, height: 650),
        styleMask: [.titled], backing: .buffered, defer: true)
      let defaultsName = "test-setup-" + UUID().uuidString
      let defaults = try #require(UserDefaults(suiteName: defaultsName))
      defer { defaults.removePersistentDomain(forName: defaultsName) }
      let app = Application(server: server, live: false, window: window, defaults: defaults)
      app.localSetup = EngineSetup(app, server: server, local: true)
      let w = app.workspace
      w.showCommandPalette()
      let palette = try #require(w.palette)
      palette.field.stringValue = "Open setup"
      palette.search?(palette.field.stringValue)
      let row = try #require(palette.choices.firstIndex { $0.title == "Open setup" })
      palette.select(row)
      palette.performSelection()
      let page = try #require(app.firstRun)
      #expect(app.main.contentView === page)
      #expect(window.didRequestFront)
    }

    @Test(.enabled(if: ComputerServer.node != nil)) func discoveredPortsFollowTheFocusedSplitAndRefreshInPlace() async throws {
      let left = try await ComputerServer("left", "Left"), right = try await ComputerServer("right", "Right")
      defer { left.stop(); right.stop() }
      let (app, w, _) = try await previewWorkspace(left, right)
      defer { withExtendedLifetime(app) {} }
      let palette = try openPorts(w)
      let leftPort = said("Forward localhost:%1$@", "3001"), rightPort = said("Forward localhost:%1$@", "3002")
      let newPort = said("Forward localhost:%1$@", "3003")
      try await left.ask("ports/3001")
      try await right.ask("ports/3002")
      try await waitFor { palette.choices.contains { $0.title == rightPort } }
      #expect(palette.servers.map(\.port) == [3002])
      #expect(palette.choices.contains { $0.title == rightPort })
      #expect(!palette.choices.contains { $0.title == leftPort })
      try await right.ask("ports/3003")
      try await waitFor { palette.choices.contains { $0.title == newPort } }
      #expect(palette.choices.contains { $0.title == newPort })
      #expect(!palette.choices.contains { $0.title == rightPort })
      w.hidePalette()
    }

    @Test(.enabled(if: ComputerServer.node != nil)) func aTerminalSplitUsesTheComputerThatHadFocusAtLaunch() async throws {
      let left = try await ComputerServer("left", "Left"), right = try await ComputerServer("right", "Right")
      defer { left.stop(); right.stop() }
      let (app, w, _) = try await previewWorkspace(left, right)
      defer { withExtendedLifetime(app) {} }
      let rightChat = ComputerID.join("right", "chat-1")
      try #require(w.selected == .chat(rightChat))
      w.performCommand("Split with Terminal")
      #expect(w.leaves.contains { $0.terminalRef?.chatID == rightChat })
      w.focus(.chat("chat-1"))
      try await waitFor { try await !right.requests("terminal.open").isEmpty }
      let calls = try await right.requests("terminal.open")
      #expect(calls.first?["threadId"] as? String == "chat-1")
      #expect(calls.first?["cwd"] as? String == "/sample/trail-map")
      #expect(try await left.requests("terminal.open").isEmpty)
    }

    @Test(.enabled(if: ComputerServer.node != nil)) func anUnfocusedTerminalSplitUsesItsOwnComputersFallbackFolder() async throws {
      let left = try await ComputerServer("left", "Left"), right = try await ComputerServer("right", "Right")
      defer { left.stop(); right.stop() }
      let (app, w, _) = try await previewWorkspace(left, right)
      defer { withExtendedLifetime(app) {} }
      let rightFolder = Project(id: ComputerID.join("right", "field"), name: "Fields", path: "/sample/fields")
      var shell = w.shell
      shell.projects.append(rightFolder)
      w.update(shell)
      let orphan = ComputerID.join("right", "orphan")
      let pane = Pane.terminal(orphan, "term-old")
      w.showPanel(pane)
      w.focus(.chat("chat-1"))
      let split = try #require(w.splitWorkspaceTerminal(source: pane))
      await split.value
      let calls = try await right.requests("terminal.open")
      #expect(calls.first?["threadId"] as? String == "orphan")
      #expect(calls.first?["cwd"] as? String == rightFolder.path)
    }

    @Test(.enabled(if: ComputerServer.node != nil)) func newTerminalTabFromTheMenuOpensOnTheFocusedComputer() async throws {
      let left = try await ComputerServer("left", "Left"), right = try await ComputerServer("right", "Right")
      defer { left.stop(); right.stop() }
      let (app, w, _) = try await previewWorkspace(left, right)
      defer { NSApp.mainMenu = nil }
      let oldTab = try #require(w.tabs.active)
      app.installMenus()
      func items(_ menu: NSMenu) -> [NSMenuItem] { menu.items.flatMap { [$0] + ($0.submenu.map(items) ?? []) } }
      let menu = try #require(NSApp.mainMenu)
      let item = try #require(items(menu).first { $0.title == NativeStrings.text("New Terminal Tab") })
      let action = try #require(item.action)
      #expect(NSApp.sendAction(action, to: item.target, from: item))
      #expect(w.tabs.active != oldTab)
      w.selectTab(oldTab)
      w.focus(.chat("chat-1"))
      try await waitFor { try await !right.requests("terminal.open").isEmpty }
      let calls = try await right.requests("terminal.open")
      #expect(calls.first?["threadId"] as? String == "chat-1")
      #expect(try await left.requests("terminal.open").isEmpty)
    }

    @Test(.enabled(if: ComputerServer.node != nil)) func aForwardKeepsItsComputerWhilePermissionIsPending() async throws {
      let left = try await ComputerServer("left", "Left"), right = try await ComputerServer("right", "Right")
      defer { left.stop(); right.stop() }
      let (app, w, computer) = try await previewWorkspace(left, right)
      defer { withExtendedLifetime(app) {} }
      try await right.ask("hold-preview")
      let palette = try openPorts(w)
      palette.select(try #require(palette.choices.firstIndex { $0.title == "Forward a port…" }))
      palette.performSelection()
      let window = try #require(app.main as? TargetSheetWindow)
      let panel = try #require(window.attachedSheet)
      let fields = window.views(NSTextField.self, in: panel)
      let editable = fields.first { $0.isEditable }
      let field = try #require(editable)
      field.stringValue = "3002"
      try window.click("Forward", in: panel)
      try await waitFor { try await !right.requests("preview-check").isEmpty }
      let checks = try await right.requests("preview-check")
      try #require(!checks.isEmpty)
      w.focus(.chat("chat-1"))
      let remote = try #require(computer.server)
      let refresh = Task { try await remote.previewTunnelAllowed() }
      defer { refresh.cancel() }
      try await waitFor { try await right.requests("preview-check").count > checks.count }
      try #require(try await right.requests("preview-check").count > checks.count)
      try await right.ask("allow-preview")
      #expect(try await refresh.value)
      try await waitFor { computer.forwards.localPort(for: 3002) != nil || app.paletteForwards.localPort(for: 3002) != nil }
      #expect(computer.forwards.localPort(for: 3002) != nil)
      #expect(app.paletteForwards.localPort(for: 3002) == nil)
      computer.forwards.stopAll()
      app.paletteForwards.stopAll()
    }
  #endif

  @Test func thePanePickerSwitchesAChatAndTerminalAtMinimumSize() throws {
    let (app, w, _, window) = stage()
    defer { withExtendedLifetime(app) {} }
    w.permissions.insert("terminal:operate")
    let chat = Pane.chat("a"), terminal = Pane.terminal("a", "fixture")
    w.showPanel(terminal)
    window.setContentSize(window.contentMinSize)
    w.layoutSubtreeIfNeeded()
    #expect(window.contentMinSize == NSSize(width: 400, height: 360))
    #expect(w.leaves.contains(chat) && w.leaves.contains(terminal))
    #expect(w.panes[terminal]?.content is TerminalView)
    #expect(!w.switchPane.isHidden)
    for pane in [chat, terminal] {
      w.layoutSubtreeIfNeeded()
      let choices = w.paneSelectionMenu()
      let item = try #require(choices.item(withTitle: w.paneTitle(pane)))
      let action = try #require(item.action)
      #expect(NSApp.sendAction(action, to: item.target, from: item))
      #expect(w.selected == pane)
    }
  }

  @Test func importedThemeRemovalCanDeleteOneVariantOrTheWholeSingleTheme() throws {
    let window = TargetSheetWindow(contentRect: NSRect(x: 0, y: 0, width: 900, height: 620),
      styleMask: [.titled], backing: .buffered, defer: true)
    window.isReleasedWhenClosed = false
    let light = CustomTheme(id: "open-vsx:trail-map:light", name: "Daylight", light: Look.fox.light, collectionName: "Trail map")
    let dark = CustomTheme(id: "open-vsx:trail-map:dark", name: "Nightfall", dark: Look.fox.dark, collectionName: "Trail map")
    var preferences = Preferences()
    preferences.customThemes = [light, dark]
    preferences.lightTheme = light.id
    preferences.darkTheme = dark.id
    let workspace = Workspace(FixtureServer(), preferences, Tabs(), live: false)
    let settings = Settings(workspace)
    window.contentView = settings

    func removeMenuItem() throws {
      let group = try #require(AppearanceLibraryGroup.groups(in: workspace.p).first)
      let menu = settings.nativeThemeActions(group)
      let item = try #require(menu.item(withTitle: NativeStrings.text("Remove")))
      let action = try #require(item.action)
      #expect(NSApp.sendAction(action, to: item.target, from: item))
    }

    try removeMenuItem()
    let variants = try #require(window.attachedSheet as? DialogPanel)
    let toggles = window.views(SettingsSwitch.self, in: variants)
    #expect(toggles.count == 2 && toggles.allSatisfy { $0.state == .off })
    let button = try #require(window.button("Remove", in: variants))
    #expect(!button.isEnabled)
    let chosen = try #require(toggles.first { $0.accessibilityLabel() == "Daylight" })
    chosen.performClick(nil)
    #expect(button.isEnabled)
    button.performClick(nil)
    #expect(workspace.p.customThemes?.map(\.id) == [dark.id])
    #expect(workspace.p.lightTheme == nil && workspace.p.darkTheme == dark.id)

    try removeMenuItem()
    let single = try #require(window.attachedSheet as? DialogPanel)
    try pressReturn(single)
    #expect(workspace.p.customThemes?.map(\.id) == [dark.id])
    try removeMenuItem()
    let confirmed = try #require(window.attachedSheet)
    try window.click("Remove", in: confirmed)
    #expect(workspace.p.customThemes?.isEmpty == true && workspace.p.darkTheme == nil)
  }

  private func pressReturn(_ panel: DialogPanel, keypad: Bool = false) throws {
    let character = keypad ? "\u{3}" : "\r"
    let key = try #require(NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: [], timestamp: 0,
      windowNumber: panel.windowNumber, context: nil, characters: character, charactersIgnoringModifiers: character,
      isARepeat: false, keyCode: keypad ? 76 : 36))
    #expect(panel.performKeyEquivalent(with: key))
  }

  @Test func returnNeverDeletesFromAQuestion() async throws {
    let (app, w, server, window) = stage()
    defer { withExtendedLifetime(app) {} }
    let a = try #require(w.shell.chats.first { $0.id == "a" })
    let b = try #require(w.shell.chats.first { $0.id == "b" })
    w.folderCopies = server
    let deleteChat = [a, b]
    for (index, chat) in deleteChat.enumerated() {
      w.performSidebarAction("Delete…", chats: [chat])
      let question = try #require(window.attachedSheet as? DialogPanel)
      try pressReturn(question, keypad: index == 1)
      #expect(window.attachedSheet == nil)
      #expect(await server.deleted.isEmpty)
    }

    w.confirmForget("other", name: "Other Mac")
    let computer = try #require(window.attachedSheet as? DialogPanel)
    try pressReturn(computer)
    #expect(window.attachedSheet == nil)

    w.permissions.insert("source-control:write")
    let chat = try #require(w.focused)
    chat.online = true
    chat.acceptChatUpdate(.snapshot([LookFixture.user("prompt", "Try two ideas")]))
    chat.showRaces([try RaceFixture.group("finished")])
    let card = try #require(chat.transcript.raceCards.values.first)
    var kept = false
    card.decide = { _, _, _, _ in kept = true; return .done }
    card.keep("b")
    let race = try #require(window.attachedSheet as? DialogPanel)
    try pressReturn(race)
    #expect(window.attachedSheet == nil && !kept)

    for danger in ["Delete action", "Delete now", "Remove project", "Remove folder", "Remove the sample", "Delete workflow"] {
      var pressed: Int?
      let dialog = GeneralDialog.ask(w.s, title: danger, buttons: [("Cancel", .cancel), (danger, .danger)]) { pressed = $0 }
      dialog.answers[1].keyEquivalent = "\r"
      try pressReturn(dialog.panel)
      #expect(pressed == 0, "\(danger)")
    }

    w.performSidebarAction("Delete…", chats: [a])
    let first = try #require(window.attachedSheet as? DialogPanel)
    let words = window.views(NSTextField.self, in: first).map(\.stringValue)
    #expect(words.contains("Delete “Trails”?"))
    #expect(await server.inspections == 0)
    w.showPanel(.chat("b"))
    try window.click("Delete", in: first)
    try await waitForSheet(window)
    let second = try #require(window.attachedSheet as? DialogPanel)
    let folderWords = window.views(NSTextField.self, in: second).map(\.stringValue)
    #expect(folderWords.contains(NativeStrings.text("Delete the folder copy too")))
    #expect(folderWords.contains { $0.contains("1 uncommitted file") })
    try pressReturn(second, keypad: true)
    #expect(window.attachedSheet == nil)
    #expect(await server.deleted.isEmpty)
    #expect(await server.removed.isEmpty)

    w.performSidebarAction("Delete…", chats: [a])
    let again = try #require(window.attachedSheet)
    try window.click("Delete", in: again)
    try await waitForSheet(window)
    let wanted = try #require(window.attachedSheet)
    try window.click("Keep the folder", in: wanted)
    for _ in 0..<40 {
      if await !server.deleted.isEmpty { break }
      try await Task.sleep(for: .milliseconds(5))
    }
    #expect(await server.deleted == ["a"])
    #expect(await server.removed.isEmpty)
  }

  private func waitForSheet(_ window: TargetSheetWindow) async throws {
    for _ in 0..<40 {
      if window.attachedSheet != nil { return }
      try await Task.sleep(for: .milliseconds(5))
    }
  }
}

@MainActor private final class TargetSheetWindow: NSWindow {
  private var presented: NSWindow?
  private(set) var didRequestFront = false
  override func makeKeyAndOrderFront(_ sender: Any?) { didRequestFront = true }
  private var completion: ((NSApplication.ModalResponse) -> Void)?
  override var attachedSheet: NSWindow? { presented }

  override func beginSheet(_ sheet: NSWindow, completionHandler: ((NSApplication.ModalResponse) -> Void)? = nil) {
    presented = sheet
    completion = completionHandler
  }

  override func endSheet(_ sheet: NSWindow, returnCode: NSApplication.ModalResponse) {
    guard presented === sheet else { return }
    let complete = completion
    presented = nil
    completion = nil
    complete?(returnCode)
  }

  func views<T>(_ type: T.Type, in window: NSWindow) -> [T] {
    func descendants(_ view: NSView) -> [T] {
      ((view as? T).map { [$0] } ?? []) + view.subviews.flatMap(descendants)
    }
    return window.contentView.map(descendants) ?? []
  }

  func button(_ title: String, in sheet: NSWindow) -> NSButton? {
    let label = NativeStrings.text(title)
    return views(NSButton.self, in: sheet).first { $0.title == label || $0.accessibilityLabel() == label }
  }

  func click(_ title: String, in sheet: NSWindow) throws {
    let item = button(title, in: sheet)
    try #require(item).performClick(nil)
  }
}

private actor TargetServer: FoxServer, PagesHost, FolderCopyKeeper {
  private let fixture = FixtureServer()
  private(set) var links = [[String: JSONValue]]()
  private(set) var deleted = [String]()
  private(set) var removed = [String]()
  private(set) var inspections = 0

  func send(_ command: FoxCommand) async throws {
    if case .delete(let id) = command { deleted.append(id) }
  }
  nonisolated func connection() -> AsyncStream<ConnectionState> { fixture.connection() }
  nonisolated func shell() -> AsyncThrowingStream<ShellState, Error> { fixture.shell() }
  nonisolated func chat(_ id: ChatID) -> AsyncThrowingStream<ChatUpdate, Error> { AsyncThrowingStream { _ in } }
  func providers() async throws -> [Provider] { [] }
  func folders(_ path: String) async throws -> [ServerFolder] { [] }
  nonisolated func terminals() -> AsyncThrowingStream<[TerminalInfo], Error> { fixture.terminals() }
  nonisolated func terminal(_ ref: TerminalRef, size: TerminalSize) -> any TerminalSession { fixture.terminal(ref, size: size) }

  func page<T: Decodable & Sendable>(_ method: String, _ input: [String: JSONValue]) async throws -> T {
    if method == "orchestration.dispatchCommand" { links.append(input) }
    return try JSONDecoder().decode(T.self, from: Data("{}".utf8))
  }
  func checkout(_ cwd: String) -> Checkout {
    inspections += 1
    return Checkout(sourceControlProvider: nil, isRepo: true, hasPrimaryRemote: false, isDefaultRef: false,
      refName: "trail", workingTree: .init(files: [.init(path: "notes.md", insertions: 1, deletions: 0)],
        filesOmitted: false, rootPath: nil), pr: nil)
  }
  func chatsInFolder(_ path: String) -> [ChatID] { ["a"] }
  func removesFolderCopies() -> Bool { false }
  func removeFolderCopy(_ path: String, of project: String) { removed.append(path) }
}
