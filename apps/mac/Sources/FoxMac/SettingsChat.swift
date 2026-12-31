import AppKit
import FoxKit

enum ChatDetail: String, Codable, CaseIterable {
  case brief, normal, everything

  var title: String {
    switch self {
    case .brief: "Answer first"
    case .normal: "Every step"
    case .everything: "Full output"
    }
  }

  var explanation: String {
    switch self {
    case .brief: "Steps folded in one line"
    case .normal: "Everything in order, open"
    case .everything: "Steps, thinking and terminal output"
    }
  }

  var showsSteps: Bool { self != .brief }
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

  static func statusChange(from previous: Chat, to next: Chat) -> String? {
    if next.needsYou, next.requestID != nil {
      guard !previous.needsYou || previous.requestID != next.requestID
        || previous.pendingRequestKind != next.pendingRequestKind else { return nil }
      return next.windowTitleStatus ?? "Needs approval"
    }
    if next.failed == true, previous.failed != true { return "Failed" }
    if next.interrupted == true, previous.interrupted != true { return "Stopped" }
    if next.status == .working, previous.status != .working || previous.activeRunID != next.activeRunID {
      return "Working"
    }
    if next.status == .done, previous.status != .done || previous.resultID != next.resultID { return "New result" }
    return nil
  }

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
    if case .thinking = row.detail { return self == .zen }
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

enum SideThreadTarget: String, Codable, CaseIterable {
  case panel, main

  var title: String { self == .panel ? "Side panel" : "Main view" }
  func opensInPanel(alternate: Bool) -> Bool { (self == .panel) != alternate }
}

enum FileLinkTarget: String, Codable, CaseIterable {
  case dialog, panel

  var title: String { self == .dialog ? "Dialog" : "Side panel" }
}

enum PinnedChatPane: String, Codable, CaseIterable {
  case none, terminal, changes, files, preview, ready, output, plan

