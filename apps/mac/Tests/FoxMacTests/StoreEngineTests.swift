#if FOX_STORE_ENGINE
  import AppKit
  import CryptoKit
  @testable import FoxKit
  import SwiftUI
  import Testing

  @testable import FoxMac

  @MainActor private func defaults() throws -> UserDefaults {
    let name = "store-engine-" + UUID().uuidString
    let found = try #require(UserDefaults(suiteName: name))
    found.removePersistentDomain(forName: name)
    return found
  }

  @MainActor @Test func openedFoldersComeBackAfterARestart() throws {
    let defaults = try defaults()
    var opened = [String]()
    var gone = Set<String>()
    let ports = FolderAccess.Ports(
      save: { Data($0.path.utf8) },
      find: { data in
        let path = String(decoding: data, as: UTF8.self)
        return gone.contains(path) ? nil : (URL(filePath: path), false)
      },
      open: { opened.append($0.path); return true })
    let first = FolderAccess(defaults, ports: ports)
    first.restore()
    try first.keep(URL(filePath: "/work/one"))
    try first.keep(URL(filePath: "/work/one/inside"))
    try first.keep(URL(filePath: "/work/two"))
    #expect(first.covers("/work/one/a/b") && !first.covers("/work/one-more") && !first.covers("/work"))

    gone = ["/work/two"]
    let second = FolderAccess(defaults, ports: ports)
    second.restore()
    second.restore()
    #expect(opened == ["/work/one"] && second.folders.map(\.path) == ["/work/one"])

    gone = []
    let third = FolderAccess(defaults, ports: ports)
    third.restore()
    #expect(third.folders.map(\.path) == ["/work/one", "/work/two"])
  }

  @MainActor @Test func theLocalFolderPickerCanMakeAFolder() {
  #expect(FolderAccess.panel().canCreateDirectories)
}

