#if !FOX_STORE
  import AppKit
  import FoxKit

  /// The line above the footer when an update is ready. One click restarts, unless agents work.
  final class UpdatePill: Surface {
    enum State { case ready, trying, waiting }

    private(set) var state = State.ready
    private(set) var now: SoftButton
    let words: SidebarAction
    private let restart: (Bool) -> Void
    private var chats = 0
    private var small: NSFont?, usual: NSFont?
    private var explanation: String?
    private var countdown: String?
    var choices: (() -> NSMenu)?

    init(_ s: Style, restart: @escaping (Bool) -> Void) {
      self.restart = restart
      words = SidebarAction("", "arrow.down.circle", s) {}
      now = SoftButton("", style: s, height: 24) {}
      super.init(frame: .zero)
      words.run = { [weak self] in self?.press() }
      apply(s)
    }
    required init?(coder: NSCoder) { fatalError() }

    func apply(_ s: Style) {
      paint(s.softAccent, s.corner(8))
      words.apply(s)
      words.icon.contentTintColor = s.accent
      words.trailingInset = 2
      small = s.font(-2)
      usual = s.font(-1)
      now = SoftButton(NativeStrings.text("Restart now"), .plain, style: s, height: 24) { [weak self] in
        self?.state = .trying
        self?.write()
        self?.restart(true)
      }
      subviews = [words, now]
      write()
    }

    /// The updater's own words. While it counts down, a click opens the choices.
    func explain(_ text: String, counting: Bool) {
      explanation = text
      countdown = counting ? text : nil
      write()
    }

    override func menu(for event: NSEvent) -> NSMenu? { choices?() ?? super.menu(for: event) }

    private func press() {
      if countdown != nil, let menu = choices?() {
        menu.popUp(positioning: nil, at: NSPoint(x: 0, y: bounds.height + 4), in: self)
        return
      }
      guard state == .ready else { return }
      if chats > 0 { state = .waiting } else { state = .trying }
      write()
      if state == .trying { restart(false) }
    }

    /// The updater is ready again after a try, so something still works.
    func settle() {
      if state == .trying { state = .waiting }
      write()
    }

    func reset() { state = .ready }

    func show(waitingFor chats: Int) {
      self.chats = chats
      write()
    }

    private func write() {
      let text = switch state {
      case .ready where countdown != nil: countdown ?? ""
      case .ready: NativeStrings.text("Restart to update")
      case .trying: NativeStrings.text("Restarting…")
      case .waiting: chats == 0 ? NativeStrings.text("Waits for running work")
        : NativeStrings.counted(chats, one: "Waits for 1 chat", many: "Waits for {count} chats")
      }
      words.label.stringValue = text
      words.setAccessibilityLabel(text)
      words.toolTip = explanation ?? text
      words.isEnabled = state == .ready
      now.isHidden = state != .waiting
      words.icon.isHidden = state == .waiting
      words.leadingLabelX = state == .waiting ? 8 : SidebarAction.labelX
      words.label.font = state == .waiting ? small : usual
      words.needsLayout = true
      needsLayout = true
    }

    override func layout() {
      super.layout()
      let room = now.isHidden ? 0 : now.intrinsicContentSize.width + 6
      put(words, 0, 0, bounds.width - room, bounds.height)
      put(now, bounds.width - room, floor((bounds.height - 24) / 2), max(0, room - 4), 24)
    }
  }

  extension Workspace {
    var updateBlockers: Int { ownShell.chats.filter { $0.status == .working || $0.activeRunID != nil }.count }
  }
#endif
