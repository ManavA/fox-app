#if !FOX_STORE
  import AppKit
  import FoxKit

  /// The one switch for Super agent mode of this Mac. It asks for what is missing, one permission after the
  /// other, then for the person. Every place that shows the switch shows this state.
  @MainActor final class SuperAgentFlow {
    static let needs = ["accessibility", "screen-recording", "full-disk-access"]

    struct Ports {
      var mode: @MainActor () async throws -> GeneralHostConfiguration.SuperAgent?
      var turn: @MainActor (Bool) async throws -> Void
      var states: @MainActor () async -> [String: String]
      var walk: @MainActor ([String]) -> Void
      var leave: @MainActor () -> Void
      /// Brings Fox back to the front before the question.
      var front: @MainActor () -> Void
      /// The app that runs the server can ask the person. Not after it joined a server that was already running.
      var canAsk: @MainActor () -> Bool
      /// Ends every kept yes for this data folder, without the server.
      var forget: @MainActor () async throws -> Void
      /// Keeps the wish over a restart of Fox while the person answers.
      var keepWish: @MainActor (Bool) -> Void = { _ in }
    }

    private enum Stage { case idle, walking, asking }
    private let ports: Ports
    private var stage = Stage.idle
    private var turn = 0
    private var mode: GeneralHostConfiguration.SuperAgent?
    /// The person turned it off. Until the server says so too, this app repeats it.
    private var wantsOff = false
    private var endedHere = false
    private(set) var message: String?
    private(set) var waiting: String?
    private(set) var work: Task<Void, Never>?
    private var follow: Task<Void, Never>?
    private var watchers = [ObjectIdentifier: (owner: () -> AnyObject?, run: () -> Void)]()

    init(_ ports: Ports) { self.ports = ports }
    deinit { follow?.cancel() }

    var state: SuperAgentState {
      SuperAgentState(on: mode?.on == true && !endedHere, available: mode?.availability == "ready" && ports.canAsk(),
        managed: mode?.availability == "managed", asking: stage == .asking, untilQuit: mode?.untilQuit == true,
        here: true, known: mode != nil, waiting: stage == .walking, message: message)
    }

    func observe<Owner: AnyObject>(_ owner: Owner, _ change: @escaping (Owner) -> Void) {
      watchers[ObjectIdentifier(owner)] = ({ [weak owner] in owner }, { [weak owner] in owner.map(change) })
    }

    private func tell() {
      watchers = watchers.filter { $0.value.owner() != nil }
      for watcher in watchers.values { watcher.run() }
    }

    func start(_ changes: AsyncThrowingStream<GeneralHostConfiguration, Error>) {
      follow?.cancel()
      follow = Task { [weak self] in
        await self?.refresh()
        do {
          for try await value in changes {
            guard let self, !Task.isCancelled else { return }
            if let next = value.superAgent { accept(next) }
          }
        } catch {}
      }
    }

    func refresh() async {
      if let next = try? await ports.mode() { accept(next) }
    }

    private func accept(_ next: GeneralHostConfiguration.SuperAgent) {
      if !next.on { (wantsOff, endedHere) = (false, false) }
      else if wantsOff {
        Task { [weak self, ports] in
          try await ports.turn(false)
          if let now = try await ports.mode(), !now.on { self?.accept(now) }
        }
      }
      guard next != mode else { return }
      mode = next
      if next.on && !wantsOff { message = nil }
      tell()
    }

    func set(_ on: Bool) {
      if !on {
        cancel()
        guard state.on else { return }
        wantsOff = true
        turn += 1
        let now = turn
        work = Task { [weak self, ports] in
          var problem: String?
          do { try await ports.forget() } catch { problem = error.localizedDescription }
          guard self?.turn == now else { return }
          // The server hears it from this app even when the connection for chats is down.
          self?.endedHere = ports.canAsk()
          self?.tell()
          do { try await ports.turn(false) } catch { if !ports.canAsk() { problem = error.localizedDescription } }
          await self?.refresh()
          guard let self, turn == now else { return }
          stop(saying: problem)
        }
        return
      }
      guard stage == .idle, !state.on, state.available else { return }
      message = nil
      (wantsOff, endedHere) = (false, false)
      stage = .walking
      turn += 1
      goOn(turn)
      tell()
    }

    /// What was granted stays granted.
    func cancel() {
      guard stage == .walking else { return }
      turn += 1
      stop(saying: nil)
      ports.leave()
    }

    private func stop(saying text: String?) {
      if stage != .idle { ports.keepWish(false) }
      stage = .idle
      waiting = nil
      message = text
      tell()
    }

    private func goOn(_ now: Int) {
      work = Task { [weak self] in
        guard let states = await self?.ports.states(), let self, turn == now, stage == .walking else { return }
        let missing = Self.needs.filter { states[$0] != "Granted" }
        if missing.isEmpty { confirm() } else { ports.walk(missing) }
      }
    }

    func cardMoved(to id: String) {
      guard stage == .walking else { return }
      waiting = id
      tell()
    }

    /// The card closed, by the last grant or by the person.
    func cardEnded() {
      guard stage == .walking else { return }
      let now = turn
      work = Task { [weak self] in
        guard let states = await self?.ports.states(), let self, turn == now, stage == .walking else { return }
        if Self.needs.allSatisfy({ states[$0] == "Granted" }) { confirm() }
        else { stop(saying: "Super agent mode is still off. What you allowed stays allowed.") }
      }
    }

    private func confirm() {
      waiting = nil
      stage = .asking
      tell()
      ports.keepWish(true)
      ports.front()
      let now = turn
      work = Task { [weak self] in
        var problem: String?
        do { try await self?.ports.turn(true) } catch { problem = error.localizedDescription }
        await self?.refresh()
        guard let self, turn == now else { return }
        if stage == .asking, problem == nil, !state.on {
          problem = "Super agent mode is still off. What you allowed stays allowed."
        }
        stop(saying: problem)
      }
    }
  }

  /// The mark above the footer of the sidebar while the mode is on.
  final class SuperAgentPill: Surface {
    static let height: CGFloat = 36
    private let bolt = NSImageView()
    private let title = NSTextField(labelWithString: "")
    private(set) var off = ActionButton()
    private let turnOff: () -> Void

    init(_ s: Style, turnOff: @escaping () -> Void) {
      self.turnOff = turnOff
      super.init(frame: .zero)
      apply(s)
    }
    required init?(coder: NSCoder) { fatalError() }

    func apply(_ s: Style) {
      paint(s.amber.withAlphaComponent(s.dark ? 0.22 : 0.16), s.corner(8), s.amber.withAlphaComponent(0.6))
      bolt.image = NSImage(systemSymbolName: "bolt.fill", accessibilityDescription: nil)?
        .withSymbolConfiguration(.init(pointSize: 11, weight: .semibold))
      bolt.contentTintColor = s.amber
      bolt.setAccessibilityElement(false)
      title.stringValue = NativeStrings.text("Super agent mode")
      title.font = s.font(-1, .medium)
      title.textColor = s.sidebarText
      title.lineBreakMode = .byTruncatingTail
      toolTip = NativeStrings.text("Super agent mode is on")
      let button = SoftButton(NativeStrings.text("Turn off"), .plain, style: s, height: 24) { [weak self] in self?.turnOff() }
      button.handlesFirstClick = true
      button.setAccessibilityLabel(NativeStrings.text("Turn off") + ": " + title.stringValue)
      off = button
      subviews = [bolt, title, off]
      setAccessibilityElement(true)
      setAccessibilityRole(.group)
      setAccessibilityLabel(NativeStrings.text("Super agent mode is on"))
      needsLayout = true
    }

    override func layout() {
      super.layout()
      let room = off.intrinsicContentSize.width + 6, line = ceil(title.fittingSize.height)
      put(bolt, 8, (bounds.height - 16) / 2, 16, 16)
      put(title, 28, floor((bounds.height - line) / 2), max(0, bounds.width - 28 - room), line)
      put(off, bounds.width - room + 2, floor((bounds.height - 24) / 2), max(0, room - 4), 24)
    }
  }
#endif
