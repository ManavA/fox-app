import AppKit
import FoxKit
import FoxTerm

extension NSColor {
  var terminalRGB: UInt32 {
    let rgb = usingColorSpace(.sRGB) ?? self
    return UInt32((rgb.redComponent * 255).rounded()) << 16
      | UInt32((rgb.greenComponent * 255).rounded()) << 8
      | UInt32((rgb.blueComponent * 255).rounded())
  }
}

final class PaneView: Surface, NSSearchFieldDelegate {
  static let headerHeight: CGFloat = 30
  static let textInset: CGFloat = 28
  let header = PaneHeader()
  private let kind = NSImageView()
  private let edge = DragDecoration()
  weak var workspace: Workspace?
  var pane: Pane?
  var browserTitle: String? {
    guard let browser = content as? Browser else { return nil }
    return browser.page?.title.flatMap { $0.isEmpty ? nil : $0 } ?? browser.page?.url?.host
  }
  var titleChanged: (() -> Void)?
  var terminalStopped: Bool { stopped }
  var focused = false {
    didSet { if focused != oldValue { updateChrome(); needsLayout = true } }
  }
  var hovered = false {
    didSet { if hovered != oldValue { updateChrome(); needsLayout = true } }
  }
  private func updateChrome() {
    guard let palette else { return }
    header.paint(focused ? palette.panel : palette.sidebar)
    label.textColor = focused ? palette.text : palette.muted
    edge.layer?.backgroundColor = palette.paneFocusInk(
      terminalBackground: (content as? TerminalView)?.theme.background).cgColor
    edge.isHidden = chatHeaderHidden || standalone || !focused
    close.alphaValue = focused || hovered ? 1 : 0.68
    zoom.alphaValue = close.alphaValue
    tools.alphaValue = finding || focused || hovered ? 1 : 0.68
    #if !FOX_STORE
      terminalMenu?.alphaValue = close.alphaValue
    #endif
  }
  private let folderLabel = NSTextField(labelWithString: "")
  private let find = NSSearchField()
  private let findStatus = NSTextField(labelWithString: "")
  private let dropBanner = Surface()
  private let dropLabel = NSTextField(labelWithString: "")
  private let dropProgress = NSProgressIndicator()
  private var dropAction: ActionButton?
  private var copyDroppedPath: ActionButton?
  private var gridConflict = false
  private lazy var useMySize = palette?.button("Use my size") { [weak self] in
    (self?.content as? TerminalView)?.useMySize(nil)
  }
  private weak var renameField: WorkspaceNameField?
  private let tools = Surface()
  #if !FOX_STORE
    var terminalMenu: ActionButton?
  #endif
  private let hints = NSTextField(wrappingLabelWithString: "")
  private(set) var finding = false
  private var prefix = false
  private var copying = false
  private var stopped = false
  private var palette: Style?
  var folder = ""
  var program = "Shell"
  func terminalTitle(_ name: String, stopped: Bool = false) {
    let changed = name != program || self.stopped != stopped
    program = name
    self.stopped = stopped
    label.stringValue = name
    folderLabel.stringValue = folder
    folderLabel.toolTip = folder
    needsLayout = true
    if changed { titleChanged?() }
  }
  func configure(_ s: Style, _ prefs: Preferences) {
    palette = s
    if let browser = content as? Browser { browser.apply(s) }
    if let panel = content as? Inspector { panel.apply(s) }
    label.font = s.font(-2, .semibold)
    label.lineBreakMode = .byTruncatingMiddle
    folderLabel.font = s.font(-3)
    folderLabel.textColor = s.muted
    folderLabel.lineBreakMode = .byTruncatingMiddle
    for b in [close, zoom] {
      b.contentTintColor = s.muted
      b.setInteraction(hover: s.hover, pressed: s.pressed)
    }
    kind.image = pane.flatMap {
      NSImage(systemSymbolName: $0.symbol, accessibilityDescription: nil)
    }?
    .withSymbolConfiguration(.init(pointSize: 11, weight: .medium))
    kind.contentTintColor = s.muted
    guard let term = content as? TerminalView else {
      updateChrome()
      return
    }
    #if FOX_STORE
      term.theme = s.terminalTheme
    #else
      let base = (prefs.terminalColors ?? .matchTheme).theme(s)
      term.theme = prefs.importedTerminalLook?.apply(to: base) ?? base
      term.alternatePrefix = prefs.terminalPrefixSpace == true
      terminalMenu?.contentTintColor = s.muted
    #endif
    updateChrome()
    term.prefixEnabled = prefs.terminalPrefix == true
    term.optionAsMeta = prefs.optionMeta == true
    term.setTypography(family: prefs.terminalFont ?? "Menlo", size: prefs.terminalFontSize ?? 14)
    paint(NSColor(rgb: Int(term.theme.background)))
    hints.font = s.font(-3, .medium, mono: true)
    hints.textColor = s.accent
    hints.paint(s.panel, 6)
    hints.alignment = .center
    find.delegate = self
    find.placeholderString = "Find in terminal"
    find.setAccessibilityLabel("Find in terminal")
    findStatus.font = s.font(-3)
    findStatus.textColor = s.muted
    dropLabel.textColor = s.text
    dropLabel.font = s.font(-2)
    dropLabel.lineBreakMode = .byTruncatingTail
    dropBanner.paint(s.panel, 6, s.line)
    term.onFindStatus = { [weak self] selected, total in
      guard let self else { return }
      findStatus.stringValue = find.stringValue.isEmpty ? "" : total == 0 ? "No results" : "\(selected) of \(total)"
      for index in [1, 2] { (tools.subviews[index] as? ActionButton)?.isEnabled = total > 0 }
    }
    term.onGridConflict = { [weak self] conflict in self?.gridConflict = conflict; self?.needsLayout = true }
    term.onDropStatus = { [weak self, weak term] status, running, path in
      guard let self, let palette else { return }
      dropBanner.isHidden = status == nil
      dropLabel.stringValue = status ?? ""
      let action = palette.button(running ? "Cancel" : "Close") { [weak self, weak term] in
        if running { term?.cancelFileDrop() } else { self?.dropBanner.isHidden = true }
      }
      let copy = path.map { path in
        palette.button("Copy path") {
          NSPasteboard.general.clearContents()
          NSPasteboard.general.setString(path, forType: .string)
        }
      }
      dropAction = status == "Drop to insert the path" ? nil : action
      copyDroppedPath = copy
      dropProgress.style = .spinning
      dropProgress.controlSize = .small
      dropProgress.isHidden = !running
      if running { dropProgress.startAnimation(nil) } else { dropProgress.stopAnimation(nil) }
      dropBanner.subviews = [dropLabel, dropProgress] + [dropAction, copy].compactMap { $0 }
      needsLayout = true
    }
    tools.subviews = [
      s.button("Find in terminal", "magnifyingglass") { [weak self] in self?.search(true) },
      s.button("Previous match", "chevron.up") { [weak term] in term?.findNext() },
      s.button("Next match", "chevron.down") { [weak term] in term?.findNext(older: false) },
      s.button("Close search", "xmark.circle") { [weak self] in self?.search(false) },
    ]
    for index in [1, 2] { (tools.subviews[index] as? ActionButton)?.isEnabled = false }
    term.modeChanged = { [weak self] prefix, copy in
      self?.prefix = prefix
      self?.copying = copy
      self?.needsLayout = true
    }
    terminalTitle(program, stopped: stopped)
    needsLayout = true
  }
  func renameTerminal() {
    guard let pane, let workspace, let id = workspace.tabs.active,
      pane.terminalRef != nil, workspace.allowsWorkspaceOperation("terminal:operate"),
      renameField?.superview == nil
    else { return }
    let field = WorkspaceNameField(workspace.paneTitle(pane), label: "Terminal name",
      style: workspace.s, returnFocus: responder) { [weak workspace] name in
      workspace?.renameTab(id, pane: pane, to: name)
    }
    renameField = field
    header.addSubview(field)
    needsLayout = true
    layoutSubtreeIfNeeded()
    field.begin()
  }

