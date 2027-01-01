import AppKit
import FoxKit

enum TranscriptKey: UInt16 {
  case pageUp = 116, pageDown = 121, home = 115, end = 119
}

final class Transcript: OverlayScroll {
  var thread: String?
  var openLink: ((ChatLink, Bool) -> Void)?
  var openWeb: (() -> Void)?
  weak var remote: (any ProjectReader)?
  var root: String? {
    didSet {
      if root != oldValue, !items.isEmpty { rebuildForSettings() }
    }
  }
  var clipboardWriter: @MainActor (NSPasteboardItem) -> Bool = MessageRow.writeClipboard
  private(set) var agent = "Agent"
  private var agentLogo = ""
  func setAgent(_ name: String, driver: String, vendor: String?) {
    let logo = ProviderLogo.key(driver: driver, vendor: vendor)
    guard name != agent || logo != agentLogo else { return }
    agent = name
    agentLogo = logo
    for i in visible.keys where items[i].role == .question { changed.insert(i) }
    refresh(follow: following)
  }
  var activity: ((TranscriptActivity?) -> Void)?
  var workspaceChanged: (() -> Void)?
  private var lastActivity: TranscriptActivity?
  private func reportActivity() {
    let step = items.suffix(32).last {
      $0.activityInProgress && ($0.isCommand == true ? $0.state == .running : $0.isTranscriptWork && $0.stepWords != nil)
    }
    let now: TranscriptActivity? = if step?.isCommand == true, case .tool(let text?, _, _)? = step?.detail {
      .command(ChatMessage.shellCommand(text))
    } else { step?.stepWords.map(TranscriptActivity.step) }
    if now != lastActivity {
      lastActivity = now
      activity?(now)
    }
  }
  var approvalsEnabled = true {
    didSet {
      guard approvalsEnabled != oldValue else { return }
      changed.formUnion(visible.keys.filter { items[$0].role == .question })
      refresh(follow: following)
    }
  }

  func approveVisible(_ index: Int) -> Bool {
    guard approvalsEnabled else { return false }
    let candidates = visible.keys.filter { i in
      if pending[items[i].id] == nil, case .approval(_, _, _, nil) = items[i].detail,
        let view = visible[i],
        view.frame.maxY <= contentView.bounds.maxY + 1, answers[items[i].id] == nil,
        !items[i].responses.isEmpty
      {
        return true
      }
      return false
    }
    guard candidates.count == 1, let i = candidates.first,
      items[i].responses.indices.contains(index)
    else { return false }
    answer?(items[i].id, items[i].responses[index])
    return true
  }
  var fetch: ((String) async throws -> ChatMessage?)?
  private var loading = [String: Task<Void, Never>]()
  func waitForDetail(_ id: String) async { await loading[id]?.value }
  private var failures = [String: String]()
  private func load(_ item: ChatMessage) {
    let id = item.id
    guard item.needsBody, let fetch, loading[id] == nil else { return }
    failures[id] = nil
    loading[id] = Task { [weak self] in
      let result = try? await fetch(id)
      guard let self, !Task.isCancelled else { return }
      loading[id] = nil
      guard let i = indices[id], items[i] == item, pending[id] == nil || pending[id] == item else {
        return
      }
      if let result, result.runID == item.runID, result.role == item.role, !result.needsBody,
        result.state == item.state
      {
        pending[id] = nil
        var result = result
        // The steps before it told where it happened, which its body alone does not.
        result.computerStep = item.computerStep ?? result.computerStep
        items[i] = result
        if let dirty = regroup([GroupScope(result, turn: turnByRow[i])]) { reindex(dirty) }
      } else {
        failures[id] = "No preview available. Reopen to retry."
      }
      if i + 1 < items.count { changed.insert(i + 1) }
      if query.isEmpty {
        invalidate(id)
      } else {
        changed.insert(i)
        indexMatches()
      }
    }
  }
  var raceCards = [String: RaceCard]()
  private var racesByRow = [String: [String]]()

  func placeRaces() {
    var next = [String: [String]]()
    for card in raceCards.values.sorted(by: { ($0.group.createdAt ?? "") < ($1.group.createdAt ?? "") }) {
      if card.showsProgress { continue }
      let asked = card.group.raceMessageIDs.first { indices[$0] != nil }
      guard let row = asked ?? items.last(where: { $0.role == .user })?.id ?? items.last?.id else { continue }
      next[row, default: []].append(card.group.swarmId)
    }
    guard next != racesByRow else { return }
    let touched = Set(next.keys).union(racesByRow.keys).filter { next[$0] != racesByRow[$0] }
    racesByRow = next
    for id in touched { if let i = indices[id] { changed.insert(i) } }
    refresh(follow: following)
  }

  func raceResized(_ id: String) {
    guard let row = racesByRow.first(where: { $0.value.contains(id) })?.key, let i = indices[row] else { return }
    let follow = following
    changed.insert(i)
    refresh(follow: follow)
  }

  func toggle(_ id: String) {
    guard let i = indices[id] else { return }
    let open = !detailIsOpen(items[i])
    detailOverrides[id] = open
    if open { load(items[i]) }
    invalidate(id)
  }
  func proposedEdit(at i: Int) -> ChatMessage? {
    guard i > 0, case .approval(let prompt, _, _, nil) = items[i].detail,
      items[i].requestKind == "file-change", let run = items[i].runID,
      items[i - 1].runID == run, case .diff(let path, _) = items[i - 1].detail,
      prompt == path, [.running, .pending, .waiting].contains(items[i - 1].state)
    else { return nil }
    return items[i - 1]
  }
  let sheet = Surface()
  private(set) var style: Style
  private(set) var items = [ChatMessage]()
  private var indices = [String: Int]()
  private var heights = [CGFloat]()
  private var offsets: [CGFloat] = [0]
  private var visible = [Int: MessageRow]()
  private var changed = Set<Int>()
  private var detailOverrides = [String: Bool]()
  private var chatDetail = ChatDetail.brief
  private var toolCallVisibility = ToolCallVisibility.showAll
  private var hiddenAnswers = Set<Int>()

  func setChatDetail(_ detail: ChatDetail) {
    setDetail(detail, terminal: terminalView)
  }

  func applyColumn(_ style: Style) {
    self.style = style
    changed.formUnion(visible.keys)
    needsLayout = true
  }

  func applyDiffColors(_ style: Style) {
    self.style = style
    changed.formUnion(visible.keys)
    refresh(follow: following)
  }

  private func rebuildForSettings() {
    let follow = following
    let marks = follow ? [] : readingMarks()
    resetRows()
    if query.isEmpty { refresh(follow: follow, anchor: place(marks)) } else { indexMatches() }
  }

  func workingChanged() {
    guard let run = items.last(where: { $0.runID != nil })?.runID else { return }
    let follow = following
    if let dirty = regroup([.run(run)]) { reindex(dirty) }
    refresh(follow: follow)
  }

  var carriedMarks = [ReadingMark]()
  var carriesTail = false

  struct ReadingMark: Codable {
    let id: String
    let distance: CGFloat
    let visible: Bool
  }

  func readingMarks() -> [ReadingMark] {
    let top = contentView.bounds.minY
    return (index(top)..<items.count).lazy.filter { self.heights[$0] > 0 }.prefix(400).map {
      let visible = offsets[$0] < top + contentSize.height
      return ReadingMark(id: items[$0].id, distance: visible ? top - offsets[$0] : 0, visible: visible)
    }
  }

  private func place(_ marks: [ReadingMark]) -> (index: Int, distance: CGFloat)? {
    let left = marks.compactMap { mark in indices[mark.id].flatMap { heights[$0] > 0 ? (mark: mark, index: $0) : nil } }
    let read = left.first { $0.mark.visible && !items[$0.index].isTranscriptWork } ?? left.first
    return read.map { ($0.index, $0.mark.distance) }
  }

  func screenPosition(of id: String) -> CGFloat? {
    indices[id].map { offsets[$0] - contentView.bounds.minY }
  }

  func detailIsOpen(_ item: ChatMessage) -> Bool {
    let thought: Bool
    if case .thinking = item.detail { thought = true } else { thought = item.role == .assistant && item.text.hasPrefix("<think>") }
    let opensByDefault = thought ? chatDetail == .everything
      : item.computerStep != nil && item.stepPictures == nil ? chatDetail == .everything
      : chatDetail != .brief && (item.role == .tool || item.role == .diff) && !item.repeatsCommand
    return detailOverrides[item.id] ?? (opensByDefault || item.workFailed && !item.repeatsCommand)
  }

