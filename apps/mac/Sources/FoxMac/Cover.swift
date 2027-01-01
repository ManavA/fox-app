import AppKit

/// What lies over the chats now.
enum Cover { case window, page }

/// The one guard for menus and shortcuts: no command reaches a chat, a tab or a terminal that a page covers.
extension Application {
  var cover: Cover? {
    if main.contentView !== workspace { return .window }
    return workspace.page != nil || workspace.usageSheet != nil ? .page : nil
  }

  func mayRun(_ group: String, _ title: String) -> Bool {
    if workspace.chatCommandBlock(title) != nil { return false }
    if Self.sending.contains(title), let key = NSApp.keyWindow, key !== main { return false }
    if workspace.usageSheet != nil, ["Next Pane", "Previous Pane"].contains(title) { return false }
    if root.firstRun != nil, ["Show the walkthrough", "See what else Fox can do"].contains(title) { return false }
    switch cover {
    case nil: return true
    case .window: return Self.ofTheApp.contains(title) || title.hasPrefix("About ") || group == "Help"
    case .page:
      switch group {
      case "Chat": return Self.chatCommandsOnPages.contains(title)
      case "Tab": return title.hasPrefix("Select Tab ") || ["Next Tab", "Previous Tab"].contains(title)
      case "Pane": return ["Quick Terminal", "New Terminal Tab", "Codex Terminal", "Claude Code Terminal",
        "Confirm Terminal Close", "Confirm Terminal Paste", "Next Pane", "Previous Pane"].contains(title)
      case "Terminal": return false
      default: return !["Find Next", "Find Previous"].contains(title)
      }
    }
  }

  private static let sending: Set<String> = ["Send", "Queue Message", "Steer Message", "Steer Queued Message",
    "Steer Queued Message or Zoom Terminal"]
  private static let ofTheApp: Set<String> = ["Settings…", "Check for Updates…", "Close Tab", "Close", "Close Window",
    "Larger Text", "Smaller Text", "Actual Size", "Enter Full Screen", "Reopen tabs and panes at launch", "Connect to Server…", "Sign Out",
    "Source Control & Issues Settings…", "Access Settings…", "Diagnostics…", "Privacy Policy…",
    "Turn Off Computer Control", "Stop Computer Control"]
  /// These lead to another chat, or act on the chats that are chosen in the sidebar.
  private static let chatCommandsOnPages: Set<String> = ["Next Chat Needing Attention", "Start triage", "Restore Last Archived Chat",
    "Rename Chat…", "Archive Chat", "Mark done", "Not done", "Delete…", "Snooze…", "Wake", "Mark as Read", "New Group…",
    "Add to Group…", "Remove from Group", "Rename Group…", "Dissolve Group", "Stop Run", "Stop everything",
    "Continue everything that I stopped", "Allow Computer Control…",
    "Turn Off Computer Control", "Stop Computer Control"]
}

extension Workspace {
  func chatCommandBlock(_ title: String) -> String? {
    if Self.sidebarChatWrites.contains(title) {
      return sidebarActionChats.lazy.compactMap { self.chatWriteBlock($0.id) }.first
    }
    if title == "Restore Last Archived Chat" { return archived.last.flatMap { chatWriteBlock($0) } }
    if title == "Steer Queued Message or Zoom Terminal", terminal != nil { return nil }
    guard Self.focusedChatWrites.contains(title), let id = focused?.id ?? contextChat?.id else { return nil }
    return chatWriteBlock(id)
  }

  private static let sidebarChatWrites: Set<String> = ["Archive Chat", "Mark as Read", "New Group…", "Add to Group…",
    "Remove from Group", "Rename Group…", "Dissolve Group", "Snooze…", "Wake", "Mark done", "Not done", "Delete…"]
  private static let focusedChatWrites = Set(["Stop", "Stop Run", "Stop Agent Group…", "Steer Message",
    "Steer Queued Message", "Steer Queued Message or Zoom Terminal", "Rename Chat…", "Mark as Unread", "Open Worker Request", "Open in program",
    "Resume Chat", "Normal mode", "Plan mode", "Keep full history", "Attach Files…", "Remove Attachments",
    "Dictate or Stop Dictation", "Choose Agent", "Choose Model", "Choose Thinking", "Send", "Queue Message",
    "Edit Queued Message…", "Stash prompt", "Show stash"])
    .union(ModelPickerShortcut.allCases.map(\.title))

  /// A shortcut of the shared list may act on the chat directly. Behind a page only those with a guarded command remain.
  func coveredKeyboardCommand(_ id: String) -> Bool? {
    guard let app = owner, let cover = app.cover else { return nil }
    if id == "workspace.closeTab" {
      performCommand(usesWorkspaceTabs ? "Close Tab" : "Close")
      return true
    }
    if let title = keybindingCommand(id), let command = commands.first(where: { $0.title == title }) {
      guard app.mayRun(command.group, title) else { return false }
      return nil
    }
    let passes = ["chat.", "thread.jump.", "thread.next", "thread.previous", "thread.recent.", "navigation.", "usage.", "theme",
      "appearance.", "agent.", "terminal.next", "terminal.previous"]
    let needsChat = ["chat.citeSelection", "thread.nextTurn", "thread.previousTurn", "terminal.nextCommand", "terminal.previousCommand"]
    return cover == .page && passes.contains(where: id.hasPrefix) && !needsChat.contains(id) ? nil : false
  }
}
