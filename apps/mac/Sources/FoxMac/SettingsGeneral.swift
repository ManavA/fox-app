import AppKit
import FoxKit
import CoreImage.CIFilterBuiltins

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
    if self == .locale { return date.formatted() }
    let day = date.formatted(.dateTime.year().month(.abbreviated).day())
    let formatter = DateFormatter()
    formatter.dateFormat = self == .twelveHour ? "h:mm a" : "HH:mm"
    return day + ", " + formatter.string(from: date)
  }
}

extension Workspace {
  var orderedSettingsProjects: [Project] {
    let projects = shell.projects
    let ordered: [Project]
    switch p.sidebarProjectSortOrder ?? (tabs.projectOrder.isEmpty ? .updated : .manual) {
    case .created:
      ordered = projects.sorted { ($0.createdAt ?? .distantPast) > ($1.createdAt ?? .distantPast) }
    case .manual:
      let positions = Dictionary(
        tabs.projectOrder.enumerated().map { ($0.element, $0.offset) },
        uniquingKeysWith: { first, _ in first })
      ordered = projects.sorted { (positions[$0.id] ?? Int.max) < (positions[$1.id] ?? Int.max) }
    case .updated:
      var latest: [String: Date] = [:]
      for chat in shell.chats {
        latest[chat.projectID] = max(latest[chat.projectID] ?? .distantPast, chat.latestUserAuthoredMessageAt ?? .distantPast)
      }
      ordered = projects.sorted {
        (latest[$0.id] ?? $0.createdAt ?? .distantPast) > (latest[$1.id] ?? $1.createdAt ?? .distantPast)
      }
    }
    return ordered.filter { $0.pinnedAt != nil } + ordered.filter { $0.pinnedAt == nil }
  }
}

extension SourceList {
  func settingsInboxSections(_ chats: [Chat]) -> [(title: String, chats: [Chat])] {
    let working = s.sidebarAgentsByState || s.sidebarWorkingShelfEnabled
    return ChatStatus.allCases.filter { working || $0 != .working }.map { state in
      let title = !working && state == .idle ? "Chats" : state.title
      return (title, chats.filter { $0.status == state || !working && state == .idle && $0.status == .working })
    }
  }

  func confirmSettingsUnpin(_ chat: Chat) -> Bool {
    guard let window else { return false }
    let alert = NSAlert()
    alert.messageText = "Unpin “" + chat.title + "”?"
    alert.addButton(withTitle: "Unpin")
    alert.addButton(withTitle: "Cancel")
    alert.beginSheetModal(for: window) { [weak self] response in
      if response == .alertFirstButtonReturn, self?.pins.contains(chat.id) == true {
        self?.togglePin(chat, confirmed: true)
      }
    }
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
    button?.toolTip = "Confirm archive “" + chat.title + "”"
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
    let status = workspace.connected ? generalHost.phones : nil
    if workspace.live && (!workspace.connected || generalHost.loaded && status == nil) { return }
    let phones = status?.phones ?? []
    let setup = rows.action(phones.isEmpty ? "Set up" : "Add a phone", for: "Phone") { [weak self] in self?.showPhoneAlertsSetup() }
    setup.isEnabled = workspace.connected && (!workspace.live || status != nil)
    rows.item(
      "Phone",
      "A message on your phone when an agent finishes, fails or needs you, also with Fox closed on the phone. There is no app to install. The computer must be on.",
      controls: [setup])
    for phone in phones { generalPhoneRow(rows, phone) }
    if let status, !phones.isEmpty { generalPhoneOptions(rows, status.options) }
  }

