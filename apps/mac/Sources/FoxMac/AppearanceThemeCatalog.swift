import AppKit
import Compression
import CryptoKit

struct AppearanceThemeCatalog: Sendable {
  enum Sort: String, CaseIterable, Sendable {
    case downloadCount, rating, timestamp, relevance

    var title: String {
      switch self {
      case .downloadCount: "Most downloaded"
      case .rating: "Best rated"
      case .timestamp: "Newest"
      case .relevance: "Most relevant"
      }
    }
  }

  struct Entry: Decodable, Sendable {
    let namespace, name, version, license: String
    let displayName, description: String?
    let downloadCount: Int?
    let files: [String: URL]
    let homepage: URL?

    var title: String {
      guard let displayName, !displayName.isEmpty else { return name }
      return displayName
    }
    var prefix: String { "open-vsx:" + AppearanceThemeCatalog.digest(Data("\(namespace).\(name)".utf8)).prefix(16) + ":" }
  }

  private struct Manifest: Decodable {
    struct Contributions: Decodable {
      struct Theme: Decodable { let path: String; let label, uiTheme: String? }
      let themes: [Theme]
    }
    let license: String
    let contributes: Contributions
  }

  typealias Fetch = @Sendable (URL, String, Int) async throws -> Data
  var fetch: Fetch = request
  private static let maxPackage = 20 * 1024 * 1024
  private static let maxDocument = 256 * 1024
  private static let licenses: Set<String> = [
    "0BSD", "Apache-2.0", "BSD-2-Clause", "BSD-3-Clause", "CC0-1.0", "ISC", "MIT", "MPL-2.0", "Unlicense",
  ]

  func search(_ query: String, sort: Sort) async throws -> [Entry] {
    let query = query.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !query.isEmpty else { return [] }
    var url = URLComponents(string: "https://open-vsx.org/api/-/search")!
    url.queryItems = [
      URLQueryItem(name: "query", value: query), URLQueryItem(name: "category", value: "Themes"),
      URLQueryItem(name: "sortBy", value: sort.rawValue), URLQueryItem(name: "sortOrder", value: "desc"),
      URLQueryItem(name: "size", value: "16"),
    ]
    struct Result: Decodable {
      struct Identity: Decodable { let namespace, name: String }
      let extensions: [Identity]
    }
    let data = try await fetch(url.url!, "GET", 512 * 1024)
    let results = try JSONDecoder().decode(Result.self, from: data)
    enum Outcome: Sendable { case found(Entry), skipped, unavailable }
    return try await withThrowingTaskGroup(of: (Int, Outcome).self) { group in
      for (index, identity) in results.extensions.prefix(16).enumerated() {
        group.addTask {
          guard [identity.namespace, identity.name].allSatisfy(Self.identifier) else { return (index, .skipped) }
          let url = URL(string: "https://open-vsx.org/api/\(identity.namespace)/\(identity.name)")!
          do {
            let detail = try await fetch(url, "GET", Self.maxDocument)
            let entry = try JSONDecoder().decode(Entry.self, from: detail)
            guard Self.licenses.contains(entry.license),
              let package = entry.files["download"], Self.trusted(entry.files["sha256"])
            else { return (index, .skipped) }
            async let head = fetch(package, "HEAD", Self.maxPackage)
            _ = try await manifest(entry)
            _ = try await head
            return (index, .found(entry))
          } catch {
            try Task.checkCancellation()
            return (index, .unavailable)
          }
        }
      }
      var found: [(Int, Entry)] = []
      var receivedDetails = false
      for try await (index, outcome) in group {
        switch outcome {
        case .found(let entry): found.append((index, entry)); receivedDetails = true
        case .skipped: receivedDetails = true
        case .unavailable: break
        }
      }
      if !results.extensions.isEmpty && !receivedDetails {
        throw catalogError("Open VSX theme details are unavailable right now.")
      }
      return found.sorted { $0.0 < $1.0 }.prefix(8).map(\.1)
    }
  }

