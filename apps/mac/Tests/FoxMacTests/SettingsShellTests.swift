import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

@Suite(.serialized)
@MainActor
struct SettingsShellTests {
  @Test func listAndSearchFieldKeepTheirPlaceOnEveryPage() throws {
    let settings = try SettingsPagesFixture().settings
    for size in [SettingsWindow.initialSize, SettingsWindow.minimumSize] {
      settings.setFrameSize(size)
      settings.advancedExpanded = true
      settings.select(.general)
      settings.layoutSubtreeIfNeeded()
      func frames() -> [NSRect] {
        [settings.navigation.frame, settings.search.frame, settings.header.frame, settings.title.frame.origin.rect]
          + settings.selection.subviews.map(\.frame)
      }
      let expected = frames()
      for page in Settings.pages {
        settings.select(page)
        settings.layoutSubtreeIfNeeded()
        #expect(frames() == expected, "\(page)")
      }
    }
  }

  @Test func selectedPageUsesTheSelectionOfTheChatList() throws {
    for (look, mode): (Look, Mode) in [(.fox, .dark), (.fox, .light), (Look(rawValue: "fox-hacker")!, .dark), (.paper, .light)] {
      var preferences = Preferences()
      preferences.look = look
      preferences.mode = mode
      let settings = try SettingsPagesFixture(preferences).settings
      settings.select(.agents)
      let buttons = settings.selection.subviews.compactMap { $0 as? NSButton }
      let marked = buttons.filter { $0.isAccessibilitySelected() }
      #expect(marked.count == 1)
      #expect(marked.first?.accessibilityLabel() == "Agents & accounts")
      let fill = try #require(marked.first?.layer?.backgroundColor)
      #expect(fill == settings.workspace.s.sidebarSelected.cgColor)
    }
  }

  @Test func backAndForwardFollowThePages() throws {
    let settings = try SettingsPagesFixture().settings
    #expect(!settings.historyButtons.back.isEnabled && !settings.historyButtons.forward.isEnabled)
    settings.select(.chat)
    settings.select(.voice)
    settings.select(.voice)
    settings.historyButtons.back.performClick(nil)
    #expect(settings.page == .chat)
    #expect(settings.historyButtons.forward.isEnabled)
    settings.historyButtons.back.performClick(nil)
    #expect(settings.page == .general && !settings.historyButtons.back.isEnabled)
    settings.historyButtons.forward.performClick(nil)
    settings.select(.about)
    #expect(!settings.historyButtons.forward.isEnabled)
  }

  @Test func firstRowNamesTheServerOfTheWindow() throws {
    let settings = try SettingsPagesFixture().settings
    let row = try #require(settings.selection.subviews.first as? NSButton)
    #expect(row.accessibilityLabel() == "Studio Mac, Running")
    settings.workspace.connected = false
    settings.refreshServerRow()
    #expect(settings.selection.subviews.first?.accessibilityLabel() == "Studio Mac, Not connected")
    (settings.selection.subviews.first as? NSButton)?.performClick(nil)
    #expect(settings.page == .computers)
  }

  @Test func searchOpensAdvancedAndLightsTheRowOnce() async throws {
    let fixture = try SettingsPagesFixture()
    let settings = fixture.settings
    settings.select(.general)
    settings.layoutSubtreeIfNeeded()
    #expect(try fixture.rows.scrollOffset(for: "Project order") == nil)
    settings.select(.general, target: "Project order")
    settings.layoutSubtreeIfNeeded()
    #expect(try fixture.rows.scrollOffset(for: "Project order") != nil)
    #expect(settings.generalAdvanced == ["sidebar"])
    let choice = try #require(fixture.views(Choice.self).first { $0.accessibilityLabel() == "Project order" })
    let row = try #require(choice.superview)
    #expect((row.layer?.backgroundColor?.alpha ?? 0) > 0)
    try await Task.sleep(for: .milliseconds(1100))
    #expect(row.layer?.backgroundColor?.alpha == 0)
  }

  @Test func rowsAreFlatAndCardsHaveNoOutline() throws {
    let fixture = try SettingsPagesFixture()
    let settings = fixture.settings
    settings.select(.general)
    settings.layoutSubtreeIfNeeded()
    let toggle = try #require(fixture.views(SettingsSwitch.self).first { $0.accessibilityLabel() == "Alerts in the menu bar" })
    let row = try #require(toggle.superview), card = try #require(row.superview)
    #expect(row.frame.height == SettingsMeasures.row)
    #expect(card.layer?.borderWidth == 0)
    let title = try #require(fixture.views(NSTextField.self).first { $0.stringValue == "Alerts" })
    let name = try #require(row.subviews.compactMap { $0 as? NSTextField }.first { $0.stringValue == "Alerts in the menu bar" })
    #expect(abs(settings.convert(title.bounds, from: title).minX - settings.convert(name.bounds, from: name).minX) <= 2)
  }

  @Test func advancedOpensWhereItCanBeSeen() throws {
    let settings = try SettingsPagesFixture().settings
    settings.setFrameSize(SettingsWindow.initialSize)
    settings.layoutSubtreeIfNeeded()
    settings.toggleAdvanced()
    let first = try #require(settings.selection.subviews.first { $0.accessibilityLabel() == "Browser & devices" })
    #expect(settings.navigation.contentView.bounds.contains(first.frame))
    #expect(settings.navigation.contentView.bounds.minY > 0)
  }

