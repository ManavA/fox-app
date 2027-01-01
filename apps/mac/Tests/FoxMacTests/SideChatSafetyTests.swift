import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

extension LandingServer {
  func sendSideChatMessage(chat: String, text: String, message: String) async throws {
    sideChatMessage = message
    try await send(.deliver(chat, text: text))
    await waitAfterSideChatSend?()
  }

  func confirmSideChatMessage(chat: String, message: String) async throws -> Bool {
    confirmedMessages.append(message)
    return confirmsSideChat && sideChatMessage == message
  }
}

@Suite(.serialized) @MainActor struct SideChatSafetyTests {
  @Test func switchingTabsKeepsTheSideChatBesideItsSource() async throws {
    let stage = PanelStage()
    let original = try #require(stage.w.tabs.active)
    stage.update { $0.append(Chat(id: "other", projectID: "trail-map", title: "Other", status: .idle, updatedAt: .now)) }
    var response: CheckedContinuation<Void, Never>?
    stage.server.waitAfterSideChatFork = { await withCheckedContinuation { response = $0 } }
    let start = try #require(stage.w.startSideChat(from: "map"))
    try await panelWait("Waiting for the fork response") { response != nil }
    stage.w.open("other")
    response?.resume()
    let other = try #require(stage.w.tabs.active)
    #expect(await start.value)
    let fork = try #require(stage.server.extras.first?.split(separator: " ").last)
    #expect(stage.w.tabs.active == other)
    #expect(stage.w.leaves == [.chat("other")])
    #expect(stage.w.tabs.layouts[original]?.leaves == [.chat("map"), .chat(String(fork))])
  }

  @Test func closingTheSourceTabKeepsTheCommand() async throws {
    let stage = PanelStage()
    let chat = try #require(stage.w.focused)
    chat.draft.text = "/side Which scale?"
    var response: CheckedContinuation<Void, Never>?
    stage.server.waitAfterSideChatFork = { await withCheckedContinuation { response = $0 } }
    #expect(chat.askAside())
    let start = try #require(stage.w.sideChatStarts["map"])
    try await panelWait("Waiting for the fork response") { response != nil }
    stage.w.closeTabs(stage.w.tabs.ids)
    response?.resume()
    #expect(await start.value == false)
    #expect(chat.draft.text == "/side Which scale?")
    #expect(stage.server.sent.isEmpty)
  }

  @Test func aLostSendResponseDoesNotOfferTheQuestionAgain() async throws {
    let stage = PanelStage()
    let chat = try #require(stage.w.focused)
    chat.draft.text = "/side Which scale?"
    stage.server.sendFailure = FoxClientError.disconnected
    #expect(chat.askAside())
    let start = try #require(stage.w.sideChatStarts["map"])
    #expect(await start.value == false)
    let fork = try #require(stage.server.extras.first?.split(separator: " ").last)
    #expect(stage.w.chatDraft(String(fork)).text.isEmpty)
    #expect(chat.draft.text == "/side Which scale?")
    let message = try #require(stage.server.sideChatMessage)
    #expect(chat.askAside())
    let missing = try #require(stage.w.sideChatStarts["map"])
    #expect(await missing.value == false)
    #expect(chat.draft.text == "/side Which scale?")

    stage.server.confirmsSideChat = true
    #expect(chat.askAside())
    let confirmed = try #require(stage.w.sideChatStarts["map"])
    #expect(await confirmed.value)
    #expect(stage.w.leaves == [.chat("map"), .chat(String(fork))])
    #expect(stage.server.confirmedMessages == [message, message])
    #expect(stage.server.extras.count == 1)
    #expect(stage.server.sent.count == 1)
    try await panelWait("Confirmed question clears") { chat.draft.text.isEmpty }
  }

  @Test func forgettingAnUnconfirmedAttemptKeepsTheQuestion() throws {
    let stage = PanelStage()
    let key = SideChatQuestion(source: "map", text: "Which scale?")
    stage.w.chatDraft("map").text = "/side Which scale?"
    stage.w.sideChatDeliveries[key] = SideChatDelivery(target: "side", message: "message")
    let canceled = stage.w.sideChatRecovery(key, message: "message")
    canceled.answers.first?.run?()
    #expect(stage.w.sideChatDeliveries[key] != nil)
    let forgotten = stage.w.sideChatRecovery(key, message: "message")
    forgotten.answers.last?.run?()
    #expect(stage.w.sideChatDeliveries[key] == nil)
    #expect(stage.w.chatDraft("map").text == "/side Which scale?")
  }

