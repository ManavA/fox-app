import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

@MainActor struct ScheduleFormProbe {
  let fixture: SettingsPagesFixture
  let form: SettingsForm
  let save: () -> String?
  private let host: HostPage

  static let all = ["scheduledTaskGateScripts", "scheduledTaskCheckChoice", "scheduledTaskWhenAsleep", "scheduledTaskThreadModes", "scheduledTaskSendMode"]
  static func value(_ json: String) throws -> JSONValue { try JSONDecoder().decode(JSONValue.self, from: Data(json.utf8)) }
  static let deliveries = #"{"deliveries":[{"id":"d2","taskId":"hook","receivedAt":"2026-12-30T10:00:00Z","method":"POST","contentType":"application/json","bodyBytes":18,"outcome":"accepted","signatureVerified":true,"missingFields":[],"error":null},{"id":"d1","taskId":"hook","receivedAt":"2026-12-30T09:00:00Z","method":"POST","contentType":null,"bodyBytes":2,"outcome":"filtered","signatureVerified":false,"missingFields":["body.title"],"error":"body.action is closed"}]}"#
  static let delivery = #"{"delivery":{"id":"d2","taskId":"hook","receivedAt":"2026-12-30T10:00:00Z","method":"POST","contentType":"application/json","bodyBytes":18,"outcome":"accepted","signatureVerified":true,"missingFields":["body.title"],"error":null,"query":"place=north","headers":{"x-event":"opened","content-type":"application/json"},"body":"{\"action\":\"open\"}","bodyTruncated":true,"renderedPrompt":"Draw the legend."}}"#
  static let refs = #"{"refs":[{"name":"main","current":true,"isDefault":true},{"name":"legend","current":false},{"name":"origin/main","current":false,"isRemote":true,"remoteName":"origin"}]}"#

  static func fixture(_ look: Preferences = Preferences(), offers: [String] = all, tasks: [String] = [], changes: [String: JSONValue] = [:]) throws -> SettingsPagesFixture {
    var answers: [String: JSONValue] = [
      "environment": .object(["capabilities": .object(Dictionary(uniqueKeysWithValues: offers.map { ($0, .bool(true)) }))]),
      "scheduledTasks.listWebhookDeliveries": try value(deliveries), "scheduledTasks.getWebhookDelivery": try value(delivery),
      "vcs.listRefs": try value(refs),
    ]
    if !tasks.isEmpty { answers["scheduledTasks.subscribe"] = .object(["tasks": .array(try tasks.map(value))]) }
    let fixture = try SettingsPagesFixture(look, changes: answers.merging(changes) { $1 })
    var shell = fixture.workspace.ownShell
    let project = try #require(shell.projects.first?.id), other = try #require(shell.projects.last?.id)
    shell.chats = [
      Chat(id: "legend", projectID: project, title: "Draw the legend", status: .idle, updatedAt: .now),
      Chat(id: "scale", projectID: project, title: "Correct the scale", status: .idle, updatedAt: .now.addingTimeInterval(-60)),
      Chat(id: "helper", projectID: project, title: "Legend helper", status: .idle, updatedAt: .now, parentID: "legend"),
      Chat(id: "notes", projectID: other, title: "Legend notes", status: .idle, updatedAt: .now),
    ]
    fixture.workspace.update(shell)
    return fixture
  }

  init(_ fixture: SettingsPagesFixture, task: String? = nil, draft: ScheduleText.Example? = nil) async throws {
    self.fixture = fixture
    await fixture.open(.scheduling)
    host = fixture.settings.hostPage(try fixture.rows)
    (form, save) = try #require(fixture.settings.scheduleForm(host, task: task.map(Self.value), draft: draft))
    form.finish(save)
    form.dialog.layout()
    form.dialog.panel.contentView?.layoutSubtreeIfNeeded()
    for _ in 0..<20 { await Task.yield() }
    try await Task.sleep(for: .milliseconds(30))
  }

  init(task: String? = nil, offers: [String] = all) async throws {
    try await self.init(Self.fixture(offers: offers, tasks: task.map { [$0] } ?? []), task: task)
  }

  var views: [NSView] { form.dialog.panel.contentView.map(pageViews) ?? [] }
  func view<T: NSView>(_ label: String, _ type: T.Type = T.self, at line: SourceLocation = #_sourceLocation) throws -> T {
    try #require(found(label, type), Comment(rawValue: label), sourceLocation: line)
  }
  func found<T: NSView>(_ label: String, _ type: T.Type = NSView.self) -> T? {
    views.lazy.compactMap { $0 as? T }.first { $0.accessibilityLabel() == label && !$0.isHiddenOrHasHiddenAncestor }
  }
  var words: [String] { views.compactMap { $0 as? NSTextField }.filter { !$0.isHiddenOrHasHiddenAncestor }.map(\.stringValue) }