  func search(_ enabled: Bool) {
    guard let term = content as? TerminalView else { return }
    finding = enabled
    updateChrome()
    if !enabled {
      find.stringValue = ""
      term.searchText = ""
    }
    needsLayout = true
    layoutSubtreeIfNeeded()
    window?.makeFirstResponder(enabled ? find as NSView : term)
    if enabled { find.selectText(nil) }
  }
  func controlTextDidChange(_ obj: Notification) {
    (content as? TerminalView)?.searchText = find.stringValue
  }
  func control(_ control: NSControl, textView: NSTextView, doCommandBy selector: Selector) -> Bool {
    if selector == #selector(cancelOperation(_:)) {
      search(false)
      return true
    }
    if selector == #selector(insertNewline(_:)) {
      (content as? TerminalView)?.findNext(
        older: NSApp.currentEvent?.modifierFlags.contains(.shift) != true)
      return true
    }
    return false
  }
  override func updateTrackingAreas() {
    super.updateTrackingAreas()
    for area in trackingAreas where area.owner === self { removeTrackingArea(area) }
    addTrackingArea(
      NSTrackingArea(
        rect: .zero, options: [.activeInKeyWindow, .mouseEnteredAndExited, .inVisibleRect],
        owner: self))
  }
  override func mouseEntered(with event: NSEvent) { hovered = true; needsLayout = true }
  override func mouseExited(with event: NSEvent) { hovered = false; needsLayout = true }

  func name(_ title: String, folder: String) {
    label.stringValue = title
    self.folder = folder
    folderLabel.stringValue = folder
    folderLabel.toolTip = folder
    header.setAccessibilityLabel(folder.isEmpty ? title : "\(title), \(folder)")
    needsLayout = true
  }
  let content: NSView
  let label: NSTextField
  let close, zoom: ActionButton
  var standalone = false
  var docked = false
  var chatHeaderHidden = false
  init(_ view: NSView, _ name: String, _ style: Style) {
    content = view
    label = style.label(name, -2, nil, .medium)
    close = style.button("Close pane", "xmark") {}
    zoom = style.button("Zoom pane", "arrow.up.left.and.arrow.down.right") {}
    super.init(frame: .zero)
    paint(style.sidebar)
    header.host = self
    header.subviews = [kind, label, folderLabel, zoom, close]
    edge.wantsLayer = true
    dropBanner.isHidden = true
    subviews = [content, header, edge, dropBanner]
  }
  required init?(coder: NSCoder) { fatalError() }
  var responder: NSView {
    (content as? Conversation)?.editor as NSView? ?? (content as? Browser)?.address as NSView?
      ?? content
  }
  override func layout() {
    super.layout()
    let w = bounds.width
    let terminal = content is TerminalView
    header.isHidden = chatHeaderHidden || content is Inspector || (standalone && !finding && renameField?.superview == nil)
    edge.isHidden = chatHeaderHidden || standalone || !focused
    let start: CGFloat = header.isHidden ? 0 : Self.headerHeight
    put(header, 0, 0, w, Self.headerHeight)
    put(edge, 0, 0, w, 2)
    let compact = w < 180
    let trailing: CGFloat = compact ? 29 : terminal ? 108 : 57
    let showsTerminalTools = !docked || hovered || finding
    let rightInset = terminal && !showsTerminalTools ? 12 : trailing
    let available = max(0, w - Self.textInset - rightInset)
    let titleWidth = min(
      ceil(label.intrinsicContentSize.width) + 6,
      folder.isEmpty ? available : max(available * 0.65, available - 120))
    let hideTitle = terminal && finding
    kind.isHidden = hideTitle
    label.isHidden = hideTitle
    folderLabel.isHidden = hideTitle || folder.isEmpty
    header.put(kind, 10, 8, 13, 13)
    let titleHeight = ceil(label.fittingSize.height)
    let y = floor((Self.headerHeight - titleHeight) / 2)
    header.put(label, Self.textInset, y, titleWidth, titleHeight)
    if let renameField, renameField.superview === header { header.put(renameField, Self.textInset, 3, min(180, available), 24) }
    let folderBaseline =
      y + label.firstBaselineOffsetFromTop - folderLabel.firstBaselineOffsetFromTop
    header.put(
      folderLabel, Self.textInset + titleWidth + 6, folderBaseline,
      available - titleWidth - 6, ceil(folderLabel.fittingSize.height))
    header.put(close, w - 29, 2, 26, 26)
    header.put(zoom, w - 55, 2, 26, 26)
    close.isHidden = standalone || (terminal && !showsTerminalTools)
    zoom.isHidden = standalone || compact || (terminal && docked)
    guard terminal else {
      put(content, 0, start, w, bounds.height - start)
      return
    }
    #if !FOX_STORE
      if let terminalMenu {
        terminalMenu.isHidden = finding || compact || !showsTerminalTools
        header.put(terminalMenu, w - 108, 2, 26, 26)
      }
    #endif
    tools.isHidden = !showsTerminalTools || (compact && !finding)
    let actionsWidth: CGFloat = standalone ? 0 : compact ? 28 : 54
    header.put(tools, w - actionsWidth - (finding ? 81 : 27), 2, finding ? 81 : 27, 26)
    for (i, b) in tools.subviews.enumerated() {
      b.isHidden = (i == 0) == finding
      tools.put(b, CGFloat(max(0, i - 1) * 26), 0, 26, 26)
    }
    find.isHidden = !finding
    let countWidth: CGFloat = 67
    header.put(find, 8, 3, max(0, w - 8 - 83 - actionsWidth - countWidth), 24)
    findStatus.isHidden = !finding
    header.put(findStatus, w - 83 - actionsWidth - countWidth, 6, countWidth, 18)
    put(content, 10, start + 6, max(0, w - 20), max(0, bounds.height - start - 12))
    if let useMySize {
      useMySize.isHidden = !gridConflict || (!focused && !hovered) || copying || finding
      put(useMySize, max(0, w - 102), start + 4, 94, 25)
    }
    if !dropBanner.isHidden {
      let width = max(0, w - 16)
      put(dropBanner, 8, max(start, bounds.height - 38), width, 30)
      dropBanner.put(dropLabel, 8, 6, max(0, width - (copyDroppedPath == nil ? 94 : 156)), 18)
      dropBanner.put(dropProgress, width - 88, 6, 18, 18)
      if let dropAction { dropBanner.put(dropAction, width - 62, 2, 58, 26) }
      if let copyDroppedPath { dropBanner.put(copyDroppedPath, width - 146, 2, 82, 26) }
    }
    hints.isHidden = !prefix && (!copying || finding)
    if !hints.isHidden {
      hints.stringValue =
        prefix
        ? "C tab, % right, \" down, Z zoom, X close\nN/P cycle, 1–9 tab, [ copy, / find, ⌃B send"
        : "Copy mode (↑↓ move, V select, Y copy, Esc exit)"
      #if !FOX_STORE
        if prefix, (content as? TerminalView)?.alternatePrefix == true {
          hints.stringValue = hints.stringValue.replacingOccurrences(
            of: "⌃B send", with: "⌃Space send")
        }
      #endif
      let height =
        ceil(
          hints.cell!.cellSize(forBounds: NSRect(x: 0, y: 0, width: max(30, w - 24), height: 200))
            .height) + 6
      put(hints, Self.textInset, start, w - Self.textInset - 12, height)
    }
  }
}