  var title: String {
    switch self {
    case .ready: "Ready check"
    case .output: "Live output"
    case .plan: "Plan and tasks"
    default: rawValue.capitalized
    }
  }
}

extension FollowUpBehavior {
  static func help(for shortcut: SendShortcut) -> String {
    let keys: String
    switch shortcut {
    case .enter: keys = "⌘ + Enter"
    case .multiline: keys = "⌘ + Enter, or ⌘ + Shift + Enter for multiline prompts,"
    case .modifier: keys = "⌘ + Shift + Enter"
    }
    return "Steer: the agent reads them at once. Queue: they wait for the answer. " + keys + " does the opposite once."
  }
}

extension Settings {
  func composerSettings(_ rows: SettingsRows) {
    rows.section("Message field")
    chatToggle(rows, "Show formatting while you type", "Show formatted Markdown as you type.",
      \.richTextComposer, default: true)
    let shortcut = workspace.p.effectiveSendShortcut
    chatChoice(rows, "Send with", "The other key starts a new line.",
      SendShortcut.allCases, shortcut, default: .enter, title: \.title) { prefs, mode in
      prefs.sendShortcut = mode
      prefs.sendReturn = mode != .modifier
    }
    chatToggle(rows, "Make large pictures smaller",
      "Sends pictures at 2000 px at most. Some providers refuse larger ones.",
      \.resizeImageAttachments, default: true)
    rows.advanced("Message field Advanced", open: composerAdvancedExpanded) { [weak self] in self?.composerAdvancedExpanded = $0 }
    chatToggle(rows, "Show skills in the / menu",
      "Skills always show when you type $.",
      \.showSkillsInSlashMenu, default: true)

    rows.section("While an agent works")
    chatChoice(rows, "Messages while an agent works", FollowUpBehavior.help(for: shortcut),
      [.queue, .steer], workspace.p.followUpBehavior ?? .steer, default: .steer, title: \.title) {
        $0.followUpBehavior = $1
    }
    rows.section("Subagents and side chats")
    let side = workspace.p.sideThreadOpenTarget ?? .panel
    chatChoice(rows, "Open subagents and side chats in",
      side == .panel ? "⌘-click or middle-click opens it in the main view instead."
        : "⌘-click or middle-click opens it in the side panel instead.",
      SideThreadTarget.allCases, side, default: .panel, title: \.title) { $0.sideThreadOpenTarget = $1 }
    rows.section("File links")
    chatChoice(rows, "Open file links in",
      "",
      FileLinkTarget.allCases, workspace.p.fileLinkOpenTarget ?? .dialog, default: .dialog, title: \.title) { $0.fileLinkOpenTarget = $1 }

    rows.section("Window")
    chatToggle(rows, "Tabs", "", \.showTabs, default: true, canReset: false)
    if workspace.p.showTabs != false {
      chatChoice(rows, "Always show a pane", "", PinnedChatPane.allCases,
        workspace.p.pinnedWorkspacePane ?? .none, title: \.title) { $0.pinnedWorkspacePane = $1 }
    }
    rows.section("Opening chats")
    chatToggle(rows, "Open chats at your last message",
      "Your last message is at the top, the answer below it.",
      \.openChatAtLastMessage, default: false)
    rows.section("Activity")
    chatChoice(rows, "How much text to show",
      "Each chat can have its own choice in its menu.",
      ChatDetail.allCases, workspace.p.chatDetail ?? .brief, default: .brief, title: \.title) { $0.chatDetail = $1 }
    chatChoice(rows, "Agent steps in chats",
      "Questions, approvals and errors always show.",
      ToolCallVisibility.allCases, workspace.p.toolCallVisibility ?? .showAll, default: .showAll, title: \.title) {
        $0.toolCallVisibility = $1
    }

    rows.section("Changes and pull requests")
    chatChoice(rows, "Show changes",
      "",
      DiffLayoutPreference.allCases, workspace.p.diffLayout ?? .stacked, default: .stacked, title: \.title) {
        $0.diffLayout = $1
    }
    chatToggle(rows, "Ignore spaces in changes",
      "",
      \.diffIgnoreWhitespace, default: true)
    chatChoice(rows, "Files in changes start",
      "",
      [false, true], workspace.p.diffFilesCollapsed ?? true, default: true,
      title: { $0 ? "Collapsed" : "Expanded" }) { $0.diffFilesCollapsed = $1 }
    chatChoice(rows, "Colors for changes", "",
      DiffColors.allCases, workspace.p.diffColors ?? .redGreen, default: .redGreen, title: \.title,
      menuTitle: { $0 == .redGreen ? "Red & green (default)" : $0.title }) { $0.diffColors = $1 }
    chatToggle(rows, "Open side panels by themselves",
      "For subagents, pull requests and larger changes.",
      \.proactivePanelsEnabled, default: false)
    chatToggle(rows, "Open pull requests and issues in Fox",
      "",
      \.pullRequestLinksOpenInApp, default: true)
    rows.section("Screen reader")
    chatChoice(rows, "Screen reader announcements",
      "What is read aloud from the open chat.",
      ScreenReaderAnnouncements.allCases, workspace.p.screenReaderAnnouncements ?? .status,
      default: .status, title: \.title) { $0.screenReaderAnnouncements = $1 }
    chatToggle(rows, "Chat state in the window title",
      "Also visible to others when you share your screen.",
      \.screenReaderWindowTitle, default: false)
  }

  private func chatToggle(
    _ rows: SettingsRows, _ label: String, _ help: String, _ key: WritableKeyPath<Preferences, Bool?>,
    default baseline: Bool, canReset: Bool = true, accessibility: String? = nil
  ) {
    let current = workspace.p[keyPath: key] ?? baseline
    let control = SettingsSwitch(NativeStrings.text(accessibility ?? label), on: current) { [weak self] value in
      self?.change { $0[keyPath: key] = value }
    }
    let restore = chatReset(label, changed: canReset && current != baseline) { [weak self] in
      self?.change { $0[keyPath: key] = baseline }
    }
    rows.item(label, help, controls: [control], reset: restore)
  }

