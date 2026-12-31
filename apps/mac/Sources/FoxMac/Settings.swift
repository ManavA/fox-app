import AppKit
import FoxKit
import UserNotifications

final class SettingsSwitch: NSSwitch {
  var change: (() -> Void)?
  private let themeTrack = SettingsThemeSwitchTrack()
  var reportsAvailability = false
  func useTheme(_ style: Style, general: Bool = false) {
    let accent = general ? style.settingsControlAccent : style.accent
    themeTrack.accent = reportsAvailability ? style.panel.mixed(toward: accent, amount: 0.66) : accent
    themeTrack.thumb = general ? style.canvas : style.onAccent
    themeTrack.offColor = general ? style.panel.mixed(toward: style.text, amount: 0.5) : style.muted
    themeTrack.offThumb = general && style.dark ? style.muted : .white
    if general {
      themeTrack.background = style.panel
      themeTrack.disabledInk = style.panel.mixed(toward: style.text, amount: 0.35)
    }
    controlSize = .mini
    updateThemeTrack()
  }
  init() {
    super.init(frame: .zero)
    target = self
    action = #selector(invoke)
    addSubview(themeTrack)
    themeTrack.autoresizingMask = [.width, .height]
  }
  convenience init(
    _ label: String, on: Bool, enabled: Bool = true,
    change: @escaping (Bool) -> Void
  ) {
    self.init()
    setAccessibilityLabel(label)
    state = on ? .on : .off
    isEnabled = enabled
    self.change = { [weak self] in
      guard let self else { return }
      change(state == .on)
    }
  }
  required init?(coder: NSCoder) { fatalError() }
  override var state: NSControl.StateValue {
    didSet { updateThemeTrack() }
  }
  override var isEnabled: Bool {
    didSet { updateThemeTrack() }
  }
  override func layout() {
    super.layout()
    themeTrack.frame = bounds
  }
  private func updateThemeTrack() {
    themeTrack.isHidden = themeTrack.accent == nil
    themeTrack.on = state == .on
    themeTrack.enabled = isEnabled || reportsAvailability
    themeTrack.alphaValue = reportsAvailability || isEnabled || themeTrack.background != nil ? 1 : 0.6
    themeTrack.needsDisplay = true
  }
  @objc private func invoke() { change?() }
}

private final class SettingsThemeSwitchTrack: NSView {
  var accent: NSColor?
  var thumb: NSColor = .white
  var offColor: NSColor = .gray
  var offThumb: NSColor = .white
  var background: NSColor?
  var disabledInk: NSColor?
  var enabled = true
  var on = false
  override func hitTest(_ point: NSPoint) -> NSView? { nil }

  override func draw(_ dirtyRect: NSRect) {
    guard let accent else { return }
    if let background {
      background.setFill()
      bounds.fill()
    }
    let track = background == nil ? bounds.insetBy(dx: 0.5, dy: 0.5) : bounds.insetBy(dx: 2, dy: 2)
    let radius = track.height / 2
    (enabled ? (on ? accent : offColor) : (disabledInk ?? offColor)).setFill()
    NSBezierPath(roundedRect: track, xRadius: radius, yRadius: radius).fill()
    let diameter = track.height - 4
    (on ? thumb : offThumb).setFill()
    NSBezierPath(
      ovalIn: NSRect(
        x: on ? track.maxX - diameter - 2 : track.minX + 2, y: track.midY - diameter / 2,
        width: diameter, height: diameter)
    ).fill()
  }
}

final class Settings: Surface, NSSearchFieldDelegate {
  enum Page: String, CaseIterable {
    case general = "General"
    case appearance = "Appearance"
    case chat = "Chat"
    case agents = "Providers"
    case terminal = "Terminal"
    case keys = "Shortcuts"
    case keyboard = "Keyboard shortcuts"
    case voice = "Voice"
    case access = "Sharing & access"
    case archived = "Archived chats"
    case browser = "Browser & devices"
    case secrets = "Secrets"
    case labs = "Labs"
    case about = "About"
    #if FOX_STORE
      case permissions = "Session access"
    #else
      case permissions = "Computer control"
    #endif
    case learning = "Learning"
    case computers = "Environments"
    case tools = "Tools"
    case sourceControl = "Source control & issues"
    case threads = "Agent defaults"
    case projects = "Projects"
    #if !FOX_STORE
      case maintenance = "Maintenance"
      case scheduling = "Scheduled tasks"
      case worktrees = "Worktrees"
      case diagnostics = "Diagnostics"
      case snapshots = "Snapshots"
      case licenses = "Open-source licenses"
    #endif
  }
  var generalShortcutStatus: String?
  let generalHostAPI: (any GeneralHostAPI)?
  var generalHost = GeneralHostState()
  var generalPhoneWrite: Task<Void, Never>?
  var generalTelemetryWrite: Task<Void, Never>?
  var generalSuperAgentWrite: Task<Void, Never>?
  var generalPeerHosts: [String: GeneralTelemetryHost] = [:]
  var generalConfigTask: Task<Void, Never>?
  var generalPhoneRefresh: Task<Void, Never>?
  var generalPhoneDialog: GeneralPhoneDialog?
  var generalNavigationMenu: NSPopover?
  var page: Page = .general
  let workspace: Workspace
  let selection = Surface()
  let shortcutSearch = LiteralSearchField(centersSearchText: true)
  var keybindingsError: String?
  var keyboardHostFixtures: [KeyboardEnvironment]?
  var keyboardMutation: Task<Void, Never>?
  var keyboardEnvironment: String?
  var keyboardProject: String?
  var keyboardConfigs: [String: SettingsKeybindings] = [:]
  var keyboardLoading = false
  var keyboardWriting = false
  var keyboardNewDraft: KeyboardShortcutDraft?
  var keyboardDraft: KeyboardShortcutDraft?
  var keyboardWhenPopover: NSPopover?

