import AppKit
import CryptoKit
import FoxKit

@MainActor final class Application: NSObject, NSToolbarDelegate {
  let workspace: Workspace
  let main: NSWindow
  var preferences: NSWindow?
  var shellTask: Task<Void, Never>?
  var terminalTask: Task<Void, Never>?
  deinit {
    terminalTask?.cancel()
    shellTask?.cancel()
    saveTask?.cancel()
  }
  let workspaceKey: SymmetricKey?
  let destination: Destination?
  var disconnect: (() -> Void)?
  #if FOX_STORE
  var signedOut: (() -> Void)?
  #endif
  var saveTask: Task<Void, Never>?
  let tools = [
    ("Toggle Sidebar", "sidebar.left"), ("Search…", "magnifyingglass"),
    ("New Chat", "square.and.pencil"), ("Split…", "rectangle.split.2x1"),
    ("Split with Terminal", "terminal"),
  ]
  init(
    server: any FoxServer, live: Bool = true, window: NSWindow? = nil,
    destination: Destination? = nil, workspaceKey: SymmetricKey? = nil
  ) {
    let defaults = UserDefaults.standard
    let decoder = JSONDecoder()
    let p =
      live
      ? defaults.data(forKey: "appearance").flatMap {
        try? decoder.decode(Preferences.self, from: $0)
      } ?? Preferences() : Preferences()
    self.destination = destination
    self.workspaceKey = workspaceKey
    workspace = Workspace(server, p, Tabs(), live: live)
    if let destination {
      workspace.p.origin = destination.base.absoluteString
      if let workspaceKey, let data = defaults.data(forKey: destination.key) {
        (try? SavedWorkspace.open(data, using: workspaceKey))?.restore(workspace)
      }
    }
    main =
      window
      ?? NSWindow(
        contentRect: NSRect(x: 0, y: 0, width: 1230, height: 820),
        styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered,
        defer: false
      )
    super.init()
    main.isReleasedWhenClosed = false
    main.contentMinSize = NSSize(width: 500, height: 530)
    main.contentView = workspace
    main.collectionBehavior.insert(.fullScreenPrimary)
    main.toolbarStyle = .unifiedCompact
    let toolbar = NSToolbar(identifier: "Workspace")
    toolbar.delegate = self
    toolbar.displayMode = .iconOnly
    main.toolbar = toolbar
    main.title = "Fox"
    workspace.commands = catalog()
    workspace.changed = { [weak self] in
      guard let self else { return }
      scheduleSave()
      main.title = workspace.current?.title ?? "Fox"
      main.appearance = workspace.appearance
      main.subtitle =
        workspace.shell.projects.first { $0.id == workspace.current?.projectID }?.name ?? ""
    }
  }
  func start() {
    main.setContentSize(NSSize(width: 1230, height: 820))
    installMenus()
    main.center()
    main.setFrameAutosaveName("FoxWorkspace")
    let center = NSWorkspace.shared.notificationCenter
    center.addObserver(
      self, selector: #selector(sleeping), name: NSWorkspace.willSleepNotification, object: nil)
    center.addObserver(
      self, selector: #selector(awake), name: NSWorkspace.didWakeNotification, object: nil)
    center.addObserver(
      self, selector: #selector(accessibilityChanged),
      name: NSWorkspace.accessibilityDisplayOptionsDidChangeNotification, object: nil)
    shellTask = Task { [weak workspace] in
      guard let server = workspace?.server else { return }
      do {
        for try await shell in server.shell() {
          guard !Task.isCancelled else { return }
          workspace?.update(shell)
        }
      } catch { if workspace?.connected == true { workspace?.report(error.localizedDescription) } }
    }
    terminalTask = Task { [weak workspace] in
      guard let server = workspace?.server else { return }
      do { for try await info in server.terminals() { workspace?.terminals = info } } catch {
        workspace?.terminals = []
      }
    }
    observation = NSApp.observe(\.effectiveAppearance, options: [.new]) { [weak self] _, _ in
      Task { @MainActor in self?.appearanceChanged() }
    }
  }
  @objc private func sleeping() {
    save()
    if let server = workspace.server as? RemoteServer { Task { await server.notify(.sleep) } }
  }
  @objc private func awake() {
    if let server = workspace.server as? RemoteServer { Task { await server.notify(.wake) } }
  }
  @objc private func accessibilityChanged() { workspace.apply(workspace.p) }
  private var observation: NSKeyValueObservation?
  func appearanceChanged() {
    guard workspace.p.mode == .system else { return }
    workspace.apply(workspace.p)
    (preferences?.contentView as? Settings)?.render()
  }
  func connection(_ state: ConnectionState) {
    let w = workspace
    if case .ready(let info) = state {
      w.connected = true
      w.status.stringValue = info.name
      w.status.toolTip = info.name + " · " + info.version
      w.report("")
      Task { [weak w] in
        do {
          if let list = try await w?.server.providers() {
            w?.providers = list
            if w?.hasShell == true { w?.displayTab() }
          }
        } catch { w?.report(error.localizedDescription) }
      }
    } else {
      w.connected = false
      w.status.stringValue = "Offline"
      switch state {
      case .connecting: if w.warning.isEmpty { w.report("Connecting…") }
      case .waiting: w.report("Connection lost. Retrying… Your drafts are saved.")
      case .needsPairing: w.report("Pair again from File → Connect to Server…")
      case .failed(let message): w.report(message)
      case .ready: break
      }
    }
    for host in w.panes.values { (host.content as? Conversation)?.online = w.connected }
  }
  func scheduleSave() {
    guard destination != nil else { return }
    saveTask?.cancel()
    saveTask = Task { [weak self] in
      do { try await Task.sleep(for: .milliseconds(350)) } catch { return }
      self?.save()
    }
  }
  func save() {
    guard let destination else { return }
    let defaults = UserDefaults.standard
    defaults.set(try? JSONEncoder().encode(workspace.p), forKey: "appearance")
    if let workspaceKey, let data = try? SavedWorkspace(workspace).sealed(using: workspaceKey) {
      defaults.set(data, forKey: destination.key)
    }
  }
  func showSettings() {
    if preferences == nil {
      let window = NSWindow(
        contentRect: NSRect(x: 0, y: 0, width: 570, height: 275),
        styleMask: [.titled, .closable], backing: .buffered, defer: false)
      window.title = "Settings"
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
    let services = NSMenu(title: "Services")
    app.addItem(withTitle: "Services", action: nil, keyEquivalent: "").submenu = services
    NSApp.servicesMenu = services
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
      withTitle: "Enter Full Screen", action: #selector(NSWindow.toggleFullScreen(_:)),
      keyEquivalent: "f"
    ).keyEquivalentModifierMask = [.command, .control]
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
    add("File", "Connect to Server…") { a, _ in a.disconnect?() }
    add("File", "Sign Out") { a, w in
      guard let server = w.server as? RemoteServer else { return }
      Task {
        do {
          try await server.signOut()
          #if FOX_STORE
          a.signedOut?()
          #else
          UserDefaults.standard.removeObject(forKey: "destination")
          #endif
          a.disconnect?()
        } catch { w.report(error.localizedDescription) }
      }
    }
    add("File", "New Chat", "n") { _, w in
      if w.terminal != nil { w.addTerminal(tab: true) } else { w.newChat() }
    }
    add("File", "Add Project…") { _, w in w.addProject() }
    add("Chat", "Rename Chat…") { _, w in
      if let chat = w.shell.chats.first(where: { $0.id == w.selected?.chatID }) { w.rename(chat) }
    }
    add("Chat", "Archive Chat") { _, w in
      if let chat = w.shell.chats.first(where: { $0.id == w.selected?.chatID }) { w.archive(chat) }
    }
    add("Chat", "Restore Last Archived Chat") { _, w in w.restoreLast() }
    add("Pane", "Codex Terminal") { _, w in w.addTerminal(agent: .codex) }
    add("Pane", "Claude Code Terminal") { _, w in w.addTerminal(agent: .claude) }
    add("File", "New Tab", "t") { _, w in w.newChat() }
    add("File", "Close Tab", "w") { a, w in
      if NSApp.currentEvent?.isARepeat == true { return }
      if NSApp.keyWindow !== a.main {
        NSApp.keyWindow?.performClose(nil)
      } else if w.palette != nil {
        w.hidePalette()
      } else if w.overlay {
        w.toggleSidebar()
      } else if w.zoomed != nil {
        w.toggleZoom(w.selected)
      } else if w.leaves.count > 1, let key = w.selected {
        w.closePane(key)

      } else if let id = w.tabs.active, w.tabs.ids.count > 1 {
        w.close(id)
      } else {
        a.main.close()
      }
    }
    add("File", "Close Window", "w", [.shift, .command]) { _, _ in NSApp.keyWindow?.close() }
    add("Pane", "Find in Terminal…", "f") { _, w in
      guard let terminal = w.terminal else { return }
      w.prompt(
        "Find in Terminal", "Search the visible terminal.", terminal.searchText, submit: "Find"
      ) { terminal.searchText = $0 }
    }
    add("Pane", "Clear Terminal Search") { _, w in w.terminal?.searchText = "" }
    add("View", "Command Palette…", "p", [.command, .shift]) { _, w in w.showPalette() }
    add("View", "Search…", "k") { a, w in
      a.main.makeKeyAndOrderFront(nil)
      w.showPalette()
    }
    add("View", "Toggle Sidebar", "b") { _, w in w.toggleSidebar() }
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
      w.overlay = w.compact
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
    add("Chat", "Next Chat Needing Attention", ";") { _, w in
      if let next = w.shell.chats.first(where: { $0.status == .needsYou && $0.id != w.current?.id })
      {
        w.open(next.id)
      }
    }
    for n in 1...9 {
      add("Tab", "Select Tab \(n)", String(n)) { _, w in
        if w.tabs.ids.count >= n { w.open(w.tabs.ids[n - 1]) }
      }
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
    add("Chat", "Choose Model", "m", [.shift, .command]) { _, w in
      w.focused?.model.performClick(nil)
    }
    add("Chat", "Send", "\r") { _, w in w.focused?.submit() }
    add("Chat", "Queue Message") { _, w in w.focused?.submit(queue: true) }
    add("Chat", "Edit Queued Message…", String(UnicodeScalar(NSUpArrowFunctionKey)!), [.option]) {
      _, w in w.focused?.editQueue()
    }
    add("Chat", "Steer Queued Message", "\r", [.control]) { _, w in w.focused?.steerQueue() }
    add("Chat", "Stop", ".") { _, w in w.focused?.stopRun() }
    for direction in [-1, 1] {
      let key = direction < 0 ? "[" : "]"
      add("Tab", direction < 0 ? "Previous Tab" : "Next Tab", key, [.shift, .command]) { _, w in
        if w.terminal != nil && w.leaves.count > 1 {
          w.cycle(direction)
          return
        }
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
        if let id = w.tabs.active, case .split(let key, _, let ratio, _, _) = w.tabs.layout {
          w.tabs.layouts[id] = w.tabs.layout?.resized(key, ratio + CGFloat(direction) * 0.05)
        }
        w.needsLayout = true
      }
    }
    add("Pane", "Split…", "\\") { _, w in w.showPalette(panes: true) }
    add("Pane", "Split with Terminal", "d") { _, w in w.addTerminal() }
    add("Pane", "Split Down", "d", [.shift, .command]) { _, w in w.addTerminal(down: true) }
    add("Pane", "New Terminal Tab", "t", [.option, .command]) { _, w in w.addTerminal(tab: true) }
    add("Pane", "Toggle Terminal", "j") { _, w in
      if let key = w.leaves.first(where: {
        if case .terminal = $0 { return true }
        return false
      }) {
        if w.terminal != nil && w.leaves.count > 1 { w.focus(w.leaves.first) } else { w.focus(key) }
      } else {
        w.addTerminal()
      }
    }
    add("Pane", "Zoom Pane", "\r", [.shift, .command]) { _, w in w.toggleZoom(w.selected) }
    #if !FOX_STORE
    add("Pane", "Split with Browser", "j", [.shift, .command]) { _, w in w.showPanel(.web) }
    #endif
    for step in [-1, 1] {
      add(
        "Pane", step == 1 ? "Next Pane" : "Previous Pane", String(UnicodeScalar(NSF6FunctionKey)!),
        step == 1 ? [] : [.shift]
      ) { _, w in w.cycle(step) }
    }
    #if !FOX_STORE
    add("Pane", "Focus Web Address", "l", [.command, .option]) { a, w in
      if let web = w.secondary as? Browser { a.main.makeFirstResponder(web.address) }
    }
    add("Pane", "Back in Browser") { _, w in (w.secondary as? Browser)?.page?.goBack() }
    #else
    add("Fox", "Privacy Policy…") { _, _ in StoreWelcome.privacy() }
    if destination == nil { items.removeAll { $0.title == "Sign Out" } }
    #endif
    add("Pane", "Close Split", "w", [.option, .command]) { _, w in w.showPanel(nil) }
    return items
  }
}
