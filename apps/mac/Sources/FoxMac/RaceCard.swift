import AppKit
import FoxKit

enum WorkerState: Int {
  case needsYou, working, waiting, failed, stopped, done

  init(_ value: String) {
    self = switch value {
    case "blocked": .needsYou
    case "queued": .waiting
    case "done": .done
    case "failed": .failed
    case "stopped": .stopped
    default: .working
    }
  }

  init(_ chat: Chat) {
    self = chat.failed == true ? .failed : chat.needsYou ? .needsYou
      : chat.status == .working ? .working : chat.interrupted == true ? .stopped : .done
  }

  var active: Bool { self == .needsYou || self == .working || self == .waiting }

  var title: String {
    switch self {
    case .needsYou: "Needs you"
    case .working: "Working"
    case .waiting: "Waiting"
    case .failed: "Failed"
    case .stopped: "Stopped"
    case .done: "Done"
    }
  }

  var symbol: String {
    switch self {
    case .needsYou: "exclamationmark.circle"
    case .working: ChatStatus.working.symbol
    case .waiting: "circle"
    case .failed: "exclamationmark.circle.fill"
    case .stopped: "stop.circle"
    case .done: ChatStatus.done.symbol
    }
  }

  func tint(_ s: Style) -> NSColor {
    switch self {
    case .needsYou: s.amber
    case .working: s.accent
    case .waiting, .stopped: s.muted
    case .failed: s.red
    case .done: s.green
    }
  }

  static func time(_ seconds: TimeInterval) -> String {
    let value = Int(seconds)
    if value >= 3600 { return "\(value / 3600)h \(value / 60 % 60)m" }
    return value < 60 ? "\(value)s" : "\(value / 60)m \(value % 60)s"
  }
}

extension NativeStrings {
  static func text(_ source: String, _ values: String...) -> String {
    values.reduce(text(source)) { result, value in
      guard let gap = result.range(of: "%@") else { return result }
      return result.replacingCharacters(in: gap, with: value)
    }
  }
}

/// What a race card says. The view only draws it.
@MainActor struct RaceBoard {
  struct Row: Equatable {
    let id, title, line: String
    let state: WorkerState
    let badge: String?
    let elapsed: TimeInterval?
    let canKeep, suggested, hasChanges: Bool
    let mark: Mark
    let warning: String?
  }

  enum Mark { case none, passed, failed, unknown }

  let rows: [Row]
  let finished, undone, canUndo, cleanupPending: Bool
  let kept: Row?

  init(_ group: WorkGroups.Group, mayKeep: Bool, now: Date = .now) {
    let race = group.race
    let undone = race?.undone == true
    self.undone = undone
    let keptID = undone ? nil : race?.kept
    let done = group.workers.filter { $0.state == "done" }
    finished = group.workers.allSatisfy { !WorkerState($0.state).active }
    canUndo = race?.canUndo == true && mayKeep
    cleanupPending = race?.cleanupPending == true && mayKeep
    let evidence = (race?.results ?? [:]).compactMapValues { $0 }
    let passed = done.filter { evidence[$0.workerId]?.checks == "passed" }
    let times = (passed.isEmpty ? done : passed).compactMap { worker in
      worker.endedAt == nil ? nil : worker.elapsed().map { (worker.workerId, $0) }
    }.sorted { $0.1 < $1.1 }
    let allMeasured = done.allSatisfy { race?.results?[$0.workerId] != nil }
    let fastest = finished && allMeasured && times.count > 1 && times[0].1 < times[1].1 ? times[0].0 : nil
    let sizes = done.compactMap { worker in
      evidence[worker.workerId].flatMap { $0.files > 0 ? (worker.workerId, $0.lines, $0.files) : nil }
    }.sorted { ($0.1, $0.2) < ($1.1, $1.2) }
    let smallest = finished && allMeasured && sizes.count > 1
      && (sizes[0].1, sizes[0].2) != (sizes[1].1, sizes[1].2) ? sizes[0].0 : nil
    let open = race != nil && keptID == nil && mayKeep
    rows = group.workers.map { worker in
      let state = WorkerState(worker.state)
      let result = evidence[worker.workerId]
      let measured = race?.results?[worker.workerId] != nil
      let available = race?.availableWorkerIds?.contains(worker.workerId) ?? !undone
      return Row(id: worker.workerId,
        title: worker.title + (worker.effort.map { " · " + $0.label } ?? ""),
        line: Self.line(worker, state: state, result: result, measured: measured, race: race != nil), state: state,
        badge: worker.workerId == fastest ? "Fastest" : worker.workerId == smallest ? "Smallest change" : nil,
        elapsed: state == .waiting ? nil : worker.elapsed(at: now),
        canKeep: open && available && state == .done && (result?.files ?? 0) > 0
          && result?.checkReason != "checkout-changed",
        suggested: keptID == nil && race?.suggestion?.workerId == worker.workerId,
        hasChanges: (result?.files ?? worker.changedFiles?.count ?? 0) > 0 && (available || keptID == worker.workerId),
        mark: race == nil || state != .done ? .none : result?.checks == "passed" ? .passed : result?.checks == "failed" ? .failed : .unknown,
        warning: state == .done && result?.checks == "failed" ? result.map(Self.check) : nil)
    }
    kept = rows.first { $0.id == keptID }
  }

