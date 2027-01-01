import AppKit
import FoxKit

/// The servers of the chat, shown while the browser has no page.
final class BrowserServers: Surface {
  static let rowHeight: CGFloat = 32
  private(set) var servers = [TerminalDiscoveredServer]()
  private(set) var rows = [ActionButton]()
  private(set) var known = false
  var task: Task<Void, Never>?
  var chat: String?

  func show(_ list: [TerminalDiscoveredServer], style: Style, open: @escaping (TerminalDiscoveredServer) -> Void) {
    known = true
    servers = list
    rows = list.prefix(12).map { server in
      let title = Self.title(server)
      let row = style.button(title, "globe") { open(server) }
      row.imagePosition = .imageLeading
      row.alignment = .left
      row.lineBreakMode = .byTruncatingTail
      row.font = style.font(-1)
      row.setInteraction(hover: style.hover, pressed: style.pressed)
      row.setAccessibilityLabel(title)
      return row
    }
    subviews = rows
    needsLayout = true
  }

  func reset() {
    task?.cancel()
    task = nil
    chat = nil
    known = false
    servers = []
    rows = []
    subviews = []
  }

  static func title(_ server: TerminalDiscoveredServer) -> String {
    ["localhost:\(server.port)", server.processName].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
  }

  override func layout() {
    super.layout()
    for (index, row) in rows.enumerated() {
      put(row, 0, CGFloat(index) * Self.rowHeight, bounds.width, Self.rowHeight)
    }
  }
}

extension Browser {
  var hostWorkspace: Workspace? {
    sequence(first: self as NSView, next: \.superview).lazy.compactMap { $0 as? PaneView }.first?.workspace ?? home
  }

  private var untouched: Bool {
    page == nil && address.stringValue.isEmpty && (address.currentEditor()?.string.isEmpty ?? true)
  }

  func watchServers() {
    guard window != nil, page == nil, let workspace = hostWorkspace,
      let chat = (workspace.focused ?? workspace.primary)?.id ?? workspace.current?.id,
      workspace.access(for: chat) == .allowed, workspace.live,
      let reader = workspace.server(for: chat) as? any TerminalDetailReader
    else {
      if window == nil || page != nil { servers.reset() }
      return
    }
    guard servers.chat != chat else { return }
    servers.reset()
    servers.chat = chat
    servers.task = Task { [weak self] in
      do {
        for try await list in reader.terminalDiscoveredServers(chat: chat) {
          guard let self, !Task.isCancelled, servers.chat == chat else { return }
          receiveServers(list)
        }
      } catch {}
    }
  }

  func receiveServers(_ list: [TerminalDiscoveredServer]) {
    guard page == nil else { servers.reset(); return }
    let hadNone = servers.servers.isEmpty
    guard let workspace = hostWorkspace else { return }
    servers.show(list, style: workspace.s) { [weak self] in self?.openServer($0) }
    empty.stringValue = NativeStrings.text(list.isEmpty ? "Servers this chat starts show up here." : "Choose a server")
    needsLayout = true
    if hadNone, list.count == 1, untouched { openServer(list[0]) }
  }

  func openServer(_ server: TerminalDiscoveredServer) {
    if let serverOpened { serverOpened(server); return }
    guard let workspace = hostWorkspace else { return }
    if workspace.here.destination?.local == false {
      workspace.openTerminalWebLink(server.url, external: false, port: server.port)
      return
    }
    address.stringValue = server.url.absoluteString
    loadPage()
  }

  func placeServers(from top: CGFloat, to bottom: CGFloat) {
    let listed = servers.rows.count, room = bottom - top - 24
    let list = CGFloat(listed) * BrowserServers.rowHeight
    let width = min(listed > 0 ? 320 : 420, bounds.width - 24), x = floor((bounds.width - width) / 2)
    showRecents(Int((room - list - 46 - BrowserRecents.heading) / BrowserRecents.rowHeight))
    servers.isHidden = page != nil || listed == 0 || !tryAgain.isHidden
    guard page == nil, tryAgain.isHidden, listed > 0 || !recents.isHidden else { return }
    let past = recents.isHidden ? 0 : recents.height + 16
    let words = max(24, ceil(empty.cell?.cellSize(forBounds: NSRect(x: 0, y: 0, width: bounds.width - 20, height: 400)).height ?? 24))
    let height = past + list + (past > 0 ? words + 6 : 0)
    var y = max(top + (past > 0 ? 12 : 36), floor((top + bottom - height) / 2))
    if past > 0 {
      put(recents, x, y, width, recents.height)
      y += past + words + 6
    }
    if past > 0 {
      empty.alignment = .left
      put(empty, x + 2, y - words - 6, width - 4, words)
    } else {
      put(empty, 10, y - words - 6, bounds.width - 20, words)
    }
    if listed > 0 { put(servers, x, y, width, list) }
  }
}