  var shortcutsScroll: NSScrollView?
  private var shortcutLayoutWidth: CGFloat = 0
  var appearancePromptSample: String?
  lazy var appearanceTerminalSample = AppearanceTerminalSample()
  var appearancePreviewActive = false
  lazy var appearanceGhosttyLook = workspace.live ? GhosttyLook.local() : nil
  var themeGallerySlot: Mode = .system
  var themeQuery = ""
  var appearancePanelsOpen = true
  var appearanceInterfaceAdvanced = false
  var appearanceTypographyAdvanced = false
  var appearanceTerminalEnvironment: String?
  var appearanceTerminalProject: String?
  var appearanceTerminalHosts: [String: AppearanceTerminalSettings] = [:]
  var appearanceTerminalPolicies: [String: AppearanceTerminalPolicy] = [:]
  var appearanceTerminalFailures: [String: String] = [:]
  var appearanceTerminalCheckout: String?
  var appearanceTerminalLoad: Task<Void, Never>?
  var appearanceTerminalPending = false
  var appearanceTerminalError: String?
  var appearanceTerminalLoaded = false
  let themeSearch = LiteralSearchField(centersSearchText: true)
  let search = LiteralSearchField(centersSearchText: true)
  let navigation = OverlayScroll()
  let sidebarHead = Surface()
  let header = SettingsDragRegion()
  let title = NSTextField(labelWithString: "")
  let headerLine = Surface()
  private let generalSidebarLine = Surface()
  let navigationFade = SettingsScrollFade()
  let restore = ActionButton()
  let closeButton = ActionButton()
  var fallback: ActionButton?
  let searchHint = NSTextField(labelWithString: "/")
  let clearGeneralSearch = ActionButton()
  private lazy var searchCancelCell = (search.cell as? NSSearchFieldCell)?.cancelButtonCell
  var targetRow: String?
  private var activeResult = 0
  var scopeBar: NSView?
  var projectSettings = ProjectSettingsState()
  let sourceControl = SourceControlPageState()
  var scopeProjectID: String?
  var scopeCheckoutID: String?
  #if !FOX_STORE
    @objc private func refreshGitHub() {
      if page == .sourceControl { render() }
    }
    var remoteSetup: EngineSetup?
    var selectedAgent: String?
    var selectedAgentModel: String?
    var providerRoster: ProviderRoster?
    var toolSource: String?
    static let permissionModes = [
      ("Ask for approval", "approval-required"), ("Accept edits", "auto-accept-edits"),
      ("Automatic", "auto"),
    ]
  #endif
  var archiveLimit = 100
  var hostTask: Task<Void, Never>?
  var hostGeneration = 0
  var advancedExpanded = false
  var composerAdvancedExpanded = false
  static let mainPages = navGroups.filter { !$0.advanced }.flatMap(\.pages)
  static let advancedPages = navGroups.filter(\.advanced).flatMap(\.pages)
  #if FOX_STORE
    static let pages = mainPages + advancedPages
  #else
    static let pages = mainPages + advancedPages + [.diagnostics, .licenses]
  #endif
  var visiblePages: [Page] {
    if search.stringValue.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
      return Self.mainPages + (advancedExpanded ? Self.advancedPages : [])
    }
    return searchResults.map(\.page).reduce(into: []) {
      if !$0.contains($1) { $0.append($1) }
    }
  }
  private var searchResults: [SearchResult] {
    let previous = NativeStrings.choice
    if [.general, .chat].contains(page) { NativeStrings.choice = workspace.p.language }
    defer { NativeStrings.choice = previous }
    return Self.searchResults(search.stringValue, keybindings: workspace.sharedKeybindings,
      localized: [.general, .chat].contains(page))
  }

  @objc func openSearchResult() {
    if searchResults.indices.contains(activeResult) {
      let match = searchResults[activeResult]
      select(match.page, target: match.row)
    }
  }
  @objc private func projectNavigationChanged() {
    updateNavigationFade()
  }

  private func updateNavigationFade() {
    navigationFade.isHidden = navigation.contentView.bounds.maxY >= selection.frame.height - 24
  }

  func select(_ item: Page, target: String? = nil) {
    if item != .sourceControl { sourceControl.trackerDrafts.removeAll() }
    if page == .keyboard, item != .keyboard {
      keyboardDraft = nil
      keyboardNewDraft = nil
      keyboardWhenPopover?.close()
    }
    page = item
    if item == .appearance {
      if ["Panel animations", "Environment identification"].contains(target ?? "") {
        appearanceInterfaceAdvanced = true
      }
      if ["Separate fonts", "Font smoothing", "Prompt font", "Code font", "Terminal font"].contains(target ?? "") {
        appearanceTypographyAdvanced = true
      }
      if ["Prompt font", "Code font", "Terminal font"].contains(target ?? ""), workspace.p.separateFonts != true {
        change { $0.separateFonts = true }
      }
      if workspace.live { refreshAppearanceTerminalHosts() }
    } else {
      appearanceTerminalLoad?.cancel()
      appearanceTerminalLoad = nil
    }
    if item == .sourceControl {
      sourceControl.position = 0
      if ["Follow pull request templates", "Source control writer model"].contains(target ?? "") {
        sourceControl.advanced = true
      }
    }
    if item != .general { stopGeneralObservers() }
    if item == .projects && workspace.live { loadProjectSettings() }
    targetRow = target
    if Self.advancedPages.contains(item) { advancedExpanded = true }
    if target == nil { search.stringValue = "" }
    render()
  }
  func stopGeneralObservers() {
    generalNavigationMenu?.close()
    generalNavigationMenu = nil
    generalConfigTask?.cancel()
    generalConfigTask = nil
    generalPhoneRefresh?.cancel()
    generalPhoneRefresh = nil
  }

  func revealSearchTarget(in rows: SettingsRows) {
    guard let targetRow, rows.reveal(targetRow) else { return }
    self.targetRow = nil
  }
  private var handlesEscape: Bool {
    guard let text = window?.firstResponder as? NSTextView else { return true }
    return text.isFieldEditor && text.delegate === search && search.stringValue.isEmpty && !text.hasMarkedText()
  }

  override func performKeyEquivalent(with event: NSEvent) -> Bool {
    guard window?.attachedSheet == nil else { return super.performKeyEquivalent(with: event) }
    if event.type == .keyDown, event.keyCode == 53, handlesEscape {
      if !super.performKeyEquivalent(with: event) { cancelOperation(nil) }
      return true
    }
    let mods = event.modifierFlags.intersection([.command, .control, .option, .shift])
    let key = event.charactersIgnoringModifiers?.lowercased()
    if (mods == .command && key == "f")
      || (event.characters == "/" && mods.subtracting(.shift).isEmpty
        && !(window?.firstResponder is NSTextView))
    {
      window?.makeFirstResponder(search)
      search.selectText(nil)
      return true
    }
    return super.performKeyEquivalent(with: event)
  }
  func control(_ control: NSControl, textView: NSTextView, doCommandBy selector: Selector) -> Bool {
    guard control === search else { return false }
    switch selector {
    case #selector(moveDown(_:)):
      activeResult = min(activeResult + 1, max(0, searchResults.count - 1))
    case #selector(moveUp(_:)):
      activeResult = max(0, activeResult - 1)
    case #selector(insertNewline(_:)):
      openSearchResult()
      return true
    case #selector(cancelOperation(_:)):
      guard !search.stringValue.isEmpty else { return false }
      search.stringValue = ""
      activeResult = 0
    default: return false
    }
    renderSelection()
    return true
  }
  func controlTextDidChange(_ notification: Notification) {
    if notification.object as? NSSearchField === shortcutSearch { filterShortcuts() }
    if notification.object as? NSSearchField === themeSearch {
      themeQuery = themeSearch.stringValue
      if let gallery = themeGallery(),
        let rows = subviews.compactMap({ $0 as? SettingsRows }).first
      {
        filterAppearanceThemes(in: rows, gallery: gallery)
      }
    }
    if notification.object as? NSSearchField === search {
      activeResult = 0
      renderSelection()
    }
  }
  var idealSize: NSSize { SettingsWindow.initialSize }
  init(_ workspace: Workspace, generalHostAPI: (any GeneralHostAPI)? = nil) {
    self.workspace = workspace
    self.generalHostAPI = generalHostAPI
    super.init(frame: .zero)
    search.placeholderString = "Search"
    search.setAccessibilityLabel("Search Settings")
    search.delegate = self
    search.target = self
    search.action = #selector(openSearchResult)
    search.sendsSearchStringImmediately = false
    search.sendsWholeSearchString = true
    navigation.drawsBackground = false
    navigation.hasVerticalScroller = true
    navigation.autohidesScrollers = true
    navigation.documentView = selection
    navigation.contentView.postsBoundsChangedNotifications = true
    NotificationCenter.default.addObserver(self, selector: #selector(projectNavigationChanged),
      name: NSView.boundsDidChangeNotification, object: navigation.contentView)
    #if !FOX_STORE
      NotificationCenter.default.addObserver(
        self, selector: #selector(refreshGitHub), name: .nativeGitHubStatusNeedsRefresh, object: nil
      )
    #endif
    NotificationCenter.default.addObserver(self, selector: #selector(refreshSourceOnActivation),
      name: NSApplication.didBecomeActiveNotification, object: nil)
    NotificationCenter.default.addObserver(self, selector: #selector(refreshSourceOnActivation),
      name: NSWindow.didBecomeKeyNotification, object: nil)
    shortcutSearch.placeholderString = NativeStrings.text("Search keybindings")
    shortcutSearch.setAccessibilityLabel(NativeStrings.text("Search keybindings"))
    shortcutSearch.delegate = self
    render()
  }
  @objc private func refreshSourceOnActivation(_ notification: Notification) {
    if let activeWindow = notification.object as? NSWindow, activeWindow !== window { return }
    guard !sourceControl.inlineSaving, page == .sourceControl, window?.isVisible == true, window?.attachedSheet == nil,
      let rows = subviews.compactMap({ $0 as? SettingsRows }).first, !rows.isHidden else { return }
    reloadSourceControl(rows.contentView.bounds.minY)
  }
  required init?(coder: NSCoder) { fatalError() }
  override func viewDidMoveToWindow() {
    super.viewDidMoveToWindow()
    window?.tintTitleBar(workspace.s.canvas)
    window?.title = NativeStrings.text(page.rawValue)
    if window == nil { endAppearancePreview() }
  }
  override func cancelOperation(_ sender: Any?) {
    if endAppearancePreview() { return }
    if page == .keyboard, !keyboardWriting, keyboardDraft != nil || keyboardNewDraft != nil {
      if keyboardDraft != nil { keyboardDraft = nil } else { keyboardNewDraft = nil }
      filterShortcuts()
      return
    }
    if window?.attachedSheet == nil { window?.close() }
  }
  func change(_ mutation: (inout Preferences) -> Void) {
    endAppearancePreview()
    let position = subviews.compactMap { $0 as? SettingsRows }.first?.contentView.bounds.origin
    let shortcutPosition = page == .keyboard ? shortcutsScroll?.contentView.bounds.origin : nil
    var p = workspace.p
    mutation(&p)
    let old = workspace.p
    #if FOX_STORE
      if [.chat, .keyboard].contains(page) { workspace.applySettings(p, refreshSettings: false) }
      else { workspace.apply(p, refreshSettings: false) }
    #else
      workspace.applySettings(p, refreshSettings: false)
    #endif
    if old.diffLayout != p.diffLayout {
      workspace.inspector?.setSideBySide(p.diffLayout == .split, save: false)
    }
    if old.diffIgnoreWhitespace != p.diffIgnoreWhitespace {
      workspace.inspector?.refreshDiffWhitespace()
    }
    if let owner = workspace.owner {
      workspace.commands = owner.catalog()
      if old.hostRequestNotificationsEnabled != p.hostRequestNotificationsEnabled {
        owner.root.connectJoinNotices.preferenceChanged()
      }
      if workspace.live {
        for child in owner.children {
          #if FOX_STORE
            if [.chat, .keyboard].contains(page) { child.workspace.applySettings(p) }
            else { child.workspace.apply(p) }
          #else
            child.workspace.applySettings(p)
          #endif
          if old.diffLayout != p.diffLayout {
            child.workspace.inspector?.setSideBySide(p.diffLayout == .split, save: false)
          }
          if old.diffIgnoreWhitespace != p.diffIgnoreWhitespace {
            child.workspace.inspector?.refreshDiffWhitespace()
          }
          child.workspace.commands = child.catalog()
        }
        (owner.children.first { $0.main.isKeyWindow } ?? owner).installMenus()
        if old.quick != p.quick { owner.root.quick.configure(owner.root, enabled: p.quick == true) }
        if old.attentionPanelEnabled != p.attentionPanelEnabled {
          _ = owner.root.attention.setShortcut(p.attentionPanelEnabled == false ? nil : p.attentionPanelShortcut)
        } else if old.attentionPanelShortcut != p.attentionPanelShortcut {
          _ = owner.root.attention.setShortcut(p.attentionPanelShortcut)
        }
        if old.telemetryTier != p.telemetryTier || old.telemetryTierUpdatedAt != p.telemetryTierUpdatedAt {
          owner.root.updateDeviceTelemetry()
        }
        owner.root.attention.refresh()
      }
    }
    render()
    if let position, position.y > 0,
      let rows = subviews.compactMap({ $0 as? SettingsRows }).first
    {
      layoutSubtreeIfNeeded()
      rows.contentView.scroll(to: position)
      rows.reflectScrolledClipView(rows.contentView)
    }
    if let shortcutPosition, let shortcutsScroll {
      layoutSubtreeIfNeeded()
      shortcutsScroll.contentView.scroll(to: shortcutPosition)
      shortcutsScroll.reflectScrolledClipView(shortcutsScroll.contentView)
    }
  }
  func renderSelection() {
    if page != .appearance { endAppearancePreview() }
    let priorLanguage = NativeStrings.choice
    if [.general, .chat].contains(page) { NativeStrings.choice = workspace.p.language }
    defer { NativeStrings.choice = priorLanguage }
    let s = workspace.s
    let compact = [.general, .appearance, .chat, .keyboard, .projects, .sourceControl].contains(page)
    let searching = !search.stringValue.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    search.isHidden = false
    searchHint.isHidden = page == .general && searching
    clearGeneralSearch.isHidden = page != .general || !searching
    selection.subviews = []
    selection.paint(s.sidebar)
    selection.setAccessibilityLabel("Settings sections")
    let width = navigationWidth
    var y: CGFloat = page == .chat ? 1 : compact ? 0 : 3
    var selectedButton: NSView?
    func addItem(
      _ title: String, icon: String, selected: Bool, subtitle: String? = nil,
      action: @escaping () -> Void
    ) {
      let title = [.general, .chat].contains(page) ? NativeStrings.text(title) : title
      let button = SettingsSidebarButton(title: "", target: nil, action: nil)
      button.isBordered = false
      button.target = button
      button.action = #selector(ActionButton.invoke)
      button.run = action
      button.setAccessibilityLabel([title, subtitle].compactMap { $0 }.joined(separator: ", "))
      button.setAccessibilitySelected(selected)
      if selected { selectedButton = button }
      let selectedFill = compact && s.dark ? s.sidebar.mixed(toward: s.text, amount: 0.035) : s.raised
      let fill = selected ? selectedFill : NSColor.clear
      let radius: CGFloat = compact ? 8 : 6
      button.paint(fill, radius)
      button.interaction = { [weak button] hover, pressed in
        button?.paint(selected || pressed ? selectedFill : hover ? s.hover : .clear, radius)
      }
      let image = NSImageView()
      image.image = NSImage(systemSymbolName: icon, accessibilityDescription: nil)
      image.contentTintColor = selected ? s.text : s.muted
      image.setAccessibilityElement(false)
      let selectedWeight: NSFont.Weight = [.sourceControl, .keyboard].contains(page) ? .regular : compact ? .medium : .semibold
      let label = s.label(title, -1, selected ? s.text : s.muted, selected ? selectedWeight : .regular)
      label.lineBreakMode = .byTruncatingTail
      label.setAccessibilityElement(false)
      button.put(image, 10, subtitle == nil ? 8 : 12, 16, 16)
      button.put(label, 34, subtitle == nil ? 6 : 4, width - 54, 20)
      if let subtitle {
        let detail = s.label(subtitle, -3, s.muted)
        detail.setAccessibilityElement(false)
        button.put(detail, 34, 23, width - 54, 16)
      }
      let height: CGFloat = subtitle == nil ? 36 : 44
      selection.put(button, 8, y, width - 16, height - ([.projects, .sourceControl].contains(page) ? 4 : 6))
      y += height
    }

    if search.stringValue.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
      for group in Self.navGroups {
        if group.advanced {
          addItem(
            "Advanced", icon: advancedExpanded ? "chevron.down" : "chevron.right",
            selected: false
          ) { [weak self] in
            guard let self else { return }
            advancedExpanded.toggle()
            renderSelection()
          }
          if !advancedExpanded { continue }
        } else if let heading = group.heading {
          selection.put(s.label([.general, .chat].contains(page) ? NativeStrings.text(heading) : heading, -3, s.muted, .medium), 16, y + 2, width - 32, 19)
          y += [.general, .chat, .keyboard, .projects, .sourceControl].contains(page) ? 21 : 23
        }
        for item in group.pages where pageIsAvailable(item) {
          addItem(item.rawValue, icon: item.icon, selected: item == page.sidebarPage) {
            [weak self] in self?.select(item)
          }
        }
        y += [.general, .chat].contains(page) && group.heading == "Projects & environments" ? 10 : 12
      }
    } else if searchResults.isEmpty {
      let empty = s.label([.general, .chat].contains(page) ? NativeStrings.text("No settings found") : "No matching settings", -2, s.muted)
      if page == .general { empty.alignment = .center }
      selection.put(empty, 16, y + (page == .general ? 12 : 0), width - 32, 24)
    } else {
      for (index, item) in searchResults.enumerated() {
        addItem(
          item.title, icon: item.page.icon, selected: index == activeResult,
          subtitle: item.row == nil ? nil : item.page.rawValue
        ) { [weak self] in
          self?.select(item.page, target: item.row)
        }
      }
    }
    selection.frame.size = NSSize(width: width, height: max(navigation.contentSize.height, y + 24))
    if ([.appearance, .chat].contains(page) || (page == .keyboard && !advancedExpanded)) && !searching {
      navigation.contentView.scroll(to: .zero)
      navigation.reflectScrolledClipView(navigation.contentView)
    } else if let selectedButton {
      selection.scrollToVisible(selectedButton.frame.insetBy(dx: 0, dy: -28))
    }
    updateNavigationFade()
  }
  func render() {
    let priorLanguage = NativeStrings.choice
    if [.general, .chat].contains(page) { NativeStrings.choice = workspace.p.language }
    defer { NativeStrings.choice = priorLanguage }
    shortcutsScroll = nil
    shortcutLayoutWidth = 0
    hostTask?.cancel()
    hostGeneration += 1
    sourceControl.inheritancePopover?.close()
    sourceControl.inheritancePopover = nil
    sourceControl.redraw = nil
    scopeBar = nil
    #if !FOX_STORE
      providerRoster = nil
    #endif
    subviews = []
    let s = workspace.s
    let p = workspace.p
    appearance = workspace.appearance
    paint(s.canvas)
    window?.tintTitleBar(s.canvas)
    renderSelection()
    navigation.paint(s.sidebar)
    navigation.drawsBackground = page == .projects || page == .sourceControl
    navigation.backgroundColor = s.sidebar
    addSubview(navigation)
    navigationFade.show(s.sidebar, solid: .bottom)
    addSubview(navigationFade)
    window?.title = NativeStrings.text(page.rawValue)
    title.font = s.font(0, .semibold)
    title.textColor = s.text
    let breadcrumb = NSMutableAttributedString(string: NativeStrings.text("Settings") + " / ", attributes: [
      .font: s.font(-1, page == .keyboard ? .regular : .medium), .foregroundColor: s.muted,
    ])
    breadcrumb.append(NSAttributedString(string: NativeStrings.text(page.rawValue), attributes: [
      .font: s.font(-1, [.sourceControl, .keyboard].contains(page) ? .regular : .medium), .foregroundColor: s.text,
    ]))
    if let space = breadcrumb.string.range(of: " / ") {
      breadcrumb.addAttribute(.kern, value: [.chat, .keyboard].contains(page) ? 5 : page == .sourceControl ? 5.5 : 2.5, range: NSRange(space, in: breadcrumb.string))
    }
    let line = NSMutableParagraphStyle()
    line.lineBreakMode = .byTruncatingTail
    breadcrumb.addAttribute(.paragraphStyle, value: line, range: NSRange(location: 0, length: breadcrumb.length))
    title.attributedStringValue = breadcrumb
    headerLine.paint(page == .keyboard ? s.windowLine : s.line)
    let cancelCell = searchCancelCell
    (search.cell as? NSSearchFieldCell)?.cancelButtonCell = page == .general ? nil : cancelCell
    search.placeholderString = [.general, .chat].contains(page) ? NativeStrings.text("Search") : "Search"
    search.setAccessibilityLabel([.general, .chat].contains(page) ? NativeStrings.text("Search Settings") : "Search Settings")
    search.isBezeled = ![.general, .appearance, .chat, .keyboard, .projects, .sourceControl].contains(page)
    search.drawsBackground = ![.general, .chat, .projects].contains(page)
    navigation.automaticallyAdjustsContentInsets = false
    navigation.contentInsets = NSEdgeInsets()
    search.focusRingType = page == .general ? .none : .default
    restore.title = NativeStrings.text("Restore device defaults")
    restore.image = NSImage(
      systemSymbolName: "arrow.counterclockwise", accessibilityDescription: nil)
    restore.imagePosition = .imageLeading
    restore.isBordered = false
    restore.target = restore
    restore.action = #selector(ActionButton.invoke)
    restore.run = { [weak self] in self?.confirmRestoreDeviceDefaults() }
    restore.isEnabled = !changedDeviceSettings.isEmpty
    restore.isHidden = page != .general
    closeButton.image = NSImage(systemSymbolName: "xmark", accessibilityDescription: nil)
    closeButton.contentTintColor = s.muted
    closeButton.isBordered = false
    closeButton.setAccessibilityLabel([.general, .chat].contains(page) ? NativeStrings.text("Close Settings") : "Close Settings")
    closeButton.target = closeButton
    closeButton.action = #selector(ActionButton.invoke)
    closeButton.run = { [weak self] in self?.window?.close() }
    addSubview(header)
    header.subviews = [title, restore, closeButton]
    addSubview(headerLine)

    let nativeRows = SettingsRows(s, general: [.general, .appearance, .chat].contains(page),
      appearancePage: page == .appearance, chatPage: page == .chat)
    switch page {
    case .access, .archived, .about, .voice, .browser, .secrets, .labs, .keyboard, .projects, .sourceControl:
      break
    #if !FOX_STORE
      case .agents, .maintenance, .learning, .computers, .tools, .scheduling, .worktrees,
        .diagnostics, .threads, .snapshots, .licenses, .permissions:
        break
    #endif
    default:
      addSubview(nativeRows)
    }
    func row(_ name: String, _ control: NSView) {
      let icons = [
        "Needs you": "bell", "Chat width": "text.alignleft",
        "Done": "checkmark.circle",
        "Failed": "exclamationmark.circle",
        "Reopen tabs and panes": "macwindow.on.rectangle", "Send message with": "return",
        "Theme": "paintpalette", "Mode": "circle.lefthalf.filled",
        "Text size": "textformat.size", "Terminal colors": "terminal",
        "Terminal font": "textformat", "Terminal font size": "textformat.size",
        "Terminal prefix key": "command", "Quick Entry (⌃⌥⌘Space)": "bolt",
        "Language": "globe",
        "Default permissions": "lock.shield", "Agent": "person.crop.circle",
        "Model": "cpu", "Option as Meta": "option",
      ]
      let states = [
        "Reopen tabs and panes": "Restore your workspace when Fox starts.",
        "Send message with": "Shift-Return adds a new line.",
        "Default permissions": "Used when a new chat starts.",
        "Terminal prefix key":
          "Press the prefix in a terminal, then press a command key. Pause to see the keys.",
      ]
      nativeRows.item(
        NativeStrings.text(name), states[name] ?? "", icon: icons[name] ?? "keyboard",
        controls: [control])
    }
    func note(_ text: String) { nativeRows.text(text) }
    switch page {
    case .general:
      generalSettings(nativeRows)
    case .appearance:
      showAppearanceCards(nativeRows)
      appearanceSettings(nativeRows)
    case .chat:
      composerSettings(nativeRows)
    case .agents:
      #if !FOX_STORE
        showAgents()
      #else
        nativeRows.section("Providers")
        for provider in workspace.providers {
          nativeRows.item(
            provider.title, provider.status?.capitalized ?? "Unknown",
            image: provider.icon(s), details: provider.models.map(\.name))
        }
        if workspace.providers.isEmpty {
          note("No agents reported. Check the connection and server settings.")
        }
      #endif
    case .terminal:
      terminalTypography(row: row)
      row(
        "Prefix key",
        Choice("Prefix key", ["Off", "⌃B"], p.terminalPrefix == true ? "⌃B" : "Off") {
          [weak self] value in
          self?.change { $0.keyboardTerminalPrefix = value == "⌃B" ? .controlB : .off }
        })
      row(
        "Option as Meta",
        SettingsSwitch("Option as Meta", on: p.optionMeta == true) {
          [weak self] value in
          self?.change { $0.optionMeta = value }
        })
      note(
        "⌘F searches history. ⇧⌘C starts copy mode. Enable ⌃B for pane shortcuts. Press it twice to send it to the shell."
      )
    case .keys:
      showShortcuts(row: row)
    case .keyboard:
      let scroll = OverlayScroll()
      scroll.documentView = Surface()
      scroll.drawsBackground = false
      scroll.hasVerticalScroller = true
      shortcutsScroll = scroll
      addSubview(scroll)
      generalSidebarLine.paint(s.windowLine)
      addSubview(generalSidebarLine)
      configureKeyboardSearch()
      loadSharedKeybindings()
    #if !FOX_STORE
      case .maintenance, .learning, .computers, .tools, .scheduling, .worktrees, .diagnostics:
        showHostPage()
      case .threads, .snapshots, .licenses:
        showAdditionalPage()
    #endif
    #if FOX_STORE
      case .threads, .learning, .computers, .tools:
        nativeRows.section(page.rawValue)
        if let base = workspace.owner?.destination?.base {
          let url = scopedProjectSettingsURL(base: base, route: page.route)
          nativeRows.item(page.rawValue, controls: [nativeRows.action("Open in Fox", for: page.rawValue) {
            NSWorkspace.shared.open(url)
          }])
        } else {
          nativeRows.text("Connect to your Fox environment first.")
        }
    #endif
    case .sourceControl:
      showSourceControl(SettingsRows(s, general: true, sourcePage: true))
    case .projects:
      showProjectSettings()
    case .voice, .browser, .secrets, .labs, .access, .archived:
      showCommonFeaturePage()
    case .about:
      #if FOX_STORE
        showStoreAbout()
      #else
        showHostPage()
      #endif
    case .permissions:
      #if !FOX_STORE
        showPermissions()
      #else
        let scopes = workspace.permissions.sorted()
        if scopes.isEmpty {
          note(
            workspace.connected
              ? "The server reported no access scopes." : "Reconnect to see session permissions.")
        } else {
          nativeRows.section("Granted by this server for the current session")
          for scope in scopes { nativeRows.item(scope, icon: "lock.shield") }
        }
      #endif
    }
    sidebarHead.paint(s.sidebar)
    addSubview(sidebarHead)
    addSubview(search)
    searchHint.textColor = s.muted
    searchHint.alignment = .center
    searchHint.font = s.font(-3)
    searchHint.paint(page == .chat ? s.sidebar.mixed(toward: s.text, amount: 0.08) : s.sidebarSelected, 4)
    addSubview(searchHint)
    if [.general, .chat, .appearance, .projects, .sourceControl].contains(page) {
      generalSidebarLine.paint(([.general, .chat].contains(page) ? s.windowLine : s.line).withAlphaComponent(0.6))
      addSubview(generalSidebarLine)
    }
    if page == .general {
      clearGeneralSearch.isBordered = false
      clearGeneralSearch.image = NSImage(systemSymbolName: "xmark", accessibilityDescription: nil)
      clearGeneralSearch.imagePosition = .imageOnly
      clearGeneralSearch.contentTintColor = s.muted
      clearGeneralSearch.setAccessibilityLabel(NativeStrings.text("Clear settings search"))
      clearGeneralSearch.target = clearGeneralSearch
      clearGeneralSearch.action = #selector(ActionButton.invoke)
      clearGeneralSearch.run = { [weak self] in
        guard let self else { return }
        search.stringValue = ""
        activeResult = 0
        renderSelection()
        window?.makeFirstResponder(search)
      }
      addSubview(clearGeneralSearch)
    }
    #if !FOX_STORE
      configureFallback()
    #endif
    configureSettingsScope()
    window?.recalculateKeyViewLoop()
    needsLayout = true
  }
  private func chatWidth(row: (String, NSView) -> Void) {
    row(
      "Chat width",
      Choice(
        "Chat width", ChatWidth.allCases.map(\.title),
        (workspace.p.chatWidth ?? (workspace.p.wide == false ? .comfortable : .wide)).title
      ) { [weak self] value in
        guard let width = ChatWidth.allCases.first(where: { $0.title == value }) else { return }
        self?.change { $0.chatWidth = width }
      })
  }

  func requestBackgroundAlerts() {
    guard workspace.live, Bundle.main.bundleURL.pathExtension == "app" else { return }
    Task {
      _ = try? await UNUserNotificationCenter.current().requestAuthorization(
        options: [.alert, .badge, .sound])
    }
  }

  func showThreadDefaults(row: (String, NSView) -> Void, note: (String) -> Void) {
    let catalog = workspace.providers.filter { !$0.models.isEmpty }
    let selected = workspace.defaultModel
    let provider = catalog.first { $0.instanceId == selected?.instanceId }
    #if FOX_STORE
      let agentTitles = catalog.map(\.instanceId)
      let modelTitles = provider?.models.map(\.slug) ?? []
    #else
      let agentTitles = distinctDisplayNames(catalog.map(\.settingsName))
      let modelTitles = distinctDisplayNames(provider?.models.map(\.settingsName) ?? [])
    #endif
    let agentIndex = catalog.firstIndex { $0.instanceId == selected?.instanceId }
    let modelIndex = provider?.models.firstIndex { $0.slug == selected?.model }
    let picker = Choice("Default agent", agentTitles, agentIndex.map { agentTitles[$0] } ?? "") {
      [weak self] label in
      guard let index = agentTitles.firstIndex(of: label) else { return }
      let agent = catalog[index]
      self?.change {
        $0.agent = agent.instanceId
        #if FOX_STORE
          $0.model = agent.models.first?.slug ?? ""
        #else
          $0.model = $0.agentModels?[agent.instanceId] ?? agent.models.first?.slug ?? ""
        #endif
      }
    }
    for (item, agent) in zip(picker.itemArray, catalog) { item.image = agent.icon(workspace.s) }
    row("Default agent", picker)
    let modelPicker = Choice("Default model", modelTitles, modelIndex.map { modelTitles[$0] } ?? "")
    {
      [weak self] label in
      guard let index = modelTitles.firstIndex(of: label), let model = provider?.models[index]
      else { return }
      self?.change {
        $0.model = model.slug
        #if !FOX_STORE
          $0.agentModels = ($0.agentModels ?? [:]).merging([$0.agent: model.slug]) { _, new in new
          }
        #endif
      }
    }
    if let provider {
      for (item, model) in zip(modelPicker.itemArray, provider.models) {
        item.image = provider.icon(workspace.s, model: model.slug)
      }
    }
    row("Default model", modelPicker)
    #if FOX_STORE
      let empty = "No providers available."
    #else
      let empty = "No agents available. Check the environment connection."
    #endif
    note(
      catalog.isEmpty
        ? empty
        : "These defaults apply to new chats. Change the model for an existing chat in its composer."
    )
  }
  private func terminalTypography(row: (String, NSView) -> Void) {
    let p = workspace.p
    let mono = NSFontManager.shared.availableFontNames(with: .fixedPitchFontMask) ?? []
    let families = mono.compactMap { NSFont(name: $0, size: 14)?.familyName }
    let selected = p.terminalFont ?? "Menlo"
    let fonts = Set(families + ["Menlo", selected]).sorted {
      $0.localizedStandardCompare($1) == .orderedAscending
    }
    let size = p.terminalFontSize ?? 14
    row(
      "Monospace font",
      Choice("Monospace font", fonts, selected) {
        [weak self] font in self?.change { $0.terminalFont = font }
      })
    row(
      "Monospace font size",
      Choice("Monospace font size", (9...32).map(String.init), String(size)) {
        [weak self] size in self?.change { $0.terminalFontSize = Int(size) }
      })
  }

  private func showShortcuts(row: (String, NSView) -> Void) {
    row(
      "Quick Entry (⌃⌥⌘Space)",
      Choice("Global shortcut", ["Off", "Quick Entry"], workspace.p.quick == true ? "Quick Entry" : "Off") {
        [weak self] in
        let on = $0 == "Quick Entry"
        self?.change { $0.quick = on }
      })
    let list = OverlayScroll()
    list.documentView = Surface()
    list.drawsBackground = false
    list.hasVerticalScroller = true
    shortcutsScroll = list
    addSubview(shortcutSearch)
    addSubview(list)
    filterShortcuts()
  }

  func filterShortcuts() {
    guard let list = shortcutsScroll, let doc = list.documentView as? Surface else { return }
    if page == .keyboard {
      renderKeyboardPage(in: list, document: doc)
      return
    }
    let query = shortcutSearch.stringValue.split(whereSeparator: \.isWhitespace)
    let s = workspace.s
    let matching = workspace.commands.filter { command in
      guard !command.key.isEmpty || page == .keys else { return false }
      let index =
        NativeStrings.text(command.title) + " " + command.shortcut + " "
        + NativeStrings.text(shortcutGroup(command))
      return query.allSatisfy { index.localizedStandardContains(String($0)) }
    }
    doc.subviews = []
    var y: CGFloat = 0
    let width = max(280, list.contentSize.width)
    shortcutLayoutWidth = list.contentSize.width
    let keysX = width - 267
    let contextX = width - 152
    for (title, x, columnWidth) in [
      ("Command", CGFloat(8), keysX - 15), ("Keys", keysX, 109),
      ("Context", contextX, 107),
    ] {
      doc.put(s.label(title, -2, s.muted, .semibold), x, 1, columnWidth, 24)
    }
    y = 27
    for command in matching {
      let separator = Surface()
      separator.paint(s.line.withAlphaComponent(0.23))
      doc.put(separator, 8, y, width - 16, 1)
      let title = NativeStrings.text(command.title)
      let name = s.label(title, -2)
      name.toolTip = title
      name.lineBreakMode = .byTruncatingTail
      doc.put(name, 8, y + 4, keysX - 15, 23)

      let button = ShortcutButton()
      button.title = command.shortcut.isEmpty ? "Record…" : command.shortcut
      button.toolTip = button.title
      button.setAccessibilityLabel("Record shortcut for " + title)
      button.bezelStyle = .rounded
      button.font = s.font(-2, .medium)
      button.record = { [weak self] in self?.assign($0, to: command) ?? false }
      doc.put(button, keysX - 4, y + 3, 110, 25)

      let context = s.label(NativeStrings.text(shortcutGroup(command)), -3, s.muted)
      doc.put(context, contextX, y + 4, 105, 23)
      let reset = s.button("", "arrow.counterclockwise") { [weak self] in
        _ = self?.assign(nil, to: command)
      }
      reset.toolTip = "Reset shortcut for " + title
      reset.setAccessibilityLabel(reset.toolTip)
      reset.isEnabled = workspace.p.shortcuts?[command.title] != nil
      doc.put(reset, width - 35, y + 3, 24, 24)
      y += 31
    }
    if matching.isEmpty {
      doc.put(
        s.label(NativeStrings.text("No matching shortcuts"), -2, s.muted), 8, y, width - 16, 26)
      y += 32
    }
    doc.frame.size = NSSize(width: width, height: y)
    list.contentView.scroll(to: .zero)
  }

  private func shortcutGroup(_ command: Command) -> String {
    if command.group == "Terminal" || command.title.localizedStandardContains("Terminal") {
      return "Terminal"
    }
    if ["Tab", "Pane"].contains(command.group) || command.title.localizedStandardContains("Tab") {
      return "Tabs and panes"
    }
    return command.group == "Chat" ? "Chat" : "Window"
  }
  private var navigationWidth: CGFloat {
    min(Self.sidebarWidth, max(150, floor(bounds.width * 0.30)))
  }

  override func layout() {
    super.layout()
    let w = bounds.width
    let sidebar = navigationWidth
    if selection.frame.width != sidebar { renderSelection() }
    let top: CGFloat = 48
    put(sidebarHead, 0, 0, sidebar, top)
    put(search, 12, page == .chat ? 15 : 13, sidebar - 50, 26)
    put(searchHint, sidebar - 31, 16, 20, 20)
    if page == .general { put(clearGeneralSearch, sidebar - 31, 16, 20, 20) }
    put(navigation, 0, top, sidebar, bounds.height - top)
    put(navigationFade, 0, bounds.height - 28, sidebar, 28)
    put(header, sidebar, 0, w - sidebar, top)
    let compact = w - sidebar < 460
    restore.image = workspace.s.symbol("arrow.counterclockwise")
    restore.imagePosition = compact ? .imageOnly : .noImage
    let restoreWidth: CGFloat = compact ? 28 : 171
    let restoreX = w - sidebar - 44 - restoreWidth
    let titleEnd = page != .general ? w - sidebar - 44 : restoreX - 8
    header.put(title, 20, 15, max(0, titleEnd - 20), 27)
    header.put(restore, restoreX, 10, restoreWidth, 27)
    header.put(closeButton, w - sidebar - 36, 10, 27, 27)
    put(headerLine, sidebar, top - 1, w - sidebar, 1)
    selection.frame.size.height = max(navigation.contentSize.height, selection.frame.height)
    updateNavigationFade()
    if page == .keyboard, let scroll = shortcutsScroll {
      put(scroll, sidebar, top, w - sidebar, bounds.height - top)
      put(generalSidebarLine, sidebar - 0.5, 0, 0.5, bounds.height)
      if shortcutLayoutWidth != scroll.contentSize.width {
        shortcutLayoutWidth = scroll.contentSize.width
        filterShortcuts()
      }
      return
    }
    if let rows = subviews.compactMap({ $0 as? SettingsRows }).first {
      if [.general, .appearance, .chat, .projects, .sourceControl].contains(page) {
        put(rows, sidebar, top, w - sidebar, bounds.height - top)
        put(generalSidebarLine, sidebar - 0.5, 0, 0.5, bounds.height)
        revealSearchTarget(in: rows)
        return
      }
      let width = min(780, max(0, w - sidebar - 38))
      let x = sidebar + floor((w - sidebar - width) / 2)
      #if FOX_STORE
        let bottom = bounds.height
      #else
        let bottom = layoutFallback(sidebar: sidebar)
      #endif
      let rowsTop: CGFloat = scopeBar == nil ? 68 : 109
      (scopeBar as? SettingsScopeStack)?.fit(width - 36)
      if let scopeBar { put(scopeBar, x + 21, 62, width - 36, 33) }
      if let shortcutsScroll {
        let controlsHeight: CGFloat = 68
        put(rows, x, rowsTop, width, controlsHeight)
        let y = rowsTop + 4 + controlsHeight
        put(shortcutSearch, x + 7, y, width - 14, 28)
        put(shortcutsScroll, x + 7, y + 33, width - 14, bottom - y - 39)
        shortcutsScroll.tile()
        if shortcutLayoutWidth != shortcutsScroll.contentSize.width { filterShortcuts() }
      } else {
        #if !FOX_STORE
          if let providerRoster {
            let rosterWidth = min(220, width * 0.30)
            put(providerRoster, x + 6, rowsTop + 4, rosterWidth, bottom - rowsTop - 11)
            put(rows, x + rosterWidth + 12, rowsTop, width - rosterWidth - 12, bottom - rowsTop - 7)
          } else {
            put(rows, x, rowsTop, width, bottom - rowsTop - 7)
          }
        #else
          put(rows, x, rowsTop, width, bottom - rowsTop - 7)
        #endif
      }
      revealSearchTarget(in: rows)
      return
    }
  }
}

private final class SettingsSidebarButton: ActionButton {
  override func hitTest(_ point: NSPoint) -> NSView? {
    super.hitTest(point) == nil ? nil : self
  }
}
