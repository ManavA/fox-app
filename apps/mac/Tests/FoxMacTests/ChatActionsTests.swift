#if !FOX_STORE
  import AppKit
  import FoxKit
  import Testing

  @testable import FoxMac

  @Suite(.serialized)
  @MainActor
  struct NativeChatTests {
    @Test func validatesQuestionForms() throws {
      func question(_ json: String) throws -> Question {
        try JSONDecoder().decode(Question.self, from: Data(json.utf8))
      }
      let single = try question(
        #"{"id":"one","text":"Choose","choices":[{"label":"One","value":"1"}],"allowsText":true,"multiple":false,"required":true}"#
      )
      #expect(Conversation.questionAnswer(single, choices: ["1"], input: "") == .text("1"))
      #expect(
        Conversation.questionAnswer(single, choices: [], input: "  other  ") == .text("other"))
      #expect(Conversation.questionAnswer(single, choices: ["1"], input: "other") == nil)
      let multi = try question(
        #"{"id":"two","text":"Choose","choices":[{"label":"One","value":"1"},{"label":"Two","value":"2"}],"allowsText":false,"multiple":true,"required":false,"minSelections":2}"#
      )
      #expect(
        Conversation.questionAnswer(multi, choices: ["1", "2"], input: "") == .choices(["1", "2"]))
      #expect(Conversation.questionAnswer(multi, choices: ["1"], input: "") == nil)
      #expect(Conversation.questionAnswer(multi, choices: [], input: "") == .choices([]))
    }

    @Test func transcriptControlsAndExport() async throws {
      NSApplication.shared.setActivationPolicy(.prohibited)
      let fixture = FixtureServer(sample: true)
      let preferences = Preferences()
      let chat = Conversation("chat-0", Draft(preferences), preferences, fixture, live: false)
      var stream = fixture.chat(chat.id).makeAsyncIterator()
      chat.transcript.accept(try #require(try await stream.next()))
      chat.transcript.flush()
      #expect(!chat.transcript.showToolDetails)
      chat.transcript.setToolDetails(true)
      #expect(chat.transcript.showToolDetails)
      let markdown = Conversation.exportMarkdown(chat.transcript.items)
      #expect(markdown.contains("## You"))
      #expect(markdown.contains("## Agent"))
      if let path = ProcessInfo.processInfo.environment["FOX_CHAT_PICTURES"] {
        let folder = URL(filePath: path)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let window = NSWindow(
          contentRect: NSRect(x: 0, y: 0, width: 900, height: 760),
          styleMask: .borderless, backing: .buffered, defer: false)
        window.contentView = chat
        chat.configureModels(
          await fixture.providers(), FoxModel(instanceId: "devReplay", model: "multi-turn"))
        chat.layoutSubtreeIfNeeded()
        let image = try #require(chat.bitmapImageRepForCachingDisplay(in: chat.bounds))
        chat.cacheDisplay(in: chat.bounds, to: image)
        try #require(image.representation(using: .png, properties: [:]))
          .write(to: folder.appending(path: "chat-output.png"))
      }
    }
  }
#endif
