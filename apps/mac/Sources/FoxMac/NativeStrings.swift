import Foundation
import FoxKit

@MainActor
enum NativeStrings {
  private struct Catalog: Decodable {
    struct Entry: Decodable {
      struct Translation: Decodable {
        struct Unit: Decodable { let value: String }
        let stringUnit: Unit
      }
      let localizations: [String: Translation]?
    }
    let strings: [String: Entry]
  }

  private static let catalog: Catalog? = {
    guard let url = AppResources.url("Localizable", "xcstrings"), let data = try? Data(contentsOf: url) else { return nil }
    return try? JSONDecoder().decode(Catalog.self, from: data)
  }()

  static let languages = ["en", "de", "es", "fr", "ja", "ko", "pl", "pt-BR", "ru", "sv", "zh"]
  static let languageNames = [
    "en": "English", "de": "Deutsch", "es": "Español", "fr": "Français",
    "ja": "日本語", "ko": "한국어", "pl": "Polski", "pt-BR": "Português (Brasil)",
    "ru": "Русский", "sv": "Svenska", "zh": "中文（简体）",
  ]
  static var choice: String?
  static func language(preferred: [String]) -> String {
    for value in preferred {
      let normalized = value.replacingOccurrences(of: "_", with: "-")
      if let exact = languages.first(where: { $0.caseInsensitiveCompare(normalized) == .orderedSame }) {
        return exact
      }
      let base = normalized.split(separator: "-").first?.lowercased()
      if let regional = languages.first(where: { $0.split(separator: "-").first?.lowercased() == base }) {
        return regional
      }
    }
    return "en"
  }

  static var resolvedLanguage: String { resolvedLanguage(for: choice) }

  static func resolvedLanguage(for choice: String?) -> String {
    choice.map { languages.contains($0) ? $0 : language(preferred: Locale.preferredLanguages) } ?? "en"
  }

  static var locale: Locale {
    let language = resolvedLanguage
    return Locale.current.identifier(.bcp47).hasPrefix(language) ? .current : Locale(identifier: language)
  }

  static func menuAge(_ date: Date) -> String {
    if date == .distantPast { return "" }
    let now = Date.now
    if now.timeIntervalSince(date) >= 7 * 24 * 60 * 60 {
      return date.formatted(.dateTime.month(.abbreviated).day().locale(locale))
    }
    let formatter = RelativeDateTimeFormatter()
    formatter.locale = locale
    formatter.unitsStyle = .abbreviated
    return formatter.localizedString(for: min(date, now), relativeTo: now)
  }

  static func text(_ source: String) -> String { text(source, language: choice) }

  static func parts(_ source: String) -> String {
    source.components(separatedBy: " · ").map { text($0) }.joined(separator: " · ")
  }

  static func format(_ source: String, _ values: CVarArg...) -> String {
    String(format: text(source), arguments: values)
  }

  static func waitingForComputer(at base: URL) -> String {
    format("%@ can’t be reached. Check that it is on and that this Mac is on its network.",
      Destination(base: base, environmentID: "", local: false).name)
  }

  static func text(_ source: String, language: String?) -> String {
    catalog?.strings[source]?.localizations?[resolvedLanguage(for: language)]?.stringUnit.value ?? source
  }
}
