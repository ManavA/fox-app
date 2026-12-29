import AppKit
import FoxKit

@MainActor final class Application: NSObject, NSApplicationDelegate, NSToolbarDelegate {
  let workspace: Workspace
  let main: NSWindow
  var preferences: NSWindow?
  var shellTask: Task<Void, Never>?
  let tools = [
    ("Toggle Sidebar", "sidebar.left"), ("Search…", "magnifyingglass"),
    ("New Chat", "square.and.pencil"), ("Split…", "rectangle.split.2x1"),
    ("Split with Terminal", "terminal"),
  ]
  init(server: any FoxServer, live: Bool = true) {
    let defaults = UserDefaults.standard
    let decoder = JSONDecoder()
    let p =
      live
      ? defaults.data(forKey: "appearance").flatMap {
        try? decoder.decode(Preferences.self, from: $0)
      } ?? Preferences() : Preferences()
    let tabs =
      live && p.restore
      ? defaults.data(forKey: "workspace").flatMap { try? decoder.decode(Tabs.self, from: $0) }
        ?? Tabs() : Tabs()
    workspace = Workspace(server, p, tabs, live: live)
    main = NSWindow(
      contentRect: NSRect(x: 0, y: 0, width: 1230, height: 820),
      styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false
    )
    super.init()
    main.isReleasedWhenClosed = false
    main.contentMinSize = NSSize(width: 500, height: 530)
    main.contentView = workspace
    main.toolbarStyle = .unified
    let toolbar = NSToolbar(identifier: "Workspace")
    toolbar.delegate = self
    toolbar.displayMode = .iconOnly
    main.toolbar = toolbar
    main.title = "Fox"
    workspace.commands = catalog()
    workspace.changed = { [weak self] in
      guard let self else { return }
      main.title = workspace.current?.title ?? "Fox"
      main.appearance = workspace.appearance
      main.subtitle =
        workspace.shell.projects.first { $0.id == workspace.current?.projectID }?.name ?? ""
    }
  }
  func applicationDidFinishLaunching(_ notification: Notification) {
    installMenus()
    main.center()
    main.setFrameAutosaveName("FoxWorkspace")
    main.makeKeyAndOrderFront(nil)
    shellTask = Task {
      do { for try await shell in workspace.server.shell() { workspace.update(shell) } } catch {
        workspace.status.stringValue = error.localizedDescription
      }
    }
    observation = NSApp.observe(\.effectiveAppearance, options: [.new]) { [weak self] _, _ in
      Task { @MainActor in self?.appearanceChanged() }
    }
  }
  private var observation: NSKeyValueObservation?
  func appearanceChanged() {
    guard workspace.p.mode == .system else { return }
    workspace.apply(workspace.p)
    (preferences?.contentView as? Settings)?.render()
  }
  func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool
  {
    main.makeKeyAndOrderFront(nil)
    return true
  }
  func applicationWillTerminate(_ notification: Notification) {
    shellTask?.cancel()
    let defaults = UserDefaults.standard
    defaults.set(try? JSONEncoder().encode(workspace.p), forKey: "appearance")
    defaults.set(try? JSONEncoder().encode(workspace.tabs), forKey: "workspace")
  }
  func showSettings() {
    if preferences == nil {
      let window = NSWindow(
        contentRect: NSRect(x: 0, y: 0, width: 680, height: 550),
        styleMask: [.titled, .closable, .resizable], backing: .buffered, defer: false)
      window.title = "Settings"
      window.contentMinSize = NSSize(width: 620, height: 460)
      window.isReleasedWhenClosed = false
      window.center()
      preferences = window
    }
    preferences?.contentView = Settings(workspace)
    preferences?.makeKeyAndOrderFront(nil)
  }
  func toolbarAllowedItemIdentifiers(_ toolbar: NSToolbar) -> [NSToolbarItem.Identifier] {
    toolbarDefaultItemIdentifiers(toolbar)
  }
  func toolbarDefaultItemIdentifiers(_ toolbar: NSToolbar) -> [NSToolbarItem.Identifier] {
    tools.enumerated().flatMap { i, t in
      i == 1 ? [.flexibleSpace, .init(t.0)] : [NSToolbarItem.Identifier(t.0)]
    }
  }
  func toolbar(
    _ toolbar: NSToolbar, itemForItemIdentifier id: NSToolbarItem.Identifier,
    willBeInsertedIntoToolbar flag: Bool
  ) -> NSToolbarItem? {
    guard let tool = tools.first(where: { $0.0 == id.rawValue }) else { return nil }
    let item = NSToolbarItem(itemIdentifier: id)
    item.label = tool.0
    item.toolTip = tool.0
    item.image = NSImage(systemSymbolName: tool.1, accessibilityDescription: tool.0)
    item.target = self
    item.action = #selector(toolAction(_:))
    return item
  }
  @objc func toolAction(_ sender: NSToolbarItem) { workspace.performCommand(sender.label) }
  @objc func command(_ item: NSMenuItem) { workspace.commands[item.tag].run() }
  func installMenus() {
    let bar = NSMenu()
    func menu(_ title: String) -> NSMenu {
      let m = NSMenu(title: title)
      bar.addItem(withTitle: title, action: nil, keyEquivalent: "").submenu = m
      for (index, c) in workspace.commands.enumerated() where c.group == title {
        let item = m.addItem(
          withTitle: c.title, action: #selector(command(_:)), keyEquivalent: c.key)
        item.keyEquivalentModifierMask = c.flags
        item.target = self
        item.tag = index
      }
      return m
    }
    let app = menu("Fox")
    app.addItem(.separator())
    app.addItem(
      withTitle: "Hide Fox", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
    app.addItem(
      withTitle: "Quit Fox", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
    _ = menu("File")
    let edit = menu("Edit")
    for (title, key, action) in [
      ("Undo", "z", "undo:"), ("Redo", "Z", "redo:"), ("Cut", "x", "cut:"), ("Copy", "c", "copy:"),
      ("Paste", "v", "paste:"), ("Select All", "a", "selectAll:"),
    ] {
      edit.addItem(withTitle: title, action: NSSelectorFromString(action), keyEquivalent: key)
    }
    for group in ["View", "Chat", "Tab", "Pane"] { _ = menu(group) }
    let windows = menu("Window")
    windows.addItem(
      withTitle: "Minimize", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
    windows.addItem(
      withTitle: "Zoom", action: #selector(NSWindow.performZoom(_:)), keyEquivalent: "")
    NSApp.windowsMenu = windows
    NSApp.mainMenu = bar
  }
  func catalog() -> [Command] {
    var items = [Command]()
    func add(
      _ group: String, _ title: String, _ key: String = "",
      _ flags: NSEvent.ModifierFlags = .command,
      _ action: @escaping (Application, Workspace) -> Void
    ) {
      items.append(
        Command(group, title, key, flags) { [weak self] in
          guard let self else { return }
          action(self, self.workspace)
        })
    }
    add("Fox", "Settings…", ",") { a, _ in a.showSettings() }
    add("File", "New Chat", "n") { _, w in w.newChat() }
    add("File", "New Tab", "t") { _, w in w.newChat() }
    add("File", "Close Tab", "w") { a, w in
      if NSApp.keyWindow === a.preferences {
        a.preferences?.close()
      } else if let id = w.tabs.active, w.tabs.ids.count > 1 {
        w.close(id)
      } else {
        a.main.close()
      }
    }
    add("File", "Close Window", "w", [.shift, .command]) { _, _ in NSApp.keyWindow?.close() }
    add("View", "Search…", "k") { a, w in
      a.main.makeKeyAndOrderFront(nil)
      w.showPalette()
    }
    add("View", "Toggle Sidebar", "s", [.control, .command]) { _, w in w.toggleSidebar() }
    for (title, key, step) in [
      ("Larger Text", "=", 1), ("Smaller Text", "-", -1), ("Actual Size", "0", 0),
    ] {
      add("View", title, key) { _, w in
        var value = w.p
        value.size = step == 0 ? 15 : min(22, max(12, value.size + step))
        w.apply(value)
      }
    }
    add("View", "Focus Sidebar", "1", [.control, .command]) { a, w in
      w.tabs.sidebar = true
      w.needsLayout = true
      w.layoutSubtreeIfNeeded()
      if w.rail.isHidden { w.showPalette() } else { a.main.makeFirstResponder(w.sidebar.table) }
    }
    add("View", "Widen Sidebar") { _, w in
      w.tabs.sideWidth = min(380, w.tabs.sideWidth + 20)
      w.needsLayout = true
    }
    add("View", "Narrow Sidebar") { _, w in
      w.tabs.sideWidth = max(195, w.tabs.sideWidth - 20)
      w.needsLayout = true
    }
    add("Chat", "Focus Composer", "l") { a, w in a.main.makeFirstResponder(w.focused?.editor) }
    add("Chat", "First Message", String(UnicodeScalar(NSUpArrowFunctionKey)!).lowercased()) {
      _, w in w.focused?.transcript.scrollToStart()
    }
    add("Chat", "Latest Message", String(UnicodeScalar(NSDownArrowFunctionKey)!).lowercased()) {
      _, w in w.focused?.transcript.scrollToEnd()
    }
    add("Chat", "Attach Files…", "o") { _, w in w.focused?.pick() }
    add("Chat", "Remove Attachments") { _, w in w.focused?.clearFiles() }
    add("Chat", "Choose Agent") { _, w in w.focused?.agent.performClick(nil) }
    add("Chat", "Choose Model") { _, w in w.focused?.model.performClick(nil) }
    add("Chat", "Send", "\r") { _, w in w.focused?.submit() }
    add("Chat", "Stop", ".") { _, w in w.focused?.stopRun() }
    for direction in [-1, 1] {
      let key = direction < 0 ? "[" : "]"
      add("Tab", direction < 0 ? "Previous Tab" : "Next Tab", key, [.shift, .command]) { _, w in
        let ids = w.tabs.ids
        guard let i = ids.firstIndex(of: w.tabs.active ?? "") else { return }
        w.open(ids[(i + direction + ids.count) % ids.count])
      }
      add("Tab", direction < 0 ? "Move Tab Left" : "Move Tab Right", key, [.control, .command]) {
        _, w in
        guard let id = w.tabs.active, let index = w.tabs.ids.firstIndex(of: id) else { return }
        w.tabs.move(id, to: index + direction)
        w.displayTab()
      }
      add(
        "Pane", direction < 0 ? "Shrink Main Pane" : "Expand Main Pane", key, [.option, .command]
      ) { _, w in
        w.tabs.fraction = min(0.8, max(0.2, w.tabs.fraction + CGFloat(direction) * 0.05))
        w.needsLayout = true
      }
    }
    add("Pane", "Split…", "d") { _, w in w.showPalette(panes: true) }
    add("Pane", "Split with Terminal", "`") { _, w in w.showPanel(.terminal) }
    add("Pane", "Split with Browser", "b", [.command, .option]) { _, w in w.showPanel(.web) }
    add("Pane", "Focus Other Pane", "j") { a, w in
      if let b = w.secondary as? Browser, a.main.firstResponder === b.address.currentEditor() {
        a.main.makeFirstResponder(w.primary?.editor)
      } else if w.focused === w.primary,
        let other = (w.secondary as? Conversation)?.editor as NSView?
          ?? (w.secondary as? Browser)?.address
      {
        a.main.makeFirstResponder(other)
      } else {
        a.main.makeFirstResponder(w.primary?.editor)
      }
    }
    add("Pane", "Focus Web Address", "l", [.command, .option]) { a, w in
      if let web = w.secondary as? Browser { a.main.makeFirstResponder(web.address) }
    }
    add("Pane", "Back in Browser") { _, w in (w.secondary as? Browser)?.page?.goBack() }
    add("Pane", "Close Split", "w", [.option, .command]) { _, w in w.showPanel(nil) }
    return items
  }
}
