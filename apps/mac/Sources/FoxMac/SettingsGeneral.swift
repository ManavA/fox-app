import AppKit
import UserNotifications
import FoxKit

enum ProjectSortOrder: String, Codable, CaseIterable {
  case updated = "updated_at"
  case created = "created_at"
  case manual

  var title: String {
    switch self {
    case .updated: "Last user message"
    case .created: "Created at"
    case .manual: "Manual"
    }
  }
}

enum TimestampFormat: String, Codable, CaseIterable {
  case locale
  case twelveHour = "12-hour"
  case twentyFourHour = "24-hour"

  var title: String { self == .locale ? "System default" : rawValue }

  func display(_ date: Date) -> String {
    let day = date.formatted(.dateTime.year().month(.abbreviated).day())
    return day + ", " + clock(date)
  }

  func isToday(_ date: Date, now: Date) -> Bool { Calendar.current.isDate(date, inSameDayAs: now) }

  @MainActor func dayAndClock(_ date: Date) -> String {
    let format = DateFormatter()
    format.locale = NativeStrings.locale
    format.setLocalizedDateFormatFromTemplate("EEEdMMM")
    return format.string(from: date) + ", " + clock(date)
  }

  func clock(_ date: Date) -> String {
    if self == .locale { return date.formatted(date: .omitted, time: .shortened) }
    let formatter = DateFormatter()
    formatter.dateFormat = self == .twelveHour ? "h:mm a" : "HH:mm"
    return formatter.string(from: date)
  }
}

extension ShellState {
  func projectActivity(_ order: ProjectSortOrder) -> [String: Date] {
    var latest: [String: Date] = [:]
    for chat in chats where chat.archivedAt == nil && chat.parentID == nil {
      let stamp = order == .created ? chat.createdAt ?? chat.updatedAt
        : chat.latestUserAuthoredMessageAt ?? chat.updatedAt
      latest[chat.projectID] = max(latest[chat.projectID] ?? .distantPast, stamp)
    }
    return latest
  }
}

extension Project {
  func groupingPreferenceKey(environment: String) -> String {
    let path = self.path.trimmingCharacters(in: .whitespacesAndNewlines)
    let windows = path.hasPrefix("\\\\") || path.range(of: #"^[A-Za-z]:"#, options: .regularExpression) != nil
    let trimmed = path.replacingOccurrences(of: windows ? #"[\\/]+$"# : #"/+$"#,
      with: "", options: .regularExpression)
    let normalized = trimmed.isEmpty || windows && trimmed.count == 2 ? path : trimmed
    let keyPath = windows ? normalized.replacingOccurrences(of: "/", with: "\\").lowercased() : normalized
    return environment + ":" + keyPath
  }
  func sortFallback(_ order: ProjectSortOrder) -> Date {
    (order == .created ? createdAt : updatedAt ?? createdAt) ?? .distantPast
  }
}

extension Workspace {
  var orderedSettingsProjects: [Project] {
    let order = p.sidebarProjectSortOrder ?? .updated
    let positions = Dictionary(tabs.projectOrder.enumerated().map { ($0.element, $0.offset) },
      uniquingKeysWith: { first, _ in first })
    let latest = order == .manual ? [:] : shell.projectActivity(order)
    return shell.projects.sorted {
      if ($0.pinnedAt != nil) != ($1.pinnedAt != nil) { return $0.pinnedAt != nil }
      if order == .manual { return (positions[$0.id] ?? Int.max) < (positions[$1.id] ?? Int.max) }
      let left = latest[$0.id] ?? $0.sortFallback(order)
      let right = latest[$1.id] ?? $1.sortFallback(order)
      if left != right { return left > right }
      if $0.name != $1.name { return $0.name.localizedStandardCompare($1.name) == .orderedAscending }
      let homes = (ComputerID.computer($0.id) == nil, ComputerID.computer($1.id) == nil)
      return homes.0 == homes.1 ? $0.id < $1.id : homes.0
    }
  }
}

extension Chat {
  var belongsToWorkingShelf: Bool { !needsYou && (status == .working || monitoring == true) }
}

extension SourceList {
  func settingsInboxSections(_ chats: [Chat]) -> [(title: String, chats: [Chat])] {
    let working = s.sidebarWorkingShelfEnabled && !s.sidebarGroupChatsByProject && !s.sidebarAgentsByState
    let ranked = inboxReturns.isEmpty || (s.sidebarView.sort ?? .activity) != .activity ? chats : chats.sorted {
      let left = inboxReturns[$0.id] ?? $0.updatedAt
      let right = inboxReturns[$1.id] ?? $1.updatedAt
      return left > right
    }
    if s.sidebarAgentsByState {
      return ChatStatus.allCases.map { status in
        let group = ranked.filter { $0.status == status }
        return (status == .done ? "Done" : status.title, status == .needsYou ? group.waitingLongestFirst : group)
      }
    }
    let shelf = working ? ranked.filter(\.belongsToWorkingShelf) : []
    let ids = Set(shelf.map(\.id))
    return [("Chats", ranked.filter { !ids.contains($0.id) }), ("Working", shelf)]

  }

