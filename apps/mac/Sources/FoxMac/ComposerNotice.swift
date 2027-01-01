import AppKit
import FoxKit

@MainActor func said(_ key: String, _ values: String...) -> String { said(key, values) }
@MainActor func said(_ key: String, _ values: [String]) -> String {
  values.enumerated().reduce(NativeStrings.text(key)) {
    $0.replacingOccurrences(of: "%\($1.offset + 1)$@", with: $1.element)
  }
}

extension Style {
  /// The box is a card without an outline. The terminal look and more contrast keep the line.
  var softBox: Bool {
    !terminal && !NSWorkspace.shared.accessibilityDisplayShouldIncreaseContrast
  }
  var boxFill: NSColor {
    !softBox || dark || composerSurface.alphaComponent < 1 ? composerSurface : stepSurface
  }
  var boxInk: NSColor { composerInk.readable(on: [boxFill]) }
}

extension ChatLimit {
  /// Names the agent and when it works again.
  @MainActor func words(_ agent: String, clock: TimestampFormat, now: Date = .now) -> String {
    guard let resetsAt, resetsAt > now else { return said("%1$@ limit reached", agent) }
    return clock.isToday(resetsAt, now: now) ? said("%1$@ limit reached, free again at %2$@", agent, clock.clock(resetsAt))
      : said("%1$@ limit reached, free again on %2$@", agent, clock.dayAndClock(resetsAt))
  }

  /// Says when Fox goes on, or nothing once that time is over.
  @MainActor func continues(clock: TimestampFormat, now: Date = .now) -> String? {
    guard retryAt > now else { return nil }
    return clock.isToday(retryAt, now: now) ? said("Continues at %1$@", clock.clock(retryAt))
      : said("Continues on %1$@", clock.dayAndClock(retryAt))
  }
}

/// What the one line above the message box says.
struct ChatNotice {
  enum Kind: String { case unsent, group, signIn, limit, handoff, guest, copy, clash, shared, plan, program }
  enum Tone { case calm, clash, failed }
  struct Action {
    let title: String
    var primary = false
    var menu: [(String, () -> Void)] = []
    /// The entries of the menu that are chosen.
    var marks = Set<String>()
    var spoken: String?
    var run: () -> Void = {}
  }
  let kind: Kind
  let text: String
  let symbol: String
  var tone = Tone.calm
  var actions = [Action]()
  var open: (() -> Void)?

  var face: String {
    ([kind.rawValue, text] + actions.map { $0.title + "\($0.primary)\($0.menu.map(\.0))\($0.marks.sorted())" }).joined(separator: "\n")
  }
}

final class ComposerNotice: Surface {
  private let style: Style
  private(set) var notice: ChatNotice?
  private let symbol = NSImageView()
  let words: NSTextField
  private let cover: ActionButton
  private(set) var buttons = [ActionButton]()
  private var busy = false

  init(_ style: Style) {
    self.style = style
    words = style.label("", -1)
    cover = style.button("") {}
    super.init(frame: .zero)
    paint(style.softFill, style.corner(SoftCard.corner))
    words.lineBreakMode = .byTruncatingTail
    cover.setInteraction(hover: style.hover, pressed: style.pressed)
    cover.setChromeFocus(style.accent)
    cover.run = { [weak self] in self?.notice?.open?() }
    symbol.setAccessibilityElement(false)
    subviews = [cover, symbol, words]
    setAccessibilityRole(.group)
    isHidden = true
  }
  required init?(coder: NSCoder) { fatalError() }

  func show(_ next: ChatNotice?, busy: Bool) {
    let same = next?.face == notice?.face
    let spoken = notice?.kind != next?.kind
    notice = next
    self.busy = busy
    isHidden = next == nil
    guard let next else { return }
    if !same {
      let ink = switch next.tone {
      case .calm: style.muted
      case .clash: style.amber
      case .failed: style.red
      }
      symbol.image = style.symbol(next.symbol, size: 13)
      symbol.contentTintColor = ink
      words.stringValue = next.text
      words.lineBreakMode = wrapsWords ? .byWordWrapping : .byTruncatingTail
      words.maximumNumberOfLines = wrapsWords ? 0 : 1
      words.textColor = next.tone == .failed ? style.red : style.text
      words.toolTip = next.text
      cover.isHidden = next.open == nil
      cover.toolTip = next.text
      cover.setAccessibilityLabel(next.text)
      words.setAccessibilityElement(next.open == nil)
      setAccessibilityLabel(next.text)
      buttons.forEach { $0.removeFromSuperview() }
      buttons = next.actions.enumerated().map { index, action in
        let button = SoftButton(action.title, action.primary ? .primary : .second, style: style, height: 24) { [weak self] in
          self?.press(index)
        }
        button.keyEquivalent = ""
        button.lineBreakMode = .byTruncatingTail
        if let name = action.spoken ?? (action.menu.isEmpty ? nil : NativeStrings.text("More agents")) {
          button.setAccessibilityLabel(name)
        }
        addSubview(button)
        return button
      }
      needsLayout = true
      if spoken, window?.isKeyWindow == true, NSWorkspace.shared.isVoiceOverEnabled {
        NSAccessibility.post(element: self, notification: .announcementRequested,
          userInfo: [.announcement: next.text, .priority: NSAccessibilityPriorityLevel.medium.rawValue])
      }
    }
    buttons.forEach { $0.isEnabled = !busy }
  }

