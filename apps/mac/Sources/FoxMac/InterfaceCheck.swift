import AppKit
import FoxKit

struct CheckFailure: Error, CustomStringConvertible {
  let description: String
  init(_ description: String) { self.description = description }
}

@MainActor func checkInterface(_ app: Application) throws {
  let workspace = app.workspace
  guard AppResources.url("Lucide", "json", in: "ProjectArtwork") != nil,
    AppResources.url("Localizable", "xcstrings") != nil,
    AppResources.url("github", "svg", in: "ProjectArtwork/SourceControl") != nil
  else { throw CheckFailure("The package has no Fox_FoxMac.bundle") }
  let window = SettingsWindow(workspace)
  defer { window.close() }
  for page in Settings.Page.allCases {
    window.settings.select(page)
    window.settings.layoutSubtreeIfNeeded()
    guard window.settings.page == page else { throw CheckFailure("Settings page \(page.rawValue)") }
    print("Settings page", page.rawValue)
  }
  _ = window.settings.sourceMark("github", ready: true)
  for item in NSApp.mainMenu?.items ?? [] {
    guard let menu = item.submenu else { continue }
    menu.delegate?.menuNeedsUpdate?(menu)
    menu.update()
  }
  var menus = [
    workspace.sidebarAttentionMenu(), workspace.chatDetailMenu(), workspace.sidebarHistoryMenu(),
    workspace.sidebarFilterMenu(), workspace.sidebarViewMenu(), workspace.tabLaunchMenu(), workspace.splitMenu(), workspace.workspaceLaunchMenu(),
    workspace.workspaceSplitMenu(), workspace.paneSelectionMenu(), workspace.compactTabMenu(),
  ]
  menus += workspace.tabs.ids.map(workspace.tabMenu)
  menus += workspace.shell.projects.map(workspace.sidebarProjectMenu)
  if let chat = workspace.focused {
    menus += [chat.composerToolsMenu(), chat.stashMenu(), chat.sendActionMenu()]
    menus += chat.transcript.items.map { chat.queueControlMenu(for: $0) }
  }
  for menu in menus { menu.update() }
  print("Menus", menus.count)
  workspace.showCommandPalette()
  workspace.layoutSubtreeIfNeeded()
  workspace.hidePalette()
  let sheet = ProjectSettingsSheet("Add project", "This Mac", style: workspace.s)
  sheet.note("Start or open a project")
  sheet.action("Local folder") {}
  _ = FirstRunPage(app, progress: FirstRunProgress(UserDefaults(suiteName: "interface-check") ?? .standard))
  guard !app.main.isVisible, !window.isVisible else { throw CheckFailure("A window became visible") }
  print("Palette and sheets passed")
}

#if !FOX_STORE
  @MainActor func checkDirect() async throws {
    let server = FixtureServer(sample: true)
    let app = Application(server: server, live: false)
    var shell = server.shell().makeAsyncIterator()
    guard let state = try await shell.next() else { throw FoxClientError.disconnected }
    app.workspace.update(state)
    app.workspace.layoutSubtreeIfNeeded()
    try checkInterface(app)
  }
#endif