  static func size(files: Int, lines: Int) -> String {
    files == 1 ? NativeStrings.text("1 file, %@ lines", String(lines))
      : NativeStrings.text("%@ files, %@ lines", String(files), String(lines))
  }

  private static func line(_ worker: WorkGroups.Group.Worker, state: WorkerState,
    result: WorkGroups.Group.Race.Evidence?, measured: Bool, race: Bool) -> String {
    let said = [worker.reason, worker.lastActivity?.text, worker.lastLine].compactMap { $0 }
      .map { $0.split(whereSeparator: \.isWhitespace).joined(separator: " ") }.first { !$0.isEmpty }
    switch state {
    case .needsYou: return worker.pendingRequest?.summary ?? NativeStrings.text(state.title)
    case .waiting, .stopped: return NativeStrings.text(state.title)
    case .working, .failed: return said ?? NativeStrings.text(state.title)
    case .done: break
    }
    if !race { return said ?? NativeStrings.text(state.title) }
    guard let result else {
      return NativeStrings.text(measured ? "Could not compare this result" : "Checking the result…")
    }
    guard result.files > 0 else { return NativeStrings.text("No changes") }
    return check(result) + " · " + size(files: result.files, lines: result.lines)
  }

  private static func check(_ result: WorkGroups.Group.Race.Evidence) -> String {
    switch (result.checkReason, result.checks) {
    case ("no-test-command", _), (nil, "none"): NativeStrings.text("No checks found")
    case ("timed-out", _): NativeStrings.text("Checks took too long")
    case ("needs-permission", _): NativeStrings.text("Checks need permission")
    case ("checkout-changed", _): NativeStrings.text("Checks changed the files")
    case (nil, "passed"): NativeStrings.text("Checks passed")
    case (nil, "failed"):
      result.failedChecks?.isEmpty == false
        ? NativeStrings.text("Checks failed: %@", result.failedChecks?.joined(separator: ", ") ?? "")
        : NativeStrings.text("Checks failed")
    default: NativeStrings.text("Checks could not run")
    }
  }
}

/// One agent at work: logo, name, one quiet line, time and state. What acts on it shows on hover.
@MainActor class AgentRow: ActionButton {
  static let height: CGFloat = 44
  private let logo = NSImageView()
  private let name = TranscriptLabel(labelWithString: "")
  private let badge = TranscriptLabel(labelWithString: "")
  private let line = TranscriptLabel(labelWithString: "")
  private let time = TranscriptLabel(labelWithString: "")
  private let mark = NSImageView()
  private(set) var extra: ActionButton?
  private var extraRests = true
  private var ink: (Style) -> NSColor = \.muted
  private static let oneLine: NSParagraphStyle = {
    let style = NSMutableParagraphStyle()
    style.lineBreakMode = .byTruncatingTail
    return style
  }()
  var inset: CGFloat = 12
  private lazy var quiet = Quiet.attach(self) { [weak self] in
    guard let self, extraRests, let extra else { return [] }
    return [extra]
  }

  func setUp(_ s: Style) {
    isBordered = false
    title = ""
    imagePosition = .noImage
    target = self
    action = #selector(ActionButton.invoke)
    for label in [name, badge, line, time] {
      label.lineBreakMode = .byTruncatingTail
      label.setAccessibilityElement(false)
      if label.superview == nil { addSubview(label) }
    }
    for image in [logo, mark] {
      image.setAccessibilityElement(false)
      if image.superview == nil { addSubview(image) }
    }
    time.alignment = .right
    restyle(s)
  }

