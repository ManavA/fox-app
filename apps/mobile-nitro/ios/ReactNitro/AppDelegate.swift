import NitroUIApp
import NitroUIDev
import NitroUIRuntime
import T3Platform
import T3UIKit
import UIKit
import UserNotifications
import os

@main
final class AppDelegate: NitroUIAppDelegate {
  private static let startupLog = OSLog(subsystem: "com.t3tools.nitrotrial", category: .pointsOfInterest)

  static func markStartupPhase(_ phase: String) {
    os_signpost(.event, log: startupLog, name: "Startup phase", "%{public}@", phase)
  }

  override func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?
  ) -> Bool {
    Self.markStartupPhase("App delegate entered")
    T3StartupPrefetch.shared.start()
    T3RenderWarmup.start()
    nitroUIRegisterAppModules()
    registerDevLoader()
    T3AppEvents.shared.install()
    T3IntentsBridge.install()
    // apps/mobile's GLASS_HEADER_OPTIONS: transparent bar with no hairline shadow and 18 pt heavy title.
    let barAppearance = UINavigationBarAppearance()
    if #available(iOS 26.0, *) {
      barAppearance.configureWithTransparentBackground()
    } else {
      barAppearance.configureWithDefaultBackground()
    }
    barAppearance.shadowColor = .clear
    barAppearance.titleTextAttributes = [
      .font: UIFont.systemFont(ofSize: 18, weight: .heavy)
    ]
    let navigationBar = UINavigationBar.appearance()
    navigationBar.titleTextAttributes = barAppearance.titleTextAttributes
    navigationBar.standardAppearance = barAppearance
    navigationBar.scrollEdgeAppearance = barAppearance
    navigationBar.compactAppearance = barAppearance
    navigationBar.compactScrollEdgeAppearance = barAppearance
    Self.markStartupPhase("Native runtime starting")
    return super.application(application, didFinishLaunchingWithOptions: launchOptions)
  }

  func application(
    _ application: UIApplication,
    didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data
  ) {
    T3AppEvents.shared.didRegisterForRemoteNotifications(deviceToken: deviceToken)
  }

  func application(
    _ application: UIApplication,
    didFailToRegisterForRemoteNotificationsWithError error: Error
  ) {
    T3AppEvents.shared.didFailToRegisterForRemoteNotifications(error: error)
  }

  func application(
    _ application: UIApplication,
    didReceiveRemoteNotification userInfo: [AnyHashable: Any],
    fetchCompletionHandler completionHandler: @escaping (UIBackgroundFetchResult) -> Void
  ) {
    guard
      let clear = userInfo["clearAttention"] as? [String: Any],
      let environmentId = clear["environmentId"] as? String,
      let threadId = clear["threadId"] as? String,
      let timestamp = clear["updatedAt"] as? String
    else {
      completionHandler(.noData)
      return
    }

    let center = UNUserNotificationCenter.current()
    center.getDeliveredNotifications { delivered in
      let identifiers = delivered.compactMap { notification -> String? in
        guard
          let body = notification.request.content.userInfo["body"] as? [String: Any],
          body["environmentId"] as? String == environmentId,
          body["threadId"] as? String == threadId,
          let phase = body["phase"] as? String,
          phase == "waiting_for_approval" || phase == "waiting_for_input",
          let postedAt = body["updatedAt"] as? String,
          postedAt <= timestamp
        else { return nil }
        return notification.request.identifier
      }
      center.removeDeliveredNotifications(withIdentifiers: identifiers)
      completionHandler(identifiers.isEmpty ? .noData : .newData)
    }
  }

  override var keyCommands: [UIKeyCommand]? {
    T3HardwareKeyboardManager.shared.keyCommands()
  }

  override func canPerformAction(_ action: Selector, withSender sender: Any?) -> Bool {
    if action == T3HardwareKeyboardManager.commandSelector {
      return T3HardwareKeyboardManager.shared.canPerform(sender: sender)
    }
    return super.canPerformAction(action, withSender: sender)
  }

  @objc func handleT3HardwareKeyboardCommand(_ sender: UIKeyCommand) {
    T3HardwareKeyboardManager.shared.handle(sender)
  }
}
