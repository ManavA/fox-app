import AppKit
import FoxKit

extension Settings.Page {
  var icon: String {
    switch self {
    case .general: "slider.horizontal.3"
    case .appearance: "paintpalette"
    case .chat: "text.bubble"
    case .agents: "person.crop.rectangle"
    case .keyboard: "keyboard"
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
    case .localModels: "cpu"
    case .decisionEngine: "point.3.connected.trianglepath.dotted"
    case .scheduling: "calendar.badge.clock"
    case .worktrees: "folder"
    case .maintenance, .diagnostics: "wrench.and.screwdriver"
    case .licenses: "doc.text"
    #if !FOX_STORE
      case .snapshots: "camera.viewfinder"
    #endif
    }
  }
}

extension Settings.Page {
  var route: String {
    switch self {
    case .general: "general"
    case .appearance: "appearance"
    case .chat: "chat"
    case .agents: "providers"
    case .keyboard: "keybindings"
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
    case .localModels: "local-models"
    case .decisionEngine: "decision-engine"
    case .scheduling: "scheduled-tasks"
    case .worktrees: "worktrees"
    case .maintenance: "maintenance"
    case .diagnostics: "diagnostics"
    case .licenses: "open-source-licenses"
    #if !FOX_STORE
      case .snapshots: "snap-shot"
    #endif
    }
  }

  var sidebarPage: Self {
    switch self {
    case .licenses: .about
    case .diagnostics: .maintenance
    default: self
    }
  }

}

extension Settings {
  struct NavGroup {
    var heading: String? = nil
    var advanced = false
    let pages: [Page]
  }

