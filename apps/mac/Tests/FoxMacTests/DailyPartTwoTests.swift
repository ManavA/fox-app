import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

@MainActor
struct DailyPartTwoTests {
  @Test func legacyBackgroundAlertsOffMigratesToIndependentAlertChoices() throws {
    var preferences = Preferences()
    preferences.alerts = false
    let settings = Settings(Workspace(FixtureServer(), preferences, Tabs(), live: false))
    func controls(in view: NSView) -> [NSControl] {
      (view as? NSControl).map { [$0] } ?? view.subviews.flatMap(controls(in:))
    }
    #expect(!controls(in: settings).contains { $0.accessibilityLabel() == "Background alerts" })
    for name in AttentionKind.allCases.map(\.title) {
      let control = try #require(controls(in: settings).first {
        $0.accessibilityLabel() == name
      } as? Choice)
      #expect(control.isEnabled)
      #expect(control.titleOfSelectedItem == "Off")
    }
    let needsYou = try #require(controls(in: settings).first {
      $0.accessibilityLabel() == "Needs you"
    } as? Choice)
    needsYou.selectItem(withTitle: "Quiet")
    needsYou.change()
    let saved = try JSONDecoder().decode(
      Preferences.self, from: JSONEncoder().encode(settings.workspace.p))
    #expect(saved.alerts == nil)
    #expect(saved.alertMode(.request) == .quiet)
    #expect(saved.alertMode(.finished) == .off)
    #expect(saved.alertMode(.failed) == .off)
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

  @Test func sendShortcutActsOnTheComposerAndRoundTrips() throws {
    let workspace = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
    let settings = Settings(workspace)
    settings.select(.chat)
    func choices(_ view: NSView) -> [Choice] {
      (view as? Choice).map { [$0] } ?? view.subviews.flatMap(choices(_:))
    }
    let picker = try #require(choices(settings).first { $0.accessibilityLabel() == "Send shortcut" })
    #expect(picker.itemTitles == ["Enter", "⌘ + Enter for multiline prompts", "⌘ + Enter always"])
    picker.selectItem(withTitle: "⌘ + Enter for multiline prompts")
    picker.change()
    let saved = try JSONDecoder().decode(
      Preferences.self, from: JSONEncoder().encode(workspace.p))
    let editor = Editor(frame: .zero)
    editor.sendShortcut = saved.effectiveSendShortcut
    var submitted = 0
    editor.submit = { submitted += 1 }
    func pressReturn(_ flags: NSEvent.ModifierFlags = []) throws {
      let enter = try #require(NSEvent.keyEvent(
        with: .keyDown, location: .zero, modifierFlags: flags, timestamp: 0,
        windowNumber: 0, context: nil, characters: "\r", charactersIgnoringModifiers: "\r",
        isARepeat: false, keyCode: 36))
      editor.keyDown(with: enter)
    }
    editor.string = "one line"
    try pressReturn()
    #expect(submitted == 1)
    editor.string = "two\nlines"
    try pressReturn()
    #expect(submitted == 1)
    try pressReturn(.command)
    #expect(submitted == 2)
  }

  @Test func chatDetailChangesExistingAndNewToolRows() {
    let transcript = Transcript(Style(Preferences()))
    var tool = ChatMessage(
      id: "command", role: .tool, text: "Run tests", createdAt: .now,
      detail: .tool(input: "swift test", output: "Passed", exitCode: 0))
    tool.state = .completed
    transcript.accept(.snapshot([tool]))
    transcript.setChatDetail(.everything)
    #expect(transcript.detailIsOpen(tool))
    transcript.toggle(tool.id)
    #expect(!transcript.detailIsOpen(tool))
    transcript.setChatDetail(.brief)
    #expect(!transcript.detailIsOpen(tool))
    #expect(!ChatDetail.brief.opensGroup(stepCount: 2))
    #expect(ChatDetail.normal.opensGroup(stepCount: 2))
    #expect(!ChatDetail.normal.opensGroup(stepCount: 6))
  }

  @Test func sharedKeybindingMatchesTheServerCondition() throws {
    let config = try JSONDecoder().decode(SettingsKeybindings.self, from: Data(
      #"""
      {"keybindings":[{"command":"commandPalette.toggle",
       "shortcut":{"key":"k","metaKey":false,"ctrlKey":false,"altKey":false,"shiftKey":false,"modKey":true},
       "whenAst":{"type":"not","node":{"type":"identifier","name":"terminalFocus"}}}]}
      """#.utf8))
    let rule = try #require(config.keybindings.first)
    #expect(rule.target.key == "mod+k")
    #expect(rule.target.when == "!terminalFocus")
    #expect(rule.whenAst?.matches(["terminalFocus": false]) == true)
    #expect(rule.whenAst?.matches(["terminalFocus": true]) == false)
    #expect(rule.shortcut.binding?.flags == NSEvent.ModifierFlags.command.rawValue)
  }

  @Test func settingsFrameFitsTheSmallWorkspace() throws {
    let workspace = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
    let frame = SettingsWindow(workspace)
    defer { frame.close() }
    frame.setContentSize(NSSize(width: 900, height: 600))
    frame.settings.layoutSubtreeIfNeeded()
    let settings = frame.settings
    #expect(settings.title.stringValue == "Settings / General")
    #expect(settings.header.frame.width == 660)
    #expect(settings.header.bounds.contains(settings.closeButton.frame))
    #expect(settings.navigation.frame.height > 500)
    settings.search.stringValue = "send shortcut"
    settings.openSearchResult()
    settings.layoutSubtreeIfNeeded()
    #expect(settings.page == .chat)
    #expect(settings.targetRow == nil)
  }

  @Test func chatAttachmentScalingPreservesSmallerImagesAndBoundsLargerOnes() throws {
    func attachment(width: Int, height: Int) throws -> FoxMac.Attachment {
      let bitmap = try #require(NSBitmapImageRep(
        bitmapDataPlanes: nil, pixelsWide: width, pixelsHigh: height,
        bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
        colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 32))
      let bytes = try #require(bitmap.representation(using: .png, properties: [:]))
      return FoxMac.Attachment(name: "Picture.png", bytes: bytes)
    }
    let small = try attachment(width: 100, height: 60)
    #expect(small.scaledImage() == small)
    let large = try attachment(width: 2500, height: 125)
    let image = try #require(NSBitmapImageRep(data: large.scaledImage().data))
    #expect(image.pixelsWide == 2000)
    #expect(image.pixelsHigh == 100)
  }

  @Test func chatLookAndDiffColorsChangeRenderedStyle() {
    var preferences = Preferences()
    let standard = Style(preferences, offscreen: true, systemDark: false)
    preferences.appLook = .monospace
    preferences.chatWidth = .full
    preferences.diffColors = .blueOrange
    let monospace = Style(preferences, offscreen: true, systemDark: false)
    #expect(monospace.font().isFixedPitch)
    #expect(!standard.font().isFixedPitch)
    #expect(monospace.column > standard.column)
    #expect(monospace.codeAdded != standard.codeAdded)
    #expect(monospace.codeRemoved != standard.codeRemoved)
  }

  @Test func classicThemeIsSelectableAndRestoresBothAppearances() throws {
    var preferences = Preferences()
    preferences.chooseTheme(.classic, for: .system)
    let saved = try JSONDecoder().decode(Preferences.self, from: JSONEncoder().encode(preferences))
    #expect(saved.theme(for: .light) == .classic)
    #expect(saved.theme(for: .dark) == .classic)
    #expect(Look.settingsChoices.firstIndex(of: .classic) == 1)
    #expect(Style(saved, offscreen: true, systemDark: true).canvas == NSColor(rgb: 0))
  }

  @Test func composerMarkdownChangesPresentationAndKeepsTheOriginalPrompt() throws {
    let editor = Editor(frame: .zero)
    let style = Style(Preferences())
    let text = "Try `swift test`"
    editor.setPrompt(text, style: style)
    let layout = try #require(editor.layoutManager)
    let font = layout.temporaryAttribute(.font, atCharacterIndex: 5, effectiveRange: nil) as? NSFont
    #expect(font?.isFixedPitch == true)
    #expect(editor.promptText == text)
    editor.showsMarkdown = false
    editor.styleMarkdown(style)
    #expect(layout.temporaryAttribute(.font, atCharacterIndex: 5, effectiveRange: nil) == nil)
    #expect(editor.promptText == text)
  }

  #if !FOX_STORE
    @Test func projectCloneDestinationUsesHostLayoutOnlyWhenEnabled() {
      #expect(Workspace.suggestedClonePath(
        "git@github.com:owner/repo.git", base: "~/work", grouped: true) == "~/work/github.com/owner/repo")
      #expect(Workspace.suggestedClonePath(
        "https://github.com/owner/repo.git", base: nil, grouped: false) == "~/repo")
      #expect(Workspace.suggestedClonePath(
        "https://github.com/../repo.git", base: "~/work", grouped: true).isEmpty)
    }
  #endif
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
