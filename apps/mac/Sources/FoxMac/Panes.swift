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
  private let state = Surface()
  private let folderLabel = NSTextField(labelWithString: "")
  private let find = NSSearchField()
  private let tools = Surface()
  #if !FOX_STORE
    var terminalMenu: ActionButton?
  #endif
  private let hints = NSTextField(wrappingLabelWithString: "")
  private var finding = false
  private var prefix = false
  private var copying = false
  private var stopped = false
  private var palette: Style?
  var folder = ""
  var program = "Shell"
  func terminalTitle(_ name: String, stopped: Bool = false) {
    program = name
    self.stopped = stopped
    label.stringValue = name
    folderLabel.stringValue = folder
    folderLabel.toolTip = folder
    needsLayout = true
    if let palette { state.paint(stopped ? palette.amber : palette.green, 4) }
    state.setAccessibilityLabel(stopped ? name : "Connected")
  }
  func configure(_ s: Style, _ prefs: Preferences) {
    if let browser = content as? Browser { browser.apply(s) }
    label.textColor = s.text
    label.font = s.font(0, .semibold)
    label.lineBreakMode = .byTruncatingMiddle
    for b in [close, zoom] { b.contentTintColor = s.muted }
    guard let term = content as? TerminalView else { return }
    palette = s
    folderLabel.font = s.font(-2)
    folderLabel.textColor = s.muted
    folderLabel.lineBreakMode = .byTruncatingMiddle
    #if FOX_STORE
      term.theme = s.terminalTheme
    #else
      term.theme = (prefs.terminalColors ?? .matchTheme).theme(s)
      term.alternatePrefix = prefs.terminalPrefixSpace == true
      terminalMenu?.contentTintColor = s.muted
    #endif
    term.prefixEnabled = prefs.terminalPrefix == true
    term.optionAsMeta = prefs.optionMeta == true
    #if FOX_STORE
      paint(s.canvas, 0, s.muted.withAlphaComponent(0.65))
    #else
      paint(s.canvas)
    #endif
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
      self?.prefix = prefix
      self?.copying = copy
      self?.needsLayout = true
    }
    terminalTitle(program, stopped: stopped)
    needsLayout = true
  }
  func search(_ enabled: Bool) {
    guard let term = content as? TerminalView else { return }
    finding = enabled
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
  var drop: ((NSPoint) -> Void)?
  var dragged = false
  override func hitTest(_ point: NSPoint) -> NSView? {
    let view = super.hitTest(point)
    return view === label ? self : view
  }
  override func mouseDragged(with event: NSEvent) {
    dragged = true
    label.alphaValue = 0.55
  }
  override func mouseUp(with event: NSEvent) {
    if dragged {
      dragged = false
      label.alphaValue = 1
      drop?(event.locationInWindow)
    }
  }
  let content: NSView
  let label: NSTextField
  let close, zoom: ActionButton
  var standalone = false
  var repeatsTabTitle = false
  init(_ view: NSView, _ name: String, _ style: Style) {
    content = view
    label = style.label(name, -2, nil, .medium)
    close = style.button("Close pane", "xmark") {}
    zoom = style.button("Zoom pane", "arrow.up.left.and.arrow.down.right") {}
    super.init(frame: .zero)
    paint(style.sidebar)
    subviews = [content, label, close, zoom]
  }
  required init?(coder: NSCoder) { fatalError() }
  var responder: NSView {
    (content as? Conversation)?.editor as NSView? ?? (content as? Browser)?.address as NSView?
      ?? content
  }
  override func layout() {
    super.layout()
    let w = bounds.width
    #if !FOX_STORE
      if let browser = content as? Browser, browser.usesPreviewControls {
        label.isHidden = true
        close.isHidden = false
        zoom.isHidden = false
        browser.paneActions = [zoom, close]
        put(browser, 0, 0, w, bounds.height)
        return
      }
    #endif
    for v in [label, close, zoom] as [NSView] { v.isHidden = standalone }
    label.isHidden = standalone || repeatsTabTitle
    let top: CGFloat = standalone ? 0 : 28
    put(label, 12, 4, w - 78, 20)
    put(close, w - 29, 1, 26, 26)
    put(zoom, w - 56, 1, 26, 26)
    guard content is TerminalView else {
      put(content, 0, top, w, bounds.height - top)
      return
    }
    put(state, 12, 13, 10, 10)
    #if FOX_STORE
      let titleWidth = max(0, w - 116)
    #else
      let titleWidth = max(0, w - 142)
      if let terminalMenu {
        terminalMenu.isHidden = finding || copying
        put(terminalMenu, w - 111, 5, 26, 26)
      }
    #endif
    let programWidth = min(titleWidth, ceil(label.intrinsicContentSize.width))
    put(label, 26, 8, programWidth, 20)
    put(folderLabel, 34 + programWidth, 8, titleWidth - programWidth - 8, 20)
    folderLabel.isHidden = folder.isEmpty || finding || copying || titleWidth - programWidth < 40
    put(close, w - 31, 5, 26, 26)
    put(zoom, w - 58, 5, 26, 26)
    label.isHidden = finding || copying
    state.isHidden = finding || copying
    put(tools, finding ? w - 139 : w - 85, 5, 81, 26)
    for (i, b) in tools.subviews.enumerated() {
      b.isHidden = (i == 0) == finding
      tools.put(b, CGFloat(max(0, i - 1) * 26), 0, 26, 26)
    }
    find.isHidden = !finding
    put(find, 11, 6, w - 153, 24)
    let start: CGFloat = 40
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
      if prefix {
        put(hints, 12, start, w - 24, height)
      } else {
        hints.stringValue =
          w > 490
          ? "Copy mode (↑↓ move, V select, Y copy, Esc exit)" : "Copy mode (Esc exit)"
        put(hints, 10, 7, w - 106, 23)
      }
    }
    #if FOX_STORE
      put(content, 12, start, w - 24, bounds.height - start - 10)
    #else
      put(content, 10, start, w - 20, bounds.height - start - 10)
    #endif
  }
}

