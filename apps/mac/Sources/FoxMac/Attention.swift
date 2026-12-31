import AppKit
import FoxKit
import UserNotifications

extension ShellState {
  func waiting(front: Bool) -> [Chat] { front || stale ? [] : chats.filter(\.needsYou) }
}

enum AlertMode: String, CaseIterable, Codable {
  case off, quiet, sound

  var title: String { rawValue.capitalized }
}

enum AttentionKind: String, CaseIterable {
  case request, finished, failed

  var title: String {
    switch self {
    case .request: "Needs you"
    case .finished: "New result"
    case .failed: "Failed"
    }
  }

  var settingTitle: String {
    switch self {
    case .request: "When an agent needs you"
    case .finished: "When there is a new result"
    case .failed: "When an agent fails"
    }
  }

  var symbol: String {
    switch self {
    case .request: "bell"
    case .finished: "checkmark.circle"
    case .failed: "exclamationmark.circle"
    }
  }

  static func outcome(previous: Chat?, current: Chat) -> Self? {
    if current.requestID != nil, current.requestID != previous?.requestID { return .request }
    guard let previous,
      current.status != previous.status || current.resultID != previous.resultID
        || current.resultAt != previous.resultAt else { return nil }
    if current.failed == true { return .failed }
    if current.status == .done { return .finished }
    if current.needsYou, previous.status != .needsYou { return .request }
    return nil
  }
}

extension Preferences {
  func alertMode(_ kind: AttentionKind) -> AlertMode {
    guard alerts != false else { return .off }
    let saved = switch kind {
    case .request: needsYouAlert
    case .finished: doneAlert
    case .failed: failedAlert
    }
    if let saved { return saved }
    if alerts == true {
      guard alertKinds?[kind.rawValue] != false else { return .off }
      return alertSound == "Silent" ? .quiet : .sound
    }
    return kind == .request ? .sound : .quiet
  }

  mutating func setAlertMode(_ mode: AlertMode, for kind: AttentionKind) {
    switch kind {
    case .request: needsYouAlert = mode
    case .finished: doneAlert = mode
    case .failed: failedAlert = mode
    }
  }

  mutating func migrateBackgroundAlerts() {
    guard alerts != nil else { return }
    let modes = AttentionKind.allCases.map { ($0, alertMode($0)) }
    for (kind, mode) in modes { setAlertMode(mode, for: kind) }
    alerts = nil
    alertKinds = nil
    if alertSound == "Silent" { alertSound = nil }
  }
}

@MainActor final class Attention: NSObject, UNUserNotificationCenterDelegate {
  struct Notice {
    let chat: Chat
    let kind: AttentionKind
    var request: String?
  }

  weak var app: Application?
  var item: NSStatusItem?
  var pending = [String: Notice]()
  private var observations = [String: Chat]()
  private var lastFrontChat: String?
  var center: UNUserNotificationCenter?
  private let hotKey = AttentionHotKey()
  private var alertsPanel: AlertsPanel?

  var supportsShortcut: Bool { hotKey.prepare() }

  func setShortcut(_ shortcut: AttentionShortcut?) -> Bool {
    hotKey.set(shortcut, attention: self)
  }

  @objc func revealPanel() {
    guard let app, app.workspace.p.attentionPanelEnabled != false else { return }
    if alertsPanel == nil { alertsPanel = AlertsPanel(app: app) }
    guard let alertsPanel else { return }
    if alertsPanel.isVisible { alertsPanel.orderOut(nil); return }
    alertsPanel.refresh()
    if let button = item?.button, let screen = button.window?.screen {
      let width = alertsPanel.frame.width
      alertsPanel.setFrameTopLeftPoint(NSPoint(x: screen.visibleFrame.maxX - width - 12,
        y: screen.visibleFrame.maxY - 8))
    }
    alertsPanel.makeKeyAndOrderFront(nil)
  }

