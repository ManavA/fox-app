import AppKit
import FoxKit

/// Reports on a clock, and at once when Fox comes to the front or leaves it.
@MainActor final class ActivityReport {
  private let client = UUID().uuidString
  private let state: @MainActor () -> (visible: Bool, active: Bool, idle: TimeInterval)
  private let send: (ClientActivity) -> Void
  private var timer: Timer?

  init(state: @escaping @MainActor () -> (visible: Bool, active: Bool, idle: TimeInterval) = ActivityReport.here,
    send: @escaping (ClientActivity) -> Void) {
    (self.state, self.send) = (state, send)
  }

  func start() {
    guard timer == nil else { return }
    let timer = Timer(timeInterval: ClientActivity.interval, repeats: true) { [weak self] timer in
      guard let self else { return timer.invalidate() }
      MainActor.assumeIsolated { self.report() }
    }
    RunLoop.main.add(timer, forMode: .common)
    self.timer = timer
    for name in [NSApplication.didBecomeActiveNotification, NSApplication.didResignActiveNotification] {
      NotificationCenter.default.addObserver(self, selector: #selector(report), name: name, object: nil)
    }
  }

  func stop() {
    timer?.invalidate()
    timer = nil
    NotificationCenter.default.removeObserver(self)
  }

  @objc func report() {
    let now = state()
    send(ClientActivity(client: client, visible: now.visible, active: now.active, idle: now.idle))
  }

  static func here() -> (visible: Bool, active: Bool, idle: TimeInterval) {
    (NSApp.windows.contains { $0.isVisible && $0.occlusionState.contains(.visible) }, NSApp.isActive,
      CGEventSource.secondsSinceLastEventType(.combinedSessionState, eventType: CGEventType(rawValue: ~0)!))
  }
}