  func setToolCallVisibility(_ value: ToolCallVisibility) {
    guard toolCallVisibility != value else { return }
    toolCallVisibility = value
    rebuildForSettings()
  }

  var effectiveToolCallVisibility: ToolCallVisibility {
    !query.isEmpty && toolCallVisibility == .zen ? .hideAll : toolCallVisibility
  }

  func hidesTool(_ item: ChatMessage) -> Bool {
    effectiveToolCallVisibility.hidesWork(item)
  }

  func groupIsOpen(_ index: Int) -> Bool {
    guard let count = groupSizes[index] else { return false }
    let id = items[index].id
    return (groupStartsOpen(index) != openedGroups.contains(id))
      || (index..<min(items.count, index + count)).contains { matchingGroups.contains(items[$0].id) }
  }
  private func groupStartsOpen(_ index: Int) -> Bool {
    chatDetail.showsSteps || !longGroups.contains(index)
  }

  private var groupSizes = [Int: Int]()
  private var longGroups = Set<Int>()
  private var indentedRows = Set<Int>()
  private var foldedRows = Set<Int>()
  private var runs = [Int: TranscriptRun]()
  private var commandApprovals = [Int: String]()
  private var lastSteps = Set<Int>()
  private var summaryRows = Set<Int>()
  private var groupSymbols = [Int: ChromeGlyph.Name]()
  private var runChoices = [String: Bool]()
  private var liveRuns = Set<String>()
  private var groupTitles = [Int: String]()
  private var outputStates = [String: TranscriptOutputState]()
  private let codeWrap = TranscriptCodeWrap()
  let pictures = TranscriptPictures()
  private var ruledAnswers = Set<Int>()
  lazy var speech: TranscriptSpeech = {
    let value = TranscriptSpeech()
    value.changed = { [weak self] id in
      guard let self else { return }
      let tail = indices[id].flatMap { items[$0].runID }.flatMap { proofRows[$0] }
      invalidate(id)
      if let tail, items.indices.contains(tail), items[tail].id != id { invalidate(items[tail].id) }
    }
    return value
  }()
  private var details = Set<String>()
  private var proofs = [String: TranscriptProof]()
  /// The last answer of a run, which alone carries its result.
  private var proofAnswers = [String: String]()
  private var proofRows = [String: Int]()
  private var openProofs = Set<String>()
  private var questionDrafts = [String: TranscriptQuestionDraft]()
  private var latestAnswerID: String?
  private func suppress(_ item: ChatMessage) -> Bool {
    hidesTool(item) || item.awaitsPerson || item.streaming && emptyAnswer(item)
  }
  private func isInterruptResult(_ row: ChatMessage) -> Bool {
    row.role == .tool && row.isCommand != true && row.text == "Run interrupted"
  }

  private func emptyAnswer(_ item: ChatMessage) -> Bool {
    item.isAnswer && item.attachments.isEmpty
      && item.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
  }
  var rewind: ((ChatMessage) -> Void)?
  var edit: ((ChatMessage) -> Void)?
  var copying = false {
    didSet {
      changed.formUnion(visible.keys)
      refresh(follow: following)
    }
  }
  var editing: MessageEdit? {
    didSet {
      oldValue?.removeFromSuperview()
      for id in [oldValue?.message.id, editing?.message.id].compactMap({ $0 }) {
        if let i = indices[id] { visible.removeValue(forKey: i)?.removeFromSuperview() }
        invalidate(id)
      }
      editing?.resized = { [weak self] in self?.editing.map { self?.invalidate($0.message.id) } }
    }
  }
  #if !FOX_STORE
  #endif
  var compactToolSteps = true
  var outputCommand: ChatMessage? {
    items.last { $0.isCommand == true }
  }

  var hasLiveOutput: Bool { outputCommand != nil }

  var liveOutput: String? {
    guard let item = outputCommand, case .tool(let command, let output, _) = item.detail else { return nil }
    return [command, output].compactMap { $0 }.joined(separator: "\n")
  }

  var previewURL: URL? {
    for item in items.reversed() where item.isCommand == true {
      guard case .tool(_, let output?, _) = item.detail else { continue }
      for match in output.matches(of: #/https?://(?:localhost|127\.0\.0\.1):[0-9]+(?:/[^\s]*)?/#) {
        if let url = webAddress(String(match.output)) { return url }
      }
    }
    return nil
  }

  private var terminalView = false

  func setDetail(_ level: ChatDetail, terminal: Bool) {
    guard level != chatDetail || terminal != terminalView else { return }
    terminalView = terminal
    if level != chatDetail {
      chatDetail = level
      detailOverrides.removeAll()
      openedGroups.removeAll()
      runChoices.removeAll()
      outputStates.removeAll()
    }
    rebuildForSettings()
  }

  private var openedGroups = Set<String>()
  private func quiet(_ item: ChatMessage) -> Bool {
    guard compactToolSteps, !hidesTool(item) else { return false }
    guard item.role == .tool && item.state == .completed && !item.streaming else { return false }
    switch item.detail {
    case .thinking: return true
    case .tool(_, _, let code):
      return (item.isCommand == true || item.activityVerb != nil) && (code == nil || code == 0)
    default: return false
    }
  }
  private enum GroupScope: Hashable {
    case run(String)
    case turn(Int)

    init(_ row: ChatMessage, turn: Int) {
      self = row.runID.map(Self.run) ?? .turn(turn)
    }

    var run: String? {
      if case .run(let id) = self { return id }
      return nil
    }
  }

  private var groupRows = [GroupScope: IndexSet]()
  private var turnByRow = [Int]()
  private var dirtyGroups = Set<GroupScope>()
  private var finalAnswers = IndexSet()
  private(set) var groupsUpdated = 0

  private func recordFinalAnswer(_ row: ChatMessage, at index: Int) {
    if row.isAnswer && !row.streaming && !emptyAnswer(row) { finalAnswers.insert(index) }
    else { finalAnswers.remove(index) }
  }

  private func refreshLatestAnswer() {
    let previous = latestAnswerID
    latestAnswerID = finalAnswers.last.map { items[$0].id }
    if previous != latestAnswerID {
      if let previous, let index = indices[previous] {
        changed.insert(index)
        if index + 1 < items.count { changed.insert(index + 1) }
      }
      if let latestAnswerID, let index = indices[latestAnswerID] { changed.insert(index) }
    }
  }

  private func regroup() {
    if let dirty = regroup(Set(groupRows.keys)) { reindex(dirty) }
  }