  func confirmSettingsUnpin(_ chat: Chat) -> Bool {
    guard let window else { return false }
    GeneralDialog.confirmation(s, title: NativeStrings.format("Unpin “%@”?", chat.title), message: "",
      action: "Unpin") { [weak self] in
      if self?.pins.contains(chat.id) == true { self?.togglePin(chat, confirmed: true) }
    }.present(on: window)
    return true
  }
}

@MainActor
func settingsArchiveButton(_ style: Style, _ chat: Chat, archive: @escaping () -> Void)
  -> ActionButton
{
  let button = style.button("Archive", "archivebox", archive)
  guard style.confirmThreadArchive else { return button }
  var armed = false
  button.run = { [weak button] in
    if armed {
      archive()
      return
    }
    armed = true
    button?.image = NSImage(systemSymbolName: "checkmark", accessibilityDescription: nil)
    button?.toolTip = NativeStrings.format("Confirm archive “%@”", chat.title)
    button?.setAccessibilityLabel("Confirm archive")
  }
  button.interaction = { [weak button] hovering, pressed in
    if !hovering && !pressed {
      armed = false
      button?.image = NSImage(systemSymbolName: "archivebox", accessibilityDescription: nil)
      button?.toolTip = "Archive"
      button?.setAccessibilityLabel("Archive")
    }
  }
  return button
}

extension Settings {
  func phoneAlertsRow(_ rows: SettingsRows) {
    guard workspace.connected, let status = generalHost.phones else { return }
    let phones = status.phones
    phoneMarks(rows, generalHost.devices)
    let setup = rows.action(phones.isEmpty ? "Set up" : "Add a phone", for: "Phone") { [weak self] in self?.showPhoneAlertsSetup() }
    setup.isEnabled = workspace.connected
    rows.item(
      "Phone",
      "A message on your phone when an agent finishes, fails or needs you, also with Fox closed on the phone. It works in the browser of the phone, and there is also an app for iPhone. The computer must be on.",
      icon: "iphone", controls: [setup])
    if !phones.isEmpty {
      let phonesList = SettingsRows(workspace.s, general: true, embedded: true)
      phonesList.section("")
      for phone in phones { generalPhoneRow(phonesList, phone) }
      rows.block(phonesList, height: CGFloat(min(4, phones.count)) * 70 + 4, target: "Paired phones")
    }
    if let message = generalHost.phoneMessage { rows.item(message, multilineTitle: true) }
    if !phones.isEmpty { generalPhoneOptions(rows, status.options) }
  }

  func showPhoneAlertsSetup() {
    guard let window, window.attachedSheet == nil, workspace.connected,
      let server = generalAPI else { return }
    let dialog = GeneralPhoneDialog(settings: self, server: server)
    generalPhoneDialog = dialog
    dialog.present(on: window)
  }

}

enum NavigationEntry: String, Codable, CaseIterable {
  case pullRequests, issues, usage

  var title: String {
    switch self {
    case .pullRequests: "Pull requests"
    case .issues: "Issues"
    case .usage: "Usage"
    }
  }

  var symbol: String {
    switch self {
    case .pullRequests: "arrow.triangle.branch"
    case .issues: "dot.circle"
    case .usage: "chart.bar.xaxis"
    }
  }
}

final class NavigationEntriesChoice: Choice {
  weak var settings: Settings?

  static func summary(_ hidden: Set<NavigationEntry>) -> String {
    let names = NavigationEntry.allCases.filter { !hidden.contains($0) }.map { NativeStrings.text($0.title) }
    guard !names.isEmpty else { return NativeStrings.text("None") }
    let language = NativeStrings.resolvedLanguage
    if language == "en" { return names.joined(separator: ", ") }
    let formatter = ListFormatter()
    formatter.locale = Locale(identifier: language)
    return formatter.string(from: names) ?? names.joined(separator: ", ")
  }