  func type(_ label: String, _ text: String, at line: SourceLocation = #_sourceLocation) throws {
    if let editor = found(label, NSTextView.self) { editor.string = text; return }
    let field = try view(label, NSTextField.self, at: line)
    field.stringValue = text
    field.delegate?.controlTextDidChange?(Notification(name: NSControl.textDidChangeNotification, object: field))
  }
  func choose(_ label: String, _ title: String, at line: SourceLocation = #_sourceLocation) throws {
    let choice = try view(label, NSPopUpButton.self, at: line)
    let item = try #require(choice.itemArray.first { $0.title == title || $0.attributedTitle?.string == title }, Comment(rawValue: title), sourceLocation: line)
    choice.select(item)
    (choice as? Choice)?.change()
    form.dialog.layout()
    form.dialog.panel.contentView?.layoutSubtreeIfNeeded()
  }
  func press(_ label: String, at line: SourceLocation = #_sourceLocation) async throws {
    let button = try view(label, NSButton.self, at: line)
    #expect(button.isEnabled, Comment(rawValue: label), sourceLocation: line)
    button.performClick(nil)
    for _ in 0..<20 { await Task.yield() }
    try await Task.sleep(for: .milliseconds(30))
    form.dialog.layout()
    form.dialog.panel.contentView?.layoutSubtreeIfNeeded()
  }
  func submit() async {
    form.submit()
    await form.work?.value
    await fixture.settings.hostState.write?.value
  }
  func sent(at line: SourceLocation = #_sourceLocation) async throws -> [String: JSONValue] {
    await submit()
    #expect(form.problemText.isEmpty, sourceLocation: line)
    return try #require(await fixture.host.requests("scheduledTasks.upsert").last, sourceLocation: line)
  }
}

private let hook = #"{"id":"hook","title":"Triage","prompt":"Read {{body}}","projectId":"trail-map","enabled":true,"threadId":null,"schedule":{"type":"webhook","signature":{"header":"x-sign","encoding":"base64","prefix":""},"maxDeliveryAgeMinutes":30,"dedupe":{"replayKey":"{{headers.id}}"},"filters":[{"path":"body.action","op":"in","value":["opened","reopened"]}]},"workspaceStrategy":{"type":"root"},"modelSelection":{"instanceId":"codex","model":"gpt-5.4"},"webhook":{"path":"/hooks/abc","url":null,"hasSecret":true}}"#

@Suite(.serialized) @MainActor struct ScheduleParityTests {
  private func value(_ json: String) throws -> JSONValue { try ScheduleFormProbe.value(json) }

  @Test func theListSaysThatItLoadsAndWhyItFailed() async throws {
    let fixture = try ScheduleFormProbe.fixture()
    fixture.settings.select(.scheduling)
    #expect(fixture.texts.contains("Loading scheduled tasks…"))
    let failed = try ScheduleFormProbe.fixture()
    await failed.host.failNext("scheduledTasks.subscribe")
    await failed.open(.scheduling)
    #expect(failed.texts.contains("Could not load scheduled tasks") && failed.texts.contains { $0.contains("Write failed") })
    try failed.press("Retry Could not load scheduled tasks")
    await failed.open(.scheduling)
    #expect(!failed.texts.contains("Could not load scheduled tasks") && failed.texts.contains("Nightly dependency check"))
  }

  @Test func aRefusedSaveKeepsTheEditorAndItsText() async throws {
    let form = try await ScheduleFormProbe()
    try form.type("Name", "News")
    try form.type("Prompt", "Write down what is new.")
    await form.fixture.host.failNext("scheduledTasks.upsert")
    await form.submit()
    #expect(!form.form.saved && form.form.problemText == "Not saved: Write failed")
    #expect(form.form.showsProblem, "A long form scrolls to its problem.")
    #expect(try form.view("Prompt", NSTextView.self).string == "Write down what is new.")
    let sent = try await form.sent()
    #expect(form.form.saved && sent["title"] == .string("News"))
    #expect(await form.fixture.host.requests("scheduledTasks.upsert").count == 2)
  }

  @Test func aTaskThatIsGoneIsNotMadeAgain() async throws {
    let form = try await ScheduleFormProbe(task: hook)
    await form.fixture.host.failNext("scheduledTasks.upsert")
    await form.submit()
    let sent = try #require(await form.fixture.host.requests("scheduledTasks.upsert").last)
    #expect(sent["id"] == .string("hook") && sent["requireExisting"] == .bool(true))
    #expect(!form.form.saved && form.form.problemText == "Not saved: Write failed")
  }

  @Test func aModelThatIsNotOfferedStays() async throws {
    let task = #"{"id":"n","title":"News","prompt":"Read","projectId":"trail-map","enabled":true,"schedule":{"type":"fixed_time","timeOfDay":"09:00"},"workspaceStrategy":{"type":"root"},"modelSelection":{"instanceId":"codex","model":"hidden-one","options":[{"id":"effort","value":"high"}]}}"#
    let form = try await ScheduleFormProbe(task: task)
    #expect(try form.view("Model", NSPopUpButton.self).titleOfSelectedItem == "Codex · hidden-one")
    try form.type("Name", "News again")
    #expect(try await form.sent()["modelSelection"] == value(task)["modelSelection"])
    try form.choose("Model", "Codex · GPT-5.4")
    #expect(try await form.sent()["modelSelection"] == value(#"{"instanceId":"codex","model":"gpt-5.4"}"#))
  }

