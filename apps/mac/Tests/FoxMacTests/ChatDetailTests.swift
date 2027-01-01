import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

@Suite(.serialized) @MainActor struct ChatDetailTests {
  private func turn(_ n: Int, steps: Int = 4, done: Bool = true) -> [ChatMessage] {
    let run = "run-\(n)"
    let at = Double(n * 100)
    var rows = [LookFixture.user("ask-\(n)", "Question \(n)", at: at, run: run)]
    rows += [ChatMessage(id: "think-\(n)", role: .tool, text: "The sum is rounded once.\nEach line stays exact.", createdAt: LookFixture.start.addingTimeInterval(at + 1),
      runID: run, detail: .thinking)]
    rows += (0..<steps).map { step in
      LookFixture.command("step-\(n)-\(step)", "check \(step)", at: at + 2 + Double(step), run: run,
        output: (0..<40).map { "line \($0)" }.joined(separator: "\n"))
    }
    if done {
      var answer = ChatMessage(id: "answer-\(n)", role: .assistant, text: "Answer \(n)",
        createdAt: LookFixture.start.addingTimeInterval(at + 48), runID: run)
      answer.runState = "completed"
      answer.runCompletedAt = LookFixture.start.addingTimeInterval(at + 48)
      rows.append(answer)
    }
    return rows
  }

  private func transcript(_ rows: [ChatMessage], _ detail: ChatDetail) -> Transcript {
    let view = Transcript(Style(Preferences()))
    view.frame = NSRect(x: 0, y: 0, width: 1000, height: 600)
    view.setChatDetail(detail)
    view.accept(.snapshot(rows))
    view.flush()
    return view
  }

  private func words(_ view: NSView) -> [String] {
    lookViews(view).filter { !$0.isHiddenOrHasHiddenAncestor }.compactMap {
      ($0 as? NSTextField)?.stringValue ?? ($0 as? NSTextView)?.string
    }
  }

  private func row(_ id: String, in view: Transcript) -> CGFloat? {
    view.screenPosition(of: id)
  }

  @Test func theAnswerComesFirstByDefault() {
    let view = Transcript(Style(Preferences()))
    view.frame = NSRect(x: 0, y: 0, width: 1000, height: 600)
    view.accept(.snapshot(turn(0)))
    let shown = words(view)
    #expect(shown.contains("Answer 0"))
    #expect(shown.contains("Worked for 48s, 5 steps"))
    #expect(!shown.contains { $0.contains("check 0") })
    view.toggleRun("run-0")
    #expect(words(view).contains { $0.contains("check 3") })
  }

  @Test func whileTheAgentWorksTheStepsAreLive() {
    let view = transcript(turn(0, done: false), .brief)
    #expect(words(view).contains { $0.contains("check 3") })
  }

  @Test func everyStepOpensStepsAndFullOutputOpensThoughts() {
    let every = transcript(turn(0, steps: 1), .normal)
    #expect(words(every).contains { $0.contains("line 0") && $0.contains("line 39") && !$0.contains("line 20\n") })
    #expect(lookViews(every).contains { ($0 as? NSButton)?.title == "Show all 40 lines" })
    every.scrollToStart()
    #expect(words(every).contains { $0.contains("rounded once") })
    #expect(!words(every).contains { $0.contains("stays exact") })
    let full = transcript(turn(0, steps: 1), .everything)
    #expect(words(full).contains { $0.contains("line 0") && $0.contains("line 39") && !$0.contains("line 20\n") })
    full.scrollToStart()
    #expect(words(full).contains { $0.contains("stays exact") })
  }

  @Test func theTerminalStyleKeepsTheChosenAmount() {
    let view = transcript(turn(0), .brief)
    view.setDetail(.brief, terminal: true)
    #expect(!words(view).contains { $0.contains("check 0") })
    view.setDetail(.everything, terminal: true)
    #expect(words(view).contains { $0.contains("line 0") && $0.contains("line 39") })
  }

  @Test func theLineThatIsReadStaysWhereItIs() throws {
    let view = transcript((0..<12).flatMap { turn($0) }, .brief)
    view.scrollToMessage("answer-6")
    view.flush()
    let before = try #require(row("answer-6", in: view))
    for detail in [ChatDetail.normal, .everything, .brief] {
      view.setChatDetail(detail)
      let now = try #require(row("answer-6", in: view))
      #expect(abs(now - before) < 1, "\(detail)")
    }
  }

