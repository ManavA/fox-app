import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

@Suite(.serialized) @MainActor struct ReaderPlaceTests {
  private func chat() throws -> (NSWindow, Workspace, Conversation) {
    let window = LookFixture.Window(contentRect: NSRect(x: 0, y: 0, width: 1000, height: 700),
      styleMask: [.titled], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    let workspace = try LookFixture.workspace(window, Preferences())
    workspace.layoutSubtreeIfNeeded()
    let chat = try #require(workspace.focused)
    chat.transcript.accept(.snapshot(rows(30)))
    chat.transcript.scrollToEnd()
    return (window, workspace, chat)
  }

  private func rows(_ count: Int) -> [ChatMessage] {
    (0..<count).flatMap { n -> [ChatMessage] in
      var answer = ChatMessage(id: "answer-\(n)", role: .assistant, text: "Answer \(n)\n\nA second line.",
        createdAt: LookFixture.start.addingTimeInterval(Double(n * 60 + 9)), runID: "run-\(n)")
      answer.runState = "completed"
      answer.runCompletedAt = answer.createdAt
      return [LookFixture.user("ask-\(n)", "Question \(n)", at: Double(n * 60), run: "run-\(n)"), answer]
    }
  }

  private func wheel(_ lines: Int32) throws -> NSEvent {
    let event = try #require(CGEvent(scrollWheelEvent2Source: nil, units: .line, wheelCount: 1, wheel1: lines, wheel2: 0, wheel3: 0))
    return try #require(NSEvent(cgEvent: event))
  }

  @Test func theWheelLeavesTheEndAndNewTextDoesNotPullBack() async throws {
    let (window, _, chat) = try chat()
    defer { window.close() }
    let view = chat.transcript
    #expect(view.following)
    let end = view.contentView.bounds.minY
    let event = try wheel(1)
    #expect(event.phase.isEmpty && event.momentumPhase.isEmpty && event.scrollingDeltaY > 0)
    view.scrollWheel(with: event)
    #expect(!view.following)
    for n in 0..<10 {
      var row = rows(30).last!
      row.text += String(repeating: "\n\nMore text.", count: n + 1)
      view.accept(.upsert(row))
      view.flush()
      if n < 5 { view.scrollWheel(with: event) }
      try await Task.sleep(for: .milliseconds(30))
    }
    try await Task.sleep(for: .milliseconds(300))
    #expect(view.contentView.bounds.minY < end, "\(view.contentView.bounds.minY) \(end)")
    view.scrollToEnd()
    #expect(view.following)
  }

  @Test func scrollingDownToTheEndFollowsAgain() throws {
    let (window, _, chat) = try chat()
    defer { window.close() }
    let view = chat.transcript
    let end = view.contentView.bounds.minY
    view.contentView.scroll(to: NSPoint(x: 0, y: end - 2))
    #expect(!view.following)
    view.contentView.scroll(to: NSPoint(x: 0, y: end))
    #expect(view.following)
  }
}