extension Workspace {
  var leaves: [Pane] { tabs.layout?.leaves ?? [] }
  var selected: Pane? {
    if let zoomed { return zoomed }
    if let view = window?.firstResponder as? NSView,
      let key = panes.first(where: { view.isDescendant(of: $0.value) })?.key
    {
      return key
    }
    return leaves.first
  }
  var terminal: TerminalView? { window?.firstResponder as? TerminalView }
  var focused: Conversation? { selected.flatMap { panes[$0]?.content as? Conversation } }
  var primary: Conversation? { leaves.first.flatMap { panes[$0]?.content as? Conversation } }
  var secondary: NSView? { leaves.dropFirst().first.flatMap { panes[$0]?.content } }
  var current: Chat? { shell.chats.first { $0.id == tabs.layout?.leaves.first?.chatID } }
  func focus(_ pane: Pane?) {
    guard let pane, let host = panes[pane] else { return }
    #if !FOX_STORE
      if host.isHidden && zoomed == nil { return }
    #endif
    if zoomed != nil {
      zoomed = pane
      needsLayout = true
    }
    layoutSubtreeIfNeeded()
    window?.makeFirstResponder(host.responder)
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
  func addTerminal(tab: Bool = false, down: Bool = false, agent: NativeAgent? = nil) {
    guard connected,
      let chat = shell.chats.first(where: { $0.id == (selected?.chatID ?? current?.id) }),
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
      #if !FOX_STORE
        let fits = down || self.bounds.width >= 860
      #else
        let fits = true
      #endif
      if !openInTab && fits && self.tabs.active == origin && self.leaves.count < 4 {
        self.showPanel(pane, down: down)
      } else {
        self.tabs.layouts[ref.terminalID] = .pane(pane)
        self.open(ref.terminalID)
      }
    }
    if live {
      Task {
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
        dispatch(.openTerminal(ref, cwd: path, size: .init(cols: 90, rows: 28)), then: mount)
      }
    } else {
      mount()
    }
  }
  func showPanel(_ value: Pane?, down: Bool = false) {
    guard let id = tabs.active, let tree = tabs.layout, let target = selected else { return }
    guard let value else {
      closePane(target)
      return
    }
    if leaves.contains(value) {
      focus(value)
      return
    }
    guard leaves.count < 4 else {
      report("Close a pane before adding another.")
      return
    }
    tabs.layouts[id] = tree.adding(value, beside: target, down: down)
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
    if case .chat(let chat) = value, id == chat, let index = tabs.ids.firstIndex(of: id) {
      let replacement = UUID().uuidString
      tabs.ids[index] = replacement
      tabs.active = replacement
      tabs.layouts[id] = nil
      tabs.layouts[replacement] = next
    } else {
      tabs.layouts[id] = next
    }
    displayTab()
    focus(leaves.first)
  }
  func makePane(_ key: Pane) -> PaneView {
    let host: PaneView
    switch key {
    case .chat(let id):
      host = PaneView(conversation(id), "Chat", s)
    case .web:
      let browser = Browser(s)
      #if !FOX_STORE
        browser.sendToAgent = { [weak self] text in
          guard let self, let chat = primary else {
            self?.report("Open a chat beside the preview to send this context.")
            return
          }
          let merged = [chat.draft.text, text].filter { !$0.isEmpty }.joined(separator: "\n\n")
          chat.draft.text = merged
          chat.editor.string = merged
          chat.refresh()
          focus(.chat(chat.id))
          report("Preview added to the draft. Review it before sending.")
        }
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
      host.configure(s, p)
      #if !FOX_STORE
        let menu = s.button("Terminal actions", "ellipsis.circle") {}
        menu.run = { [weak self, weak host, weak menu] in
          guard let self, let host, let menu else { return }
          showTerminalActions(host, key: key, anchor: menu)
        }
        host.terminalMenu = menu
      #endif
      view.onTitle = { [weak host] title in
        host?.terminalTitle(title == id || title.isEmpty ? program : title)
      }
      view.onError = { [weak host] error in
        host?.terminalTitle(error.localizedDescription, stopped: true)
      }
      view.onExit = { [weak host] code in host?.terminalTitle("Exited (\(code))", stopped: true) }
      view.prefixAction = { [weak self, weak host] keyName in
        guard let self, selected == key else { return }
        switch keyName.lowercased() {
        case "c": addTerminal(tab: true)
        case "%", "s": addTerminal()
        case "\"": addTerminal(down: true)
        case "z": toggleZoom(key)
        case "x": closePane(key)
        case "n": cycle(1)
        case "p": cycle(-1)
        case "/": host?.search(true)
        default:
          if let number = Int(keyName), (1...9).contains(number), number <= tabs.ids.count {
            open(tabs.ids[number - 1])
          }
        }
      }
      if live {
        view.connect(server.terminal(.init(chatID: chat, terminalID: id), size: view.terminalSize))
      }
    }
    host.drop = { [weak self] point in
      guard let self, let id = tabs.active else { return }
      drop(point, tab: id, pane: key)
    }
    host.close.run = { [weak self] in self?.closePane(key) }
    host.zoom.run = { [weak self] in self?.toggleZoom(key) }
    return host
  }
  func displayTab() {
    if let inspector, !leaves.contains(where: { $0.chatID == inspector.chat }) {
      inspector.dismiss()
    }
    let wanted = Set(leaves)
    let retained = Set(tabs.layouts.values.flatMap(\.leaves))
    for (key, host) in panes where !wanted.contains(key) {
      if case .chat(let id) = key { sidebar.running[id] = nil }
      host.removeFromSuperview()
      if !(host.content is Conversation) { parked[key] = host }
      panes[key] = nil
    }
    parked = parked.filter { retained.contains($0.key) }
    if let zoomed, !wanted.contains(zoomed) { self.zoomed = nil }
    sidebar.update(shell, current?.id)
    for key in leaves {
      let host = panes[key] ?? parked.removeValue(forKey: key) ?? makePane(key)
      panes[key] = host
      if let chat = host.content as? Conversation {
        let info = shell.chats.first { $0.id == chat.id }
        host.label.stringValue = info?.title ?? "New chat"
        chat.online = connected
        chat.activeRunID = info?.activeRunID
        chat.transcript.agent =
          providers.first { $0.instanceId == info?.model?.instanceId }?.title
          ?? info?.model?.instanceId.capitalized ?? "Agent"
        chat.transcript.root = shell.projects.first { $0.id == info?.projectID }?.path
        chat.openAgentSettings = { [weak self] in self?.owner?.openSettings(.agents) }
        chat.configureModels(providers, info?.model)
        chat.working = info?.status == .working
      }
      host.standalone = leaves.count == 1 && host.content is Conversation
      #if !FOX_STORE
        host.repeatsTabTitle = key == leaves.first && host.content is Conversation
          && leaves.lazy.filter { if case .chat = $0 { return true }; return false }.count == 1
      #endif
      host.needsLayout = true
      if host.superview == nil { canvas.addSubview(host, positioned: .below, relativeTo: nil) }
    }
    rebuildStrip()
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
        #if !FOX_STORE
          let terminalPanel =
            !down
            && a.leaves.contains {
              if case .chat = $0 { return true }
              return false
            }
            && b.leaves.allSatisfy {
              if case .terminal = $0 { return true }
              return false
            }
          let panel =
            terminalPanel
            ? Self.terminalPanelWidth(
              window: bounds.width, room: rect.width, proposed: floor(rect.width * (1 - ratio)))
            : nil
          if panel == 0 {
            place(a, rect)
            return
          }
        #endif
        used.insert(key)
        let stacked =
          down
          || (rect.width < 735 && rect.height >= 415
            && tree.leaves.contains(where: {
              if case .chat = $0 { return true }
              return false
            }))
        #if FOX_STORE
          let axisIsDown = stacked
        #else
          let axisIsDown = stacked && panel == nil
        #endif
        let length = axisIsDown ? rect.height : rect.width
        let minimum = min(length / 2, stacked ? 190 : 320)
        let split = max(minimum, min(length - minimum, floor(length * ratio)))
        #if FOX_STORE
          let offset = split
        #else
          let offset = panel.map { length - $0 } ?? split
        #endif
        let (left, right) = rect.divided(
          atDistance: offset, from: axisIsDown ? .minYEdge : .minXEdge)
        place(a, left)
        place(b, right)
        let d = handles[key] ?? DragHandle()
        handles[key] = d
        d.vertical = !axisIsDown
        d.drag = { [weak self] point in
          guard let self, let id = tabs.active else { return }
          tabs.layouts[id] = tabs.layout?.resized(
            key, (point - (axisIsDown ? rect.minY : rect.minX)) / max(1, length))
          needsLayout = true
        }
        canvas.put(
          d, axisIsDown ? rect.minX : right.minX - 3, axisIsDown ? right.minY - 3 : rect.minY,
          axisIsDown ? rect.width : 6, axisIsDown ? 6 : rect.height)
      }
    }
    if let tree = zoomed.map(Layout.pane) ?? tabs.layout { place(tree, canvas.bounds) }
    #if !FOX_STORE
      let focused = selected
    #endif
    for (key, host) in panes { host.isHidden = !visible.contains(key) }
    #if !FOX_STORE
      if let focused, !visible.contains(focused), zoomed == nil,
        let first = leaves.first(where: { visible.contains($0) }), let host = panes[first]
      {
        window?.makeFirstResponder(host.responder)
      }
    #endif
    for (key, handle) in handles where !used.contains(key) {
      handle.removeFromSuperview()
      handles[key] = nil
    }
  }
}
