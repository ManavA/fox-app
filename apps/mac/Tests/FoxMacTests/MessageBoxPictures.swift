import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

@Suite(.serialized) struct MessageBoxPictures {
  @Test(.enabled(if: ProcessInfo.processInfo.environment["FOX_BOX_PICTURES"] != nil))
  @MainActor func capture() async throws {
    let env = ProcessInfo.processInfo.environment
    let root = URL(filePath: try #require(env["FOX_BOX_PICTURES"]))
    let only = env["FOX_BOX_ONLY"].map { Set($0.split(separator: ",").map(String.init)) }
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    for name in (env["FOX_BOX_STYLES"] ?? "light,dark").split(separator: ",").map(String.init) {
      for width in (env["FOX_BOX_WIDTHS"] ?? "520,900,1203").split(separator: ",").compactMap({ Double($0) }) {
        var preferences = Preferences()
        preferences.boringSidebarEnabled = false
        preferences.mode = name.hasSuffix("light") ? .light : .dark
        if name.hasPrefix("terminal") { preferences.appLook = .terminal }
        if name.hasPrefix("monospace") { preferences.appLook = .monospace }
        let box = try MessageBox(preferences, width: width, height: 720)
        defer { box.window.close() }
        try box.row {
          $0.sidebarPullRequests = [try JSONDecoder().decode(SidebarPullRequest.self,
            from: Data(#"{"number":2964,"url":"https://example.com/2964","snapshot":{"state":"open","checksState":"failing"}}"#.utf8))]
        }
        func shot(_ part: String, _ view: NSView? = nil) throws {
          guard only?.contains(part) != false else { return }
          box.settle()
          let view = view ?? box.workspace
          view.layoutSubtreeIfNeeded()
          let rep = try #require(view.bitmapImageRepForCachingDisplay(in: view.bounds))
          view.cacheDisplay(in: view.bounds, to: rep)
          try #require(rep.representation(using: .png, properties: [:]))
            .write(to: root.appending(path: "\(name)-\(Int(width))-\(part).png"))
        }
        func pause() async { try? await Task.sleep(for: .milliseconds(180)) }
        box.chat.transcript.scrollToEnd()
        try shot("empty")
        box.type("Rename the legend.\nKeep the short label for each trail.\nThen run the checks.")
        try shot("three")
        box.type((1...20).map { "Step \($0): check the label of trail \($0) in the legend" }.joined(separator: "\n"))
        try shot("twenty")
        box.type("")
        box.chat.holdFiles(3)
        await pause()
        try shot("drop")
        box.chat.holdFiles(nil)
        await pause()
        box.row { $0.limit = MessageBox.limit() }
        try shot("limit")
        box.row { $0.limit = MessageBox.limit(waiting: true) }
        try shot("waiting")
        box.row { $0.limit = nil }
        try box.agents(codex: "unauthenticated")
        try shot("signedout")
        try box.agents()
        box.chat.draft.notSent = "the computer is not connected"
        box.type("")
        box.chat.draft.notSent = "the computer is not connected"
        box.show()
        try shot("unsent")
        box.chat.draft.notSent = nil
        for state in ["pending", "departed", "failed"] {
          box.row { $0.handoff = ChatHandoff(state: state, handoffId: "h", environmentId: "studio", label: "Studio",
            threadId: "there", lastError: state == "failed" ? "Studio is offline" : nil) }
          try shot("move-" + state)
        }
        box.row { $0.handoff = nil }
        box.chat.noticeState.share = MessageBox.share()
        box.show()
        try shot("shared")
        box.chat.noticeState.share = MessageBox.share("Try the short label for the ridge trail, and keep the long one in the tooltip")
        box.show()
        try shot("guest")
        box.chat.noticeState.share = nil
        let watch = try #require(ClashWatch.of(box.server))
        watch.accept([MessageBox.clash])
        box.chat.noticeState.clashes = watch
        box.show()
        try shot("clash")
        box.chat.noticeState.clashes = nil
        box.workspace.permissions = ["orchestration:operate", "source-control:write"]
        box.type("Rename the legend\nTest the labels")
        box.chat.showGroup()
        await pause()
        try shot("group")
        box.chat.showDraftRace()
        await pause()
        try shot("race")
        box.chat.closeDraftFloatingMenu()
        box.type("")
        let choice = box.chat.draft.selection
        box.chat.draft.selection = FoxModel(instanceId: "codex", model: "gpt-5.4").setting("serviceTier", to: .choice("fast"))
        box.chat.refresh()
        try shot("fast")
        box.chat.draft.selection = choice
        await pause()
        var plan = ChatMessage(id: "plan", role: .assistant, text: "1. Rename the legend\n2. Test the labels", createdAt: .now, state: .completed)
        plan.proposedPlan = true
        box.chat.acceptChatUpdate(.upsert(plan))
        box.chat.transcript.scrollToEnd()
        try shot("plan")
        box.chat.acceptChatUpdate(.remove("plan"))
        func write(_ text: String) async {
          box.type(text)
          box.chat.editor.setSelectedRange(NSRange(location: (text as NSString).length, length: 0))
          box.chat.updateSuggestions()
          await pause()
          await pause()
        }
        await write("/")
        try shot("commands")
        await write("/schedule every weekday 9:00 Check the links")
        try shot("schedule")
        await box.server.gather([TeamWorker(id: "a", title: "Rename the legend", state: "working"), .init(id: "b", title: "Test the labels", state: "done")])
        await write("@")
        try shot("team")
        box.chat.suggestions.choose?("team:Everyone (2)")
        box.chat.editor.insertText("Use metres", replacementRange: box.chat.editor.selectedRange())
        try shot("team-chip")
        box.type("")
        _ = box.chat.pasteLong(Array(repeating: String(repeating: "x", count: 99), count: 412).joined(separator: "\n"))
        box.chat.append([Attachment(name: "route.txt", text: "north")])
        try shot("uploading")
        await pause()
        try shot("files")
        box.chat.clearFiles()
        let run = box.chat.transcript.items.last { $0.runID != nil && $0.role == .assistant }?.runID ?? ""
        box.chat.offer(.init(runId: run, text: "Add a test for negative distances"))
        try shot("next")
        box.chat.offer(nil)
        box.chat.online = false
        try shot("offline")
        box.chat.online = true
        box.chat.acceptChatUpdate(.snapshot(LookFixture.queued()))
        box.chat.working = true
        box.chat.refresh()
        try shot("queue")
        try #require(lookViews(box.chat.queueList).compactMap { $0 as? ActionButton }
          .first { $0.accessibilityLabel() == NativeStrings.text("Show queued messages") }).performClick(nil)
        lookViews(box.chat.queueList).compactMap { $0 as? QueueRow }.first { $0.quiet }?.point(true)
        await pause()
        try shot("queue-pointed")
        box.chat.escapeRun()
        try shot("escape")
        box.chat.disarmEscape()
        box.chat.working = false
        box.chat.acceptChatUpdate(.snapshot(LookFixture.full()))
        let sheet = ClashSheet(box.workspace.s, clash: MessageBox.clash, told: false) { _ in }
        sheet.panel.setContentSize(NSSize(width: min(1100, max(480, width - 80)), height: 300))
        try shot("clash-sheet", sheet.panel.contentView)
        let machines = try JSONDecoder().decode([SidebarMachine].self, from: Data("""
          [{"environmentId":"studio","label":"Studio","projectSelectionRequired":true,
            "projectChoices":[{"id":"a","title":"trail-map","workspaceRoot":"/sample/a"}]},{"environmentId":"mini","label":"Mini"}]
          """.utf8))
        try shot("move-sheet", box.workspace.moveChatDialog(machines) { _, _ in }.panel.contentView)
        box.show()
        box.workspace.newChat("trail")
        guard let fresh = box.workspace.focused, fresh.draft.newChat != nil else { continue }
        for (part, text) in [("mention", "@legend"), ("mention-none", "@nothing"), ("new-drop", ""), ("new-signedout", "Add it")] {
          fresh.editor.string = text
          fresh.editor.didChangeText()
          fresh.editor.setSelectedRange(NSRange(location: (text as NSString).length, length: 0))
          fresh.updateSuggestions()
          if part == "new-drop" { fresh.holdFiles(1) }
          if part == "new-signedout" { try box.agents(codex: "unauthenticated"); fresh.refresh() }
          await pause()
          await pause()
          try shot(part)
          if part == "new-drop" { fresh.holdFiles(nil); await pause() }
        }
      }
    }
  }
}
