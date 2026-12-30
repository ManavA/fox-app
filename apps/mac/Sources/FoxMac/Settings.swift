import AppKit
import FoxKit
import UserNotifications

final class SettingsSwitch: NSSwitch {
  var change: (() -> Void)?
  private let inactiveTrack = SettingsInactiveSwitchTrack()
  init() {
    super.init(frame: .zero)
    target = self
    action = #selector(invoke)
    addSubview(inactiveTrack)
    inactiveTrack.autoresizingMask = [.width, .height]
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
    didSet { updateInactiveTrack() }
  }
  override var isEnabled: Bool {
    didSet { updateInactiveTrack() }
  }
  override func viewDidMoveToWindow() {
    super.viewDidMoveToWindow()
    NotificationCenter.default.removeObserver(self)
    if let window {
      for notification in [NSWindow.didBecomeKeyNotification, NSWindow.didResignKeyNotification] {
        NotificationCenter.default.addObserver(
          self, selector: #selector(updateInactiveTrack),
          name: notification, object: window)
      }
    }
    updateInactiveTrack()
  }
  override func layout() {
    super.layout()
    inactiveTrack.frame = bounds
  }
  @objc private func updateInactiveTrack() {
    inactiveTrack.isHidden = window?.isKeyWindow == true || state != .on || !isEnabled
    inactiveTrack.needsDisplay = true
  }
  @objc private func invoke() { change?() }
}

private final class SettingsInactiveSwitchTrack: NSView {
  override func hitTest(_ point: NSPoint) -> NSView? { nil }

  override func draw(_ dirtyRect: NSRect) {
    let track = bounds.insetBy(dx: 0.5, dy: 1.5)
    let radius = track.height / 2
    NSColor.controlAccentColor.setFill()
    NSBezierPath(roundedRect: track, xRadius: radius, yRadius: radius).fill()
    let diameter = track.height - 4
    NSColor.white.setFill()
    NSBezierPath(
      ovalIn: NSRect(
        x: track.maxX - diameter - 2, y: track.midY - diameter / 2,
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
  private var shortcutsScroll: NSScrollView?
  private var shortcutLayoutWidth: CGFloat = 0
  var themeGallerySlot: Mode = .system
  let search = NSSearchField()
  let navigation = NSScrollView()
  let sidebarHead = Surface()
  let title = NSTextField(labelWithString: "")
  let headerLine = Surface()
  let restore = ActionButton()
  var fallback: ActionButton?
  let searchHint = NSTextField(labelWithString: "/")
  var targetRow: String?
  private var activeResult = 0
  #if !FOX_STORE
    var projectSelection: String?
    var scopeProjectID: String?
    var scopeCheckoutID: String?
    var scopeBar: NSView?
    @objc private func refreshGitHub() {
      if page == .sourceControl { render() }
    }
    var remoteSetup: EngineSetup?
    var selectedAgent: String?
    var selectedAgentModel: String?
    static let permissionModes = [
      ("Ask for approval", "approval-required"), ("Accept edits", "auto-accept-edits"),
      ("Automatic", "auto"),
    ]
  #endif
  var archiveLimit = 100
  var hostTask: Task<Void, Never>?
  var hostGeneration = 0
  var advancedExpanded = false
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
  private var searchResults: [SearchResult] { Self.searchResults(search.stringValue) }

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
    if notification.object as? NSSearchField === search {
      activeResult = 0
      renderSelection()
    }
  }
  var idealSize: NSSize { NSSize(width: 940, height: 690) }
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
    if workspace.live, let window, window.contentView?.bounds.height == 275 {
      window.setContentSize(idealSize)
    }
    if workspace.live, let window {
      window.styleMask.insert(.resizable)
      window.contentMinSize = NSSize(width: 700, height: 510)
    }
  }
  func change(_ mutation: (inout Preferences) -> Void) {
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
        owner.root.attention.refresh()
      }
    }
    render()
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
      let fill = selected ? s.sidebarSelected : NSColor.clear
      button.paint(fill, 6)
      button.interaction = { [weak button] hover, pressed in
        button?.paint(selected || pressed ? s.sidebarSelected : hover ? s.hover : .clear, 6)
      }
      let image = NSImageView()
      image.image = NSImage(systemSymbolName: icon, accessibilityDescription: nil)
      image.contentTintColor = selected ? s.text : s.muted
      image.setAccessibilityElement(false)
      let label = s.label(title, -1, s.text, selected ? .semibold : .regular)
      label.lineBreakMode = .byTruncatingTail
      label.setAccessibilityElement(false)
      button.put(image, 10, subtitle == nil ? 8 : 12, 16, 16)
      button.put(label, 34, subtitle == nil ? 6 : 4, width - 54, 20)
      if let subtitle {
        let detail = s.label(subtitle, -3, s.muted)
        detail.setAccessibilityElement(false)
        button.put(detail, 34, 23, width - 54, 16)
      }
      let height: CGFloat = subtitle == nil ? 33 : 44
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
    hostTask?.cancel()
    hostGeneration += 1
    #if !FOX_STORE
      scopeBar = nil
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
    title.stringValue = "Settings  /  " + page.rawValue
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
    addSubview(title)
    addSubview(headerLine)
    addSubview(restore)

