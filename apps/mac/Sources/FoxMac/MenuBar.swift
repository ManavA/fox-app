import AppKit
import FoxKit

/// The menu bar by command title. Commands that are not named here stay in the palette and keep their keys.
enum MenuEntry: ExpressibleByStringLiteral, Sendable {
  case line
  case command(String)
  case system(String, String, String, NSEvent.ModifierFlags)
  case sub(String, [MenuEntry])

  init(stringLiteral value: String) { self = value == "-" ? .line : .command(value) }

  static func system(_ title: String, _ action: String, _ key: String = "") -> Self {
    .system(title, action, key, .command)
  }

  static let edit: [MenuEntry] = [
    .system("Undo", "undo:", "z"), .system("Redo", "redo:", "Z"), "-",
    .system("Cut", "cut:", "x"), .system("Copy", "copy:", "c"), .system("Paste", "paste:", "v"),
    .system("Paste as Text", "pasteAsPlainText:", "v", [.command, .option, .shift]), .system("Delete", "delete:"),
    .system("Select All", "selectAll:", "a"), "-",
    "Find…", "Find Next", "Find Previous", "-",
    .sub("Speech", [.system("Start Speaking", "startSpeaking:"), .system("Stop Speaking", "stopSpeaking:")]),
  ]

  static let bar: [(title: String, entries: [MenuEntry])] = [
    ("File", [
      "New Chat…", "New Tab", "New Window", "Add Project…", "Quick Entry…", "-",
      "Find File…", "Open in Favorite Editor", "Open Prompt Link…", "Recovered Drafts…", "-",
      .sub("Connections", ["Connections…", "Connect a Phone…", "Add Computer…", "Connect to Server…", "Fox Connect…", "-", "Sign Out"]), "-",
      "Reopen Closed Tab", "Close Tab", "Close", "Close Window",
    ]),
    ("Edit", edit),
    ("View", [
      "Search…", "Command Palette…", "Search Project…", "-",
      "Toggle Sidebar", .sub("Show in Sidebar", ChatFilters.titles.map { .command("Sidebar: " + $0) }), "-",
      .sub("Changes", ["Changes", "-"] + ChangesScope.allCases.map { .command("Changes: " + $0.rawValue) }
        + ["-", "Unified Diff", "Side-by-Side Diff", "-", "Changes Actions…"]),
      "Files",
      "Needs you",
      .sub("Pages", ["Pull requests", "Issues", "Commander", "Project Issues…", "Workflows", "Usage", "FoxDB"]), "-",
      "Larger Text", "Smaller Text", "Actual Size", "-",
      "Enter Full Screen",
    ]),
    ("Chat", [
      "Stop", "Stop everything", "Continue everything that I stopped", "Next Chat Needing Attention", "-",
      "Choose Model", "Plan mode", "Attach Files…", "-",
      "Rename Chat…", "Mark done", "Snooze…", "Archive Chat", "Delete…", "-",
      .sub("Group", ["New Group…", "Add to Group…", "Remove from Group", "-", "Rename Group…", "Dissolve Group", "-",
        "Stop Agent Group…"]),
      .sub("More", ["Choose Thinking", "Dictate or Stop Dictation", "Not done", "Wake", "-", "Open in program", "Chat Outline", "Change Chat Detail", "Keep full history", "Copy Message", "First Message",
        "Latest Message", "Previous message", "Next message", "-", "Mark as Read", "Mark as Unread", "Restore Last Archived Chat", "-",
        "Allow Computer Control…", "Turn Off Computer Control", "Stop Computer Control"]),
    ]),
    ("Tab", [
      "Next Tab", "Previous Tab", "-", "Rename", "Mute", "Move tab left", "Move tab right", "Move Tab to New Window", "Move to main window", "-",
      "Close others", "Close to the right", "Close unused tabs",
    ]),
    ("Pane", [
      "Split…", "Split with Terminal", "Split Down", "Split with Browser", "Close Split", "-",
      "Next Pane", "Previous Pane", "Zoom Pane", "Equalize Pane Sizes", "-",
      .sub("Move Pane", ["Move Pane to Left", "Move Pane to Right", "Move Pane to Top", "Move Pane to Bottom", "-",
        "Swap with Next Pane", "-", "Move Pane to New Tab", "Move Pane to New Window"]),
      .sub("Browser", ["Focus Web Address", "Reload Preview", "Reload Without Cache", "Back in Browser", "Forward in Browser"]),
    ]),
    ("Terminal", [
      "New Terminal Tab", "Quick Terminal", "Toggle Terminal", "-",
      "Codex Terminal", "Claude Code Terminal", "Terminal Layouts…", "-",
      "Rename Terminal…", "Clear Screen", "Clear History", "Terminal Copy Mode", "-",
      "Confirm Terminal Close", "Confirm Terminal Paste",
    ]),
    ("Window", [
      .system("Minimize", "performMiniaturize:", "m"), .system("Zoom", "performZoom:"),
      "-", "Reopen tabs and panes at launch", "-", .system("Bring All to Front", "arrangeInFront:"),
    ]),
    ("Help", [
      "Fox Help", "Keyboard shortcuts", "-", "Set Up Fox…", "Show the walkthrough", "See what else Fox can do", "-",
      "Check for Updates…",
      "Source Control & Issues Settings…", "Access Settings…", "Diagnostics…", "Privacy Policy…",
    ]),
  ]

