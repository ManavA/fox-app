import AppKit
import FoxKit
import FoxTerm

final class Workspace: Surface {
  weak var owner: Application?
  let server: any FoxServer
  let live: Bool
  var p: Preferences
  var tabs: Tabs
  var lastDisplayedTab: String?
  var shell = ShellState()
  var hasShell = false
  var serverInfo: ServerInfo?
  var workspaceCapabilities: WorkspaceCapabilities?
  var launchSettings: WorkspaceLaunchSettings?
  var launchBranches = [ProjectID: String]()
  var canStoreComposerSecret = false
  var awayVisits = [String: Date]()
  var awayLastActive: Date?
  var awayWindow: DateInterval?
  var awayProofs = [String: String]()
  var requestedAwayProofs = Set<String>()
  var openedDraftLinks = Set<URL>()
  var pendingDraftLink: URL?
  var draftMachines = [ComposerMachine]()
  var loadingDraftMachines = false
  var pinnedDraftMachines = Set<String>()
  var restoredTabs = false
  var drafts = [String: Draft]()
  var composerStash = [StashedPrompt]()
  var recentDraftFolders = [String]()
  var scratchRoot: String? {
    didSet {
      guard oldValue != scratchRoot else { return }
      sidebar.scratchRoot = scratchRoot
      updateSidebar()
      focused?.refresh()
    }
  }
  private var backStack = [String]()
  private var forwardStack = [String]()
  private var navigatingHistory = false
  lazy var back = s.button("Back", "chevron.left") { [weak self] in self?.navigateHistory(-1) }
  lazy var forward = s.button("Forward", "chevron.right") { [weak self] in self?.navigateHistory(1) }
  lazy var sidebarQuery: NSSearchField = {
    let field = NSSearchField()
    field.placeholderString = "Search"
    field.setAccessibilityLabel("Search chats and projects")
    field.target = self
    field.action = #selector(searchSidebar)
    field.isBezeled = false
    field.drawsBackground = false
    field.sendsSearchStringImmediately = true
    field.sendsWholeSearchString = false
    return field
  }()
  lazy var sidebarFilter = s.button("Filter chats", "line.3.horizontal.decrease") { [weak self] in
    self?.showSidebarFilters()
  }
  lazy var foxMenu = s.button("Fox") { [weak self] in self?.showFoxMenu() }
  lazy var details = s.button("Chat outline", "list.bullet.indent") { [weak self] in self?.showChatOutline() }

  private func showChatOutline() {
    guard let transcript = (focused ?? primary)?.transcript else { return }
    let menu = NSMenu()
    menu.appearance = appearance
    let prompts = transcript.items.filter { $0.role == .user && !$0.text.isEmpty }.suffix(120)
    for message in prompts {
      let line = message.text.split(whereSeparator: \.isNewline).first.map(String.init) ?? message.text
      menu.chatAction(String(line.prefix(100))) { [weak transcript] in
        transcript?.scrollToMessage(message.id)
      }
    }
    if !prompts.isEmpty { menu.addItem(.separator()) }
    menu.chatAction("First message") { [weak transcript] in transcript?.scrollToStart() }
    menu.chatAction("Latest message") { [weak transcript] in transcript?.scrollToEnd() }
    menu.popUp(positioning: nil, at: .zero, in: details)
  }
  lazy var rightPanel = s.button("Changes") { [weak self] in self?.toggleWorkspaceSplit(.changes) }
  lazy var workspaceShortcuts = Dictionary(uniqueKeysWithValues: WorkspaceSplitSurface.allCases.map { surface in
    (surface, s.button(surface.rawValue) { [weak self] in self?.toggleWorkspaceSplit(surface) })
  })
  lazy var projectMenu = s.button("Project") { [weak self] in self?.openProjectMenu() }
  lazy var undoClose = s.button("Reopen tab", "arrow.uturn.backward") { [weak self] in
    self?.reopenClosedTab()
  }
  var chromeProject: Project? {
    focused?.draftProject ?? shell.projects.first { $0.id == current?.projectID }
  }
  private var changesChat: String?
  private var changesTask: Task<Void, Never>?
  var chromeChangesCount: Int? {
    didSet { if chromeChangesCount != oldValue { needsLayout = true } }
  }

  private func updateChromeChanges(for chat: String?) {
    guard changesChat != chat else { return }
    changesChat = chat
    changesTask?.cancel()
    chromeChangesCount = nil
    guard let chat, let reader = server as? any ProjectReader else { return }
    changesTask = Task { [weak self] in
      guard let path = await reader.directory(chat),
        let checkout = try? await reader.checkout(path), !Task.isCancelled,
        checkout.workingTree.filesOmitted != true else { return }
      self?.chromeChangesCount = checkout.workingTree.files.count
    }
  }

