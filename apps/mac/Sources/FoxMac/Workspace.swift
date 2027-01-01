import AppKit
import FoxKit
import FoxTerm

final class Workspace: Surface {
  weak var owner: Application?
  let server: any FoxServer
  let live: Bool
  var p: Preferences
  var tabs: Tabs {
    didSet {
      guard oldValue.active != tabs.active else { return }
      if let previous = oldValue.active, oldValue.unreadTabs.contains(previous), oldValue.unreadTabSubjects[previous] == nil,
        let chat = oldValue.layouts[previous]?.leaves.compactMap(\.chatID).first
      {
        markUnread(chat)
      }
      if let active = tabs.active { tabs.unreadTabs.remove(active) }
    }
  }
  var lastDisplayedTab: String?
  var shell = ShellState()
  var hasShell = false
  private(set) var toolbarStart: CGFloat = 0
  var lastScreen: LastScreen?
  var awaitsAgents = false
  var serverInfo: ServerInfo? {
    didSet {
      sidebar.hasCopyLink = serverInfo?.environmentID.isEmpty == false
      if oldValue?.commandOutputStreaming != serverInfo?.commandOutputStreaming { needsLayout = true }
      guard oldValue?.sessionID != serverInfo?.sessionID || oldValue?.environmentID != serverInfo?.environmentID else { return }
      sidebarCapabilitiesTask?.cancel()
      applySidebarCapabilities(nil)
      guard serverInfo != nil, let remote = server as? RemoteServer else { return }
      sidebarCapabilitiesTask = Task { [weak self] in
        let capabilities = try? await remote.sidebarCapabilities()
        guard !Task.isCancelled else { return }
        self?.applySidebarCapabilities(capabilities)
      }
    }
  }
  private var sidebarCapabilitiesTask: Task<Void, Never>?
  var sidebarRegenerating = Set<String>()
  var sidebarProjectPin: ((String, Bool) async throws -> Void)?
  var sidebarProjectChange: (([String: JSONValue]) async throws -> Void)?
  var workspaceCapabilities: WorkspaceCapabilities? {
    didSet { if let workspaceCapabilities { offeredCapabilities = workspaceCapabilities } }
  }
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
  var ownPinnedDraftMachines = Set<String>()
  /// The same set in every window.
  var pinnedDraftMachines: Set<String> {
    get { (owner?.root.workspace ?? self).ownPinnedDraftMachines }
    set { (owner?.root.workspace ?? self).ownPinnedDraftMachines = newValue }
  }
  var restoredTabs = false
  var drafts = [String: Draft]()
  var composerStash: [StashedPrompt] {
    get { (owner?.root.workspace ?? self).environmentComposerStash }
    set { (owner?.root.workspace ?? self).environmentComposerStash = newValue }
  }
  private var environmentComposerStash = [StashedPrompt]()
  var recentDraftFolders = [String]()
  var scratchRoot: String? {
    didSet {
      guard oldValue != scratchRoot else { return }
      sidebar.scratchRoot = scratchRoot
      updateSidebar()
      focused?.refresh()
    }
  }
  var draftsWithoutTabs = false
  var archivedSearch: (at: Date, chats: [SavedChat])?
  var backStack = [TabVisit]()
  var forwardStack = [TabVisit]()
  var navigatingHistory = false
  var archiveLookup: ((String) async throws -> [SavedChat])?
  lazy var back = s.button("Back", "chevron.left") { [weak self] in self?.navigateHistory(-1) }
  lazy var forward = s.button("Forward", "chevron.right") { [weak self] in self?.navigateHistory(1) }
  lazy var sidebarQuery: NSTextField = {
    let field = LiteralTextField()
    field.setAccessibilityLabel("Search chats")
    field.isBezeled = false
    field.drawsBackground = false
    field.lineBreakMode = .byClipping
    field.delegate = self
    return field
  }()
  private lazy var sidebarSearchIcon = s.button("Search chats") { [weak self] in self?.focusSidebarSearch() }
  private lazy var sidebarPlaceholder = s.label(NativeStrings.text("Search"), -1, s.sidebarMuted)
  private lazy var sidebarClear = s.button("Clear chat search", "xmark") { [weak self] in
    guard let self else { return }
    clearSidebarSearch()
    window?.makeFirstResponder(sidebarQuery)
  }
  private var sidebarSearchTask: Task<Void, Never>?
  var sidebarMessageSearch: ((String) async throws -> [ChatSearchMatch])?
  private var sidebarSearchResults = [String: String]()
  var sidebarOlderRead: ((OlderSettledShelf, OlderSettledCursor, [String]?, Int) async throws
    -> (chats: [Chat], next: OlderSettledCursor?))?
  var sidebarOlderTask: Task<Void, Never>?
  var sidebarOlderCursors = [String: OlderSettledCursor]()
  var sidebarOlderDone = Set<String>()
  private var recoveringOlderTabs = Set<String>()
  private var missingOlderTabs = Set<String>()
  var sidebarParking = Set<String>()
  var sidebarUndo: SidebarUndo? { didSet { needsLayout = true } }
  var sidebarUndoExpiry: Task<Void, Never>?
  var backgroundPopover: NSPopover?
  lazy var backgroundLine: SidebarAction = {
    let line = SidebarAction("", "gearshape.2", s) { [weak self] in self?.showBackgroundWork() }
    line.leadingLabelX = SidebarAction.projectLabelX
    line.trailingInset = 8
    line.setAccessibilityHelp(NativeStrings.text("Shows work that no tab shows"))
    return line
  }()
  lazy var sidebarUndoLine = SidebarUndoLine(s) { [weak self] in
    Task { await self?.undoSidebarAction() }
  }
  let sidebarFade = SidebarFade()
  lazy var crashCard = CrashLine(s) { [weak self] in
    #if !FOX_STORE
      self?.owner?.showCrashDetails()
    #endif
  } close: { [weak self] in
    #if !FOX_STORE
      self?.owner?.dismissCrashNote()
    #endif
  }

  func placeFade() {
    let clip = sidebar.contentView.bounds
    sidebarFade.isHidden = sidebar.isHidden || clip.maxY >= sidebar.table.frame.maxY - 1
  }
  var sidebarRestoreSettle: ((String, Date?) async throws -> Void)?
  var sidebarOrderWrite: ((String, String, String?) async throws -> Void)?
  var sidebarShelfRequest: ((String, String, Date?) async throws -> Void)?
  var sidebarTerminalInspect: ((TerminalRef, Bool) async throws -> SidebarTerminalInfo)?
  var sidebarTerminalClose: ((TerminalRef) async throws -> Void)?
  var sidebarTerminalConfirmation: (([String]) async -> Bool)?
  var closingOtherTabs = false
  lazy var sidebarViewButton = s.button("Organize chats", "slider.horizontal.3") { [weak self] in self?.showSidebarView() }

  lazy var needsAttention = SidebarAction("", "circle.dot", s) { [weak self] in self?.showSidebarAttention() }

  private(set) var sidebarFolded = false
  private var sidebarCompact = false

  private func placeAttention() {
    needsAttention.isHidden = sidebar.attentionChats.isEmpty || (sidebarFolded ? sidebarCompact : sidebar.showsAttention)
    if !sidebarFolded, rail.subviews.last !== needsAttention {
      rail.addSubview(needsAttention, positioned: .above, relativeTo: sidebar)
    }
    let room: CGFloat = needsAttention.isHidden ? 0 : Measures.sidebarAttentionRoom
    guard sidebar.contentInsets.top != room else { return }
    let clip = sidebar.contentView
    let atTop = clip.bounds.minY <= 0
    sidebar.automaticallyAdjustsContentInsets = false
    sidebar.contentInsets.top = room
    if atTop {
      clip.scroll(to: NSPoint(x: clip.bounds.minX, y: -room))
      sidebar.reflectScrolledClipView(clip)
    }
  }

  /// Opens the list at the button that counts, or at the sidebar while the button is away.
  func showSidebarAttention() {
    guard let app = owner else { return }
    let button = needsAttention.isHidden ? sidebarFilter : needsAttention
    let local = button.convert(button.bounds, to: nil)
    app.root.attention.showNeeds(window?.convertToScreen(local) ?? local)
  }

  lazy var sidebarFilter = s.button("Filter chats", "line.3.horizontal.decrease") { [weak self] in
    self?.showSidebarFilters()
  }
  lazy var sidebarScopeChip = SidebarAction("", "line.3.horizontal.decrease", s) { [weak self] in
    self?.sidebar.scope = .all
  }
  lazy var foxMenu = s.button("Check & search") { [weak self] in self?.toggleFoxPanel() }
  lazy var details = s.button("Chat detail") { [weak self] in
    self?.showDetailMenu()
  }
  private func showDetailMenu() {
    chatDetailMenu().popUp(positioning: nil, at: .zero, in: details)
  }

  var terminalTranscriptChats = Set<String>()

  func showChatOutline() {
    guard let transcript = (focused ?? primary)?.transcript else { return }
    let menu = NSMenu()
    menu.appearance = appearance
    for message in transcript.items.filter({ $0.role == .user && !$0.text.isEmpty }).suffix(120) {
      let firstLine = message.text.split(whereSeparator: \.isNewline).first.map(String.init) ?? message.text
      menu.chatAction(String(firstLine.prefix(100))) { [weak transcript] in transcript?.scrollToMessage(message.id) }
    }
    if !menu.items.isEmpty { menu.addItem(.separator()) }
    menu.chatAction("First message") { [weak transcript] in transcript?.scrollToStart() }
    menu.chatAction("Latest message") { [weak transcript] in transcript?.scrollToEnd() }
    if let model = current?.model {
      menu.addItem(.separator())
      menu.chatAction("Usage limits") { [weak self] in
        guard let self else { return }
        showUsageLimits(anchor: details, model: model)
      }
    }
    menu.popUp(positioning: nil, at: .zero, in: details)
  }

  func chatDetailMenu(for chat: String? = nil) -> NSMenu {
    let menu = NSMenu()
    menu.appearance = appearance
    let detailChat = chat ?? commandChat?.id
    let selected = detailChat.map { p.detail(of: $0) }
    for level in ChatDetail.allCases {
      menu.chatAction(NativeStrings.text(level.title), enabled: detailChat != nil) { [weak self] in
        guard let detailChat else { return }
        self?.setChatDetail(level, of: detailChat)
      }
      menu.items.last?.state = level == selected ? .on : .off
      menu.items.last?.toolTip = NativeStrings.text(level.explanation)
    }
    if !s.terminal, let terminalChat = chat ?? focused?.id {
      menu.addItem(.separator())
      menu.chatAction("Terminal view") { [weak self] in
        guard let self else { return }
        terminalTranscriptChats.formSymmetricDifference([terminalChat])
        showChatDetails()
      }
      menu.items.last?.toolTip = "This chat as a full terminal transcript"
      menu.items.last?.state = terminalTranscriptChats.contains(terminalChat) ? .on : .off
    }
    return menu
  }

  func setChatDetail(_ level: ChatDetail) {
    guard let chat = commandChat?.id else { return }
    setChatDetail(level, of: chat)
  }

  private func setChatDetail(_ level: ChatDetail, of chat: String) {
    let app = owner?.root
    var spaces = [self]
    for space in [app?.workspace].compactMap({ $0 }) + (app?.children.map(\.workspace) ?? []) where !spaces.contains(where: { $0 === space }) {
      spaces.append(space)
    }
    for space in spaces {
      space.p.setDetail(level, of: chat)
      space.showChatDetails()
      space.needsLayout = true
    }
    changed?()
  }

  func showChatDetails() {
    for host in Array(panes.values) + Array(parked.values) {
      guard let chat = host.content as? Conversation else { continue }
      chat.transcript.setDetail(p.detail(of: chat.id), terminal: terminalTranscriptChats.contains(chat.id))
    }
  }
  lazy var rightPanel = s.button("Changes") { [weak self] in self?.toggleChanges() }
  lazy var workspaceShortcuts = Dictionary(uniqueKeysWithValues: WorkspaceSplitSurface.allCases.map { surface in
    (surface, s.button(surface == .device ? NativeStrings.text(surface.title) : surface.title, surface.symbol) { [weak self] in self?.toggleWorkspaceSplit(surface) })
  })
  let projectChevron = NSImageView()
  lazy var projectMenu = s.button("Project") { [weak self] in self?.openProjectMenu() }
  lazy var undoClose = s.button("Reopen tab", "arrow.uturn.backward") { [weak self] in
    self?.reopenClosedTab()
  }
  var chromeProject: Project? {
    (focused ?? primary)?.draftProject ?? shell.projects.first { $0.id == contextChat?.projectID }
  }
  lazy var pinnedChatPane = s.button("Pin a pane") { [weak self] in self?.togglePinnedChatPane() }
  var offeredChatPanels: [String: Set<ProactiveChatPanel>] = [:]
  var offeredPullRequests: [String: Set<ChatPullRequestRef>] = [:]
  var externalChatLinkOpen: ((URL) -> Void)?
  var lastProactiveChat: String?
  var sideChatStarts: [String: Task<Bool, Never>] = [:]
  var unconfirmedSideChats: [String: String] = [:]
  var sideChatDeliveries: [SideChatQuestion: SideChatDelivery] = [:]
  var proactiveTurnRead: ((String, String) async throws -> CompletedTurnChanges)?
  var proactiveTurnTask: Task<Void, Never>?
  var proactiveTurnSeen: [String: String] = [:]
  var proactiveTurnRequest: (chat: String, run: String, revision: Int)?
  var inspectorRevision = 0
  private var changesChat: String?
  private(set) var changesTask: Task<Void, Never>?
  var sidebarChangesRead: ((String) async throws -> Int?)?
  var changeCounts = [String: Int]()
  /// The lines beside the message box, from the same answer as the count on the Changes button.
  private(set) var changeLines = [String: BranchChanges]()
  /// The title bar has no room for the count of changes, so the message row says it.
  var countsInMessageRow = false {
    didSet { if countsInMessageRow != oldValue { drafts.values.forEach { $0.visible?.needsLayout = true } } }
  }

  func keepChangeLines(_ changes: BranchChanges?, for chat: String) {
    guard changeLines[chat] != changes else { return }
    changeLines[chat] = changes
    for case let view as Conversation in panes.values.map(\.content) where view.id == chat { view.needsLayout = true }
  }
  var chromeChangesCount: Int? {
    didSet { if chromeChangesCount != oldValue { needsLayout = true } }
  }

