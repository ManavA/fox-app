import AppKit
import Testing
import UserNotifications
@testable import FoxKit
@testable import FoxMac

/// One test for each promise of the menus, the search panel, the alerts and the window.
@MainActor @Suite(.serialized) struct MenuParityTests {
  private func stage(_ server: (any FoxServer)? = nil, chats: [Chat]? = nil, window: NSWindow? = nil) -> (app: Application, w: Workspace) {
    let app = Application(server: server ?? FixtureServer(sample: true), live: false, window: window), w = app.workspace
    w.frame = NSRect(x: 0, y: 0, width: 1200, height: 760)
    w.connected = true
    w.permissions = ["terminal:operate", "orchestration:operate", "orchestration:read"]
    var project = Project(id: "p", name: "trail-map", path: "/sample/trail-map")
    project.repositoryKey = "github.com/hills/trail-map"
    w.update(ShellState(projects: [project], chats: chats ?? [chat("a"), chat("b")]))
    w.open("a")
    w.layoutSubtreeIfNeeded()
    return (app, w)
  }

  private func chat(_ id: String, _ status: ChatStatus = .done) -> Chat {
    Chat(id: id, projectID: "p", title: "Chat " + id, status: status, updatedAt: .now)
  }

  private func row(_ w: Workspace, _ title: String) -> Command? { w.commandPaletteActions().first { $0.title == title } }

