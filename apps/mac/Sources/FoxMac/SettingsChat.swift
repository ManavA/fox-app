import AppKit
import FoxKit

enum ChatDetail: String, Codable, CaseIterable {
  case brief, normal, everything

  var title: String { rawValue.capitalized }

  func opensGroup(stepCount: Int) -> Bool {
    self == .everything || (self == .normal && stepCount <= 5)
  }
}

enum FollowUpBehavior: String, Codable, CaseIterable {
  case steer, queue

  var title: String { rawValue.capitalized }

  func delivery(runID: String?, reversed: Bool = false) -> Delivery {
    guard let runID else { return .queue }
    return (self == .steer) != reversed ? .steer(runID: runID) : .queue
  }
}

enum ScreenReaderAnnouncements: String, Codable, CaseIterable {
  case status, messages, everything

  var title: String {
    switch self {
    case .status: "Status only"
    case .messages: "Status and messages"
    case .everything: "Everything"
    }
  }
}

enum DiffColors: String, Codable, CaseIterable {
  case redGreen = "red-green"
  case blueOrange = "blue-orange"

  var title: String { self == .redGreen ? "Red & green" : "Blue & orange" }
}

enum ToolCallVisibility: String, Codable, CaseIterable {
  case showAll, hideSuccessful, hideAll, zen

  var title: String {
    switch self {
    case .showAll: "Show all"
    case .hideSuccessful: "Hide successful"
    case .hideAll: "Hide all"
    case .zen: "Zen"
    }
  }

  func hidesWork(_ row: ChatMessage) -> Bool {
    guard self != .showAll, row.role == .tool || row.role == .diff else { return false }
    if case .approval = row.detail { return false }
    if case .questions = row.detail { return false }
    if case .tool(_, _, let status) = row.detail, let status, status != 0 { return false }
    if row.state == .failed || row.state == .interrupted || row.state == .waiting { return false }
    return self == .zen || self == .hideAll || row.state == .completed && !row.streaming
  }
}

enum SendShortcut: String, Codable, CaseIterable {
  case enter
  case multiline = "mod-enter-multiline"
  case modifier = "mod-enter"

  var title: String {
    switch self {
    case .enter: "Enter"
    case .multiline: "⌘ + Enter for multiline prompts"
    case .modifier: "⌘ + Enter always"
    }
  }

  func requiresModifier(_ prompt: String) -> Bool {
    self == .modifier || (self == .multiline && prompt.contains(where: \.isNewline))
  }
}

