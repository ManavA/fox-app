import AppKit
import CryptoKit
import FoxKit
import Testing

@testable import FoxMac

@Suite(.serialized, .enabled(if: ComputerServer.node != nil)) @MainActor struct SidebarChatMenuTests {
  @MainActor private final class Stage {
    let server: ComputerServer
    let app: Application
    private let defaults: UserDefaults
    private let suite = "FoxChatMenuTests." + UUID().uuidString
    private var states: Task<Void, Never>?
    var w: Workspace { app.workspace }

    init(live: Bool) async throws {
      NSApplication.shared.setActivationPolicy(.prohibited)
      SourceList.board = .withUniqueName()
      server = try await ComputerServer("menu", "Studio", chats: 4)
      defaults = try #require(UserDefaults(suiteName: suite))
      let remote = try server.client()
      app = Application(server: remote, live: live, window: QuietWindow.main(), destination: Destination(base: server.base, environmentID: "menu", local: false),
        workspaceKey: SymmetricKey(size: .bits256), defaults: defaults)
      app.start(hidden: true)
      states = Task { [weak app] in for await state in remote.connection() { app?.connection(state) } }
      try await until("The computer did not connect with permission to operate.") {
        self.w.connected && self.w.permissions.contains("orchestration:operate")
      }
      w.scratchRoot = try await remote.scratchWorkspaceRoot()
      try await until("The chats and sharing settings did not arrive.") {
        guard self.w.shell.chats.count == 4, self.w.sidebar.guestShare != nil,
          let chat = self.w.shell.chats.first
        else { return false }
        return self.w.sidebar.canMoveChats && self.w.sidebar.canHandOffChats && self.w.sidebar.showsGuestShare(chat)
      }
    }

    func close() {
      SourceList.board = .general
      states?.cancel()
      app.shellTask?.cancel()
      app.terminalTask?.cancel()
      if let sheet = app.main.attachedSheet { app.main.endSheet(sheet) }
      app.children.forEach { $0.main.close() }
      app.main.close()
      defaults.removePersistentDomain(forName: suite)
      server.stop()
    }

    func until(_ what: Comment, _ check: () async throws -> Bool) async throws {
      for _ in 0..<200 {
        if try await check() { return }
        try await Task.sleep(for: .milliseconds(25))
      }
      try #require(Bool(false), what)
    }

    func chat(_ id: String) throws -> Chat { try #require(w.shell.chats.first { $0.id == id }) }

    private func items(_ row: Int) -> [NSMenuItem] {
      func all(_ menu: NSMenu) -> [NSMenuItem] { menu.items.flatMap { [$0] + ($0.submenu.map(all) ?? []) } }
      return all(w.sidebar.contextMenu(row))
    }
    func item(_ title: String, of chat: String) throws -> NSMenuItem? {
      let row = try #require(w.sidebar.entries.firstIndex { $0.chat?.id == chat }, Comment(rawValue: chat))
      return items(row).first { $0.title == title }
    }
    private func run(_ item: NSMenuItem) throws {
      #expect(item.isEnabled, Comment(rawValue: item.title))
      _ = try (item.target as? NSObject)?.perform(#require(item.action), with: item)
    }
    func choose(_ title: String, of chat: String) throws {
      let found = try item(title, of: chat)
      try run(#require(found, Comment(rawValue: title)))
    }
    func choose(_ title: String, ofGroup name: String) throws {
      let row = try #require(w.sidebar.entries.firstIndex { $0.group?.name == name }, Comment(rawValue: name))
      try run(#require(items(row).first { $0.title == title }, Comment(rawValue: title)))
    }

    private func views() throws -> [NSView] { foxViews(try #require(app.main.attachedSheet?.contentView)) }
    func words() throws -> [String] { try views().compactMap { ($0 as? NSTextField)?.stringValue } }
    func answer(_ title: String, typing text: String? = nil) throws {
      let shown = try views()
      if let text { try #require(shown.compactMap { $0 as? NSTextField }.first { $0.isEditable }).stringValue = text }
      try #require(shown.compactMap { $0 as? ActionButton }.first { $0.title == title }, Comment(rawValue: title)).performClick(nil)
    }
    func pick(_ title: String) throws {
      let palette = try #require(w.palette)
      palette.select(try #require(palette.choices.firstIndex { $0.title == title }, Comment(rawValue: title)))
      palette.performSelection()
    }
    func copied(_ title: String, of chat: String) async throws -> String? {
      let board = SourceList.board, before = board.changeCount
      try choose(title, of: chat)
      try await until("Nothing was copied.") { board.changeCount != before && board.string(forType: .string) != nil }
      return board.string(forType: .string)
    }
  }

  private func stage(live: Bool = true, _ body: (Stage) async throws -> Void) async throws {
    let stage = try await Stage(live: live)
    defer { stage.close() }
    try await body(stage)
  }

  @Test(.timeLimit(.minutes(1))) func aGroupIsMadeJoinedLeftRenamedAndDissolved() async throws {
    try await stage { s in
      #expect(try s.item("Remove from group", of: "chat-2") == nil)
      try s.choose("Add to group…", of: "chat-2")
      try s.pick("New Group…")
      try s.answer("Save", typing: "Summer trip")
      try await s.until("No group was made.") { try s.chat("chat-2").namedGroup?.name == "Summer trip" }
      let group = try #require(try s.chat("chat-2").namedGroup)

      try s.choose("Add to group…", of: "chat-3")
      try s.pick("Summer trip")
      try await s.until("The chat did not join.") { try s.chat("chat-3").namedGroup == group }

      try s.choose("Move to group…", of: "chat-3")
      try s.pick("New Group…")
      try s.answer("Save", typing: "Photos")
      try await s.until("The chat did not move.") { try s.chat("chat-3").namedGroup?.name == "Photos" }
      #expect(try s.chat("chat-3").namedGroup?.id != group.id && s.chat("chat-2").namedGroup == group)
      try s.choose("Move to group…", of: "chat-3")
      try s.pick("Summer trip")
      try await s.until("The chat did not move back.") { try s.chat("chat-3").namedGroup == group }

      try s.choose("Rename group…", ofGroup: "Summer trip")
      try s.answer("Save", typing: "Autumn trip")
      try await s.until("The group kept its name.") {
        try ["chat-2", "chat-3"].allSatisfy { try s.chat($0).namedGroup?.name == "Autumn trip" }
      }
      #expect(try s.chat("chat-2").namedGroup?.id == group.id)

      try s.choose("Remove from group", of: "chat-3")
      try await s.until("The chat did not leave.") { try s.chat("chat-3").namedGroup == nil }
      #expect(try s.chat("chat-2").namedGroup?.name == "Autumn trip")
      try s.choose("Dissolve group", ofGroup: "Autumn trip")
      try await s.until("The group is still there.") { s.w.shell.chats.allSatisfy { $0.namedGroup == nil } }
      #expect(!s.w.sidebar.entries.contains { $0.group != nil })
    }
  }

  @Test(.timeLimit(.minutes(1))) func onlyAChatWithoutAProjectTurnsIntoOne() async throws {
    try await stage { s in
      #expect(try s.item("Turn into project", of: "chat-2") == nil)
      try s.choose("Turn into project", of: "chat-3")
      try await s.until("No project was asked for.") { try await !s.server.requests("projects.createFromThread").isEmpty }
      #expect(try await s.server.requests("projects.createFromThread").compactMap { $0["threadId"] as? String } == ["chat-3"])
    }
  }

  @Test(.timeLimit(.minutes(1))) func aChatContinuesOnTheChosenComputerAndProject() async throws {
    try await stage { s in
      #expect(try s.item("Continue on another computer…", of: "chat-1")?.isEnabled == false, "An agent works in it.")
      try s.choose("Continue on another computer…", of: "chat-2")
      try await s.until("No question came.") { s.app.main.attachedSheet != nil }
      let content = try #require(s.app.main.attachedSheet?.contentView)
      let projects = try #require(foxViews(content).compactMap { $0 as? Choice }.first { $0.accessibilityLabel() == "Project" })
      projects.selectItem(at: 1)
      projects.change()
      #expect(try await s.server.requests("threadHandoff.start").isEmpty)
      try s.answer("Move to Field laptop")
      try await s.until("The chat did not move.") { try await !s.server.requests("threadHandoff.start").isEmpty }
      let sent = try await s.server.requests("threadHandoff.start").first as? [String: String]
      #expect(sent == ["threadId": "chat-2", "environmentId": "laptop", "projectId": "far-2"])
    }
  }

  @Test(.timeLimit(.minutes(1))) func aGuestLinkIsMadeOnlyAfterTheQuestion() async throws {
    try await stage { s in
      try s.choose("Share with guest…", of: "chat-2")
      try await s.until("No sharing question came.") { s.app.main.attachedSheet != nil }
      try s.answer("Cancel")
      try s.choose("Share with guest…", of: "chat-2")
      try await s.until("No sharing question came.") { s.app.main.attachedSheet != nil }
      #expect(try s.words().contains { $0.contains("Check the hut list") })
      #expect(try await s.server.requests("guestShare.create").isEmpty)
      let board = SourceList.board, before = board.changeCount
      try s.answer("Create link")
      try await s.until("No link was copied.") { board.changeCount != before && board.string(forType: .string) != nil }
      #expect(board.string(forType: .string) == "https://guest.example/chat-2")
      let made = try await s.server.requests("guestShare.create").count
      #expect(made == 1, "Cancel makes no link.")
    }
  }

  @Test(.timeLimit(.minutes(1))) func aNewTitleShowsItsProgressAndThenTheTitle() async throws {
    try await stage { s in
      try s.choose("Regenerate title", of: "chat-2")
      let waiting = try #require(try s.item("Regenerating…", of: "chat-2"))
      #expect(!waiting.isEnabled)
      #expect(try s.item("Regenerate title", of: "chat-3")?.isEnabled == true)
      try await s.until("No new title came.") { try s.chat("chat-2").title == "River route in two days" }
      try await s.until("It still waits.") { try s.item("Regenerate title", of: "chat-2")?.isEnabled == true }
    }
  }

  @Test(.timeLimit(.minutes(1))) func aChatPopsOutAndReturnsFromItsMenu() async throws {
    try await stage(live: false) { s in
      try s.choose("Pop out into window", of: "chat-2")
      let child = try #require(s.app.children.first)
      #expect(child.workspace.leaves == [.chat("chat-2")] && s.w.tabs.containing(.chat("chat-2")) == nil)
      #expect(try s.item("Pop out into window", of: "chat-2") == nil)
      try s.choose("Return to main window", of: "chat-2")
      #expect(s.app.children.isEmpty && s.w.tabs.containing(.chat("chat-2")) != nil)
      #expect(try s.item("Pop out into window", of: "chat-2") != nil)
    }
  }

  @Test(.timeLimit(.minutes(1))) func theIDTheBranchAndThePathCanBeCopied() async throws {
    try await stage { s in
      for (what, chat, text) in [("Chat ID", "chat-3", "chat-3"), ("Path", "chat-3", "/sample/copies/photos"),
        ("Branch", "chat-3", "summit-photos"), ("Path", "chat-2", "/sample/field-notes")] {
        let copied = try await s.copied(what, of: chat)
        #expect(copied == text)
      }
    }
  }

  @Test(.timeLimit(.minutes(1)))
  func anAgentGroupStopsFromTheMenuOfItsLeadAndItsWorker() async throws {
    for chat in ["chat-1", "chat-4"] {
      try await stage { s in
        #expect(try s.item("Stop agent group…", of: "chat-2") == nil)
        let permissions = s.w.permissions
        s.w.permissions = ["orchestration:read"]
        let blocked = try #require(try s.item("Stop agent group…", of: chat))
        #expect(!blocked.isEnabled && blocked.toolTip == "This device may only read here.")
        s.w.permissions = permissions
        try s.choose("Stop agent group…", of: chat)
        #expect(try s.words().contains { $0.contains("Plan the river route") })
        try s.answer("Cancel")
        #expect(try await s.server.requests("swarm.stop").isEmpty)
        try s.choose("Stop agent group…", of: chat)
        try s.answer("Stop All")
        try await s.until("The group still runs.") { try await !s.server.requests("swarm.stop").isEmpty }
        #expect(try await s.server.requests("swarm.stop").first?["swarmId"] as? String == "group-1")
      }
    }
  }
}
