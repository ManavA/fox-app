import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

@MainActor
private func parityViews(_ view: NSView) -> [NSView] {
  view.subviews + view.subviews.flatMap(parityViews)
}

@Test @MainActor func conversationPromptDisclosure() throws {
  let transcript = Transcript(Style(Preferences()))
  transcript.frame = NSRect(x: 0, y: 0, width: 820, height: 480)
  let prompt = ChatMessage(
    id: "prompt", role: .user,
    text: Array(repeating: "Check the fixture before the release.", count: 12).joined(
      separator: "\n"),
    createdAt: .now)
  transcript.accept(.snapshot([prompt]))
  func button(_ label: String) -> NSButton? {
    parityViews(transcript).compactMap { $0 as? NSButton }.first {
      $0.accessibilityLabel() == label
    }
  }
  let folded = transcript.sheet.subviews.first?.frame.height ?? 0
  try #require(button("Show full message")).performClick(nil)
  #expect((transcript.sheet.subviews.first?.frame.height ?? 0) > folded)
  try #require(button("Show less")).performClick(nil)
  #expect(transcript.sheet.subviews.first?.frame.height == folded)
}

@Test @MainActor func conversationPendingAttachmentAndAutomation() throws {
  let transcript = Transcript(Style(Preferences()))
  transcript.frame = NSRect(x: 0, y: 0, width: 820, height: 480)
  let file = FoxKit.Attachment(
    type: .image, id: "sample-image", name: "Sample.png",
    mimeType: "image/png", sizeBytes: 24)
  let pending = ChatMessage.outgoing(id: "local", text: "Checking the sample", attachments: [file])
  transcript.accept(.snapshot([pending]))
  #expect(
    parityViews(transcript).compactMap { $0 as? NSTextField }
      .contains { $0.stringValue == "Sending…" })
  let uploading = try #require(
    parityViews(transcript).compactMap { $0 as? NSButton }
      .first { $0.accessibilityLabel() == "Sending attachment" })
  #expect(!uploading.isEnabled)

  let scheduled = ChatMessage(
    id: "scheduled-task-message:sample:30:scheduled", role: .user,
    text: "[Triggered by schedule task: Sample]\n\nCheck the sample.", createdAt: .now,
    attachments: [file])
  transcript.accept(.snapshot([scheduled]))
  let views = parityViews(transcript)
  #expect(views.compactMap { $0 as? NSTextField }.contains { $0.stringValue == "Automation" })
  #expect(views.contains { $0.accessibilityLabel() == "Preview Sample.png" })
  #expect(views.contains { $0.accessibilityLabel() == "Download Sample.png" })
  #expect(views.contains { $0.accessibilityLabel() == "Copy prompt link" && $0.alphaValue == 0 })
}

@Test @MainActor func conversationOmitsEmptyStreamingAnswer() {
  let transcript = Transcript(Style(Preferences()))
  transcript.frame = NSRect(x: 0, y: 0, width: 820, height: 480)
  let empty = ChatMessage(
    id: "answer", role: .assistant, text: "", createdAt: .now, streaming: true)
  transcript.accept(.snapshot([empty]))
  #expect(transcript.mounted == 0)
  var completed = empty
  completed.streaming = false
  transcript.accept(.upsert(completed))
  transcript.flush()
  #expect(
    parityViews(transcript).compactMap { $0 as? NSTextField }
      .contains { $0.stringValue == "(empty response)" })

  completed.runID = "active"
  let command = ChatMessage(
    id: "tool", role: .tool, text: "git diff", createdAt: .now,
    isCommand: true, runID: "active", state: .running,
    detail: .tool(input: "git diff", output: nil, exitCode: nil))
  transcript.accept(.snapshot([completed, command]))
  #expect(
    !parityViews(transcript).compactMap { $0 as? NSTextField }
      .contains { $0.stringValue == "(empty response)" && !$0.isHiddenOrHasHiddenAncestor })
}

