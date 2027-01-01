import AppKit
import FoxKit
import FoxTerm

struct BrowserVisit: Codable, Equatable {
  var url: String
  var title: String?
  var at: Date

  /// The address as a person reads it.
  var place: String {
    guard let parts = URLComponents(string: url), let host = parts.host else { return url }
    return host + (parts.port.map { ":\($0)" } ?? "") + (parts.path == "/" ? "" : parts.path) + (parts.query.map { "?" + $0 } ?? "")
  }
}

/// The pages that a person opened in the browser pane, apart for each project.
@MainActor final class BrowserHistory {
  static let limit = 50, projects = 20, shown = 8
  private(set) var visits: [String: [BrowserVisit]]
  private let save: ([String: [BrowserVisit]]) -> Void

  init(_ visits: [String: [BrowserVisit]] = [:], save: @escaping ([String: [BrowserVisit]]) -> Void = { _ in }) {
    self.visits = visits.mapValues { list in
      var seen = Set<String>()
      return list.compactMap { visit in
        guard let url = URL(string: visit.url) else { return nil }
        var visit = visit
        visit.url = Self.plain(url)
        return seen.insert(Self.key(visit.url)).inserted ? visit : nil
      }
    }
    self.save = save
    if self.visits != visits { save(self.visits) }
  }

  static func isNear(_ url: URL) -> Bool {
    Style.nearbyAddress((url.host ?? "") + (url.port.map { ":\($0)" } ?? "")) != nil
  }

  /// A query or a fragment of a website can hold a key, so only local pages keep them.
  static func plain(_ url: URL) -> String {
    guard !isNear(url), var parts = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return url.absoluteString }
    parts.query = nil
    parts.fragment = nil
    parts.user = nil
    parts.password = nil
    return parts.string ?? ""
  }

  static func kept(live: Bool) -> BrowserHistory {
    guard live, !Outside.recordsOnly, let folder = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
    else { return BrowserHistory() }
    let file = PageCache(folder: folder.appending(path: (Bundle.main.bundleIdentifier ?? "Fox") + "/browser"))
    return BrowserHistory(file.load("recent") ?? [:]) { file.save($0, as: "recent") }
  }

  /// Every name of this computer is one place.
  private static func key(_ address: String) -> String {
    guard var parts = URLComponents(string: address), let host = parts.host?.lowercased() else { return address }
    if ["127.0.0.1", "0.0.0.0", "[::1]", "::1", "localhost"].contains(host) { parts.host = "localhost" }
    return parts.string ?? address
  }

  func add(_ url: URL, title: String?, project: String, at date: Date = .now) {
    let address = Self.plain(url)
    guard address.count <= 2048 else { return }
    let key = Self.key(address)
    var list = visits[project] ?? []
    let old = list.first { Self.key($0.url) == key }
    list.removeAll { Self.key($0.url) == key }
    let name = title.flatMap { $0.isEmpty ? nil : String($0.prefix(512)) }
    list.insert(.init(url: address, title: name ?? old?.title, at: date), at: 0)
    visits[project] = Array(list.prefix(Self.limit))
    while visits.count > Self.projects, let oldest = visits.min(by: { ($0.value.first?.at ?? .distantPast) < ($1.value.first?.at ?? .distantPast) }) {
      visits[oldest.key] = nil
    }
    save(visits)
  }

  func remove(_ address: String, project: String) {
    visits[project]?.removeAll { $0.url == address }
    if visits[project]?.isEmpty == true { visits[project] = nil }
    save(visits)
  }

  func clear() {
    visits = [:]
    save(visits)
  }

  func recent(_ project: String) -> [BrowserVisit] { Array((visits[project] ?? []).prefix(Self.shown)) }
}

/// The last pages of the project, shown while the browser has no page.
@MainActor final class BrowserRecents: Surface {
  static let rowHeight: CGFloat = 32, heading: CGFloat = 28

  final class Row: Surface {
    let open, remove: ActionButton

    init(_ visit: BrowserVisit, _ style: Style, open run: @escaping () -> Void, remove gone: @escaping () -> Void) {
      let name = visit.title ?? visit.place
      open = style.button(name, "clock", run)
      remove = style.button(NativeStrings.format("Remove %@ from the list", visit.place), "xmark", gone)
      super.init(frame: .zero)
      open.imagePosition = .imageLeading
      open.alignment = .left
      open.lineBreakMode = .byTruncatingTail
      open.setInteraction(hover: style.hover, pressed: style.pressed)
      let words = NSMutableAttributedString(string: name, attributes: [.font: style.font(-1), .foregroundColor: style.text])
      if visit.title != nil {
        words.append(.init(string: "  " + visit.place, attributes: [.font: style.font(-2), .foregroundColor: style.muted]))
      }
      let line = NSMutableParagraphStyle()
      line.lineBreakMode = .byTruncatingTail
      words.addAttribute(.paragraphStyle, value: line, range: NSRange(location: 0, length: words.length))
      open.attributedTitle = words
      open.masksTitle = true
      open.toolTip = visit.url
      open.setAccessibilityLabel(visit.title.map { $0 + ", " + visit.place } ?? visit.place)
      Quiet.attach(self) { [weak self] in self.map { [$0.remove] } ?? [] }
    }
    required init?(coder: NSCoder) { fatalError() }
    override func layout() {
      super.layout()
      put(open, 0, 0, bounds.width - 30, bounds.height)
      put(remove, bounds.width - 27, 3, 26, 26)
    }
  }

  private(set) var rows = [Row]()
  private var shown = [BrowserVisit]()
  private var title: NSTextField?
  var height: CGFloat { rows.isEmpty ? 0 : Self.heading + CGFloat(rows.count) * Self.rowHeight }

  func show(_ visits: [BrowserVisit], _ style: Style, force: Bool = false, open: @escaping (BrowserVisit) -> Void,
    remove: @escaping (BrowserVisit) -> Void)
  {
    guard force || visits != shown else { return }
    shown = visits
    rows = visits.map { visit in Row(visit, style, open: { open(visit) }, remove: { remove(visit) }) }
    let label = style.label(NativeStrings.text("Recently used"), -2, style.muted, .medium)
    title = label
    subviews = rows.isEmpty ? [] : [label] + rows
    needsLayout = true
  }

  override func layout() {
    super.layout()
    if let title, !rows.isEmpty { put(title, 4, 2, bounds.width - 8, 20) }
    for (index, row) in rows.enumerated() {
      put(row, 0, Self.heading + CGFloat(index) * Self.rowHeight, bounds.width, Self.rowHeight)
    }
  }
}

extension Browser {
  func showRecents(_ most: Int, force: Bool = false) {
    guard page == nil, tryAgain.isHidden, !isPopup, let style = previewStyle, let workspace = hostWorkspace else {
      recents.isHidden = true
      return
    }
    let history = workspace.root.browserHistory, project = historyProject
    recents.show(Array(history.recent(project).prefix(max(0, most))), style, force: force, open: { [weak self] visit in
      if let url = URL(string: visit.url) { self?.open(url) }
    }, remove: { [weak self] visit in
      history.remove(visit.url, project: project)
      self?.needsLayout = true
    })
    recents.isHidden = recents.rows.isEmpty
  }
}