final class PaneHeader: Surface {
  weak var host: PaneView?
  override var mouseDownCanMoveWindow: Bool { false }
  override func hitTest(_ point: NSPoint) -> NSView? {
    guard let view = super.hitTest(point), !isHidden else { return nil }
    if view is NSControl, !(view is NSTextField) || (view as? NSTextField)?.isEditable == true {
      return view
    }
    return self
  }
  override func menu(for event: NSEvent) -> NSMenu? {
    guard let host, let pane = host.pane, pane.terminalRef != nil, let workspace = host.workspace else {
      return nil
    }
    let menu = NSMenu()
    let allowed = workspace.allowsWorkspaceOperation("terminal:operate")
    menu.chatAction("Rename", enabled: allowed) { [weak host] in host?.renameTerminal() }
    menu.chatAction("Close Terminal", enabled: allowed) { [weak workspace] in workspace?.requestPaneClose(pane) }
    return menu
  }

  override func mouseDown(with event: NSEvent) {
    guard let host, let workspace = host.workspace, let pane = host.pane,
      let id = workspace.tabs.active
    else { return }
    workspace.focus(pane, markRead: pane != workspace.selected)
    workspace.beginDrag(tab: id, pane: pane, at: event.locationInWindow)
  }
  override func mouseDragged(with event: NSEvent) {
    host?.workspace?.trackDrag(at: event.locationInWindow)
  }
  override func mouseUp(with event: NSEvent) {
    host?.workspace?.endDrag(at: event.locationInWindow)
  }
}

