import AppKit
import Testing

@testable import FoxMac

@MainActor
struct ThemeColorEditorTests {
  @Test(arguments: [0x101418, 0xffffff, 0x777777, 0x2b0f3a, 0xffe9a8, 0x003b2f])
  func twoColorsMakeAReadableTheme(_ background: Int) {
    for accent in [0xff7a1a, 0x1a1a1a, 0xf5f5f5, 0x3366ff] {
      let colors = ThemeColors.derived(background: background, accent: accent)
      #expect(colors.canvas == background)
      #expect(colors.accent == accent)
      for (ink, ground) in [
        (colors.text, colors.canvas), (colors.text, colors.panel), (colors.text, colors.message), (colors.muted, colors.canvas),
        (colors.sidebarText, colors.selected), (colors.onAccent, accent), (colors.terminalText, colors.terminalBackground),
        (colors.red, colors.canvas),
      ] {
        #expect(NSColor(rgb: ink).contrast(with: NSColor(rgb: ground)) >= 4.45, "\(String(ink, radix: 16)) on \(String(ground, radix: 16))")
      }
    }
  }

  @Test func aNewThemeFollowsTheBackgroundAndKeepsColorsChosenByHand() throws {
    let editor = ThemeColorEditor(Look.fox.dark!, derives: true, style: Style(Preferences()))
    editor.background.color = NSColor(rgb: 0xfff4e0)
    editor.pick(editor.background)
    #expect(editor.colors == .derived(background: 0xfff4e0, accent: Look.fox.dark!.accent))
    let border = try #require(editor.well("Border"))
    border.color = NSColor(rgb: 0x123456)
    editor.pick(border)
    editor.background.color = NSColor(rgb: 0x201830)
    editor.pick(editor.background)
    #expect(editor.colors.line == 0x123456)
    #expect(editor.colors.canvas == 0x201830)
  }

  @Test func anImportedThemeKeepsItsOtherColors() {
    let old = Look.fox.dark!
    let editor = ThemeColorEditor(old, derives: false, style: Style(Preferences()))
    #expect(editor.colors == old)
    editor.accent.color = NSColor(rgb: 0x44cc88)
    editor.pick(editor.accent)
    #expect(editor.colors.accent == 0x44cc88)
    #expect(editor.colors.panel == old.panel)
    #expect(editor.colors.code == old.code)
    editor.background.color = NSColor(rgb: 0xffffff)
    editor.pick(editor.background)
    #expect(NSColor(rgb: editor.colors.muted).contrast(with: NSColor(rgb: 0xffffff)) >= 4.45)
  }

  @Test func everyColorNameIsTranslated() {
    let editor = ThemeColorEditor(Look.fox.dark!, derives: true, style: Style(Preferences()))
    NativeStrings.choice = "ja"
    defer { NativeStrings.choice = nil }
    let english = editor.shownNames.filter { NativeStrings.text($0) == $0 && !$0.hasPrefix("Terminal ") }
    #expect(english.isEmpty, "\(english)")
  }

  @Test func theFilterFindsAColorByName() {
    let editor = ThemeColorEditor(Look.fox.dark!, derives: true, style: Style(Preferences()))
    #expect(!editor.open)
    editor.toggle()
    #expect(editor.open)
    editor.filter.stringValue = "cursor"
    editor.filterColors()
    #expect(editor.shownNames == ["Terminal cursor"])
  }
}
