import AppKit

enum BrowserSearchEngine: String, Codable, CaseIterable {
  case duckduckgo, google, bing, brave, kagi, ecosia, custom

  var title: String {
    switch self {
    case .duckduckgo: "DuckDuckGo"
    case .brave: "Brave Search"
    default: rawValue.capitalized
    }
  }

  var template: String? {
    switch self {
    case .duckduckgo: "https://duckduckgo.com/?q=%s"
    case .google: "https://www.google.com/search?q=%s"
    case .bing: "https://www.bing.com/search?q=%s"
    case .brave: "https://search.brave.com/search?q=%s"
    case .kagi: "https://kagi.com/search?q=%s"
    case .ecosia: "https://www.ecosia.org/search?q=%s"
    case .custom: nil
    }
  }
}

extension Style {
  func browserSearchURL(_ input: String) -> URL? {
    let text = input.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !text.isEmpty, !text.contains("://"), !text.hasPrefix("file:") else { return nil }
    if text.contains("."), !text.contains(where: \.isWhitespace),
      let address = webAddress("https://" + text)
    {
      return address
    }
    let unreserved = CharacterSet(
      charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-._~")
    guard let escaped = text.addingPercentEncoding(withAllowedCharacters: unreserved),
      let template = browserSearchEngine.template ?? browserCustomSearchUrl,
      template.contains("%s")
    else { return nil }
    return webAddress(template.replacingOccurrences(of: "%s", with: escaped))
  }
}

#if !FOX_STORE
  extension Browser {
    func applyBrowserDefaults() {
      guard let style = previewStyle, let page else { return }
      page.pageZoom = style.browserZoom
      switch style.browserAppearance {
      case "light": page.appearance = NSAppearance(named: .aqua)
      case "dark": page.appearance = NSAppearance(named: .darkAqua)
      default: page.appearance = nil
      }
    }
  }
#endif