  @Test func settingsStandApartFromTheWindowBehind() throws {
    for (mode, look) in [(Mode.dark, Look.fox), (.light, .fox), (.dark, .oled), (.dark, .terminal)] {
      var preferences = Preferences()
      preferences.mode = mode
      preferences.look = look
      let fixture = try SettingsPagesFixture(preferences)
      let parent = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1200, height: 800), styleMask: .borderless,
        backing: .buffered, defer: false)
      parent.isReleasedWhenClosed = false
      let content = try #require(parent.contentView)
      content.wantsLayer = true
      let window = SettingsWindow(fixture.workspace)
      defer { window.close(); parent.close() }
      window.settings.render()
      window.dim(parent)
      #expect(window.hasShadow)
      #expect(window.settings.layer?.borderWidth == 1)
      let shade = try #require(content.layer?.sublayers?.last)
      #expect(shade.frame == content.bounds)
      #expect((shade.backgroundColor?.alpha ?? 0) > 0.1)
      window.close()
      #expect(content.layer?.sublayers?.contains(shade) != true)
    }
  }

  @Test func arrowsMoveInTheList() throws {
    let fixture = try SettingsPagesFixture()
    let settings = fixture.settings
    let window = NSWindow(contentRect: settings.bounds, styleMask: .borderless, backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    window.contentView = settings
    defer { window.close() }
    settings.focusSidebar()
    func press(_ code: UInt16) throws {
      let event = try #require(NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: [], timestamp: 0,
        windowNumber: window.windowNumber, context: nil, characters: "", charactersIgnoringModifiers: "", isARepeat: false, keyCode: code))
      window.firstResponder?.keyDown(with: event)
    }
    try press(125)
    #expect(settings.page == .agents)
    try press(125)
    #expect(settings.page == .appearance)
    try press(125)
    #expect(settings.page == .chat)
    try press(126)
    #expect(settings.page == .appearance)
    #expect((window.firstResponder as? NSView)?.accessibilityLabel() == "Appearance")
  }

  @Test func switchDrawsItsOwnTrackInsideItsBounds() throws {
    var preferences = Preferences()
    preferences.mode = .dark
    let style = Style(preferences, offscreen: true)
    let control = SettingsSwitch("Keep awake", on: true) { _ in }
    control.useTheme(style)
    #expect(!(control as NSView is NSSwitch))
    #expect(control.accessibilityRole() == .checkBox)
    #expect(control.accessibilitySubrole() == .switch)
    #expect(control.accessibilityLabel() == "Keep awake")
    let size = control.intrinsicContentSize
    control.frame = NSRect(origin: .zero, size: size)
    let bitmap = try #require(NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(size.width * 2), pixelsHigh: Int(size.height * 2),
      bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 32))
    bitmap.size = size
    control.cacheDisplay(in: control.bounds, to: bitmap)
    for y in 0..<bitmap.pixelsHigh {
      #expect((bitmap.colorAt(x: 0, y: y)?.alphaComponent ?? 0) < 0.6)
      #expect((bitmap.colorAt(x: bitmap.pixelsWide - 1, y: y)?.alphaComponent ?? 0) < 0.6)
    }
  }

  @Test func tabReachesTheControlsOfARow() async throws {
    let fixture = try SettingsPagesFixture()
    for page in [Settings.Page.agents, .archived, .maintenance] {
      await fixture.open(page)
      let rows = try fixture.rows
      let controls = fixture.views(NSControl.self).filter {
        $0.isDescendant(of: rows) && $0.isEnabled && !$0.isHiddenOrHasHiddenAncestor && ($0 is ActionButton || $0 is Choice || $0 is SettingsSwitch)
      }
      #expect(!controls.isEmpty)
      for control in controls { #expect(control.canBecomeKeyView, "\(page) \(control.accessibilityLabel() ?? "")") }
    }
  }

  @Test func everyControlHasANameAndNoPageSendsPeopleToTheWeb() async throws {
    let fixture = try SettingsPagesFixture()
    for page in Settings.pages {
      await fixture.open(page)
      #expect(!fixture.texts.contains { $0.localizedCaseInsensitiveContains("Web Settings") }, "\(page)")
      let titles = fixture.views(NSButton.self).map(\.title)
      #expect(!titles.contains { $0.contains("Open in Fox") || $0.contains("Web Settings") }, "\(page)")
      for control in fixture.views(NSControl.self) where !(control is NSTextField) && !control.isHiddenOrHasHiddenAncestor {
        guard control is NSButton || control is NSPopUpButton else { continue }
        #expect(!(control.accessibilityLabel() ?? "").isEmpty || !((control as? NSButton)?.title ?? "").isEmpty,
          "\(page) \(type(of: control))")
      }
    }
  }
}

private extension NSPoint {
  var rect: NSRect { NSRect(origin: self, size: .zero) }
}

@Test @MainActor func theKeyboardSettingsTitleFitsAtFiveHundredPoints() throws {
  NSApplication.shared.setActivationPolicy(.prohibited)
  let fixture = try SettingsPagesFixture()
  let settings = fixture.settings
  settings.frame.size = NSSize(width: 500, height: 760)
  settings.select(.keyboard)
  settings.layoutSubtreeIfNeeded()
  #expect(settings.title.stringValue == "Keyboard shortcuts")
  #expect(settings.title.frame.width >= ceil(settings.title.intrinsicContentSize.width))
}
