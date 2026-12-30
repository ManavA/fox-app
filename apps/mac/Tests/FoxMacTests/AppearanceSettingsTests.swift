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
    #expect(custom.windowLine.contrast(with: custom.canvas) > standard.windowLine.contrast(with: standard.canvas))
    #expect(custom.codeLine.contrast(with: custom.canvas) > standard.codeLine.contrast(with: standard.canvas))
    #expect(custom.glassOpacity == 0.45)
    #expect(custom.composerSurface.alphaComponent == 0.45)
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
    for equation in [#"\frac{\alpha}{x^2}"#, #"\begin{pmatrix}1&2\\3&4\end{pmatrix}"#] {
      let result = AppearanceMath.render(equation, font: .systemFont(ofSize: 15), attributes: [:])
      let attachment = result.attribute(.attachment, at: 0, effectiveRange: nil) as? NSTextAttachment
      #expect(result.length == 1)
      #expect(attachment?.image != nil)
      #expect((attachment?.bounds.height ?? 0) > 20)
    }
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

  @Test func appearanceBatchRetainsValidFilesAndIdentifiesInvalidFiles() throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: folder) }
    let valid = folder.appending(path: "trail-map.json")
    let invalid = folder.appending(path: "field-notes.json")
    try CustomTheme(id: "trail-map", name: "trail-map", light: Look.fox.light).exportedFile().write(to: valid)
    try Data("bad theme".utf8).write(to: invalid)
    let review = AppearanceThemeImportReview()
    try review.stage([invalid, valid])
    #expect(try review.themes(for: review.source).map(\.name) == ["trail-map"])
    #expect(review.failures == ["field-notes.json: Not a theme file."])
  }

  @Test func appearanceMathRendersDelimitersAndBoxedEquations() {
    let result = AppearanceMath.render(#"\left( x \right) = \boxed{y}"#,
      font: .systemFont(ofSize: 15), attributes: [:])
    #expect(!result.string.contains("\\"))
    #expect(result.string.contains("(") && result.string.contains(")"))
    #expect(result.attribute(.attachment, at: result.length - 1, effectiveRange: nil) is NSTextAttachment)
  }

  @Test func appearancePanelAnimationStaysClosedWhenDurationChanges() throws {
    let settings = Settings(Workspace(FixtureServer(), Preferences(), Tabs(), live: false))
    settings.select(.appearance, target: "Panel animations")
    func preview() throws -> AppearancePanelAnimation {
      try #require(descendants(settings).compactMap { $0 as? AppearancePanelAnimation }.first)
    }
    try preview().run?()
    let slider = try #require(descendants(settings).compactMap { $0 as? AppearanceTrackingSlider }.first {
      $0.accessibilityLabel() == "Panel animations"
    })
    slider.doubleValue = 400
    slider.sendAction(slider.action, to: slider.target)
    #expect(try !preview().panelsOpen)
    let reset = try #require(descendants(settings).compactMap { $0 as? ActionButton }.first {
      $0.accessibilityLabel() == "Reset panel animations to default"
    })
    reset.run?()
    #expect(try !preview().panelsOpen)
  }

  @Test func appearanceModePreviewsKeepBothAssignedColors() throws {
    let grove = try #require(Look(rawValue: "grove"))
    var preferences = Preferences()
    preferences.mode = .light
    preferences.chooseTheme(grove, for: .system)
    let settings = Settings(Workspace(FixtureServer(), preferences, Tabs(), live: false))
    settings.frame.size = NSSize(width: 1080, height: 760)
    settings.select(.appearance)
    func sample(_ mode: String) throws -> (UInt32, UInt32) {
      settings.layoutSubtreeIfNeeded()
      let modes = try #require(descendants(settings).compactMap { $0 as? AppearanceModeCards }.first)
      let card = try #require(descendants(modes).compactMap { $0 as? AppearanceCard }.first {
        $0.accessibilityLabel() == mode
      })
      let bitmap = try #require(card.bitmapImageRepForCachingDisplay(in: card.bounds))
      card.cacheDisplay(in: card.bounds, to: bitmap)
      let left = try #require(bitmap.colorAt(x: bitmap.pixelsWide / 4, y: bitmap.pixelsHigh / 2))
      let right = try #require(bitmap.colorAt(x: bitmap.pixelsWide * 3 / 4, y: bitmap.pixelsHigh / 2))
      return (left.terminalRGB, right.terminalRGB)
    }
    let lightBefore = try sample("Light")
    let systemBefore = try sample("System")
    settings.change { $0.chooseTheme(.oled, for: .dark) }
    #expect(try sample("Light") == lightBefore)
    let systemAfter = try sample("System")
    #expect(systemAfter.0 == systemBefore.0)
    #expect(systemAfter.1 != systemBefore.1)
  }

  @Test func appearanceFindsCollectionsAndAppliesBothVariants() throws {
    let light = CustomTheme(id: "open-vsx:trail-map:light", name: "Daylight", light: Look.fox.light,
      collectionName: "trail-map")
    let dark = CustomTheme(id: "open-vsx:trail-map:dark", name: "Nightfall", dark: Look.fox.dark,
      collectionName: "trail-map")
    var preferences = Preferences()
    preferences.customThemes = [light, dark]
    let settings = Settings(Workspace(FixtureServer(), preferences, Tabs(), live: false))
    settings.themeQuery = "trail-map"
    settings.select(.appearance)
    let use = try #require(descendants(settings).compactMap { $0 as? ActionButton }.first {
      $0.accessibilityLabel() == "Use trail-map"
    })
    use.run?()
    #expect(settings.workspace.p.lightTheme == light.id)
    #expect(settings.workspace.p.darkTheme == dark.id)
    #expect(descendants(settings).contains { ($0 as? NSTextField)?.stringValue == "Active for light and dark" })
  }

  @Test func appearancePublishedThemeEventPopulatesSearchAndCanBeApplied() throws {
    let data = Data("""
      {"values":[
        {"type":"snapshot","config":{"environment":{"capabilities":{"environmentThemes":true}}}},
        {"type":"environmentThemesUpdated","payload":{"themes":[{"id":"trail-map",
         "name":"Trail map","appearance":"dark","colors":{"canvas":"#123","accent":"#ffaa88"}}]}}
      ]}
      """.utf8)
    let published = try #require(RemoteServer.appearanceThemeUpdates(data).first)
    let workspace = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
    workspace.acceptAppearanceThemes(published)
    let settings = Settings(workspace)
    settings.themeQuery = "Trail map"
    settings.select(.appearance)
    let use = try #require(descendants(settings).compactMap { $0 as? ActionButton }.first {
      $0.accessibilityLabel() == "Use Trail map"
    })
    use.run?()
    #expect(workspace.p.theme(for: .dark).dark?.canvas == 0x112233)
    #expect(workspace.p.lightTheme == nil)
    #expect(workspace.p.customThemes == nil)
    workspace.acceptAppearanceThemes([])
    #expect(workspace.p.environmentAppearanceThemes?.isEmpty == true)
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

  @Test func appearanceSidebarShowsDropMarkerAndRestoresMovedChipFocus() throws {
    let style = Style(Preferences(), offscreen: true)
    let editor = SidebarAppearanceEditor(style, layout: AppearanceSidebarRows([
      "top": ["title", "branch", "provider"], "bottom": ["time"], "hidden": [],
    ]))
    let window = NSWindow(contentRect: editor.bounds, styleMask: [.borderless], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    window.contentView = editor
    defer { window.close() }
    let title = try #require(editor.subviews.compactMap { $0 as? ActionButton }.first {
      $0.accessibilityLabel() == "Move Title"
    })
    #expect(editor.markDropTarget(at: NSPoint(x: title.frame.midX, y: title.frame.midY)))
    #expect(editor.subviews.contains { $0.accessibilityLabel() == "Sidebar item insertion point" })
    #expect(!editor.markDropTarget(at: NSPoint(x: 520, y: 900)))
    #expect(!editor.subviews.contains { $0.accessibilityLabel() == "Sidebar item insertion point" })
    let branch = try #require(editor.subviews.compactMap { $0 as? ActionButton }.first {
      $0.accessibilityLabel() == "Move Branch"
    })
    #expect(window.makeFirstResponder(branch))
    func arrow(_ key: UInt16) throws -> NSEvent {
      try #require(NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: [], timestamp: 0,
        windowNumber: 0, context: nil, characters: " ", charactersIgnoringModifiers: " ", isARepeat: false,
        keyCode: key))
    }
    branch.keyDown(with: try arrow(124))
    let afterRight = try #require(window.firstResponder as? ActionButton)
    #expect(afterRight.accessibilityLabel() == "Move Branch")
    #expect(afterRight.frame.minX > branch.frame.minX)
    afterRight.keyDown(with: try arrow(125))
    let afterDown = try #require(window.firstResponder as? ActionButton)
    #expect(afterDown.accessibilityLabel() == "Move Branch")
    #expect(afterDown.frame.minY > afterRight.frame.minY)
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
      let muted = try #require(descendants(settings).compactMap { $0 as? NSTextField }.first {
        $0.stringValue == "Adjust the contrast of colors and borders across the interface."
      })
      slider.track {
        slider.doubleValue = requested
        slider.sendAction(slider.action, to: slider.target)
        #expect(settings.workspace.p[keyPath: key] == nil)
        #expect(descendants(settings).contains { ($0 as? NSTextField)?.stringValue == "\(stored)%" })
        if label == "Contrast" {
          #expect(settings.workspace.s.line != before.line)
          #expect(muted.textColor == settings.workspace.s.muted)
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

  @Test func appearanceSeparateOwnersDoNotSelectInactiveBase() throws {
    var preferences = Preferences()
    preferences.chooseTheme(.classic, for: .light)
    preferences.chooseTheme(.oled, for: .dark)
    let settings = Settings(Workspace(FixtureServer(), preferences, Tabs(), live: false))
    settings.select(.appearance)
    let cards = descendants(settings).compactMap { $0 as? AppearanceCard }
    for (name, state): (String, NSControl.StateValue) in [("Fox", .off), ("Classic", .on), ("OLED", .on)] {
      #expect(try #require(cards.first { $0.accessibilityLabel() == name }).state == state)
    }
  }

  @Test func appearanceTerminalMenuSelectsDuplicateNamesByIdentity() throws {
    var preferences = Preferences()
    preferences.customThemes = [CustomTheme(id: "trail-map", name: "Paper", light: Look.fox.light, dark: nil)]
    let settings = Settings(Workspace(FixtureServer(), preferences, Tabs(), live: false))
    settings.select(.appearance)
    let choice = try #require(descendants(settings).compactMap { $0 as? Choice }.first {
      $0.accessibilityLabel() == "Terminal colors"
    })
    let paper = try #require(choice.itemArray.indices.filter { choice.itemArray[$0].title == "Paper" }.last)
    choice.selectItem(at: paper)
    choice.change()
    #expect(settings.workspace.p.terminalThemeID == "trail-map")
  }

  @Test func appearanceTerminalFontChangeKeepsLiveInput() throws {
    let settings = Settings(Workspace(FixtureServer(), Preferences(), Tabs(), live: false))
    settings.select(.appearance)
    func input() throws -> AppearanceTerminalSample {
      try #require(descendants(settings).compactMap { $0 as? AppearanceTerminalSample }.first)
    }
    let original = try input()
    original.insertText("trail-map", replacementRange: original.selectedRange())
    let size = try #require(descendants(settings).compactMap { $0 as? Choice }.first {
      $0.accessibilityLabel() == "Monospace font size"
    })
    size.selectItem(withTitle: "18 px")
    size.change()
    #expect(try input() === original)
    #expect(try input().string.hasSuffix("trail-map"))
    #expect(try input().font?.pointSize == 18)
  }

  @Test func appearanceQuickTerminalShowsLiveHintAndConflict() throws {
    let settings = Settings(Workspace(FixtureServer(), Preferences(), Tabs(), live: false))
    settings.select(.appearance)
    settings.frame.size = NSSize(width: 1080, height: 760)
    settings.layoutSubtreeIfNeeded()
    let button = try #require(descendants(settings).compactMap { $0 as? ShortcutButton }.first)
    func press(_ keyCode: UInt16, _ character: String, _ flags: NSEvent.ModifierFlags = []) throws {
      let event = try #require(NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: flags,
        timestamp: 0, windowNumber: 0, context: nil, characters: character,
        charactersIgnoringModifiers: character, isARepeat: false, keyCode: keyCode))
      button.keyDown(with: event)
      settings.layoutSubtreeIfNeeded()
    }
    func status(_ message: String) throws -> NSTextField {
      try #require(descendants(settings).compactMap { $0 as? NSTextField }.first { $0.stringValue == message })
    }
    try press(49, " ")
    let hint = try status("Press your shortcut. Esc cancels.")
    #expect(hint.frame.height >= 14)
    #expect(!hint.isHidden)
    try press(53, "\u{1b}")
    #expect(hint.isHidden)
    try press(49, " ")
    try press(8, "c", .command)
    let conflict = try status("This shortcut is Copy in most apps.")
    #expect(conflict.frame.height >= 14)
    #expect(!conflict.isHidden)
    #expect(settings.workspace.p.quickTerminalShortcut == nil)
    try press(49, " ")
    try press(17, "t", [.control, .shift])
    #expect(settings.workspace.p.quickTerminalShortcut?.key == "t")
    let saved = settings.workspace.p.quickTerminalShortcut
    let updated = try #require(descendants(settings).compactMap { $0 as? ShortcutButton }.first)
    func backspace(_ flags: NSEvent.ModifierFlags) throws {
      let event = try #require(NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: flags,
        timestamp: 0, windowNumber: 0, context: nil, characters: "\u{7f}",
        charactersIgnoringModifiers: "\u{7f}", isARepeat: false, keyCode: 51))
      updated.keyDown(with: event)
    }
    let space = try #require(NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: [],
      timestamp: 0, windowNumber: 0, context: nil, characters: " ",
      charactersIgnoringModifiers: " ", isARepeat: false, keyCode: 49))
    updated.keyDown(with: space)
    try backspace([])
    #expect(settings.workspace.p.quickTerminalShortcut == saved)
    try backspace([.control, .shift])
    #expect(settings.workspace.p.quickTerminalShortcut?.key == "backspace")
    let clear = try #require(descendants(settings).compactMap { $0 as? ActionButton }.first {
      $0.accessibilityLabel() == "Turn off the quick terminal"
    })
    clear.run?()
    #expect(settings.workspace.p.quickTerminalShortcut == nil)
  }

  @Test func appearanceTypographyStacksPickersAtMinimumWidth() throws {
    let settings = Settings(Workspace(FixtureServer(), Preferences(), Tabs(), live: false))
    settings.select(.appearance)
    settings.frame.size = NSSize(width: 750, height: 600)
    settings.layoutSubtreeIfNeeded()
    let choice = try #require(descendants(settings).compactMap { $0 as? Choice }.first {
      $0.accessibilityLabel() == "Monospace font family"
    })
    let row = try #require(choice.superview)
    let title = try #require(row.subviews.compactMap { $0 as? NSTextField }.first {
      $0.stringValue == "Monospace font"
    })
    #expect(choice.frame.minY >= title.frame.maxY)
    #expect(title.frame.width >= title.intrinsicContentSize.width)
  }

  @Test func appearanceTerminalEnvironmentChangeKeepsProject() throws {
    let settings = Settings(Workspace(FixtureServer(), Preferences(), Tabs(), live: false))
    settings.select(.appearance)
    settings.appearanceTerminalProject = "trail-map"
    settings.appearanceTerminalCheckout = "field-notes"
    settings.redrawAppearance()
    let environment = try #require(descendants(settings).compactMap { $0 as? Choice }.first {
      $0.accessibilityLabel() == "Environment"
    })
    environment.selectItem(at: 1)
    environment.change()
    #expect(settings.appearanceTerminalProject == "trail-map")
    #expect(settings.appearanceTerminalCheckout == nil)
  }

  @Test func appearanceCommunityCatalogSearchesAndInstallsWithoutSelecting() async throws {
    let package = try #require(Data(base64Encoded: "UEsDBBQAAAAIANZEnl0ypKMASQAAAF8AAAAaAAAAZXh0ZW5zaW9uL3RoZW1lcy9iYXNlLmpzb26r1tdX8MwrSS1KS0xOVUjOz8kvKuZSgtBKVtVKqSmZJflFemn5RanpRfmleSlKVkrKhuYgqKSjAJNOSkzORki7OYKgkk6tTi0AUEsDBBQAAAAIANZEnl0h06GXPQAAADwAAAAbAAAAZXh0ZW5zaW9uL3RoZW1lcy9saWdodC5qc29uq1bKzEvOKU1JVbJS0tNPSixO1csqzs9T0lFKzs/JLypWsqpWSstPLi12yi9KSS0CqlI2NDQycnZWqq0FAFBLAQIUAxQAAAAIANZEnl0ypKMASQAAAF8AAAAaAAAAAAAAAAAAAACAAQAAAABleHRlbnNpb24vdGhlbWVzL2Jhc2UuanNvblBLAQIUAxQAAAAIANZEnl0h06GXPQAAADwAAAAbAAAAAAAAAAAAAACAAYEAAABleHRlbnNpb24vdGhlbWVzL2xpZ2h0Lmpzb25QSwUGAAAAAAIAAgCRAAAA9wAAAAAA"))
    let checksum = "12b1b65c874d121ae2e65a5bc0dbb0a4565b936e0e86923809eb814958edaecc"
    let catalog = AppearanceThemeCatalog(fetch: { url, method, _ in
      switch (url.path, method) {
      case ("/api/-/search", "GET"):
        let params = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems
        #expect(params?.contains(URLQueryItem(name: "query", value: "trail-map")) == true)
        #expect(params?.contains(URLQueryItem(name: "sortBy", value: "rating")) == true)
        return Data(#"{"extensions":[{"namespace":"trail-map","name":"field-notes"}]}"#.utf8)
      case ("/api/trail-map/field-notes", "GET"):
        return Data(#"""
          {"namespace":"trail-map","name":"field-notes","version":"1.0.0","license":"MIT",
          "files":{"manifest":"https://open-vsx.org/manifest","sha256":"https://open-vsx.org/checksum",
          "download":"https://open-vsx.org/extension.vsix"}}
          """#.utf8)
      case ("/manifest", "GET"):
        return Data(#"""
          {"license":"MIT","contributes":{"themes":[
          {"path":"./themes/light.json","label":"field-notes","uiTheme":"vs"}]}}
          """#.utf8)
      case ("/checksum", "GET"): return Data(checksum.utf8)
      case ("/extension.vsix", "HEAD"): return Data()
      case ("/extension.vsix", "GET"): return package
      default: throw URLError(.badURL)
      }
    })
    let entries = try await catalog.search("trail-map", sort: .rating)
    let entry = try #require(entries.first)
    let themes = try await catalog.install(entry)
    let theme = try #require(themes.first)
    #expect(theme.name == "field-notes")
    #expect(theme.light?.accent == 0x1122CC)
    #expect(theme.id.hasPrefix(entry.prefix))
    var preferences = Preferences()
    preferences.chooseTheme(.classic, for: .light)
    preferences.chooseTheme(.oled, for: .dark)
    preferences.replaceAppearanceThemeCollection(prefix: entry.prefix, themes: themes)
    #expect(preferences.theme(for: .light) == .classic)
    #expect(preferences.theme(for: .dark) == .oled)
    preferences.chooseTheme(theme.look, for: .light)
    preferences.replaceAppearanceThemeCollection(prefix: entry.prefix, themes: themes)
    #expect(preferences.theme(for: .light).id == theme.id)
  }

  @Test func appearanceLibraryEditsDoNotClaimAThemeHalf() {
    var preferences = Preferences()
    preferences.chooseTheme(.classic, for: .light)
    preferences.chooseTheme(.oled, for: .dark)
    var theme = CustomTheme(id: "field-notes", name: "field-notes", light: Look.fox.light, dark: Look.fox.dark)
    preferences.saveAppearanceTheme(theme, activate: false)
    #expect(preferences.theme(for: .light) == .classic)
    #expect(preferences.theme(for: .dark) == .oled)
    preferences.chooseTheme(theme.look, for: .dark)
    theme.dark?.text = 0xEEEEEE
    preferences.saveAppearanceTheme(theme, activate: false)
    #expect(preferences.theme(for: .dark).dark?.text == 0xEEEEEE)
    #expect(preferences.theme(for: .light) == .classic)
  }

  @Test func appearanceTerminalSampleShowsStatusColorsInBothModes() throws {
    for mode: Mode in [.light, .dark] {
      var preferences = Preferences()
      preferences.mode = mode
      let preview = AppearanceSample(style: Style(preferences, offscreen: true), kind: .terminal)
      let sample = try #require(descendants(preview).compactMap { $0 as? AppearanceTerminalSample }.first)
      let buffer = sample.string as NSString
      let storage = try #require(sample.textStorage)
      let colors = ["85 passed", "2 warnings", "0 failed"].compactMap {
        storage.attribute(.foregroundColor, at: buffer.range(of: $0).location, effectiveRange: nil) as? NSColor
      }
      #expect(Set(colors).count == 3)
      #expect(storage.attribute(.backgroundColor, at: buffer.range(of: "READY").location, effectiveRange: nil) is NSColor)
    }
  }

  @Test func appearancePanelAnimationStartsWithAllThreePanelsOpen() {
    let preview = AppearancePanelAnimation(style: Style(Preferences(), offscreen: true), duration: 0)
    preview.frame.size = NSSize(width: 112, height: 40)
    preview.layoutSubtreeIfNeeded()
    #expect(preview.panelsOpen)
    #expect(preview.subviews.prefix(3).allSatisfy { $0.frame.width > 0 && $0.frame.height > 0 })
    preview.performClick(nil)
    #expect(!preview.panelsOpen)
    #expect(preview.subviews.prefix(3).allSatisfy { $0.frame.width == 0 || $0.frame.height == 0 })
    preview.performClick(nil)
    #expect(preview.panelsOpen)
  }

  @Test func appearanceSidebarSamplesExerciseEveryMetadataChip() throws {
    let layout = AppearanceSidebarRows([
      "top": ["projectIcon", "branch:wide", "environment:wide", "agents"],
      "middle": ["title"],
      "bottom": ["terminals", "subagents", "pullRequest", "issues"],
      "hidden": [],
    ])
    let editor = SidebarAppearanceEditor(Style(Preferences(), offscreen: true), layout: layout)
    func labels() throws -> [String] {
      let preview = try #require(descendants(editor).compactMap { $0 as? SourceList }.first)
      let entries = 0..<preview.numberOfRows(in: preview.table)
      return entries.flatMap { row in
        (preview.tableView(preview.table, viewFor: nil, row: row).map(descendants) ?? [])
          .compactMap { ($0 as? NSTextField)?.stringValue }
      }
    }
    let first = try labels()
    for value in ["feat/distance", "docs/observations", "›_ 2", "⬡ 1", "#12", "MAP-24"] {
      #expect(first.contains(value), "Missing sample for \(value)")
    }
    let environments = try #require(descendants(editor).compactMap { $0 as? Choice }.first {
      $0.accessibilityLabel() == "Preview environments"
    })
    environments.selectItem(withTitle: "Multiple environments")
    environments.change()
    let multi = try #require(descendants(editor).compactMap { $0 as? SourceList }.first)
    #expect(Set(multi.environmentNamesByChat.values) == ["trail-map", "field-notes"])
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
