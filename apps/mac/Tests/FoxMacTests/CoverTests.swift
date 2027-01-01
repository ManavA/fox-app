import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

/// A page over the chats takes every command that would reach a chat, a tab or a terminal behind it.
@Suite(.serialized) @MainActor struct CoverTests {
  enum Over: CaseIterable { case setup, walk, cards, page, usage }

  private func stage() throws -> (Application, Conversation) {
    let app = Application(server: FixtureServer(), live: false)
    let chats = ["one", "two"].map { Chat(id: $0, projectID: "trail", title: "Chat \($0)", status: .idle, updatedAt: .now) }
    app.workspace.update(.init(projects: [Project(id: "trail", name: "Trail", path: "/sample/trail")], chats: chats))
    app.workspace.permissions = ["filesystem:read", "terminal:operate", "orchestration:operate"]
    app.workspace.connected = true
    chats.forEach { app.workspace.open($0.id) }
    app.tour = Tour(app, try #require(UserDefaults(suiteName: "cover-" + UUID().uuidString)))
    let chat = try #require(app.workspace.focused)
    chat.online = true
    chat.editor.string = "half written"
    chat.draft.text = "half written"
    chat.refresh()
    return (app, chat)
  }

  private func put(_ over: Over, on app: Application) throws {
    switch over {
    case .setup:
      let page = FirstRunPage(app, progress: FirstRunProgress(try #require(UserDefaults(suiteName: "cover-" + UUID().uuidString))), preview: true)
      app.firstRun = page
      app.main.contentView = page
    case .walk: app.tour.startWalk()
    case .cards: app.tour.openList()
    case .page: app.workspace.openPage(.pulls)
    case .usage: app.workspace.openUsage()
    }
  }

  @Test func withoutAPageTheCommandSends() throws {
    let (app, chat) = try stage()
    #expect(app.menuState("Send").enabled && chat.send.isEnabled)
    app.workspace.performCommand("Send")
    #expect(chat.draft.sending || chat.draft.text.isEmpty)
  }

  @Test(arguments: Over.allCases) func nothingIsSentFromBehindAPage(_ over: Over) throws {
    let (app, chat) = try stage()
    try put(over, on: app)
    for name in ["Send", "Queue Message", "Steer Message", "Stop", "Mark done", "Archive Chat", "Delete…", "Close others"] {
      #expect(!app.menuState(name).enabled, "\(name)")
      app.workspace.performCommand(name)
    }
    for id in ["composer.sendAlternate", "thread.settle", "terminal.close", "workspace.closeOtherTabs"] {
      _ = app.workspace.runKeyboardCommand(id)
    }
    #expect(!chat.draft.sending && chat.draft.text == "half written" && app.workspace.tabs.ids.count == 2)
  }

  @Test(arguments: [Over.walk, .cards, .page, .usage], ["menu", "key"]) func closeTabClosesThePageFirst(_ over: Over, _ way: String) throws {
    let (app, _) = try stage()
    try put(over, on: app)
    let w = app.workspace
    if way == "menu" { w.performCommand("Close Tab") } else { _ = w.runKeyboardCommand("workspace.closeTab") }
    #expect(w.tabs.ids.count == 2)
    #expect(app.main.contentView === w && w.page == nil && w.usageSheet == nil)
    w.performCommand("Close Tab")
    #expect(w.tabs.ids.count == 1)
  }

  @Test func closeTabDuringTheSetupKeepsTheTabs() throws {
    let (app, _) = try stage()
    try put(.setup, on: app)
    app.workspace.performCommand("Close Tab")
    #expect(app.workspace.tabs.ids.count == 2)
  }

  @Test func overTheWholeWindowOnlyTheAppItselfAnswers() throws {
    let (app, _) = try stage()
    try put(.walk, on: app)
    let works = Set(app.catalog().map(\.title).filter { app.menuState($0).enabled })
    #expect(works.isSuperset(of: ["Settings…", "Close Tab", "Close Window", "Set Up Fox…", "Keyboard shortcuts"]))
    #expect(works.isDisjoint(with: ["New Chat…", "New Tab", "Split…", "Codex Terminal", "Search…", "Next Tab", "Toggle Sidebar"]))
    app.tour.close()
    #expect(app.menuState("New Chat…").enabled && app.menuState("Send").enabled)
  }

  @Test func overTheChatsThePlacesStayInReach() throws {
    let (app, _) = try stage()
    try put(.page, on: app)
    for name in ["New Chat…", "Search…", "Next Tab", "Commander", "Toggle Sidebar", "Settings…"] {
      #expect(app.menuState(name).enabled, "\(name)")
    }
  }
}
