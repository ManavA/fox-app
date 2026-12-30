import Foundation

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
    let name = "Localizable"
    let ext = "xcstrings"
    let url = Bundle.main.url(forResource: name, withExtension: ext)
      ?? Bundle.module.url(forResource: name, withExtension: ext)
    guard let url, let data = try? Data(contentsOf: url) else { return nil }
    return try? JSONDecoder().decode(Catalog.self, from: data)
  }()

  static let languages = ["en", "de", "es", "fr", "ja", "ko", "pl", "pt-BR", "ru", "sv", "zh"]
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

  static func text(_ source: String) -> String {
    let language = choice == "system" ? language(preferred: Locale.preferredLanguages) : (choice ?? "en")
    return catalog?.strings[source]?.localizations?[language]?.stringUnit.value ?? source
  }
}
