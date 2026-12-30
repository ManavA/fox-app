import AppKit
import FoxKit
import FoxTerm

struct Look: Codable, Equatable {
  let id, label, group: String
  let defaultMode: Mode
  let light, dark: ThemeColors?

  static let fox = Look(rawValue: "fox-default")!
  static let oled = Look(rawValue: "fox-basic")!
  static let paper = Look(rawValue: "fox-paper")!
  static let terminal = Look(rawValue: "fox-green-phosphor")!

  init(
    id: String, label: String, group: String, defaultMode: Mode,
    light: ThemeColors?, dark: ThemeColors?
  ) {
    self.id = id
    self.label = label
    self.group = group
    self.defaultMode = defaultMode
    self.light = light
    self.dark = dark
  }

  init?(rawValue: String) {
    let id: String
    switch rawValue {
    case "Fox": id = "fox-default"
    case "OLED": id = "fox-basic"
    case "Paper", "paper": id = "fox-paper"
    case "Terminal", "terminal": id = "fox-green-phosphor"
    case "t3-chat-dark": id = "t3-chat"
    case "t3-grove", "t3-ocean", "t3-ember", "t3-iris": id = String(rawValue.dropFirst(3))
    default: id = rawValue
    }
    guard let look = Self.allCases.first(where: { $0.id == id }) else { return nil }
    self = look
  }

  var hasModes: Bool { light != nil && dark != nil }
  static func == (lhs: Look, rhs: Look) -> Bool { lhs.id == rhs.id }
  init(from decoder: Decoder) throws {
    self = Look(rawValue: try decoder.singleValueContainer().decode(String.self)) ?? .fox
  }
  func encode(to encoder: Encoder) throws {
    var value = encoder.singleValueContainer()
    try value.encode(id)
  }
}

struct ThemeColors {
  let canvas, sidebar, panel, raised, line, text, muted, sidebarText, sidebarMuted: Int
  let accent, onAccent, message, red, amber, codeBackground: Int
  let hover, active, selected: Int
  let success, successForeground, info, infoForeground, added, addedForeground,
    removed, removedForeground: Int
  let code: [String: Int]
  let terminalBackground, terminalText, terminalCursor, terminalSelection: Int
  let ansi: [Int]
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
  var alertKinds: [String: Bool]?
  var alertSound: String?
  var wide: Bool?
  var size = 15
  var sendReturn = true
  var restore = true
  #if !FOX_STORE
    var terminalColors: TerminalColors?
    var importedTerminalLook: GhosttyLook?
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
  var lastDraftPermission: String?
  var favoriteModels: [String]?
}

extension NSColor {
  convenience init(rgb: Int) {
    self.init(
      srgbRed: CGFloat(rgb >> 16 & 255) / 255, green: CGFloat(rgb >> 8 & 255) / 255,
      blue: CGFloat(rgb & 255) / 255, alpha: 1)
  }
}
extension NSColor {
  func mixed(toward other: NSColor, amount: CGFloat) -> NSColor {
    NSColor(
      srgbRed: redComponent + (other.redComponent - redComponent) * amount,
      green: greenComponent + (other.greenComponent - greenComponent) * amount,
      blue: blueComponent + (other.blueComponent - blueComponent) * amount, alpha: 1)
  }

  private var luminance: CGFloat {
    func linear(_ value: CGFloat) -> CGFloat {
      value <= 0.04045 ? value / 12.92 : pow((value + 0.055) / 1.055, 2.4)
    }
    return 0.2126 * linear(redComponent) + 0.7152 * linear(greenComponent)
      + 0.0722 * linear(blueComponent)
  }

  func contrast(with other: NSColor) -> CGFloat {
    let a = luminance, b = other.luminance
    return (max(a, b) + 0.05) / (min(a, b) + 0.05)
  }

