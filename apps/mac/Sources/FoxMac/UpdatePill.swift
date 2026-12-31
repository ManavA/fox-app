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
    /// Asks what happens to running work. It hands over how many chats still work.
    var ask: ((Int) -> Void)?
    private(set) var restartsAfterWork = false
    /// Choosing a later time takes the wish back.
    var later: Date? { didSet { if later != oldValue, later != nil { restartsAfterWork = false; write() } } }
    private var again: Timer?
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

    private func press() {
      guard state == .ready else { return }
      if chats > 0 { ask?(chats) } else { begin(force: false) }
    }

    func begin(force: Bool) {
      guard state == .ready else { return }
      if force { restartsAfterWork = false }
      state = .trying
      write()
      restart(force)
    }

    func restartAfterWork() {
      restartsAfterWork = true
      show(waitingFor: chats)
    }

    /// A server that needs a moment after the last answer refuses. The wish stays and is tried again.
    func settle() {
      reset()
      write()
      guard restartsAfterWork else { return }
      again?.invalidate()
      again = Timer.scheduledTimer(withTimeInterval: 15, repeats: false) { [weak self] _ in
        MainActor.assumeIsolated {
          guard let self, self.restartsAfterWork, self.chats == 0 else { return }
          self.begin(force: false)
        }
      }
    }
    func reset() { state = .ready }

    func show(waitingFor chats: Int) {
      self.chats = chats
      if chats == 0, restartsAfterWork, state == .ready, again?.isValid != true { begin(force: false) } else { write() }
    }

    private func write() {
      title.stringValue = NativeStrings.text(state == .trying ? "Restarting…" : "Update ready")
      detail.stringValue = state == .trying ? ""
        : (restartsAfterWork ? nil : plan) ?? (chats == 0 ? NativeStrings.text("When Fox is not in use")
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

    func updateQuestion(_ chats: Int) -> GeneralDialog {
      let dialog = GeneralDialog(s)
      dialog.note(NativeStrings.counted(chats, one: "1 chat is still working", many: "{count} chats are still working"), heading: true)
      dialog.note("Restarting now stops this work.")
      dialog.button("Cancel", footer: true) { [weak dialog] in dialog?.close() }.keyEquivalent = "\u{1b}"
      dialog.button("Restart now", footer: true) { [weak self, weak dialog] in
        dialog?.close()
        self?.updateRow.begin(force: true)
      }
      let wait = dialog.button(chats == 1 ? "Restart when it is done" : "Restart when they are done", primary: true, footer: true) {
        [weak self, weak dialog] in
        dialog?.close()
        self?.updateRow.restartAfterWork()
      }
      wait.keyEquivalent = "\r"
      dialog.layout()
      dialog.panel.initialFirstResponder = wait
      return dialog
    }
  }
#endif
