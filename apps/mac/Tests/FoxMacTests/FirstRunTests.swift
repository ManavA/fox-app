import AppKit
@testable import FoxKit
import Testing

@testable import FoxMac

@Test @MainActor func draftOpensWithoutProjectOrAgent() throws {
  let app = Application(server: FixtureServer(), live: false)
  let workspace = app.workspace
  workspace.update(ShellState())
  workspace.newChat()
  let chat = try #require(workspace.primary)
  #expect(chat.draft.newChat != nil)
  #expect(chat.draft.newChat?.projectID == nil)
  #expect(chat.catalog.isEmpty)
  #expect(!chat.send.isEnabled)
}

@Test @MainActor func unsentChoicesSurviveWorkspaceRestoration() throws {
  let app = Application(server: FixtureServer(), live: false)
  let workspace = app.workspace
  workspace.newChat("project")
  let draft = try #require(workspace.primary?.draft)
  draft.newChat?.branch = "main"
  draft.newChat?.worktree = true
  draft.newChat?.permission = "full-access"
  draft.selection = FoxModel(instanceId: "codex", model: "model")
  let other = workspace.tabs.active
  workspace.newChat()
  if let other { workspace.selectTab(other) }
  workspace.p.restore = false
  let bytes = try JSONEncoder().encode(SavedWorkspace(workspace))
  let restored = Application(server: FixtureServer(), live: false).workspace
  restored.p.restore = false
  try JSONDecoder().decode(SavedWorkspace.self, from: bytes).restore(restored)
  restored.displayTab()
  let choices = try #require(restored.primary?.draft)
  #expect(choices.newChat == draft.newChat)
  #expect(choices.selection == draft.selection)
}

@Test @MainActor func setupProgressResumesAndSkipsCompletedSetup() throws {
  let defaults = try #require(UserDefaults(suiteName: UUID().uuidString))
  let setup = FirstRunProgress(defaults)
  #expect(setup.step == .look)
  setup.move(to: .agents)
  setup.move(to: .permissions)
  #expect(FirstRunProgress(defaults).step == .permissions)
  setup.move(to: .agents)
  #expect(setup.step == .agents)
  setup.finish()
  #expect(FirstRunProgress(defaults).isComplete)
}

@Test @MainActor func firstSendCreatesOneChatInTheSameTab() async throws {
  let fixture = FixtureServer()
  let server = DraftServerProbe(fixture)
  let app = Application(server: server, live: false)
  let workspace = app.workspace
  var feed = fixture.shell().makeAsyncIterator()
  let initial = try #require(try await feed.next())
  workspace.providers = await fixture.providers()
  workspace.update(initial)
  workspace.newChat(initial.projects.first?.id)
  let tab = workspace.tabs.active
  let chat = try #require(workspace.primary)
  var check = fixture.shell().makeAsyncIterator()
  #expect(try await check.next()?.chats == initial.chats)
  chat.editor.string = "Check the map"
  chat.textDidChange(Notification(name: NSText.didChangeNotification))
  #expect(chat.send.isEnabled)
  #expect(await server.commands.isEmpty)
  chat.submit()
  chat.submit()
  let after = try #require(try await feed.next())
  let commands = await server.commands
  #expect(commands.count == 1)
  guard case .firstMessage(let launch)? = commands.first else {
    Issue.record("First send did not use the thread launch operation")
    return
  }
  #expect(launch.threadId == chat.id)
  #expect(launch.initialMessage.text == "Check the map")
  #expect(after.chats.count == initial.chats.count + 1)
  #expect(after.chats.last?.id == chat.id)
  workspace.update(after)
  #expect(workspace.tabs.active == tab)
  #expect(workspace.primary === chat)
  var history = fixture.chat(chat.id).makeAsyncIterator()
  guard case .snapshot(let messages) = try await history.next() else {
    Issue.record("Missing first message")
    return
  }
  #expect(messages.map(\.text) == ["Check the map"])
}

@Test @MainActor func upgradeSkipsFirstRun() throws {
  let defaults = try #require(UserDefaults(suiteName: UUID().uuidString))
  let upgraded = FirstRunProgress(defaults, upgraded: true)
  #expect(upgraded.isComplete)
  #expect(!upgraded.shouldOpen(for: ShellState()))
  let fresh = FirstRunProgress(defaults)
  #expect(fresh.shouldOpen(for: ShellState()))
  let existing = ShellState(projects: [Project(id: "existing", name: "Project", path: "/project")])
  #expect(!fresh.shouldOpen(for: existing))
  fresh.move(to: .permissions)
  #expect(fresh.shouldOpen(for: existing))
}

