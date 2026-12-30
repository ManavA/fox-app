import AppKit

extension Settings.Page {
  var icon: String {
    switch self {
    case .general: "slider.horizontal.3"
    case .appearance: "paintpalette"
    case .chat: "text.bubble"
    case .agents: "person.crop.rectangle"
    case .terminal: "terminal"
    case .keys, .keyboard: "keyboard"
    case .permissions: "cursorarrow.click.2"
    case .voice: "mic"
    case .about: "info.circle"
    case .access: "checkmark.shield"
    case .archived: "archivebox"
    case .browser: "globe"
    case .secrets: "key"
    case .labs: "flask"
    #if !FOX_STORE
      case .threads: "bubble.left.and.bubble.right"
      case .tools: "powerplug"
      case .learning: "graduationcap"
      case .projects: "rectangle.split.2x1"
      case .sourceControl: "arrow.triangle.branch"
      case .computers: "server.rack"
      case .scheduling: "calendar.badge.clock"
      case .snapshots: "camera.viewfinder"
      case .worktrees: "folder"
      case .maintenance, .diagnostics: "wrench.and.screwdriver"
      case .licenses: "doc.text"
    #endif
    }
  }
}

extension Settings.Page {
  var route: String {
    switch self {
    case .general: "general"
    case .appearance, .terminal: "appearance"
    case .chat: "chat"
    case .agents: "providers"
    case .keys, .keyboard: "keybindings"
    case .voice: "voice"
    case .access: "access"
    case .archived: "archived"
    case .about: "about"
    case .browser: "browser"
    case .secrets: "secrets"
    case .labs: "labs"
    #if FOX_STORE
      case .permissions: "session-access"
    #else
      case .threads: "threads"
      case .tools: "tools"
      case .learning: "learning"
      case .permissions: "computer-control"
      case .projects: "projects"
      case .sourceControl: "source-control"
      case .computers: "connections"
      case .scheduling: "scheduled-tasks"
      case .snapshots: "snap-shot"
      case .worktrees: "worktrees"
      case .maintenance: "maintenance"
      case .diagnostics: "diagnostics"
      case .licenses: "open-source-licenses"
    #endif
    }
  }

  var sidebarPage: Self {
    switch self {
    #if !FOX_STORE
      case .licenses: .about
      case .diagnostics: .maintenance
    #endif
    case .keys: .keyboard
    case .terminal: .appearance
    default: self
    }
  }

  #if !FOX_STORE
    var offersWebSettings: Bool {
      switch self {
      case .keys, .terminal, .keyboard, .secrets, .snapshots: false
      default: true
      }
    }
  #endif
}

extension Settings {
  struct NavGroup {
    var heading: String? = nil
    var advanced = false
    let pages: [Page]
  }

  static let sidebarWidth: CGFloat = 219
  #if FOX_STORE
    static let navGroups = [
      NavGroup(pages: [.general, .appearance, .chat, .keyboard, .voice]),
      NavGroup(heading: "Agents", pages: [.agents]),
      NavGroup(heading: "Projects & environments", pages: [.access, .permissions]),
      NavGroup(pages: [.archived, .about]),
      NavGroup(advanced: true, pages: [.browser, .secrets, .labs]),
    ]
  #else
    static let navGroups = [
      NavGroup(pages: [.general, .appearance, .chat, .keyboard, .voice]),
      NavGroup(heading: "Agents", pages: [.agents, .threads, .tools, .learning, .permissions]),
      NavGroup(
        heading: "Projects & environments", pages: [.projects, .sourceControl, .computers, .access]),
      NavGroup(pages: [.archived, .about]),
      NavGroup(
        advanced: true,
        pages: [.browser, .scheduling, .snapshots, .worktrees, .secrets, .maintenance, .labs]),
    ]

  #endif

  func pageIsAvailable(_ page: Page) -> Bool {
    return Self.pages.contains(page)
  }

  struct SearchResult {
    let page: Page
    let title: String
    let row: String?
    let keywords: String

    init(_ page: Page, _ title: String, _ keywords: String = "", row: String? = nil) {
      self.page = page
      self.title = title
      self.keywords = keywords
      self.row = row
    }

    static func row(_ page: Page, _ title: String, _ keywords: String = "") -> Self {
      Self(page, title, keywords, row: title)
    }
  }

