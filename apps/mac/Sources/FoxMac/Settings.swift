import AppKit
import FoxKit
import UserNotifications

final class Settings: Surface, NSSearchFieldDelegate {
  enum Page: String, CaseIterable {
    case general = "General"
    case appearance = "Appearance"
    case chat = "Chat"
    case agents = "Providers"
    case keyboard = "Keyboard shortcuts"
    case voice = "Voice"
    case access = "Sharing & access"
    case archived = "Archived chats"
    case browser = "Browser & devices"
    case secrets = "Secrets"
    case labs = "Labs"
    case about = "About Fox"
    case permissions = "Computer control"
    case learning = "Learning"
    case localModels = "Local models"
    case decisionEngine = "Decision engine"
    case computers = "Connections"
    case tools = "Tools"
    case sourceControl = "Git and issues"
    case threads = "Agent defaults"
    case projects = "Projects"
    case maintenance = "Maintenance"
    case scheduling = "Scheduled tasks"
    case worktrees = "Folder copies"
    case diagnostics = "Diagnostics"
    case licenses = "Open source licenses"
    #if !FOX_STORE
      case snapshots = "Snapshots"
    #endif

    var title: String { self == .agents ? "Agents & accounts" : rawValue }
  }
  var generalShortcutStatus: String?
  let generalHostAPI: (any GeneralHostAPI)?
  #if !FOX_STORE
    /// The fox-app command of this Mac. Nil on another computer, and while Fox has to move first.
    var shellCommand: ShellCommand? {
      get { givenCommand ?? workspace.owner?.root.localSetup?.model.command }
      set { givenCommand = newValue }
    }
    private var givenCommand: ShellCommand?
    var commandProblem: String?
  #endif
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
  var keyboardFill: Task<Void, Never>?
  var keyboardWhenPopover: NSPopover?

  var shortcutsScroll: NSScrollView?
  private var shortcutLayoutWidth: CGFloat = 0
  var appearancePromptSample: String?
  lazy var appearanceTerminalSample = AppearanceTerminalSample()
  var appearancePreviewActive = false
  lazy var appearanceGhosttyLook = workspace.live ? GhosttyLook.local() : nil
  var themeGallerySlot: Mode = .system
  var themeQuery = ""
  var appearanceGalleryOpen = false
  weak var appearanceStrip: FirstRunThemeStrip?
  var appearanceInterfaceAdvanced = false
  var appearanceTypographyAdvanced = false
  var appearanceTerminalAdvanced = false
  var generalAdvanced = Set<String>()
  private(set) static var alertPermission: UNAuthorizationStatus?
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
  private let searchPill = Surface()
  private let pane = Surface()
  let header = SettingsDragRegion()
  let title = NSTextField(labelWithString: "")
  private(set) lazy var historyButtons = SettingsHistory { [weak self] in self?.goInHistory($0) }
  private var history: [Page] = [.general]
  private var historyIndex = 0
  let navigationFade = SettingsScrollFade()
  private let navigationTopFade = SettingsScrollFade()
  let restore = ActionButton()
  let closeButton = ActionButton()
  let notice = NSTextField(labelWithString: "")
  let searchHint = NSTextField(labelWithString: "/")
  let clearSearch = ActionButton()
  private var sidebarButtons: [(page: Page?, button: SettingsSidebarButton)] = []
  private weak var serverRow: SettingsSidebarButton?
  private var showedAgentNotice = false
  private var needsAgentNotice: Bool {
    workspace.connected && !workspace.awaitsAgents
      && !workspace.places.contains { $0.facts.connected && $0.facts.providers.contains(where: \.acceptsMessages) }
  }

