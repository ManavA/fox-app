import AppKit
import FoxKit

enum Look: String, CaseIterable, Codable {
  case fox = "Fox"
  case oled = "OLED"
  case paper = "Paper"
  case terminal = "Terminal"
}
enum Mode: String, CaseIterable, Codable {
  case system = "System"
  case light = "Light"
  case dark = "Dark"
}
struct Preferences: Codable {
  var look = Look.fox
  var mode = Mode.system
  var shortcuts: [String: Binding]?
  var quick: Bool?
  var alerts: Bool?
  var wide: Bool?
  var size = 15
  var sendReturn = true
  var restore = true
  #if !FOX_STORE
    var terminalColors: TerminalColors?
    var terminalPrefixSpace: Bool?
    var terminalLayouts: [String: Layout]?
    var agentModels: [String: String]?
    var agentOptions: [String: [String: [ModelSetting]]]?
    var threadPermissions: String?

    func settingOptions(agent: String, model: String) -> [ModelSetting]? {
      agentOptions?[agent]?[model]
    }
  #endif
  var terminalPrefix: Bool?
  var optionMeta: Bool?
  var origin = ""
  var agent = "codex"
  var model = ""
}

extension NSColor {
  convenience init(rgb: Int) {
    self.init(
      srgbRed: CGFloat(rgb >> 16 & 255) / 255, green: CGFloat(rgb >> 8 & 255) / 255,
      blue: CGFloat(rgb & 255) / 255, alpha: 1)
  }
}
@MainActor struct Style {
  let canvas, sidebar, panel, raised, line, text, muted, accent, message, red, amber, green,
    keyword: NSColor
  let column: CGFloat
  let size: CGFloat
  let terminal, dark: Bool
  init(_ p: Preferences, offscreen: Bool = false) {
    #if FOX_STORE
      column = p.wide == false ? 780 : 1120
    #else
      column = p.wide == false ? 780 : 1100
    #endif
    size = CGFloat(p.size)
    terminal = p.look == .terminal
    let night =
      p.mode == .dark
      || (p.mode == .system
        && NSApp?.effectiveAppearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua)
    dark = terminal || (p.look != .paper && night)
    // packages/shared/src/themes/basic.ts and terminal.ts
    let colors: [Int]
    switch (p.look, dark) {
    case (.paper, _):
      colors = [
        0xf8f4ea, 0xf0eadc, 0xfdfaf3, 0xe7dfcd, 0xd5cbb4, 0x2b2822, 0x635c4e, 0x2c4f86, 0xebe5d6,
        0xa83228, 0x875a00, 0x3d6b35, 0x2c4f86,
      ]
    case (.terminal, _):
      colors = [
        0x030d07, 0x010804, 0x07170d, 0x0e2b19, 0x1b4e2e, 0x86ffa6, 0x55b873, 0x35ff6e, 0x0e2b19,
        0xff8f6b, 0xe5e86a, 0x35ff6e, 0xe5e86a,
      ]
    case (_, true):
      colors =
        (p.look == .fox
          ? [0x1c1d20, 0x131416, 0x28292d, 0x34363b, 0x666970]
          : [0, 0, 0x0d0d0d, 0x1b1b1b, 0x262626]) + [
          0xededed, 0x9b9b9b, 0x8fb0d9, p.look == .fox ? 0x28292d : 0x171717, 0xe8736f, 0xd9ab5e,
          0x7fbd8c, 0xe8a4fb,
        ]
    case (_, false):
      colors =
        (p.look == .fox
          ? [0xfafafa, 0xededee, 0xffffff, 0xefefef, 0x929295]
          : [0xffffff, 0xfafafa, 0xffffff, 0xefefef, 0xe2e2e2]) + [
          0x171717, 0x626262, 0x2f5f9e, 0xf2f2f2, 0xc4312b, 0x9a6200, 0x1f7a3f, 0x7b2b96,
        ]
    }
    let c = colors.map(NSColor.init(rgb:))
    canvas = c[0]
    sidebar = c[1]
    panel = c[2]
    raised = c[3]
    let contrast = !offscreen && NSWorkspace.shared.accessibilityDisplayShouldIncreaseContrast
    line = contrast ? c[5] : c[4]
    text = c[5]
    muted = contrast ? c[5] : c[6]
    accent = p.look == .fox ? NSColor(rgb: dark ? 0xff914d : 0xc54b09) : c[7]
    message = p.look == .fox ? NSColor(rgb: dark ? 0x392b24 : 0xffecdf) : c[8]
    red = c[9]
    amber = c[10]
    green = c[11]
    keyword = c[12]
  }
  func font(_ delta: CGFloat = 0, _ weight: NSFont.Weight = .regular, mono: Bool = false) -> NSFont
  {
    let points = max(11, size + delta)
    return terminal || mono
      ? .monospacedSystemFont(ofSize: points, weight: weight)
      : .systemFont(ofSize: points, weight: weight)
  }
  func label(
    _ text: String, _ delta: CGFloat = 0, _ color: NSColor? = nil,
    _ weight: NSFont.Weight = .regular
  ) -> NSTextField {
    let field = NSTextField(labelWithString: text)
    field.textColor = color ?? self.text
    field.font = font(delta, weight)
    field.lineBreakMode = .byTruncatingTail
    return field
  }
  func button(_ title: String, _ symbol: String? = nil, _ action: @escaping () -> Void)
    -> ActionButton
  {
    let b = ActionButton(title: title, target: nil, action: nil)
    b.setAccessibilityLabel(title)
    b.toolTip = title
    b.run = action
    b.target = b
    b.action = #selector(ActionButton.invoke)
    b.font = font(-2, .medium)
    b.isBordered = false
    b.contentTintColor = text
    if let symbol {
      b.image = NSImage(systemSymbolName: symbol, accessibilityDescription: title)
      b.imagePosition = .imageOnly
    }
    return b
  }
}
class ActionButton: NSButton {
  var run: (() -> Void)?
  @objc func invoke() { run?() }
}
final class Choice: NSPopUpButton {
  var choose: ((String) -> Void)?
  init(
    _ name: String, _ options: [String], _ selected: String, _ choose: @escaping (String) -> Void
  ) {
    super.init(frame: .zero, pullsDown: false)
    self.choose = choose
    addItems(withTitles: options)
    selectItem(withTitle: selected)
    setAccessibilityLabel(name)
    toolTip = name
    target = self
    action = #selector(change)
  }
  required init?(coder: NSCoder) { fatalError() }
  @objc func change() { if let value = titleOfSelectedItem { choose?(value) } }
}
class Surface: NSView {
  override var isFlipped: Bool { true }
}
extension NSView {
  func paint(_ color: NSColor, _ radius: CGFloat = 0, _ border: NSColor? = nil) {
    wantsLayer = true
    layer?.backgroundColor = color.cgColor
    layer?.cornerRadius = radius
    layer?.borderWidth = border == nil ? 0 : 1
    layer?.borderColor = border?.cgColor
  }
  func put(_ v: NSView, _ x: CGFloat, _ y: CGFloat, _ w: CGFloat, _ h: CGFloat) {
    if v.superview !== self { addSubview(v) }
    let rect = NSRect(x: x, y: y, width: max(0, w), height: max(0, h))
    if v.frame != rect { v.frame = rect }
  }
}
