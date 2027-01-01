import AppKit
import FoxKit

/// What macOS would say in a banner, said inside the window when Fox may not show banners.
struct WindowAlert: Equatable {
  let id, chat, title, text: String

  @MainActor static func words(_ alerts: [WindowAlert]) -> String {
    guard let last = alerts.last else { return "" }
    if alerts.count == 1 { return last.title + "\n" + last.text }
    let names = alerts.suffix(3).map(\.title).joined(separator: " · ")
    return said("%1$@ chats have updates", String(alerts.count)) + "\n" + names
  }
}

extension Workspace {
  func showAlert(_ alert: WindowAlert) {
    alerts.removeAll { $0.chat == alert.chat }
    alerts.append(alert)
    alertsChanged()
  }

  func dropAlert(_ id: String) {
    guard alerts.contains(where: { $0.id == id }) else { return }
    alerts.removeAll { $0.id == id }
    alertsChanged()
  }

  func dropAlerts() {
    alerts = []
    alertsChanged()
  }

  private func alertsChanged() {
    alertTimer?.cancel()
    alertTimer = nil
    offerNoticeActions()
    needsLayout = true
  }

  func updateAlertTimer() {
    guard showsAlert, usageSheet == nil, NSApp.isActive || !live else {
      alertTimer?.cancel()
      alertTimer = nil
      return
    }
    guard alertTimer == nil else { return }
    if let window {
      NSAccessibility.post(element: window, notification: .announcementRequested, userInfo: [
        .announcement: WindowAlert.words(alerts), .priority: NSAccessibilityPriorityLevel.medium.rawValue,
      ])
    }
    alertTimer = Task { [weak self, noticeLifetime] in
      do { try await Task.sleep(for: noticeLifetime) } catch { return }
      self?.dropAlerts()
    }
  }

  var alertActions: [(title: String, run: () -> Void)] {
    guard let last = alerts.last else { return [] }
    if alerts.count > 1 {
      return [(NativeStrings.text("Open alerts"), { [weak self] in self?.openWindowAlerts() })]
    }
    return [(NativeStrings.text("Open chat"), { [weak self] in
      self?.dropAlerts()
      self?.open(last.chat)
    })]
  }

  private func openWindowAlerts() {
    let rows = alerts.reversed().map { alert in
      let place = shell.chats.first(where: { $0.id == alert.chat }).map { Attention.place($0, in: self) } ?? ""
      let detail = [place, alert.text].filter { !$0.isEmpty }.joined(separator: " · ")
      return Command("Alerts", alert.title, icon: "bell", subtitle: detail, chatID: alert.chat) { [weak self] in
        self?.open(alert.chat)
      }
    }
    dropAlerts()
    closeMenusForSearch()
    palette?.searchTask?.cancel()
    palette?.removeFromSuperview()
    let view = Palette(s, rows, "Alerts")
    view.centered = true
    view.dismiss = { [weak self] in self?.hidePalette() }
    palette = view
    addSubview(view)
    needsLayout = true
    window?.makeFirstResponder(view.field)
  }
}
