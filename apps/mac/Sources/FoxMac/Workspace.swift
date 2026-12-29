import AppKit
import FoxKit

final class Workspace: Surface {
  let server: any FoxServer
  let live: Bool
  var p: Preferences
  var tabs: Tabs
  var shell = ShellState()
  var drafts = [String: Draft]()
  private var browsers = [String: Browser]()
  var primary: Conversation?
  var secondary: NSView?
  var sidebar: SourceList
  let rail = Surface(), bar = NSScrollView(), strip = Surface()
  let divider = DragHandle(), split = DragHandle()
  var header = Surface()
  var title: NSTextField
  var status: NSTextField
  var settings, search, newTab: ActionButton
  var palette: Palette?
  var commands = [Command]()
  var changed: (() -> Void)?
  var s: Style { Style(p) }
  var panel: Pane? { tabs.active.flatMap { tabs.panels[$0] } }
  var current: Chat? { shell.chats.first { $0.id == tabs.active } }
  var focused: Conversation? {
    if let side = secondary as? Conversation, let v = window?.firstResponder as? NSView,
      v.isDescendant(of: side)
    {
      return side
    }
    return primary
  }
  init(_ server: any FoxServer, _ p: Preferences, _ tabs: Tabs, live: Bool = true) {
    self.server = server
    self.p = p
    self.tabs = tabs
    self.live = live
    let style = Style(p)
    sidebar = SourceList(style)
    title = style.label("Fox", 1, nil, .semibold)
    status = style.label("Preview", -3, style.muted)
    settings = style.button("Settings", "gearshape") {}
    search = style.button("Search chats and commands", "magnifyingglass") {}
    newTab = style.button("New chat", "plus") {}
    super.init(frame: .zero)
    bar.drawsBackground = false
    bar.documentView = strip
    divider.drag = { [weak self] x in
      self?.tabs.sideWidth = max(195, min(380, x))
      self?.needsLayout = true
    }
    split.drag = { [weak self] point in
      guard let self, let main = primary else { return }
      let f =
        split.vertical
        ? (point - main.frame.minX) / max(1, bounds.width - main.frame.minX)
        : (point - 40) / max(1, bounds.height - 40)
      self.tabs.fraction = min(0.8, max(0.2, f))
      needsLayout = true
    }
    configure()
  }
  required init?(coder: NSCoder) { fatalError() }
  func configure() {
    appearance = NSAppearance(named: s.dark ? .darkAqua : .aqua)
    paint(s.canvas)
    rail.paint(s.sidebar)
    strip.paint(s.sidebar)
    sidebar.s = s
    sidebar.choose = { [weak self] chat in self?.open(chat.id) }
    title.font = s.font(1, .semibold)
    title.textColor = s.text
    status.font = s.font(-3)
    status.textColor = s.muted
    for button in [settings, search, newTab] { button.contentTintColor = s.text }
    settings.run = { [weak self] in self?.performCommand("Settings…") }
    search.run = { [weak self] in self?.showPalette() }
    newTab.run = { [weak self] in self?.newChat() }
  }
  func apply(_ value: Preferences) {
    p = value
    configure()
    primary?.removeFromSuperview()
    primary = nil
    secondary?.removeFromSuperview()
    secondary = nil
    update(shell)
  }
  func update(_ state: ShellState) {
    shell = state
    let ids = Set(shell.chats.map(\.id))
    for id in tabs.ids where !ids.contains(id) {
      tabs.close(id)
      browsers[id] = nil
    }
    for (key, value) in tabs.panels {
      if case .chat(let id) = value, !ids.contains(id) { tabs.panels[key] = nil }
    }
    if tabs.active == nil, let first = shell.chats.first { tabs.open(first.id) }
    displayTab()
  }
  func open(_ id: String) {
    if panel == .chat(id), let old = tabs.active {
      tabs.panels[old] = nil
      tabs.panels[id] = .chat(old)
    }
    tabs.open(id)
    displayTab()
  }
  func close(_ id: String) {
    if tabs.ids.count == 1 {
      window?.close()
      return
    }
    tabs.close(id)
    browsers[id] = nil
    displayTab()
  }
  func newChat(_ project: String? = nil) {
    guard let project = project ?? current?.projectID ?? shell.projects.first?.id else { return }
    let id = UUID().uuidString
    Task {
      do {
        try await server.send(.newChat(projectID: project, id: id, title: "New chat"))
        open(id)
      } catch { status.stringValue = error.localizedDescription }
    }
  }
  func conversation(_ id: String) -> Conversation {
    let draft = drafts[id] ?? Draft(p)
    drafts[id] = draft
    let view = Conversation(id, draft, p, server, live: live)
    view.report = { [weak self] message in
      self?.status.stringValue = message
      self?.status.toolTip = message
    }
    return view
  }
  func showPanel(_ value: Pane?) {
    guard let id = tabs.active else { return }
    tabs.panels[id] = value
    displayTab()
  }
  private var displayedPane: Pane?
  func displayTab() {
    if let active = tabs.active, tabs.panels[active] == .chat(active) { tabs.panels[active] = nil }
    sidebar.update(shell, tabs.active)
    if primary?.id != tabs.active {
      primary?.removeFromSuperview()
      primary = tabs.active.map(conversation)
      secondary?.removeFromSuperview()
      secondary = nil
    }
    primary?.working = current?.status == .working
    if displayedPane != panel || secondary == nil {
      secondary?.removeFromSuperview()
      secondary = nil
      header.removeFromSuperview()
      header = Surface()
      displayedPane = panel
      var name = ""
      switch panel {
      case .chat(let id):
        name = shell.chats.first { $0.id == id }?.title ?? "Chat"
        secondary = conversation(id)
      case .terminal:
        name = "Terminal"
        if let id = tabs.active { secondary = TerminalPreview(s, server, id, live: live) }
      case .web:
        name = "Browser"
        if let key = tabs.active {
          let b = browsers[key] ?? Browser(s)
          browsers[key] = b
          secondary = b
        }
      case nil: break
      }
      if secondary != nil {
        header.paint(s.sidebar)
        let label = s.label(name, -2, nil, .medium)
        let close = s.button("Close split", "xmark") { [weak self] in self?.showPanel(nil) }
        let swap = s.button("Choose pane", "rectangle.split.2x1") { [weak self] in
          self?.showPalette(panes: true)
        }
        header.subviews = [label, swap, close]
      }
    }
    if let side = secondary as? Conversation {
      side.working = shell.chats.first { $0.id == side.id }?.status == .working
    }
    rebuildStrip()
    needsLayout = true
    changed?()
  }
  var tabWidth: CGFloat = 180
  func rebuildStrip() {
    strip.subviews = []
    for id in tabs.ids {
      let b = TabButton()
      b.title = shell.chats.first { $0.id == id }?.title ?? "New chat"
      b.toolTip = b.title
      b.font = s.font(-2, tabs.active == id ? .semibold : .regular)
      b.isBordered = false
      b.contentTintColor = tabs.active == id ? s.text : s.muted
      b.alignment = .left
      b.lineBreakMode = .byTruncatingTail
      b.setAccessibilityLabel("Tab, " + b.title)
      b.setAccessibilitySelected(tabs.active == id)
      b.select = { [weak self] in self?.open(id) }
      b.target = b
      b.action = #selector(TabButton.activateTab)
      b.move = { [weak self] x in
        guard let self else { return }
        tabs.move(id, to: Int(x / tabWidth))
        rebuildStrip()
        needsLayout = true
      }
      let close = s.button("Close " + b.title, "xmark") { [weak self] in self?.close(id) }
      close.contentTintColor = s.muted
      let cell = Surface()
      cell.paint(tabs.active == id ? s.canvas : s.sidebar, s.terminal ? 0 : 7)
      cell.subviews = [b, close]
      strip.addSubview(cell)
    }
  }
  func performCommand(_ name: String) { commands.first { $0.title == name }?.run() }
  func toggleSidebar() {
    if bounds.width < (secondary == nil ? 620 : 956) {
      if palette != nil { hidePalette() } else { showPalette() }
    } else {
      tabs.sidebar.toggle()
      needsLayout = true
    }
  }
  func showPalette(panes: Bool = false) {
    palette?.removeFromSuperview()
    var options = shell.chats.filter { !panes || $0.id != tabs.active }.map { chat in
      Command("Chat", chat.title) { [weak self] in
        if panes { self?.showPanel(.chat(chat.id)) } else { self?.open(chat.id) }
      }
    }
    if panes {
      options =
        commands.filter { ["Split with Terminal", "Split with Browser"].contains($0.title) }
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
  override func hitTest(_ point: NSPoint) -> NSView? {
    let p = convert(point, from: superview)
    if let palette, palette.frame.contains(p) { return super.hitTest(point) }
    for handle in [divider, split] where !handle.isHidden && handle.frame.contains(p) {
      return handle
    }
    return super.hitTest(point)
  }
  func hidePalette() {
    palette?.removeFromSuperview()
    palette = nil
    window?.makeFirstResponder(primary?.editor)
  }
  override func layout() {
    super.layout()
    let w = bounds.width
    let h = bounds.height
    let dual = secondary != nil
    let sw: CGFloat =
      tabs.sidebar && w >= (dual ? 956 : 620) ? min(tabs.sideWidth, w - (dual ? 754 : 420)) : 0
    rail.isHidden = sw == 0
    divider.isHidden = sw == 0
    put(rail, 0, 0, sw, h)
    rail.put(title, 17, 10, 120, 24)
    rail.put(search, sw - 40, 7, 30, 30)
    rail.put(sidebar, 0, 45, sw, h - 88)
    rail.put(settings, 10, h - 38, 30, 30)
    rail.put(status, 46, h - 33, sw - 56, 22)
    put(divider, sw - 3, 0, 6, h)
    let room = w - sw
    put(bar, sw + 4, 3, room - 46, 36)
    put(newTab, w - 40, 5, 32, 30)
    tabWidth = max(135, min(260, floor((room - 46) / CGFloat(max(1, tabs.ids.count)))))
    strip.frame = NSRect(
      x: 0, y: 0, width: max(room - 46, tabWidth * CGFloat(tabs.ids.count)), height: 36)
    for (i, cell) in strip.subviews.enumerated() {
      cell.frame = NSRect(x: CGFloat(i) * tabWidth, y: 0, width: tabWidth - 2, height: 36)
      cell.put(cell.subviews[0], 10, 3, tabWidth - 40, 30)
      cell.put(cell.subviews[1], tabWidth - 30, 6, 24, 24)
      if tabs.ids[i] == tabs.active { cell.scrollToVisible(cell.bounds) }
    }
    let vertical = room >= 750
    let extent = vertical ? room : h - 40
    let minimum: CGFloat = vertical ? 370 : 224
    let first = dual ? max(minimum, min(extent - minimum, floor(extent * tabs.fraction))) : extent
    if let primary { put(primary, sw, 40, vertical ? first : room, vertical ? h - 40 : first) }
    split.isHidden = !dual
    if let side = secondary {
      let x = vertical ? sw + first : sw
      let y: CGFloat = vertical ? 40 : 40 + first
      put(header, x, y, w - x, 34)
      put(side, x, y + 34, w - x, h - y - 34)
      header.put(header.subviews[0], 14, 6, w - x - 84, 22)
      header.put(header.subviews[1], w - x - 66, 3, 28, 28)
      header.put(header.subviews[2], w - x - 34, 3, 28, 28)
      if split.vertical != vertical {
        split.vertical = vertical
        split.needsDisplay = true
        window?.invalidateCursorRects(for: split)
      }
      put(
        split, vertical ? x - 3 : x, vertical ? y : y - 3, vertical ? 6 : room,
        vertical ? h - 40 : 6)
    }
    if let palette {
      let pw = min(w - 50, 530)
      put(palette, (w - pw) / 2, 60, pw, min(390, h - 90))
    }
  }
}