  func restyle(_ s: Style) {
    squareCorners = s.terminal
    name.font = s.font(-2, .medium)
    name.textColor = s.text
    badge.font = s.font(-4)
    badge.textColor = s.muted
    line.font = s.font(-4)
    line.textColor = s.muted
    time.font = s.font(-4)
    time.textColor = s.muted
    setInteraction(hover: s.hover, pressed: s.pressed)
    mark.contentTintColor = ink(s)
  }

  func show(_ s: Style, logo image: NSImage, title: String, line text: String, state: WorkerState,
    badge word: String? = nil, mark verdict: RaceBoard.Mark = .none, warning: String? = nil, elapsed: TimeInterval?) {
    logo.image = image
    name.stringValue = title
    badge.stringValue = word.map { NativeStrings.text($0) } ?? ""
    let words = NSMutableAttributedString(string: text, attributes: [.font: s.font(-4), .foregroundColor: s.muted,
      .paragraphStyle: Self.oneLine])
    if let warning, text.hasPrefix(warning) {
      words.addAttribute(.foregroundColor, value: s.red.readable(on: [s.canvas]), range: NSRange(location: 0, length: (warning as NSString).length))
    }
    line.attributedStringValue = words
    let failed = verdict == .failed
    ink = { style in verdict == .unknown ? style.muted : failed ? style.red : state.tint(style) }
    mark.image = NSImage(systemSymbolName: failed ? "xmark" : state.symbol, accessibilityDescription: nil)
    mark.contentTintColor = ink(s)
    mark.showsWorking(state == .working, tint: state.tint(s))
    tick(elapsed)
    setAccessibilityLabel([title, badge.stringValue, NativeStrings.text(state.title), text == NativeStrings.text(state.title) ? "" : text,
      time.stringValue].filter { !$0.isEmpty }.joined(separator: ", "))
    needsLayout = true
  }

  func tick(_ elapsed: TimeInterval?) {
    let value = elapsed.map(WorkerState.time) ?? ""
    guard value != time.stringValue else { return }
    let moves = value.count != time.stringValue.count
    time.stringValue = value
    if moves { needsLayout = true }
  }

  func setExtra(_ button: ActionButton?, always: Bool = false) {
    guard button !== extra || always == extraRests else { return }
    if extra !== button {
      extra?.removeFromSuperview()
      extra = button
      if let button { addSubview(button) }
    }
    extraRests = !always
    button?.alphaValue = 1
    quiet.settle()
    needsLayout = true
  }

  override func draw(_ dirtyRect: NSRect) {}
  override var focusRingMaskBounds: NSRect { bounds }
  override func drawFocusRingMask() { bounds.fill() }
  override var isFlipped: Bool { true }
  override func hitTest(_ point: NSPoint) -> NSView? {
    guard let hit = super.hitTest(point) else { return nil }
    if let extra, !extra.isHidden, hit === extra || hit.isDescendant(of: extra) { return extra.alphaValue == 0 ? self : hit }
    return self
  }

  override func layout() {
    super.layout()
    let h = bounds.height
    let w = bounds.width
    put(logo, inset, (h - 16) / 2, 16, 16)
    var right = w - inset - 14
    put(mark, right, (h - 14) / 2, 14, 14)
    let timeWidth = time.stringValue.isEmpty ? 0 : ceil(time.intrinsicContentSize.width) + 4
    right -= 8 + timeWidth
    put(time, right, (h - 14) / 2, timeWidth, 14)
    if let extra {
      let width = ceil(extra.intrinsicContentSize.width)
      right -= width + 10
      put(extra, right, (h - 24) / 2, width, 24)
    }
    let x = inset + 16 + 10
    let room = max(0, right - 10 - x)
    let nameHeight = ceil(name.intrinsicContentSize.height)
    let lineHeight = ceil(line.intrinsicContentSize.height)
    let top = floor((h - nameHeight - lineHeight - 1) / 2)
    let badgeWidth = badge.stringValue.isEmpty ? 0 : ceil(badge.intrinsicContentSize.width) + 6
    let nameWidth = min(ceil(name.intrinsicContentSize.width) + 6, max(0, room - (badgeWidth == 0 ? 0 : badgeWidth + 6)))
    put(name, x, top, nameWidth, nameHeight)
    put(badge, x + nameWidth + 2, top + name.firstBaselineOffsetFromTop - badge.firstBaselineOffsetFromTop,
      min(badgeWidth, max(0, room - nameWidth - 6)), ceil(badge.intrinsicContentSize.height))
    put(line, x, top + nameHeight + 1, room, lineHeight)
  }
}

