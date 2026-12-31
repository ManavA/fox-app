import AppKit
import FoxKit

@MainActor
final class ProjectIconChooser: Surface {
  private let project: Project
  private let style: Style
  private let preview = Surface()
  private let tabs = Surface()
  private let swatches = Surface()
  private let search = ProjectPickerField()
  private let input = ProjectPickerField()
  private let help: NSTextField
  private let grid = ProjectPickerList(height: 256)
  private var kind: String
  private var icon: String
  private var emoji: String
  private var customEmojiText = ""
  private var letters: String
  private var color: String

  private static let modes = [("Icons", "lucide"), ("Emoji", "emoji"), ("Monogram", "monogram")]
  private static let colors = "gray red orange amber yellow lime green emerald teal cyan sky blue indigo violet purple fuchsia pink rose"
    .split(separator: " ").map(String.init)
  private static let icons: [(String, String)] = [
    ("Work", "briefcase kanban list-todo clipboard-list calendar target flag trophy presentation chart-line chart-pie users message-square mail inbox megaphone handshake"),
    ("Code", "folder-code code-2 terminal braces bug git-branch git-pull-request git-merge git-commit-horizontal server database cpu bot sparkles workflow blocks puzzle cloud-cog"),
    ("Files", "folder folder-open folder-git-2 file file-text file-code files archive book-open notebook-pen bookmark image paperclip package"),
    ("Status", "circle-check circle-alert circle-dot clock hourglass timer eye shield-check lock flame zap star heart pin bell"),
    ("Objects", "rocket wrench cog lightbulb flask-conical key palette pen-tool camera music gamepad-2 gift coffee shopping-bag brain"),
    ("Places", "globe-2 cloud smartphone monitor layers-3 house map compass plane leaf sun moon")
  ]
  private static let emojis: [(String, [(String, String)])] = [
    ("Work and tech", [("💻", "Computer"), ("🖥️", "Desktop"), ("⌨️", "Keyboard"), ("📱", "Mobile"), ("🌐", "Web"), ("🤖", "Robot"), ("🧠", "Brain"), ("⚙️", "Gear"), ("🛠️", "Tools"), ("🧪", "Test tube"), ("🗄️", "Database"), ("☁️", "Cloud"), ("📦", "Package"), ("🔒", "Lock")]),
    ("Ideas and status", [("🚀", "Rocket"), ("✨", "Sparkles"), ("⚡", "Lightning"), ("🔥", "Fire"), ("💡", "Idea"), ("🧩", "Puzzle"), ("📊", "Chart"), ("📚", "Books")]),
    ("Fun and life", [("🎮", "Game"), ("🎵", "Music"), ("🎬", "Movie"), ("🖼️", "Picture"), ("🛍️", "Shopping"), ("🦄", "Unicorn"), ("🐙", "Octopus"), ("🌱", "Seedling")])
  ]

  init(_ project: Project, style: Style) {
    self.project = project
    self.style = style
    let saved = project.projectIcon?.fields ?? [:]
    kind = saved["kind"]?.string ?? "lucide"
    icon = saved["name"]?.string ?? "folder"
    let initialEmoji = saved["emoji"]?.string ?? "💻"
    emoji = initialEmoji
    if !Self.emojis.flatMap(\.1).contains(where: { $0.0 == initialEmoji }) { customEmojiText = initialEmoji }
    letters = saved["text"]?.string ?? String(project.name.split(whereSeparator: { !$0.isLetter && !$0.isNumber })
      .prefix(2).compactMap(\.first)).uppercased()
    color = saved["color"]?.string ?? "gray"
    help = style.label("", -2, style.overlayMuted)
    super.init(frame: .zero)
    heightAnchor.constraint(equalToConstant: 450).isActive = true
    search.placeholderString = NativeStrings.text("Search all Lucide icons")
    search.setAccessibilityLabel(NativeStrings.text("Search Lucide icons"))
    for field in [input, search] {
      field.delegate = field
      field.font = style.font(-1)
      field.isBezeled = false
      field.drawsBackground = false
      field.paint(style.text.withAlphaComponent(0.08), style.corner(9))
    }
    search.pickerChange = { [weak self] _ in self?.renderGrid() }
    input.pickerChange = { [weak self] value in
      guard let self else { return }
      if kind == "monogram" { letters = value }
      else if kind == "emoji" { customEmojiText = value }
      updatePreview()
    }
    subviews = [preview, tabs, swatches, search, grid, input, help]
    preview.paint(style.text.withAlphaComponent(0.05), style.corner(12))
    render()
  }

  required init?(coder: NSCoder) { fatalError() }

  private var customEmoji: String? {
    let text = customEmojiText.trimmingCharacters(in: .whitespacesAndNewlines)
    if text.isEmpty { return emoji }
    return text.first(where: { $0.unicodeScalars.contains { $0.properties.isEmoji && $0.value > 127 } }).map(String.init)
  }

  var value: JSONValue? {
    let color = JSONValue.string(color)
    switch kind {
    case "emoji":
      return customEmoji.map { .object(["kind": .string("emoji"), "emoji": .string($0)]) }
    case "monogram":
      let text = letters.precomposedStringWithCompatibilityMapping.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
      guard (1...2).contains(text.count), text.allSatisfy({ $0.isLetter || $0.isNumber }) else { return nil }
      return .object(["kind": .string("monogram"), "text": .string(text), "color": color])
    default:
      return .object(["kind": .string("lucide"), "name": .string(icon), "color": color])
    }
  }