    let nativeRows = SettingsRows(s)
    switch page {
    case .access, .archived, .about, .voice, .browser, .secrets, .labs:
      break
    #if !FOX_STORE
      case .chat, .agents, .maintenance, .learning, .computers, .tools, .scheduling, .worktrees,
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
      row("Setup", s.button("Set Up Fox…") { [weak self] in
        self?.workspace.owner?.root.showFirstRun()
      })
      nativeRows.section("Notifications")
      row(
        "Background alerts",
        SettingsSwitch("Background alerts", on: p.alerts != false) { [weak self] enabled in
          self?.change { $0.setBackgroundAlerts(enabled) }
          if enabled { self?.requestBackgroundAlerts() }
        })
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
        choice.isEnabled = p.alerts != false
        row(kind.title, choice)
      }
      nativeRows.item(
        "Alert panel", icon: "bell",
        controls: [
          SettingsSwitch("Alert panel", on: p.attentionPanelEnabled != false) {
            [weak self] value in self?.change { $0.attentionPanelEnabled = value }
          }
        ])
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
        "Timestamp format",
        Choice(
          "Timestamp format", TimestampFormat.allCases.map(\.title),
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
      nativeRows.section("Chat layout")
      chatWidth(row: row)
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
      #if FOX_STORE
        nativeRows.section("Composer")
        row(
          "Send shortcut",
          Choice("Send shortcut", ["Return", "⌘ Return"], p.sendReturn ? "Return" : "⌘ Return") {
            [weak self] choice in self?.change { $0.sendReturn = choice == "Return" }
          })
        nativeRows.section("Diffs")
        let layouts = DiffLayoutPreference.allCases
        row(
          "Diff layout",
          Choice(
            "Diff layout", layouts.map(\.title),
            (p.diffLayout ?? .stacked).title
          ) { [weak self] choice in
            self?.change { $0.diffLayout = layouts.first { $0.title == choice } }
          })
      #else
        showHostPage()
      #endif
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
      configureSettingsScope()
    #endif
    window?.recalculateKeyViewLoop()
    needsLayout = true
  }
  private func chatWidth(row: (String, NSView) -> Void) {
    row(
      "Chat width",
      Choice(
        "Chat width", ["Wide", "Standard"],
        workspace.p.wide == false ? "Standard" : "Wide"
      ) { [weak self] value in
        self?.change { $0.wide = value == "Wide" }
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
      "Terminal font",
      Choice("Terminal font", fonts, selected) {
        [weak self] font in self?.change { $0.terminalFont = font }
      })
    row(
      "Terminal font size",
      Choice("Terminal font size", (9...32).map(String.init), String(size)) {
        [weak self] size in self?.change { $0.terminalFontSize = Int(size) }
      })
  }

  private func showShortcuts(row: (String, NSView) -> Void) {
    let p = workspace.p
    row(
      "Quick Entry (⌃⌥⌘Space)",
      Choice("Global shortcut", ["Off", "Quick Entry"], p.quick == true ? "Quick Entry" : "Off") {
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

  private func filterShortcuts() {
    guard let list = shortcutsScroll, let doc = list.documentView as? Surface else { return }
    let query = shortcutSearch.stringValue.split(whereSeparator: \.isWhitespace)
    let s = workspace.s
    let matching = workspace.commands.filter { command in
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
  override func layout() {
    super.layout()
    let w = bounds.width
    let sidebar = Self.sidebarWidth
    let left = sidebar + 22
    let top: CGFloat = 50
    put(sidebarHead, 0, 0, sidebar, top)
    put(search, 12, 13, sidebar - 50, 26)
    put(searchHint, sidebar - 31, 16, 20, 20)
    put(navigation, 0, top, sidebar, bounds.height - top)
    put(title, left, 13, max(0, w - left - 200), 27)
    put(restore, w - 184, 13, 171, 27)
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
      #if FOX_STORE
        let rowsTop: CGFloat = 68
      #else
        let rowsTop: CGFloat = scopeBar == nil ? 68 : 109
        if let scopeBar { put(scopeBar, x + 6, 59, width - 12, 33) }
      #endif
      if let shortcutsScroll {
        let controlsHeight: CGFloat = page == .keyboard ? 112 : 68
        put(rows, x, 68, width, controlsHeight)
        let y = 72 + controlsHeight
        put(shortcutSearch, x + 7, y, width - 14, 26)
        put(shortcutsScroll, x + 7, y + 33, width - 14, bottom - y - 39)
        shortcutsScroll.tile()
        if shortcutLayoutWidth != shortcutsScroll.contentSize.width { filterShortcuts() }
      } else {
        put(rows, x, rowsTop, width, bottom - rowsTop - 7)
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