  override func hitTest(_ point: NSPoint) -> NSView? {
    let hit = super.hitTest(point)
    return !cover.isHidden && (hit === words || hit === symbol) ? cover : hit
  }

  private func press(_ index: Int) {
    guard !busy, let actions = notice?.actions, actions.indices.contains(index) else { return }
    let action = actions[index]
    guard !action.menu.isEmpty else { action.run(); return }
    let menu = NSMenu()
    menu.appearance = effectiveAppearance
    for (title, run) in action.menu {
      let item = NoticeMenuItem(title, run)
      item.state = action.marks.contains(title) ? .on : .off
      menu.addItem(item)
    }
    menu.popUp(positioning: nil, at: NSPoint(x: 0, y: buttons[index].bounds.maxY + 4), in: buttons[index])
  }

  private var line: CGFloat {
    switch notice?.kind {
    case .shared: 28
    case .clash: 32
    default: 36
    }
  }
  private var spans: [CGFloat] { buttons.map { ceil($0.intrinsicContentSize.width) } }
  private var wrapsWords: Bool {
    #if FOX_STORE
      notice?.kind == .signIn
    #else
      false
    #endif
  }

  private var wordWidth: CGFloat {
    ceil(wrapsWords ? words.attributedStringValue.size().width : words.intrinsicContentSize.width) + 8
  }

  private func stacks(_ width: CGFloat) -> Bool {
    guard !buttons.isEmpty else { return false }
    let room = width - 36 - spans.reduce(0) { $0 + $1 + 6 } - 8
    return room < min(wordWidth, notice?.kind == .guest || notice?.kind == .unsent ? 150 : 1000)
  }

  private func wordsWidth(_ width: CGFloat, stacked: Bool) -> CGFloat {
    if stacked || buttons.isEmpty { return max(0, min(wordWidth, width - 46)) }
    let buttonsWidth = spans.reduce(0) { $0 + $1 + 6 }
    return max(0, min(wordWidth, width - 42 - buttonsWidth))
  }

  private func wordsHeight(_ width: CGFloat) -> CGFloat {
    if wrapsWords, width < wordWidth, width > 0,
      let cell = words.cell {
      return ceil(cell.cellSize(forBounds: NSRect(x: 0, y: 0, width: width, height: 1000)).height)
    }
    return ceil(words.intrinsicContentSize.height)
  }

  func height(for width: CGFloat) -> CGFloat {
    guard !isHidden else { return 0 }
    let stacked = stacks(width)
    let main = wrapsWords ? max(line, wordsHeight(wordsWidth(width, stacked: stacked)) + 12) : line
    return main + (stacked ? 32 : 0)
  }

  override func layout() {
    super.layout()
    let stacked = stacks(bounds.width)
    let width = wordsWidth(bounds.width, stacked: stacked)
    let height = wordsHeight(width)
    let main = wrapsWords ? max(line, height + 12) : line
    put(symbol, 12, floor((line - 16) / 2), 16, 16)
    var x = stacked ? 34 : bounds.width - 6
    if !stacked { x -= spans.reduce(0) { $0 + $1 + 6 } - 6 }
    let y = stacked ? main : floor((main - 24) / 2)
    for (button, span) in zip(buttons, spans) {
      put(button, x, y, max(0, min(span, bounds.width - x - 6)), 24)
      x += span + 6
    }
    put(words, 34, floor((main - height) / 2), width, height)
    if !cover.isHidden { cover.frame = bounds }
  }
}

private final class NoticeMenuItem: NSMenuItem {
  private let run: () -> Void
  init(_ title: String, _ run: @escaping () -> Void) {
    self.run = run
    super.init(title: title, action: #selector(choose), keyEquivalent: "")
    target = self
  }
  required init(coder: NSCoder) { fatalError() }
  @objc private func choose() { run() }
}

/// The parts of a notice that only this window knows.
@MainActor final class ChatNoticeState {
  var limitChoice: (run: String, waits: Bool)?
  var continuedRun: String?
  var stoppedMove: String?
  var waitsForSignIn: String?
  var share: GuestShare?
  var shareKey: String?
  var shareTask: Task<Void, Never>?
  var answeredGuests = Set<String>()
  var copyQuestion: CopyQuestion?
  /// Files the person does not want along, and folders they answered.
  var leftFiles = Set<String>(), answeredFolders = Set<String>()
  var answeredOffer = false
  var copyTask: Task<Void, Never>?
  var clashes: ClashWatch?
  var clashObserver: (any NSObjectProtocol)?
  var clock: Task<Void, Never>?
  var clockDate: Date?
  var busy = false

