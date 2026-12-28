import ExpoModulesCore
import UIKit
import UserNotifications

public final class T3AttentionNotificationSubscriber: ExpoAppDelegateSubscriber {
  public func application(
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
}

