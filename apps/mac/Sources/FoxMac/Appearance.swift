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
  static let classic: Look = {
    guard var light = fox.light, var dark = fox.dark else { return fox }
    light.canvas = 0xf8f8f9
    light.sidebar = 0xfafafa
    light.panel = 0xffffff
    light.raised = 0xffffff
    light.selected = 0xffffff
    light.line = 0xe4e4e7
    light.accent = 0x1b4ed8
    light.terminalBackground = light.canvas
    light.terminalText = light.text
    light.terminalCursor = 0x26384e
    dark.canvas = 0x000000
    dark.sidebar = 0x121212
    dark.panel = 0x121212
    dark.raised = 0x121212
    dark.selected = 0x1a1a1a
    dark.line = 0x232323
    dark.accent = 0x346bf1
    dark.terminalBackground = dark.canvas
    dark.terminalText = dark.text
    dark.terminalCursor = 0xb4cbff
    return Look(id: "classic", label: "Classic", group: "fox", defaultMode: .light, light: light, dark: dark)
  }()

  static var settingsChoices: [Look] {
    allCases
  }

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
    if rawValue == "classic" || rawValue == "Classic" {
      self = .classic
      return
    }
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
  var appLook: AppLook?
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
  var confirmThreadUnpin: Bool?
  var confirmThreadArchive: Bool?
  var confirmQuit: QuitShortcut?
  var quitAction: QuitAction?
  var hiddenNavigationEntries: Set<NavigationEntry>?
  var sidebarProjectGroupingMode: ProjectGroupingMode?
  var sidebarProjectGroupingOverrides: [String: ProjectGroupingMode]?
  var lastEnabledProjectGroupingMode: ProjectGroupingMode?
  var usageLimitsShowUsed: Bool?
  var hostRequestNotificationsEnabled: Bool?
  var telemetryTier: GeneralTelemetryTier?
  var telemetryTierUpdatedAt: String?
  var sidebarProjectSortOrder: ProjectSortOrder?
  var sidebarAgentsByState: Bool?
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
  var attentionPanelShortcut: AttentionShortcut?
  var wide: Bool?
  var chatWidth: ChatWidth?
  var appearanceContrast: Int?
  var glassOpacity: Int?
  var sharedPanelWidth: Bool?
  var savedSharedPanelWidth: CGFloat?
  var savedChatPanelWidths: [String: CGFloat]?
  var htmlPreviewWidth: String?
  var effortDisplay: String?
  var mathRenderingEnabled: Bool?
  var panelAnimationDurationMs: Int?
  var environmentIdentificationMode: String?
  var sidebarRowLayout: [String: [String]]?
  var fontFamilySans: String?
  var fontSizeInterface: Int?
  var fontFamilyCode: String?
  var fontSizeCode: Int?
  var fontFamilyComposer: String?
  var fontSizePrompt: Int?
  var fontFamilyTerminal: String?
  var fontSizeTerminal: Int?
  var separateFonts: Bool?
  var fontSmoothing: Bool?
  var codeTheme: String?
  var wordWrap: Bool?
  var terminalThemeID: String?
  var terminalReadableColors: Bool?
  var terminalCursorStyle: String?
  var terminalCursorBlink: Bool?
  var terminalLook: Bool?
  var confirmTerminalPaste: Bool?
  var confirmTerminalClose: Bool?
  var terminalOptionAsAlt: String?
  var quickTerminalShortcut: AttentionShortcut?

  var interfaceFont: String?
  var size = 15
  var sendReturn = true
  var sendShortcut: SendShortcut?
  var effectiveSendShortcut: SendShortcut { sendShortcut ?? (sendReturn ? .enter : .modifier) }
  var followUpBehavior: FollowUpBehavior?
  var chatDetail: ChatDetail?
  var toolCallVisibility: ToolCallVisibility?
  var openChatAtLastMessage: Bool?
  var resizeImageAttachments: Bool?
  var richTextComposer: Bool?
  var showSkillsInSlashMenu: Bool?
  var showTabs: Bool?
  var screenReaderAnnouncements: ScreenReaderAnnouncements?
  var screenReaderWindowTitle: Bool?
  var diffColors: DiffColors?
  var diffIgnoreWhitespace: Bool?
  var diffLayout: DiffLayoutPreference?
  var lastPullRequestMergeMethod: String?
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
  var agent = "codex"
  var model = ""
  var lastDraftPermission: String?
  var favoriteModels: [String]?

  static func decodeSaved(_ data: Data) throws -> Preferences {
    let decoder = JSONDecoder()
    var preferences = try decoder.decode(Preferences.self, from: data)
    if preferences.confirmQuit == nil {
      struct LegacyQuit: Decodable { let quitShortcut: QuitShortcut? }
      preferences.confirmQuit = try? decoder.decode(LegacyQuit.self, from: data).quitShortcut
    }
    return preferences
  }

  func settingsStyleDiffers(from other: Self) -> Bool {
    look != other.look || appLook != other.appLook || mode != other.mode
      || appearanceContrast != other.appearanceContrast || glassOpacity != other.glassOpacity
      || htmlPreviewWidth != other.htmlPreviewWidth || sharedPanelWidth != other.sharedPanelWidth
      || effortDisplay != other.effortDisplay || mathRenderingEnabled != other.mathRenderingEnabled
      || panelAnimationDurationMs != other.panelAnimationDurationMs
      || environmentIdentificationMode != other.environmentIdentificationMode
      || sidebarRowLayout != other.sidebarRowLayout || fontSmoothing != other.fontSmoothing
      || fontFamilySans != other.fontFamilySans || fontSizeInterface != other.fontSizeInterface
      || fontFamilyCode != other.fontFamilyCode || fontSizeCode != other.fontSizeCode
      || fontFamilyComposer != other.fontFamilyComposer || fontSizePrompt != other.fontSizePrompt
      || fontFamilyTerminal != other.fontFamilyTerminal || fontSizeTerminal != other.fontSizeTerminal
      || separateFonts != other.separateFonts || wordWrap != other.wordWrap || codeTheme != other.codeTheme
      || terminalThemeID != other.terminalThemeID || terminalReadableColors != other.terminalReadableColors
      || terminalCursorStyle != other.terminalCursorStyle || terminalCursorBlink != other.terminalCursorBlink
      || terminalLook != other.terminalLook || terminalOptionAsAlt != other.terminalOptionAsAlt
      || confirmTerminalPaste != other.confirmTerminalPaste
      || chatWidth != other.chatWidth || interfaceFont != other.interfaceFont
      || diffColors != other.diffColors || showTabs != other.showTabs
      || confirmThreadUnpin != other.confirmThreadUnpin
      || confirmThreadArchive != other.confirmThreadArchive || timestampFormat != other.timestampFormat
      || lightTheme != other.lightTheme || darkTheme != other.darkTheme || customThemes != other.customThemes
      || browserDefaultZoomFactor != other.browserDefaultZoomFactor
      || browserDefaultAppearance != other.browserDefaultAppearance
      || browserSearchEngine != other.browserSearchEngine || browserCustomSearchUrl != other.browserCustomSearchUrl
      || hiddenNavigationEntries != other.hiddenNavigationEntries
      || sidebarProjectGroupingMode != other.sidebarProjectGroupingMode
      || usageLimitsShowUsed != other.usageLimitsShowUsed
      || sidebarAgentsByState != other.sidebarAgentsByState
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
    codeBackground, sidebarSelected, activeTab, codeMuted, codeAdded, codeRemoved,
    inlineCode, inlineLink, inlineCodeSurface: NSColor
  let settingsControlAccent: NSColor
  let code: [String: NSColor]
  var keyword: NSColor { code["keyword"] ?? text }
  var approvalCodeSurface: NSColor { panel.mixed(toward: text, amount: 0.06) }
  var approvalCodeInk: NSColor { (code["foreground"] ?? text).readable(on: [approvalCodeSurface]) }
  let terminalTheme: TerminalTheme
  let glassOpacity: CGFloat
  let wordWrap, mathRendering: Bool
  let promptFamily, terminalFamily: String?
  let terminalSize: CGFloat
  var sidebarRowLayout: [String: [String]]?
  let promptSize: CGFloat
  let fontSmoothing: Bool
  let htmlPreviewWidth: String
  let column: CGFloat
  let size: CGFloat
  let interfaceFont, monospaceFont: String?
  let monospaceSize: CGFloat
  let terminal, monospaced, dark: Bool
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

  init(_ p: Preferences, offscreen: Bool = false, systemDark: Bool? = nil) {
    htmlPreviewWidth = p.htmlPreviewWidth ?? "chat"
    column = (p.chatWidth ?? (p.wide == false ? .comfortable : .wide)).column
    size = CGFloat(p.fontSizeInterface ?? p.size)
    interfaceFont = p.fontFamilySans ?? p.interfaceFont
    monospaceFont = p.fontFamilyCode ?? p.terminalFont
    monospaceSize = CGFloat(p.fontSizeCode ?? p.terminalFontSize ?? 13)
    promptFamily = p.separateFonts == true ? p.fontFamilyComposer ?? interfaceFont : interfaceFont
    promptSize = p.separateFonts == true ? CGFloat(p.fontSizePrompt ?? 14) : size
    terminalFamily = p.separateFonts == true
      ? p.fontFamilyTerminal ?? p.terminalFont ?? monospaceFont : monospaceFont
    terminalSize = p.separateFonts == true ? CGFloat(p.fontSizeTerminal ?? p.terminalFontSize ?? 12) : monospaceSize
    sidebarRowLayout = p.sidebarRowLayout
    fontSmoothing = p.fontSmoothing != false
    glassOpacity = CGFloat(min(100, max(40, p.glassOpacity ?? 80))) / 100
    wordWrap = p.wordWrap != false
    mathRendering = p.mathRenderingEnabled != false
    confirmThreadUnpin = p.confirmThreadUnpin == true
    confirmThreadArchive = p.confirmThreadArchive == true
    timestampFormat = p.timestampFormat ?? .locale
    sidebarAgentsByState = p.sidebarAgentsByState == true
    sidebarWorkingShelfEnabled = p.sidebarWorkingShelfEnabled != false
    sidebarGroupChatsByProject = p.boringSidebarEnabled == true
    browserZoom = p.browserDefaultZoomFactor ?? 1
    browserAppearance = p.browserDefaultAppearance
    browserSearchEngine = p.browserSearchEngine ?? .duckduckgo
    browserCustomSearchUrl = p.browserCustomSearchUrl
    let night = p.mode == .dark || p.mode == .system && (systemDark ?? Self.systemDark)
    let look = p.theme(for: night ? .dark : .light)
    let legacyTerminal = look == .terminal || look.group == "terminal" && look != .paper
    terminal = p.appLook.map { $0 == .terminal } ?? legacyTerminal
    monospaced = terminal || p.appLook == .monospace
    dark = look.light == nil || (look.dark != nil && night)
    guard let colors = dark ? look.dark : look.light else {
      preconditionFailure("A built-in theme must have an appearance")
    }
    let terminalLook = p.appLook == .terminal
    let terminalCanvas = NSColor(rgb: colors.terminalBackground)
    let terminalForeground = NSColor(rgb: colors.terminalText)
    canvas = terminalLook ? terminalCanvas : NSColor(rgb: colors.canvas)
    let sidebarBase = terminalLook ? terminalCanvas : NSColor(rgb: colors.sidebar)
    sidebar = sidebarBase
    panel = terminalLook ? terminalCanvas.mixed(toward: terminalForeground, amount: 0.05) : NSColor(rgb: colors.panel)
    raised = terminalLook ? panel : NSColor(rgb: colors.raised)
    message = terminalLook ? terminalCanvas : NSColor(rgb: colors.message)
    let ink = terminalLook ? terminalForeground : NSColor(rgb: colors.text)
    hover = NSColor(rgb: colors.hover)
    pressed = NSColor(rgb: colors.active)
    activeTab = pressed
    sidebarSelected = NSColor(rgb: colors.selected)
    let backgrounds = [canvas, sidebar, panel, raised, message, hover, pressed, sidebarSelected]
    let contrast = !offscreen && NSWorkspace.shared.accessibilityDisplayShouldIncreaseContrast
    text = ink.readable(on: backgrounds)
    let adjustment = CGFloat(min(200, max(50, p.appearanceContrast ?? 100)) - 100) / 100
    let background = canvas
    func adjusted(_ color: NSColor) -> NSColor {
      adjustment >= 0
        ? color.mixed(toward: ink, amount: adjustment * 0.5)
        : color.mixed(toward: background, amount: -adjustment * 0.7)
    }
    line = contrast ? text : adjusted(NSColor(rgb: colors.line))
    muted = contrast ? text : adjusted(NSColor(rgb: colors.muted)).readable(on: backgrounds)
    tabEdge = NSColor(rgb: colors.line).readable(on: [sidebar, activeTab], minimum: 3)
    settingsControlAccent = NSColor(rgb: colors.accent)
    accent = settingsControlAccent.readable(on: backgrounds)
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
    let syntax = AppearanceCodeColors.palette(p.codeTheme, dark: dark) ?? colors.code
    code = syntax.mapValues { NSColor(rgb: $0).readable(on: codeSurfaces) }
    codeMuted = NSColor(rgb: colors.muted).readable(on: [codeSurface, hover, pressed])
    let diffSurfaces = [codeSurface, canvas, panel]
    if p.diffColors == .blueOrange {
      codeAdded = NSColor(rgb: dark ? 0x78b9ff : 0x1154a2).readable(on: diffSurfaces)
      codeRemoved = NSColor(rgb: dark ? 0xffad75 : 0xa63e08).readable(on: diffSurfaces)
    } else {
      codeAdded = NSColor(rgb: colors.addedForeground).readable(on: diffSurfaces)
      codeRemoved = NSColor(rgb: colors.removedForeground).readable(on: diffSurfaces)
    }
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
    let points = max(11, (mono ? monospaceSize : size) + delta)
    let fixed = monospaced || mono
    if let family = fixed ? monospaceFont : interfaceFont,
      let font = NSFontManager.shared.font(
        withFamily: family, traits: [], weight: weight.rawValue >= NSFont.Weight.semibold.rawValue ? 9 : 5,
        size: points)
    {
      return font
    }
    return fixed ? .monospacedSystemFont(ofSize: points, weight: weight)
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
  private var settingsGlyph: NSImageView?
  var settingsImageInsets = false {
    didSet {
      settingsGlyph?.removeFromSuperview()
      settingsGlyph = nil
      if settingsImageInsets, let image {
        let glyph = SettingsButtonGlyph(image: image)
        glyph.imageScaling = .scaleProportionallyUpOrDown
        glyph.contentTintColor = contentTintColor
        glyph.setAccessibilityElement(false)
        addSubview(glyph)
        settingsGlyph = glyph
      }
      invalidateIntrinsicContentSize()
      needsLayout = true
      needsDisplay = true
    }
  }

  override var intrinsicContentSize: NSSize {
    guard settingsImageInsets, let image else { return super.intrinsicContentSize }
    let title = measuredSettingsTitle
    return NSSize(width: ceil(title.size().width) + min(image.size.width, 14) + 20, height: 28)
  }

  private var measuredSettingsTitle: NSAttributedString {
    let value = attributedTitle.mutableCopy() as? NSMutableAttributedString ?? NSMutableAttributedString(string: title)
    if value.length > 0 {
      let range = NSRange(location: 0, length: value.length)
      value.addAttribute(.font, value: font ?? NSFont.systemFont(ofSize: 13), range: range)
      value.addAttribute(.foregroundColor, value: contentTintColor ?? NSColor.labelColor, range: range)
    }
    return value
  }

  override func layout() {
    super.layout()
    guard let settingsGlyph, let image else { return }
    let titleWidth = measuredSettingsTitle.size().width
    let iconWidth = min(image.size.width, 14)
    let x = alignment == .left ? 8 : max(8, round((bounds.width - iconWidth - 4 - titleWidth) / 2))
    settingsGlyph.frame = NSRect(x: x, y: round((bounds.height - 14) / 2), width: iconWidth, height: 14)
    settingsGlyph.contentTintColor = contentTintColor
  }

  override func draw(_ dirtyRect: NSRect) {
    guard let settingsGlyph else { super.draw(dirtyRect); return }
    let title = measuredSettingsTitle
    let titleHeight = title.size().height
    let x = settingsGlyph.frame.maxX + 4
    title.draw(with: NSRect(x: x, y: round((bounds.height - titleHeight) / 2),
      width: max(0, bounds.width - x - 8), height: titleHeight),
      options: [.truncatesLastVisibleLine, .usesLineFragmentOrigin])
  }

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
final class SettingsSearchField: NSSearchField {
  override init(frame frameRect: NSRect) {
    super.init(frame: frameRect)
    cell = CenteredSearchCell(textCell: "")
  }

  required init?(coder: NSCoder) { fatalError() }
}

private final class CenteredSearchCell: NSSearchFieldCell {
  override func searchTextRect(forBounds rect: NSRect) -> NSRect {
    let text = super.searchTextRect(forBounds: rect)
    let iconEnd = searchButtonCell == nil ? rect.minX : searchButtonRect(forBounds: rect).maxX
    let start = min(text.maxX, max(rect.minX + 10, iconEnd + 6))
    return NSRect(x: start, y: rect.midY - text.height / 2, width: text.maxX - start, height: text.height)
  }
}

private final class SettingsButtonGlyph: NSImageView {
  override func hitTest(_ point: NSPoint) -> NSView? { nil }
}

class Choice: NSPopUpButton {
  var choose: ((String) -> Void)?
  private var chevron: NSImageView?
  var shownTitle: String?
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

  func useSettingsStyle(_ style: Style, general: Bool = false) {
    guard chevron == nil else { return }
    isBordered = false
    alignment = .left
    font = style.font(general ? -1 : -2)
    if general {
      for item in itemArray {
        item.attributedTitle = NSAttributedString(string: NativeStrings.text(item.title), attributes: [
          .font: style.font(-1), .foregroundColor: isEnabled ? style.text : style.muted,
        ])
      }
    }
    (cell as? NSPopUpButtonCell)?.arrowPosition = .noArrow
    let fill = self is NavigationEntriesChoice ? style.panel
      : general && style.dark ? style.panel.mixed(toward: style.text, amount: 0.13) : style.canvas
    paint(fill, 8, style.muted.withAlphaComponent(isEnabled ? 0.75 : 0.45))
    let disclosure = ChoiceChevron()
    disclosure.image = NSImage(systemSymbolName: "chevron.down", accessibilityDescription: nil)
    disclosure.contentTintColor = style.muted.mixed(toward: style.text, amount: 0.36)
    disclosure.setAccessibilityElement(false)
    addSubview(disclosure)
    chevron = disclosure
  }

  override func draw(_ dirtyRect: NSRect) {
    guard let shownTitle, let font else { super.draw(dirtyRect); return }
    let attrs: [NSAttributedString.Key: Any] = [.font: font,
      .foregroundColor: itemArray.first?.attributedTitle?.attribute(.foregroundColor, at: 0, effectiveRange: nil)
        ?? NSColor.labelColor]
    let height = (shownTitle as NSString).size(withAttributes: attrs).height
    let paragraph = NSMutableParagraphStyle()
    paragraph.lineBreakMode = .byTruncatingTail
    let title = NSAttributedString(string: shownTitle, attributes: attrs.merging([.paragraphStyle: paragraph]) { first, _ in first })
    title.draw(with: NSRect(x: 10, y: (bounds.height - height) / 2, width: max(0, bounds.width - 32), height: height),
      options: [.usesLineFragmentOrigin, .truncatesLastVisibleLine])
  }

  override func layout() {
    super.layout()
    chevron?.frame = NSRect(x: bounds.width - 17, y: bounds.midY - 4, width: 9, height: 8)
  }
}

private final class ChoiceChevron: NSImageView {
  override func hitTest(_ point: NSPoint) -> NSView? { nil }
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

extension Preferences {
  @MainActor func appearanceTerminalTheme(_ style: Style) -> TerminalTheme {
    let active = theme(for: style.dark ? .dark : .light)
    let explicit = terminalThemeID.flatMap { $0 == "match" ? nil : $0 }
    if explicit == nil && active.group != "Custom themes" {
      #if !FOX_STORE
        if terminalThemeID == nil { return (terminalColors ?? .matchTheme).theme(style) }
      #endif
      return style.terminalTheme
    }
    let id = explicit ?? active.id
    let custom = customThemes?.first { $0.id == id }
    guard let look = custom?.look ?? Look(rawValue: id),
      let colors = (style.dark ? look.dark : look.light) ?? look.dark ?? look.light
    else { return style.terminalTheme }
    let background = NSColor(rgb: colors.terminalBackground)
    let selection = NSColor(rgb: colors.terminalSelection)
    func ink(_ color: Int, minimum: CGFloat = 4.52) -> UInt32 {
      if custom != nil && terminalReadableColors != true { return UInt32(color) }
      return NSColor(rgb: color).readable(on: [background, selection], minimum: minimum).terminalRGB
    }
    return TerminalTheme(foreground: ink(colors.terminalText), background: UInt32(colors.terminalBackground),
      cursor: ink(colors.terminalCursor, minimum: 3), ansi: colors.ansi.map { ink($0) },
      selection: UInt32(colors.terminalSelection))
  }
}