  func stop() {
    shareTask?.cancel()
    copyTask?.cancel()
    copyTask = nil
    clock?.cancel()
    clock = nil
    clockDate = nil
    clashObserver.map(NotificationCenter.default.removeObserver)
    clashObserver = nil
    clashes = nil
  }
}

extension Notification.Name {
  static let chatClashesChanged = Notification.Name("FoxChatClashesChanged")
}

/// The chats of one computer that change the same code. The sidebar reads `contains`.
@MainActor final class ClashWatch {
  private final class Box { weak var watch: ClashWatch? }
  private static var open = [ObjectIdentifier: Box]()
  private(set) var list = [ChatClash]()
  var told = Set<String>()
  private var task: Task<Void, Never>?

  static func of(_ server: any FoxServer) -> ClashWatch? {
    guard let source = server as? any ChatNoticeServer else { return nil }
    let key = ObjectIdentifier(server as AnyObject)
    if let watch = open[key]?.watch { return watch }
    open = open.filter { $0.value.watch != nil }
    let watch = ClashWatch(source)
    let box = Box()
    box.watch = watch
    open[key] = box
    return watch
  }

  private init(_ server: any ChatNoticeServer) {
    task = Task { [weak self] in
      var pause = 5.0
      while !Task.isCancelled {
        do {
          for try await list in server.clashes() {
            guard let self else { return }
            pause = 5
            accept(list)
          }
        } catch {}
        guard self != nil else { return }
        try? await Task.sleep(for: .seconds(pause))
        pause = min(60, pause * 2)
      }
    }
  }
  isolated deinit { task?.cancel() }

  func accept(_ list: [ChatClash]) {
    guard list != self.list else { return }
    self.list = list
    told.formIntersection(list.map(\.id))
    NotificationCenter.default.post(name: .chatClashesChanged, object: self)
  }

  func clash(_ chat: String) -> ChatClash? { list.first { $0.other(than: chat) != nil } }
  func contains(_ chat: String) -> Bool { clash(chat) != nil }
}

extension Conversation {
  private var row: Chat? { draft.newChat == nil ? workspace?.shell.chats.first { $0.id == id } : nil }
  private var noticeServer: (any ChatNoticeServer)? { server as? any ChatNoticeServer }
  private var agentName: String {
    provider.map { $0.displayName ?? $0.title } ?? NativeStrings.text("The agent")
  }
  private var clockStyle: TimestampFormat { s.timestampFormat }

  /// This copy of the chat moved away, or is on its way.
  var isMovedAway: Bool { row?.handoff?.closesChat == true }

  /// Only the chat on the other computer goes on, so there is nothing to write here.
  var isLeftCopy: Bool { row?.handoff?.state == "departed" }

  func refreshNotice() {
    restoreProgram()
    if notice.superview == nil { addSubview(notice) }
    let before = (notice.isHidden, notice.notice?.face)
    let next = currentNotice()
    notice.show(next, busy: noticeState.busy)
    if before != (notice.isHidden, next?.face) { needsLayout = true }
  }

  func followNotices() {
    guard window != nil, live, draft.newChat == nil else { noticeState.stop(); return }
    guard noticeState.clashObserver == nil else { return }
    noticeState.clashes = ClashWatch.of(server)
    noticeState.clashObserver = NotificationCenter.default.addObserver(forName: .chatClashesChanged,
      object: noticeState.clashes, queue: .main) { [weak self] _ in
      MainActor.assumeIsolated { self?.refreshNotice() }
    }
  }