extension Workspace {
  var leaves: [Pane] { tabs.layout?.leaves ?? [] }
  var selected: Pane? { tabs.active.flatMap { tabs.focused(in: $0) } }
  var terminal: TerminalView? { window?.firstResponder as? TerminalView }
  var focused: Conversation? { selected.flatMap { panes[$0]?.content as? Conversation } }
  var primary: Conversation? {
    leaves.lazy.compactMap { self.panes[$0]?.content as? Conversation }.first
  }
  var secondary: NSView? { leaves.dropFirst().first.flatMap { panes[$0]?.content } }
  var current: Chat? {
    guard case .chat(let id) = tabs.active.flatMap(tabSubject) else { return nil }
    return shell.chats.first { $0.id == id }
  }
  var contextChat: Chat? {
    current
      ?? leaves.lazy.compactMap { leaf in
        self.shell.chats.first { $0.id == leaf.chatID }
      }.first
  }

  func updateSidebar() {
    let chats = Set(
      leaves.compactMap { pane -> String? in
        if case .chat(let id) = pane { return id }
        return nil
      })
    sidebar.providers = Dictionary(providers.map { ($0.instanceId, $0) }, uniquingKeysWith: { first, _ in first })
    sidebar.visibleChats = chats
    sidebar.projectOrder = orderedSettingsProjects.map(\.id)
    sidebar.update(shell, current?.id)
  }

  func focus(_ pane: Pane?, takingResponder: Bool = true, markRead: Bool = true) {
    guard let id = tabs.active, let pane, let host = panes[pane] else { return }
    let changedSelection = pane != selected
    tabs.remember(pane, in: id)
    if zoomedTerminalTab == id { needsLayout = true }
    if zoomed != nil {
      zoomed = pane
      needsLayout = true
    }
    for (key, view) in panes { view.focused = key == pane }
    if changedSelection {
      needsLayout = true
      updateSidebar()
      rebuildStrip()
      changed?()
    }
    if markRead, case .chat(let chat) = pane, live && connected,
      shell.chats.first(where: { $0.id == chat })?.unread == true,
      unreadSubmitted.insert(chat).inserted
    {
      Task {
        do {
          try await server.send(.markRead(chat, true))
        } catch {
          unreadSubmitted.remove(chat)
          report(error.localizedDescription)
        }
      }
    }
    if takingResponder {
      layoutSubtreeIfNeeded()
      window?.makeFirstResponder(host.responder)
    }
    if window?.isKeyWindow == true { owner?.root.attention.frontChanged() }
  }
  func cycle(_ step: Int) {
    guard let target = selected, let i = leaves.firstIndex(of: target) else { return }
    focus(leaves[(i + step + leaves.count) % leaves.count])
  }
  func toggleZoom(_ key: Pane?) {
    guard leaves.count > 1 else { return }
    zoomed = zoomed == nil ? key : nil
    needsLayout = true
    focus(key)
  }
  func toggleTerminalDrawer() {
    guard let chat = contextChat, !openingDrawer else { return }
    if let pane = drawerPanes[chat.id] {
      if leaves.contains(pane) {
        closePane(pane)
      } else {
        showPanel(pane, down: true)
      }
      return
    }
    addTerminal(down: true, drawer: true)
  }

