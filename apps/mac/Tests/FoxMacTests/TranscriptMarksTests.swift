import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

@Suite(.serialized) @MainActor struct TranscriptMarksTests {
  static func diff(_ id: String, _ path: String) -> ChatMessage {
    ChatMessage(id: id, role: .diff, text: path, createdAt: .now, additions: 1, deletions: 0,
      detail: .diff(path: "/sample/" + path, patch: "@@ -1 +1 @@\n-a\n+b"))
  }

  static func long(_ turns: Int = 12) -> [ChatMessage] {
    var rows = [ChatMessage]()
    for turn in 0..<turns {
      rows.append(LookFixture.user("prompt-\(turn)", "Check trail number \(turn + 1)"))
      if turn == 2 { rows += [diff("edit-a", "map/legend.ts"), diff("edit-b", "map/scale.ts"), diff("edit-c", "map/legend.ts")] }
      if turn == 4 { rows.append(LookFixture.approval("ask", "npm test", at: 1, run: "run-4", decision: .accept)) }
      if turn == 6 {
        rows.append(ChatMessage(id: "broken", role: .system, text: "The connection to the model was lost.", createdAt: .now,
          state: .failed, failureClass: "transport_error"))
      }
      if turn == 7 { rows.append(LookFixture.command("bad-test", "npm test", at: 2, run: "run-7", exit: 1, state: .failed)) }
      rows.append(ChatMessage(id: "answer-\(turn)", role: .assistant,
        text: (1...6).map { "Trail \(turn + 1) has a clear sign at post \($0)." }.joined(separator: "\n\n"), createdAt: .now))
    }
    return rows
  }

  private func transcript(_ width: CGFloat = 1000, rows: [ChatMessage] = long()) -> Transcript {
    let view = Transcript(Style(Preferences()))
    view.frame = NSRect(x: 0, y: 0, width: width, height: 700)
    view.accept(.snapshot(rows))
    view.layoutSubtreeIfNeeded()
    return view
  }

  @Test func everyMessageOfThePersonHasAMarkAndSoDoTheOtherThreeKinds() {
    let marks = TranscriptMark.find(in: Self.long())
    #expect(marks.filter { $0.kind == .prompt }.count == 12)
    #expect(marks.filter { $0.kind != .prompt }.map(\.id) == ["edit-c", "ask", "broken"])
    #expect(marks.map(\.index) == marks.map(\.index).sorted())
    var waiting = LookFixture.user("later", "Later", state: .queued)
    waiting.state = .queued
    #expect(TranscriptMark.find(in: [waiting]).isEmpty)
  }

  @Test func theMarksStandAtTheRightEdgeBesideTheText() {
    let view = transcript()
    let marks = view.turnNavigation
    #expect(!marks.isHidden && marks.marks.count == 15 && marks.slots == 15)
    let lane = Measures.chatColumn(in: view.contentSize.width, maximum: view.style.column)
    #expect(marks.frame.minX >= lane.maxX && marks.frame.maxX == view.contentSize.width - TranscriptNavigation.scroller)
    #expect(marks.previous.alphaValue == 0 && marks.next.alphaValue == 0)
    #expect(marks.alphaValue == 1 && marks.strips.allSatisfy { $0.frame.width <= 8 && marks.bounds.contains($0.frame) })
    #expect(transcript(600).turnNavigation.isHidden)
    #expect(transcript(rows: Array(Self.long(1))).turnNavigation.isHidden)
  }

  @Test func aMarkTellsItsTextAndLeadsToItsPlace() {
    let view = transcript()
    view.scrollToStart()
    let words = view.turnNavigation.marks.indices.map { view.markWords($0) }
    #expect(words[0].title == "Check trail number 1")
    #expect(words[0].more?.hasPrefix("Trail 1 has a clear sign") == true)
    #expect(words.contains { $0.title == "2 files changed" && $0.more == "legend.ts, scale.ts" })
    #expect(words.contains { $0.title == "Question" && $0.more == "npm test" })
    #expect(words.contains { $0.title == "Error" && $0.more == "The connection to the model was lost." })
    let marks = view.turnNavigation
    let last = marks.marks.count - 1
    #expect(marks.mark(at: marks.middle(of: last)) == last && marks.mark(at: marks.middle(of: 0)) == 0)
    marks.activate(last)
    #expect(view.contentView.bounds.minY == 0)
    let all = marks.accessibilityChildren() ?? []
    #expect(all.first as? NSView === marks.previous && all.last as? NSView === marks.next)
    let children: [TranscriptMarkElement]? = all.compactMap { $0 as? TranscriptMarkElement }
    #expect(children?.count == marks.marks.count)
    #expect(children?.contains { $0.accessibilityLabel() == "Jump to message: Error: The connection to the model was lost." } == true)
    #expect(children?[0].accessibilityLabel() == "Jump to message: Check trail number 1")
    _ = children?[9].accessibilityPerformPress()
    #expect(view.contentView.bounds.minY > 0)
  }

  @Test func theKeysWalkTheMarks() throws {
    let view = transcript()
    view.scrollToStart()
    let marks = view.turnNavigation
    func press(_ code: UInt16) throws {
      marks.keyDown(with: try #require(NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: [], timestamp: 0,
        windowNumber: 0, context: nil, characters: "", charactersIgnoringModifiers: "", isARepeat: false, keyCode: code)))
    }
    try press(119)
    #expect(marks.active == marks.marks.count - 1)
    try press(126)
    #expect(marks.active == marks.marks.count - 2)
    try press(36)
    #expect(view.contentView.bounds.minY > 0)
    try press(53)
    #expect(marks.active == nil)
  }

  @Test func manyMarksShareStripsAndTheStrongerKindStays() {
    let view = transcript(rows: Self.long(300))
    let marks = view.turnNavigation
    #expect(marks.marks.count == 303 && marks.slots < 110 && marks.slots > 20)
    #expect(marks.frame.minY >= 0 && marks.frame.maxY <= view.contentSize.height - Measures.jumpLane)
    #expect(marks.slot(302) == marks.slots - 1)
  }

  @Test func aNewMessageAddsItsMark() {
    let view = transcript()
    let before = view.turnNavigation.marks.count
    view.accept(.upsert(LookFixture.user("fresh", "One more")))
    view.flush()
    view.layoutSubtreeIfNeeded()
    #expect(view.turnNavigation.marks.count == before + 1)
  }

  @Test func voiceOverFindsAMarkWhereItIsDrawn() throws {
    _ = NSApplication.shared
    let window = NSWindow(contentRect: NSRect(x: 100, y: 100, width: 1000, height: 700), styleMask: .borderless, backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    defer { window.close() }
    let view = transcript()
    window.contentView?.addSubview(view)
    let marks = view.turnNavigation
    let elements = (marks.accessibilityChildren() ?? []).compactMap { $0 as? TranscriptMarkElement }
    for index in [0, elements.count - 1] {
      let drawn = window.convertToScreen(marks.convert(NSRect(x: 0, y: marks.middle(of: index), width: 1, height: 0), to: nil))
      #expect(abs(elements[index].accessibilityFrame().midY - drawn.midY) < 1)
    }
  }
}
