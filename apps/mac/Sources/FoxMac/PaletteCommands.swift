import AppKit
import FoxKit
import FoxTerm

/// The search panel finds every command of the menus. Commands that stand there under another name come only once.
extension Workspace {
  /// A command, and the row of the panel that does the same.
  static let paletteTwins: [String: [String]] = [
    "Zoom Pane": ["Zoom pane"], "Split Down": ["Split down"], "Find…": ["Find in current chat", "Find on page"],
    "Find File…": ["Go to file"], "Search Project…": ["Search project contents"], "Add Project…": ["Add project"],
    "Next Chat Needing Attention": ["Next agent that needs you"], "Mute": ["Mute", "Unmute"], "Set Up Fox…": ["Open setup"],
    "Settings…": ["Open settings"], "Split with Terminal": ["Terminal"], "Split with Browser": ["Browser"],
    "Choose Agent": ["Choose Model"], "New Tab": ["New Chat…"],
  ]

  /// They open this panel, belong to one key, or need the row that has the focus.
  static let keyOnlyCommands: Set<String> = ["Command Palette…", "Search…", "Changes or Split Terminal",
    "Steer Queued Message or Zoom Terminal", "Stop Run"]

  /// A row is also found by the name that its command has in the menus.
  static func withMenuNames(_ item: Command) -> Command {
    var item = item
    for (menu, rows) in paletteTwins where rows.contains(item.title) { item.searchTerms += " " + menu + " " + NativeStrings.text(menu) }
    return item
  }

  private static let paletteWords: [String: String] = [
    "Pull requests": "open prs merge requests reviews", "Issues": "open tickets bugs", "Workflows": "open runs automation",
    "Usage": "open cost tokens limits spending", "Commander": "open plans several projects", "Needs you": "alerts waiting questions",
    "Start triage": "triage an issue bug report broken debug help support", "Choose Model": "agent provider",
    "New Chat…": "tab thread", "Next Pane": "focus next workspace area part of the window accessibility",
    "Previous Pane": "focus previous workspace area part of the window accessibility", "Fox Help": "guide manual documentation user guide",
    "Open in program": "terminal view of this chat transcript raw output", "Larger Text": "zoom in bigger font", "Smaller Text": "zoom out font",
    "Actual Size": "zoom reset font", "Open in Favorite Editor": "checkout folder editor", "Widen Sidebar": "side list wider",
    "Narrow Sidebar": "side list smaller", "Toggle Sidebar": "side list show hide",
  ]

  func paletteCommands(beside offered: [Command]) -> [Command] {
    guard let app = owner else { return [] }
    let shown = Set(offered.map(\.title))
    var seen = Set<String>()
    return commands.compactMap { command in
      let title = command.title
      guard seen.insert(title).inserted, !shown.contains(title), !Self.keyOnlyCommands.contains(title),
        !title.hasPrefix("Select Tab "), Self.paletteTwins[title]?.contains(where: shown.contains) != true,
        !["Choose Agent", "New Tab"].contains(title)
      else { return nil }
      let state = app.menuState(title)
      guard state.enabled else { return nil }
      var run = command.run
      // Opening the palette takes focus from the message row.
      if title == "Copy Message", let chat = focused, let copy = chat.transcript.copyFocusedRowAction {
        run = { [weak self, weak chat] in
          if let chat, self?.focused === chat { copy() } else { command.run() }
        }
      }
      return Command("Actions", state.title ?? title, command.key, command.flags, icon: Self.paletteIcon(command.group),
        searchTerms: [title, command.group, Self.paletteWords[title] ?? ""].joined(separator: " "), checked: state.checked == true, run)
    }.map(Self.withMenuNames)
  }

  private static func paletteIcon(_ group: String) -> String {
    switch group {
    case "File": "doc"
    case "Edit": "pencil"
    case "View": "macwindow"
    case "Chat": "bubble.left"
    case "Tab": "square.on.square"
    case "Pane": "rectangle.split.2x1"
    case "Terminal": "terminal"
    case "Help": "questionmark.circle"
    default: "command"
    }
  }

  func terminalResults(_ phrase: String) -> [Command] {
    terminals.filter { PaletteMatch.rank($0.label, phrase) != nil }.map { terminalRow($0) }
  }

  func terminalRow(_ info: TerminalInfo, subtitle: String? = nil, searchTerms: String = "") -> Command {
    let detail = subtitle ?? shell.chats.first { $0.id == info.threadId }?.title ?? (info.cwd as NSString).lastPathComponent
    return Command("Terminals", info.label, icon: "terminal", subtitle: detail, searchTerms: searchTerms) { [weak self] in
      guard let self else { return }
      guard terminals.contains(where: { $0.threadId == info.threadId && $0.terminalId == info.terminalId }) else {
        report("The terminal has ended.")
        return
      }
      resumeWorkspaceTerminal(chat: info.threadId, terminal: info.terminalId)
    }
  }

  /// The terminal that gets the keys again once the search panel is closed.
  var commandTerminal: TerminalView? {
    terminal ?? (palette == nil ? nil : selected.flatMap { panes[$0]?.content as? TerminalView })
  }
}

extension Look {
  /// The canvas of the theme with its accent, as a small circle.
  func swatch(dark: Bool) -> NSImage? {
    guard let colors = dark ? self.dark ?? light : light ?? self.dark else { return nil }
    return NSImage(size: NSSize(width: 16, height: 16), flipped: false) { rect in
      let circle = NSBezierPath(ovalIn: rect.insetBy(dx: 1, dy: 1))
      NSGraphicsContext.saveGraphicsState()
      circle.addClip()
      NSColor(rgb: colors.canvas).setFill()
      rect.fill()
      NSColor(rgb: colors.accent).setFill()
      NSRect(x: rect.midX, y: rect.minY, width: rect.width / 2, height: rect.height).fill()
      NSGraphicsContext.restoreGraphicsState()
      NSColor(rgb: colors.line).setStroke()
      circle.stroke()
      return true
    }
  }
}
