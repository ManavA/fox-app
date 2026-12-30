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

struct ThemeColors: Codable, Equatable {
  var canvas, sidebar, panel, raised, line, text, muted, sidebarText, sidebarMuted: Int
  var accent, onAccent, message, red, amber, codeBackground: Int
  var hover, active, selected: Int
  var success, successForeground, info, infoForeground, added, addedForeground,
    removed, removedForeground: Int
  var code: [String: Int]
  var terminalBackground, terminalText, terminalCursor, terminalSelection: Int
  var ansi: [Int]
}

enum ChatDetailLevel: String, Codable, CaseIterable {
  case brief, normal, everything

  var title: String { rawValue.capitalized }
  var explanation: String {
    switch self {
    case .brief: "Steps folded into short summaries"
    case .normal: "Recent steps and live output"
    case .everything: "All thinking, inputs and output, opened"
    }
  }
}

enum Mode: String, CaseIterable, Codable {
  case system = "System"
  case light = "Light"
  case dark = "Dark"
}
enum DiffLayoutPreference: String, CaseIterable, Codable {
  case stacked, split

  var title: String { self == .stacked ? "Stacked" : "Side by side" }
}
struct Preferences: Codable {
  var look = Look.fox
  var lightTheme: String?
  var darkTheme: String?
  var customThemes: [CustomTheme]?
  var mode = Mode.system
  var language: String?
  var shortcuts: [String: Binding]?
  var quick: Bool?
  var alerts: Bool?
  var alertKinds: [String: Bool]?
  var alertSound: String?
  var needsYouAlert: AlertMode?
  var doneAlert: AlertMode?
  var failedAlert: AlertMode?
  var confirmThreadDelete: Bool?
  var confirmTerminalClose: Bool?
  var confirmThreadUnpin: Bool?
  var confirmThreadArchive: Bool?
  var sidebarProjectSortOrder: ProjectSortOrder?
  var sidebarAgentsByState: Bool?
  var wordWrap: Bool?
  var chatDetail: ChatDetailLevel?
  var sidebarRecentQueries: [String]?
  var pullRequestList: PullRequestListPreferences?
  var usageReportDays: Int?
  var sidebarWorkingShelfEnabled: Bool?
  var boringSidebarEnabled: Bool?
  var mutedChats: Set<String>?
  var timestampFormat: TimestampFormat?
  var browserDefaultZoomFactor: Double?
  var browserDefaultAppearance: String?
  var browserSearchEngine: BrowserSearchEngine?
  var browserCustomSearchUrl: String?
  var snapShotEnabled: Bool?
  var snapShotIncludeAccessibility: Bool?
  var snapShotPlaySound: Bool?
  var snapShotSound: String?
  var snapShotFlash: Bool?
  var snapShotAnimations: Bool?
  var attentionPanelEnabled: Bool?
  var wide: Bool?
  var size = 15
  var sendReturn = true
  var diffLayout: DiffLayoutPreference?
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
  var terminalFont: String?
  var terminalFontSize: Int?
  var terminalPrefix: Bool?
  var optionMeta: Bool?
  var origin = ""
  var favoriteDraftEditor: String?
  var agent = "codex"
  var model = ""
  var lastDraftPermission: String?
  var favoriteModels: [String]?
  var rememberedModelOptions: [String: [ModelSetting]]?
  var draftWorktreeRepositories: [String: [String]]?
  var draftWorktreeBases: [String: String]?