  var validationMessage: String { NativeStrings.text(kind == "emoji" ? "Paste an emoji" : "One or two letters or numbers.") }

  private func button(_ title: String, selected: Bool = false, action: @escaping () -> Void) -> ActionButton {
    let button = style.button(NativeStrings.text(title), nil, action)
    button.paint(selected ? style.overlayChosen : .clear, style.corner(7))
    button.contentTintColor = selected ? style.overlayChosenInk : style.text
    if !selected { button.setInteraction(hover: style.hover, pressed: style.pressed) }
    return button
  }

  private func render() {
    tabs.subviews = []
    tabs.paint(style.text.withAlphaComponent(0.08), style.corner(9))
    swatches.subviews = []
    for (index, mode) in Self.modes.enumerated() {
      let control = button(mode.0, selected: mode.1 == kind) { [weak self] in
        guard let self, kind != mode.1 else { return }
        kind = mode.1
        render()
      }
      tabs.put(control, 2 + CGFloat(index) * 153, 2, 152, 24)
    }
    swatches.isHidden = kind == "emoji"
    if !swatches.isHidden {
      let palette = ProjectSettingsMark.palette(style)
      swatches.put(style.label(NativeStrings.text("Color"), -2, style.overlayMuted), 0, 0, 100, 17)
      for (index, name) in Self.colors.enumerated() {
        let control = button("", selected: name == color) { [weak self] in self?.color = name; self?.render() }
        control.paint(palette[name] ?? style.overlayMuted, style.corner(8), name == color ? style.text : nil)
        control.setAccessibilityLabel(name.capitalized)
        control.toolTip = name.capitalized
        swatches.put(control, 4 + CGFloat(index) * 25, 21, 16, 16)
      }
    }
    search.isHidden = kind != "lucide"
    grid.isHidden = kind == "monogram"
    input.isHidden = kind == "lucide"
    help.isHidden = kind == "lucide"
    input.stringValue = kind == "monogram" ? letters : customEmojiText
    input.placeholderString = NativeStrings.text(kind == "monogram" ? "Letters" : "Paste an emoji")
    input.setAccessibilityLabel(NativeStrings.text(kind == "monogram" ? "Letters" : "Custom emoji"))
    help.stringValue = NativeStrings.text(kind == "monogram" ? "One or two letters or numbers." : "Or paste any emoji")
    renderGrid()
    updatePreview()
    needsLayout = true
  }

  private func renderGrid(resetScroll: Bool = true) {
    typealias Item = (glyph: String, label: String)
    let query = search.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
    let groups: [(String, [Item])]
    if kind == "emoji" {
      groups = Self.emojis
    } else if query.isEmpty {
      let curated = Self.icons.map { ($0.0, $0.1.split(separator: " ").map { (String($0), String($0)) }) }
      groups = curated.contains { $0.1.contains { $0.0 == icon } }
        ? curated : [("Current icon", [(icon, icon)])] + curated
    } else {
      let tokens = query.lowercased().split(whereSeparator: { !$0.isLetter && !$0.isNumber })
      let matches = ProjectLucideArtwork.shapes.keys.sorted().filter { name in
        !tokens.isEmpty && tokens.allSatisfy { name.contains($0) }
      }
      groups = [(matches.isEmpty ? "No icons found." : "Search results", matches.map { ($0, $0) })]
    }
    var rows: [NSView] = []
    for (title, items) in groups {
      rows.append(style.label(NativeStrings.text(title), -2, style.overlayMuted, .medium))
      for offset in stride(from: 0, to: items.count, by: 12) {
        let row = Surface()
        for (index, item) in items.dropFirst(offset).prefix(12).enumerated() {
          let isEmoji = kind == "emoji"
          let control = button(isEmoji ? item.glyph : "", selected: item.glyph == (isEmoji ? customEmoji : icon)) { [weak self] in
            guard let self else { return }
            if isEmoji { emoji = item.glyph; input.setPickerValue("") }
            else { icon = item.glyph }
            updatePreview()
            renderGrid(resetScroll: false)
          }
          if !isEmoji {
            control.image = ProjectLucideArtwork.image(item.glyph)
            if item.glyph != icon { control.contentTintColor = ProjectSettingsMark.palette(style)[color] }
          }
          control.toolTip = item.label
          control.setAccessibilityLabel(item.label)
          row.put(control, CGFloat(index) * 37, 0, 32, 28)
        }
        rows.append(row)
      }
    }
    grid.show(rows, resetScroll: resetScroll)
  }

  private func updatePreview() {
    preview.subviews = []
    var shown = project
    shown.projectIcon = value
    preview.put(ProjectSettingsMark(shown, scratch: false, style: style, size: 34), 12, 12, 34, 34)
    preview.put(style.label(project.name, -1, style.text, .medium), 58, 9, 392, 20)
    let caption = kind == "emoji" ? "Emoji" : kind == "monogram" ? "Monogram" : icon.replacingOccurrences(of: "-", with: " ").capitalized
    preview.put(style.label(caption, -2, style.overlayMuted), 58, 30, 392, 18)
  }

  override func layout() {
    super.layout()
    put(preview, 0, 0, 462, 58)
    put(tabs, 0, 70, 462, 28)
    put(swatches, 0, 110, 462, 40)
    put(search, 0, 158, 462, 28)
    put(grid, 0, kind == "emoji" ? 110 : 194, 462, 256)
    put(help, 0, kind == "emoji" ? 377 : 158, 462, 18)
    put(input, 0, kind == "emoji" ? 400 : 180, 462, 28)
  }
}