  /// The server counts the files of the branch, as the Changes panel shows them. Without it the open checkout counts.
  func countChanges(_ files: Int?, for chat: String) {
    if sidebarChangesRead != nil || server(for: chat) is RemoteServer {
      updateChromeChanges(for: chat, refresh: true)
    } else {
      chromeChangesCount = files
    }
  }

  func updateChromeChanges(for chat: String?, refresh: Bool = false) {
    let permitted = canReadWorkspaceFiles
    let target = permitted ? chat : nil
    guard changesChat != target || (target != nil && refresh) else { return }
    if changesChat != target {
      let known = target.flatMap { changeCounts[$0] }
      chromeChangesCount = known
    }
    changesChat = target
    changesTask?.cancel()
    guard let target, let reader = server(for: target) as? any ProjectReader else { return }
    let remote = server(for: target) as? RemoteServer
    let read = sidebarChangesRead
    changesTask = Task { [weak self] in
      do {
        if refresh { try await Task.sleep(for: .milliseconds(150)) }
        let count: Int?
        if let read {
          count = try await read(target)
        } else if let path = await reader.directory(target) {
          if let remote {
            let changes = try await remote.branchChanges(path)
            guard !Task.isCancelled else { return }
            self?.keepChangeLines(changes, for: target)
            count = changes?.files
          } else {
            let checkout = try await reader.checkout(path)
            count = checkout.workingTree.filesOmitted == true ? nil : checkout.workingTree.files.count
          }
        } else {
          count = nil
        }
        guard !Task.isCancelled else { return }
        self?.changeCounts[target] = count
        self?.chromeChangesCount = count
        self?.needsLayout = true
      } catch {
        guard !Task.isCancelled else { return }
        self?.chromeChangesCount = nil
        self?.needsLayout = true
      }
    }
  }