  static let app: [MenuEntry] = {
    #if FOX_STORE
      [.command("About " + clientName), "-", "Settings…"]
    #else
      [.command("About " + clientName), "Check for Updates…", "-", "Settings…"]
    #endif
  }()
}

private enum ChatFilters {
  static let titles = SourceList.Filter.allCases.map(\.rawValue)
}

extension Application {
  func installMenus() {
    #if !FOX_STORE
      root.snapshots.configure(root)
    #endif
    let bar = AppMenu()
    bar.allowsBareKeys = { [weak self] in self?.allowsBareMenuKeys ?? true }
    var rows = [String: Int]()
    for (index, command) in workspace.commands.enumerated() where rows[command.title] == nil { rows[command.title] = index }
    var placed = Set<String>()
    var home = [String: NSMenu]()

    func item(_ index: Int) -> NSMenuItem {
      let command = workspace.commands[index]
      // "Sidebar: Snoozed" stands in a menu that already says so.
      let name = ["Sidebar: ", "Changes: "].first(where: command.title.hasPrefix).map { String(command.title.dropFirst($0.count)) }
      let item = NSMenuItem(title: NativeStrings.text(name ?? command.title), action: #selector(self.command(_:)),
        keyEquivalent: command.menuKey)
      item.keyEquivalentModifierMask = command.flags
      item.target = self
      item.tag = index
      return item
    }
    func fill(_ menu: NSMenu, _ entries: [MenuEntry]) {
      menu.delegate = self
      var line = false
      func add(_ item: NSMenuItem) {
        if line, !menu.items.isEmpty { menu.addItem(.separator()) }
        line = false
        menu.addItem(item)
      }
      for entry in entries {
        switch entry {
        case .line: line = true
        case .command(let title):
          guard let index = rows[title] else { continue }
          placed.insert(title)
          add(item(index))
        case .system(let title, let action, let key, let flags):
          let item = NSMenuItem(title: NativeStrings.text(title), action: NSSelectorFromString(action), keyEquivalent: key)
          item.keyEquivalentModifierMask = flags
          add(item)
        case .sub(let title, let entries):
          let menu = NSMenu(title: NativeStrings.text(title))
          fill(menu, entries)
          guard !menu.items.isEmpty else { continue }
          let item = NSMenuItem(title: menu.title, action: nil, keyEquivalent: "")
          item.submenu = menu
          add(item)
        }
      }
    }
    func menu(_ title: String, _ entries: [MenuEntry]) -> NSMenu {
      let menu = NSMenu(title: NativeStrings.text(title))
      fill(menu, entries)
      home[title] = menu
      guard !menu.items.isEmpty else { return menu }
      bar.addItem(withTitle: menu.title, action: nil, keyEquivalent: "").submenu = menu
      return menu
    }

    let app = menu(clientName, MenuEntry.app)
    let services = NSMenu(title: NativeStrings.text("Services"))
    app.addItem(.separator())
    app.addItem(withTitle: services.title, action: nil, keyEquivalent: "").submenu = services
    NSApp.servicesMenu = services
    app.addItem(.separator())
    func system(_ title: String, _ action: Selector, _ key: String, _ flags: NSEvent.ModifierFlags = .command) {
      app.addItem(withTitle: NativeStrings.text(title), action: action, keyEquivalent: key).keyEquivalentModifierMask = flags
    }
    system("Hide \(clientName)", #selector(NSApplication.hide(_:)), "h")
    system("Hide Others", #selector(NSApplication.hideOtherApplications(_:)), "h", [.command, .option])
    system("Show All", #selector(NSApplication.unhideAllApplications(_:)), "")
    app.addItem(.separator())
    #if !FOX_STORE
      if root.quitEverything != nil {
        let item = NSMenuItem(title: NativeStrings.text("Quit and Stop Everything…"), action: #selector(stopEverythingAndQuit),
          keyEquivalent: "q")
        item.keyEquivalentModifierMask = [.command, .option]
        item.target = self
        app.addItem(item)
      }
    #endif
    system("Quit \(clientName)", #selector(NSApplication.terminate(_:)), "q")
    for (title, entries) in MenuEntry.bar {
      let menu = menu(title, entries)
      if title == "Window" { NSApp.windowsMenu = menu }
      if title == "Help" { NSApp.helpMenu = menu }
    }
    if let edit = home["Edit"] {
      let plain = NSMenuItem(title: NativeStrings.text("Paste as Text"), action: NSSelectorFromString("pasteAsPlainText:"), keyEquivalent: "v")
      plain.keyEquivalentModifierMask = [.command, .shift]
      plain.isHidden = true
      plain.allowsKeyEquivalentWhenHidden = true
      edit.addItem(plain)
    }
    for (title, index) in rows where !placed.contains(title) && !workspace.commands[index].key.isEmpty {
      let item = item(index)
      item.isHidden = true
      item.allowsKeyEquivalentWhenHidden = true
      (home[workspace.commands[index].group] ?? app).addItem(item)
    }
    NSApp.mainMenu = bar
  }

  #if !FOX_STORE
    @objc func stopEverythingAndQuit() { root.quitEverything?() }
  #endif

  func openKeyboardHelp() {
    root.openSettings(.keyboard)
    guard let window = root.preferences, let content = window.contentView else { return }
    content.layoutSubtreeIfNeeded()
    func field(_ view: NSView) -> NSTextField? {
      if let field = view as? NSTextField, field.isEditable, !field.isHiddenOrHasHiddenAncestor { return field }
      return view.subviews.lazy.compactMap(field).first
    }
    if let field = field(content) { window.makeFirstResponder(field) }
  }
}

struct MenuState: Equatable {
  var enabled = true
  var checked: Bool?
  var title: String?
  var reason: String?
}

extension Application: NSMenuItemValidation {
  func validateMenuItem(_ item: NSMenuItem) -> Bool {
    guard item.action == #selector(command(_:)), workspace.commands.indices.contains(item.tag) else { return true }
    let title = workspace.commands[item.tag].title
    let state = menuState(title)
    if let checked = state.checked { item.state = checked ? .on : .off }
    if let name = state.title { item.title = name }
    item.toolTip = state.reason
    return state.enabled
  }

  func menuState(_ title: String) -> MenuState {
    if let enabled = popupBrowser?.offers(title) { return .init(enabled: enabled) }
    var state = ownMenuState(title)
    state.reason = workspace.chatCommandBlock(title)
    if let command = workspace.commands.first(where: { $0.title == title }), !mayRun(command.group, title) { state.enabled = false }
    return state
  }

  private func ownMenuState(_ title: String) -> MenuState {
    let w = workspace, chat = w.focused
    let chats = w.sidebarActionChats
    func snoozed(_ chat: Chat) -> Bool { chat.isAsleep }
    switch title {
    case "Confirm Terminal Close": return .init(checked: w.confirmsTerminalClose)
    case "Confirm Terminal Paste": return .init(checked: w.confirmsTerminalPaste)
    case "Reopen tabs and panes at launch": return .init(checked: root.workspace.p.restore)
    case "Enter Full Screen":
      return .init(title: NativeStrings.text(main.styleMask.contains(.fullScreen) ? "Exit Full Screen" : title))
    case "Toggle Sidebar":
      let shown = w.compact ? w.overlay : w.tabs.sidebar
      return .init(title: NativeStrings.text(shown ? "Hide Sidebar" : "Show Sidebar"))
    case "Unified Diff", "Side-by-Side Diff":
      guard let inspector = w.inspector, inspector.showingChanges else { return .init(enabled: false, checked: false) }
      return .init(checked: inspector.sideBySide == (title == "Side-by-Side Diff"))
    case "Changes Actions…": return .init(enabled: w.inspector?.showingChanges == true)
    case "Plan mode", "Normal mode":
      let mode = chat?.draft.newChat?.interactionMode ?? chat?.existingCheckout?.interactionMode ?? "default"
      return .init(enabled: chat.map { $0.online && !$0.working } == true, checked: chat != nil && mode == (title == "Plan mode" ? "plan" : "default"))
    case "Keep full history": return .init(enabled: chat != nil, checked: chat?.draft.keepFullHistory == true)
    case "Stop everything": return .init(enabled: !w.runningChats.isEmpty)
    case "Continue everything that I stopped": return .init(enabled: !w.continuableChats.isEmpty)
    case "Stop": return .init(enabled: chat?.working == true)
    case "Next Chat Needing Attention":
      return .init(enabled: w.sidebar.attentionChats.contains { $0.id != w.current?.id })
    case "Attach Files…", "Choose Model", "Choose Thinking", "Chat Outline":
      return .init(enabled: chat != nil)
    case "Copy Message": return .init(enabled: chat?.transcript.copyMessageAction != nil)
    case "First Message", "Latest Message", "Previous message", "Next message":
      return .init(enabled: chat != nil && chat?.program == nil)
    case "Open in program":
      return .init(enabled: chat != nil, title: NativeStrings.text(chat.map { w.isShownInProgram($0.id) } == true ? "Continue in Fox view" : title))
    case "Rename Chat…", "Archive Chat", "Delete…", "Snooze…", "Mark as Read", "New Group…", "Add to Group…":
      return .init(enabled: !chats.isEmpty)
    case "Mark done": return .init(enabled: chats.contains { $0.settledOverride != "settled" })
    case "Not done": return .init(enabled: chats.contains { $0.settledOverride == "settled" })
    case "Wake": return .init(enabled: chats.contains(where: snoozed))
    case "Remove from Group", "Rename Group…", "Dissolve Group":
      return .init(enabled: chats.contains { $0.namedGroup != nil })
    case "Reopen Closed Tab": return .init(enabled: !w.tabs.recentlyClosed.isEmpty)
    case "Rename Terminal…", "Clear Screen", "Clear History", "Terminal Copy Mode":
      return .init(enabled: w.commandTerminal != nil || title == "Clear History" && w.palette == nil)
    case "Clear Terminal Search": return .init(enabled: w.selected.flatMap { w.panes[$0]?.finding } == true)
    case "Open Inspected File in Editor": return .init(enabled: w.inspector != nil)
    case "Remove Attachments": return .init(enabled: chat?.draft.files.isEmpty == false)
    case "Queue Message", "Send", "Steer Message":
      let ready = chat.map { !$0.draft.text.isEmpty || !$0.draft.files.isEmpty } == true
      return .init(enabled: w.palette == nil || ready && (title == "Send" || chat?.working == true))
    case "Edit Queued Message…":
      return .init(enabled: w.palette == nil || chat?.queuedComposerItems.isEmpty == false)
    case "Steer Queued Message":
      return .init(enabled: chat?.queuedSteer != nil)
    case "Open Worker Request": return .init(enabled: chat?.workerApprovals.current != nil)
    case "Resume Chat": return .init(enabled: chat?.canResume == true)
    case "Previous Prompt", "Next Prompt", "Show Suggestions", "Change Chat Detail": return .init(enabled: chat != nil && chat?.program == nil)
    case "Close Split": return .init(enabled: w.leaves.count > 1)
    case "Undo Pane Move": return .init(enabled: w.canUndoMove)
    case "Widen Sidebar", "Narrow Sidebar": return .init(enabled: !w.compact && w.tabs.sidebar)
    case "Stop Agent Group…": return .init(enabled: w.selected?.chatID.map { w.shell.team($0).count > 1 } == true)
    case "Restore Last Archived Chat": return .init(enabled: !w.archived.isEmpty)
    case "Focus Web Address", "Reload Preview": return .init(enabled: w.leaves.contains(where: \.isBrowser))
    case "Reload Without Cache", "Back in Browser", "Forward in Browser": return .init(enabled: w.focusedBrowser != nil)
    case "Next Pane", "Previous Pane": return .init(enabled: w.areas.count > 1)
    case "Swap with Next Pane", "Equalize Pane Sizes":
      return .init(enabled: w.leaves.count > 1)
    default: break
    }
    if title.hasPrefix("Sidebar: ") { return .init(checked: "Sidebar: " + w.sidebar.filter.rawValue == title) }
    for (name, action) in [("Move tab left", TabAction.moveLeft), ("Move tab right", .moveRight), ("Close others", .closeOthers),
      ("Close to the right", .closeRight), ("Rename", .rename), ("Mute", .mute)] where name == title {
      return .init(enabled: w.tabs.active.map { w.canPerform(action, on: $0) } == true)
    }
    #if !FOX_STORE
      if title == "Check for Updates…" {
        guard let updater = root.workspace.updater else { return .init() }
        switch updater.state {
        case .downloading, .checking, .installing: return .init(title: updater.text)
        case .ready: return .init(title: NativeStrings.text("Restart to Update…"))
        default: return .init(title: NativeStrings.text(title))
        }
      }
    #endif
    return .init()
  }
}