  private static var searchableRows: [SearchResult] {
    let common: [SearchResult] = [
      .row(.general, "Background alerts", "notifications"),
      .row(.general, "Needs you", "thread notifications request approval sound"),
      .row(.general, "Done", "thread notifications finished"),
      .row(.general, "Failed", "thread notifications failed"),
      .row(.general, "Alert panel", "notification status menu"),
      .row(.general, "Delete confirmation", "confirm chat deletion"),
      .row(.general, "Unpin confirmation", "confirm chat unpinning"),
      .row(.general, "Archive confirmation", "confirm chat archiving"),
      .row(.general, "Project order", "sidebar sort manual"),
      .row(.general, "Working section", "sidebar working monitoring"),
      .row(.labs, "Agents by state", "sidebar status"),
      .row(.labs, "Group chats by project", "sidebar folders"),
      .row(.general, "Timestamp format", "clock time format"),
      .row(.general, "Language", "locale translation"),
      .row(.appearance, "Theme", "themes palette light dark"),
      SearchResult(.appearance, "Light or dark", "appearance mode light dark system", row: "Theme"),
      .row(.appearance, "Chat width", "wide full width column layout messages composer monitor"),
      .row(.chat, "Send shortcut", "enter return command ctrl multiline prompt new line composer"),
      .row(.chat, "Diff layout", "stacked unified split side by side changes"),
      .row(.keyboard, "Terminal prefix key", "keyboard terminal shortcuts"),
      .row(.voice, "Cleanup model", "voice speech dictation model"),
      .row(.voice, "Microphone", "voice sound audio input"),
    ]
    #if FOX_STORE
      return common
    #else
      return common + [
        .row(.appearance, "Terminal colors", "ansi palette theme ghostty iterm"),
        .row(.browser, "Search engine", "browser address search terms"),
        .row(.browser, "Default browser zoom", "browser percent zoom"),
        .row(.browser, "Default browser appearance", "browser theme dark light"),
        .row(.snapshots, "Enable snapshots", "screen capture attach window shortcut both shift"),
        .row(.snapshots, "Include app text in snapshots", "captured accessibility text controls"),
        .row(.threads, "Default agent", "provider model"),
        .row(.threads, "Default model", "agent provider model"),
        .row(.threads, "Default permissions", "approvals"),
        .row(.threads, "Suggest next prompt", "suggestions"),
        .row(.threads, "Auto-settle merged chats", "pull request merge"),
        .row(.threads, "Auto-settle inactive chats", "sidebar inactivity automatically"),
        .row(.threads, "Days of inactivity before auto-settle", "chat timeout activity sidebar"),
        .row(.threads, "Keep chats with a PR", "pull request inactivity"),
        .row(.threads, "Response streaming", "paragraph full turn"),
        .row(.agents, "Automatically update provider CLIs", "install version"),
        .row(.agents, "Refresh provider status", "provider health"),
        .row(.sourceControl, "GitHub", "account sign in source control"),
        .row(.maintenance, "Continue chats after restarts", "updates resume interrupted"),
        .row(
          .maintenance, "Keep awake while agents work",
          "caffeinate sleep prevent stay awake power laptop lid inhibit"),
        .row(.maintenance, "Keep terminals running when Fox restarts", "restart terminal"),
        .row(.maintenance, "Check provider versions", "updates"),
        .row(.permissions, "Full Disk Access", "macOS permission protected folders"),
        .row(.worktrees, "Worktrees folder", "worktree location directory path"),
        .row(.about, "Open-source licenses", "licences acknowledgements"),
        .row(.about, "Privacy policy", "telemetry guide"),
      ]
    #endif
  }

  static func searchResults(_ value: String) -> [SearchResult] {
    let terms = value.split(whereSeparator: \.isWhitespace)
    guard !terms.isEmpty else { return [] }
    let all = searchableRows + pages.map { SearchResult($0, $0.rawValue) }
    return Array(
      all.filter { item in
        let index = [item.title, item.page.rawValue, item.keywords].joined(separator: " ")
        return terms.allSatisfy { index.localizedStandardContains(String($0)) }
      }.prefix(35))
  }

  #if !FOX_STORE
    func configureFallback() {
      fallback = nil
      guard page.offersWebSettings else { return }
      let open = workspace.s.button("Open this page in Web Settings", "arrow.up.right.square") {
        [weak self] in
        guard let self else { return }
        let saved = webAddress(workspace.p.origin) ?? workspace.owner?.destination?.base
        if let saved, saved.query == nil, saved.fragment == nil {
          NSWorkspace.shared.open(saved.appending(path: "settings/" + page.route))
        }
      }
      open.imagePosition = .imageLeading
      open.isBordered = true
      open.isEnabled = webAddress(workspace.p.origin) != nil || workspace.owner?.destination != nil
      open.toolTip = open.isEnabled ? nil : "Connect to your Fox environment first."
      fallback = open
      addSubview(open)
    }

    func layoutFallback(sidebar: CGFloat) -> CGFloat {
      guard let fallback else { return bounds.height }
      put(fallback, sidebar + 22, bounds.height - 38, 235, 28)
      return bounds.height - 40
    }