/// A race in the chat where it was started. It follows the race, then lets the person keep one result.
@MainActor final class RaceCard: Surface {
  private(set) var group: WorkGroups.Group
  private(set) var board: RaceBoard
  private let s: Style
  private var rows = [String: AgentRow]()
  private let foot = TranscriptLabel(labelWithString: "")
  private let check = NSImageView()
  private var expanded = false
  private lazy var summary = s.button("") { [weak self] in
    guard let self else { return }
    expanded.toggle()
    refresh()
    resized?()
  }
  private var buttons = [SoftButton]()
  private var clock: Task<Void, Never>?
  private(set) var problem: String?
  private(set) var busy = false
  private var mayKeep = false
  private var lastTry: (() -> Void)?
  var logo: ((WorkGroups.Group.Worker) -> NSImage)?
  var openWorker: ((WorkGroups.Group.Worker, _ changes: Bool) -> Void)?
  var askToKeep: ((_ name: String, _ others: Int, _ run: @escaping () -> Void) -> Void)?
  var askToStop: (([ChatRewind.Program], _ run: @escaping () -> Void) -> Void)?
  var decide: ((WorkGroups.Group, String?, [String]?, [ChatRewind.Program]?) async throws -> RaceDecision)?
  var mergeByAgent: ((WorkGroups.Group.Worker) -> Void)?
  var resized: (() -> Void)?
  private static let footHeight: CGFloat = 40

  init(_ group: WorkGroups.Group, style: Style) {
    self.group = group
    s = style
    board = RaceBoard(group, mayKeep: false)
    super.init(frame: .zero)
    paint(s.softFill, s.corner(SoftCard.corner))
    layer?.masksToBounds = true
    foot.font = s.font(-2)
    foot.lineBreakMode = .byWordWrapping
    foot.maximumNumberOfLines = 2
    foot.cell?.wraps = true
    foot.cell?.truncatesLastVisibleLine = true
    check.setAccessibilityElement(false)
    addSubview(foot)
    addSubview(check)
    summary.alignment = .left
    summary.imagePosition = .imageTrailing
    summary.lineBreakMode = .byTruncatingTail
    addSubview(summary)
    setAccessibilityElement(true)
    setAccessibilityRole(.group)
    setAccessibilityLabel(NativeStrings.text(group.race == nil ? "Agents" : "Race"))
  }

  required init?(coder: NSCoder) { fatalError() }
  deinit { clock?.cancel() }

  var folded: Bool { board.kept != nil }
  var showsProgress: Bool { !board.finished }
  var inProgressLine = false {
    didSet { if oldValue != inProgressLine { refresh() } }
  }
  var workerStates: [WorkerState] { board.rows.map(\.state) }
  private var showsRows: Bool { !folded && (!showsProgress || expanded || inProgressLine) }
  private var summaryHeight: CGFloat { showsProgress && !inProgressLine ? 26 : 0 }
  private var showsFoot: Bool { folded || board.undone || problem != nil }
  var height: CGFloat { summaryHeight + (showsRows ? CGFloat(board.rows.count) * AgentRow.height : 0) + (showsFoot ? Self.footHeight : 0) }

  func update(_ next: WorkGroups.Group, mayKeep: Bool) {
    let before = height
    group = next
    self.mayKeep = mayKeep
    board = RaceBoard(next, mayKeep: mayKeep)
    if board.kept != nil, !board.cleanupPending { problem = nil }
    refresh()
    if height != before { resized?() }
  }

