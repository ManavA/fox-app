import AppKit

struct LicenseEntry: Decodable, Sendable, Equatable {
  let name: String
  var version: String?
  let license: String
  var sourceUrl: String?
  let noticeText: String
}

enum LicenseCatalog {
  private struct Manifest: Decodable { let entries: [LicenseEntry] }

  /// What Fox itself brings, then every package and asset that the release build listed.
  static func read(_ resources: URL) -> [LicenseEntry] {
    let own = [
      ("Fox", "AGPL-3.0-or-later", "Fox-LICENSE"), ("Ghostty", "MIT", "Ghostty-LICENSE"),
      ("Lucide", "ISC", "Fox_FoxMac.bundle/ProjectArtwork/Lucide-LICENSE.txt"), ("Node.js", "MIT", "engine/Node-LICENSE"),
    ].compactMap { name, license, file in
      (try? String(contentsOf: resources.appending(path: file), encoding: .utf8)).map {
        LicenseEntry(name: name, license: license, noticeText: $0)
      }
    }
    let lists = ["engine/server/client/third-party-licenses.json", "third-party-licenses.json"]
    let listed = lists.lazy.compactMap { try? Data(contentsOf: resources.appending(path: $0)) }.first
      .flatMap { try? JSONDecoder().decode(Manifest.self, from: $0).entries } ?? []
    let viewer = AppResources.url("DeviceStream-LICENSES", "txt", folders: [resources.appending(path: "Fox_FoxMac.bundle")])
      .flatMap { try? String(contentsOf: $0, encoding: .utf8) }
      .map { LicenseEntry(name: "Device viewer", license: "MIT", noticeText: $0) }
    return own + [viewer].compactMap { $0 } + listed.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
  }

  static func matching(_ query: String, in entries: [LicenseEntry]) -> [LicenseEntry] {
    let words = query.split(separator: " ")
    return words.isEmpty ? entries : entries.filter { entry in
      words.allSatisfy { (entry.name + " " + entry.license).localizedCaseInsensitiveContains($0) }
    }
  }
}

final class LicenseList: Surface, NSSearchFieldDelegate, NSTableViewDataSource, NSTableViewDelegate {
  static let height: CGFloat = 520
  private static let row: CGFloat = 34
  let filter: NSSearchField = LiteralSearchField(centersSearchText: true)
  let table = NSTableView()
  private(set) var shown: [LicenseEntry]
  private let entries: [LicenseEntry]
  private let style: Style
  private let scroll = OverlayScroll()
  private let empty: NSTextField
  private let field = Surface()
  private let open: (LicenseEntry) -> Void

  init(_ entries: [LicenseEntry], style: Style, open: @escaping (LicenseEntry) -> Void) {
    self.entries = entries
    self.style = style
    self.open = open
    shown = entries
    empty = style.label(NativeStrings.text("No matches"), -1, style.muted)
    super.init(frame: .zero)
    filter.placeholderString = NativeStrings.text("Search licenses")
    filter.setAccessibilityLabel(NativeStrings.text("Search licenses"))
    filter.delegate = self
    filter.isBezeled = false
    filter.drawsBackground = false
    field.paint(style.text.withAlphaComponent(0.07), style.corner(15))
    addSubview(field)
    addSubview(filter)
    table.addTableColumn(NSTableColumn(identifier: .init("license")))
    table.headerView = nil
    table.backgroundColor = .clear
    table.style = .plain
    table.rowHeight = Self.row
    table.intercellSpacing = .zero
    table.selectionHighlightStyle = .none
    table.dataSource = self
    table.delegate = self
    scroll.drawsBackground = false
    scroll.hasVerticalScroller = true
    scroll.autohidesScrollers = true
    scroll.documentView = table
    addSubview(scroll)
    addSubview(empty)
    empty.isHidden = true
  }

  required init?(coder: NSCoder) { fatalError() }

  override func layout() {
    super.layout()
    put(field, 14, 10, bounds.width - 28, 30)
    put(filter, 22, 14, bounds.width - 44, 22)
    put(scroll, 0, 50, bounds.width, bounds.height - 58)
    put(empty, 14, 60, bounds.width - 28, 20)
    table.tableColumns[0].width = bounds.width
  }

  func controlTextDidChange(_ notification: Notification) {
    shown = LicenseCatalog.matching(filter.stringValue, in: entries)
    empty.isHidden = !shown.isEmpty
    table.reloadData()
  }

  func numberOfRows(in tableView: NSTableView) -> Int { shown.count }

  func tableView(_ tableView: NSTableView, viewFor column: NSTableColumn?, row: Int) -> NSView? {
    let entry = shown[row]
    let button = style.button("", nil) { [weak self] in self?.open(entry) }
    button.isBordered = false
    let title = [entry.name, entry.version].compactMap { $0 }.joined(separator: " ")
    button.setAccessibilityLabel(title + ", " + entry.license)
    let name = style.label(title, 0, style.text), license = style.label(entry.license, -1, style.muted)
    license.alignment = .right
    let width = tableView.bounds.width, side = min(220, width * 0.4)
    for label in [name, license] {
      label.lineBreakMode = .byTruncatingTail
      label.setAccessibilityElement(false)
    }
    button.put(name, 14, 7, width - side - 40, 20)
    button.put(license, width - side - 14, 7, side, 20)
    return button
  }

  static func text(_ entry: LicenseEntry, style: Style, language: String?) -> GeneralDialog {
    let dialog = GeneralDialog(style, language: language, width: 620)
    dialog.note([entry.name, entry.version].compactMap { $0 }.joined(separator: " "), heading: true)
    dialog.note(entry.license)
    let scroll = OverlayScroll(), text = NSTextView()
    text.isEditable = false
    text.drawsBackground = false
    text.font = .monospacedSystemFont(ofSize: 11, weight: .regular)
    text.textColor = style.text
    text.string = entry.noticeText
    text.isVerticallyResizable = true
    text.autoresizingMask = .width
    text.frame.size = NSSize(width: dialog.contentWidth, height: 380)
    scroll.drawsBackground = false
    scroll.hasVerticalScroller = true
    scroll.documentView = text
    dialog.add(scroll, height: 380)
    if let source = entry.sourceUrl.flatMap(URL.init), source.scheme == "https" {
      dialog.button("Open website", footer: true) { Outside.open(source) }
    }
    dialog.button("Close", footer: true) { [weak dialog] in dialog?.close() }
    dialog.layout()
    return dialog
  }
}
