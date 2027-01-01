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
/// How close the rows of the side list stand.
enum Density: String, CaseIterable, Codable {
  case comfortable, compact

  var title: String { self == .comfortable ? "Comfortable" : "Compact" }
}
enum DiffLayoutPreference: String, CaseIterable, Codable {
  case stacked, split

  var title: String { self == .stacked ? "Stacked" : "Split" }
}
struct Preferences: Codable {
  var density: Density?
  var look = Look.fox
  var appLook: AppLook?
  var lightTheme: String?
  var darkTheme: String?
  var customThemes: [CustomTheme]?
  var environmentAppearanceThemes: [CustomTheme]?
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
  var broadcastMode: Bool?
  var confirmTerminalClose: Bool?
  var paneHeadersOnHover: Bool?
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
  var sidebarRecentQueries: [String]?
  var pullRequestList: PullRequestListPreferences?
  var usageReportDays: Int?
  var pullRequestViews: [SavedPageView<PullRequestListPreferences>]?
  var issueList: IssueListPreferences?
  var issueViews: [SavedPageView<IssueListPreferences>]?
  var usageMetric: String?
  var usageHiddenProviders: [String]?
  var sidebarWorkingShelfEnabled: Bool?
  var boringSidebarEnabled: Bool?
  var sidebarView: SidebarView?
  var mutedChats: Set<String>?
  var timestampFormat: TimestampFormat?
  var browserDefaultZoomFactor: Double?
  var browserDefaultAppearance: String?
  var browserLinkTarget: BrowserLinkTarget?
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
  var accentColor: AccentColor?
  var appearanceContrast: Int?
  var glassOpacity: Int?
  var sharedPanelWidth: Bool?
  var savedSharedPanelWidth: CGFloat?
  var savedChatPanelWidths: [String: CGFloat]?
  var htmlPreviewWidth: String?
  var effortDisplay: String?
  var mathRenderingEnabled: Bool?
  var motion: String?
  var terminalCursorTrail: Bool?
  var terminalSmoothScroll: Bool?
  var terminalLineHeight: Int?
  var terminalScrollSpeed: Int?
  var terminalCopyFlash: Bool?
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
  var hidesFileTree: Bool?
  var terminalThemeID: String?
  var terminalReadableColors: Bool?
  var terminalCursorStyle: String?
  var terminalCursorBlink: Bool?
  var terminalLook: Bool?
  var confirmTerminalPaste: Bool?
  var terminalOptionAsAlt: String?
  var quickTerminalShortcut: AttentionShortcut?

  var interfaceFont: String?
  var size = 15
  var sendReturn = true
  var sendShortcut: SendShortcut?
  var effectiveSendShortcut: SendShortcut { sendShortcut ?? (sendReturn ? .enter : .modifier) }
  var followUpBehavior: FollowUpBehavior?
  var chatDetail: ChatDetail?
  var chatDetails: [String: ChatDetail]?

  func detail(of chat: String) -> ChatDetail { chatDetails?[chat] ?? chatDetail ?? .brief }

  mutating func setDetail(_ detail: ChatDetail, of chat: String) {
    chatDetails = (chatDetails ?? [:]).filter { $0.key != chat }
    if detail != chatDetail ?? .brief { chatDetails?[chat] = detail }
  }

  var toolCallVisibility: ToolCallVisibility?
  var openChatAtLastMessage: Bool?
  var resizeImageAttachments: Bool?
  var richTextComposer: Bool?
  var sideThreadOpenTarget: SideThreadTarget?
  var fileLinkOpenTarget: FileLinkTarget?
  var pinnedWorkspacePane: PinnedChatPane?
  var diffFilesCollapsed: Bool?
  var proactivePanelsEnabled: Bool?
  var pullRequestLinksOpenInApp: Bool?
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
    var terminalLayouts: [String: Layout]?
    var agentModels: [String: String]?
    var threadPermissions: String?

  #endif
  var agentOptions: [String: [String: [ModelSetting]]]?
  var recentModels: [String]?

