import AppKit
@testable import FoxKit
import Testing
import SwiftUI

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
  #expect(chat.draft.newChat?.permission == "full-access")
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
  #expect(setup.step == .welcome)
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
  @MainActor final class StandInPermissionCard: FirstRunPermissionHelping {
    var requested = [String]()
    var onward = [Bool]()
    var left = 0
    var granted = [String: String]()
    func allow(_ id: String, onward: Bool) { requested.append(id); self.onward.append(onward) }
    func leave() { left += 1 }
    func states() async -> [String: String] { granted }
    var found = PermissionTrouble()
    func trouble() async -> PermissionTrouble { found }
  }

  @MainActor func setupPage(_ step: FirstRunProgress.Step, look: AppLook = .standard) throws -> (FirstRunPage, FirstRunProgress, UserDefaults) {
    let defaults = try #require(UserDefaults(suiteName: UUID().uuidString))
    let progress = FirstRunProgress(defaults)
    progress.move(to: step)
    let app = Application(server: FixtureServer(), live: false)
    if look != .standard {
      var preferences = app.workspace.p
      preferences.appLook = look
      app.workspace.apply(preferences)
    }
    return (FirstRunPage(app, progress: progress, preview: true), progress, defaults)
  }

  @Test @MainActor func permissionsAreOnePageWithAReadyCheckForGrantedRows() throws {
    let (page, _, _) = try setupPage(.permissions)
    let helper = StandInPermissionCard()
    page.permissionHelper = helper
    page.showPermissionPreview(granted: ["screen-recording"], control: false)
    func shown(_ label: String) -> Bool {
      allViews(page).contains { $0.accessibilityLabel() == label && !$0.isHiddenOrHasHiddenAncestor }
    }
    #expect(shown("Screen & System Audio Recording: Allowed") || shown("Screen Recording: Allowed"))
    #expect(!shown("Notifications: Allowed"))
    #expect(allViews(page).contains { ($0 as? NSTextField)?.stringValue.contains("Drag") == true } == false)
    try pressSetup("Allow: Notifications", on: page)
    #expect(helper.requested == ["notifications"] && helper.onward == [false])
    try pressSetup("Allow all", on: page)
    #expect(helper.requested.last == "accessibility" && helper.onward.last == true)
    page.showPermissionPreview(granted: ["accessibility", "screen-recording", "notifications", "microphone"])
    #expect(!shown("Not now"))
    try pressSetup("See it work", on: page)
  }

  @Test @MainActor func aRowWaitsWhileSystemSettingsIsOpenAndAsksAgainAfterTheReturn() async throws {
    let (page, _, _) = try setupPage(.permissions)
    let helper = StandInPermissionCard()
    page.permissionHelper = helper
    page.showPermissionPreview(system: .init(majorVersion: 27, minorVersion: 2, patchVersion: 0))
    func shown(_ label: String) -> Bool {
      allViews(page).contains { view in
        (view.accessibilityLabel() == label || (view as? NSTextField)?.stringValue == label)
          && !view.isHiddenOrHasHiddenAncestor
      }
    }
    func settle() async { for _ in 0..<20 { await Task.yield(); try? await Task.sleep(for: .milliseconds(5)) } }
    let control = EnginePermissions.rows(system: .init(majorVersion: 27, minorVersion: 2, patchVersion: 0))[0].name
    try pressSetup("Allow: " + control, on: page)
    #expect(shown("Waiting for you in System Settings") && shown("Show again: " + control))
    #expect(allViews(page).filter { $0 is WorkingSign && !$0.isHiddenOrHasHiddenAncestor }.count == 1)
    try pressSetup("Show again: " + control, on: page)
    #expect(helper.requested == ["accessibility", "accessibility"])
    page.checkPermissions()
    await settle()
    #expect(shown("Show again: " + control))
    page.returnedToFox()
    await settle()
    #expect(shown("Allow: " + control) && !shown("Waiting for you in System Settings"))
    try pressSetup("Allow: Notifications", on: page)
    #expect(shown("Allow: Notifications"))
    try pressSetup("Allow: " + control, on: page)
    helper.granted = ["accessibility": "Granted"]
    page.returnedToFox()
    await settle()
    #expect(shown(control + ": Allowed") && !shown("Waiting for you in System Settings"))
  }

  @Test @MainActor func theProjectSearchIsDoneBeforeItsPageOpens() async throws {
    let (page, _, _) = try setupPage(.welcome)
    var searches = 0
    var answer: [AgentImportCandidate]?
    page.searchWork = { searches += 1; return answer.map { AgentImportScan($0) } }
    func shows(_ text: String) -> Bool { allViews(page).contains { ($0 as? NSTextField)?.stringValue == text } }
    page.move(to: .look)
    for _ in 0..<20 { await Task.yield() }
    #expect(searches == 1)
    answer = try JSONDecoder().decode([AgentImportCandidate].self, from: Data(
      #"[{"path":"/sample/trail","title":"trail","sources":["codex"],"threadCount":1,"alreadyImported":false}]"#.utf8))
    page.move(to: .agents)
    for _ in 0..<20 { await Task.yield() }
    #expect(searches == 2)
    page.move(to: .work)
    #expect(shows("1 project found") && !shows("Looking for projects…"))
    #expect(searches == 2)
  }

  @Test @MainActor func continuingWithoutPermissionsShowsNothingAsAllowed() throws {
    let (page, progress, _) = try setupPage(.permissions)
    let helper = StandInPermissionCard()
    page.permissionHelper = helper
    page.showPermissionPreview()
    try pressSetup("Not now", on: page)
    #expect(progress.step == .work && helper.left == 1)
    try pressSetup("Back", on: page)
    #expect(page.step == .permissions)
    #expect(!allViews(page).contains { $0.accessibilityLabel()?.hasSuffix(": Allowed") == true && !$0.isHiddenOrHasHiddenAncestor })
  }

  @Test(arguments: ["en", "de", "fr", "ru"]) @MainActor func continueStaysInTheSmallestWindow(_ language: String) throws {
    NativeStrings.choice = language
    defer { NativeStrings.choice = nil }
    let (page, _, _) = try setupPage(.permissions)
    let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 500, height: 530), styleMask: [.titled, .fullSizeContentView], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    defer { window.close() }
    window.contentView = page
    page.showPermissionPreview(system: .init(majorVersion: 27, minorVersion: 3, patchVersion: 1),
      superAgent: .init(on: true, available: true, untilQuit: true, here: true))
    for _ in 0..<4 { page.needsLayout = true; page.layoutSubtreeIfNeeded() }
    let go = try #require(allViews(page).compactMap { $0 as? SoftButton }.first { $0.title.hasPrefix(NativeStrings.text("Continue")) })
    let place = go.convert(go.bounds, to: nil)
    #expect(place.minY >= 8 && place.maxY <= 530)
    let hint = NativeStrings.text("It turns off when Fox closes. This computer cannot keep it on safely.")
    let label = try #require(allViews(page).compactMap { $0 as? NSTextField }.first { $0.stringValue == hint })
    let needed = NSAttributedString(string: hint, attributes: [.font: try #require(label.font)])
      .boundingRect(with: NSSize(width: label.bounds.width, height: 1000), options: .usesLineFragmentOrigin)
    #expect(needed.height <= label.bounds.height + 2)
  }

  @Test @MainActor func thePhoneActionsFitInTheSmallestWindow() throws {
    let (page, _, _) = try setupPage(.phone)
    let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 500, height: 530),
      styleMask: [.titled, .fullSizeContentView], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    defer { window.close() }
    window.contentView = page
    for _ in 0..<4 { page.needsLayout = true; page.layoutSubtreeIfNeeded() }
    for title in ["Connect a phone", "Continue"] {
      let button = try #require(allViews(page).compactMap { $0 as? SoftButton }.first { $0.title == title })
      #expect(page.bounds.contains(page.convert(button.bounds, from: button)))
    }
    let step = try #require(page.steps.firstIndex(of: .phone)) + 1
    let dots = try #require(allViews(page).first { $0.accessibilityLabel() == "\(step) / \(page.steps.count)" })
    #expect(!dots.isHiddenOrHasHiddenAncestor)
  }

  @Test @MainActor func thePhoneSheetOpensOverThisPage() throws {
    let (page, _, _) = try setupPage(.phone)
    let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 900, height: 640), styleMask: [.titled], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    defer { window.close() }
    window.contentView = page
    var opened: NSWindow?
    page.openPhone = { opened = $0 }
    try pressSetup("Connect a phone", on: page)
    #expect(opened === window)
  }

  @Test @MainActor func aPhoneThatPairedShowsOnThisPageAndContinueLeads() async throws {
    let (page, _, _) = try setupPage(.phone)
    var list = PhoneDevices([])
    page.readPhones = { list }
    func buttons() -> [SoftButton] { allViews(page).compactMap { $0 as? SoftButton } }
    #expect(buttons().first { $0.title == "Connect a phone" }?.kind == .primary)
    #expect(buttons().first { $0.title == "Continue" }?.kind == .second)
    let laptop = PhoneDevices.Device(id: "l", name: "Safari", kind: .other, connected: true)
    list = PhoneDevices([laptop, .init(id: "p", name: "Fox Native", kind: .phone, connected: true)])
    for _ in 0..<40 where page.phones.isEmpty { try await Task.sleep(for: .milliseconds(100)) }
    #expect(page.phones.map(\.id) == ["p"])
    #expect(allViews(page).contains { ($0 as? NSTextField)?.stringValue == "Your phone is connected" })
    #expect(buttons().first { $0.title == "Continue" }?.kind == .primary)
    #expect(buttons().first { $0.title == "Connect another" }?.kind == .second)
    let app = Application(server: FixtureServer(), live: false, defaults: try #require(UserDefaults(suiteName: UUID().uuidString)))
    #expect(!app.workspace.isPhone(laptop))
    app.workspace.rememberPhone(laptop)
    #expect(app.workspace.isPhone(laptop))
  }

  @Test @MainActor func fullDiskAccessAndSuperAgentModeStandBelowAllowAll() throws {
    let (page, _, _) = try setupPage(.permissions)
    let helper = StandInPermissionCard()
    page.permissionHelper = helper
    let new = OperatingSystemVersion(majorVersion: 27, minorVersion: 3, patchVersion: 0)
    page.showPermissionPreview(system: new, granted: ["accessibility", "screen-recording", "notifications", "microphone"])
    #expect(!allViews(page).contains { ($0 as? NSButton)?.title == "Allow all" && !$0.isHiddenOrHasHiddenAncestor })
    try pressSetup("Allow: Full Disk Access", on: page)
    #expect(helper.requested == ["full-disk-access"] && helper.onward == [false])
    func shown(_ text: String) -> Bool {
      allViews(page).contains { ($0 as? NSTextField)?.stringValue.contains(text) == true && !$0.isHiddenOrHasHiddenAncestor }
    }
    #expect(shown("press +, then choose Fox"))
    page.showPermissionPreview(system: new, waiting: "accessibility")
    #expect(shown("Press +, then choose Fox"))
    page.showPermissionPreview(system: .init(majorVersion: 27, minorVersion: 2, patchVersion: 0), waiting: "accessibility")
    #expect(!shown("choose Fox") && shown("Waiting for you in System Settings"))
    let toggle = try #require(allViews(page).compactMap { $0 as? SettingsSwitch }
      .first { $0.accessibilityLabel() == "Super agent mode" })
    #expect(toggle.state == .off && toggle.isEnabled)
    #expect(!shown("only in the Fox desktop app"))
  }

  @Test @MainActor func aYesFromThePageAsksNoSecondQuestion() async {
    var asked = 0, checked = 0
    var events = [[String: Any]]()
    let control = EngineComputerControl(.init(
      permissions: { checked += 1; return false }, ask: { _, _ in asked += 1; return true }, openPermissions: {},
      show: { _, _ in true }, update: { _, _ in }, hide: {}, send: { events.append($0) }))
    let ask = ComputerControlCommand(type: "checkApproval", title: nil, app: nil, ask: true, superAgent: nil, paused: nil)
    let yes = ControlYes()
    control.allowFromPage(yes)
    control.handle(ask)
    #expect(events.last?["approved"] as? Bool == true)
    #expect(asked == 0 && checked == 0)
    control.handle(ask)
    for _ in 0..<50 where events.count < 2 { await Task.yield() }
    #expect(checked == 1 && events.last?["approved"] as? Bool == false)
    control.allowFromPage(yes)
    control.handle(ask)
    for _ in 0..<50 where events.count < 3 { await Task.yield() }
    #expect(checked == 2 && events.last?["approved"] as? Bool == false)
  }

  @Test @MainActor func aYesEndsWithThePageThatHoldsIt() async {
    var checked = 0
    var events = [[String: Any]]()
    let control = EngineComputerControl(.init(
      permissions: { checked += 1; return false }, ask: { _, _ in true }, openPermissions: {},
      show: { _, _ in true }, update: { _, _ in }, hide: {}, send: { events.append($0) }))
    var yes: ControlYes? = ControlYes()
    if let yes { control.allowFromPage(yes) }
    yes = nil
    control.handle(ComputerControlCommand(type: "checkApproval", title: nil, app: nil, ask: true, superAgent: nil, paused: nil))
    for _ in 0..<50 where events.isEmpty { await Task.yield() }
    #expect(checked == 1 && events.last?["approved"] as? Bool == false)
  }

  @Test(arguments: FirstRunProgress.Step.allCases) @MainActor
  func everyControlHasASpokenNameAndTheTabKeyReachesIt(_ step: FirstRunProgress.Step) throws {
    let (page, _, _) = try setupPage(step)
    if step == .work {
      page.showImportPreview(try JSONDecoder().decode([AgentImportCandidate].self, from: Data(
        #"[{"path":"/sample/trail","title":"trail","sources":["codex"],"threadCount":1,"alreadyImported":false}]"#.utf8)))
    }
    let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 900, height: 640), styleMask: [.titled, .fullSizeContentView],
      backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    defer { window.close() }
    window.contentView = page
    page.layoutSubtreeIfNeeded()
    window.recalculateKeyViewLoop()
    let controls = allViews(page).compactMap { $0 as? NSControl }.filter {
      !($0 is NSTextField) && !($0 is NSImageView) && !($0 is NSScroller) && $0.isEnabled && !$0.isHiddenOrHasHiddenAncestor
    }
    #expect(controls.count >= 2)
    var reached = Set<ObjectIdentifier>()
    var view = controls.first as NSView?
    while let now = view, reached.insert(ObjectIdentifier(now)).inserted { view = now.nextValidKeyView }
    var missed = [String]()
    for control in controls {
      #expect(control.accessibilityLabel()?.isEmpty == false || control.accessibilityTitle()?.isEmpty == false, "\(control)")
      if !reached.contains(ObjectIdentifier(control)) { missed.append("\(type(of: control)) \(control.accessibilityLabel() ?? "")") }
    }
    #expect(missed == [])
  }

  @Test(arguments: ["en", "de", "ja"], [AppLook.standard, .terminal])
  @MainActor func textsFitInEveryLanguage(_ language: String, _ look: AppLook) throws {
    NativeStrings.choice = language
    defer { NativeStrings.choice = nil }
    for step in FirstRunProgress.Step.allCases {
      let (page, _, _) = try setupPage(step, look: look)
      page.frame.size = NSSize(width: 900, height: 640)
      if step == .permissions { page.showPermissionPreview(granted: ["accessibility"]) }
      if step == .work {
        page.showImportPreview(try JSONDecoder().decode([AgentImportCandidate].self, from: Data(
          #"[{"path":"/a","title":"a","sources":["codex"],"threadCount":1,"alreadyImported":false}]"#.utf8)))
      }
      page.layoutSubtreeIfNeeded()
      for label in allViews(page).compactMap({ $0 as? NSTextField }) where !label.isHiddenOrHasHiddenAncestor {
        let room = label.frame.width
        let needs = label.sizeThatFits(NSSize(width: room, height: .greatestFiniteMagnitude))
        #expect(needs.height <= label.frame.height + 1 && (label.maximumNumberOfLines != 1 || needs.width <= room + 1),
          "\(step) \(label.stringValue)")
      }
    }
  }

  @Test(arguments: [600.0, 640, 807, 1200]) @MainActor
  func openedListsScrollInsideTheCard(_ height: Double) throws {
    let (page, _, _) = try setupPage(.agents)
    let agents = (0..<14).map { index in
      ["instanceId": "agent\(index)", "driver": "agent\(index)", "displayName": "Agent \(index)", "enabled": index < 4,
        "installed": index < 2, "auth": ["status": index < 2 ? "authenticated" : "unauthenticated"]] as [String: Any]
    }
    page.showAgentPreview(try JSONDecoder().decode([SetupAgent].self, from: JSONSerialization.data(withJSONObject: agents)), more: true)
    let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 900, height: height), styleMask: [.titled, .fullSizeContentView],
      backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    defer { window.close() }
    window.contentView = page
    page.frame.size = NSSize(width: 900, height: height)
    for _ in 0..<6 {
      page.layoutSubtreeIfNeeded()
      RunLoop.main.run(until: .now + 0.03)
    }
    let next = try #require(allViews(page).compactMap { $0 as? SoftButton }.first { $0.title == "Continue" })
    let picture = try #require(allViews(page).first { $0 is SoftPicture })
    #expect(page.bounds.contains(next.convert(next.bounds, to: page)))
    #expect(page.bounds.contains(picture.convert(picture.bounds, to: page)))
    let list = try #require(allViews(page).compactMap { $0 as? FirstRunScroll }.first)
    #expect(list.bounds.height > 100)
  }
#endif

@Test(arguments: FirstRunProgress.Step.allCases) @MainActor
func closingTheSetupPausesItOnEveryPage(_ step: FirstRunProgress.Step) throws {
  let defaults = try #require(UserDefaults(suiteName: UUID().uuidString))
  let progress = FirstRunProgress(defaults)
  progress.move(to: step)
  let app = Application(server: FixtureServer(), live: false)
  let page = FirstRunPage(app, progress: progress, step: step, preview: true)
  let shown = page.step
  app.firstRun = page
  try pressSetup("Close setup", on: page)
  #expect(app.firstRun == nil)
  let next = FirstRunProgress(defaults)
  #expect(next.isPaused && !next.isComplete && next.step == shown)
  #expect(!next.shouldOpen(for: ShellState()))
  next.move(to: next.step)
  #expect(!next.isPaused)
}

@MainActor func allViews(_ view: NSView) -> [NSView] {
  [view] + view.subviews.flatMap(allViews)
}

@MainActor func pressSetup(_ title: String, on page: FirstRunPage) throws {
  page.frame.size = NSSize(width: 1220, height: 800)
  page.layoutSubtreeIfNeeded()
  let button = try #require(allViews(page).compactMap { $0 as? ActionButton }
    .first { ($0.title == title || $0.accessibilityLabel() == title) && !$0.isHiddenOrHasHiddenAncestor })
  button.performClick(nil)
}

@Test(.enabled(if: ProcessInfo.processInfo.environment["FOX_FIRST_PICTURES"] != nil))
@MainActor func firstRunPictures() async throws {
  let path = try #require(ProcessInfo.processInfo.environment["FOX_FIRST_PICTURES"])
  let folder = URL(filePath: path)
  try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
  let real = ProcessInfo.processInfo.environment["FOX_FIRST_REAL"] == "1"
  let directDraw = ProcessInfo.processInfo.environment["FOX_FIRST_DIRECT_DRAW"] == "1"
  let server = FixtureServer()
  let providers = try JSONDecoder().decode([Provider].self, from: Data("""
    [
      {"status":"ready","instanceId":"codex","driver":"codex","displayName":"Codex",
        "models":[{"slug":"gpt-5.4","name":"GPT-5.4","capabilities":{"optionDescriptors":[
          {"id":"reasoningEffort","label":"Reasoning","type":"select","role":"reasoning","currentValue":"medium",
            "options":[{"id":"low","label":"Low"},{"id":"medium","label":"Medium"},{"id":"high","label":"High"},
              {"id":"xhigh","label":"Extra High"},{"id":"max","label":"Max"}]},
          {"id":"ultracode","label":"Ultracode","type":"boolean","currentValue":false}]}},
          {"slug":"gpt-5.4-mini","name":"GPT-5.4 mini"}]},
      {"status":"ready","instanceId":"claudeAgent","driver":"claudeAgent","displayName":"Claude",
        "models":[{"slug":"claude-opus-4-6","name":"Claude Opus 4.6"}]},
      {"status":"ready","instanceId":"antigravity","driver":"antigravity","displayName":"Antigravity",
        "models":[{"slug":"gemini-3-pro","name":"Gemini 3 Pro"}]}
    ]
    """.utf8))
  var feed = server.shell().makeAsyncIterator()
  let fixture = try #require(try await feed.next())
  let originalProject = try #require(fixture.projects.first)
  let project = Project(id: originalProject.id, name: "trail-map", path: originalProject.path)
  let importable = try JSONDecoder().decode([AgentImportCandidate].self, from: Data(
    #"[{"path":"/sample/field-notes","title":"field-notes","sources":["claudeAgent"],"threadCount":3,"lastActiveAt":"2026-12-30T12:32:00.000Z","alreadyImported":false},{"path":"/sample/trail-map","title":"trail-map","sources":["codex"],"threadCount":8,"lastActiveAt":"2026-12-30T12:32:00.000Z","alreadyImported":false}]"#.utf8))
  #if !FOX_STORE
    func setups(ready: Bool) throws -> [SetupAgent] {
      let agents = [("claudeAgent", "Claude"), ("codex", "Codex"), ("antigravity", "Antigravity"),
        ("cursor", "Grok Build"), ("openCode", "OpenCode"), ("kiro", "Kiro"),
        ("githubCopilot", "GitHub Copilot"), ("pi", "Pi"), ("museCode", "Muse Code"), ("fx", "fx")]
      let json = agents.enumerated().map { index, agent in
        let installed = ready && index < 4
        return ["instanceId": agent.0, "driver": agent.0, "displayName": agent.1,
          "enabled": index < 4, "installed": installed,
          "auth": ["status": ready && index < 3 ? "authenticated" : "unauthenticated"]] as [String: Any]
      }
      return try JSONDecoder().decode([SetupAgent].self, from: JSONSerialization.data(withJSONObject: json))
    }
  #endif
  for mode in [Mode.light, .dark] {
    func shot(_ name: String, _ app: Application, _ view: NSView) async throws {
      let window = app.main
      window.contentView = view
      let size = NSSize(width: 1440, height: 900)
      if real {
        window.setFrame(NSRect(origin: window.frame.origin, size: size), display: false)
        window.center()
      } else {
        window.setContentSize(size)
        view.frame = NSRect(origin: .zero, size: size)
      }
      view.layoutSubtreeIfNeeded()
      let bitmap: NSBitmapImageRep
      if real {
        bitmap = try await firstRunWindowImage(window)
      } else {
        bitmap = try #require(NSBitmapImageRep(bitmapDataPlanes: nil,
          pixelsWide: 2880, pixelsHigh: 1800, bitsPerSample: 8, samplesPerPixel: 4,
          hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0))
        bitmap.size = size
        if directDraw {
          let context = try #require(NSGraphicsContext(bitmapImageRep: bitmap))
          view.displayIgnoringOpacity(view.bounds, in: context)
        } else {
          view.cacheDisplay(in: view.bounds, to: bitmap)
        }
      }
      let data = try #require(bitmap.representation(using: .png, properties: [:]))
      let output = folder.appending(path: mode.rawValue.lowercased(), directoryHint: .isDirectory)
      try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
      try data.write(to: output.appending(path: name + ".png"))
    }
    let defaults = try #require(UserDefaults(suiteName: UUID().uuidString))
    let app = Application(server: server, live: false)
    defer { app.main.close() }
    var prefs = app.workspace.p
    prefs.mode = mode
    prefs.look = .fox
    app.workspace.apply(prefs)
    #if FOX_STORE
      let storeWelcome = StoreWelcome(app.workspace.s)
      try await shot("launcher-store-link", app, storeWelcome)
      storeWelcome.method.selectedSegment = 1
      storeWelcome.change()
      try await shot("launcher-store-code", app, storeWelcome)
    #else
      let launcher = Welcome(app.workspace.s)
      launcher.appearance = app.workspace.appearance
      try await shot("launcher-welcome", app, launcher)
      launcher.starting = true
      launcher.showProgress = true
      try await shot("launcher-progress", app, launcher)
      launcher.starting = false
      launcher.pairing = true
      try await shot("launcher-pairing", app, launcher)
      launcher.pairing = false
      launcher.showLog = true
      launcher.note.stringValue = "Fox didn’t start in time."
      launcher.local.title = "Try again"
      try await shot("launcher-retry", app, launcher)
    #endif
    app.workspace.providers = providers
    app.workspace.update(ShellState(projects: [project]))
    app.workspace.scratchRoot = "/sample/scratch"
    if let chat = app.workspace.primary {
      await chat.draftBranchTask?.value
      chat.draftBranchName = "main"
      chat.refresh()
    }
    try await shot("new-chat", app, app.workspace)
    if let chat = app.workspace.primary {
      chat.showModelMenu()
      try await shot("new-chat-agent-model-menu", app, app.workspace)
      chat.modelPopover?.close()
    }
    if let chat = app.workspace.primary {
      chat.draft.files = [.init(name: "field-notes.txt", text: "Viewport results")]
      chat.refresh()
      try await shot("composer-with-attachment", app, app.workspace)
      chat.draft.files = []
      chat.refresh()
    }
    app.workspace.providers = []
    app.workspace.displayTab()
    try await shot("new-chat-no-agent", app, app.workspace)
    app.workspace.providers = providers
    app.workspace.update(ShellState())
    app.workspace.closeTabs(app.workspace.tabs.ids)
    try await shot("main-empty", app, app.workspace)
    app.workspace.newChat()
    app.workspace.primary?.draft.newChat?.projectID = "scratch"
    app.workspace.primary?.draft.newChat?.scratch = true
    app.workspace.primary?.refresh()
    try await shot("new-chat-no-project", app, app.workspace)
    if var existing = fixture.chats.first {
      app.workspace.closeTabs(app.workspace.tabs.ids)
      existing.title = "Fix the distance function"
      existing.status = .done
      existing.pendingSummary = nil
      existing.updatedAt = .now.addingTimeInterval(-14400)
      existing.model = providers.first?.models.first.map { .init(instanceId: "codex", model: $0.slug) }
      let notes = Project(id: "notes", name: "field-notes", path: "/sample/field-notes")
      app.workspace.update(ShellState(projects: [notes, project], chats: [existing]))
      app.workspace.open(existing.id)
      app.workspace.primary?.acceptChatUpdate(.snapshot(ThemePictures.comparisonChat(at: existing.updatedAt)))
      app.workspace.primary?.existingCheckout = try JSONDecoder().decode(ComposerCheckout.self,
        from: Data(#"{"branch":"main","runtimeMode":"full-access"}"#.utf8))
      app.workspace.primary?.refresh()
      app.workspace.layoutSubtreeIfNeeded()
      app.workspace.chromeChangesCount = 2
      try await shot("main-one-chat", app, app.workspace)
      app.workspace.newChat(project.id)
      app.workspace.open(existing.id)
      app.workspace.addTerminal(tab: true)
      app.workspace.open(existing.id)
      try await shot("tab-strip-three-tabs", app, app.workspace)
    }

  }
}


@MainActor private func firstRunWindowImage(_ window: NSWindow) async throws -> NSBitmapImageRep {
  let idle = Process()
  idle.executableURL = URL(filePath: "/usr/sbin/ioreg")
  idle.arguments = ["-c", "IOHIDSystem"]
  let output = Pipe()
  idle.standardOutput = output
  try idle.run()
  let bytes = output.fileHandleForReading.readDataToEndOfFile()
  let text = String(decoding: bytes, as: UTF8.self)
  let value = text.firstMatch(of: /"HIDIdleTime" = ([0-9]+)/).flatMap { UInt64($0.1) }
  try #require((value ?? 0) >= 60_000_000_000)
  try #require(!NSApp.isActive && !window.isKeyWindow)
  window.orderBack(nil)
  defer { window.orderOut(nil) }
  window.display()
  CATransaction.flush()
  try await Task.sleep(for: .milliseconds(100))
  try #require(!NSApp.isActive && !window.isKeyWindow)
  typealias CopyImage = @convention(c) (CGRect, UInt32, CGWindowID, UInt32) -> Unmanaged<CGImage>?
  let symbol = try #require(dlsym(UnsafeMutableRawPointer(bitPattern: -2), "CGWindowListCreateImage"))
  let copy = unsafeBitCast(symbol, to: CopyImage.self)
  let image = try #require(copy(.null, CGWindowListOption.optionIncludingWindow.rawValue,
    CGWindowID(window.windowNumber), CGWindowImageOption.boundsIgnoreFraming.rawValue)?.takeRetainedValue())
  return NSBitmapImageRep(cgImage: image)
}


actor DraftServerProbe: FoxServer {
  let fixture: FixtureServer
  private(set) var commands = [FoxCommand]()
  private var dropLaunchReply = false
  private var rejectLaunch = false

  init(_ fixture: FixtureServer) { self.fixture = fixture }

  func dropNextLaunchReply() { dropLaunchReply = true }
  func rejectNextWorktreeLaunch() { rejectLaunch = true }

  nonisolated func connection() -> AsyncStream<ConnectionState> { fixture.connection() }
  nonisolated func shell() -> AsyncThrowingStream<ShellState, Error> { fixture.shell() }
  nonisolated func chat(_ id: String) -> AsyncThrowingStream<ChatUpdate, Error> { fixture.chat(id) }
  func send(_ command: FoxCommand) async throws {
    commands.append(command)
    if case .firstMessage = command, rejectLaunch {
      rejectLaunch = false
      throw FoxClientError.rejected("The worktree could not be created.")
    }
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

#if !FOX_STORE
@Test(arguments: [FirstRunProgress.Step.welcome, .look]) @MainActor
func setupCanSkipFromWelcomeOrLook(_ step: FirstRunProgress.Step) throws {
  let app = Application(server: FixtureServer(), live: false)
  let defaults = try #require(UserDefaults(suiteName: UUID().uuidString))
  let progress = FirstRunProgress(defaults)
  let page = FirstRunPage(app, progress: progress, step: step)
  page.frame.size = NSSize(width: 1220, height: 800)
  page.layoutSubtreeIfNeeded()
  let skip = try #require(allViews(page).compactMap { $0 as? ActionButton }
    .first { $0.title == "Skip for now" })
  skip.performClick(nil)
  #expect(progress.isComplete)
  #expect(app.workspace.primary?.draft.newChat != nil)
}

@Test @MainActor func theCompactCardSendsTheFoxAndTwoLines() throws {
  let data = try #require(EnginePermissions.picture())
  let image = try #require(NSBitmapImageRep(data: data))
  #expect(image.pixelsWide >= 176 && image.pixelsWide == image.pixelsHigh)
  #expect(image.colorAt(x: 0, y: 0)?.alphaComponent == 0)
  let text = EnginePermissions.compactText()
  #expect(text["drag"]?.split(separator: "\n").count == 2)
  for id in ["accessibility", "full-disk-access"] {
    #expect(EnginePermissions.steps(id).values.allSatisfy { $0.split(separator: "\n").count == 2 })
  }
  #expect(Set(text.keys) == ["title", "grant", "notNow", "granted", "drag", "plus", "add", "confirm", "answer", "switch", "part", "missing", "restart"])
}
#endif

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

@Test @MainActor func firstRunLookShowsAccessiblePreviewCards() throws {
  let app = Application(server: FixtureServer(), live: false)
  let defaults = try #require(UserDefaults(suiteName: UUID().uuidString))
  let page = FirstRunPage(app, progress: FirstRunProgress(defaults), step: .look, preview: true)
  page.frame.size = NSSize(width: 1440, height: 900)
  page.layoutSubtreeIfNeeded()
  let buttons = allViews(page).compactMap { $0 as? NSButton }
  for mode in Mode.allCases {
    let card = try #require(buttons.first { $0.accessibilityLabel() == mode.rawValue })
    #expect(card.accessibilityRole() == .radioButton)
  }
  #expect(buttons.contains { $0.accessibilityLabel() == Look.fox.label })
  #expect(!allViews(page).contains { $0 is NSPopUpButton })
}

@Test @MainActor func draftUsesOneModelControlAndPlacesSetupInComposer() async throws {
  let server = FixtureServer()
  let app = Application(server: server, live: false)
  app.workspace.providers = await server.providers()
  app.workspace.newChat()
  let chat = try #require(app.workspace.primary)
  chat.frame.size = NSSize(width: 1200, height: 850)
  chat.layoutSubtreeIfNeeded()
  #expect(allViews(chat.composer).compactMap { $0 as? NSButton }
    .contains { $0.accessibilityLabel() == "Model, thinking and speed" && !$0.isHidden })
  app.workspace.providers = []
  app.workspace.displayTab()
  let empty = try #require(app.workspace.primary)
  empty.frame.size = chat.frame.size
  empty.layoutSubtreeIfNeeded()
  #expect(allViews(empty.composer).compactMap { $0 as? NSButton }
    .contains { $0.title == "Open agent settings" && !$0.isHidden })
  empty.draft.selection = nil
  empty.rememberedModel = nil
  empty.refresh()
  #expect(allViews(empty.composer).compactMap { $0 as? NSButton }
    .contains { $0.title == "Set up an agent" && !$0.isHidden })
}

@Test @MainActor func sidebarSearchKeepsMatchingProjectAndSeparatesWorkingAndSettled() throws {
  var preferences = Preferences()
  preferences.sidebarWorkingShelfEnabled = true
  let sidebar = SourceList(Style(preferences))
  let shell = ShellState(
    projects: [Project(id: "scope", name: "Map", path: "/map")],
    chats: [
      Chat(id: "a", projectID: "scope", title: "Trace villages", status: .working, updatedAt: .now),
      Chat(id: "b", projectID: "scope", title: "Draw coast", status: .done, updatedAt: .now, settledOverride: "settled"),
    ])
  sidebar.update(shell, nil)
  #expect(sidebar.entries.contains { $0.name == "Working" })
  #expect(sidebar.entries.contains { $0.name == "Settled" })
  sidebar.setSearch("villages")
  #expect(sidebar.entries.allSatisfy { $0.project == nil })
  var grouped = Preferences()
  grouped.boringSidebarEnabled = true
  sidebar.s = Style(grouped)
  sidebar.update(shell, nil)
  #expect(sidebar.entries.contains { $0.project?.id == "scope" })
  #expect(sidebar.entries.contains { $0.chat?.id == "a" })
  #expect(!sidebar.entries.contains { $0.chat?.id == "b" })
}

@Test(arguments: [ChatMessage.Role.assistant, .user]) @MainActor
func messageCopyFitsTheReservedFooter(_ role: ChatMessage.Role) throws {
  _ = NSApplication.shared
  let style = Style(Preferences())
  let row = MessageRow()
  let message = ChatMessage(id: "answer", role: role, text: "A short message", createdAt: .now)
  let height = row.bind(message, width: 920, style: style, open: false, answer: nil,
    agent: "Agent", root: nil, proposal: nil, groupCount: nil, showGroup: false,
    toggleGroup: {}, failure: nil, toggle: {}, respond: { _ in })
  if role == .user {
    #expect(row.subviews.contains { $0 is NSTextField })
  }
  let box = try #require(row.subviews.first)
  #expect(height == box.frame.maxY + (role == .user ? Measures.messageGap : 0))

  let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 920, height: height),
    styleMask: .titled, backing: .buffered, defer: false)
  window.isReleasedWhenClosed = false
  window.contentView = row
  defer { window.close() }
  let copy = try #require(row.subviews.compactMap { $0 as? ActionButton }
    .first { $0.accessibilityLabel() == (role == .user ? "Copy prompt" : "Copy answer") })
  #expect(copy.frame.minY >= height - Measures.messageGap && copy.frame.maxY <= height)
  let idleAlpha: CGFloat = NSWorkspace.shared.isVoiceOverEnabled ? 1 : 0
  #expect(copy.alphaValue == idleAlpha)
  #expect(copy.contentTintColor == style.muted)
  #expect(window.makeFirstResponder(copy))
  #expect(window.firstResponder === copy)
  #expect(copy.alphaValue == 1)
  #expect(window.makeFirstResponder(nil))
  #expect(copy.alphaValue == idleAlpha)
}