  func start(_ app: Application) {
    self.app = app
    if app.workspace.p.attentionPanelEnabled != false {
      _ = setShortcut(app.workspace.p.attentionPanelShortcut)
    }
    for name in [NSApplication.didBecomeActiveNotification, NSApplication.didResignActiveNotification] {
      NotificationCenter.default.addObserver(self, selector: #selector(refresh), name: name, object: NSApp)
    }
    if Bundle.main.bundleURL.pathExtension == "app" {
      let c = UNUserNotificationCenter.current()
      center = c
      c.delegate = self
      let open = UNNotificationAction(identifier: "open", title: "Open", options: .foreground)
      let yes = UNNotificationAction(
        identifier: "allow", title: "Allow once", options: .authenticationRequired)
      let no = UNNotificationAction(
        identifier: "decline", title: "Decline", options: .authenticationRequired)
      c.setNotificationCategories([
        .init(identifier: "approval", actions: [yes, no, open], intentIdentifiers: []),
        .init(identifier: "waiting", actions: [open], intentIdentifiers: []),
      ])
    }
  }

  private var frontChat: String? {
    guard let app, NSApp.isActive, let key = NSApp.keyWindow else { return nil }
    guard case .chat(let id) = ([app] + app.children).first(where: { $0.main === key })?.workspace.selected
    else { return nil }
    return id
  }

  func stop() {
    for id in Array(pending.keys) { remove(id) }
    setWaiting([], showPanel: false)
  }

  private func remove(_ id: String) {
    pending[id] = nil
    center?.removeDeliveredNotifications(withIdentifiers: [id])
    center?.removePendingNotificationRequests(withIdentifiers: [id])
  }

  func frontChanged() {
    if lastFrontChat != frontChat { refresh() }
  }

  @objc func refresh() {
    guard let app else { stop(); return }
    let workspace = app.workspace
    let reachable = Set(workspace.places.map { $0.id ?? "" }.filter { id in
      !workspace.isStale(ComputerID.any(id.isEmpty ? nil : id))
    })
    guard !reachable.isEmpty else { stop(); return }
    let chats = workspace.shell.chats.filter { reachable.contains(ComputerID.computer($0.id) ?? "") }
    let front = frontChat
    lastFrontChat = front
    let current = Dictionary(uniqueKeysWithValues: chats.map { ($0.id, $0) })
    let muted = Set(chats.filter { workspace.isTabMuted(.chat($0.id)) }.map(\.id))
    let waiting = chats.filter { $0.id != front && $0.needsYou && !muted.contains($0.id) }
    setWaiting(waiting, showPanel: workspace.p.attentionPanelEnabled != false)
    if alertsPanel?.isVisible == true { alertsPanel?.refresh() }
    for (id, notice) in pending where reachable.contains(ComputerID.computer(notice.chat.id) ?? "") {
      let row = current[notice.chat.id]
      if workspace.p.alertMode(notice.kind) == .off || muted.contains(notice.chat.id)
        || row == nil || front == notice.chat.id
        || (notice.kind != .request && row.map { Self.snoozedForCompletion($0) } == true)
        || (notice.kind == .request && (row?.requestID != notice.chat.requestID || row?.needsYou != true))
      {
        remove(id)
      }
    }
    let old = observations
    observations = current.merging(old.filter { !reachable.contains(ComputerID.computer($0.key) ?? "") }) { row, _ in row }
    if let front, let chat = current[front], let view = NSApp.keyWindow?.contentView,
      NSWorkspace.shared.isVoiceOverEnabled
    {
      for announcement in Self.runAnnouncements(previous: old[front], current: chat) {
        NSAccessibility.post(element: view, notification: .announcementRequested,
          userInfo: [.announcement: announcement, .priority: NSAccessibilityPriorityLevel.high.rawValue])
      }
    }
    guard center != nil else { return }
    for chat in chats where chat.id != front && !muted.contains(chat.id) {
      if let kind = AttentionKind.outcome(previous: old[chat.id], current: chat),
        workspace.p.alertMode(kind) != .off, kind == .request || !Self.snoozedForCompletion(chat)
      {
        post(chat, kind: kind, workspace: workspace)
      }
    }
  }

  static func snoozedForCompletion(_ chat: Chat, now: Date = .now) -> Bool {
    guard let wake = chat.snoozedUntil else { return false }
    if now < wake { return true }
    guard let finish = chat.resultAt, let began = chat.snoozedAt else { return false }
    return began <= finish && finish < wake
  }

  static func runAnnouncements(previous: Chat?, current: Chat) -> [String] {
    guard let previous else { return [] }
    var messages = [String]()
    if current.status == .working, let id = current.activeRunID, previous.activeRunID != id {
      messages.append(NativeStrings.text("Run started"))
    }
    switch AttentionKind.outcome(previous: previous, current: current) {
    case .request: messages.append(NativeStrings.text("Needs your answer"))
    case .finished: messages.append(NativeStrings.text("Run finished"))
    case .failed: messages.append(NativeStrings.text("Run failed"))
    case nil:
      if previous.activeRunID != nil, current.activeRunID == nil,
        previous.status == .working, current.status != .working
      {
        messages.append(NativeStrings.text("Run ended"))
      }
    }
    return messages
  }

  private func setWaiting(_ chats: [Chat], showPanel: Bool = true) {
    NSApp.dockTile.badgeLabel = chats.isEmpty ? nil : String(chats.count)
    guard showPanel else {
      alertsPanel?.orderOut(nil)
      if let item {
        NSStatusBar.system.removeStatusItem(item)
        self.item = nil
      }
      return
    }
    let count = String(chats.count)
    let entry = item ?? NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
    item = entry
    entry.button?.title = chats.isEmpty ? clientName : clientName + " " + count
    entry.button?.target = self
    entry.button?.action = #selector(revealPanel)
  }

  private func post(_ chat: Chat, kind: AttentionKind, workspace: Workspace) {
    guard let center else { return }
    for (id, notice) in pending where notice.chat.id == chat.id && notice.kind == kind { remove(id) }
    let id = UUID().uuidString
    pending[id] = Notice(chat: chat, kind: kind)
    Task { [weak self] in
      let row = kind == .request ? await Self.approval(workspace.server, chat.id) : nil
      guard let self, pending[id] != nil, frontChat != chat.id else { return }
      let content = UNMutableNotificationContent()
      content.title = chat.title
      if let name = workspace.markStyle(for: chat.id)?.name { content.subtitle = name }
      content.categoryIdentifier = "waiting"
      switch kind {
      case .request: content.body = chat.pendingSummary ?? "An agent needs your answer."
      case .finished: content.body = "The run finished."
      case .failed: content.body = "The run failed."
      }
      if let row, let request = row.requestID,
        case .approval(_, _, let choices, nil) = row.detail,
        choices.contains(where: { $0.decision == .accept && $0.warning == nil }),
        choices.contains(where: { $0.decision == .decline && $0.warning == nil })
      {
        content.categoryIdentifier = "approval"
        content.body = String(row.displayText.prefix(240))
        pending[id]?.request = request
      }
      let mode = workspace.p.alertMode(kind)
      let sound = workspace.p.alertSound ?? "Default"
      if mode == .sound && !["Glass", "Pop"].contains(sound) { content.sound = .default }
      do {
        try await center.add(.init(identifier: id, content: content, trigger: nil))
        guard pending[id] != nil, frontChat != chat.id else { remove(id); return }
        if mode == .sound, ["Glass", "Pop"].contains(sound), await center.notificationSettings().soundSetting == .enabled {
          NSSound(named: NSSound.Name(sound))?.play()
        }
      } catch { remove(id) }
    }
  }

  static func approval(_ server: any FoxServer, _ id: String) async -> ChatMessage? {
    var chat = server.chat(id).makeAsyncIterator()
    guard case .snapshot(let rows) = try? await chat.next() else { return nil }
    let list = rows.filter {
      if case .approval(_, _, _, nil) = $0.detail { return !$0.responses.isEmpty }
      return false
    }
    return list.count == 1 ? list.first : nil
  }

  @objc func selectChat(_ sender: NSMenuItem) {
    if let id = sender.representedObject as? String { open(id) }
  }

  func open(_ id: String) {
    app?.main.makeKeyAndOrderFront(nil)
    app?.workspace.open(id)
    NSApp.activate()
  }

  nonisolated func userNotificationCenter(
    _ center: UNUserNotificationCenter, willPresent notification: UNNotification
  ) async -> UNNotificationPresentationOptions {
    await presentation(notification.request.identifier)
  }

  private func presentation(_ id: String) -> UNNotificationPresentationOptions {
    guard let notice = pending[id], notice.chat.id != frontChat else { return [] }
    return [.banner, .list, .sound]
  }

  nonisolated func userNotificationCenter(
    _ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse
  ) async {
    let id = response.notification.request.identifier
    let action = response.actionIdentifier
    await respond(id, action)
  }

  func respond(_ id: String, _ action: String) async {
    guard let notice = pending.removeValue(forKey: id), let w = app?.workspace else { return }
    let chat = notice.chat.id
    guard ["allow", "decline"].contains(action), let request = notice.request,
      let row = await Self.approval(w.server, chat), row.requestID == request,
      case .approval(_, _, let options, nil) = row.detail,
      options.contains(where: {
        $0.decision == (action == "allow" ? .accept : .decline) && $0.warning == nil
      }),
      w.facts(for: chat).connected, frontChat != chat,
      w.shell.chats.contains(where: { $0.id == chat && $0.requestID == notice.chat.requestID })
    else {
      open(chat)
      return
    }
    do {
      try await w.server.send(
        .approve(chat, requestID: request, decision: action == "allow" ? .accept : .decline))
    } catch {
      open(chat)
      w.report(error.localizedDescription)
    }
  }
}