  let canvas = Surface()
  var panes = [Pane: PaneView](), parked = [Pane: PaneView]()
  var handles = [UUID: DragHandle]()
  var zoomed: Pane?
  var terminalDocks = [Pane: TerminalDock]()
  var zoomedTerminalTab: String?
  var browserPreviews = [String: Pane]()
  var terminalCloseConfirmation: ((TerminalClosePrompt, @escaping (Bool) -> Void) -> Void)?
  lazy var shade = s.button("Dismiss sidebar") { [weak self] in self?.toggleSidebar() }
  var overlay = false
  var compact: Bool {
    #if !FOX_STORE
      if let inspector {
        let limit: CGFloat = inspector.sideBySide || inspector.files != nil ? 1260 : 1100
        if bounds.width < limit { return true }
      }
    #endif
    return bounds.width < 800
  }
  let notice = NSTextField(labelWithString: "")
  lazy var sidebarName = s.label(clientName, -1, s.sidebarText, .medium)
  var openingTerminals = Set<TerminalRef>()
  var terminalMessageDrafts = [TerminalRef: TerminalMessageDraft]()
  var closingTerminals = Set<TerminalRef>()
  var terminalCloseOffers = [TerminalCloseOffer]()
  var terminalCloseOffer: TerminalCloseOffer? { terminalCloseOffers.last }
  lazy var terminalCloseBanner = Surface()
  var terminals = [TerminalInfo]() {
    didSet {
      guard terminals != oldValue else { return }
      for (pane, host) in panes.merging(parked, uniquingKeysWith: { first, _ in first }) {
        guard !host.terminalStopped, case .terminal(let chat, let id) = pane,
          let info = terminals.first(where: { $0.threadId == chat && $0.terminalId == id })
        else { continue }
        host.name(info.label, folder: (info.cwd as NSString).lastPathComponent)
        (host.content as? TerminalView)?.refreshMessageAvailability()
      }
      rebuildStrip()
    }
  }
  var permissions = Set<String>() {
    didSet {
      if permissions.contains("terminal:operate") != oldValue.contains("terminal:operate") {
        refreshTerminalMessageAvailability()
      }
    }
  }

  private func refreshTerminalMessageAvailability() {
    for host in panes.values { (host.content as? TerminalView)?.refreshMessageAvailability() }
  }
  var providers = [Provider]()
  var archived = [String]()
  var pendingChats = Set<String>()
  var unreadSubmitted = Set<String>()
  var defaultModel: FoxModel? {
    let p = owner?.root.workspace.p ?? self.p
    let list = providers.filter(\.acceptsMessages)
    guard let agent = list.first(where: { $0.instanceId == p.agent }) ?? list.first,
      let model = agent.models.first(where: { $0.slug == p.model }) ?? agent.models.first
    else { return nil }
    #if FOX_STORE
      return .init(instanceId: agent.instanceId, model: model.slug)
    #else
      return .init(
        instanceId: agent.instanceId, model: model.slug,
        options: p.settingOptions(agent: agent.instanceId, model: model.slug))
    #endif
  }
  lazy var add = SidebarAction("Add project", "folder.badge.plus", s) { [weak self] in
    self?.addProject()
  }
  lazy var start = s.button("New Chat", "square.and.pencil") { [weak self] in self?.newChat() }
  private let emptyProjectActions = Surface()
  private lazy var emptyHeading = s.label("Add a project", 15, nil, .semibold)
  private lazy var emptyAdd = s.button("Add project", "folder.badge.plus") { [weak self] in
    self?.addProject()
  }
  #if !FOX_STORE
    private lazy var emptyImport = s.button("Import", "tray.and.arrow.down") { [weak self] in
      self?.openWorkLibrary(.importing)
    }
  #endif
  private lazy var emptyScratch = s.button("Chat without a project", "square.dashed") { [weak self] in
    guard let self else { return }
    newChat()
    focused?.startWithoutProject()
  }
  let startHint = NSTextField(labelWithString: "")
  lazy var reopenHint = s.button("Reopen Closed Tab") { [weak self] in self?.reopenClosedTab() }
  lazy var switchPane = s.button("Switch pane") { [weak self] in self?.showPaneSelection() }
  lazy var compactTabs: ActionButton = s.button("Workspace tabs", "chevron.down") { [weak self] in
    self?.showCompactTabMenu()
  }
  var connected = true {
    didSet { if connected != oldValue { refreshTerminalMessageAvailability() } }
  }
  var warning = ""
  func report(_ value: String) {
    warning = value
    notice.stringValue = value
    notice.toolTip = value
    needsLayout = true
  }
  var sidebar: SourceList
  let header = WorkspaceTitleBar(), headerRule = Surface()
  lazy var toggle = s.button("Toggle Sidebar", "sidebar.left") { [weak self] in
    self?.toggleSidebar()
  }
  lazy var split = SidebarAction("Split", "rectangle.split.2x1", s) { [weak self] in
    self?.showWorkspaceSplitMenu()
  }
  let rail = SidebarSurface(), bar = TabScroll(), strip = TabStrip()
  let divider = DragHandle()
  var status: NSTextField
  var settings, newTab: ActionButton
  private let sidebarMaterial = NSVisualEffectView()
  #if !FOX_STORE
    lazy var footerButtons = [
      s.button("Pull requests") { [weak self] in
        self?.owner?.openSettings(.sourceControl)
      },
      s.button("Needs you", "dot.circle") { [weak self] in self?.openWorkLibrary(.needs) },
      s.button("Usage") { [weak self] in self?.owner?.openSettings(.diagnostics) },
    ]
  #else
    lazy var footerButtons = [s.button("Access", "lock.shield") { [weak self] in
      self?.owner?.openSettings(.permissions)
    }]
  #endif
  lazy var newChatAction = SidebarAction("New chat", "square.and.pencil", s) { [weak self] in
    self?.newChat()
  }
  var inspector: Inspector? {
    get {
      if let selected, let panel = panes[selected]?.content as? Inspector { return panel }
      return leaves.lazy.compactMap { self.panes[$0]?.content as? Inspector }.first ?? pendingInspector
    }
    set { pendingInspector = newValue }
  }
  var pendingInspector: Inspector?
  var restoringInspector: Pane?
  var drawerPanes = [String: Pane]()
  var openingDrawer = false
  lazy var revealTerminal = s.button("Show Terminal", "terminal") { [weak self] in
    self?.toggleWorkspaceSplit(.terminal)
  }
  #if !FOX_STORE
    var updater: Updater?
    var recoveredDrafts = [SavedWorkspace.Message]()
    var readyUpdate = false { didSet { needsLayout = true } }
    lazy var updateRow: ActionButton = {
      let button = s.button("Update ready", "arrow.down.circle") { [weak self] in
        self?.owner?.openSettings(.about)
      }
      button.imagePosition = .imageLeading
      button.alignment = .left
      button.contentTintColor = s.accent
      button.setAccessibilityLabel("Update ready. Open About settings.")
      return button
    }()
    var workLibrary: NSWindow?
  #endif
  var palette: Palette?
  var commands = [Command]() { didSet { sidebarShortcuts() } }
  var changed: (() -> Void)?
  private(set) var s: Style
  init(_ server: any FoxServer, _ p: Preferences, _ tabs: Tabs, live: Bool = true) {
    self.server = server
    self.p = p
    self.tabs = tabs
    self.live = live
    if live { NativeStrings.choice = p.language }
    let style = Style(p)
    s = style
    sidebar = SourceList(style)
    #if FOX_STORE
      status = style.label("Connecting…", -3, style.muted)
    #else
      status = style.label("", -3, style.muted)
    #endif
    settings = style.button("Settings", "gearshape") {}
    newTab = style.button("New tab", "plus") {}
    super.init(frame: .zero)
    // This strip is already positioned inside the full-size title bar.
    bar.automaticallyAdjustsContentInsets = false
    bar.drawsBackground = false
    bar.documentView = strip
    strip.exited = { [weak self] in self?.releaseTabWidths() }
    divider.drag = { [weak self] x in
      self?.tabs.sideWidth = max(195, min(380, x))
      self?.needsLayout = true
    }
    shade.title = ""
    shade.paint(NSColor.black.withAlphaComponent(0.18))
    subviews = [
      canvas, header, bar, split, notice, shade, rail, divider, toggle,
    ]
    notice.alignment = .center
    notice.lineBreakMode = .byTruncatingTail
    configure()
  }
  required init?(coder: NSCoder) { fatalError() }
  override func viewDidMoveToWindow() {
    super.viewDidMoveToWindow()
    window?.appearance = appearance
    _ = Self.workspaceEvents
  }
  @objc private func searchSidebar() { sidebar.setSearch(sidebarQuery.stringValue) }