  private func showPhoneAlertsSetup() {
    guard let window, workspace.live, let server = workspace.server as? RemoteServer else { return }
    let generation = hostGeneration
    let loading = NSAlert()
    loading.messageText = "Alerts on your phone"
    loading.informativeText = "An address with HTTPS that the phone can open"
    loading.addButton(withTitle: "Close")
    let spinner = NSProgressIndicator(frame: NSRect(x: 0, y: 0, width: 20, height: 20))
    spinner.style = .spinning
    loading.accessoryView = spinner
    spinner.startAnimation(nil)
    loading.beginSheetModal(for: window)
    Task { [weak self, weak window] in
      let address = try? await server.phoneAlertsSetup()
      guard let self, let window, window.attachedSheet === loading.window else { return }
      window.endSheet(loading.window)
      guard generation == hostGeneration, workspace.connected, window.isVisible else { return }
      guard let address else {
        confirm("Alerts on your phone", message: "The environment could not provide an address. Try again when it is connected.", action: "Done")
        return
      }
      if let url = address.url, address.state == "ready", url.scheme == "https",
        url.user == nil, url.password == nil, url.query == nil, url.fragment == nil
      {
        presentPhoneCode(on: window, server: server, base: url)
      } else {
        presentPhoneAddressHelp(address)
      }
    }
  }

  private func presentPhoneAddressHelp(_ address: PhoneAlertsSetup) {
    switch address.state {
    case "no-tailscale":
      confirm("Alerts on your phone", message: "Fox has no HTTPS address yet. Tailscale, a free app, gives this computer one that only your own devices can open. Install it here and on the phone, and sign in to the same account on both.",
        action: "Get Tailscale") {
        NSWorkspace.shared.open(URL(string: "https://tailscale.com/download")!)
      }
    case "tailscale-off":
      confirm("Alerts on your phone", message: "Tailscale is on this computer but not connected. Open it, sign in and turn it on.", action: "Done")
    case "no-certificates":
      confirm("Alerts on your phone", message: "Tailscale is connected, but HTTPS is off for your network. On its DNS page, turn on MagicDNS and HTTPS Certificates.",
        action: "Open Tailscale’s DNS page") {
        NSWorkspace.shared.open(URL(string: "https://login.tailscale.com/admin/dns")!)
      }
    default:
      confirm("Alerts on your phone", message: "Tailscale is ready. Now let it share Fox with your own devices: turn on Tailscale HTTPS under Sharing & access.",
        action: "Open Sharing & access") { [weak self] in self?.select(.access) }
    }
  }

  private func presentPhoneCode(on window: NSWindow, server: RemoteServer, base: URL) {
    let canPair = workspace.permissions.contains("access:write")
    let form = SettingsForm(title: "Alerts on your phone", verb: canPair ? "Show the code" : "Done")
    form.note("Fox sends each message encrypted, through the push service of the phone’s browser: Google’s for Chrome, Apple’s for an iPhone. You need no account with them for this.")
    form.field("An address with HTTPS that the phone can open", value: base.absoluteString).isEditable = false
    if !canPair {
      form.note("This connection may not add devices. Open this page on the computer that runs Fox.")
      form.present(on: window) { nil }
      return
    }
    let kind = Choice("Kind of phone", ["iPhone", "Android"], "iPhone") { _ in }
    form.add("On the phone", kind, height: 28)
    form.present(on: window) { [weak self, weak window] in
      guard let self, let window, workspace.connected else { return nil }
      requestPhoneCode(on: window, server: server, base: base, iPhone: kind.titleOfSelectedItem != "Android")
      return nil
    }
  }