  let canvas = FileDropSurface()
  var folderCopies: (any FolderCopyKeeper)?
  var interruptedServer: (any InterruptedWorkServer)?
  var interrupted = [InterruptedWork]() { didSet { if oldValue != interrupted { needsLayout = true } } }
  var askedForInterrupted = Set<String>()
  lazy var interruptedNotice = InterruptedNotice(s, continueAll: { [weak self] in
    guard let self else { return }
    finishInterrupted(interrupted, continuing: true)
  }, choose: { [weak self] in self?.chooseInterrupted() })
  var sidebarDrop: FileDrop?
  var pageDrop: FileDrop?
  let seenChats = SeenChats()
  var panes = [Pane: PaneView](), parked = [Pane: PaneView]()
  var handles = [UUID: DragHandle]()
  var zoomed: Pane?
  var terminalDocks = [Pane: TerminalDock]()
  var zoomedTerminalTab: String?
  var browserPreviews = [String: Pane]()
  lazy var browserHistory = BrowserHistory.kept(live: live)
  var pagePopups = [NSWindow]()
  var opensFile: Task<Void, Never>?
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
    return bounds.width < Measures.sidebarBreakpoint
  }
  lazy var notice = WorkspaceNotice(s) { [weak self] in self?.dismissNotice() }
  lazy var sidebarName: ActionButton = {
    let home = s.button("Fox") { [weak self] in self?.openHome() }
    home.setAccessibilityRole(.link)
    home.setAccessibilityLabel("Fox home")
    home.toolTip = "Fox home"
    home.alignment = .left
    return home
  }()
  var confirmsTerminalClose: Bool { p.confirmTerminalClose ?? tabs.confirmTerminalClose }
  var confirmsTerminalPaste: Bool { p.confirmTerminalPaste ?? tabs.confirmTerminalPaste }
  var terminalAppearance = AppearanceTerminalSettings.defaults {
    didSet {
      guard terminalAppearance != oldValue else { return }
      for host in Array(panes.values) + Array(parked.values) {
        if let terminal = host.content as? TerminalView { configureTerminalBehavior(terminal, of: host.pane?.chatID) }
      }
      if let terminal = overlayInspector?.classicPane?.content as? TerminalView {
        configureTerminalBehavior(terminal)
      }
      owner?.root.quickTerminal.apply(from: self)
      for child in owner?.children ?? [] {
        child.workspace.terminalAppearance = terminalAppearance
      }
    }
  }

  func configureTerminalBehavior(_ terminal: TerminalView, of chat: String? = nil) {
    let terminalAppearance = facts(for: chat).terminalAppearance
    terminal.commandMarks = terminalAppearance.terminalCommandMarks != false
    terminal.highlightInput = terminalAppearance.terminalInputHighlighting != false
    terminal.historyLines = terminalAppearance.terminalHistoryLines ?? 5_000
  }
  var openingTerminals = Set<TerminalRef>()
  var terminalMessageDrafts = [TerminalRef: TerminalMessageDraft]()
  var closingTerminals = Set<TerminalRef>()
  var terminalCloseOffers = [TerminalCloseOffer]()
  var terminalCloseOffer: TerminalCloseOffer? { terminalCloseOffers.last }
  lazy var terminalCloseBanner = Surface()
  var terminals = [TerminalInfo]() {
    didSet {
      guard terminals != oldValue else { return }
      for host in panes.values { (host.content as? Conversation)?.refreshNotice() }
      for (pane, host) in panes.merging(parked, uniquingKeysWith: { first, _ in first }) {
        guard !host.terminalStopped, case .terminal(let chat, let id) = pane,
          let info = terminals.first(where: { $0.threadId == chat && $0.terminalId == id })
        else { continue }
        host.name(info.label, folder: info.paneDetail)
        (host.content as? TerminalView)?.refreshMessageAvailability()
      }
      rebuildStrip()
    }
  }
  var offeredPermissions = Set<String>()
  var offeredCapabilities: WorkspaceCapabilities?
  var permissions = Set<String>() {
    didSet {
      if !permissions.isEmpty { offeredPermissions = permissions }
      if oldValue != permissions { refreshLinkedItems() }
      if permissions.contains("terminal:operate") != oldValue.contains("terminal:operate") {
        refreshTerminalMessageAvailability()
      }
    }
  }

  private func refreshTerminalMessageAvailability() {
    for host in panes.values {
      (host.content as? TerminalView)?.refreshMessageAvailability()
      host.needsLayout = true
    }
  }
  var providers = [Provider]()
  var usageSourcesTask: Task<Void, Never>?
  var projectDefaults: [String: JSONValue] = [:]
  var projectFiles: [String: [String: JSONValue]] = [:]
  var picturesTask: Task<Void, Never>?
  var pairedProjectShells: [String: (Destination, ShellState)] = [:]
  var archived = [String]()
  var pendingChats = Set<String>()
  var unreadSubmitted = Set<String>()
  var readResults = [String: Date]()
  lazy var isInFront: () -> Bool = { [weak self] in self?.window?.isKeyWindow == true }
  var defaultModel: FoxModel? {
    homeFacts.defaultModel(root.p)
  }
  lazy var add = SidebarAction(NativeStrings.text("Add project"), nil, s) { [weak self] in
    self?.addProject()
  }
  lazy var start = s.button("New Chat", "square.and.pencil") { [weak self] in self?.newChat() }
  private let emptyProjectActions = Surface()
  private lazy var emptyHeading = s.label(NativeStrings.text("Add a project"), 15, nil, .semibold)
  private lazy var emptyAdd = s.button(NativeStrings.text("Add project"), "plus") { [weak self] in
    self?.addProject()
  }
  #if !FOX_STORE
    private lazy var emptyImport = s.button("Import", "tray.and.arrow.down") { [weak self] in
      self?.openWorkLibrary(.importing)
    }
  #endif
  lazy var emptyScratch = s.button("Chat without a project", "square.dashed") { [weak self] in
    guard let self else { return }
    newChat()
    focused?.startWithoutProject()
  }
  let recentChats = Surface()
  lazy var reopenHint = s.button("Reopen Closed Tab") { [weak self] in self?.reopenClosedTab() }
  lazy var switchPane = s.button("Switch pane") { [weak self] in self?.showPaneSelection() }
  var connected = true {
    didSet {
      if connected != oldValue { refreshTerminalMessageAvailability() }
    }
  }
  var connectionNotice = ""
  var connectionActions = [(title: String, run: () -> Void)]()
  var deviceCatalogs = [ObjectIdentifier: DeviceCatalog]()
  var deviceNote = ""
  var deviceNoteTimer: Task<Void, Never>?
  var alerts = [WindowAlert]()
  var alertTimer: Task<Void, Never>?
  lazy var connectionsButton = s.button("Connections", "laptopcomputer.and.iphone") { [weak self] in self?.showConnections() }
  let connectionsDot = Surface()
  var chatNotices = [String: String]()
  var noticeTimes = [String: Date]()
  var noticeTimers = [String: Task<Void, Never>]()
  var noticeLifetime = Duration.seconds(8)
  var walkthroughNotice = ""
  var walkthroughNoticeTimer: Task<Void, Never>?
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
  let plainMark = MaskingLabel(labelWithString: "")
  var connectionLabel = "Connected"
  lazy var moreChrome: ActionButton = s.button("More actions", "ellipsis") { [weak self] in
    self?.showMoreChrome()
  }
  lazy var compactTabs: ActionButton = s.button("Workspace tabs", "chevron.down") { [weak self] in
    guard let self else { return }
    if usesWorkspaceTabs { showCompactTabMenu() }
    else if let selected, let tab = tabs.active { perform(.rename, on: tab, pane: selected) }
  }

  private func showMoreChrome() {
    let menu = NSMenu()
    for (title, button) in overflowActions {
      if button === details {
        let item = NSMenuItem(title: title, action: nil, keyEquivalent: "")
        item.submenu = chatDetailMenu()
        menu.addItem(item)
        continue
      }
      menu.chatAction(title, enabled: button.isEnabled) { [weak button] in button?.invoke() }
    }
    menu.popUp(positioning: nil, at: .zero, in: moreChrome)
  }

  var overflowActions = [(String, ActionButton)]()
  var settings, newTab: ActionButton
  let environmentBadge = MaskingLabel(labelWithString: "")
  let environmentArtwork = SidebarEnvironmentArtwork()
  var appearanceStage = "" { didSet { needsLayout = true } }
  var inspectorWidth: CGFloat {
    get {
      let p = owner?.root.workspace.p ?? self.p
      if p.sharedPanelWidth == true { return p.savedSharedPanelWidth ?? 410 }
      guard let chat = contextChat?.id else { return 410 }
      return p.savedChatPanelWidths?[inspectorWidthKey(chat)] ?? p.savedChatPanelWidths?[chat] ?? 410
    }
    set {
      let root = owner?.root
      let preferences = root?.workspace ?? self
      if preferences.p.sharedPanelWidth == true {
        preferences.p.savedSharedPanelWidth = newValue
        root?.children.forEach { $0.workspace.needsLayout = true }
        preferences.needsLayout = true
      } else if let chat = contextChat?.id {
        preferences.p.savedChatPanelWidths = preferences.p.savedChatPanelWidths ?? [:]
        preferences.p.savedChatPanelWidths?[inspectorWidthKey(chat)] = newValue
      }
      owner?.scheduleSave()
    }
  }

  private func inspectorWidthKey(_ chat: String) -> String {
    owner?.destination.map { $0.environmentID + ":" + chat } ?? chat
  }
  lazy var inspectorHandle = InspectorHandle { [weak self] width in
    guard let self else { return }
    inspectorWidth = min(640, max(330, width))
    needsLayout = true
  }
  var pages = [PageKind: WorkspacePage]()
  var pullPanelDrafts: [Pane: [PullRequestKey: PullRequestView.PanelDraft]] = [:]
  var pageKind: PageKind?
  var pageTab: String?
  /// The last search ended with a choice, and not with Escape.
  var choseInSearch = false
  var page: WorkspacePage? { pageKind.flatMap { pages[$0] } }
  private var pageCovers = [NSView]()
  var usageSheet: UsageSheet?
  var peek: ChatPeek?
  lazy var pageBack = {
    let back = SidebarAction(NativeStrings.text("Back"), "arrow.left", s) { [weak self] in self?.closePage() }
    back.trailingInset = 6
    return back
  }()
  lazy var footerButtons = [
    s.button("Pull requests") { [weak self] in self?.openPage(.pulls) },
    s.button("Issues", "dot.circle") { [weak self] in self?.openPage(.issues) },
    s.button("Usage") { [weak self] in self?.openUsage() },
  ]
  var navigationPopover: NSPopover?
  lazy var newChatAction = SidebarAction(NativeStrings.text("New chat"), "square.and.pencil", s) { [weak self] in
    self?.startNewChat()
  }
  var overlayInspector: Inspector?
  var inspector: Inspector? {
    get {
      if let overlayInspector { return overlayInspector }
      if let selected, let panel = panes[selected]?.content as? Inspector { return panel }
      return leaves.lazy.compactMap { self.panes[$0]?.content as? Inspector }.first ?? pendingInspector
    }
    set { pendingInspector = newValue }
  }
  var pendingInspector: Inspector?
  var restoringInspector: Pane?
  var drawerPanes = [String: Pane]()
  var openingDrawer = false
  var reopenedShells = Set<TerminalRef>()
  var roomyLayout: (tab: String, leaves: [Pane])?
  lazy var revealTerminal = s.button("Show Terminal", "terminal") { [weak self] in
    self?.toggleWorkspaceSplit(.terminal)
  }
  #if !FOX_STORE
    var updater: Updater?
    var recoveredDrafts = [SavedWorkspace.Message]()
    var readyUpdate = false {
      didSet {
        if readyUpdate { updateRow.settle() } else { updateRow.reset() }
        needsLayout = true
      }
    }
    lazy var updateRow = {
      let row = UpdatePill(s) { [weak self] force in self?.updater?.apply(force: force) }
      row.ask = { [weak self] chats in
        guard let self, let window, window.attachedSheet == nil else { return }
        updateQuestion(chats).present(on: window)
      }
      return row
    }()
    var superAgentOn = false { didSet { if superAgentOn != oldValue { needsLayout = true } } }
    lazy var superAgentRow = SuperAgentPill(s) { [weak self] in
      guard let flow = self?.owner?.root.localSetup?.superAgent else { return }
      flow.set(false)
      Task { @MainActor in
        await flow.work?.value
        if let message = flow.message { self?.report(NativeStrings.text(message)) }
      }
    }
    var workLibrary: NSWindow?
  #endif
  var pairedChats = [NSWindow]()
  var palette: Palette?
  var commands = [Command]() { didSet { sidebarShortcuts() } }
  var sharedKeybindings: SettingsKeybindings?
  var pairingForm: PairingForm?
  var phoneSheet: PhoneSheet?
  var changed: (() -> Void)?
  private(set) var s: Style
  init(_ server: any FoxServer, _ p: Preferences, _ tabs: Tabs, live: Bool = true) {
    self.server = server
    self.p = p
    self.p.migrateBackgroundAlerts()
    self.tabs = tabs
    self.live = live
    if live { NativeStrings.choice = p.language }
    if live { ScreenMask.on = p.broadcastMode == true }
    let style = Style(p)
    s = style
    sidebar = SourceList(style)
    status = style.label("", -3, style.muted)
    settings = style.button("Settings", "gearshape") {}
    newTab = style.button("New tab", "plus") {}
    super.init(frame: .zero)
    sidebar.openLinkedItem = { [weak self] url, chat in self?.openChatLink(.web(url), in: chat) }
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
    configure()
    registerForDraggedTypes([PaletteBackdrop.chatType, SourceList.projectType])
  }
  required init?(coder: NSCoder) { fatalError() }
  override func viewDidChangeBackingProperties() {
    super.viewDidChangeBackingProperties()
    needsLayout = true
    divider.needsDisplay = true
  }

  override func viewDidMoveToWindow() {
    super.viewDidMoveToWindow()
    needsLayout = true
    window?.appearance = appearance
    _ = Self.workspaceEvents
  }
  /// Asks every connected computer. One that fails leaves the results of the others.
  func historySearch(older: Bool = true) -> (@Sendable (String) async throws -> [ChatSearchMatch])? {
    let ids = [nil] + computers.map { Optional(ComputerID.any($0.id)) }
    let sources = ids.compactMap { id -> (RemoteServer, OlderSettledShelf?)? in
      guard facts(for: id).connected, let remote = server(for: id) as? RemoteServer else { return nil }
      return (remote, older ? olderShelf(for: id) : nil)
    }
    guard !sources.isEmpty else { return nil }
    return { query in
      try await withThrowingTaskGroup(of: Result<[ChatSearchMatch], Error>.self) { group in
        for (remote, shelf) in sources {
          group.addTask {
            do { return .success(try await remote.searchChatHistory(query, olderSettled: shelf)) }
            catch { return .failure(error) }
          }
        }
        var matches = [ChatSearchMatch](), failure: Error?, answered = false
        for try await result in group {
          switch result {
          case .success(let found): matches += found; answered = true
          case .failure(let error): failure = error
          }
        }
        if !answered, let failure { throw failure }
        return matches
      }
    }
  }

  @objc func searchSidebar() {
    let query = sidebarQuery.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
    needsLayout = true
    sidebarSearchTask?.cancel()
    sidebarSearchResults.removeAll()
    sidebar.archivedHits = []
    sidebar.setSearch(query)
    guard query.count >= 2, let search = sidebarMessageSearch ?? historySearch() else { return }
    sidebarSearchTask = Task { [weak self] in
      do {
        try await Task.sleep(for: .milliseconds(180))
        async let archive = self?.archivedForSearch() ?? []
        let matches = try await search(String(query.prefix(200)))
        guard !Task.isCancelled, let self else { return }
        var snippets = [String: String]()
        for match in matches where snippets[match.threadId] == nil {
          sidebarSearchResults[match.threadId] = match.messageId
          snippets[match.threadId] = match.snippet
        }
        sidebar.setSearch(query, messageMatches: Set(snippets.keys), snippets: snippets)
        let archived = await archive
        guard !Task.isCancelled else { return }
        sidebar.archivedHits = SourceList.archivedHits(archived, for: query, matches: matches.map(\.threadId), known: Set(shell.chats.map(\.id)))
        sidebar.update(shell, sidebar.active)
      } catch {
        if !Task.isCancelled { self?.report(error.localizedDescription) }
      }
    }
  }

  func sidebarHistoryMenu() -> NSMenu {
    let menu = NSMenu()
    menu.appearance = appearance
    let previous = p.sidebarRecentQueries ?? []
    menu.chatAction("Recent searches", enabled: false) {}
    for query in previous {
      menu.chatAction(query) { [weak self] in
        self?.sidebarQuery.stringValue = query
        self?.searchSidebar()
      }
    }
    if !previous.isEmpty {
      menu.addItem(.separator())
      menu.chatAction("Clear search history") { [weak self] in
        guard let self else { return }
        p.sidebarRecentQueries = []
        sidebar.setRecentSearches([])
        sidebarSearchIcon.menu = sidebarHistoryMenu()
        changed?()
      }
    }
    return menu
  }

  func rememberSidebarSearch() {
    let query = sidebarQuery.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !query.isEmpty else { return }
    p.sidebarRecentQueries = Array(([query] + (p.sidebarRecentQueries ?? []).filter { $0 != query }).prefix(10))
    sidebarSearchIcon.menu = sidebarHistoryMenu()
    changed?()
  }

  private func focusSidebarSearch() {
    window?.makeFirstResponder(sidebarQuery)
    sidebar.setRecentSearches(p.sidebarRecentQueries ?? [])
  }

  private func clearSidebarSearch() {
    rememberSidebarSearch()
    sidebarQuery.stringValue = ""
    searchSidebar()
  }

  private var sidebarFilterPopover: NSPopover?

  func restoreSidebarFrame() {
    sidebar.expandedShelves = tabs.expandedSidebarShelves
    sidebar.scope = tabs.sidebarProjectScope.isEmpty && !tabs.sidebarIncludesNoProject
      ? .all : .projects(tabs.sidebarProjectScope, includesNoProject: tabs.sidebarIncludesNoProject)
  }

  private func showSidebarView() {
    if sidebarFilterPopover?.isShown == true { sidebarFilterPopover?.close(); return }
    showSidebarPopup(sidebarViewMenu(), anchor: sidebarViewButton, width: sidebarViewWidth, reload: { [weak self] in self?.sidebarViewMenu() })
  }

  private func showSidebarFilters() {
    if sidebarFilterPopover?.isShown == true {
      sidebarFilterPopover?.close()
      return
    }
    showSidebarPopup(sidebarFilterMenu(), anchor: sidebarFilter, width: 280, searchProjects: true)
  }

  func showSidebarPopup(_ menu: NSMenu, anchor: NSView, width: CGFloat, searchProjects: Bool = false,
    reload: (() -> NSMenu?)? = nil) {
    sidebarFilterPopover?.close()
    let content = WindowFrameMenu(menu, style: s, width: width, searchProjects: searchProjects)
    let controller = NSViewController()
    controller.view = content
    let popover = NSPopover()
    popover.animates = Motion.enabled
    popover.behavior = .transient
    popover.appearance = appearance
    popover.contentViewController = controller
    popover.contentSize = content.frame.size
    content.resized = { [weak popover] in popover?.contentSize = $0 }
    content.selection = { [weak popover] in popover?.close() }
    if searchProjects { content.reloadActions = { [weak self] in self?.sidebarFilterMenu() ?? NSMenu() } }
    if let reload {
      content.reloadActions = { reload() ?? NSMenu() }
      content.staysOpen = true
      content.cancelMenu = { [weak popover] in popover?.close() }
    }
    sidebarFilterPopover = popover
    popover.show(relativeTo: anchor.bounds, of: anchor, preferredEdge: .maxY)
    if reload == nil { content.focusSearch() } else { content.focusMenu(at: 0) }
  }

  func sidebarFilterMenu() -> NSMenu {
    let menu = NSMenu()
    menu.appearance = appearance
    menu.chatAction("Add project", enabled: mayOperate(hereID)) { [weak self] in self?.addProject() }
    menu.items.last?.image = ChromeGlyph.addFolder
    menu.addItem(.separator())
    menu.chatAction("All projects") { [weak self] in self?.sidebar.scope = .all }
    menu.items.last?.state = sidebar.scope == .all ? .on : .off
    menu.items.last?.image = s.symbol("folder")
    func scope(_ title: String, _ project: Project?) {
      menu.chatAction(title) { [weak self] in
        guard let self else { return }
        let event = NSApp?.currentEvent
        selectSidebarProject(project?.id, extending: event?.type == .leftMouseUp
          && event?.modifierFlags.contains(.shift) == true)
      }
      guard let item = menu.items.last as? ChatMenuItem else { return }
      item.state = sidebar.scopeContains(project?.id) ? .on : .off
      item.image = project.map { ProjectMark.image($0, style: s) } ?? ProjectMark.none(s)
      if let project {
        let actions = sidebarProjectMenu(project)
        item.rowActions = actions
        item.pinAction = actions.item(withTitle: project.pinnedAt == nil ? "Pin project" : "Unpin project") as? ChatMenuItem
        item.pinned = project.pinnedAt != nil
      }
    }
    scope("No project", nil)
    for project in orderedSettingsProjects where !isScratch(project) {
      scope([project.name, markStyle(for: project.id)?.name].compactMap { $0 }.joined(separator: " · "), project)
    }
    if owner?.root.pairedSessionStore != nil || hasSeveralComputers {
      menu.addItem(.separator())
      if hasSeveralComputers {
        for item in computersMenu().items {
          item.menu?.removeItem(item)
          menu.addItem(item)
        }
      } else {
        menu.chatAction("Add computer…") { [weak self] in self?.addComputer() }
        menu.items.last?.image = s.symbol("desktopcomputer")
      }
    }
    return menu
  }

  func selectSidebarProject(_ project: String?, extending: Bool) {
    if extending { sidebar.toggleScopeProject(project) }
    else { sidebar.scope = project.map(SourceList.Scope.project) ?? .noProject }
  }

  var canReadWorkspaceFiles: Bool { server is any ProjectReader && allowsWorkspaceOperation("filesystem:read") }

  var foxPanelOpen: Bool {
    if isWorkspaceSplitOpen(.ready) { return true }
    guard let title = inspector?.titleLabel.stringValue else { return false }
    return title == WorkspaceSplitSurface.ready.title
  }

  func toggleFoxPanel() {
    guard canReadWorkspaceFiles else { return }
    if usesWorkspaceTabs { toggleWorkspaceSplit(.ready) }
    else if foxPanelOpen { overlayInspector?.dismiss() }
    else { inspectDatabase() }
  }

  func configure() {
    _ = WorkspaceGestures.monitor
    Motion.style = p.motion.flatMap(MotionStyle.init) ?? .snappy
    sidebarFilterPopover?.close()
    appearance = s.appearance
    window?.appearance = appearance
    divider.rule = .clear
    paint(s.canvas)
    rail.paint(s.sidebar)
    sidebarFade.ground = s.sidebar
    crashCard.apply(s)
    header.paint(s.titlebarSurface)
    headerRule.paint(s.titlebarLine)
    sidebar.pinned = { [weak self] in self?.changed?() }
    sidebar.dockShelves = true
    sidebar.scrolled = { [weak self] in self?.placeAttention(); self?.placeFade() }
    configureFileDrops()
    sidebar.isMuted = { [weak self] id in self?.isTabMuted(.chat(id)) == true }
    sidebar.isReachable = { [weak self] id in self?.facts(for: id).connected == true }
    sidebar.nextAttention = { [weak self] in self?.openNextAttention() }
    sidebar.workspaceTerminalTabs = { [weak self] in
      guard let self else { return [] }
      return listedTerminals()
    }
    sidebar.activeTerminalTab = { [weak self] in self?.listedTerminal }
    sidebar.chooseTerminalTab = { [weak self] in self?.openListedTerminal($0) }
    restoreSidebarFrame()
    sidebar.loadOlderSettled = { [weak self] in
      guard let self, sidebarOlderTask == nil else { return }
      sidebarOlderTask = Task { [weak self] in await self?.loadOlderSidebarChats() }
    }
    sidebar.shelfChanged = { [weak self] in
      self?.tabs.expandedSidebarShelves = $0
      self?.changed?()
    }
    sidebar.bringBack = { [weak self] id in self?.runSidebarRequest { try await self?.bringBack(id) } }
    sidebar.showFinished = { [weak self] in self?.changeList { $0.hidesFinished = false } }
    sidebar.clearScope = { [weak self] in self?.sidebar.scope = .all }
    sidebar.chooseRecentSearch = { [weak self] query in
      guard let self else { return }
      sidebarQuery.stringValue = query
      searchSidebar()
      window?.makeFirstResponder(sidebarQuery)
    }
    sidebar.clearRecentSearches = { [weak self] in
      guard let self else { return }
      p.sidebarRecentQueries = []
      sidebar.setRecentSearches([])
      sidebarSearchIcon.menu = sidebarHistoryMenu()
      changed?()
      window?.makeFirstResponder(sidebarQuery)
    }
    sidebar.scopeChanged = { [weak self] scope in
      guard let self else { return }
      switch scope {
      case .all: (tabs.sidebarProjectScope, tabs.sidebarIncludesNoProject) = ([], false)
      case .noProject: (tabs.sidebarProjectScope, tabs.sidebarIncludesNoProject) = ([], true)
      case .project(let id): (tabs.sidebarProjectScope, tabs.sidebarIncludesNoProject) = ([id], false)
      case .projects(let projects, let scratch):
        (tabs.sidebarProjectScope, tabs.sidebarIncludesNoProject) = (projects, scratch)
      }
      resetOlderSidebarPage()
      needsLayout = true
      changed?()
    }
    notice.apply(s)
    strip.paint(.clear)
    refreshSidebarListStyle()
    sidebar.stopGroup = { [weak self] in self?.stopGroup($0.id) }
    sidebar.markUnread = { [weak self] in self?.markUnread($0.id) }
    sidebar.environmentName = p.broadcastMode == true ? nil : owner?.destination?.base.host
    sidebar.terminalCounts = Dictionary(grouping: terminals, by: \.threadId).mapValues(\.count)
    if let chat = contextChat?.id, let title = focused?.branch.title, !title.isEmpty {
      sidebar.branchNames[chat] = title
    }
    sidebar.rename = { [weak self] in self?.rename($0) }
    sidebar.openArchived = { [weak self] in self?.rememberSidebarSearch(); self?.openArchived($0) }
    sidebar.hasLink = { [weak self] in self?.chatLink($0) != nil }
    sidebar.glance = { [weak self] in self?.peek($0.id, glance: true) }
    sidebar.saveName = { [weak self] in self?.saveName($0, $1) }
    sidebar.archive = { [weak self] in self?.performSidebarAction("Archive", chats: [$0], archiveConfirmed: true) }
    sidebar.didUnpin = { [weak self] chat, local in self?.presentUnpinUndo(chat, local: local) }
    sidebar.popOut = { [weak self] chat in
      guard let self, let owner else { return }
      open(chat.id)
      if let tab = tabs.containing(.chat(chat.id)) { owner.detach(tab, .chat(chat.id)) }
    }
    sidebar.isInProgram = { [weak self] in self?.isShownInProgram($0.id) == true }
    sidebar.isPoppedOut = { [weak self] chat in
      self?.owner?.root.children.contains(where: { $0.workspace.tabs.containing(.chat(chat.id)) != nil }) == true
    }
    sidebar.returnToMainWindow = { [weak self] chat in self?.returnSidebarChatToMainWindow(chat) }
    if let reader = server as? any ProjectReader {
      sidebar.copyChatLocation = { [weak self] chat, branch in
        Task {
          do {
            guard let path = await reader.directory(chat.id) else { throw FoxClientError.disconnected }
            if branch {
              guard let place = self?.server(for: chat.id) as? any ProjectReader,
                let name = try await place.checkout(path).refName else {
                self?.report("This folder has no branch.")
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
      sidebarProjectPin = { try await remote.pinProject($0, pinned: $1) }
      sidebar.sharedPin = { try await remote.mutateSidebar($1 ? "thread.pin" : "thread.unpin", chat: $0.id) }
      sidebar.sharedPinError = { [weak self] in self?.report($0) }
      sidebarOlderRead = { try await remote.olderSidebarChats(shelf: $0, before: $1, projectIDs: $2, limit: $3) }
      sidebarRestoreSettle = { try await remote.undoSidebarSettle($0, unsettledAt: $1) }
      sidebarOrderWrite = { try await remote.writeSidebarOrder($0, chat: $1, orderKey: $2) }
      sidebarShelfRequest = { try await remote.mutateSidebar($0, chat: $1, until: $2) }
      sidebarTerminalInspect = { try await remote.inspectSidebarTerminal($0, checkUnused: $1) }
      sidebarTerminalClose = { try await remote.closeSidebarTerminal($0) }
    }
    sidebar.settle = { [weak self] chat in
      self?.mutateSidebar(chat.settledOverride == "settled" ? "thread.unsettle" : "thread.settle", chats: [chat])
    }
    sidebar.snooze = { [weak self] chat in
      if SourceList.Filter.snoozed.includes(chat) {
        self?.mutateSidebar("thread.unsnooze", chats: [chat])
      } else {
        self?.applySidebarSnooze([chat], until: .now.addingTimeInterval(3600))
      }
    }
    sidebar.snoozeSelection = { [weak self] in self?.applySidebarSnooze($0, until: $1) }
    sidebar.projectMenuItems = { [weak self] in self?.sidebarProjectMenu($0) ?? NSMenu() }
    sidebar.hasRegenerateTitle = server is RemoteServer
    sidebar.canSaveSkills = server is RemoteServer
    sidebar.isRegeneratingTitle = { [weak self] in self?.sidebarRegenerating.contains($0.id) == true }
    sidebar.hasCopyLink = serverInfo?.environmentID.isEmpty == false
    sidebar.confirmDelete = p.confirmThreadDelete != false
    sidebar.mayWrite = { [weak self] in self?.mayOperate($0) == true }
    sidebar.chatWriteReason = { [weak self] in self?.chatWriteBlock($0) }
    sidebar.guestWriteReason = { [weak self] in self?.guestLinkBlock($0) }
    sidebar.isScratch = { [weak self] in self?.isScratch($0) == true }
    sidebar.computerMark = { [weak self] id in
      guard let self, p.broadcastMode != true else { return nil }
      return markStyle(for: id)
    }
    configureSidebarComputers()
    sidebar.isHere = { [weak self] id in
      guard let self else { return true }
      return facts(for: id).destination?.local ?? (!live && ComputerID.computer(id) == nil)
    }
    sidebar.create = { [weak self] in self?.newChat($0.id) }
    sidebar.choose = { [weak self] chat in
      guard let self else { return }
      rememberSidebarSearch()
      open(chat.id)
      if let message = sidebarSearchResults[chat.id] { focused?.transcript.revealMessage(message) }
    }
    sidebar.projectMoved = { [weak self] in self?.moveProject($0, before: $1) }
    sidebar.chatDropped = { [weak self] chat, target in
      Task { await self?.moveSidebarChat(chat, to: target) }
    }
    sidebar.groupMoved = { [weak self] in self?.setSidebarGroup($0, group: $1) }
    sidebar.sidebarAction = { [weak self] in self?.performSidebarAction($0, chats: $1, group: $2) }
    status.font = s.font(-2)
    status.textColor = s.sidebarMuted
    status.lineBreakMode = .byTruncatingMiddle
    foxMenu.image = Self.radarSymbol()
    foxMenu.imagePosition = .imageOnly
    details.image = ChromeGlyph.outline
    details.imagePosition = .imageOnly
    split.title = ""
    split.imagePosition = .noImage
    split.setAccessibilityLabel("Split")
    split.icon.image = ChromeGlyph.shared(.columns, size: Measures.compactSymbol)
    split.iconSize = Measures.compactSymbol
    split.leadingIconX = Measures.toolbarSymbolX
    split.leadingLabelX = Measures.toolbarLabelX
    split.trailingInset = 0
    split.apply(s)
    split.label.textColor = s.muted
    split.label.font = s.chromeFont(-2)
    split.icon.contentTintColor = s.muted
    projectMenu.imagePosition = .imageLeading
    sidebarQuery.font = s.font(-2)
    sidebarQuery.textColor = s.sidebarText
    sidebarPlaceholder.font = s.font(-2)
    sidebarPlaceholder.textColor = s.sidebarMuted
    sidebarPlaceholder.setAccessibilityElement(false)
    sidebarSearchIcon.image = ChromeGlyph.search(s.sidebarMuted)
    sidebarSearchIcon.menu = sidebarHistoryMenu()
    sidebarSearchIcon.imagePosition = .imageOnly
    sidebarClear.contentTintColor = s.sidebarMuted
    let chrome = [toggle, split, settings, connectionsButton, newTab, undoClose, moreChrome, compactTabs, back, forward, sidebarFilter, foxMenu,
      details, rightPanel, projectMenu, revealTerminal] + footerButtons + Array(workspaceShortcuts.values)
    projectChevron.image = s.symbol("chevron.down", size: Measures.foldSymbol)
    projectChevron.contentTintColor = s.muted
    projectChevron.setAccessibilityElement(false)
    if projectChevron.superview == nil { addSubview(projectChevron) }
    for button in chrome {
      button.image = button.image?.withSymbolConfiguration(.init(pointSize: Measures.compactSymbol, weight: Measures.symbolWeight))
      button.contentTintColor = s.muted
      button.setInteraction(hover: s.hover, pressed: s.pressed)
      button.setChromeFocus(s.accent)
    }
    for button in [settings, connectionsButton] + footerButtons {
      button.image = button.image?.withSymbolConfiguration(.init(pointSize: Measures.utilitySymbol, weight: Measures.symbolWeight))
    }
    foxMenu.contentTintColor = s.muted
    rightPanel.font = s.font(-3)
    for button in workspaceShortcuts.values { button.font = rightPanel.font }
    #if !FOX_STORE
      updateRow.apply(s)
      superAgentRow.apply(s)
    #endif
    footerButtons[0].image = Self.footerSymbol(pullRequest: true)
    footerButtons[0].imagePosition = .imageOnly
    footerButtons[1].image = ChromeGlyph.issues
    footerButtons[1].imagePosition = .imageOnly
    footerButtons[2].image = Self.footerSymbol(pullRequest: false)
    footerButtons[2].imagePosition = .imageOnly
    add.icon.image = ChromeGlyph.addFolder
    for button in [newChatAction, add] { button.apply(s) }
    sidebarShortcuts()
    settings.run = { [weak self] in self?.performCommand("Settings…") }
    newTab.run = { [weak self] in self?.showWorkspaceLaunchMenu() }
  }
  private static func radarSymbol() -> NSImage {
    let size = Measures.compactSymbol
    let image = NSImage(size: NSSize(width: size, height: size), flipped: true) { _ in
      let center = NSPoint(x: size / 2, y: size / 2)
      let rings = NSBezierPath()
      for radius in [size * 0.43, size * 0.26] {
        rings.move(to: NSPoint(x: center.x + radius, y: center.y))
        rings.appendArc(withCenter: center, radius: radius, startAngle: 0, endAngle: 312)
      }
      rings.move(to: center)
      rings.line(to: NSPoint(x: size * 0.83, y: size * 0.17))
      rings.lineWidth = Measures.thinStroke
      rings.lineCapStyle = .round
      NSColor.black.setStroke()
      rings.stroke()
      return true
    }
    image.isTemplate = true
    return image
  }

  static func footerSymbol(pullRequest: Bool) -> NSImage {
    let size = Measures.utilitySymbol
    let image = NSImage(size: NSSize(width: size, height: size), flipped: true) { rect in
      NSGraphicsContext.saveGraphicsState()
      defer { NSGraphicsContext.restoreGraphicsState() }
      let scale = rect.width / Measures.standardSymbol
      NSGraphicsContext.current?.cgContext.scaleBy(x: scale, y: scale)
      NSColor.black.setStroke()
      let path = NSBezierPath()
      path.lineWidth = 1.25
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

  func refreshSidebarListStyle() {
    sidebar.s = Style(p, sidebarState: true)
    sidebar.confirmDelete = p.confirmThreadDelete != false
    sidebarViewButton.toolTip = "Organize chats"
    sidebarViewButton.contentTintColor = s.sidebarMuted
    sidebarViewButton.setInteraction(hover: s.hover, pressed: s.pressed)
    sidebarViewButton.setChromeFocus(s.accent)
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
  func apply(_ value: Preferences, refreshSettings: Bool = true, appearancePreview: Preferences? = nil) {
    updateLayoutPreferences(value)
    if live { NativeStrings.choice = value.language }
    if live { ScreenMask.on = value.broadcastMode == true }
    s = Style(appearancePreview ?? value)
    configure()
    owner?.applyChromeAppearance(refreshSettings: refreshSettings)
    pages.values.forEach { $0.apply(s) }
    pageBack.apply(s)
    usageSheet?.apply(s)
    peek?.apply(s)
    palette?.apply(s)
    overlayInspector?.apply(s)
    overlayInspector?.applyDiffPreferences(appearancePreview ?? p)
    owner?.root.quickTerminal.apply(from: self)
    #if !FOX_STORE
      if let panel = workLibrary, let old = panel.contentView as? WorkLibrary {
        let view = WorkLibrary(self, old.page)
        panel.contentView = view
      }
    #endif
    for window in pairedChats {
      if let old = window.contentView as? LinkedChatView {
        old.stop()
        window.contentView = old.again(s)
      }
    }
    for host in Array(panes.values) + Array(parked.values) { host.configure(s, appearancePreview ?? p) }
    for host in Array(panes.values) + Array(parked.values) {
      guard let chat = host.content as? Conversation, chat.transcript.receivedInitialSnapshot else { continue }
      chat.draft.readsTail = chat.transcript.following
      chat.draft.reading = chat.draft.readsTail ? [] : chat.transcript.readingMarks()
      if chat.draft.newChat == nil {
        chat.draft.rebuildScreen = .init(chat, changes: changeCounts[chat.id])
      }
    }
    for (key, host) in panes where host.content is Conversation {
      host.removeFromSuperview()
      panes[key] = nil
    }
    parked = parked.filter { !($0.value.content is Conversation) }
    displayTab()
    changed?()
  }
  private func updateLayoutPreferences(_ value: Preferences) {
    let changedLayout = p.showTabs != value.showTabs
    let previousChat = current?.id ?? selected?.chatID
    if p.paneHeadersOnHover != value.paneHeadersOnHover { needsLayout = true }
    p = value
    Motion.style = value.motion.flatMap(MotionStyle.init) ?? .snappy
    guard changedLayout else { return }
    cancelDrag()
    zoomed = nil
    if usesWorkspaceTabs { tabs.promoteClassicChat() }
    if !usesWorkspaceTabs, selected == nil, let id = previousChat ?? shell.chats.first?.id {
      tabs.openClassicChat(id)
    }
  }

  func applySettings(_ value: Preferences, refreshSettings: Bool = true) {
    let previous = p
    var appearance = value
    appearance.showTabs = previous.showTabs
    appearance.chatDetail = previous.chatDetail
    appearance.chatDetails = previous.chatDetails
    appearance.diffColors = previous.diffColors
    if previous.settingsStyleDiffers(from: appearance)
      || previous.wide != value.wide || previous.size != value.size || previous.language != value.language
      || previous.terminalFont != value.terminalFont || previous.terminalFontSize != value.terminalFontSize
    {
      apply(value, refreshSettings: refreshSettings)
      return
    }
    let layoutChanged = previous.showTabs != value.showTabs
    updateLayoutPreferences(value)
    if previous.diffColors != value.diffColors {
      s = Style(value)
      inspector?.apply(s)
    }
    if previous.pinnedWorkspacePane != value.pinnedWorkspacePane { needsLayout = true }
    if previous.sidebarView != value.sidebarView { applyList(value.sidebarView) }
    if previous.sidebarProjectSortOrder != value.sidebarProjectSortOrder { updateSidebar() }
    for host in Array(panes.values) + Array(parked.values) {
      if let conversation = host.content as? Conversation {
        if previous.diffColors != value.diffColors { conversation.transcript.applyDiffColors(s) }
        conversation.editor.sendShortcut = value.effectiveSendShortcut
        conversation.followUpBehavior = value.followUpBehavior ?? .steer
        conversation.resizeImageAttachments = value.resizeImageAttachments != false
        conversation.showSkillsInSlashMenu = value.showSkillsInSlashMenu != false
        if previous.showSkillsInSlashMenu != value.showSkillsInSlashMenu, !conversation.suggestions.values.isEmpty {
          conversation.updateSuggestions()
        }
        if previous.richTextComposer != value.richTextComposer {
          conversation.editor.showsMarkdown = value.richTextComposer != false
          conversation.editor.styleMarkdown(s)
        }
        conversation.screenReaderAnnouncements = value.screenReaderAnnouncements ?? .status
        conversation.transcript.openAtLastUserMessage = value.openChatAtLastMessage == true
        if previous.toolCallVisibility != value.toolCallVisibility {
          conversation.transcript.setToolCallVisibility(value.toolCallVisibility ?? .showAll)
        }
      }
      if previous.keyboardTerminalPrefix != value.keyboardTerminalPrefix || previous.sendReturn != value.sendReturn {
        host.configure(s, value)
      }
      #if !FOX_STORE
        if previous.terminalColors != value.terminalColors
          || previous.terminalFont != value.terminalFont || previous.terminalFontSize != value.terminalFontSize
          || previous.optionMeta != value.optionMeta
        {
          host.configure(s, value)
        }
      #endif
    }
    showChatDetails()
    if layoutChanged { displayTab() }
    else { changed?() }
    if previous.proactivePanelsEnabled != value.proactivePanelsEnabled { offerChatPanel() }
  }
  func update(_ state: ShellState) {
    let initial = !hasShell
    let previousChat = current
    hasShell = true
    let projectsChanged = shell.projects != state.projects
    let previous = contextChat
    if shell.olderSettled != state.olderSettled {
      resetOlderSidebarPage()
      missingOlderTabs.removeAll()
    }
    let moved = initial ? [] : movedWork(in: state)
    let formerChats = shell.chats
    shell = state
    moved.forEach { changesMoved(in: $0) }
    #if !FOX_STORE
      if !initial { refreshLocalPages(after: formerChats) }
    #endif
    askForInterruptedWork()
    defer {
      peek?.refresh()
      refreshLinkedItems()
      readFrontChat()
      loadProjectPictures()
    }
    if let current = contextChat, previous?.id == current.id,
      previous?.resultAt != current.resultAt || previous?.activeRunID != current.activeRunID || projectsChanged
    {
      updateChromeChanges(for: current.id, refresh: true)
    }
    if projectsChanged, sidebarFilterPopover?.isShown == true {
      (sidebarFilterPopover?.contentViewController?.view as? WindowFrameMenu)?.refreshActions()
    }
    focused?.refreshAwayChats()
    drafts.values.forEach { refreshStartPlace(of: $0) }
    if projectsChanged, let settings = (owner?.preferences as? SettingsWindow)?.settings {
      if settings.page == .projects { settings.redrawProjectSettings() }
      if settings.page == .sourceControl { settings.refreshSourceControlEnvironments() }
    }
    unreadSubmitted.formIntersection(state.chats.lazy.filter(\.unread).map(\.id))
    let ids = Set(shell.chats.map(\.id))
    pendingChats.subtract(ids)
    offeredChatPanels = offeredChatPanels.filter { ids.contains($0.key) }
    offeredPullRequests = offeredPullRequests.filter { ids.contains($0.key) }
    proactiveTurnSeen = proactiveTurnSeen.filter { ids.contains($0.key) }
    for id in tabs.ids {
      var tree = tabs.layouts[id]
      for pane in tree?.leaves ?? [] {
        if case .chat(let chat) = pane, !ids.contains(chat), !pendingChats.contains(chat), drafts[chat]?.newChat == nil,
          owner?.root.archivedPaletteChats[chat] == nil, knowsChats(of: chat)
        {
          if let shelf = olderShelf(for: chat), let remote = server(for: chat) as? RemoteServer,
            !missingOlderTabs.contains(chat)
          {
            recoverOlderTab(chat, shelf: shelf, remote: remote)
            continue
          }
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
        if usesWorkspaceTabs { tabs.open(first.id) } else { tabs.openClassicChat(first.id) }
      }
    }
    if let pendingDraftLink, !state.stale {
      self.pendingDraftLink = nil
      openLink(pendingDraftLink)
      return
    }
    displayTab()
    if let chat = current, chat.id == previousChat?.id, let previousChat {
      if chat.status == .working && (previousChat.status != .working || previousChat.activeRunID != chat.activeRunID) {
        offeredChatPanels[chat.id]?.subtract([.subagents, .changes])
      }
      if let announcement = ScreenReaderAnnouncements.statusChange(from: previousChat, to: chat) {
        focused?.announceChat(announcement)
      }
    }
    offerChatPanel(previous: previousChat)
  }
  private func recoverOlderTab(_ id: String, shelf: OlderSettledShelf, remote: RemoteServer) {
    guard hasShell, !isStale(id), recoveringOlderTabs.insert(id).inserted else { return }
    Task { [weak self] in
      do {
        let recovered = try await remote.recoverOlderSidebarChat(id, shelf: shelf)
        guard let self else { return }
        recoveringOlderTabs.remove(id)
        guard olderShelf(for: id) == shelf, !shell.chats.contains(where: { $0.id == id }) else { return }
        var updated = shell
        if let recovered { updated.chats.append(recovered) }
        else { missingOlderTabs.insert(id) }
        update(updated)
      } catch {
        guard let self else { return }
        recoveringOlderTabs.remove(id)
        if olderShelf(for: id) != shelf, let current = olderShelf(for: id) {
          recoverOlderTab(id, shelf: current, remote: remote)
        }
      }
    }
  }

  func workspaceForOpenChat(_ id: String) -> Workspace {
    guard live, let root = owner?.root, tabs.containing(.chat(id)) == nil else { return self }
    return ([root] + root.children).first { $0.workspace.tabs.containing(.chat(id)) != nil }?.workspace ?? self
  }

  func open(_ id: String) {
    motion.begin()
    defer { motion.end() }
    closePage(focusing: false)
    rememberRecentPaletteChat(id)
    overlay = false
    zoomed = nil
    let target = workspaceForOpenChat(id)
    if target !== self {
      target.window?.makeKeyAndOrderFront(nil)
      target.open(id)
      return
    }
    let previous = tabs.active
    let former = previous.flatMap(tabSubject)
    if usesWorkspaceTabs { tabs.open(id) } else { tabs.openClassicChat(id) }
    rememberPreviousTab(previous)
    displayTab()
    commitTabVisit(from: former, in: previous)
    focus(selected)
    offerChatPanel()
  }
  func selectTab(_ id: String) {
    guard tabs.layouts[id] != nil else { return }
    let clicked = SwitchClock.shared == nil ? 0 : NSApp.currentEvent?.timestamp ?? CACurrentMediaTime()
    defer { SwitchClock.shared?.note(since: clicked, self) }
    motion.begin()
    defer { motion.end() }
    closePage(focusing: false)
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
    if case .chat(let chat) = selected { rememberRecentPaletteChat(chat) }
  }
  func close(_ id: String) {
    guard tabs.ids.contains(id) else { return }
    closeTabs([id])
  }
  func reopenClosedTab() {
    guard usesWorkspaceTabs else { return }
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
    motion.begin()
    defer { motion.end() }
    displayTab()
    focus(selected)
    revealActiveTab()
    commitTabVisit(from: former, in: previous)
    changed?()
  }
  func closeTabs(_ ids: [String]) {
    guard !ids.isEmpty else { return }
    if owner?.parent != nil, tabs.ids.allSatisfy(ids.contains) { leaveWindow(); return }
    motion.begin()
    defer { motion.end() }
    let previous = tabs.active
    let former = previous.flatMap(tabSubject)
    holdTabWidths()
    for id in ids.reversed() {
      for pane in tabs.layouts[id]?.leaves ?? [] { discardUnusedSideChat(pane) }
      browserPreviews[id] = nil
      tabs.close(id, remembering: true)
    }
    if tabs.active != previous { zoomed = nil }
    displayTab()
    if tabs.active != previous {
      commitTabVisit(from: former, in: previous)
      if selected == nil { window?.makeFirstResponder(start) } else { focus(selected) }
    }
    showDraftWithoutTabs()
    changed?()
  }
  /// Beside the open list the page would only repeat it, so it becomes a draft, ready to type.
  func showDraftWithoutTabs() {
    guard live || draftsWithoutTabs, usesWorkspaceTabs, tabs.ids.isEmpty, hasShell, connected, page == nil,
      !compact, tabs.sidebar, owner?.parent == nil, shell.projects.contains(where: { !isScratch($0) }) else { return }
    openHome()
  }

  func openHome() {
    let projects = shell.projects.filter { !isScratch($0) }
    let projectIDs = Set(projects.map(\.id))
    let recent = shell.chats.filter { projectIDs.contains($0.projectID) }.max { $0.updatedAt < $1.updatedAt }
    let project = recent?.projectID ?? projects.first?.id
    func isHomeDraft(_ draft: Draft?) -> Bool {
      guard let draft, let choices = draft.newChat, choices.projectID == project else { return false }
      return draft.text.isEmpty && draft.files.isEmpty && !draft.sending && !draft.pendingLaunch
    }
    if isHomeDraft(focused?.draft) { return }
    let shown = tabs.ids.flatMap { tabs.layouts[$0]?.leaves ?? [] }.compactMap(\.chatID)
    if let id = (shown + drafts.keys.sorted()).first(where: { isHomeDraft(drafts[$0]) })
    {
      open(id)
    } else {
      newChat(project)
    }
  }

  func newChat(on computer: String?, prepare: ((Draft) -> Void)? = nil) {
    let last = (root.p.lastProjects ?? [:])[computer ?? ""]
    let projects = orderedSettingsProjects.filter {
      ComputerID.computer($0.id) == computer && $0.archivedAt == nil && !isScratch($0)
    }
    let project = projects.first { $0.id == last } ?? projects.first
    openNewChat(project?.id, on: computer, group: nil, prepare: prepare)
  }

  func newChat(_ project: String? = nil, group: NamedChatGroup? = nil, prepare: ((Draft) -> Void)? = nil) {
    let selected = project ?? [current?.projectID, focused?.draft.newChat?.projectID].compactMap { $0 }
      .first { id in !shell.projects.contains { $0.id == id && $0.archivedAt != nil } }
      ?? shell.projects.first { !isScratch($0) && $0.archivedAt == nil }?.id
    openNewChat(selected, on: ComputerID.computer(selected), group: group, prepare: prepare)
  }

  private func openNewChat(_ selected: String?, on computer: String?, group: NamedChatGroup?,
    prepare: ((Draft) -> Void)? = nil)
  {
    let id = ComputerID.join(computer, UUID().uuidString)
    let draft = Draft(p)
    let project = shell.projects.first { $0.id == selected }
    let defaults = newProjectChatDefaults(project, on: computer)
    draft.newChat = NewChatChoices(projectID: selected, permission: newChatPermission(project), group: group)
    draft.newChat?.start(defaults.place)
    draft.selection = defaults.model ?? facts(for: id).defaultModel(root.p)
    drafts[id] = draft
    owner?.root.workspace.drafts[id] = draft
    loadWorkspaceDefault(for: draft, project: project)
    prepare?(draft)
    open(id)
  }

  func openAddedProject(_ id: String) {
    guard let chat = focused, chat.draft.newChat != nil, chat.draft.newChat?.triage == nil, !chat.draft.sending,
      !chat.draft.pendingLaunch, chat.draft.text.isEmpty, chat.draft.files.isEmpty else {
      newChat(id)
      return
    }
    chat.selectDraftProject(shell.projects.first { $0.id == id }, id: id)
  }

  func chatDraft(_ id: String) -> Draft {
    let draft = owner?.root.workspace.drafts[id] ?? drafts[id] ?? Draft(p)
    owner?.root.workspace.drafts[id] = draft
    drafts[id] = draft
    return draft
  }

  func conversation(_ id: String) -> Conversation {
    let draft = chatDraft(id)
    let view = Conversation(id, draft, p, server(for: id), live: live)
    view.transcript.carriedMarks = draft.reading
    view.transcript.carriesTail = draft.readsTail
    draft.reading = []
    draft.readsTail = false
    bindConversation(view)
    if let screen = draft.rebuildScreen {
      draft.rebuildScreen = nil
      view.recall(screen)
    } else if !facts(for: id).connected, let rows = root.seenChats[id] { view.acceptChatUpdate(.snapshot(rows)) }
    else { recallChat(view) }
    return view
  }

  func bindConversation(_ view: Conversation) {
    let id = view.id
    view.transcript.contentChanged = { [weak self] in
      guard let self else { return }
      if current?.id == id, p.pinnedWorkspacePane == .output { needsLayout = true }
      for host in [panes[.dock(.device, id)], parked[.dock(.device, id)]] {
        (host?.content as? DevicePanel)?.showActivity()
      }
      if let panel = inspector, panel.chat == id, panel.pinnedKind == .plan || panel.pinnedKind == .output {
        panel.reload()
      }
    }
    view.transcript.setDetail(p.detail(of: id), terminal: terminalTranscriptChats.contains(id))
    view.transcript.activity = { [weak self, weak view] now in
      view?.runningCommand = now?.command
      view?.runningStep = now?.step
      guard let self else { return }
      sidebar.running[id] = now?.text
      needsLayout = true
      updateSidebar()
    }
    view.transcript.workspaceChanged = { [weak self] in
      guard let self else { return }
      changesMoved(in: id)
      if contextChat?.id == id { updateChromeChanges(for: id, refresh: true) }
    }
    view.transcript.openWeb = { [weak self] in
      guard let self, let destination = facts(for: id).destination else { return }
      let url = destination.base.appending(component: destination.environmentID).appending(
        component: ComputerID.local(id))
      #if FOX_STORE
        Outside.open(url)
      #else
        guard let browser = showBrowser() else { return }
        browser.address.stringValue = url.absoluteString
        browser.loadPage()
      #endif
    }
    view.transcript.openLink = { [weak self, weak view] target, alternate in
      if case .file(let path, let line) = target {
        let relative = ProjectFilesView.relativePath(path, cwd: view?.transcript.root ?? "")
        self?.openChatLink(.file(relative, line: line), in: id, alternate: alternate)
      } else {
        self?.openChatLink(target, in: id, alternate: alternate)
      }
    }
    view.workspace = self
    view.workerApprovals.openWorker = { [weak self] in self?.openSideThread($0) }
    view.workerApprovals.edited = { [weak view] in view?.needsLayout = true }
    view.workerApprovals.errors = { [weak self] in self?.report($0) }
    view.edited = { [weak self] in self?.changed?() }
    view.report = { [weak self] in self?.report($0, in: id) }
  }
  var tabWidth: CGFloat = 180
  var tabSizes = [String: CGFloat]()
  private(set) lazy var titleWatch = TitleWatch(self)
  var heldTabWidth: CGFloat?
  var tabCells = [String: WorkspaceTab]()
  private(set) lazy var motion = WorkspaceMotion(self)
  private(set) lazy var gestures = WorkspaceGestures(self)
  private lazy var headerQuiet = Quiet.attach(header) { [weak self] in self?.restingHeaderActions ?? [] }
  private lazy var sidebarQuiet = Quiet.attach(rail) { [weak self] in
    guard let self else { return [] }
    guard sidebar.scope != .all else { return [sidebarFilter] }
    sidebarFilter.alphaValue = 1
    return []
  }
  func settlePointer() {
    headerQuiet.look()
    sidebarQuiet.look()
    panes.values.forEach { $0.lookForPointer() }
    handles.values.forEach { $0.lookForPointer() }
  }
  private var restingHeaderActions: [NSView] {
    let shown = [pinnedChatPane, rightPanel] + Array(workspaceShortcuts.values) + [foxMenu, details, undoClose, split]
    let taught = owner?.root.tour.guide?.step.place == .split
    let visible = shown.filter { !$0.isHidden && $0.superview === self }
    let panel = visible.first { $0 !== details && $0 !== undoClose && $0 !== split }
    panel?.alphaValue = 1
    return visible.filter { $0 !== panel && !(taught && $0 === split) }
  }
  var lastTabViewport: CGFloat = 0
  var scrollActiveTab = true
  weak var workspaceMenu: WorkspaceMenuView?
  var shownMenu: NSMenu?
  #if !FOX_STORE
    var importDialog: ImportDialog?
  #endif
  var dragSession: WorkspaceDrag?
  var paneMoves = [PaneMove]()
  var moveUndoArmed = false
  var pointerSettles = false
  var recentRun: RecentChatsRun?
  var recordingMove = false
  var moveNoticeTimer: Timer?
  let moveNotice = Surface()
  let dropHighlight = DragDecoration(), dragPreview = DragDecoration()
  let insertionMark = DragDecoration()
  func performCommand(_ name: String) { commands.first { $0.title == name }?.run() }
  /// A window of its own for terminals has no use for the side list.
  var isTerminalWindow: Bool {
    owner?.parent != nil && !tabs.sidebar && !tabs.ids.isEmpty
      && tabs.layouts.values.allSatisfy { $0.leaves.allSatisfy { $0.terminalRef != nil } }
  }
  func toggleSidebar() {
    motion.begin()
    defer { motion.end() }
    if compact { overlay.toggle() } else { tabs.sidebar.toggle() }
    needsLayout = true
    showDraftWithoutTabs()
  }
  private var canLaunchTerminal: Bool {
    let here = here
    return here.connected && chromeProject != nil && (!live || here.permissions.contains("terminal:operate"))
  }

  func tabLaunchMenu() -> NSMenu {
    let menu = NSMenu()
    menu.appearance = appearance
    menu.chatAction("Chat") { [weak self] in self?.newChat() }
    guard canLaunchTerminal else { return menu }

    let choices: [(String, NativeAgent?)] = [("Terminal", nil)]
      + NativeAgent.allCases.compactMap { agent in
        let driver = agent == .claude ? "claudeAgent" : agent.rawValue
        guard let provider = here.providers.first(where: { $0.driver == driver && $0.acceptsMessages })
        else { return nil }
        return (provider.displayName ?? agent.rawValue.capitalized, agent)
      }
    func addChoices(to menu: NSMenu, worktree: Bool) {
      for (title, agent) in choices {
        menu.chatAction(title) { [weak self] in
          self?.launchTerminalTab(agent: agent, worktree: worktree)
        }
        if let agent {
          let driver = agent == .claude ? "claudeAgent" : agent.rawValue
          menu.items.last?.image = s.providerIcon(driver: driver, name: title)
        }
      }
    }
    addChoices(to: menu, worktree: false)
    if launchBranch != nil {
      let item = NSMenuItem(title: "New folder copy", action: nil, keyEquivalent: "")
      let submenu = NSMenu()
      submenu.appearance = appearance
      addChoices(to: submenu, worktree: true)
      item.submenu = submenu
      menu.addItem(item)
    }
    return menu
  }

  private var launchBranch: String? {
    focused?.checkoutStatus?.refName ?? focused?.draftBranchName
  }

  private func launchTerminalTab(agent: NativeAgent?, worktree: Bool) {
    guard usesWorkspaceTabs, canLaunchTerminal, let project = chromeProject else { return }
    let thread = UUID().uuidString.lowercased()
    let ref = agent.map { TerminalRef(chatID: thread, agent: $0) }
      ?? TerminalRef(chatID: thread, terminalID: "term-1")
    let mount = { [weak self] in
      guard let self else { return }
      let pane = Pane.terminal(thread, ref.terminalID)
      tabs.insert(.pane(pane))
      zoomed = nil
      displayTab()
      focus(pane)
      changed?()
    }
    guard live else { mount(); return }
    Task {
      do {
        let model: FoxModel? = agent.flatMap { agent in
          let driver = agent == .claude ? "claudeAgent" : agent.rawValue
          guard let provider = here.providers.first(where: { $0.driver == driver && $0.acceptsMessages }),
            let fallback = provider.models.first else { return nil }
          if let current = focused?.draft.selection, current.instanceId == provider.instanceId {
            return current
          }
          return FoxModel(instanceId: provider.instanceId, model: fallback.slug)
        }
        let size = TerminalSize(cols: 90, rows: 28)
        if worktree {
          guard let branch = launchBranch, let remote = server as? RemoteServer else {
            report("Folder unavailable.")
            return
          }
          let path = try await remote.createWorktree(
            project.path, branch, newRef: "terminal/" + thread)
          try await remote.openWorkspaceTerminal(ref, cwd: path, worktree: path, size: size, model: model)
        } else {
          try await server.send(.openTerminal(ref, cwd: project.path, size: size, model: model))
        }
        mount()
      } catch { report(error.localizedDescription) }
    }
  }

  private func showSplitMenu() {
    splitMenu().popUp(positioning: nil, at: .zero, in: split)
  }

  func splitMenu() -> NSMenu {
    let menu = NSMenu()
    menu.appearance = appearance
    func choice(_ title: String, _ symbol: String, open: Bool, _ run: @escaping () -> Void) {
      menu.chatAction(title, run: run)
      menu.items.last?.state = open ? .on : .off
      menu.items.last?.image = s.symbol(symbol)
    }
    let terminalPane = leaves.first { if case .terminal = $0 { return true }; return false }
    if canLaunchTerminal, terminalPane == nil || terminalPane != selected || leaves.count > 1 {
      let pane = terminalPane
      choice("Terminal", "terminal", open: pane != nil) { [weak self] in
        if let pane { self?.closePane(pane) } else { self?.addTerminal() }
      }
    }
    if contextChat != nil, canReadWorkspaceFiles {
      choice("Changes", "arrow.triangle.branch", open: inspector?.showingChanges == true) { [weak self] in
        self?.toggleChanges()
      }
      let filesOpen = inspector?.files != nil
      choice("Files", "folder", open: filesOpen) { [weak self] in
        if filesOpen { self?.inspector?.dismiss() } else { self?.inspectFiles() }
      }
    }
    if contextChat != nil, canReadWorkspaceFiles {
      choice("FoxDB", "checklist", open: foxPanelOpen) { [weak self] in self?.toggleFoxPanel() }
    }
    if let browser = leaves.first(where: \.isBrowser) {
      choice("Browser", "globe", open: true) { [weak self] in self?.closePane(browser) }
    } else if here.connected, !live || here.permissions.contains("preview:operate") {
      choice("Browser", "globe", open: false) { [weak self] in
        self?.toggleChatPreview()
      }
    }
    if canOpenChatOutput {
      choice("Live output", "terminal", open: inspector?.pinnedKind == .output) { [weak self] in
        self?.showChatOutput()
      }
    }
    if focused?.composerPlan != nil {
      choice("Plan and tasks", "doc.text", open: inspector?.pinnedKind == .plan) { [weak self] in
        self?.toggleChatPlan()
      }
    }
    if let selected, case .terminal = selected, leaves.count == 1, canLaunchTerminal {
      if !menu.items.isEmpty { menu.addItem(.separator()) }
      menu.chatAction("Split Terminal") { [weak self] in self?.addTerminal() }
      menu.chatAction("New Terminal") { [weak self] in self?.launchTerminalTab(agent: nil, worktree: false) }
    }
    return menu
  }

  func toggleChatPreview() {
    if let browser = leaves.first(where: \.isBrowser) {
      closePane(browser)
      return
    }
    guard here.connected, !live || here.permissions.contains("preview:operate") else { return }
    let url = (focused ?? primary)?.transcript.previewURL
    guard let browser = showBrowser(), let url else { return }
    browser.address.stringValue = url.absoluteString
    browser.loadPage()
  }

  func toggleChatPlan() {
    if inspector?.pinnedKind == .plan { inspector?.dismiss(); return }
    guard let chat = focused, chat.composerPlan != nil, let panel = inspector("Plan and tasks") else { return }
    panel.pinnedKind = .plan
    panel.reloadAction = { [weak chat, weak panel] in
      guard let panel else { return }
      let plan = chat?.composerPlan?.planMarkdown ?? "No plan"
      if panel.patchText != plan {
        panel.reset()
        panel.show(plan)
      }
    }
    panel.reload()
  }

  func refreshSupplement(for conversation: Conversation) {
    if inspector?.pinnedKind == .plan && focused === conversation { inspector?.reload() }
  }

  func closeMenusForSearch() {
    workspaceMenu?.dismiss(restoreFocus: false)
    shownMenu?.cancelTracking()
    for case let chat as Conversation in panes.values.map(\.content) {
      chat.closeDraftFloatingMenu(restoreFocus: false)
      chat.modelPopover?.close()
    }
  }

  func showPalette(panes: Bool = false) {
    guard panes else { return showCommandPalette() }
    closeMenusForSearch()
    overlay = false
    palette?.removeFromSuperview()
    let offered = ["Changes", "FoxDB", "Split with Terminal", "Split with Browser", "Codex Terminal", "Claude Code Terminal"]
    let chats = shell.chats.filter { !leaves.contains(.chat($0.id)) }.map { chat in
      Command("Chat", chat.title) { [weak self] in self?.showPanel(.chat(chat.id)) }
    }
    let v = Palette(s, commands.filter { offered.contains($0.title) } + chats, "Choose a split pane")
    palette = v
    v.dismiss = { [weak self] in self?.hidePalette() }
    addSubview(v)
    needsLayout = true
    window?.makeFirstResponder(v.field)
  }
  override func performKeyEquivalent(with event: NSEvent) -> Bool {
    if let terminal = window?.firstResponder as? TerminalView, terminal.takesKey(event) {
      return terminal.performKeyEquivalent(with: event)
    }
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
    if page != nil || usageSheet != nil, window?.attachedSheet == nil, event.charactersIgnoringModifiers == "[",
      event.modifierFlags.intersection([.command, .shift, .option, .control]) == .command
    {
      if let usageSheet { usageSheet.close() } else { closePage() }
      return true
    }
    if runSharedKeybinding(event) { return true }
    return super.performKeyEquivalent(with: event)
  }
  override func hitTest(_ point: NSPoint) -> NSView? {
    let p = convert(point, from: superview)
    if let palette, palette.frame.contains(p) { return super.hitTest(point) }
    if !divider.isHidden && divider.frame.contains(p) { return divider }
    return super.hitTest(point)
  }
  func hidePalette() {
    if let palette {
      palette.serverTask?.cancel()
      Motion.leave(palette, scaling: true)
    }
    palette = nil
    focus(selected)
  }
  override func layout() {
    super.layout()
    pageCovers.forEach { $0.isHidden = false }
    pageCovers = []
    peek?.frame = bounds
    let w = bounds.width
    let h = bounds.height
    if !compact { overlay = false }
    let sw: CGFloat =
      !compact && tabs.sidebar ? min(tabs.sideWidth, w - 485) : 0
    let shownWidth = overlay ? min(w - 232, tabs.sideWidth) : sw
    let rw = shownWidth > 0 ? shownWidth : tabs.sideWidth
    shade.isHidden = !overlay && !motion.keepsShade
    put(shade, 0, 0, w, h)
    rail.isHidden = shownWidth == 0 && !motion.keepsSidebar
    divider.isHidden = shownWidth == 0
    put(rail, shownWidth > 0 ? 0 : -rw, 0, rw, h)
    let lights = window?.styleMask.contains(.titled) == true && window?.styleMask.contains(.fullScreen) != true ? Measures.sidebarTitleOffset : Measures.sidebarInset
    toggle.isHidden = isTerminalWindow
    let toggleRoom = isTerminalWindow ? 0 : Measures.chromeControl
    put(toggle, lights, Measures.sidebarToggleY, Measures.chromeControl, Measures.chromeControl)
    let hasProjects = shell.projects.contains { !isScratch($0) }
    sidebarViewButton.isHidden = !hasProjects
    sidebarFilter.isHidden = !hasProjects
    add.isHidden = false
    newChatAction.isEnabled = mayOperate(nil) || computers.contains { mayOperate(ComputerID.join($0.id, "chat")) }
    let count = sidebar.attentionChats.count
    sidebarFolded = shownWidth == 0
    sidebarCompact = compact
    let waiting = NativeStrings.counted(count, one: "1 needs you", many: "{count} need you")
    needsAttention.label.stringValue = sidebarFolded ? String(count) : waiting
    needsAttention.toolTip = waiting
    needsAttention.setAccessibilityLabel(waiting)
    needsAttention.leadingLabelX = sidebarFolded ? 26 : SidebarAction.projectLabelX
    needsAttention.leadingIconX = sidebarFolded ? 6 : SidebarAction.iconX
    needsAttention.trailingInset = sidebarFolded ? 4 : 26
    needsAttention.icon.image = s.symbol("exclamationmark.circle", size: Measures.compactSymbol)
    needsAttention.apply(s)
    needsAttention.label.font = s.font(-2)
    needsAttention.icon.contentTintColor = s.amber
    let countWidth = ceil(needsAttention.label.intrinsicContentSize.width) + 38
    let searchControl = hasProjects ? Measures.sidebarFilterWidth : 0
    let filtersX = rw - Measures.sidebarInset - searchControl
    let switchX = filtersX - searchControl - (hasProjects ? 6 : 0)
    let filtersY = Measures.sidebarSearchY - 3
    let searchX = Measures.sidebarInset + SidebarAction.projectLabelX
    let searchY = Measures.sidebarSearchY - 3
    let searchHeight: CGFloat = 24
    let searching = !sidebarQuery.stringValue.isEmpty
    let searchWidth = switchX - searchX - (searching ? 34 : 6)
    sidebarPlaceholder.isHidden = searching
    sidebarClear.isHidden = !searching
    let placeholderHeight = ceil(sidebarPlaceholder.fittingSize.height)
    rail.put(sidebarPlaceholder, searchX, searchY + floor((searchHeight - placeholderHeight) / 2),
      searchWidth, placeholderHeight)
    rail.put(sidebarQuery, searchX, searchY + floor((searchHeight - placeholderHeight) / 2),
      searchWidth, placeholderHeight)
    rail.put(sidebarSearchIcon, Measures.sidebarInset + SidebarAction.iconX, searchY, 16, searchHeight)
    rail.put(sidebarClear, switchX - 28, searchY, 22, searchHeight)
    rail.put(sidebarViewButton, filtersX, filtersY, searchControl, Measures.tabHeight)
    rail.put(sidebarFilter, switchX, filtersY, searchControl, Measures.tabHeight)
    for (index, button) in [newChatAction, add].enumerated() {
      button.leadingLabelX = SidebarAction.projectLabelX
      button.textStep = -2
      button.label.font = s.font(-2)
      rail.put(button, Measures.sidebarInset, Measures.sidebarActionsY + CGFloat(index) * Measures.sidebarActionPitch,
        rw - 2 * Measures.sidebarInset, Measures.tabHeight)
    }
    let undoHeight: CGFloat = shownWidth == 0 ? 0 : sidebarUndoLabel.map {
      sidebarUndoLine.fit($0, short: sidebarUndoShortLabel, s, width: rw - 2 * Measures.sidebarInset) + 6
    } ?? 0
    let lineBottom = Measures.sidebarFooterButton + 2 * Measures.sidebarFooterInset + 8
      + undoHeight + (plainComputers.isEmpty ? 0 : 24)
    let listBottom = lineBottom + placeBackgroundLine(bottom: h - lineBottom, width: rw)
    let listStart = Measures.sidebarListY
    let scoped = sidebar.scope != .all
    sidebarFilter.state = scoped ? .on : .off
    sidebarFilter.paint(s.chromeFill(selected: scoped, hovering: false), s.corner(Measures.rowRadius))
    sidebarFilter.setAccessibilityValue(scoped ? 1 : 0)
    sidebarScopeChip.isHidden = !scoped || sidebar.showsScopedEmpty || searching || sidebar.showsRecentSearches
    if !sidebarScopeChip.isHidden {
      let title = sidebar.scopeNames.joined(separator: ", ") + "  ×"
      sidebarScopeChip.label.stringValue = title
      sidebarScopeChip.setAccessibilityLabel("Show all projects")
      sidebarScopeChip.toolTip = "Show all projects"
      sidebarScopeChip.apply(s)
      sidebarScopeChip.paint(s.sidebar, s.corner(Measures.rowRadius), s.windowLine)
      let chipWidth = min(rw - 24, ceil(sidebarScopeChip.label.intrinsicContentSize.width) + 33)
      rail.put(sidebarScopeChip, 12, listStart, chipWidth, 24)
    }
    interruptedNotice.isHidden = interrupted.isEmpty
    var noticeTop = listStart + (sidebarScopeChip.isHidden ? 0 : 30)
    #if !FOX_STORE
      let crash = owner?.crashLine
    #else
      let crash: String? = nil
    #endif
    crashCard.isHidden = crash == nil
    if let crash {
      crashCard.show(crash)
      rail.put(crashCard, Measures.sidebarInset, noticeTop, rw - 2 * Measures.sidebarInset, CrashLine.height)
      noticeTop += CrashLine.height + 6
    }
    if !interrupted.isEmpty {
      interruptedNotice.show(interrupted)
      rail.put(interruptedNotice, Measures.sidebarInset, noticeTop, rw - 2 * Measures.sidebarInset, InterruptedNotice.height)
    }
    let listTop = noticeTop + (interrupted.isEmpty ? 0 : InterruptedNotice.height + 6)
    let listWidth = max(160, rw - 2 * Measures.sidebarInset)
    #if !FOX_STORE
      updateRow.isHidden = !readyUpdate
      if readyUpdate {
        updateRow.show(waitingFor: updateBlockers)
        rail.put(updateRow, 8, h - listBottom - UpdatePill.height, rw - 16, UpdatePill.height)
      }
      let marks = listBottom + (readyUpdate ? UpdatePill.height + 6 : 0)
      superAgentRow.isHidden = !superAgentOn
      if superAgentOn { rail.put(superAgentRow, 8, h - marks - SuperAgentPill.height, rw - 16, SuperAgentPill.height) }
      rail.put(sidebar, Measures.sidebarInset, listTop, listWidth,
        h - listTop - marks - (superAgentOn ? SuperAgentPill.height + 6 : 0))
    #else
      rail.put(sidebar, Measures.sidebarInset, listTop, listWidth,
        h - listTop - listBottom)
    #endif
    sidebar.layoutShelves()
    rail.put(sidebarFade, 0, sidebar.frame.maxY - SidebarFade.height, rw, SidebarFade.height)
    if rail.subviews.firstIndex(of: sidebarFade) ?? 0 < rail.subviews.firstIndex(of: sidebar) ?? 0 {
      rail.addSubview(sidebarFade, positioned: .above, relativeTo: sidebar)
    }
    placeFade()
    needsAttention.paint(s.sidebar.mixed(toward: s.text, amount: 0.07), s.corner(Measures.rowRadius))
    if sidebarFolded {
      put(needsAttention, lights + toggleRoom + 8, Measures.tabInset, countWidth, Measures.tabHeight)
    } else { rail.put(needsAttention, Measures.sidebarInset, listTop, listWidth, 28) }
    placeAttention()
    let footerSize = Measures.sidebarFooterButton
    for (entry, button) in zip(NavigationEntry.allCases, footerButtons) {
      button.isHidden = p.hiddenNavigationEntries?.contains(entry) == true
    }
    if page != nil { footerButtons.forEach { $0.isHidden = true } }
    settings.isHidden = page != nil
    pageBack.isHidden = page == nil
    placeConnections(owner?.root.connections)
    let footerControls = page != nil ? [] : ([settings, connectionsButton] + footerButtons).filter { !$0.isHidden }
    let footerPitch = footerSize + 6
    let footerY = h - footerSize - Measures.sidebarFooterInset
    for (index, button) in footerControls.enumerated() {
      rail.put(button, Measures.sidebarFooterInset + CGFloat(index) * footerPitch,
        footerY, footerSize, footerSize)
    }
    if page != nil { rail.put(pageBack, Measures.sidebarFooterInset, footerY, 88, footerSize) }
    let statusLeft = Measures.sidebarFooterInset + (page != nil ? 94 : CGFloat(footerControls.count) * footerPitch)
    sidebarUndoLine.isHidden = sidebarUndo == nil
    if let label = sidebarUndoLabel {
      let folded = shownWidth == 0
      if folded {
        sidebarUndoLine.show(label, s, floating: true)
        if sidebarUndoLine.superview !== canvas { canvas.addSubview(sidebarUndoLine) }
      } else {
        if sidebarUndoLine.superview !== rail { rail.addSubview(sidebarUndoLine) }
        rail.put(sidebarUndoLine, Measures.sidebarInset, footerY - undoHeight, rw - 2 * Measures.sidebarInset, undoHeight - 6)
      }
      let reason = sidebarUndoBlock
      sidebarUndoLine.undo.isEnabled = reason == nil
      sidebarUndoLine.undo.toolTip = reason
    }
    let connectedToPeer = owner?.destination.map { destination in
      !destination.local && !["localhost", "127.0.0.1", "::1", "[::1]"].contains(destination.base.host ?? "")
    } == true
    status.isHidden = status.stringValue.isEmpty || !connectedToPeer
    status.lineBreakMode = .byTruncatingTail
    status.toolTip = status.stringValue
    let plain = plainComputers
    plainMark.isHidden = plain.isEmpty
    if !plain.isEmpty {
      plainMark.stringValue = "Not encrypted: " + plain.joined(separator: ", ")
      plainMark.toolTip = PlainAddress.warning
      plainMark.font = s.font(-3)
      plainMark.textColor = s.amber
      plainMark.lineBreakMode = .byTruncatingTail
    }
    rail.put(plainMark, Measures.sidebarFooterInset + 6, footerY - undoHeight - 22, rw - 2 * Measures.sidebarFooterInset - 12, 18)
    rail.put(status, statusLeft, footerY + 4, max(0, rw - Measures.sidebarInset - 14 - statusLeft), 20)
    put(divider, shownWidth - Measures.sidebarResizeWidth / 2, 0, Measures.sidebarResizeWidth, h)
    let room = w - sw
    let nav = shownWidth > 0 ? shownWidth + Measures.tabInset : lights + toggleRoom + (isTerminalWindow ? 0 : 16) + (count > 0 && !compact ? countWidth + 8 : 0)
    let left = nav
    let scratch = focused?.isScratchChat == true
    let projectName = if scratch {
      chromeProject?.hasCustomTitle == true ? chromeProject?.name : "No project"
    } else {
      chromeProject?.name ?? focused?.draft.newChat?.folder.map { ($0 as NSString).lastPathComponent }
    }
    projectMenu.title = projectName ?? "Project"
    projectMenu.alignment = .left
    projectMenu.setAccessibilityLabel(projectName.map { "Project menu for \($0)" } ?? "Project menu")
    projectMenu.image = if scratch, chromeProject?.projectIcon?.fields.isEmpty != false,
      chromeProject.flatMap(ProjectPictures.shared.image) == nil {
      ProjectMark.none(s)
    } else {
      chromeProject.map { ProjectMark.image($0, style: s) }
        ?? projectName.map { ProjectMark.image($0, style: s) }
    }
    projectMenu.isHidden = projectName == nil
    updateChromeChanges(for: contextChat?.id)
    let changeCount = chromeChangesCount
    rightPanel.title = changeCount.map { "Changes \($0)" } ?? "Changes"
    let projectWidth = projectName == nil ? 0 : min(Measures.toolbarProjectMaximum, projectMenu.intrinsicContentSize.width + Measures.toolbarProjectInset)
    rightPanel.image = s.symbol("arrow.triangle.branch")
    let readsFiles = server is any ProjectReader && offersWorkspaceOperation("filesystem:read")
    let showChanges = readsFiles && (changeCount ?? 0) > 0
      && !isWorkspaceSplitOpen(.changes) && overlayInspector?.showingChanges != true
    rightPanel.imagePosition = .noImage
    // The room is there before the count is, so a late count moves nothing.
    let changesFit = canReadWorkspaceFiles && contextChat != nil && !isWorkspaceSplitOpen(.changes)
      && overlayInspector?.showingChanges != true
    let changesRoom = ("Changes 99" as NSString).size(withAttributes: [.font: rightPanel.font ?? s.font(-2)]).width
    let changesWidth = changesFit
      ? max(ceil(changesRoom) + 12, showChanges ? rightPanel.intrinsicContentSize.width : 0) + Measures.toolbarChangesInset : 0
    let detailsWidth = current == nil ? 0 : Measures.chromeControl
    let hasWorkspaceTab = selected != nil
    let pin = p.pinnedWorkspacePane ?? .none
    pinnedChatPane.title = pin.title
    pinnedChatPane.setAccessibilityLabel(pin.title)
    pinnedChatPane.contentTintColor = s.text
    let pinAvailable = switch pin {
    case .none: false
    case .terminal: chromeProject != nil && offersWorkspaceOperation("terminal:operate")
    case .changes, .files, .ready: readsFiles
    case .preview: leaves.contains(where: \.isBrowser) || offersWorkspaceOperation("preview:operate")
    case .output: canOpenChatOutput
    case .plan: focused?.composerPlan != nil
    }
    let pinVisible = usesWorkspaceTabs && current != nil && pinAvailable
    if pin == .changes { pinnedChatPane.title = rightPanel.title }
    pinnedChatPane.image = s.symbol(pin == .changes ? "arrow.triangle.branch" : "sidebar.right")
    pinnedChatPane.imagePosition = pin == .changes ? .noImage : .imageLeading
    let pinWidth = pinVisible ? pinnedChatPane.intrinsicContentSize.width + 12 : 0
    foxMenu.setAccessibilityRole(.checkBox)
    foxMenu.state = foxPanelOpen ? .on : .off
    foxMenu.setAccessibilityValue(foxPanelOpen ? 1 : 0)
    foxMenu.interaction = { [weak self] hover, pressing in
      guard let self else { return }
      foxMenu.paint(s.chromeFill(selected: foxPanelOpen, hovering: hover, pressing: pressing), s.corner(Measures.rowRadius))
    }
    foxMenu.refreshInteraction()
    let detailLabel = "Chat detail: " + NativeStrings.text(p.detail(of: contextChat?.id ?? "").title)
    details.setAccessibilityLabel(detailLabel)
    details.toolTip = detailLabel
    let hasSplitMenu = usesWorkspaceTabs && (!splitSurfaces(offered: true).isEmpty || leaves.count > 1)
    let shortcuts = usesWorkspaceTabs ? quickActions(offered: true) : []
    for (surface, button) in workspaceShortcuts {
      button.isHidden = true
      button.isEnabled = here.connected && canPresentWorkspaceSurface(surface)
      button.setAccessibilityValue(isWorkspaceSplitOpen(surface))
      button.paint(isWorkspaceSplitOpen(surface) ? s.activeTab : .clear, s.corner(6))
    }
    let showsPinned = shortcuts.first == tabs.pinnedWorkspaceSurface && !shortcuts.isEmpty
    let quickActions = shortcuts.compactMap { surface -> (ActionButton, CGFloat, String)? in
      guard let button = workspaceShortcuts[surface] else { return nil }
      button.imagePosition = .imageLeading
      return (button, min(128, button.intrinsicContentSize.width + 12), surface.title)
    }
    let changes = (rightPanel, pinVisible && pin == .changes ? 0 : changesWidth, rightPanel.title)
    let workspaceActions = showsPinned
      ? Array(quickActions.prefix(1)) + [changes] + Array(quickActions.dropFirst())
      : [changes] + quickActions
    let actions: [(ActionButton, CGFloat, String)] = [
      (foxMenu, hasWorkspaceTab && !scratch && readsFiles && chromeProject != nil ? Measures.chromeControl : 0, "Project tools"),
      (details, detailsWidth, detailLabel), (pinnedChatPane, pinWidth, pin.title),
    ] + workspaceActions + [
      (undoClose, usesWorkspaceTabs && !tabs.recentlyClosed.isEmpty ? Measures.chromeControl : 0, "Reopen Closed Tab"),
    ]
    let splitLabelWidth = ceil(split.label.intrinsicContentSize.width)
    let splitWidth = hasSplitMenu ? max(Measures.splitControlWidth,
      split.leadingLabelX + splitLabelWidth + 4) : 0
    let hasNewTab = usesWorkspaceTabs && (!hasShell || hasProjects || hasWorkspaceTab)
    let tabCount = usesWorkspaceTabs ? tabs.ids.count : 0
    let available = max(0, w - Measures.toolbarTrailingInset - left)
    let tabNeed = compact && hasWorkspaceTab ? min(240, compactTabsWidth)
      : min(CGFloat(tabCount) * 120, preferredTabsWidth)
    let tabBudget = tabNeed + (hasNewTab && !compact ? 52 : 0)
    let visibleActions = actions.filter { $0.1 > 0 }
    let wideActions = tabBudget + projectWidth + splitWidth
      + visibleActions.reduce(0) { $0 + $1.1 + Measures.toolbarGap } + 32 <= available
    countsInMessageRow = changesFit && !wideActions
    let iconWidth = Measures.chromeControl
    let foldActions = !wideActions && tabBudget + projectWidth
      + CGFloat(visibleActions.count + (splitWidth > 0 ? 1 : 0)) * (iconWidth + Measures.toolbarGap) + 32 > available
    overflowActions = foldActions ? visibleActions.filter { $0.0 !== rightPanel || showChanges }.map { ($0.2, $0.0) } : []
    let selectedSplitWidth = wideActions ? splitWidth : splitWidth > 0 ? iconWidth : 0
    split.label.isHidden = !wideActions
    split.leadingIconX = wideActions ? Measures.toolbarSymbolX : (iconWidth - split.iconSize) / 2
    pinnedChatPane.imagePosition = !wideActions ? .imageOnly : pin == .changes ? .noImage : .imageLeading
    rightPanel.imagePosition = wideActions ? .noImage : .imageOnly
    quickActions.forEach { $0.0.imagePosition = wideActions ? .imageLeading : .imageOnly }
    let controls = visibleActions.filter { _ in !foldActions }.map {
      ($0.0, wideActions ? $0.1 : iconWidth)
    } + (overflowActions.isEmpty ? [] : [(moreChrome, iconWidth)])
      + (selectedSplitWidth == 0 ? [] : [(split, selectedSplitWidth)])
    let controlWidth = controls.reduce(CGFloat(0)) { $0 + $1.1 + Measures.toolbarGap }
      - (controls.isEmpty ? 0 : Measures.toolbarGap)
    let showProject = projectWidth > 0 && tabBudget + projectWidth + controlWidth + 32 <= available
    let groupGaps: CGFloat = (showProject ? 16 : 0) + (controls.isEmpty ? 0 : 16)
    let toolbarLeft = w - Measures.toolbarTrailingInset - controlWidth
      - (showProject ? projectWidth + (controls.isEmpty ? 0 : 16) : 0)
    let tabsAvailable = max(0, available - groupGaps - controlWidth - (showProject ? projectWidth : 0))
    for button in [foxMenu, pinnedChatPane, rightPanel, split] { button.isEnabled = here.connected }
    actions.forEach { $0.0.isHidden = true }
    moreChrome.isHidden = true
    split.isHidden = true
    projectMenu.isHidden = !showProject
    projectMenu.lineBreakMode = .byTruncatingTail
    let rule = Measures.hairline(in: window)
    put(header, sw, 0, room, Measures.toolbarHeight)
    headerRule.isHidden = !hasWorkspaceTab && hasShell && !hasProjects
    header.put(headerRule, 0, Measures.toolbarHeight - rule, room, rule)
    sidebarName.contentTintColor = s.sidebarText
    sidebarName.font = s.font(-1, .medium)
    sidebarName.setChromeFocus(s.accent)
    sidebarName.isHidden = rw < Measures.sidebarBrandMinimumWidth
    let sidebarNameWidth = ceil(sidebarName.intrinsicContentSize.width)
    rail.put(sidebarName, lights + Measures.sidebarBrandGap,
      (Measures.toolbarHeight - Measures.chromeControl) / 2, sidebarNameWidth, Measures.chromeControl)
    back.isEnabled = canNavigateHistory(-1)
    forward.isEnabled = canNavigateHistory(1)
    back.isHidden = true
    forward.isHidden = true
    toolbarStart = toolbarLeft
    var x = toolbarLeft
    if showProject {
      put(projectMenu, w - Measures.toolbarTrailingInset - projectWidth, Measures.tabInset, projectWidth, Measures.tabHeight)
    }
    projectChevron.isHidden = projectMenu.isHidden
    let disclosure = Measures.disclosureSymbol
    put(projectChevron, projectMenu.frame.maxX - Measures.toolbarProjectInset,
      projectMenu.frame.midY - disclosure / 2, disclosure, disclosure)
    let panel = ([pinnedChatPane, rightPanel] + Array(workspaceShortcuts.values) + [foxMenu]).first { button in
      controls.contains { $0.0 === button } && (button !== rightPanel || showChanges)
    }
    for (button, width) in controls.filter({ $0.0 !== panel }) + controls.filter({ $0.0 === panel }) {
      button.isHidden = button === rightPanel && !showChanges
      put(button, x, Measures.tabInset, width, Measures.tabHeight)
      x += width + Measures.toolbarGap
    }
    titleWatch.place(NSRect(x: 0, y: 0, width: bounds.width, height: Measures.toolbarHeight))
    layoutTabs(left: left, available: tabsAvailable, showNewTab: hasNewTab)
    headerQuiet.settle()
    sidebarQuiet.settle()
    let top = Measures.toolbarHeight
    #if FOX_STORE
      let preferredInspectorWidth: CGFloat = 500
    #else
      let preferredInspectorWidth = overlayInspector?.sideBySide == true || overlayInspector?.files != nil
        ? max(510, inspectorWidth) : inspectorWidth
    #endif
    let inspectorFillsCanvas = overlayInspector?.maximized == true || overlayInspector != nil && room < 650
    let panelWidth: CGFloat = inspectorFillsCanvas ? room
      : overlayInspector == nil ? 0 : min(preferredInspectorWidth, max(330, room - 320))
    put(canvas, sw, top, room - panelWidth, h - top)
    canvas.isHidden = inspectorFillsCanvas
    if palette != nil || overlayInspector != nil || foxPanelOpen || page != nil || window?.attachedSheet != nil {
      if !walkthroughNotice.isEmpty { reportWalkthrough("") }
    }
    let noticeArrives = notice.isHidden && !warning.isEmpty
    if warning.isEmpty { Motion.vanish(notice) }
    notice.place(warning, in: NSRect(x: sw, y: top, width: page != nil || inspectorFillsCanvas ? room : room - panelWidth, height: h - top),
      low: page != nil)
    if noticeArrives { Motion.fadeIn(notice) }
    updateAlertTimer()
    layoutPanes()
    placeFloatingUndo()
    refreshArchivedLines()
    if let overlayInspector {
      put(overlayInspector, w - panelWidth, top, panelWidth, h - top)
    }
    #if !FOX_STORE
      if overlayInspector != nil {
        inspectorHandle.isHidden = inspectorFillsCanvas
        inspectorHandle.width = panelWidth
        put(inspectorHandle, w - panelWidth - 3, top, 7, h - top)
      } else if inspectorHandle.superview === self {
        inspectorHandle.removeFromSuperview()
      }
    #endif
    updateEnvironmentBadge(sidebarWidth: sw)
    let ready = hasShell && leaves.isEmpty && (connected || computers.contains { $0.facts.connected })
    let empty = ready && !shell.projects.contains { !isScratch($0) }
    start.isHidden = !ready || empty
    start.setAccessibilityLabel(NativeStrings.text("New chat"))
    emptyProjectActions.isHidden = !empty
    if empty {
      let width = min(520, canvas.bounds.width - 24)
      let center = floor((canvas.bounds.width - width) / 2)
      canvas.put(emptyProjectActions, center, max(0, canvas.bounds.midY - 42), width, 86)
      emptyHeading.alignment = .center
      emptyHeading.textColor = s.text
      emptyHeading.font = s.font(16, .semibold)
      emptyProjectActions.put(emptyHeading, 0, 0, width, 38)
      #if !FOX_STORE
        let available = [emptyAdd, emptyImport] + (scratchRoot == nil ? [] : [emptyScratch])
      #else
        let available = [emptyAdd] + (scratchRoot == nil ? [] : [emptyScratch])
      #endif
      emptyScratch.isHidden = scratchRoot == nil
      for button in available {
        button.imagePosition = .imageLeading
        button.imageHugsTitle = true
      }
      let sizes = available.map { max(66, $0.intrinsicContentSize.width + 26) }
      var x = max(0, (width - sizes.reduce(0, +) - CGFloat(sizes.count - 1) * 8) / 2)
      for (button, size) in zip(available, sizes) {
        button.contentTintColor = button === emptyAdd ? s.onAccent : s.text
        button.paintHairline(button === emptyAdd ? s.accent : s.panel,
          radius: s.corner(Measures.controlRadius), edge: button === emptyAdd ? nil : s.windowLine)
        emptyProjectActions.put(button, x, 57, size, 29)
        x += size + 8
      }
    }
    let canReopen = !tabs.recentlyClosed.isEmpty
    for (button, words, command) in [(start, "New chat", "New Chat…"), (reopenHint, "Reopen tab", "Reopen Closed Tab")] {
      let shortcut = commands.first { $0.title == command }?.shortcut ?? ""
      button.title = [NativeStrings.text(words), shortcut].filter { !$0.isEmpty }.joined(separator: "  ")
      button.contentTintColor = s.text
      button.font = s.font(-1)
      button.imagePosition = .noImage
      button.paintHairline(s.panel, radius: s.corner(Measures.controlRadius), edge: s.windowLine)
    }
    reopenHint.isHidden = start.isHidden || !canReopen
    let startWidth = ceil(start.intrinsicContentSize.width) + 20
    let reopenWidth = canReopen ? ceil(reopenHint.intrinsicContentSize.width) + 20 : 0
    let total = startWidth + (canReopen ? reopenWidth + Measures.emptyWorkspaceReopenGap : 0)
    layoutRecentChats()
    let below = recentChats.isHidden ? 0 : recentChats.frame.height + Measures.emptyWorkspaceListGap
    let hintX = floor(canvas.bounds.midX - total / 2)
    let actionY = max(12, floor(canvas.bounds.midY - (Measures.chromeControl + below) / 2))
    canvas.put(start, hintX, actionY, startWidth, Measures.chromeControl)
    canvas.put(reopenHint, hintX + total - reopenWidth, actionY, reopenWidth, Measures.chromeControl)
    let recentWidth = min(Measures.emptyWorkspaceListWidth, canvas.bounds.width - 24)
    canvas.put(recentChats, floor(canvas.bounds.midX - recentWidth / 2), actionY + Measures.chromeControl + Measures.emptyWorkspaceListGap,
      recentWidth, recentChats.frame.height)
    if let palette {
      let width = min(w - 24, palette.centered ? 576 : 560)
      let x = min(w - width - 12, max(12, canvas.frame.midX - width / 2))
      palette.place(in: self, width: width, leading: x)
    }
    if let page {
      page.leading = sw > 0 ? 20 : nav
      put(page, sw, 0, room, h)
      let kept: [NSView] = [page, notice, shade, rail, divider, toggle] + [palette, usageSheet].compactMap { $0 }
      pageCovers = subviews.filter { view in !view.isHidden && !kept.contains { $0 === view } }
      pageCovers.forEach { $0.isHidden = true }
    }
    if let usageSheet { put(usageSheet, 0, 0, w, h) }
  }
}


extension Workspace {
  private func layoutRecentChats() {
    let chats = start.isHidden || !sidebarFolded ? [] : shell.chats.filter { $0.parentID == nil && $0.archivedAt == nil }.sorted { $0.updatedAt > $1.updatedAt }.prefix(5)
    recentChats.isHidden = chats.isEmpty || !sidebarFolded
    recentChats.subviews = []
    let width = min(Measures.emptyWorkspaceListWidth, canvas.bounds.width - 24)
    var y: CGFloat = 0
    for chat in chats {
      let row = SidebarAction(chat.title, "square.dashed", s) { [weak self] in self?.open(chat.id) }
      if let project = shell.projects.first(where: { $0.id == chat.projectID }), !isScratch(project) {
        row.icon.image = ProjectMark.image(project, style: s)
      }
      row.label.textColor = s.text
      row.icon.contentTintColor = s.muted
      row.setChromeFocus(s.accent)
      row.trailingInset = 60
      let age = s.label(PageText.age(chat.updatedAt.ISO8601Format()), -2, s.muted)
      age.alignment = .right
      row.put(age, width - 58, 6, 48, 18)
      recentChats.put(row, 0, y, width, 30)
      y += 30
    }
    recentChats.setFrameSize(NSSize(width: width, height: y))
  }
}

extension Workspace: NSTextFieldDelegate {
  func control(_ control: NSControl, textView: NSTextView, doCommandBy selector: Selector) -> Bool {
    guard control === sidebarQuery, !textView.hasMarkedText() else { return false }
    switch selector {
    case #selector(NSResponder.moveDown(_:)), #selector(NSResponder.moveUp(_:)):
      let down = selector == #selector(NSResponder.moveDown(_:))
      if sidebar.showsRecentSearches { return sidebar.moveRecentSearchHighlight(down ? 1 : -1) }
      return sidebar.moveSearchHighlight(down ? 1 : -1)
    case #selector(NSResponder.insertNewline(_:)):
      if sidebar.activateRecentSearch() { return true }
      if let chat = sidebar.highlightedSearchChat { sidebar.choose?(chat) }
      else { rememberSidebarSearch() }
      return true
    case #selector(NSResponder.cancelOperation(_:)):
      if sidebar.showsRecentSearches {
        sidebar.setRecentSearches([])
        needsLayout = true
        return true
      }
      guard !sidebarQuery.stringValue.isEmpty else { return false }
      clearSidebarSearch()
      return true
    default: return false
    }
  }

  func controlTextDidBeginEditing(_ notification: Notification) {
    guard notification.object as? NSTextField === sidebarQuery else { return }
    sidebar.setRecentSearches(p.sidebarRecentQueries ?? [])
    needsLayout = true
  }

  func controlTextDidEndEditing(_ notification: Notification) {
    guard notification.object as? NSTextField === sidebarQuery else { return }
    rememberSidebarSearch()
    sidebar.setRecentSearches([])
    needsLayout = true
  }

  func controlTextDidChange(_ notification: Notification) {
    if notification.object as? NSTextField === sidebarQuery { searchSidebar() }
  }
}
