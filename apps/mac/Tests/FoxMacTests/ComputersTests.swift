import AppKit
import CryptoKit
import Foundation
import Testing

@testable import FoxKit
@testable import FoxMac

@Test @MainActor func awayComputerRestoresKnownChatsAndLastSeen() throws {
  NSApplication.shared.setActivationPolicy(.prohibited)
  let suite = "FoxAwayComputer." + UUID().uuidString
  let defaults = try #require(UserDefaults(suiteName: suite))
  let base = try #require(URL(string: "http://127.0.0.1:9"))
  let home = Destination(base: base, environmentID: "home", local: true)
  let peer = Destination(base: base, environmentID: "peer", local: false)
  let key = SymmetricKey(size: .bits256)
  func fixture() -> Application {
    Application(server: FixtureServer(), live: false, destination: home, workspaceKey: key, defaults: defaults)
  }
  let app = fixture()
  defer { app.main.close(); defaults.removePersistentDomain(forName: suite) }
  func loadPeer(_ app: Application) throws -> Computer {
    try #require(app.addComputer(peer, paused: true) { throw FoxClientError.disconnected })
  }
  let live = try loadPeer(app)
  let rows = (0..<300).map { index in
    Chat(id: String(index), projectID: "project", title: "Sample chat", status: .idle, updatedAt: .now)
  }
  app.receive(ShellState(projects: [Project(id: "project", name: "Sample", path: "/sample")], chats: rows), from: live)
  let seen = try #require(live.lastSeen)
  app.cacheShells()
  let reopened = fixture()
  defer { reopened.main.close() }
  let away = try loadPeer(reopened)
  #expect(away.shell?.stale == true)
  #expect(away.shell?.chats.count == 300)
  #expect(away.lastSeen == seen)

  away.facts.connected = true
  away.lastSeen = .distantPast
  let beforePause = Date()
  reopened.workspace.pairedProjectShells[away.id] = app.workspace.pairedProjectShells[away.id]
  reopened.pauseComputer(away.id)
  let pausedFixture = fixture()
  defer { pausedFixture.main.close() }
  let paused = try loadPeer(pausedFixture)
  #expect(try #require(paused.lastSeen) >= beforePause)
}

@Test @MainActor func replacingAComputerKeepsItsLatestChatsWithoutADiskCache() throws {
  NSApplication.shared.setActivationPolicy(.prohibited)
  let suite = "FoxReplaceComputer." + UUID().uuidString
  let defaults = try #require(UserDefaults(suiteName: suite))
  let base = try #require(URL(string: "http://127.0.0.1:9"))
  let home = Destination(base: base, environmentID: "home", local: true)
  let peer = Destination(base: base, environmentID: "peer", local: false)
  let app = Application(server: FixtureServer(), live: false, destination: home, defaults: defaults)
  defer { app.main.close(); defaults.removePersistentDomain(forName: suite) }
  let before = try #require(app.addComputer(peer, paused: true) { throw FoxClientError.disconnected })
  app.receive(ShellState(chats: [sideChat("42", "Latest chat")]), from: before)
  let after = try #require(app.addComputer(peer, paused: true) { throw FoxClientError.disconnected })
  #expect(after.shell?.chats.map(\.title) == ["Latest chat"])
  #expect(after.shell?.stale == true)
  #expect(after.lastSeen == before.lastSeen)
}

@Suite(.serialized, .enabled(if: ComputerServer.node != nil)) struct ComputersTests {
  @Test(.timeLimit(.minutes(1))) func sameNamesReachTheirOwnComputer() async throws {
    let a = try await ComputerServer("computer-a", "Studio"), b = try await ComputerServer("computer-b", "Laptop")
    defer { a.stop(); b.stop() }
    let home = try a.client(), peer = try b.client()
    try await ready(home)
    try await ready(peer)
    let marked = peer.marked(as: "computer-b")
    home.reach("computer-b", through: peer)

    var shells = marked.shell().makeAsyncIterator()
    let shell = try #require(try await shells.next())
    let chat = try #require(shell.chats.first { ComputerID.local($0.id) == "chat-1" })
    #expect(chat.id != "chat-1" && shell.projects.contains { $0.id == chat.projectID })
    var updates = marked.chat(chat.id).makeAsyncIterator()
    guard case .snapshot(let rows) = try await updates.next() else {
      Issue.record("No messages")
      return
    }
    #expect(rows.last?.text == "This is Laptop.")

    try await marked.send(.message(chat.id, text: "For the laptop"))
    try await home.send(.message("chat-1", text: "For the studio"))
    try await home.send(.message(chat.id, text: "Routed to the laptop"))
    #expect(try await a.requests().compactMap { $0["text"] as? String } == ["For the studio"])
    #expect(try await b.requests().compactMap { $0["text"] as? String } == ["For the laptop", "Routed to the laptop"])
    #expect(try await b.requests().allSatisfy { $0["threadId"] as? String == "chat-1" })

    let found = try await marked.searchChatHistory("river", olderSettled: nil)
    #expect(found.first?.threadId == chat.id && found.first?.snippet.contains("Laptop") == true)
    let link = marked.terminal(.init(chatID: chat.id, terminalID: "one"), size: .init(cols: 80, rows: 24))
    try await link.write(Data("pwd".utf8))
    #expect(try await b.requests("terminal.write").first?["threadId"] as? String == "chat-1")
    #expect(try await a.requests("terminal.write").isEmpty)

    home.leave("computer-b")
    await #expect(throws: FoxClientError.self) { try await home.send(.message(chat.id, text: "Lost")) }
    await #expect(throws: FoxClientError.self) {
      try await marked.send(.message(ComputerID.join("computer-c", "chat-1"), text: "Lost"))
    }
    #expect(try await a.requests().count == 1)
    #expect(try await a.requests("marked").isEmpty)
    #expect(try await b.requests("marked").isEmpty)
  }
}

@MainActor private final class OneWindow {
  let app: Application
  let defaults: UserDefaults
  let suite = "FoxComputersTests." + UUID().uuidString
  var tasks = [Task<Void, Never>]()

  init(_ server: ComputerServer, _ id: String, key: SymmetricKey = SymmetricKey(size: .bits256), state: Data? = nil) throws {
    NSApplication.shared.setActivationPolicy(.prohibited)
    defaults = try #require(UserDefaults(suiteName: suite))
    let home = Destination(base: server.base, environmentID: id, local: false)
    if let state { defaults.set(state, forKey: home.key) }
    let remote = try server.client()
    app = Application(server: remote, window: QuietWindow.main(), destination: home, workspaceKey: key, defaults: defaults)
    app.start(hidden: true)
    tasks.append(Task { [weak app] in for await state in remote.connection() { app?.connection(state) } })
  }

  func add(_ server: ComputerServer, _ id: String) throws -> Computer {
    let remote = try server.client()
    return try #require(app.addComputer(Destination(base: server.base, environmentID: id, local: false)) { remote })
  }

  func close() {
    tasks.forEach { $0.cancel() }
    app.computers.forEach { $0.detach() }
    app.shellTask?.cancel()
    app.terminalTask?.cancel()
    app.main.close()
    defaults.removePersistentDomain(forName: suite)
  }
}

@MainActor private func eventually(_ what: Comment, _ check: () async throws -> Bool) async throws {
  for _ in 0..<200 {
    if try await check() { return }
    try await Task.sleep(for: .milliseconds(50))
  }
  Issue.record(what)
}