  private func manifest(_ entry: Entry) async throws -> Manifest {
    guard Self.licenses.contains(entry.license), let url = entry.files["manifest"] else { throw catalogError() }
    let data = try await fetch(url, "GET", Self.maxDocument)
    let manifest = try JSONDecoder().decode(Manifest.self, from: Self.json(data))
    guard manifest.license.caseInsensitiveCompare(entry.license) == .orderedSame,
      (1...40).contains(manifest.contributes.themes.count)
    else { throw catalogError() }
    return manifest
  }

  @MainActor
  func install(_ entry: Entry) async throws -> [CustomTheme] {
    guard let package = entry.files["download"], let checksum = entry.files["sha256"] else { throw catalogError() }
    async let info = manifest(entry)
    async let archive = fetch(package, "GET", Self.maxPackage)
    async let signature = fetch(checksum, "GET", 256)
    let (manifest, data, hash) = try await (info, archive, signature)
    let expected = String(decoding: hash, as: UTF8.self).split(whereSeparator: \.isWhitespace).first
    guard expected?.lowercased() == Self.digest(data) else { throw catalogError("That Open VSX theme failed its integrity check.") }
    let zip = try ThemeArchive(data)
    var themes: [CustomTheme] = []
    var names: Set<String> = []
    for entryTheme in manifest.contributes.themes {
      try Task.checkCancellation()
      guard let path = Self.resolve(entryTheme.path, from: "extension/package.json"),
        var theme = try? Self.themeJSON(path, from: zip, depth: 0)
      else { continue }
      if let label = entryTheme.label { theme["name"] = label }
      if let mode = entryTheme.uiTheme { theme["type"] = mode == "vs" || mode == "hc-light" ? "light" : "dark" }
      guard let bytes = try? JSONSerialization.data(withJSONObject: theme),
        let imported = try? CustomTheme.importTheme(bytes, filename: entry.title) else { continue }
      let prefix = entry.prefix + Self.digest(Data(path.utf8)).prefix(16)
      let index = themes.count
      var name = imported.name
      var suffix = 2
      while !names.insert(name.lowercased()).inserted {
        name = "\(imported.name) \(suffix)"
        suffix += 1
      }
      let id = themes.contains { $0.id == prefix } ? prefix + "-\(index)" : prefix
      themes.append(CustomTheme(id: id, name: name, light: imported.light, dark: imported.dark,
        collectionName: entry.title))
    }
    guard !themes.isEmpty else { throw catalogError("That extension does not contain supported color themes.") }
    return themes
  }

  private static func resolve(_ path: String, from parent: String) -> String? {
    guard !path.hasPrefix("/"), !path.contains("\\"), path.utf8.count <= 1024 else { return nil }
    var parts = parent.split(separator: "/").dropLast().map(String.init)
    for part in path.split(separator: "/") where part != "." {
      if part == ".." {
        guard parts.count > 1 else { return nil }
        parts.removeLast()
      } else { parts.append(String(part)) }
    }
    return parts.joined(separator: "/")
  }

  private static func themeJSON(_ path: String, from archive: ThemeArchive, depth: Int) throws -> [String: Any] {
    guard depth < 8 else { throw catalogError() }
    let bytes = try archive.read(path, limit: Self.maxDocument)
    guard var theme = try JSONSerialization.jsonObject(with: json(bytes)) as? [String: Any] else { throw catalogError() }
    if let include = theme["include"] as? String {
      guard let included = resolve(include, from: path) else { throw catalogError() }
      let parent = try themeJSON(included, from: archive, depth: depth + 1)
      let colors = (parent["colors"] as? [String: String] ?? [:]).merging(theme["colors"] as? [String: String] ?? [:]) { _, value in value }
      theme = parent.merging(theme) { _, value in value }
      theme["colors"] = colors
    }
    return theme
  }

