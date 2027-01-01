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
  var showsAlerts: Bool { AttentionKind.allCases.contains { alertMode($0) != .off } }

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
  /// Tests stand in for macOS here.
  var deliver: (@MainActor (UNNotificationRequest) async throws -> Void)?
  var play: (String) -> Void = { NSSound(named: NSSound.Name($0))?.play() }
  private let hotKey = AttentionHotKey()
  private var alertsPanel: AlertsPanel?

  var supportsShortcut: Bool { hotKey.prepare() }

  func setShortcut(_ shortcut: AttentionShortcut?) -> Bool {
    hotKey.set(shortcut, attention: self)
  }

  /// The place for everything that waits for the person. The anchor is in the coordinates of the screen.
  lazy var showNeeds: (NSRect) -> Void = { [weak self] anchor in
    guard let self, let app else { return }
    let panel = alertsPanel ?? AlertsPanel(app: app)
    alertsPanel = panel
    if panel.isVisible { panel.orderOut(nil); return }
    guard panel.closedAt.timeIntervalSinceNow < -0.3 else { return }
    panel.presentNeeds(at: anchor, on: app.main.screen)
  }

  @objc func revealPanel() {
    guard let app, app.workspace.p.attentionPanelEnabled != false else { return }
    let panel = alertsPanel ?? AlertsPanel(app: app)
    alertsPanel = panel
    if panel.isVisible { panel.orderOut(nil); return }
    // The click on the item has just closed the panel.
    guard panel.closedAt.timeIntervalSinceNow < -0.3 else { return }
    panel.present(under: item?.button)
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
      c.setNotificationCategories(Self.categories)
    }
  }

  var inFront: (() -> String?)?

  private var frontChat: String? {
    if let inFront { return inFront() }
    guard let app, NSApp.isActive, let key = NSApp.keyWindow else { return nil }
    guard case .chat(let id) = ([app] + app.children).first(where: { $0.main === key })?.workspace.selected
    else { return nil }
    return id
  }

  func stop() {
    for id in Array(pending.keys) { remove(id) }
    setWaiting([], showPanel: false)
  }

  private static var openAction: UNNotificationAction {
    UNNotificationAction(identifier: "open", title: NativeStrings.text("Open"), options: .foreground)
  }

  private static var categories: Set<UNNotificationCategory> {
    let yes = UNNotificationAction(
      identifier: "allow", title: NativeStrings.text("Allow once"), options: .authenticationRequired)
    let no = UNNotificationAction(
      identifier: "decline", title: NativeStrings.text("Decline"), options: .authenticationRequired)
    return [
      .init(identifier: "approval", actions: [yes, no, openAction], intentIdentifiers: []),
      .init(identifier: "limit", actions: [
        UNNotificationAction(identifier: "wait", title: NativeStrings.text("Wait, then continue"), options: .authenticationRequired),
        openAction,
      ], intentIdentifiers: []),
      .init(identifier: "waiting", actions: [openAction], intentIdentifiers: []),
    ]
  }

  /// The choices of one short question as buttons of its banner.
  static func questionActions(_ row: ChatMessage) -> [UNNotificationAction] {
    guard case .questions(let list) = row.detail, list.count == 1, let question = list.first, !question.multiple,
      (2...4).contains(question.choices.count) else { return [] }
    let choices = question.choices.enumerated().map { index, choice in
      UNNotificationAction(identifier: "choice-\(index)", title: ScreenMask.plain(choice.label), options: .authenticationRequired)
    }
    guard question.allowsText else { return choices }
    return choices + [UNTextInputNotificationAction(identifier: "reply", title: NativeStrings.text("Reply"),
      options: .authenticationRequired, textInputButtonTitle: NativeStrings.text("Send"),
      textInputPlaceholder: NativeStrings.text("Your answer"))]
  }

  private var questionCategories = [String: UNNotificationCategory]()

  private func registerCategories() async {
    guard let center else { return }
    questionCategories = questionCategories.filter { pending[$0.key] != nil }
    center.setNotificationCategories(Self.categories.union(questionCategories.values))
    _ = await center.notificationCategories()
  }

  private func maySpeak() async -> Bool {
    guard let center else { return deliver != nil }
    return await center.notificationSettings().authorizationStatus == .authorized
  }

  private func add(_ request: sending UNNotificationRequest) async throws {
    if let deliver { try await deliver(request) } else { try await center?.add(request) }
  }

  private func mayPlay() async -> Bool {
    guard let center else { return true }
    return await center.notificationSettings().soundSetting == .enabled
  }

  /// Project and computer, as the person knows them.
  static func place(_ chat: Chat, in workspace: Workspace) -> String {
    [workspace.shell.projects.first { $0.id == chat.projectID }?.name, workspace.markStyle(for: chat.id)?.name]
      .compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
  }

  private func remove(_ id: String) {
    pending[id] = nil
    for window in app.map({ [$0] + $0.children }) ?? [] { window.workspace.dropAlert(id) }
    center?.removeDeliveredNotifications(withIdentifiers: [id])
    center?.removePendingNotificationRequests(withIdentifiers: [id])
  }

  func frontChanged() {
    if lastFrontChat != frontChat { refresh() }
  }

  @objc func refresh() {
    guard let app else { stop(); return }
    for window in [app] + app.children { window.workspace.updateAlertTimer() }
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
    let waiting = workspace.sidebar.attentionChats.filter { $0.id != front && current[$0.id] != nil }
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
    var ended = [(chat: Chat, kind: AttentionKind)]()
    for chat in chats where chat.id != front && !muted.contains(chat.id) {
      if let kind = AttentionKind.outcome(previous: old[chat.id], current: chat),
        kind == .request || !Self.snoozedForCompletion(chat)
      {
        if kind != .request { ended.append((chat, kind)) }
        else if workspace.p.alertMode(kind) != .off { post(chat, kind: kind, workspace: workspace) }
      }
    }
    let results = groups.take(ended, chats: chats)
    for (chat, kind, body) in results where !muted.contains(chat.id) && chat.id != front
      && workspace.p.alertMode(kind) != .off { post(chat, kind: kind, workspace: workspace, body: body) }
  }

  private var groups = GroupResults()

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
    let entry = item ?? NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
    item = entry
    let count = chats.isEmpty ? "" : String(chats.count)
    entry.button?.image = Self.fox
    entry.button?.imagePosition = count.isEmpty ? .imageOnly : .imageLeading
    entry.button?.title = count
    entry.button?.setAccessibilityLabel(chats.isEmpty ? clientName : clientName + ", "
      + NativeStrings.text("%@ waiting").replacingOccurrences(of: "%@", with: count))
    entry.button?.target = self
    entry.button?.action = #selector(revealPanel)
  }

  static let fox: NSImage = {
    let image = NSImage(size: NSSize(width: 18, height: 18), flipped: true) { _ in
      func shape(_ points: [(CGFloat, CGFloat)]) -> NSBezierPath {
        let path = NSBezierPath()
        for (index, point) in points.enumerated() {
          let place = NSPoint(x: point.0 * 18 / 128, y: (point.1 + 1) * 18 / 128)
          if index == 0 { path.move(to: place) } else { path.line(to: place) }
        }
        path.close()
        return path
      }
      let head = shape([(22, 6), (46, 38), (82, 38), (106, 6), (113, 52), (122, 72), (78, 110), (64, 120), (50, 110), (6, 72), (15, 52)])
      head.windingRule = .evenOdd
      head.append(shape([(33, 60), (51, 69), (40, 75)]))
      head.append(shape([(95, 60), (77, 69), (88, 75)]))
      NSColor.black.setFill()
      head.fill()
      return true
    }
    image.isTemplate = true
    return image
  }()

  private static let connectionPrefix = "device-"

  /// Says that a device connected while Fox is in the background. False when macOS does not show it.
  func postConnection(_ text: String) async -> Bool {
    guard let center, app?.workspace.p.showsAlerts == true, await center.notificationSettings().authorizationStatus == .authorized else { return false }
    let content = UNMutableNotificationContent()
    content.title = clientName
    content.body = text
    return (try? await center.add(.init(identifier: Self.connectionPrefix + UUID().uuidString, content: Self.masked(content), trigger: nil))) != nil
  }

  func connectionsChanged() {
    if alertsPanel?.isVisible == true { alertsPanel?.refresh() }
  }

  private func post(_ chat: Chat, kind: AttentionKind, workspace: Workspace, body: String? = nil) {
    for (id, notice) in pending where notice.chat.id == chat.id && notice.kind == kind { remove(id) }
    let id = UUID().uuidString
    pending[id] = Notice(chat: chat, kind: kind)
    let server = workspace.server(for: chat.id)
    Task { [weak self] in
      let rows = body == nil ? await Self.messages(server, chat.id) : []
      guard let self, pending[id] != nil, frontChat != chat.id else { return }
      let agent = workspace.facts(for: chat.id).providers.first { $0.instanceId == chat.model?.instanceId }?.title
      let notice = Self.words(chat, kind: kind, rows: rows, agent: agent, clock: workspace.s.timestampFormat)
      guard await maySpeak() else {
        guard pending[id] != nil, frontChat != chat.id, let app else { return }
        let window = ([app] + app.children).first { $0.main.isKeyWindow } ?? app
        window.workspace.showAlert(.init(id: id, chat: chat.id, title: chat.title, text: body ?? notice.body))
        return
      }
      let content = UNMutableNotificationContent()
      content.title = chat.title
      content.subtitle = Self.place(chat, in: workspace)
      content.categoryIdentifier = notice.category
      content.body = body ?? notice.body
      pending[id]?.request = notice.request?.requestID
      if let request = notice.request {
        let actions = Self.questionActions(request)
        if !actions.isEmpty {
          content.categoryIdentifier = "question-" + id
          questionCategories[id] = .init(identifier: content.categoryIdentifier, actions: actions + [Self.openAction],
            intentIdentifiers: [])
          await registerCategories()
        }
      }
      let mode = workspace.p.alertMode(kind)
      let sound = workspace.p.alertSound ?? "Default"
      if mode == .sound && !["Glass", "Pop"].contains(sound) { content.sound = .default }
      do {
        try await add(.init(identifier: id, content: Self.masked(content), trigger: nil))
        guard pending[id] != nil, frontChat != chat.id else { remove(id); return }
        if mode == .sound, ["Glass", "Pop"].contains(sound), await mayPlay() {
          play(sound)
        }
      } catch { remove(id) }
    }
  }

  static func words(_ chat: Chat, kind: AttentionKind, rows: [ChatMessage], agent: String? = nil,
    clock: TimestampFormat = .locale, now: Date = .now)
    -> (body: String, category: String, request: ChatMessage?)
  {
    switch kind {
    case .finished: return (rows.answerPreview ?? NativeStrings.text("The run finished."), "waiting", nil)
    case .failed:
      if let limit = chat.limit {
        if limit.waiting, let text = limit.continues(clock: clock, now: now) { return (text, "waiting", nil) }
        return (limit.words(agent ?? NativeStrings.text("The agent"), clock: clock, now: now), limit.waiting ? "waiting" : "limit", nil)
      }
      return (rows.failurePreview ?? NativeStrings.text("The run failed."), "waiting", nil)
    case .request:
      let open = rows.filter(\.isOpenRequest)
      guard open.count == 1, let row = open.first else {
        return (chat.pendingSummary ?? NativeStrings.text("An agent needs your answer."), "waiting", nil)
      }
      if case .questions = row.detail { return (String(row.text.prefix(240)), "waiting", row) }
      guard case .approval(_, _, let choices, nil) = row.detail,
        choices.contains(where: { $0.decision == .accept && $0.warning == nil }),
        choices.contains(where: { $0.decision == .decline && $0.warning == nil })
      else { return (chat.pendingSummary ?? NativeStrings.text("An agent needs your answer."), "waiting", nil) }
      return (String(row.displayText.prefix(240)), "approval", row)
    }
  }

  private static func messages(_ server: any FoxServer, _ id: String) async -> [ChatMessage] {
    var chat = server.chat(id).makeAsyncIterator()
    guard case .snapshot(let rows) = try? await chat.next() else { return [] }
    return rows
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
    if id.hasPrefix(Self.connectionPrefix) || id.hasPrefix(Self.testPrefix) { return [.banner, .list] }
    guard let notice = pending[id], notice.chat.id != frontChat else { return [] }
    return [.banner, .list, .sound]
  }

  nonisolated func userNotificationCenter(
    _ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse
  ) async {
    let id = response.notification.request.identifier
    let action = response.actionIdentifier
    await respond(id, action, text: (response as? UNTextInputNotificationResponse)?.userText)
  }

  static let testPrefix = "fox-test-"

  static func masked(_ content: UNMutableNotificationContent) -> UNMutableNotificationContent {
    content.title = ScreenMask.plain(content.title)
    content.subtitle = ScreenMask.plain(content.subtitle)
    content.body = ScreenMask.plain(content.body)
    return content
  }

  static func testContent() -> UNNotificationContent {
    let content = UNMutableNotificationContent()
    content.title = NativeStrings.text("Notifications work")
    content.body = NativeStrings.text("Fox tells you here when an agent is done or needs you.")
    return content
  }

  /// Whether macOS took it. Only the person can say whether it was seen.
  func postTest() async -> Bool {
    guard let center else { return false }
    return (try? await center.add(UNNotificationRequest(identifier: Self.testPrefix + UUID().uuidString, content: Self.testContent(), trigger: nil))) != nil
  }

  func respond(_ id: String, _ action: String, text: String? = nil) async {
    if id.hasPrefix(Self.testPrefix) { return }
    if id.hasPrefix(Self.connectionPrefix) {
      app?.openSettings(.computers)
      return
    }
    guard let notice = pending.removeValue(forKey: id), let w = app?.workspace else { return }
    let chat = notice.chat.id
    let server = w.server(for: chat)
    if action == "wait" {
      await waitForLimit(notice.chat, on: server, in: w)
      return
    }
    let open = w.facts(for: chat).connected && notice.request != nil && action != "open"
      ? await Self.messages(server, chat).filter(\.isOpenRequest) : []
    guard open.count == 1, let row = open.first, let request = row.requestID, request == notice.request,
      let command = Self.command(action, text: text, row: row, request: request, chat: chat),
      w.facts(for: chat).connected, frontChat != chat,
      w.shell.chats.contains(where: { $0.id == chat && $0.requestID == notice.chat.requestID })
    else {
      self.open(chat)
      return
    }
    do {
      try await server.send(command)
    } catch {
      self.open(chat)
      w.report(error.localizedDescription)
    }
  }

  private func waitForLimit(_ chat: Chat, on server: any FoxServer, in w: Workspace) async {
    guard let limit = chat.limit, let source = server as? any ChatNoticeServer, w.facts(for: chat.id).connected,
      w.shell.chats.first(where: { $0.id == chat.id })?.limit?.runID == limit.runID
    else {
      open(chat.id)
      return
    }
    do {
      try await source.setLimitWait(chat.id, limit: limit, waits: true)
    } catch {
      open(chat.id)
      w.report(error.localizedDescription)
    }
  }

  private static func command(
    _ action: String, text: String?, row: ChatMessage, request: String, chat: String
  ) -> FoxCommand? {
    switch row.detail {
    case .approval(_, _, let options, nil):
      guard ["allow", "decline"].contains(action) else { return nil }
      let decision: ApprovalDecision = action == "allow" ? .accept : .decline
      guard options.contains(where: { $0.decision == decision && $0.warning == nil }) else { return nil }
      return .approve(chat, requestID: request, decision: decision)
    case .questions(let list):
      guard list.count == 1, let question = list.first, !question.multiple else { return nil }
      if action == "reply", question.allowsText,
        let text = text?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty
      {
        return .respond(chat, requestID: request, answers: [question.id: .text(text)])
      }
      guard action.hasPrefix("choice-"), let index = Int(action.dropFirst(7)), question.choices.indices.contains(index)
      else { return nil }
      return .respond(chat, requestID: request, answers: [question.id: .text(question.choices[index].value)])
    default: return nil
    }
  }
}