  private func refresh() {
    let shown = showsRows ? board.rows : []
    summary.isHidden = summaryHeight == 0
    if !summary.isHidden {
      let line = Self.progressWords(workerStates)
      summary.image = s.symbol(expanded ? "chevron.down" : "chevron.right", size: 11)
      summary.title = line
      summary.setAccessibilityLabel(line)
      summary.setAccessibilityExpanded(expanded)
      summary.toolTip = line
    }
    for id in Array(rows.keys) where !shown.contains(where: { $0.id == id }) {
      rows.removeValue(forKey: id)?.removeFromSuperview()
    }
    for item in shown {
      guard let worker = group.workers.first(where: { $0.workerId == item.id }) else { continue }
      let row = rows[item.id] ?? {
        let row = AgentRow(frame: .zero)
        row.setUp(s)
        addSubview(row)
        rows[item.id] = row
        return row
      }()
      row.show(s, logo: logo?(worker) ?? s.providerIcon(driver: worker.provider ?? "", name: worker.title, model: worker.model),
        title: item.title, line: item.line, state: item.state, badge: item.badge, mark: item.mark, warning: item.warning, elapsed: item.elapsed)
      row.run = { [weak self] in self?.openWorker?(worker, item.hasChanges) }
      row.isEnabled = worker.threadId != nil
      if item.canKeep {
        let keep = row.extra ?? SoftButton(NativeStrings.text("Keep this one"), .second, style: s, height: 24) {}
        keep.run = { [weak self] in self?.keep(item.id) }
        keep.isEnabled = !busy
        keep.setAccessibilityLabel(NativeStrings.text("Keep %@", item.title))
        row.setExtra(keep, always: item.suggested)
      } else {
        row.setExtra(nil)
      }
    }
    refreshFoot()
    needsLayout = true
    runClock()
  }

  static func progressWords(_ states: [WorkerState]) -> String {
    let working = states.filter { $0 == .working }.count
    let waiting = states.filter { $0 == .waiting }.count
    let needsYou = states.filter { $0 == .needsYou }.count
    let digits = IntegerFormatStyle<Int>.number.locale(NativeStrings.locale)
    var parts = [String]()
    if working > 0 {
      parts.append(working == 1 ? NativeStrings.text("1 agent works")
        : NativeStrings.format("%1$@ agents work", working.formatted(digits)))
    }
    if waiting > 0 {
      parts.append(waiting == 1 ? NativeStrings.text(working == 0 ? "1 agent waits" : "1 waits")
        : NativeStrings.format("%1$@ wait", waiting.formatted(digits)))
    }
    if needsYou > 0 {
      parts.append(needsYou == 1 ? NativeStrings.text("1 needs you")
        : NativeStrings.format("%1$@ need you", needsYou.formatted(digits)))
    }
    return parts.joined(separator: ", ")
  }

  private func refreshFoot() {
    buttons.forEach { $0.removeFromSuperview() }
    buttons.removeAll()
    foot.isHidden = !showsFoot
    check.isHidden = !(folded && problem == nil)
    func add(_ title: String, _ run: @escaping () -> Void) {
      let button = SoftButton(NativeStrings.text(title), .plain, style: s, height: 24, action: run)
      button.isEnabled = !busy
      buttons.append(button)
      addSubview(button)
    }
    foot.textColor = problem == nil ? s.text : s.red.readable(on: [s.canvas])
    check.image = NSImage(systemSymbolName: WorkerState.done.symbol, accessibilityDescription: nil)
    check.contentTintColor = s.green
    if let problem {
      foot.stringValue = problem
      add("Try again") { [weak self] in self?.lastTry?() }
      if board.kept == nil, let worker = movedWorker {
        add("Let the agent merge it") { [weak self] in self?.mergeByAgent?(worker) }
      }
    } else if let kept = board.kept {
      foot.stringValue = NativeStrings.text("Kept %@", kept.title)
      if board.canUndo { add("Take the change out") { [weak self] in self?.undo() } }
      if board.cleanupPending { add("Try cleanup again") { [weak self] in self?.run(kept.id, discard: self?.others(kept.id)) } }
    } else {
      foot.stringValue = board.undone ? NativeStrings.text("The change is taken out.") : ""
    }
    foot.toolTip = foot.stringValue
  }

  private var movedWorker: WorkGroups.Group.Worker? {
    guard let tried, branchMoved else { return nil }
    return group.workers.first { $0.workerId == tried }
  }
  private var tried: String?
  private var branchMoved = false

  private func others(_ id: String) -> [String] {
    let there = group.race?.availableWorkerIds
    return group.workers.map(\.workerId).filter { $0 != id && there?.contains($0) != false }
  }

  func keep(_ id: String) {
    guard !busy, let row = board.rows.first(where: { $0.id == id && $0.canKeep }) else { return }
    let losers = others(id)
    askToKeep?(row.title, losers.count) { [weak self] in self?.run(id, discard: losers) }
  }

  func undo() { run(nil, discard: nil) }