  private static func json(_ data: Data) -> Data {
    let source = String(decoding: data, as: UTF8.self)
    let tokens = try! NSRegularExpression(pattern: #""(?:\\.|[^"\\])*"|//[^\r\n]*|/\*[\s\S]*?\*/|,(?=\s*[}\]])"#)
    func remove(_ input: String, where shouldRemove: (String) -> Bool) -> String {
      let result = NSMutableString(string: input)
      for match in tokens.matches(in: input, range: NSRange(location: 0, length: result.length)).reversed() {
        if shouldRemove(result.substring(with: match.range)) { result.replaceCharacters(in: match.range, with: "") }
      }
      return result as String
    }
    let uncommented = remove(source) { $0.hasPrefix("/") }
    return Data(remove(uncommented) { $0 == "," }.utf8)
  }

  private static func identifier(_ value: String) -> Bool {
    value.range(of: #"^[A-Za-z0-9_-]{1,100}$"#, options: .regularExpression) != nil
  }

  private static func digest(_ data: Data) -> String {
    SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
  }

  private static func trusted(_ url: URL?) -> Bool {
    url?.scheme == "https" && url?.host == "open-vsx.org"
      && url?.user == nil && url?.password == nil && url?.port == nil
  }

  private static func request(_ url: URL, _ method: String, _ limit: Int) async throws -> Data {
    guard trusted(url) else { throw catalogError() }
    var request = URLRequest(url: url, timeoutInterval: 10)
    request.httpMethod = method
    let (stream, response) = try await URLSession.shared.bytes(for: request, delegate: CatalogRedirects())
    guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode),
      trusted(http.url), http.expectedContentLength <= Int64(limit)
    else { stream.task.cancel(); throw catalogError("Open VSX is unavailable right now.") }
    if method == "HEAD" { return Data() }
    var data = Data()
    for try await byte in stream {
      guard data.count < limit else { stream.task.cancel(); throw catalogError() }
      data.append(byte)
    }
    return data
  }

  private final class CatalogRedirects: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
      newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void
    ) {
      completionHandler(AppearanceThemeCatalog.trusted(request.url) ? request : nil)
    }
  }
}

private func catalogError(_ message: String = "That Open VSX extension could not be opened.") -> NSError {
  NSError(domain: "Open VSX", code: 1, userInfo: [NSLocalizedDescriptionKey: message])
}

private struct ThemeArchive {
  private struct Entry {
    let offset, method, compressed, size: Int
  }

  private let data: Data
  private var entries: [String: Entry] = [:]

  init(_ data: Data) throws {
    self.data = data
    guard data.count >= 22, let end = stride(from: data.count - 22, through: max(0, data.count - 65557), by: -1)
      .first(where: { integer($0, 4) == 0x06054b50 && $0 + 22 + integer($0 + 20, 2) == data.count }),
      integer(end + 4, 4) == 0
    else { throw catalogError() }
    let count = integer(end + 10, 2)
    var cursor = integer(end + 16, 4)
    guard count <= 5_000, cursor <= end, integer(end + 12, 4) == end - cursor else { throw catalogError() }
    for _ in 0..<count {
      guard cursor + 46 <= end, integer(cursor, 4) == 0x02014b50 else { throw catalogError() }
      let nameStart = cursor + 46
      let nameEnd = nameStart + integer(cursor + 28, 2)
      let next = nameEnd + integer(cursor + 30, 2) + integer(cursor + 32, 2)
      guard next <= end, integer(cursor + 34, 2) == 0,
        let name = String(data: data[nameStart..<nameEnd], encoding: .utf8), entries[name] == nil
      else { throw catalogError() }
      if integer(cursor + 8, 2) & 1 == 0 {
        entries[name] = Entry(offset: integer(cursor + 42, 4), method: integer(cursor + 10, 2),
          compressed: integer(cursor + 20, 4), size: integer(cursor + 24, 4))
      }
      cursor = next
    }
    guard cursor == end else { throw catalogError() }
  }