extension ComputersTests {
  @MainActor @Test(.timeLimit(.minutes(2))) func oneWindowWorksOnBothComputers() async throws {
    let a = try await ComputerServer("computer-a", "Studio"), b = try await ComputerServer("computer-b", "Laptop")
    defer { a.stop(); b.stop() }
    let key = SymmetricKey(size: .bits256)
    let window = try OneWindow(a, "computer-a", key: key)
    let app = window.app, w = app.workspace
    try await eventually("home chats") { w.hasShell && w.shell.chats.count == 3 }
    #expect(w.markStyle(for: "chat-1") == nil)
    let laptop = try window.add(b, "computer-b")
    let far = { ComputerID.join("computer-b", $0) }
    try await eventually("chats of both") { w.shell.chats.count == 6 && laptop.current }
    app.renameComputer("computer-a", "Studio")
    #expect(w.markStyle(for: "chat-1")?.name == "Studio" && w.markStyle(for: far("chat-1"))?.name == "Laptop")
    #expect(Set(w.shell.chats.filter(\.needsYou).map(\.id)) == ["chat-2", far("chat-2")])

    w.open("chat-1")
    w.showPanel(.chat(far("chat-1")))
    #expect(w.leaves == [.chat("chat-1"), .chat(far("chat-1"))])
    try await w.server.send(.message("chat-1", text: "To the studio"))
    let pane = try #require(w.panes[.chat(far("chat-1"))]?.content as? Conversation)
    #expect(pane.online)
    try await pane.server.send(.message(pane.id, text: "To the laptop"))
    #expect(try await a.requests().compactMap { $0["text"] as? String } == ["To the studio"])
    #expect(try await b.requests().compactMap { $0["text"] as? String } == ["To the laptop"])

    try await w.server.send(.approve(far("chat-2"), requestID: "request-1", decision: .accept))
    for server in [a, b] {
      let leaked = try await server.requests("marked")
      #expect(leaked.isEmpty, "\(leaked)")
    }
    try await eventually("one request left") { w.shell.chats.filter(\.needsYou).map(\.id) == ["chat-2"] }

    w.newChatPlaces { _, _ in }.forEach { #expect(!$0.title.contains("not connected")) }
    #expect(w.newChatPlaces { _, _ in }.first?.group == "Studio")
    w.rememberPlace(far("project-2"), of: far("chat-2"))
    let place = try #require(w.newChatPlaces { _, _ in }.first)
    #expect(place.group == "Laptop" && place.title == "field-notes")

    for (chat, server) in [("chat-1", a), (far("chat-1"), b)] {
      let session = w.server(for: chat).terminal(.init(chatID: chat, terminalID: "one"), size: .init(cols: 80, rows: 24))
      try await session.write(Data("echo here".utf8))
      let written = try await server.requests("terminal.write")
      #expect(written.count == 1 && written[0]["threadId"] as? String == "chat-1")
      w.focus(.chat(chat))
      #expect(w.here.serverInfo?.environmentID == (server === a ? "computer-a" : "computer-b"))
      #expect(w.hereServer is RemoteServer)
    }

    let names = w.panes.values.map(\.place).sorted()
    #expect(names.contains { $0.hasSuffix("Studio") } && names.contains { $0.hasSuffix("Laptop") }, "\(names)")

    let search = try #require(w.historySearch())
    let hits = try await search("river")
    #expect(Set(hits.map(\.threadId)) == ["chat-1", far("chat-1")])

    let third = try #require(w.shell.chats.first { $0.id == far("chat-3") })
    w.performSidebarAction("Archive", chats: [third], archiveConfirmed: true)
    try await eventually("archived on one") { w.shell.chats.count == 5 && w.shell.chats.contains { $0.id == "chat-3" } }

    pane.replaceComposerPrompt("Keep me here")
    try await b.ask("revoke")
    try await eventually("laptop offline") { !laptop.facts.connected }
    #expect(w.connected && w.shell.chats.contains { $0.id == far("chat-1") })
    let away = try #require(w.newChatPlaces { _, _ in }.first { $0.group == "Laptop" })
    #expect(away.title == "Laptop is not connected" && away.subtitle == "Connect")
    w.connectPlace("computer-b", name: "Laptop", wait: .milliseconds(300)) { _, _ in Issue.record("Nothing was chosen") }
    #expect(w.warning == "Connecting to Laptop…")
    try await eventually("says why") { w.warning.hasSuffix("Laptop is not reachable. Is Fox open there?") }
    #expect(w.markStyle(for: far("chat-1"))?.connected == false)
    #expect((w.panes[.chat(far("chat-1"))]?.content as? Conversation)?.online == false)
    try await w.server.send(.message("chat-1", text: "Still here"))
    app.save()
    app.cacheShells()

    let home = try #require(app.destination)
    let saved = try #require(window.defaults.data(forKey: home.key))
    let again = try OneWindow(a, "computer-a", key: key, state: saved)
    try await eventually("home after relaunch") { again.app.workspace.hasShell }
    let returned = try again.add(b, "computer-b")
    try await eventually("revoked") { returned.state == .needsPairing }
    #expect(again.app.workspace.connected)
    #expect(again.app.workspace.drafts[far("chat-1")]?.text == "Keep me here")
    #expect(again.app.workspace.drafts["chat-1"]?.text.isEmpty != false)
    again.close()
    window.close()
  }

  @MainActor @Test(.timeLimit(.minutes(2))) func theMenuOfAChatActsOnTheComputerOfThatChat() async throws {
    let a = try await ComputerServer("computer-a", "Studio"), b = try await ComputerServer("menu", "Laptop", chats: 4)
    defer { a.stop(); b.stop() }
    let window = try OneWindow(a, "computer-a"), app = window.app, w = app.workspace
    defer { window.close(); SourceList.board = .general }
    SourceList.board = .withUniqueName()
    try await eventually("home chats") { w.hasShell && w.shell.chats.count == 3 }
    let laptop = try window.add(b, "menu")
    let far = { ComputerID.join("menu", $0) }
    try await eventually("chats of both") { w.shell.chats.count == 7 && laptop.current && laptop.facts.sidebar != nil }
    func items(_ chat: String) throws -> [NSMenuItem] {
      func all(_ menu: NSMenu) -> [NSMenuItem] { menu.items.flatMap { [$0] + ($0.submenu.map(all) ?? []) } }
      return all(w.sidebar.contextMenu(try #require(w.sidebar.entries.firstIndex { $0.chat?.id == chat })))
    }
    func choose(_ title: String, _ chat: String) throws {
      let item = try #require(try items(chat).first { $0.title == title }, Comment(rawValue: title))
      #expect(item.isEnabled, Comment(rawValue: title))
      _ = (item.target as? NSObject)?.perform(try #require(item.action), with: item)
    }
    let offered = Set(["Share with guest…", "Continue on another computer…", "Move to project…"])
    #expect(offered.isSubset(of: try items(far("chat-3")).map(\.title)))
    let homeActions = try items("chat-3").map(\.title)
    #expect(homeActions.contains("Share with guest…"))
    #expect(offered.subtracting(["Share with guest…"]).isDisjoint(with: homeActions))
    for (what, text) in [("Chat ID", "chat-3"), ("Branch", "summit-photos")] {
      let before = SourceList.board.changeCount
      try choose(what, far("chat-3"))
      try await eventually("\(what) copied") { SourceList.board.changeCount != before && SourceList.board.string(forType: .string) == text }
    }

    w.open(far("chat-2"))
    let farTab = try #require(w.tabs.containing(.chat(far("chat-2"))))
    w.open("chat-1")
    try await a.ask("revoke")
    try await eventually("home offline") { !w.connected }
    #expect(!w.here.connected && w.mayOperate(far("chat-1")))
    try choose("Stop agent group…", far("chat-4"))
    let sheet = try #require(app.main.attachedSheet?.contentView)
    try #require(foxViews(sheet).compactMap { $0 as? ActionButton }.first { $0.title == "Stop All" }).performClick(nil)
    try await eventually("the group of the laptop stopped") { try await b.requests("swarm.stop").count == 1 }
    #expect(w.canPerform(.rename, on: farTab))
    w.renameTab(farTab, pane: .chat(far("chat-2")), to: "Hut list for June")
    try await eventually("renamed") { w.shell.chats.contains { $0.id == far("chat-2") && $0.title == "Hut list for June" } }
    let shell = TerminalRef(chatID: far("chat-2"), terminalID: "one")
    w.closeTerminalFromList(.terminal(shell.chatID, shell.terminalID))
    #expect(w.closingTerminals.contains(shell), "A terminal of a connected computer closes.")
    w.closeTerminalFromList(.terminal("chat-1", "one"))
    #expect(!w.closingTerminals.contains(.init(chatID: "chat-1", terminalID: "one")))
  }

  @Test(.timeLimit(.minutes(1))) func aReportThatStaysOpenAnswersWithItsFirstValue() async throws {
    let server = try await ComputerServer("computer-a", "Studio")
    defer { server.stop() }
    let client = try server.client()
    try await ready(client)
    let report = try await client.projectSettingsRequest("server.getStorageCleanupReport", [:])
    #expect(report["counts"]?["removed"]?.number == 2)
    let storage = try await client.projectSettingsRequest("server.getDatabaseStorage", [:])
    #expect(storage["databaseBytes"]?.number == 2048)
  }

  @MainActor @Test(.timeLimit(.minutes(2))) func computersLeaveAndReturnWithoutLosingDrafts() async throws {
    let a = try await ComputerServer("computer-a", "Studio"), b = try await ComputerServer("computer-b", "Laptop")
    defer { a.stop(); b.stop() }
    let window = try OneWindow(a, "computer-a")
    defer { window.close() }
    let app = window.app, w = app.workspace
    let laptop = try window.add(b, "computer-b")
    try await eventually("chats of both") { w.shell.chats.count == 6 && laptop.current && w.connected }
    w.newChat(on: "computer-b")
    let draft = try #require(w.focused)
    #expect(ComputerID.computer(draft.id) == "computer-b" && ComputerID.computer(draft.draft.newChat?.projectID) == "computer-b")
    draft.replaceComposerPrompt("A draft for the laptop")

    app.renameComputer("computer-b", "Desk")
    #expect(w.markStyle(for: draft.id)?.name == "Desk" && w.markStyle(for: draft.id)?.letters == "D")

    app.pauseComputer("computer-b")
    #expect(w.shell.chats.count == 6 && w.drafts[draft.id]?.text == "A draft for the laptop")
    #expect(w.connected && !w.mayOperate(draft.id))
    #expect(try window.add(b, "computer-b").paused)
    app.changeRecord("computer-b") { $0.paused = nil }
    let back = try window.add(b, "computer-b")
    #expect(back.name == "Desk")

    try await eventually("connected again") { back.current }
    if let marked = back.server { app.connection(.connecting, of: back, marked) }
    #expect(!back.current && back.shell?.stale == false)
    if let info = back.facts.serverInfo, let marked = back.server { app.connection(.ready(info), of: back, marked) }
    #expect(back.current)

    app.forgetComputer("computer-b")
    #expect(app.computers.isEmpty && w.shell.chats.count == 3)
    #expect(w.markStyle(for: "chat-1") == nil)
    #expect(w.drafts[draft.id]?.text == "A draft for the laptop" && w.tabs.containing(.chat(draft.id)) == nil)
    _ = try window.add(b, "computer-b")
    #expect(w.tabs.containing(.chat(draft.id)) != nil)
  }

  @MainActor @Test(.timeLimit(.minutes(1))) func quickEntryUsesTheSelectedComputerAndKeepsAwayText() async throws {
    let a = try await ComputerServer("computer-a", "Laptop"), b = try await ComputerServer("computer-b", "Laptop")
    defer { a.stop(); b.stop() }
    try await a.ask("drop")
    let window = try OneWindow(a, "computer-a")
    defer { window.close() }
    let app = window.app, w = app.workspace
    let peer = try window.add(b, "computer-b")
    let markedChat = ComputerID.join("computer-b", "chat-1")
    try await eventually("peer chats") {
      peer.current && !w.connected && w.shell.chats.contains { $0.id == markedChat }
    }
    let quick = QuickEntry()
    defer { quick.panel.close() }
    quick.app = app
    quick.ids = [markedChat]
    quick.chat.addItem(withTitle: "Same chat number")
    quick.chat.selectItem(at: 0)
    quick.field.stringValue = "Send to the peer"
    quick.send()
    #expect(quick.sending)
    try await eventually("sent") { !quick.sending }
    #expect(try await b.requests().compactMap { $0["text"] as? String } == ["Send to the peer"])
    #expect(try await a.requests().compactMap { $0["text"] as? String }.isEmpty)
    #expect(quick.field.stringValue.isEmpty)
    app.pauseComputer(peer.id)
    quick.field.stringValue = "Keep this draft"
    quick.send()
    #expect(!quick.sending)
    #expect(quick.field.stringValue == "Keep this draft")
  }

  @MainActor @Test(.timeLimit(.minutes(1))) func aHomeThatNeverAnswersKeepsTheOthersUsable() async throws {
    let a = try await ComputerServer("computer-a", "Studio"), b = try await ComputerServer("computer-b", "Laptop")
    defer { a.stop(); b.stop() }
    try await a.ask("drop")
    let window = try OneWindow(a, "computer-a")
    defer { window.close() }
    window.app.waitsForHome = true
    let w = window.app.workspace
    let laptop = try window.add(b, "computer-b")
    try await eventually("laptop chats") { laptop.current && w.shell.chats.count == 3 }
    let chat = ComputerID.join("computer-b", "chat-1")
    #expect(!w.connected && w.mayOperate(chat) && !w.isStale(chat))
    try await w.server.send(.message(chat, text: "Works alone"))
    #expect(try await b.requests().compactMap { $0["text"] as? String } == ["Works alone"])
    try await a.ask("return")
    try await eventually("home returns") { w.connected && w.shell.chats.count == 6 }
  }

  @MainActor @Test(.timeLimit(.minutes(1))) func anOfflineComputerKeepsItsLastState() async throws {
    let a = try await ComputerServer("computer-a", "Studio"), b = try await ComputerServer("computer-b", "Laptop")
    defer { a.stop(); b.stop() }
    let window = try OneWindow(a, "computer-a")
    defer { window.close() }
    let app = window.app, w = app.workspace
    let laptop = try window.add(b, "computer-b")
    try await eventually("chats of both") { w.shell.chats.count == 6 && laptop.current && w.connected }
    let far = ComputerID.join("computer-b", "chat-2"), never = ComputerID.join("computer-b", "chat-3")
    w.open("chat-1")
    #expect(w.tabCells.values.allSatisfy { $0.computerMark.isHidden })
    w.open(far)
    w.rebuildStrip()
    #expect(w.tabCells.count == 2 && w.tabCells.values.allSatisfy { !$0.computerMark.isHidden })
    #expect(w.tabCells.values.contains { $0.button.accessibilityLabel()?.contains("Laptop, connected") == true })
    try await eventually("request shown") { w.focused?.composerRequest.message != nil }
    #expect(w.focused?.composerRequest.enabled == true && w.focused?.awayNotice.isHidden == true)

    try await b.ask("drop")
    try await eventually("laptop offline") { !laptop.facts.connected && w.focused?.online == false }
    w.tabs.close(try #require(w.tabs.containing(.chat(far))))
    w.displayTab()
    w.open(far)
    w.layoutSubtreeIfNeeded()
    let chat = try #require(w.focused)
    #expect(chat.transcript.items.contains { $0.text == "Hello from Laptop" })
    #expect(chat.awayNotice.label.stringValue == "Laptop is offline. You see the last state.")
    chat.awayNotice.layoutSubtreeIfNeeded()
    #expect(chat.awayNotice.label.frame.width >= (chat.awayNotice.label.cell?.cellSize.width ?? .infinity))
    #expect(!chat.awayNotice.isHidden && chat.awayNotice.action.title == "Connect again")
    #expect(chat.composerRequest.message != nil && !chat.composerRequest.enabled)
    #expect(chat.composerRequest.reasonLabel.stringValue == "Laptop is offline" && !chat.composerRequest.reasonLabel.isHidden)
    #expect(chat.composerStatus == nil && chat.sendingStatus.isHidden)
    chat.awayNotice.isHidden = true
    #expect(chat.composerStatus == "Laptop is not connected")
    chat.refreshAwayNotice()
    w.open(never)
    #expect(w.focused?.awayNotice.label.stringValue == "Laptop is offline. Its messages appear when it is back.")

    w.open(far)
    try await b.ask("return")
    chat.awayNotice.action.run?()
    try await eventually("laptop is back") { laptop.current && w.focused?.awayNotice.isHidden == true }
    #expect(w.focused?.composerRequest.enabled == true && w.focused?.composerRequest.reason == nil)
  }

  @MainActor @Test(.timeLimit(.minutes(1))) func aLinkedChatKeepsTheRightsOfItsComputer() async throws {
    let a = try await ComputerServer("computer-a", "Studio"), b = try await ComputerServer("computer-b", "Laptop")
    defer { a.stop(); b.stop() }
    let window = try OneWindow(a, "computer-a")
    defer { window.close() }
    let w = window.app.workspace
    let laptop = try window.add(b, "computer-b")
    try await eventually("chats of both") { w.shell.chats.count == 6 && laptop.current && w.connected }
    w.open("chat-1")
    let show = LinkedChatView.show
    var reader: NSWindow?
    LinkedChatView.show = { reader = $0 }
    defer { LinkedChatView.show = show; reader?.close() }
    #expect(w.linkedChat("chat-1", environment: "computer-c", from: "chat-1") == nil)
    let view = try #require(reader?.contentView as? LinkedChatView)
    try await eventually("the unavailable linked reader") {
      view.note.stringValue == "Could not read this chat: The link to Cabin has expired."
    }
    let far = try #require(w.linkedChat("chat-2", environment: "computer-b", from: "chat-1"))
    #expect(far == ComputerID.join("computer-b", "chat-2") && w.mayOperate(far))
    w.open(far)
    try await eventually("request shown") { w.focused?.composerRequest.message != nil }
    #expect(w.focused?.composerRequest.enabled == true)
    func guestLink() throws -> Command {
      try #require(w.commandPaletteActions().first { $0.title == "Share with guest" })
    }
    #expect(try guestLink().writeBlock?() == nil)
    laptop.facts.permissions = ["orchestration:read", "orchestration:operate"]
    #expect(try guestLink().writeBlock?() == "This connection cannot create guest links.")
    laptop.facts.permissions = []
    #expect(try guestLink().writeBlock?() == "This connection cannot create guest links.")
    laptop.facts.permissions = ["orchestration:read"]
    let chat = try #require(w.focused)
    chat.draft.text = "Carry on"
    chat.refresh()
    #expect(!w.mayOperate(far) && w.mayOperate("chat-1"))
    for title in ["Share with guest", "Restart agent session", "Stop", "Steer Queued Message"] {
      let command = try #require(w.commandPaletteActions().first { $0.title == title })
      #expect(command.writeBlock?() == "This device may only read here.")
    }
    #expect(!chat.composerRequest.enabled && !chat.send.isEnabled && !chat.stop.isEnabled)
    #expect(chat.composerStatus == "This device may only read here.")
    chat.acceptChatUpdate(.snapshot([ChatMessage(id: "queued", role: .user, text: "Next", createdAt: .now,
      runID: "waiting", state: .queued)]))
    chat.working = true
    chat.activeRunID = "active"
    for command in ["Stop", "Steer Queued Message", "Edit Queued Message…", "Rename Chat…", "Archive Chat"] {
      #expect(!window.app.menuState(command).enabled, "\(command)")
    }
    #expect(!w.runKeyboardCommand("thread.steerQueuedMessage"))
    #expect(!w.runKeyboardCommand("thread.editQueuedMessage"))
    #expect(w.runKeyboardCommand("thread.nextTurn"))
    let initial = try await b.requests().count
    #expect(chat.stopRun() == nil)
    chat.steerQueue()
    chat.submit()
    try await Task.sleep(for: .milliseconds(200))
    let after = try await b.requests().dropFirst(initial)
    #expect(after.isEmpty, "\(after)")
    if let index = w.sidebar.entries.firstIndex(where: { $0.chat?.id == far }) {
      let rename = try #require(w.sidebar.contextMenu(index).items.first { $0.title == "Rename…" })
      #expect(!rename.isEnabled && rename.toolTip == "This device may only read here.")
    }
    if w.usesWorkspaceTabs {
      let tab = try #require(w.tabs.containing(.chat(far)))
      #expect(!w.canPerform(.rename, on: tab) && !w.canPerform(.unread, on: tab))
      #expect(!w.runKeyboardCommand("workspace.markTabUnread"))
    }
    var undone = false
    w.presentSidebarUndo(.archived, targets: [far], operations: [{ undone = true }])
    w.open("chat-1")
    #expect(w.sidebarUndoBlock == "This device may only read here.")
    #expect(!w.runKeyboardCommand("thread.undo"))
    await w.undoSidebarAction()
    #expect(!undone)
  }

  @MainActor @Test(.timeLimit(.minutes(1))) func noticeAnswersGoToTheComputerOfTheChat() async throws {
    let a = try await ComputerServer("computer-a", "Studio"), b = try await ComputerServer("computer-b", "Laptop")
    defer { a.stop(); b.stop() }
    let window = try OneWindow(a, "computer-a")
    defer { window.close() }
    let app = window.app, w = app.workspace
    let laptop = try window.add(b, "computer-b")
    try await eventually("chats of both") { w.shell.chats.count == 6 && laptop.current && w.connected }
    let far = ComputerID.join("computer-b", "chat-2")
    let chat = try #require(w.shell.chats.first { $0.id == far })
    let attention = app.attention
    attention.app = app
    attention.pending["one"] = .init(chat: chat, kind: .request, request: "request-1")
    await attention.respond("one", "allow")
    try await eventually("answered on the laptop") { w.shell.chats.first { $0.id == far }?.needsYou == false }
    #expect(w.shell.chats.first { $0.id == "chat-2" }?.needsYou == true)
    #expect(w.tabs.containing(.chat(far)) == nil)

    let home = try #require(w.shell.chats.first { $0.id == "chat-2" })
    try await a.ask("drop")
    try await eventually("studio offline") { !w.connected }
    attention.pending["two"] = .init(chat: home, kind: .request, request: "request-1")
    await attention.respond("two", "allow")
    #expect(w.tabs.containing(.chat("chat-2")) != nil)
  }

  @MainActor @Test(.timeLimit(.minutes(1))) func settingsManageEveryComputerAndNewChatsUseItsDefaults() async throws {
    let a = try await ComputerServer("computer-a", "Studio"), b = try await ComputerServer("computer-b", "Laptop")
    defer { a.stop(); b.stop() }
    let window = try OneWindow(a, "computer-a")
    defer { window.close() }
    let app = window.app, w = app.workspace
    let laptop = try window.add(b, "computer-b")
    try await eventually("chats of both") { w.shell.chats.count == 6 && laptop.current && w.connected }

    let settings = Settings(w)
    settings.frame.size = SettingsWindow.initialSize
    settings.select(.computers)
    func all(_ view: NSView) -> [NSView] { [view] + view.subviews.flatMap(all) }
    func texts() -> [String] { all(settings).compactMap { ($0 as? NSTextField)?.stringValue } }
    func button(_ label: String) -> NSButton? {
      all(settings).compactMap { $0 as? NSButton }.first { $0.accessibilityLabel() == label }
    }
    try await eventually("computers page") { texts().contains("Laptop") && button("Details Laptop") != nil }
    try #require(button("Details Laptop")).performClick(nil)
    #expect(button("Disconnect Laptop") != nil && button("Remove computer Laptop") != nil)
    #expect(button("Remove computer Studio") == nil)
    let fresh = Settings(w)
    fresh.select(.projects)
    #expect(fresh.projectTargets.last?.label == "Laptop")
    app.renameComputer("computer-b", "Desk")
    settings.render()
    #expect(texts().contains("Desk") && button("Disconnect Desk") != nil)
    #expect(settings.windowID("chat-1", on: settings.projectTargets.first { $0.id == "computer-b" })
      == ComputerID.join("computer-b", "chat-1"))
    #expect(settings.windowID("chat-1", on: settings.projectTargets.first) == "chat-1")
    try #require(button("Disconnect Desk")).performClick(nil)
    settings.render()
    #expect(laptop.paused && button("Connect Desk") != nil && button("Disconnect Desk") == nil)

    w.projectDefaults = ["defaultRuntimeMode": .string("full-access"), "defaultThreadEnvMode": .string("local")]
    laptop.facts.projectDefaults = ["defaultRuntimeMode": .string("approval-required"), "defaultThreadEnvMode": .string("worktree")]
    let far = try #require(w.shell.projects.first { ComputerID.computer($0.id) == "computer-b" })
    let near = try #require(w.shell.projects.first { ComputerID.computer($0.id) == nil })
    #expect(w.newChatPermission(far) == "approval-required" && w.newProjectChatDefaults(far).worktree)
    #expect(w.newChatPermission(near) == "full-access" && !w.newProjectChatDefaults(near).worktree)
  }

  @MainActor @Test(.timeLimit(.minutes(1))) func aChatOfAComputerThatIsNotAddedCanBeRead() async throws {
    let a = try await ComputerServer("computer-a", "Studio")
    defer { a.stop() }
    let stage = try OneWindow(a, "computer-a")
    defer { stage.close() }
    let w = stage.app.workspace
    try await eventually("chats") { w.shell.chats.count == 3 && w.connected }
    var shown = [NSWindow]()
    let show = LinkedChatView.show
    LinkedChatView.show = { shown.append($0) }
    defer { LinkedChatView.show = show; shown.forEach { $0.close() } }

    w.openLink(try #require(URL(string: "fox-app://chat/cabin/far")))
    let window = try #require(shown.first), view = try #require(window.contentView as? LinkedChatView)
    func texts() -> [String] { view.transcript.items.map(\.displayText) }
    try await eventually("its first message") { texts() == ["When does the ferry leave?"] }
    #expect(window.title == "Ferry times")
    try await eventually("its computer") { view.note.stringValue == "Read only. This chat is on Cabin, shown through Studio." }
    try await a.ask("linked-answer")
    try await eventually("the answer") { texts().last == "The ferry leaves at nine." }
    #expect(!lookViews(view).contains { $0 is Editor }, "There is nothing to write with.")
    #expect(try await a.requests("orchestration.dispatchCommand").isEmpty)
    w.apply(Preferences(appLook: .terminal))
    let again = try #require(window.contentView as? LinkedChatView)
    try await eventually("the chat in the new look") { again !== view && again.transcript.items.count == 1 }

    w.openLink(try #require(URL(string: "fox-app://chat/cabin/gone")))
    let other = try #require(shown.last?.contentView as? LinkedChatView)
    try await eventually("the reason") { other.note.stringValue == "Could not read this chat: The link to Cabin has expired." }
    #expect(lookViews(other).contains { ($0 as? SoftButton)?.title == "Retry" && !$0.isHidden })
  }

  @MainActor @Test(.timeLimit(.minutes(1))) func aGroupCannotStopOnHomeAfterForgettingItsComputer() async throws {
    let a = try await ComputerServer("menu", "Studio", chats: 4)
    let b = try await ComputerServer("menu-peer", "Laptop", chats: 4)
    defer { a.stop(); b.stop() }
    let stage = try OneWindow(a, "menu")
    defer { stage.close() }
    let w = stage.app.workspace
    let laptop = try stage.add(b, "menu-peer")
    try await eventually("both group leads") { w.connected && laptop.current && w.shell.chats.count == 8 }
    w.stopGroup(ComputerID.join("menu-peer", "chat-4"))
    let sheet = try #require(w.window?.attachedSheet?.contentView)
    let confirm = try #require(foxViews(sheet).compactMap { $0 as? ActionButton }.first { $0.title == "Stop All" })
    stage.app.forgetComputer("menu-peer")
    confirm.performClick(nil)
    try await Task.sleep(for: .milliseconds(350))
    #expect(try await a.requests("swarm.stop").isEmpty)
  }

  #if !FOX_STORE
    @MainActor @Test(.timeLimit(.minutes(1))) func aLibraryRowKeepsTheComputerThatListedIt() async throws {
      let a = try await ComputerServer("computer-a", "Studio"), b = try await ComputerServer("computer-b", "Laptop")
      defer { a.stop(); b.stop() }
      let stage = try OneWindow(a, "computer-a")
      defer { stage.close() }
      let w = stage.app.workspace
      let laptop = try stage.add(b, "computer-b")
      try await eventually("both computers") { w.connected && laptop.current && w.shell.chats.count == 6 }
      w.open("chat-1")
      let library = WorkLibrary(w, .paired)
      w.open(ComputerID.join("computer-b", "chat-1"))
      let show = LinkedChatView.show
      LinkedChatView.show = { _ in }
      defer { LinkedChatView.show = show; w.pairedChats.forEach { $0.close() } }
      var open: ActionButton?
      try await eventually("listed chat") {
        open = lookViews(library).compactMap { $0 as? ActionButton }.first { $0.accessibilityLabel() == "Open Ferry times" }
        return open != nil
      }
      try #require(open).performClick(nil)
      let view = try #require(w.pairedChats.first?.contentView as? LinkedChatView)
      try await eventually("linked transcript") { !view.transcript.items.isEmpty }
      #expect(try await a.requests("peerLinks.subscribeThread").count == 1)
      #expect(try await b.requests("peerLinks.subscribeThread").isEmpty)
    }
  #endif

  @MainActor @Test(.timeLimit(.minutes(1))) func olderLinkedMessagesCanBeLoadedWithoutLosingNewOnes() async throws {
    let a = try await ComputerServer("computer-a", "Studio")
    defer { a.stop() }
    try await a.ask("bounded-history")
    let stage = try OneWindow(a, "computer-a")
    defer { stage.close() }
    let w = stage.app.workspace
    try await eventually("connected") { w.connected && w.shell.chats.count == 3 }
    let show = LinkedChatView.show
    LinkedChatView.show = { _ in }
    defer { LinkedChatView.show = show; w.pairedChats.forEach { $0.close() } }
    w.readLinkedChat("far", on: "cabin", from: nil)
    let window = try #require(w.pairedChats.first)
    try await eventually("latest message") { (window.contentView as? LinkedChatView)?.transcript.items.count == 1 }
    let view = try #require(window.contentView as? LinkedChatView)
    let earlier = try #require(lookViews(view).compactMap { $0 as? SoftButton }.first { $0.title == "Load Earlier" && !$0.isHidden })
    earlier.performClick(nil)
    try await eventually("earlier message") { view.transcript.items.count == 2 }
    try await a.ask("linked-answer")
    try await eventually("new reply") { view.transcript.items.count == 3 }
    #expect(view.transcript.items.map(\.displayText) == [
      "Check the ferry schedule.", "When does the ferry leave?", "The ferry leaves at nine.",
    ])
  }

  @MainActor @Test(.timeLimit(.minutes(1))) func anArchiveHostCanBeSlowOrFailWithoutHidingTheOther() async throws {
    let a = try await ComputerServer("computer-a", "Studio"), b = try await ComputerServer("computer-b", "Laptop")
    defer { a.stop(); b.stop() }
    let stage = try OneWindow(a, "computer-a")
    defer { stage.close() }
    let w = stage.app.workspace
    _ = try stage.add(b, "computer-b")
    try await eventually("both computers") { w.shell.chats.count == 6 }
    let far = ComputerID.join("computer-b", "chat-3")
    w.performSidebarAction("Archive", chats: try ["chat-3", far].map { id in try #require(w.shell.chats.first { $0.id == id }) }, archiveConfirmed: true)
    try await eventually("archived on both") { w.shell.chats.count == 4 }
    try await b.ask("hold-archive")
    let place = QuietWindow.main(), settings = Settings(w)
    place.contentView = settings
    defer { place.close() }
    settings.select(.archived)
    func rows() -> [ArchivedChatRow] { lookViews(settings).compactMap { $0 as? ArchivedChatRow } }
    try await eventually("home rows arrive before laptop answers") { rows().count == 1 }
    try await b.ask("release-archive")
    try await eventually("both archives") { rows().count == 2 }
    try await b.ask("fail-archive")
    let settingsRows = try #require(settings.subviews.compactMap { $0 as? SettingsRows }.first)
    settings.loadHostPage(settingsRows, forced: true)
    try await eventually("failed host replaced with warning") {
      rows().count == 1 && lookViews(settings).compactMap { ($0 as? NSTextField)?.stringValue }
        .contains("Could not load the archived chats of Laptop")
    }
  }

  @MainActor @Test(.timeLimit(.minutes(1))) func copiesAreNamedAndRemovedOnTheirOwnComputer() async throws {
    let a = try await ComputerServer("computer-a", "Studio"), b = try await ComputerServer("computer-b", "Laptop")
    defer { a.stop(); b.stop() }
    try await a.ask("storage")
    try await b.ask("storage")
    let stage = try OneWindow(a, "computer-a")
    defer { stage.close() }
    let w = stage.app.workspace
    _ = try stage.add(b, "computer-b")
    try await eventually("both computers") { w.connected && w.shell.chats.count == 6 }
    let place = QuietWindow.main(), settings = Settings(w)
    place.contentView = settings
    defer { place.close() }
    settings.select(.maintenance)
    func remove() -> [ActionButton] {
      lookViews(settings).compactMap { $0 as? ActionButton }.filter { $0.title == "Remove old copies…" }
    }
    try await eventually("both computers show their copies") { remove().count == 2 }
    let laptop = try #require(remove().first { $0.accessibilityLabel()?.contains("Laptop") == true })
    laptop.performClick(nil)
    let sheet = try #require(place.attachedSheet?.contentView)
    #expect(foxViews(sheet).compactMap { ($0 as? NSTextField)?.stringValue }.contains { $0.contains("Laptop") })
    #expect(try await b.requests("server.removeOldSafetyCopies").isEmpty)
    try #require(foxViews(sheet).compactMap { $0 as? ActionButton }.first { $0.title == "Remove" }).performClick(nil)
    await settings.hostState.write?.value
    #expect(try await b.requests("server.removeOldSafetyCopies").count == 1)
    #expect(try await a.requests("server.removeOldSafetyCopies").isEmpty)
  }

  @MainActor @Test(.enabled(if: ProcessInfo.processInfo.environment["FOX_SIDE14_PICTURES"] != nil))
  func picturesOfLinkedHistory() async throws {
    let root = URL(filePath: try #require(ProcessInfo.processInfo.environment["FOX_SIDE14_PICTURES"]))
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    let a = try await ComputerServer("computer-a", "Studio")
    defer { a.stop() }
    try await a.ask("bounded-history")
    let stage = try OneWindow(a, "computer-a")
    defer { stage.close() }
    let w = stage.app.workspace
    try await eventually("connected") { w.connected && w.shell.chats.count == 3 }
    let show = LinkedChatView.show
    LinkedChatView.show = { _ in }
    let language = NativeStrings.choice
    defer {
      LinkedChatView.show = show
      NativeStrings.choice = language
      w.pairedChats.forEach { $0.close() }
    }
    for (name, width) in [("light", 760.0), ("dark", 760.0), ("small", 420.0)] {
      var preferences = Preferences()
      preferences.mode = name == "light" ? .light : .dark
      preferences.language = name == "small" ? "de" : nil
      NativeStrings.choice = preferences.language
      w.apply(preferences)
      w.readLinkedChat("far", on: "cabin", from: nil)
      let window = try #require(w.pairedChats.last)
      window.setContentSize(NSSize(width: width, height: 440))
      let view = try #require(window.contentView as? LinkedChatView)
      try await eventually("history button") { lookViews(view).contains {
        ($0 as? SoftButton)?.title == NativeStrings.text("Load Earlier") && !$0.isHidden
      } }
      view.layoutSubtreeIfNeeded()
      let bitmap = try #require(view.bitmapImageRepForCachingDisplay(in: view.bounds))
      view.cacheDisplay(in: view.bounds, to: bitmap)
      try #require(bitmap.representation(using: .png, properties: [:]))
        .write(to: root.appending(path: "linked-history-\(name).png"))
      window.close()
    }
  }

  @MainActor @Test(.timeLimit(.minutes(1))) func closingLinkedChatRemovesItFromThemeUpdates() async throws {
    let a = try await ComputerServer("computer-a", "Studio")
    defer { a.stop() }
    let stage = try OneWindow(a, "computer-a")
    defer { stage.close() }
    let w = stage.app.workspace
    try await eventually("connected") { w.connected && w.shell.chats.count == 3 }
    let show = LinkedChatView.show
    LinkedChatView.show = { _ in }
    defer { LinkedChatView.show = show }
    w.readLinkedChat("far", on: "cabin", from: nil)
    let window = try #require(w.pairedChats.first)
    try await eventually("first message") { (window.contentView as? LinkedChatView)?.transcript.items.count == 1 }
    let view = try #require(window.contentView as? LinkedChatView)
    window.close()
    #expect(w.pairedChats.isEmpty)
    try await eventually("the subscription ended") { try await a.ask("linked-count") == Data("0".utf8) }
    try await a.ask("linked-answer")
    w.apply(Preferences(appLook: .terminal))
    #expect(window.contentView === view)
    #expect(view.transcript.items.count == 1)
  }

  @MainActor @Test(.timeLimit(.minutes(1))) func theArchiveShowsEveryComputerAndActsOnTheRightOne() async throws {
    let a = try await ComputerServer("computer-a", "Studio"), b = try await ComputerServer("computer-b", "Laptop")
    defer { a.stop(); b.stop() }
    let window = try OneWindow(a, "computer-a")
    defer { window.close() }
    let w = window.app.workspace
    let laptop = try window.add(b, "computer-b")
    try await eventually("chats of both") { w.shell.chats.count == 6 && laptop.current && w.connected }
    let far = ComputerID.join("computer-b", "chat-3")
    w.performSidebarAction("Archive", chats: try ["chat-3", far].map { id in try #require(w.shell.chats.first { $0.id == id }) }, archiveConfirmed: true)
    try await eventually("archived on both") { w.shell.chats.count == 4 }

    let place = QuietWindow.main(), settings = Settings(w)
    place.contentView = settings
    defer { place.close() }
    settings.select(.archived)
    func rows() -> [ArchivedChatRow] { lookViews(settings).compactMap { $0 as? ArchivedChatRow } }
    func row(_ computer: String) throws -> ArchivedChatRow {
      try #require(rows().first { $0.accessibilityLabel()?.contains(computer) == true }, Comment(rawValue: computer))
    }
    try await eventually("archive of both") { rows().count == 2 }
    _ = try row("Studio")
    let search = try #require(lookViews(settings).compactMap { $0 as? SettingsField }.first {
      $0.accessibilityLabel() == "Search archived chats"
    })
    search.stringValue = "laptop"
    search.controlTextDidEndEditing(Notification(name: NSControl.textDidEndEditingNotification, object: search))
    #expect(try rows().count == 1 && row("Laptop").isEnabled)

    let item = try #require(try row("Laptop").menu?.items.first { $0.title == "Delete…" })
    func sent(_ server: ComputerServer, _ type: String) async throws -> [String?] {
      try await server.requests("orchestration.dispatchCommand").filter { $0["type"] as? String == type }.map { $0["threadId"] as? String }
    }
    w.p.confirmThreadDelete = false
    for button in ["Cancel", "Delete"] {
      _ = (item.target as? NSObject)?.perform(try #require(item.action), with: item)
      let sheet = try #require(place.attachedSheet?.contentView)
      #expect(foxViews(sheet).compactMap { ($0 as? NSTextField)?.stringValue }.contains { $0.contains("Laptop") })
      try #require(foxViews(sheet).compactMap { $0 as? ActionButton }.first { $0.title == button }).performClick(nil)
      await settings.hostState.write?.value
      #expect(try await sent(b, "thread.delete") == (button == "Delete" ? ["chat-3"] : []))
    }
    settings.hostState.archiveQuery = ""
    try await eventually("only the home chat is left") { settings.redrawHostPage(); return rows().count == 1 }
    let rights = w.permissions
    w.permissions.remove("orchestration:operate")
    settings.redrawHostPage()
    let blocked = try #require(try row("Studio").menu?.items.first { $0.title == "Delete…" })
    #expect(!blocked.isEnabled && blocked.toolTip == "This device may only read here.")
    w.permissions = rights
    settings.redrawHostPage()
    try #require(lookViews(settings).compactMap { $0 as? ActionButton }.first { $0.title == "Restore" }).performClick(nil)
    await settings.hostState.write?.value
    #expect(try await sent(a, "thread.unarchive") == ["chat-3"])
    #expect(try await sent(a, "thread.delete").isEmpty)

    try await b.ask("revoke")
    try await eventually("laptop away") { !laptop.current }
    settings.redrawHostPage()
    #expect(lookViews(settings).contains { ($0 as? NSTextField)?.stringValue == "Computer disconnected" })
  }

  @MainActor @Test func forgettingAComputerRemovesItsSealedChats() async throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: "fox-shelf-" + UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let key = SymmetricKey(size: .bits256), shelf = ChatShelf(folder: folder, key: key)
    let far = ComputerID.join("laptop", "chat-1")
    for id in ["chat-1", far] { shelf.keep(id, .init(rows: [], requests: [])) }
    let count = { ((try? FileManager.default.contentsOfDirectory(atPath: folder.path)) ?? []).filter { !$0.hasPrefix(".") }.count }
    try await eventually("both on disk") { count() == 2 }
    #expect(ChatShelf(folder: folder, key: key)[far] != nil)
    shelf.forget(computer: "laptop")
    #expect(shelf[far] == nil && ChatShelf(folder: folder, key: key)[far] == nil)
    #expect(count() == 1 && ChatShelf(folder: folder, key: key)["chat-1"] != nil)
  }

  @Test func marksStayDifferent() {
    #expect(SidebarComputerMark.letters(["Studio", "Laptop"]) == ["S", "L"])
    #expect(SidebarComputerMark.letters(["Studio", "Server", "Laptop"]) == ["ST", "SE", "L"])
    #expect(SidebarComputerMark.letters(["Mac Studio", "Mac mini"]) == ["MS", "MM"])
    for names in [["Studio", "Studio 2"], ["Studio", "Studio"], ["Studio", "Studio1", "S1"], ["", ""]] {
      #expect(Set(SidebarComputerMark.letters(names)).count == names.count, "\(names)")
    }
  }

  /// Prints the times for three computers. Run it with FOX_SPEED_WINDOW set.
  @MainActor @Test(.enabled(if: ProcessInfo.processInfo.environment["FOX_SPEED_WINDOW"] != nil), .timeLimit(.minutes(5)))
  func threeBusyComputers() async throws {
    var servers = [ComputerServer]()
    for name in ["Studio", "Laptop", "Cabin"] { servers.append(try await ComputerServer(name.lowercased(), name, chats: 300)) }
    defer { servers.forEach { $0.stop() } }
    let window = try OneWindow(servers[0], "studio")
    defer { window.close() }
    let app = window.app, w = app.workspace
    let laptop = try window.add(servers[1], "laptop"), cabin = try window.add(servers[2], "cabin")
    try await eventually("all chats") { w.shell.chats.count == 900 && laptop.current && cabin.current && w.connected }
    let state = w.shell
    func time(_ name: String, _ rounds: Int, _ work: () -> Void) {
      let samples = (0..<rounds).map { _ in
        let spent = ContinuousClock().measure(work).components
        return Double(spent.seconds) * 1000 + Double(spent.attoseconds) / 1e15
      }.sorted()
      print("speed 3x300 \(name) median \(samples[rounds / 2]) worst \(samples[rounds - 1])")
    }
    time("first frame", 7) {
      let fresh = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
      fresh.frame = NSRect(x: 0, y: 0, width: 1280, height: 820)
      fresh.update(state)
      fresh.layoutSubtreeIfNeeded()
    }
    var shell = try #require(laptop.shell)
    time("new message", 30) {
      shell.chats[7].updatedAt = .now
      shell.chats[7].unread.toggle()
      laptop.shell = shell
      app.mergeComputers()
      w.layoutSubtreeIfNeeded()
    }
    let info = try #require(cabin.facts.serverInfo), marked = try #require(cabin.server)
    for _ in 0..<5 {
      time("computer goes away", 1) {
        app.connection(.waiting(retryAt: .distantFuture), of: cabin, marked)
        app.mergeComputers()
        w.layoutSubtreeIfNeeded()
      }
      app.connection(.ready(info), of: cabin, marked)
      app.mergeComputers()
      w.layoutSubtreeIfNeeded()
    }
  }

  @MainActor @Test func oldWindowsAndDraftsMoveToTheirComputer() throws {
    let suite = "FoxComputersTests." + UUID().uuidString
    let defaults = try #require(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    let base = try #require(URL(string: "https://home.example"))
    let app = Application(server: FixtureServer(), live: false,
      destination: Destination(base: base, environmentID: "home", local: false), defaults: defaults)
    app.workspace.p.restore = true
    let old = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
    old.drafts["chat-1"] = Draft(Preferences())
    old.drafts["chat-1"]?.text = "Written before"
    old.tabs.open("chat-1")
    app.workspace.drafts["chat-1"] = Draft(Preferences())
    app.workspace.drafts["chat-1"]?.text = "Home draft"
    app.workspace.tabs.open("chat-1")
    app.merge(SavedWorkspace(old), from: "laptop")
    let far = ComputerID.join("laptop", "chat-1")
    #expect(app.workspace.drafts[far]?.text == "Written before")
    #expect(app.workspace.drafts["chat-1"]?.text == "Home draft")
    #expect(app.workspace.tabs.containing(.chat(far)) != nil && app.workspace.tabs.containing(.chat("chat-1")) != nil)
    #expect(app.record(for: "laptop")?.importedDrafts == true)
    let moved = SavedWorkspace(app.workspace).opening(on: "laptop", instead: "home", keepingPrevious: true)
    #expect(moved.drafts["chat-1"]?.text == "Written before")
    #expect(moved.drafts[ComputerID.join("home", "chat-1")]?.text == "Home draft")
  }

  private actor NoSessions: WorkspaceKeyStore {
    func load(base: URL, environmentID: String) async throws -> Data? { nil }
    func save(_ value: Data?, base: URL, environmentID: String) async throws {}
    func workspaceKey(_ destination: Destination) async throws -> SymmetricKey { SymmetricKey(size: .bits256) }
  }

  @MainActor @Test func aComputerWithAPlainAddressWaitsForAnAnswerAndIsMarked() throws {
    let suite = "FoxComputersTests." + UUID().uuidString
    let defaults = try #require(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    let app = Application(server: FixtureServer(), live: false,
      destination: Destination(base: try #require(URL(string: "https://home.example")), environmentID: "home", local: false), defaults: defaults)
    let base = try #require(URL(string: "http://192.168.7.20:3773"))
    app.pairedSessionStore = NoSessions()
    app.pairedEnvironments = [Destination(base: base, environmentID: "laptop", local: false)]
    var asked = [URL](), allow: (() -> Void)?
    app.askPlain = { asked.append($0); _ = $1; allow = $2 }
    app.startComputers()
    var laptop = try #require(app.computers.first)
    #expect(laptop.asks && laptop.paused && laptop.raw == nil && asked.isEmpty)
    #expect(app.record(for: "laptop")?.paused != true)
    app.connectAgain("laptop")
    #expect(asked == [base] && app.computers.first?.raw == nil)
    allow?()
    laptop = try #require(app.computers.first)
    #expect(!laptop.asks && !laptop.paused)
    #expect(PlainAddress.accepted(base, in: defaults))
    #expect(!PlainAddress.accepted(try #require(URL(string: "http://192.168.7.21:3773")), in: defaults))
    let w = app.workspace
    #expect(w.plainComputers.isEmpty)
    laptop.facts.connected = true
    w.frame = NSRect(x: 0, y: 0, width: 1203, height: 800)
    w.needsLayout = true
    w.layoutSubtreeIfNeeded()
    #expect(!w.plainMark.isHidden && w.plainMark.stringValue == "Not encrypted: " + laptop.name)
    #expect(w.plainMark.frame.maxY <= w.status.frame.minY + 1)
    laptop.detach()
  }
}

extension ComputersTests {
  @MainActor @Test(.timeLimit(.minutes(1))) func accessShowsTheDeviceAndItsRemovalAction() async throws {
    let site = try await ComputerServer("computer-a", "Studio")
    defer { site.stop() }
    try await site.ask("devices")
    let window = try OneWindow(site, "computer-a")
    defer { window.close() }
    let app = window.app
    try await eventually("phone access received") { app.workspace.connected && app.connections.devices.count == 1 }
    let settings = Settings(app.workspace)
    settings.select(.access)
    let sheet = SheetWindow(settings)
    let details = try #require(lookViews(settings).compactMap { $0 as? NSButton }
      .first { $0.accessibilityLabel() == "Details Studio phone" })
    details.performClick(nil)
    let remove = try #require(lookViews(settings).compactMap { $0 as? NSButton }
      .first { $0.accessibilityLabel() == "Remove Studio phone" })
    remove.performClick(nil)
    #expect(sheet.texts.contains("Remove Studio phone?"))
    try sheet.press("Cancel")
    #expect(try await site.requests("auth.revoke").isEmpty)
  }

  @MainActor @Test(.timeLimit(.minutes(2))) func connectionsShowTheDevicesOfEveryComputer() async throws {
    let a = try await ComputerServer("computer-a", "Studio"), b = try await ComputerServer("computer-b", "Laptop")
    defer { a.stop(); b.stop() }
    for server in [a, b] { try await server.ask("devices") }
    let window = try OneWindow(a, "computer-a")
    defer { window.close() }
    let app = window.app
    let laptop = try window.add(b, "computer-b")
    try await eventually("both connected") { app.workspace.connected && laptop.current && app.connections.devices.count == 1 }
    app.renameComputer("computer-a", "Studio")
    let settings = Settings(app.workspace)
    settings.frame.size = SettingsWindow.initialSize
    let sheet = SheetWindow(settings)
    func texts() -> [String] { lookViews(settings).compactMap { ($0 as? NSTextField)?.stringValue } }
    func press(_ name: String) throws {
      try #require(lookViews(settings).compactMap { $0 as? NSButton }.first { $0.accessibilityLabel() == name }, Comment(rawValue: name)).performClick(nil)
    }
    settings.sourceControl.environment = "computer-b"
    settings.select(.computers)
    try await eventually("devices of both") { texts().contains("Studio phone") && texts().contains("Laptop phone") }

    try press("Details Laptop phone")
    try press("Remove Laptop phone")
    #expect(sheet.texts.contains("Remove Laptop phone from Laptop?"))
    try sheet.press("Remove")
    try await eventually("removed on the laptop") { try await b.requests("auth.revoke").count == 1 }
    #expect(try await a.requests("auth.revoke").isEmpty)

    try press("Open Sharing & access")
    try await eventually("sharing page") { lookViews(settings).contains { ($0 as? NSButton)?.accessibilityLabel()?.hasPrefix("Sign out others") == true } }
    try press("Sign out others every device but this one")
    #expect(sheet.texts.contains("Sign out all other devices of Studio?"))
    try sheet.press("Sign out")
    try await eventually("signed out on the studio") { try await a.requests("auth.revoke").count == 1 }
    #expect(try await b.requests("auth.revoke").count == 1)
  }

  @MainActor @Test(.timeLimit(.minutes(2))) func connectionsStayOnTheirComputerWhenItIsAway() async throws {
    let a = try await ComputerServer("computer-a", "Studio"), b = try await ComputerServer("computer-b", "Laptop")
    defer { a.stop(); b.stop() }
    for server in [a, b] { try await server.ask("devices") }
    let window = try OneWindow(a, "computer-a")
    defer { window.close() }
    let app = window.app
    let laptop = try window.add(b, "computer-b")
    try await eventually("both connected") { app.workspace.connected && laptop.current && app.connections.devices.count == 1 }
    try await a.ask("drop")
    try await eventually("studio away") { !app.workspace.connected }
    let settings = Settings(app.workspace)
    settings.frame.size = SettingsWindow.initialSize
    settings.select(.computers)
    #expect(settings.hostPage(SettingsRows(app.workspace.s)).target?.id == "computer-a")
    #expect(lookViews(settings).contains { ($0 as? NSTextField)?.stringValue == "Studio phone" })
  }
}
