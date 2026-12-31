import AppKit
import FoxKit

final class ChangesRefPicker: Surface, NSSearchFieldDelegate {
  let search = NSSearchField()
  private let scroll = OverlayScroll()
  private let list = Surface()
  private let style: Style
  private let choice: (String?) -> Void
  private let selected: String?
  private var message = "Loading refs…"
  var onSearch: ((String) -> Void)?
  struct RefChoice {
    let label: String
    let value: String
    let remote: String?
    let remoteOnly: Bool
  }
  var refs = [RefChoice]() {
    didSet { message = "No matching refs."; updateRows() }
  }

  static func choices(local: [ReviewRef], remote: [ReviewRef], current: String) -> [RefChoice] {
    var remaining = remote
    var choices = [RefChoice]()
    for ref in local where ref.name != current {
      let matching = remaining.indices.filter { index in
        guard let name = remaining[index].remoteName else { return false }
        return remaining[index].name == name + "/" + ref.name
      }
      let preferred = matching.first { remaining[$0].remoteName == "origin" } ?? matching.first
      let counterpart = preferred.map { remaining.remove(at: $0).name }
      choices.append(.init(label: ref.name, value: ref.name, remote: counterpart, remoteOnly: false))
    }
    return choices + remaining.map { .init(label: $0.name, value: $0.name, remote: nil, remoteOnly: true) }
  }

  init(_ style: Style, selected: String?, choose: @escaping (String?) -> Void) {
    self.style = style
    self.selected = selected
    choice = choose
    super.init(frame: NSRect(x: 0, y: 0, width: 284, height: 290))
    paint(style.panel)
    search.placeholderString = "Search refs..."
    search.delegate = self
    scroll.drawsBackground = false
    scroll.hasVerticalScroller = true
    scroll.documentView = list
    subviews = [search, scroll]
    updateRows()
  }

  required init?(coder: NSCoder) { fatalError() }

  override func layout() {
    super.layout()
    put(search, 8, 8, bounds.width - 16, 26)
    put(scroll, 4, 41, bounds.width - 8, bounds.height - 45)
    updateRows()
  }

  func showError(_ error: String) { message = error; updateRows() }
  func controlTextDidChange(_ notification: Notification) {
    updateRows()
    onSearch?(search.stringValue.trimmingCharacters(in: .whitespacesAndNewlines))
  }

  private func updateRows() {
    let query = search.stringValue
    let filtered = refs.filter {
      query.isEmpty || $0.label.localizedCaseInsensitiveContains(query)
        || $0.remote?.localizedCaseInsensitiveContains(query) == true
    }
    let width = max(0, scroll.contentSize.width)
    list.subviews = []
    var y: CGFloat = 0
    if query.isEmpty || "Automatic".localizedCaseInsensitiveContains(query) {
      let automatic = style.button("Automatic", selected == nil ? "checkmark" : nil) { [weak self] in
        self?.choice(nil)
      }
      automatic.alignment = .left
      automatic.imagePosition = .imageLeading
      list.put(automatic, 4, y, max(0, width - 8), 28)
      y += 28
    }
    for ref in filtered {
      let row = style.button(ref.label, ref.value == selected ? "checkmark" : nil) { [weak self] in
        self?.choice(ref.value)
      }
      row.alignment = .left
      row.imagePosition = .imageLeading
      row.lineBreakMode = .byTruncatingMiddle
      let suffixWidth: CGFloat = ref.remoteOnly ? 79 : ref.remote == nil ? 0 : 28
      list.put(row, 4, y, width - 8 - suffixWidth, 28)
      if let remote = ref.remote {
        let alternate = style.button("Use remote version of " + ref.label,
          selected == remote ? "checkmark" : "cloud") { [weak self] in self?.choice(remote) }
        list.put(alternate, width - 32, y, 28, 28)
      }
      if ref.remoteOnly {
        let badge = style.label("Remote only", -3, style.muted)
        list.put(badge, width - suffixWidth, y + 6, suffixWidth - 8, 16)
      }
      y += 28
    }
    if filtered.isEmpty {
      list.put(style.label(message, -2, style.muted), 8, y, max(0, width - 16), 24)
      y += 24
    }
    list.frame = NSRect(x: 0, y: 0, width: width, height: y)
  }
}
