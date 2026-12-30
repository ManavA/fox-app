import AppKit
import FoxKit
import UserNotifications

final class SettingsSwitch: NSSwitch {
  var change: (() -> Void)?
  init() {
    super.init(frame: .zero)
    target = self
    action = #selector(invoke)
  }
  convenience init(_ label: String, on: Bool, enabled: Bool = true,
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
  @objc private func invoke() { change?() }
}

final class Settings: Surface, NSSearchFieldDelegate {
  enum Page: String, CaseIterable {
    case general = "General"
    case appearance = "Appearance"
    case chat = "Chat"
    case agents = "Agents"
    case terminal = "Terminal"
    case keys = "Shortcuts"
    #if !FOX_STORE
      case permissions = "Permissions"
      case keyboard = "Keyboard shortcuts"
      case maintenance = "Maintenance"
      case learning = "Learning"
      case computers = "Computers"
      case tools = "Tools"
      case scheduling = "Scheduling"
      case worktrees = "Worktrees"
      case sourceControl = "Source control"
      case diagnostics = "Diagnostics"
      case about = "About"
      case more = "Web settings"
    #else
      case permissions = "Access"
      case more = "More"
    #endif
  }
  var page: Page = .general
  let workspace: Workspace
  var web: Browser?
  let origin = NSTextField()
  let selection = Surface()
  let shortcutSearch = NSSearchField()
  private var shortcutsScroll: NSScrollView?
  private var shortcutLayoutWidth: CGFloat = 0
  private let shortcutGroups = ["Chat", "Tabs and panes", "Terminal", "Window"]
  #if !FOX_STORE
    let search = NSSearchField()
    let navigation = NSScrollView()
    let sidebarHead = Surface()
    let matches = NSTextField(labelWithString: "")
    var hostTask: Task<Void, Never>?
    var hostGeneration = 0
    @objc private func refreshGitHub() {
      if page == .sourceControl { render() }
    }
    var remoteSetup: EngineSetup?
    var advancedExpanded = false
    var selectedAgent: String?
    var selectedAgentModel: String?
    static let permissionModes = [
      ("Ask for approval", "approval-required"), ("Accept edits", "auto-accept-edits"),
      ("Automatic", "auto"),
    ]
    static let mainPages: [Page] = [
      .general, .agents, .appearance, .keyboard, .chat, .learning, .computers, .permissions, .about,
    ]
    static let advancedPages: [Page] = [
      .maintenance, .tools, .scheduling, .worktrees, .sourceControl, .diagnostics, .more,
    ]
    static let pages = mainPages + advancedPages
    static func matches(_ query: String, in page: Page) -> Bool {
      let keywords: String
      switch page {
      case .general: keywords = "alerts notifications restore workspace chat width"
      case .agents: keywords = "providers installed sign in manage models options status"
      case .appearance:
        keywords = "theme color colour dark light oled text size chat width terminal"
      case .keyboard: keywords = "shortcuts keybindings terminal prefix option meta quick entry"
      case .chat: keywords = "threads default agent model permissions prompt suggestions composer send return"
      case .scheduling: keywords = "jobs tasks timer"
      case .worktrees: keywords = "checkout cleanup storage branch"
      case .sourceControl: keywords = "git github sign in pull merge"
      case .diagnostics: keywords = "processes memory cpu health"
      case .maintenance: keywords = "storage cleanup database"
      case .learning: keywords = "skills rules use undo changed"
      case .computers:
        keywords = "environments pair projects foxdb memory sync sharing & access clients sessions guest"
      case .permissions:
        keywords = "accessibility screen recording full disk access notifications microphone computer control super agent"
      case .tools: keywords = "MCP servers"
      case .about: keywords = "version licenses updates automatic downloads channel"
      case .more: keywords = "fallback browser web"
      default: keywords = ""
      }
      let index = page.rawValue + " " + keywords
      return query.split(whereSeparator: \.isWhitespace).allSatisfy {
        index.localizedStandardContains(String($0))
      }
    }
    private var commandMatches: [Command] {
      let terms = search.stringValue.split(whereSeparator: \.isWhitespace)
      return workspace.commands.filter { command in
        terms.allSatisfy {
          (command.title + " " + command.shortcut).localizedStandardContains(String($0))
        }
      }
    }
    var visiblePages: [Page] {
      if search.stringValue.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
        return Self.mainPages + (advancedExpanded ? Self.advancedPages : [])
      }
      return Self.pages.filter {
        Self.matches(search.stringValue, in: $0) || ($0 == .keyboard && !commandMatches.isEmpty)
      }
    }
    @objc func openSearchResult() {
      if let first = visiblePages.first { select(first) }
    }
    func select(_ item: Page) {
      page = item
      if Self.advancedPages.contains(item) { advancedExpanded = true }
      web = nil
      render()
    }
  #endif
  #if FOX_STORE
    private var generalScroll: OverlayScroll?
  #endif
  func controlTextDidChange(_ notification: Notification) {
    if notification.object as? NSSearchField === shortcutSearch { filterShortcuts() }
    #if !FOX_STORE
      if notification.object as? NSSearchField === search { renderSelection() }
    #endif
  }
  var idealSize: NSSize {
    #if !FOX_STORE
      if page != .more { return NSSize(width: 720, height: 608) }
    #endif
    return NSSize(
      width: web == nil ? 570 : 880,
      height: web != nil
        ? 650 : page == .general ? 540 : page == .keys || page == .agents ? 450 : 375)
  }
  init(_ workspace: Workspace) {
    self.workspace = workspace
    super.init(frame: .zero)
    origin.stringValue = workspace.p.origin
    origin.placeholderString = "Fox web server URL"
    origin.setAccessibilityLabel("Fox web server URL")
    #if !FOX_STORE
      search.placeholderString = "Search Settings"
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
      NotificationCenter.default.addObserver(
        self, selector: #selector(refreshGitHub), name: .nativeGitHubStatusNeedsRefresh, object: nil)
    #endif
    shortcutSearch.placeholderString = NativeStrings.text("Search Shortcuts")
    shortcutSearch.setAccessibilityLabel(NativeStrings.text("Search Shortcuts"))
    shortcutSearch.delegate = self
    render()
  }
  required init?(coder: NSCoder) { fatalError() }
  override func viewDidMoveToWindow() {
    super.viewDidMoveToWindow()
    window?.tintTitleBar(workspace.s.canvas)
    #if FOX_STORE
      window?.setContentSize(idealSize)
    #else
      if workspace.live, let window, window.contentView?.bounds.height == 275 {
        window.setContentSize(idealSize)
      }
      if workspace.live, let window {
        window.styleMask.insert(.resizable)
        window.contentMinSize = NSSize(width: 620, height: 500)
      }
    #endif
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
    if let owner = workspace.owner {
      workspace.commands = owner.catalog()
      if workspace.live {
        for child in owner.children {
          #if FOX_STORE
            child.workspace.apply(p)
          #else
            child.workspace.applySettings(p)
          #endif
          child.workspace.commands = child.catalog()
        }
        (owner.children.first { $0.main.isKeyWindow } ?? owner).installMenus()
        if old.quick != p.quick { owner.root.quick.configure(owner.root, enabled: p.quick == true) }
        owner.root.attention.refresh()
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
    #if FOX_STORE
      let items = Page.allCases.filter { $0 != .more }
      let inset: CGFloat = 16
    #else
      let items = visiblePages
      let inset: CGFloat = 1
      let browsing = search.stringValue.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
      let count = max(1, items.count + (browsing ? 1 : 0))
      selection.frame.size = NSSize(width: 188, height: CGFloat(count) * 35 + 8)
      if browsing {
        let group = SettingsSidebarButton(title: "", target: nil, action: nil)
        group.isBordered = false
        group.target = group
        group.action = #selector(ActionButton.invoke)
        group.run = { [weak self] in
          guard let self else { return }
          advancedExpanded.toggle()
          renderSelection()
          window?.recalculateKeyViewLoop()
        }
        group.setAccessibilityLabel("Advanced")
        group.setAccessibilityExpanded(advancedExpanded)
        let arrow = NSImageView()
        arrow.image = NSImage(
          systemSymbolName: advancedExpanded ? "chevron.down" : "chevron.right",
          accessibilityDescription: nil)
        arrow.contentTintColor = s.muted
        arrow.imageScaling = .scaleProportionallyDown
        arrow.setAccessibilityElement(false)
        let label = s.label("Advanced", -2, s.text, .semibold)
        label.setAccessibilityElement(false)
        group.put(arrow, 9, 9, 18, 14)
        group.put(label, 35, 6, 130, 20)
        selection.put(group, 9, inset + CGFloat(Self.mainPages.count) * 35, 170, 32)
      }
      matches.stringValue = items.isEmpty ? "No matching settings" : ""
      matches.textColor = s.muted
      if items.isEmpty { selection.put(matches, 12, inset, 164, 30) }
    #endif
    for (i, item) in items.enumerated() {
      let icon: String
      switch item {
      case .general: icon = "gearshape"
      case .appearance: icon = "circle.lefthalf.filled"
      case .chat: icon = "bubble.left"
      case .agents: icon = "person.2"
      case .terminal: icon = "terminal"
      case .keys: icon = "keyboard"
      case .permissions: icon = "lock.shield"
      case .more: icon = "globe"
      #if !FOX_STORE
        case .keyboard: icon = "keyboard"
        case .maintenance: icon = "internaldrive"
        case .learning: icon = "book"
        case .computers: icon = "desktopcomputer"
        case .tools: icon = "wrench.and.screwdriver"
        case .scheduling: icon = "clock"
        case .worktrees: icon = "arrow.triangle.branch"
        case .sourceControl: icon = "point.3.connected.trianglepath.dotted"
        case .diagnostics: icon = "waveform.path.ecg"
        case .about: icon = "info.circle"
      #endif
      }
      #if FOX_STORE
        let b = s.button(item.rawValue, icon) { [weak self] in
          self?.page = item
          self?.web = nil
          self?.render()
        }
      #else
        let b = SettingsSidebarButton(title: "", target: nil, action: nil)
        b.isBordered = false
        b.setAccessibilityLabel(item.rawValue)
        b.target = b
        b.action = #selector(ActionButton.invoke)
        b.run = { [weak self] in self?.select(item) }
        let label = s.label(
          item.rawValue, -2, item == page ? s.accent : s.text,
          item == page ? .semibold : .regular)
        label.setAccessibilityElement(false)
        let image = NSImageView()
        image.image = NSImage(systemSymbolName: icon, accessibilityDescription: nil)
        image.imageScaling = .scaleProportionallyDown
        image.contentTintColor = item == page ? s.accent : s.muted
        image.setAccessibilityElement(false)
        b.addSubview(label)
        b.addSubview(image)
        image.frame = NSRect(x: 9, y: 8, width: 18, height: 16)
        label.frame = NSRect(x: 35, y: 6, width: 130, height: 20)
      #endif

      b.alignment = .left
      b.imagePosition = .imageLeading
      b.font = s.font(-2, item == page ? .semibold : .regular)
      b.setAccessibilitySelected(item == page)
      if item == page {
        #if FOX_STORE
          b.paint(s.accent.withAlphaComponent(0.2), 7)
        #else
          b.paint(s.accent.withAlphaComponent(0.15), 8, s.accent.withAlphaComponent(0.20))
        #endif
        b.contentTintColor = s.accent
      }
      #if FOX_STORE
        let rowWidth: CGFloat = 133
      #else
        let rowWidth: CGFloat = 170
      #endif
      #if FOX_STORE
        let offset = i
      #else
        let offset = i + (browsing && i >= Self.mainPages.count ? 1 : 0)
      #endif
      selection.put(b, 9, inset + CGFloat(offset) * 35, rowWidth, 32)
    }
  }
  func render() {
    shortcutsScroll = nil
    shortcutLayoutWidth = 0
    #if !FOX_STORE
      hostTask?.cancel()
      hostGeneration += 1
    #endif
    #if FOX_STORE
      generalScroll = nil
    #endif
    let focusTheme = window?.firstResponder is ThemePicker
    subviews = []
    let s = workspace.s
    let p = workspace.p
    appearance = workspace.appearance
    paint(s.canvas)
    window?.tintTitleBar(s.canvas)
    renderSelection()
    #if FOX_STORE
      addSubview(selection)
    #else
      navigation.paint(s.sidebar)
      addSubview(navigation)
    #endif
    addSubview(s.label(NativeStrings.text(page.rawValue), 5, nil, .semibold))
    #if !FOX_STORE
      let nativeRows: SettingsRows?
      switch page {
      case .general, .appearance, .keys, .keyboard, .terminal, .more:
        let rows = SettingsRows(s)
        addSubview(rows)
        nativeRows = rows
      default: nativeRows = nil
      }
    #endif
    func row(_ name: String, _ control: NSView) {
      #if !FOX_STORE
        if let nativeRows {
          let icons = [
            "Background alerts": "bell", "Chat width": "text.alignleft",
            "Requests": "bell.badge", "Finished runs": "checkmark.circle",
            "Failed runs": "exclamationmark.circle", "Notification sound": "speaker.wave.2",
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
            "Background alerts": "Get notified about requests and run outcomes.",
            "Reopen tabs and panes": "Restore your workspace when Fox starts.",
            "Send message with": "Shift-Return adds a new line.",
            "Default permissions": "Used when a new chat starts.",
          ]
          nativeRows.item(
            NativeStrings.text(name), states[name] ?? "", icon: icons[name] ?? "keyboard", controls: [control])
          return
        }
      #endif
      let container = Surface()
      container.paint(s.panel, 8)
      let ink = (control as? NSControl)?.isEnabled == false ? s.muted : s.text
      container.subviews = [s.label(NativeStrings.text(name), -1, ink), control]
      #if FOX_STORE
        if page == .general {
          if generalScroll == nil {
            let scroll = OverlayScroll()
            scroll.drawsBackground = false
            scroll.hasVerticalScroller = true
            scroll.documentView = Surface()
            generalScroll = scroll
            addSubview(scroll)
          }
          generalScroll?.documentView?.addSubview(container)
          return
        }
      #endif
      addSubview(container)
    }
    func note(_ text: String) {
      #if !FOX_STORE
        if let nativeRows {
          nativeRows.text(text)
          return
        }
      #endif
      let v = NSTextField(wrappingLabelWithString: text)
      v.font = s.font(-2)
      v.textColor = s.muted
      #if FOX_STORE
        if page == .general, let doc = generalScroll?.documentView {
          doc.addSubview(v)
          return
        }
      #endif
      addSubview(v)
    }
    switch page {
    case .general:
      #if !FOX_STORE
        nativeRows?.section("Notifications")
      #endif
      row(
        "Background alerts",
        SettingsSwitch("Background alerts", on: p.alerts == true) { [weak self] value in
          Task { @MainActor in
            let allowed = value
              ? try? await UNUserNotificationCenter.current().requestAuthorization(options: [
                .alert, .badge, .sound,
              ]) : false
            self?.change { $0.alerts = allowed == true }
          }
        })
      for kind in AttentionKind.allCases {
        row(kind.title, SettingsSwitch(kind.title, on: p.alertKindEnabled(kind), enabled: p.alerts == true) {
          [weak self] value in
          self?.change {
            var kinds = $0.alertKinds ?? [:]
            kinds[kind.rawValue] = value
            $0.alertKinds = kinds
          }
        })
      }
      let sound = Choice(
        "Notification sound", ["Default", "Glass", "Pop", "Silent"], p.alertSound ?? "Default"
      ) { [weak self] value in
        self?.change { $0.alertSound = value }
      }
      sound.isEnabled = p.alerts == true
      row("Notification sound", sound)
      #if !FOX_STORE
        nativeRows?.section("Workspace")
      #endif
      let system = NativeStrings.text("System")
      let languages = NativeStrings.languages.map {
        (id: $0, label: Locale(identifier: $0).localizedString(forIdentifier: $0) ?? $0)
      }
      let label = NativeStrings.text("Language")
      row(label, Choice(label, [system] + languages.map(\.label),
        languages.first { $0.id == p.language }?.label ?? system) { [weak self] selected in
          self?.change { $0.language = languages.first { $0.label == selected }?.id }
        })
      row(
        "Chat width",
        Choice("Chat width", ["Wide", "Standard"], p.wide == false ? "Standard" : "Wide") {
          [weak self] value in self?.change { $0.wide = value == "Wide" }
        })
      row(
        "Reopen tabs and panes",
        SettingsSwitch("Reopen tabs and panes", on: p.restore) { [weak self] value in
          self?.change { $0.restore = value }
        })
      #if FOX_STORE
        row(
          "Send message with",
          Choice("Send message with", ["Return", "⌘ Return"], p.sendReturn ? "Return" : "⌘ Return") {
            [weak self] choice in self?.change { $0.sendReturn = choice == "Return" }
          })
        note("Shift-Return always adds a line.")
      #endif
    case .appearance:
      #if !FOX_STORE
        nativeRows?.section("Theme")
      #endif
      let picker = ThemePicker(p) { [weak self] look in self?.change { $0.look = look } }
      row("Theme", picker)
      if focusTheme { window?.makeFirstResponder(picker) }
      let shownMode: Mode = p.look.hasModes ? p.mode : (s.dark ? .dark : .light)
      let modes = Choice("Mode", Mode.allCases.map(\.rawValue), shownMode.rawValue) {
        [weak self] choice in self?.change { $0.mode = Mode(rawValue: choice) ?? .system }
      }
      modes.isEnabled = p.look.hasModes
      row("Mode", modes)
      if !p.look.hasModes {
        let reason = s.dark ? "This theme is always dark." : "This theme is always light."
        modes.toolTip = reason
        #if !FOX_STORE
          nativeRows?.text(reason)
        #endif
      }
      row(
        "Text size",
        Choice("Text size", (12...22).map(String.init), String(p.size)) { [weak self] choice in
          self?.change { $0.size = Int(choice) ?? 15 }
        })
      #if FOX_STORE
        if !p.look.hasModes, let reason = modes.toolTip { note(reason) }
      #else
        row(
          "Terminal colors",
          Choice(
            "Terminal colors", TerminalColors.allCases.map(\.rawValue),
            (p.terminalColors ?? .matchTheme).rawValue
          ) { [weak self] choice in
            self?.change { $0.terminalColors = TerminalColors(rawValue: choice) }
          })
        nativeRows?.section("Preview")
        nativeRows?.preview(SettingsPreview(style: s, colors: p.terminalColors ?? .matchTheme))
      #endif
    case .chat:
      #if FOX_STORE
        showThreadDefaults(row: row, note: note)
      #else
        showHostPage()
      #endif
    case .agents:
      #if !FOX_STORE
        showAgents()
      #else
        if workspace.providers.isEmpty {
          note("No agents reported. Check the connection and server settings.")
          break
        }
        let list = NSScrollView()
        let doc = Surface()
        doc.frame = NSRect(x: 0, y: 0, width: 365, height: CGFloat(workspace.providers.count) * 44)
        doc.autoresizingMask = [.width]
        for (i, provider) in workspace.providers.enumerated() {
          let y = CGFloat(i) * 44
          doc.put(ProviderLogo.view(provider.icon(s)), 6, y + 8, 16, 16)
          doc.put(s.label(provider.title, -1), 32, y, 197, 32)
          let state = provider.status ?? "Unknown"
          let value = s.label(
            state.capitalized, -2, state == "ready" ? s.green : state == "error" ? s.red : s.muted)
          value.alignment = .right
          doc.put(value, 235, y, 115, 32)
        }
        list.documentView = doc
        list.hasVerticalScroller = true
        list.drawsBackground = false
        addSubview(list)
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
    #if !FOX_STORE
      case .keyboard:
        terminalTypography(row: row)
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
        row(
          "Option as Meta",
          SettingsSwitch("Option as Meta", on: p.optionMeta == true) {
            [weak self] value in self?.change { $0.optionMeta = value }
          })
        showShortcuts(row: row)
      case .maintenance, .learning, .computers, .tools, .scheduling, .worktrees,
        .sourceControl, .diagnostics, .about:
        showHostPage()
    #endif
    case .permissions:
      #if !FOX_STORE
        showPermissions()
      #else
      let list = NSScrollView()
      let doc = Surface()
      let scopes = workspace.permissions.sorted()
      if scopes.isEmpty {
        note(
          workspace.connected
            ? "The server reported no access scopes." : "Reconnect to see session permissions.")
        break
      }
      doc.frame = NSRect(x: 0, y: 0, width: 365, height: CGFloat(scopes.count) * 30 + 40)
      doc.autoresizingMask = [.width]
      doc.put(s.label("Granted by this server for the current session", -2, s.muted), 6, 0, 350, 26)
      for (i, scope) in scopes.enumerated() {
        doc.put(s.label(scope, -2), 6, 36 + CGFloat(i) * 30, 350, 26)
      }
      list.documentView = doc
      list.hasVerticalScroller = true
      list.drawsBackground = false
      addSubview(list)
      #endif
    case .more:
      let routes = [
        "general", "access", "appearance", "archived", "beta", "browser", "chat",
        "computer-control", "connections", "devices", "diagnostics", "diffs", "integrations",
        "keybindings", "labs", "learning", "maintenance", "open-source-licenses", "projects",
        "providers", "scheduled-tasks", "secrets", "snap-shot", "source-control", "storage",
        "threads", "tools", "voice", "worktrees", "about",
      ]
      #if FOX_STORE
        let choose = Choice("Web settings page", routes, routeName) { [weak self] route in
          self?.navigate(route)
        }
        row("Fox web server", origin)
        row("Open settings for", choose)
        let button = s.button("Open Web Settings") { [weak self] in
          self?.navigate(choose.titleOfSelectedItem ?? "general")
        }
        button.isBordered = true
        addSubview(button)
        if let web {
          addSubview(web)
        } else {
          note(
            "Use your Fox web address. Choose Providers to connect an agent, Devices to review access or Scheduled Tasks to manage automations."
          )
        }
      #else
        let choose = Choice("Web settings page", routes, routeName) { [weak self] route in
          self?.routeName = route
        }
        if let nativeRows {
          nativeRows.section("Fox web client")
          nativeRows.item(
            "Server address", "Use a paired Fox web origin.", icon: "globe", controls: [origin])
          let open = nativeRows.action("Open", for: "web settings") { [weak self] in
            self?.navigate(choose.titleOfSelectedItem ?? "general")
          }
          nativeRows.item(
            "Settings page", "Open additional settings in the web client.", icon: "gearshape",
            controls: [choose, open])
        }
        if let web { addSubview(web) }
      #endif

    }
    #if !FOX_STORE
      sidebarHead.paint(s.sidebar)
      addSubview(sidebarHead)
      addSubview(search)
    #endif
    #if FOX_STORE
      window?.setContentSize(idealSize)
    #endif
    window?.recalculateKeyViewLoop()
    needsLayout = true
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
    let modelPicker = Choice("Default model", modelTitles, modelIndex.map { modelTitles[$0] } ?? "") {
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
    let fonts = Set(families + ["Menlo", selected]).sorted { $0.localizedStandardCompare($1) == .orderedAscending }
    let size = p.terminalFontSize ?? 14
    row("Terminal font", Choice("Terminal font", fonts, selected) {
      [weak self] font in self?.change { $0.terminalFont = font }
    })
    row("Terminal font size", Choice("Terminal font size", (9...32).map(String.init), String(size)) {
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
      let index = NativeStrings.text(command.title) + " " + command.shortcut + " " + NativeStrings.text(shortcutGroup(command))
      return query.allSatisfy { index.localizedStandardContains(String($0)) }
    }
    doc.subviews = []
    var y: CGFloat = 0
    let width = max(280, list.bounds.width)
    shortcutLayoutWidth = list.bounds.width
    for group in shortcutGroups {
      let commands = matching.filter { shortcutGroup($0) == group }
      guard !commands.isEmpty else { continue }
      let heading = s.label(NativeStrings.text(group), -1, s.muted, .semibold)
      doc.put(heading, 8, y + 5, width - 16, 24)
      heading.autoresizingMask = [.width]
      y += 31
      for command in commands {
        let name = s.label(NativeStrings.text(command.title), -2)
        name.toolTip = NativeStrings.text(command.title)
        name.autoresizingMask = [.width]
        doc.put(name, 8, y, width - 125, 30)
        let button = ShortcutButton()
        button.title = command.shortcut.isEmpty ? "Set…" : command.shortcut
        button.toolTip = button.title
        button.setAccessibilityLabel(command.title + " shortcut. Delete resets.")
        button.isBordered = false
        button.alignment = .right
        button.contentTintColor = s.accent
        button.autoresizingMask = [.minXMargin]
        button.record = { [weak self] in self?.assign($0, to: command) ?? false }
        doc.put(button, width - 114, y, 102, 30)
        y += 31
      }
    }
    if matching.isEmpty {
      doc.put(s.label(NativeStrings.text("No matching shortcuts"), -2, s.muted), 8, 5, width - 16, 26)
      y = 36
    }
    doc.frame.size = NSSize(width: width, height: y)
    list.contentView.scroll(to: .zero)
  }

  private func shortcutGroup(_ command: Command) -> String {
    if command.group == "Terminal" || command.title.localizedStandardContains("Terminal") { return "Terminal" }
    if ["Tab", "Pane"].contains(command.group) || command.title.localizedStandardContains("Tab") {
      return "Tabs and panes"
    }
    return command.group == "Chat" ? "Chat" : "Window"
  }
  var routeName = "general"
  func navigate(_ route: String) {
    routeName = route
    guard let url = webAddress(origin.stringValue), url.query == nil, url.fragment == nil else {
      origin.placeholderString = "Enter an HTTP or HTTPS base URL"
      origin.stringValue = ""
      return
    }
    workspace.p.origin = url.absoluteString
    #if FOX_STORE
      web = Browser(workspace.s, url.appending(path: "settings/" + route).absoluteString)
    #else
      let fallback = Browser(workspace.s)
      fallback.usesPreviewControls = false
      fallback.address.stringValue = url.appending(path: "settings/" + route).absoluteString
      fallback.loadPage()
      web = fallback
    #endif
    render()
  }
  override func layout() {
    super.layout()
    let w = bounds.width
    #if FOX_STORE
      let sidebar: CGFloat = 151
      let left: CGFloat = 172
      let titleX: CGFloat = 173
    #else
      let sidebar: CGFloat = 188
      let left = sidebar + 22
      let titleX = left
      let top: CGFloat = search.superview === self ? 54 : 14
      put(sidebarHead, 0, 0, sidebar, top)
      if search.superview === self { put(search, 12, 16, 164, 26) }
      put(navigation, 0, top, sidebar, bounds.height - top)
      selection.frame.size.height = max(navigation.contentSize.height, selection.frame.height)
      if let rows = subviews.compactMap({ $0 as? SettingsRows }).first {
        let width = min(744, max(0, w - sidebar - 28))
        let x = sidebar + floor((w - sidebar - width) / 2)
        put(subviews[1], x + 14, 17, width - 28, 32)
        if let web {
          put(rows, x, 62, width, 166)
          put(web, x + 6, 229, width - 12, bounds.height - 245)
        } else if let shortcutsScroll {
          let controlsHeight: CGFloat = page == .keyboard ? 252 : 65
          put(rows, x, 62, width, controlsHeight)
          let y = 66 + controlsHeight
          put(shortcutSearch, x + 7, y, width - 14, 26)
          put(shortcutsScroll, x + 7, y + 33, width - 14, bounds.height - y - 41)
          if shortcutLayoutWidth != shortcutsScroll.bounds.width { filterShortcuts() }
        } else {
          put(rows, x, 62, width, bounds.height - 69)
        }
        return
      }
    #endif
    #if FOX_STORE
      put(selection, 0, 0, sidebar, bounds.height)
    #endif
    put(subviews[1], titleX, 16, w - titleX - 25, 32)
    #if FOX_STORE
      if let generalScroll, let doc = generalScroll.documentView {
        put(generalScroll, left, 61, w - left - 15, bounds.height - 69)
        let width = generalScroll.contentSize.width
        var offset: CGFloat = 0
        for row in doc.subviews {
          if row is NSTextField {
            doc.put(row, 10, offset + 3, width - 20, 31)
            offset += 35
          } else {
            doc.put(row, 0, offset, width, 50)
            let middle = floor(width / 2)
            row.put(row.subviews[0], 12, 12, middle - 16, 26)
            row.put(row.subviews[1], middle, 12, middle - 12, 26)
            offset += 54
          }
        }
        doc.frame.size = NSSize(width: width, height: offset)
        return
      }
    #endif
    var y: CGFloat = 61
    for v in subviews.dropFirst(2) {
      #if !FOX_STORE
        if v === search || v === sidebarHead { continue }
        if v is SettingsPreview {
          put(v, left, y + 8, w - left - 20, 164)
          continue
        }
      #endif
      if v === shortcutSearch {
        put(shortcutSearch, left, y, w - left - 20, 26)
        y += 33
      } else if v is NSScrollView || v is Browser {
        put(v, left, y, w - left - 20, bounds.height - y - 16)
        if v === shortcutsScroll && shortcutLayoutWidth != v.bounds.width { filterShortcuts() }
      } else if v is NSButton {
        put(v, w - 180, y, 148, 30)
        y += 40
      } else if let label = v as? NSTextField {
        let width = max(1, w - left - 30)
        if label.identifier?.rawValue == "Shortcut scopes" {
          let height = ceil(label.cell?.cellSize(
            forBounds: NSRect(x: 0, y: 0, width: width, height: 1000)).height ?? 0)
          put(label, left + 5, y + 6, width, height)
          y += height + 15
        } else {
          put(label, left + 5, y + 6, width, 74)
        }
      } else {
        put(v, left, y, w - left - 20, 50)
        let mid = floor(v.bounds.width / 2)
        v.put(v.subviews[0], 12, 12, mid - 16, 26)
        v.put(v.subviews[1], mid, 12, mid - 12, 26)
        y += 54
      }
    }
  }
}

#if !FOX_STORE
  private final class SettingsSidebarButton: ActionButton {
    override func hitTest(_ point: NSPoint) -> NSView? {
      super.hitTest(point) == nil ? nil : self
    }
  }
#endif