  override func mouseDown(with event: NSEvent) { showChoices() }

  override func keyDown(with event: NSEvent) {
    if [36, 49, 125].contains(event.keyCode) { showChoices() }
    else { super.keyDown(with: event) }
  }

  override func accessibilityPerformPress() -> Bool {
    showChoices()
    return true
  }

  private func showChoices() {
    guard let settings, settings.window != nil else { return }
    if let previous = settings.generalNavigationMenu {
      previous.close()
      settings.generalNavigationMenu = nil
    }
    let style = settings.workspace.s
    let menuWidth = max(bounds.width, 166)
    let menu = Surface(frame: NSRect(x: 0, y: 0, width: menuWidth, height: 92))
    menu.paint(style.panel, style.corner(8))
    for (index, entry) in NavigationEntry.allCases.enumerated() {
      let name = NativeStrings.text(entry.title, language: settings.workspace.p.language)
      let row = style.button(name, entry.symbol) {}
      row.isBordered = false
      row.imagePosition = .imageLeading
      row.alignment = .left
      row.setAccessibilityRole(.checkBox)
      let check = NSImageView(image: NSImage(systemSymbolName: "checkmark", accessibilityDescription: nil) ?? NSImage())
      check.contentTintColor = style.text
      check.setAccessibilityElement(false)
      func update(_ hidden: Set<NavigationEntry>) {
        let shown = !hidden.contains(entry)
        row.state = shown ? .on : .off
        check.isHidden = !shown
        row.setAccessibilityValue(shown ? 1 : 0)
      }
      update(settings.workspace.p.hiddenNavigationEntries ?? [])
      menu.put(row, 6, CGFloat(index) * 28 + 4, menuWidth - 12, 28)
      row.put(check, menuWidth - 36, 8, 12, 12)
      row.run = { [weak settings, weak row, weak check] in
        guard let settings, let row, let check else { return }
        settings.change {
          var hidden = $0.hiddenNavigationEntries ?? []
          if !hidden.insert(entry).inserted { hidden.remove(entry) }
          $0.hiddenNavigationEntries = hidden
        }
        let shown = !(settings.workspace.p.hiddenNavigationEntries ?? []).contains(entry)
        row.state = shown ? .on : .off
        check.isHidden = !shown
        row.setAccessibilityValue(shown ? 1 : 0)
      }
    }
    let controller = NSViewController()
    controller.view = menu
    let popover = NSPopover()
    popover.animates = Motion.enabled
    popover.contentViewController = controller
    popover.contentSize = menu.frame.size
    popover.appearance = settings.appearance
    popover.behavior = .transient
    settings.generalNavigationMenu = popover
    let anchor = settings.convert(bounds, from: self)
    let aligned = NSRect(x: anchor.maxX - menuWidth / 2, y: anchor.minY, width: 0, height: anchor.height)
    popover.show(relativeTo: aligned, of: settings, preferredEdge: .maxY)
  }
}

enum ProjectGroupingMode: String, Codable {
  case separate, repository
  case repositoryPath = "repository_path"

  func key(for project: Project) -> String {
    guard self != .separate, let repository = project.repositoryKey, !repository.isEmpty else {
      return "project:" + project.id
    }
    return "repository:" + ProjectSettingsValues.group(project, environment: "", rule: rawValue)
  }
}

extension Preferences {
  mutating func setProjectGrouping(_ enabled: Bool) {
    if enabled {
      sidebarProjectGroupingMode = lastEnabledProjectGroupingMode ?? .repository
    } else {
      lastEnabledProjectGroupingMode = sidebarProjectGroupingMode == .repositoryPath ? .repositoryPath : .repository
      sidebarProjectGroupingMode = .separate
    }
  }

