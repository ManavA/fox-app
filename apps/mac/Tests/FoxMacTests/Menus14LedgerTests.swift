import AppKit
import Testing
import WebKit

@testable import FoxKit
@testable import FoxMac

@MainActor @Suite(.serialized) struct Menus14LedgerTests {
  private func stage(_ server: any FoxServer = WorkspacePictureServer(), live: Bool = false,
    defaults: UserDefaults = .standard) -> Application
  {
    let window = FeelWindow(contentRect: NSRect(x: 0, y: 0, width: 1200, height: 760),
      styleMask: [.titled], backing: .buffered, defer: false)
    let app = Application(server: server, live: live, window: window, defaults: defaults)
    let workspace = app.workspace
    workspace.connected = true
    workspace.permissions = ["orchestration:operate"]
    workspace.update(.init(projects: [Project(id: "p", name: "trail-map", path: "/sample/trail-map")],
      chats: [Chat(id: "chat-1", projectID: "p", title: "Trail map", status: .done, updatedAt: .now)]))
    workspace.open("chat-1")
    workspace.layoutSubtreeIfNeeded()
    return app
  }

  private func run(_ title: String, in path: [String], app: Application) throws {
    app.installMenus()
    var menu = try #require(NSApp.mainMenu)
    for name in path {
      menu = try #require(menu.item(withTitle: NativeStrings.text(name))?.submenu)
    }
    let item = try #require(menu.item(withTitle: NativeStrings.text(title)))
    try #require(app.validateMenuItem(item))
    #expect(NSApp.sendAction(try #require(item.action), to: item.target, from: item))
    #expect(!app.main.isVisible)
  }

  @Test func viewFilesOpensTheSelectedChatsFiles() async throws {
    let app = stage()
    defer { app.main.close() }
    try run("Files", in: ["View"], app: app)
    let panel = try #require(app.workspace.inspector)
    #expect(panel.chat == "chat-1")
    let files = try #require(panel.files)
    await files.load?.value
    #expect(files.tree.numberOfRows == 2)
    #expect(app.workspace.leaves.contains(.dock(.files, "chat-1")))
  }

  @Test(.enabled(if: ComputerServer.node != nil)) func theFileAndProjectSearchMenusOpenDifferentSearches() async throws {
    let site = try await ComputerServer("studio", "Studio")
    defer { site.stop() }
    let server = try site.client()
    try await ready(server)
    server.draftFolders.withLock { $0["chat-1"] = "/sample/trail-map" }
    let app = stage(server)
    defer { app.main.close() }
    let workspace = app.workspace
    try run("Find File…", in: ["File"], app: app)
    let filenames = try #require(workspace.palette)
    filenames.search?("studio")
    try await soon("file in the project search") { filenames.choices.contains { $0.title == "studio.md" } }
    let fileRequest = try await site.requests("projects.searchEntries").last
    #expect(fileRequest?["cwd"] as? String == "/sample/trail-map" && fileRequest?["query"] as? String == "studio")
    try run("Search Project…", in: ["View"], app: app)
    let contents = try #require(workspace.palette)
    #expect(contents !== filenames)
    #expect(contents.empty.stringValue == NativeStrings.text("Type to search this chat’s folder."))
    contents.search?("ridge")
    try await soon("project content search request") {
      let request = try await site.requests("projects.searchContents").last
      return request?["cwd"] as? String == "/sample/trail-map" && request?["query"] as? String == "ridge"
    }
    try await soon("matching line in the project search") {
      contents.choices.contains { $0.title == "studio.md:3" && $0.subtitle == "A ridge line." }
    }
  }