  func settingOptions(agent: String, model: String) -> [ModelSetting]? {
    agentOptions?[agent]?[model]
  }

  func modelOptions(agent: String, model: String) -> [ModelSetting]? {
    settingOptions(agent: agent, model: model) ?? rememberedModelOptions?[FoxModel.pickerKey(agent, model)]
  }

  var terminalFont: String?
  var terminalFontSize: Int?
  var terminalPrefixKey: TerminalPrefixChoice?
  var terminalPrefix: Bool?
  var terminalPrefixSpace: Bool?
  var optionMeta: Bool?
  var origin = ""
  var favoriteDraftEditor: String?
  var agent = "codex"
  var model = ""
  var lastDraftPermission: String?
  var lastComputer: String?
  var lastProjects: [String: String]?
  /// The project copy that was used last, by repository.
  var lastCopies: [String: String]?
  var favoriteModels: [String]?
  var rememberedModelOptions: [String: [ModelSetting]]?
  var draftWorktreeRepositories: [String: [String]]?
  var draftWorktreeBases: [String: String]?

  /// What the person chose. Its language is in use from now on.
  @MainActor static func saved(_ data: Data?) -> Preferences {
    let saved = data.flatMap { try? decodeSaved($0) } ?? Preferences()
    if let language = saved.language { NativeStrings.choice = language }
    return saved
  }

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
      || terminalCursorTrail != other.terminalCursorTrail || terminalSmoothScroll != other.terminalSmoothScroll
      || terminalCopyFlash != other.terminalCopyFlash
      || terminalLineHeight != other.terminalLineHeight || terminalScrollSpeed != other.terminalScrollSpeed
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
      || accentColor != other.accentColor
      || chatWidth != other.chatWidth || interfaceFont != other.interfaceFont
      || diffColors != other.diffColors || showTabs != other.showTabs
      || confirmThreadUnpin != other.confirmThreadUnpin
      || confirmThreadArchive != other.confirmThreadArchive || timestampFormat != other.timestampFormat
      || lightTheme != other.lightTheme || darkTheme != other.darkTheme || customThemes != other.customThemes
      || environmentAppearanceThemes != other.environmentAppearanceThemes
      || browserDefaultZoomFactor != other.browserDefaultZoomFactor
      || browserDefaultAppearance != other.browserDefaultAppearance
      || browserSearchEngine != other.browserSearchEngine || browserCustomSearchUrl != other.browserCustomSearchUrl
      || hiddenNavigationEntries != other.hiddenNavigationEntries
      || sidebarProjectGroupingMode != other.sidebarProjectGroupingMode
      || usageLimitsShowUsed != other.usageLimitsShowUsed || broadcastMode != other.broadcastMode
      || density != other.density
      || sidebarAgentsByState != other.sidebarAgentsByState
      || chatDetail != other.chatDetail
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
  func laid(over base: NSColor) -> NSColor {
    guard let top = usingColorSpace(.sRGB), let base = base.usingColorSpace(.sRGB) else { return base }
    return base.mixed(toward: top, amount: top.alphaComponent)
  }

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

  /// The color moved toward `ink` until a selected tab or row stands apart from each surface.
  func apart(from surfaces: [NSColor], toward ink: NSColor) -> NSColor {
    stride(from: 0, to: 1, by: 0.02).lazy.map { self.mixed(toward: ink, amount: $0) }
      .first { color in surfaces.allSatisfy { color.contrast(with: $0) >= 1.19 } } ?? self
  }