  func usagePercent(_ used: Double) -> Double {
    let percent = min(100, max(0, used))
    return usageLimitsShowUsed == true ? percent : 100 - percent
  }
}

extension Settings {
  func generalSettings(_ rows: SettingsRows) {
    let p = workspace.p
    rows.section("Alerts")
    if Self.alertPermission == .denied {
      rows.item("macOS blocks Fox’s notifications.", controls: [
        rows.action("Open System Settings", for: "Notifications") {
          let page = "x-apple.systempreferences:com.apple.Notifications-Settings.extension?id=" + (Bundle.main.bundleIdentifier ?? "")
          if let url = URL(string: page) { Outside.open(url) }
        },
      ])
    }
    if Self.alertPermission == .notDetermined {
      rows.item("Notifications", controls: [
        rows.action("Allow", for: "Notifications") { [weak self] in self?.requestBackgroundAlerts() },
      ])
    }
    for kind in AttentionKind.allCases {
      let choice = Choice(kind.settingTitle, AlertMode.allCases.map(\.title), p.alertMode(kind).title) {
        [weak self] title in
        guard let self, let mode = AlertMode.allCases.first(where: { $0.title == title }) else { return }
        change {
          $0.migrateBackgroundAlerts()
          $0.setAlertMode(mode, for: kind)
        }
        if mode != .off { requestBackgroundAlerts() }
      }
      rows.item(kind.settingTitle, icon: kind.symbol, controls: [choice])
    }
    generalToggle(rows, "Alerts in the menu bar", "", value: p.attentionPanelEnabled != false, key: \.attentionPanelEnabled)
    phoneAlertsRow(rows)
    rows.advanced("Alerts Advanced", open: generalAdvanced.contains("alerts")) { [weak self] open in
      if open { self?.generalAdvanced.insert("alerts") } else { self?.generalAdvanced.remove("alerts") }
    }
    if p.attentionPanelEnabled != false {
      let supported = workspace.owner?.root.attention.supportsShortcut
      let record = ShortcutButton()
      record.title = p.attentionPanelShortcut?.title ?? NativeStrings.text("Set shortcut")
      record.toolTip = record.title
      record.setAccessibilityLabel("Shortcut for alerts")
      record.isEnabled = !workspace.live || supported == true
      let hint = NSTextField(wrappingLabelWithString: NativeStrings.text(
        workspace.live && supported == false ? "Global shortcuts are unavailable here" : generalShortcutStatus ?? ""))
      hint.font = workspace.s.font(-2.5)
      hint.textColor = workspace.s.muted
      record.recordStatus = { [weak self, weak hint, weak rows] message in
        self?.generalShortcutStatus = message
        hint?.stringValue = NativeStrings.text(message ?? "")
        rows?.needsLayout = true
      }
      record.recordEvent = { [weak self] event in
        guard let self else { return false }
        let binding = event.flatMap(AttentionShortcut.init)
        guard event == nil || binding != nil else { return false }
        if workspace.live, workspace.owner?.root.attention.setShortcut(binding) != true { return false }
        generalShortcutStatus = nil
        change { $0.attentionPanelShortcut = binding }
        return true
      }
      let reset = generalReset(p.attentionPanelShortcut != nil, "Shortcut for alerts") { [weak record] in
        if record?.recordEvent?(nil) != true { record?.recordStatus?("Could not set shortcut") }
      }
      rows.item("Shortcut for alerts", controls: [record],
        reset: reset, liveStatus: hint)
    }
    generalToggle(rows, "When a computer asks to join",
      "Shows a notification. After you close or refuse a request, it stays quiet for 24 hours.",
      value: p.hostRequestNotificationsEnabled != false, key: \.hostRequestNotificationsEnabled)

    rows.section("Side list")
    let hidden = p.hiddenNavigationEntries ?? []
    let entries = NavigationEntry.allCases
    let current = NavigationEntriesChoice.summary(hidden)
    let navigation = NavigationEntriesChoice("Links in the side list", [current + " "] + entries.map(\.title), current + " ") {
      [weak self] title in
      guard let entry = entries.first(where: { $0.title == title }) else { return }
      self?.change {
        var next = $0.hiddenNavigationEntries ?? []
        if !next.insert(entry).inserted { next.remove(entry) }
        $0.hiddenNavigationEntries = next
      }
    }
    navigation.settings = self
    navigation.item(at: 0)?.isHidden = true
    let resetNavigation = generalReset(!hidden.isEmpty, "Links in the side list") { [weak self] in
      self?.change { $0.hiddenNavigationEntries = [] }
    }
    rows.item("Links in the side list",
      "Choose which links show in the side list. Settings always shows. Saved on this device.",
      controls: [navigation], reset: resetNavigation)

    generalChoice(rows, "Organize chats by", "The groups of the side list. The button next to the search has the same choices.",
      choices: SidebarOrganization.allCases, selection: p.list.organize, defaultValue: .status,
      key: \.listOrganize, title: \.title)
    generalChoice(rows, "Sort chats by", "The order of the chats in each group.",
      choices: p.list.organize.sorts, selection: workspace.listSort, defaultValue: .activity,
      key: \.listSort, title: \.title)
    generalToggle(rows, "Finished chats", "Show chats that are marked as done at the end of the list.",
      value: !p.list.hidesFinished, key: \.listFinished, defaultValue: true)
    generalToggle(rows, "Helper agents", "Show helpers under the chat that started them. A helper that needs you always shows.",
      value: !p.list.hidesHelpers, key: \.listHelpers, defaultValue: true)
    generalToggle(rows, "Projects without chats", "Show projects that have no chat yet.",
      value: !p.list.hidesEmptyProjects, key: \.listEmptyProjects, defaultValue: true)
    if p.sidebarRowLayout == nil {
      generalToggle(rows, "Two lines per chat", "Show what a chat is doing under its name.",
        value: !p.list.oneLine, key: \.listTwoLines, defaultValue: true)
    }

    let groupingReset = generalReset((p.sidebarProjectGroupingMode ?? .repository) != .repository,
      "Combine the same project from all computers") { [weak self] in
      self?.change {
        $0.sidebarProjectGroupingMode = .repository
      }
    }
    rows.item("Combine the same project from all computers", "Projects with the same Git address show as one.", controls: [
      SettingsSwitch("Combine the same project from all computers", on: p.sidebarProjectGroupingMode != .separate) {
        [weak self] value in self?.change { $0.setProjectGrouping(value) }
      },
    ], reset: groupingReset)
    rows.advanced("Side list Advanced", open: generalAdvanced.contains("sidebar")) { [weak self] open in
      if open { self?.generalAdvanced.insert("sidebar") } else { self?.generalAdvanced.remove("sidebar") }
    }
    let order = p.sidebarProjectSortOrder ?? .updated
    generalChoice(rows, "Project order", "Order of projects in the project list and in search.",
      choices: ProjectSortOrder.allCases, selection: order, defaultValue: .updated,
      key: \.sidebarProjectSortOrder, title: \.title)
    generalToggle(rows, "Own section for working chats",
      "Working chats go to their own section and come back to the top when they need you. It shows only in One list.",
      value: p.sidebarWorkingShelfEnabled != false, key: \.sidebarWorkingShelfEnabled, defaultValue: true)

    rows.section("Confirmations")
    generalToggle(rows, "Ask before unpinning", "Ask before unpinning a chat from the pinned section.",
      value: p.confirmThreadUnpin == true, key: \.confirmThreadUnpin, defaultValue: false,
      accessibility: "Confirm chat unpinning")
    generalToggle(rows, "Ask before archiving",
      "The archive button in the list then needs a second click.",
      value: p.confirmThreadArchive == true, key: \.confirmThreadArchive, defaultValue: false,
      accessibility: "Confirm chat archiving")
    generalToggle(rows, "Ask before deleting", "Ask before deleting a chat and its history.",
      value: p.confirmThreadDelete != false, key: \.confirmThreadDelete, defaultValue: true,
      accessibility: "Confirm chat deletion")
    #if !FOX_STORE
      if workspace.owner?.root.localSetup != nil {
        let action = p.quitAction ?? .ask
        let choose = Choice("When you quit Fox", QuitAction.allCases.map(\.title), action.title) {
          [weak self] title in
          self?.change { $0.quitAction = QuitAction.allCases.first { $0.title == title } }
        }
        let background = workspace.owner?.root.backgroundServiceRunning?() == true
        rows.item("When you quit Fox",
          "Agents and terminals can go on in the background while Fox is closed. They cannot control this computer then.",
          controls: [choose], status: background
            ? "The background service runs now. Your choice applies when you quit." : nil)
      }
    #endif
    generalChoice(rows, "Quit with ⌘Q", "With Hold, two quick presses also quit.",
      choices: QuitShortcut.allCases, selection: p.confirmQuit ?? .hold, defaultValue: .hold,
      key: \.confirmQuit, title: \.title)

    rows.section("Display")
    generalToggle(rows, "Usage bars show what is used",
      "Bars fill up as you use your limit. When off, they show what is left.",
      value: p.usageLimitsShowUsed == true, key: \.usageLimitsShowUsed, defaultValue: false)
    generalChoice(rows, "Language", "System default follows the language of this Mac.",
      choices: ["system"] + NativeStrings.languages,
      selection: p.language.map { NativeStrings.languages.contains($0) ? $0 : "system" } ?? "en",
      defaultValue: "en", key: \.language) { NativeStrings.languageNames[$0] ?? "System default" }
    generalChoice(rows, "Time format", "System default follows the clock of this Mac.",
      choices: TimestampFormat.allCases, selection: p.timestampFormat ?? .locale, defaultValue: .locale,
      key: \.timestampFormat, title: \.title)
    generalPrivacyRows(rows)
    loadGeneralHost()
  }