  private func showSidebarFilters() {
    let menu = NSMenu()
    menu.appearance = appearance
    menu.chatAction("Add project") { [weak self] in self?.addProject() }
    menu.addItem(.separator())
    func scope(_ title: String, _ value: SourceList.Scope) {
      menu.chatAction(title) { [weak self] in self?.sidebar.scope = value }
      menu.items.last?.state = sidebar.scope == value ? .on : .off
    }
    scope("All projects", .all)
    scope("No project", .noProject)
    for project in shell.projects where project.path != scratchRoot { scope(project.name, .project(project.id)) }
    menu.addItem(.separator())
    for filter in SourceList.Filter.allCases {
      menu.chatAction(filter.rawValue) { [weak self] in self?.sidebar.filter = filter }
      menu.items.last?.state = sidebar.filter == filter ? .on : .off
    }
    menu.popUp(positioning: nil, at: .zero, in: sidebarFilter)
  }

  private func showFoxMenu() {
    let menu = NSMenu()
    menu.appearance = appearance
    menu.chatAction("Command palette") { [weak self] in self?.showPalette() }
    menu.chatAction("Settings…") { [weak self] in self?.performCommand("Settings…") }
    menu.addItem(.separator())
    menu.chatAction("Back", enabled: back.isEnabled) { [weak self] in self?.navigateHistory(-1) }
    menu.chatAction("Forward", enabled: forward.isEnabled) { [weak self] in self?.navigateHistory(1) }
    menu.chatAction("Split with Terminal") { [weak self] in self?.addTerminal() }
    if let chat = current {
      menu.chatAction("Rename chat") { [weak self] in self?.rename(chat) }
      menu.chatAction("Mark unread") { [weak self] in self?.markUnread(chat.id) }
      menu.chatAction("Archive chat") { [weak self] in self?.archive(chat) }
    }
    menu.popUp(positioning: nil, at: .zero, in: foxMenu)
  }

  private func rememberPreviousTab(_ previous: String?) {
    guard !navigatingHistory, let previous, previous != tabs.active else { return }
    backStack.append(previous)
    if backStack.count > 100 { backStack.removeFirst() }
    forwardStack.removeAll()
  }

  private func navigateHistory(_ direction: Int) {
    let target = direction < 0 ? backStack.popLast() : forwardStack.popLast()
    guard let target else { return }
    if tabs.layouts[target] == nil { navigateHistory(direction); return }
    if let active = tabs.active {
      if direction < 0 { forwardStack.append(active) } else { backStack.append(active) }
    }
    navigatingHistory = true
    selectTab(target)
    navigatingHistory = false
  }

