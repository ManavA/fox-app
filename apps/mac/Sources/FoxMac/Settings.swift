import AppKit
import FoxKit
import UserNotifications

final class Settings: Surface, NSSearchFieldDelegate {
  enum Page: String, CaseIterable {
    case general = "General"
    case appearance = "Appearance"
    case chat = "Chat"
    case agents = "Agents"
    case terminal = "Terminal"
    case keys = "Shortcuts"
    case permissions = "Access"
    #if !FOX_STORE
      case keyboard = "Keyboard shortcuts"
      case threads = "Threads"
      case maintenance = "Maintenance"
      case learning = "Learning"
      case sharing = "Sharing & access"
      case environments = "Environments"
      case tools = "Tools"
      case about = "About"
    #endif
    case more = "More"
  }
  var page: Page = .general
  let workspace: Workspace
  var web: Browser?
  let origin = NSTextField()
  let selection = Surface()
  #if !FOX_STORE
    let search = NSSearchField()
    let matches = NSTextField(labelWithString: "")
    var hostTask: Task<Void, Never>?
    var hostGeneration = 0
    var selectedAgent: String?
    var selectedAgentModel: String?
    static let permissionModes = [
      ("Ask for approval", "approval-required"), ("Accept edits", "auto-accept-edits"),
      ("Automatic", "auto"),
    ]
    static let pages: [Page] = [
      .general, .agents, .appearance, .keyboard, .threads, .maintenance, .learning,
      .sharing, .environments, .tools, .about,
    ]
    static func matches(_ query: String, in page: Page) -> Bool {
      let keywords: String
      switch page {
      case .general: keywords = "alerts notifications restore workspace send return"
      case .agents: keywords = "providers models options status"
      case .appearance:
        keywords = "theme color colour dark light oled text size chat width terminal"
      case .keyboard: keywords = "shortcuts keybindings terminal prefix option meta quick entry"
      case .threads: keywords = "default agent model permissions"
      case .maintenance: keywords = "storage cleanup database"
      case .learning: keywords = "skills rules use undo changed"
      case .sharing: keywords = "access clients permissions sessions"
      case .environments: keywords = "pair computers projects foxdb memory sync"
      case .tools: keywords = "MCP servers"
      case .about: keywords = "version licenses"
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
      Self.pages.filter {
        Self.matches(search.stringValue, in: $0) || ($0 == .keyboard && !commandMatches.isEmpty)
      }
    }
    @objc func openSearchResult() {
      if let first = visiblePages.first { select(first) }
    }
    func controlTextDidChange(_ notification: Notification) {
      if notification.object as? NSSearchField === search { renderSelection() }
    }
    func select(_ item: Page) {
      page = item
      web = nil
      render()
    }
  #endif
  var idealSize: NSSize {
    #if !FOX_STORE
      if page != .more { return NSSize(width: 720, height: 608) }
    #endif
    return NSSize(
      width: web == nil ? 570 : 880,
      height: web != nil
        ? 650 : page == .keys || page == .agents ? 450 : 375)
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
    #endif
    render()
  }
  required init?(coder: NSCoder) { fatalError() }
  override func viewDidMoveToWindow() {
    super.viewDidMoveToWindow()
    window?.setContentSize(idealSize)
  }
  func change(_ mutation: (inout Preferences) -> Void) {
    var p = workspace.p
    mutation(&p)
    let old = workspace.p
    #if FOX_STORE
      workspace.apply(p)
    #else
      workspace.applySettings(p)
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
      let items = page == .more ? [.more] : visiblePages
      let inset: CGFloat = 54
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
        case .threads: icon = "bubble.left"
        case .maintenance: icon = "internaldrive"
        case .learning: icon = "book"
        case .sharing: icon = "lock.shield"
        case .environments: icon = "desktopcomputer"
        case .tools: icon = "wrench.and.screwdriver"
        case .about: icon = "info.circle"
      #endif
      }
      let b = s.button("  " + item.rawValue, icon) { [weak self] in
        self?.page = item
        self?.web = nil
        self?.render()
      }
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
      selection.put(b, 9, inset + CGFloat(i) * 35, rowWidth, 32)
    }
  }
  func render() {
    #if !FOX_STORE
      hostTask?.cancel()
      hostGeneration += 1
    #endif
    subviews = []
    let s = workspace.s
    let p = workspace.p
    appearance = workspace.appearance
    paint(s.canvas)
    renderSelection()
    addSubview(selection)
    addSubview(s.label(page.rawValue, 5, nil, .semibold))
    func row(_ name: String, _ control: NSView) {
      let container = Surface()
      container.paint(s.panel, s.terminal ? 0 : 8)
      container.subviews = [s.label(name, -1), control]
      addSubview(container)
    }
    func note(_ text: String) {
      let v = NSTextField(wrappingLabelWithString: text)
      v.font = s.font(-2)
      v.textColor = s.text
      addSubview(v)
    }
    switch page {
    case .general:
      row(
        "Background alerts",
        Choice("Background alerts", ["On", "Off"], p.alerts == true ? "On" : "Off") {
          [weak self] value in
          Task { @MainActor in
            let allowed =
              value == "On"
              ? try? await UNUserNotificationCenter.current().requestAuthorization(options: [
                .alert, .badge,
              ]) : false
            self?.change { $0.alerts = allowed == true }
          }
        })
      row(
        "Chat width",
        Choice("Chat width", ["Wide", "Standard"], p.wide == false ? "Standard" : "Wide") {
          [weak self] value in self?.change { $0.wide = value == "Wide" }
        })
      row(
        "Reopen tabs and panes",
        Choice("Restore workspace", ["Yes", "No"], p.restore ? "Yes" : "No") { [weak self] choice in
          self?.change { $0.restore = choice == "Yes" }
        })
      row(
        "Send message with",
        Choice("Send message with", ["Return", "⌘ Return"], p.sendReturn ? "Return" : "⌘ Return") {
          [weak self] choice in self?.change { $0.sendReturn = choice == "Return" }
        })
      #if FOX_STORE
        note("Shift-Return always adds a line.")
      #else
        note("Shift-Return always adds a line.")
      #endif
    case .appearance:
      row(
        "Theme",
        Choice("Theme", Look.allCases.map(\.rawValue), p.look.rawValue) { [weak self] choice in
          self?.change { $0.look = Look(rawValue: choice) ?? .fox }
        })
      let modes = Choice("Appearance", Mode.allCases.map(\.rawValue), p.mode.rawValue) {
        [weak self] choice in self?.change { $0.mode = Mode(rawValue: choice) ?? .system }
      }
      modes.isEnabled = p.look == .fox || p.look == .oled
      row("Appearance", modes)
      row(
        "Text size",
        Choice("Text size", (12...22).map(String.init), String(p.size)) { [weak self] choice in
          self?.change { $0.size = Int(choice) ?? 15 }
        })
      #if FOX_STORE
        note(
          "Fox and OLED follow the selected appearance. Paper uses a warm light canvas. Terminal uses green monospaced text."
        )
      #else
        row(
          "Terminal colors",
          Choice(
            "Terminal colors", TerminalColors.allCases.map(\.rawValue),
            (p.terminalColors ?? .matchTheme).rawValue
          ) { [weak self] choice in
            self?.change { $0.terminalColors = TerminalColors(rawValue: choice) }
          })
        addSubview(SettingsPreview(style: s, colors: p.terminalColors ?? .matchTheme))
      #endif
    case .chat:
      showThreadDefaults(row: row, note: note)
    #if !FOX_STORE
      case .threads:
        let modes = Self.permissionModes
        let selected = modes.first { $0.1 == p.threadPermissions }?.0 ?? modes[0].0
        row(
          "Default permissions",
          Choice("Default permissions", modes.map { $0.0 }, selected) {
            [weak self] name in
            self?.change { $0.threadPermissions = modes.first { $0.0 == name }?.1 }
          })
        showThreadDefaults(row: row, note: note)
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
          if let image = provider.icon { doc.put(NSImageView(image: image), 6, y + 6, 20, 20) }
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
      row(
        "Prefix key",
        Choice("Prefix key", ["Off", "⌃B"], p.terminalPrefix == true ? "⌃B" : "Off") {
          [weak self] value in
          self?.change { $0.terminalPrefix = value == "⌃B" }
        })
      row(
        "Option as Meta",
        Choice("Option as Meta", ["Yes", "No"], p.optionMeta == true ? "Yes" : "No") {
          [weak self] value in
          self?.change { $0.optionMeta = value == "Yes" }
        })
      note(
        "⌘F searches history. ⇧⌘C starts copy mode. Enable ⌃B for pane shortcuts. Press it twice to send it to the shell."
      )
    case .keys:
      showShortcuts(row: row)
    #if !FOX_STORE
      case .keyboard:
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
          Choice("Option as Meta", ["Yes", "No"], p.optionMeta == true ? "Yes" : "No") {
            [weak self] value in self?.change { $0.optionMeta = value == "Yes" }
          })
        showShortcuts(row: row)
      case .maintenance, .learning, .sharing, .environments, .tools, .about:
        showHostPage()
    #endif
    case .permissions:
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
    case .more:
      let routes = [
        "general", "access", "appearance", "archived", "beta", "browser", "chat",
        "computer-control", "connections", "devices", "diagnostics", "diffs", "integrations",
        "keybindings", "labs", "learning", "maintenance", "open-source-licenses", "projects",
        "providers", "scheduled-tasks", "secrets", "snap-shot", "source-control", "storage",
        "threads", "tools", "voice", "worktrees", "about",
      ]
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
    }
    #if !FOX_STORE
      if page != .more { addSubview(search) }
    #endif
    window?.setContentSize(idealSize)
    window?.recalculateKeyViewLoop()
    needsLayout = true
  }
  private func showThreadDefaults(row: (String, NSView) -> Void, note: (String) -> Void) {
    let catalog = workspace.providers.filter { !$0.models.isEmpty }
    let selected = workspace.defaultModel
    let provider = catalog.first { $0.instanceId == selected?.instanceId }
    let picker = Choice("Default agent", catalog.map(\.instanceId), selected?.instanceId ?? "") {
      [weak self] id in
      self?.change {
        $0.agent = id
        #if FOX_STORE
          $0.model = catalog.first { $0.instanceId == id }?.models.first?.slug ?? ""
        #else
          $0.model =
            $0.agentModels?[id] ?? catalog.first { $0.instanceId == id }?.models.first?.slug ?? ""
        #endif
      }
    }
    row("Default agent", picker)
    row(
      "Default model",
      Choice("Default model", provider?.models.map(\.slug) ?? [], selected?.model ?? "") {
        [weak self] slug in
        self?.change {
          $0.model = slug
          #if !FOX_STORE
            $0.agentModels = ($0.agentModels ?? [:]).merging([$0.agent: slug]) { _, new in new }
          #endif
        }
      })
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
  private func showShortcuts(row: (String, NSView) -> Void) {
    let p = workspace.p
    let s = workspace.s
    row(
      "Global  ⌃⌥⌘Space",
      Choice("Global shortcut", ["Off", "Quick Entry"], p.quick == true ? "Quick Entry" : "Off") {
        [weak self] in
        let on = $0 == "Quick Entry"
        self?.change { $0.quick = on }
      })
    let list = NSScrollView()
    let doc = Surface()
    #if FOX_STORE
      let shortcuts = workspace.commands.sorted { !$0.key.isEmpty && $1.key.isEmpty }
    #else
      let filtered = commandMatches
      let shortcuts = (filtered.isEmpty ? workspace.commands : filtered)
        .sorted { !$0.key.isEmpty && $1.key.isEmpty }
    #endif
    doc.frame = NSRect(x: 0, y: 0, width: 365, height: CGFloat(shortcuts.count) * 32)
    doc.autoresizingMask = [.width]
    for (i, command) in shortcuts.enumerated() {
      let y = CGFloat(i) * 32
      doc.put(s.label(command.title, -2), 8, y, 235, 30)
      let button = ShortcutButton()
      button.title = command.shortcut.isEmpty ? "Set…" : command.shortcut
      button.toolTip = button.title
      button.setAccessibilityLabel(command.title + " shortcut. Delete resets.")
      button.isBordered = false
      button.contentTintColor = s.accent
      button.record = { [weak self] in self?.assign($0, to: command) ?? false }
      doc.put(button, 242, y, 112, 30)
    }
    list.documentView = doc
    list.hasVerticalScroller = true
    list.drawsBackground = false
    addSubview(list)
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
      if search.superview === self { put(search, 12, 16, 164, 26) }
    #endif
    put(selection, 0, 0, sidebar, bounds.height)
    put(subviews[1], titleX, 16, w - titleX - 25, 32)
    var y: CGFloat = 61
    for v in subviews.dropFirst(2) {
      #if !FOX_STORE
        if v === search { continue }
        if v is SettingsPreview {
          put(v, left, y + 8, w - left - 20, 164)
          continue
        }
      #endif
      if v is NSScrollView || v is Browser {
        put(v, left, y, w - left - 20, bounds.height - y - 16)
      } else if v is NSButton {
        put(v, w - 180, y, 148, 30)
        y += 40
      } else if v is NSTextField {
        put(v, left + 5, y + 6, w - left - 30, 74)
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
