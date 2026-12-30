import AppKit

enum QuitShortcut: String, Codable, CaseIterable {
  case direct, hold
  case doublePress = "double-click"

  var title: String {
    switch self {
    case .direct: "Direct"
    case .hold: "Hold"
    case .doublePress: "Double press"
    }
  }
}

@MainActor
final class QuitShortcutMonitor {
  private var monitor: Any?
  private var pending: Task<Void, Never>?
  private var previousPress: TimeInterval?
  private var keyIsDown = false

  func install(for app: Application) {
    guard monitor == nil else { return }
    monitor = NSEvent.addLocalMonitorForEvents(matching: [.keyDown, .keyUp, .flagsChanged]) {
      [weak self, weak app] event in
      guard let self, let app else { return event }
      if event.type == .flagsChanged, !event.modifierFlags.contains(.command) {
        release()
      }
      let isQ = event.charactersIgnoringModifiers?.lowercased() == "q"
      if event.type == .keyUp, isQ {
        release()
        return event
      }
      guard event.type == .keyDown, isQ,
        event.modifierFlags.intersection([.command, .control, .option, .shift]) == .command,
        !(NSApp.keyWindow?.firstResponder is ShortcutButton)
      else { return event }
      let choice = app.workspace.p.quitShortcut ?? .hold
      guard choice != .direct else { return event }
      guard !event.isARepeat else { return nil }
      release()
      keyIsDown = true
      let double = previousPress.map { event.timestamp - $0 <= 0.5 } ?? false
      previousPress = event.timestamp
      if double, choice == .doublePress {
        release()
        previousPress = nil
        NSApp.terminate(nil)
      } else if choice == .hold {
        let key = CGKeyCode(event.keyCode)
        pending = Task { [weak self] in
          do { try await Task.sleep(for: .milliseconds(1200)) } catch { return }
          guard let self, keyIsDown, NSApp.isActive,
            CGEventSource.keyState(.combinedSessionState, key: key),
            CGEventSource.flagsState(.combinedSessionState).contains(.maskCommand)
          else { return }
          release()
          previousPress = nil
          NSApp.terminate(nil)
        }
      }
      return nil
    }
  }

  private func release() {
    pending?.cancel()
    pending = nil
    keyIsDown = false
  }

  isolated deinit {
    pending?.cancel()
    if let monitor { NSEvent.removeMonitor(monitor) }
  }
}