  func readable(on backgrounds: [NSColor], minimum: CGFloat = 4.5) -> NSColor {
    func score(_ tint: NSColor) -> CGFloat {
      backgrounds.map { tint.contrast(with: $0) }.min() ?? 21
    }
    guard score(self) < minimum else { return self }
    let black = NSColor(rgb: 0), white = NSColor(rgb: 0xffffff)
    let target = score(black) > score(white) ? black : white
    var low: CGFloat = 0, high: CGFloat = 1
    for _ in 0..<14 {
      let middle = (low + high) / 2
      if score(mixed(toward: target, amount: middle)) >= minimum {
        high = middle
      } else {
        low = middle
      }
    }
    return mixed(toward: target, amount: high)
  }
}

@MainActor struct Style {
  let canvas, sidebar, panel, raised, line, text, muted, accent, onAccent, message,
    red, amber, green, blue, sidebarText, sidebarMuted, tabEdge, hover, pressed,
    codeBackground, sidebarSelected, activeTab, codeMuted, codeAdded, codeRemoved,
    inlineCode, inlineLink, inlineCodeSurface: NSColor
  let code: [String: NSColor]
  var keyword: NSColor { code["keyword"] ?? text }
  var approvalCodeSurface: NSColor { panel.mixed(toward: text, amount: 0.06) }
  var approvalCodeInk: NSColor { (code["foreground"] ?? text).readable(on: [approvalCodeSurface]) }
  let terminalTheme: TerminalTheme
  let column: CGFloat
  let size: CGFloat
  let terminal, dark: Bool
  var appearance: NSAppearance? { NSAppearance(named: dark ? .darkAqua : .aqua) }

  static var systemDark: Bool {
    let settings = UserDefaults.standard.persistentDomain(forName: UserDefaults.globalDomain)
    return settings?["AppleInterfaceStyle"] as? String == "Dark"
  }

