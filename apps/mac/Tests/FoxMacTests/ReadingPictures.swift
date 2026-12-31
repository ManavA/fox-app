import AppKit
import SwiftUI
import Testing

@testable import FoxKit
@testable import FoxMac

@Suite(.serialized) struct ReadingPictures {
  @Test(.enabled(if: ProcessInfo.processInfo.environment["FOX_READING_PICTURES"] != nil))
  @MainActor func capture() async throws {
    let env = ProcessInfo.processInfo.environment
    let root = URL(filePath: try #require(env["FOX_READING_PICTURES"]))
    let only = env["FOX_LOOK_ONLY"].map { Set($0.split(separator: ",").map(String.init)) }
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    for style in (env["FOX_LOOK_STYLES"] ?? "dark,light").split(separator: ",").map(String.init) {
      for width in (env["FOX_LOOK_WIDTHS"] ?? "900,1203").split(separator: ",").compactMap({ Double($0) }) {
        var preferences = Preferences()
        preferences.boringSidebarEnabled = false
        preferences.mode = style.hasSuffix("light") || style == "paper" ? .light : .dark
        if style == "paper" { preferences.look = try #require(Look.allCases.first { $0.label == "Paper" }) }
        if style.hasPrefix("terminal") { preferences.appLook = .terminal }
        if style.hasPrefix("mono") { preferences.appLook = .monospace }
        let window = LookFixture.Window(contentRect: NSRect(x: 0, y: 0, width: width, height: 800),
          styleMask: [.titled, .fullSizeContentView, .closable, .resizable], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        defer { window.close() }
        let workspace = try LookFixture.workspace(window, preferences)
        window.setContentSize(NSSize(width: width, height: 800))
        let chat = try #require(workspace.focused)
        var rested = workspace.shell
        for index in rested.chats.indices where rested.chats[index].id == workspace.current?.id { rested.chats[index].status = .done }
        workspace.update(rested)
        func shot(_ name: String, _ view: NSView? = nil) throws {
          let view = view ?? workspace
          view.layoutSubtreeIfNeeded()
          let rep = try #require(NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(view.bounds.width * 2),
            pixelsHigh: Int(view.bounds.height * 2), bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true,
            isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0))
          rep.size = view.bounds.size
          view.cacheDisplay(in: view.bounds, to: rep)
          try #require(rep.representation(using: .png, properties: [:]))
            .write(to: root.appending(path: "\(style)-\(name)-\(Int(width)).png"))
        }
        func wants(_ name: String) -> Bool { only?.contains(name) ?? true }
        if wants("detail") {
          var rows = LookFixture.full().map { row in
            var row = row
            row.attachments = []
            return row
          }
          rows.insert(ChatMessage(id: "thought", role: .tool, text: "The result is negative when the second value is larger.",
            createdAt: LookFixture.start.addingTimeInterval(2), runID: "distance-run", detail: .thinking), at: 2)
          let checks = (1...30).map { "\u{1B}[32m✓\u{1B}[0m case \($0) \u{1B}[2m(\($0) ms)\u{1B}[0m" }.joined(separator: "\n")
          rows.insert(LookFixture.command("c5", "/bin/zsh -lc 'pnpm test distance'", at: 18, run: "distance-run",
            output: checks + "\n\nTests  \u{1B}[32m30 passed\u{1B}[0m"), at: rows.count - 2)
          for level in ChatDetail.allCases {
            chat.acceptChatUpdate(.snapshot(rows))
            chat.transcript.setChatDetail(level)
            chat.transcript.scrollToStart()
            try shot("detail-" + level.rawValue)
            chat.transcript.scrollToEnd()
            try shot("detail-" + level.rawValue + "-end")
          }
          chat.transcript.setChatDetail(.brief)
        }
        if wants("points") {
          let why = "The invoice total now adds the tax after the discount and rounds only once at the end of the sum."
          let answer = "| File | What changed |\n| --- | --- |\n| invoice.js | \(why) |\n| tax.js | Rounds once. |\n\n"
            + "```\n\u{2714} total_ms 4\n\u{2714} sum 5 \u{2705}\n\u{2139} tests 2\n\u{2139} duration_ms 41.25\n```"
          var first = LookFixture.user("p1", "Fix the invoice sum.", at: 0, run: "p-run")
          first.attachments = []
          let output = (1...120).map { "case \($0) passed" }.joined(separator: "\n")
          let command = LookFixture.command("p2", "node --test invoice.test.js", at: 4, run: "p-run", output: output)
          var reply = ChatMessage(id: "p3", role: .assistant, text: answer, createdAt: LookFixture.start.addingTimeInterval(9), runID: "p-run")
          reply.runState = "completed"
          reply.runCompletedAt = reply.createdAt
          var next = LookFixture.command("p5", "node --test invoice.test.js", at: 62, run: "p-now")
          next.state = .running
          next.detail = .tool(input: "node --test invoice.test.js", output: nil, exitCode: nil)
          next.runState = "running"
          for level in [ChatDetail.brief, .everything] {
            chat.acceptChatUpdate(.snapshot([first, command, reply,
              LookFixture.user("p4", "Run the tests again.", at: 60, run: "p-now"), next]))
            chat.transcript.setChatDetail(level)
            chat.transcript.scrollToEnd()
            try shot("points-" + level.rawValue)
            chat.transcript.scrollToStart()
            try shot("points-" + level.rawValue + "-start")
          }
          chat.transcript.setChatDetail(.brief)
        }
        if wants("race") {
          for stage in ["running", "finished", "kept", "undone", "failed"] {
            chat.acceptChatUpdate(.snapshot([
              LookFixture.user("prompt", "Fix the distance function so the result is never negative.")]))
            chat.showRaces([try RaceFixture.group(stage == "failed" ? "finished" : stage)])
            let card = try #require(chat.transcript.raceCards.values.first)
            card.update(card.group, mayKeep: true)
            if stage == "failed" {
              card.askToKeep = { _, _, run in run() }
              card.decide = { _, _, _, _ in
                throw FoxClientError.rejected("This branch moved after the race started. Review the worker's changes before applying them.")
              }
              card.keep("b")
              try await briefly("The race card stayed busy") { !card.busy }
            }
            try shot("race-" + stage)
            chat.showRaces([])
          }
        }
        if wants("undo") {
          let rows = LookFixture.full()
          let words = UndoWords(rows[0], in: rows, plan: ChatRewind(scope: "s", checkpoint: "c", restore: .files,
            submodules: [], programs: []))
          let dialog = Conversation.question(chat.s, words.title, words.detail, choices: words.choices.map { ($0.rawValue, {}) })
          try shot("undo", try #require(dialog.panel.contentView))
        }
        if wants("edit") {
          let rows = LookFixture.full()
          chat.transcript.accept(.snapshot(rows))
          chat.transcript.scrollToStart()
          let edit = MessageEdit(rows[0], changed: 3, style: chat.s)
          edit.ready(ChatRewind(scope: "s", checkpoint: "c", restore: .files, submodules: [], programs: []))
          chat.transcript.editing = edit
          chat.transcript.flush()
          try shot("edit")
          chat.transcript.editing = nil
        }
        if wants("picker") {
          let models = ["GPT-6.2-Sol", "GPT-6.1-Sol", "GPT-6-Sol", "GPT-5.4", "GPT-5.4 Mini"].map {
            Provider.Model(slug: $0.lowercased(), name: $0, capabilities: nil)
          }
          let provider = Provider(status: "ready", instanceId: "codex", driver: "codex", displayName: "Codex", models: models)
          let chosen = [DraftRaceAgent(instanceId: "codex", model: "gpt-6-sol"), DraftRaceAgent(instanceId: "codex", model: "gpt-5.4")]
          let picker = NSHostingView(rootView: DraftRacePicker(style: chat.s,
            options: models.map { .init(provider: provider, model: $0) }, unavailable: [], width: 460, task: nil,
            selected: chosen, openSettings: {}, dismiss: {}, save: { _, _ in }, opened: chosen))
          picker.frame = NSRect(x: 0, y: 0, width: 460, height: 400)
          picker.appearance = chat.s.appearance
          picker.layoutSubtreeIfNeeded()
          try shot("picker", picker)
        }
        if wants("memory") {
          let panel = try #require(workspace.inspector("FoxDB"))
          let list = ["Keep the pinch point fixed", "Round the sum once", "Measure tiles in metres"].enumerated().map {
            "{\"title\":\"\($1)\",\"handle\":\"d\($0)\",\"author\":\"Sample\",\"at\":\"2026-12-0\($0 + 1)T10:00:00Z\"}"
          }.joined(separator: ",")
          panel.loadTask?.cancel()
          panel.show("")
          for entry in try JSONDecoder().decode(Decisions.self, from: Data("{\"entries\":[\(list)]}".utf8)).entries {
            panel.line(Inspector.memoryTitle(entry)) {}
          }
          panel.status.stringValue = "Saved decisions"
          try shot("memory")
          panel.dismiss()
        }
        if wants("workers") {
          var shell = workspace.shell
          let lead = try #require(workspace.current?.id)
          func worker(_ id: String, _ title: String, _ status: ChatStatus, codex: Bool, failed: Bool = false,
            summary: String? = nil) -> Chat {
            var chat = Chat(id: id, projectID: "trail", title: title, status: status, updatedAt: .now.addingTimeInterval(-20),
              parentID: lead, model: FoxModel(instanceId: codex ? "codex" : "claudeAgent",
                model: codex ? "gpt-5.4" : "claude-opus-4-6"), pendingSummary: summary)
            chat.failed = failed
            chat.createdAt = .now.addingTimeInterval(-134)
            return chat
          }
          shell.chats += [worker("w1", "Review the fixtures", .done, codex: true),
            worker("a-chat", "Check the callers of distance", .working, codex: true),
            worker("w3", "Update the map legend", .needsYou, codex: false, summary: "Run pnpm install?"),
            worker("w4", "Measure the tile cache", .idle, codex: false, failed: true)]
          workspace.update(shell)
          workspace.showSubagents(of: lead)
          let panel = try #require(workspace.inspector)
          let group = try RaceFixture.group("running")
          panel.subagentGroups = [group]
          panel.updateSubagentRoster([])
          panel.updateSubagentRoster(shell.chats.filter { $0.parentID == lead })
          try shot("workers")
          panel.dismiss()
        }
      }
    }
  }
}