  func configure() {
    appearance = s.appearance
    window?.appearance = appearance
    divider.rule = s.line
    paint(s.canvas)
    let materialOpacity: CGFloat = 0.14
    let material = p.look == .fox && !NSWorkspace.shared.accessibilityDisplayShouldIncreaseContrast
      && [0, 0xffffff].allSatisfy { sample in
        let backdrop = s.sidebar.mixed(toward: NSColor(rgb: sample), amount: materialOpacity)
        return s.sidebarText.contrast(with: backdrop) >= 4.5
          && s.sidebarMuted.contrast(with: backdrop) >= 4.5
      }
    rail.paint(s.sidebar)
    sidebarMaterial.isHidden = !material
    sidebarMaterial.material = .sidebar
    sidebarMaterial.blendingMode = .withinWindow
    sidebarMaterial.state = .followsWindowActiveState
    sidebarMaterial.alphaValue = materialOpacity
    if sidebarMaterial.superview == nil { rail.addSubview(sidebarMaterial, positioned: .below, relativeTo: nil) }
    rail.t3Chat = p.look.id == "t3-chat"
    header.paint(s.sidebar)
    headerRule.paint(s.line)
    sidebar.pinned = { [weak self] in self?.changed?() }
    notice.textColor = s.amber
    notice.font = s.font(-2)
    strip.paint(s.sidebar)
    sidebar.s = s
    sidebar.stopGroup = { [weak self] in self?.stopGroup($0.id) }
    sidebar.markUnread = { [weak self] in self?.markUnread($0.id) }
    sidebar.rename = { [weak self] in self?.rename($0) }
    sidebar.archive = { [weak self] in self?.archive($0) }
    sidebar.popOut = { [weak self] chat in
      guard let self, let owner else { return }
      open(chat.id)
      if let tab = tabs.containing(.chat(chat.id)) { owner.detach(tab, .chat(chat.id)) }
    }
    if let reader = server as? any ProjectReader {
      sidebar.copyChatLocation = { [weak self] chat, branch in
        Task {
          do {
            guard let path = await reader.directory(chat.id) else { throw FoxClientError.disconnected }
            if branch {
              guard let name = try await reader.checkout(path).refName else {
                self?.report("This checkout has no branch.")
                return
              }
              SourceList.copy(name)
            } else {
              SourceList.copy(path)
            }
          } catch { self?.report(error.localizedDescription) }
        }
      }
    }
    if let remote = server as? RemoteServer {
      sidebar.settle = { [weak self] chat in
        Task {
          do { try await remote.setChatSettled(chat.id, settled: chat.settledOverride != "settled") }
          catch { self?.report(error.localizedDescription) }
        }
      }
      sidebar.snooze = { [weak self] chat in
        let until: Date? = SourceList.Filter.snoozed.includes(chat) ? nil : .now.addingTimeInterval(3600)
        Task {
          do { try await remote.snoozeChat(chat.id, until: until) }
          catch { self?.report(error.localizedDescription) }
        }
      }
    }
    sidebar.create = { [weak self] in self?.newChat($0.id) }
    sidebar.choose = { [weak self] chat in self?.open(chat.id) }
    sidebar.projectMoved = { [weak self] in self?.moveProject($0, before: $1) }
    sidebar.groupMoved = { [weak self] in self?.setSidebarGroup($0, group: $1) }
    sidebar.sidebarAction = { [weak self] in self?.performSidebarAction($0, chats: $1, group: $2) }
    status.font = s.font(-2, .medium)
    status.textColor = s.text
    status.lineBreakMode = .byTruncatingMiddle
    foxMenu.image = Self.radarIcon
    foxMenu.imagePosition = .imageOnly
    split.title = ""
    split.imagePosition = .noImage
    split.setAccessibilityLabel("Split")
    split.icon.image = NSImage(systemSymbolName: "rectangle.split.2x1", accessibilityDescription: nil)?
      .withSymbolConfiguration(.init(pointSize: 13, weight: .regular))
    split.leadingIconX = 5
    split.leadingLabelX = 24
    split.trailingInset = 0
    split.apply(s)
    projectMenu.imagePosition = .imageLeading
    (sidebarQuery.cell as? NSSearchFieldCell)?.searchButtonCell?.image = NSImage(systemSymbolName: "magnifyingglass",
      accessibilityDescription: nil)?.withSymbolConfiguration(.init(pointSize: 13, weight: .regular))
    sidebarQuery.font = s.font(-1)
    let chrome = [toggle, split, settings, newTab, undoClose, back, forward, sidebarFilter, foxMenu,
      details, rightPanel, projectMenu, revealTerminal] + footerButtons + Array(workspaceShortcuts.values)
    for button in chrome {
      button.image = button.image?.withSymbolConfiguration(.init(pointSize: 14, weight: .regular))
      button.contentTintColor = s.text
      button.setInteraction(hover: s.hover, pressed: s.pressed)
    }
    foxMenu.contentTintColor = s.muted
    rightPanel.font = s.font(-3)
    for button in workspaceShortcuts.values { button.font = rightPanel.font }
    #if !FOX_STORE
      updateRow.contentTintColor = s.accent
    #endif
    #if !FOX_STORE
      footerButtons[0].image = Self.footerSymbol(pullRequest: true)
      footerButtons[0].imagePosition = .imageOnly
      footerButtons[2].image = Self.footerSymbol(pullRequest: false)
      footerButtons[2].imagePosition = .imageOnly
    #endif
    for button in [newChatAction, add] { button.apply(s) }
    sidebarShortcuts()
    settings.run = { [weak self] in self?.performCommand("Settings…") }
    newTab.run = { [weak self] in self?.showWorkspaceLaunchMenu() }
  }
  private static let radarIcon: NSImage = {
    let image = NSImage(size: NSSize(width: 16, height: 16), flipped: false) { _ in
      let center = NSPoint(x: 8, y: 8)
      let paths = NSBezierPath()
      paths.lineWidth = 1.15
      paths.lineCapStyle = .round
      for radius: CGFloat in [3.6, 6.1] {
        paths.move(to: NSPoint(x: 8 + radius, y: 8))
        paths.appendArc(withCenter: center, radius: radius, startAngle: 0, endAngle: 313)
      }
      paths.move(to: center)
      paths.line(to: NSPoint(x: 13.3, y: 13.3))
      NSColor.black.setStroke()
      paths.stroke()
      return true
    }
    image.isTemplate = true
    return image
  }()