  /// The color itself, or the first step toward `active`, that shows on each surface and stays weaker than `active`.
  func hovering(on surfaces: [NSColor], below active: NSColor) -> NSColor {
    let steps = stride(from: 0, to: 1, by: 0.02).lazy.map { surfaces[0].mixed(toward: active, amount: $0) }
    return ([self] + steps).first { color in
      surfaces.allSatisfy {
        let strength = color.contrast(with: $0)
        return strength >= 1.08 && active.contrast(with: $0) / strength >= 1.08
      }
    } ?? self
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
    red, amber, green, blue, sidebarText, sidebarMuted, fileInk, hover, pressed,
    codeBackground, sidebarSelected, sidebarAdditionalSelection, activeTab, codeMuted, codeAdded, codeRemoved,
    inlineCode, inlineLink, inlineCodeSurface, windowLine, codeLine, composerSurface, composerLine: NSColor
  let tabEdge, sidebarSelectionEdge: NSColor?
  let titlebarSurface, titlebarLine, proofLine: NSColor
  let stepSurface, stepRule, stepMuted, stepText, stepError, sidebarChatText: NSColor
  let composerHighlight, composerBottom: NSColor?
  let settingsControlAccent: NSColor
  let diffAddedFill, diffRemovedFill: NSColor
  let code: [String: NSColor]
  let messageAction, messageActionForeground, messageActionHover: NSColor
  var sendHover: NSColor { accent.mixed(toward: canvas, amount: 0.12).readable(on: [onAccent]) }
  var keyword: NSColor { code["keyword"] ?? text }
  var approvalCodeSurface: NSColor { panel.mixed(toward: text, amount: 0.06) }
  var approvalCodeInk: NSColor { (code["foreground"] ?? text).readable(on: [approvalCodeSurface]) }
  let terminalTheme: TerminalTheme
  let glassOpacity: CGFloat
  let glassSurfaceOpacity: CGFloat
  let wordWrap, mathRendering: Bool
  let promptFamily, terminalFamily: String?
  let terminalSize: CGFloat
  var sidebarRowLayout: [String: [String]]?
  let promptSize: CGFloat
  let fontSmoothing: Bool
  let htmlPreviewWidth: String
  private(set) var column: CGFloat
  let choseColumn: Bool
  let compactList: Bool
  let size: CGFloat
  let interfaceFont, monospaceFont: String?
  let monospaceSize: CGFloat
  let terminal, monospaced, choseMonospace, dark: Bool
  let confirmThreadUnpin, confirmThreadArchive: Bool
  let timestampFormat: TimestampFormat
  let sidebarAgentsByState, sidebarWorkingShelfEnabled, sidebarGroupChatsByProject: Bool
  let sidebarView: SidebarView
  let browserZoom: Double
  let browserAppearance: String?
  let browserSearchEngine: BrowserSearchEngine
  let browserCustomSearchUrl: String?
  var appearance: NSAppearance? { NSAppearance(named: dark ? .darkAqua : .aqua) }

  mutating func fitColumn(inWindow width: CGFloat) -> Bool {
    let fitted = (width > Measures.smallWindow ? ChatWidth.wide : .comfortable).column
    guard !choseColumn, column != fitted else { return false }
    column = fitted
    return true
  }

  static var systemDark: Bool {
    let settings = UserDefaults.standard.persistentDomain(forName: UserDefaults.globalDomain)
    return settings?["AppleInterfaceStyle"] as? String == "Dark"
  }

  init(_ p: Preferences, offscreen: Bool = false, systemDark: Bool? = nil, sidebarState: Bool? = nil) {
    htmlPreviewWidth = p.htmlPreviewWidth ?? "chat"
    column = p.effectiveChatWidth.column
    choseColumn = p.chatWidth != nil || p.wide != nil
    size = CGFloat(p.fontSizeInterface ?? p.size)
    interfaceFont = p.fontFamilySans ?? p.interfaceFont
    monospaceFont = p.fontFamilyCode ?? p.terminalFont
    monospaceSize = CGFloat(p.fontSizeCode ?? p.terminalFontSize ?? 13)
    promptFamily = p.separateFonts == true ? p.fontFamilyComposer ?? interfaceFont : interfaceFont
    promptSize = p.separateFonts == true ? CGFloat(p.fontSizePrompt ?? 14) : size - 1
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
    compactList = p.density == .compact
    var list = p.list
    if p.sidebarView == nil {
      list.organize = p.boringSidebarEnabled == true && sidebarState != true ? .project
        : sidebarState ?? (p.sidebarAgentsByState == true) ? .status : .list
    }
    sidebarView = list
    sidebarAgentsByState = list.organize == .status
    sidebarGroupChatsByProject = list.organize == .project
    sidebarWorkingShelfEnabled = p.sidebarWorkingShelfEnabled != false
    browserZoom = p.browserDefaultZoomFactor ?? 1
    browserAppearance = p.browserDefaultAppearance
    browserSearchEngine = p.browserSearchEngine ?? .duckduckgo
    browserCustomSearchUrl = p.browserCustomSearchUrl
    let night = p.mode == .dark || p.mode == .system && (systemDark ?? Self.systemDark)
    let look = p.theme(for: night ? .dark : .light)
    terminal = p.appLook == .terminal
    choseMonospace = terminal || p.appLook == .monospace
    monospaced = choseMonospace || look.id == "fox-hacker"
    dark = look.light == nil || (look.dark != nil && night)
    guard let colors = dark ? look.dark : look.light else {
      preconditionFailure("A built-in theme must have an appearance")
    }
    let terminalLook = p.appLook == .terminal
    let terminalCanvas = NSColor(rgb: colors.terminalBackground)
    let terminalForeground = NSColor(rgb: colors.terminalText)
    canvas = terminalLook ? terminalCanvas : NSColor(rgb: colors.canvas)
    let sidebarBase = terminalLook ? terminalCanvas : NSColor(rgb: colors.sidebar)
    let lifted = canvas.mixed(toward: NSColor(rgb: colors.text), amount: 0.06)
    sidebar = dark && !terminalLook && sidebarBase.contrast(with: NSColor(rgb: 0)) < lifted.contrast(with: NSColor(rgb: 0))
      ? lifted : sidebarBase
    panel = terminalLook ? terminalCanvas.mixed(toward: terminalForeground, amount: 0.05) : NSColor(rgb: colors.panel)
    raised = terminalLook ? panel : NSColor(rgb: colors.raised)
    message = terminalLook ? terminalCanvas.mixed(toward: terminalForeground, amount: 0.12) : NSColor(rgb: colors.message)
    let ink = terminalLook ? terminalForeground : NSColor(rgb: colors.text)
    titlebarSurface = dark && look == .oled ? panel : sidebar
    let selection = (terminalLook ? terminalCanvas.mixed(toward: terminalForeground, amount: 0.12) : NSColor(rgb: colors.active))
      .apart(from: [sidebar, canvas, titlebarSurface], toward: ink)
    hover = (terminalLook ? panel : NSColor(rgb: colors.hover)).hovering(on: [sidebar, titlebarSurface], below: selection)
    pressed = selection
    sidebarSelected = selection
    activeTab = selection
    sidebarAdditionalSelection = hover.mixed(toward: sidebarSelected, amount: 0.45)
    let composerBase = raised.mixed(toward: canvas, amount: dark ? 0.12 : 0.25)
    glassSurfaceOpacity = !offscreen && NSWorkspace.shared.accessibilityDisplayShouldReduceTransparency
      ? 1 : p.glassOpacity == nil ? 1 : glassOpacity
    composerSurface = composerBase.withAlphaComponent(glassSurfaceOpacity)
    let composerBackdrop = canvas.mixed(toward: composerBase, amount: glassSurfaceOpacity)
    stepSurface = canvas.mixed(toward: ink, amount: 0.05)
    let backgrounds = [canvas, sidebar, panel, raised, message, hover, pressed, activeTab, composerBackdrop, titlebarSurface, stepSurface]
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
    stepMuted = muted.readable(on: [stepSurface])
    stepText = text.readable(on: [stepSurface])
    stepRule = line
    windowLine = contrast ? text : canvas.mixed(toward: line, amount: 0.6)
    codeLine = contrast ? text : canvas.mixed(toward: line, amount: 0.92)
    let input = line.mixed(toward: ink, amount: 0.14)
    titlebarLine = contrast ? text : look == .oled && dark && adjustment == 0 ? ink.withAlphaComponent(0.3) : input
    proofLine = contrast ? text : line
    tabEdge = contrast ? text : nil
    sidebarSelectionEdge = contrast ? text : nil
    composerLine = contrast ? text : dark ? canvas.mixed(toward: line, amount: 0.4) : canvas.mixed(toward: text, amount: 0.12)
    composerHighlight = dark && !contrast
      ? composerBackdrop.mixed(toward: look == .oled ? ink : input, amount: look == .oled ? 0.06 : 0.12)
      : nil
    composerBottom = dark && !contrast
      ? composerBase.mixed(toward: canvas, amount: look == .oled ? 0.18 : 0.08)
        .withAlphaComponent(glassSurfaceOpacity) : nil
    settingsControlAccent = NSColor(rgb: p.accentColor?.rgb ?? colors.accent)
    accent = settingsControlAccent.readable(on: backgrounds)
    onAccent = (p.accentColor == nil ? NSColor(rgb: colors.onAccent) : NSColor(rgb: 0xffffff)).readable(on: [accent])
    messageAction = settingsControlAccent
    messageActionForeground = p.accentColor == nil ? NSColor(rgb: colors.onAccent) : NSColor(rgb: 0xffffff)
    messageActionHover = messageAction.mixed(toward: canvas, amount: 0.12)
      .readable(on: [messageActionForeground])
    red = NSColor(rgb: colors.red).readable(on: backgrounds)
    stepError = red.readable(on: [stepSurface])
    amber = NSColor(rgb: colors.amber).readable(on: backgrounds)
    green = NSColor(rgb: colors.successForeground).readable(on: backgrounds)
    blue = NSColor(rgb: colors.infoForeground).readable(on: backgrounds)
    fileInk = NSColor(rgb: dark ? 0x26a6bf : 0x007286).readable(on: [canvas])
    let sidebarSurfaces = [sidebar, hover, pressed, sidebarSelected, sidebarAdditionalSelection]
    sidebarText = NSColor(rgb: colors.sidebarText).readable(on: sidebarSurfaces)
    sidebarMuted =
      contrast
      ? sidebarText
      : NSColor(rgb: colors.sidebarMuted).readable(on: sidebarSurfaces)
    sidebarChatText = sidebar.mixed(toward: sidebarText, amount: 0.75).readable(on: sidebarSurfaces)
    let header = NSColor(rgb: colors.codeBackground)
    let codeSurface = dark && look == .oled ? header.mixed(toward: ink, amount: 0.11) : header
    codeBackground = codeSurface
    let codeSurfaces = [codeSurface, canvas, panel]
    let syntax = AppearanceCodeColors.palette(p.codeTheme, dark: dark) ?? colors.code
    code = syntax.mapValues { NSColor(rgb: $0).readable(on: codeSurfaces) }
    codeMuted = adjusted(NSColor(rgb: colors.muted)).readable(on: [codeSurface, header, hover, pressed])
    let diffSurfaces = [codeSurface, canvas, panel]
    if p.diffColors == .blueOrange {
      diffAddedFill = NSColor(rgb: dark ? 0x51a2ff : 0x155dfb)
      diffRemovedFill = NSColor(rgb: dark ? 0xff8904 : 0xf54900)
      codeAdded = NSColor(rgb: dark ? 0x78b9ff : 0x1154a2).readable(on: diffSurfaces)
      codeRemoved = NSColor(rgb: dark ? 0xffad75 : 0xa63e08).readable(on: diffSurfaces)
    } else {
      diffAddedFill = NSColor(rgb: colors.added)
      diffRemovedFill = NSColor(rgb: colors.removed)
      codeAdded = NSColor(rgb: colors.addedForeground).readable(on: diffSurfaces)
      codeRemoved = NSColor(rgb: colors.removedForeground).readable(on: diffSurfaces)
    }
    let chip = !dark && look.id == "t3-chat" ? message : canvas.mixed(toward: text, amount: 0.08)
    inlineCodeSurface = chip
    inlineLink = accent.readable(on: [chip])
    let chipInk = look == .oled || (dark && look == .fox)
      ? NSColor(rgb: dark ? 0xffb59b : 0xa8350c) : ink
    inlineCode = chipInk.readable(on: [chip])

    let terminalBackground = NSColor(rgb: colors.terminalBackground)
    let terminalSelection = NSColor(rgb: colors.terminalSelection)
    func terminalInk(_ rgb: Int) -> UInt32 {
      NSColor(rgb: rgb).readable(on: [terminalBackground, terminalSelection], minimum: 4.52).terminalRGB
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
  var composerInk: NSColor {
    composerSurface.withAlphaComponent(1).mixed(toward: text, amount: 0.77).readable(on: [composerSurface])
  }
  func chromeFont(_ delta: CGFloat = 0) -> NSFont {
    guard !choseMonospace, monospaced else { return font(delta) }
    let points = max(11, size + delta)
    return interfaceFont.flatMap { NSFontManager.shared.font(withFamily: $0, traits: [], weight: 5, size: points) }
      ?? .systemFont(ofSize: points)
  }
  func label(
    _ text: String, _ delta: CGFloat = 0, _ color: NSColor? = nil,
    _ weight: NSFont.Weight = .regular
  ) -> NSTextField {
    let field = TranscriptLabel(labelWithString: text)
    field.textColor = color ?? self.text
    field.font = font(delta, weight)
    field.lineBreakMode = .byTruncatingTail
    return field
  }
  func corner(_ radius: CGFloat) -> CGFloat { terminal ? 0 : radius }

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
    b.squareCorners = terminal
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
  var handlesFirstClick = false
  var takesFocus = false
  override var acceptsFirstResponder: Bool { super.acceptsFirstResponder || takesFocus && isEnabled }
  var includesInKeyLoop = false
  override var canBecomeKeyView: Bool {
    super.canBecomeKeyView || takesSettingsFocus || includesInKeyLoop && isEnabled && !isHiddenOrHasHiddenAncestor
  }
  var squareCorners = false

  override func acceptsFirstMouse(for event: NSEvent?) -> Bool {
    handlesFirstClick || super.acceptsFirstMouse(for: event)
  }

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

  private func drawSettingsTitle(beside settingsGlyph: NSImageView) {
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
  var responderChanged: ((Bool) -> Void)?

  private var chromeFocus: NSColor?
  var steadyInk = false
  var masksTitle = false

  private func drawSteady() {
    let ink = contentTintColor ?? .labelColor
    let text = NSMutableAttributedString(string: title, attributes: [
      .font: font ?? NSFont.systemFont(ofSize: NSFont.systemFontSize), .foregroundColor: ink,
    ])
    let paragraph = NSMutableParagraphStyle()
    paragraph.lineBreakMode = .byTruncatingTail
    text.addAttribute(.paragraphStyle, value: paragraph, range: NSRange(location: 0, length: text.length))
    let height = ceil(text.size().height)
    if let image {
      let tinted = NSImage(size: image.size, flipped: false) { rect in
        image.draw(in: rect)
        ink.setFill()
        rect.fill(using: .sourceAtop)
        return true
      }
      tinted.draw(in: NSRect(x: Measures.contextSymbolX, y: (bounds.height - image.size.height) / 2,
        width: image.size.width, height: image.size.height), from: .zero, operation: .sourceOver,
        fraction: 1, respectFlipped: true, hints: nil)
    }
    let x = max(Measures.contextLabelX, Measures.contextSymbolX + (image?.size.width ?? 0) + 3)
    text.draw(in: NSRect(x: x, y: floor((bounds.height - height) / 2), width: max(0, bounds.width - x), height: height))
  }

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
    NSGraphicsContext.withoutFontSmoothing {
      if let settingsGlyph { drawSettingsTitle(beside: settingsGlyph) }
      else if steadyInk { drawSteady() }
      else if masksTitle, let words = ScreenMask.attributed(attributedTitle), let cell = cell?.copy() as? NSButtonCell {
        cell.attributedTitle = words
        cell.draw(withFrame: bounds, in: self)
      } else { super.draw(dirtyRect) }
    }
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
      self?.paint(pressing ? pressed : hovering ? hover : .clear, self?.squareCorners == true ? 0 : Measures.rowRadius)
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
private final class SettingsButtonGlyph: NSImageView {
  override func hitTest(_ point: NSPoint) -> NSView? { nil }
}

class Choice: NSPopUpButton {
  override var canBecomeKeyView: Bool { super.canBecomeKeyView || takesSettingsFocus }
  var choose: ((String) -> Void)?
  private var chevron: NSImageView?
  private var settingsTextColor: NSColor?
  var shownTitle: String?
  var settingsSwatches = [NSColor]()
  var titleWidth: CGFloat {
    let title = (shownTitle ?? selectedItem?.attributedTitle?.string ?? titleOfSelectedItem ?? "") as NSString
    return ceil(title.size(withAttributes: [.font: font ?? NSFont.systemFont(ofSize: 14)]).width)
      + CGFloat(settingsSwatches.count) * 12 + 40
  }
  var chooseItem: ((NSMenuItem) -> Void)?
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
  @objc func change() {
    guard let item = selectedItem else { return }
    if let chooseItem { chooseItem(item) }
    else { choose?(item.title) }
  }

  func useSettingsStyle(_ style: Style) {
    guard chevron == nil else { return }
    isBordered = false
    alignment = .left
    font = style.settingsRowFont
    settingsTextColor = isEnabled ? style.text : style.muted
    shownTitle = shownTitle.map(NativeStrings.text)
    for item in itemArray where item.attributedTitle == nil {
      item.attributedTitle = NSAttributedString(string: NativeStrings.text(item.title), attributes: [
        .font: style.settingsRowFont, .foregroundColor: isEnabled ? style.text : style.muted,
      ])
    }
    (cell as? NSPopUpButtonCell)?.arrowPosition = .noArrow
    paint(style.settingsControlFill, style.corner(13), style.settingsContrastEdge)
    let disclosure = ChoiceChevron()
    disclosure.image = NSImage(systemSymbolName: "chevron.up.chevron.down", accessibilityDescription: nil)?
      .withSymbolConfiguration(.init(pointSize: 9, weight: .semibold))
    disclosure.contentTintColor = style.muted.mixed(toward: style.text, amount: isEnabled ? 0.55 : 0.12)
    disclosure.setAccessibilityElement(false)
    addSubview(disclosure)
    chevron = disclosure
  }

  override func draw(_ dirtyRect: NSRect) {
    let title = shownTitle ?? (chevron != nil && selectedItem?.image == nil ? selectedItem?.attributedTitle?.string : nil)
    guard let title, let font else { super.draw(dirtyRect); return }
    let attrs: [NSAttributedString.Key: Any] = [.font: font,
      .foregroundColor: settingsTextColor ?? NSColor.labelColor]
    let height = (title as NSString).size(withAttributes: attrs).height
    var x: CGFloat = 12
    for color in settingsSwatches {
      color.setFill()
      NSBezierPath(ovalIn: NSRect(x: x, y: bounds.midY - 4, width: 8, height: 8)).fill()
      x += 12
    }
    NSGraphicsContext.saveGraphicsState()
    NSBezierPath(rect: NSRect(x: x, y: 0, width: max(0, bounds.width - x - 23), height: bounds.height)).addClip()
    NSAttributedString(string: title, attributes: attrs).draw(
      with: NSRect(x: x, y: (bounds.height - height) / 2, width: max(0, bounds.width - x - 23), height: height),
      options: [.usesLineFragmentOrigin, .truncatesLastVisibleLine])
    NSGraphicsContext.restoreGraphicsState()
  }

  override func layout() {
    super.layout()
    chevron?.frame = NSRect(x: bounds.width - 20, y: bounds.midY - 6, width: 10, height: 12)
  }
}

private final class ChoiceChevron: NSImageView {
  override func hitTest(_ point: NSPoint) -> NSView? { nil }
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
    let custom = customThemes?.first { $0.id == id } ?? environmentAppearanceThemes?.first { $0.id == id }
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
