import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

@Suite(.serialized) @MainActor struct NewChatParityTests {
  private let trail = Project(id: "trail-map", name: "trail-map", path: "/sample/trail-map", repositoryKey: "example.com/sample/trail-map")

  private func remote() throws -> RemoteServer {
    try RemoteServer(base: #require(URL(string: "https://example.invalid")), credential: .stored,
      model: .init(instanceId: "codex", model: "gpt-5.4"), expectedEnvironmentID: "home")
  }

  private func draft(_ server: (any FoxServer)? = nil, projects: [Project]? = nil, project: String? = "trail-map",
    size: NSSize = NSSize(width: 1440, height: 900)) throws -> (Workspace, Conversation) {
    let workspace = Workspace(server ?? FixtureServer(), Preferences(), Tabs(), live: false)
    workspace.update(.init(projects: projects ?? [trail]))
    workspace.frame.size = size
    workspace.newChat(project)
    workspace.layoutSubtreeIfNeeded()
    let chat = try #require(workspace.focused)
    chat.layout()
    return (workspace, chat)
  }

  private func shown(_ view: NSView) -> [String] {
    pageViews(view).filter { !$0.isHiddenOrHasHiddenAncestor }.compactMap {
      ($0 as? NSTextField)?.stringValue ?? ($0 as? NSButton)?.title
    }
  }