  static func footerSymbol(pullRequest: Bool) -> NSImage {
    let image = NSImage(size: NSSize(width: 16, height: 16), flipped: true) { _ in
      NSColor.black.setStroke()
      let path = NSBezierPath()
      path.lineWidth = 1.35
      path.lineCapStyle = .round
      path.lineJoinStyle = .round
      if pullRequest {
        for point in [NSPoint(x: 4, y: 3), NSPoint(x: 4, y: 13), NSPoint(x: 12, y: 13)] {
          path.appendOval(in: CGRect(x: point.x - 1.7, y: point.y - 1.7, width: 3.4, height: 3.4))
        }
        path.move(to: NSPoint(x: 4, y: 5))
        path.line(to: NSPoint(x: 4, y: 11))
        path.move(to: NSPoint(x: 12, y: 11))
        path.line(to: NSPoint(x: 12, y: 6))
        path.curve(to: NSPoint(x: 9, y: 3), controlPoint1: NSPoint(x: 12, y: 4), controlPoint2: NSPoint(x: 11, y: 3))
        path.move(to: NSPoint(x: 10.5, y: 1.5))
        path.line(to: NSPoint(x: 9, y: 3))
        path.line(to: NSPoint(x: 10.5, y: 4.5))
      } else {
        for (x, top) in [(3, 9), (8, 2), (13, 6)] {
          path.move(to: NSPoint(x: x, y: 14))
          path.line(to: NSPoint(x: x, y: top))
        }
      }
      path.stroke()
      return true
    }
    image.isTemplate = true
    return image
  }

  private func sidebarShortcuts() {
    for (button, command) in [
      (newChatAction, "New Chat…"), (add, "Add Project…"),
    ] {
      let shortcut = commands.first { $0.title == command }?.shortcut ?? ""
      let label = button.label.stringValue
      button.toolTip = shortcut.isEmpty ? label : "\(label) (\(shortcut))"
    }
  }
  func apply(_ value: Preferences, refreshSettings: Bool = true) {
    p = value
    if live { NativeStrings.choice = value.language }
    s = Style(value)
    configure()
    owner?.applyChromeAppearance(refreshSettings: refreshSettings)
    palette?.apply(s)
    inspector?.apply(s)
    #if !FOX_STORE
      if let panel = workLibrary, let old = panel.contentView as? WorkLibrary {
        let view = WorkLibrary(self, old.page)
        view.search.stringValue = old.search.stringValue
        view.render()
        panel.contentView = view
      }
    #endif
    for host in Array(panes.values) + Array(parked.values) { host.configure(s, p) }
    for (key, host) in panes where host.content is Conversation {
      host.removeFromSuperview()
      panes[key] = nil
    }
    parked = parked.filter { !($0.value.content is Conversation) }
    displayTab()
  }
  #if !FOX_STORE
    func applySettings(_ value: Preferences, refreshSettings: Bool = true) {
      let previous = p
      if previous.settingsStyleDiffers(from: value)
        || previous.wide != value.wide || previous.size != value.size || previous.language != value.language
      {
        apply(value, refreshSettings: refreshSettings)
        return
      }
      p = value
      if previous.sidebarProjectSortOrder != value.sidebarProjectSortOrder { updateSidebar() }
      for host in Array(panes.values) + Array(parked.values) {
        (host.content as? Conversation)?.editor.sendReturn = value.sendReturn
        if previous.terminalColors != value.terminalColors
          || previous.terminalFont != value.terminalFont || previous.terminalFontSize != value.terminalFontSize
          || previous.terminalPrefix != value.terminalPrefix
          || previous.terminalPrefixSpace != value.terminalPrefixSpace || previous.optionMeta != value.optionMeta
          || previous.sendReturn != value.sendReturn
        {
          host.configure(s, value)
        }
      }
      changed?()
    }
  #endif
  func update(_ state: ShellState) {
    let initial = !hasShell
    hasShell = true
    shell = state
    focused?.refreshAwayChats()
    unreadSubmitted.formIntersection(state.chats.lazy.filter(\.unread).map(\.id))
    let ids = Set(shell.chats.map(\.id))
    pendingChats.subtract(ids)
    for id in tabs.ids {
      var tree = tabs.layouts[id]
      for pane in tree?.leaves ?? [] {
        if let chat = pane.chatID, !ids.contains(chat), !pendingChats.contains(chat), drafts[chat]?.newChat == nil,
          owner?.root.archivedPaletteChats[chat] == nil
        {
          tree = tree?.removing(pane)
        }
      }
      if let tree { tabs.replace(id, with: tree) } else { tabs.close(id) }
    }
    if tabs.active == nil, initial && !restoredTabs {
      let elsewhere = (owner?.root.children ?? []).filter { $0.workspace !== self }
      if let first = shell.chats.first(where: { row in
        !elsewhere.contains { $0.workspace.tabs.containing(.chat(row.id)) != nil }
      }) {
        tabs.open(first.id)
      }
    }
    if let pendingDraftLink, !state.stale {
      self.pendingDraftLink = nil
      openDraftLink(pendingDraftLink)
      return
    }
    if tabs.active == nil && initial && state.chats.isEmpty { newChat(); return }
    displayTab()
  }
  func open(_ id: String) {
    rememberRecentPaletteChat(id)
    overlay = false
    zoomed = nil
    if live, let root = owner?.root,
      let other = ([root] + root.children).first(where: { app in
        app.workspace !== self
          && app.workspace.tabs.layouts.values.contains { $0.leaves.contains(.chat(id)) }
      }), !tabs.layouts.values.contains(where: { $0.leaves.contains(.chat(id)) })
    {
      other.main.makeKeyAndOrderFront(nil)
      other.workspace.open(id)
      return
    }
    let previous = tabs.active
    let former = previous.flatMap(tabSubject)
    tabs.open(id)
    rememberPreviousTab(previous)
    displayTab()
    commitTabVisit(from: former, in: previous)
    focus(selected)
  }
  func selectTab(_ id: String) {
    guard tabs.layouts[id] != nil else { return }
    let previous = tabs.active
    let former = previous.flatMap(tabSubject)
    if id != tabs.active {
      overlay = false
      zoomed = nil
      tabs.active = id
      rememberPreviousTab(previous)
      displayTab()
    }
    revealActiveTab()
    commitTabVisit(from: former, in: previous)
    focus(selected)
  }
  func close(_ id: String) {
    guard tabs.ids.contains(id) else { return }
    closeTabs([id])
  }
  func reopenClosedTab() {
    guard hasShell, !shell.stale else {
      report("Wait for the workspace to connect first.")
      return
    }
    let chats = Set(shell.chats.map(\.id)).union(pendingChats)
    let others = (owner?.root.children ?? []).map(\.workspace).filter { $0 !== self }
    let rootWorkspace = owner?.root.workspace
    let previous = tabs.active
    let former = previous.flatMap(tabSubject)
    let reopened = tabs.reopen { pane in
      if let id = pane.chatID, !chats.contains(id), drafts[id]?.newChat == nil { return false }
      if rootWorkspace !== self, rootWorkspace?.tabs.containing(pane) != nil { return false }
      return !others.contains { $0.tabs.containing(pane) != nil }
    }
    guard reopened != nil else {
      changed?()
      report("No closed tabs to reopen.")
      return
    }
    report("")
    overlay = false
    zoomed = nil
    displayTab()
    focus(selected)
    revealActiveTab()
    commitTabVisit(from: former, in: previous)
    changed?()
  }
  func closeTabs(_ ids: [String]) {
    guard !ids.isEmpty else { return }
    let previous = tabs.active
    let former = previous.flatMap(tabSubject)
    holdTabWidths()
    for id in ids.reversed() {
      browserPreviews[id] = nil
      tabs.close(id, remembering: true)
    }
    if tabs.active != previous { zoomed = nil }
    displayTab()
    if tabs.active != previous {
      commitTabVisit(from: former, in: previous)
      if selected == nil { window?.makeFirstResponder(start) } else { focus(selected) }
    }
    changed?()
  }
  func newChat(_ project: String? = nil, group: NamedChatGroup? = nil) {
    let id = UUID().uuidString
    let draft = Draft(p)
    draft.newChat = NewChatChoices(
      projectID: project ?? current?.projectID ?? focused?.draft.newChat?.projectID
        ?? shell.projects.first { $0.path != scratchRoot }?.id,
      permission: lastDraftPermission, group: group)
    draft.selection = defaultModel
    drafts[id] = draft
    owner?.root.workspace.drafts[id] = draft
    open(id)
  }