@Test @MainActor func conversationFoldsRunAndKeepsFailedOutputInWorkGroup() throws {
  let transcript = Transcript(Style(Preferences()))
  transcript.frame = NSRect(x: 0, y: 0, width: 1000, height: 650)
  let started = Date(timeIntervalSince1970: 10_000)
  let commands = (0..<5).map { index in
    ChatMessage(
      id: "command-\(index)", role: .tool, text: "Command", createdAt: started,
      duration: 2, isCommand: true, runID: "run", state: index == 1 ? .failed : .completed,
      detail: .tool(
        input: "git diff \(index)", output: index == 1 ? "Fixture failed" : nil,
        exitCode: index == 1 ? 1 : 0))
  }
  let answer = ChatMessage(
    id: "answer", role: .assistant, text: "Done.",
    createdAt: started.addingTimeInterval(39), runID: "run")
  transcript.accept(.snapshot(commands + [answer]))
  func button(_ prefix: String) -> NSButton? {
    parityViews(transcript).compactMap { $0 as? NSButton }
      .first { $0.accessibilityLabel()?.hasPrefix(prefix) == true }
  }
  func text(_ value: String) -> Bool {
    parityViews(transcript).contains { view in
      (view as? NSTextField)?.stringValue.contains(value) == true
        || (view as? NSTextView)?.string.contains(value) == true
    }
  }
  let run = try #require(button("Worked for 39s"))
  #expect(!text("Fixture failed"))
  run.performClick(nil)
  #expect(text("Fixture failed"))
  #expect(text("exit 1"))
  #expect(text("git diff 4"))
  #expect(button("5 steps") != nil)
  try #require(button("Worked for 39s")).performClick(nil)
  #expect(!text("Fixture failed"))
}

@Test @MainActor func conversationPlanOnlyCopyAndDisclosure() throws {
  let transcript = Transcript(Style(Preferences()))
  transcript.frame = NSRect(x: 0, y: 0, width: 820, height: 480)
  let plan = ChatMessage(
    id: "plan", role: .assistant, text: "## Proposed plan\n\n1. Check the fixture.",
    createdAt: .now, proposedPlan: true)
  transcript.accept(.snapshot([plan]))
  func button(_ label: String) -> NSButton? {
    parityViews(transcript).compactMap { $0 as? NSButton }
      .first { $0.accessibilityLabel() == label }
  }
  let before = transcript.sheet.subviews.first?.frame.height ?? 0
  try #require(button("Expand plan")).performClick(nil)
  #expect((transcript.sheet.subviews.first?.frame.height ?? 0) > before)
  #expect(button("Collapse plan") != nil)
  #expect(button("Plan actions") != nil)
  #expect(plan.planMarkdown == "1. Check the fixture.")
  #expect(TranscriptPlan.path("notes/plan.md") == "notes/plan.md")
  #expect(TranscriptPlan.path("../plan.md") == nil)
  #expect(TranscriptPlan.path("/plan.md") == nil)
}

@Test @MainActor func conversationMarkupUsesSeparateProseAndTableWidths() throws {
  let style = Style(Preferences())
  let row = MessageRow()
  let item = ChatMessage(
    id: "answer", role: .assistant,
    text:
      "Run `git diff`. Open `Sources/Fixture.swift:42` with `Node.js`.\n\n| Test | Count |\n| --- | --- |\n| Passed | 12 |\n\n```swift\nlet result = 12\n```",
    createdAt: .now)
  let blocks = row.renderBlocks(item, style, 975)
  let prose = try #require(blocks.subviews.compactMap { $0 as? TranscriptText }.first)
  #expect(prose.frame.width < 975)
  let table = try #require(
    parityViews(blocks).compactMap { $0 as? NSButton }
      .first { $0.accessibilityLabel() == "Copy table" })
  #expect(table.frame.maxX > 900)
  let rich = style.rich(item)
  let source = rich.string as NSString
  #expect(
    rich.attribute(.link, at: source.range(of: "Fixture.swift").location, effectiveRange: nil)
      != nil)
  #expect(
    rich.attribute(.link, at: source.range(of: "Node.js").location, effectiveRange: nil) == nil)
}