  private func regroup(_ scopes: Set<GroupScope>) -> Int? {
    guard !scopes.isEmpty else { return nil }
    groupsUpdated += scopes.count
    let matchingRuns = Set(matchingGroups.compactMap { indices[$0].flatMap { items[$0].runID } })
    let lastRun = items.last { $0.runID != nil }?.runID
    var firstHeightChange: Int?
    for scope in scopes {
      let rows = groupRows[scope] ?? IndexSet()
      for i in rows {
        if visible[i] != nil || groupSizes[i] != nil || runs[i] != nil || foldedRows.contains(i) || indentedRows.contains(i) {
          changed.insert(i)
        }
        longGroups.remove(i)
        groupSizes[i] = nil
        groupTitles[i] = nil
        runs[i] = nil
        commandApprovals[i] = nil
        lastSteps.remove(i)
        summaryRows.remove(i)
        groupSymbols[i] = nil
        foldedRows.remove(i)
        indentedRows.remove(i)
        hiddenAnswers.remove(i)
        ruledAnswers.remove(i)
      }

      var answer: Date?
      var answerRow: Int?
      var runEnded = false
      var proof = TranscriptProof()
      var start: Date?
      var active = false
      var waiting = false
      var completed: Date?
      var stopped: Date?
      var latestZenAnswer: Int?
      var answeredApprovals = [String: Int]()
      for i in rows {
        if let request = items[i].requestID, items[i].approvalDecisionLine != nil,
          let duplicate = answeredApprovals.updateValue(i, forKey: request) {
          foldedRows.insert(duplicate)
        }
        let row = items[i]
        if effectiveToolCallVisibility == .zen, row.role == .assistant, !suppress(row) {
          if let previous = latestZenAnswer { hiddenAnswers.insert(previous) }
          latestZenAnswer = i
        }
        guard scope.run != nil else { continue }
        start = start ?? row.createdAt
        if let started = row.runStartedAt { start = min(start ?? started, started) }
        if let ended = row.runCompletedAt {
          if row.runState == "completed" { completed = ended }
          if row.runState == "interrupted" || row.runState == "cancelled" { stopped = ended }
        }
        if isInterruptResult(row) {
          stopped = stopped ?? row.createdAt
        }
        active = active || row.activityInProgress || row.streaming
        waiting = waiting || row.awaitsPerson
        if row.isTranscriptWork { proof.record(row, root: root) }
        if row.isAnswer, !row.streaming, !row.text.isEmpty || !row.attachments.isEmpty {
          answer = row.createdAt
          answerRow = i
        }
      }
      if scope.run != nil {
        if active && completed == nil {
          for i in rows where !items[i].streaming && emptyAnswer(items[i]) { foldedRows.insert(i) }
        }
      }

      let finished = stopped != nil || completed != nil || (answer != nil && !active)
      if let run = scope.run {
        mergeCommandApprovals(in: rows)
        let ended = finished && !(run == lastRun && completed == nil && stopped == nil && conversation?.working == true)
        runEnded = ended
        if let previous = proofRows.removeValue(forKey: run) { changed.insert(previous) }
        proofAnswers[run] = ended ? answerRow.map { items[$0].id } : nil
        proofs[run] = ended && (!proof.files.isEmpty || !proof.checks.isEmpty) ? proof : nil
        if let answerRow { changed.insert(answerRow) }
        if ended, liveRuns.remove(run) != nil, !following, runChoices[run] == nil { runChoices[run] = true }
        if !ended { liveRuns.insert(run) }
        let expanded = runChoices[run] ?? (chatDetail.showsSteps || !ended) || matchingRuns.contains(run)
        if !expanded {
          let result = rows.last { items[$0].isAnswer && !suppress(items[$0]) && !emptyAnswer(items[$0]) }
          let body = rows.filter { items[$0].role != .user && !suppress(items[$0]) }
          let kept = body.filter {
            $0 == result || items[$0].role == .question && items[$0].isTranscriptWork == false
              || isInterruptResult(items[$0])
          }
          for i in body where !kept.isEmpty && !kept.contains(i) { foldedRows.insert(i) }
        }
        if rows.contains(where: { items[$0].isTranscriptWork && !suppress(items[$0]) }),
          let first = rows.first(where: {
            items[$0].role != .user && !foldedRows.contains($0) && !hiddenAnswers.contains($0) && !suppress(items[$0])
          }) {
          let started = start ?? items[first].createdAt
          let ended = stopped ?? completed ?? answer ?? Date()
          runs[first] = TranscriptRun(id: run, started: started, elapsed: max(0, ended.timeIntervalSince(started)),
            finished: !liveRuns.contains(run), expanded: expanded, ended: ended, stopped: stopped != nil, waiting: waiting,
            activity: liveRuns.contains(run) ? activity(in: rows) : nil,
            steps: !expanded ? rows.count { items[$0].isTranscriptWork && !suppress(items[$0]) } : 0)
          changed.insert(first)
        }
      }

      var next = rows.first
      while let i = next {
        var end = i + 1
        if foldedRows.contains(i) {
          next = rows.integerGreaterThan(i)
          continue
        }
        if scope.run != nil, items[i].isTranscriptWork, !suppress(items[i]) {
          while rows.contains(end), (items[end].isTranscriptWork || foldedRows.contains(end)),
            !suppress(items[end]) { end += 1 }
          next = rows.integerGreaterThan(end - 1)
          let work = (i..<end).filter { !foldedRows.contains($0) }
          let summary = work.filter { !isInterruptResult(items[$0]) }
          indentedRows.formUnion(work)
          if chatDetail.showsSteps {
            changed.formUnion(work)
            if let last = work.last { lastSteps.insert(last) }
            continue
          }
          groupSizes[i] = end - i
          if work.count > 5 { longGroups.insert(i) }
          groupTitles[i] = summary.isEmpty ? nil : ChatMessage.workSummary(summary.map { items[$0] }[...],
            declined: Set(summary.filter { commandApprovals[$0] == "Declined" }.map { items[$0].id }))
          changed.insert(i)
          groupSymbols[i] = ChatMessage.workSymbol(summary.map { items[$0] })
          let closedByHand = groupStartsOpen(i) && !groupIsOpen(i)
          if !groupIsOpen(i) && !summary.isEmpty && (closedByHand || work.count > 3) {
            var recent = Set<Int>()
            if !closedByHand {
              let commands = summary.filter { items[$0].isCommand == true }
              if let command = commands.last ?? summary.last(where: { items[$0].resolvedCommandApproval != nil }) {
                recent.insert(command)
              }
              if let edit = summary.last(where: { items[$0].role == .diff }) { recent.insert(edit) }
              if recent.count < 2 { recent.formUnion(summary.suffix(2)) }
            }
            for index in work where !recent.contains(index)
              && !isInterruptResult(items[index]) && !items[index].activityInProgress
              && !items[index].workFailed && items[index].activityVerb != "Subagent" {
              foldedRows.insert(index)
            }
            if foldedRows.remove(i) != nil { summaryRows.insert(i) }
          }
          if let last = work.last(where: { !foldedRows.contains($0) }) { lastSteps.insert(last) }
        } else {
          if quiet(items[i]) {
            while rows.contains(end) && quiet(items[end]) { end += 1 }
          }
          next = rows.integerGreaterThan(end - 1)
          guard end > i + 1 else { continue }
          groupSizes[i] = end - i
          changed.insert(i)
          if groupIsOpen(i) {
            indentedRows.formUnion(i..<end)
            changed.formUnion(i..<end)
          } else {
            foldedRows.formUnion((i + 1)..<end)
          }
        }
      }
      if stopped == nil, chatDetail.showsSteps {
        var work = false
        for i in rows {
          if items[i].isTranscriptWork { work = work || !foldedRows.contains(i) && !suppress(items[i]) }
          else if items[i].isAnswer, work { ruledAnswers.insert(i) }
        }
      }
      if runEnded, let run = scope.run, answerRow != nil || proofs[run] != nil,
        let last = rows.last(where: {
          items[$0].role != .user && !suppress(items[$0]) && !hiddenAnswers.contains($0) && !foldedRows.contains($0)
        }) {
        proofRows[run] = last
        changed.insert(last)
      }
      for i in rows {
        let hidden = suppress(items[i]) || hiddenAnswers.contains(i) || foldedRows.contains(i)
        let height = hidden ? 0 : heights[i] > 0 ? heights[i]
          : items[i].role == .tool ? ActivityRow.minimumHeight : 64
        guard height != heights[i] else { continue }
        heights[i] = height
        if hidden { visible.removeValue(forKey: i)?.removeFromSuperview() }
        firstHeightChange = min(firstHeightChange ?? i, i)
      }
    }
    return firstHeightChange
  }
  private func activity(in rows: IndexSet) -> String? {
    if let step = rows.last(where: { items[$0].isTranscriptWork && items[$0].activityInProgress }) {
      return items[step].presentActivity
    }
    guard let last = rows.last(where: { items[$0].role != .user }) else { return NativeStrings.text("Thinks") }
    return items[last].role == .assistant && items[last].streaming && !items[last].text.hasPrefix("<think>")
      ? NativeStrings.text("Writes") : NativeStrings.text("Thinks")
  }
  private func mergeCommandApprovals(in rows: IndexSet) {
    var commands = [String: [Int]]()
    for i in rows where items[i].isCommand == true && !suppress(items[i]) {
      if let input = items[i].activityTitle.subject {
        commands[input.trimmingCharacters(in: .whitespacesAndNewlines), default: []].append(i)
      }
    }
    for i in rows where !foldedRows.contains(i) {
      guard let approval = items[i].resolvedCommandApproval else { continue }
      let key = approval.command.trimmingCharacters(in: .whitespacesAndNewlines)
      let candidates = commands[key] ?? []
      let index = candidates.first { $0 >= i && commandApprovals[$0] == nil }
        ?? candidates.last { $0 < i && commandApprovals[$0] == nil }
      if let index {
        commandApprovals[index] = approval.state
        foldedRows.insert(i)
      } else {
        commandApprovals[i] = approval.state
      }
    }
  }

