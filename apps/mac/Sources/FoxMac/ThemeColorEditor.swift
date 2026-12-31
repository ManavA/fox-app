import AppKit
import FoxKit

extension ThemeColors {
  /// A whole theme from two colors. Every text stays readable on the surface below it.
  static func derived(background: Int, accent: Int) -> Self {
    let ground = NSColor(rgb: background), tint = NSColor(rgb: accent)
    let dark = ground.relativeDark
    let ink = NSColor(rgb: dark ? 0xffffff : 0)
    var colors = (dark ? Look.fox.dark : Look.fox.light)!
    func step(_ amount: CGFloat) -> NSColor { ground.mixed(toward: ink, amount: amount) }
    let panel = step(0.05), raised = step(0.09), sidebar = step(0.03), selected = step(0.13)
    let surfaces = [ground, panel, raised, sidebar, selected]
    let text = ink.mixed(toward: ground, amount: 0.08).readable(on: surfaces)
    let muted = ink.mixed(toward: ground, amount: 0.4).readable(on: surfaces)
    colors.canvas = background
    colors.codeBackground = background
    colors.terminalBackground = background
    colors.sidebar = sidebar.rgbValue
    colors.panel = panel.rgbValue
    colors.raised = raised.rgbValue
    colors.line = step(0.15).rgbValue
    colors.hover = step(0.07).rgbValue
    colors.active = step(0.1).rgbValue
    colors.selected = selected.rgbValue
    colors.text = text.rgbValue
    colors.sidebarText = text.rgbValue
    colors.terminalText = text.rgbValue
    colors.muted = muted.rgbValue
    colors.sidebarMuted = muted.rgbValue
    colors.accent = accent
    colors.onAccent = tint.relativeDark ? 0xffffff : 0
    colors.terminalCursor = accent
    colors.terminalSelection = ground.mixed(toward: tint, amount: 0.3).rgbValue
    let message = ground.mixed(toward: tint, amount: 0.14)
    colors.message = (text.contrast(with: message) < 4.5 ? panel : message).rgbValue
    for key in [\Self.red, \.amber, \.successForeground, \.infoForeground, \.addedForeground, \.removedForeground] {
      colors[keyPath: key] = NSColor(rgb: colors[keyPath: key]).readable(on: [ground, panel]).rgbValue
    }
    colors.code = colors.code.mapValues { NSColor(rgb: $0).readable(on: [ground]).rgbValue }
    colors.code["foreground"] = text.rgbValue
    colors.ansi = colors.ansi.enumerated().map { index, value in
      index % 8 == 0 ? value : NSColor(rgb: value).readable(on: [ground], minimum: 3).rgbValue
    }
    return colors
  }

  /// Moves only the text colors that are hard to read on what the person chose.
  mutating func keepReadable() {
    for (key, grounds) in [
      (\Self.text, [canvas, panel]), (\.muted, [canvas]), (\.sidebarText, [sidebar]), (\.onAccent, [accent]),
      (\.terminalText, [terminalBackground]),
    ] as [(WritableKeyPath<Self, Int>, [Int])] {
      self[keyPath: key] = NSColor(rgb: self[keyPath: key]).readable(on: grounds.map { NSColor(rgb: $0) }).rgbValue
    }
  }
}

extension NSColor {
  var relativeDark: Bool { contrast(with: NSColor(rgb: 0xffffff)) > contrast(with: NSColor(rgb: 0)) }

  var rgbValue: Int {
    guard let rgb = usingColorSpace(.sRGB) else { return 0 }
    return Int(round(rgb.redComponent * 255)) << 16 | Int(round(rgb.greenComponent * 255)) << 8 | Int(round(rgb.blueComponent * 255))
  }
}

/// Background and Accent at the top; every other color in a closed list with a filter.
@MainActor
final class ThemeColorEditor: Surface, NSSearchFieldDelegate {
  private struct Entry {
    let name: String
    let key: (ThemeColors) -> Int
    let set: (inout ThemeColors, Int) -> Void
    let label: NSTextField
    let well: NSColorWell
  }

  private static let listHeight: CGFloat = 230
  var changed: (() -> Void)?
  var resized: ((CGFloat) -> Void)?
  let background = NSColorWell(), accent = NSColorWell()
  let filter = NSSearchField()
  private(set) var open = false
  private(set) var colors: ThemeColors
  private let derives: Bool
  private var chosen = [Int: Int]()
  private var entries: [Entry] = []
  private let labels: [NSTextField]
  private let list = OverlayScroll(), document = Surface()
  private var fold: ActionButton!
  var height: CGFloat { open ? 96 + 30 + 8 + Self.listHeight : 96 }

