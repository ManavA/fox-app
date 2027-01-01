import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

extension DailyPictures {
  private static func looks() -> [(Preferences, String)] {
    [(Mode.light, false, "light"), (.dark, false, "dark"), (.dark, true, "terminal")].map { mode, terminal, name in
      var look = Preferences()
      look.mode = mode
      look.language = language
      if terminal { look.appLook = .terminal }
      return (look, name)
    }
  }

  private static func save(_ form: SettingsForm, _ name: String) throws {
    for _ in 0..<2 {
      form.dialog.layout()
      form.dialog.panel.contentView?.layoutSubtreeIfNeeded()
    }
    let view = try #require(form.dialog.panel.contentView)
    try save(view, name)
    guard let scroll = pageViews(view).lazy.compactMap({ $0 as? NSScrollView }).first(where: { $0.superview === view }),
      let content = scroll.documentView, content.frame.height > scroll.contentSize.height + 1 else { return }
    content.scroll(NSPoint(x: 0, y: content.isFlipped ? 560 : content.frame.height - 560 - scroll.contentSize.height))
    try save(view, name + "-middle")
    content.scroll(NSPoint(x: 0, y: content.isFlipped ? content.frame.height : 0))
    try save(view, name + "-end")
  }

  @Test func webhookTask() async throws {
    NativeStrings.choice = Self.language
    defer { NativeStrings.choice = nil }
    let hook = #"{"id":"hook","title":"Triage new issues","prompt":"Read {{body}} and add a label.","projectId":"trail-map","enabled":true,"threadId":"legend","threadMode":"continue","schedule":{"type":"webhook","signature":{"header":"x-hub-signature-256","encoding":"hex","prefix":"sha256="},"maxDeliveryAgeMinutes":30,"dedupe":{"replayKey":"{{headers.id}}"},"filters":[{"path":"body.action","op":"in","value":["opened","reopened"]}]},"workspaceStrategy":{"type":"worktree","baseRef":"main","startFromOrigin":true},"webhook":{"path":"/hooks/abc","url":"https://hooks.example/abc","hasSecret":true}}"#
    for (look, tone) in Self.looks() {
      let fixture = try ScheduleFormProbe.fixture(look, tasks: [hook])
      let form = try await ScheduleFormProbe(fixture, task: hook)
      try Self.save(fixture.settings, "webhook-list-" + tone)
      try Self.save(form.form, "webhook-task-" + tone)
      let plain = try await ScheduleFormProbe(fixture, draft: ScheduleText.examples[0])
      try Self.save(plain.form, "new-task-" + tone)
      let bare = try ScheduleFormProbe.fixture(look, changes: ["vcs.listRefs": .object(["refs": .array([]), "isRepo": .bool(false)])])
      try Self.save(try await ScheduleFormProbe(bare, draft: ScheduleText.examples[0]).form, "no-git-new-" + tone)
      try Self.save(try await ScheduleFormProbe(bare, task: hook).form, "no-git-saved-" + tone)
      let zoned = try ScheduleFormProbe.fixture(look, changes: ["scheduledTasks.subscribe": .object([
        "tasks": .array([ScheduleFormProbe.value(#"{"id":"n","title":"News of the day","prompt":"Write down what is new.","projectId":"trail-map","enabled":true,"schedule":{"type":"fixed_time","timeOfDay":"09:00"},"workspaceStrategy":{"type":"root"}}"#)]),
        "timeZone": .string("Pacific/Kiritimati")])])
      let refused = try await ScheduleFormProbe(zoned, draft: ScheduleText.examples[0])
      await zoned.host.failNext("scheduledTasks.upsert")
      await refused.submit()
      try Self.save(zoned.settings, "zone-list-" + tone)
      try Self.save(refused.form, "refused-" + tone)
      for (read, name) in [(false, "deliveries-"), (true, "delivery-")] {
        let box = SettingsForm(fixture.workspace.s, title: NativeStrings.text("Deliveries") + " · Triage new issues", verb: "Done", language: Self.language)
        let list = WebhookDeliveries("hook", host: fixture.host, style: fixture.workspace.s)
        box.block(list, height: 360)
        box.finish { nil }
        await list.load()
        if read { await list.show("d2") }
        try Self.save(box, name + tone)
      }
    }
  }

  @Test func newChat() throws {
    NSApplication.shared.setActivationPolicy(.prohibited)
    NativeStrings.choice = Self.language
    defer { NativeStrings.choice = nil }
    let full = Self.looks().map { ($0.0, $0.1, 1100.0) }
    let small = Self.looks().prefix(2).map { ($0.0, $0.1 + "-small", 500.0) }
    for (look, tone, width) in full + small {
      let app = Application(server: FixtureServer(), live: false)
      defer { app.main.close() }
      app.main.setContentSize(NSSize(width: width, height: 560))
      app.workspace.apply(look)
      app.workspace.connected = true
      app.workspace.update(ShellState(projects: [Project(id: "p", name: "trail-map", path: "/sample/trail-map")]))
      app.workspace.newChat("p")
      let chat = try #require(app.workspace.focused)
      chat.online = true
      func capture(_ variant: String, installed: Bool) throws {
        let auth = installed ? "unauthenticated" : "unknown"
        let data = #"[{"instanceId":"codex","driver":"codex","displayName":"Codex","enabled":true,"installed":\#(installed),"auth":{"status":"\#(auth)"},"models":[{"slug":"gpt-5.4","name":"GPT-5.4"}]}]"#
        let agents = try JSONDecoder().decode([Provider].self, from: Data(data.utf8))
        chat.configureModels(agents, .init(instanceId: "codex", model: "gpt-5.4"))
        chat.replaceComposerPrompt("Draw the legend.")
        chat.refresh()
        app.workspace.layoutSubtreeIfNeeded()
        try Self.save(app.workspace, "new-chat-" + variant + tone)
        #if FOX_STORE
          chat.showModelMenu()
          app.main.contentView?.layoutSubtreeIfNeeded()
          try Self.save(try #require(app.main.contentView), "new-chat-models-" + variant + tone)
          chat.modelPopover?.close()
        #endif
      }
      try capture("", installed: false)
      #if FOX_STORE
        try capture("signed-out-", installed: true)
      #endif
    }
  }
}
