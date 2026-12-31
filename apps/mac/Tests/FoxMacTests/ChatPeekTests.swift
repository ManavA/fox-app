import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

@MainActor private func stage(width: CGFloat = 1200) throws -> (Workspace, NSWindow) {
  let w = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
  let window = LookFixture.Window(contentRect: NSRect(x: 0, y: 0, width: width, height: 760),
    styleMask: [.titled, .fullSizeContentView], backing: .buffered, defer: false)
  window.isReleasedWhenClosed = false
  window.contentView = w
  w.update(shell(["a", "b", "c"]))
  w.open("quiet")
  w.layoutSubtreeIfNeeded()
  return (w, window)
}

private func shell(_ waiting: [String]) -> ShellState {
  .init(projects: [Project(id: "trail", name: "trail-map", path: "/sample/trail-map")],
    chats: ["a", "b", "c", "quiet"].enumerated().map { index, id in
      var chat = Chat(id: id, projectID: "trail", title: "Chat " + id, status: waiting.contains(id) ? .needsYou : .idle,
        updatedAt: .now)
      chat.requestAt = .now.addingTimeInterval(Double(index) * 60 - 3600)
      return chat
    })
}

@Test @MainActor func peekWalksTheWaitingChatsAndLeavesThePageAlone() throws {
  let (w, window) = try stage()
  defer { window.close() }
  let editor = try #require(w.focused?.editor)
  window.makeFirstResponder(editor)
  w.peekNextAttention()
  let peek = try #require(w.peek)
  w.layoutSubtreeIfNeeded()
  #expect(peek.chat == "a" && peek.place.stringValue == "1 of 3")
  #expect(peek.view.superview?.frame.width == 560)
  #expect(w.current?.id == "quiet")
  peek.next.invoke()
  #expect(w.peek?.chat == "b" && peek.place.stringValue == "2 of 3")
  w.update(shell(["a", "c"]))
  #expect(peek.chat == "b" && peek.place.stringValue == "2 waiting")
  #expect(w.escapePeek())
  #expect(w.peek == nil)
  #expect(window.firstResponder === editor)
  #expect(w.current?.id == "quiet")
}

@Test @MainActor func peekOpensItsChatAndKeepsTheDraft() throws {
  let (w, window) = try stage(width: 600)
  defer { window.close() }
  w.peek("b")
  w.layoutSubtreeIfNeeded()
  let peek = try #require(w.peek)
  #expect(peek.view.superview?.frame.width == 540)
  peek.view.replaceComposerPrompt("Use the north trail")
  peek.open.invoke()
  #expect(w.peek == nil)
  #expect(w.focused?.id == "b")
  #expect(w.focused?.draft.text == "Use the north trail")
}