  private func chatChoice<Value: Equatable>(
    _ rows: SettingsRows, _ label: String, _ help: String, _ options: [Value], _ current: Value,
    default baseline: Value? = nil, title: @escaping (Value) -> String, menuTitle: ((Value) -> String)? = nil,
    _ save: @escaping (inout Preferences, Value) -> Void
  ) {
    let name = menuTitle ?? title
    let names = options.map { NativeStrings.text(name($0)) }
    let control = ChatSettingsChoice(workspace.s, NativeStrings.text(label), names, NativeStrings.text(name(current))) { _ in }
    control.chooseItem = { [weak self, weak control] _ in
      guard let index = control?.indexOfSelectedItem, options.indices.contains(index) else { return }
      self?.change { save(&$0, options[index]) }
    }
    control.shownTitle = NativeStrings.text(title(current))
    if let colors = current as? DiffColors {
      control.settingsSwatches = colors == .redGreen
        ? [workspace.s.diffRemovedFill, workspace.s.diffAddedFill] : [workspace.s.diffAddedFill, workspace.s.diffRemovedFill]
    }
    let restore = chatReset(label, changed: baseline != nil && current != baseline) { [weak self] in
      guard let baseline else { return }
      self?.change { save(&$0, baseline) }
    }
    rows.item(label, help, controls: [control], reset: restore)
  }

  private func chatReset(
    _ title: String, changed: Bool, _ reset: @escaping () -> Void
  ) -> ActionButton? {
    guard changed else { return nil }
    return workspace.s.resetButton(title, reset)
  }
}

extension Workspace {
  func cycleChatDetail() {
    let levels = ChatDetail.allCases
    let index = levels.firstIndex(of: p.chatDetail ?? .brief) ?? 0
    var next = p
    next.chatDetail = levels[(index + 1) % levels.count]
    if let settings = owner?.preferences?.contentView as? Settings {
      settings.change { $0.chatDetail = next.chatDetail }
      return
    }
    applySettings(next)
  }
}

final class ChatSettingsChoice: Choice {
  private let style: Style
  private let popup = NSPopover()

  init(_ style: Style, _ label: String, _ values: [String], _ selected: String, _ choose: @escaping (String) -> Void) {
    self.style = style
    super.init(label, values, selected, choose)
    popup.behavior = .transient
    popup.animates = Motion.enabled
  }

  required init?(coder: NSCoder) { fatalError() }

  override func mouseDown(with event: NSEvent) { openChoices() }
  override func keyDown(with event: NSEvent) {
    if [36, 49, 76, 125, 126].contains(event.keyCode) { openChoices() }
    else { super.keyDown(with: event) }
  }
  override func accessibilityPerformPress() -> Bool {
    guard isEnabled else { return false }
    openChoices()
    return true
  }

  func choices() -> WindowFrameMenu {
    let actions = NSMenu()
    actions.autoenablesItems = false
    for (index, option) in itemArray.enumerated() {
      let item = ChatMenuItem(title: option.title, action: #selector(ChatMenuItem.invokeChatAction), keyEquivalent: "")
      item.target = item
      item.state = index == indexOfSelectedItem ? .on : .off
      item.isEnabled = option.isEnabled
      item.run = { [weak self] in
        self?.selectItem(at: index)
        self?.change()
      }
      actions.addItem(item)
    }
    let font = style.font(-2)
    let width = itemTitles.map { ceil(($0 as NSString).size(withAttributes: [.font: font]).width) + 46 }.max() ?? 0
    let menu = WindowFrameMenu(actions, style: style, width: max(bounds.width, width))
    menu.selection = { [weak self] in self?.popup.close() }
    menu.cancelMenu = { [weak self] in self?.popup.close() }
    return menu
  }

  private func openChoices() {
    guard isEnabled, window != nil else { return }
    if popup.isShown { popup.close(); return }
    let menu = choices()
    let controller = NSViewController()
    controller.view = menu
    popup.contentViewController = controller
    popup.contentSize = menu.frame.size
    popup.appearance = style.appearance
    popup.show(relativeTo: bounds, of: self, preferredEdge: isFlipped ? .maxY : .minY)
    menu.focusMenu(at: indexOfSelectedItem)
  }
}
