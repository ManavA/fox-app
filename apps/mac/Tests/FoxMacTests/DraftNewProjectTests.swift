import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

private let trail = Project(id: "trail", name: "trail-map", path: "/sample/trail-map")
private let bakery = Project(id: "bakery", name: "Bakery", path: "/sample/projects/bakery")

@MainActor private final class Computer {
  var asked: [(String, String?)] = []
  var failure: String?
  var commitError: String?
  var canChange = true
  var port: NewProjectPort {
    .init(place: { ("/Users/sam/projects", self.canChange) }, create: { name, folder in
      self.asked.append((name, folder))
      if let failure = self.failure { throw FoxClientError.rejected(failure) }
      return (bakery, self.commitError)
    })
  }
}

@MainActor private func stage(_ projects: [Project] = [trail], computer: Computer) throws -> (Workspace, Conversation) {
  let workspace = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
  workspace.frame = NSRect(x: 0, y: 0, width: 900, height: 700)
  workspace.scratchRoot = "/sample/no-project"
  workspace.update(.init(projects: projects))
  workspace.newChat(projects.first?.id)
  workspace.layoutSubtreeIfNeeded()
  let chat = try #require(workspace.focused)
  chat.draftProjectPort = computer.port
  return (workspace, chat)
}

@MainActor private func form(_ chat: Conversation) throws -> DraftNewProject {
  try #require(chat.draftFloatingMenu?.controller as? DraftNewProject)
}

@MainActor private func settle(_ done: () -> Bool) async throws {
  for _ in 0..<200 where !done() { try await Task.sleep(for: .milliseconds(5)) }
  #expect(done())
}