/// Workers of one lead end together, so their results make one notice.
@MainActor struct GroupResults {
  private var ended = [String: [String: AttentionKind]]()

  mutating func take(_ results: [(chat: Chat, kind: AttentionKind)], chats: [Chat])
    -> [(chat: Chat, kind: AttentionKind, body: String?)]
  {
    let byID = Dictionary(chats.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
    var notices = [(chat: Chat, kind: AttentionKind, body: String?)]()
    for (chat, kind) in results {
      if let lead = chat.parentID, byID[lead] != nil { ended[lead, default: [:]][chat.id] = kind }
      else { notices.append((chat, kind, nil)) }
    }
    for (lead, workers) in ended {
      guard let chat = byID[lead] else { ended[lead] = nil; continue }
      if chats.contains(where: { $0.parentID == lead && ($0.status == .working || $0.activeRunID != nil || $0.needsYou) }) { continue }
      ended[lead] = nil
      if workers.count == 1, let (id, kind) = workers.first {
        if let worker = byID[id] { notices.append((worker, kind, nil)) }
        continue
      }
      let failed = workers.values.count { $0 == .failed }
      notices.append((chat, failed > 0 ? .failed : .finished, Self.words(finished: workers.count - failed, failed: failed)))
    }
    return notices
  }

  static func words(finished: Int, failed: Int) -> String {
    let words = failed == 0 ? "%1 agents finished" : finished == 0 ? "%2 agents failed" : "%1 finished, %2 failed"
    return NativeStrings.text(words).replacingOccurrences(of: "%1", with: String(finished))
      .replacingOccurrences(of: "%2", with: String(failed))
  }
}

extension [ChatMessage] {
  var answerPreview: String? {
    guard let row = last(where: {
      $0.role == .assistant && $0.assistantPhase != "commentary" && $0.proposedPlan != true && !$0.text.hasPrefix("<think>")
        && !$0.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }) else { return nil }
    if case .thinking = row.detail { return nil }
    return row.text.firstSentence(160)
  }

