import AppKit
import FoxKit
import FoxTerm

final class PaneView: Surface {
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
    for v in [label, close, zoom] as [NSView] { v.isHidden = standalone }
    let top: CGFloat = standalone ? 0 : 28
    put(label, 12, 4, w - 78, 20)
    put(close, w - 29, 1, 26, 26)
    put(zoom, w - 56, 1, 26, 26)
    put(content, 0, top, w, bounds.height - top)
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
    guard tab || leaves.count < 4 else {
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
      if !tab && self.tabs.active == origin && self.leaves.count < 4 {
        self.showPanel(pane, down: down)
      } else {
        self.tabs.layouts[ref.terminalID] = .pane(pane)
        self.open(ref.terminalID)
      }
    }
    if live {
      dispatch(.openTerminal(ref, cwd: folder.path, size: .init(cols: 90, rows: 28)), then: mount)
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
      host = PaneView(Browser(s), "Browser", s)
    case .terminal(let chat, let id):
      let view = TerminalView(frame: NSRect(x: 0, y: 0, width: 580, height: 360))
      host = PaneView(view, "Terminal", s)
      view.onTitle = { [weak host] title in
        host?.label.stringValue = title == id ? "Terminal" : title
      }
      view.onError = { [weak host] _ in host?.label.stringValue = "Terminal disconnected" }
      view.onExit = { [weak host] code in host?.label.stringValue = "Exited (\(code))" }
      if live {
        view.connect(server.terminal(.init(chatID: chat, terminalID: id), size: view.terminalSize))
      }
    }
    host.close.run = { [weak self] in self?.closePane(key) }
    host.zoom.run = { [weak self] in self?.toggleZoom(key) }
    return host
  }
  func displayTab() {
    let wanted = Set(leaves)
    let retained = Set(tabs.layouts.values.flatMap(\.leaves))
    for (key, host) in panes where !wanted.contains(key) {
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
        chat.transcript.root = shell.projects.first { $0.id == info?.projectID }?.path
        chat.configureModels(providers, info?.model)
        chat.working = info?.status == .working
      }
      host.standalone = leaves.count == 1 && host.content is Conversation
      host.needsLayout = true
      if host.superview == nil { canvas.addSubview(host, positioned: .below, relativeTo: nil) }
    }
    rebuildStrip()
    needsLayout = true
    changed?()
  }
  func layoutPanes() {
    for (key, host) in panes { host.isHidden = zoomed != nil && key != zoomed }
    var used = Set<UUID>()
    func place(_ tree: Layout, _ rect: NSRect) {
      switch tree {
      case .pane(let key):
        if let host = panes[key] { host.frame = rect }
      case .split(let key, let down, let ratio, let a, let b):
        used.insert(key)
        let stacked =
          down
          || (rect.width < 735 && rect.height >= 415
            && tree.leaves.contains(where: {
              if case .chat = $0 { return true }
              return false
            }))
        let length = stacked ? rect.height : rect.width
        let minimum = min(length / 2, stacked ? 190 : 320)
        let offset = max(minimum, min(length - minimum, floor(length * ratio)))
        let (left, right) = rect.divided(atDistance: offset, from: stacked ? .minYEdge : .minXEdge)
        place(a, left)
        place(b, right)
        let d = handles[key] ?? DragHandle()
        handles[key] = d
        d.vertical = !stacked
        d.drag = { [weak self] point in
          guard let self, let id = tabs.active else { return }
          tabs.layouts[id] = tabs.layout?.resized(
            key, (point - (stacked ? rect.minY : rect.minX)) / max(1, length))
          needsLayout = true
        }
        canvas.put(
          d, stacked ? rect.minX : right.minX - 3, stacked ? right.minY - 3 : rect.minY,
          stacked ? rect.width : 6, stacked ? 6 : rect.height)
      }
    }
    if let tree = zoomed.map(Layout.pane) ?? tabs.layout { place(tree, canvas.bounds) }
    for (key, handle) in handles where !used.contains(key) {
      handle.removeFromSuperview()
      handles[key] = nil
    }
  }
}