  func addTerminal(tab: Bool = false, down: Bool = false, agent: NativeAgent? = nil, drawer: Bool = false) {
    if !drawer, agent == nil, let source = selected, source.terminalRef != nil {
      if tab, let project = workspaceLaunchProject {
        launchWorkspaceTerminal(project, kind: "terminal", agent: nil, model: nil)
      } else if !tab {
        splitWorkspaceTerminal(source: source, down: down)
      }
      return
    }
    guard allowsWorkspaceOperation("terminal:operate"),
      let folder = workspaceLaunchProject,
      let chat = (focused ?? primary)?.id ?? contextChat?.id
    else { return }
    let openInTab = tab
    guard openInTab || leaves.count < 4 else {
      report("Close a pane before adding another.")
      return
    }
    let ref =
      agent.map { TerminalRef(chatID: chat, agent: $0) }
      ?? TerminalRef(chatID: chat, terminalID: UUID().uuidString)
    let origin = tabs.active
    let mount = { [weak self] in
      guard let self else { return }
      let pane = Pane.terminal(chat, ref.terminalID)
      if drawer { self.drawerPanes[chat] = pane; self.openingDrawer = false }
      if !openInTab && self.tabs.active == origin && self.leaves.count < 4 {
        self.showPanel(pane, down: down)
      } else {
        self.tabs.insert(.pane(pane))
        self.zoomed = nil
        self.displayTab()
        self.focus(pane)
      }
    }
    if live {
      if drawer { openingDrawer = true }
      Task {
        defer { if drawer { openingDrawer = false } }
        let path: String
        if let newChat = drafts[chat]?.newChat {
          path = newChat.worktreePath ?? folder.path
        } else if let remote = server as? RemoteServer {
          guard let directory = await remote.directory(chat) else {
            report("Checkout unavailable.")
            return
          }
          path = directory
        } else {
          path = folder.path
        }
        do {
          try await server.send(.openTerminal(ref, cwd: path, size: .init(cols: 90, rows: 28)))
          mount()
        } catch { report(error.localizedDescription) }
      }
    } else {
      mount()
    }
  }
  @discardableResult
  func showBrowser() -> Browser? {
    guard let tab = tabs.active else { return nil }
    let browser = leaves.first(where: \.isBrowser) ?? browserPreviews[tab] ?? .browser(UUID())
    browserPreviews[tab] = browser
    let anchor = tabSubject(tab).flatMap { leaves.contains($0) ? $0 : nil }
    showPanel(browser, beside: anchor)
    return panes[browser]?.content as? Browser
  }

  func showPanel(_ value: Pane?, down: Bool = false, beside anchor: Pane? = nil) {
    guard let id = tabs.active, let tree = tabs.layout, let target = anchor ?? selected else { return }
    guard let value else {
      requestPaneClose(target)
      return
    }
    if let existing = tabs.containing(value) {
      if existing == tabs.active {
        focus(value)
      } else {
        tabs.remember(value, in: existing)
        selectTab(existing)
      }
      return
    }
    if value.dockSurface != nil || value.isBrowser,
      let beside = workspaceBesideSurface
    {
      tabs.replace(id, with: tree.replacing(beside, with: .pane(value)))
      tabs.remember(value, in: id)
      zoomed = nil
      displayTab()
      focus(value)
      return
    }
    guard leaves.count < 4 else {
      report("Close a pane before adding another.")
      return
    }
    let room = panes[target]?.bounds.size ?? .zero
    let vertical = value.dockSurface == nil && (down || (room.width < 460 && room.height >= 320))
    var updated = tree.adding(value, beside: target, down: vertical)
    #if !FOX_STORE
      if case .terminal = value, !vertical, room.width > 0,
        case .split(let divider, _, _, _, _) = updated, tree.leaves.count == 1
      {
        let initial = Self.terminalPanelWidth(
          window: bounds.width, room: room.width,
          proposed: room.width / 2)
        if initial > 0 { updated = updated.resized(divider, 1 - initial / room.width) }
      }
    #endif
    tabs.replace(id, with: updated)
    tabs.remember(value, in: id)
    zoomed = nil
    displayTab()
    focus(value)
  }
  func closePane(_ value: Pane) {
    guard let id = tabs.active, let tree = tabs.layout else { return }
    guard let next = tree.removing(value) else {
      close(id)
      return
    }
    zoomed = nil
    tabs.replace(id, with: next)
    displayTab()
    focus(selected)
  }
  private func closeExitedTerminal(_ pane: Pane) {
    guard let ref = pane.terminalRef, let tab = tabs.containing(pane), let layout = tabs.layouts[tab] else { return }
    if tab == tabs.active {
      closePane(pane)
    } else if let tree = layout.removing(pane) {
      tabs.replace(tab, with: tree)
      displayTab()
    } else {
      close(tab)
    }
    drawerPanes = drawerPanes.filter { $0.value != pane }
    if allowsWorkspaceOperation("terminal:operate") { dispatch(.closeTerminal(ref)) }
  }

