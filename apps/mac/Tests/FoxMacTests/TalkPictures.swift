import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

@Suite(.serialized) struct TalkPictures {
  @Test(.enabled(if: ProcessInfo.processInfo.environment["FOX_TALK_PICTURES"] != nil))
  @MainActor func capture() async throws {
    let env = ProcessInfo.processInfo.environment
    let root = URL(filePath: try #require(env["FOX_TALK_PICTURES"]))
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    for name in (env["FOX_TALK_STYLES"] ?? "light,dark,terminal-dark,terminal-light,de").split(separator: ",").map(String.init) {
      for width in [520.0, 900] {
        NativeStrings.choice = NativeStrings.languages.contains(name) ? name : nil
        defer { NativeStrings.choice = nil }
        var preferences = Preferences()
        preferences.boringSidebarEnabled = false
        preferences.mode = name.hasSuffix("dark") ? .dark : .light
        if name.hasPrefix("terminal") { preferences.appLook = .terminal }
        let talk = try TalkOpenTests.Talk(preferences, width: width)
        defer { talk.window.close() }
        let chat = talk.chat
        func shot(_ part: String) async throws {
          talk.settle()
          try? await Task.sleep(for: .milliseconds(150))
          talk.settle()
          let view = try #require(talk.window.contentView)
          let rep = try #require(view.bitmapImageRepForCachingDisplay(in: view.bounds))
          view.cacheDisplay(in: view.bounds, to: rep)
          try #require(rep.representation(using: .png, properties: [:])).write(to: root.appending(path: "\(name)-\(Int(width))-\(part).png"))
        }
        func picture(_ name: String) -> FoxMac.Attachment { .init(name: name, bytes: LookFixture.picture) }
        var swift = Question.Choice(label: "Use `abs`", value: "a", description: "**Short**, and it reads well.")
        swift.preview = "```swift\nfunc distance(_ a: Int, _ b: Int) -> Int {\n  abs(a - b)\n}\n```"
        let plain = Question.Choice(label: "Compare first", value: "b", description: "No library call.")
        let question = Question(id: "one", text: "How should `distance` be written?\n- It is called **often**\n- It must stay readable",
          choices: [swift, plain], allowsText: true, multiple: false)
        chat.acceptChatUpdate(.snapshot(LookFixture.full() + [TalkOpenTests.question([question, Answers.pick("two")], dismissible: true)]))
        try await shot("question")
        chat.append([picture("route.png"), TalkOpenTests.file("notes.txt")])
        try await shot("question-files")
        chat.composerRequest.toggleDisclosure()
        try await shot("question-closed")
        chat.acceptChatUpdate(.snapshot(LookFixture.full() + [TalkOpenTests.queued(["plan.pdf"]), {
          var row = TalkOpenTests.queued(["a.png", "b.png"]); row.text = "Then test a longer message that waits behind the first one"; row.runID = "second"
          return ChatMessage(id: "second", role: .user, text: row.text, createdAt: row.createdAt, runID: "second", state: .queued, attachments: row.attachments)
        }()]))
        try await shot("queue")
        chat.beginQueueEdit(TalkOpenTests.queued(["plan.pdf"]))
        try await shot("queue-edit")
        chat.cancelQueueEdit()
        chat.acceptChatUpdate(.snapshot(LookFixture.full()))
        chat.replaceComposerPrompt("Later: check the hut list")
        chat.stashPrompt()
        chat.append([picture("a.png"), picture("b.png"), TalkOpenTests.file()])
        try await shot("stash")
        try #require(lookViews(chat.files).compactMap { $0 as? PreviewButton }.first).preview()
        try await shot("viewer")
        let viewer = try #require(PictureViewer.shown(in: talk.window))
        viewer.step(1)
        viewer.zoom(by: 3)
        try await shot("viewer-large")
        viewer.dismiss()
        chat.clearFiles()
        chat.suggestions.show((1...14).map { "/command-\($0)" }, query: "command", descriptions: ["/command-2": "Does the second thing"])
        chat.suggestions.move(-1)
        try await shot("suggestions")
        chat.replaceComposerPrompt("/zzz")
        chat.editor.setSelectedRange(NSRange(location: 4, length: 0))
        chat.updateSuggestions()
        try await shot("no-match")
        chat.replaceComposerPrompt("")
        chat.draft.freshContext = true
        try await shot("fresh")
        chat.draft.freshContext = false
        let claude = FoxModel(instanceId: "claudeAgent", model: "claude-opus-4-6")
        chat.configureModels(talk.workspace.providers, claude)
        chat.contextUsage = ComposerContextUsage(usedTokens: 240_000, maxTokens: 1_000_000, updatedAt: .now.addingTimeInterval(-9000))
        chat.replaceComposerPrompt("Go on with the labels")
        let sample = LookFixture.chats()
        talk.workspace.update(.init(projects: sample.projects, chats: sample.chats.map { var row = $0; row.status = .idle; row.model = claude; return row }))
        try await shot("compact")
        chat.replaceComposerPrompt("")
        var failed = ChatMessage(id: "problem", role: .tool, text: "The branch could not be fetched", createdAt: LookFixture.start, runID: "run",
          state: .failed, detail: .tool(input: "The branch could not be fetched", output: nil, exitCode: nil))
        failed.retryPreparation = true
        failed.localBaseRef = "refs/heads/map-legend"
        var steer = LookFixture.user("steer", "Keep the long labels")
        steer.inputIntent = "steer"
        steer.deliveryState = .pending
        chat.acceptChatUpdate(.snapshot([steer,
          ChatMessage(id: "thought", role: .tool, text: "**Planning the route**\nThen more.", createdAt: LookFixture.start, detail: .thinking), failed]))
        try await shot("rows")
      }
    }
  }
}

@Suite(.serialized) struct TalkFixPictures {
  @Test(.enabled(if: ProcessInfo.processInfo.environment["FOX_TALK_FIX_PICTURES"] != nil))
  @MainActor func captureLongQuestion() async throws {
    let root = URL(filePath: try #require(ProcessInfo.processInfo.environment["FOX_TALK_FIX_PICTURES"]))
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    for (name, width, height, dark) in [("light", 900.0, 690.0, false), ("dark", 900, 690, true), ("small", 520, 480, false)] {
      var preferences = Preferences()
      preferences.mode = dark ? .dark : .light
      let talk = try TalkOpenTests.Talk(preferences, width: width)
      defer { talk.window.close() }
      talk.window.setContentSize(NSSize(width: width, height: height))
      let lines = (1...26).map { "route.checkpoint(\($0))" }.joined(separator: "\n")
      let text = "Which **route** should we check?\n\n```swift\n\(lines)\n```\n\nPick a route or write your own."
      let row = TalkOpenTests.question([Question(id: "route", text: text, choices: [
        .init(label: "North ridge", value: "ridge", description: nil), .init(label: "River path", value: "river", description: nil),
      ], allowsText: true, multiple: false)])
      talk.chat.acceptChatUpdate(.snapshot(LookFixture.full() + [row]))
      talk.settle()
      func shot(_ part: String) throws {
        let room = try #require(talk.window.contentView)
        let bitmap = try #require(room.bitmapImageRepForCachingDisplay(in: room.bounds))
        room.cacheDisplay(in: room.bounds, to: bitmap)
        try #require(bitmap.representation(using: .png, properties: [:])).write(to: root.appending(path: "\(name)-\(part).png"))
      }
      try shot("question")
      let body = try #require(lookViews(talk.chat.composerRequest).compactMap { $0 as? NSTextField }
        .first { $0.stringValue.contains("Pick a route") })
      let scroll = try #require(body.enclosingScrollView)
      let document = try #require(scroll.documentView)
      document.scrollToVisible(NSRect(x: 0, y: document.bounds.maxY - 10, width: 10, height: 10))
      scroll.reflectScrolledClipView(scroll.contentView)
      try shot("question-end")
      var answered = TalkOpenTests.question([Question(id: "route", text: "Which route should we check?",
        choices: [], allowsText: true, multiple: false)])
      answered.state = .completed
      answered.attachments = [.init(type: .file, id: "route", name: "route-notes.txt", mimeType: "text/plain", sizeBytes: 12)]
      talk.chat.acceptChatUpdate(.snapshot(LookFixture.full() + [answered]))
      talk.settle()
      talk.chat.transcript.scrollToEnd()
      try shot("answer-file")
    }
  }
}