@Test @MainActor func conversationQuestionDraftSurvivesDisclosureAndNavigation() throws {
  let palette = Style(Preferences())
  let questions = [
    Question(
      id: "path", text: "Which checks should run?",
      choices: [
        .init(label: "Unit", value: "unit", description: nil),
        .init(label: "UI", value: "ui", description: nil),
        .init(label: "Integration", value: "integration", description: nil),
      ], allowsText: false, multiple: true, minSelections: 2),
    Question(id: "note", text: "Add a note", choices: [], allowsText: true, multiple: false),
  ]
  let state = TranscriptQuestionDraft()
  let first = TranscriptQuestionCard(
    questions, state: state, style: palette,
    width: 540, submit: { _ in }, dismiss: nil, attach: nil, refresh: {})
  #expect(!first.primary.isEnabled)
  try #require(
    parityViews(first).compactMap { $0 as? NSButton }
      .first { $0.accessibilityLabel() == "Unit" }
  ).performClick(nil)
  try #require(
    parityViews(first).compactMap { $0 as? NSButton }
      .first { $0.accessibilityLabel() == "UI" }
  ).performClick(nil)
  #expect(first.primary.isEnabled)
  first.primary.performClick(nil)
  #expect(state.index == 1)
  #expect(state.answer(questions[0]) == .choices(["unit", "ui"]))
  let second = TranscriptQuestionCard(
    questions, state: state, style: palette,
    width: 540, submit: { _ in }, dismiss: nil, attach: nil, refresh: {})
  #expect(!second.primary.isEnabled)
  state.text["note"] = "Keep the report."
  try #require(
    parityViews(second).compactMap { $0 as? NSButton }
      .first { $0.accessibilityLabel() == "Previous question" }
  ).performClick(nil)
  #expect(state.index == 0)
  #expect(state.answer(questions[1]) == .text("Keep the report."))
}

@Test @MainActor func conversationTurnNavigationUsesLandmarksAndReturnToLatest() throws {
  let transcript = Transcript(Style(Preferences()))
  transcript.frame = NSRect(x: 0, y: 0, width: 900, height: 290)
  let rows = (0..<20).flatMap { index in
    [
      ChatMessage(id: "prompt-\(index)", role: .user, text: "Prompt \(index)", createdAt: .now),
      ChatMessage(
        id: "answer-\(index)", role: .assistant, text: "Answer \(index)", createdAt: .now),
    ]
  }
  transcript.accept(.snapshot(rows))
  #expect(transcript.following)
  transcript.scrollToStart()
  transcript.setTurnPreview(true)
  #expect(parityViews(transcript).contains { $0.accessibilityLabel() == "Turn preview" })
  transcript.setTurnPreview(false)
  #expect(!parityViews(transcript).contains { $0.accessibilityLabel() == "Turn preview" })
  transcript.stepTurn(1)
  #expect(transcript.contentView.bounds.minY > 0)
  transcript.stepTurn(-1)
  #expect(transcript.contentView.bounds.minY < 20)
  let latest = try #require(
    parityViews(transcript).compactMap { $0 as? NSButton }
      .first { $0.accessibilityLabel() == "Scroll to end" })
  #expect(!latest.isHidden)
  latest.performClick(nil)
  #expect(transcript.following)
  #expect(latest.isHidden)
}

@Test @MainActor func conversationRecoveryRowsExposeOnlySupportedActions() throws {
  let transcript = Transcript(Style(Preferences()))
  transcript.frame = NSRect(x: 0, y: 0, width: 860, height: 560)
  let stale = ChatMessage(
    id: "approval", role: .question, text: "Run the test?", createdAt: .now,
    requestID: "stale", state: .waiting,
    detail: .approval(
      prompt: "Run the test?", command: nil,
      choices: [.init(decision: .accept, label: "Allow once", warning: nil, scope: nil)],
      decision: nil),
    responseCapability: "not_resumable")
  transcript.accept(.snapshot([stale]))
  #expect(stale.responses.isEmpty)
  #expect(
    parityViews(transcript).compactMap { $0 as? NSTextField }.contains {
      $0.stringValue.contains("Provider process is gone")
    })
  #expect(
    TranscriptRecovery.verificationURL("https://accounts.google.com/signin/continue?flow=fixture")
      != nil)
  #expect(
    TranscriptRecovery.verificationURL(
      "https://accounts.google.com.example.org/signin/continue?flow=fixture") == nil)
  #expect(
    TranscriptTestCounts.parse(command: "npm test", output: "Tests: 4 passed, 1 failed")?.passed
      == 4)
  #expect(
    TranscriptTestCounts.parse(command: "cat report.txt", output: "Tests: 4 passed, 1 failed")
      == nil)
}