  func refreshAgentAvailability() {
    if showedAgentNotice != needsAgentNotice { renderSelection() }
  }
  var targetRow: String?
  private var activeResult = 0
  var projectSettings = ProjectSettingsState()
  let sourceControl = SourceControlPageState()
  #if !FOX_STORE
    @objc private func refreshGitHub() {
      if page == .sourceControl { render() }
    }
    @objc private func showAgentChecks(_ note: Notification) {
      if page == .agents { redrawHostPage() } else if note.userInfo?["github"] as? Bool == true { refreshGitHub() }
    }
  #endif
  static let permissionModes = [
    ("Supervised", "approval-required"), ("Accept edits", "auto-accept-edits"),
    ("Automatic", "auto"),
  ]
  let hostState = SettingsHostState()
  var hostTask: Task<Void, Never>?
  var hostGeneration = 0
  var advancedExpanded = false
  var composerAdvancedExpanded = false
  static let mainPages = navGroups.filter { !$0.advanced }.flatMap(\.pages)
  static let advancedPages = navGroups.filter(\.advanced).flatMap(\.pages)
  static let pages = mainPages + advancedPages + [.access, .diagnostics, .licenses]
  var visiblePages: [Page] {
    if search.stringValue.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
      return (Self.mainPages + (advancedExpanded ? Self.advancedPages : [])).filter(pageIsAvailable)
    }
    return searchResults.map(\.page).reduce(into: []) {
      if !$0.contains($1) { $0.append($1) }
    }
  }
  private var searchResults: [SearchResult] {
    let previous = NativeStrings.choice
    NativeStrings.choice = workspace.p.language
    defer { NativeStrings.choice = previous }
    return Self.searchResults(search.stringValue, keybindings: workspace.sharedKeybindings, localized: true,
      terminals: workspace.owner?.offersTerminals != false)
      .filter { pageIsAvailable($0.page) }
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
    navigationTopFade.isHidden = navigation.contentView.bounds.minY <= 0.5
  }

  func goInHistory(_ step: Int) {
    guard history.indices.contains(historyIndex + step) else { return }
    historyIndex += step
    show(history[historyIndex])
  }

  func select(_ item: Page, target: String? = nil) {
    guard pageIsAvailable(item) else { return select(.agents) }
    if item != history[historyIndex] {
      history = Array(history.prefix(historyIndex + 1)) + [item]
      historyIndex = history.count - 1
    }
    show(item, target: target)
  }

  private func show(_ item: Page, target: String? = nil) {
    if item != .sourceControl { sourceControl.trackerDrafts.removeAll() }
    if page == .keyboard, item != .keyboard {
      keyboardDraft = nil
      keyboardNewDraft = nil
      keyboardWhenPopover?.close()
    }
    page = item
    if item == .agents, target == nil {
      hostState.requiresExactProvider = false
      hostState.exactProviderEnvironment = nil
    }
    if item == .scheduling, target?.hasPrefix("scheduled-task:") == true { hostState.scheduleProject = nil }
    if target == "Show skills in the / menu" { composerAdvancedExpanded = true }
    if item == .appearance {
      if ["Themes", "Search themes"].contains(target ?? "") { appearanceGalleryOpen = true }
      if ["Animations", "Mark each computer"].contains(target ?? "") {
        appearanceInterfaceAdvanced = true
      }
      if ["Separate fonts", "Font smoothing", "Message font", "Code font", "Terminal font"].contains(target ?? "") {
        appearanceTypographyAdvanced = true
      }
      if ["Message font", "Code font", "Terminal font"].contains(target ?? ""), workspace.p.separateFonts != true {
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
    notice.stringValue = ""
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
    if search.stringValue.isEmpty, selector == #selector(moveDown(_:)) {
      focusSidebar()
      return true
    }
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
      NotificationCenter.default.addObserver(self, selector: #selector(showAgentChecks(_:)), name: .nativeAgentCheckChanged, object: nil)
    #endif
    NotificationCenter.default.addObserver(self, selector: #selector(refreshSourceOnActivation),
      name: NSApplication.didBecomeActiveNotification, object: nil)
    NotificationCenter.default.addObserver(self, selector: #selector(refreshSourceOnActivation),
      name: NSWindow.didBecomeKeyNotification, object: nil)
    NotificationCenter.default.addObserver(self, selector: #selector(readAlertPermission),
      name: NSApplication.didBecomeActiveNotification, object: nil)
    readAlertPermission()
    shortcutSearch.placeholderString = NativeStrings.text("Search shortcuts")
    shortcutSearch.setAccessibilityLabel(NativeStrings.text("Search shortcuts"))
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
    window?.tintTitleBar(workspace.s.settingsGround)
    window?.title = NativeStrings.text(page.title)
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
    NativeStrings.choice = workspace.p.language
    defer { NativeStrings.choice = priorLanguage }
    let s = workspace.s
    let searching = !search.stringValue.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    let position = navigation.contentView.bounds.origin
    let focused = sidebarButtons.first { $0.button === window?.firstResponder }
    searchHint.isHidden = searching
    clearSearch.isHidden = !searching
    selection.subviews = []
    sidebarButtons = []
    selection.paint(s.sidebar)
    selection.setAccessibilityLabel(NativeStrings.text("Settings sections"))
    let width = navigationWidth
    showedAgentNotice = needsAgentNotice
    var y: CGFloat = 0
    var selectedButton: NSView?
    func addItem(
      _ title: String, icon: String, selected: Bool, page: Page? = nil, subtitle: String? = nil, server: Bool = false,
      action: @escaping () -> Void
    ) {
      let title = server ? title : NativeStrings.text(title)
      let needsAgent = page == .agents && !searching && showedAgentNotice
      let button = SettingsSidebarButton()
      button.title = ""
      button.isBordered = false
      button.target = button
      button.action = #selector(ActionButton.invoke)
      button.run = action
      button.move = { [weak self] in self?.moveSidebarFocus($0) }
      button.setAccessibilityLabel([title, subtitle, needsAgent ? NativeStrings.text("No agent is ready") : nil]
        .compactMap { $0 }.joined(separator: ", "))
      button.setAccessibilitySelected(selected)
      if selected { selectedButton = button }
      button.paint(selected ? s.sidebarSelected : .clear, s.corner(9))
      button.interaction = { [weak button] hover, pressed in
        button?.paint(selected || pressed ? s.sidebarSelected : hover ? s.hover : .clear, s.corner(9))
      }
      let left: CGFloat = server ? 46 : 40
      if server {
        button.put(SettingsFoxTile(s), 9, 7, 30, 30)
      } else if let page {
        button.put(SoftTile(page.tileSymbol, page.hue, side: SettingsMeasures.tile, style: s), 9,
          subtitle == nil ? 5 : 11, SettingsMeasures.tile, SettingsMeasures.tile)
      } else {
        let image = NSImageView()
        image.image = NSImage(systemSymbolName: icon, accessibilityDescription: nil)?
          .withSymbolConfiguration(.init(pointSize: 11, weight: .semibold))
        image.contentTintColor = s.sidebarMuted
        image.setAccessibilityElement(false)
        button.put(image, 13, 9, 14, 14)
      }
      let label = s.label(title, -2, s.sidebarText, selected || server ? .semibold : .medium)
      label.setAccessibilityElement(false)
      let tall = ceil(label.intrinsicContentSize.height)
      button.put(label, left, subtitle == nil ? floor((32 - tall) / 2) : 5, width - left - (needsAgent ? 34 : 26), tall)
      if needsAgent {
        let mark = NSImageView(image: NSImage(systemSymbolName: "exclamationmark.circle.fill", accessibilityDescription: nil) ?? NSImage())
        mark.contentTintColor = s.amber
        mark.setAccessibilityElement(false)
        button.put(mark, width - 44, 9, 14, 14)
      }
      if let subtitle {
        let detail = s.label(subtitle, -4, s.sidebarMuted)
        detail.setAccessibilityElement(false)
        button.put(detail, left, 5 + tall + 1, width - left - 26, ceil(detail.intrinsicContentSize.height))
      }
      let height: CGFloat = subtitle == nil ? SettingsMeasures.navigationRow : SettingsMeasures.resultRow + 1
      selection.put(button, 10, y, width - 20, subtitle == nil ? height : height - 1)
      sidebarButtons.append((page, button))
      y += height
    }

    if !searching {
      addItem(serverName, icon: "", selected: false, subtitle: serverStatus, server: true) {
        [weak self] in self?.select(.computers)
      }
      serverRow = sidebarButtons.last?.button
      y += 4
      for group in Self.navGroups {
        if group.advanced {
          addItem(
            "Advanced", icon: advancedExpanded ? "chevron.down" : "chevron.right",
            selected: false
          ) { [weak self] in self?.toggleAdvanced() }
          sidebarButtons.last?.button.setAccessibilityExpanded(advancedExpanded)
          if !advancedExpanded { continue }
        }
        for item in group.pages where pageIsAvailable(item) {
          addItem(item.title, icon: item.icon, selected: item == page.sidebarPage, page: item) {
            [weak self] in self?.select(item)
          }
        }
        y += SettingsMeasures.navigationGap
      }
    } else if searchResults.isEmpty {
      let empty = s.label(NativeStrings.text("No settings found"), -2, s.muted)
      empty.alignment = .center
      selection.put(empty, 16, y + 12, width - 32, 24)
    } else {
      for (index, item) in searchResults.enumerated() {
        addItem(
          item.title, icon: item.page.icon, selected: index == activeResult, page: item.page,
          subtitle: item.row == nil ? nil : NativeStrings.text(item.page.title)
        ) { [weak self] in
          self?.select(item.page, target: item.row)
        }
      }
    }
    selection.frame.size = NSSize(width: width, height: max(navigation.contentSize.height, y + 4))
    navigation.contentView.scroll(to: navigation.contentView.constrainBoundsRect(
      NSRect(origin: position, size: navigation.contentView.bounds.size)).origin)
    navigation.reflectScrolledClipView(navigation.contentView)
    if let selectedButton { revealSidebar(selectedButton.frame) }
    if let focused {
      let button = focused.button.accessibilityLabel() == serverRow?.accessibilityLabel() ? serverRow
        : focused.page == nil ? sidebarButtons.last { $0.page == nil }?.button
        : sidebarButtons.first { $0.page == page.sidebarPage }?.button
      if let button { window?.makeFirstResponder(button) }
    }
    updateNavigationFade()
  }

  private func revealSidebar(_ frame: NSRect) {
    guard navigation.contentView.bounds.height > 0,
      !navigation.contentView.bounds.contains(NSRect(x: 0, y: frame.minY, width: 1, height: frame.height)) else { return }
    selection.scrollToVisible(frame.insetBy(dx: 0, dy: -28))
  }

  private var serverName: String { projectTargets.first?.label ?? Self.thisComputer }
  private var serverStatus: String { NativeStrings.text(workspace.connected ? "Running" : "Not connected") }

  func refreshServerRow() {
    guard serverRow?.accessibilityLabel() != serverName + ", " + serverStatus else {
      return refreshAgentAvailability()
    }
    renderSelection()
    if workspace.live, workspace.connected { Task { await checkOfferedPages() } }
  }

  func toggleAdvanced() {
    advancedExpanded.toggle()
    renderSelection()
    guard advancedExpanded, let first = sidebarButtons.last(where: { $0.page == nil })?.button,
      let last = sidebarButtons.last?.button else { return }
    let height = min(last.frame.maxY - first.frame.minY + 28, navigation.contentView.bounds.height)
    selection.scrollToVisible(NSRect(x: 0, y: first.frame.minY, width: 1, height: height))
    updateNavigationFade()
  }

  func focusSidebar() {
    let entry = sidebarButtons.first { $0.page == page.sidebarPage } ?? sidebarButtons.first
    if let entry { window?.makeFirstResponder(entry.button) }
  }

  private func moveSidebarFocus(_ step: Int) {
    guard let index = sidebarButtons.firstIndex(where: { $0.button === window?.firstResponder }),
      sidebarButtons.indices.contains(index + step) else { return }
    let next = sidebarButtons[index + step]
    window?.makeFirstResponder(next.button)
    if let page = next.page { select(page) } else { revealSidebar(next.button.frame) }
  }

  private func showSearchHint(_ s: Style) {
    searchHint.textColor = s.muted
    searchHint.alignment = .center
    searchHint.font = s.font(-3)
    searchHint.paint(.clear)
    addSubview(searchHint)
    clearSearch.isBordered = false
    clearSearch.image = NSImage(systemSymbolName: "xmark", accessibilityDescription: nil)
    clearSearch.imagePosition = .imageOnly
    clearSearch.contentTintColor = s.muted
    clearSearch.setAccessibilityLabel(NativeStrings.text("Clear settings search"))
    clearSearch.target = clearSearch
    clearSearch.action = #selector(ActionButton.invoke)
    clearSearch.run = { [weak self] in
      guard let self else { return }
      search.stringValue = ""
      activeResult = 0
      renderSelection()
      window?.makeFirstResponder(search)
    }
    addSubview(clearSearch)
  }

  func render() {
    let priorLanguage = NativeStrings.choice
    NativeStrings.choice = workspace.p.language
    defer { NativeStrings.choice = priorLanguage }
    let focus = focusMark
    shortcutsScroll = nil
    shortcutLayoutWidth = 0
    hostTask?.cancel()
    hostGeneration += 1
    sourceControl.inheritancePopover?.close()
    sourceControl.inheritancePopover = nil
    sourceControl.redraw = nil
    let s = workspace.s
    appearance = workspace.appearance
    paint(s.settingsGround, SettingsMeasures.windowCorner, s.settingsEdge)
    layer?.masksToBounds = true
    (window as? SettingsWindow)?.matchShade(s)
    window?.tintTitleBar(s.settingsGround)
    renderSelection()
    let frame: [NSView] = [navigation, navigationFade, navigationTopFade, header, sidebarHead, search, searchHint,
      clearSearch, pane]
    for view in subviews where !frame.contains(where: { $0 === view }) { view.removeFromSuperview() }
    navigation.paint(s.sidebar)
    navigation.drawsBackground = true
    navigation.backgroundColor = s.sidebar
    navigation.automaticallyAdjustsContentInsets = false
    navigation.contentInsets = NSEdgeInsets()
    addSubview(navigation)
    navigationFade.show(s.sidebar, solid: .bottom)
    addSubview(navigationFade)
    navigationTopFade.show(s.sidebar, solid: .top)
    addSubview(navigationTopFade)
    let name = NativeStrings.text(page.title)
    window?.title = name
    title.stringValue = name
    title.font = s.font(5, .semibold)
    title.textColor = s.text
    title.lineBreakMode = .byTruncatingTail
    title.setAccessibilitySubrole(.init(rawValue: "AXHeading"))
    historyButtons.show(s, canGoBack: historyIndex > 0, canGoForward: historyIndex < history.count - 1)
    pane.paint(s.settingsPane, s.corner(SettingsMeasures.paneCorner),
      s.settingsContrastEdge ?? (s.terminal || s.canvas.contrast(with: s.sidebar) < 1.02 ? s.softLine : nil))
    addSubview(pane, positioned: .below, relativeTo: nil)
    search.placeholderString = NativeStrings.text("Search")
    search.setAccessibilityLabel(NativeStrings.text("Search Settings"))
    (search.cell as? NSSearchFieldCell)?.cancelButtonCell = nil
    search.isBezeled = false
    search.drawsBackground = false
    search.focusRingType = .none
    search.textColor = s.text
    restore.title = NativeStrings.text("Restore device defaults")
    restore.image = NSImage(
      systemSymbolName: "arrow.counterclockwise", accessibilityDescription: nil)
    restore.imagePosition = .imageLeading
    restore.isBordered = false
    restore.font = s.font(-3, .medium)
    restore.contentTintColor = s.muted
    restore.target = restore
    restore.action = #selector(ActionButton.invoke)
    restore.run = { [weak self] in self?.confirmRestoreDeviceDefaults() }
    restore.isEnabled = !changedDeviceSettings.isEmpty
    restore.isHidden = page != .general
    closeButton.image = NSImage(systemSymbolName: "xmark", accessibilityDescription: nil)
    closeButton.contentTintColor = s.muted
    closeButton.isBordered = false
    closeButton.setAccessibilityLabel(NativeStrings.text("Close Settings"))
    closeButton.target = closeButton
    closeButton.action = #selector(ActionButton.invoke)
    closeButton.run = { [weak self] in self?.window?.close() }
    notice.font = s.font(-2)
    notice.textColor = s.red
    notice.alignment = .right
    notice.lineBreakMode = .byTruncatingTail
    addSubview(header)
    header.subviews = [historyButtons, title, notice, restore, closeButton]

    switch page {
    case .general, .appearance, .chat:
      let rows = SettingsRows(s, general: true, appearancePage: page == .appearance, chatPage: page == .chat)
      addSubview(rows)
      if page == .general {
        generalSettings(rows)
      } else if page == .appearance {
        showAppearanceCards(rows)
        appearanceSettings(rows)
      } else {
        composerSettings(rows)
      }
    case .keyboard:
      let scroll = OverlayScroll()
      scroll.documentView = Surface()
      scroll.drawsBackground = false
      scroll.hasVerticalScroller = true
      shortcutsScroll = scroll
      addSubview(scroll)
      configureKeyboardSearch()
      loadSharedKeybindings()
    case .projects:
      showProjectSettings()
    case .sourceControl:
      showSourceControl(SettingsRows(s, general: true, sourcePage: true))
    default:
      showHostPage()
    }
    sidebarHead.paint(s.sidebar)
    searchPill.paint(s.sidebarText.withAlphaComponent(s.dark ? 0.08 : 0.07), s.corner(14), s.settingsContrastEdge)
    sidebarHead.addSubview(searchPill)
    addSubview(sidebarHead)
    addSubview(search)
    showSearchHint(s)
    window?.recalculateKeyViewLoop()
    needsLayout = true
    restoreFocus(focus)
  }

  private var focusMark: (kind: String, label: String, index: Int)? {
    guard let view = window?.firstResponder as? NSView, view !== self,
      let rows = subviews.first(where: { $0 is SettingsRows }), view.isDescendant(of: rows),
      let label = view.accessibilityLabel(), !label.isEmpty else { return nil }
    let matches = Self.descendants(rows).filter { $0.className == view.className && $0.accessibilityLabel() == label }
    return (view.className, label, matches.firstIndex { $0 === view } ?? 0)
  }

  private func restoreFocus(_ mark: (kind: String, label: String, index: Int)?) {
    guard let mark, let rows = subviews.first(where: { $0 is SettingsRows }) else { return }
    let matches = Self.descendants(rows).filter {
      $0.className == mark.kind && $0.accessibilityLabel() == mark.label
    }
    if matches.indices.contains(mark.index) { window?.makeFirstResponder(matches[mark.index]) }
  }

  func keepingFocus(_ change: () -> Void) {
    let mark = focusMark
    change()
    restoreFocus(mark)
  }

  private static func descendants(_ view: NSView) -> [NSView] {
    [view] + view.subviews.flatMap(descendants)
  }

  func requestBackgroundAlerts() {
    guard workspace.live, Bundle.main.bundleURL.pathExtension == "app" else { return }
    Task { [weak self] in
      _ = try? await UNUserNotificationCenter.current().requestAuthorization(
        options: [.alert, .badge, .sound])
      self?.readAlertPermission()
    }
  }

  @objc func readAlertPermission() {
    guard workspace.live, Bundle.main.bundleURL.pathExtension == "app" else { return }
    Task { [weak self] in
      let status = await UNUserNotificationCenter.current().notificationSettings().authorizationStatus
      self?.acceptAlertPermission(status)
    }
  }

  func acceptAlertPermission(_ status: UNAuthorizationStatus) {
    guard status != Self.alertPermission else { return }
    Self.alertPermission = status
    if page == .general { render() }
  }

  func filterShortcuts() {
    guard let list = shortcutsScroll, let document = list.documentView as? Surface else { return }
    renderKeyboardPage(in: list, document: document)
  }

  private var navigationWidth: CGFloat {
    min(Self.sidebarWidth, max(182, floor(bounds.width * 0.30)))
  }

  override func layout() {
    super.layout()
    let sidebar = navigationWidth
    if selection.frame.width != sidebar { renderSelection() }
    let top = SettingsMeasures.header
    put(sidebarHead, 0, 0, sidebar, top)
    sidebarHead.put(searchPill, 10, 12, sidebar - 20, 28)
    put(search, 14, 13, sidebar - 57, 26)
    put(searchHint, sidebar - 36, 17, 20, 18)
    put(clearSearch, sidebar - 36, 16, 20, 20)
    put(navigation, 0, top, sidebar, bounds.height - top)
    put(navigationFade, 0, bounds.height - 28, sidebar, 28)
    put(navigationTopFade, 0, top, sidebar, 18)
    let inset = SettingsMeasures.paneInset
    let w = bounds.width - inset
    let body = NSRect(x: sidebar, y: inset + top, width: w - sidebar, height: max(0, bounds.height - inset * 2 - top))
    put(pane, sidebar, inset, w - sidebar, bounds.height - inset * 2)
    put(header, sidebar, inset, w - sidebar, top)
    let compact = w - sidebar < 460
    restore.image = workspace.s.symbol("arrow.counterclockwise")
    restore.imagePosition = compact ? .imageOnly : .noImage
    let restoreWidth: CGFloat = compact ? 28 : 171
    let restoreX = w - sidebar - 44 - restoreWidth
    let titleEnd = page != .general ? w - sidebar - 44 : restoreX - 8
    let historyX: CGFloat = compact ? 8 : 20
    let titleGap: CGFloat = compact ? 8 : 14
    let titleX = historyX + SettingsHistory.size.width + titleGap
    let titleSize = title.intrinsicContentSize
    let titleWidth = min(ceil(titleSize.width) + 6, max(0, titleEnd - titleX))
    header.put(historyButtons, historyX, 11, SettingsHistory.size.width, SettingsHistory.size.height)
    header.put(title, titleX, floor(26 - titleSize.height / 2), titleWidth, ceil(titleSize.height))
    notice.isHidden = notice.stringValue.isEmpty
    header.put(notice, titleX + titleWidth + 12, 16, max(0, titleEnd - titleX - titleWidth - 12), 20)
    header.put(restore, restoreX, 13, restoreWidth, 26)
    header.put(closeButton, w - sidebar - 38, 13, 26, 26)
    selection.frame.size.height = max(navigation.contentSize.height, selection.frame.height)
    updateNavigationFade()
    if let scroll = shortcutsScroll {
      put(scroll, body.minX, body.minY, body.width, body.height)
      if shortcutLayoutWidth != scroll.contentSize.width {
        shortcutLayoutWidth = scroll.contentSize.width
        filterShortcuts()
      }
    } else if let rows = subviews.compactMap({ $0 as? SettingsRows }).first {
      put(rows, body.minX, body.minY, body.width, body.height)
      revealSearchTarget(in: rows)
    }
  }
}

private final class SettingsSidebarButton: ActionButton {
  var move: ((Int) -> Void)?
  override var canBecomeKeyView: Bool { !isHiddenOrHasHiddenAncestor }

  override func keyDown(with event: NSEvent) {
    switch event.keyCode {
    case 125: move?(1)
    case 126: move?(-1)
    default: super.keyDown(with: event)
    }
  }

  override func hitTest(_ point: NSPoint) -> NSView? {
    super.hitTest(point) == nil ? nil : self
  }
}