  private func press(_ item: NSMenuItem?) throws { try #require(item as? ChatMenuItem).invokeChatAction() }

  @Test func theDraftNamesItsProjectInTheHeadline() throws {
    let (_, chat) = try draft()
    #expect(chat.heroHeading.stringValue == "What should we build in" && chat.heroProject.title == "trail-map?")
    #expect(!chat.heroHeading.isHidden && !chat.heroProject.isHidden)
    #expect(chat.heroProject.frame.minX > chat.heroHeading.frame.minX && chat.heroProject.frame.minY == chat.heroHeading.frame.minY)
  }

  @Test func theTabOfADraftFollowsTheLanguage() throws {
    NativeStrings.choice = "de"
    defer { NativeStrings.choice = nil }
    let (workspace, chat) = try draft()
    #expect(workspace.paneTitle(.chat(chat.id)) == "Neuer Chat")
  }

  @Test func aDraftWithoutAProjectAsksForOne() throws {
    let (_, chat) = try draft(projects: [], project: nil)
    #expect(chat.heroHeading.isHidden && !chat.draftStart.isHidden)
    #expect(!shown(chat.draftStart).filter { !$0.isEmpty }.isEmpty)
    #expect(!chat.send.isEnabled)
    #expect(!chat.composer.isHidden && chat.editor.isEditable)
    #expect(chat.hint.stringValue == NativeStrings.text("Ask anything. @ files, $ skills, / commands"))
    #expect(chat.draftStart.frame.maxY <= chat.composer.frame.minY)
  }

  @Test func theProjectPickerButtonAnnouncesItsOpenState() throws {
    let (_, chat) = try draft()
    #expect(chat.heroProject.accessibilityRole() == .popUpButton)
    #expect(!chat.heroProject.isAccessibilityExpanded())
    chat.heroProject.run?()
    #expect(chat.draftFloatingMenu != nil)
    #expect(chat.heroProject.isAccessibilityExpanded())
    chat.closeDraftFloatingMenu(restoreFocus: false)
    #expect(!chat.heroProject.isAccessibilityExpanded())
  }

  @Test func scratchLinkShowsTheCurrentNewScratchShortcut() throws {
    let (workspace, chat) = try draft()
    workspace.scratchRoot = "/sample/scratch"
    workspace.sharedKeybindings = try JSONDecoder().decode(SettingsKeybindings.self, from: Data(#"{"keybindings":[]}"#.utf8))
    chat.refresh()
    #expect(!chat.scratchLink.isHidden)
    #expect(chat.scratchLink.toolTip == NativeStrings.text("New chat without a project") + " ⌥⌘N")
  }

  @Test func aNarrowWindowPutsTheProjectBelowTheHeadline() throws {
    let (_, chat) = try draft()
    chat.frame.size = NSSize(width: 560, height: 700)
    chat.layout()
    #expect(chat.heroHeading.stringValue == "What should we build?" && chat.heroProject.title == "trail-map")
    #expect(chat.heroProject.frame.minY >= chat.heroHeading.frame.maxY - 1)
    #expect(chat.bounds.contains(chat.heroProject.frame))
  }

  @Test func aLowWindowKeepsProjectChoiceAboveTheMessage() throws {
    let (_, chat) = try draft()
    chat.frame.size = NSSize(width: 900, height: 320)
    chat.layout()
    #expect(chat.heroHeading.isHidden)
    #expect(!chat.heroProject.isHidden)
    #expect(chat.heroProject.frame.minY >= 0 && chat.heroProject.frame.maxY <= chat.composer.frame.minY)
    #expect(chat.composer.frame.maxY <= chat.bounds.height)
  }

  @Test func shortDraftKeepsTheAwayRowsAndUnsentNoticeInReach() throws {
    let (workspace, chat) = try draft(size: NSSize(width: 520, height: 360))
    let now = Date.now
    let at = now.addingTimeInterval(-120)
    var result = Chat(id: "result", projectID: trail.id, title: "Review the map", status: .done, updatedAt: at)
    result.unread = true
    result.resultAt = at
    workspace.update(.init(projects: [trail], chats: [result]))
    workspace.awayLastActive = now.addingTimeInterval(-3600)
    workspace.becameActiveForComposer(at: now)
    chat.replaceComposerPrompt("Draw the legend.")
    chat.draft.notSent = "The connection was lost."
    chat.refresh()
    chat.frame.size = NSSize(width: 520, height: 360)
    chat.layoutSubtreeIfNeeded()
    #expect(!chat.awayRows.isHidden && chat.bounds.contains(chat.awayRows.frame))
    #expect(!chat.notice.isHidden && chat.bounds.contains(chat.notice.frame))
    #expect(chat.notice.frame.minY >= chat.composer.frame.maxY)
    #expect(chat.awayRows.frame.maxY <= chat.heroProject.frame.minY)
  }

  @Test func theBranchMenuSaysThatItLoadsAndMarksEachBranch() throws {
    let (_, chat) = try draft()
    chat.draftBranches = .loading
    let waiting = chat.makeDraftBranchPicker()
    _ = waiting.view
    #expect(shown(waiting.view).contains("Loading branches…") && waiting.visibleTitles.isEmpty)
    chat.draftBranchName = "main"
    waiting.update(current: "main", state: .ready([
      .init(name: "main", current: true, worktreePath: "/sample/trail-map"),
      .init(name: "legend", current: false, worktreePath: "/sample/copies/legend"),
      .init(name: "upstream/scale", current: false, worktreePath: nil, isRemote: true, remoteName: "upstream"),
    ]))
    #expect(waiting.visibleTitles == ["main", "legend", "upstream/scale"])
    let words = shown(waiting.view)
    #expect(words.contains("now") && words.filter { $0 == "folder copy" }.count == 1)
    #expect(!words.contains("Loading branches…"))
  }

  @Test func checkoutMenuIdentifiesCurrentFolderAndLocksNewCopiesWhileSending() throws {
    let (_, chat) = try draft()
    chat.draftBranchName = "map-legend"
    let menu = chat.draftCheckoutMenu()
    let folder = try #require(menu.item(withTitle: "Project folder"))
    let copy = try #require(menu.item(withTitle: "New folder copy"))
    #expect(folder.image != nil && copy.image != nil)
    if #available(macOS 14.4, *) { #expect(folder.subtitle == "map-legend") }
    chat.draft.sending = true
    chat.refresh()
    #expect(chat.draftCheckoutMenu().item(withTitle: "New folder copy")?.isEnabled == false)
  }

  @Test func sendControlShowsFolderPreparationAndExistingChatSubmission() throws {
    let (_, draft) = try draft()
    draft.draft.newChat?.worktree = true
    draft.draft.sending = true
    draft.refresh()
    draft.layout()
    #expect(draft.send.accessibilityLabel() == NativeStrings.text("Preparing folder copy"))
    #expect(draft.send.toolTip == NativeStrings.text("Preparing folder copy"))

    let preferences = Preferences()
    let chat = Conversation("chat", Draft(preferences), preferences, FixtureServer(), live: false)
    chat.frame.size = NSSize(width: 900, height: 600)
    chat.replaceComposerPrompt("Update the notes.")
    chat.draft.sending = true
    chat.refresh()
    chat.layout()
    #expect(chat.send.accessibilityLabel() == NativeStrings.text("Submitting message"))
    #expect(!chat.send.isHidden && chat.send.image == nil)
    #expect(!chat.draftSendSpinner.isHidden && chat.draftSendSpinner.superview === chat.composer)
  }

  @Test func theDraftSaysThatAFolderCopyComesWithTheMessage() throws {
    let (_, chat) = try draft()
    #expect(chat.checkoutExplanation.isHidden)
    try press(chat.draftCheckoutMenu().item(withTitle: "New folder copy"))
    #expect(!chat.checkoutExplanation.isHidden && chat.checkoutExplanation.stringValue == "Fox creates a folder copy when you send.")
    try press(chat.draftCheckoutMenu().item(withTitle: "Project folder"))
    #expect(chat.checkoutExplanation.isHidden)
  }

  #if !FOX_STORE
  @Test func theEmptyWindowOffersTheImport() throws {
    let app = Application(server: FixtureServer(), live: false)
    app.main.setContentSize(NSSize(width: 1100, height: 700))
    let workspace = app.workspace
    workspace.update(.init(projects: []))
    for id in workspace.tabs.ids { workspace.close(id) }
    workspace.layoutSubtreeIfNeeded()
    let button = try #require(pageViews(workspace).compactMap { $0 as? NSButton }.first { $0.title == "Import" && !$0.isHiddenOrHasHiddenAncestor })
    #expect(button.isEnabled && button.accessibilityLabel()?.isEmpty == false)
  }
  #endif
}

extension NewChatParityTests {
  private func twoPlaces(_ others: [Project], server: (any FoxServer)? = nil, local: Bool = false) throws -> (Application, Conversation) {
    let app = try twoComputers([trail], others, server: server, local: local)
    app.workspace.newChat(trail.id)
    let chat = try #require(app.workspace.focused)
    chat.replaceComposerPrompt("Draw the legend.")
    return (app, chat)
  }

  @Test func theMenuOfComputersIsNamedRunOn() throws {
    let (app, chat) = try twoPlaces([trail])
    chat.refresh()
    #expect(!chat.draftMachineButton.isHidden && chat.draftMachineButton.accessibilityLabel()?.hasPrefix("Run on") == true)
    let menu = try #require(chat.draftMachineMenu())
    #expect(menu.items.first?.title == "Run on" && menu.items.first?.isEnabled == false)
    #expect(menu.item(withTitle: "Desk")?.state == .off)
    #expect(app.workspace.draftComputers(for: chat.id).count == 2)
  }

  @Test func autoBalanceTakesTheFreeComputerThatHasTheProject() throws {
    let (app, chat) = try twoPlaces([trail])
    app.homeShell = ShellState(projects: [trail], chats: [.init(id: "busy", projectID: trail.id, title: "Busy", status: .working, updatedAt: .now)])
    app.mergeComputers()
    let row = try #require(chat.draftMachineMenu()?.item(withTitle: "Auto balance"))
    #expect(row.isEnabled && row.image != nil)
    try press(row)
    #expect(app.workspace.focused?.id == ComputerID.join("desk", chat.id) && app.workspace.focused?.draft.text == "Draw the legend.")
    let (_, alone) = try twoPlaces([])
    #expect(alone.draftMachineMenu()?.item(withTitle: "Auto balance") == nil)
  }

  @Test func autoBalancedDraftKeepsTheRouteUntilAMachineIsChosen() throws {
    let (app, chat) = try twoPlaces([trail])
    let busy = Chat(id: "busy", projectID: trail.id, title: "Busy", status: .working, updatedAt: .now)
    app.homeShell = ShellState(projects: [trail], chats: [busy])
    app.mergeComputers()
    let auto = NativeStrings.text("Auto balance")
    try press(chat.draftMachineMenu()?.item(withTitle: auto))
    let moved = try #require(app.workspace.focused)
    #expect(moved.draftMachineButton.title == "Desk")
    #expect(moved.draftMachineButton.accessibilityLabel()?.contains(auto) == true)
    #expect(moved.draftMachineMenu()?.item(withTitle: auto)?.state == .on)
    let saved = try #require(moved.draft.newChat)
    moved.draft.newChat = try JSONDecoder().decode(NewChatChoices.self, from: JSONEncoder().encode(saved))
    #expect(moved.draftMachineMenu()?.item(withTitle: auto)?.state == .on)
    try press(moved.draftMachineMenu()?.item(withTitle: "Desk"))
    #expect(moved.draftMachineMenu()?.item(withTitle: auto)?.state == .off)
    #expect(moved.draftMachineMenu()?.item(withTitle: "Desk")?.state == .on)
  }

  @Test func autoBalanceSkipsAReadOnlyComputerBeforeSend() throws {
    let destination = Destination(base: try #require(URL(string: "https://home.example")), environmentID: "home", local: false)
    let app = Application(server: FixtureServer(), live: true, destination: destination,
      defaults: try #require(UserDefaults(suiteName: "FoxDraftRoute." + UUID().uuidString)))
    defer { app.main.close() }
    let peer = Computer(Destination(base: try #require(URL(string: "https://desk.example")), environmentID: "desk", local: false), name: "Desk")
    peer.facts.connected = true
    peer.facts.permissions = ["orchestration:read"]
    peer.receivedShell = true
    peer.shell = ShellState(projects: [trail]).marked("desk")
    app.computers = [peer]
    app.workspace.permissions = ["orchestration:operate"]
    let busy = Chat(id: "busy", projectID: trail.id, title: "Busy", status: .working, updatedAt: .now)
    app.homeShell = ShellState(projects: [trail], chats: [busy])
    app.mergeComputers()
    app.workspace.newChat(trail.id)
    let chat = try #require(app.workspace.focused)
    chat.draft.newChat?.balancesMachine = true
    #expect(app.workspace.chatWriteBlock(ComputerID.join("desk", trail.id)) != nil)
    let moved = chat.moveBalancedDraftForSend() != nil
    let retained = app.workspace.focused === chat
    #expect(!moved)
    #expect(retained)
  }

  @Test func theMachineRowOffersAKeyboardPinAction() throws {
    let (app, chat) = try twoPlaces([trail])
    let menu = try #require(chat.draftMachineMenu())
    let index = try #require(menu.items.firstIndex { $0.title == "Desk" })
    let alternate = try #require(menu.item(at: index + 1))
    #expect(alternate.isAlternate && alternate.keyEquivalentModifierMask == [.option])
    let pin = try #require(alternate as? ChatMenuItem)
    pin.invokeChatAction()
    #expect(app.workspace.pinnedDraftMachines.contains("desk"))
    #expect(app.workspace.focused === chat)
  }

  @Test func aPinnedComputerStandsFirstAndStaysPinned() throws {
    let (app, chat) = try twoPlaces([trail])
    func names(_ menu: NSMenu?) -> [String] { (menu?.items ?? []).filter { $0.submenu == nil && !$0.isAlternate }.map { $0.isSeparatorItem ? "-" : $0.title } }
    let before = try #require(chat.draftMachineMenu())
    let pins = try #require(before.item(withTitle: "Pinned computers")?.submenu)
    #expect(pins.items.map(\.title).contains("Desk") && pins.items.allSatisfy { $0.state == .off })
    let last = try #require(pins.items.map(\.title).last)
    var saved = 0
    app.workspace.changed = { saved += 1 }
    try press(pins.items.last)
    #expect(saved == 1 && app.workspace.pinnedDraftMachines.count == 1)
    let after = try #require(chat.draftMachineMenu())
    let order = names(after)
    let first = try #require(order.firstIndex(of: last))
    #expect(order[first + 1] == "-" && order.filter { $0 == last }.count == 1)
    #expect(after.item(withTitle: "Pinned computers")?.submenu?.item(withTitle: last)?.state == .on)
    try press(after.item(withTitle: "Pinned computers")?.submenu?.item(withTitle: last))
    #expect(app.workspace.pinnedDraftMachines.isEmpty)
  }

  @Test func everyWindowHasTheSamePinnedComputers() throws {
    let (app, chat) = try twoPlaces([trail])
    let child = app.spawn(SavedWorkspace(app.workspace), nil)
    try press(chat.draftMachineMenu()?.item(withTitle: "Pinned computers")?.submenu?.item(withTitle: "Desk"))
    #expect(!app.workspace.pinnedDraftMachines.isEmpty && child.workspace.pinnedDraftMachines == app.workspace.pinnedDraftMachines)
    child.workspace.pinnedDraftMachines = []
    #expect(app.workspace.pinnedDraftMachines.isEmpty)
  }

  @Test func theProjectGoesToAnotherComputer() async throws {
    let (app, chat) = try twoPlaces([], server: remote())
    let add = try #require(chat.draftMachineMenu()?.item(withTitle: "Add project to another computer…")?.submenu)
    #expect(add.items.map(\.title) == ["Desk"])
    try press(add.items.first)
    let moved = ComputerID.join("desk", chat.id)
    for _ in 0..<200 where app.workspace.focused?.id != moved { try await Task.sleep(for: .milliseconds(5)) }
    let now = try #require(app.workspace.focused)
    #expect(now.id == moved && now.draftProject == nil && now.draft.text == "Draw the legend.")
  }

  @Test func theFolderMenuOpensEditorsAndRunsScripts() throws {
    let (workspace, chat) = try draft(try remote())
    workspace.permissions = ["terminal:operate"]
    chat.projectTools = try JSONDecoder().decode(ComposerProjectTools.self, from: Data("""
      {"availableEditors":["vscode","zed"],"settings":{"defaultProjectScripts":[
        {"id":"test","name":"Test","command":"npm test","icon":"test","runOnWorktreeCreate":false}]}}
      """.utf8))
    let menu = chat.draftFolderMenu()
    let editors = try #require(menu.item(withTitle: "Open In")?.submenu)
    #expect(editors.items.first { $0.title == "Visual Studio Code" }?.isEnabled == true && editors.item(withTitle: "Zed")?.keyEquivalent == "")
    try press(editors.item(withTitle: "Favorite editor")?.submenu?.item(withTitle: "Zed"))
    let zed = try #require(chat.draftFolderMenu().item(withTitle: "Open In")?.submenu?.item(withTitle: "Zed"))
    #expect(zed.state == .on && zed.keyEquivalent == "o" && zed.keyEquivalentModifierMask == [.command, .option])
    let scripts = try #require(menu.item(withTitle: "Project scripts")?.submenu)
    let rows = try #require(scripts.item(withTitle: "Test")?.submenu)
    #expect(rows.items.map(\.title) == ["Run", "Edit…", "Delete…"] && rows.items.map(\.isEnabled) == [true, false, false])
    #expect(scripts.item(withTitle: "Add script…")?.isEnabled == false)
    workspace.permissions = ["settings:write", "orchestration:operate"]
    let other = try #require(chat.draftFolderMenu().item(withTitle: "Project scripts")?.submenu?.item(withTitle: "Test")?.submenu)
    #expect(other.items.map(\.isEnabled) == [false, true, true])
  }

  private func agent(_ installed: Bool, _ more: String = "") throws -> [Provider] {
    try JSONDecoder().decode([Provider].self, from: Data("""
      [{"status":"warning","instanceId":"codex","driver":"codex","displayName":"Codex","enabled":true,"installed":\(installed),"auth":{"status":"\(more.isEmpty ? "unauthenticated" : "unknown")"},"models":[]\(more)}]
      """.utf8))
  }

  @Test func anAgentThatWasInstalledAsksForTheSignIn() throws {
    let (workspace, chat) = try draft()
    workspace.connected = true
    chat.online = true
    let choice = FoxModel(instanceId: "codex", model: "gpt-5.4")
    chat.configureModels(try agent(false), choice)
    #expect(chat.notice.notice?.text.hasPrefix("Codex is not set up") == true)
    chat.configureModels(try agent(true), choice)
    #expect(chat.notice.notice?.text.hasPrefix("Codex is signed out") == true)
  }

  @Test(arguments: ["Codex provider status has not been checked in this session yet.", "Checking Codex availability."])
  func anAgentThatIsStillCheckedIsNotCalledMissing(_ message: String) throws {
    let (workspace, chat) = try draft()
    workspace.connected = true
    chat.online = true
    chat.configureModels(try agent(false, #","message":"\#(message)""#), .init(instanceId: "codex", model: "gpt-5.4"))
    chat.replaceComposerPrompt("Draw the legend.")
    chat.refresh()
    #expect(chat.notice.notice == nil && !chat.send.isEnabled)
  }

  @Test func everyEntryOfTheFolderMenuFollowsTheLanguage() {
    NativeStrings.choice = "de"
    defer { NativeStrings.choice = nil }
    for words in ["Run", "From t3.json", "Connect to this computer to run a chat there.", "Add this project to %1$@ before running it there.",
      "Connecting to %1$@…", "Add this computer before running a chat there.", "Remove host-specific secret references before moving the draft."] {
      #expect(NativeStrings.text(words) != words, "\(words)")
    }
  }

  #if FOX_STORE
  @Test func aMissingAgentOfAnotherComputerNamesTheWay() throws {
    let (workspace, chat) = try draft()
    workspace.connected = true
    chat.online = true
    chat.configureModels(try agent(false), .init(instanceId: "codex", model: "gpt-5.4"))
    chat.refresh()
    #expect(chat.notice.notice?.text == "Codex is not set up. Set it up with Fox on that computer, or choose another agent.")
    #expect(chat.notice.notice?.actions.isEmpty == true && !chat.send.isEnabled)
  }

  @Test func aNarrowAppStoreNoticeShowsAllTheSetupInstructions() throws {
    let (workspace, chat) = try draft()
    workspace.connected = true
    chat.online = true
    chat.configureModels(try agent(false), .init(instanceId: "codex", model: "gpt-5.4"))
    chat.refresh()
    let notice = chat.notice
    #expect(notice.height(for: 700) == 36)
    let narrow = notice.height(for: 240)
    #expect(narrow > 36)
    notice.frame.size = NSSize(width: 240, height: narrow)
    notice.layoutSubtreeIfNeeded()
    #expect(notice.words.frame.height > workspace.s.font().pointSize)
    #expect(notice.bounds.contains(notice.words.frame))
  }

  @Test func aSignedOutAgentOfAnotherComputerNamesTheWay() throws {
    let (workspace, chat) = try draft()
    workspace.connected = true
    chat.online = true
    chat.configureModels(try agent(true), .init(instanceId: "codex", model: "gpt-5.4"))
    chat.replaceComposerPrompt("Draw the legend.")
    chat.refresh()
    let way = ". Sign in with Fox on that computer, or choose another agent."
    #expect(chat.notice.notice?.text == "Codex is signed out" + way && chat.notice.notice?.actions.isEmpty == true)
    #expect(chat.holdForSignIn())
    #expect(chat.notice.notice?.text == "Sends when Codex is signed in" + way)
    #expect(chat.notice.notice?.actions.map(\.title) == ["Cancel"])
    #expect(!chat.modelPicker().signsIn(try #require(try agent(true).first)))
  }

  @Test func theMenuOfNewTabsOffersNoSignInThatLeadsNowhere() throws {
    let (workspace, _) = try draft()
    workspace.connected = true
    workspace.permissions = ["terminal:operate"]
    workspace.providers = try agent(true)
    let row = try #require(workspace.workspaceLaunchMenu().item(withTitle: "Codex"))
    #expect(!row.isEnabled && row.badge?.stringValue == "Signed out")
    #expect(row.toolTip == "Sign in with Fox on that computer, or choose another agent.")
  }

  @Test func withoutAnyAgentATextNamesTheWay() throws {
    let (workspace, chat) = try draft()
    workspace.connected = true
    chat.online = true
    var opened = 0
    chat.openAgentSettings = { opened += 1 }
    chat.configureModels([], nil)
    chat.refresh()
    let way = "Set up agents with Fox on the computer that runs them."
    #expect(chat.notice.notice?.text == way && chat.notice.notice?.actions.isEmpty == true)
    #expect(!chat.chooseAgent.isEnabled && chat.chooseAgent.toolTip == way)
    chat.showModelMenu()
    #expect(opened == 0 && chat.modelPicker().setupWay == way)
  }

  #if FOX_STORE_ENGINE
  @Test func withoutAnyAgentThisMacSetsUpCodex() throws {
    let (app, chat) = try twoPlaces([trail], local: true)
    defer { app.main.close() }
    var shown = [String]()
    let present = AgentSignInWindow.present
    AgentSignInWindow.present = { chat, _ in shown.append(chat.id) }
    defer { AgentSignInWindow.present = present }
    chat.online = true
    chat.openAgentSettings = { Issue.record("The first page cannot set up an agent.") }
    chat.configureModels([], nil)
    chat.refresh()
    let way = "This edition sets up Codex on this Mac. Other agents run on a connected computer."
    #expect(chat.notice.notice?.text == way && chat.modelPicker().setupWay == way)
    #expect(chat.chooseAgent.isEnabled)
    chat.chooseAgent.performClick(nil)
    #expect(shown == [chat.id])
    let claude = try JSONDecoder().decode([Provider].self, from: Data(#"[{"status":"warning","instanceId":"claudeAgent","driver":"claudeAgent","displayName":"Claude","enabled":true,"installed":true,"auth":{"status":"unauthenticated"},"models":[]}]"#.utf8))
    chat.configureModels(claude, .init(instanceId: "claudeAgent", model: "opus"))
    chat.refresh()
    #expect(chat.notice.notice?.text == "Claude is signed out. " + way && chat.notice.notice?.actions.isEmpty == true)
  }

  @Test(arguments: [(false, "Set up"), (true, "Sign in")])
  func codexOfThisMacIsSetUpInItsOwnPage(_ installed: Bool, _ title: String) throws {
    let (app, chat) = try twoPlaces([trail], local: true)
    defer { app.main.close() }
    var shown = [String]()
    let present = AgentSignInWindow.present
    AgentSignInWindow.present = { chat, _ in shown.append(chat.id) }
    defer { AgentSignInWindow.present = present }
    chat.online = true
    chat.configureModels(try agent(installed), .init(instanceId: "codex", model: "gpt-5.4"))
    chat.refresh()
    chat.openAgentSettings = { Issue.record("The first page cannot set up an agent.") }
    #expect(chat.notice.notice?.actions.map(\.title) == [title])
    chat.notice.notice?.actions.first?.run()
    #expect(shown == [chat.id])
    #expect(chat.modelPicker().signsIn(try #require(try agent(true).first)))

    chat.moveComposer(to: "desk", matching: trail)
    let desk = try #require(app.workspace.focused)
    #expect(desk.id == ComputerID.join("desk", chat.id))
    desk.online = true
    desk.configureModels(try agent(installed), .init(instanceId: "codex", model: "gpt-5.4"))
    desk.refresh()
    #expect(desk.notice.notice?.actions.isEmpty == true && desk.notice.notice?.text.hasSuffix("with Fox on that computer, or choose another agent.") == true)
  }
  #endif
  #else
  @Test func aMissingAgentHasAButtonToItsSetup() throws {
    let (workspace, chat) = try draft()
    workspace.connected = true
    func agent(_ installed: Bool, _ auth: String) throws {
      workspace.providers = try JSONDecoder().decode([Provider].self, from: Data("""
        [{"status":"error","instanceId":"codex","driver":"codex","displayName":"Codex","enabled":true,"installed":\(installed),
          "auth":{"status":"\(auth)"},"models":[{"slug":"gpt-5.4","name":"GPT-5.4"}]}]
        """.utf8))
    }
    try agent(false, "unknown")
    chat.online = true
    chat.configureModels(workspace.providers, .init(instanceId: "codex", model: "gpt-5.4"))
    chat.replaceComposerPrompt("Draw the legend.")
    var opened = 0
    chat.openAgentSettings = { opened += 1 }
    chat.refresh()
    #expect(chat.notice.notice?.text == "Codex is not set up" && !chat.send.isEnabled)
    let setup = try #require(chat.notice.notice?.actions.first)
    #expect(setup.title == "Set up")
    setup.run()
    #expect(opened == 1 && chat.draft.text == "Draw the legend.")
    try agent(true, "unauthenticated")
    chat.configureModels(workspace.providers, chat.draft.selection)
    chat.refresh()
    #expect(chat.notice.notice?.text == "Codex is signed out" && chat.notice.notice?.actions.first?.title == "Sign in")
    chat.notice.notice?.actions.first?.run()
    #expect(opened == 2)
    workspace.providers = []
    chat.configureModels([], chat.draft.selection)
    #expect(!chat.chooseAgent.isHidden && chat.chooseAgent.title == "Set up an agent")
    chat.chooseAgent.performClick(nil)
    #expect(opened == 3)
  }
  #endif
}