  func toggleRun(_ id: String) {
    let follow = following
    guard let open = runs.values.first(where: { $0.id == id })?.expanded else { return }
    runChoices[id] = !open
    regroup()
    refresh(follow: follow)
  }
  func toggleGroup(_ id: String) {
    let follow = following
    openedGroups.formSymmetricDifference([id])
    regroup()
    refresh(follow: follow)
  }
  private var query = ""
  private var searchCache = [String: (message: ChatMessage, segments: [String])]()
  private var matchingGroups = Set<String>()
  private var matchingDetails = Set<String>()
  private var matches = [(id: String, occurrence: Int)]()
  private var selectedMatch: Int?
  private var serverMatch: TranscriptSearchResult?
  private var searchTask: Task<Void, Never>?
  private var searchGeneration = 0
  var searchStateChanged: ((TranscriptFindState) -> Void)?
  private var destinationMessage: String?
  private var openingAnchor: String?
  var openAtLastUserMessage = false
  private(set) var receivedInitialSnapshot = false

  func reopenAtPreferredPosition() {
    guard receivedInitialSnapshot, openAtLastUserMessage, following, destinationMessage == nil,
      let id = items.last(where: { $0.role == .user && $0.state != .queued })?.id else { return }
    openingAnchor = id
    revealMessage(id)
  }
  var matchChanged: ((Int?, Int) -> Void)?

  /// The message at the top while someone reads back, nil at the end of the chat.
  var readingMessage: String? {
    guard !following, !items.isEmpty, !offsets.isEmpty else { return nil }
    let first = index(contentView.bounds.minY)
    return items.indices.contains(first) ? items[first].id : nil
  }

  func revealMessage(_ id: String) {
    destinationMessage = id
    flush()
    revealDestinationMessage()
  }

  private func revealDestinationMessage() {
    guard let id = destinationMessage, let row = indices[id], contentSize.height > 0 else { return }
    destinationMessage = nil
    refresh(follow: false, anchor: (row, -12))
  }

  func find(_ text: String) {
    flush()
    let term = String(text.trimmingCharacters(in: .whitespacesAndNewlines).prefix(200))
    let changedQuery = term != query
    let previousVisibility = effectiveToolCallVisibility
    query = term
    if changedQuery {
      selectedMatch = nil
      serverMatch = nil
      searchTask?.cancel()
      searchGeneration += 1
    }
    if previousVisibility != effectiveToolCallVisibility { resetRows() }
    if !query.isEmpty, conversation?.server is RemoteServer {
      if changedQuery || serverMatch == nil { searchServer(at: 0) }
      indexMatches()
    } else {
      searchStateChanged?(.ready)
      indexMatches(reveal: changedQuery)
    }
  }

  func retryFind() { searchServer(at: serverMatch?.activeIndex ?? 0) }

  private func searchServer(at index: Int) {
    guard let chat = conversation, let remote = chat.server as? RemoteServer, !query.isEmpty else { return }
    searchTask?.cancel()
    searchGeneration += 1
    let generation = searchGeneration
    let term = query
    let id = chat.id
    let dark = style.dark
    searchStateChanged?(.loading)
    searchTask = Task { [weak self] in
      do {
        let result = try await remote.searchTranscript(chat: id, query: term, index: index, dark: dark)
        guard let self, !Task.isCancelled, generation == searchGeneration else { return }
        serverMatch = result
        searchStateChanged?(.ready)
        indexMatches()
        if let match = result.match {
          if let row = indices[match.entryId], items[row].needsBody { load(items[row]) }
          revealDestination(match.entryId)
        }
      } catch {
        guard let self, !Task.isCancelled, generation == searchGeneration else { return }
        searchStateChanged?(.failed)
      }
    }
  }

  private func indexMatches(reveal: Bool = false) {
    let previous = selectedMatch.flatMap { matches.indices.contains($0) ? matches[$0] : nil }
    matches.removeAll(keepingCapacity: true)
    var groups = Set<String>()
    var details = Set<String>()
    if !query.isEmpty {
      var group: Int?
      for index in items.indices {
        let item = displayItem(at: index)
        guard !hidesTool(item), !hiddenAnswers.contains(index) else { continue }
        if groupSizes[index] != nil { group = index }
        if let start = group, index >= start + groupSizes[start, default: 0] { group = nil }
        let segments: [String]
        if let cached = searchCache[item.id], cached.message == item {
          segments = cached.segments
        } else {
          segments = style.searchText(item)
          searchCache[item.id] = (item, segments)
        }
        let count = segments.reduce(0) { $0 + ChatFind.ranges(in: $1, query: query).count }
        if count > 0 {
          if let group { groups.insert(items[group].id) }
          else if item.runID != nil, foldedRows.contains(index) { groups.insert(item.id) }
          if item.role == .tool || item.role == .diff || item.role == .user || item.text.hasPrefix("<think>") {
            details.insert(item.id)
          }
          matches.append(contentsOf: (0..<count).map { (item.id, $0) })
        }
      }
      if let hit = serverMatch?.match, let index = indices[hit.entryId] {
        details.insert(hit.entryId)
        if let group = groupSizes.keys.first(where: { $0 <= index && index < $0 + groupSizes[$0, default: 0] }) {
          groups.insert(items[group].id)
        }
      }
    } else {
      searchCache.removeAll(keepingCapacity: true)
    }
    if groups != matchingGroups {
      matchingGroups = groups
      regroup()
    }
    matchingDetails = details
    selectedMatch = matches.isEmpty ? nil : previous.flatMap { match in
      matches.firstIndex { $0.id == match.id && $0.occurrence == match.occurrence }
    } ?? 0
    changed.formUnion(visible.keys)
    if let serverMatch {
      matchChanged?(serverMatch.totalMatches == 0 ? nil : serverMatch.activeIndex, serverMatch.totalMatches)
    } else {
      matchChanged?(selectedMatch, matches.count)
    }
    if reveal { revealMatch() } else { refresh(follow: false) }
  }

  func stepMatch(_ offset: Int) {
    if let serverMatch, serverMatch.totalMatches > 0 {
      searchServer(at: (serverMatch.activeIndex + offset + serverMatch.totalMatches) % serverMatch.totalMatches)
      return
    }
    guard let selectedMatch, !matches.isEmpty else { return }
    self.selectedMatch = (selectedMatch + offset + matches.count) % matches.count
    changed.formUnion(visible.keys)
    matchChanged?(self.selectedMatch, matches.count)
    revealMatch()
  }

  private func revealMatch() {
    guard let selectedMatch else {
      refresh(follow: false)
      return
    }
    revealDestination(matches[selectedMatch].id)
  }

  private func revealDestination(_ id: String) {
    guard let row = indices[id] else { return }
    refresh(follow: false)
    let clear = max(12, findSpace)
    let top = max(0, offsets[row] - clear)
    if offsets[row] < contentView.bounds.minY + (row == 0 ? 0 : clear) || offsets[row + 1] > contentView.bounds.maxY {
      contentView.scroll(to: NSPoint(x: 0, y: top))
      reflectScrolledClipView(contentView)
      refresh(follow: false)
    }
    if let view = visible[row] {
      view.revealSearchMatch(in: self)
      if let match = view.searchMatchFrame(in: sheet), match.minY < contentView.bounds.minY + findSpace {
        contentView.scroll(to: NSPoint(x: 0, y: max(0, match.minY - findSpace)))
        reflectScrolledClipView(contentView)
        refresh(follow: false)
      }
    }
  }

  /// The message that has the focus, or else the last answer.
  func copyFocusedMessage() { copyMessageAction?() }

  var lastAnswer: String? { items.last { $0.role == .assistant && !$0.text.isEmpty }?.text }

  var copyFocusedRowAction: (() -> Void)? { focusedMessageRow?.copyMessageAction }

  var copyMessageAction: (() -> Void)? {
    if let action = copyFocusedRowAction { return action }
    guard let text = lastAnswer else { return nil }
    let write = clipboardWriter
    return {
      let item = NSPasteboardItem()
      item.setString(text, forType: .string)
      _ = write(item)
    }
  }

  private var focusedMessageRow: MessageRow? {
    guard var view = window?.firstResponder as? NSView else { return nil }
    if let editor = view as? NSTextView, editor.isFieldEditor,
      let control = editor.delegate as? NSView { view = control }
    guard view.isDescendant(of: self) else { return nil }
    while view !== self {
      if let row = view as? MessageRow { return row }
      guard let parent = view.superview else { return nil }
      view = parent
    }
    return nil
  }