  private func currentNotice() -> ChatNotice? {
    let now = noticeNow()
    let row = row
    if let reason = draft.notSent {
      return ChatNotice(kind: .unsent, text: said("Not sent: %1$@", reason), symbol: "exclamationmark.circle",
        tone: .failed, actions: [.init(title: NativeStrings.text("Try again")) { [weak self] in self?.submit() }])
    }
    guard online else { return nil }
    if let group = draft.group, let reason = group.reason {
      return ChatNotice(kind: .group, text: said("Group not started: %1$@", reason), symbol: "exclamationmark.circle",
        tone: .failed, actions: [.init(title: NativeStrings.text("Try again")) { [weak self] in self?.launchGroup(group) },
          .init(title: NativeStrings.text("Dismiss")) { [weak self] in
            self?.draft.group = nil
            self?.refresh()
          }])
    }
    if let notice = programNotice() { return notice }
    if draft.newChat != nil, catalog.isEmpty, workspace?.awaitsAgents != true, let way = workspace?.setupWay(for: id) {
      return ChatNotice(kind: .signIn, text: way, symbol: "exclamationmark.circle")
    }
    if let notice = setupNotice() ?? signInNotice() { return notice }
    guard let row else { return nil }
    if let limit = row.limit, noticeState.continuedRun != limit.runID { return limitNotice(limit, now: now) }
    if let move = row.handoff, noticeState.stoppedMove != move.handoffId { return handoffNotice(move) }
    refreshShare(row)
    let share = noticeState.share.flatMap { $0.expires > now ? $0 : nil }
    if let share, let message = share.pending.first(where: { !noticeState.answeredGuests.contains($0.id) }) {
      return guestNotice(message)
    }
    if let notice = copyNotice(row) { return notice }
    if let clash = noticeState.clashes?.clash(id), let other = clash.other(than: id) {
      return ChatNotice(kind: .clash, text: said("Also changed by “%1$@”: %2$@", other.title, clash.symbol),
        symbol: "exclamationmark.triangle", tone: .clash, open: { [weak self] in self?.showClash(clash) })
    }
    guard let share else { return planNotice() }
    wake(at: share.expires)
    return ChatNotice(kind: .shared, text: said("Shared with a guest until %1$@",
      clockStyle.isToday(share.expires, now: now) ? clockStyle.clock(share.expires) : clockStyle.dayAndClock(share.expires)),
      symbol: "person.2", actions: [.init(title: NativeStrings.text("Stop sharing")) { [weak self] in
        guard let self, let server = noticeServer else { return }
        noticeState.share = nil
        ask({ try await server.stopGuestShare(self.id, share: share.id) }) { $0.noticeState.share = share }
      }])
  }

  func acceptCopyQuestion(_ question: CopyQuestion?) {
    guard question != noticeState.copyQuestion else { return }
    noticeState.copyQuestion = question
    refreshNotice()
  }

  private func watchCopyQuestions(_ row: Chat) {
    guard noticeState.copyTask == nil, live, window != nil, row.worktreePath != nil,
      let host = server as? any CopyFilesHost else { return }
    noticeState.copyTask = Task { [weak self, id] in
      do {
        for try await question in host.copyQuestions(id) {
          guard !Task.isCancelled, let self else { return }
          acceptCopyQuestion(question)
        }
      } catch {}
    }
  }

  private func copyNotice(_ row: Chat) -> ChatNotice? {
    watchCopyQuestions(row)
    guard let question = noticeState.copyQuestion, let host = server as? any CopyFilesHost else { return nil }
    let state = noticeState, files = question.offered
    if !files.isEmpty, !state.answeredOffer {
      let chosen = files.filter { !state.leftFiles.contains($0) }
      func answer(_ files: [String]) {
        state.answeredOffer = true
        ask({ try await host.copyFiles(self.id, files: files, folders: []) }) { $0.noticeState.answeredOffer = false }
      }
      let words = NativeStrings.text("Copy these files into new copies")
      var actions = [ChatNotice.Action(title: NativeStrings.text("Not now")) { answer([]) }]
      if !chosen.isEmpty { actions.insert(.init(title: NativeStrings.text("Copy"), primary: true) { answer(chosen) }, at: 0) }
      if files.count > 1 {
        actions.append(.init(title: "…", menu: files.map { file in (file, { [weak self] in
          self?.noticeState.leftFiles.formSymmetricDifference([file])
          self?.refreshNotice()
        }) }, marks: Set(chosen), spoken: words))
      }
      return ChatNotice(kind: .copy, text: chosen.isEmpty ? words : words + ": " + chosen.joined(separator: ", "),
        symbol: "doc.on.doc", actions: actions)
    }
    guard let folder = question.large.first(where: { !state.answeredFolders.contains($0.path) }), let bytes = folder.bytes else { return nil }
    return ChatNotice(kind: .copy, text: folder.path + "  " + ByteCountFormatter.string(fromByteCount: bytes, countStyle: .file),
      symbol: "folder.badge.plus", actions: [
        .init(title: NativeStrings.text("Copy"), primary: true, spoken: said("Copy %1$@ into this copy", folder.path)) { [weak self] in
          state.answeredFolders.insert(folder.path)
          self?.ask({ [weak self] in
            if let self { try await host.copyFiles(self.id, files: [], folders: [folder.path]) }
          }) { $0.noticeState.answeredFolders.remove(folder.path) }
        },
        .init(title: NativeStrings.text("Not now")) { [weak self] in
          state.answeredFolders.insert(folder.path)
          self?.refreshNotice()
        },
      ])
  }