  var failurePreview: String? {
    guard let row = last(where: {
      $0.failureClass != nil || ($0.state == .failed && $0.isCommand != true && $0.role != .diff && $0.role != .user)
    }) else { return nil }
    if case .tool(_, let output?, _) = row.detail, let line = output.firstLine { return String(line.prefix(160)) }
    return row.text.firstLine.map { String($0.prefix(160)) }
  }
}

extension String {
  fileprivate var firstLine: String? {
    split(whereSeparator: \.isNewline).lazy.map { $0.trimmingCharacters(in: .whitespaces) }.first { !$0.isEmpty }
  }

  /// The first sentence without Markdown signs. A heading counts only when nothing follows it.
  func firstSentence(_ limit: Int) -> String? {
    var fenced = false
    var heading: String?
    var line: String?
    for raw in split(whereSeparator: \.isNewline) {
      let text = raw.trimmingCharacters(in: .whitespaces)
      if text.hasPrefix("```") { fenced.toggle(); continue }
      if fenced || text.isEmpty || text.hasPrefix("|") || text.allSatisfy({ "-*_=".contains($0) }) { continue }
      if text.hasPrefix("#") {
        heading = heading ?? text.drop { $0 == "#" }.trimmingCharacters(in: .whitespaces)
        continue
      }
      line = text
      break
    }
    guard var text = line ?? heading else { return nil }
    text = text.replacing(/^([-*+]|\d+[.)]|>)\s+/, with: "")
      .replacing(/\[([^\]]+)\]\([^)]*\)/) { String($0.output.1) }
      .replacing(/\*\*|__|`/, with: "")
    var sentence = text
    text.enumerateSubstrings(in: text.startIndex..., options: .bySentences) { part, _, _, stop in
      if let part { sentence = part.trimmingCharacters(in: .whitespaces) }
      stop = true
    }
    return sentence.count <= limit ? sentence : String(sentence.prefix(limit - 1)).trimmingCharacters(in: .whitespaces) + "…"
  }
}
