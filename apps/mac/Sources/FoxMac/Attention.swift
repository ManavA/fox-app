import AppKit
import FoxKit
import UserNotifications

extension ShellState {
  func waiting(front: Bool) -> [Chat] { front || stale ? [] : chats.filter(\.needsYou) }
}

@MainActor final class Attention: NSObject, UNUserNotificationCenterDelegate {
  weak var app: Application?
  var item: NSStatusItem?
  var pending = [String: (chat: Chat, request: String?)]()
  var center: UNUserNotificationCenter?
  func start(_ app: Application) {
    self.app = app
    for name in [NSWindow.didBecomeKeyNotification, NSWindow.didResignKeyNotification] {
      NotificationCenter.default.addObserver(
        self, selector: #selector(refresh), name: name, object: app.main)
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
  func stop() {
    guard item != nil || !pending.isEmpty else { return }
    pending.removeAll()
    center?.removeAllDeliveredNotifications()
    center?.removeAllPendingNotificationRequests()
    if let item {
      NSStatusBar.system.removeStatusItem(item)
      self.item = nil
    }
    NSApp.dockTile.badgeLabel = nil
  }
  @objc func refresh() {
    guard let app, app.workspace.connected else {
      stop()
      return
    }
    let w = app.workspace
    let chats = w.shell.waiting(
      front: app.main.isKeyWindow || app.children.contains { $0.main.isKeyWindow })
    guard !chats.isEmpty else {
      stop()
      return
    }
    let count = String(chats.count)
    NSApp.dockTile.badgeLabel = count
    let entry = item ?? NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
    item = entry
    entry.button?.title = clientName + " " + count
    let menu = NSMenu()
    menu.addItem(withTitle: count + " waiting", action: nil, keyEquivalent: "")
    for chat in chats {
      let action = menu.addItem(
        withTitle: chat.title, action: #selector(selectChat), keyEquivalent: "")
      action.target = self
      action.representedObject = chat.id
      if #available(macOS 14.4, *), let line = firstLine(chat.pendingSummary) {
        action.subtitle = line
      }
    }
    entry.menu = menu
    for (id, pair) in pending where !chats.contains(pair.chat) || w.p.alerts != true {
      center?.removeDeliveredNotifications(withIdentifiers: [id])
      center?.removePendingNotificationRequests(withIdentifiers: [id])
      pending[id] = nil
    }
    guard w.p.alerts == true, let center else { return }
    for chat in chats where !pending.values.contains(where: { $0.chat.id == chat.id }) {
      let id = UUID().uuidString
      pending[id] = (chat, nil)
      Task { [weak self] in
        let row = await Self.approval(w.server, chat.id)
        guard let self, pending[id] != nil, !app.main.isKeyWindow else { return }
        let content = UNMutableNotificationContent()
        content.title = chat.title
        content.body = [
          chat.pendingNotice, w.shell.projects.first { $0.id == chat.projectID }?.name,
        ].compactMap { $0 }.joined(separator: " · ")
        content.categoryIdentifier = "waiting"
        if let row, let request = row.requestID,
          case .approval(_, _, let choices, nil) = row.detail,
          choices.contains(where: { $0.decision == .accept && $0.warning == nil }),
          choices.contains(where: { $0.decision == .decline && $0.warning == nil })
        {
          content.categoryIdentifier = "approval"
          content.body = String(row.displayText.prefix(240))
          pending[id]?.request = request
        }
        try? await center.add(.init(identifier: id, content: content, trigger: nil))
        if pending[id] == nil { center.removeDeliveredNotifications(withIdentifiers: [id]) }
      }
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
    _ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse
  ) async {
    let id = response.notification.request.identifier
    let action = response.actionIdentifier
    await respond(id, action)
  }
  func respond(_ id: String, _ action: String) async {
    guard let pair = pending.removeValue(forKey: id), let w = app?.workspace else { return }
    let chat = pair.chat.id
    guard ["allow", "decline"].contains(action), let request = pair.request,
      let row = await Self.approval(w.server, chat), row.requestID == request,
      case .approval(_, _, let options, nil) = row.detail,
      options.contains(where: {
        $0.decision == (action == "allow" ? .accept : .decline) && $0.warning == nil
      }),
      w.connected, app?.main.isKeyWindow == false,
      app?.children.contains(where: { $0.main.isKeyWindow }) == false,
      w.shell.chats.contains(pair.chat)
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