  private func planNotice() -> ChatNotice? {
    guard let list = planList else { return nil }
    // A plan that waits for a yes comes first, and the others are in the menu.
    let plans = list.plans.filter(\.needsApproval) + list.plans.filter { !$0.needsApproval && !$0.going }
    guard let first = plans.first else { return nil }
    func words(_ plan: Plan) -> String { plan.body.title + ": " + PlanWords.view(plan.view(workflows: list.workflows)) }
    let open = { [weak self] (plan: Plan) in
      guard let self else { return }
      workspace?.openPlan(ComputerID.join(ComputerID.computer(id), plan.planId))
    }
    var actions = [ChatNotice.Action(title: NativeStrings.text("Show"), primary: first.needsApproval) { open(first) }]
    if plans.count > 1 {
      actions.append(.init(title: "…", menu: plans.map { plan in (words(plan), { open(plan) }) }, spoken: NativeStrings.text("All plans of this chat")))
    }
    return ChatNotice(kind: .plan, text: words(first), symbol: "point.3.connected.trianglepath.dotted", actions: actions)
  }

  func watchPlans() {
    planTask?.cancel()
    guard draft.newChat == nil, place.serverInfo?.plans == true, let host = server as? any PlansHost else { return }
    planTask = Task { [weak self, id] in
      do {
        for try await list in host.plans(of: ComputerID.local(id)) {
          guard !Task.isCancelled, let self else { return }
          planList = list
          refreshNotice()
        }
      } catch {}
      if !Task.isCancelled {
        self?.planList = nil
        self?.refreshNotice()
      }
    }
  }

  /// The chosen agent of a new chat has no program on its computer.
  var lacksAgent: Bool { draft.newChat != nil && provider?.installed == false && provider?.enabled != false && !isAgentPending }

  /// Until its first check ends, the computer calls an agent missing and says so only in its message.
  private var isAgentPending: Bool {
    guard provider?.status == "warning", let message = provider?.message else { return false }
    return message.contains("has not been checked") || message.hasPrefix("Checking ")
  }

  func canSignIn(_ agent: Provider) -> Bool { workspace?.canSignIn(agent.instanceId, for: id) == true }

  private func setupNotice() -> ChatNotice? {
    guard lacksAgent else { return nil }
    let place = workspace?.markStyle(for: id)?.name
    let text = place.map { said("%1$@ is not set up on %2$@", agentName, $0) } ?? said("%1$@ is not set up", agentName)
    guard let provider, canSignIn(provider) else {
      return ChatNotice(kind: .signIn, text: text + ". " + (workspace?.setupWay(for: id, else: "Set it up with Fox on that computer, or choose another agent.") ?? ""),
        symbol: "exclamationmark.circle")
    }
    return ChatNotice(kind: .signIn, text: text, symbol: "exclamationmark.circle", actions: [.init(title: NativeStrings.text("Set up"), primary: true) { [weak self] in self?.signIn() }])
  }

  private func signInNotice() -> ChatNotice? {
    guard isSignedOut else {
      if let waiting = noticeState.waitsForSignIn, provider?.acceptsMessages == true {
        noticeState.waitsForSignIn = nil
        AgentSignInWindow.close()
        if draft.text == waiting { Task { [weak self] in self?.submit() } }
      }
      return nil
    }
    let waits = noticeState.waitsForSignIn != nil && noticeState.waitsForSignIn == draft.text
    let place = workspace?.markStyle(for: id)?.name
    let works = provider.map(canSignIn) == true
    let text = waits ? said("Sends when %1$@ is signed in", agentName)
      : place.map { said("%1$@ is signed out on %2$@", agentName, $0) } ?? said("%1$@ is signed out", agentName)
    var actions = works ? [ChatNotice.Action(title: NativeStrings.text("Sign in"), primary: true) { [weak self] in self?.signIn() }] : []
    if waits {
      actions.append(.init(title: NativeStrings.text("Cancel")) { [weak self] in
        self?.noticeState.waitsForSignIn = nil
        self?.refreshNotice()
      })
    }
    return ChatNotice(kind: .signIn, text: works ? text : text + ". " + (workspace?.setupWay(for: id, else: AgentSignInWindow.way) ?? ""),
      symbol: "person.crop.circle.badge.exclamationmark", actions: actions)
  }

  var isSignedOut: Bool {
    provider?.auth?.status == "unauthenticated" && provider?.enabled != false && provider?.installed != false
  }

  /// Keeps a message that the person sent while the agent is signed out.
  func holdForSignIn() -> Bool {
    guard online, isSignedOut else { return false }
    noticeState.waitsForSignIn = draft.text
    refreshNotice()
    return true
  }