  private func generalReset(
    _ changed: Bool, _ label: String, _ action: @escaping () -> Void
  ) -> ActionButton? {
    guard changed else { return nil }
    return workspace.s.resetButton(label, action)
  }

  func generalToggle(
    _ rows: SettingsRows, _ label: String, _ help: String, value: Bool,
    key: WritableKeyPath<Preferences, Bool?>, defaultValue: Bool? = nil, accessibility: String? = nil
  ) {
    let toggle = SettingsSwitch(accessibility ?? label, on: value) { [weak self] on in
      self?.change { $0[keyPath: key] = on }
    }
    let reset = generalReset(defaultValue.map { value != $0 } ?? false,
      label) { [weak self] in
        self?.change { $0[keyPath: key] = defaultValue }
      }
    rows.item(label, help, controls: [toggle], reset: reset)
  }

  private func generalChoice<T: Equatable>(
    _ rows: SettingsRows, _ label: String, _ help: String, choices: [T], selection: T,
    defaultValue: T, key: WritableKeyPath<Preferences, T?>, title: @escaping (T) -> String
  ) {
    let current = choices.contains(selection) ? selection : defaultValue
    let choice = Choice(label, choices.map(title), title(current)) { [weak self] value in
      self?.change { $0[keyPath: key] = choices.first { title($0) == value } }
    }
    let reset = generalReset(current != defaultValue,
      label) { [weak self] in
        self?.change { $0[keyPath: key] = defaultValue }
      }
    rows.item(label, help, controls: [choice], reset: reset)
  }
}

extension Workspace {
  struct ProjectChoice {
    let project: Project
    let destination: Destination?
    var id: String { project.id }
    var name: String { project.name }
    var title: String {
      guard let destination else { return project.path }
      return project.path + " · " + (destination.base.host ?? "Computer")
    }
  }