  func settingsStyleDiffers(from other: Self) -> Bool {
    look != other.look || mode != other.mode || confirmThreadUnpin != other.confirmThreadUnpin
      || confirmThreadArchive != other.confirmThreadArchive || timestampFormat != other.timestampFormat
      || lightTheme != other.lightTheme || darkTheme != other.darkTheme || customThemes != other.customThemes
      || browserDefaultZoomFactor != other.browserDefaultZoomFactor
      || browserDefaultAppearance != other.browserDefaultAppearance
      || browserSearchEngine != other.browserSearchEngine || browserCustomSearchUrl != other.browserCustomSearchUrl
      || sidebarAgentsByState != other.sidebarAgentsByState
      || wordWrap != other.wordWrap || chatDetail != other.chatDetail
      || sidebarWorkingShelfEnabled != other.sidebarWorkingShelfEnabled || boringSidebarEnabled != other.boringSidebarEnabled
  }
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
    codeBackground, codeHeader, sidebarSelected, sidebarAdditionalSelection, activeTab, codeMuted, codeAdded, codeRemoved,
    inlineCode, inlineLink, inlineCodeSurface, windowLine, codeLine, composerSurface, composerLine: NSColor
  let sidebarSelectionEdge, titlebarSurface, titlebarLine, proofLine: NSColor
  let composerHighlight, composerBottom: NSColor?
  let sidebarGrainOpacity: CGFloat
  let code: [String: NSColor]
  let messageAction, messageActionForeground, messageActionHover: NSColor
  var sendHover: NSColor { accent.mixed(toward: canvas, amount: 0.12).readable(on: [onAccent]) }
  var keyword: NSColor { code["keyword"] ?? text }
  var approvalCodeSurface: NSColor { panel.mixed(toward: text, amount: 0.06) }
  var approvalCodeInk: NSColor { (code["foreground"] ?? text).readable(on: [approvalCodeSurface]) }
  let terminalTheme: TerminalTheme
  let column: CGFloat
  let size: CGFloat
  let terminal, dark, wordWrap: Bool
  let confirmThreadUnpin, confirmThreadArchive: Bool
  let timestampFormat: TimestampFormat
  let sidebarAgentsByState, sidebarWorkingShelfEnabled, sidebarGroupChatsByProject: Bool
  let browserZoom: Double
  let browserAppearance: String?
  let browserSearchEngine: BrowserSearchEngine
  let browserCustomSearchUrl: String?
  var appearance: NSAppearance? { NSAppearance(named: dark ? .darkAqua : .aqua) }

  static var systemDark: Bool {
    let settings = UserDefaults.standard.persistentDomain(forName: UserDefaults.globalDomain)
    return settings?["AppleInterfaceStyle"] as? String == "Dark"
  }