  @Test(.enabled(if: ProcessInfo.processInfo.environment["FOX_PANELS_PICTURES"] != nil))
  func captureSideChatRecovery() throws {
    let folder = URL(filePath: try #require(ProcessInfo.processInfo.environment["FOX_PANELS_PICTURES"]))
    let language = NativeStrings.choice
    defer { NativeStrings.choice = language }
    let key = SideChatQuestion(source: "map", text: "Which scale?")
    for (name, dark) in [(name: "light", dark: false), (name: "dark", dark: true)] {
      for (size, width, language) in [("wide", 1280.0, "en"), ("small", 720.0, "de")] {
        NativeStrings.choice = language
        var preferences = Preferences()
        preferences.mode = dark ? .dark : .light
        preferences.language = language
        let stage = PanelStage(size: NSSize(width: width, height: 620), preferences)
        defer { stage.window.close() }
        let dialog = stage.w.sideChatRecovery(key, message: "message")
        let view = try #require(dialog.panel.contentView)
        view.layoutSubtreeIfNeeded()
        let bitmap = try #require(view.bitmapImageRepForCachingDisplay(in: view.bounds))
        view.cacheDisplay(in: view.bounds, to: bitmap)
        try #require(bitmap.representation(using: .png, properties: [:]))
          .write(to: folder.appending(path: "side-chat-recovery-\(name)-\(size).png"))
      }
    }
  }

  @Test func aQuestionAlreadySentStaysConfirmedWhileAnAttachmentIsLoading() async throws {
    let stage = PanelStage()
    let chat = try #require(stage.w.focused)
    chat.draft.text = "/side Which scale?"
    var response: CheckedContinuation<Void, Never>?
    stage.server.waitAfterSideChatSend = { await withCheckedContinuation { response = $0 } }
    #expect(chat.askAside())
    let first = try #require(stage.w.sideChatStarts["map"])
    try await panelWait("The send did not start") { response != nil }
    chat.draft.loadingFiles = 1
    stage.server.waitAfterSideChatSend = nil
    response?.resume()
    #expect(await first.value)
    await Task.yield()
    #expect(chat.draft.text == "/side Which scale?")
    chat.draft.loadingFiles = 0
    #expect(chat.askAside())
    let second = try #require(stage.w.sideChatStarts["map"])
    #expect(await second.value)
    #expect(stage.server.sent.count == 1)
    try await panelWait("Confirmed question clears") { chat.draft.text.isEmpty }
  }

  @Test func closingATabDiscardsOnlyBlankSideChatsWithoutAnAttachmentInFlight() async throws {
    let stage = PanelStage()
    stage.update {
      for id in ["empty", "loading"] {
        $0.append(Chat(id: id, projectID: "trail-map", title: id, status: .idle, updatedAt: .now, sideChatParentID: "map"))
      }
    }
    stage.w.chatDraft("loading").loadingFiles = 1
    stage.w.showPanel(.chat("loading"), beside: .chat("map"))
    stage.w.closePane(.chat("loading"))
    stage.w.showPanel(.chat("empty"), beside: .chat("map"))
    stage.w.closeTabs(stage.w.tabs.ids)
    try await panelWait("Closed side chat is discarded") { !stage.server.extras.isEmpty }
    #expect(stage.server.extras == ["discard empty"])
  }

  @Test func aSideChatOpensWithTabsDisabled() async throws {
    var preferences = Preferences()
    preferences.showTabs = false
    let stage = PanelStage(preferences)
    let start = try #require(stage.w.startSideChat(from: "map"))
    #expect(await start.value)
    let fork = try #require(stage.server.extras.first?.split(separator: " ").last)
    #expect((stage.w.inspector?.customContent as? Conversation)?.id == String(fork))
  }

  @Test func aSideCommandWaitsForTheAttachment() throws {
    let stage = PanelStage()
    let chat = try #require(stage.w.focused)
    chat.draft.text = "/side Which scale?"
    chat.draft.loadingFiles = 1
    #expect(chat.askAside() == false)
    #expect(stage.w.sideChatStarts["map"] == nil)
  }
}