  var answers = [String: String]()
  var answer: ((String, String) -> Void)?
  private var rendering = false
  private var lastWidth: CGFloat = 0
  private var lastHeight: CGFloat = 0
  private(set) lazy var turnNavigation = TranscriptNavigation(self)
  private lazy var turnPreview = TranscriptTurnPreview(style: style)
  private var marks = [TranscriptMark]()
  private var marksAreOld = true
  private lazy var jumpToEnd: ActionButton = {
    let button = style.button("Scroll to end", "chevron.down") { [weak self] in self?.scrollToEnd() }
    button.paint(style.canvas, style.corner(Measures.jumpSize / 2), style.line)
    button.layer?.borderWidth = Measures.hairline(in: window)
    button.contentTintColor = style.muted
    return button
  }()
  private let jumpStrip = Surface()
  let edgeFade = EdgeFade()
  let topFade = {
    let fade = EdgeFade()
    fade.falling = true
    return fade
  }()
  private var findSpace: CGFloat {
    guard let conversation, conversation.finding else { return 0 }
    return Surface.findSize(in: conversation.bounds.width).height + 2 * Measures.findInset
  }
  private var turnIndices = [Int]()
  private var pending = [String: ChatMessage]()
  private var flushTask: Task<Void, Never>?
  private var fresh = Set<String>()
  private var glideDepth: CGFloat = 0
  private var glideUntil: CFTimeInterval = 0
  var glides = false
  var mounted: Int { visible.count }
  var hasWorkingHeader: Bool { runs.values.contains { !$0.finished } }
  init(_ style: Style) {
    self.style = style
    super.init(frame: .zero)
    drawsBackground = false
    hasVerticalScroller = true
    documentView = sheet
    setAccessibilityLabel("Conversation")
    contentView.postsBoundsChangedNotifications = true
    NotificationCenter.default.addObserver(
      self, selector: #selector(scrolled), name: NSView.boundsDidChangeNotification,
      object: contentView)
  }
  required init?(coder: NSCoder) { fatalError() }
  private var leftEnd = false
  private var formerTop: CGFloat = 0
  override func scrollWheel(with event: NSEvent) {
    if event.scrollingDeltaY > 0, fillsView, event.modifierFlags.isDisjoint(with: .shift) { leftEnd = true }
    super.scrollWheel(with: event)
  }
  private var atEnd: Bool { sheet.frame.height - contentView.bounds.maxY < 4 }
  var following: Bool {
    guard !leftEnd || !fillsView else { return false }
    let end = offsets.last ?? 0
    let padded = openingAnchor != nil && sheet.frame.height > max(contentSize.height, end) + 1
    return !padded && atEnd
  }
  var fillsView: Bool { (offsets.last ?? 0) > contentSize.height }
  var lastLine: CGFloat { min(offsets.last ?? 0, contentSize.height) }
  private var followResize: Bool?
  override func setFrameSize(_ newSize: NSSize) {
    if newSize != frame.size && followResize == nil { followResize = following }
    super.setFrameSize(newSize)
  }
  override func layout() {
    let follow = followResize ?? following
    followResize = nil
    super.layout()
    if lastWidth != contentSize.width || lastHeight != contentSize.height {
      if lastWidth != contentSize.width {
        if offsets.count == items.count + 1, lastWidth > 0 { changed.formUnion(visible.keys) } else { resetRows() }
      }
      lastWidth = contentSize.width
      lastHeight = contentSize.height
      if !carriedMarks.isEmpty, !items.isEmpty, contentSize.width > 100, contentSize.height > 0 {
        let marks = carriedMarks
        carriedMarks = []
        refresh(follow: false, anchor: place(marks))
      } else {
        refresh(follow: follow)
      }
      revealDestinationMessage()
    }
  }
  private func resetRows() {
    for row in visible.values { row.removeFromSuperview() }
    visible.removeAll()
    changed.removeAll()
    heights = items.map { suppress($0) ? 0 : $0.role == .tool ? ActivityRow.minimumHeight : 64 }
    hiddenAnswers.removeAll()
    ruledAnswers.removeAll()
    offsets = Array(repeating: 0, count: items.count + 1)
    turnIndices.removeAll()
    groupSizes.removeAll()
    groupTitles.removeAll()
    longGroups.removeAll()
    runs.removeAll()
    commandApprovals.removeAll()
    lastSteps.removeAll()
    summaryRows.removeAll()
    groupSymbols.removeAll()
    proofs.removeAll()
    proofAnswers.removeAll()
    proofRows.removeAll()
    indentedRows.removeAll()
    foldedRows.removeAll()
    groupRows.removeAll()
    turnByRow.removeAll()
    finalAnswers.removeAll()
    dirtyGroups.removeAll()
    for (i, row) in items.enumerated() { indexGroup(row, at: i) }
    refreshLatestAnswer()
    _ = regroup(Set(groupRows.keys))
    reindex(0)
  }
  private func indexGroup(_ row: ChatMessage, at i: Int) {
    if row.role == .user { turnIndices.append(i) }
    let turn = turnIndices.count
    turnByRow.append(turn)
    let scope = GroupScope(row, turn: turn)
    groupRows[scope, default: IndexSet()].insert(i)
    recordFinalAnswer(row, at: i)
  }
  private func reindex(_ start: Int) {
    for i in start..<items.count { offsets[i + 1] = offsets[i] + heights[i] }
  }
  var contentChanged: (() -> Void)?

  func accept(_ change: ChatUpdate) {
    marksAreOld = true
    switch change {
    case .snapshot(let rows):
      if receivedInitialSnapshot, pending.isEmpty, rows == items { return }
      let carried = carriedMarks
      let followsTail = carriesTail
      if !rows.isEmpty {
        carriesTail = false
        if contentSize.width > 100, contentSize.height > 0 { carriedMarks = [] }
      }
      let follow = followsTail || carried.isEmpty && (items.isEmpty || following)
      let marks = follow ? [] : carried.isEmpty ? readingMarks() : carried
      if !followsTail, !receivedInitialSnapshot, carried.isEmpty, openAtLastUserMessage, destinationMessage == nil {
        destinationMessage = rows.last { $0.role == .user && $0.state != .queued }?.id
        openingAnchor = destinationMessage
      }
      receivedInitialSnapshot = true
      pending.removeAll()
      for task in loading.values { task.cancel() }
      loading.removeAll()
      failures.removeAll()
      searchCache.removeAll(keepingCapacity: true)
      items = rows
      if rows.contains(where: { $0.role == .diff || $0.role == .tool }) { workspaceChanged?() }
      reportActivity()
      indices.removeAll()
      for (i, row) in rows.enumerated() { indices[row.id] = i }
      resetRows()
      placeRaces()
      if query.isEmpty { refresh(follow: follow, anchor: place(marks)) } else { indexMatches() }
      revealDestinationMessage()
      contentChanged?()
    case .remove(let id):
      searchCache[id] = nil
      pending[id] = nil
      loading.removeValue(forKey: id)?.cancel()
      failures[id] = nil
      outputStates[id] = nil
      detailOverrides[id] = nil
      questionDrafts[id] = nil
      details.remove(id)
      openProofs.remove(id)
      guard let i = indices.removeValue(forKey: id) else { return }
      let follow = following
      items.remove(at: i)
      reportActivity()
      for n in i..<items.count { indices[items[n].id] = n }
      resetRows()
      if query.isEmpty { refresh(follow: follow) } else { indexMatches() }
      contentChanged?()
    case .upsert(let row):
      if indices[row.id] == nil {
        if (row.role == .diff || row.role == .tool) && !row.activityInProgress { workspaceChanged?() }
        let index = items.count
        indices[row.id] = index
        if following { fresh.insert(row.id) }
        indexGroup(row, at: index)
        dirtyGroups.insert(GroupScope(row, turn: turnByRow[index]))
        items.append(row)
        let height: CGFloat = suppress(row) ? 0 : 60
        heights.append(height)
        offsets.append((offsets.last ?? 0) + height)
        if !raceCards.isEmpty, row.role == .user { placeRaces() }
      }
      pending[row.id] = row
      if flushTask == nil {
        flushTask = Task { [weak self] in
          do { try await Task.sleep(for: .milliseconds(8)) } catch { return }
          self?.flush()
        }
      }
    }
  }
  func flush() {
    flushTask?.cancel()
    flushTask = nil
    guard !pending.isEmpty else { return }
    marksAreOld = true
    let follow = following
    glides = follow
    var rebuild = false
    for (id, row) in pending {
      guard let i = indices[id] else { continue }
      let previous = items[i]
      let oldScope = GroupScope(previous, turn: turnByRow[i])
      let scope = GroupScope(row, turn: turnByRow[i])
      if oldScope != scope {
        groupRows[oldScope]?.remove(i)
        if groupRows[oldScope]?.isEmpty == true { groupRows[oldScope] = nil }
        groupRows[scope, default: IndexSet()].insert(i)
        dirtyGroups.insert(oldScope)
        dirtyGroups.insert(scope)
      }
      if (previous.role == .user) != (row.role == .user) { rebuild = true }
      if previous != row {
        if previous.isTranscriptWork || row.isTranscriptWork || quiet(previous) || quiet(row)
          || previous.role != row.role || row.state != previous.state || row.streaming != previous.streaming
          || row.runState != previous.runState || row.runStartedAt != previous.runStartedAt
          || row.runCompletedAt != previous.runCompletedAt || row.assistantPhase != previous.assistantPhase
          || emptyAnswer(row) != emptyAnswer(previous) || row.text.isEmpty != previous.text.isEmpty
          || row.attachments.isEmpty != previous.attachments.isEmpty {
          dirtyGroups.insert(scope)
        }
        recordFinalAnswer(row, at: i)
        loading.removeValue(forKey: id)?.cancel()
        failures[id] = nil
        if i + 1 < items.count && previous.role == .diff { changed.insert(i + 1) }
      }
      let refreshPreview = row.role == .diff && row.state == .completed && row.needsBody
        && previous.state != .completed && !previous.needsBody
      items[i] = row
      if refreshPreview { load(row) }
      if visible[i] != nil { changed.insert(i) }
    }
    if rebuild {
      resetRows()
    } else {
      refreshLatestAnswer()
      if let dirty = regroup(dirtyGroups) { reindex(dirty) }
      dirtyGroups.removeAll(keepingCapacity: true)
    }
    let changedWorkspace = pending.values.contains { ($0.role == .diff || $0.role == .tool)
      && !$0.activityInProgress }
    pending.removeAll(keepingCapacity: true)
    if changedWorkspace { workspaceChanged?() }
    reportActivity()
    if query.isEmpty { refresh(follow: follow) } else { indexMatches() }
    fresh.removeAll()
    revealDestinationMessage()
    contentChanged?()
  }
  private func reveal(_ index: Int) {
    guard foldedRows.contains(index), let run = items[index].runID else { return }
    if runs.values.contains(where: { $0.id == run && !$0.expanded }) {
      runChoices[run] = true
      regroup()
    }
    if foldedRows.contains(index), let group = groupSizes.keys.first(where: { $0 <= index && index < $0 + groupSizes[$0, default: 0] }) {
      openedGroups.formSymmetricDifference([items[group].id])
      regroup()
    }
  }