  private func run(_ worker: String?, discard: [String]?, programs: [ChatRewind.Program]? = nil) {
    guard !busy, let decide else { return }
    busy = true
    tried = worker
    lastTry = { [weak self] in self?.run(worker, discard: discard) }
    set(problem: nil)
    Task { [weak self, group] in
      var failure: String?
      var moved = false
      do {
        switch try await decide(group, worker, discard, programs) {
        case .done: break
        case .confirmDiscard, .discard:
          failure = NativeStrings.text("A result changed since you chose. Look again and keep one.")
        case .running(let running):
          self?.busy = false
          self?.refresh()
          guard !running.isEmpty, running != programs else {
            failure = NativeStrings.text("Running programs keep the files in use.")
            break
          }
          self?.askToStop?(running) { [weak self] in self?.run(worker, discard: discard, programs: running) }
          return
        }
      } catch FoxClientError.rejected(let reason) where reason != "RPC" {
        moved = reason.contains("moved after the race")
        failure = moved ? NativeStrings.text("The branch changed during the race. Look at the changes before you keep them.")
          : reason.contains("changed after keeping")
          ? NativeStrings.text("Files changed since you kept this. Taking the change out would overwrite your work.") : reason
      }
      catch { failure = error.localizedDescription }
      guard let self else { return }
      busy = false
      branchMoved = moved
      set(problem: failure)
    }
  }

  private func set(problem next: String?) {
    let before = height
    problem = next
    refresh()
    if height != before { resized?() }
  }

  private func runClock() {
    let active = window != nil && board.rows.contains { $0.state.active && $0.elapsed != nil }
    guard active else {
      clock?.cancel()
      clock = nil
      return
    }
    guard clock == nil else { return }
    clock = Task { [weak self] in
      while !Task.isCancelled {
        do { try await Task.sleep(for: .seconds(1)) } catch { return }
        guard let self else { return }
        if window?.isVisible == true {
          for worker in group.workers where WorkerState(worker.state) != .waiting {
            rows[worker.workerId]?.tick(worker.elapsed())
          }
        }
      }
    }
  }

  override func viewDidMoveToWindow() {
    super.viewDidMoveToWindow()
    runClock()
  }

  override func layout() {
    super.layout()
    let yStart = summaryHeight
    if !summary.isHidden { put(summary, 8, 0, max(0, bounds.width - 16), yStart) }
    var y = yStart
    if showsRows {
      for item in board.rows {
        guard let row = rows[item.id] else { continue }
        put(row, 0, y, bounds.width, AgentRow.height)
        y += AgentRow.height
      }
    }
    guard showsFoot else { return }
    put(check, 13, y + (Self.footHeight - 14) / 2, 14, 14)
    var right = bounds.width - 8
    for button in buttons.reversed() {
      let width = ceil(button.intrinsicContentSize.width)
      right -= width
      put(button, right, y + (Self.footHeight - 24) / 2, width, 24)
      right -= 4
    }
    let x: CGFloat = check.isHidden ? 12 : 38
    let room = max(0, right - x - 8)
    let size = foot.cell?.cellSize(forBounds: NSRect(x: 0, y: 0, width: room, height: Self.footHeight)) ?? .zero
    let height = min(Self.footHeight - 4, ceil(size.height))
    put(foot, x, y + (Self.footHeight - height) / 2, room, height)
  }
}

extension MessageRow {
  func place(_ cards: [RaceCard], below top: CGFloat, width: CGFloat, style s: Style) -> CGFloat {
    for case let old as RaceCard in subviews where !cards.contains(where: { $0 === old }) { old.removeFromSuperview() }
    let lane = Measures.chatColumn(in: width, maximum: s.column)
    var y: CGFloat = 0
    for card in cards {
      put(card, lane.minX, top + y + 4, lane.width, card.height)
      y += card.height + Measures.messageGap
    }
    return y
  }
}

extension Conversation {
  var mayKeepRaces: Bool {
    online && place.permissions.isSuperset(of: ["orchestration:operate", "source-control:write"])
  }

  func watchRaces() {
    raceTask?.cancel()
    guard let remote = server as? RemoteServer else { return }
    raceTask = Task { [weak self, id] in
      do {
        for try await groups in remote.watchGroups(of: ComputerID.local(id), racesOnly: false) {
          guard !Task.isCancelled, let self else { return }
          showRaces(groups.swarms.filter { group in
            group.race != nil || group.workers.contains { WorkerState($0.state).active }
          })
        }
      } catch {}
      guard !Task.isCancelled, let self else { return }
      showRaces(transcript.raceCards.values.filter { !$0.showsProgress }.map(\.group))
    }
  }

