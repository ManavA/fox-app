import AppKit
import FoxKit
import Testing

@testable import FoxMac

@MainActor
struct SettingsWordsTests {
  private struct Catalog: Decodable {
    struct Entry: Decodable {
      struct Value: Decodable {
        struct Unit: Decodable { let value: String }
        let stringUnit: Unit
      }
      let localizations: [String: Value]?
    }
    let strings: [String: Entry]
  }

  /// Names that stay as they are in every language.
  private static let names: Set<String> = Set(Look.settingsChoices.map(\.label)).union([
    "Studio Mac", "SF Pro", "Menlo", "Fox", "T3 Code", "Vivid", "Aa", "trail-map", "field-notes", "GitHub", "FoxDB", "Ctrl+Space", "Ctrl+B",
    "Compare tile servers", "Sort notes by region", "Build server", "Field laptop", "Linux", "macOS", "FN", "TM", "Chrome", "Electron",
    "CLIProxyAPI hub", "ChatGPT Pro", "Claude", "Codex", "Cursor", "Ollama", "OpenCode", "GPT-5.4", "GPT-5.4 mini", "gpt-5.4",
    "gpt-5.4-mini", "HTTPS_PROXY", "Team hub", "check-map-tiles", "Check the map tiles before a release.", "codex", "sam@example.com",
    "Fix the distance function", "Robin",
  ]).union(NativeStrings.languageNames.values)

  /// A catalog text with a name, number or date in the place of its mark.
  private static func isFilled(_ text: String, _ known: Set<String>) -> Bool {
    known.contains { entry in
      let parts = entry.replacing(/%(\d\$)?[@d]/, with: "\u{0}").components(separatedBy: "\u{0}")
      guard parts.count > 1, text.hasPrefix(parts[0]), text.hasSuffix(parts[parts.count - 1]) else { return false }
      return parts.allSatisfy { text.contains($0) || $0.isEmpty }
    }
  }

  private func shown(in view: NSView) -> [String] {
    if view.isHidden || view is AppearanceSample || view is KeyboardKeyMarks { return [] }
    var texts = view.subviews.flatMap(shown(in:))
    if let choice = view as? Choice { texts.append(choice.shownTitle ?? choice.selectedItem?.attributedTitle?.string ?? choice.title) }
    else if let button = view as? NSButton, button.imagePosition != .imageOnly, button.title != "Button" { texts.append(button.attributedTitle.string.isEmpty ? button.title : button.attributedTitle.string) }
    else if let field = view as? NSTextField { texts.append(field.stringValue.isEmpty ? field.placeholderString ?? "" : field.stringValue) }
    return texts
  }

  @Test(arguments: ["de", "es", "fr", "ja", "ko", "pl", "pt-BR", "ru", "sv", "zh"])
  func everyTextOnTheFinishedPagesIsTranslated(_ language: String) async throws {
    let url = try #require(AppResources.url("Localizable", "xcstrings"))
    let catalog = try JSONDecoder().decode(Catalog.self, from: Data(contentsOf: url))
    let known = Set(catalog.strings.values.compactMap { $0.localizations?[language]?.stringUnit.value })
    var preferences = Preferences()
    preferences.language = language
    NativeStrings.choice = language
    defer { NativeStrings.choice = nil }
    let links = NavigationEntriesChoice.summary([])
    let fixture = try SettingsPagesFixture(preferences)
    let settings = fixture.settings
    settings.frame.size = NSSize(width: 1080, height: 760)
    settings.generalAdvanced = ["alerts", "sidebar"]
    settings.appearanceGalleryOpen = true
    settings.appearanceInterfaceAdvanced = true
    settings.appearanceTypographyAdvanced = true
    settings.appearanceTerminalAdvanced = true
    settings.composerAdvancedExpanded = true
    settings.advancedExpanded = true
    var missing = Set<String>()
    for page in [Settings.Page.general, .appearance, .keyboard, .chat, .agents, .projects, .computers, .access, .archived, .about] {
      await fixture.open(page)
      settings.layoutSubtreeIfNeeded()
      for text in shown(in: settings).flatMap({ $0.components(separatedBy: " · ") }) {
        let text = text.replacing(" (CODEX_HOME)", with: "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard text.contains(where: \.isLetter), text != links, !known.contains(text), !Self.names.contains(text), !Self.isFilled(text, known),
          text.wholeMatch(of: /\d+ px|[A-Z]|v?\d+\.\d+\.\d+.*|Fox \d.*|https?:\/\/.*|\/sample\/.*/) == nil else { continue }
        missing.insert(page.rawValue + ": " + text)
      }
    }
    #expect(missing.isEmpty, Comment(rawValue: "\n" + missing.sorted().joined(separator: "\n")))
  }

  @Test func everyShortcutNameIsPlainAndTranslated() throws {
    let url = try #require(AppResources.url("Localizable", "xcstrings"))
    let catalog = try JSONDecoder().decode(Catalog.self, from: Data(contentsOf: url))
    for name in Array(KeyboardShortcutDefaults.labels.values) + SettingsKeybindings.Condition.phraseTexts {
      #expect(!name.contains(": "), "\(name)")
      let languages = Set(catalog.strings[name]?.localizations?.keys.map { $0 } ?? [])
      #expect(languages.isSuperset(of: NativeStrings.languages.filter { $0 != "en" }), "\(name)")
    }
  }
}