  @Test(.enabled(if: ComputerServer.node != nil)) func fileSearchBackAndEscapeRestoreTheCommandQuery() async throws {
    let site = try await ComputerServer("studio", "Studio")
    defer { site.stop() }
    let server = try site.client()
    try await ready(server)
    let app = stage(server)
    defer { app.main.close() }
    let workspace = app.workspace
    for (command, query, useBack) in [("Go to file", "go to file", true),
      ("Search project contents", "search project contents", false)] {
      workspace.showCommandPalette()
      let parent = try #require(workspace.palette)
      parent.field.stringValue = query
      parent.search?(query)
      let index = try #require(parent.choices.firstIndex { $0.title == command })
      parent.select(index)
      parent.performSelection()
      let child = try #require(workspace.palette)
      #expect(child !== parent)
      if useBack {
        child.layoutSubtreeIfNeeded()
        let back = try #require(pageViews(child).compactMap { $0 as? NSButton }
          .first { $0.accessibilityLabel() == "Back" })
        back.performClick(nil)
      } else {
        child.escape()
      }
      let restored = try #require(workspace.palette)
      #expect(restored.field.stringValue == query)
      #expect(restored.choices.indices.contains(restored.table.selectedRow))
      #expect(restored.choices[restored.table.selectedRow].title == command)
    }
  }

  @Test func thePaletteCyclesChatDetailUsingTheExistingShortcutAction() throws {
    let app = stage()
    defer { app.main.close() }
    let workspace = app.workspace
    let chat = try #require(workspace.current?.id)
    let start = workspace.p.detail(of: chat)
    let command = try #require(workspace.commandPaletteActions().first { $0.title == "Change Chat Detail" })
    command.run()
    #expect(workspace.p.detail(of: chat) == start.next)
  }

  @Test(.enabled(if: ComputerServer.node != nil)) func addProjectOpensTheRemoteProjectPicker() async throws {
    let site = try await ComputerServer("studio", "Studio")
    defer { site.stop() }
    let server = try site.client()
    try await ready(server)
    let domain = "Menus14LedgerTests." + UUID().uuidString
    let defaults = try #require(UserDefaults(suiteName: domain))
    let language = NativeStrings.choice
    let app = stage(server, live: true, defaults: defaults)
    defer {
      app.main.close()
      defaults.removePersistentDomain(forName: domain)
      NativeStrings.choice = language
    }
    let workspace = app.workspace
    #expect(workspace.projectPanel == nil)
    try run("Add Project…", in: ["File"], app: app)
    let picker = try #require(workspace.projectPanel)
    #expect(picker.superview === workspace && !picker.isHidden && picker.step == .start)
  }

  #if !FOX_STORE
    @Test(.enabled(if: ComputerServer.node != nil)) func theComputerControlMenusSendEachCommandToTheFixture() async throws {
      let site = try await ComputerServer("studio", "Studio")
      defer { site.stop() }
      let server = try site.client()
      try await ready(server)
      let app = stage(server)
      defer { app.main.close() }
      let setup = EngineSetup(app, server: server, local: false)
      setup.hasComputerChannel = true
      app.localSetup = setup

      try run("Allow Computer Control…", in: ["Chat", "More"], app: app)
      try await soon("allow request") { try await site.requests("computerControl.turnOn").count == 1 }
      try run("Turn Off Computer Control", in: ["Chat", "More"], app: app)
      try await soon("turn off request") {
        let request = try await site.requests("server.updateSettings").last
        return (request?["patch"] as? [String: Bool])?["enableComputerControl"] == false
      }
      try run("Stop Computer Control", in: ["Chat", "More"], app: app)
      try await soon("stop request") { try await site.requests("computerControl.stop").count == 1 }
    }

    @Test func thePaletteFindsTextAndTheMenuMovesToThePreviousMatch() async throws {
      let app = stage()
      defer { app.main.close() }
      let workspace = app.workspace
      let browser = try #require(workspace.showBrowser())
      let pane = try #require(workspace.leaves.first { $0.isBrowser })
      workspace.focus(pane)
      let page = WKWebView()
      browser.page = page
      page.loadHTMLString("<title>Trail map</title><p id='first'>Ridge</p><p id='second'>Ridge</p>", baseURL: nil)
      workspace.layoutSubtreeIfNeeded()
      try await soon("loaded fixture page") { page.title == "Trail map" && !page.isLoading }
      let find = try #require(workspace.commandPaletteActions().first { $0.title == "Find on page" })
      find.run()
      #expect(browser.finding)
      browser.findField.stringValue = "Ridge"
      let selection = "getSelection().anchorNode?.parentElement.id"
      try run("Find Next", in: ["Edit"], app: app)
      try await soon("first match") { try await page.evaluateJavaScript(selection) as? String == "first" }
      try run("Find Next", in: ["Edit"], app: app)
      try await soon("second match") { try await page.evaluateJavaScript(selection) as? String == "second" }
      try run("Find Previous", in: ["Edit"], app: app)
      try await soon("previous match") { try await page.evaluateJavaScript(selection) as? String == "first" }
      browser.findField.stringValue = "Glacier"
      try run("Find Next", in: ["Edit"], app: app)
      try await soon("missing text") { browser.findResult.stringValue == NativeStrings.text("No matches") }
    }

    @Test func theBrowserMenuFocusesTheAddressNavigatesAndReloads() async throws {
      let app = stage()
      defer { app.main.close() }
      let workspace = app.workspace
      let browser = try #require(workspace.showBrowser())
      let pane = try #require(workspace.leaves.first { $0.isBrowser })
      let page = WKWebView()
      browser.page = page
      let directory = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString, directoryHint: .isDirectory)
      try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: false)
      defer { try? FileManager.default.removeItem(at: directory) }
      let first = directory.appending(path: "first.html")
      let second = directory.appending(path: "second.html")
      try "<title>First page</title>".write(to: first, atomically: true, encoding: .utf8)
      try "<title>Second page</title>".write(to: second, atomically: true, encoding: .utf8)
      page.loadFileURL(first, allowingReadAccessTo: directory)
      try await soon("first fixture page") { page.title == "First page" && !page.isLoading }
      page.loadFileURL(second, allowingReadAccessTo: directory)
      try await soon("second fixture page") { page.title == "Second page" && !page.isLoading }
      workspace.focus(.chat("chat-1"))
      try run("Focus Web Address", in: ["Pane", "Browser"], app: app)
      #expect(workspace.selected == pane)
      let editor = try #require(browser.address.currentEditor())
      #expect(app.main.firstResponder === editor)
      browser.needsLayout = true
      browser.layoutSubtreeIfNeeded()
      try run("Back in Browser", in: ["Pane", "Browser"], app: app)
      try await soon("back to the first page") { page.title == "First page" && !page.isLoading }
      browser.needsLayout = true
      browser.layoutSubtreeIfNeeded()
      try run("Forward in Browser", in: ["Pane", "Browser"], app: app)
      try await soon("forward to the second page") { page.title == "Second page" && !page.isLoading }
      try "<title>Reloaded second page</title>".write(to: second, atomically: true, encoding: .utf8)
      try run("Reload Preview", in: ["Pane", "Browser"], app: app)
      try await soon("changed fixture page after reload") { page.title == "Reloaded second page" && !page.isLoading }
    }
  #endif
}