  private func signIn() {
    guard let provider else { return }
    AgentSignInWindow.open(provider.instanceId, from: self)
  }

  private func limitNotice(_ limit: ChatLimit, now: Date) -> ChatNotice {
    let choice = noticeState.limitChoice
    let waits = choice?.run == limit.runID ? choice?.waits == true : limit.waiting
    func wait(_ value: Bool) {
      guard let server = noticeServer else { return }
      noticeState.limitChoice = (limit.runID, value)
      ask({ try await server.setLimitWait(self.id, limit: limit, waits: value) }) { $0.noticeState.limitChoice = nil }
    }
    if waits {
      let text = limit.continues(clock: clockStyle, now: now) ?? NativeStrings.text("Continues in a moment")
      return ChatNotice(kind: .limit, text: text, symbol: "clock",
        actions: [.init(title: NativeStrings.text("Cancel")) { wait(false) }])
    }
    let ended = limit.resetsAt.map { $0 <= now } == true
    let text = ended ? said("%1$@ is ready again", agentName)
      : limit.words(agentName, clock: clockStyle, now: now)
    if let reset = limit.resetsAt, !ended { wake(at: reset) }
    let source = row?.model?.instanceId ?? draft.selection?.instanceId ?? ""
    let others = Provider.continuations(workspace?.facts(for: id).providers ?? catalog, after: source,
      permission: existingCheckout?.runtimeMode, interaction: existingCheckout?.interactionMode, now: now)
    func go(_ model: FoxModel) {
      guard let server = noticeServer else { return }
      noticeState.continuedRun = limit.runID
      ask({ try await server.continueAfterLimit(self.id, run: limit.runID, with: model) }) {
        $0.noticeState.continuedRun = nil
      }
    }
    var actions = [ChatNotice.Action(title: NativeStrings.text(ended ? "Continue" : "Wait, then continue"), primary: true) {
      [weak self] in
      if ended, let model = self?.row?.model { go(model) } else { wait(true) }
    }]
    if existingCheckout != nil, let first = others.first {
      actions.append(.init(title: said("Continue with %1$@", first.name)) { go(first.model) })
      if others.count > 1 {
        actions.append(.init(title: "…", menu: others.dropFirst().map { other in
          (said("Continue with %1$@", other.name), { go(other.model) })
        }))
      }
    }
    return ChatNotice(kind: .limit, text: text, symbol: "hourglass", actions: actions)
  }

  private func handoffNotice(_ move: ChatHandoff) -> ChatNotice? {
    switch move.state {
    case "pending":
      return ChatNotice(kind: .handoff, text: said("Moving to %1$@ when this turn ends", move.label),
        symbol: "laptopcomputer.and.arrow.down", actions: [.init(title: NativeStrings.text("Keep it here")) { [weak self] in
          guard let self, let server = noticeServer else { return }
          noticeState.stoppedMove = move.handoffId
          ask({ try await server.cancelHandoff(self.id, handoff: move.handoffId) }) { $0.noticeState.stoppedMove = nil }
        }])
    case "departing":
      return ChatNotice(kind: .handoff, text: said("Moving to %1$@…", move.label), symbol: "laptopcomputer.and.arrow.down")
    case "departed":
      let target = move.threadId.map { ComputerID.join(move.environmentId, $0) }
      return ChatNotice(kind: .handoff, text: said("This chat continues on %1$@. This copy is read-only.", move.label),
        symbol: "laptopcomputer", actions: target.map { id in
          [.init(title: NativeStrings.text("Open there"), primary: true) { [weak self] in
            guard let workspace = self?.workspace else { return }
            if workspace.shell.chats.contains(where: { $0.id == id }) { workspace.open(id) }
            else { self?.report?(said("%1$@ is not connected", move.label)) }
          }]
        } ?? [])
    case "failed":
      return ChatNotice(kind: .handoff, text: said("Could not move to %1$@: %2$@", move.label, move.lastError ?? ""),
        symbol: "exclamationmark.circle", tone: .failed, actions: [.init(title: NativeStrings.text("Try again")) { [weak self] in
          guard let self, let row, let remote = server as? RemoteServer else { return }
          workspace?.continueSidebarChat(row, via: remote, preferring: move.environmentId)
        }, .init(title: NativeStrings.text("Dismiss")) { [weak self] in
          guard let self, let server = noticeServer else { return }
          noticeState.stoppedMove = move.handoffId
          ask({ try await server.cancelHandoff(self.id, handoff: move.handoffId) }) { $0.noticeState.stoppedMove = nil }
        }])
    default: return nil
    }
  }

