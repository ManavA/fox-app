import AppKit
@testable import FoxKit
import Testing

@testable import FoxMac

@MainActor
struct AppearanceSettingsTests {
  @Test func appearanceRowsFollowShippedOrder() throws {
    let workspace = Workspace(FixtureServer(sample: false), Preferences(), Tabs(), live: false)
    let settings = Settings(workspace)
    settings.select(.appearance)
    settings.frame.size = NSSize(width: 1080, height: 760)
    settings.layoutSubtreeIfNeeded()
    let rows = try #require(settings.subviews.compactMap { $0 as? SettingsRows }.first)
    rows.layoutSubtreeIfNeeded()

    let titles = [
      "Look", "Color scheme", "Search themes",
      "Contrast", "Glass opacity", "Shared panel width", "Chat width", "HTML preview width",
      "Sidebar chat rows", "Effort display", "Render math", "Interface font", "Monospace font",
      "Code colors", "Word wrap", "Terminal colors", "Readable terminal colors",
      "Terminal cursor", "Compact tool steps", "Command marks", "Highlight terminal input",
      "Terminal history", "Paste confirmation", "Terminal close confirmation", "Option as Alt",
      "Quick terminal",
    ]
    var last: CGFloat = -1
    for title in titles {
      let offset = try #require(rows.scrollOffset(for: title), "Missing \(title)")
      #expect(offset > last, "Out of order: \(title)")
      last = offset
    }
    #expect(rows.scrollOffset(for: "Option as Meta") == nil)
  }

  @Test func appearanceValuesSurvivePreferenceRoundTrip() throws {
    let input: [String: Any] = [
      "look": "classic", "mode": "Light", "size": 15, "sendReturn": true,
      "agent": "", "model": "",
      "appearanceContrast": 145, "glassOpacity": 95, "sharedPanelWidth": true,
      "htmlPreviewWidth": "full", "effortDisplay": "bars", "mathRenderingEnabled": false,
      "panelAnimationDurationMs": 125, "environmentIdentificationMode": "dev-artwork",
      "fontFamilyCode": "Menlo", "fontSizeCode": 17, "fontFamilyComposer": "Avenir",
      "fontSizePrompt": 19, "fontSmoothing": false, "wordWrap": false, "codeTheme": "github",
      "terminalCursorStyle": "bar", "terminalCursorBlink": false, "terminalReadableColors": true,
      "terminalLook": false, "confirmTerminalPaste": false, "confirmTerminalClose": false,
      "terminalOptionAsAlt": "right",
    ]
    let baseline = try #require(JSONSerialization.jsonObject(
      with: JSONEncoder().encode(Preferences())) as? [String: Any])
    let source = baseline.merging(input) { _, value in value }
    let preferences = try JSONDecoder().decode(
      Preferences.self, from: JSONSerialization.data(withJSONObject: source))
    let result = try #require(JSONSerialization.jsonObject(
      with: JSONEncoder().encode(preferences)) as? NSDictionary)
    for (key, value) in input {
      #expect(result[key] as? NSObject == value as? NSObject, "Lost \(key)")
    }
  }
}

