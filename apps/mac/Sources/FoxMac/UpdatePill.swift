#if !FOX_STORE
  import AppKit
  import FoxKit

  /// The line above the footer when an update is ready. The words open the choices, the button restarts.
  final class UpdatePill: Surface {
    static let height: CGFloat = 44
    enum State { case ready, trying }

    private(set) var state = State.ready
    private(set) var now: SoftButton
    let title, detail: NSTextField
    let words = ActionButton()
    /// What the updater itself plans, such as a countdown. It stands before the count of chats.
    var plan: String? { didSet { write() } }
    var choices: (() -> NSMenu)?
    private let restart: (Bool) -> Void
    private var chats = 0

    init(_ s: Style, restart: @escaping (Bool) -> Void) {
      self.restart = restart
      title = s.label("", -1)
      detail = s.label("", -3)
      now = SoftButton("", style: s, height: 24) {}
      super.init(frame: .zero)
      words.title = ""
      words.isBordered = false
      words.target = words
      words.action = #selector(ActionButton.invoke)
      words.run = { [weak self] in
        guard let self, let menu = choices?() else { return }
        menu.popUp(positioning: nil, at: NSPoint(x: 0, y: bounds.height + 4), in: self)
      }
      apply(s)
    }
    required init?(coder: NSCoder) { fatalError() }

    func apply(_ s: Style) {
      paint(s.softAccent, s.corner(8))
      title.font = s.font(-1, .medium)
      title.textColor = s.sidebarText
      detail.font = s.font(-3)
      detail.textColor = s.sidebarText
      now = SoftButton(NativeStrings.text("Restart"), .plain, style: s, height: 24) { [weak self] in self?.press() }
      subviews = [title, detail, words, now]
      write()
    }

    /// The person sees which chats still work, so a click with running work restarts anyway.
    private func press() {
      if countdown != nil, let menu = choices?() {
        menu.popUp(positioning: nil, at: NSPoint(x: 0, y: bounds.height + 4), in: self)
        return
      }
      guard state == .ready else { return }
      state = .trying
      write()
      restart(chats > 0)
    }

    func settle() { reset(); write() }
    func reset() { state = .ready }

    func show(waitingFor chats: Int) {
      self.chats = chats
      write()
    }

    private func write() {
      title.stringValue = NativeStrings.text(state == .trying ? "Restarting…" : "Update ready")
      detail.stringValue = state == .trying ? ""
        : plan ?? (chats == 0 ? NativeStrings.text("When Fox is not in use")
          : NativeStrings.counted(chats, one: "After 1 chat is done", many: "After {count} chats are done"))
      let text = [title.stringValue, detail.stringValue].filter { !$0.isEmpty }.joined(separator: ". ")
      words.setAccessibilityLabel(text)
      words.toolTip = text
      now.isHidden = state == .trying
      needsLayout = true
    }

    override func layout() {
      super.layout()
      let room = now.isHidden ? 8 : now.intrinsicContentSize.width + 6
      let first = ceil(title.fittingSize.height), second = ceil(detail.fittingSize.height)
      let top = floor((bounds.height - first - (detail.stringValue.isEmpty ? 0 : second)) / 2)
      put(title, 8, top, bounds.width - 8 - room, first)
      put(detail, 8, top + first, bounds.width - 8 - room, second)
      put(words, 0, 0, bounds.width - room, bounds.height)
      put(now, bounds.width - room + 2, floor((bounds.height - 24) / 2), max(0, room - 4), 24)
    }
  }

  extension Workspace {
    var updateBlockers: Int { ownShell.chats.filter { $0.status == .working || $0.activeRunID != nil }.count }
  }
#endif