  func conversation(_ id: String) -> Conversation {
    let draft = owner?.root.workspace.drafts[id] ?? drafts[id] ?? Draft(p)
    owner?.root.workspace.drafts[id] = draft
    drafts[id] = draft
    let view = Conversation(id, draft, p, server, live: live)
    bindConversation(view)
    return view
  }

  func bindConversation(_ view: Conversation) {
    let id = view.id
    view.transcript.activity = { [weak self, weak view] command in
      view?.runningCommand = command
      guard let self else { return }
      sidebar.running[id] = command
      needsLayout = true
      updateSidebar()
    }
    view.transcript.openWeb = { [weak self] in
      guard let self, let destination = owner?.root.destination else { return }
      let url = destination.base.appending(component: destination.environmentID).appending(
        component: id)
      #if FOX_STORE
        NSWorkspace.shared.open(url)
      #else
        guard let browser = showBrowser() else { return }
        browser.address.stringValue = url.absoluteString
        browser.loadPage()
      #endif
    }
    view.workspace = self
    view.workerApprovals.openWorker = { [weak self] in self?.open($0) }
    view.workerApprovals.edited = { [weak view] in view?.needsLayout = true }
    view.workerApprovals.errors = { [weak self] in self?.report($0) }
    view.edited = { [weak self] in self?.changed?() }
    view.report = { [weak self] in self?.report($0) }
  }
  var tabWidth: CGFloat = 180
  var tabSizes = [String: CGFloat]()
  var heldTabWidth: CGFloat?
  var tabCells = [String: WorkspaceTab]()
  var lastTabViewport: CGFloat = 0
  var scrollActiveTab = true
  weak var workspaceMenu: WorkspaceMenuView?
  var dragSession: WorkspaceDrag?
  let dropHighlight = DragDecoration(), dragPreview = DragDecoration()
  let insertionMark = DragDecoration()
  func performCommand(_ name: String) { commands.first { $0.title == name }?.run() }
  func toggleSidebar() {
    if compact { overlay.toggle() } else { tabs.sidebar.toggle() }
    needsLayout = true
  }
  func showPalette(panes: Bool = false) {
    guard panes else { return showCommandPalette() }
    overlay = false
    palette?.removeFromSuperview()
    var options = shell.chats.filter { !panes || !leaves.contains(.chat($0.id)) }.map { chat in
      Command("Chat", chat.title) { [weak self] in
        if panes { self?.showPanel(.chat(chat.id)) } else { self?.open(chat.id) }
      }
    }
    if panes {
      options =
        commands.filter {
          [
            "Changes", "FoxDB", "Split with Terminal", "Split with Browser", "Codex Terminal",
            "Claude Code Terminal",
          ]
          .contains($0.title)
        }
        + options
    } else {
      options.append(Command("Chat", "New chat") { [weak self] in self?.newChat() })
      options += shell.projects.map { project in
        Command("Project", "New chat in " + project.name) { [weak self] in self?.newChat(project.id)
        }
      }
      if !rail.isHidden {
        options += shell.projects.map { project in
          let verb = sidebar.opened.contains(project.id) ? "Collapse " : "Expand "
          return Command("Sidebar", verb + project.name) { [weak self] in
            self?.sidebar.toggleProject(project.id)
          }
        }
      }
      options += terminals.map { info in
        Command("Terminal", "Resume " + info.label) { [weak self] in
          guard let self else { return }
          let pane = Pane.terminal(info.threadId, info.terminalId)
          if let existing = tabs.containing(pane) {
            tabs.remember(pane, in: existing)
            selectTab(existing)
          } else {
            tabs.insert(.pane(pane))
            zoomed = nil
            displayTab()
            focus(pane)
          }
        }
      }
      #if !FOX_STORE
        options += WorkLibrary.Page.allCases.map { page in
          Command("Chats", page.rawValue) { [weak self] in self?.openWorkLibrary(page) }
        }
      #endif
      options += commands
    }
    let v = Palette(
      s, options, panes ? "Choose a split pane" : "Search chats, projects and commands")
    palette = v
    v.dismiss = { [weak self] in self?.hidePalette() }
    addSubview(v)
    needsLayout = true
    window?.makeFirstResponder(v.field)
  }
  override func performKeyEquivalent(with event: NSEvent) -> Bool {
    if !event.isARepeat, palette == nil, !overlay, window?.attachedSheet == nil,
      event.modifierFlags.intersection([.command, .shift, .option, .control]) == [
        .command, .option,
      ],
      let value = event.charactersIgnoringModifiers.flatMap(Int.init), (1...9).contains(value),
      let chat = focused, let responder = window?.firstResponder as? NSView,
      responder.isDescendant(of: chat), chat.invokeComposerApproval(value - 1) || chat.transcript.approveVisible(value - 1)
    {
      return true
    }
    return super.performKeyEquivalent(with: event)
  }
  override func hitTest(_ point: NSPoint) -> NSView? {
    let p = convert(point, from: superview)
    if let palette, palette.frame.contains(p) { return super.hitTest(point) }
    if !divider.isHidden && divider.frame.contains(p) { return divider }
    return super.hitTest(point)
  }
  func hidePalette() {
    palette?.removeFromSuperview()
    palette = nil
    focus(selected)
  }
  override func layout() {
    super.layout()
    let w = bounds.width
    let h = bounds.height
    if !compact { overlay = false }
    let sw: CGFloat =
      !compact && tabs.sidebar ? min(tabs.sideWidth, w - 485) : 0
    let rw = overlay ? min(w - 64, tabs.sideWidth) : sw
    shade.isHidden = !overlay
    put(shade, 0, 0, w, h)
    rail.isHidden = rw == 0
    divider.isHidden = rw == 0
    put(rail, 0, 0, rw, h)
    sidebarMaterial.frame = rail.bounds
    let lights: CGFloat = window?.styleMask.contains(.titled) == true ? 78 : 8
    put(toggle, lights, 6, 28, 28)
    rail.put(sidebarQuery, 10, 45, rw - 52, 24)
    rail.put(sidebarFilter, rw - 37, 44, 27, 28)
    for (index, button) in [newChatAction, add].enumerated() {
      rail.put(button, 8, 74 + CGFloat(index * 30), rw - 16, 28)
    }
    #if !FOX_STORE
      updateRow.isHidden = !readyUpdate
      if readyUpdate { rail.put(updateRow, 10, h - 68, rw - 20, 25) }
      rail.put(sidebar, 8, 138, rw - 16, h - (readyUpdate ? 215 : 180))
    #else
      rail.put(sidebar, 8, 138, rw - 16, h - 180)
    #endif
    rail.put(settings, 10, h - 35, 28, 28)
    for (index, button) in footerButtons.enumerated() {
      rail.put(button, 43 + CGFloat(index) * 30, h - 35, 28, 28)
    }
    let statusLeft = 47 + CGFloat(footerButtons.count) * 30
    rail.put(status, statusLeft, h - 31, rw - statusLeft - 8, 22)
    put(divider, rw - 3, 42, 6, h - 42)
    let room = w - sw
    let nav = sw > 0 ? sw + 8 : lights + 38
    let left = nav
    let scratch = focused?.isScratchChat == true
    let projectName = scratch ? "No project" : chromeProject?.name ?? focused?.draft.newChat?.folder.map {
      ($0 as NSString).lastPathComponent
    }
    projectMenu.title = projectName.map { $0 + "  ⌄" } ?? "Project"
    projectMenu.setAccessibilityLabel(projectName.map { "Project menu for \($0)" } ?? "Project menu")
    projectMenu.image = scratch ? NSImage(systemSymbolName: "square.dashed", accessibilityDescription: nil)
      : projectName.map { ProjectMark.image($0, style: s) }
    projectMenu.isHidden = projectName == nil
    updateChromeChanges(for: current?.id)
    rightPanel.title = chromeChangesCount.map { "Changes \($0)" } ?? "Changes"
    let projectWidth = projectName == nil ? 0 : min(180, projectMenu.intrinsicContentSize.width + 14)
    let showsChanges = current != nil && (chromeChangesCount ?? 0) > 0
      && workspaceSplitSurfaces.contains(.changes) && !isWorkspaceSplitOpen(.changes)
    let changesWidth = showsChanges ? rightPanel.intrinsicContentSize.width + 10 : 0
    let detailsWidth: CGFloat = current == nil ? 0 : 28
    let hasWorkspaceTab = !tabs.ids.isEmpty
    let hasSplitMenu = !workspaceSplitSurfaces.isEmpty || leaves.count > 1
    rightPanel.isHidden = true
    let shortcuts = workspaceQuickActions
    for (surface, button) in workspaceShortcuts {
      button.isHidden = true
      button.isEnabled = canPresentWorkspaceSurface(surface)
      button.setAccessibilityValue(isWorkspaceSplitOpen(surface))
      button.paint(isWorkspaceSplitOpen(surface) ? s.activeTab : .clear, 6)
    }
    let showsPinned = shortcuts.first == tabs.pinnedWorkspaceSurface && !shortcuts.isEmpty
    let buttons = shortcuts.compactMap { workspaceShortcuts[$0] }
    let quickActions = buttons.map { ($0, min(128, $0.intrinsicContentSize.width + 12)) }
    let changes = (rightPanel, changesWidth + (changesWidth > 0 ? 12 : 0))
    let actions = showsPinned
      ? Array(quickActions.prefix(1)) + [changes] + Array(quickActions.dropFirst())
      : [changes] + quickActions
    let controls: [(ActionButton, CGFloat)] = [
      (projectMenu, projectWidth), (foxMenu, hasWorkspaceTab && !scratch ? 28 : 0), (details, detailsWidth),
    ] + actions + [(split, hasSplitMenu ? 62 : 0)]
    let toolbarLeft = w - 6 - controls.reduce(0) { $0 + $1.1 }
    put(header, sw, 0, room, 44)
    header.put(headerRule, 0, 43.5, room, 0.5)
    sidebarName.textColor = s.sidebarText
    sidebarName.isHidden = rw < 180
    let sidebarNameHeight = ceil(sidebarName.fittingSize.height)
    rail.put(sidebarName, lights + 36, floor((40 - sidebarNameHeight) / 2), rw - lights - 40, sidebarNameHeight)
    back.isEnabled = backStack.contains { tabs.layouts[$0] != nil }
    forward.isEnabled = forwardStack.contains { tabs.layouts[$0] != nil }
    back.isHidden = true
    forward.isHidden = true
    var x = toolbarLeft
    for (button, width) in controls {
      button.isHidden = width == 0
      put(button, x, 8, width, 28)
      x += width
    }
    undoClose.isHidden = tabs.recentlyClosed.isEmpty
    layoutTabs(left: left, available: max(0, toolbarLeft - left - (undoClose.isHidden ? 28 : 56)))
    put(undoClose, newTab.frame.maxX, 8, 28, 28)
    undoClose.isHidden = undoClose.isHidden || !compactTabs.isHidden
    notice.isHidden = warning.isEmpty
    put(notice, sw + 10, 44, room - 20, 22)
    let top: CGFloat = warning.isEmpty ? 44 : 70
    put(canvas, sw, top, room, h - top)
    layoutPanes()
    let ready = hasShell && leaves.isEmpty && connected
    let empty = ready && !shell.projects.contains { $0.path != scratchRoot }
    start.isHidden = !ready || empty
    start.title = NativeStrings.text("New chat")
    start.setAccessibilityLabel(start.title)
    start.imagePosition = .noImage
    start.paint(s.panel, 10, s.line)
    emptyProjectActions.isHidden = !empty
    if empty {
      let width = min(520, canvas.bounds.width - 24)
      let center = floor((canvas.bounds.width - width) / 2)
      canvas.put(emptyProjectActions, center, max(0, canvas.bounds.midY - 42), width, 86)
      emptyHeading.alignment = .center
      emptyHeading.textColor = s.text
      emptyProjectActions.put(emptyHeading, 0, 0, width, 38)
      #if !FOX_STORE
        let available = [emptyAdd, emptyImport] + (scratchRoot == nil ? [] : [emptyScratch])
      #else
        let available = [emptyAdd] + (scratchRoot == nil ? [] : [emptyScratch])
      #endif
      emptyScratch.isHidden = scratchRoot == nil
      for button in available { button.imagePosition = .imageLeading }
      let sizes = available.map { max(66, $0.intrinsicContentSize.width + 14) }
      var x = max(0, (width - sizes.reduce(0, +) - CGFloat(sizes.count - 1) * 8) / 2)
      for (button, size) in zip(available, sizes) {
        button.contentTintColor = button === emptyAdd ? s.onAccent : s.text
        button.paint(button === emptyAdd ? s.accent : s.panel, 7, button === emptyAdd ? nil : s.line)
        emptyProjectActions.put(button, x, 46, size, 29)
        x += size + 8
      }
    }
    let shortcut = commands.first { $0.title == "New Chat…" }?.shortcut
    startHint.stringValue = shortcut ?? ""
    startHint.font = s.font(-3)
    startHint.textColor = s.muted
    startHint.alignment = .center
    startHint.isHidden = start.isHidden || startHint.stringValue.isEmpty
    let canReopen = !tabs.recentlyClosed.isEmpty
    let reopenShortcut = commands.first { $0.title == "Reopen Closed Tab" }?.shortcut ?? ""
    reopenHint.title = [NativeStrings.text("Reopen tab"), reopenShortcut].filter { !$0.isEmpty }.joined(separator: "  ")
    reopenHint.contentTintColor = s.text
    reopenHint.paint(s.panel, 8, s.line)
    reopenHint.isHidden = start.isHidden || !canReopen
    let hintWidth = ceil(startHint.intrinsicContentSize.width)
    let reopenWidth = canReopen ? ceil(reopenHint.intrinsicContentSize.width) + 14 : 0
    let actionWidth: CGFloat = 106
    let total = actionWidth + hintWidth + (hintWidth > 0 ? 8 : 0) + (canReopen ? reopenWidth + 12 : 0)
    let hintX = floor(canvas.bounds.midX - total / 2)
    let actionY = floor(canvas.bounds.midY - 14)
    canvas.put(start, hintX, actionY, actionWidth, 28)
    canvas.put(startHint, hintX + actionWidth + 8, actionY + 3, hintWidth, 23)
    canvas.put(reopenHint, hintX + total - reopenWidth, actionY, reopenWidth, 28)
    if let palette {
      let width = min(w - 24, palette.centered ? 576 : 560)
      let x = min(w - width - 12, max(12, canvas.frame.midX - width / 2))
      palette.place(in: self, width: width, leading: x)
    }
  }
}
