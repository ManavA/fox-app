#if !FOX_STORE
  import AppKit

  /// Decides when a downloaded update may restart Fox by itself.
  struct UpdateWait: Equatable {
    enum Step: Equatable { case wait, count(Int), restart }

    static let quiet: TimeInterval = 600
    static let notice: TimeInterval = 60
    private(set) var lastUse = Date.distantPast
    private(set) var later: Date?
    private(set) var ends: Date?

    mutating func used(_ now: Date) {
      lastUse = now
      ends = nil
    }

    mutating func postpone(_ now: Date, calendar: Calendar = .current) {
      ends = nil
      later = calendar.nextDate(after: now, matching: DateComponents(hour: 22, minute: 0), matchingPolicy: .nextTime)
        ?? now.addingTimeInterval(8 * 3600)
    }

    mutating func step(_ now: Date, idle: Bool) -> Step {
      if let later, later > now { return .wait }
      later = nil
      guard idle, now.timeIntervalSince(lastUse) >= Self.quiet else {
        ends = nil
        return .wait
      }
      guard let ends else {
        self.ends = now.addingTimeInterval(Self.notice)
        return .count(Int(Self.notice))
      }
      let left = Int(ends.timeIntervalSince(now).rounded(.up))
      guard left <= 0 else { return .count(left) }
      self.ends = nil
      return .restart
    }
  }

  extension Updater {
    /// The state in full words. `State.text` stays the short form.
    var text: String {
      func words(_ key: String, _ values: String...) -> String {
        values.enumerated().reduce(NativeStrings.text(key)) { $0.replacingOccurrences(of: "%\($1.offset + 1)", with: $1.element) }
      }
      switch state {
      case .downloading: return words("Downloading %1%", String(progress))
      case .current:
        guard let checkedAt else { return NativeStrings.text(state.text) }
        return words("Up to date. Checked at %1.", checkedAt.formatted(date: .omitted, time: .shortened))
      case .ready(let version):
        if let countdown { return words("Restarting in %1 s", String(countdown)) }
        let chats = waitsFor?() ?? 0
        if chats > 0 {
          return chats == 1 ? words("Fox %1 is ready. It waits for 1 chat.", version)
            : words("Fox %1 is ready. It waits for %2 chats.", version, String(chats))
        }
        if let later = wait.later, later > .now {
          return words("Fox %1 is ready. It restarts after %2.", version, later.formatted(date: .omitted, time: .shortened))
        }
        return words("Fox %1 is ready. It restarts when you have not used it for 10 minutes.", version)
      default: return NativeStrings.text(state.text)
      }
    }

    func menu(_ style: Style, about: @escaping () -> Void) -> NSMenu {
      let menu = NSMenu()
      menu.appearance = style.appearance
      menu.chatAction(NativeStrings.text("Restart now")) { [weak self] in self?.apply(force: true) }
      menu.chatAction(NativeStrings.text("Later, after 22:00")) { [weak self] in self?.postpone() }
      menu.addItem(.separator())
      menu.chatAction(NativeStrings.text("About this update"), run: about)
      return menu
    }
  }
#endif
