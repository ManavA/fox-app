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

  extension Settings {
    func showBrowserPreferences(_ rows: SettingsRows) {
      rows.section("Browser")
      let engines = BrowserSearchEngine.allCases
      let current = workspace.p.browserSearchEngine ?? .duckduckgo
      rows.picker(
        "Search engine",
        Choice("Search engine", engines.map(\.title), current.title) {
          [weak self] name in
          guard let self, let engine = engines.first(where: { $0.title == name }) else { return }
          if engine == .custom, workspace.p.browserCustomSearchUrl == nil {
            editSearchTemplate()
          } else {
            change { $0.browserSearchEngine = engine }
          }
        }, state: "Use this search engine when you type a query into the address bar.",
        icon: "magnifyingglass")
      if current == .custom {
        let edit = rows.action("Edit", for: "custom search URL") { [weak self] in
          self?.editSearchTemplate()
        }
        rows.item(
          "Custom search URL", workspace.p.browserCustomSearchUrl ?? "", icon: "link",
          controls: [edit])
      }
      let zooms: [Double] = [
        0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5,
      ]
      let zoomLabels = zooms.map { "\(Int(round($0 * 100)))%" }
      let zoom = workspace.p.browserDefaultZoomFactor ?? 1
      rows.picker(
        "Default browser zoom",
        Choice("Default browser zoom", zoomLabels, "\(Int(round(zoom * 100)))%") {
          [weak self] name in
          guard let index = zoomLabels.firstIndex(of: name) else { return }
          self?.change { $0.browserDefaultZoomFactor = zooms[index] }
        }, state: "Zoom for newly opened browser tabs.", icon: "magnifyingglass")
      let modes = ["System", "Light", "Dark"]
      rows.picker(
        "Default browser appearance",
        Choice(
          "Default browser appearance", modes,
          (workspace.p.browserDefaultAppearance ?? "system").capitalized
        ) { [weak self] name in
          self?.change { $0.browserDefaultAppearance = name.lowercased() }
        }, state: "Appearance for newly opened browser tabs.", icon: "circle.lefthalf.filled")
    }

    private func editSearchTemplate() {
      guard let window else { return }
      let form = SettingsForm(title: "Custom search URL")
      let input = form.field("Search URL", value: workspace.p.browserCustomSearchUrl ?? "")
      form.note("Use %s where the search terms should go.")
      form.present(on: window) { [weak self] in
        let url = input.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
        guard url.contains("%s"),
          webAddress(url.replacingOccurrences(of: "%s", with: "search")) != nil
        else { return "Enter an HTTP or HTTPS URL that contains %s." }
        self?.change {
          $0.browserSearchEngine = .custom
          $0.browserCustomSearchUrl = url
        }
        return nil
      }
    }
  }
#endif
