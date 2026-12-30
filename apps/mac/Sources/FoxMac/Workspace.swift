import AppKit
import FoxKit

final class Workspace: Surface {
  weak var owner: Application?
  let server: any FoxServer
  let live: Bool
  var p: Preferences
  var tabs: Tabs
  var shell = ShellState()
  var hasShell = false
  var drafts = [String: Draft]()
  let canvas = Surface(), material = NSVisualEffectView()
  var panes = [Pane: PaneView](), parked = [Pane: PaneView]()
  var handles = [UUID: DragHandle]()
  var zoomed: Pane?
  lazy var shade = s.button("Dismiss sidebar") { [weak self] in self?.toggleSidebar() }
  var overlay = false
  var compact: Bool {
    #if !FOX_STORE
      if inspector != nil && bounds.width < 1100 { return true }
    #endif
    return bounds.width < (leaves.count > 1 ? 980 : 800)
  }
  let notice = NSTextField(labelWithString: "")
  var terminals = [TerminalInfo]()
  var permissions = Set<String>()
  var providers = [Provider]()
  var archived = [String]()
  var pendingChats = Set<String>()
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
  lazy var add = s.button("Add project", "folder.badge.plus") { [weak self] in self?.addProject() }
  lazy var start = s.button("New Chat", "square.and.pencil") { [weak self] in self?.newChat() }
  var connected = true
  var warning = ""
  func report(_ value: String) {
    warning = value
    notice.stringValue = value
    notice.toolTip = value
    needsLayout = true
  }
  var sidebar: SourceList
  let tint = Surface(), header = Surface(), headerRule = Surface()
  lazy var toggle = s.button("Toggle Sidebar", "sidebar.left") { [weak self] in
    self?.toggleSidebar()
  }
  lazy var split = s.button("Split pane", "rectangle.split.2x1") { [weak self] in
    self?.showPalette(panes: true)
  }
  lazy var shellButton = s.button("Split with Terminal", "terminal") { [weak self] in
    self?.addTerminal()
  }
  let rail = Surface(), bar = OverlayScroll(), strip = Surface()
  let divider = DragHandle()
  var title: NSTextField
  var status: NSTextField
  var settings, search, newTab: ActionButton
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
  var changed: (() -> Void)?
  private(set) var s: Style
  init(_ server: any FoxServer, _ p: Preferences, _ tabs: Tabs, live: Bool = true) {
    self.server = server
    self.p = p
    self.tabs = tabs
    self.live = live
    let style = Style(p)
    s = style
    sidebar = SourceList(style)
    title = style.label("Chats", -2, nil, .semibold)
    #if FOX_STORE
      status = style.label("Connecting…", -3, style.muted)
    #else
      status = style.label("", -3, style.muted)
    #endif
    settings = style.button("Settings", "gearshape") {}
    search = style.button("Search", "magnifyingglass") {}
    newTab = style.button("New chat", "plus") {}
    super.init(frame: .zero)
    // This strip is already positioned inside the full-size title bar.
    bar.automaticallyAdjustsContentInsets = false
    bar.drawsBackground = false
    bar.documentView = strip
    divider.drag = { [weak self] x in
      self?.tabs.sideWidth = max(195, min(380, x))
      self?.needsLayout = true
    }
    material.material = .sidebar
    material.blendingMode = .behindWindow
    material.state = .active
    rail.subviews = [material, tint]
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
  }
  func configure() {
    appearance = s.appearance
    window?.appearance = appearance
    divider.rule = s.line
    paint(s.canvas)
    rail.paint(s.sidebar)
    material.isHidden = s.sidebarOpacity == 1
    tint.paint(s.sidebar.withAlphaComponent(s.sidebarOpacity))
    header.paint(s.sidebar)
    headerRule.paint(s.line)
    sidebar.pinned = { [weak self] in self?.changed?() }
    notice.textColor = s.amber
    notice.font = s.font(-2)
    strip.paint(s.sidebar)
    sidebar.s = s
    sidebar.stopGroup = { [weak self] in self?.stopGroup($0.id) }
    sidebar.rename = { [weak self] in self?.rename($0) }
    sidebar.archive = { [weak self] in self?.archive($0) }
    sidebar.create = { [weak self] in self?.newChat($0.id) }
    sidebar.choose = { [weak self] chat in self?.open(chat.id) }
    title.font = s.font(-2, .semibold)
    title.textColor = s.sidebarMuted
    status.font = s.font(-2, .medium)
    status.textColor = s.text
    status.lineBreakMode = .byTruncatingMiddle
    for button in [toggle, shellButton, split, settings, search, newTab, add] {
      button.contentTintColor = s.text
      button.setInteraction(hover: s.hover, pressed: s.pressed)
    }
    #if !FOX_STORE
      updateRow.contentTintColor = s.accent
    #endif
    for button in [search, newTab, add] {
      button.imagePosition = .imageLeading
      button.alignment = .left
      button.font = s.font(-1, .medium)
    }
    sidebarShortcuts()
    settings.run = { [weak self] in self?.performCommand("Settings…") }
    search.run = { [weak self] in self?.showPalette() }
    newTab.run = { [weak self] in self?.newChat() }
  }
  private func sidebarShortcuts() {
    for (button, label, command) in [
      (search, "Search", "Search…"), (newTab, "New chat", "New Chat…"), (add, "Add project", "Add Project…"),
    ] {
      let shortcut = commands.first { $0.title == command }?.shortcut ?? ""
      button.title = "  " + label
      button.setAccessibilityLabel(label)
      button.toolTip = shortcut.isEmpty ? label : "\(label) (\(shortcut))"
    }
  }
  func apply(_ value: Preferences, refreshSettings: Bool = true) {
    p = value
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
    displayTab()
  }
  #if !FOX_STORE
    func applySettings(_ value: Preferences, refreshSettings: Bool = true) {
      let previous = p
      if previous.look != value.look || previous.mode != value.mode
        || previous.wide != value.wide || previous.size != value.size
      {
        apply(value, refreshSettings: refreshSettings)
        return
      }
      p = value
      for host in Array(panes.values) + Array(parked.values) {
        (host.content as? Conversation)?.editor.sendReturn = value.sendReturn
        if previous.terminalColors != value.terminalColors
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
    hasShell = true
    shell = state
    let ids = Set(shell.chats.map(\.id))
    for id in tabs.ids where !pendingChats.contains(id) {
      var tree: Layout? = tabs.layouts[id] ?? .pane(.chat(id))
      for pane in tree?.leaves ?? [] {
        if let chat = pane.chatID, !ids.contains(chat) { tree = tree?.removing(pane) }
      }
      if tree == nil { tabs.close(id) } else { tabs.layouts[id] = tree }
    }
    if tabs.active == nil, let first = shell.chats.first { tabs.open(first.id) }
    displayTab()
  }
  func open(_ id: String) {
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
    if live && connected && shell.chats.first(where: { $0.id == id })?.unread == true {
      dispatch(.markRead(id, true))
    }
    if let existing = tabs.layouts.first(where: { $0.value.leaves.contains(.chat(id)) })?.key,
      tabs.layouts[id]?.leaves.contains(.chat(id)) != true
    {
      tabs.active = existing
      displayTab()
      focus(.chat(id))
      return
    }
    tabs.open(id)
    displayTab()
    focus(leaves.first)
  }
  func close(_ id: String) {
    if tabs.ids.count == 1 {
      window?.close()
      return
    }
    tabs.close(id)
    zoomed = nil
    displayTab()
    focus(leaves.first)
  }
  func newChat(_ project: String? = nil) {
    guard connected else { return }
    guard let project = project ?? current?.projectID ?? shell.projects.first?.id else {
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
      defer { pendingChats.remove(id) }
      do {
        try await server.send(.newChat(projectID: project, id: id, title: "New chat"))
        try await server.send(.selectModel(id, model))
        open(id)
      } catch { report(error.localizedDescription) }
    }
  }
  func conversation(_ id: String) -> Conversation {
    let draft = owner?.root.workspace.drafts[id] ?? drafts[id] ?? Draft(p)
    owner?.root.workspace.drafts[id] = draft
    drafts[id] = draft
    let view = Conversation(id, draft, p, server, live: live)
    view.transcript.activity = { [weak self] command in
      guard let self else { return }
      sidebar.running[id] = command
      sidebar.update(shell, current?.id)
    }
    view.transcript.openWeb = { [weak self] in
      guard let self, let destination = owner?.root.destination else { return }
      let url = destination.base.appending(component: destination.environmentID).appending(
        component: id)
      #if FOX_STORE
        NSWorkspace.shared.open(url)
      #else
        showPanel(.web)
        guard let browser = panes[.web]?.content as? Browser else { return }
        browser.address.stringValue = url.absoluteString
        browser.loadPage()
      #endif
    }
    view.edited = { [weak self] in self?.changed?() }
    view.report = { [weak self] in self?.report($0) }
    return view
  }
  var tabWidth: CGFloat = 180
  func rebuildStrip() {
    strip.subviews = []
    for id in tabs.ids {
      let b = TabButton()
      let root = tabs.layouts[id]?.leaves.first
      b.title = shell.chats.first { $0.id == root?.chatID }?.title ?? "New chat"
      if case .terminal = root { b.title = "〉 " + b.title }
      if case .web = root { b.title = "Browser" }
      b.toolTip = b.title
      let active = tabs.active == id
      let paragraph = NSMutableParagraphStyle()
      paragraph.lineBreakMode = .byTruncatingTail
      b.isBordered = false
      b.attributedTitle = NSAttributedString(
        string: b.title, attributes: [
          .font: s.font(-2, active ? .semibold : .regular),
          .foregroundColor: active ? s.text : s.muted,
          .paragraphStyle: paragraph,
        ])
      b.alignment = .left
      b.lineBreakMode = .byTruncatingTail
      b.setAccessibilityLabel("Tab, " + b.title)
      b.setAccessibilitySelected(tabs.active == id)
      b.select = { [weak self] in self?.open(id) }
      b.target = b
      b.action = #selector(TabButton.activateTab)
      b.drop = { [weak self] point in self?.drop(point, tab: id, pane: nil) }
      let close = s.button("Close " + b.title, "xmark") { [weak self] in self?.close(id) }
      close.contentTintColor = s.muted
      let cell = Surface()
      let background = active ? s.activeTab : s.sidebar
      let edge = active ? s.tabEdge : nil
      cell.paint(background, 7, edge)
      b.interaction = { [weak cell, style = s] hovering, pressing in
        cell?.paint(pressing ? style.pressed : hovering ? style.hover : background, 7, edge)
      }
      close.setInteraction(hover: s.hover, pressed: s.pressed)
      cell.subviews = [b, close]
      strip.addSubview(cell)
    }
  }
  func performCommand(_ name: String) { commands.first { $0.title == name }?.run() }
  func toggleSidebar() {
    if compact { overlay.toggle() } else { tabs.sidebar.toggle() }
    needsLayout = true
  }
  func showPalette(panes: Bool = false) {
    overlay = false
    palette?.removeFromSuperview()
    var options = shell.chats.filter { !panes || $0.id != tabs.active }.map { chat in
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
          if let existing = tabs.layouts.first(where: { $0.value.leaves.contains(pane) })?.key {
            open(existing)
            focus(pane)
          } else {
            let id = UUID().uuidString
            tabs.layouts[id] = .pane(pane)
            open(id)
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
      !compact && tabs.sidebar ? min(tabs.sideWidth, w - (leaves.count > 1 ? 740 : 485)) : 0
    let rw = overlay ? min(w - 64, tabs.sideWidth) : sw
    shade.isHidden = !overlay
    put(shade, 0, 0, w, h)
    rail.isHidden = rw == 0
    divider.isHidden = rw == 0
    put(rail, 0, 0, rw, h)
    rail.put(material, 0, 0, rw, h)
    let lights: CGFloat = window?.styleMask.contains(.titled) == true ? 78 : 8
    rail.put(tint, 0, 0, rw, h)
    put(toggle, lights, 6, 28, 28)
    rail.put(search, 10, 44, rw - 20, 28)
    rail.put(add, 10, 104, rw - 20, 28)
    if rw > 0 {
      newTab.imagePosition = .imageLeading
      rail.put(newTab, 10, 74, rw - 20, 28)
    } else {
      newTab.imagePosition = .imageOnly
      put(newTab, w - 102, 6, 28, 28)
    }
    rail.put(title, 12, 140, rw - 24, 20)
    #if !FOX_STORE
      updateRow.isHidden = !readyUpdate
      if readyUpdate { rail.put(updateRow, 10, h - 68, rw - 20, 25) }
      rail.put(sidebar, 8, 163, rw - 16, h - (readyUpdate ? 240 : 205))
    #else
      rail.put(sidebar, 8, 163, rw - 16, h - 205)
    #endif
    rail.put(settings, 10, h - 35, 28, 28)
    rail.put(status, 44, h - 31, rw - 56, 22)
    put(divider, rw - 3, 42, 6, h - 42)
    let room = w - sw
    let left = sw > 0 ? sw + 5 : lights + 38
    let available = max(0, w - left - (rw > 0 ? 74 : 106))
    put(header, sw, 0, room, 42)
    header.put(headerRule, 0, 41, room, 1)
    put(bar, left, 6, available, 29)
    put(shellButton, w - 70, 6, 28, 28)
    put(split, w - 38, 6, 28, 28)
    let fit = floor(available / CGFloat(max(1, tabs.ids.count)))
    tabWidth = max(146, min(240, fit))
    strip.frame = NSRect(
      x: 0, y: 0, width: max(available, tabWidth * CGFloat(tabs.ids.count)), height: 29)
    for (i, cell) in strip.subviews.enumerated() {
      cell.frame = NSRect(x: CGFloat(i) * tabWidth, y: 0, width: tabWidth - 2, height: 29)
      cell.put(cell.subviews[0], 10, 1, tabWidth - 38, 27)
      cell.put(cell.subviews[1], tabWidth - 30, 2, 24, 24)
      if tabs.ids[i] == tabs.active { cell.scrollToVisible(cell.bounds) }
    }
    notice.isHidden = warning.isEmpty
    put(notice, sw + 10, 44, room - 20, 22)
    let top: CGFloat = warning.isEmpty ? 46 : 70
    #if FOX_STORE
      let reserved = inspector != nil && room >= 920 ? 500 : 0
      put(canvas, sw, top, room - CGFloat(reserved), h - top)
      layoutPanes()
      if let inspector {
        let width = min(500, room)
        put(inspector, w - width, top, width, h - top)
      }
    #else
      let width = inspector == nil ? 0 : min(inspectorWidth, max(330, room - 470), room)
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
    start.title = shell.projects.isEmpty ? "Add Project" : "New Chat"
    start.imagePosition = .imageLeading
    start.paint(s.panel, 10, s.line)
    canvas.put(start, canvas.bounds.midX - 80, canvas.bounds.midY - 20, 160, 40)
    if let palette {
      let pw = min(w - 50, 440)
      put(
        palette, (w - pw) / 2, 42, pw,
        min(
          205, floor(h * 0.36),
          68 + CGFloat(max(1, palette.choices.count)) * (palette.table.rowHeight + 2)))
    }
  }
}