#if !FOX_STORE
  @MainActor private final class StandInPermissionCard: FirstRunPermissionHelping {
    var requested = [String?]()
    var granted = [String: String]()
    func open(start: String?) { requested.append(start) }
    func states() async -> [String: String] { granted }
  }

  @Test @MainActor func permissionStepUsesStandInAndRestores() throws {
    let defaults = try #require(UserDefaults(suiteName: UUID().uuidString))
    let app = Application(server: FixtureServer(), live: false)
    let initial = FirstRunProgress(defaults)
    let page = FirstRunPage(app, progress: initial, preview: true)
    try pressSetup("Continue", on: page)
    #expect(page.step == .agents)
    try pressSetup("Skip this step", on: page)
    #expect(page.step == .permissions)
    let relaunched = FirstRunPage(app, progress: FirstRunProgress(defaults), preview: true)
    #expect(relaunched.step == .permissions)
    let helper = StandInPermissionCard()
    relaunched.permissionHelper = helper
    relaunched.frame.size = NSSize(width: 1220, height: 800)
    relaunched.layoutSubtreeIfNeeded()
    let grant = try #require(allViews(relaunched).compactMap { $0 as? ActionButton }
      .first { $0.title == "Grant" })
    grant.performClick(nil)
    #expect(helper.requested == ["accessibility"])
    try pressSetup("Back", on: relaunched)
    #expect(initial.step == .agents)
    try pressSetup("Continue", on: relaunched)
    try pressSetup("Continue", on: relaunched)
    #expect(initial.step == .work)
    try pressSetup("Start without importing", on: relaunched)
    #expect(initial.isComplete)
  }
#endif

@MainActor private func allViews(_ view: NSView) -> [NSView] {
  [view] + view.subviews.flatMap(allViews)
}

@MainActor private func pressSetup(_ title: String, on page: FirstRunPage) throws {
  page.frame.size = NSSize(width: 1220, height: 800)
  page.layoutSubtreeIfNeeded()
  let button = try #require(allViews(page).compactMap { $0 as? ActionButton }.first { $0.title == title })
  button.performClick(nil)
}

@Test(.enabled(if: ProcessInfo.processInfo.environment["FOX_FIRST_PICTURES"] != nil))
@MainActor func firstRunPictures() async throws {
  let path = try #require(ProcessInfo.processInfo.environment["FOX_FIRST_PICTURES"])
  let folder = URL(filePath: path)
  try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
  let server = FixtureServer()
  let providers = await server.providers()
  var feed = server.shell().makeAsyncIterator()
  let fixture = try #require(try await feed.next())
  let project = try #require(fixture.projects.first)
  for mode in [Mode.light, .dark] {
    func shot(_ name: String, _ app: Application, _ view: NSView) throws {
      app.main.contentView = view
      app.main.setContentSize(NSSize(width: 1220, height: 800))
      view.layoutSubtreeIfNeeded()
      let bitmap = try #require(view.bitmapImageRepForCachingDisplay(in: view.bounds))
      view.cacheDisplay(in: view.bounds, to: bitmap)
      let data = try #require(bitmap.representation(using: .png, properties: [:]))
      try data.write(to: folder.appending(path: name + "-" + mode.rawValue.lowercased() + ".png"))
    }
    let defaults = try #require(UserDefaults(suiteName: UUID().uuidString))
    let app = Application(server: server, live: false)
    defer { app.main.close() }
    var prefs = app.workspace.p
    prefs.mode = mode
    prefs.look = .fox
    app.workspace.apply(prefs)
    app.workspace.providers = providers
    app.workspace.update(ShellState(projects: [project]))
    try shot("new-chat", app, app.workspace)
    app.workspace.providers = []
    app.workspace.displayTab()
    try shot("new-chat-no-agent", app, app.workspace)
    app.workspace.providers = providers
    app.workspace.update(ShellState())
    try shot("new-chat-no-project", app, app.workspace)
    app.workspace.update(ShellState(projects: [project], chats: Array(fixture.chats.prefix(1))))
    if let existing = fixture.chats.first {
      app.workspace.open(existing.id)
      var chat = server.chat(existing.id).makeAsyncIterator()
      if let change = try await chat.next() { app.workspace.primary?.acceptChatUpdate(change) }
      try shot("one-chat", app, app.workspace)
    }

    for (step, name) in [
      (FirstRunProgress.Step.look, "welcome"), (.agents, "agents"), (.permissions, "permissions"),
      (.look, "look"), (.work, "import"), (.done, "done"),
    ] {
      #if FOX_STORE
        if step == .permissions { continue }
      #endif
      let page = FirstRunPage(app, progress: FirstRunProgress(defaults), step: step, preview: true)
      try shot("setup-" + name, app, page)
    }
  }
}