  func showStep(_ id: String) {
    guard let index = indices[id] else { return }
    reveal(index)
    if !detailIsOpen(items[index]) { toggle(id) }
    scrollToMessage(id)
  }

  func scrollToMessage(_ id: String) {
    guard let index = indices[id], offsets.indices.contains(index) else { return }
    reveal(index)
    let top = min(offsets[index], max(0, (offsets.last ?? 0) - contentSize.height))
    contentView.scroll(to: NSPoint(x: 0, y: top))
    reflectScrolledClipView(contentView)
    refresh(follow: false)
  }

  func scrollToEnd() {
    leftEnd = false
    openingAnchor = nil
    refresh(follow: true)
  }
  func scroll(_ key: TranscriptKey) {
    flush()
    switch key {
    case .home: scrollToStart()
    case .end: scrollToEnd()
    case .pageUp, .pageDown:
      let distance = max(0, contentSize.height - 36)
      let bottom = max(0, sheet.frame.height - contentSize.height)
      let top = contentView.bounds.minY + (key == .pageUp ? -distance : distance)
      if key == .pageDown, top >= bottom { scrollToEnd(); return }
      contentView.scroll(to: NSPoint(x: 0, y: max(0, top)))
      reflectScrolledClipView(contentView)
      refresh(follow: false)
    }
  }
  func scrollToStart() {
    contentView.scroll(to: .zero)
    reflectScrolledClipView(contentView)
    refresh(follow: false)
  }
  func stepTurn(_ direction: Int) {
    flush()
    let top = contentView.bounds.minY
    let target = direction < 0
      ? turnIndices.last { offsets[$0] < top - 2 }
      : turnIndices.first { offsets[$0] > top + 2 }
    guard let target else { return }
    scrollToMessage(items[target].id)
  }

  private func positionNavigation(width: CGFloat, height: CGFloat) {
    let lane = Measures.chatColumn(in: width, maximum: style.column)
    let column = lane.width
    let edge = lane.minX
    if marksAreOld {
      marks = TranscriptMark.find(in: items)
      marksAreOld = false
    }
    let crowded = width - lane.maxX < Measures.mediumChatGutter
    turnNavigation.isHidden = turnIndices.count < 2 || !fillsView || crowded
    let hidden = following || conversation?.finding == true || width < 200
    let beside = width - lane.maxX >= Measures.jumpLane
    jumpToEnd.isHidden = hidden
    jumpStrip.isHidden = hidden || beside
    jumpToEnd.layer?.borderWidth = Measures.hairline(in: window)
    if !turnNavigation.isHidden {
      if turnNavigation.superview !== self { addSubview(turnNavigation) }
      turnNavigation.place(marks, edge: width - lane.maxX, width: width, height: height)
      let top = contentView.bounds.minY, bottom = contentView.bounds.maxY
      let first = marks.firstIndex { offsets[$0.index + 1] > top } ?? marks.count
      turnNavigation.see(first..<max(first, marks.firstIndex { offsets[$0.index] >= bottom } ?? marks.count))
    }
    let size = Measures.jumpSize
    edgeFade.isHidden = following
    edgeFade.color = style.canvas
    let edgeY = height - (jumpStrip.isHidden ? 0 : size + 2 * Measures.jumpGap) - Measures.edgeFade
    put(edgeFade, edge - 4, isFlipped ? max(0, edgeY) : 0, column + 8, Measures.edgeFade)
    let above = min(Measures.topFade, max(0, contentView.bounds.minY))
    topFade.isHidden = above == 0
    topFade.color = style.canvas
    put(topFade, edge - 4, isFlipped ? 0 : height - above, column + 8, above)
    if beside {
      let y = isFlipped ? max(0, height - size - Measures.jumpMargin) : Measures.jumpMargin
      put(jumpToEnd, lane.maxX + Measures.jumpGap, y, size, size)
    } else {
      let strip = size + 2 * Measures.jumpGap
      jumpStrip.paint(style.canvas)
      put(jumpStrip, 0, isFlipped ? max(0, height - strip) : 0, width, strip)
      jumpStrip.put(jumpToEnd, (width - size) / 2, Measures.jumpGap, size, size)
    }
    if turnPreview.superview != nil { showMark(turnNavigation.isHidden ? nil : turnNavigation.active) }
  }

  /// Height at the bottom that the way back to the end takes up in a narrow chat.
  var jumpRoom: CGFloat { jumpStrip.isHidden ? 0 : jumpStrip.frame.height }

  func setTurnPreview(_ show: Bool) {
    let middle = contentView.bounds.midY
    turnNavigation.activate(show ? marks.lastIndex { $0.kind == .prompt && offsets[$0.index] <= middle } ?? 0 : nil)
  }

  func showMark(_ mark: Int?) {
    guard let mark, marks.indices.contains(mark) else { turnPreview.removeFromSuperview(); return }
    let words = markWords(mark), edge = turnNavigation.frame.minX - 8
    let width = min(320, max(1, edge - 12))
    let height = turnPreview.bind(marks[mark].kind, words.title, more: words.more, width: width)
    let middle = turnNavigation.frame.minY + turnNavigation.middle(of: mark)
    put(turnPreview, edge - width, min(max(8, middle - height / 2), max(8, contentSize.height - height - 8)), width, height)
  }