  @Test func onlyWhatThePersonChangedIsSaved() async throws {
    let old = #"{"id":"n","title":"News","prompt":"Read","projectId":"trail-map","enabled":true,"threadId":null,"schedule":{"type":"fixed_time","timeOfDay":"09:00"},"workspaceStrategy":{"type":"root"},"gateScript":"make old","modelSelection":{"instanceId":"codex","model":"gpt-5.4"}}"#
    let live = #"{"id":"n","title":"News","prompt":"Read all","projectId":"trail-map","enabled":false,"threadId":"scale","threadMode":"continue","schedule":{"type":"fixed_time","timeOfDay":"10:00","weekdays":[1]},"workspaceStrategy":{"type":"worktree","baseRef":"legend"},"gateScript":"make new","modelSelection":{"instanceId":"claude","model":"claude-sonnet"}}"#
    let form = try await ScheduleFormProbe(ScheduleFormProbe.fixture(tasks: [live]), task: old)
    try form.type("Name", "Good news")
    var sent = try await form.sent()
    #expect(sent["title"] == .string("Good news") && sent["prompt"] == .string("Read all") && sent["enabled"] == .bool(false))
    for key in ["schedule", "workspaceStrategy", "modelSelection", "threadId", "threadMode"] { #expect(try sent[key] == value(live)[key], "\(key)") }
    #expect(sent["gateScript"] == nil && sent["unbindThread"] == nil)
    try form.view("Time", NSDatePicker.self).dateValue = #require(Calendar.current.date(bySettingHour: 11, minute: 0, second: 0, of: .now))
    sent = try await form.sent()
    #expect(try sent["schedule"] == value(#"{"type":"fixed_time","timeOfDay":"11:00","weekdays":[1]}"#))
  }

  @Test func anIntervalKeepsItsSeconds() async throws {
    let task = #"{"id":"n","title":"News","prompt":"Read","projectId":"trail-map","enabled":true,"schedule":{"type":"interval","everyMs":90000},"workspaceStrategy":{"type":"root"}}"#
    let form = try await ScheduleFormProbe(task: task)
    #expect(try form.view("Number", NSTextField.self).stringValue == "1.5")
    try form.type("Name", "Good news")
    #expect(try await form.sent()["schedule"]?["everyMs"] == .number(90_000))
    try form.type("Number", "2,5")
    #expect(try await form.sent()["schedule"]?["everyMs"] == .number(150_000))
    try form.type("Number", "0.5")
    #expect(form.save() == "Enter a number, from one minute up to one year.")
    #expect(ScheduleText.timing(try value(task)["schedule"] ?? .null).contains("30"))
  }

  @Test func aTaskWhoseMomentHasPassedCanBeCorrected() async throws {
    let task = #"{"id":"n","title":"News","prompt":"Read","projectId":"trail-map","enabled":false,"schedule":{"type":"once","runAt":"2020-01-01T09:00:00.000Z"},"workspaceStrategy":{"type":"root"}}"#
    let form = try await ScheduleFormProbe(task: task)
    #expect(form.words.contains("This time has passed."))
    try form.type("Name", "Good news")
    #expect(try await form.sent()["schedule"] == value(task)["schedule"])
    let moment = try form.view("Date and time", NSDatePicker.self)
    moment.dateValue = Date(timeIntervalSince1970: 4_070_941_200)
    _ = moment.target?.perform(moment.action)
    #expect(form.words.contains("This task is paused. Turn it on in the list."))
  }

  @Test func aLongTimeLineWraps() async throws {
    NativeStrings.choice = "de"
    defer { NativeStrings.choice = nil }
    let task = #"{"id":"n","title":"News","prompt":"Read","projectId":"trail-map","enabled":true,"schedule":{"type":"fixed_time","timeOfDay":"09:00"},"workspaceStrategy":{"type":"root"}}"#
    let far = TimeZone.current.secondsFromGMT() == 50_400 ? "Pacific/Marquesas" : "Pacific/Kiritimati"
    var look = Preferences()
    look.appLook = .terminal
    let fixture = try ScheduleFormProbe.fixture(look, changes: ["scheduledTasks.subscribe": .object(["tasks": .array([value(task)]), "timeZone": .string(far)])])
    let form = try await ScheduleFormProbe(fixture, task: task)
    let time = try #require(form.views.compactMap { $0 as? ScheduleTime }.first)
    func check() throws {
      form.form.dialog.layout()
      form.form.dialog.panel.contentView?.layoutSubtreeIfNeeded()
      let needed = ceil(time.next.sizeThatFits(NSSize(width: time.next.frame.width, height: .greatestFiniteMagnitude)).height)
      #expect(time.next.frame.height >= needed && time.next.frame.maxY <= time.bounds.height)
      #expect(time.bounds.height + 22 <= (time.superview?.bounds.height ?? 0) + 0.5)
    }
    try check()
    #expect(time.next.frame.height > 25)
    time.kind.selectItem(at: 1)
    time.kind.change()
    try check()
    #expect(time.next.frame.height < 25)
  }

  @Test func theTimeZoneOfTheComputerIsNamed() async throws {
    let task = #"{"id":"n","title":"News","prompt":"Read","projectId":"trail-map","enabled":true,"schedule":{"type":"fixed_time","timeOfDay":"09:00"},"workspaceStrategy":{"type":"root"}}"#
    let far = TimeZone.current.secondsFromGMT() == 50_400 ? "Etc/UTC" : "Pacific/Kiritimati"
    let fixture = try ScheduleFormProbe.fixture(changes: ["scheduledTasks.subscribe": .object(["tasks": .array([value(task)]), "timeZone": .string(far)])])
    let form = try await ScheduleFormProbe(fixture, task: task)
    var calendar = Calendar.current
    calendar.timeZone = try #require(TimeZone(identifier: far))
    let next = try #require(ScheduleText.next(try value(task)["schedule"] ?? .null, after: .now, calendar: calendar))
    #expect(form.words.contains { $0.contains(ScheduleText.day(next)) && $0.contains("The time above is in ") })
    #expect(fixture.texts.contains { $0.hasPrefix("Daily at 09:00 (") })
    let near = try ScheduleFormProbe.fixture(changes: ["scheduledTasks.subscribe": .object(["tasks": .array([value(task)]), "timeZone": .string(TimeZone.current.identifier)])])
    await near.open(.scheduling)
    #expect(near.texts.contains { $0.hasPrefix("Daily at 09:00 · ") })
  }

  @Test func theEmptyPageSaysHowARunWorks() async throws {
    let fixture = try SettingsPagesFixture(changes: ["scheduledTasks.subscribe": .object(["tasks": .array([])])])
    await fixture.open(.scheduling)
    for words in ["How a run works", "On schedule", "The task starts at its time as long as the computer is running.",
      "In its workspace", "A project folder or a fresh folder copy, with the model you chose.",
      "As a chat", "It lands in the sidebar as a chat, like any other run."] { #expect(fixture.texts.contains(words), "\(words)") }
  }

  @Test func theEditorSavesEveryField() async throws {
    let form = try await ScheduleFormProbe()
    #expect(form.save() == "Add a title, prompt, project, and model.")
    let projects = try form.view("Project", NSPopUpButton.self), models = try form.view("Model", NSPopUpButton.self)
    let project = form.fixture.workspace.ownShell.projects[projects.numberOfItems - 1]
    try form.type("Name", "  News  ")
    try form.type("Prompt", "Write down what is new.")
    try form.choose("Project", projects.itemTitles.last ?? "")
    try form.choose("Model", models.itemTitles.last ?? "")
    try form.choose("Workspace", "Use the project folder")
    try form.choose("Schedule", "Every")
    try form.type("Number", "3")
    let sent = try await form.sent()
    #expect(sent["title"] == .string("News") && sent["prompt"] == .string("Write down what is new."))
    #expect(sent["projectId"] == .string(project.id) && sent["id"] == nil && sent["enabled"] == .bool(true))
    #expect(sent["workspaceStrategy"] == .object(["type": .string("root")]))
    #expect(sent["schedule"] == .object(["type": .string("interval"), "everyMs": .number(10_800_000)]))
    #expect(sent["modelSelection"]?["model"]?.string.map { models.itemTitles.last?.contains($0) == true || !$0.isEmpty } == true)
  }

  @Test func schedulingDistinguishesAnEmptyProjectAndAnUnavailableComputer() async throws {
    let fixture = try ScheduleFormProbe.fixture(tasks: [
      #"{"id":"nightly","title":"Nightly dependency check","projectId":"trail-map","enabled":true,"schedule":{"type":"fixed_time","timeOfDay":"09:00"}}"#
    ])
    await fixture.open(.scheduling)
    let projects = fixture.workspace.ownShell.projects
    let empty = try #require(projects.first { $0.id != "trail-map" })
    let rows = try fixture.rows
    let filter = try #require(pageViews(rows).compactMap { $0 as? Choice }
      .first { $0.accessibilityLabel() == "Project" })
    filter.selectItem(withTitle: empty.name)
    filter.change()
    #expect(fixture.texts.contains("No tasks in this project"))
    #expect(!fixture.texts.contains("Nightly dependency check"))
    fixture.settings.sourceControl.environment = "removed"
    fixture.settings.redrawHostPage()
    #expect(fixture.texts.contains("Unavailable selection"))
    #expect(!fixture.texts.contains("No tasks in this project"))
  }

  @Test func aNewTaskKeepsItsDraftWhenSwitchingComputers() async throws {
    let fixture = try ScheduleFormProbe.fixture()
    await fixture.open(.scheduling)
    let here = fixture.settings.hostPage(try fixture.rows)
    let first = try #require(here.target)
    let desk = ProjectSettingsTestHost(configuration: ["environment": .object([:])])
    let project = Project(id: "harbour", name: "harbour", path: "/sample/harbour")
    let target = Settings.SourceTarget(id: "desk", label: "Desk", shell: ShellState(projects: [project]),
      host: desk, server: desk, permissions: first.permissions)
    fixture.settings.hostState.configs["desk"] = fixture.settings.hostState.configs[first.id]
    let host = HostPage(page: fixture.settings, rows: here.rows, scope: here.scope, target: first, environments: [first, target])
    let (form, save) = try #require(fixture.settings.scheduleForm(host, task: nil, draft: nil))
    form.finish(save)
    let content = try #require(form.dialog.panel.contentView)
    let name = try #require(pageViews(content).compactMap { $0 as? NSTextField }.first { $0.accessibilityLabel() == "Name" })
    let prompt = try #require(pageViews(content).compactMap { $0 as? NSTextView }.first { $0.accessibilityLabel() == "Prompt" })
    name.stringValue = "Check notes"
    prompt.string = "Read the map."
    let runsOn = try #require(pageViews(content).compactMap { $0 as? Choice }.first { $0.accessibilityLabel() == "Runs on" })
    let time = try #require(pageViews(content).compactMap { $0 as? ScheduleTime }.first)
    time.kind.selectItem(at: 1)
    time.kind.change()
    time.count.stringValue = "0"
    runsOn.selectItem(withTitle: "Desk")
    runsOn.change()
    #expect(runsOn.titleOfSelectedItem != "Desk")
    #expect(!form.problemText.isEmpty)
    fixture.settings.hostState.answers[HostQuery("server.getConfig").key("desk")] = .object([
      "managedPolicy": .object(["limits": .object(["webhookTasks": .bool(false)])]),
    ])
    time.kind.selectItem(at: 3)
    time.kind.change()
    runsOn.selectItem(withTitle: "Desk")
    runsOn.change()
    #expect(runsOn.titleOfSelectedItem != "Desk")
    #expect(form.problemText == "Webhooks are unavailable on this computer.")
    time.kind.selectItem(at: 1)
    time.kind.change()
    time.count.stringValue = "2"
    runsOn.selectItem(withTitle: "Desk")
    runsOn.change()
    #expect(form.dialog.panel.contentView === content)
    form.submit()
    await form.work?.value
    let sent = try #require(await desk.requests("scheduledTasks.upsert").last)
    #expect(sent["title"] == .string("Check notes") && sent["prompt"] == .string("Read the map."))
    #expect(sent["projectId"] == .string("harbour"))
    #expect(await fixture.host.requests("scheduledTasks.upsert").isEmpty)
  }

  @Test func aNewTaskGoesToTheChosenComputer() async throws {
    let fixture = try ScheduleFormProbe.fixture()
    await fixture.open(.scheduling)
    let here = fixture.settings.hostPage(try fixture.rows), first = try #require(here.target)
    let desk = ProjectSettingsTestHost(configuration: ["environment": .object([:])])
    let project = Project(id: "harbour", name: "harbour", path: "/sample/harbour")
    let target = Settings.SourceTarget(id: "desk", label: "Desk", shell: ShellState(projects: [project]), host: desk, server: desk, permissions: first.permissions)
    fixture.settings.hostState.configs["desk"] = fixture.settings.hostState.configs[first.id]
    let host = HostPage(page: fixture.settings, rows: here.rows, scope: here.scope, target: target, environments: [first, target])
    let (form, save) = try #require(fixture.settings.scheduleForm(host, task: nil, draft: ScheduleText.examples[0]))
    form.finish(save)
    form.submit()
    await form.work?.value
    await fixture.settings.hostState.write?.value
    #expect(await desk.requests("scheduledTasks.upsert").last?["projectId"] == .string("harbour"))
    #expect(await fixture.host.requests("scheduledTasks.upsert").isEmpty)
  }

  // MARK: Workspace

  @Test func aFolderCopyStartsFromTheChosenBranch() async throws {
    let form = try await ScheduleFormProbe()
    try form.type("Name", "News")
    try form.type("Prompt", "Write down what is new.")
    try form.choose("Workspace", "Use the project folder")
    #expect(form.found("Base branch") == nil)
    try form.choose("Workspace", "Create a new folder copy")
    for _ in 0..<50 where (form.found("Base branch", NSButton.self)?.title ?? "") != "main" { try await Task.sleep(for: .milliseconds(5)) }
    #expect(form.found("Base branch", NSButton.self)?.title == "main")
    var sent = try await form.sent()
    #expect(sent["workspaceStrategy"] == .object(["type": .string("worktree"), "baseRef": .string("main"), "startFromOrigin": .bool(true)]))
    let folder = try #require(form.views.compactMap { $0 as? ScheduleFolder }.first)
    let picker = folder.branchPicker()
    _ = picker.view
    #expect(picker.visibleTitles == ["main", "legend"])
    picker.search("leg")
    picker.chooseHighlighted()
    folder.startsFromRemote = false
    sent = try await form.sent()
    #expect(sent["workspaceStrategy"] == .object(["type": .string("worktree"), "baseRef": .string("legend"), "startFromOrigin": .bool(false)]))
  }

  @Test func aNewTaskStaysOutOfTheProjectFolder() async throws {
    for draft in [nil, ScheduleText.examples[0]] {
      let form = try await ScheduleFormProbe(ScheduleFormProbe.fixture(), draft: draft)
      #expect(try form.view("Workspace", NSPopUpButton.self).indexOfSelectedItem == 1)
      if draft == nil {
        try form.type("Name", "News")
        try form.type("Prompt", "Write down what is new.")
      }
      let sent = try await form.sent()
      #expect(sent["workspaceStrategy"] == .object(["type": .string("worktree"), "baseRef": .string("main"), "startFromOrigin": .bool(true)]))
    }
    for place in [#","workspaceStrategy":{"type":"root"}"#, ""] {
      let saved = try await ScheduleFormProbe(task: #"{"id":"n","title":"News","prompt":"Read","projectId":"trail-map","schedule":{"type":"fixed_time","timeOfDay":"09:00"}"# + place + "}")
      #expect(try saved.view("Workspace", NSPopUpButton.self).indexOfSelectedItem == 0)
      let sent = try await saved.sent()
      #expect(sent["workspaceStrategy"] == .object(["type": .string("root")]))
    }
  }

  @Test func aProjectWithoutGitRunsInItsFolder() async throws {
    let plain = try value(#"{"refs":[],"isRepo":false}"#)
    let form = try await ScheduleFormProbe(ScheduleFormProbe.fixture(changes: ["vcs.listRefs": plain]), draft: ScheduleText.examples[0])
    let place = try form.view("Workspace", NSPopUpButton.self)
    #expect(place.indexOfSelectedItem == 0 && place.item(at: 1)?.isEnabled == false && place.item(at: 2)?.isEnabled == true)
    #expect(form.words.contains("This project has no Git repository") && form.found("Base branch") == nil)
    let sent = try await form.sent()
    #expect(sent["workspaceStrategy"] == .object(["type": .string("root")]))

    let holder = try ScheduleFormProbe.fixture(changes: ["vcs.listRefs": plain,
      "workspace.listFolders": value(#"{"folders":[{"name":"app","path":"/sample/trail-map/app","state":"git"}]}"#)])
    let several = try await ScheduleFormProbe(holder, draft: ScheduleText.examples[0])
    #expect(try several.view("Workspace", NSPopUpButton.self).indexOfSelectedItem == 1, "A folder that holds repositories can be copied.")
    #expect(!several.words.contains("This project has no Git repository"))

    let unknown = try ScheduleFormProbe.fixture(changes: ["vcs.listRefs": plain])
    await unknown.host.failNext("workspace.listFolders")
    let open = try await ScheduleFormProbe(unknown, draft: ScheduleText.examples[0])
    #expect(try open.view("Workspace", NSPopUpButton.self).item(at: 1)?.isEnabled == true, "No answer is no reason.")
  }

  @Test func aSavedTaskSaysThatItCannotMakeItsCopy() async throws {
    let task = #"{"id":"n","title":"News","prompt":"Read","projectId":"trail-map","enabled":true,"schedule":{"type":"fixed_time","timeOfDay":"09:00"},"workspaceStrategy":{"type":"worktree","baseRef":"main"},"lastRunStatus":"failed","lastRunError":"ERROR"}"#
    let form = try await ScheduleFormProbe(ScheduleFormProbe.fixture(changes: ["vcs.listRefs": value(#"{"refs":[],"isRepo":false}"#)]), task: task)
    #expect(try form.view("Workspace", NSPopUpButton.self).indexOfSelectedItem == 1, "The saved choice stays in view.")
    #expect(form.words.contains("This project has no Git repository, so the task cannot make a folder copy. It runs in the project folder."))
    #expect(form.found("Base branch") == nil)
    for (error, words) in [
      (#"Project \"trail-map\" (/sample/trail-map) is not a Git repository."#, "No folder copy was made: this project has no Git repository."),
      (#"Base ref \"legend\" does not resolve to a commit in project \"trail-map\" (/sample/trail-map)."#, "No folder copy was made: the branch legend is missing."),
      ("The agent stopped.", "The agent stopped."),
    ] {
      let list = try ScheduleFormProbe.fixture(tasks: [task.replacingOccurrences(of: "ERROR", with: error)])
      await list.open(.scheduling)
      #expect(list.texts.contains { $0.contains(words) }, "\(words)")
    }
  }

  @Test func theFolderCopyComesBackInAProjectWithGit() async throws {
    let folder = ScheduleFolder(try value(#"{"type":"worktree","startFromOrigin":true}"#), kept: false, style: Style(Preferences())) {
      ScheduleFolder.Source(refs: [], copies: $0 != "/plain")
    }
    func settle() async throws { try await Task.sleep(for: .milliseconds(30)) }
    folder.show(.copy, in: "/plain")
    try await settle()
    #expect(folder.place == .project && !folder.canCopy)
    folder.show(folder.place, in: "/git")
    try await settle()
    #expect(folder.place == .copy && folder.canCopy)
    folder.show(.project, in: "/git")
    folder.show(folder.place, in: "/plain")
    try await settle()
    folder.show(folder.place, in: "/git")
    try await settle()
    #expect(folder.place == .project, "A choice of the person stays.")
  }

  @Test func aTaskCanUseAnotherFolder() async throws {
    let form = try await ScheduleFormProbe()
    try form.type("Name", "News")
    try form.type("Prompt", "Write down what is new.")
    try form.choose("Workspace", "Use another folder")
    #expect(form.save() == "Enter the path of the folder to run in.")
    try form.type("Folder path", " /sample/copies/legend ")
    let sent = try await form.sent()
    #expect(sent["workspaceStrategy"] == .object(["type": .string("existing_worktree"), "worktreePath": .string("/sample/copies/legend")]))
    let saved = try await ScheduleFormProbe(task: #"{"id":"n","title":"News","prompt":"Read","projectId":"trail-map","schedule":{"type":"fixed_time","timeOfDay":"09:00"},"workspaceStrategy":{"type":"existing_worktree","worktreePath":"/sample/copies/legend"}}"#)
    #expect(try saved.view("Folder path", NSTextField.self).stringValue == "/sample/copies/legend")
  }

  // MARK: Destination

  @Test func aTaskSendsIntoAChatThatASearchFound() async throws {
    let form = try await ScheduleFormProbe()
    try form.type("Name", "News")
    try form.type("Prompt", "Write down what is new.")
    #expect(form.found("Destination") == nil, "It stands under Advanced.")
    try await form.press("Advanced")
    #expect(form.found("Destination chat") == nil)
    try form.choose("Destination", "One chat, continuing the conversation")
    #expect(try form.view("Destination chat", NSButton.self).title == "Started by the first run")
    var sent = try await form.sent()
    #expect(sent["threadMode"] == .string("continue") && sent["threadId"] == .null)
    let goal = try #require(form.views.compactMap { $0 as? ScheduleDestination }.first)
    #expect(try await goal.rows("").map(\.title) == ["Draw the legend", "Correct the scale"])
    let found = try await goal.rows("LEGEND")
    #expect(found.map(\.id) == ["legend"])
    goal.pick(try #require(found.first))
    form.form.dialog.layout()
    #expect(try form.view("Destination chat", NSButton.self).title == "Draw the legend")
    #expect(try !form.view("Model", NSPopUpButton.self).isEnabled, "The chat keeps its own model.")
    #expect(form.words.contains("Deleting the chat also deletes this task."))
    try form.choose("Delivery", "Steer or start")
    sent = try await form.sent()
    #expect(sent["threadId"] == .string("legend") && sent["threadMode"] == .string("continue") && sent["sendMode"] == .string("auto"))
    try form.choose("Destination", "New chat each run")
    #expect(try form.view("Model", NSPopUpButton.self).isEnabled)
    sent = try await form.sent()
    #expect(sent["threadId"] == .null && sent["threadMode"] == .string("new_thread"))
  }

  @Test func anOlderSettledChatIsFoundOnTheServer() async throws {
    let older = #"{"matches":[],"snapshotSequence":4,"threads":[{"id":"old","projectId":"trail-map","title":"Legend of last year"},{"id":"far","projectId":"elsewhere","title":"Legend far away"}]}"#
    let form = try await ScheduleFormProbe(ScheduleFormProbe.fixture(changes: ["orchestration.searchThreads": value(older)]))
    try await form.press("Advanced")
    let goal = try #require(form.views.compactMap { $0 as? ScheduleDestination }.first)
    #expect(try await goal.rows("legend").map(\.id) == ["legend", "old"])
    let asked = try #require(await form.fixture.host.requests("orchestration.searchThreads").last)
    #expect(asked["titlesOnly"] == .bool(true) && asked["query"] == .string("legend"))
  }

  @Test func leavingAChatTellsTheServerAndAnotherProjectLeavesItToo() async throws {
    let task = #"{"id":"n","title":"News","prompt":"Read","projectId":"trail-map","threadId":"scale","threadMode":"fresh_session","schedule":{"type":"fixed_time","timeOfDay":"09:00"},"workspaceStrategy":{"type":"root"}}"#
    let form = try await ScheduleFormProbe(task: task)
    #expect(try form.view("Destination chat", NSButton.self).title == "Correct the scale", "A choice that differs stays in view.")
    #expect(form.found("Delivery") == nil)
    var sent = try await form.sent()
    #expect(sent["threadId"] == .string("scale") && sent["unbindThread"] == nil)
    let projects = try form.view("Project", NSPopUpButton.self)
    let first = projects.titleOfSelectedItem ?? ""
    try form.choose("Project", projects.itemTitles.first { $0 != first } ?? "")
    sent = try await form.sent()
    #expect(sent["threadId"] == .null && sent["unbindThread"] == .bool(true) && sent["threadMode"] == .string("fresh_session"))
    #expect(sent["workspaceStrategy"]?["type"] == .string("worktree"), "A new chat stays out of the shared folder.")
    try form.choose("Project", first)
    sent = try await form.sent()
    #expect(sent["threadId"] == .string("scale") && sent["workspaceStrategy"]?["type"] == .string("root"))
  }

  @Test func anOlderServerHasNoDestination() async throws {
    let form = try await ScheduleFormProbe(offers: [])
    #expect(form.found("Advanced") == nil && form.found("Destination") == nil)
    try form.type("Name", "News")
    try form.type("Prompt", "Read")
    let sent = try await form.sent()
    #expect(sent["threadMode"] == nil && sent["threadId"] == nil && sent["sendMode"] == nil)
  }

  @Test func aTaskThatLeavesItsChatStaysOutOfTheProjectFolder() async throws {
    let task = #"{"id":"n","title":"News","prompt":"Read","projectId":"trail-map","enabled":true,"threadId":"scale","threadMode":"continue","schedule":{"type":"fixed_time","timeOfDay":"09:00"},"workspaceStrategy":{"type":"root"}}"#
    let form = try await ScheduleFormProbe(task: task)
    try form.choose("Destination", "New chat each run")
    #expect(try form.view("Workspace", NSPopUpButton.self).indexOfSelectedItem == 1)
    let sent = try await form.sent()
    #expect(sent["workspaceStrategy"] == .object(["type": .string("worktree"), "baseRef": .string("main"), "startFromOrigin": .bool(true)]))
    #expect(sent["threadId"] == .null && sent["unbindThread"] == .bool(true))
  }

  @Test func everyBranchCanBeTheBase() async throws {
    var asked = [Int]()
    let answer = try await ScheduleFolder.answer { cursor in
      asked.append(cursor)
      return .object(["isRepo": .bool(true), "refs": .array((cursor..<min(cursor + 200, 450)).map { .object(["name": .string("b\($0)"), "current": .bool(false)]) }),
        "nextCursor": cursor + 200 < 450 ? .number(Double(cursor + 200)) : .null])
    }
    #expect(asked == [0, 200, 400] && answer.refs.count == 450 && answer.isRepo == true)
  }

  // MARK: Webhook

  @Test func aWebhookIsOneMoreWayToStart() async throws {
    let form = try await ScheduleFormProbe()
    try form.type("Name", "Triage")
    try form.choose("Schedule", "On webhook")
    #expect(try form.view("Prompt", NSTextView.self).string == "Handle this webhook:\n{{body}}")
    #expect(form.found("Time") == nil && form.found("Check before the run") == nil && form.found("Skip requests older than") == nil)
    #expect(form.words.contains("The URL appears after you save."))
    let sent = try await form.sent()
    #expect(sent["schedule"] == .object(["type": .string("webhook"), "signature": .null, "maxDeliveryAgeMinutes": .null, "dedupe": .object([:]), "filters": .array([])]))
  }

  @Test func theDetailsOfAWebhookStandUnderAdvanced() async throws {
    let form = try await ScheduleFormProbe()
    try form.type("Name", "Triage")
    try form.choose("Schedule", "On webhook")
    try await form.press("Advanced")
    try form.type("Skip requests older than", "0")
    #expect(form.save() == "Enter whole minutes from 1 to 1440, or leave it blank.")
    try form.type("Skip requests older than", "30")
    try form.type("Duplicate request key", "id")
    #expect(form.save() == "Duplicate request key must contain a valid request placeholder.")
    try form.type("Duplicate request key", "{{headers.delivery-id}}")
    try form.type("Coalesce key", "{{body.id")
    #expect(form.save() == "Coalesce key must contain a valid request placeholder.")
    try form.type("Coalesce key", "{{body.id}}-{{request}}")
    try form.type("Coalesce window", "5")
    #expect(form.save() == "Coalesce window must be whole seconds from 10 to 3600.")
    try form.type("Coalesce window", "60")
    try await form.press("Add filter")
    #expect(form.save() == "Filter 1 needs a path under body, headers or query, and a value.")
    try form.type("Filter 1 path", "body.action")
    try form.choose("Filter 1 test", "is one of")
    #expect(form.save() == "Filter 1 needs a path under body, headers or query, and at least one value.")
    try form.type("Filter 1 value", "opened, reopened")
    #expect(form.found("Secret") == nil)
    try await form.press("Require signature")
    #expect(try form.view("Header", NSTextField.self).stringValue == "x-hub-signature-256")
    #expect(form.save() == "Enter the signature header and secret.")
    try form.type("Prefix", "v1=")
    try form.choose("Encoding", "base64")
    try form.type("Secret", "sample")
    #expect(try form.view("Secret", NSTextField.self) is NSSecureTextField)
    let sent = try await form.sent()
    #expect(try sent["schedule"] == value(#"{"type":"webhook","signature":{"header":"x-hub-signature-256","encoding":"base64","prefix":"v1=","secret":"sample"},"maxDeliveryAgeMinutes":30,"dedupe":{"replayKey":"{{headers.delivery-id}}","coalesceKey":"{{body.id}}-{{request}}","coalesceWindowSeconds":60},"filters":[{"path":"body.action","op":"in","value":["opened","reopened"]}]}"#))
  }

  @Test func anEditOfAnotherFieldLeavesTheWebhookAsItIs() async throws {
    let form = try await ScheduleFormProbe(task: hook)
    #expect(try form.view("Filter 1 value", NSTextField.self).stringValue == "opened, reopened")
    #expect(try form.view("Secret", NSTextField.self).stringValue.isEmpty && form.view("Skip requests older than", NSTextField.self).stringValue == "30")
    try form.type("Name", "Triage again")
    var sent = try await form.sent()
    #expect(try sent["schedule"] == value(#"{"type":"webhook","signature":{"header":"x-sign","encoding":"base64","prefix":""},"maxDeliveryAgeMinutes":30}"#))
    try await form.press("Remove filter 1")
    try form.type("Duplicate request key", "")
    sent = try await form.sent()
    #expect(sent["schedule"]?["filters"] == .array([]) && sent["schedule"]?["dedupe"] == .object([:]))
  }

  @Test func theAddressCanBeCopiedAndReplaced() async throws {
    let form = try await ScheduleFormProbe(ScheduleFormProbe.fixture(tasks: [hook], changes: [
      "scheduledTasks.rotateWebhookToken": value(#"{"task":{"webhook":{"path":"/hooks/new","url":"https://hooks.example/new","hasSecret":true}}}"#)]), task: hook)
    let address = try #require(form.views.compactMap { $0 as? WebhookAddressRow }.first)
    #expect(WebhookAddressRow.place(try value(#"{"path":"/hooks/abc","url":null}"#), base: "http://127.0.0.1:3773").note == "Only this computer can call this address. Link Fox Connect for a public URL.")
    #expect(WebhookAddressRow.place(try value(#"{"path":"/hooks/abc","url":null}"#), base: "https://desk.example:3773/app").address == "https://desk.example:3773/hooks/abc")
    let none = WebhookAddressRow.place(try value(#"{"path":"/hooks/abc","url":null}"#), base: nil)
    #expect(none.address == "/hooks/abc" && !none.copyable)
    await address.rotate()
    #expect(try form.view("Webhook URL", NSTextField.self).stringValue == "https://hooks.example/new")
    #expect(await form.fixture.host.requests("scheduledTasks.rotateWebhookToken").last == ["id": .string("hook")])
    let board = NSPasteboard(name: .init("fox-test-\(UUID().uuidString)"))
    address.pasteboard = board
    try await form.press("Copy webhook URL")
    #expect(board.string(forType: .string) == "https://hooks.example/new")
  }

  @Test func aReplacedAddressIsInTheNextEditorToo() async throws {
    let fixture = try ScheduleFormProbe.fixture(tasks: [hook], changes: [
      "scheduledTasks.rotateWebhookToken": value(#"{"task":{"id":"hook","webhook":{"path":"/hooks/new","url":null,"hasSecret":true}}}"#)])
    let form = try await ScheduleFormProbe(fixture, task: hook)
    await form.views.compactMap { $0 as? WebhookAddressRow }.first?.rotate()
    let page = fixture.settings.hostPage(try fixture.rows)
    let task = try #require(page.answer("scheduledTasks.subscribe")?["tasks"]?.elements.first)
    #expect(task["webhook"]?["path"] == .string("/hooks/new") && task["title"] == .string("Triage"))
  }

  @Test func theRequestsOfAWebhookCanBeRead() async throws {
    let fixture = try ScheduleFormProbe.fixture(tasks: [hook])
    await fixture.open(.scheduling)
    let labels = fixture.views(NSButton.self).compactMap { $0.accessibilityLabel() }
    #expect(labels.contains("Deliveries Triage") && labels.contains("Edit Triage") && !labels.contains("Run now Triage"))
    let list = WebhookDeliveries("hook", host: fixture.host, style: fixture.workspace.s)
    await list.load()
    #expect(list.rows.map(\.title) == ["Ran", "Filtered"])
    #expect(list.rows[1].detail.contains("body.action is closed") && list.rows[1].detail.contains("1 empty placeholder"))
    await list.show("d2")
    let text = list.reader.string
    for words in ["Signature verified", "Prompt sent to the agent\nDraw the legend.", "Empty placeholders: body.title",
      "Headers\ncontent-type: application/json\nx-event: opened", "Query\nplace=north", "Body (truncated)\n{\"action\":\"open\"}"] {
      #expect(text.contains(words), "\(words)")
    }
    #expect(await fixture.host.requests("scheduledTasks.getWebhookDelivery").last?["acceptAnyOutcome"] == .bool(true))
    list.back()
    #expect(list.reader.isHiddenOrHasHiddenAncestor)
    await fixture.host.failNext("scheduledTasks.listWebhookDeliveries")
    await list.load()
    #expect(list.note.stringValue == "Write failed")
  }
}
