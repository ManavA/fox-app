import AppKit
import FoxKit

final class Workspace: Surface {
  weak var owner: Application?
  let server: any FoxServer
  let live: Bool
  var p: Preferences
  var tabs: Tabs
  var lastDisplayedTab: String?
  var shell = ShellState()
  var hasShell = false
  var restoredTabs = false
  var drafts = [String: Draft]()
  let canvas = Surface()
  var panes = [Pane: PaneView](), parked = [Pane: PaneView]()
  var handles = [UUID: DragHandle]()
  var zoomed: Pane?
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
  var terminals = [TerminalInfo]() {
    didSet {
      guard terminals != oldValue else { return }
      for (pane, host) in panes.merging(parked, uniquingKeysWith: { first, _ in first }) {
        guard case .terminal(let chat, let id) = pane,
          let info = terminals.first(where: { $0.threadId == chat && $0.terminalId == id })
        else { continue }
        host.name(host.program, folder: (info.cwd as NSString).lastPathComponent)
      }
      rebuildStrip()
    }
  }
  var permissions = Set<String>()
  var providers = [Provider]()
  var archived = [String]()
  var pendingChats = Set<String>()
  var unreadSubmitted = Set<String>()
  var defaultModel: FoxModel? {
    let list = providers.filter { !$0.models.isEmpty }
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
  let startHint = NSTextField(labelWithString: "")
  lazy var reopenHint = s.button("Reopen Closed Tab") { [weak self] in self?.reopenClosedTab() }
  lazy var switchPane = s.button("Switch Pane") { [weak self] in self?.cycle(1) }
  var connected = true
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
  lazy var split = s.button("Split pane", "rectangle.split.2x1") { [weak self] in
    self?.showPalette(panes: true)
  }
  lazy var shellButton = s.button("Split with Terminal", "terminal") { [weak self] in
    self?.addTerminal()
  }
  let rail = SidebarSurface(), bar = TabScroll(), strip = TabStrip()
  let divider = DragHandle()
  var status: NSTextField
  var settings, newTab: ActionButton
  lazy var search = SidebarAction("Search", "magnifyingglass", s) { [weak self] in
    self?.showPalette()
  }
  lazy var newChatAction = SidebarAction("New chat", "square.and.pencil", s) { [weak self] in
    self?.newChat()
  }
  var inspector: Inspector?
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
    var inspectorWidth: CGFloat = 410
    lazy var inspectorHandle = InspectorHandle { [weak self] width in
      guard let self else { return }
      inspectorWidth = min(640, max(330, width))
      needsLayout = true
    }
  #endif
  var palette: Palette?
  var commands = [Command]() { didSet { sidebarShortcuts() } }
  var sharedKeybindings: SettingsKeybindings?
  var changed: (() -> Void)?
  private(set) var s: Style
  init(_ server: any FoxServer, _ p: Preferences, _ tabs: Tabs, live: Bool = true) {
    self.server = server
    self.p = p
    self.p.migrateBackgroundAlerts()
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
      canvas, header, bar, split, shellButton, notice, shade, rail, divider, toggle,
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
  func configure() {
    appearance = s.appearance
    window?.appearance = appearance
    divider.rule = s.line
    paint(s.canvas)
    rail.paint(s.sidebar)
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
    sidebar.create = { [weak self] in self?.newChat($0.id) }
    sidebar.choose = { [weak self] chat in self?.open(chat.id) }
    sidebar.projectMoved = { [weak self] in self?.moveProject($0, before: $1) }
    sidebar.groupMoved = { [weak self] in self?.setSidebarGroup($0, group: $1) }
    sidebar.sidebarAction = { [weak self] in self?.performSidebarAction($0, chats: $1, group: $2) }
    status.font = s.font(-2, .medium)
    status.textColor = s.text
    status.lineBreakMode = .byTruncatingMiddle
    for button in [toggle, shellButton, split, settings, newTab] {
      button.contentTintColor = s.text
      button.setInteraction(hover: s.hover, pressed: s.pressed)
    }
    #if !FOX_STORE
      updateRow.contentTintColor = s.accent
    #endif
    for button in [search, newChatAction, add] { button.apply(s) }
    sidebarShortcuts()
    settings.run = { [weak self] in self?.performCommand("Settings…") }
    newTab.run = { [weak self] in self?.newChat() }
  }
  private func sidebarShortcuts() {
    for (button, command) in [
      (search, "Search…"), (newChatAction, "New Chat…"), (add, "Add Project…"),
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
        || previous.terminalFont != value.terminalFont || previous.terminalFontSize != value.terminalFontSize
      {
        apply(value, refreshSettings: refreshSettings)
        return
      }
      p = value
      if previous.sidebarProjectSortOrder != value.sidebarProjectSortOrder { updateSidebar() }
      for host in Array(panes.values) + Array(parked.values) {
        if let conversation = host.content as? Conversation {
          conversation.editor.sendShortcut = value.effectiveSendShortcut
          conversation.followUpBehavior = value.followUpBehavior ?? .steer
          conversation.resizeImageAttachments = value.resizeImageAttachments != false
          conversation.showSkillsInSlashMenu = value.showSkillsInSlashMenu != false
          if previous.richTextComposer != value.richTextComposer {
            conversation.editor.showsMarkdown = value.richTextComposer != false
            conversation.editor.styleMarkdown(s)
          }
          conversation.screenReaderAnnouncements = value.screenReaderAnnouncements ?? .status
          conversation.transcript.openAtLastUserMessage = value.openChatAtLastMessage == true
          if previous.chatDetail != value.chatDetail {
            conversation.transcript.setChatDetail(value.chatDetail ?? .normal)
          }
          if previous.toolCallVisibility != value.toolCallVisibility {
            conversation.transcript.setToolCallVisibility(value.toolCallVisibility ?? .showAll)
          }
        }
        if previous.terminalColors != value.terminalColors
          || previous.terminalFont != value.terminalFont || previous.terminalFontSize != value.terminalFontSize
          || previous.terminalPrefix != value.terminalPrefix
          || previous.terminalPrefixSpace != value.terminalPrefixSpace || previous.optionMeta != value.optionMeta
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
    unreadSubmitted.formIntersection(state.chats.lazy.filter(\.unread).map(\.id))
    let ids = Set(shell.chats.map(\.id))
    pendingChats.subtract(ids)
    for id in tabs.ids {
      var tree = tabs.layouts[id]
      for pane in tree?.leaves ?? [] {
        if let chat = pane.chatID, !ids.contains(chat), !pendingChats.contains(chat), owner?.root.archivedPaletteChats[chat] == nil {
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
    tabs.open(id)
    displayTab()
    focus(selected)
  }
  func selectTab(_ id: String) {
    guard tabs.layouts[id] != nil else { return }
    if id != tabs.active {
      overlay = false
      zoomed = nil
      tabs.active = id
      displayTab()
    }
    revealActiveTab()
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
    let reopened = tabs.reopen { pane in
      if let id = pane.chatID, !chats.contains(id) { return false }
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
    changed?()
  }
  func closeTabs(_ ids: [String]) {
    guard !ids.isEmpty else { return }
    let previous = tabs.active
    holdTabWidths()
    for id in ids.reversed() { tabs.close(id, remembering: true) }
    if tabs.active != previous { zoomed = nil }
    displayTab()
    if tabs.active != previous {
      if selected == nil { window?.makeFirstResponder(start) } else { focus(selected) }
    }
    changed?()
  }
  func newChat(_ project: String? = nil) {
    guard connected else { return }
    guard let project = project ?? contextChat?.projectID ?? shell.projects.first?.id else {
      addProject()
      return
    }
    guard let model = defaultModel else {
      report("Connect a provider in Settings to start a chat.")
      return
    }
    if let remote = server as? RemoteServer {
      NewChat(self, remote, project).present(self)
      return
    }
    let id = UUID().uuidString
    pendingChats.insert(id)
    Task {
      do {
        try await server.send(.newChat(projectID: project, id: id, title: "New chat"))
        try await server.send(.selectModel(id, model))
        open(id)
      } catch {
        pendingChats.remove(id)
        report(error.localizedDescription)
      }
    }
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
    view.transcript.activity = { [weak self] command in
      guard let self else { return }
      sidebar.running[id] = command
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
    view.workerApprovals.openWorker = { [weak self] in self?.open($0) }
    view.workerApprovals.edited = { [weak view] in view?.needsLayout = true }
    view.workerApprovals.errors = { [weak self] in self?.report($0) }
    view.edited = { [weak self] in self?.changed?() }
    view.report = { [weak self] in self?.report($0) }
  }
  var tabWidth: CGFloat = 180
  var heldTabWidth: CGFloat?
  var tabCells = [String: WorkspaceTab]()
  var lastTabViewport: CGFloat = 0
  var scrollActiveTab = true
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
      responder.isDescendant(of: chat), chat.transcript.approveVisible(value - 1)
    {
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
    let lights: CGFloat = window?.styleMask.contains(.titled) == true ? 78 : 8
    put(toggle, lights, 6, 28, 28)
    for (index, button) in [search, newChatAction, add].enumerated() {
      rail.put(button, 8, 44 + CGFloat(index * 30), rw - 16, 28)
    }
    #if !FOX_STORE
      updateRow.isHidden = !readyUpdate
      if readyUpdate { rail.put(updateRow, 10, h - 68, rw - 20, 25) }
      rail.put(sidebar, 8, 138, rw - 16, h - (readyUpdate ? 215 : 180))
    #else
      rail.put(sidebar, 8, 138, rw - 16, h - 180)
    #endif
    rail.put(settings, 10, h - 35, 28, 28)
    rail.put(status, 44, h - 31, rw - 56, 22)
    put(divider, rw - 3, 42, 6, h - 42)
    let room = w - sw
    let left = sw > 0 ? sw + 5 : lights + 38
    let available = max(0, w - left - 106)
    put(header, sw, 0, room, 42)
    header.put(headerRule, 0, 41, room, 1)
    put(shellButton, w - 70, 6, 28, 28)
    put(split, w - 38, 6, 28, 28)
    layoutTabs(left: left, available: available)
    notice.isHidden = warning.isEmpty
    put(notice, sw + 10, 44, room - 20, 22)
    let top: CGFloat = warning.isEmpty ? 42 : 70
    #if FOX_STORE
      let reserved = inspector != nil && room >= 920 ? 500 : 0
      put(canvas, sw, top, room - CGFloat(reserved), h - top)
      layoutPanes()
      if let inspector {
        let width = min(500, room)
        put(inspector, w - width, top, width, h - top)
      }
    #else
      let preferred = inspector?.sideBySide == true || inspector?.files != nil
        ? max(510, inspectorWidth) : inspectorWidth
      let width = inspector == nil ? 0 : min(preferred, max(330, room - 470), room)
      let docked = room - width >= 470
      put(canvas, sw, top, room - (docked ? width : 0), h - top)
      layoutPanes()
      if let inspector {
        put(inspector, w - width, top, width, h - top)
        inspectorHandle.width = width
        put(inspectorHandle, w - width - 3, top, 7, h - top)
      } else if inspectorHandle.superview === self {
        inspectorHandle.removeFromSuperview()
      }
    #endif
    start.isHidden = !hasShell || !leaves.isEmpty || !connected
    let startTitle = NativeStrings.text(shell.projects.isEmpty ? "Add Project" : "New Chat")
    let font = s.font(-2, .semibold)
    let title = NSMutableAttributedString()
    let symbol = shell.projects.isEmpty ? "folder.badge.plus" : "square.and.pencil"
    if let glyph = NSImage(systemSymbolName: symbol, accessibilityDescription: nil)?.withSymbolConfiguration(
      .init(pointSize: font.pointSize, weight: .medium).applying(.init(paletteColors: [s.text])))
    {
      let mark = NSTextAttachment()
      mark.image = glyph
      mark.bounds = NSRect(x: 0, y: -2, width: glyph.size.width, height: glyph.size.height)
      title.append(NSAttributedString(attachment: mark))
    }
    title.append(NSAttributedString(string: "  " + startTitle, attributes: [.font: font, .foregroundColor: s.text]))
    start.imagePosition = .noImage
    start.alignment = .center
    start.attributedTitle = title
    start.setAccessibilityLabel(startTitle)
    start.paint(s.panel, 10, s.line)
    canvas.put(start, canvas.bounds.midX - 80, canvas.bounds.midY - 27, 160, 40)
    let shortcut = commands.first { $0.title == (shell.projects.isEmpty ? "Add Project…" : "New Chat…") }?.shortcut
    startHint.stringValue = shortcut ?? ""
    startHint.font = s.font(-3)
    startHint.textColor = s.muted
    startHint.alignment = .center
    startHint.isHidden = start.isHidden || startHint.stringValue.isEmpty
    let canReopen = !tabs.recentlyClosed.isEmpty
    let reopenShortcut = commands.first { $0.title == "Reopen Closed Tab" }?.shortcut ?? ""
    reopenHint.title = [NativeStrings.text("Reopen Closed Tab"), reopenShortcut].filter { !$0.isEmpty }.joined(separator: "  ")
    reopenHint.contentTintColor = s.muted
    reopenHint.isHidden = start.isHidden || !canReopen
    let hintWidth = ceil(startHint.intrinsicContentSize.width)
    let reopenWidth = canReopen ? ceil(reopenHint.intrinsicContentSize.width) + 14 : 0
    let hintX = canvas.bounds.midX - (hintWidth + reopenWidth) / 2
    canvas.put(startHint, hintX, start.frame.maxY + 5, hintWidth, 23)
    canvas.put(reopenHint, hintX + hintWidth, start.frame.maxY + 5, reopenWidth, 23)
    if let palette {
      let width = min(w - 24, palette.centered ? 576 : 560)
      let x = min(w - width - 12, max(12, canvas.frame.midX - width / 2))
      palette.place(in: self, width: width, leading: x)
    }
  }
}