  private func menus(_ app: Application) throws -> [String: NSMenu] {
    app.installMenus()
    return Dictionary(try #require(NSApp.mainMenu).items.compactMap(\.submenu).map { ($0.title, $0) }, uniquingKeysWith: { a, _ in a })
  }

  private func all(_ menu: NSMenu) -> [NSMenuItem] { menu.items.flatMap { [$0] + ($0.submenu.map(all) ?? []) } }

  #if !FOX_STORE
    @Test func projectSettingsIsFoundFromAChatWithoutAProject() {
      let projectless = Chat(id: "a", projectID: "", title: "Notes", status: .done, updatedAt: .now)
      let (app, workspace) = stage(chats: [projectless])
      defer { app.main.close() }
      #expect(row(workspace, "Project settings") != nil)
    }

    @Test(.enabled(if: ComputerServer.node != nil)) func pinProjectPinsTheGroupedFolders() async throws {
      let site = try await ComputerServer("studio", "Studio")
      defer { site.stop() }
      let server = try site.client()
      try await ready(server)
      let (app, workspace) = stage(server)
      defer { app.main.close() }
      var peerFolder = Project(id: "copy", name: "trail copy", path: "/sample/copy")
      peerFolder.repositoryKey = workspace.shell.projects.first?.repositoryKey
      workspace.update(.init(projects: workspace.shell.projects + [peerFolder], chats: [chat("a")]))
      try #require(row(workspace, "Pin project")).run()
      try await soon("both folders are pinned") {
        let writes = try await site.requests().filter { $0["type"] as? String == "project.update" }
        return Set(writes.filter { $0["pinned"] as? Bool == true }.compactMap { $0["projectId"] as? String }) == ["p", "copy"]
      }
    }
  #endif

  // MARK: Search panel

  @Test func arrowsMoveTheChoiceAndTheFooterShowsTheKeys() throws {
    let (_, w) = stage()
    w.showPalette()
    let view = try #require(w.palette)
    let editor = NSTextView(), start = view.table.selectedRow
    _ = view.control(view.field, textView: editor, doCommandBy: #selector(NSResponder.moveDown(_:)))
    #expect(view.table.selectedRow > start)
    _ = view.control(view.field, textView: editor, doCommandBy: #selector(NSResponder.moveUp(_:)))
    #expect(view.table.selectedRow == start)
    let hints = view.hints.map(\.label)
    #expect(hints.contains("Navigate") && hints.contains("Open") && hints.contains("Close"))
    _ = view.control(view.field, textView: editor, doCommandBy: #selector(NSResponder.cancelOperation(_:)))
    #expect(w.palette == nil)
  }

  @Test func anEmptySearchSaysSo() {
    let (_, w) = stage()
    w.showPalette()
    w.palette?.search?("zqxzqx")
    #expect(w.palette?.choices.isEmpty == true && w.palette?.empty.isHidden == false)
    #expect(w.palette?.empty.stringValue == NativeStrings.text("No matching results."))
  }

  @Test func chatsOfTheSearchCanBeDragged() throws {
    let (_, w) = stage()
    w.showPalette()
    w.palette?.search?("Chat b")
    let view = try #require(w.palette), index = try #require(view.choices.firstIndex { $0.chatID == "b" })
    let item = view.tableView(view.table, pasteboardWriterForRow: index) as? NSPasteboardItem
    #expect(item?.string(forType: PaletteBackdrop.chatType) == "b")
    #expect(view.tableView(view.table, pasteboardWriterForRow: try #require(view.choices.firstIndex { $0.chatID == nil })) == nil)
  }

  @Test func rowsForNewChatsPanesAndFiles() {
    let (_, w) = stage()
    for title in [said("New chat in %1$@", "trail-map"), "New chat in...", "Split down",
      "Find in current chat", "Open settings", "Link a pull request to this chat…"] {
      #expect(row(w, title) != nil, "\(title)")
    }
    #expect(row(w, "Show helpers") == nil)
  }

  @Test func rowsThatNeedARealServer() throws {
    let remote = try RemoteServer(base: URL(string: "http://127.0.0.1:9")!, credential: .bearer("fixture"),
      model: FoxModel(instanceId: "codex", model: "default"))
    let (_, w) = stage(remote)
    for title in ["New chat without a project", "Share with guest", "Restart agent session", "Pin project", "Go to file", "Search project contents"] {
      #expect(row(w, title) != nil, "\(title)")
    }
    w.permissions.remove("orchestration:operate")
    #expect(row(w, "Pin project") == nil && row(w, "Restart agent session") == nil)
  }

  @Test(.enabled(if: ComputerServer.node != nil)) func messagesAreFoundInTheSearch() async throws {
    let server = try await ComputerServer("computer-a", "Studio")
    defer { server.stop() }
    let remote = try server.client()
    try await ready(remote)
    let (_, w) = stage(remote, chats: ["chat-1", "chat-2"].map { chat($0) })
    w.showPalette()
    w.palette?.search?("river")
    try await soon("hit in a message") { w.palette?.choices.contains { $0.group == "In messages" && $0.title == "Chat chat-1" } == true }
  }

  @Test func appearanceRowsMarkTheChoice() throws {
    let (_, w) = stage()
    var p = w.p
    p.mode = .dark
    w.apply(p)
    let modes = try #require(row(w, "Change appearance")?.next?().commands)
    #expect(modes.filter(\.checked).map(\.title) == ["Dark"])
    modes.first { $0.title == "Light" }?.run()
    #expect(w.p.mode == .light)
  }

  @Test func themeRowsHaveTheirColors() throws {
    #expect(Look.fox.swatch(dark: true) != nil && Look.fox.swatch(dark: false) != nil)
  }

  @Test func chatsCanBeListedByStateAgain() {
    let (_, w) = stage()
    if w.p.list.organize == .status { row(w, "Group chats by project")?.run() }
    row(w, "Group chats by status")?.run()
    #expect(w.p.list.organize == .status && row(w, "Group chats by status") == nil)
  }

  #if !FOX_STORE
    @Test func serversOfTheOtherComputerAreForwardedWithOneClick() throws {
      let servers = try JSONDecoder().decode([TerminalDiscoveredServer].self, from: Data(
        #"[{"url":"http://localhost:5173/","port":5173,"processName":"node"},{"url":"http://localhost:3000/","port":3000}]"#.utf8))
      var forwarded = [UInt16]()
      let level = PalettePortForwards().level(servers: servers, forward: { forwarded.append($0) }) {}
      #expect(level.commands.map(\.title) == [said("Forward localhost:%1$@", "3000"), said("Forward localhost:%1$@", "5173"), "Forward a port…"])
      level.commands[1].run()
      #expect(forwarded == [5173])
    }

    @Test func aForwardedPortCanBeOpenedCopiedAndStopped() {
      var stopped = false
      let rows = PalettePortForwards.actions("127.0.0.1:50000", URL(string: "http://127.0.0.1:50000/")!) { stopped = true }
      #expect(rows.map(\.title) == ["Open in browser", "Copy address", "Stop forwarding"])
      let board = NSPasteboard.general, old = board.string(forType: .string)
      rows[1].run()
      #expect(board.string(forType: .string) == "http://127.0.0.1:50000/")
      board.clearContents()
      if let old { board.setString(old, forType: .string) }
      rows[2].run()
      #expect(stopped)
    }

    @Test func projectSettingsAndHelpersHaveARow() {
      var helper = chat("h")
      helper.parentID = "a"
      let (_, w) = stage(chats: [chat("a"), helper])
      #expect(row(w, "Project settings") != nil && row(w, "Show helpers") != nil)
    }
  #endif

  @Test func aPullRequestIsLinkedByAddressOrNumber() throws {
    let (_, w) = stage()
    let chat = try #require(w.contextChat)
    let wanted = Workspace.LinkTarget(host: "github.com", repository: "hills/trail-map", number: 42, url: "https://github.com/hills/trail-map/pull/42")
    #expect(w.linkTarget("https://github.com/hills/trail-map/pull/42", chat: chat) == wanted)
    #expect(w.linkTarget(" #42 ", chat: chat) == wanted)
    #expect(w.linkTarget("forty two", chat: chat) == nil)
  }

  @Test func linkedItemsStandInOneList() throws {
    var linked = chat("a")
    linked.sidebarPullRequests = try JSONDecoder().decode([SidebarPullRequest].self, from: Data(
      #"[{"number":42,"url":"https://github.com/hills/trail-map/pull/42"},{"number":43,"url":"https://github.com/hills/trail-map/pull/43"}]"#.utf8))
    let (_, w) = stage(chats: [linked, chat("b")])
    #expect(row(w, "Show linked items")?.next?().commands.map(\.title) == ["#42", "#43"])
    w.open("b")
    #expect(row(w, "Show linked items") == nil)
  }

  // MARK: Menu bar

  @Test func theAppMenuHasTheUsualEntries() throws {
    let (app, _) = stage()
    defer { NSApp.mainMenu = nil }
    app.installMenus()
    let menu = try #require(NSApp.mainMenu?.items.first?.submenu)
    func item(_ action: String) -> NSMenuItem? { menu.items.first { $0.action == NSSelectorFromString(action) } }
    #expect(item("hide:")?.keyEquivalent == "h")
    #expect(item("hideOtherApplications:")?.keyEquivalentModifierMask == [.command, .option])
    #expect(item("unhideAllApplications:") != nil)
    #expect(NSApp.servicesMenu != nil && menu.items.contains { $0.submenu?.title == NativeStrings.text("Services") })
  }

  @Test func theEditMenuHasEveryEntryWithItsKey() throws {
    let (app, _) = stage()
    defer { NSApp.mainMenu = nil }
    let edit = try #require(try menus(app)[NativeStrings.text("Edit")])
    for (action, key, flags) in [("undo:", "z", [.command]), ("redo:", "z", [.command, .shift]), ("cut:", "x", [.command]), ("copy:", "c", [.command]),
      ("paste:", "v", [.command]), ("selectAll:", "a", [.command]), ("pasteAsPlainText:", "v", [.command, .shift])] as [(String, String, NSEvent.ModifierFlags)] {
      #expect(all(edit).contains { $0.action == NSSelectorFromString(action) && $0.keyEquivalent.lowercased() == key
        && ($0.keyEquivalentModifierMask == flags || $0.keyEquivalent == key.uppercased() && flags.contains(.shift))
        && (!$0.isHidden || $0.allowsKeyEquivalentWhenHidden) }, "\(action)")
    }
  }

  @Test func theWindowAndViewMenusHaveTheirEntries() throws {
    let (app, _) = stage()
    defer { NSApp.mainMenu = nil }
    let menus = try menus(app)
    let window = try #require(menus[NativeStrings.text("Window")]), view = try #require(menus[NativeStrings.text("View")])
    #expect(window.items.contains { $0.action == #selector(NSWindow.performMiniaturize(_:)) && $0.keyEquivalent == "m" })
    #expect(window.items.contains { $0.action == #selector(NSWindow.performZoom(_:)) })
    #expect(view.items.contains { $0.title == NativeStrings.text("Enter Full Screen") && $0.target === app
      && $0.action == #selector(Application.command(_:)) && $0.keyEquivalent == "f"
      && $0.keyEquivalentModifierMask == [.command, .control] })
    #expect(!window.items.contains { $0.action == #selector(NSWindow.toggleFullScreen(_:)) })
  }

  @Test func helpHasTheGuideAndTheUpdates() throws {
    let (app, _) = stage()
    defer { NSApp.mainMenu = nil }
    let help = try #require(try menus(app)[NativeStrings.text("Help")])
    #expect(help.items.first?.title == NativeStrings.text("Fox Help"))
    #if !FOX_STORE
      #expect(help.items.contains { $0.title == NativeStrings.text("Check for Updates…") })
      #expect(app.menuState("Check for Updates…").enabled)
    #endif
  }

  @Test func commandsFollowTheChat() throws {
    let (app, w) = stage()
    for title in ["Remove Attachments", "Resume Chat", "Open Worker Request", "Close Split", "Undo Pane Move", "Restore Last Archived Chat",
      "Copy Message", "Clear Terminal Search", "Open Inspected File in Editor", "Stop Agent Group…"] {
      #expect(!app.menuState(title).enabled, "\(title)")
    }
    for title in ["Attach Files…", "Choose Model", "Previous Prompt", "Next Prompt", "Show Suggestions", "Widen Sidebar"] {
      #expect(app.menuState(title).enabled, "\(title)")
    }
    let open = try #require(w.focused)
    open.draft.files = [.init(name: "map.txt", text: "notes")]
    #expect(app.menuState("Remove Attachments").enabled)
    w.performCommand("Remove Attachments")
    #expect(open.draft.files.isEmpty)
  }

  @Test func theSideListKeepsItsLimits() {
    let (_, w) = stage()
    for _ in 0..<20 { w.performCommand("Widen Sidebar") }
    #expect(w.tabs.sideWidth == 380)
    for _ in 0..<20 { w.performCommand("Narrow Sidebar") }
    #expect(w.tabs.sideWidth == 195)
  }

  @Test func focusCommandsReachTheListAndTheMessageBox() throws {
    let (_, w) = stage()
    w.performCommand("Focus Sidebar")
    #expect((w.window?.firstResponder as? NSView)?.isDescendant(of: w.rail) == true)
    w.performCommand("Focus Composer")
    #expect(w.window?.firstResponder === w.focused?.editor)
  }

  @Test func textSizeChangesTheTextAndGoesBack() {
    let (_, w) = stage()
    w.performCommand("Actual Size")
    let size = w.p.size, side = w.tabs.sideWidth
    w.performCommand("Larger Text")
    #expect(w.p.size == size + 1 && w.tabs.sideWidth == side)
    w.performCommand("Smaller Text")
    w.performCommand("Smaller Text")
    #expect(w.p.size == size - 1)
    w.performCommand("Actual Size")
    #expect(w.p.size == size)
  }

  @Test func escapeStaysAliveInAnIdleChat() {
    #expect(stage().app.menuState("Stop Run").enabled)
  }

  @Test func theLastArchivedChatComesBack() async throws {
    let server = AnswerServer([:])
    let (app, w) = stage(server)
    w.archived = ["b"]
    #expect(app.menuState("Restore Last Archived Chat").enabled)
    w.performCommand("Restore Last Archived Chat")
    try await soon("restored") { w.archived.isEmpty }
    guard case .unarchive("b") = await server.sent.last else { Issue.record("Not sent"); return }
    #expect(w.current?.id == "b")
  }

  @Test func changesOpenWithTheKeyOfTheTerminalSplit() {
    let (_, w) = stage()
    w.performCommand("Changes or Split Terminal")
    #expect(w.inspector != nil)
  }

  @Test func connectingStartsFromTheMenuAndFromTheWarning() {
    let (app, w) = stage()
    var asked = 0
    app.disconnect = { asked += 1 }
    w.performCommand("Connect to Server…")
    #expect(asked == 1)
    app.connection(.needsPairing)
    #expect(w.warning == NativeStrings.text("This computer no longer knows this app. Connect again."))
    w.connectionActions.first?.run()
    #expect(asked == 2)
  }

  @Test func theWindowSaysHowTheConnectionIs() {
    let (app, w) = stage()
    app.connection(.connecting)
    #expect(w.warning == NativeStrings.text("Connecting…"))
    app.connection(.waiting(retryAt: .now))
    #expect(w.warning == NativeStrings.text("Connection lost. Retrying… Your drafts are saved."))
  }

  @Test func textSizeAlsoStepsFromTheSizeOfTheSettings() {
    let (_, w) = stage()
    var p = w.p
    p.fontSizeInterface = 18
    w.apply(p)
    #expect(w.s.size == 18)
    w.performCommand("Larger Text")
    #expect(w.s.size == 19)
    w.performCommand("Actual Size")
    #expect(w.p.fontSizeInterface == nil && w.s.size == CGFloat(w.p.size))
  }

  @Test func aSplitClosesFromTheMenu() throws {
    let (app, w) = stage()
    let pane = try #require(try menus(app)["Pane"])
    let item = try #require(pane.item(withTitle: NativeStrings.text("Close Split")))
    let action = try #require(item.action)
    #expect(!app.validateMenuItem(item))
    w.showPanel(.chat("b"))
    w.focus(.chat("b"))
    #expect(w.leaves == [.chat("a"), .chat("b")] && app.validateMenuItem(item))
    #expect(NSApp.sendAction(action, to: item.target, from: item))
    #expect(w.leaves == [.chat("a")] && !app.validateMenuItem(item))
  }

  // MARK: Window

  @Test func aNarrowWindowClosesTheListByClickAndEscape() {
    let (app, w) = stage()
    #expect(app.main.contentMinSize == NSSize(width: 400, height: 360))
    w.frame.size = NSSize(width: 480, height: 600)
    w.layoutSubtreeIfNeeded()
    #expect(w.compact)
    w.toggleSidebar()
    w.layoutSubtreeIfNeeded()
    #expect(w.overlay && !w.shade.isHidden && !w.rail.isHidden)
    w.shade.performClick(nil)
    #expect(!w.overlay)
    w.toggleSidebar()
    #expect(w.handleEscape() && !w.overlay)
  }

  @Test func theListLiesOverTheSidePanelInANarrowWindow() throws {
    let (_, w) = stage(WorkspacePictureServer())
    var prefs = w.p
    prefs.showTabs = false
    w.apply(prefs)
    w.frame.size = NSSize(width: 480, height: 600)
    w.layoutSubtreeIfNeeded()
    #expect(w.compact)
    let panel = try #require(w.inspector("Changes", chatID: "a"))
    w.toggleSidebar()
    w.layoutSubtreeIfNeeded()
    let order = w.subviews
    let panelIndex = try #require(order.firstIndex { $0 === panel })
    let shadeIndex = try #require(order.firstIndex { $0 === w.shade })
    let listIndex = try #require(order.firstIndex { $0 === w.rail })
    #expect(w.overlay && !panel.isHidden && !w.shade.isHidden && !w.rail.isHidden)
    #expect(panelIndex < shadeIndex && shadeIndex < listIndex)
  }

  @Test func theSidePanelKeepsItsWidthPerChatOrForAll() {
    let (_, w) = stage()
    _ = w.inspector("Changes", chatID: "a")
    w.inspectorWidth = 480
    w.open("b")
    #expect(w.inspectorWidth == 410)
    w.open("a")
    #expect(w.inspectorWidth == 480)
    w.p.sharedPanelWidth = true
    w.inspectorWidth = 520
    w.open("b")
    #expect(w.inspectorWidth == 520)
  }

  // MARK: Alerts

  @Test func anAlertNeedsNoPermission() async throws {
    let (app, w) = stage()
    let attention = Attention()
    attention.app = app
    var done = chat("b", .working)
    done.activeRunID = "r"
    w.update(ShellState(projects: w.shell.projects, chats: [chat("a"), done]))
    attention.refresh()
    done.status = .done
    done.activeRunID = nil
    done.resultAt = .now
    w.update(ShellState(projects: w.shell.projects, chats: [chat("a"), done]))
    attention.refresh()
    try await soon("alert in the window") { w.alerts.first?.chat == "b" }
    #expect(w.warning.contains("Chat b"))
  }

  @Test func aBannerNamesTheProjectAndHasItsSound() async throws {
    let (app, w) = stage()
    var p = w.p
    p.alertSound = "Glass"
    w.apply(p)
    let attention = Attention()
    attention.app = app
    var sent = [(subtitle: String, sound: Bool)](), played = [String]()
    attention.deliver = { sent.append(($0.content.subtitle, $0.content.sound != nil)) }
    attention.play = { played.append($0) }
    var waiting = chat("b", .working)
    w.update(ShellState(projects: w.shell.projects, chats: [chat("a"), waiting]))
    attention.refresh()
    waiting.status = .needsYou
    waiting.requestID = "q"
    w.update(ShellState(projects: w.shell.projects, chats: [chat("a"), waiting]))
    attention.refresh()
    try await soon("banner") { !sent.isEmpty }
    #expect(sent.first?.subtitle == "trail-map")
    #expect(w.alerts.isEmpty)
    if w.p.alertMode(.request) == .sound { try await soon("sound") { played == ["Glass"] } }
  }

  @Test func theBannerAllowsAndOpens() async throws {
    let server = AnswerServer(["b": [Answers.approval("one")]])
    var waiting = chat("b", .needsYou)
    waiting.requestID = "one"
    let window = MenuNoticeWindow(contentRect: NSRect(x: 0, y: 0, width: 1200, height: 760),
      styleMask: [.titled], backing: .buffered, defer: false)
    let (app, w) = stage(server, chats: [chat("a"), waiting], window: window)
    let attention = Attention()
    attention.app = app
    attention.pending["n"] = .init(chat: waiting, kind: .request, request: "one")
    await attention.respond("n", "allow")
    guard case .approve("b", "one", .accept, nil) = await server.sent.last else { Issue.record("\(await server.sent)"); return }
    #expect(w.current?.id == "a")
    attention.pending["body"] = .init(chat: waiting, kind: .request, request: "one")
    let presentations = window.presentations
    await attention.respond("body", UNNotificationDefaultActionIdentifier)
    #expect(w.current?.id == "b" && window.presentations == presentations + 1)
    #expect(attention.pending["body"] == nil && !window.isVisible)
    #expect(await server.sent.count == 1)
  }

  @Test func theChatInFrontMakesNoAlert() async throws {
    let (app, w) = stage()
    let attention = Attention()
    attention.app = app
    var shown = 0
    attention.deliver = { _ in shown += 1 }
    attention.inFront = { "b" }
    var done = chat("b", .working)
    done.activeRunID = "r"
    w.update(ShellState(projects: w.shell.projects, chats: [chat("a"), done]))
    attention.refresh()
    done.status = .done
    done.activeRunID = nil
    w.update(ShellState(projects: w.shell.projects, chats: [chat("a"), done]))
    attention.refresh()
    try await Task.sleep(for: .milliseconds(120))
    #expect(shown == 0 && w.alerts.isEmpty)
  }

  // MARK: Updates

  #if !FOX_STORE
    @Test func everyUpdateStateHasItsWords() {
      let words = [Updater.State.idle, .checking, .current, .available("2.1"), .downloading, .ready("2.1"), .installing, .failed("No connection")].map(\.text)
      #expect(words.allSatisfy { !$0.isEmpty } && Set(words).count == words.count)
      #expect(words[3].contains("2.1") && words[7] == "No connection")
    }
  #endif
}

private final class MenuNoticeWindow: NSWindow {
  private(set) var presentations = 0

  override func makeKeyAndOrderFront(_ sender: Any?) {
    presentations += 1
  }
}
