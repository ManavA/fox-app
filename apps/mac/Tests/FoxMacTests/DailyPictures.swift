import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

@Suite(.serialized, .enabled(if: ProcessInfo.processInfo.environment["FOX_SEVEN_PICTURES"] != nil)) @MainActor struct DailyPictures {
  static let language = ProcessInfo.processInfo.environment["FOX_TOUR_LANGUAGE"]

  static func save(_ view: NSView, _ name: String) throws {
    let folder = URL(filePath: try #require(ProcessInfo.processInfo.environment["FOX_SEVEN_PICTURES"]))
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    let size = view.bounds.size
    let image = try #require(NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(size.width * 2), pixelsHigh: Int(size.height * 2),
      bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 32))
    image.size = size
    view.cacheDisplay(in: view.bounds, to: image)
    try #require(image.representation(using: .png, properties: [:])).write(to: folder.appending(path: name + "-" + (language ?? "en") + ".png"))
  }

  static func stage(_ mode: Mode, _ size: NSSize, _ server: any FoxServer) throws -> Application {
    let app = Application(server: server, live: false)
    app.main.setContentSize(size)
    var look = Preferences()
    look.mode = mode
    look.language = language
    app.workspace.apply(look)
    app.workspace.connected = true
    app.workspace.workspaceCapabilities = try JSONDecoder().decode(WorkspaceCapabilities.self, from: Data(
      #"{"queueJoin":true,"savedPrompts":true,"scheduledTaskWhenAsleep":true,"scheduledTaskCheckChoice":true}"#.utf8))
    app.workspace.update(ShellState(projects: [Project(id: "p", name: "trail-map", path: "/sample/trail-map")],
      chats: [Chat(id: "a", projectID: "p", title: "New map", status: .idle, updatedAt: .now)]))
    app.workspace.open("a")
    return app
  }

  @Test func queue() throws {
    NativeStrings.choice = Self.language
    defer { NativeStrings.choice = nil }
    for (mode, tone, width) in [(Mode.light, "light", 1100.0), (.dark, "dark", 1100), (.light, "small", 700)] {
      func row(_ id: String, _ text: String, _ place: Int, held: String? = nil, joined: Bool = false) -> ChatMessage {
        var row = ChatMessage(id: id, role: .user, text: text, createdAt: .now, runID: "r" + id, state: .queued)
        row.queue = QueuedTurn(place: place, held: held != nil, heldReason: held, joined: joined, joinKey: "m")
        return row
      }
      let app = try Self.stage(mode, NSSize(width: width, height: 520), AnswerServer())
      let chat = try #require(app.workspace.focused)
      chat.acceptChatUpdate(.snapshot([row("a", "Update the labels in the legend. Then add a test for it.", 1, held: "stopped", joined: true),
        row("b", "Write down which label is used where.", 2), row("c", "Run the checks.", 3)]))
      app.workspace.layoutSubtreeIfNeeded()
      try Self.save(app.workspace, "queue-summary-" + tone)
      try #require(lookViews(chat.queueList).compactMap { $0 as? ActionButton }
        .first { $0.accessibilityLabel() == NativeStrings.text("Show queued messages") }).performClick(nil)
      try #require(chat.queueList.subviews.compactMap { $0 as? QueueRow }.first { $0.quiet }).point(true)
      app.workspace.layoutSubtreeIfNeeded()
      try Self.save(app.workspace, "queue-" + tone)
    }
  }
}

extension DailyPictures {
  private static func dialog(_ form: SettingsForm, _ name: String) throws {
    form.dialog.layout()
    let view = try #require(form.dialog.panel.contentView)
    view.layoutSubtreeIfNeeded()
    try save(view, name)
  }

