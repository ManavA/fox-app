import AppKit
import FoxKit
import Testing

@testable import FoxMac

@MainActor
struct DailyPartTwoTests {
  @Test func backgroundAlertsDisableTheirDependentControls() throws {
    var preferences = Preferences()
    preferences.alerts = false
    let settings = Settings(Workspace(FixtureServer(), preferences, Tabs(), live: false))
    func controls(in view: NSView) -> [NSControl] {
      (view as? NSControl).map { [$0] } ?? view.subviews.flatMap(controls(in:))
    }
    let alert = try #require(controls(in: settings).first {
      $0.accessibilityLabel() == "Background alerts"
    } as? NSSwitch)
    #expect(alert.state == .off)
    #expect(alert.isEnabled)
    for name in AttentionKind.allCases.map(\.title) {
      let control = try #require(controls(in: settings).first { $0.accessibilityLabel() == name })
      #expect(!control.isEnabled)
    }
  }

  @Test func narrowSplitCanShowEitherPaneWithoutChangingItsLayout() {
    let chat = Pane.chat("chat")
    let terminal = Pane.terminal("chat", "terminal")
    let split = Layout.pane(chat).adding(terminal, beside: chat, down: false)
    let narrow = CGRect(x: 0, y: 0, width: 460, height: 640)
    let wide = CGRect(x: 0, y: 0, width: 1000, height: 640)
    #expect(split.presentation(in: narrow, focused: chat) == .pane(chat))
    #expect(split.presentation(in: narrow, focused: terminal) == .pane(terminal))
    #expect(split.presentation(in: wide, focused: terminal) == split)
    #expect(split.leaves == [chat, terminal])
  }
}

extension DailyPartTwoTests {
  @Test func sourcePreviewKeepsItsLineNumbersAcrossBlankLines() {
    let source = ProjectFilesView.numbered("one\n\nthree\n", style: Style(Preferences()), language: "txt")
    #expect(source.string == "1  one\n2  \n3  three\n4  ")
  }
}

extension DailyPartTwoTests {
  @Test func composerChipsKeepTheOriginalWireText() {
    let editor = Editor(frame: .zero)
    let text = "Check " + Conversation.fileReference("sources/a [copy].swift") + " today"
    editor.setPrompt(text, style: Style(Preferences()))
    #expect(editor.string == "Check \u{fffc} today")
    #expect(editor.promptText == text)
  }
}

extension DailyPartTwoTests {
  @Test func systemLanguageUsesTheFirstSupportedPreference() {
    #expect(NativeStrings.language(preferred: ["nl-NL", "fr-CA", "en"]) == "fr")
    #expect(NativeStrings.language(preferred: ["pt-BR"]) == "pt-BR")
    #expect(NativeStrings.language(preferred: ["nl-NL"]) == "en")
  }
}

extension DailyPartTwoTests {
  @Test func splitDiffAlignsContextAfterUnequalChanges() {
    let columns = SplitDiff.columns("@@ -1,3 +1,2 @@\n-a\n-b\n+c\n same")
    #expect(columns.old == "@@ -1,3 +1,2 @@\n-a\n-b\n same")
    #expect(columns.new == "@@ -1,3 +1,2 @@\n+c\n\n same")
  }
}

extension DailyPartTwoTests {
  @Test func announcementsFollowRunAndRequestTransitions() async throws {
    var stream = FixtureServer(sample: true).shell().makeAsyncIterator()
    let state = try #require(try await stream.next())
    var idle = try #require(state.chats.first)
    idle.status = .idle
    idle.activeRunID = nil
    var running = idle
    running.status = .working
    running.activeRunID = "active-run"
    #expect(Attention.runAnnouncements(previous: idle, current: running) == ["Run started"])
    #expect(Attention.runAnnouncements(previous: running, current: running).isEmpty)
    var waiting = running
    waiting.status = .needsYou
    waiting.requestID = "approval"
    #expect(Attention.runAnnouncements(previous: running, current: waiting) == ["Needs your answer"])
    var finished = running
    finished.status = .done
    finished.activeRunID = nil
    #expect(Attention.runAnnouncements(previous: running, current: finished) == ["Run finished"])
  }

  @Test func projectsCanReorderAndRestore() async throws {
    let fixture = FixtureServer()
    var stream = fixture.shell().makeAsyncIterator()
    let state = try #require(try await stream.next())
    var preferences = Preferences()
    preferences.boringSidebarEnabled = true
    let workspace = Workspace(fixture, preferences, Tabs(), live: false)
    workspace.update(state)
    workspace.sidebarListSwitch.performClick(nil)
    let first = state.projects[0].id, second = state.projects[1].id
    workspace.moveProject(second, before: first)
    #expect(workspace.sidebar.entries.compactMap(\.project).map(\.id) == [second, first])
    let restored = try JSONDecoder().decode(Tabs.self, from: JSONEncoder().encode(workspace.tabs))
    #expect(restored.projectOrder == [second, first])
  }
}

extension DailyPartTwoTests {
  @Test func completionDuringSnoozeStaysQuietAfterWake() async throws {
    var stream = FixtureServer().shell().makeAsyncIterator()
    let state = try #require(try await stream.next())
    var chat = try #require(state.chats.first)
    let began = Date(timeIntervalSince1970: 100)
    chat.snoozedAt = began
    chat.snoozedUntil = began.addingTimeInterval(60)
    chat.resultAt = began.addingTimeInterval(10)
    #expect(Attention.snoozedForCompletion(chat, now: began.addingTimeInterval(80)))
    chat.resultAt = began.addingTimeInterval(70)
    #expect(!Attention.snoozedForCompletion(chat, now: began.addingTimeInterval(80)))
  }
}