  func makePane(_ key: Pane) -> PaneView {
    let host: PaneView
    switch key {
    case .chat(let id):
      host = PaneView(conversation(id), "Chat", s)
    case .dock(let surface, _):
      let content: NSView = mountedInspector(key, surface: surface) ?? s.label("Connect to open this pane.")
      host = PaneView(content, surface.rawValue, s)
    case .web, .browser:
      let browser = Browser(s)
      host = PaneView(browser, "Browser", s)
    case .terminal(let chat, let id):
      if let failure = tabs.terminalLaunchFailures[key] {
        host = PaneView(TerminalLaunchPanel(s, message: failure.message, stopped: failure.stopped == true,
          retry: { [weak self] in self?.retryTerminalLaunch(key) },
          openChat: { [weak self] in self?.openFailedTerminalAsChat(key) }), "Terminal", s)
        break
      }
      let view = TerminalView(frame: NSRect(x: 0, y: 0, width: 580, height: 360))
      host = PaneView(view, "Terminal", s)
      let project = shell.chats.first { $0.id == chat }?.projectID
      let metadata = terminals.first { $0.threadId == chat && $0.terminalId == id }
      host.folder =
        metadata.map { ($0.cwd as NSString).lastPathComponent } ?? shell.projects.first {
          $0.id == project
        }?.name ?? ""
      let program = TerminalRef(chatID: chat, terminalID: id).agent?.rawValue.capitalized ?? "Shell"
      host.program = program
      #if !FOX_STORE
        let menu = s.button("Terminal actions", "ellipsis.circle") {}
        menu.run = { [weak host, weak menu] in
          guard let host, let menu else { return }
          host.workspace?.showTerminalActions(host, key: key, anchor: menu)
        }
        host.terminalMenu = menu
      #endif
      view.onTitle = { [weak host] title in
        host?.terminalTitle(title == id || title.isEmpty ? program : title)
      }
      view.onError = { [weak host] error in
        host?.terminalTitle(error.localizedDescription, stopped: true)
        host?.workspace?.offerTerminalRecovery(key, message: error.localizedDescription)
      }
      view.onExit = { [weak host] code in
        host?.terminalTitle(code == 0 ? "Terminal closed" : "Process exited (\(code))", stopped: true)
        if key.terminalRef?.agent == nil { host?.workspace?.closeExitedTerminal(key) }
        else { host?.workspace?.offerTerminalRecovery(key, message: "Process exited (\(code))") }
      }
      if let remote = server as? RemoteServer {
        view.resolveDroppedURL = { url in try await remote.uploadTerminalFile(url, threadID: chat) }
      }
      view.prefixAction = { [weak host] keyName in
        guard let self = host?.workspace, self.selected == key else { return }
        switch keyName.lowercased() {
        case "c": self.showWorkspaceLaunchMenu()
        case "%", "s": self.splitWorkspaceTerminal(source: key, down: false)
        case "\"": self.splitWorkspaceTerminal(source: key, down: true)
        case "z": self.toggleZoom(key)
        case "x": self.requestPaneClose(key)
        case "n": self.cycleTab(1)
        case "p": self.cycleTab(-1)
        case "/": host?.search(true)
        default:
          if let number = Int(keyName) { self.selectTabNumber(number) }
        }
      }
      if live {
        view.connect(server.terminal(.init(chatID: chat, terminalID: id), size: view.terminalSize))
      }
    }
    bindPane(host, to: key)
    return host
  }

  func addTerminalContext(_ text: String, lines: ClosedRange<Int>, from pane: Pane) {
    guard let ref = pane.terminalRef, !text.isEmpty,
      drafts[ref.chatID]?.newChat != nil || shell.chats.contains(where: { $0.id == ref.chatID })
    else { return }
    let label = paneTitle(pane)
    open(ref.chatID)
    let currentWorkspace = ([owner?.root].compactMap { $0 } + (owner?.root.children ?? []))
      .map(\.workspace).first { $0.focused?.id == ref.chatID } ?? self
    guard let chat = currentWorkspace.focused, chat.id == ref.chatID else { return }
    let context = TerminalMessageContext.Record(terminalID: ref.terminalID, title: label, lines: lines, text: text)
    guard !context.text.isEmpty else { return }
    if chat.append([Attachment(name: context.label, terminalContext: context)]) { currentWorkspace.changed?() }
  }

