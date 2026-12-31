import AppKit
import CryptoKit
import Foundation
import FoxKit
import Testing

@testable import FoxMac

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
    app = Application(server: remote, destination: home, workspaceKey: key, defaults: defaults)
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
}