  #endif

  struct DeviceSetting {
    let key: String
    let title: String
    let changed: (Preferences) -> Bool
    let restore: (inout Preferences) -> Void

    init<Value: Equatable>(
      _ key: String, _ title: String, _ path: WritableKeyPath<Preferences, Value>
    ) {
      let value = Preferences()[keyPath: path]
      self.key = key
      self.title = title
      changed = { $0[keyPath: path] != value }
      restore = { $0[keyPath: path] = value }
    }
  }

  static let deviceSettings: [DeviceSetting] = {
    var settings = [
      DeviceSetting("look", "Theme", \.look),
      DeviceSetting("lightTheme", "Light theme", \.lightTheme),
      DeviceSetting("darkTheme", "Dark theme", \.darkTheme),
      DeviceSetting("mode", "Mode", \.mode),
      DeviceSetting("language", "Language", \.language),
      DeviceSetting("wide", "Chat width", \.wide),
      DeviceSetting("sendReturn", "Send shortcut", \.sendReturn),
      DeviceSetting("diffLayout", "Diff layout", \.diffLayout),
      DeviceSetting("browserDefaultZoomFactor", "Default browser zoom", \.browserDefaultZoomFactor),
      DeviceSetting(
        "browserDefaultAppearance", "Default browser appearance", \.browserDefaultAppearance),
      DeviceSetting("browserSearchEngine", "Search engine", \.browserSearchEngine),
      DeviceSetting("browserCustomSearchUrl", "Custom search URL", \.browserCustomSearchUrl),
      DeviceSetting("needsYouAlert", "Needs you", \.needsYouAlert),
      DeviceSetting("doneAlert", "Done", \.doneAlert),
      DeviceSetting("failedAlert", "Failed", \.failedAlert),
      DeviceSetting("confirmThreadDelete", "Delete confirmation", \.confirmThreadDelete),
      DeviceSetting("confirmThreadUnpin", "Unpin confirmation", \.confirmThreadUnpin),
      DeviceSetting("confirmThreadArchive", "Archive confirmation", \.confirmThreadArchive),
      DeviceSetting("sidebarProjectSortOrder", "Project order", \.sidebarProjectSortOrder),
      DeviceSetting("sidebarAgentsByState", "Agents by state", \.sidebarAgentsByState),
      DeviceSetting("sidebarWorkingShelfEnabled", "Working section", \.sidebarWorkingShelfEnabled),
      DeviceSetting("boringSidebarEnabled", "Group chats by project", \.boringSidebarEnabled),
      DeviceSetting("timestampFormat", "Timestamp format", \.timestampFormat),
      DeviceSetting("attentionPanelEnabled", "Alert panel", \.attentionPanelEnabled),
      DeviceSetting("alerts", "Legacy alerts", \.alerts),
      DeviceSetting("alertKinds", "Per-event notifications", \.alertKinds),
      DeviceSetting("alertSound", "Notification sound", \.alertSound),

    ]
    #if !FOX_STORE
      settings.append(DeviceSetting("terminalColors", "Terminal colors", \.terminalColors))
      settings.append(contentsOf: [
        DeviceSetting("snapShotEnabled", "Enable snapshots", \.snapShotEnabled),
        DeviceSetting(
          "snapShotIncludeAccessibility", "Include app text in snapshots",
          \.snapShotIncludeAccessibility),
        DeviceSetting("snapShotPlaySound", "Capture sound", \.snapShotPlaySound),
        DeviceSetting("snapShotSound", "Capture sound", \.snapShotSound),
        DeviceSetting("snapShotFlash", "Flash captured window", \.snapShotFlash),
        DeviceSetting("snapShotAnimations", "Animate snapshots", \.snapShotAnimations),
      ])
    #endif
    return settings
  }()

  var changedDeviceSettings: [DeviceSetting] {
    Self.deviceSettings.filter { $0.changed(workspace.p) }
  }

  func restoreDeviceDefaults() {
    change { preferences in
      for setting in Self.deviceSettings { setting.restore(&preferences) }
    }
  }

  func confirmRestoreDeviceDefaults() {
    guard let window, !changedDeviceSettings.isEmpty else { return }
    let alert = NSAlert()
    alert.messageText = "Restore default settings?"
    alert.informativeText =
      "This will reset: " + changedDeviceSettings.map(\.title).joined(separator: ", ") + "."
    alert.addButton(withTitle: "Restore")
    alert.addButton(withTitle: "Cancel")
    alert.beginSheetModal(for: window) { [weak self] result in
      if result == .alertFirstButtonReturn { self?.restoreDeviceDefaults() }
    }
  }
}