@Test @MainActor func thePinAndTheComputerOfTheLitProjectCanBeRead() throws {
  for mode in [Mode.light, .dark] {
    var preferences = Preferences()
    preferences.mode = mode
    let style = Style(preferences)
    let picker = DraftProjectPicker(style, rows: ["Mac", "Studio"].map {
      .init(id: $0, title: $0, path: "/sample/" + $0, computer: $0, pinned: false)
    }, selected: "Mac", select: { _ in }, pin: { _ in nil }, create: { _ in }, open: {}, scratch: nil)
    picker.search("")
    func inks(_ row: Int) throws -> [NSColor?] {
      let mark = try #require(picker.marks[row])
      return [mark.pin.contentTintColor, mark.computer?.textColor]
    }
    #expect(try inks(0) == [style.overlayChosenInk, style.overlayChosenInk])
    #expect(try inks(1) == [style.overlayMuted, style.overlayMuted])
    _ = picker.control(picker.query, textView: NSTextView(), doCommandBy: #selector(NSResponder.moveDown(_:)))
    #expect(try inks(0) == [style.overlayMuted, style.overlayMuted])
    #expect(try inks(1) == [style.overlayChosenInk, style.overlayChosenInk])
  }
}

@Test @MainActor func theProjectMenuEndsWithNewOpenAndWithout() {
  var made: [String] = []
  var opened = 0
  let picker = DraftProjectPicker(Style(Preferences()), rows: [
    .init(id: "trail", title: "trail-map", path: "/sample/trail-map", computer: "Mac", pinned: false)
  ], selected: "trail", select: { _ in }, pin: { _ in nil }, create: { made.append($0) }, open: { opened += 1 }, scratch: {})
  picker.search("")
  #expect(picker.actionTitles == ["New project…", "Open a folder…", "Start without a project"])
  picker.action(0)?.invoke()
  picker.action(1)?.invoke()
  picker.search("Bakery")
  #expect(picker.actionTitles == ["New project “Bakery”"])
  picker.chooseFirst()
  #expect(made == ["", "Bakery"] && opened == 1)
  picker.search("trail")
  #expect(picker.actionTitles.isEmpty)
  picker.search("a/b")
  #expect(picker.actionTitles.isEmpty)
}

@Test @MainActor func aNewProjectKeepsTheMessageAndTheModel() async throws {
  let computer = Computer()
  let (workspace, chat) = try stage(computer: computer)
  defer { withExtendedLifetime(workspace) {} }
  let model = FoxModel(instanceId: "codex", model: "gpt-5.4", options: [.init("effort", .choice("high"))])
  chat.replaceComposerPrompt("Plan the opening day")
  chat.draft.selection = model
  chat.showNewProject(named: "Bakery")
  let form = try form(chat)
  try await settle { form.place.folder != nil }
  #expect(form.field.stringValue == "Bakery" && form.placeLine.stringValue == "in ~/projects on This computer" && !form.change.isHidden)
  await form.submit()?.value
  #expect(computer.asked.map(\.0) == ["Bakery"] && computer.asked.first?.1 == nil)
  #expect(chat.draft.newChat?.projectID == "bakery" && chat.draftFloatingMenu == nil)
  #expect(chat.draft.text == "Plan the opening day" && chat.draft.selection == model)
}

@Test @MainActor func aRefusedNameStaysInTheFieldWithItsReason() async throws {
  let computer = Computer()
  computer.failure = "There is already a folder named bakery here."
  let (workspace, chat) = try stage(computer: computer)
  chat.showNewProject(named: "Bakery")
  let form = try form(chat)
  try await settle { form.place.folder != nil }
  await form.submit()?.value
  #expect(form.problem.stringValue == computer.failure && !form.problem.isHidden && form.field.stringValue == "Bakery")
  #expect(form.problem.frame.minY >= form.field.frame.maxY && form.placeLine.frame.minY >= form.problem.frame.maxY)
  #expect(chat.draft.newChat?.projectID == "trail" && workspace.shell.projects.map(\.id) == ["trail"])
  for name in ["a/b", "..", "!!"] {
    form.field.stringValue = name
    #expect(form.submit() == nil)
    #expect(form.problem.stringValue == "A name needs a letter or a number, and no slash.")
  }
  #expect(computer.asked.count == 1)
}

@Test @MainActor func escapeGoesBackToTheMenuAndKeepsTheName() async throws {
  let (workspace, chat) = try stage(computer: Computer())
  defer { withExtendedLifetime(workspace) {} }
  chat.showDraftProjects()
  let picker = try #require(chat.draftFloatingMenu?.controller as? DraftProjectPicker)
  picker.search("Bakery")
  picker.chooseFirst()
  let form = try form(chat)
  #expect(form.field.stringValue == "Bakery")
  let text = NSTextView()
  #expect(form.control(form.field, textView: text, doCommandBy: #selector(NSResponder.cancelOperation(_:))))
  #expect(chat.draftFloatingMenu?.controller is DraftProjectPicker)
  #expect(chat.newProject.name == "Bakery")
}

@Test @MainActor func anotherFolderIsUsedAndAnOldComputerOffersNone() async throws {
  let computer = Computer()
  let (workspace, chat) = try stage(computer: computer)
  defer { withExtendedLifetime(workspace) {} }
  chat.newProject.folder = "/Users/sam/work"
  chat.showNewProject(named: "Bakery")
  var form = try form(chat)
  try await settle { form.place.folder != nil }
  #expect(form.placeLine.stringValue == "in ~/work on This computer")
  await form.submit()?.value
  #expect(computer.asked.first?.1 == "/Users/sam/work")
  computer.canChange = false
  chat.showNewProject(named: "Second")
  form = try #require(chat.draftFloatingMenu?.controller as? DraftNewProject)
  try await settle { form.placeLine.stringValue == "in ~/projects on This computer" }
  #expect(form.change.isHidden)
}

@Test @MainActor func thePlaceLineNamesAnotherComputer() {
  let place = DraftNewProject.Place(folder: "/Users/sam/projects", computer: "Studio")
  #expect(place.text == "in ~/projects on Studio")
}

@Test @MainActor func newProjectFromSearchUsesTheOpenNewChatOrStartsOne() throws {
  let computer = Computer()
  let (workspace, chat) = try stage(computer: computer)
  chat.replaceComposerPrompt("Plan the opening day")
  workspace.startNewProject()
  #expect(workspace.focused === chat && chat.draftFloatingMenu?.controller is DraftNewProject)
}

@Test @MainActor func withoutProjectsTheFieldOpensOnThePage() async throws {
  let (workspace, chat) = try stage([], computer: Computer())
  chat.draftStart.create.invoke()
  let form = try form(chat)
  try await settle { form.place.folder != nil }
  form.field.stringValue = "Bakery"
  await form.submit()?.value
  workspace.layoutSubtreeIfNeeded()
  #expect(chat.draft.newChat?.projectID == "bakery" && chat.draftStart.isHidden && !chat.composer.isHidden)
}

@Test @MainActor func aNewFolderRejectsNamesThatCannotBeUsedOnAConnectedComputer() {
  for name in ["Plan: June", "a?b", "CON.txt", "a.", "a/b", "a\\b"] {
    #expect(DraftNewProject.fault(in: name) != nil, "\(name)")
  }
  #expect(DraftNewProject.fault(in: "夏の計画") == nil)
  #expect(DraftNewProject.fault(in: "June plans") == nil)
}

@Test(.enabled(if: ProcessInfo.processInfo.environment["FOX_FOLDER_PICTURES"] != nil))
@MainActor func projectFolderPictures() async throws {
  let output = URL(filePath: try #require(ProcessInfo.processInfo.environment["FOX_FOLDER_PICTURES"]))
  try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
  for (name, mode, width, height) in [
    ("light", Mode.light, 680.0, 440.0), ("dark", Mode.dark, 680.0, 440.0), ("small", Mode.light, 370.0, 265.0),
  ] {
    var preferences = Preferences()
    preferences.mode = mode
    let style = Style(preferences)
    let host = Surface(frame: NSRect(x: 0, y: 0, width: width, height: height))
    host.paint(style.canvas, 0)
    let frame = NSWindow(contentRect: host.bounds, styleMask: [.borderless], backing: .buffered, defer: true)
    frame.contentView = host
    let actions = DraftProjectDialogActions(root: { "/sample/Projects" }, create: { _ in (trail, nil) },
      clone: { _, _, _ in trail }, pick: { _, _ in }, makeFolder: { _, _, _ in (trail, nil) },
      lastFolderPlace: "/sample/Projects")
    let dialog = DraftProjectDialog(style: style, actions: actions, root: "/sample/Projects",
      machines: [.init(label: "This Mac", actions: actions, local: true)])
    host.addSubview(dialog)
    dialog.frame = host.bounds
    for (view, step, value) in [
      ("choose", DraftProjectDialog.Step.start, ""),
      ("new", .newProject, "June plans"),
      ("place", .folderPlace, "/sample/Projects/"),
    ] {
      dialog.open(step, input: value)
      try OverlayPictures.save(try OverlayPictures.picture(host), to: output.appending(path: "\(view)-\(name).png"))
    }
    dialog.removeFromSuperview()
    var oldActions = actions
    oldActions.folderSettings = { ("/sample/Projects", false) }
    let oldDialog = DraftProjectDialog(style: style, actions: oldActions)
    host.addSubview(oldDialog)
    oldDialog.frame = host.bounds
    oldDialog.open(.newProject, input: "June plans")
    try await settle { oldDialog.statusText == "Update Fox on This Mac to create a folder." }
    try OverlayPictures.save(try OverlayPictures.picture(host), to: output.appending(path: "old-\(name).png"))
    withExtendedLifetime(frame) {}
  }
}

@Test @MainActor func changingComputersKeepsTheGitChoice() async throws {
  var gitChoices = [Bool]()
  let actions = DraftProjectDialogActions(root: { "/sample/Projects" }, create: { _ in (trail, nil) },
    clone: { _, _, _ in trail }, pick: { _, _ in }, makeFolder: { _, _, startsGit in
      gitChoices.append(startsGit)
      return (trail, nil)
    })
  let dialog = DraftProjectDialog(style: Style(Preferences()), actions: actions, root: "/sample/Projects",
    machines: [.init(label: "This Mac", actions: actions, local: true), .init(label: "Studio", actions: actions)])
  dialog.open(.newProject, input: "June plans")
  for _ in 0..<2 {
    _ = dialog.control(dialog.field, textView: NSTextView(), doCommandBy: #selector(NSResponder.moveDown(_:)))
  }
  _ = dialog.control(dialog.field, textView: NSTextView(), doCommandBy: #selector(NSResponder.insertNewline(_:)))
  await dialog.selectMachine(1)?.value
  await dialog.runPrimary()?.value
  #expect(gitChoices == [false])
}

@Test @MainActor func literalFolderNamesKeepEmojiAndEnforceTheWireLimit() {
  for name in ["a/b", "..", "a\u{85}b", String(repeating: "a", count: 201)] {
    #expect(!ProjectFolder.validName(name))
  }
  for name in [".plans", "🧑‍💻", String(repeating: "a", count: 200)] {
    #expect(ProjectFolder.validName(name), "\(name)")
  }
}

@Test @MainActor func anOldComputerHidesTheGitChoice() async throws {
  let actions = DraftProjectDialogActions(root: { throw FoxClientError.unknownRequest },
    create: { _ in (trail, nil) }, clone: { _, _, _ in trail }, pick: { _, _ in },
    makeFolder: { _, _, _ in (trail, nil) })
  let dialog = DraftProjectDialog(style: Style(Preferences()), actions: actions)
  dialog.open(.newProject, input: "Plans")
  try await settle { !dialog.statusText.isEmpty }
  #expect(!dialog.rowTitles.contains(NativeStrings.text("Start Git")))
  #expect(dialog.runPrimary() == nil)

  var configured = actions
  configured.folderSettings = { ("/sample/Projects", false) }
  let old = DraftProjectDialog(style: Style(Preferences()), actions: configured)
  old.open(.newProject, input: "Plans")
  try await settle { old.statusText == "Update Fox on This Mac to create a folder." }
  #expect(!old.rowTitles.contains(NativeStrings.text("Start Git")))
  #expect(old.runPrimary() == nil)
}

@Test @MainActor func oneCreateRunsAtATimeAndTheDialogCanRecover() async throws {
  for (failure, message) in [
    (FoxClientError.projectFolder(reason: "no-parent", message: ""), "The place for /sample/Projects/Plans on This Mac no longer exists."),
    (.projectFolder(reason: "failed", message: ""), "Fox couldn’t create /sample/Projects/Plans on This Mac."),
    (.disconnected, "This Mac is disconnected."),
  ] {
    var attempts = 0
    var picked = [String]()
    var dismissed = false
    let actions = DraftProjectDialogActions(root: { "/sample/Projects" }, create: { _ in (trail, nil) },
      clone: { _, _, _ in trail }, pick: { project, _ in picked.append(project.id) },
      makeFolder: { _, _, _ in
        attempts += 1
        if attempts == 1 { throw failure }
        return (trail, nil)
      })
    let dialog = DraftProjectDialog(style: Style(Preferences()), actions: actions, root: "/sample/Projects")
    dialog.dismiss = { dismissed = true }
    dialog.open(.newProject, input: "Plans")
    let first = try #require(dialog.runPrimary())
    #expect(dialog.runPrimary() == nil)
    await first.value
    #expect(attempts == 1)
    #expect(dialog.statusText == message)
    #expect(dialog.field.stringValue == "Plans")
    #expect(picked.isEmpty && !dismissed)
    let retry = try #require(dialog.runPrimary())
    await retry.value
    #expect(attempts == 2)
    #expect(picked == [trail.id] && dismissed)
  }
}

@Test @MainActor func aChosenDefaultPlaceThatVanishesReportsTheMissingFolder() async throws {
  let root = "/sample/Projects"
  var requested = [String?]()
  let actions = DraftProjectDialogActions(root: { root }, create: { _ in (trail, nil) },
    clone: { _, _, _ in trail }, pick: { _, _ in },
    makeFolder: { _, parent, _ in
      requested.append(parent)
      if parent == root { throw FoxClientError.projectFolder(reason: "no-parent", message: "") }
      return (trail, nil)
    })
  let dialog = DraftProjectDialog(style: Style(Preferences()), actions: actions, root: root)
  dialog.open(.newProject, input: "Plans")
  let automatic = try #require(dialog.runPrimary())
  await automatic.value
  #expect(requested == [nil])

  dialog.open(.folderPlace, input: root + "/")
  _ = dialog.control(dialog.field, textView: NSTextView(), doCommandBy: #selector(NSResponder.insertNewline(_:)))
  #expect(dialog.step == .newProject)
  dialog.field.stringValue = "Plans"
  let explicit = try #require(dialog.runPrimary())
  await explicit.value
  #expect(requested == [nil, root])
  #expect(dialog.statusText == "The place for /sample/Projects/Plans on This Mac no longer exists.")
}

@Test @MainActor func aRelativeProjectFolderUsesTheSelectedProject() async throws {
  let root = "/sample/Projects"
  var requested = [String?]()
  let actions = DraftProjectDialogActions(root: { root }, create: { _ in (trail, nil) },
    clone: { _, _, _ in trail }, pick: { _, _ in },
    activeProjectPath: "/sample/Projects/active",
    makeFolder: { _, parent, _ in requested.append(parent); return (trail, nil) })
  let dialog = DraftProjectDialog(style: Style(Preferences()), actions: actions, root: root)
  dialog.open(.folderPlace, input: "./child")
  _ = dialog.control(dialog.field, textView: NSTextView(), doCommandBy: #selector(NSResponder.insertNewline(_:)))
  #expect(dialog.step == .newProject)
  dialog.field.stringValue = "Plans"
  await dialog.runPrimary()?.value
  #expect(requested == ["/sample/Projects/active/child"])
}

@Test @MainActor func aFolderOnlyPickerDoesNotOfferAClone() {
  let actions = DraftProjectDialogActions(root: { nil }, create: { _ in (trail, nil) },
    clone: { _, _, _ in trail }, pick: { _, _ in }, folderOnly: true)
  let dialog = DraftProjectDialog(style: Style(Preferences()), actions: actions)
  dialog.open(.start, input: "https://example.com/sample/repo.git")
  _ = dialog.control(dialog.field, textView: NSTextView(), doCommandBy: #selector(NSResponder.insertNewline(_:)))
  #expect(dialog.step == .start)
}

@Test @MainActor func aMacFolderChoiceClosesWhenTheComputerChanges() async throws {
  var completion: ((String) -> Void)?
  var remotePaths = [String]()
  let local = DraftProjectDialogActions(root: { nil }, create: { _ in (trail, nil) },
    clone: { _, _, _ in trail }, pick: { _, _ in }, chooseFolder: { _, done in completion = done }, add: { _ in trail })
  let remote = DraftProjectDialogActions(root: { nil }, create: { _ in (trail, nil) },
    clone: { _, _, _ in trail }, pick: { _, _ in }, add: { path in remotePaths.append(path); return trail })
  let dialog = DraftProjectDialog(style: Style(Preferences()), actions: local,
    machines: [.init(label: "This Mac", actions: local, local: true), .init(label: "Remote", actions: remote)])
  _ = dialog.control(dialog.field, textView: NSTextView(), doCommandBy: #selector(NSResponder.insertNewline(_:)))
  let pick = try #require(completion)
  await dialog.selectMachine(1)?.value
  await dialog.selectMachine(0)?.value
  pick("/sample/local-folder")
  #expect(dialog.field.isEditable)
  #expect(remotePaths.isEmpty)
}

@Test @MainActor func addingAProjectKeepsTheSelectedComputer() throws {
  let app = Application(server: FixtureServer(), live: true)
  defer { app.main.close() }
  let workspace = app.workspace
  workspace.permissions = ["orchestration:read"]
  let base = URL(string: "http://127.0.0.1:9")!
  let destination = Destination(base: base, environmentID: "peer", local: false)
  let peer = FoxMac.Computer(destination, name: "Peer")
  peer.facts.connected = true
  peer.facts.permissions = ["orchestration:operate"]
  peer.attach(try RemoteServer(base: base, credential: .bearer("fixture"),
    model: .init(instanceId: "codex", model: "fixture")))
  app.computers = [peer]
  var failure: String?
  workspace.showProjectPanel(failed: { failure = $0 })
  #expect(workspace.projectPanel == nil)
  #expect(failure == "This device may only read here.")
}
