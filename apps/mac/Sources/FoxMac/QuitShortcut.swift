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

enum QuitAction: String, Codable, CaseIterable {
  case ask, keep, stop

  var title: String {
    switch self {
    case .ask: "Ask"
    case .keep: "Keep working"
    case .stop: "Stop everything"
    }
  }
}

struct QuitGesture {
  enum Result { case ignore, prompt, quit }

  static let holdTime: TimeInterval = 1.2
  /// The hint stays as long as a second press counts.
  static let pairTime: TimeInterval = 2.5
  private var previous: (mode: QuitShortcut, time: TimeInterval)?
  private var down = false

  mutating func press(_ mode: QuitShortcut, at time: TimeInterval) -> Result {
    guard !down else { return .ignore }
    if mode == .direct || (previous?.mode == mode && time - (previous?.time ?? time) <= Self.pairTime) {
      self = Self()
      return .quit
    }
    previous = (mode, time)
    down = true
    return .prompt
  }

  mutating func release(at time: TimeInterval) -> Bool {
    guard down, let previous else { return false }
    down = false
    guard previous.mode == .hold, time - previous.time >= Self.holdTime else { return false }
    self = Self()
    return true
  }
}

/// The words wrap in a narrow window, so none of them is cut off.
final class QuitHint: Surface {
  let label: NSTextField

  init(_ message: String, style: Style, room: CGFloat) {
    label = NSTextField(wrappingLabelWithString: message)
    label.font = style.font(6, .bold)
    label.textColor = style.canvas
    label.alignment = .center
    label.isSelectable = false
    let limit = NSRect(x: 0, y: 0, width: max(80, room - 56), height: .greatestFiniteMagnitude)
    let text = label.cell?.cellSize(forBounds: limit) ?? .zero
    let width = min(limit.width, ceil(text.width) + 4), height = ceil(text.height)
    super.init(frame: NSRect(x: 0, y: 0, width: width + 56, height: height + 24))
    paint(style.text, style.corner(25))
    setAccessibilityLabel(message)
    put(label, 28, 12, width, height)
  }

  required init?(coder: NSCoder) { fatalError() }
}

@MainActor
final class QuitShortcutMonitor {
  private var monitor: Any?
  private var hint: Surface?
  private var dismiss: Task<Void, Never>?
  private var progress: NSViewAnimation?
  private var gesture = QuitGesture()
  private var pressedKey: UInt16?

  func install(for app: Application, quit: @escaping () -> Void = { NSApp.terminate(nil) }) {
    guard monitor == nil else { return }
    monitor = NSEvent.addLocalMonitorForEvents(matching: [.keyDown, .keyUp, .flagsChanged]) {
      [weak self, weak app] event in
      guard let self, let app else { return event }
      if pressedKey != nil &&
        (event.type == .flagsChanged && !event.modifierFlags.contains(.command)
          || event.type == .keyUp && event.keyCode == pressedKey)
      {
        pressedKey = nil
        progress?.stop()
        if gesture.release(at: event.timestamp) {
          hideHint()
          quit()
        } else if let hint, dismiss == nil {
          dismissHint(hint, after: .seconds(QuitGesture.pairTime - 0.2))
        }
        return event
      }
      let modifiers = event.modifierFlags.intersection([.command, .control, .option, .shift])
      guard event.type == .keyDown else { return event }
      guard event.charactersIgnoringModifiers?.lowercased() == "q", modifiers == .command,
        (NSApp.keyWindow?.firstResponder as? ShortcutButton)?.isRecording != true,
        (NSApp.keyWindow?.firstResponder as? KeyboardRecorder)?.draft.recording != true
      else {
        if !event.isARepeat {
          gesture = QuitGesture()
          pressedKey = nil
          hideHint()
        }
        return event
      }
      let mode = app.workspace.p.confirmQuit ?? .hold
      guard mode != .direct else { return event }
      #if !FOX_STORE
        if !event.isARepeat, app.quitAsks { return event }
      #endif
      guard !event.isARepeat else { return nil }
      switch gesture.press(mode, at: event.timestamp) {
      case .ignore: break
      case .quit:
        pressedKey = nil
        hideHint()
        quit()
      case .prompt:
        pressedKey = event.keyCode
        showHint(mode, in: event.window ?? NSApp.keyWindow ?? app.main, of: app)
      }
      return nil
    }
  }

  private func showHint(_ mode: QuitShortcut, in window: NSWindow, of app: Application) {
    hideHint()
    guard let parent = window.contentView else { return }
    let style = app.workspace.s
    let message = mode == .hold ? "Hold ⌘Q or press twice to quit" : "Press ⌘Q again to quit"
    let view = QuitHint(NativeStrings.text(message), style: style, room: parent.bounds.width - 32)
    let size = view.frame.size
    parent.addSubview(view, positioned: .above, relativeTo: nil)
    view.frame.origin = NSPoint(x: (parent.bounds.width - size.width) / 2,
      y: parent.isFlipped ? parent.bounds.height * 0.22 : parent.bounds.height * 0.78 - size.height)
    view.autoresizingMask = [.minXMargin, .maxXMargin]
    hint = view
    if mode == .doublePress {
      dismissHint(view, after: .seconds(QuitGesture.pairTime))
    } else {
      let bar = Surface()
      bar.paint(style.canvas, style.corner(1))
      view.put(bar, 28, size.height - 9, 1, 2)
      let animation = NSViewAnimation(viewAnimations: [
        [.target: bar, .startFrame: NSValue(rect: bar.frame),
          .endFrame: NSValue(rect: NSRect(x: 28, y: size.height - 9, width: size.width - 56, height: 2))],
      ])
      animation.duration = QuitGesture.holdTime
      animation.animationCurve = .linear
      progress = animation
      animation.start()
    }
  }

  private func dismissHint(_ view: Surface, after duration: Duration) {
    dismiss = Task { [weak self, weak view] in
      do { try await Task.sleep(for: duration) } catch { return }
      guard let self, hint === view else { return }
      hideHint()
    }
  }

  private func hideHint() {
    dismiss?.cancel()
    dismiss = nil
    progress?.stop()
    progress = nil
    hint?.removeFromSuperview()
    hint = nil
  }

  isolated deinit {
    hideHint()
    if let monitor { NSEvent.removeMonitor(monitor) }
  }
}