  func markWords(_ mark: Int) -> (title: String, more: String?) {
    let mark = marks[mark], item = items[mark.index]
    func line(_ text: String, _ most: Int = 400) -> String {
      String(text.prefix(most)).split(whereSeparator: \.isWhitespace).joined(separator: " ")
    }
    switch mark.kind {
    case .prompt:
      let end = items[(mark.index + 1)...].firstIndex { $0.role == .user } ?? items.count
      let heading = line(item.promptText)
      return (heading.isEmpty ? item.attachments.first?.name ?? NativeStrings.text("Message") : heading,
        items[mark.index..<end].last { $0.isAnswer && !emptyAnswer($0) }.map { line($0.text) })
    case .question:
      let asked: String? = switch item.detail {
      case .questions(let list): list.first?.text
      case .approval(let prompt, let command, _, _): command ?? prompt
      default: nil
      }
      return (NativeStrings.text("Question"), line(asked ?? item.text))
    case .error: return (NativeStrings.text("Error"), line(item.text))
    case .files:
      let start = items[..<mark.index].lastIndex { $0.role == .user } ?? 0
      var names = [String]()
      for row in items[start...mark.index] where row.role == .diff {
        let path = if case .diff(let path, _)? = row.detail { path } else { row.text }
        let name = (path as NSString).lastPathComponent
        if !names.contains(name) { names.append(name) }
      }
      return (names.count == 1 ? NativeStrings.text("1 file changed") : said("%1$@ files changed", String(names.count)),
        names.joined(separator: ", "))
    }
  }
  func answered(_ id: String, _ value: String?) {
    answers[id] = value
    invalidate(id)
  }
  func invalidate(_ id: String) {
    guard let i = indices[id] else { return }
    visible.removeValue(forKey: i)?.removeFromSuperview()
    refresh(follow: following)
  }
  @objc private func scrolled() {
    let top = contentView.bounds.minY, former = formerTop
    formerTop = top
    if followResize == nil && contentSize.width == lastWidth && contentSize.height == lastHeight {
      if !rendering {
        if top <= former - 1 { leftEnd = true } else if top > former, atEnd { leftEnd = false }
      }
      refresh(follow: false)
    }
  }
  private func index(_ y: CGFloat) -> Int {
    var lo = 0
    var hi = items.count
    while lo < hi {
      let mid = (lo + hi) / 2
      if offsets[mid + 1] <= y { lo = mid + 1 } else { hi = mid }
    }
    return lo
  }
  private func displayItem(at index: Int) -> ChatMessage {
    var item = items[index]
    if commandApprovals[index] != nil, let approval = item.resolvedCommandApproval {
      let duration = item.duration
      item = item.composerActivitySummary("Command approval", subject: approval.command)
      item.duration = duration
      item.isCommand = true
      item.detail = .tool(input: approval.command, output: nil, exitCode: nil)
    }
    if let root, !root.isEmpty {
      if item.role == .tool {
        item.text = item.text.replacingOccurrences(of: root + "/", with: "")
      }
      if case .diff(let path, let patch) = item.detail, path.hasPrefix(root + "/") {
        item.detail = .diff(path: String(path.dropFirst(root.count + 1)), patch: patch)
      }
    }
    return item
  }
  private func trailingSpace(_ item: ChatMessage) -> CGFloat {
    if item.isAnswer { return item.id == latestAnswerID ? 0 : Measures.messageGap }
    return item.role == .tool || item.role == .diff ? 0 : Measures.messageBottomGap
  }