  private func requestPhoneCode(on window: NSWindow, server: RemoteServer, base: URL, iPhone: Bool) {
    let generation = hostGeneration
    Task { [weak self, weak window] in
      do {
        let link = try await server.phonePairingLink(at: base)
        guard let self, let window, window.isVisible, generation == hostGeneration else {
          try? await server.closePhonePairingLink(link.id)
          return
        }
        let form = SettingsForm(title: "Alerts on your phone", verb: "Done")
        let url = iPhone ? base : link.url
        let qr = CIFilter.qrCodeGenerator()
        qr.message = Data(url.absoluteString.utf8)
        if let output = qr.outputImage?.transformed(by: .init(scaleX: 6, y: 6)),
          let image = CIContext().createCGImage(output, from: output.extent)
        {
          let view = NSImageView(image: NSImage(cgImage: image, size: NSSize(width: 148, height: 148)))
          view.imageScaling = .scaleProportionallyDown
          form.add("Scan the code with the phone’s camera and open the page.", view, height: 148)
        }
        if iPhone {
          form.note("In Safari, tap Share, then Add to Home Screen. You need iOS 16.4 or later.")
          let token = URLComponents(string: "?" + (link.url.fragment ?? ""))?.queryItems?.first?.value ?? ""
          form.field("Open Fox from the Home Screen and enter this pairing token:", value: token).isEditable = false
        }
        form.note("Works once, for five minutes.")
        form.note("On the phone, open Settings, General, and press Turn on for this phone. Allow notifications.")
        form.note("The phone appears here once you turned alerts on there.")
        form.present(on: window) { [weak self] in
          self?.generalHost.loaded = false
          self?.refreshGeneralHost()
          return nil
        }
      } catch {
        guard let self, generation == hostGeneration else { return }
        confirm("Alerts on your phone", message: "Could not create the pairing code. Try again.", action: "Done")
      }
    }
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

enum ProjectGroupingMode: String, Codable {
  case separate, repository
  case repositoryPath = "repository_path"

  func key(for project: Project) -> String {
    guard self != .separate, let repository = project.repositoryKey, !repository.isEmpty else {
      return "project:" + project.id
    }
    return self == .repository ? "repository:" + repository : "repository-path:" + repository + ":" + project.path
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
    for kind in AttentionKind.allCases {
      let choice = Choice(kind.title, AlertMode.allCases.map(\.title), p.alertMode(kind).title) {
        [weak self] title in
        guard let self, let mode = AlertMode.allCases.first(where: { $0.title == title }) else { return }
        change {
          $0.migrateBackgroundAlerts()
          $0.setAlertMode(mode, for: kind)
        }
        if mode != .off { requestBackgroundAlerts() }
      }
      rows.item(kind.title, controls: [choice])
    }
    generalToggle(rows, "Alert panel", "", value: p.attentionPanelEnabled != false, key: \.attentionPanelEnabled)
    if p.attentionPanelEnabled != false {
      let record = ShortcutButton()
      record.title = p.attentionPanelShortcut?.title ?? "Set shortcut…"
      record.toolTip = record.title
      record.setAccessibilityLabel("Alert panel shortcut")
      record.recordEvent = { [weak self] event in
        guard let self else { return false }
        let binding = event.flatMap(AttentionShortcut.init)
        guard event == nil || binding != nil else { return false }
        if workspace.live, workspace.owner?.root.attention.setShortcut(binding) != true { return false }
        change { $0.attentionPanelShortcut = binding }
        return true
      }
      rows.item("Alert panel shortcut", controls: [
        generalReset(p.attentionPanelShortcut != nil, "Clear alert panel shortcut") { [weak record] in
          _ = record?.recordEvent?(nil)
        }, record,
      ].compactMap { $0 })
    }
    phoneAlertsRow(rows)
    generalToggle(rows, "Fox Connect join requests",
      "Show a notification when a machine asks to join. Dismissing or rejecting a request silences new notifications for 24 hours.",
      value: p.hostRequestNotificationsEnabled != false, key: \.hostRequestNotificationsEnabled)

    rows.section("Sidebar")
    let entries = NavigationEntry.allCases
    let hidden = p.hiddenNavigationEntries ?? []
    let summary = entries.filter { !hidden.contains($0) }.map(\.title).joined(separator: ", ")
    let current = summary.isEmpty ? "None" : summary
    let navigation = Choice("Navigation entries", [current + " "] + entries.map(\.title), current + " ") {
      [weak self] title in
      guard let entry = entries.first(where: { $0.title == title }) else { return }
      self?.change {
        var next = $0.hiddenNavigationEntries ?? []
        if !next.insert(entry).inserted { next.remove(entry) }
        $0.hiddenNavigationEntries = next.isEmpty ? nil : next
      }
    }
    navigation.item(at: 0)?.isHidden = true
    for (item, entry) in zip(navigation.itemArray.dropFirst(), entries) {
      item.state = hidden.contains(entry) ? .off : .on
      item.image = NSImage(systemSymbolName: entry.symbol, accessibilityDescription: nil)
    }
    rows.item("Navigation entries",
      "Choose which links appear in the sidebar. Settings always stays visible. Saved on this device.",
      controls: [
        generalReset(!hidden.isEmpty, "Show all navigation entries") { [weak self] in
          self?.change { $0.hiddenNavigationEntries = nil }
        }, navigation,
      ].compactMap { $0 })

    rows.item("Project grouping", "Combine matching repositories across environments.", controls: [
      generalReset((p.sidebarProjectGroupingMode ?? .repository) != .repository,
        "Reset project grouping to default") { [weak self] in
        self?.change { $0.sidebarProjectGroupingMode = nil }
      },
      SettingsSwitch("Project grouping", on: p.sidebarProjectGroupingMode != .separate) {
        [weak self] value in self?.change { $0.setProjectGrouping(value) }
      },
    ].compactMap { $0 })
    let order = p.sidebarProjectSortOrder ?? (workspace.tabs.projectOrder.isEmpty ? .updated : .manual)
    generalChoice(rows, "Project order", "Order of projects in the sidebar project picker and command palette.",
      choices: ProjectSortOrder.allCases, selection: order, defaultValue: .updated,
      key: \.sidebarProjectSortOrder, title: \.title)
    generalToggle(rows, "Working section",
      "Fold working and monitoring chats into a Working section. They return to the top of the inbox when they need you. The sidebar has no Working section while chats are grouped by project.",
      value: p.sidebarWorkingShelfEnabled != false, key: \.sidebarWorkingShelfEnabled, defaultValue: true)

    rows.section("Confirmations")
    generalToggle(rows, "Unpin confirmation", "Ask before unpinning a chat from the pinned section.",
      value: p.confirmThreadUnpin == true, key: \.confirmThreadUnpin, defaultValue: false,
      accessibility: "Confirm chat unpinning")
    generalToggle(rows, "Archive confirmation",
      "Require a second click on the inline archive action before a chat is archived.",
      value: p.confirmThreadArchive == true, key: \.confirmThreadArchive, defaultValue: false,
      accessibility: "Confirm chat archiving")
    generalToggle(rows, "Delete confirmation", "Ask before deleting a chat and its history.",
      value: p.confirmThreadDelete != false, key: \.confirmThreadDelete, defaultValue: true,
      accessibility: "Confirm chat deletion")
    generalChoice(rows, "Quit shortcut", "Hold mode also quits on two quick presses.",
      choices: QuitShortcut.allCases, selection: p.quitShortcut ?? .hold, defaultValue: .hold,
      key: \.quitShortcut, title: \.title)

    rows.section("Display")
    generalToggle(rows, "Show usage consumed",
      "Fill usage limit bars from 0% to 100% used instead of draining the remaining allowance.",
      value: p.usageLimitsShowUsed == true, key: \.usageLimitsShowUsed, defaultValue: false)
    generalChoice(rows, "Language", "System default follows your browser or OS language.",
      choices: ["system"] + NativeStrings.languages, selection: p.language ?? "en",
      defaultValue: "en", key: \.language) { language in
        guard language != "system" else { return "System default" }
        return Locale(identifier: language).localizedString(forIdentifier: language) ?? language
      }
    generalChoice(rows, "Time format", "System default follows your browser or OS clock preference.",
      choices: TimestampFormat.allCases, selection: p.timestampFormat ?? .locale, defaultValue: .locale,
      key: \.timestampFormat, title: \.title)
    generalPrivacyRows(rows)
    loadGeneralHost()
  }

  private func generalReset(
    _ changed: Bool, _ label: String, _ action: @escaping () -> Void
  ) -> ActionButton? {
    guard changed else { return nil }
    return workspace.s.button(label, "arrow.counterclockwise", action)
  }

  private func generalToggle(
    _ rows: SettingsRows, _ label: String, _ help: String, value: Bool,
    key: WritableKeyPath<Preferences, Bool?>, defaultValue: Bool? = nil, accessibility: String? = nil
  ) {
    let toggle = SettingsSwitch(accessibility ?? label, on: value) { [weak self] on in
      self?.change { $0[keyPath: key] = on }
    }
    let reset = generalReset(defaultValue.map { value != $0 } ?? false,
      "Reset " + label.lowercased() + " to default") { [weak self] in
        self?.change { $0[keyPath: key] = nil }
      }
    rows.item(label, help, controls: [reset, toggle].compactMap { $0 })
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
      "Reset " + label.lowercased() + " to default") { [weak self] in
        self?.change { $0[keyPath: key] = defaultValue }
      }
    rows.item(label, help, controls: [reset, choice].compactMap { $0 })
  }
}

extension Workspace {
  var projectPickerGroups: [[Project]] {
    let projects = orderedSettingsProjects.filter { $0.path != scratchRoot }
    let mode = p.sidebarProjectGroupingMode ?? .repository
    let groups = Dictionary(grouping: projects) { mode.key(for: $0) }
    var seen: Set<String> = []
    return projects.compactMap {
      let key = mode.key(for: $0)
      return seen.insert(key).inserted ? groups[key] : nil
    }
  }