  func bindPane(_ host: PaneView, to key: Pane) {
    if let chat = host.content as? Conversation { bindConversation(chat) }
    if let terminal = host.content as? TerminalView {
      terminal.shouldConfirmPaste = { [weak host] in host?.workspace?.tabs.confirmTerminalPaste ?? true }
      terminal.canWrite = { [weak host] in
        guard let host, !host.terminalStopped else { return false }
        return host.workspace?.allowsWorkspaceOperation("terminal:operate") == true
      }
      terminal.onAddToChat = { [weak host] text, lines in
        host?.workspace?.addTerminalContext(text, lines: lines, from: key)
      }
    }
    if let browser = host.content as? Browser {
      browser.titleChanged = { [weak host] in
        guard let host, let workspace = host.workspace else { return }
        host.name(
          workspace.paneTitle(key), folder: (host.content as? Browser)?.page?.url?.host ?? "")
        host.titleChanged?()
      }
      #if !FOX_STORE
        browser.sendToAgent = { [weak host] text in
          guard let self = host?.workspace, let chat = self.focused ?? self.primary else {
            host?.workspace?.report("Open a chat beside the preview to send this context.")
            return
          }
          let merged = [chat.draft.text, text].filter { !$0.isEmpty }.joined(separator: "\n\n")
          chat.draft.text = merged
          chat.editor.setPrompt(merged, style: chat.s)
          chat.refresh()
          self.focus(.chat(chat.id))
          self.report("Preview added to the draft. Review it before sending.")
        }
      #endif
    }
    host.workspace = self
    host.pane = key
    host.configure(s, p)
    if key.terminalRef != nil, !host.terminalStopped {
      host.name(paneTitle(key), folder: host.folder)
    }
    host.titleChanged = { [weak host] in
      host?.workspace?.rebuildStrip()
      host?.workspace?.changed?()
    }
    host.close.run = { [weak host] in host?.workspace?.requestPaneClose(key) }
    host.zoom.run = { [weak host] in host?.workspace?.toggleZoom(key) }
  }
  func displayTab() {
    let wanted = Set(leaves)
    let retained = Set(tabs.layouts.values.flatMap(\.leaves))
      .union(tabs.hiddenTerminalLayouts.values.flatMap(\.leaves))
      .union(tabs.inactiveTerminalGroups.flatMap(\.leaves))
      .union(browserPreviews.values)
    for (key, host) in panes where !wanted.contains(key) {
      if case .chat(let id) = key { sidebar.running[id] = nil }
      host.removeFromSuperview()
      if retained.contains(key) { parked[key] = host }
      panes[key] = nil
    }
    parked = parked.filter { retained.contains($0.key) }
    if let zoomed, !wanted.contains(zoomed) { self.zoomed = nil }
    updateSidebar()
    for key in leaves {
      let host = panes[key] ?? parked.removeValue(forKey: key) ?? makePane(key)
      panes[key] = host
      if let chat = host.content as? Conversation {
        let info = shell.chats.first { $0.id == chat.id }
        host.name(
          paneTitle(key),
          folder: shell.projects.first { $0.id == info?.projectID }?.name ?? "")
        chat.online = connected
        chat.waitingWorkers = shell.chats.filter { $0.parentID == chat.id && $0.needsYou }
        chat.workerApprovals.enabled = connected
        chat.workerApprovals.observe(chat.waitingWorkers, live: live && connected && chat.window != nil)
        chat.activeRunID = info?.activeRunID
        let instance = info?.model?.instanceId ?? ""
        let provider = sidebar.providers[instance]
        chat.transcript.setAgent(
          provider?.title ?? (instance.isEmpty ? "Agent" : instance),
          driver: provider?.driver ?? instance, vendor: provider?.vendor)
        chat.transcript.root = shell.projects.first { $0.id == info?.projectID }?.path
        chat.openAgentSettings = { [weak self, weak chat] in
          guard let self, let owner, let chat else { return }
          if chat.draft.newChat != nil { owner.showAgentOnboarding() }
          else { owner.openSettings(.agents) }
        }
        chat.configureModels(providers, info?.model ?? (chat.draft.newChat != nil
          ? chat.draft.selection ?? defaultModel : nil))
        chat.refresh()
        chat.working = info?.status == .working
        chat.updateResume(info)
        chat.markUnread = { [weak self] in self?.markUnread(key.chatID ?? "") }
      }
      if key.isBrowser {
        let browser = host.content as? Browser
        host.name(paneTitle(key), folder: browser?.page?.url?.host ?? "")
      }
      host.focused = key == selected
      host.standalone = leaves.count == 1 && !host.terminalStopped
      host.chatHeaderHidden = key == primary.map { .chat($0.id) }
        && leaves.contains { $0.terminalRef != nil || $0.dockSurface != nil }
        && leaves.filter { if case .chat = $0 { true } else { false } }.count == 1
      host.needsLayout = true
      if host.superview == nil { canvas.addSubview(host, positioned: .below, relativeTo: nil) }
    }
    rebuildStrip()
    if lastDisplayedTab != tabs.active { revealActiveTab() }
    lastDisplayedTab = tabs.active
    changed?()
  }
  #if !FOX_STORE
    static func terminalPanelWidth(window: CGFloat, room: CGFloat, proposed: CGFloat) -> CGFloat {
      guard window >= 860 else { return 0 }
      let cap = min(480, floor(room * 0.4))
      return min(cap, max(min(260, cap), proposed))
    }
  #endif

  private func rightDock(in trailing: Layout, down: Bool) -> WorkspaceSplitSurface? {
    guard !down else { return nil }
    if trailing.leaves.allSatisfy({ $0.terminalRef != nil }) { return .terminal }
    if case .pane(let pane) = trailing { return pane.dockSurface }
    return nil
  }

  func presentedRatios(_ tree: Layout, in rect: NSRect) -> Layout {
    guard case .split(let id, let down, let ratio, let leading, let trailing) = tree else {
      return tree
    }
    let length = down ? rect.height : rect.width
    let fraction: CGFloat
    if let dock = rightDock(in: trailing, down: down), length > 0 {
      let proposed = tabs.dockWidths[dock.rawValue] ?? (dock == .terminal ? length * (1 - ratio) : 480)
      let width = min(max(0, length - 300), proposed)
      fraction = 1 - width / length
    } else { fraction = ratio }
    let (a, b) = Layout.partition(rect, down: down, ratio: fraction)
    return .split(id, down, fraction, presentedRatios(leading, in: a), presentedRatios(trailing, in: b))
  }