  func showRaces(_ groups: [WorkGroups.Group]) {
    for group in groups {
      let card = transcript.raceCards[group.swarmId] ?? raceCard(group)
      card.update(group, mayKeep: mayKeepRaces)
      transcript.raceCards[group.swarmId] = card
    }
    let gone = Set(transcript.raceCards.keys).subtracting(groups.map(\.swarmId))
    for id in gone { transcript.raceCards.removeValue(forKey: id)?.removeFromSuperview() }
    transcript.placeRaces()
    needsLayout = true
  }

  private func raceCard(_ group: WorkGroups.Group) -> RaceCard {
    let card = RaceCard(group, style: s)
    card.logo = { [weak self] worker in
      let provider = self?.catalog.first { $0.instanceId == worker.provider || $0.driver == worker.provider }
      return self.flatMap { chat in provider?.icon(chat.s, model: worker.model) }
        ?? self?.s.providerIcon(driver: worker.provider ?? "", name: worker.title, model: worker.model) ?? NSImage()
    }
    card.openWorker = { [weak self] worker, changes in
      guard let self, let thread = worker.threadId else { return }
      let chat = ComputerID.join(ComputerID.computer(id), thread)
      if changes { workspace?.inspectChanges(of: chat) } else { workspace?.openSideThread(chat) }
    }
    card.resized = { [weak self, weak card] in
      if let id = card?.group.swarmId { self?.transcript.raceResized(id) }
      self?.needsLayout = true
    }
    card.decide = { [weak self] group, worker, discard, programs in
      guard let remote = self?.server as? RemoteServer else { throw FoxClientError.disconnected }
      return try await remote.chooseRace(group, worker: worker, discard: discard, programs: programs)
    }
    card.askToKeep = { [weak self] name, others, run in
      self?.ask(NativeStrings.text("Keep the result of %@?", name),
        others == 0 ? "" : others == 1 ? NativeStrings.text("The other copy and its changes are deleted.")
          : NativeStrings.text("The other %@ copies and their changes are deleted.", String(others)),
        choices: [("Keep", run)], dangerous: others > 0)
    }
    card.askToStop = { [weak self] programs, run in
      self?.ask(NativeStrings.text("Stop these programs?"),
        programs.map { $0.name + ": " + $0.command }.joined(separator: "\n"),
        choices: [("Stop and continue", run)], dangerous: true)
    }
    card.mergeByAgent = { [weak self] worker in
      guard let self else { return }
      let place = worker.branch.map { " (" + $0 + ")" } ?? ""
      insertPrompt(NativeStrings.text("Merge the changes of %@ into this project.", worker.title + place))
    }
    return card
  }

  /// One question on a sheet. The first choice is the action that was asked for.
  func ask(_ title: String, _ detail: String, choices: [(String, () -> Void)], dangerous: Bool = false) {
    guard let window else { return }
    Self.question(s, title, detail, choices: choices, dangerous: dangerous).present(on: window)
  }

  static func question(_ s: Style, _ title: String, _ detail: String, choices: [(String, () -> Void)],
    dangerous: Bool = false) -> GeneralDialog {
    let dialog = GeneralDialog(s, language: NativeStrings.choice)
    dialog.note(title, heading: true)
    if !detail.isEmpty { dialog.note(detail) }
    dialog.button("Cancel", footer: true) { [weak dialog] in dialog?.close() }.keyEquivalent = "\u{1b}"
    for (index, choice) in choices.enumerated().reversed() {
      let button = dialog.button(choice.0, primary: index == 0, destructive: dangerous && index == 0, footer: true) { [weak dialog] in
        dialog?.close()
        choice.1()
      }
      if index == 0, !dangerous { button.keyEquivalent = "\r" }
    }
    dialog.layout()
    return dialog
  }

  func insertPrompt(_ text: String) {
    let merged = [draft.text, text].filter { !$0.isEmpty }.joined(separator: "\n\n")
    draft.text = merged
    editor.setPrompt(merged, style: s)
    refresh()
    window?.makeFirstResponder(editor)
  }
}

extension Workspace {
  func inspectChanges(of chat: String) {
    guard let panel = inspector("Changes", chatID: chat) else { return }
    panel.showingChanges = true
    panel.changesScope = .branch
    panel.reload()
  }
}