#if !FOX_STORE
  @Test func ghosttyLookImportsOnlyTerminalPaletteValues() throws {
    let look = try #require(GhosttyLook(config: """
      background = #111213
      foreground = #f0f1f2
      cursor-color = #abcdef
      palette = 4=#223344
      palette = 15=#ffffff
      palette = 16=#000000
      command = ignored
      """))
    #expect(look.background == 0x111213)
    #expect(look.foreground == 0xf0f1f2)
    #expect(look.cursor == 0xabcdef)
    #expect(look.palette == [4: 0x223344, 15: 0xffffff])
    #expect(GhosttyLook(config: "command = ignored") == nil)
  }
#endif

#if !FOX_STORE
  @Test func dictationReplacesSelectionWithoutChangingSurroundingText() {
    func place(_ words: String, _ text: String, _ start: Int, _ length: Int) -> String {
      let range = NSRange(location: start, length: length)
      var place = VoicePlace(range: range)
      return (text as NSString).replacingCharacters(in: range, with: place.words(words, in: text))
    }
    #expect(place("a map", "Draw it today", 5, 2) == "Draw a map today")
    #expect(place("map", "Draw", 4, 0) == "Draw map")
    #expect(place("map", "Draw today", 5, 0) == "Draw map today")
  }
#endif

@Test @MainActor func sidebarProjectScopeIncludesOnlyThatProject() {
  var preferences = Preferences()
  preferences.boringSidebarEnabled = true
  let sidebar = SourceList(Style(preferences))
  let projects = [
    Project(id: "one", name: "Map", path: "/map"),
    Project(id: "two", name: "Notes", path: "/notes"),
  ]
  let chats = projects.map {
    Chat(id: $0.id, projectID: $0.id, title: $0.name, status: .idle, updatedAt: .now)
  }
  sidebar.update(ShellState(projects: projects, chats: chats), nil)
  sidebar.scope = .project("two")
  #expect(sidebar.entries.compactMap(\.project?.id) == ["two"])
  #expect(sidebar.entries.compactMap(\.chat?.id) == ["two"])
  sidebar.scope = .all
  #expect(Set(sidebar.entries.compactMap(\.chat?.id)) == ["one", "two"])
}

@Test @MainActor func choosingAppearanceCardUpdatesTheVisibleSetupPage() throws {
  let app = Application(server: FixtureServer(), live: false)
  let defaults = try #require(UserDefaults(suiteName: UUID().uuidString))
  let page = FirstRunPage(app, progress: FirstRunProgress(defaults), step: .look, preview: true)
  app.firstRun = page
  app.main.contentView = page
  app.main.setContentSize(NSSize(width: 1440, height: 900))
  page.layoutSubtreeIfNeeded()
  let dark = try #require(allViews(page).compactMap { $0 as? AppearanceCard }
    .first { $0.accessibilityLabel() == "Dark" })
  dark.performClick(nil)
  #expect(app.workspace.p.mode == .dark)
  #expect(page.appearance?.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua)
}

@Test @MainActor func emptyWorkspaceShowsProjectActionsBeforeOpeningDraft() throws {
  let app = Application(server: FixtureServer(), live: false)
  let workspace = app.workspace
  workspace.update(ShellState())
  workspace.closeTabs(workspace.tabs.ids)
  workspace.scratchRoot = "/sample/scratch"
  workspace.frame.size = NSSize(width: 1440, height: 900)
  workspace.layoutSubtreeIfNeeded()
  let controls = allViews(workspace.canvas).compactMap { $0 as? ActionButton }
  #expect(controls.contains { $0.title == "Add project" && !$0.isHiddenOrHasHiddenAncestor })
  let heading = try #require(allViews(workspace.canvas).compactMap { $0 as? NSTextField }
    .first { $0.stringValue == "Add a project" && !$0.isHiddenOrHasHiddenAncestor })
  let headingFrame = workspace.canvas.convert(heading.bounds, from: heading)
  #expect(heading.alignment == .center && abs(headingFrame.midX - workspace.canvas.bounds.midX) <= 1)
  let scratch = try #require(controls.first { $0.title == "Chat without a project" && !$0.isHiddenOrHasHiddenAncestor })
  #expect(workspace.primary == nil)
  scratch.performClick(nil)
  let draft = try #require(workspace.focused)
  #expect(draft.draft.newChat != nil && draft.offersScratch)
}

@Test @MainActor func firstRunOffersClassicAsASeparatePersistentTheme() throws {
  let classic = try #require(Look(rawValue: "classic"))
  #expect(classic.label == "Classic")
  #expect(classic != .fox)
  #expect(classic.hasModes)
  #expect(try JSONDecoder().decode(Look.self, from: JSONEncoder().encode(classic)) == classic)
}

@Test @MainActor func workspaceKeepsItsSingleChatTabVisible() async throws {
  let server = FixtureServer()
  let workspace = Workspace(server, Preferences(), Tabs(), live: false)
  var shell = server.shell().makeAsyncIterator()
  let fixture = try #require(try await shell.next())
  let chat = try #require(fixture.chats.first)
  workspace.update(fixture)
  workspace.open(chat.id)
  workspace.frame = NSRect(x: 0, y: 0, width: 1440, height: 900)
  workspace.layout()
  #expect(workspace.tabs.ids.count == 1)
  #expect(!workspace.bar.isHidden)
}

#if !FOX_STORE
@Test @MainActor func importSelectionControlsThePrimaryAction() throws {
  let defaults = try #require(UserDefaults(suiteName: UUID().uuidString))
  let app = Application(server: FixtureServer(), live: false)
  defer { app.main.close() }
  let page = FirstRunPage(app, progress: FirstRunProgress(defaults), step: .work, preview: true)
  let candidates = try JSONDecoder().decode([AgentImportCandidate].self, from: Data(
    #"[{"path":"/sample/trail","title":"trail","sources":["codex"],"threadCount":1,"alreadyImported":false}]"#.utf8))
  page.showImportPreview(candidates)
  func canImport() -> Bool {
    allViews(page).compactMap { $0 as? ActionButton }
      .first { $0.title == "Import 1 project" }?.isEnabled == true
  }
  page.frame.size = NSSize(width: 1440, height: 900)
  page.layoutSubtreeIfNeeded()
  #expect(canImport())
  try pressSetup("Select none", on: page)
  #expect(!canImport())
  try pressSetup("Close list", on: page)
  try pressSetup("Choose", on: page)
  #expect(!canImport())
  try pressSetup("Select all", on: page)
  #expect(canImport())
}

@Test @MainActor func nothingIsBroughtInBeforeAChoice() throws {
  let (page, progress, _) = try setupPage(.work)
  page.showImportPreview(try JSONDecoder().decode([AgentImportCandidate].self, from: Data(
    #"[{"path":"/sample/trail","title":"trail","sources":["codex"],"threadCount":1,"alreadyImported":false}]"#.utf8)), open: false)
  #expect(allViews(page).contains { ($0 as? NSTextField)?.stringValue == "1 project found" })
  #expect(!allViews(page).contains { ($0 as? ActionButton)?.title == "Import 1 project" })
  try pressSetup("Continue", on: page)
  #expect(progress.step == .phone)
  try pressSetup("Continue", on: page)
  #expect(progress.step == .done)
}
#endif

#if !FOX_STORE
  @Test @MainActor func phoneNetworkUsesOnlyAPrivateIPv4Advertisement() {
    for local in ["10.0.0.1", "172.16.0.1", "172.31.255.1", "192.168.0.1"] {
      #expect(PhoneNetwork.isPrivate(local))
    }
    for other in ["127.0.0.1", "169.254.0.1", "172.15.0.1", "172.32.0.1", "100.64.0.1",
      "8.8.8.8", "192.168.0.999", "192..168.0.1", "192.168.0.1:80", "::1"] {
      #expect(!PhoneNetwork.isPrivate(other))
    }
  }
#endif

@Test @MainActor func groupedPlanLaunchAndComposerCompactionDispatch() async throws {
  let fixture = FixtureServer(sample: true)
  let server = DraftServerProbe(fixture)
  let workspace = Workspace(server, Preferences(), Tabs(), live: false)
  var feed = fixture.shell().makeAsyncIterator()
  let state = try #require(try await feed.next())
  workspace.providers = await fixture.providers()
  workspace.update(state)
  let project = try #require(state.projects.first)
  let group = NamedChatGroup(id: "review", name: "Review")
  workspace.newChat(project.id, group: group)
  let draft = try #require(workspace.focused)
  draft.selectComposerMode("plan")
  let choices = try #require(draft.draft.newChat)
  try await draft.sendFirstMessage(choices, text: "Plan the checks", attachments: [])
  let commands = await server.commands
  let launch = try #require(commands.compactMap { command -> FirstMessage? in
    if case .firstMessage(let plan) = command { return plan }
    return nil
  }.last)
  #expect(launch.group == group)
  #expect(launch.interactionMode == "plan")
  #expect(draft.draft.newChat == nil)
  let existing = try #require(state.chats.first)
  workspace.open(existing.id)
  let conversation = try #require(workspace.focused)
  var events = fixture.chat(existing.id).makeAsyncIterator()
  _ = try await events.next()
  conversation.replaceComposerPrompt("Send after compacting")
  conversation.compactAndSend()
  #expect(conversation.composerAvailability == .waiting)
  guard case .upsert(let compact) = try await events.next() else { Issue.record("Expected compaction"); return }
  #expect(compact.text == "/compact")
  _ = try await events.next()
  guard case .upsert(let message) = try await events.next() else { Issue.record("Expected queued prompt"); return }
  #expect(message.text == "Send after compacting")
  #expect(message.state == .queued)
  let freshView = Conversation(existing.id, Draft(Preferences()), Preferences(), server, live: false)
  freshView.draft.freshContext = true
  freshView.replaceComposerPrompt("Begin again")
  freshView.submit()
  _ = try await events.next()
  let finalCommands = await server.commands
  #expect(finalCommands.contains { command in
    if case .deliver(_, let text, _, _, let fresh, _) = command { return text == "Begin again" && fresh == true }
    return false
  })
}

@Test @MainActor func rejectedWorktreeLaunchKeepsDraftAndRetriesFromThePage() async throws {
  let fixture = FixtureServer(sample: true)
  let server = DraftServerProbe(fixture)
  await server.rejectNextWorktreeLaunch()
  let workspace = Workspace(server, Preferences(), Tabs(), live: false)
  var feed = fixture.shell().makeAsyncIterator()
  let state = try #require(try await feed.next())
  workspace.providers = await fixture.providers()
  workspace.update(state)
  workspace.newChat(state.projects.first?.id)
  let chat = try #require(workspace.focused)
  chat.draft.newChat?.worktree = true
  chat.draft.newChat?.branch = "main"
  chat.replaceComposerPrompt("Use an isolated checkout")
  await withCheckedContinuation { (result: CheckedContinuation<Void, Never>) in
    chat.edited = { [weak chat] in
      guard let chat, !chat.draft.sending, case .failed = chat.draftFeedback else { return }
      chat.edited = nil
      result.resume()
    }
    chat.submit()
  }
  #expect(chat.draftFeedbackDetail.stringValue.contains("Couldn’t prepare the folder copy."))
  #expect(chat.draft.text == "Use an isolated checkout")
  #expect(chat.draft.pendingFirstMessage == nil)
  let tab = workspace.tabs.active
  await withCheckedContinuation { (result: CheckedContinuation<Void, Never>) in
    chat.edited = { [weak chat] in
      guard let chat, chat.draft.newChat == nil, !chat.draft.sending else { return }
      chat.edited = nil
      result.resume()
    }
    chat.draftRetry.performClick(nil)
  }
  #expect(workspace.tabs.active == tab)
  let launches = await server.commands.compactMap { command -> FirstMessage? in
    if case .firstMessage(let input) = command { return input }
    return nil
  }
  #expect(launches.count == 2)
  #expect(launches[0].commandId != launches[1].commandId)
  #expect(launches.allSatisfy { $0.workspaceStrategy.type == "worktree" && $0.workspaceStrategy.baseRef == "main" })
}