  var projectPickerGroups: [[ProjectChoice]] {
    let projects = orderedSettingsProjects.filter { $0.archivedAt == nil && !isScratch($0) }
      .map { ProjectChoice(project: $0, destination: computer(for: $0.id)?.destination) }
    let mode = p.sidebarProjectGroupingMode ?? .repository
    func key(_ choice: ProjectChoice) -> String {
      let environment = choice.destination?.environmentID ?? owner?.destination?.environmentID ?? ""
      let override = p.sidebarProjectGroupingOverrides?[choice.project.groupingPreferenceKey(environment: environment)]
      return (override ?? mode).key(for: choice.project)
    }
    let groups = Dictionary(grouping: projects, by: key)
    var seen: Set<String> = []
    let ordered = projects.compactMap {
      let key = key($0)
      return seen.insert(key).inserted ? groups[key] : nil
    }
    let order = p.sidebarProjectSortOrder ?? .updated
    guard order != .manual else { return ordered }
    let dates = shell.projectActivity(order)
    let ranked = ordered.compactMap { group -> ([ProjectChoice], Date, Bool)? in
      guard let first = group.first else { return nil }
      let activity = group.compactMap { dates[$0.id] }.max()
      return (group, activity ?? first.project.sortFallback(order), group.contains { $0.project.pinnedAt != nil })
    }
    return ranked.sorted {
      if $0.2 != $1.2 { return $0.2 }
      if $0.1 != $1.1 { return $0.1 > $1.1 }
      return ($0.0.first?.name ?? "").localizedStandardCompare($1.0.first?.name ?? "") == .orderedAscending
    }.map(\.0)
  }

  func newChat(in choice: ProjectChoice) {
    newChat(choice.id)
  }

  func openNavigationEntry(_ entry: NavigationEntry) {
    switch entry {
    case .usage: openUsage()
    case .pullRequests: openPage(.pulls)
    case .issues: openPage(.issues)
    }
  }

}

extension [Chat] {
  var waitingLongestFirst: Self {
    sorted { ($0.requestAt ?? $0.updatedAt, $0.id) < ($1.requestAt ?? $1.updatedAt, $1.id) }
  }
}