  func openNavigationEntry(_ entry: NavigationEntry) {
    switch entry {
    case .usage: showUsageLimits()
    case .pullRequests, .issues:
      guard let base = owner?.destination?.base ?? webAddress(p.origin) else {
        report("Connect to your Fox environment first.")
        return
      }
      NSWorkspace.shared.open(base.appending(path: entry == .pullRequests ? "pull-requests" : "issues"))
    }
  }

  private func showUsageLimits() {
    guard let anchor = footerButtons.last else { return }
    navigationPopover?.close()
    let windows = providers.flatMap { provider in
      (provider.usageLimits?.windows ?? []).map { (provider.displayName ?? provider.instanceId, $0) }
    }
    let width: CGFloat = 340
    let height: CGFloat = min(580, max(98, 58 + CGFloat(windows.count) * 57))
    let view = Surface(frame: NSRect(x: 0, y: 0, width: width, height: height))
    view.paint(s.panel)
    view.put(s.label("Usage limits", 1, s.text, .semibold), 16, 14, width - 32, 22)
    if windows.isEmpty {
      view.put(s.label(connected ? "No usage limits available" : "Connect to see usage limits", -2, s.muted),
        16, 52, width - 32, 22)
    } else {
      let list = SettingsRows(s)
      list.section("", framed: false)
      for (provider, window) in windows {
        let percent = p.usagePercent(window.usedPercent)
        let direction = p.usageLimitsShowUsed == true ? "used" : "remaining"
        let bar = Surface(frame: NSRect(x: 0, y: 0, width: 290, height: 38))
        bar.put(s.label(provider + " · " + window.label, -1), 0, 0, 212, 20)
        let value = s.label("\(Int(percent.rounded()))% " + direction, -3, s.muted)
        value.alignment = .right
        bar.put(value, 202, 0, 88, 20)
        let track = Surface()
        track.paint(s.raised, 3)
        bar.put(track, 0, 25, 290, 6)
        let fill = Surface()
        fill.paint(s.accent, 3)
        track.put(fill, 0, 0, 290 * percent / 100, 6)
        list.block(bar, height: 45, target: provider + " " + window.label)
      }
      view.put(list, 16, 43, width - 28, height - 43)
    }
    let controller = NSViewController()
    controller.view = view
    let popover = NSPopover()
    popover.contentViewController = controller
    popover.contentSize = view.frame.size
    popover.appearance = appearance
    popover.behavior = .transient
    navigationPopover = popover
    popover.show(relativeTo: anchor.bounds, of: anchor, preferredEdge: .maxY)
  }
}
