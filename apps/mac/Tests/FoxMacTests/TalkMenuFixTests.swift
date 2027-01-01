#if !FOX_STORE
import AppKit
import Testing
@testable import FoxKit
@testable import FoxMac

@Suite(.serialized) @MainActor struct TalkMenuFixTests {
  @Test func aTabMenuKeepsItsChatWhenFocusMoves() throws {
    let talk = try TalkOpenTests.Talk()
    defer { talk.window.close() }
    let workspace = talk.workspace
    let first = talk.chat.id
    let firstTab = try #require(workspace.tabs.active)
    let second = LookFixture.chats().chats[1].id
    workspace.open(second)
    let secondTab = try #require(workspace.tabs.active)

    func detailMenu(_ tab: String) -> NSMenu? {
      workspace.tabMenu(tab).item(withTitle: "Chat actions")?.submenu?.item(withTitle: "Chat detail")?.submenu
    }

    let menu = try #require(detailMenu(secondTab))
    workspace.selectTab(firstTab)
    workspace.setChatDetail(.normal)
    let inactiveMenu = detailMenu(secondTab)
    #expect(inactiveMenu?.item(withTitle: ChatDetail.brief.title)?.state == .on)

    try #require(menu.item(withTitle: ChatDetail.everything.title) as? ChatMenuItem).invokeChatAction()
    try #require(inactiveMenu?.item(withTitle: "Terminal view") as? ChatMenuItem).invokeChatAction()
    #expect(workspace.tabs.active == firstTab)
    #expect(workspace.p.detail(of: first) == .normal)
    #expect(workspace.p.detail(of: second) == .everything)
    #expect(workspace.terminalTranscriptChats == [second])
  }

  @Test func pictureViewerKeepsTheCurrentChatWhenCyclingTabs() throws {
    let talk = try TalkOpenTests.Talk()
    defer { talk.window.close() }
    let workspace = talk.workspace
    let first = try #require(workspace.tabs.active)
    workspace.open(LookFixture.chats().chats[1].id)
    workspace.selectTab(first)
    talk.chat.append([.init(name: "route.png", bytes: TalkOpenTests.png())])
    talk.settle()
    let preview = try #require(lookViews(talk.chat.files).compactMap { $0 as? PreviewButton }.first)
    preview.preview()
    try #require(PictureViewer.shown(in: talk.window) != nil)
    for flags: NSEvent.ModifierFlags in [.control, [.control, .shift]] {
      let event = try #require(NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: flags,
        timestamp: 0, windowNumber: talk.window.windowNumber, context: nil, characters: "\t",
        charactersIgnoringModifiers: "\t", isARepeat: false, keyCode: 48))
      #expect(workspace.route(event) == nil)
      #expect(workspace.tabs.active == first)
    }
    let escape = try #require(NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: [],
      timestamp: 0, windowNumber: talk.window.windowNumber, context: nil, characters: "\u{1B}",
      charactersIgnoringModifiers: "\u{1B}", isARepeat: false, keyCode: 53))
    #expect(workspace.route(escape) == nil)
    #expect(PictureViewer.shown(in: talk.window) == nil)
    #expect(workspace.focused === talk.chat)
  }

  @Test(.enabled(if: ComputerServer.node != nil))
  func permissionsMenuShowsTheSavedMode() async throws {
    let fixture = try await ComputerServer("mode-test", "Mode test")
    defer { fixture.stop() }
    let remote = try fixture.client()
    try await ready(remote)
    let preferences = Preferences()
    let chat = Conversation("chat-1", Draft(preferences), preferences, remote, live: false)
    chat.existingCheckout = try await remote.composerCheckout(chat.id)

    func menu() throws -> NSMenu {
      try #require(chat.chatActionsMenu().item(withTitle: "Permissions")?.submenu)
    }

    #expect(try menu().item(withTitle: "Supervised")?.state == .on)
    let fullAccess = try #require(try menu().item(withTitle: "Full access") as? ChatMenuItem)
    try #require(fullAccess.isEnabled)
    fullAccess.invokeChatAction()
    for _ in 0..<100 where chat.chatActionPending {
      try await Task.sleep(for: .milliseconds(20))
    }

    try #require(!chat.chatActionPending)
    #expect(try await remote.composerCheckout(chat.id).runtimeMode == "full-access")
    #expect(try menu().item(withTitle: "Full access")?.state == .on)
    #expect(try menu().item(withTitle: "Supervised")?.state == .off)
    await remote.disconnect()
  }
}
#endif