  func read(_ path: String, limit: Int) throws -> Data {
    guard let entry = entries[path], (1...limit).contains(entry.size), entry.compressed > 0,
      entry.offset + 30 <= data.count, integer(entry.offset, 4) == 0x04034b50
    else { throw catalogError() }
    let start = entry.offset + 30 + integer(entry.offset + 26, 2) + integer(entry.offset + 28, 2)
    guard start + entry.compressed <= data.count else { throw catalogError() }
    let payload = data[start..<start + entry.compressed]
    if entry.method == 0, entry.size == payload.count { return Data(payload) }
    guard entry.method == 8 else { throw catalogError() }
    var output = Data(count: entry.size + 1)
    let decoded = output.withUnsafeMutableBytes { target in
      payload.withUnsafeBytes { source in
        compression_decode_buffer(target.bindMemory(to: UInt8.self).baseAddress!, target.count,
          source.bindMemory(to: UInt8.self).baseAddress!, source.count, nil, COMPRESSION_ZLIB)
      }
    }
    guard decoded == entry.size else { throw catalogError() }
    output.removeLast()
    return output
  }

  private func integer(_ start: Int, _ count: Int) -> Int {
    (0..<count).reduce(0) { $0 | (Int(data[start + $1]) << (8 * $1)) }
  }
}

@MainActor
final class AppearanceThemeSearch: Surface, NSSearchFieldDelegate {
  private let catalog: AppearanceThemeCatalog
  private let style: Style
  private let query = LiteralSearchField()
  private let status = NSTextField(wrappingLabelWithString: "")
  private let results = OverlayScroll()
  private let content = Surface()
  private var request: Task<Void, Never>?
  private var installation: Task<Void, Never>?
  private var sort: AppearanceThemeCatalog.Sort = .downloadCount
  private var sortChoice: Choice?
  private var options: [ActionButton] = []
  var isInstalled: ((AppearanceThemeCatalog.Entry) -> Bool)?
  var didInstall: ((AppearanceThemeCatalog.Entry, [CustomTheme]) -> Void)?

  init(style: Style, catalog: AppearanceThemeCatalog = AppearanceThemeCatalog()) {
    self.style = style
    self.catalog = catalog
    super.init(frame: .zero)
    put(style.label("Search community themes", -1, style.text, .medium), 0, 0, 390, 20)
    put(style.label("Find open-source themes from Open VSX.", -3, style.muted), 0, 21, 390, 18)
    query.placeholderString = "Search themes..."
    query.setAccessibilityLabel("Search Open VSX themes")
    query.delegate = self
    query.target = self
    query.action = #selector(searchNow)
    query.sendsWholeSearchString = true
    put(query, 0, 43, 390, 28)
    put(style.label("Popular", -3, style.muted), 0, 77, 47, 24)
    var x: CGFloat = 49
    for name in ["Dracula", "Catppuccin", "Nord", "Tokyo Night"] {
      let button = style.button(name) { [weak self] in
        self?.query.stringValue = name
        self?.searchNow()
      }
      button.paint(style.panel, style.corner(7), style.line)
      let width = button.intrinsicContentSize.width + 8
      put(button, x, 77, width, 24)
      options.append(button)
      x += width + 4
    }
    let sorts = AppearanceThemeCatalog.Sort.allCases
    let choice = Choice("Sort themes", sorts.map(\.title), sort.title) { [weak self] title in
      guard let self, let value = sorts.first(where: { $0.title == title }) else { return }
      sort = value
      searchNow()
    }
    choice.useSettingsStyle(style)
    put(choice, 230, 106, 160, 26)
    choice.isHidden = true
    sortChoice = choice
    status.font = style.font(-3)
    status.textColor = style.muted
    put(status, 0, 107, 223, 28)
    results.hasVerticalScroller = true
    results.autohidesScrollers = true
    results.drawsBackground = false
    results.documentView = content
    put(results, 0, 139, 390, 120)
  }

  required init?(coder: NSCoder) { fatalError() }

  func controlTextDidChange(_ obj: Notification) { search(after: .milliseconds(350)) }
  @objc private func searchNow() { search(after: .zero) }

  func cancel() {
    request?.cancel()
    installation?.cancel()
  }

  private func search(after delay: Duration) {
    guard installation == nil else { return }
    request?.cancel()
    let term = query.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
    render([])
    setStatus(term.isEmpty ? "" : "Searching themes...")
    guard !term.isEmpty else { return }
    request = Task { [weak self, catalog, sort] in
      do {
        try await Task.sleep(for: delay)
        let found = try await catalog.search(term, sort: sort)
        try Task.checkCancellation()
        self?.render(found)
        self?.setStatus(found.isEmpty ? "No supported open-source themes found. Try a broader search." : "")
      } catch {
        guard !Task.isCancelled else { return }
        let message = (error as NSError).domain == "Open VSX" ? error.localizedDescription : "Open VSX search failed."
        self?.setStatus(message, error: true)
      }
    }
  }