  init(_ colors: ThemeColors, derives: Bool, style: Style) {
    self.colors = colors
    self.derives = derives
    labels = ["Background", "Accent"].map { style.label(NativeStrings.text($0), -1, style.text) }
    super.init(frame: .zero)
    for (well, name) in [(background, "Background"), (accent, "Accent")] {
      prepare(well, name)
      addSubview(well)
    }
    labels.forEach(addSubview)
    fold = style.button(NativeStrings.text("All colors"), "chevron.right") { [weak self] in self?.toggle() }
    fold.isBordered = false
    fold.alignment = .left
    fold.imagePosition = .imageLeading
    fold.font = style.font(-1, .medium)
    fold.setAccessibilityExpanded(false)
    addSubview(fold)
    filter.placeholderString = NativeStrings.text("Filter colors")
    filter.delegate = self
    filter.isHidden = true
    addSubview(filter)
    let groups = [CustomTheme.roles, CustomTheme.states]
    for roles in groups {
      for (name, key) in roles.sorted(by: { $0.key < $1.key }) {
        add(name, style, key: { $0[keyPath: key] }) { $0[keyPath: key] = $1 }
      }
    }
    for name in colors.code.keys.sorted() {
      add("Code " + name, style, key: { $0.code[name] ?? 0 }) { $0.code[name] = $1 }
    }
    for index in colors.ansi.indices {
      add("Terminal \(index)", style, key: { $0.ansi[index] }) { $0.ansi[index] = $1 }
    }
    list.drawsBackground = false
    list.hasVerticalScroller = true
    list.autohidesScrollers = true
    list.documentView = document
    list.isHidden = true
    addSubview(list)
    show()
  }

  required init?(coder: NSCoder) { fatalError() }

  private func prepare(_ well: NSColorWell, _ name: String) {
    well.colorWellStyle = .minimal
    well.target = self
    well.action = #selector(pick)
    well.setAccessibilityLabel(NativeStrings.text(name))
  }

  private func add(_ name: String, _ style: Style, key: @escaping (ThemeColors) -> Int,
    set: @escaping (inout ThemeColors, Int) -> Void
  ) {
    let words = name.replacingOccurrences(of: "([a-z])([A-Z])", with: "$1 $2", options: .regularExpression).lowercased()
    let title = words.prefix(1).uppercased() + words.dropFirst()
    let entry = Entry(name: title, key: key, set: set, label: style.label(NativeStrings.text(title), -2, style.text), well: NSColorWell())
    prepare(entry.well, title)
    document.addSubview(entry.label)
    document.addSubview(entry.well)
    entries.append(entry)
  }

  func toggle() {
    open.toggle()
    fold.image = NSImage(systemSymbolName: open ? "chevron.down" : "chevron.right", accessibilityDescription: nil)
    fold.setAccessibilityExpanded(open)
    filter.isHidden = !open
    list.isHidden = !open
    needsLayout = true
    resized?(height)
  }

  func well(_ name: String) -> NSColorWell? { entries.first { $0.name == name }?.well }

  var shownTitles: [String] { entries.filter { !$0.label.isHidden }.map(\.label.stringValue) }
  var shownNames: [String] { entries.filter { !$0.label.isHidden }.map(\.name) }

  func controlTextDidChange(_ notification: Notification) { filterColors() }

  func filterColors() {
    let query = filter.stringValue.trimmingCharacters(in: .whitespaces)
    for entry in entries {
      let hidden = !query.isEmpty && !entry.name.localizedStandardContains(query)
        && !NativeStrings.text(entry.name).localizedStandardContains(query)
      entry.label.isHidden = hidden
      entry.well.isHidden = hidden
    }
    needsLayout = true
  }

  @objc func pick(_ well: NSColorWell) {
    let value = well.color.rgbValue
    if well === background || well === accent {
      if derives {
        colors = .derived(background: background.color.rgbValue, accent: accent.color.rgbValue)
        for (index, value) in chosen { entries[index].set(&colors, value) }
      } else if well === background { colors.canvas = value } else { colors.accent = value }
    } else if let index = entries.firstIndex(where: { $0.well === well }) {
      chosen[index] = value
      entries[index].set(&colors, value)
    }
    colors.keepReadable()
    show()
    changed?()
  }

  private func show() {
    background.color = NSColor(rgb: colors.canvas)
    accent.color = NSColor(rgb: colors.accent)
    for entry in entries { entry.well.color = NSColor(rgb: entry.key(colors)) }
  }

  override func layout() {
    super.layout()
    for (index, well) in [background, accent].enumerated() {
      let y = CGFloat(index) * 32
      put(labels[index], 0, y + 5, bounds.width - 60, 20)
      put(well, bounds.width - 46, y + 2, 46, 24)
    }
    put(fold, 0, 66, min(bounds.width, fold.intrinsicContentSize.width + 12), 26)
    put(filter, 0, 98, bounds.width, 26)
    put(list, 0, 132, bounds.width, Self.listHeight)
    var y: CGFloat = 0
    for entry in entries where !entry.label.isHidden {
      document.put(entry.label, 0, y + 5, bounds.width - 76, 18)
      document.put(entry.well, bounds.width - 62, y + 2, 46, 24)
      y += 28
    }
    document.setFrameSize(NSSize(width: bounds.width, height: y))
  }
}
