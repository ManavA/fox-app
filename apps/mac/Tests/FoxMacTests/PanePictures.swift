import AppKit
import FoxTerm
import Testing

@testable import FoxKit
@testable import FoxMac

private struct PictureShell: TerminalSession {
  let text: String
  func events() -> AsyncThrowingStream<TerminalEvent, Error> {
    AsyncThrowingStream { continuation in
      continuation.yield(.snapshot(Data(text.utf8)))
      continuation.finish()
    }
  }
  func write(_ bytes: Data) async throws {}
  func resize(_ size: TerminalSize) async throws {}
}

@MainActor private func views(_ view: NSView) -> [NSView] { [view] + view.subviews.flatMap(views) }

@Suite(.serialized) struct PanePictures {
  @Test(.enabled(if: ProcessInfo.processInfo.environment["FOX_PANE_PICTURES"] != nil))
  @MainActor func capture() async throws {
    let env = ProcessInfo.processInfo.environment
    let root = URL(filePath: try #require(env["FOX_PANE_PICTURES"]))
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    for style in (env["FOX_LOOK_STYLES"] ?? "dark,light").split(separator: ",").map(String.init) {
      var preferences = Preferences()
      preferences.boringSidebarEnabled = false
      preferences.mode = style.hasSuffix("light") ? .light : .dark
      if style.hasPrefix("terminal") { preferences.appLook = .terminal }
      let window = LookFixture.Window(contentRect: NSRect(x: 0, y: 0, width: 1280, height: 800),
        styleMask: [.titled, .fullSizeContentView, .closable, .resizable], backing: .buffered, defer: false)
      window.isReleasedWhenClosed = false
      defer { window.close() }
      let w = try LookFixture.workspace(window, preferences)

      func bitmap(_ view: NSView) throws -> NSBitmapImageRep {
        let rep = try #require(NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(view.bounds.width * 2),
          pixelsHigh: Int(view.bounds.height * 2), bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true,
          isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0))
        rep.size = view.bounds.size
        view.cacheDisplay(in: view.bounds, to: rep)
        return rep
      }
      func shot(_ name: String) throws {
        w.layoutSubtreeIfNeeded()
        let rep = try bitmap(w)
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
        func draw(_ image: NSImage, _ view: NSView) {
          var rect = view.convert(view.bounds, to: w)
          rect.origin.y = w.bounds.height - rect.maxY
          image.draw(in: rect)
        }
        for case let terminal as TerminalView in views(w) where !terminal.isHiddenOrHasHiddenAncestor {
          if let image = terminal.offscreenBitmap() { draw(NSImage(cgImage: image, size: terminal.bounds.size), terminal) }
        }
        for cover in [w.dropHighlight, w.dragPreview, w.moveNotice, w.terminalCloseBanner, w.workspaceMenu, w.recentRun?.view].compactMap({ $0 }) where cover.superview != nil && !cover.isHidden && cover.bounds.width > 0 {
          let picture = NSImage(size: cover.bounds.size)
          picture.addRepresentation(try bitmap(cover))
          draw(picture, cover)
        }
        NSGraphicsContext.restoreGraphicsState()
        try #require(rep.representation(using: .png, properties: [:])).write(to: root.appending(path: "\(style)-\(name).png"))
      }
      func resize(_ width: CGFloat) {
        window.setContentSize(NSSize(width: width, height: 800))
        w.layoutSubtreeIfNeeded()
      }
      func connect() async throws {
        for (pane, host) in w.panes {
          guard let terminal = host.content as? TerminalView else { continue }
          terminal.connect(PictureShell(text: "trail-map % git diff --stat\r\n distance.ts | 2 +-\r\ntrail-map % "))
          for _ in 0..<40 where terminal.offscreenBitmap() == nil { try await Task.sleep(for: .milliseconds(50)) }
          _ = pane
        }
      }
      func at(_ pane: Pane, _ x: CGFloat, _ y: CGFloat) throws -> NSPoint {
        let host = try #require(w.panes[pane])
        return host.convert(NSPoint(x: host.bounds.width * x, y: host.bounds.height * y), to: nil)
      }

      let chat = Pane.chat("look-0"), second = Pane.chat("look-1")
      let shell = Pane.terminal("look-0", "one"), other = Pane.terminal("look-0", "two")
      w.open("look-0")
      let home = try #require(w.tabs.active)
      w.open("look-3")
      w.selectTab(home)
      w.tabs.replace(home, with: .split(UUID(), false, 0.5, .pane(chat),
        .split(UUID(), true, 0.5, .pane(shell), .pane(second))))
      w.displayTab()
      w.focus(chat)
      w.layoutSubtreeIfNeeded()
      try await connect()
      for width in [1280.0, 900, 520] {
        resize(width)
        try shot("panes-\(Int(width))")
      }
      resize(1280)
      Quiet.rests = false
      w.panes.values.forEach { $0.configure(w.s, preferences) }
      try shot("panes-hover")
      Quiet.rests = true
      w.panes.values.forEach { $0.configure(w.s, preferences) }
      w.p.paneHeadersOnHover = true
      w.needsLayout = true
      try shot("headers-away")
      w.panes[chat]?.touchHeader(true)
      try shot("headers-on-hover")
      w.panes[chat]?.touchHeader(false)
      w.p.paneHeadersOnHover = nil
      w.needsLayout = true
      w.layoutSubtreeIfNeeded()
      let header = try #require(w.panes[chat]?.header)
      let start = header.convert(NSPoint(x: 60, y: 14), to: nil)
      let stripPoint = try #require(w.tabCells[w.tabs.ids.last ?? ""]).convert(NSPoint(x: 10, y: 12), to: nil)
      let targets: [(String, NSPoint)] = [
        ("left", try at(second, 0.08, 0.5)), ("right", try at(shell, 0.92, 0.5)), ("top", try at(shell, 0.5, 0.12)),
        ("bottom", try at(second, 0.5, 0.92)), ("middle", try at(second, 0.5, 0.5)), ("strip", stripPoint),
        ("refused", w.rail.convert(NSPoint(x: 60, y: 300), to: nil)),
      ]
      for (name, point) in targets {
        w.beginDrag(tab: home, pane: chat, at: start)
        w.trackDrag(at: point)
        try shot("drag-" + name)
        w.cancelDrag()
      }
      w.beginDrag(tab: home, pane: chat, at: start)
      w.trackDrag(at: try at(second, 0.5, 0.5))
      w.endDrag(at: try at(second, 0.5, 0.5))
      try shot("moved")
      w.undoMove()
      w.tabs.replace(home, with: .split(UUID(), false, 0.5, .pane(chat), .split(UUID(), true, 0.5, .pane(shell), .pane(other))))
      w.displayTab()
      w.layoutSubtreeIfNeeded()
      try await connect()
      try shot("chat-and-terminals")
      w.toggleZoom(chat)
      try shot("zoomed")
      w.toggleZoom(chat)
      w.connected = true
      w.providers = [try JSONDecoder().decode(Provider.self, from: Data("""
        {"instanceId":"codex","driver":"codex","displayName":"Codex","status":"warning","installed":true,
        "enabled":true,"models":[],"auth":{"status":"unauthenticated"}}
        """.utf8))]
      w.showWorkspaceLaunchMenu()
      try shot("plus-menu")
      w.workspaceMenu?.dismiss()
      w.stepRecentChats(1, held: .control)
      try await Task.sleep(for: .milliseconds(320))
      try shot("recent-chats")
      w.finishRecentChats(opening: false)
      let many = (0..<18).map { w.tabs.insert(.pane(.terminal("free\($0)", "term-1"))) }
      w.selectTab(many[8])
      try shot("many-tabs")
      for id in many { w.tabs.close(id) }
      w.selectTab(home)
      let shells = (0..<8).map { Pane.terminal("look-0", "p\($0)") }
      func column(_ index: Int) -> Layout { .split(UUID(), true, 0.5, .pane(shells[index]), .pane(shells[index + 1])) }
      w.tabs.replace(home, with: .split(UUID(), false, 0.5, .split(UUID(), false, 0.5, column(0), column(2)),
        .split(UUID(), false, 0.5, column(4), column(6))))
      w.displayTab()
      w.layoutSubtreeIfNeeded()
      try await connect()
      try shot("eight")
      w.offerTerminalClose([TerminalRef(chatID: "look-0", terminalID: "p0")]) { true }
      try shot("closed")
      w.finishTerminalClose(undo: true)
      w.tabs.replace(home, with: .split(UUID(), false, 0.5, .pane(chat), .pane(second)))
      w.displayTab()
      w.focus(chat)
      let opening = w.splitWorkspaceTerminal(split: false)
      await opening?.value
      w.layoutSubtreeIfNeeded()
      try await connect()
      try shot("terminal-below")
      if let below = w.leaves.first(where: { $0.terminalRef != nil }) { w.requestPaneClose(below) }
      try shot("last-terminal-closed")
      w.finishTerminalClose(undo: true)
      w.tabs.replace(home, with: .split(UUID(), false, 0.5, .pane(chat), .pane(shell)))
      w.displayTab()
      w.layoutSubtreeIfNeeded()
      try await connect()
      w.focus(shell)
      try shot("panel-wide")
      resize(779)
      try shot("panel-gives-way")
      resize(1280)
      w.newChat()
      try shot("new-chat")
      w.selectTab(home)
      resize(520)
      w.showLaunching({ $0.compactTabMenu() }) { w.showWorkspaceMenu($0, at: w.compactTabs, trailing: false, width: 230) }
      try shot("compact-menu")
    }
  }
}
