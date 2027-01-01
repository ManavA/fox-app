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
    // AppKit moves a wheel step with the display, which stands still while the screen is locked.
    #expect(view.contentView.bounds.minY <= end, "\(view.contentView.bounds.minY) \(end)")
    #expect(!view.following && view.sheet.frame.height - view.contentView.bounds.maxY > 100)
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

  @Test func styleAndAmountKeepTheTopLine() throws {
    let (window, workspace, first) = try chat()
    defer { window.close() }
    func top(_ view: Transcript) throws -> (String, CGFloat) {
      let mark = try #require(view.readingMarks().first { mark in
        mark.visible && view.items.first { $0.id == mark.id }?.isTranscriptWork == false })
      return (mark.id, try #require(view.screenPosition(of: mark.id)))
    }
    first.transcript.scrollToMessage("ask-20")
    let place = try top(first.transcript)
    workspace.setChatDetail(.everything)
    #expect(try #require(first.transcript.screenPosition(of: place.0)) == place.1)
    var other = workspace.p
    other.appLook = .terminal
    workspace.apply(other)
    workspace.layoutSubtreeIfNeeded()
    let next = try #require(workspace.focused)
    #expect(next !== first)
    if next.transcript.items.isEmpty { next.transcript.accept(.snapshot(rows(30))) }
    workspace.layoutSubtreeIfNeeded()
    #expect(try #require(next.transcript.screenPosition(of: place.0)) == place.1)
  }

  @Test(arguments: [320, 700]) func codeWithOtherSignsIsShownWhole(_ width: CGFloat) throws {
    let row = MessageRow()
    let source = "✔ total_ms 4\n✔ sum 5 ✅\nℹ tests 2 日本\nℹ duration_ms 41.25"
    let message = ChatMessage(id: "code", role: .assistant, text: "```\n\(source)\n```", createdAt: .now)
    let card = row.renderBlocks(message, Style(Preferences()), width)
    card.layoutSubtreeIfNeeded()
    let text = try #require(lookViews(card).compactMap { $0 as? NSTextView }.first)
    let scroll = try #require(text.enclosingScrollView)
    let used = try #require(text.layoutManager).usedRect(for: try #require(text.textContainer))
    #expect(text.string.contains("duration_ms"))
    #expect(scroll.frame.height >= used.maxY + text.textContainerOrigin.y)
    #expect(card.bounds.height >= scroll.frame.maxY)
  }

  @Test func tableColumnsFollowTheirContent() throws {
    let row = MessageRow()
    let long = "The invoice total now adds the tax after the discount and rounds only once at the end of the sum."
    let table = "| File | What changed |\n| --- | --- |\n| a.js | \(long) \(long) |\n| b.js | \(long) |"
    let card = row.renderBlocks(ChatMessage(id: "table", role: .assistant, text: table, createdAt: .now), Style(Preferences()), 700)
    let text = try #require(lookViews(card).compactMap { $0 as? TranscriptText }.first)
    #expect(text.frame.width == 700)
    let storage = try #require(text.textStorage)
    var blocks = [NSTextTableBlock]()
    storage.enumerateAttribute(.paragraphStyle, in: NSRange(location: 0, length: storage.length)) { style, _, _ in
      if let block = (style as? NSParagraphStyle)?.textBlocks.first as? NSTextTableBlock { blocks.append(block) }
    }
    let first = try #require(blocks.first { $0.startingColumn == 0 }), second = try #require(blocks.first { $0.startingColumn == 1 })
    #expect(first.contentWidth * 5 < second.contentWidth)
    #expect(blocks.filter { $0.startingRow == 2 }.allSatisfy { $0.width(for: .border, edge: .maxY) == 0 })
    #expect(first.width(for: .border, edge: .maxY) == 1)
  }

  @Test func theWorkingLineSaysWhatRunsNow() {
    let view = Transcript(Style(Preferences()))
    view.frame = NSRect(x: 0, y: 0, width: 700, height: 600)
    var step = LookFixture.command("step", "node --test invoice.test.js", at: 2, run: "run", output: "")
    step.state = .running
    step.detail = .tool(input: "node --test invoice.test.js", output: nil, exitCode: nil)
    step.runState = "running"
    view.accept(.snapshot([LookFixture.user("ask", "Fix the sum", at: 0, run: "run"), step]))
    let titles = lookViews(view).compactMap { ($0 as? ActivityRow)?.verb.stringValue }
    #expect(titles.contains { $0.hasPrefix("Working for") && $0.hasSuffix(" · Runs node --test invoice.test.js") }, "\(titles)")
  }

  @Test func longOutputStopsAtSixteenLines() throws {
    let row = MessageRow()
    let state = TranscriptOutputState()
    let output = (1...120).map { $0 == 1 ? "line 1\u{2028}continued" : "line \($0)" }.joined(separator: "\n")
    let card = row.outputCard(command: nil, output: output, style: Style(Preferences()), width: 600, state: state, resize: {})
    let text = try #require(lookViews(card).compactMap { $0 as? NSTextView }.first)
    #expect(text.string.components(separatedBy: "\n").count == 16)
    #expect(text.string.hasSuffix("line 120"))
    let label = (text.string as NSString).range(of: "Show 105 more lines")
    try #require(label.location != NSNotFound)
    #expect(text.string.components(separatedBy: "\n")[8] == "Show 105 more lines")
    let link = try #require(text.attributedString().attribute(.link, at: label.location, effectiveRange: nil))
    #expect(text.delegate?.textView?(text, clickedOnLink: link, at: label.location) == true)
    #expect(state.allLines)
  }
}

extension ReaderPlaceTests {
  @Test func aNarrowCommandRowKeepsTheWholeStepWord() {
    let width: CGFloat = 130
    let row = ActivityRow()
    let style = Style(Preferences(), offscreen: true)
    _ = row.bind(width: width, style: style, title: "Runs", value: "git status --untracked-files=all",
      running: true, command: true, open: false, step: true) {}
    #expect(row.verb.frame.width >= ceil(row.verb.intrinsicContentSize.width))
    #expect(row.subject.frame.minX >= row.verb.frame.maxX)
    #expect(row.subject.frame.maxX < width)
  }
}