private actor DraftServerProbe: FoxServer {
  let fixture: FixtureServer
  private(set) var commands = [FoxCommand]()
  private var dropLaunchReply = false

  init(_ fixture: FixtureServer) { self.fixture = fixture }

  func dropNextLaunchReply() { dropLaunchReply = true }

  nonisolated func connection() -> AsyncStream<ConnectionState> { fixture.connection() }
  nonisolated func shell() -> AsyncThrowingStream<ShellState, Error> { fixture.shell() }
  nonisolated func chat(_ id: String) -> AsyncThrowingStream<ChatUpdate, Error> { fixture.chat(id) }
  func send(_ command: FoxCommand) async throws {
    commands.append(command)
    try await fixture.send(command)
    if case .firstMessage = command, dropLaunchReply {
      dropLaunchReply = false
      throw FoxClientError.disconnected
    }
  }
  func providers() async throws -> [Provider] { await fixture.providers() }
  func folders(_ partialPath: String) async throws -> [ServerFolder] { await fixture.folders(partialPath) }
  nonisolated func terminals() -> AsyncThrowingStream<[TerminalInfo], Error> { fixture.terminals() }
  nonisolated func terminal(_ ref: TerminalRef, size: TerminalSize) -> any TerminalSession {
    fixture.terminal(ref, size: size)
  }
}

@Test @MainActor func existingEmptyChatUsesTheDraftHero() async throws {
  let server = FixtureServer()
  let app = Application(server: server, live: false)
  var feed = server.shell().makeAsyncIterator()
  let fixture = try #require(try await feed.next())
  app.workspace.providers = await server.providers()
  app.workspace.update(fixture)
  let chat = try #require(app.workspace.primary)
  chat.acceptChatUpdate(.snapshot([]))
  #expect(chat.isHero)
  #expect(chat.draft.newChat == nil)
}

@Test @MainActor func setupCanSkipFromWelcome() throws {
  let app = Application(server: FixtureServer(), live: false)
  let defaults = try #require(UserDefaults(suiteName: UUID().uuidString))
  let progress = FirstRunProgress(defaults)
  let page = FirstRunPage(app, progress: progress)
  page.frame.size = NSSize(width: 1220, height: 800)
  page.layoutSubtreeIfNeeded()
  let skip = try #require(allViews(page).compactMap { $0 as? ActionButton }
    .first { $0.title == "Skip setup" })
  skip.performClick(nil)
  #expect(progress.isComplete)
  #expect(app.workspace.primary?.draft.newChat != nil)
}


@Test @MainActor func retryAfterLostFirstReplyUsesTheSavedMessage() async throws {
  let fixture = FixtureServer()
  let server = DraftServerProbe(fixture)
  await server.dropNextLaunchReply()
  let app = Application(server: server, live: false)
  var shell = fixture.shell().makeAsyncIterator()
  let initial = try #require(try await shell.next())
  app.workspace.providers = await fixture.providers()
  app.workspace.update(initial)
  app.workspace.newChat(initial.projects.first?.id)
  let chat = try #require(app.workspace.primary)
  let choices = try #require(chat.draft.newChat)
  do {
    try await chat.sendFirstMessage(choices, text: "Original prompt", attachments: [])
    Issue.record("Expected the stand-in to drop the reply")
  } catch FoxClientError.disconnected {}
  let bytes = try JSONEncoder().encode(SavedWorkspace(app.workspace))
  let restored = Application(server: server, live: false)
  restored.workspace.providers = await fixture.providers()
  try JSONDecoder().decode(SavedWorkspace.self, from: bytes).restore(restored.workspace)
  let after = try #require(try await shell.next())
  restored.workspace.update(after)
  let sameChat = try #require(restored.workspace.primary)
  try await sameChat.sendFirstMessage(choices, text: "Replacement prompt", attachments: [])
  let launches = await server.commands.compactMap { command in
    if case .firstMessage(let input) = command { return input }
    return nil
  }
  #expect(launches.map(\.commandId) == [choices.commandID, choices.commandID])
  #expect(launches.map(\.initialMessage.text) == ["Original prompt", "Original prompt"])
  var saved = fixture.shell().makeAsyncIterator()
  #expect(try await saved.next()?.chats.count == initial.chats.count + 1)
}