  static let sidebarWidth = SettingsMeasures.sidebar
  #if FOX_STORE
    private static let snapshotPages: [Page] = []
  #else
    private static let snapshotPages: [Page] = [.snapshots]
  #endif
  static let navGroups = [
    NavGroup(pages: [.general, .appearance, .chat, .keyboard, .voice]),
    NavGroup(heading: "Agents", pages: [.agents, .threads, .tools, .learning, .localModels, .decisionEngine, .permissions]),
    NavGroup(heading: "Projects & computers", pages: [.projects, .sourceControl, .computers, .access]),
    NavGroup(pages: [.archived, .about]),
    NavGroup(advanced: true, pages: [.browser, .scheduling] + snapshotPages + [.worktrees, .secrets, .maintenance, .labs]),
  ]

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
      .row(.general, "New result", "done thread notifications finished"),
      .row(.general, "Failed", "thread notifications failed"),
      .row(.general, "Alert panel", "notification status menu"),
      .row(.general, "Alert panel shortcut", "record global hotkey alerts"),
      .row(.general, "Phone", "phone alerts notifications push setup"),
      .row(.general, "Fox Connect join requests", "host machine notification computer"),
      .row(.general, "Navigation entries", "sidebar pull requests issues usage"),
      .row(.general, "Project grouping", "sidebar repository environments computers"),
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
      .row(.general, "Organize chats by", "sidebar view group status project date one list folders"),
      .row(.general, "Sort chats by", "sidebar view order name created activity hand"),
      .row(.general, "Finished chats", "sidebar view done"),
      .row(.general, "Helpers of a chat", "sidebar view workers"),
      .row(.general, "Projects without chats", "sidebar view empty"),
      .row(.general, "Two lines per chat", "sidebar view row details"),
      .row(.appearance, "Style", "look standard terminal monospace font"),
      .row(.appearance, "Themes", "palette light dark"),
      .row(.appearance, "Search themes", "find built-in and custom colors"),
      .row(.appearance, "Light or dark", "color scheme appearance mode light dark system theme"),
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
      .row(.appearance, "Computer identification", "artwork version"),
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
    let host: [SearchResult] = [
      .row(.browser, "Agent browser access", "shared browser agents"),
      .row(.browser, "Use devices", "simulator emulator device panel"),
      .row(.browser, "Agents can use devices", "simulator emulator"),
      .row(.threads, "Add project starts in", "base directory folder browse"),
      .row(.threads, "Clone into host folders", "ghq clone layout"),
      SearchResult(.threads, "Default model", "agent provider model new chats", row: "Model"),
      .row(.threads, "Fallback model", "usage limit provider"),
      SearchResult(.threads, "Default permissions", "approvals access new chats", row: "Permissions"),
      SearchResult(.threads, "Default workspace", "worktree checkout new chats folder copy", row: "Workspace"),
      .row(.threads, "At a limit", "usage limits resume wait continue"),
      .row(.threads, "Swarm workers", "agent groups model"),
      .row(.threads, "Agents working at once", "agent groups limit"),
      .row(.agents, "Automatically update provider CLIs", "install version"),
      .row(.agents, "Health check interval", "refresh provider status"),
      .row(.agents, "Compact idle chats", "cache tokens"),
      .row(.agents, "Show in Usage", "provider session history limits"),
      SearchResult(.agents, "Launch settings", "provider command config account folder arguments", row: "Command"),
      .row(.agents, "Environment variables", "API key base URL"),
      .row(.agents, "Account", "provider sign in manage"),
      .row(.agents, "fox-db for every agent", "code index memory"),
      .row(.agents, "Fox skills", "planning building checking"),
      .row(.agents, "Saved skills", "save as skill"),
      .row(.maintenance, "Continue chats after restarts", "updates resume interrupted"),
      .row(.maintenance, "Keep awake while agents work", "caffeinate sleep prevent stay awake power laptop lid inhibit"),
      .row(.maintenance, "Keep terminals running when Fox restarts", "restart terminal"),
      .row(.maintenance, "Provider update checks", "versions updates"),
      .row(.maintenance, "Background activity", "battery performance"),
      .row(.maintenance, "Delete old browser artifacts", "cleanup storage"),
      .row(.maintenance, "Delete old rotated logs", "cleanup storage"),
      .row(.maintenance, "Agent feedback", "reports"),
      .row(.permissions, "Computer control", "screen apps access enable"),
      SearchResult(.permissions, "Computer control for Codex", "own computer use", row: "Codex"),
      .row(.computers, "Paired computers", "pair link machine workers memory computer"),
      .row(.computers, "Shared memory", "notes foxdb projects"),
      .row(.access, "MCP URL", "another app"),
      .row(.access, "Preview tunnel", "local servers devices"),
      .row(.worktrees, "Folder copy location", "worktrees folder directory path copies"),
      .row(.worktrees, "Start from remote", "origin branch"),
      .row(.worktrees, "Branch names", "branch prefix semantic"),
      .row(.worktrees, "Delete merged folder copies", "cleanup"),
      .row(.worktrees, "Delete inactive folder copies", "cleanup days"),
      .row(.voice, "Unload model", "memory idle"),
      .row(.voice, "Hardware", "gpu cpu acceleration"),
      .row(.voice, "Shared dictionary", "custom words"),
      .row(.labs, "Chat groups", "sidebar"),
      .row(.labs, "Guest links", "share chat"),
      .row(.labs, "Workflows", "steps"),
      .row(.about, "Open source licenses", "licences acknowledgements"),
      .row(.about, "Usage data guide", "telemetry privacy"),
    ]
    #if FOX_STORE
      return common + host
    #else
      return common + host + [
        .row(.browser, "Search engine", "browser address search terms"),
        .row(.browser, "Default browser zoom", "browser percent zoom"),
        .row(.browser, "Default browser appearance", "browser theme dark light"),
        .row(.snapshots, "Include app text in snapshots", "captured accessibility text controls"),
        .row(.permissions, "Full Disk Access", "macOS permission protected folders"),
        .row(.about, "Software update", "version download"),
        .row(.about, "Update channel", "beta stable"),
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
      DeviceSetting("appLook", "Style", \.appLook),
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
      DeviceSetting("doneAlert", "New result", \.doneAlert, default: .quiet),
      DeviceSetting("failedAlert", "Failed", \.failedAlert, default: .quiet),
      DeviceSetting("hostRequestNotificationsEnabled", "Fox Connect join requests", \.hostRequestNotificationsEnabled, default: true),
      DeviceSetting("sidebarProjectGroupingMode", "Project Grouping", \.sidebarProjectGroupingMode, default: .repository),
      DeviceSetting("sidebarProjectSortOrder", "Project order", \.sidebarProjectSortOrder, default: .updated),
      DeviceSetting("sidebarWorkingShelfEnabled", "Working section", \.sidebarWorkingShelfEnabled, default: false),
      DeviceSetting("confirmThreadUnpin", "Unpin confirmation", \.confirmThreadUnpin, default: false),
      DeviceSetting("confirmThreadArchive", "Archive confirmation", \.confirmThreadArchive, default: false),
      DeviceSetting("optionMeta", "Option as Meta", \.optionMeta, default: false),
      DeviceSetting("confirmThreadDelete", "Delete confirmation", \.confirmThreadDelete, default: true),
      DeviceSetting("confirmQuit", "Quit shortcut", \.confirmQuit, default: .hold),
      DeviceSetting("sidebarView", "View of the side list", \.sidebarView),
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