@Test @MainActor func conversationLoadsPartialOutputAndDiff() async throws {
  let transcript = Transcript(Style(Preferences()))
  transcript.frame = NSRect(x: 0, y: 0, width: 820, height: 480)
  let tool = ChatMessage(
    id: "tool", role: .tool, text: "git diff", createdAt: .now,
    outputOmitted: true, isCommand: true,
    detail: .tool(input: "git diff", output: "Partial output", exitCode: 0))
  let edit = ChatMessage(
    id: "edit", role: .diff, text: "fixture.txt", createdAt: .now,
    detail: .diff(path: "fixture.txt", patch: nil))
  func contains(_ value: String) -> Bool {
    parityViews(transcript).filter { !$0.isHiddenOrHasHiddenAncestor }.contains {
      ($0 as? NSTextField)?.stringValue.contains(value) == true
        || ($0 as? NSTextView)?.string.contains(value) == true
    }
  }
  transcript.fetch = { id in
    if id == "tool" {
      var full = tool
      full.outputOmitted = false
      full.detail = .tool(input: "git diff", output: "Complete output", exitCode: 0)
      return full
    }
    var full = edit
    full.detail = .diff(path: "fixture.txt", patch: "@@ -1 +1 @@\n-before\n+after")
    return full
  }
  transcript.accept(.snapshot([tool, edit]))
  transcript.toggle("tool")
  #expect(contains("Partial output"))
  #expect(contains("Loading…"))
  await transcript.waitForDetail("tool")
  #expect(contains("Complete output"))
  #expect(!contains("Loading…"))

  transcript.toggle("edit")
  #expect(contains("Loading changes…"))
  await transcript.waitForDetail("edit")
  #expect(contains("after"))
  #expect(!contains("Loading changes…"))
}

@Test @MainActor func conversationFindOpensManuallyFoldedFailure() throws {
  let transcript = Transcript(Style(Preferences()))
  transcript.frame = NSRect(x: 0, y: 0, width: 900, height: 520)
  let start = Date(timeIntervalSince1970: 100)
  let rows = [
    ChatMessage(
      id: "first", role: .tool, text: "git status", createdAt: start,
      isCommand: true, runID: "one",
      detail: .tool(input: "git status", output: "Clean", exitCode: 0)),
    ChatMessage(
      id: "note", role: .assistant, text: "Checking another case",
      createdAt: start.addingTimeInterval(1), runID: "one"),
    ChatMessage(
      id: "failure", role: .tool, text: "swift test", createdAt: start.addingTimeInterval(2),
      isCommand: true, runID: "one", state: .failed,
      detail: .tool(input: "swift test", output: "Searchable failure result", exitCode: 1)),
    ChatMessage(
      id: "final", role: .assistant, text: "Complete",
      createdAt: start.addingTimeInterval(4), runID: "one"),
  ]
  transcript.accept(.snapshot(rows))
  transcript.toggleRun("one")
  let failed = try #require(
    parityViews(transcript).compactMap { $0 as? NSButton }.first {
      $0.accessibilityLabel()?.hasPrefix("Collapse $, swift test") == true
    })
  failed.performClick(nil)
  transcript.toggleRun("one")
  transcript.find("Searchable")
  #expect(
    parityViews(transcript).compactMap { $0 as? NSTextView }
      .contains {
        $0.string.contains("Searchable failure result") && !$0.isHiddenOrHasHiddenAncestor
      })
}