  @Test func schedule() async throws {
    NativeStrings.choice = Self.language
    defer { NativeStrings.choice = nil }
    for (mode, tone) in [(Mode.light, "light"), (.dark, "dark")] {
      var look = Preferences()
      look.mode = mode
      look.language = Self.language
      let offers: JSONValue = .object(["capabilities": .object(["scheduledTaskGateScripts": .bool(true), "scheduledTaskCheckChoice": .bool(true), "scheduledTaskWhenAsleep": .bool(true)])])
      let fixture = try SettingsPagesFixture(look, changes: ["environment": offers])
      await fixture.open(.scheduling)
      try Self.save(fixture.settings, "tasks-" + tone)
      let host = try fixture.settings.hostPage(fixture.rows)
      let task = try JSONDecoder().decode(JSONValue.self, from: Data(#"{"id":"n","title":"News of the day","prompt":"Write down what is new.","gateScript":"git fetch && git log HEAD..@{u} --oneline","gateWhen":"changed","schedule":{"type":"fixed_time","timeOfDay":"09:00"},"whenAsleep":"run_once"}"#.utf8))
      let (form, save) = try #require(fixture.settings.scheduleForm(host, task: task, draft: nil))
      form.finish(save)
      let options = try #require((form.dialog.panel.contentView.map(lookViews) ?? []).compactMap { $0 as? ScheduleOptions }.first)
      options.run = { _ in .object(["outcome": .string("passed"), "output": .string("3f2a Add the legend\n91bc Correct the scale")]) }
      await options.tryNow(project: "p", thread: nil, strategy: nil)
      try Self.dialog(form, "task-" + tone)
      let rows = [("started", 1, nil, "c"), ("nothing_to_do", 4, nil, nil), ("check_failed", 1, "git: not found", nil), ("ran_late", 3, nil, nil)] as [(String, Int, String?, String?)]
      let entries = rows.enumerated().map { index, row in
        JSONValue.object(["kind": .string(row.0), "count": .number(Double(row.1)), "detail": row.2.map(JSONValue.string) ?? .null, "threadId": row.3.map(JSONValue.string) ?? .null,
          "lastAt": .string(ISO8601DateFormatter().string(from: .now.addingTimeInterval(Double(-3600 * (index + 1)))))])
      }
      let history = SettingsForm(fixture.workspace.s, title: NativeStrings.text("History") + " · News of the day", verb: "Done", language: Self.language)
      let list = ScheduleHistoryList(ScheduleHistory.lines(entries), style: fixture.workspace.s) { _ in }
      history.block(list, height: list.tall(history.dialog.contentWidth))
      history.finish { nil }
      try Self.dialog(history, "history-" + tone)
    }
  }

  @Test func prompts() async throws {
    NativeStrings.choice = Self.language
    defer { NativeStrings.choice = nil }
    for (mode, tone, width) in [(Mode.light, "light", 1100.0), (.dark, "dark", 1100), (.light, "small", 700)] {
      let server = PromptServer([SavedPrompt(place: .project, name: "review-file", text: "Review {file} for {what to look for}."),
        SavedPrompt(place: .shared, name: "pull-request", text: "Write the text of the pull request. Name each change once, and say how you checked it."),
        SavedPrompt(place: .all, name: "release-notes", text: "Write the notes of this release.")])
      let app = try Self.stage(mode, NSSize(width: width, height: 560), server)
      app.workspace.permissions = ["orchestration:operate"]
      let chat = try #require(app.workspace.focused)
      chat.editor.string = "/"
      chat.editor.setSelectedRange(NSRange(location: 1, length: 0))
      chat.editor.didChangeText()
      try await soon("prompts") { chat.suggestions.values.contains { $0.hasPrefix("prompt:") } }
      app.workspace.layoutSubtreeIfNeeded()
      try Self.save(app.workspace, "slash-" + tone)
      guard width > 800 else { continue }
      let prompts = try #require(chat.savedPrompts)
      let save = SavePromptForm(chat.s, prompts, text: "Write all of it again, with {tone}.", project: "trail-map") { _ in }
      save.name.stringValue = "Release notes"
      save.place?.selectItem(at: 1)
      save.controlTextDidChange(Notification(name: NSControl.textDidChangeNotification))
      await save.save()
      try Self.dialog(save.form, "save-" + tone)
      let fill = PromptBlanksForm(chat.s, (await server.prompts)[0]) { _ in }
      fill.form.finish { nil }
      try Self.dialog(fill.form, "fill-" + tone)
      let form = SettingsForm(chat.s, title: "Saved prompts", verb: "Done")
      form.second = ("Save this message", {})
      let list = PromptList(chat.s, prompts, use: { _ in }, edit: { _ in })
      await list.load()
      form.block(list, height: list.wanted)
      form.finish { nil }
      try Self.dialog(form, "list-" + tone)
    }
  }
}

extension DailyPictures {
  @Test func commanderCard() async throws {
    NativeStrings.choice = Self.language
    defer { NativeStrings.choice = nil }
    for (mode, tone, size) in [(Mode.light, "light", NSSize(width: 1203, height: 800)), (.dark, "dark", NSSize(width: 1203, height: 800)), (.light, "small", NSSize(width: 760, height: 600))] {
      var look = Preferences()
      look.mode = mode
      look.language = Self.language
      let plans = SamplePlans([SamplePlans.plan(title: "Bring new prices into the shop")])
      let (app, tour, _) = try TourPlanTests.stage(plans, size: size, look: look)
      let card = try #require(tour.cards.first { $0.id == "commander" })
      for step in 0..<4 {
        if step == 3 { await plans.replace([SamplePlans.plan("on", title: "Bring new prices into the shop", approved: 1)]) }
        tour.open(card, at: step)
        try await soon("the step") {
          app.workspace.layoutSubtreeIfNeeded()
          tour.guide?.tick()
          return tour.guide?.ringFrame != nil && (step < 3 || tour.planTarget(.planOn)?.accessibilityLabel() == NativeStrings.text("Turn off"))
        }
        for _ in 0..<2 { tour.guide?.tick(); app.workspace.layoutSubtreeIfNeeded() }
        try Self.save(app.workspace, "commander-\(tone)-\(step + 1)")
      }
      tour.openList()
      let page = try #require(tour.page)
      page.layoutSubtreeIfNeeded()
      try Self.save(page, "cards-" + tone)
    }
  }
}

extension DailyPictures {
  @Test func smallParts() async throws {
    NativeStrings.choice = Self.language
    defer { NativeStrings.choice = nil }
    for (mode, tone, width) in [(Mode.light, "light", 1100.0), (.dark, "dark", 1100), (.light, "small", 700)] {
      var look = Preferences()
      look.mode = mode
      look.language = Self.language
      let box = try MessageBox(look, width: width, height: 560)
      defer { box.window.close() }
      box.row { $0.worktreePath = "/sample/copy" }
      box.chat.acceptCopyQuestion(try JSONDecoder().decode(CopyQuestion.self, from: Data(#"{"copyOffer":[{"path":".env.local","bytes":20},{"path":"local.conf","bytes":4}],"leftOutFiles":[]}"#.utf8)))
      box.workspace.layoutSubtreeIfNeeded()
      try Self.save(box.workspace, "copy-" + tone)
      let app = try Self.stage(mode, NSSize(width: width, height: 420), AnswerServer())
      guard width > 800 else { continue }
      let chats = ["New map", "Repair the legend", "Write the notes"].map { Chat(id: $0, projectID: "p", title: $0, status: .working, updatedAt: .now) }
      let question = app.workspace.bulkQuestion(stop: true, chats)
      let dialog = GeneralDialog.ask(app.workspace.s, title: question.title, message: question.names, symbol: "stop.fill", hue: .red,
        buttons: [("Cancel", .cancel), ("Stop", .danger)]) { _ in }
      dialog.layout()
      let view = try #require(dialog.panel.contentView)
      view.layoutSubtreeIfNeeded()
      try Self.save(view, "stop-" + tone)
      let fixture = try SettingsPagesFixture(look, settings: ["secondChatOwnCopy": .bool(true)])
      await fixture.open(.threads)
      try Self.save(fixture.settings, "place-" + tone)
    }
  }
}

extension DailyPictures {
  @Test func freeModels() async throws {
    let providers = try JSONDecoder().decode([Provider].self, from: Data(#"[{"status":"ready","instanceId":"o","driver":"opencode","displayName":"OpenCode","models":[{"slug":"opencode/big","name":"Big Pickle Free"},{"slug":"opencode/one","name":"A model with quite a long name for this narrow list (Free)"},{"slug":"opencode/paid","name":"Paid model"}]}]"#.utf8))
    for (mode, tone) in [(Mode.light, "light"), (.dark, "dark")] {
      let content = Surface(frame: NSRect(x: 0, y: 0, width: 500, height: 520))
      let window = NSWindow(contentRect: content.frame, styleMask: [.titled], backing: .buffered, defer: false)
      window.isReleasedWhenClosed = false
      defer { window.close() }
      window.contentView = content
      let anchor = NSButton(frame: NSRect(x: 380, y: 480, width: 96, height: 28))
      content.addSubview(anchor)
      var look = Preferences()
      look.mode = mode
      let style = Style(look)
      let picker = ComposerModelPicker(baseCatalog: providers, style: style, online: true, favorites: [], recent: [],
        selection: FoxModel(instanceId: "o", model: "opencode/big"), close: {}, choose: { _ in }, setUp: {},
        saveFavorites: { _, _ in }, saveDefault: { _, _ in }, savedOptions: { _, _ in nil })
      let panel = ModelPickerOverlay(anchor: anchor, content: content, style: style, picker: picker)
      panel.show()
      content.layoutSubtreeIfNeeded()
      try await Task.sleep(for: .milliseconds(300))
      try Self.save(content, "free-" + tone)
      panel.close()
    }
  }
}