  private func refresh(follow: Bool, anchor proposed: (index: Int, distance: CGFloat)? = nil) {
    let w = contentSize.width
    let h = contentSize.height
    guard !rendering, w > 100, h > 0 else { return }
    rendering = true
    defer { rendering = false }
    let gliding = follow && glides && Motion.runs(in: self)
    glides = false
    let formerTop = contentView.bounds.minY
    if CACurrentMediaTime() > glideUntil { glideDepth = 0 }
    let anchor = proposed?.index ?? index(contentView.bounds.minY)
    let distance = proposed?.distance ?? (contentView.bounds.minY - offsets[anchor])
    // Keep the reader's first line stable as estimates give way to measured heights.
    for _ in 0..<max(5, Int(h / 24) + 2) {
      let desiredEnd = openingAnchor.flatMap { indices[$0] }.map { offsets[$0] - 12 } ?? 0
      let end = max(desiredEnd, (offsets.last ?? 0) - h, 0)
      let top = follow ? end : min(end, max(0, offsets[anchor] + distance))
      let shift = gliding && abs(top - formerTop) < h ? top - formerTop : 0
      let first = index(max(0, top - min(h, glideDepth + max(0, shift))))
      let limit = index(top + h)
      var reuse = [MessageRow]()
      for key in visible.keys where key < first || key > limit {
        if let row = visible.removeValue(forKey: key) { reuse.append(row) }
      }
      var i = first
      var y = offsets[first]
      var dirty: Int?
      while i < items.count && y < top + h {
        if heights[i] == 0 {
          i += 1
          continue
        }
        let answerGap: CGFloat
        if items[i].isAnswer, !items[i].streaming, let next = ((i + 1)..<items.count).first(where: { heights[$0] > 0 }),
          items[next].isTranscriptWork {
          answerGap = Measures.stepParagraphGap
        } else {
          answerGap = Measures.messageGap
        }
        let row: MessageRow
        if let existing = visible[i], !changed.contains(i), existing.answerGap == answerGap {
          row = existing
        } else {
          row = visible[i] ?? reuse.popLast() ?? MessageRow()
          row.answerGap = answerGap
          changed.remove(i)
          visible[i] = row
          let item = displayItem(at: i)
          let id = item.id
          let proposal = proposedEdit(at: i)
          if let proposal, failures[proposal.id] == nil { load(proposal) }
          let open = matchingDetails.contains(id) || detailIsOpen(item)
          if open, failures[id] == nil { load(items[i]) }
          row.thread = thread
          row.openWeb = openWeb
          row.openLink = openLink
          row.remote = remote
          row.extraActions.removeAll()
          row.activityActions.removeAll()
          let footerRun = item.runID.flatMap { proofRows[$0] == i ? $0 : nil }
          let footerAnswer = footerRun.flatMap { proofAnswers[$0] }.flatMap { indices[$0] }.map { items[$0] }
          row.showsAnswerActions = item.isAnswer && !item.streaming && (item.runID == nil || footerAnswer?.id == id)
          row.proof = footerRun.flatMap { proofs[$0] }
          let proofID = footerAnswer?.id ?? id
          row.proofOpened = openProofs.contains(proofID)
          row.toggleProof = { [weak self] in
            self?.openProofs.formSymmetricDifference([proofID])
            self?.invalidate(id)
          }
          row.detailsOpened = details.contains(id)
          let finalAnswer = item.runID.map { proofAnswers[$0] == id } ?? row.showsAnswerActions
          row.toggleDetails = finalAnswer && item.id == latestAnswerID ? { [weak self] in
            self?.details.formSymmetricDifference([id])
            self?.invalidate(id)
          } : nil
          row.runHeader = runs[i]
          row.showsAnswerRule = ruledAnswers.contains(i)
          row.pictures = pictures
          row.workSummary = groupTitles[i]
          row.workSymbol = groupSymbols[i] ?? .hammer
          row.commandApproval = commandApprovals[i]
          row.lastStep = lastSteps.contains(i)
          row.summaryOnly = summaryRows.contains(i)
          row.toggleRun = { [weak self] run in self?.toggleRun(run) }
          if open && (item.isCommand == true || item.role == .diff || item.computerStep != nil), outputStates[id] == nil {
            let state = TranscriptOutputState()
            let command = item.activityTitle.subject ?? ""
            state.allLines = chatDetail == .everything && item.role == .diff
            state.showsDetails = item.workFailed
            state.showCommand = item.computerStep != nil || command.count > 90 || command.contains(where: \.isNewline)
            outputStates[id] = state
          }
          row.outputState = outputStates[id]
          row.resizeOutput = { [weak self] in self?.invalidate(id) }
          row.savePlanBlock = conversation?.workspaceWriteBlock
          row.savePlan = conversation?.server is RemoteServer
            ? { [weak self] path, markdown in self?.savePlan(path: path, markdown: markdown) } : nil
          row.codeWrapState = codeWrap
          row.clipboardWriter = clipboardWriter
          row.terminalTranscript = terminalView
          row.openDiff = { [weak self] path in
            self?.conversation?.workspace?.openDiff(run: item.runID, path: path)
          }
          row.openStep = { [weak self] step in self?.showStep(step) }
          if case .questions = item.detail, questionDrafts[id] == nil {
            questionDrafts[id] = TranscriptQuestionDraft()
          }
          if let draft = questionDrafts[id] {
            let s = style
            row.questionCard = { [weak self] list, width in
              let remote = self?.conversation?.server is RemoteServer
              return TranscriptQuestionCard(list, state: draft, style: s, width: width, submit: {
                [weak self] answers in self?.submitQuestion(item, answers: answers, files: draft.files)
              }, dismiss: remote && list.allSatisfy({ $0.required == false }) ? { [weak self] in
                self?.dismissQuestion(item)
              } : nil, attach: remote ? { [weak self] question in
                self?.attachToQuestion(question, draft: draft, row: item)
              } : nil, refresh: { [weak self] in self?.invalidate(id) })
            }
          } else {
            row.questionCard = nil
          }
          row.runCode = conversation?.server is RemoteServer
            ? { [weak self] command in self?.runSnippet(command) } : nil
          row.openFileLink = { [weak self] file in
            self?.conversation?.workspace?.inspectFiles(path: file.workspaceRelative(to: self?.root), line: file.line)
          }
          row.fileLinkActions = { [weak self] file in
            guard let self, let workspace = conversation?.workspace else { return nil }
            let relative = file.workspaceRelative(to: root)
            let changed = conversation?.checkoutStatus?.workingTree.files.contains { $0.path == relative } == true
            return workspace.transcriptFileMenu(file, root: root, changed: changed, run: item.runID)
          }
          let menu = NSMenu()
          if item.role == .user || item.role == .assistant {
            menu.chatAction("Copy Message") { [weak row] in row?.copyMessage() }
          }
          if let answer = footerAnswer ?? (row.showsAnswerActions ? item : nil), !answer.text.isEmpty {
            let speaking = speech.message == answer.id
            let speechTitle = speaking ? speech.paused ? "Resume reading" : "Pause reading" : "Read aloud"
            row.extraActions.append((speechTitle, speaking ? "pause" : "speaker.wave.2", { [weak self] in
              self?.speech.read(answer.id, text: answer.text)
            }))
            if speaking {
              row.extraActions.append(("Stop reading", "stop", { [weak self] in self?.speech.stop() }))
            }
            if answer.runID != nil, conversation?.server is RemoteServer {
              row.extraActions.append((copying ? NativeStrings.text("Copying chat…") : "Fork from this response", "arrow.triangle.branch", { [weak self] in
                self?.forkResponse(answer)
              }))
            }
            row.extraActions.append(("Reply to this response", "arrowshape.turn.up.left", { [weak self] in
              self?.replyToResponse(answer)
            }))
          }
          if let url = TranscriptRecovery.verificationURL(item.verificationURL) {
            row.activityActions.append(("Verify Google account", "arrow.up.right", {
              Outside.open(url)
            }))
          }
          if item.runID != nil && item.retryPreparation == true {
            row.activityActions.append(("Retry", "arrow.clockwise", { [weak self] in self?.retryActivity(item, local: false) }))
            if item.retryPreparation == true, item.localBaseRef != nil {
              row.activityActions.append(("Use the copy on this computer", "internaldrive", { [weak self] in
                self?.retryActivity(item, local: true)
              }))
            }
          }
          if let target = item.targetChatID {
            let title = item.activityVerb == "Subagent" ? "Open subagent" : "Open chat"
            row.activityActions.append((title, "arrow.up.right", { [weak self] in
              self?.conversation?.workspace?.openSideThread(target)
            }))
          }
          if item.role == .user, item.state != .queued, conversation?.savedPrompts != nil,
            !item.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            let text = item.text
            let save = { [weak self] in _ = self?.conversation?.savePrompt(text) }
            menu.chatAction(NativeStrings.text("Save as prompt")) { save() }
            row.extraActions.append((NativeStrings.text("Save as prompt"), "text.badge.plus", save))
          }
          if item.role == .user, item.state != .queued, let rewind {
            let source = item
            if let edit {
              menu.chatAction(NativeStrings.text("Edit and send again")) { edit(source) }
              row.extraActions.append((NativeStrings.text("Edit and send again"), "pencil", { edit(source) }))
            }
            menu.chatAction("Undo from here…") { rewind(source) }
            row.extraActions.append(("Undo from here…", "arrow.uturn.backward", { rewind(source) }))
          }
          if item.role == .user, let task = item.automationID {
            row.extraActions.append(("Open automation", "calendar.badge.clock", { [weak self] in
              self?.openAutomation(task)
            }))
          }
          row.menu = menu.items.isEmpty ? nil : menu
          let current = serverMatch?.match.map { (id: $0.entryId, occurrence: $0.occurrence) }
            ?? selectedMatch.map { matches[$0] }
          row.searchQuery = query
          row.selectedOccurrence = current?.id == id ? current?.occurrence : nil
          let before = (0..<i).last { heights[$0] > 0 }
          let previousItem = before.map { items[$0] }
          let previous = previousItem?.role
          let startsSteps = item.isTranscriptWork && previous == .assistant && previousItem?.isTranscriptWork == false
          let gap: CGFloat =
            before == nil ? max(Measures.conversationTopGap, findSpace)
            : previous == .user ? 0
            : item.role == .user ? Measures.messageGap - (before.map { trailingSpace(items[$0]) } ?? 0)
            : item.proposedPlan == true ? Measures.blockGap
            : item.isAnswer && previous != .assistant ? Measures.answerRuleGap
            : startsSteps && previousItem?.isAnswer == true ? (previousItem?.streaming == true ? Measures.stepParagraphGap : 0)
            : startsSteps ? Measures.stepParagraphGap - Measures.messageBottomGap
            : 0
          let bound = row.bind(
            item, width: w, style: style, open: open, answer: answers[id],
            agent: agent, agentLogo: agentLogo, root: root, proposal: proposal,
            groupCount: groupSizes[i], showGroup: groupIsOpen(i),
            insideGroup: indentedRows.contains(i),
            toggleGroup: { [weak self] in self?.toggleGroup(id) },
            failure: failures[proposal?.id ?? id],
            toggle: { [weak self] in self?.toggle(id) },
            respond: { [weak self] value in self?.answer?(id, value) }, topGap: gap,
            approvalsEnabled: approvalsEnabled)
          let own = editing?.message.id == items[i].id ? editing.map { row.place($0, width: w, top: gap, style: style) } : nil
          let withRaces = bound + row.place((racesByRow[items[i].id] ?? []).compactMap { raceCards[$0] },
            below: bound, width: w, style: style)
          let height = own ?? (footerRun != nil && !row.showsAnswerActions
            ? row.appendTurnEnd(footerAnswer, below: withRaces, width: w, style: style, root: root) : withRaces)
          if height != heights[i] {
            heights[i] = height
            dirty = dirty ?? i
          }
        }
        sheet.put(row, 0, y, w, heights[i])
        if fresh.remove(items[i].id) != nil { Motion.fadeIn(row) }
        y += heights[i]
        i += 1
      }
      for row in reuse { row.removeFromSuperview() }
      changed.removeAll(keepingCapacity: true)
      for key in visible.keys where key < first || key >= i {
        visible.removeValue(forKey: key)?.removeFromSuperview()
      }
      if let dirty {
        reindex(dirty)
        continue
      }
      sheet.setFrameSize(NSSize(width: w, height: h + end))
      if abs(contentView.bounds.minY - top) > 0.1 {
        contentView.scroll(to: NSPoint(x: 0, y: top))
        reflectScrolledClipView(contentView)
      }
      if abs(shift) > 0.5, let layer = sheet.layer {
        Motion.slide(layer, by: CGPoint(x: 0, y: shift))
        glideDepth = min(h, glideDepth + max(0, shift))
        glideUntil = CACurrentMediaTime() + Motion.layoutDuration
      }
      positionNavigation(width: w, height: h)
      break
    }
  }
}

final class EdgeFade: NSView {
  var falling = false
  var color = NSColor.clear { didSet { if color != oldValue { needsDisplay = true } } }
  override var isFlipped: Bool { true }
  override func hitTest(_ point: NSPoint) -> NSView? { nil }
  override func draw(_ dirtyRect: NSRect) {
    // A system gradient adds noise that differs with each drawing, so the same frame never looks the same twice.
    let step = convertFromBacking(NSSize(width: 1, height: 1)).height
    for y in stride(from: 0, to: bounds.maxY, by: step) {
      let part = (y + step / 2) / bounds.maxY
      color.withAlphaComponent(color.alphaComponent * (falling ? 1 - part : part)).setFill()
      NSRect(x: 0, y: y, width: bounds.width, height: step).fill(using: .sourceOver)
    }
  }
}