  init(_ p: Preferences, offscreen: Bool = false, systemDark: Bool? = nil, sidebarState: Bool? = nil) {
    column = p.wide == false ? Measures.narrowColumn : Measures.column
    size = CGFloat(p.size)
    confirmThreadUnpin = p.confirmThreadUnpin == true
    confirmThreadArchive = p.confirmThreadArchive == true
    timestampFormat = p.timestampFormat ?? .locale
    wordWrap = p.wordWrap ?? true
    sidebarAgentsByState = sidebarState ?? (p.sidebarAgentsByState == true)
    sidebarWorkingShelfEnabled = p.sidebarWorkingShelfEnabled != false
    sidebarGroupChatsByProject = p.boringSidebarEnabled == true && sidebarState != true
    browserZoom = p.browserDefaultZoomFactor ?? 1
    browserAppearance = p.browserDefaultAppearance
    browserSearchEngine = p.browserSearchEngine ?? .duckduckgo
    browserCustomSearchUrl = p.browserCustomSearchUrl
    let night = p.mode == .dark || p.mode == .system && (systemDark ?? Self.systemDark)
    let look = p.theme(for: night ? .dark : .light)
    terminal = look == .terminal || look.group == "terminal" && look != .paper
    dark = look.light == nil || (look.dark != nil && night)
    guard let colors = dark ? look.dark : look.light else {
      preconditionFailure("A built-in theme must have an appearance")
    }
    canvas = NSColor(rgb: colors.canvas)
    let grainOpacity = look.id == "t3-chat" ? Measures.t3ChatGrainOpacity : Measures.sidebarGrainOpacity
    sidebarGrainOpacity = grainOpacity
    let sidebarBase = NSColor(rgb: colors.sidebar)
    sidebar = sidebarBase
    panel = NSColor(rgb: colors.panel)
    raised = NSColor(rgb: colors.raised)
    message = NSColor(rgb: colors.message)
    let ink = NSColor(rgb: colors.text)
    hover = NSColor(rgb: colors.hover)
    pressed = NSColor(rgb: colors.active)
    let selectionFill = NSColor(rgb: colors.selected)
    let raisedSelection = look == .fox || dark && look == .oled
      ? selectionFill.mixed(toward: raised, amount: 0.12) : raised
    sidebarSelected = raisedSelection
    activeTab = raisedSelection.mixed(toward: sidebar, amount: dark ? 0.12 : 0.10)
    sidebarAdditionalSelection = hover.mixed(toward: sidebarSelected, amount: 0.45)
    composerSurface = dark ? raised.mixed(toward: canvas, amount: 0.12) : panel
    titlebarSurface = dark && look == .oled ? panel : sidebar
    let backgrounds = [canvas, sidebar, panel, raised, message, hover, pressed, activeTab, composerSurface, titlebarSurface]
    let contrast = !offscreen && NSWorkspace.shared.accessibilityDisplayShouldIncreaseContrast
    text = ink.readable(on: backgrounds)
    line = contrast ? text : NSColor(rgb: colors.line)
    muted = contrast ? text : NSColor(rgb: colors.muted).readable(on: backgrounds)
    windowLine = contrast ? text : canvas.mixed(toward: line, amount: 0.52)
    codeLine = contrast ? text : canvas.mixed(toward: line, amount: 0.92)
    let input = NSColor(rgb: colors.line).mixed(toward: ink, amount: 0.14)
    titlebarLine = contrast ? text : look == .oled && dark ? ink.withAlphaComponent(0.3) : input
    proofLine = contrast ? text : line
    tabEdge = contrast ? text : activeTab.mixed(toward: dark ? sidebar : line, amount: 0.26)
    sidebarSelectionEdge = contrast ? text : dark ? .clear : sidebarSelected.mixed(toward: line, amount: 0.55)
    composerLine = contrast ? text : dark ? composerSurface.mixed(toward: input, amount: 0.30) : line
    composerHighlight = dark && !contrast
      ? composerSurface.mixed(toward: look == .oled ? ink : input, amount: look == .oled ? 0.06 : 0.12)
      : nil
    composerBottom = dark && !contrast
      ? composerSurface.mixed(toward: canvas, amount: look == .oled ? 0.18 : 0.08) : nil
    accent = NSColor(rgb: colors.accent).readable(on: backgrounds)
    onAccent = NSColor(rgb: colors.onAccent).readable(on: [accent])
    messageAction = NSColor(rgb: colors.accent)
    messageActionForeground = NSColor(rgb: colors.onAccent)
    messageActionHover = messageAction.mixed(toward: canvas, amount: 0.12)
      .readable(on: [messageActionForeground])
    red = NSColor(rgb: colors.red).readable(on: backgrounds)
    amber = NSColor(rgb: colors.amber).readable(on: backgrounds)
    green = NSColor(rgb: colors.successForeground).readable(on: backgrounds)
    blue = NSColor(rgb: colors.infoForeground).readable(on: backgrounds)
    let sidebarSurfaces = [sidebar, hover, pressed, sidebarSelected, sidebarAdditionalSelection]
      + [0, 0xffffff].map {
        sidebarBase.mixed(toward: NSColor(rgb: $0), amount: grainOpacity)
      }
    sidebarText = NSColor(rgb: colors.sidebarText).readable(on: sidebarSurfaces)
    sidebarMuted =
      contrast
      ? sidebarText
      : NSColor(rgb: colors.sidebarMuted).readable(on: sidebarSurfaces)
    let header = NSColor(rgb: colors.codeBackground)
    let codeSurface = dark && look == .oled ? header.mixed(toward: ink, amount: 0.11) : header
    codeHeader = header
    codeBackground = codeSurface
    let codeSurfaces = [codeSurface, canvas, panel]
    code = colors.code.mapValues { NSColor(rgb: $0).readable(on: codeSurfaces) }
    codeMuted = NSColor(rgb: colors.muted).readable(on: [codeSurface, header, hover, pressed])
    codeAdded = NSColor(rgb: colors.addedForeground).readable(on: [codeSurface, canvas, panel])
    codeRemoved = NSColor(rgb: colors.removedForeground).readable(on: [codeSurface, canvas, panel])
    let chip = !dark && look.id == "t3-chat" ? message : canvas.mixed(toward: text, amount: 0.08)
    inlineCodeSurface = chip
    inlineLink = accent.readable(on: [chip])
    let chipInk = look == .oled || (dark && look == .fox)
      ? NSColor(rgb: dark ? 0xffb59b : 0xa8350c) : ink
    inlineCode = chipInk.readable(on: [chip])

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
  func chromeFill(selected: Bool, hovering: Bool, pressing: Bool = false) -> NSColor {
    if pressing { return pressed }
    if selected { return activeTab }
    return hovering ? hover : .clear
  }

  func symbol(_ name: String, label: String? = nil, size: CGFloat = Measures.compactSymbol) -> NSImage? {
    NSImage(systemSymbolName: name, accessibilityDescription: label)?
      .withSymbolConfiguration(.init(pointSize: size, weight: Measures.symbolWeight))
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
    b.font = font(-2)
    b.isBordered = false
    b.contentTintColor = text
    if let symbol {
      b.image = self.symbol(symbol, label: title)
      b.contentTintColor = muted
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
  var responderChanged: ((Bool) -> Void)?

  private var chromeFocus: NSColor?

  func setChromeFocus(_ ink: NSColor) {
    chromeFocus = ink
    focusRingType = .none
    needsDisplay = true
  }

  override func becomeFirstResponder() -> Bool {
    let focused = super.becomeFirstResponder()
    if focused {
      if chromeFocus != nil { needsDisplay = true }
      responderChanged?(true)
    }
    return focused
  }

  override func resignFirstResponder() -> Bool {
    let resigned = super.resignFirstResponder()
    if resigned {
      if chromeFocus != nil { needsDisplay = true }
      responderChanged?(false)
    }
    return resigned
  }

  override func draw(_ dirtyRect: NSRect) {
    super.draw(dirtyRect)
    guard let chromeFocus, let window, window.isKeyWindow, window.firstResponder === self else { return }
    let width = Measures.focusWidth
    let path = NSBezierPath(roundedRect: bounds.insetBy(dx: width / 2, dy: width / 2),
      xRadius: Measures.rowRadius, yRadius: Measures.rowRadius)
    path.lineWidth = width
    chromeFocus.setStroke()
    path.stroke()
  }

  func refreshInteraction() { interaction?(hovering, isHighlighted) }

  func setInteraction(hover: NSColor, pressed: NSColor) {
    interaction = { [weak self] hovering, pressing in
      self?.paint(pressing ? pressed : hovering ? hover : .clear, Measures.rowRadius)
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
  var feedbackTask: Task<Void, Never>?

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
  private var drawsHairline = false
  private var insetHighlight: CAShapeLayer?
  private var surfaceGradient: CAGradientLayer?

  func setSurfaceGradient(from top: NSColor, to bottom: NSColor?) {
    guard let bottom, let layer else {
      surfaceGradient?.removeFromSuperlayer()
      surfaceGradient = nil
      return
    }
    let gradient = surfaceGradient ?? CAGradientLayer()
    gradient.colors = [top.cgColor, bottom.cgColor]
    gradient.startPoint = CGPoint(x: 0.5, y: layer.isGeometryFlipped ? 0 : 1)
    gradient.endPoint = CGPoint(x: 0.5, y: layer.isGeometryFlipped ? 1 : 0)
    if surfaceGradient == nil { layer.insertSublayer(gradient, at: 0) }
    surfaceGradient = gradient
    updateHairline()
  }

  func setInsetHighlight(_ color: NSColor?) {
    guard let color, let layer else {
      insetHighlight?.removeFromSuperlayer()
      insetHighlight = nil
      return
    }
    let highlight = insetHighlight ?? CAShapeLayer()
    highlight.strokeColor = color.cgColor
    highlight.fillColor = nil
    if insetHighlight == nil { layer.addSublayer(highlight) }
    insetHighlight = highlight
    updateHairline()
  }

  override func layout() {
    super.layout()
    updateHairline()
  }
  override var isFlipped: Bool { true }

  func paintChrome(_ color: NSColor, radius: CGFloat, edge: NSColor?) {
    paint(color, radius, edge)
    drawsHairline = edge != nil
    updateHairline()
  }

  override func viewDidMoveToWindow() {
    super.viewDidMoveToWindow()
    updateHairline()
  }

  override func viewDidChangeBackingProperties() {
    super.viewDidChangeBackingProperties()
    updateHairline()
  }

  private func updateHairline() {
    let weight = Measures.hairline(in: window)
    if drawsHairline && layer?.borderColor != nil { layer?.borderWidth = weight }
    guard let layer, bounds.width > 0, bounds.height > 0,
      surfaceGradient != nil || insetHighlight != nil else { return }
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    if let surfaceGradient {
      surfaceGradient.frame = layer.bounds.insetBy(dx: weight, dy: weight)
      surfaceGradient.cornerRadius = max(0, layer.cornerRadius - weight)
    }
    if let insetHighlight {
      let inset = weight * 1.5
      let radius = max(0, layer.cornerRadius - inset)
      insetHighlight.frame = layer.bounds
      insetHighlight.lineWidth = weight
      insetHighlight.path = CGPath(roundedRect: layer.bounds.insetBy(dx: inset, dy: inset),
        cornerWidth: radius, cornerHeight: radius, transform: nil)
    }
    CATransaction.commit()
  }
}
extension NSView {
  func paint(_ color: NSColor, _ radius: CGFloat = 0, _ border: NSColor? = nil) {
    wantsLayer = true
    layer?.backgroundColor = color.cgColor
    layer?.cornerRadius = radius
    layer?.borderWidth = border == nil ? 0 : 1
    layer?.borderColor = border?.cgColor
  }
  func paintHairline(_ color: NSColor, radius: CGFloat, edge: NSColor?) {
    paint(color, radius, edge)
    if edge != nil { layer?.borderWidth = Measures.hairline(in: window) }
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