extension Settings {
  func composerSettings(_ rows: SettingsRows) {
    rows.section("Composer")
    rows.toggle(
      "Rich text composer", state: "Show formatted Markdown as you type.",
      on: workspace.p.richTextComposer != false
    ) { [weak self] enabled in self?.change { $0.richTextComposer = enabled } }
    let sendKey = Choice(
      "Send shortcut", SendShortcut.allCases.map(\.title), workspace.p.effectiveSendShortcut.title
    ) { [weak self] title in
      guard let mode = SendShortcut.allCases.first(where: { $0.title == title }) else { return }
      self?.change {
        $0.sendShortcut = mode
        $0.sendReturn = mode != .modifier
      }
    }
    rows.picker(
      "Send shortcut", sendKey, state: "Choose when Enter sends a prompt or inserts a new line.")
    rows.toggle(
      "Resize image attachments",
      state: "Scale attached images to at most 2000px on the longest edge. Turn off to keep original dimensions up to 10 MB; some providers reject oversized images in long chats. Saved on this device.",
      on: workspace.p.resizeImageAttachments != false
    ) { [weak self] resize in self?.change { $0.resizeImageAttachments = resize } }
    if targetRow == "Show skills in slash menu" { composerAdvancedExpanded = true }
    let advanced = rows.action(composerAdvancedExpanded ? "Hide" : "Show", for: "Advanced") {
      [weak self] in
      guard let self else { return }
      composerAdvancedExpanded.toggle()
      render()
    }
    rows.item("Advanced", controls: [advanced])
    if composerAdvancedExpanded {
      rows.toggle(
        "Show skills in slash menu", state: "Include the agent’s skills in the slash menu.",
        on: workspace.p.showSkillsInSlashMenu != false
      ) { [weak self] visible in self?.change { $0.showSkillsInSlashMenu = visible } }
    }
    rows.section("Follow-ups")
    let behaviors = FollowUpBehavior.allCases
    rows.picker(
      "Follow-up behavior",
      Choice(
        "Follow-up behavior", behaviors.map(\.title),
        (workspace.p.followUpBehavior ?? .steer).title
      ) { [weak self] title in
        guard let value = behaviors.first(where: { $0.title == title }) else { return }
        self?.change { $0.followUpBehavior = value }
      },
      state: "Queue follow-ups while the agent runs or steer the current run. Press ⌘ + Enter to do the opposite for one message.")
    rows.section("Window")
    rows.toggle("Tabs", state: "", on: workspace.p.showTabs != false) { [weak self] visible in
      self?.change { $0.showTabs = visible }
    }
    rows.section("Opening chats")
    rows.toggle(
      "Open chats at your last message",
      state: "Show your last message at the top with the reply below it, instead of jumping to the end.",
      on: workspace.p.openChatAtLastMessage == true
    ) { [weak self] atLastMessage in self?.change { $0.openChatAtLastMessage = atLastMessage } }
    rows.section("Activity")
    let levels = ChatDetail.allCases
    rows.picker(
      "Chat detail",
      Choice("Chat detail", levels.map(\.title), (workspace.p.chatDetail ?? .normal).title) {
        [weak self] title in
        guard let value = levels.first(where: { $0.title == title }) else { return }
        self?.change { $0.chatDetail = value }
      },
      state: "How much of the agent’s work a chat shows. Brief folds steps into summaries. Normal shows thinking and each step. Everything opens it all.")
    let visibility = ToolCallVisibility.allCases
    rows.picker(
      "Tool calls in chat",
      Choice("Tool calls in chat", visibility.map(\.title), (workspace.p.toolCallVisibility ?? .showAll).title) {
        [weak self] title in self?.change { $0.toolCallVisibility = visibility.first { $0.title == title } }
      },
      state: "Hide the commands, edits, and searches agents run. Hide successful keeps failures. Zen shows only final answers. Approvals, questions, and errors always show.")
    rows.section("Diffs & pull requests")
    let layouts = DiffLayoutPreference.allCases
    rows.picker(
      "Diff layout",
      Choice("Diff layout", layouts.map(\.title), (workspace.p.diffLayout ?? .stacked).title) {
        [weak self] label in
        guard let value = layouts.first(where: { $0.title == label }) else { return }
        self?.change { $0.diffLayout = value }
      },
      state: "Show diffs stacked or side by side. The toggle in the diff toolbar changes this too.")
    rows.toggle(
      "Hide whitespace changes",
      state: "Set whether the diff panel ignores whitespace-only edits by default.",
      on: workspace.p.diffIgnoreWhitespace != false
    ) { [weak self] hide in self?.change { $0.diffIgnoreWhitespace = hide } }
    let colors = DiffColors.allCases
    rows.picker(
      "Diff colors",
      Choice("Diff colors", colors.map(\.title), (workspace.p.diffColors ?? .redGreen).title) {
        [weak self] title in
        self?.change { $0.diffColors = colors.first { $0.title == title } }
      }, state: "Choose colors for additions and deletions, including change counts.")
    rows.section("Screen reader")
    let announcements = ScreenReaderAnnouncements.allCases
    rows.picker(
      "Screen reader announcements",
      Choice("Screen reader announcements", announcements.map(\.title),
        (workspace.p.screenReaderAnnouncements ?? .status).title
      ) { [weak self] title in
        self?.change { $0.screenReaderAnnouncements = announcements.first { $0.title == title } }
      },
      state: "What a screen reader hears from the open chat: a turn starting, needing you, and ending. Status and messages adds what the agent writes before its last message. Everything adds each step.")
    rows.toggle(
      "Screen reader window title",
      state: "Start the window title with the chat’s status, like Needs approval, and its name, so screen readers read them first when you switch apps. Taskbars, shared screens, and time trackers see it too.",
      on: workspace.p.screenReaderWindowTitle == true
    ) { [weak self] value in self?.change { $0.screenReaderWindowTitle = value } }
  }
}

extension Workspace {
  func cycleChatDetail() {
    let levels = ChatDetail.allCases
    let index = levels.firstIndex(of: p.chatDetail ?? .normal) ?? 0
    var next = p
    next.chatDetail = levels[(index + 1) % levels.count]
    if let settings = owner?.preferences?.contentView as? Settings {
      settings.change { $0.chatDetail = next.chatDetail }
      return
    }
    #if FOX_STORE
      apply(next)
    #else
      applySettings(next)
    #endif
  }
}
