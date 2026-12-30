import AppKit
import FoxKit
import UserNotifications

final class SettingsSwitch: NSSwitch {
  var change: (() -> Void)?
  private let themeTrack = SettingsThemeSwitchTrack()
  func useTheme(_ style: Style) {
    themeTrack.accent = style.accent
    themeTrack.thumb = style.onAccent
    themeTrack.offColor = style.muted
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
    alphaValue = enabled ? 1 : 0.6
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
    themeTrack.alphaValue = isEnabled ? 1 : 0.6
    themeTrack.needsDisplay = true
  }
  @objc private func invoke() { change?() }
}

private final class SettingsThemeSwitchTrack: NSView {
  var accent: NSColor?
  var thumb: NSColor = .white
  var offColor: NSColor = .gray
  var on = false
  override func hitTest(_ point: NSPoint) -> NSView? { nil }

  override func draw(_ dirtyRect: NSRect) {
    guard let accent else { return }
    let track = bounds.insetBy(dx: 0.5, dy: 0.5)
    let radius = track.height / 2
    (on ? accent : offColor).setFill()
    NSBezierPath(roundedRect: track, xRadius: radius, yRadius: radius).fill()
    let diameter = track.height - 4
    (on ? thumb : NSColor.white).setFill()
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
    #if !FOX_STORE
      case permissions = "Computer control"
      case maintenance = "Maintenance"
      case learning = "Learning"
      case computers = "Environments"
      case tools = "Tools"
      case scheduling = "Scheduled tasks"
      case worktrees = "Worktrees"
      case sourceControl = "Source control & issues"
      case diagnostics = "Diagnostics"
      case threads = "Agent defaults"
      case projects = "Projects"
      case snapshots = "Snapshots"
      case licenses = "Open-source licenses"
    #else
      case permissions = "Access"
    #endif
  }
  var page: Page = .general
  let workspace: Workspace
  let selection = Surface()
  let shortcutSearch = NSSearchField()
  var keybindingsError: String?
  private var addKeybinding: ActionButton?
  private var openKeybindingsFile: ActionButton?
  private var shortcutsScroll: NSScrollView?
  private var shortcutLayoutWidth: CGFloat = 0
  var themeGallerySlot: Mode = .system
  var themeQuery = ""
  let themeSearch = NSSearchField()
  let search = NSSearchField()
  let navigation = NSScrollView()
  let sidebarHead = Surface()
  let header = SettingsDragRegion()
  let title = NSTextField(labelWithString: "")
  let headerLine = Surface()
  let restore = ActionButton()
  let closeButton = ActionButton()
  var fallback: ActionButton?
  let searchHint = NSTextField(labelWithString: "/")
  var targetRow: String?
  private var activeResult = 0
  var scopeBar: NSView?
  #if !FOX_STORE
    var projectSelection: String?
    var scopeProjectID: String?
    var scopeCheckoutID: String?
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
    Self.searchResults(search.stringValue, keybindings: workspace.sharedKeybindings)
  }

  @objc func openSearchResult() {
    if searchResults.indices.contains(activeResult) {
      let match = searchResults[activeResult]
      select(match.page, target: match.row)
    }
  }
  func select(_ item: Page, target: String? = nil) {
    page = item
    targetRow = target
    if Self.advancedPages.contains(item) { advancedExpanded = true }
    if target == nil { search.stringValue = "" }
    render()
  }
  func revealSearchTarget(in rows: SettingsRows) {
    guard let targetRow, rows.reveal(targetRow) else { return }
    self.targetRow = nil
  }
  override func performKeyEquivalent(with event: NSEvent) -> Bool {
    guard window?.attachedSheet == nil else { return super.performKeyEquivalent(with: event) }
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
      themeGallery()?.filter(themeQuery)
      subviews.compactMap { $0 as? SettingsRows }.first?.needsLayout = true
    }
    if notification.object as? NSSearchField === search {
      activeResult = 0
      renderSelection()
    }
  }
  var idealSize: NSSize { SettingsWindow.initialSize }
  init(_ workspace: Workspace) {
    self.workspace = workspace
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
    #if !FOX_STORE
      NotificationCenter.default.addObserver(
        self, selector: #selector(refreshGitHub), name: .nativeGitHubStatusNeedsRefresh, object: nil
      )
    #endif
    shortcutSearch.placeholderString = NativeStrings.text("Search keybindings")
    shortcutSearch.setAccessibilityLabel(NativeStrings.text("Search keybindings"))
    shortcutSearch.delegate = self
    render()
  }
  required init?(coder: NSCoder) { fatalError() }
  override func viewDidMoveToWindow() {
    super.viewDidMoveToWindow()
    window?.tintTitleBar(workspace.s.canvas)
  }
  override func cancelOperation(_ sender: Any?) {
    if window?.attachedSheet == nil { window?.close() }
  }
  func change(_ mutation: (inout Preferences) -> Void) {
    let position = subviews.compactMap { $0 as? SettingsRows }.first?.contentView.bounds.origin
    var p = workspace.p
    mutation(&p)
    let old = workspace.p
    #if FOX_STORE
      workspace.apply(p, refreshSettings: false)
    #else
      workspace.applySettings(p, refreshSettings: false)
    #endif
    if old.diffLayout != p.diffLayout {
      workspace.inspector?.setSideBySide(p.diffLayout == .split, save: false)
    }
    if old.diffIgnoreWhitespace != p.diffIgnoreWhitespace,
      let inspector = workspace.inspector, let path = inspector.selectedPath
    {
      inspector.diff(path)
    }
    if let owner = workspace.owner {
      workspace.commands = owner.catalog()
      if workspace.live {
        for child in owner.children {
          #if FOX_STORE
            child.workspace.apply(p)
          #else
            child.workspace.applySettings(p)
          #endif
          if old.diffLayout != p.diffLayout {
            child.workspace.inspector?.setSideBySide(p.diffLayout == .split, save: false)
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
  }
  func renderSelection() {
    let s = workspace.s
    selection.subviews = []
    selection.paint(s.sidebar)
    selection.setAccessibilityLabel("Settings sections")
    let width = Self.sidebarWidth
    var y: CGFloat = 3
    var selectedButton: NSView?
    func addItem(
      _ title: String, icon: String, selected: Bool, subtitle: String? = nil,
      action: @escaping () -> Void
    ) {
      let button = SettingsSidebarButton(title: "", target: nil, action: nil)
      button.isBordered = false
      button.target = button
      button.action = #selector(ActionButton.invoke)
      button.run = action
      button.setAccessibilityLabel([title, subtitle].compactMap { $0 }.joined(separator: ", "))
      button.setAccessibilitySelected(selected)
      if selected { selectedButton = button }
      let fill = selected ? s.raised : NSColor.clear
      button.paint(fill, 6)
      button.interaction = { [weak button] hover, pressed in
        button?.paint(selected || pressed ? s.raised : hover ? s.hover : .clear, 6)
      }
      let image = NSImageView()
      image.image = NSImage(systemSymbolName: icon, accessibilityDescription: nil)
      image.contentTintColor = selected ? s.text : s.muted
      image.setAccessibilityElement(false)
      let label = s.label(title, -1, selected ? s.text : s.muted, selected ? .semibold : .regular)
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
      selection.put(button, 7, y, width - 14, height - 2)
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
          selection.put(s.label(heading, -3, s.muted, .medium), 16, y + 2, width - 32, 19)
          y += 23
        }
        for item in group.pages where pageIsAvailable(item) {
          addItem(item.rawValue, icon: item.icon, selected: item == page.sidebarPage) {
            [weak self] in self?.select(item)
          }
        }
        y += 12
      }
    } else if searchResults.isEmpty {
      selection.put(s.label("No matching settings", -2, s.muted), 16, y, width - 32, 24)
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
    if let selectedButton {
      selection.scrollToVisible(selectedButton.frame)
    }
  }
  func render() {
    shortcutsScroll = nil
    shortcutLayoutWidth = 0
    addKeybinding = nil
    openKeybindingsFile = nil
    hostTask?.cancel()
    hostGeneration += 1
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
    addSubview(navigation)
    title.stringValue = "Settings / " + page.rawValue
    title.font = s.font(0, .semibold)
    title.textColor = s.text
    headerLine.paint(s.line)
    restore.title = "Restore device defaults"
    restore.image = NSImage(
      systemSymbolName: "arrow.counterclockwise", accessibilityDescription: nil)
    restore.imagePosition = .imageLeading
    restore.isBordered = true
    restore.target = restore
    restore.action = #selector(ActionButton.invoke)
    restore.run = { [weak self] in self?.confirmRestoreDeviceDefaults() }
    restore.isEnabled = !changedDeviceSettings.isEmpty
    restore.isHidden = page != .general
    closeButton.image = NSImage(systemSymbolName: "xmark", accessibilityDescription: nil)
    closeButton.contentTintColor = s.muted
    closeButton.isBordered = false
    closeButton.setAccessibilityLabel("Close Settings")
    closeButton.target = closeButton
    closeButton.action = #selector(ActionButton.invoke)
    closeButton.run = { [weak self] in self?.window?.close() }
    addSubview(header)
    header.subviews = [title, restore, closeButton]
    addSubview(headerLine)

    let nativeRows = SettingsRows(s)
    switch page {
    case .access, .archived, .about, .voice, .browser, .secrets, .labs:
      break
    #if !FOX_STORE
      case .agents, .maintenance, .learning, .computers, .tools, .scheduling, .worktrees,
        .sourceControl, .diagnostics, .projects, .threads, .snapshots, .licenses, .permissions:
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
      nativeRows.section("Alerts")
      for kind in AttentionKind.allCases {
        let choice = Choice(
          kind.title, AlertMode.allCases.map(\.title),
          p.alertMode(kind).title
        ) { [weak self] title in
          guard let self, let mode = AlertMode.allCases.first(where: { $0.title == title }) else {
            return
          }
          change { $0.setAlertMode(mode, for: kind) }
          if mode != .off { requestBackgroundAlerts() }
        }
        row(kind.title, choice)
      }
      nativeRows.item(
        "Alert panel", icon: "bell",
        controls: [
          SettingsSwitch("Alert panel", on: p.attentionPanelEnabled != false) {
            [weak self] value in self?.change { $0.attentionPanelEnabled = value }
          }
        ])
      if p.attentionPanelEnabled != false {
        let record = ShortcutButton()
        record.title = p.attentionPanelShortcut?.title ?? "Set shortcut…"
        record.toolTip = record.title
        record.bezelStyle = .rounded
        record.setAccessibilityLabel("Alert panel shortcut")
        record.recordEvent = { [weak self] event in
          guard let self else { return false }
          let binding = event.flatMap(AttentionShortcut.init)
          if workspace.live, workspace.owner?.root.attention.setShortcut(binding) != true { return false }
          change { $0.attentionPanelShortcut = binding }
          return true
        }
        nativeRows.item("Alert panel shortcut", controls: [record])
      }
      phoneAlertsRow(nativeRows)
      nativeRows.section("Sidebar")
      let order =
        p.sidebarProjectSortOrder ?? (workspace.tabs.projectOrder.isEmpty ? .updated : .manual)
      nativeRows.picker(
        "Project order",
        Choice("Project order", ProjectSortOrder.allCases.map(\.title), order.title) {
          [weak self] selected in
          self?.change {
            $0.sidebarProjectSortOrder = ProjectSortOrder.allCases.first { $0.title == selected }
          }
        }, state: "Order of projects in the sidebar project picker and command palette.",
        icon: "list.bullet")
      nativeRows.item(
        "Working section",
        "Fold working and monitoring chats into a Working section. They return to the top of the inbox when they need you. The sidebar has no Working section while chats are grouped by project.",
        icon: "circle.dotted",
        controls: [
          SettingsSwitch(
            "Working section", on: p.sidebarWorkingShelfEnabled != false,
            enabled: p.boringSidebarEnabled != true && p.sidebarAgentsByState != true
          ) { [weak self] value in
            self?.change { $0.sidebarWorkingShelfEnabled = value }
          }
        ])
      nativeRows.section("Confirmations")
      nativeRows.item(
        "Unpin confirmation", "Ask before unpinning a chat from the pinned section.",
        icon: "pin.slash",
        controls: [
          SettingsSwitch("Confirm chat unpinning", on: p.confirmThreadUnpin == true) {
            [weak self] value in self?.change { $0.confirmThreadUnpin = value }
          }
        ])
      nativeRows.item(
        "Archive confirmation",
        "Require a second click on the inline archive action before a chat is archived.",
        icon: "archivebox",
        controls: [
          SettingsSwitch("Confirm chat archiving", on: p.confirmThreadArchive == true) {
            [weak self] value in self?.change { $0.confirmThreadArchive = value }
          }
        ])
      nativeRows.item(
        "Delete confirmation", "Ask before deleting a chat and its history.", icon: "trash",
        controls: [
          SettingsSwitch("Confirm chat deletion", on: p.confirmThreadDelete != false) {
            [weak self] value in self?.change { $0.confirmThreadDelete = value }
          }
        ])
      let quitChoices = QuitShortcut.allCases
      nativeRows.picker(
        "Quit shortcut",
        Choice("Quit shortcut", quitChoices.map(\.title), (p.quitShortcut ?? .hold).title) {
          [weak self] title in self?.change { $0.quitShortcut = quitChoices.first { $0.title == title } }
        }, state: "Hold mode also quits on two quick presses.")
      nativeRows.section("Display")
      let system = "System default"
      let languages = NativeStrings.languages.map {
        (id: $0, label: Locale(identifier: $0).localizedString(forIdentifier: $0) ?? $0)
      }
      let label = NativeStrings.text("Language")
      nativeRows.picker(
        label,
        Choice(
          label, [system] + languages.map(\.label),
          languages.first { $0.id == p.language }?.label ?? system
        ) { [weak self] selected in
          self?.change { $0.language = languages.first { $0.label == selected }?.id }
        }, state: "System default follows your browser or OS language.", icon: "globe")
      nativeRows.picker(
        "Time format",
        Choice(
          "Time format", TimestampFormat.allCases.map(\.title),
          (p.timestampFormat ?? .locale).title
        ) { [weak self] selected in
          self?.change {
            $0.timestampFormat = TimestampFormat.allCases.first { $0.title == selected }
          }
        }, state: "System default follows your browser or OS clock preference.", icon: "clock")
      nativeRows.section("Workspace")
      row(
        "Reopen tabs and panes",
        SettingsSwitch("Reopen tabs and panes", on: p.restore) { [weak self] value in
          self?.change { $0.restore = value }
        })
    case .appearance:
      showAppearanceCards(nativeRows)
      nativeRows.section("Interface")
      chatWidth(row: row)
      nativeRows.section("Typography")
      let system = "SF Pro"
      let families = NSFontManager.shared.availableFontFamilies
      row(
        "Interface font",
        Choice("Interface font", [system] + families.filter { $0 != system }, p.interfaceFont ?? system) {
          [weak self] choice in self?.change { $0.interfaceFont = choice == system ? nil : choice }
        })
      row(
        "Text size",
        Choice("Text size", (12...22).map(String.init), String(p.size)) { [weak self] choice in
          self?.change { $0.size = Int(choice) ?? 15 }
        })
      #if !FOX_STORE
        row(
          "Terminal colors",
          Choice(
            "Terminal colors", TerminalColors.allCases.map(\.rawValue),
            (p.terminalColors ?? .matchTheme).rawValue
          ) { [weak self] choice in
            self?.change { $0.terminalColors = TerminalColors(rawValue: choice) }
          })
      #endif
      nativeRows.section("Terminal")
      terminalTypography(row: row)
      row(
        "Option as Meta",
        SettingsSwitch("Option as Meta", on: p.optionMeta == true) {
          [weak self] value in self?.change { $0.optionMeta = value }
        })
      #if !FOX_STORE
        nativeRows.section("Preview")
        nativeRows.preview(SettingsPreview(style: s, colors: p.terminalColors ?? .matchTheme))
      #endif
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
          self?.change { $0.terminalPrefix = value == "⌃B" }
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
      #if FOX_STORE
        row(
          "Terminal prefix key",
          Choice(
            "Terminal prefix key", ["Off", "⌃B"],
            p.terminalPrefix == true ? "⌃B" : "Off"
          ) { [weak self] value in
            self?.change { $0.terminalPrefix = value != "Off" }
          })
      #else
        row(
          "Terminal prefix key",
          Choice(
            "Terminal prefix key", ["Off", "⌃B", "⌃Space"],
            p.terminalPrefixSpace == true ? "⌃Space" : p.terminalPrefix == true ? "⌃B" : "Off"
          ) {
            [weak self] value in
            self?.change {
              $0.terminalPrefix = value != "Off"
              $0.terminalPrefixSpace = value == "⌃Space"
            }
          })
      #endif
      showShortcuts(row: row)
      loadSharedKeybindings()
    #if !FOX_STORE
      case .maintenance, .learning, .computers, .tools, .scheduling, .worktrees,
        .sourceControl, .diagnostics:
        showHostPage()
      case .projects, .threads, .snapshots, .licenses:
        showAdditionalPage()
    #endif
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
    searchHint.paint(s.sidebarSelected, 4)
    addSubview(searchHint)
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

  private func requestBackgroundAlerts() {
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
    if page == .keys {
      row(
        "Quick Entry (⌃⌥⌘Space)",
        Choice("Global shortcut", ["Off", "Quick Entry"], workspace.p.quick == true ? "Quick Entry" : "Off") {
          [weak self] in
          let on = $0 == "Quick Entry"
          self?.change { $0.quick = on }
        })
    } else {
      let add = workspace.s.button("Add keybinding", "plus") { [weak self] in self?.editSharedKeybinding() }
      add.isBordered = true
      addKeybinding = add
      let open = workspace.s.button("", "doc.text") { [weak self] in self?.openSharedKeybindingsFile() }
      open.isBordered = true
      open.toolTip = "Open keybindings.json"
      open.setAccessibilityLabel("Open keybindings.json")
      openKeybindingsFile = open
      addSubview(add)
      addSubview(open)
    }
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
    if page == .keyboard, let config = workspace.sharedKeybindings {
      addKeybinding?.isEnabled = workspace.connected && workspace.permissions.contains("settings:write")
      openKeybindingsFile?.isEnabled = workspace.connected && config.keybindingsConfigPath != nil
        && config.availableEditors?.isEmpty == false
      renderSharedKeybindings(config, in: doc, width: width, query: query)
      if let targetRow, revealSharedKeybinding(targetRow, in: list) { self.targetRow = nil }
      return
    }
    addKeybinding?.isEnabled = false
    openKeybindingsFile?.isEnabled = false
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
  override func layout() {
    super.layout()
    let w = bounds.width
    let sidebar = Self.sidebarWidth
    let top: CGFloat = 48
    put(sidebarHead, 0, 0, sidebar, top)
    put(search, 12, 13, sidebar - 50, 26)
    put(searchHint, sidebar - 31, 16, 20, 20)
    put(navigation, 0, top, sidebar, bounds.height - top)
    put(header, sidebar, 0, w - sidebar, top)
    header.put(title, 20, 10, max(0, w - sidebar - 234), 27)
    header.put(restore, w - sidebar - 211, 10, 171, 27)
    header.put(closeButton, w - sidebar - 36, 10, 27, 27)
    put(headerLine, sidebar, top - 1, w - sidebar, 1)
    selection.frame.size.height = max(navigation.contentSize.height, selection.frame.height)
    if let rows = subviews.compactMap({ $0 as? SettingsRows }).first {
      let width = min(780, max(0, w - sidebar - 38))
      let x = sidebar + floor((w - sidebar - width) / 2)
      #if FOX_STORE
        let bottom = bounds.height
      #else
        let bottom = layoutFallback(sidebar: sidebar)
      #endif
      let rowsTop: CGFloat = scopeBar == nil ? 68 : 109
      if let scopeBar { put(scopeBar, x + 21, 62, width - 36, 33) }
      if let shortcutsScroll {
        let controlsHeight: CGFloat = page == .keyboard ? 94 : 68
        put(rows, x, rowsTop, width, controlsHeight)
        let y = rowsTop + 4 + controlsHeight
        let actionsWidth: CGFloat = addKeybinding == nil ? 0 : 165
        put(shortcutSearch, x + 7, y, width - 14 - actionsWidth, 28)
        if let addKeybinding { put(addKeybinding, x + width - 168, y, 125, 28) }
        if let openKeybindingsFile { put(openKeybindingsFile, x + width - 37, y, 30, 28) }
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
