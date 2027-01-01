import AppKit
import FoxKit

/// What macOS would say in a banner, said inside the window when Fox may not show banners.
struct WindowAlert: Equatable {
  let id, chat, title, text: String

  @MainActor static func words(_ alerts: [WindowAlert]) -> String {
    guard let last = alerts.last else { return "" }
    let chats = Set(alerts.map(\.chat)).count
    return chats > 1 ? said("%1$@ chats have updates", String(chats)) : last.title + "\n" + last.text
  }
}

extension Workspace {
  func showAlert(_ alert: WindowAlert) {
    alerts.removeAll { $0.chat == alert.chat }
    alerts.append(alert)
    if let window {
      NSAccessibility.post(element: window, notification: .announcementRequested, userInfo: [
        .announcement: WindowAlert.words(alerts), .priority: NSAccessibilityPriorityLevel.medium.rawValue,
      ])
    }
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
    offerNoticeActions()
    needsLayout = true
    alertTimer?.cancel()
    alertTimer = nil
    if NSApp.isActive || !live { startAlertTimer() }
  }

  /// The time runs only while somebody can read it.
  func startAlertTimer() {
    guard !alerts.isEmpty, alertTimer == nil else { return }
    alertTimer = Task { [weak self, noticeLifetime] in
      do { try await Task.sleep(for: noticeLifetime) } catch { return }
      self?.dropAlerts()
    }
  }

  var alertActions: [(title: String, run: () -> Void)] {
    guard let last = alerts.last else { return [] }
    if Set(alerts.map(\.chat)).count > 1 {
      return [(NativeStrings.text("Open alerts"), { [weak self] in
        self?.dropAlerts()
        self?.showSidebarAttention()
      })]
    }
    return [(NativeStrings.text("Open chat"), { [weak self] in
      self?.dropAlerts()
      self?.owner?.root.attention.open(last.chat)
    })]
  }
}