  @Test func aTurnThatEndsDoesNotFoldUnderTheReader() throws {
    let before = (0..<6).flatMap { turn($0) }
    let view = transcript(before + turn(6, steps: 40, done: false), .brief)
    view.scrollToMessage("step-6-39")
    view.contentView.scroll(to: NSPoint(x: 0, y: max(0, view.contentView.bounds.minY - 120)))
    view.reflectScrolledClipView(view.contentView)
    view.flush()
    #expect(!view.following)
    let read = ["answer-3", "ask-4", "ask-5", "answer-5"]
    let places = try read.map { try #require(view.screenPosition(of: $0)) }
    #expect(places.allSatisfy { $0 > 0 && $0 < 600 })
    view.accept(.snapshot(before + turn(6, steps: 40)))
    view.flush()
    #expect(try read.map { try #require(view.screenPosition(of: $0)) } == places)
    #expect(words(view).contains("Worked for 48s"), "\(words(view))")
  }

  @Test func theAmountIsSetForOneChatAndTheDefaultForTheOthers() throws {
    let window = LookFixture.Window(contentRect: NSRect(x: 0, y: 0, width: 1000, height: 800),
      styleMask: [.titled], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    defer { window.close() }
    let workspace = try LookFixture.workspace(window, Preferences())
    let chat = try #require(workspace.current?.id)
    #expect(workspace.p.detail(of: chat) == .brief)
    #expect(workspace.chatDetailMenu().items.map(\.title).filter { ChatDetail.allCases.map(\.title).contains($0) }
      == ["Answer first", "Every step", "Full output"])
    workspace.cycleChatDetail()
    #expect(workspace.p.detail(of: chat) == .normal)
    #expect(workspace.p.detail(of: "another") == .brief)
    workspace.cycleChatDetail()
    workspace.cycleChatDetail()
    #expect(workspace.p.detail(of: chat) == .brief)
    workspace.setChatDetail(.everything)
    var next = workspace.p
    next.chatDetail = .normal
    workspace.applySettings(next)
    #expect(workspace.p.detail(of: chat) == .everything)
    #expect(workspace.p.detail(of: "another") == .normal)
  }

  @Test func theAmountOfAChatIsSaved() throws {
    var preferences = Preferences()
    preferences.setDetail(.everything, of: "a")
    #expect(try Preferences.decodeSaved(JSONEncoder().encode(preferences)).detail(of: "a") == .everything)
    preferences.setDetail(.brief, of: "a")
    #expect(preferences.chatDetails?["a"] == nil)
  }
}

@MainActor struct TerminalOutputTests {
  private let s = Style(Preferences())

  @Test func coloursAreDrawnAndCodesAreNot() {
    let value = s.terminalOutput("\u{1B}[32m✓\u{1B}[0m total \u{1B}[1mbold\u{1B}[22m \u{1B}]0;title\u{7}\u{1B}[2Kend", on: s.canvas)
    #expect(value.string.replacingOccurrences(of: "\u{FE0E}", with: "") == "✓ total bold end")
    func ink(_ word: String) -> NSColor? {
      value.attribute(.foregroundColor, at: (value.string as NSString).range(of: word).location, effectiveRange: nil) as? NSColor
    }
    #expect(ink("✓") != ink("total"))
    #expect(ink("end") == ink("total"))
  }

  @Test func aLineWrittenOverKeepsItsLastState() {
    #expect(Style.plainOutput("10%\r50%\r100%\r\ndone\r\n") == "100%\ndone\n")
  }

  @Test func theOutputHasNoHeaderAndOneCopySymbol() {
    let card = MessageRow().outputCard(command: "make", output: "one\ntwo", style: s, width: 500,
      state: TranscriptOutputState(), resize: {})
    #expect(lookViews(card).compactMap { ($0 as? NSButton)?.accessibilityLabel() } == ["Copy output"])
    #expect(card.layer?.borderWidth == 0)
    #expect(card.frame.height < 60)
  }
}

@MainActor struct TranscriptEditTests {
  private let s = Style(Preferences())
  private func edit(_ patch: String, all: Bool = false) -> TranscriptEdit {
    TranscriptEdit(patch, path: "distance.ts", style: s, width: 600, allLines: all, decorate: { value, _ in value }) {}
  }

  @Test func anEditHasNumbersColoursAndMarkedWords() throws {
    let view = edit("@@ -7,2 +7,2 @@\n export function distance() {\n-  return a - b;\n+  return Math.abs(a - b);")
    let text = try #require(lookViews(view).compactMap { $0 as? NSTextView }.first?.textStorage)
    #expect(text.string.components(separatedBy: "\n").map { $0.trimmingCharacters(in: .whitespaces) }
      == ["7  export function distance() {", "8    return a - b;", "8    return Math.abs(a - b);"])
    let mark = (text.string as NSString).range(of: "Math.abs(")
    #expect(text.attribute(.backgroundColor, at: mark.location, effectiveRange: nil) != nil)
    let inks = Set((0..<text.length).compactMap { text.attribute(.foregroundColor, at: $0, effectiveRange: nil) as? NSColor })
    #expect(inks.count > 3)
    #expect(view.subviews.filter { $0.frame.width == 3 }.count == 2)
  }

  @Test func aLongEditShowsTwelveLines() {
    let patch = "@@ -0,0 +1,30 @@\n" + (1...30).map { "+line \($0)" }.joined(separator: "\n")
    #expect(lookViews(edit(patch)).compactMap { ($0 as? NSButton)?.title } == ["Show 18 more lines"])
    #expect(lookViews(edit(patch, all: true)).allSatisfy { !($0 is NSButton) })
  }
}