  func sizePanes(_ resize: (Layout) -> Layout) {
    guard let tree = tabs.layout else { return }
    let shown = presentedRatios(tree, in: canvas.bounds)
    let next = resize(shown)
    guard next != shown else { return }
    func saveWidths(_ updated: Layout, _ former: Layout, in rect: NSRect) {
      guard case .split(_, let down, let ratio, let a, let b) = updated,
        case .split(_, _, let oldRatio, let oldA, let oldB) = former else { return }
      let (leading, trailing) = Layout.partition(rect, down: down, ratio: ratio)
      if ratio != oldRatio, let dock = rightDock(in: b, down: down) {
        tabs.dockWidths[dock.rawValue] = trailing.width
      }
      saveWidths(a, oldA, in: leading)
      saveWidths(b, oldB, in: trailing)
    }
    saveWidths(next, shown, in: canvas.bounds)
    arrangePanes(next)
    needsLayout = true
    changed?()
  }

  func layoutPanes() {
    var visible = Set<Pane>()
    var used = Set<UUID>()
    var usedDocks = Set<Pane>()
    func place(_ tree: Layout, _ rect: NSRect, terminalGroup: Bool = false) {
      if !terminalGroup, let first = tree.leaves.first, first.terminalRef != nil,
        tree.leaves.allSatisfy({ $0.terminalRef != nil })
      {
        let dock = terminalDocks[first] ?? TerminalDock(self)
        terminalDocks[first] = dock
        usedDocks.insert(first)
        let room = dock.place(in: rect, terminals: tree.leaves)
        place(tree, room, terminalGroup: true)
        return
      }
      switch tree {
      case .pane(let key):
        if let host = panes[key] {
          visible.insert(key)
          host.docked = terminalGroup
          host.frame = rect
        }
      case .split(let key, let down, let ratio, let a, let b):
        used.insert(key)
        let axisIsDown = down
        let length = down ? rect.height : rect.width
        let rightDock = rightDock(in: b, down: down)
        let (left, right) = Layout.partition(rect, down: down, ratio: ratio)
        place(a, left, terminalGroup: terminalGroup)
        place(b, right, terminalGroup: terminalGroup)
        let d = handles[key] ?? DragHandle()
        handles[key] = d
        d.vertical = !axisIsDown
        d.rule = s.line
        d.accent = s.accent
        d.resize = { [weak self] fraction in
          guard let self, let id = tabs.active, let tree = tabs.layout else { return }
          if let rightDock, let target = b.leaves.first {
            let width = length * (1 - fraction)
            if width < 140 {
              if rightDock == .terminal { toggleWorkspaceSplit(.terminal) }
              else { (panes[target]?.content as? Inspector)?.dismiss() }
              return
            }
            tabs.dockWidths[rightDock.rawValue] = min(max(300, length - 300), max(260, width))
          }
          tabs.replace(id, with: tree.resized(key, fraction))
          needsLayout = true
          changed?()
        }
        d.ratio = ratio
        d.axisOrigin = axisIsDown ? rect.minY : rect.minX
        d.axisLength = length
        canvas.put(
          d, axisIsDown ? rect.minX : right.minX - 3, axisIsDown ? right.minY - 3 : rect.minY,
          axisIsDown ? rect.width : 7, axisIsDown ? 7 : rect.height)
      }
    }
    let hiddenTerminal = tabs.active.map { tabs.hiddenStandaloneTerminals.contains($0) } == true
    revealTerminal.isHidden = !hiddenTerminal
    if hiddenTerminal {
      revealTerminal.imagePosition = .imageLeading
      canvas.put(revealTerminal, max(0, (canvas.bounds.width - 156) / 2),
        max(0, (canvas.bounds.height - 30) / 2), 156, 30)
    }
    let normalTree = zoomed.map(Layout.pane) ?? tabs.layout
    let expanded = zoomedTerminalTab != nil && zoomedTerminalTab == tabs.active
    let terminalTree = selected.flatMap { normalTree?.terminalGroup(containing: $0) }
    let tree = hiddenTerminal ? nil : (expanded ? terminalTree ?? normalTree : normalTree)
    let sized = tree.map { presentedRatios($0, in: canvas.bounds) }
    let shown = sized?.presentation(in: canvas.bounds, focused: selected)
    let collapsed = sized != shown
    switchPane.isHidden = !collapsed
    var room = canvas.bounds
    if collapsed {
      switchPane.title = NativeStrings.text("Switch pane")
      switchPane.contentTintColor = s.text
      switchPane.paint(s.panel, 6, s.line)
      let width = ceil(switchPane.intrinsicContentSize.width) + 20
      canvas.put(switchPane, room.maxX - width - 9, 3, width, 24)
      canvas.addSubview(switchPane, positioned: .above, relativeTo: nil)
      room = room.divided(atDistance: 30, from: .minYEdge).remainder
    }
    if let shown { place(shown, room) }
    for (key, host) in panes { host.isHidden = !visible.contains(key) }
    for (key, dock) in Array(terminalDocks) where !usedDocks.contains(key) {
      dock.remove()
      terminalDocks[key] = nil
    }
    for (key, handle) in Array(handles) where !used.contains(key) {
      handle.removeFromSuperview()
      handles[key] = nil
    }
  }
}