extension AppearanceSettingsTests {
  @Test func appearanceControlsSaveAndResetNativeValues() throws {
    let settings = Settings(Workspace(FixtureServer(), Preferences(), Tabs(), live: false))
    settings.select(.appearance)
    let changes: [(String, String, KeyPath<Preferences, String?>, String)] = [
      ("HTML preview width", "Full", \.htmlPreviewWidth, "full"),
      ("Effort display", "Bars", \.effortDisplay, "bars"),
      ("Code colors", "GitHub", \.codeTheme, "github"),
      ("Terminal colors", "Paper", \.terminalThemeID, "fox-paper"),
      ("Terminal cursor shape", "Underline", \.terminalCursorStyle, "underline"),
      ("Option as Alt", "Right Option", \.terminalOptionAsAlt, "right"),
    ]
    for (name, choice, key, expected) in changes {
      let control = try #require(descendants(settings).compactMap { $0 as? Choice }.first {
        $0.accessibilityLabel() == name
      })
      #expect(control.itemTitles.contains(choice))
      control.selectItem(withTitle: choice)
      control.change()
      #expect(settings.workspace.p[keyPath: key] == expected)
    }

    let switches: [(String, KeyPath<Preferences, Bool?>, Bool)] = [
      ("Shared panel width", \.sharedPanelWidth, true), ("Render math", \.mathRenderingEnabled, false),
      ("Word wrap", \.wordWrap, false), ("Readable terminal colors", \.terminalReadableColors, true),
      ("Blink", \.terminalCursorBlink, false), ("Compact tool steps", \.terminalLook, false),
      ("Paste confirmation", \.confirmTerminalPaste, false),
      ("Terminal close confirmation", \.confirmTerminalClose, false),
    ]
    for (name, key, value) in switches {
      let control = try #require(descendants(settings).compactMap { $0 as? SettingsSwitch }.first {
        $0.accessibilityLabel() == name
      })
      control.state = value ? .on : .off
      control.change?()
      #expect(settings.workspace.p[keyPath: key] == value)
    }

    let contrast = try #require(descendants(settings).compactMap { $0 as? NSSlider }.first {
      $0.accessibilityLabel() == "Contrast"
    })
    contrast.doubleValue = 143
    contrast.sendAction(contrast.action, to: contrast.target)
    #expect(settings.workspace.p.appearanceContrast == 145)
    let reset = try #require(descendants(settings).compactMap { $0 as? ActionButton }.first {
      $0.accessibilityLabel() == "Reset contrast to default"
    })
    reset.run?()
    #expect(settings.workspace.p.appearanceContrast == 100)
  }

  @Test func advancedRowsAndSearchRevealTheirControls() throws {
    let settings = Settings(Workspace(FixtureServer(), Preferences(), Tabs(), live: false))
    settings.select(.appearance)
    func button(_ name: String) -> ActionButton? {
      descendants(settings).compactMap { $0 as? ActionButton }.first { $0.accessibilityLabel() == name }
    }
    func control(_ name: String) -> NSControl? {
      descendants(settings).compactMap { $0 as? NSControl }.first { $0.accessibilityLabel() == name }
    }
    #expect(control("Panel animations") == nil)
    let interface = try #require(button("Interface Advanced"))
    interface.run?()
    #expect(control("Panel animations") is NSSlider)
    #expect(control("Environment identification") is Choice)
    try #require(button("Typography Advanced")).run?()
    let separate = try #require(control("Separate fonts") as? SettingsSwitch)
    separate.state = .on
    separate.change?()
    #expect(settings.workspace.p.separateFonts == true)
    #expect(control("Prompt font family") is Choice)
    #expect(control("Terminal font size") is Choice)
    #expect(control("Font smoothing") is SettingsSwitch)
    settings.select(.appearance, target: "Panel animations")
    #expect(settings.appearanceInterfaceAdvanced)
    settings.themeGallery()?.filter("theme-that-does-not-exist")
    #expect(descendants(settings).contains { ($0 as? NSTextField)?.stringValue == "No theme has that name." })
    settings.themeGallery()?.filter("High contrast")
    #expect(control("High contrast") is AppearanceCard)
  }

  @Test func nativeAppearanceConsumersReadSavedValues() {
    var p = Preferences()
    p.mode = .light
    let standard = Style(p, offscreen: true)
    p.appearanceContrast = 175
    p.glassOpacity = 45
    p.wordWrap = false
    p.htmlPreviewWidth = "full"
    p.mathRenderingEnabled = false
    p.fontSizeCode = 17
    p.separateFonts = true
    p.fontSizePrompt = 19
    p.fontSizeTerminal = 18
    p.codeTheme = "github"
    let custom = Style(p, offscreen: true)
    #expect(custom.line.contrast(with: custom.canvas) > standard.line.contrast(with: standard.canvas))
    #expect(custom.glassOpacity == 0.45)
    #expect(!custom.wordWrap)
    #expect(custom.htmlAttachmentWidth(available: 1400, chat: 780) == 1368)
    #expect(custom.monospaceSize == 17)
    #expect(custom.promptFont().pointSize == 19)
    #expect(custom.terminalFont().pointSize == 18)
    #expect(custom.keyword != standard.keyword)
    let example = ChatMessage(id: "distance", role: .assistant, text: "Distance is $x^2$.", createdAt: .now)
    #expect(standard.rich(example).string == "Distance is x2.")
    #expect(custom.rich(example).string == example.text)
    #expect(Style.effortBars("High") == "▂▃▅▆")
  }

  @Test func terminalSettingsFanOutAndKeepFailuresSeparate() async {
    let trailMap = TerminalSettingsFixture()
    let fieldNotes = TerminalSettingsFixture()
    let targets = [
      AppearanceTerminalTarget(id: "trail-map", label: "trail-map", host: trailMap, writable: true),
      AppearanceTerminalTarget(id: "field-notes", label: "field-notes", host: fieldNotes, writable: false),
      AppearanceTerminalTarget(id: "offline", label: "Offline", host: nil, writable: true),
    ]
    let result = await AppearanceTerminalTarget.save(.init(terminalHistoryLines: 10_000), to: targets)
    #expect(result.saved["trail-map"]?.terminalHistoryLines == 10_000)
    #expect(result.failed["field-notes"]?.contains("permission") == true)
    #expect(result.failed["offline"] == "Disconnected")
    #expect(await trailMap.writes == [.init(terminalHistoryLines: 10_000)])
    #expect(await fieldNotes.writes.isEmpty)
  }

  @Test func themeFilesRoundTripAndSelectionsStayDistinct() throws {
    let theme = CustomTheme(id: "field-notes", name: "field-notes", light: Look.fox.light, dark: Look.classic.dark, css: "body { color: red; }")
    let imported = try CustomTheme.importFoxFile(theme.exportedFile())
    #expect(imported.name == theme.name)
    #expect(imported.light == theme.light)
    #expect(imported.dark == theme.dark)
    #expect(imported.css == theme.css)
    var p = Preferences()
    p.customThemes = [theme]
    p.chooseTheme(theme.look, for: .light)
    p.chooseTheme(.terminal, for: .dark)
    #expect(p.theme(for: .light) == theme.look)
    #expect(p.theme(for: .dark) == .terminal)
    p.chooseTheme(.classic, for: .system)
    #expect(p.theme(for: .light) == .classic)
    #expect(p.theme(for: .dark) == .classic)
  }

  @Test func appearanceThemeAssignmentPreservesModeAndOppositeHalf() {
    var p = Preferences()
    p.mode = .dark
    p.appLook = .monospace
    p.chooseTheme(.paper, for: .system)
    #expect(p.mode == .dark)
    #expect(p.appLook == .terminal)
    #expect(!Style(p, offscreen: true).dark)
    p.chooseTheme(.oled, for: .system)
    #expect(p.appLook == .standard)
    #expect(p.mode == .dark)
    p.chooseTheme(.classic, for: .dark)
    let light = CustomTheme(id: "trail-map", name: "trail-map", light: Look.fox.light, dark: nil)
    let dark = CustomTheme(id: "field-notes", name: "field-notes", light: nil, dark: Look.fox.dark)
    p.customThemes = [light, dark]
    p.chooseTheme(light.look, for: .system)
    #expect(p.darkTheme == Look.classic.id)
    p.chooseTheme(dark.look, for: .system)
    #expect(p.lightTheme == light.id)
    #expect(p.darkTheme == dark.id)
  }

  @Test func appearanceMathTypesetsGroupedCommandsAndPreservesUnknownSource() {
    func render(_ source: String) -> String {
      AppearanceMath.render(source, font: .systemFont(ofSize: 15), attributes: [:]).string
    }
    #expect(render(#"\frac{\alpha}{x^2}"#) == "α⁄x2")
    #expect(render(#"\hat{x}"#) == "x\u{0302}")
    #expect(render(#"\unknown{a}"#) == #"\unknown{a}"#)
  }

  @Test func appearanceThemePreviewIsReversibleAndDoesNotSave() throws {
    var preferences = Preferences()
    preferences.mode = .dark
    let settings = Settings(Workspace(FixtureServer(), preferences, Tabs(), live: false))
    settings.select(.appearance)
    let paper = try #require(descendants(settings).compactMap { $0 as? AppearanceCard }.first {
      $0.accessibilityLabel() == "Paper"
    })
    paper.previewFocus?(true)
    #expect(!settings.workspace.s.dark)
    #expect(settings.workspace.p.look == .fox)
    settings.cancelOperation(nil)
    #expect(settings.workspace.s.dark)
    #expect(settings.workspace.p.mode == .dark)
    paper.run?()
    #expect(settings.workspace.p.look == .paper)
    #expect(settings.workspace.p.mode == .dark)
    for label in ["System", "Light", "Dark"] {
      #expect(descendants(settings).compactMap { $0 as? AppearanceCard }.first {
        $0.accessibilityLabel() == label
      }?.isEnabled == true)
    }
  }

  @Test func appearanceGhosttyColorsOnlyChangeTheTerminal() throws {
    let settings = Settings(Workspace(FixtureServer(), Preferences(), Tabs(), live: false))
    settings.appearanceGhosttyLook = GhosttyLook(config: "background = #223344\nforeground = #eeeeee")
    settings.select(.appearance)
    let terminal = try #require(descendants(settings).compactMap { $0 as? Choice }.first {
      $0.accessibilityLabel() == "Terminal colors"
    })
    terminal.selectItem(withTitle: "Your Ghostty: Your terminal")
    terminal.change()
    let preferences = settings.workspace.p
    #expect(preferences.look == .fox)
    #expect(preferences.lightTheme == nil && preferences.darkTheme == nil)
    #expect(preferences.appearanceTerminalTheme(settings.workspace.s).background == 0x223344)
    let restored = try JSONDecoder().decode(Preferences.self, from: JSONEncoder().encode(preferences))
    #expect(restored.appearanceTerminalTheme(settings.workspace.s).background == 0x223344)
  }

  @Test func appearanceThemeFileCanBeReviewedAndEditedBeforeAdding() throws {
    let url = FileManager.default.temporaryDirectory
      .appendingPathComponent("trail-map-" + UUID().uuidString + ".json")
    defer { try? FileManager.default.removeItem(at: url) }
    let source = ##"{"name":"trail-map","type":"light","colors":{"editor.background":"#F9F9F9","editor.foreground":"#222222"}}"##
    try Data(source.utf8).write(to: url)
    let review = AppearanceThemeImportReview()
    try review.stage([url])
    #expect(review.source == source)
    #expect(try review.themes(for: review.source).map(\.name) == ["trail-map"])
    #expect(try review.themes(for: source.replacingOccurrences(of: "trail-map", with: "field-notes"))
      .map(\.name) == ["field-notes"])
    #expect(throws: (any Error).self) { try review.themes(for: "{") }
  }

  @Test func appearanceSidebarChipsWrapAndDropByVisualLine() {
    let frames = AppearanceSidebarRows.chipFrames(widths: [95, 95, 95, 95], width: 250, y: 20)
    #expect(frames[2].minX == frames[0].minX)
    #expect(frames[2].minY > frames[0].minY)
    #expect(frames.allSatisfy { $0.maxX <= 250 })
    #expect(AppearanceSidebarRows.dropIndex(at: CGPoint(x: 230, y: frames[0].midY), frames: frames) == 2)
    #expect(AppearanceSidebarRows.dropIndex(at: CGPoint(x: 12, y: frames[2].midY), frames: frames) == 2)
    #expect(AppearanceSidebarRows.dropIndex(at: CGPoint(x: 230, y: frames[2].midY), frames: frames) == 4)
  }

  @Test func appearanceTypographySamplesAcceptTyping() throws {
    let style = Style(Preferences(), offscreen: true)
    let prompt = AppearanceSample(style: style, kind: .prompt)
    let editor = try #require(descendants(prompt).compactMap { $0 as? NSTextView }.first)
    #expect(editor.isEditable)
    let terminal = AppearanceSample(style: style, kind: .terminal)
    let input = try #require(descendants(terminal).compactMap { $0 as? AppearanceTerminalSample }.first)
    input.setSelectedRange(NSRange(location: (input.string as NSString).length, length: 0))
    input.insertText("abc", replacementRange: input.selectedRange())
    input.deleteBackward(nil)
    #expect(input.string.hasSuffix("ab"))
    input.insertNewline(nil)
    input.deleteBackward(nil)
    #expect(input.string.hasSuffix("\n" + AppearanceTerminalSample.prompt))
  }

  @Test func appearanceSlidersPreviewBeforeSavingAndCommitTheSteppedValue() throws {
    let settings = Settings(Workspace(FixtureServer(), Preferences(), Tabs(), live: false))
    settings.select(.appearance)
    let cases: [(String, Double, Int, KeyPath<Preferences, Int?>)] = [
      ("Contrast", 143, 145, \.appearanceContrast), ("Glass opacity", 46, 45, \.glassOpacity),
    ]
    for (label, requested, stored, key) in cases {
      let slider = try #require(descendants(settings).compactMap { $0 as? AppearanceTrackingSlider }.first {
        $0.accessibilityLabel() == label
      })
      let before = settings.workspace.s
      slider.track {
        slider.doubleValue = requested
        slider.sendAction(slider.action, to: slider.target)
        #expect(settings.workspace.p[keyPath: key] == nil)
        #expect(descendants(settings).contains { ($0 as? NSTextField)?.stringValue == "\(stored)%" })
        if label == "Contrast" {
          #expect(settings.workspace.s.line != before.line)
        } else {
          #expect(settings.workspace.s.glassOpacity == 0.45)
        }
      }
      #expect(settings.workspace.p[keyPath: key] == stored)
      #expect(!settings.appearancePreviewActive)
    }
  }

  @Test func appearanceSelectedThemeFitsAtMinimumSettingsWidth() throws {
    var preferences = Preferences()
    let selected = try #require(Look.settingsChoices.first { $0.label == "Blue-yellow safe" })
    preferences.chooseTheme(selected, for: .light)
    let settings = Settings(Workspace(FixtureServer(), preferences, Tabs(), live: false))
    settings.select(.appearance)
    settings.frame.size = SettingsWindow.minimumSize
    settings.layoutSubtreeIfNeeded()
    let card = try #require(descendants(settings).compactMap { $0 as? AppearanceCard }.first {
      $0.accessibilityLabel() == selected.label
    })
    #expect(card.state == .on)
    let nameWidth = (selected.label as NSString).size(withAttributes: [
      .font: NSFont.systemFont(ofSize: 12, weight: .medium),
    ]).width
    #expect(card.bounds.width - 16 >= nameWidth)
  }

  @Test func appearanceTerminalScopeShowsLoadingDisconnectedAndManagedStates() throws {
    let workspace = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
    let settings = Settings(workspace)
    settings.select(.appearance)
    func shows(_ text: String) -> Bool {
      descendants(settings).contains { ($0 as? NSTextField)?.stringValue == text }
    }
    func switchFor(_ label: String) throws -> SettingsSwitch {
      try #require(descendants(settings).compactMap { $0 as? SettingsSwitch }.first {
        $0.accessibilityLabel() == label
      })
    }
    #expect(shows("Loading…"))
    #expect(try !switchFor("Command marks").isEnabled)
    settings.appearanceTerminalLoaded = true
    settings.redrawAppearance()
    #expect(shows("Reconnect the selected environment to change this setting."))
    settings.appearanceTerminalHosts["current"] = .defaults
    settings.redrawAppearance()
    #expect(shows("This connection lacks permission to change these settings."))
    workspace.permissions = ["settings:write"]
    settings.redrawAppearance()
    #expect(try switchFor("Command marks").isEnabled)
    settings.appearanceTerminalPolicies["current"] = try JSONDecoder().decode(AppearanceTerminalPolicy.self,
      from: Data(#"{"organization":"field-notes","lockedSettings":["terminalCommandMarks"]}"#.utf8))
    settings.redrawAppearance()
    #expect(shows("Managed by field-notes."))
    #expect(try !switchFor("Command marks").isEnabled)
    #expect(try switchFor("Highlight terminal input").isEnabled)
    settings.appearanceTerminalProject = "trail-map"
    settings.redrawAppearance()
    #expect(shows("Environment-wide setting. Select All projects to change it."))
    #expect(try !switchFor("Highlight terminal input").isEnabled)
  }

  private func descendants(_ view: NSView) -> [NSView] {
    [view] + view.subviews.flatMap(descendants)
  }
}

private actor TerminalSettingsFixture: AppearanceTerminalHost {
  private(set) var writes: [AppearanceTerminalSettings] = []

  func appearanceTerminalSettings() async throws -> AppearanceTerminalSettings { .defaults }

  func updateAppearanceTerminalSettings(_ patch: AppearanceTerminalSettings) async throws -> AppearanceTerminalSettings {
    writes.append(patch)
    return patch
  }
}
