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
    didSet { if focused != oldValue { updateChrome() } }
  }
  var hovered = false {
    didSet { if hovered != oldValue { updateChrome() } }
  }
  private func updateChrome() {
    guard let palette else { return }
    header.paint(focused ? palette.panel : palette.sidebar)
    label.textColor = focused ? palette.text : palette.muted
    edge.layer?.borderColor = palette.paneFocusInk(
      terminalBackground: (content as? TerminalView)?.theme.background).cgColor
    edge.layer?.borderWidth = focused ? 2 : 0
    edge.isHidden = standalone || !focused
    close.alphaValue = focused || hovered ? 1 : 0.28
    zoom.alphaValue = close.alphaValue
    tools.alphaValue = finding || focused || hovered ? 1 : 0.28
    #if !FOX_STORE
      terminalMenu?.alphaValue = close.alphaValue
    #endif
  }
  private let folderLabel = NSTextField(labelWithString: "")
  private let find = NSSearchField()
  private let tools = Surface()
  #if !FOX_STORE
    var terminalMenu: ActionButton?
  #endif
  private let hints = NSTextField(wrappingLabelWithString: "")
  private(set) var finding = false
  private var prefix = false
  private var prefixHelp: Task<Void, Never>?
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
    let base = prefs.appearanceTerminalTheme(s)
    #if FOX_STORE
      term.theme = base
    #else
      if prefs.terminalThemeID == nil, let imported = prefs.importedTerminalLook {
        term.theme = imported.apply(to: base, ensureReadable: prefs.terminalReadableColors != false)
      } else {
        term.theme = base
      }
      terminalMenu?.contentTintColor = s.muted
    #endif
    updateChrome()
    term.alternatePrefix = prefs.keyboardTerminalPrefix == .controlSpace
    term.prefixEnabled = prefs.keyboardTerminalPrefix != .off
    term.optionAsMeta = prefs.terminalOptionAsAlt == nil && prefs.optionMeta == true
    term.optionAsAlt = prefs.terminalOptionAsAlt ?? "off"
    term.confirmPaste = prefs.confirmTerminalPaste != false
    term.grayscaleFonts = s.fontSmoothing
    term.cursorStyle = prefs.terminalCursorStyle ?? "block"
    term.cursorBlink = prefs.terminalCursorBlink != false
    term.setTypography(family: s.terminalFont().fontName, size: Int(s.terminalSize))
    paint(NSColor(rgb: Int(term.theme.background)))
    hints.font = s.font(-3, .medium, mono: true)
    hints.textColor = s.accent
    hints.paint(s.panel, 6)
    hints.alignment = .center
    find.delegate = self
    find.placeholderString = "Find in history"
    find.setAccessibilityLabel("Find in terminal history")
    tools.subviews = [
      s.button("Find in history", "magnifyingglass") { [weak self] in self?.search(true) },
      s.button("Previous match", "chevron.up") { [weak term] in term?.findNext() },
      s.button("Next match", "chevron.down") { [weak term] in term?.findNext(older: false) },
      s.button("Close search", "xmark.circle") { [weak self] in self?.search(false) },
    ]
    term.modeChanged = { [weak self] prefix, copy in
      guard let self else { return }
      prefixHelp?.cancel()
      self.prefix = false
      copying = copy
      needsLayout = true
      if prefix {
        prefixHelp = Task { [weak self] in
          do { try await Task.sleep(for: .milliseconds(400)) } catch { return }
          self?.prefix = true
          self?.needsLayout = true
        }
      }
    }
    terminalTitle(program, stopped: stopped)
    needsLayout = true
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
  override func mouseEntered(with event: NSEvent) { hovered = true }
  override func mouseExited(with event: NSEvent) { hovered = false }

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
    subviews = [content, header, edge]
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
    header.isHidden = standalone && !finding
    edge.isHidden = standalone || !focused
    let start: CGFloat = header.isHidden ? 0 : Self.headerHeight
    put(header, 0, 0, w, Self.headerHeight)
    put(edge, 0, 0, w, bounds.height)
    let compact = w < 180
    let trailing: CGFloat = compact ? 29 : terminal ? 108 : 57
    let available = max(0, w - Self.textInset - trailing)
    let titleWidth = min(
      ceil(label.intrinsicContentSize.width) + 8,
      folder.isEmpty ? available : max(available * 0.65, available - 120))
    let hideTitle = terminal && finding
    kind.isHidden = hideTitle
    label.isHidden = hideTitle
    folderLabel.isHidden = hideTitle || folder.isEmpty
    header.put(kind, 10, 8, 13, 13)
    let titleHeight = ceil(label.fittingSize.height)
    let y = floor((Self.headerHeight - titleHeight) / 2)
    header.put(label, Self.textInset, y, titleWidth, titleHeight)
    let folderBaseline =
      y + label.firstBaselineOffsetFromTop - folderLabel.firstBaselineOffsetFromTop
    header.put(
      folderLabel, Self.textInset + titleWidth + 6, folderBaseline,
      available - titleWidth - 6, ceil(folderLabel.fittingSize.height))
    header.put(close, w - 29, 2, 26, 26)
    header.put(zoom, w - 55, 2, 26, 26)
    close.isHidden = standalone
    zoom.isHidden = standalone || compact
    guard terminal else {
      put(content, 0, start, w, bounds.height - start)
      return
    }
    #if !FOX_STORE
      if let terminalMenu {
        terminalMenu.isHidden = finding || compact
        header.put(terminalMenu, w - 108, 2, 26, 26)
      }
    #endif
    tools.isHidden = compact && !finding
    let actionsWidth: CGFloat = standalone ? 0 : compact ? 28 : 54
    header.put(tools, w - actionsWidth - (finding ? 81 : 27), 2, finding ? 81 : 27, 26)
    for (i, b) in tools.subviews.enumerated() {
      b.isHidden = (i == 0) == finding
      tools.put(b, CGFloat(max(0, i - 1) * 26), 0, 26, 26)
    }
    find.isHidden = !finding
    header.put(find, Self.textInset, 3, w - Self.textInset - 83 - actionsWidth, 24)
    put(content, Self.textInset, start + 8, w - Self.textInset - 10, bounds.height - start - 16)
    hints.isHidden = !prefix && (!copying || finding)
    if !hints.isHidden {
      hints.stringValue =
        prefix
        ? "C tab, % right, \" down, Z zoom, X close\nN/P cycle, 1–9 tab, [ copy, / find, ⌃B send"
        : "Copy mode (↑↓ move, V select, Y copy, Esc exit)"
      if prefix, (content as? TerminalView)?.alternatePrefix == true {
        hints.stringValue = hints.stringValue.replacingOccurrences(of: "⌃B send", with: "⌃Space send")
      }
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
  var usesWorkspaceTabs: Bool { p.showTabs != false }
  var workspaceLayout: Layout? {
    usesWorkspaceTabs ? tabs.layout : selected.map(Layout.pane)
  }
  var leaves: [Pane] { workspaceLayout?.leaves ?? [] }
  var selected: Pane? {
    let selected = tabs.active.flatMap { tabs.focused(in: $0) }
    guard !usesWorkspaceTabs else { return selected }
    if case .chat = selected { return selected }
    return tabs.layout?.leaves.first(where: \.isConversation)
      ?? selected?.chatID.flatMap { id in shell.chats.contains { $0.id == id } ? .chat(id) : nil }
  }
  var terminal: TerminalView? { window?.firstResponder as? TerminalView }
  var focused: Conversation? { selected.flatMap { panes[$0]?.content as? Conversation } }
  var primary: Conversation? {
    leaves.lazy.compactMap { self.panes[$0]?.content as? Conversation }.first
  }
  var secondary: NSView? { leaves.dropFirst().first.flatMap { panes[$0]?.content } }
  var current: Chat? { shell.chats.first { $0.id == selected?.chatID } }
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
    if !usesWorkspaceTabs {
      if let panel = inspector, panel.classicPane?.content is TerminalView { panel.dismiss() }
      else if let pane = drawerPanes[chat.id] { showClassicPanel(pane, for: chat.id) }
      else { addTerminal(down: true, drawer: true) }
      return
    }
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
    guard connected,
      let chat = contextChat,
      let folder = shell.projects.first(where: { $0.id == chat.projectID })
    else { return }
    #if FOX_STORE
      let openInTab = tab
    #else
      let openInTab = tab || (!down && bounds.width < 860)
    #endif
    guard openInTab || leaves.count < 4 else {
      report("Close a pane before adding another.")
      return
    }
    let ref =
      agent.map { TerminalRef(chatID: chat.id, agent: $0) }
      ?? TerminalRef(chatID: chat.id, terminalID: UUID().uuidString)
    let origin = tabs.active
    let mount = { [weak self] in
      guard let self else { return }
      let pane = Pane.terminal(chat.id, ref.terminalID)
      if drawer || !usesWorkspaceTabs { self.drawerPanes[chat.id] = pane; self.openingDrawer = false }
      if !usesWorkspaceTabs {
        showClassicPanel(pane, for: chat.id)
        return
      }
      #if !FOX_STORE
        let fits = down || self.bounds.width >= 860
      #else
        let fits = true
      #endif
      if !openInTab && fits && self.tabs.active == origin && self.leaves.count < 4 {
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
        if let remote = server as? RemoteServer {
          guard let directory = await remote.directory(chat.id) else {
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
    if !usesWorkspaceTabs, let chat = current?.id {
      if let browser = inspector?.classicPane?.content as? Browser { return browser }
      return showClassicPanel(.browser(UUID()), for: chat)?.content as? Browser
    }
    let browser = leaves.first(where: \.isBrowser) ?? .browser(UUID())
    showPanel(browser)
    return panes[browser]?.content as? Browser
  }

  @discardableResult
  private func showClassicPanel(_ value: Pane, for chat: String) -> PaneView? {
    guard current?.id == chat,
      let panel = inspector(value.isBrowser ? "Browser" : "Terminal", chatID: chat)
    else { return nil }
    let host = makePane(value)
    host.standalone = true
    host.focused = true
    host.close.run = { [weak panel] in panel?.dismiss() }
    panel.classicPane = host
    panel.customContent = host
    if let target = host.content as? TerminalView { window?.makeFirstResponder(target) }
    return host
  }

  func showPanel(_ value: Pane?, down: Bool = false) {
    if !usesWorkspaceTabs {
      switch value {
      case .chat(let id): openSideThread(id)
      case .some(let pane):
        if let chat = current?.id { showClassicPanel(pane, for: chat) }
      case nil: inspector?.dismiss()
      }
      return
    }
    guard let id = tabs.active, let tree = tabs.layout, let target = selected else { return }
    guard let value else {
      closePane(target)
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
    guard leaves.count < 4 else {
      report("Close a pane before adding another.")
      return
    }
    let room = panes[target]?.bounds.size ?? .zero
    let vertical = down || (room.width < 460 && room.height >= 320)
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
    closeTerminals(in: [value]) { [weak self] in self?.removePane(value) }
  }

  private func removePane(_ value: Pane) {
    guard let id = tabs.active, let tree = tabs.layout else { return }
    guard let next = tree.removing(value) else {
      removeTabs([id])
      return
    }
    zoomed = nil
    tabs.replace(id, with: next)
    displayTab()
    focus(selected)
  }
  func makePane(_ key: Pane) -> PaneView {
    let host: PaneView
    switch key {
    case .chat(let id):
      host = PaneView(conversation(id), "Chat", s)
    case .web, .browser:
      let browser = Browser(s)
      #if FOX_STORE
        browser.allowsChatPreview = p.pinnedWorkspacePane == .preview
      #endif
      host = PaneView(browser, "Browser", s)
    case .terminal(let chat, let id):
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
      }
      view.onExit = { [weak host] code in
        host?.terminalTitle("Exited (\(code))", stopped: code != 0)
      }
      view.prefixAction = { [weak host] keyName in
        guard let self = host?.workspace, self.selected == key else { return }
        switch keyName.lowercased() {
        case "c": self.addTerminal(tab: true)
        case "%", "s": self.addTerminal()
        case "\"": self.addTerminal(down: true)
        case "z": self.toggleZoom(key)
        case "x": self.closePane(key)
        case "n": self.cycle(1)
        case "p": self.cycle(-1)
        case "/": host?.search(true)
        default:
          if let number = Int(keyName) { self.selectTabNumber(number) }
        }
      }
      view.commandMarks = terminalAppearance.terminalCommandMarks != false
      view.highlightInput = terminalAppearance.terminalInputHighlighting != false
      view.historyLines = terminalAppearance.terminalHistoryLines ?? 5_000
      if live {
        view.connect(server.terminal(.init(chatID: chat, terminalID: id), size: view.terminalSize))
      }
    }
    bindPane(host, to: key)
    return host
  }

  func bindPane(_ host: PaneView, to key: Pane) {
    if let chat = host.content as? Conversation { bindConversation(chat) }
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
    host.titleChanged = { [weak host] in
      host?.workspace?.rebuildStrip()
      host?.workspace?.changed?()
    }
    host.close.run = { [weak host] in host?.workspace?.closePane(key) }
    host.zoom.run = { [weak host] in host?.workspace?.toggleZoom(key) }
  }
  func displayTab() {
    let chat = current?.id
    if chat != lastProactiveChat {
      lastProactiveChat = chat
      inspectorRevision += 1
      proactiveTurnTask?.cancel()
    }
    if let inspector, !leaves.contains(where: { $0.chatID == inspector.chat }) {
      inspector.dismiss()
    }
    let wanted = Set(leaves)
    let retained = Set(tabs.layouts.values.flatMap(\.leaves))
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
      let returning = parked.removeValue(forKey: key)
      let host = panes[key] ?? returning ?? makePane(key)
      panes[key] = host
      if let chat = host.content as? Conversation {
        let info = shell.chats.first { $0.id == chat.id }
        host.name(
          info?.title ?? "New chat",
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
        if returning != nil { chat.transcript.reopenAtPreferredPosition() }
        chat.markUnread = { [weak self] in self?.markUnread(key.chatID ?? "") }
      }
      if key.isBrowser {
        let browser = host.content as? Browser
        host.name(paneTitle(key), folder: browser?.page?.url?.host ?? "")
      }
      host.focused = key == selected
      host.standalone = leaves.count == 1
      host.needsLayout = true
      if host.superview == nil { canvas.addSubview(host, positioned: .below, relativeTo: nil) }
    }
    if usesWorkspaceTabs { rebuildStrip() } else { bar.isHidden = true; newTab.isHidden = true }
    if usesWorkspaceTabs && lastDisplayedTab != tabs.active { revealActiveTab() }
    lastDisplayedTab = tabs.active
    needsLayout = true
    changed?()
  }
  #if !FOX_STORE
    static func terminalPanelWidth(window: CGFloat, room: CGFloat, proposed: CGFloat) -> CGFloat {
      guard window >= 860 else { return 0 }
      let cap = min(480, floor(room * 0.4))
      return min(cap, max(min(260, cap), proposed))
    }
  #endif

  func layoutPanes() {
    var visible = Set<Pane>()
    var used = Set<UUID>()
    func place(_ tree: Layout, _ rect: NSRect) {
      switch tree {
      case .pane(let key):
        if let host = panes[key] {
          visible.insert(key)
          host.frame = rect
        }
      case .split(let key, let down, let ratio, let a, let b):
        used.insert(key)
        let axisIsDown = down
        let length = down ? rect.height : rect.width
        let (left, right) = Layout.partition(rect, down: down, ratio: ratio)
        place(a, left)
        place(b, right)
        let d = handles[key] ?? DragHandle()
        handles[key] = d
        d.vertical = !axisIsDown
        d.rule = s.line
        d.accent = s.accent
        d.resize = { [weak self] fraction in
          guard let self, let id = tabs.active, let tree = tabs.layout else { return }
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
    let tree = usesWorkspaceTabs ? zoomed.map(Layout.pane) ?? workspaceLayout : workspaceLayout
    let shown = tree?.presentation(in: canvas.bounds, focused: selected)
    let collapsed = tree != shown
    switchPane.isHidden = !collapsed
    var room = canvas.bounds
    if collapsed {
      let shortcut = commands.first { $0.title == "Next Pane" }?.shortcut ?? "F6"
      switchPane.title = NativeStrings.text("Switch Pane") + "  " + shortcut
      switchPane.contentTintColor = s.text
      switchPane.paint(s.panel, 6, s.line)
      let width = ceil(switchPane.intrinsicContentSize.width) + 20
      canvas.put(switchPane, room.maxX - width - 9, 3, width, 24)
      canvas.addSubview(switchPane, positioned: .above, relativeTo: nil)
      room = room.divided(atDistance: 30, from: .minYEdge).remainder
    }
    if let shown { place(shown, room) }
    for (key, host) in panes { host.isHidden = !visible.contains(key) }
    for (key, handle) in Array(handles) where !used.contains(key) {
      handle.removeFromSuperview()
      handles[key] = nil
    }
  }
}
