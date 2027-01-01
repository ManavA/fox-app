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
    "CLIProxyAPI hub", "Antigravity", "ChatGPT Pro", "Claude", "Codex", "Cursor", "Ollama", "OpenCode", "GPT-5.4", "GPT-5.4 mini", "gpt-5.4",
    "gpt-5.4-mini", "HTTPS_PROXY", "Team hub", "map-tiles", "tiles --local", "check-map-tiles", "Check the map tiles before a release.", "codex", "sam@example.com",
    "Fix the distance function", "Robin", "documentation", "work-tracker", "t3", "DuckDuckGo", "1Password", "Trail team", "Bing", "Brave Search", "Ecosia", "Google", "Kagi", "Pierre", "CPU", "Conventional Commits", "Whoosh", "Whoosh?", "Fox server", "The project checkout is missing.", "Apple M4 Max", "Apache 2.0",
    "Whisper Large v3 Turbo", "Parakeet Unified English 0.6B", "Qwen3.5 0.8B", "Qwen3.5 4B", "Nightly dependency check", "Watch flaky tests",
    "Check the trail map", "Format field notes with two spaces.", "Run the distance tests after a change to the route parser.",
  ]).union(NativeStrings.languageNames.values).union(NSFontManager.shared.availableFontFamilies)

  /// A catalog text with a name, number or date in the place of its mark.
  private static func isFilled(_ text: String, _ known: Set<String>) -> Bool {
    known.contains { entry in
      let parts = entry.replacing(/%(\d\$)?[@d]/, with: "\u{0}").components(separatedBy: "\u{0}")
      let short = parts.joined().filter(\.isLetter).count < 6
      guard parts.count > 1, !short || ((text.contains(where: \.isNumber) || names.contains(where: text.contains)) && text.split(separator: " ").count < 10), text.hasPrefix(parts[0]), text.hasSuffix(parts[parts.count - 1]) else { return false }
      return parts.allSatisfy { text.contains($0) || $0.isEmpty }
    }
  }

  private func shown(in view: NSView) -> [String] {
    if view.isHidden || view is AppearanceSample || view is KeyboardKeyMarks { return [] }
    var texts = view.subviews.flatMap(shown(in:))
    if let choice = view as? Choice { texts += [choice.shownTitle ?? choice.title] + choice.itemArray.filter { !$0.isSeparatorItem }.map { $0.attributedTitle?.string ?? $0.title } }
    else if let button = view as? NSButton, button.imagePosition != .imageOnly, button.title != "Button" { texts.append(button.attributedTitle.string.isEmpty ? button.title : button.attributedTitle.string) }
    else if let field = view as? NSTextField { texts.append(field.stringValue.isEmpty ? field.placeholderAttributedString?.string ?? field.placeholderString ?? "" : field.stringValue) }
    return texts
  }

  @Test(arguments: ["de", "es", "fr", "ja", "ko", "pl", "pt-BR", "ru", "sv", "zh"])
  func everyTextOnThePagesIsTranslated(_ language: String) async throws {
    let url = try #require(AppResources.url("Localizable", "xcstrings"))
    let catalog = try JSONDecoder().decode(Catalog.self, from: Data(contentsOf: url))
    let known = Set(catalog.strings.values.compactMap { $0.localizations?[language]?.stringUnit.value.replacing("%%", with: "%") })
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
    for page in Settings.pages where page != .licenses {
      for fold in ["Advanced", "larger", "Recent decisions", "Submodules"] { settings.hostState.open.insert(page.rawValue + "|" + fold) }
      await fixture.open(page)
      settings.layoutSubtreeIfNeeded()
      for text in shown(in: settings).flatMap({ $0.components(separatedBy: " · ") }) {
        let text = text.replacing(" (CODEX_HOME)", with: "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard text.contains(where: \.isLetter), text != links, !known.contains(text), !Self.names.contains(text), !Self.isFilled(text, known),
          text.wholeMatch(of: /\d+ px|[\d.,]+\s?(?:[GM]B|[GM]o|[ГМ]Б)|[A-Z]|v?\d+\.\d+\.\d+.*|Fox \d.*|https?:\/\/.*|\/sample\/.*/) == nil else { continue }
        missing.insert(page.rawValue + ": " + text)
      }
    }
    #expect(missing.isEmpty, Comment(rawValue: "\n" + missing.sorted().joined(separator: "\n")))
  }

  @Test(arguments: ["providers", "login", "sign in", "account"])
  func accountSettingsAreSearchable(_ query: String) {
    #expect(Settings.searchResults(query).contains { $0.page == .agents && $0.title == "Agents & accounts" })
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

  /// Questions, errors and rare states do not show on a page at rest, so this reads them in the source.
  @Test func everySentenceInTheSettingsIsTranslated() throws {
    let url = try #require(AppResources.url("Localizable", "xcstrings"))
    let catalog = try JSONDecoder().decode(Catalog.self, from: Data(contentsOf: url)).strings
    let languages = Set(NativeStrings.languages.filter { $0 != "en" })
    let folder = URL(filePath: #filePath).deletingLastPathComponent().appending(path: "../../Sources/FoxMac")
    let others = ["GeneralPhoneDialog", "GeneralTelemetry", "ThemeColorEditor", "KeyboardShortcutEditor", "KeyboardSettingsPage",
      "PairingForm", "PhoneSheet", "LicenseList"]
    let data = ["SettingsCatalog", "AppearanceSamples", "AppearanceMath", "AppearanceEffects"]
    let files = try FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil).filter {
      let name = $0.deletingPathExtension().lastPathComponent
      return (name.hasPrefix("Settings") || name.hasPrefix("Appearance") || others.contains(name)) && !data.contains(name)
    }
    #expect(files.count > 40)
    let literal = try Regex(#""((?:[^"\\]|\\\((?:[^()"]|"[^"]*"|\([^()]*\))*\)|\\.)*)""#, as: (Substring, Substring).self)
    let sentence = try Regex(#"[A-Za-z]{2,}[^A-Za-z]+[a-z]{2,}.*[.?…!]\s*$"#)
    var missing = [String]()
    for file in files {
      for (index, line) in try String(contentsOf: file, encoding: .utf8).components(separatedBy: "\n").enumerated()
      where !line.trimmingCharacters(in: .whitespaces).hasPrefix("//") {
        for match in line.matches(of: literal) where match.output.1.firstMatch(of: sentence) != nil
          || ["NativeStrings.text(", "NativeStrings.format("].contains(where: line[..<match.range.lowerBound].hasSuffix) {
          let text = String(match.output.1).replacing("\\\"", with: "\"").replacing("\\n", with: "\n")
          guard !text.hasPrefix("http"), !languages.isSubset(of: catalog[text]?.localizations?.keys.map { $0 } ?? []) else { continue }
          missing.append("\(file.lastPathComponent):\(index + 1): \(text)")
        }
      }
    }
    #expect(missing.isEmpty, Comment(rawValue: "\n" + missing.sorted().joined(separator: "\n")))
  }
}