@MainActor @Test func theFirstPageOffersThisMacBeforeAnotherComputer() {
    let page = StoreWelcome()
    page.frame = NSRect(x: 0, y: 0, width: 680, height: 640)
    var used = 0
    page.useThisMac = { used += 1 }
    page.layoutSubtreeIfNeeded()
    #expect(!page.start.isHidden && !page.other.isHidden && page.start.frame.maxY <= page.other.frame.minY)
    #expect(page.other.frame.maxY <= page.sample.frame.minY)
    page.start.invoke()
    #expect(used == 1 && page.page == .welcome)
    page.showLocalProblem("No room")
    page.layoutSubtreeIfNeeded()
    #expect(page.instructions.stringValue == "No room" && !page.start.isHidden)
    page.other.invoke()
    page.layoutSubtreeIfNeeded()
    #expect(page.page == .connect && page.other.isHidden)
  }

  @MainActor @Test func theSignInOpensEachPageOnce() throws {
    let card = StoreSignIn(Style(Preferences()), server: nil)
    var pages = [String]()
    card.open = { pages.append($0.absoluteString) }
    card.found("unauthenticated")
    #expect(card.status == .signedOut)
    func answer(_ phase: String, _ url: String) throws -> AgentSignIn {
      try JSONDecoder().decode(AgentSignIn.self, from: Data(
        #"{"phase":"\#(phase)","flowId":"f","interaction":{"id":"browser","type":"browser","url":"\#(url)"}}"#.utf8))
    }
    card.found(try answer("waiting", "https://auth.openai.com/a"))
    card.found(try answer("waiting", "https://auth.openai.com/a"))
    card.found(try answer("waiting", "file:///etc/passwd"))
    #expect(pages == ["https://auth.openai.com/a"] && card.status == .waiting(nil))
    card.found("unauthenticated")
    #expect(card.status == .waiting(nil))
    card.found("authenticated")
    #expect(card.status == .ready)
  }

  @MainActor @Test func theStoreEngineFindsGitAndEndsWithTheApp() {
    let path = Engine.sandboxPath("/Fox/bin").split(separator: ":").map(String.init)
    #expect(path.first == "/Fox/bin")
    #expect(path.firstIndex(of: "/Library/Developer/CommandLineTools/usr/bin")! < path.firstIndex(of: "/usr/bin")!)
    #expect(!Engine.outlivesTheApp)
  }

  @Test(.enabled(if: ProcessInfo.processInfo.environment["FOX_ENGINE20_PICTURES"] != nil))
  @MainActor func storeEngineAgentPictures() throws {
    NSApplication.shared.setActivationPolicy(.prohibited)
    let folder = URL(filePath: try #require(ProcessInfo.processInfo.environment["FOX_ENGINE20_PICTURES"]))
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    let agent = try JSONDecoder().decode(SetupAgent.self, from: Data(
      #"{"instanceId":"codex","driver":"codex","enabled":true,"installed":true,"version":"0.180.0","status":"error","auth":{"status":"unknown"},"message":"Fox could not start its bundled Codex."}"#.utf8))
    for (look, mode) in [("dark", Mode.dark), ("light", .light)] {
      var preferences = Preferences()
      preferences.mode = mode
      for width in [420, 620] {
        let style = Style(preferences)
        let card = StoreSignIn(style, server: nil)
        card.found(agent)
        card.frame = NSRect(x: 0, y: 0, width: CGFloat(width), height: 96)
        let background = NSView(frame: card.frame)
        background.wantsLayer = true
        background.layer?.backgroundColor = style.panel.cgColor
        background.addSubview(card)
        try OverlayPictures.save(OverlayPictures.picture(background), to: folder.appending(path: "sign-in-\(width)-\(look).png"))
      }
    }
  }

  @Test(.enabled(if: ProcessInfo.processInfo.environment["FOX_STORE_ENGINE_PICTURES"] != nil))
  @MainActor func storeEnginePictures() throws {
    let folder = URL(filePath: try #require(ProcessInfo.processInfo.environment["FOX_STORE_ENGINE_PICTURES"]))
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    func picture(_ name: String, _ view: NSView) throws {
      view.frame = NSRect(x: 0, y: 0, width: 680, height: 640)
      view.layoutSubtreeIfNeeded()
      let image = try #require(view.bitmapImageRepForCachingDisplay(in: view.bounds))
      view.cacheDisplay(in: view.bounds, to: image)
      try #require(image.representation(using: .png, properties: [:])).write(to: folder.appending(path: name + ".png"))
    }
    let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 680, height: 640), styleMask: .borderless,
      backing: .buffered, defer: false)
    try picture("first", StoreWelcome())
    let here = Destination(base: URL(string: "http://127.0.0.1:1")!, environmentID: "here", local: true)
    let app = Application(server: FixtureServer(sample: true), live: false, window: window, destination: here)
    let page = FirstRunPage(app, progress: FirstRunProgress(try defaults()), step: .agents)
    #expect(page.steps == [.look, .agents, .done])
    try picture("agents", page)
    let card = try #require(descendants(page).compactMap { $0 as? StoreSignIn }.first)
    card.found("unauthenticated")
    try picture("agents-signed-out", page)
    card.found("authenticated")
    try picture("agents-ready", page)
  }

  @MainActor private func storeApp(_ tabs: (Workspace) -> Void = { _ in }, size: NSSize = NSSize(width: 1200, height: 700),
    mode: Mode = .dark) throws -> Application
  {
    let window = NSWindow(contentRect: NSRect(origin: .zero, size: size), styleMask: .borderless, backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    let here = Destination(base: URL(string: "http://127.0.0.1:1")!, environmentID: "here", local: true)
    let app = Application(server: FixtureServer(sample: true), live: true, window: window, destination: here, defaults: try defaults())
    var look = app.workspace.p
    look.mode = mode
    app.workspace.applySettings(look)
    app.connection(.ready(ServerInfo(name: "Sample", version: "1", environmentID: "here",
      permissions: ["terminal:operate", "orchestration:operate", "filesystem:read"], sessionID: "one")))
    app.workspace.update(.init(projects: [Project(id: "trail", name: "trail-map", path: "/sample/trail-map")],
      chats: [Chat(id: "chat", projectID: "trail", title: "Trail labels", status: .idle, updatedAt: .now)]))
    tabs(app.workspace)
    app.workspace.displayTab()
    app.workspace.layoutSubtreeIfNeeded()
    return app
  }

  @MainActor @Test func theStoreEngineOffersNoTerminalOnThisMac() throws {
    let app = try storeApp { $0.tabs.insert(.pane(.chat("chat"))) }
    defer { app.main.close() }
    let w = app.workspace
    #expect(!w.allowsWorkspaceOperation("terminal:operate") && w.allowsWorkspaceOperation("filesystem:read"))
    let titles = w.commands.map(\.title)
    #expect(!titles.contains { $0.contains("Terminal") } && !titles.contains("Split Down"))
    #expect(w.commands.first { $0.title == "Search…" }?.key == "k" && w.commands.first { $0.title == "Changes" }?.key == "d")
    for menu in [w.tabLaunchMenu(), w.workspaceLaunchMenu(), w.splitMenu(), w.workspaceSplitMenu()] {
      #expect(!menu.items.contains { $0.title.contains("Terminal") })
    }
    let keys = KeyboardShortcutRows.groups(config: nil, send: .enter, search: "", terminals: app.offersTerminals)
    #expect(!keys.contains { $0.title == "Terminal" } && keys.contains { $0.title == "Chats" })
    #expect(Settings.searchResults("quick terminal", terminals: false).isEmpty)
    let page = FirstRunPage(app, progress: FirstRunProgress(try defaults()), step: .done)
    page.frame = NSRect(x: 0, y: 0, width: 680, height: 640)
    page.layoutSubtreeIfNeeded()
    #expect(!descendants(page).contains { ($0 as? NSTextField)?.stringValue == "Show the terminal" })

    app.pairedEnvironments = [Destination(base: URL(string: "http://192.168.1.9:1")!, environmentID: "other", local: false)]
    app.refreshCommands()
    #expect(app.offersTerminals && w.commands.contains { $0.title == "Toggle Terminal" })
    #expect(w.lacksTerminals("chat"))
  }

  @MainActor @Test func aSavedTerminalSaysWhyItStaysEmpty() throws {
    let pane = Pane.terminal("chat", "term-1")
    let app = try storeApp {
      let tab = $0.tabs.insert(.split(UUID(), false, 0.5, .pane(.chat("chat")), .pane(pane)))
      $0.tabs.remember(pane, in: tab)
      $0.tabs.terminalLaunchFailures[pane] = .init(message: "The server refused this action.", directory: "/sample/trail-map", worktree: nil, model: nil)
    }
    defer { app.main.close() }
    let w = app.workspace
    let panel = try #require(w.panes[pane]?.content as? NoTerminalPanel)
    #expect(w.attention(for: pane) == nil)
    let words = try #require(descendants(panel).compactMap { $0 as? NSTextField }.first { $0.stringValue == Workspace.noTerminalsReason })
    let needed = words.cell?.cellSize(forBounds: NSRect(x: 0, y: 0, width: words.frame.width, height: 1000)).height ?? 0
    #expect(words.frame.height >= needed && needed > 20)
    w.requestPaneClose(pane)
    #expect(w.leaves == [.chat("chat")])
  }

  @MainActor @Test func newChatsStartWithFullAccessAndHonorAskFirst() throws {
    let app = try storeApp { $0.newChat("trail") }
    defer { app.main.close() }
    let w = app.workspace
    #expect(w.newChatPermission(w.shell.projects.first) == "full-access")
    let menu = try #require(w.focused).makeDraftPermissions()
    let words = descendants(menu).compactMap { ($0 as? NSTextField)?.stringValue }
    #expect(words.contains(NewChatChoices.sandboxReason) && !words.contains("Super agent mode"))
    w.projectDefaults = ["defaultRuntimeMode": .string("approval-required")]
    #expect(w.newChatPermission(w.shell.projects.first) == "approval-required")
  }

  @MainActor @Test func anUnsentChatAndItsSecondPaneComeBack() throws {
    let store = try defaults(), key = SymmetricKey(size: .bits256)
    let here = Destination(base: URL(string: "http://127.0.0.1:1")!, environmentID: "here", local: true)
    let later = Destination(base: URL(string: "http://127.0.0.1:2")!, environmentID: "here", local: true)
    func start(_ place: Destination, _ key: SymmetricKey?) -> Application {
      let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1200, height: 700), styleMask: .borderless, backing: .buffered, defer: false)
      window.isReleasedWhenClosed = false
      let app = Application(server: FixtureServer(sample: true), live: true, window: window, destination: place, workspaceKey: key, defaults: store)
      app.workspace.update(.init(projects: [Project(id: "trail", name: "trail-map", path: "/sample/trail-map")], chats: []))
      return app
    }
    let first = start(here, key)
    first.workspace.newChat("trail")
    let chat = try #require(first.workspace.focused)
    chat.draft.text = "Not sent yet"
    first.workspace.tabs.replace(try #require(first.workspace.tabs.active),
      with: .split(UUID(), false, 0.5, .pane(.chat(chat.id)), .pane(.dock(.files, chat.id))))
    first.saveOpenWorkspaces()
    first.main.close()

    let second = start(later, key)
    defer { second.main.close() }
    #expect(second.workspace.tabs.layout?.leaves == [.chat(chat.id), .dock(.files, chat.id)])
    #expect(second.workspace.drafts[chat.id]?.text == "Not sent yet")
    let keyless = start(later, nil)
    defer { keyless.main.close() }
    #expect(keyless.workspace.tabs.ids.isEmpty)
  }

  @MainActor @Test func aMacWithoutDeveloperToolsSaysSo() {
    #expect(!Engine.hasGit("/nowhere:/nowhere/no-tools:/usr/bin"))
    let card = StoreSignIn(Style(Preferences()), server: nil)
    card.hasGit = false
    card.found("authenticated")
    #expect(descendants(card).contains { ($0 as? NSTextField)?.stringValue.contains("xcode-select --install") == true })
  }

  @Test(.enabled(if: ProcessInfo.processInfo.environment["FOX_STORE_ENGINE_PICTURES"] != nil))
  @MainActor func storeThirteenPictures() throws {
    let folder = URL(filePath: try #require(ProcessInfo.processInfo.environment["FOX_STORE_ENGINE_PICTURES"]))
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    for (look, mode) in [("dark", Mode.dark), ("light", .light)] {
      for (room, width) in [("wide", CGFloat(1200)), ("narrow", 620)] {
        func save(_ name: String, _ view: NSView) throws {
          try OverlayPictures.save(OverlayPictures.picture(view), to: folder.appending(path: "13-\(name)-\(room)-\(look).png"))
        }
        let size = NSSize(width: width, height: 640)
        let pane = Pane.terminal("chat", "term-1")
        let saved = try storeApp({
          let tab = $0.tabs.insert(.split(UUID(), width < 700, 0.5, .pane(.chat("chat")), .pane(pane)))
          $0.tabs.remember(pane, in: tab)
        }, size: size, mode: mode)
        try save("terminal", try #require(saved.main.contentView))
        saved.openSettings(.keyboard)
        if let settings = saved.preferences {
          settings.setContentSize(NSSize(width: width == 620 ? 720 : 1100, height: 640))
          try save("keyboard", try #require(settings.contentView))
        }
        saved.openSettings(.appearance, target: "Short agent steps")
        if let settings = saved.preferences { try save("appearance", try #require(settings.contentView)) }
        saved.preferences?.close()
        let hint = QuitHint("Hold ⌘Q or press twice to quit", style: saved.workspace.s, room: width - 32)
        hint.frame.origin = NSPoint(x: (width - hint.frame.width) / 2, y: 140)
        saved.main.contentView?.addSubview(hint)
        try save("quit", try #require(saved.main.contentView))
        saved.main.close()

        let draft = try storeApp({ $0.newChat("trail") }, size: size, mode: mode)
        let chat = try #require(draft.workspace.focused)
        try save("permissions", chat.makeDraftPermissions())
        let codex = try JSONDecoder().decode([Provider].self, from: Data(
          #"[{"instanceId":"codex","driver":"codex","displayName":"Codex","auth":{"status":"unauthenticated"},"models":[]}]"#.utf8))
        let picker = ComposerModelPicker(baseCatalog: codex, style: draft.workspace.s, online: true, favorites: [], recent: [],
          selection: nil, close: {}, choose: { _ in }, setUp: {}, signIn: { _ in }, saveFavorites: { _, _ in },
          saveDefault: { _, _ in }, savedOptions: { _, _ in nil })
        let box = NSHostingView(rootView: picker)
        box.appearance = draft.workspace.s.appearance
        box.frame = NSRect(x: 0, y: 0, width: ModelPickerPlacement.width, height: picker.initialHeight)
        try save("sign-in", box)
        try save("new-chat", try #require(draft.main.contentView))
        let page = FirstRunPage(draft, progress: FirstRunProgress(try defaults()), step: .done)
        page.frame = NSRect(x: 0, y: 0, width: width == 620 ? 500 : 900, height: 640)
        try save("done", page)
        let card = StoreSignIn(draft.workspace.s, server: nil)
        card.hasGit = false
        card.found("authenticated")
        card.frame = NSRect(x: 0, y: 0, width: 420, height: 170)
        try save("no-git", card)
        draft.main.close()
      }
    }
  }

  @MainActor private func descendants(_ view: NSView) -> [NSView] {
    view.subviews + view.subviews.flatMap(descendants)
  }
#endif