  private func guestNotice(_ message: GuestShare.Message) -> ChatNotice {
    func answer(_ send: Bool) {
      guard let server = noticeServer else { return }
      noticeState.answeredGuests.insert(message.id)
      ask({ try await server.answerGuest(self.id, message: message.id, send: send) }) {
        $0.noticeState.answeredGuests.remove(message.id)
      }
    }
    let line = message.text.split(whereSeparator: \.isWhitespace).joined(separator: " ")
    let words = line.isEmpty ? NativeStrings.text("a file") : line
    return ChatNotice(kind: .guest, text: said("Guest suggests: %1$@", words), symbol: "text.bubble", actions: [
      .init(title: NativeStrings.text("Send"), primary: true) { answer(true) },
      .init(title: NativeStrings.text("Dismiss")) { answer(false) },
    ])
  }

  private func refreshShare(_ row: Chat) {
    let key = "\(row.updatedAt.timeIntervalSince1970) \(row.guestMessages ?? 0)"
    guard live, window != nil, key != noticeState.shareKey,
      noticeState.shareKey == nil || noticeState.share != nil || row.guestMessages != nil || !working,
      let server = noticeServer else { return }
    noticeState.shareKey = key
    noticeState.shareTask?.cancel()
    noticeState.shareTask = Task { [weak self, id] in
      try? await Task.sleep(for: .milliseconds(200))
      guard !Task.isCancelled, let share = try? await server.guestShare(id) else {
        if !Task.isCancelled, self?.noticeState.share != nil {
          self?.noticeState.share = nil
          self?.refreshNotice()
        }
        return
      }
      guard let self, !Task.isCancelled else { return }
      noticeState.share = share
      refreshNotice()
    }
  }

  private func wake(at date: Date) {
    guard live, noticeState.clockDate != date, date > .now else { return }
    noticeState.clockDate = date
    noticeState.clock?.cancel()
    noticeState.clock = Task { [weak self] in
      try? await Task.sleep(for: .seconds(max(1, date.timeIntervalSinceNow + 1)))
      guard !Task.isCancelled else { return }
      self?.noticeState.clockDate = nil
      self?.refreshNotice()
    }
  }

  private func ask(_ work: @escaping @MainActor () async throws -> Void, undo: @escaping @MainActor (Conversation) -> Void) {
    noticeState.busy = true
    refreshNotice()
    Task {
      do {
        try await work()
        report?("")
      } catch {
        undo(self)
        report?(error.localizedDescription)
      }
      noticeState.busy = false
      refresh()
    }
  }

  private func showClash(_ clash: ChatClash) {
    guard let window, let server = noticeServer else { return }
    let watch = noticeState.clashes
    ClashSheet(s, clash: clash, told: watch?.told.contains(clash.id) == true) { [weak self] done in
      Task { @MainActor in
        do {
          try await server.tellClash(clash.id)
          watch?.told.insert(clash.id)
          done(true)
        } catch {
          self?.report?(error.localizedDescription)
          done(false)
        }
      }
    }.present(on: window)
  }
}

/// Opens the sign-in page of one agent.
extension Workspace {
  /// The App Store edition can only set up its own agent on this Mac; an agent of another computer is set up there.
  func canSignIn(_ agent: String, for id: String) -> Bool {
    #if FOX_STORE
      agent == "codex" && runsOwnAgent(id)
    #else
      true
    #endif
  }

  /// Names the way where this edition cannot set up every agent.
  func setupWay(for id: String, else other: String = "Set up agents with Fox on the computer that runs them.") -> String? {
    #if FOX_STORE
      NativeStrings.text(runsOwnAgent(id) ? "This edition sets up Codex on this Mac. Other agents run on a connected computer." : other)
    #else
      nil
    #endif
  }

  #if FOX_STORE
    private func runsOwnAgent(_ id: String) -> Bool {
      #if FOX_STORE_ENGINE
        owner?.root.destination?.local == true && ComputerID.computer(id) == nil
      #else
        false
      #endif
    }
  #endif
}

@MainActor enum AgentSignInWindow {
  static let way = "Sign in with Fox on that computer, or choose another agent."
  #if FOX_STORE_ENGINE
    static var present: (Conversation, NSWindow) -> Void = { StoreSignIn.present($0.s, server: $0.server as? RemoteServer, on: $1) }
  #endif
  #if !FOX_STORE
    private static var page: EngineSetup?
    private static var task: Task<Void, Never>?
  #endif

  static func open(_ agent: String, from chat: Conversation) {
    #if !FOX_STORE
      if chat.live, let owner = chat.workspace?.owner?.root, let server = chat.server as? RemoteServer {
        let setup = owner.setup(for: server)
        task?.cancel()
        task = Task { [weak chat] in
          do {
            for try await agents in server.setupAgents() {
              guard !Task.isCancelled else { return }
              if let row = agents.first(where: { $0.id == agent }) {
                page = setup
                setup.manage(SetupRow(row))
                return
              }
            }
            chat?.openAgentSettings?()
          } catch {
            if !Task.isCancelled { chat?.openAgentSettings?() }
          }
        }
        return
      }
    #endif
    #if FOX_STORE_ENGINE
      if let window = chat.window, chat.workspace?.canSignIn(agent, for: chat.id) == true {
        present(chat, window)
        return
      }
    #endif
    chat.openAgentSettings?()
  }