  init(_ p: Preferences, offscreen: Bool = false, systemDark: Bool? = nil) {
    #if FOX_STORE
      column = p.wide == false ? 780 : 1120
    #else
      column = p.wide == false ? 780 : 1100
    #endif
    size = CGFloat(p.size)
    terminal = p.look == .terminal || p.look.group == "terminal" && p.look != .paper
    let night = p.mode == .dark || p.mode == .system && (systemDark ?? Self.systemDark)
    dark = p.look.light == nil || (p.look.dark != nil && night)
    guard let colors = dark ? p.look.dark : p.look.light else {
      preconditionFailure("A built-in theme must have an appearance")
    }
    canvas = NSColor(rgb: colors.canvas)
    let sidebarBase = NSColor(rgb: colors.sidebar)
    sidebar = sidebarBase
    panel = NSColor(rgb: colors.panel)
    raised = NSColor(rgb: colors.raised)
    message = NSColor(rgb: colors.message)
    let ink = NSColor(rgb: colors.text)
    hover = NSColor(rgb: colors.hover)
    pressed = NSColor(rgb: colors.active)
    activeTab = pressed
    sidebarSelected = NSColor(rgb: colors.selected)
    let backgrounds = [canvas, sidebar, panel, raised, message, hover, pressed, sidebarSelected]
    let contrast = !offscreen && NSWorkspace.shared.accessibilityDisplayShouldIncreaseContrast
    text = ink.readable(on: backgrounds)
    line = contrast ? text : NSColor(rgb: colors.line)
    muted = contrast ? text : NSColor(rgb: colors.muted).readable(on: backgrounds)
    tabEdge = NSColor(rgb: colors.line).readable(on: [sidebar, activeTab], minimum: 3)
    accent = NSColor(rgb: colors.accent).readable(on: backgrounds)
    onAccent = NSColor(rgb: colors.onAccent).readable(on: [accent])
    red = NSColor(rgb: colors.red).readable(on: backgrounds)
    amber = NSColor(rgb: colors.amber).readable(on: backgrounds)
    green = NSColor(rgb: colors.successForeground).readable(on: backgrounds)
    blue = NSColor(rgb: colors.infoForeground).readable(on: backgrounds)
    // The sidebar grain changes the base by at most four sRGB steps.
    let sidebarSurfaces =
      [sidebar, hover, pressed, sidebarSelected]
      + [0, 0xffffff].map {
        sidebarBase.mixed(toward: NSColor(rgb: $0), amount: 4.0 / 255)
      }
    sidebarText = NSColor(rgb: colors.sidebarText).readable(on: sidebarSurfaces)
    sidebarMuted =
      contrast
      ? sidebarText
      : NSColor(rgb: colors.sidebarMuted).readable(on: sidebarSurfaces)
    let codeSurface = NSColor(rgb: colors.codeBackground)
    codeBackground = codeSurface
    let codeSurfaces = [codeSurface, canvas, panel]
    code = colors.code.mapValues { NSColor(rgb: $0).readable(on: codeSurfaces) }
    codeMuted = NSColor(rgb: colors.muted).readable(on: [codeSurface, hover, pressed])
    codeAdded = NSColor(rgb: colors.addedForeground).readable(on: [codeSurface, canvas, panel])
    codeRemoved = NSColor(rgb: colors.removedForeground).readable(on: [codeSurface, canvas, panel])
    let chip = canvas.mixed(toward: text, amount: 0.08)
    inlineCodeSurface = chip
    inlineLink = accent.readable(on: [chip])
    inlineCode = NSColor(rgb: dark ? 0xffb59b : 0xa8350c).readable(on: [chip])

    let terminalBackground = NSColor(rgb: colors.terminalBackground)
    let selection = NSColor(rgb: colors.terminalSelection)
    func terminalInk(_ rgb: Int) -> UInt32 {
      NSColor(rgb: rgb).readable(on: [terminalBackground, selection], minimum: 4.52).terminalRGB
    }
    terminalTheme = TerminalTheme(
      foreground: terminalInk(colors.terminalText), background: UInt32(colors.terminalBackground),
      cursor: NSColor(rgb: colors.terminalCursor).readable(on: [terminalBackground], minimum: 3.02)
        .terminalRGB,
      ansi: colors.ansi.map(terminalInk), selection: UInt32(colors.terminalSelection))
  }
  func paneFocusInk(terminalBackground: UInt32? = nil) -> NSColor {
    guard let terminalBackground else { return accent }
    let surfaces = [canvas, panel, NSColor(rgb: Int(terminalBackground))]
    if surfaces.allSatisfy({ accent.contrast(with: $0) >= 3 }) { return accent }
    return surfaces.lazy.map { accent.readable(on: [$0], minimum: 3.02) }
      .first { color in surfaces.allSatisfy { color.contrast(with: $0) >= 3 } }
      ?? accent.readable(on: surfaces, minimum: 3)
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
  var interaction: ((Bool, Bool) -> Void)? {
    didSet { updateTrackingAreas() }
  }
  private var hovering = false

  func setInteraction(hover: NSColor, pressed: NSColor) {
    interaction = { [weak self] hovering, pressing in
      self?.paint(pressing ? pressed : hovering ? hover : .clear, 6)
    }
  }
  override func updateTrackingAreas() {
    super.updateTrackingAreas()
    for area in trackingAreas where area.owner === self { removeTrackingArea(area) }
    guard interaction != nil else { return }
    addTrackingArea(NSTrackingArea(
      rect: .zero, options: [.activeInKeyWindow, .inVisibleRect, .mouseEnteredAndExited],
      owner: self))
  }
  override func mouseEntered(with event: NSEvent) {
    hovering = true
    interaction?(hovering, isHighlighted)
  }
  override func mouseExited(with event: NSEvent) {
    hovering = false
    interaction?(hovering, isHighlighted)
  }
  override func highlight(_ flag: Bool) {
    super.highlight(flag)
    interaction?(hovering, flag)
  }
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

extension NSWindow {
  func tintTitleBar(_ color: NSColor) {
    guard styleMask.contains(.titled) else { return }
    backgroundColor = color
    titlebarAppearsTransparent = true
    titlebarSeparatorStyle = .none
  }
}