  private func setStatus(_ text: String, error: Bool = false) {
    status.stringValue = NativeStrings.text(text)
    status.textColor = error ? style.red : style.muted
  }

  private func render(_ entries: [AppearanceThemeCatalog.Entry]) {
    content.subviews = []
    sortChoice?.isHidden = entries.isEmpty
    var y: CGFloat = 0
    for entry in entries {
      let card = Surface()
      card.paint(style.panel, style.corner(8), style.line)
      card.put(style.label(entry.title, -1, style.text, .medium), 12, 7, 251, 20)
      let count = entry.downloadCount ?? 0
      let downloads = NativeStrings.format("Downloads: %@", count.formatted())
      card.put(style.label("\(entry.namespace) · \(downloads)", -3, style.muted), 12, 27, 249, 17)
      let descriptionText = entry.description.flatMap { $0.isEmpty ? nil : $0 }
      let description = NSTextField(wrappingLabelWithString: descriptionText ?? "A community color theme for your editor.")
      description.maximumNumberOfLines = 2
      description.font = style.font(-3)
      description.textColor = style.muted
      card.put(description, 12, 48, 355, 30)
      if let source = entry.homepage, source.scheme == "https", source.user == nil, source.password == nil {
        let link = style.button("", "arrow.up.right.square") { NSWorkspace.shared.open(source) }
        link.setAccessibilityLabel(NativeStrings.format("View source for %@", entry.title))
        card.put(link, 263, 8, 24, 25)
      }
      let updating = isInstalled?(entry) == true
      let verb = updating ? "Update" : "Install"
      let button = style.button(verb) { [weak self] in self?.confirm(entry, updating: updating, entries: entries) }
      button.setAccessibilityLabel(verb + " " + entry.title)
      button.paint(style.panel, style.corner(8), style.line)
      button.isEnabled = installation == nil
      card.put(button, 294, 8, 78, 26)
      content.put(card, 0, y, 386, 82)
      y += 87
    }
    content.setFrameSize(NSSize(width: 390, height: max(120, y)))
    results.contentView.scroll(to: .zero)
    results.reflectScrolledClipView(results.contentView)
  }

  private func confirm(
    _ entry: AppearanceThemeCatalog.Entry, updating: Bool, entries: [AppearanceThemeCatalog.Entry]
  ) {
    guard updating, let window else { install(entry, entries: entries); return }
    let alert = NSAlert()
    alert.messageText = NativeStrings.format("Update “%@”?", entry.title)
    alert.informativeText = NativeStrings.text("This replaces its installed variants, including any local edits. Variants no longer in the extension will be removed.")
    alert.addButton(withTitle: NativeStrings.text("Update"))
    alert.addButton(withTitle: NativeStrings.text("Cancel"))
    alert.beginSheetModal(for: window) { [weak self] response in
      if response == .alertFirstButtonReturn { self?.install(entry, entries: entries) }
    }
  }

  private func install(_ entry: AppearanceThemeCatalog.Entry, entries: [AppearanceThemeCatalog.Entry]) {
    guard installation == nil else { return }
    request?.cancel()
    setStatus(NativeStrings.format("Installing %@…", entry.title))
    query.isEnabled = false
    sortChoice?.isEnabled = false
    for option in options { option.isEnabled = false }
    installation = Task { [weak self, catalog] in
      do {
        let themes = try await catalog.install(entry)
        try Task.checkCancellation()
        self?.didInstall?(entry, themes)
      } catch {
        guard !Task.isCancelled else { return }
        self?.setStatus(error.localizedDescription, error: true)
      }
      guard let self else { return }
      installation = nil
      query.isEnabled = true
      sortChoice?.isEnabled = true
      for option in options { option.isEnabled = true }
      render(entries)
    }
    render(entries)
  }
}
