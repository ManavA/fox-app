import AppKit
import FoxKit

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
    case .threads: "bubble.left.and.bubble.right"
      case .tools: "powerplug"
      case .learning: "graduationcap"
      case .projects: "rectangle.split.2x1"
      case .sourceControl: "arrow.triangle.branch"
      case .computers: "server.rack"
    #if !FOX_STORE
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
    case .threads: "threads"
      case .tools: "tools"
      case .learning: "learning"
      case .permissions: "computer-control"
      case .projects: "projects"
      case .sourceControl: "source-control"
      case .computers: "connections"
    #if !FOX_STORE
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
      case .general, .appearance, .chat, .keys, .terminal, .keyboard, .secrets, .snapshots, .projects, .sourceControl,
        .licenses: false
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

  static let sidebarWidth: CGFloat = 240
  #if FOX_STORE
    static let navGroups = [
      NavGroup(pages: [.general, .appearance, .chat, .keyboard, .voice]),
      NavGroup(heading: "Agents", pages: [.agents, .threads, .tools, .learning, .permissions]),
      NavGroup(heading: "Projects & environments", pages: [.projects, .sourceControl, .computers, .access]),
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
      .row(.general, "Needs you", "thread notifications request approval sound"),
      .row(.general, "Done", "thread notifications finished"),
      .row(.general, "Failed", "thread notifications failed"),
      .row(.general, "Alert panel", "notification status menu"),
      .row(.general, "Alert panel shortcut", "record global hotkey alerts"),
      .row(.general, "Phone", "phone alerts notifications push setup"),
      .row(.general, "Fox Connect join requests", "host machine notification"),
      .row(.general, "Navigation entries", "sidebar pull requests issues usage"),
      .row(.general, "Project grouping", "sidebar repository environments"),
      .row(.general, "Project order", "sidebar sort manual"),
      .row(.general, "Working section", "sidebar working monitoring"),
      .row(.general, "Unpin confirmation", "confirm chat unpinning"),
      .row(.general, "Archive confirmation", "confirm chat archiving"),
      .row(.general, "Delete confirmation", "confirm chat deletion"),
      .row(.general, "Quit shortcut", "command q hold press twice"),
      .row(.general, "Show usage consumed", "remaining limit bars"),
      .row(.general, "Language", "locale translation"),
      .row(.general, "Time format", "clock timestamp format"),
      .row(.general, "Telemetry", "privacy usage data"),
      .row(.general, "Super agent mode", "full access permission"),
      .row(.labs, "Group chats by project", "sidebar folders"),
      .row(.labs, "Agents by state", "sidebar status"),
      .row(.appearance, "Look", "standard terminal monospace font"),
      .row(.appearance, "Themes", "palette light dark"),
      .row(.appearance, "Search themes", "find built-in and custom colors"),
      .row(.appearance, "Color scheme", "appearance mode light dark system theme"),
      .row(.appearance, "Chat width", "wide full width column layout messages composer monitor"),
      .row(.appearance, "Interface font", "typography family system SF Pro"),
      .row(.appearance, "Monospace font", "terminal code diffs typeface"),
      .row(.appearance, "Monospace font size", "terminal code diffs typography"),
      .row(.appearance, "Contrast", "colors borders visibility"),
      .row(.appearance, "Glass opacity", "transparency menus composer"),
      .row(.appearance, "Shared panel width", "right panel size"),
      .row(.appearance, "HTML preview width", "match chat wide full"),
      .row(.appearance, "Sidebar chat rows", "customize sidebar"),
      .row(.appearance, "Effort display", "reasoning word bars"),
      .row(.appearance, "Render math", "latex tex equations"),
      .row(.appearance, "Animations", "motion snappy natural off panels"),
      .row(.appearance, "Cursor trail", "terminal animation"),
      .row(.appearance, "Smooth scrolling", "terminal animation"),
      .row(.appearance, "Light over copied text", "terminal copy flash"),
      .row(.appearance, "Environment identification", "artwork version"),
      .row(.appearance, "Code colors", "syntax theme"),
      .row(.appearance, "Word wrap", "long lines"),
      .row(.appearance, "Separate fonts", "prompt code terminal typography"),
      .row(.appearance, "Font smoothing", "grayscale"),
      .row(.appearance, "Prompt font", "composer"),
      .row(.appearance, "Code font", "monospace"),
      .row(.appearance, "Terminal font", "monospace"),
      .row(.appearance, "Terminal colors", "ansi palette"),
      .row(.appearance, "Readable terminal colors", "contrast"),
      .row(.appearance, "Terminal cursor", "blink shape"),
      .row(.appearance, "Compact tool steps", "terminal-like output"),
      .row(.appearance, "Command marks", "shell integration"),
      .row(.appearance, "Highlight terminal input", "shell integration"),
      .row(.appearance, "Terminal history", "scrollback"),
      .row(.appearance, "Paste confirmation", "terminal risky paste"),
      .row(.appearance, "Terminal close confirmation", "running program"),
      .row(.appearance, "Option as Alt", "terminal meta"),
      .row(.appearance, "Quick terminal", "global shortcut"),
      .row(.chat, "Send shortcut", "enter return command ctrl multiline prompt new line composer"),
      .row(.chat, "Rich text composer", "formatted Markdown bold italic"),
      .row(.chat, "Resize image attachments", "scale original dimensions pixels"),
      .row(.chat, "Show skills in slash menu", "composer advanced commands"),
      .row(.chat, "Follow-up behavior", "steer queue running message"),
      .row(.chat, "Open chats at your last message", "opening scroll conversation"),
      .row(.chat, "Chat detail", "brief normal everything thinking steps summaries"),
      .row(.chat, "Tool calls in chat", "hide successful zen commands edits"),
      .row(.chat, "Diff layout", "stacked unified split side by side changes"),
      .row(.chat, "Hide whitespace changes", "diff ignore spaces tabs"),
      .row(.chat, "Diff colors", "additions deletions red green blue orange"),
      .row(.chat, "Open subagents and side chats in", "panel main view"),
      .row(.chat, "Open file links in", "dialog panel"),
      .row(.chat, "Pin a pane", "window terminal changes files"),
      .row(.chat, "Default diff file state", "expanded collapsed"),
      .row(.chat, "Open subagents, pull requests, and changes panels proactively", "automatic inspector"),
      .row(.chat, "Open pull requests and issues in Fox", "links open externally"),
      .row(.chat, "Tabs", "window show hide tab bar"),
      .row(.chat, "Screen reader announcements", "accessibility voiceover chat messages status"),
      .row(.chat, "Screen reader window title", "accessibility voiceover chat status title"),
      .row(.keyboard, "Terminal prefix key", "keyboard terminal shortcuts"),
      .row(.keyboard, "Search keybindings", "find shortcuts commands"),
      .row(.voice, "Cleanup model", "voice speech dictation model"),
      .row(.voice, "Microphone", "voice sound audio input"),
      .row(.sourceControl, "Automatically pull", "source control repositories updates"),
      .row(.sourceControl, "Remove agent credits when merging", "coauthors pull requests"),
      .row(.sourceControl, "Default merge method", "squash rebase merge"),
      .row(.sourceControl, "GitHub", "account sign in source control"),
      .row(.sourceControl, "Linear", "issue trackers API key"),
      .row(.sourceControl, "Jira", "issue trackers API token"),
      .row(.sourceControl, "Commit and pull request writing", "templates conventional commit instructions"),
      .row(.sourceControl, "Review guides (beta)", "review guide model instructions"),
      .row(.sourceControl, "Follow pull request templates", "advanced commits pull requests"),
      .row(.sourceControl, "Source control writer model", "advanced commit messages branch name"),
    ]
    #if FOX_STORE
      return common
    #else
      return common + [
        .row(.browser, "Search engine", "browser address search terms"),
        .row(.browser, "Default browser zoom", "browser percent zoom"),
        .row(.browser, "Default browser appearance", "browser theme dark light"),
        .row(.snapshots, "Enable snapshots", "screen capture attach window shortcut both shift"),
        .row(.snapshots, "Include app text in snapshots", "captured accessibility text controls"),
        .row(.threads, "Default agent", "provider model"),
        .row(.threads, "Add project starts in", "base directory folder browse"),
        .row(.threads, "Clone into host folders", "ghq clone layout"),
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
        .row(.agents, "Show in Usage", "provider session history limits"),
        .row(.agents, "Launch settings", "provider command config account folder arguments"),
        .row(.agents, "Account", "provider sign in manage"),
        .row(.agents, "Model", "provider models capability"),
        .row(.maintenance, "Continue chats after restarts", "updates resume interrupted"),
        .row(
          .maintenance, "Keep awake while agents work",
          "caffeinate sleep prevent stay awake power laptop lid inhibit"),
        .row(.maintenance, "Keep terminals running when Fox restarts", "restart terminal"),
        .row(.maintenance, "Check provider versions", "updates"),
        .row(.permissions, "Full Disk Access", "macOS permission protected folders"),
        .row(.permissions, "Computer control", "screen apps access enable"),
        SearchResult(.permissions, "Computer control for Codex", "own computer use", row: "Codex"),
        .row(.tools, "Show servers from", "MCP discovered agent configurations"),
        .row(.tools, "Shared with the FoxDB on this computer", "index tools foxdb"),
        .row(.learning, "Recursive learning and self-improvement", "skill rules tests"),
        .row(.worktrees, "Worktrees folder", "worktree location directory path"),
        .row(.about, "Open-source licenses", "licences acknowledgements"),
        .row(.about, "Privacy policy", "telemetry guide"),
      ]
    #endif
  }

  static func searchResults(
    _ value: String, keybindings: SettingsKeybindings? = nil, localized: Bool = false
  ) -> [SearchResult] {
    let terms = value.split(whereSeparator: \.isWhitespace)
    guard !terms.isEmpty else { return [] }
    var seen = Set<String>()
    let shortcuts = keybindings?.keybindings.compactMap { rule in
      seen.insert(rule.command).inserted
        ? SearchResult.row(.keyboard, rule.label, rule.shortcut.source + " " + rule.command) : nil
    } ?? []
    let all = searchableRows + shortcuts + pages.map { SearchResult($0, $0.rawValue) }
    return all.filter { item in
      var words = [item.title, item.page.rawValue, item.keywords]
      if localized { words += [NativeStrings.text(item.title), NativeStrings.text(item.page.rawValue)] }
      let index = words.joined(separator: " ")
      return terms.allSatisfy { index.localizedStandardContains(String($0)) }
    }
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

    init<Value: Equatable>(
      _ key: String, _ title: String, _ path: WritableKeyPath<Preferences, Value?>, default value: Value
    ) {
      self.key = key
      self.title = title
      changed = { ($0[keyPath: path] ?? value) != value }
      restore = { $0[keyPath: path] = nil }
    }
  }

  static let deviceSettings: [DeviceSetting] = {
    var settings = [
      DeviceSetting("hiddenNavigationEntries", "Navigation entries", \.hiddenNavigationEntries, default: []),
      DeviceSetting("look", "Theme", \.look),
      DeviceSetting("appLook", "Look", \.appLook),
      DeviceSetting("lightTheme", "Light theme", \.lightTheme),
      DeviceSetting("darkTheme", "Dark theme", \.darkTheme),
      DeviceSetting("mode", "Follow system", \.mode),
      DeviceSetting("language", "Language", \.language, default: "en"),
      DeviceSetting("usageLimitsShowUsed", "Show usage consumed", \.usageLimitsShowUsed, default: false),
      DeviceSetting("timestampFormat", "Time format", \.timestampFormat, default: .locale),
      DeviceSetting("wide", "Chat width", \.wide),
      DeviceSetting("chatWidth", "Chat width", \.chatWidth),
      DeviceSetting("interfaceFont", "Interface font", \.interfaceFont),
      DeviceSetting("sendReturn", "Send shortcut", \.sendReturn),
      DeviceSetting("sendShortcut", "Send shortcut", \.sendShortcut),
      DeviceSetting("followUpBehavior", "Follow-up behavior", \.followUpBehavior),
      DeviceSetting("chatDetail", "Chat detail", \.chatDetail),
      DeviceSetting("toolCallVisibility", "Tool calls in chat", \.toolCallVisibility),
      DeviceSetting("openChatAtLastMessage", "Open chats at your last message", \.openChatAtLastMessage),
      DeviceSetting("resizeImageAttachments", "Resize image attachments", \.resizeImageAttachments),
      DeviceSetting("richTextComposer", "Rich text composer", \.richTextComposer),
      DeviceSetting("showSkillsInSlashMenu", "Show skills in slash menu", \.showSkillsInSlashMenu),
      DeviceSetting("showTabs", "Tabs", \.showTabs),
      DeviceSetting("screenReaderAnnouncements", "Screen reader announcements", \.screenReaderAnnouncements),
      DeviceSetting("screenReaderWindowTitle", "Screen reader window title", \.screenReaderWindowTitle),
      DeviceSetting("diffColors", "Diff colors", \.diffColors),
      DeviceSetting("diffIgnoreWhitespace", "Hide whitespace changes", \.diffIgnoreWhitespace),
      DeviceSetting("sideThreadOpenTarget", "Open subagents and side chats in", \.sideThreadOpenTarget),
      DeviceSetting("fileLinkOpenTarget", "Open file links in", \.fileLinkOpenTarget),
      DeviceSetting("pinnedWorkspacePane", "Pin a pane", \.pinnedWorkspacePane),
      DeviceSetting("diffFilesCollapsed", "Default diff file state", \.diffFilesCollapsed),
      DeviceSetting("proactivePanelsEnabled", "Open subagents, pull requests, and changes panels proactively", \.proactivePanelsEnabled),
      DeviceSetting("pullRequestLinksOpenInApp", "Open pull requests and issues in Fox", \.pullRequestLinksOpenInApp),
      DeviceSetting("diffLayout", "Diff layout", \.diffLayout),
      DeviceSetting("browserDefaultZoomFactor", "Default browser zoom", \.browserDefaultZoomFactor),
      DeviceSetting(
        "browserDefaultAppearance", "Default browser appearance", \.browserDefaultAppearance),
      DeviceSetting("browserSearchEngine", "Search engine", \.browserSearchEngine),
      DeviceSetting("browserCustomSearchUrl", "Custom search URL", \.browserCustomSearchUrl),
      DeviceSetting("needsYouAlert", "Needs you", \.needsYouAlert, default: .sound),
      DeviceSetting("doneAlert", "Done", \.doneAlert, default: .quiet),
      DeviceSetting("failedAlert", "Failed", \.failedAlert, default: .quiet),
      DeviceSetting("hostRequestNotificationsEnabled", "Fox Connect join requests", \.hostRequestNotificationsEnabled, default: true),
      DeviceSetting("sidebarProjectGroupingMode", "Project Grouping", \.sidebarProjectGroupingMode, default: .repository),
      DeviceSetting("sidebarProjectSortOrder", "Project order", \.sidebarProjectSortOrder, default: .updated),
      DeviceSetting("sidebarWorkingShelfEnabled", "Working section", \.sidebarWorkingShelfEnabled, default: true),
      DeviceSetting("confirmThreadUnpin", "Unpin confirmation", \.confirmThreadUnpin, default: false),
      DeviceSetting("confirmThreadArchive", "Archive confirmation", \.confirmThreadArchive, default: false),
      DeviceSetting("optionMeta", "Option as Meta", \.optionMeta, default: false),
      DeviceSetting("confirmThreadDelete", "Delete confirmation", \.confirmThreadDelete, default: true),
      DeviceSetting("confirmQuit", "Quit shortcut", \.confirmQuit, default: .hold),
      DeviceSetting("boringSidebarEnabled", "Group chats by project", \.boringSidebarEnabled),
      DeviceSetting("alerts", "Legacy alerts", \.alerts),
      DeviceSetting("alertKinds", "Per-event notifications", \.alertKinds),
      DeviceSetting("alertSound", "Notification sound", \.alertSound),

    ]
    #if !FOX_STORE
      settings.append(DeviceSetting("terminalColors", "Terminal colors", \.terminalColors))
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
    guard let window, window.attachedSheet == nil else { return }
    restoreDefaultsConfirmation()?.present(on: window)
  }

  func restoreDefaultsConfirmation() -> GeneralDialog? {
    guard !changedDeviceSettings.isEmpty else { return nil }
    return GeneralDialog.confirmation(workspace.s, title: "Restore default settings?",
      message: "This will reset: " + changedDeviceSettings.map { NativeStrings.text($0.title, language: workspace.p.language) }.joined(separator: ", ") + ".",
      action: "Confirm", destructive: true, language: workspace.p.language) { [weak self] in self?.restoreDeviceDefaults() }
  }
}