  static func close() {
    #if !FOX_STORE
      page?.close()
      page = nil
    #endif
  }
}

/// Both versions of code that two chats changed, side by side.
@MainActor final class ClashSheet {
  let panel = NSPanel(contentRect: NSRect(x: 0, y: 0, width: 900, height: 520),
    styleMask: [.titled, .fullSizeContentView], backing: .buffered, defer: false)
  let page: ClashPage

  init(_ style: Style, clash: ChatClash, told: Bool, tell: @escaping (@escaping (Bool) -> Void) -> Void) {
    page = ClashPage(style, clash: clash, told: told)
    panel.appearance = style.appearance
    panel.titleVisibility = .hidden
    panel.titlebarAppearsTransparent = true
    for kind in [NSWindow.ButtonType.closeButton, .zoomButton, .miniaturizeButton] {
      panel.standardWindowButton(kind)?.isHidden = true
    }
    panel.isReleasedWhenClosed = false
    panel.contentView = page
    page.tell.run = { [page] in
      page.tell.isEnabled = false
      tell { page.told = $0 }
    }
    page.close.run = { [self] in panel.sheetParent?.endSheet(panel) }
  }

  func present(on window: NSWindow) {
    let room = window.contentView?.bounds.size ?? NSSize(width: 980, height: 640)
    panel.setContentSize(NSSize(width: min(1100, max(480, room.width - 80)), height: min(620, max(300, room.height - 100))))
    window.beginSheet(panel) { [self] _ in panel.orderOut(nil) }
  }
}

final class ClashPage: Surface {
  private let style: Style
  private let heading: NSTextField
  private let names: [NSTextField]
  private let files: [InspectorDiffFile]
  private let scroller = OverlayScroll()
  private let document = Surface()
  let tell, close: SoftButton
  var told: Bool { didSet { showTold() } }

  init(_ style: Style, clash: ChatClash, told: Bool) {
    self.style = style
    self.told = told
    heading = style.label(said("Two chats change %1$@", clash.symbol), 2, style.text, .semibold)
    names = [clash.left, clash.right].map { style.label($0.title, -1, style.muted, .medium) }
    files = [clash.left, clash.right].map { side in
      let file = InspectorDiffFile(path: side.path, sourcePatch: side.patch)
      file.expanded = true
      file.show(side.patch, sideBySide: false, style: style)
      return file
    }
    tell = SoftButton(NativeStrings.text("Tell both agents"), .primary, style: style) {}
    close = SoftButton(NativeStrings.text("Close"), .second, style: style) {}
    super.init(frame: .zero)
    close.keyEquivalent = "\u{1b}"
    paint(style.canvas, 0)
    scroller.drawsBackground = false
    scroller.hasVerticalScroller = true
    scroller.documentView = document
    for view in names + files as [NSView] { document.addSubview(view) }
    for view in [heading, scroller, close, tell] as [NSView] { addSubview(view) }
    setAccessibilityLabel(heading.stringValue)
    showTold()
  }
  required init?(coder: NSCoder) { fatalError() }

  private func showTold() {
    tell.title = NativeStrings.text(told ? "Told both" : "Tell both agents")
    tell.setAccessibilityLabel(tell.title)
    tell.isEnabled = !told
    needsLayout = true
  }

  override func layout() {
    super.layout()
    let width = bounds.width - 40
    put(heading, 20, 18, width, 24)
    put(scroller, 20, 54, width, max(0, bounds.height - 118))
    let beside = width >= 640
    let column = beside ? floor((width - 16) / 2) : width
    var top: CGFloat = 0
    var bottom: CGFloat = 0
    for (index, file) in files.enumerated() {
      let x = beside ? CGFloat(index) * (column + 16) : 0
      let y = beside ? 0 : top
      document.put(names[index], x + 8, y, column - 16, 20)
      let height = file.layoutPatch(width: column)
      document.put(file, x, y - 8, column, height)
      top = y + height + 8
      bottom = max(bottom, top)
    }
    document.frame.size = NSSize(width: width, height: max(bottom, scroller.contentSize.height))
    let tellWidth = tell.intrinsicContentSize.width
    let closeWidth = close.intrinsicContentSize.width
    put(tell, bounds.width - 20 - tellWidth, bounds.height - 48, tellWidth, 30)
    put(close, bounds.width - 28 - tellWidth - closeWidth, bounds.height - 48, closeWidth, 30)
  }
}
