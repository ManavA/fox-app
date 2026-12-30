import AppKit
import FoxKit

final class Transcript: OverlayScroll {
  var thread: String?
  var openLink: ((ChatLink, Bool) -> Void)?
  var openWeb: (() -> Void)?
  weak var remote: (any ProjectReader)?
  var root: String?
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
  var activity: ((String?) -> Void)?
  private var lastCommand: String?
  private func reportActivity() {
    let command = items.suffix(32).last { $0.isCommand == true && $0.state == .running }
    let input: String?
    if case .tool(let text, _, _) = command?.detail { input = text } else { input = nil }
    if input != lastCommand {
      lastCommand = input
      activity?(input)
    }
  }
  func approveVisible(_ index: Int) -> Bool {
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
        items[i] = result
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
  func toggle(_ id: String) {
    guard let i = indices[id] else { return }
    expanded.formSymmetricDifference([id])
    if detailIsOpen(items[i]) { load(items[i]) }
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
  let style: Style
  private(set) var items = [ChatMessage]()
  private var indices = [String: Int]()
  private var heights = [CGFloat]()
  private var offsets: [CGFloat] = [0]
  private var visible = [Int: MessageRow]()
  private var changed = Set<Int>()
  private var expanded = Set<String>()
  private var chatDetail = ChatDetail.normal
  private var toolCallVisibility = ToolCallVisibility.showAll
  private var hiddenAnswers = Set<Int>()

  func setChatDetail(_ detail: ChatDetail) {
    guard chatDetail != detail else { return }
    chatDetail = detail
    expanded.removeAll()
    openedGroups.removeAll()
    #if !FOX_STORE
      showToolDetails = false
    #endif
    let follow = following
    resetRows()
    refresh(follow: follow)
  }

  func detailIsOpen(_ item: ChatMessage) -> Bool {
    let opensByDefault = chatDetail == .everything && (item.role == .tool || item.role == .diff)
    return opensByDefault != expanded.contains(item.id)
  }

  func setToolCallVisibility(_ value: ToolCallVisibility) {
    guard toolCallVisibility != value else { return }
    let follow = following
    toolCallVisibility = value
    resetRows()
    if query.isEmpty { refresh(follow: follow) } else { indexMatches() }
  }

  var effectiveToolCallVisibility: ToolCallVisibility {
    !query.isEmpty && toolCallVisibility == .zen ? .hideAll : toolCallVisibility
  }

  func hidesTool(_ item: ChatMessage) -> Bool {
    effectiveToolCallVisibility.hidesWork(item)
  }

  private func updateZenAnswers() {
    var latestByRun = [String: Int]()
    var hidden = Set<Int>()
    var turn = 0
    if effectiveToolCallVisibility == .zen {
      for (index, row) in items.enumerated() {
        if row.role == .user { turn += 1 }
        guard row.role == .assistant else { continue }
        let key = row.runID ?? "turn-" + String(turn)
        if let previous = latestByRun.updateValue(index, forKey: key) { hidden.insert(previous) }
        if row.streaming { hidden.insert(index) }
      }
    }
    for index in hiddenAnswers.subtracting(hidden) where items.indices.contains(index) {
      heights[index] = 64
    }
    for index in hidden {
      heights[index] = 0
      visible.removeValue(forKey: index)?.removeFromSuperview()
    }
    hiddenAnswers = hidden
  }

  func groupIsOpen(_ index: Int) -> Bool {
    guard let count = groupSizes[index] else { return false }
    let id = items[index].id
    return (chatDetail.opensGroup(stepCount: count) != openedGroups.contains(id))
      || matchingGroups.contains(id)
  }
  private var groupSizes = [Int: Int]()
  private var indentedRows = Set<Int>()
  #if !FOX_STORE
    var rewind: ((ChatMessage) -> Void)?
    private(set) var showToolDetails = false
    func setToolDetails(_ enabled: Bool) {
      showToolDetails = enabled
      for i in items.indices where items[i].role == .tool || items[i].role == .diff {
        if enabled != (chatDetail == .everything) {
          expanded.insert(items[i].id)
        } else { expanded.remove(items[i].id) }
        changed.insert(i)
      }
      openedGroups = Set(groupSizes.compactMap { index, count in
        enabled != chatDetail.opensGroup(stepCount: count) ? items[index].id : nil
      })
      regroup()
      refresh(follow: following)
    }
  #endif
  var compactToolSteps = true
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
  private func regroup() {
    for (i, count) in groupSizes {
      for j in i..<(i + count) where heights[j] == 0 && !hidesTool(items[j]) {
        heights[j] = ActivityRow.minimumHeight
      }
      changed.insert(i)
    }
    changed.formUnion(indentedRows)
    indentedRows.removeAll(keepingCapacity: true)
    groupSizes.removeAll(keepingCapacity: true)
    var cursor = 0
    while cursor < items.count {
      let i = cursor
      cursor += 1
      guard quiet(items[i]) else { continue }
      while cursor < items.count && items[cursor].runID == items[i].runID && quiet(items[cursor]) {
        cursor += 1
      }
      guard cursor > i + 1 else { continue }
      groupSizes[i] = cursor - i
      changed.insert(i)
      if groupIsOpen(i) {
        let range = i..<cursor
        indentedRows.formUnion(range)
        changed.formUnion(range)
      } else {
        for j in (i + 1)..<cursor {
          heights[j] = 0
          visible.removeValue(forKey: j)?.removeFromSuperview()
        }
      }
    }
    reindex(0)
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
  private var destinationMessage: String?
  var openAtLastUserMessage = false
  private var receivedInitialSnapshot = false
  var matchChanged: ((Int?, Int) -> Void)?

  func revealMessage(_ id: String) {
    destinationMessage = id
    flush()
    revealDestinationMessage()
  }

  private func revealDestinationMessage() {
    guard let id = destinationMessage, let row = indices[id], contentSize.height > 0 else { return }
    destinationMessage = nil
    contentView.scroll(to: NSPoint(x: 0, y: max(0, offsets[row] - 12)))
    reflectScrolledClipView(contentView)
    refresh(follow: false)
  }

  func find(_ text: String) {
    flush()
    let term = String(text.trimmingCharacters(in: .whitespacesAndNewlines).prefix(200))
    let changedQuery = term != query
    let previousVisibility = effectiveToolCallVisibility
    query = term
    if changedQuery { selectedMatch = nil }
    if previousVisibility != effectiveToolCallVisibility { resetRows() }
    indexMatches(reveal: changedQuery)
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
          if item.role == .tool || item.role == .diff || item.text.hasPrefix("<think>") {
            details.insert(item.id)
          }
          matches.append(contentsOf: (0..<count).map { (item.id, $0) })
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
    matchChanged?(selectedMatch, matches.count)
    if reveal { revealMatch() } else { refresh(follow: false) }
  }

  func stepMatch(_ offset: Int) {
    guard let selectedMatch, !matches.isEmpty else { return }
    self.selectedMatch = (selectedMatch + offset + matches.count) % matches.count
    changed.formUnion(visible.keys)
    matchChanged?(self.selectedMatch, matches.count)
    revealMatch()
  }

  private func revealMatch() {
    guard let selectedMatch, let row = indices[matches[selectedMatch].id] else {
      refresh(follow: false)
      return
    }
    refresh(follow: false)
    let top = max(0, offsets[row] - 12)
    if offsets[row] < contentView.bounds.minY || offsets[row + 1] > contentView.bounds.maxY {
      contentView.scroll(to: NSPoint(x: 0, y: top))
      reflectScrolledClipView(contentView)
      refresh(follow: false)
    }
    if let view = visible[row] {
      view.revealSearchMatch(in: self)
    }
  }

  func copyFocusedMessage() {
    guard var view = window?.firstResponder as? NSView else { return }
    if let editor = view as? NSTextView, editor.isFieldEditor,
      let control = editor.delegate as? NSView { view = control }
    while view !== self {
      if let row = view as? MessageRow { row.copyMessage(); return }
      guard let parent = view.superview else { return }
      view = parent
    }
  }

  var answers = [String: String]()
  var answer: ((String, String) -> Void)?
  private var rendering = false
  private var lastWidth: CGFloat = 0
  private var lastHeight: CGFloat = 0
  private var groupingChanged = false
  private var pending = [String: ChatMessage]()
  private var flushTask: Task<Void, Never>?
  var mounted: Int { visible.count }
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
  var following: Bool { sheet.frame.height - contentView.bounds.maxY < 4 }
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
      if lastWidth != contentSize.width { resetRows() }
      lastWidth = contentSize.width
      lastHeight = contentSize.height
      refresh(follow: follow)
      revealDestinationMessage()
    }
  }
  private func resetRows() {
    for row in visible.values { row.removeFromSuperview() }
    visible.removeAll()
    changed.removeAll()
    heights = items.map { hidesTool($0) ? 0 : $0.role == .tool ? ActivityRow.minimumHeight : 64 }
    hiddenAnswers.removeAll()
    updateZenAnswers()
    offsets = Array(repeating: 0, count: items.count + 1)
    groupSizes.removeAll()
    indentedRows.removeAll()
    regroup()
  }
  private func reindex(_ start: Int) {
    for i in start..<items.count { offsets[i + 1] = offsets[i] + heights[i] }
  }
  var contentChanged: (() -> Void)?

  func accept(_ change: ChatUpdate) {
    switch change {
    case .snapshot(let rows):
      let follow = items.isEmpty || following
      if !receivedInitialSnapshot, openAtLastUserMessage, destinationMessage == nil {
        destinationMessage = rows.last { $0.role == .user && $0.state != .queued }?.id
      }
      receivedInitialSnapshot = true
      pending.removeAll()
      for task in loading.values { task.cancel() }
      loading.removeAll()
      failures.removeAll()
      searchCache.removeAll(keepingCapacity: true)
      items = rows
      reportActivity()
      indices.removeAll()
      for (i, row) in rows.enumerated() { indices[row.id] = i }
      resetRows()
      if query.isEmpty { refresh(follow: follow) } else { indexMatches() }
      revealDestinationMessage()
      contentChanged?()
    case .remove(let id):
      searchCache[id] = nil
      pending[id] = nil
      loading.removeValue(forKey: id)?.cancel()
      failures[id] = nil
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
        if quiet(row) { groupingChanged = true }
        indices[row.id] = items.count
        items.append(row)
        let height: CGFloat = hidesTool(row) ? 0 : 60
        heights.append(height)
        offsets.append((offsets.last ?? 0) + height)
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
    let follow = following
    for (id, row) in pending {
      guard let i = indices[id] else { continue }
      if quiet(row) != quiet(items[i]) { groupingChanged = true }
      if hidesTool(row) != hidesTool(items[i]) {
        heights[i] = hidesTool(row) ? 0 : 60
        visible.removeValue(forKey: i)?.removeFromSuperview()
        groupingChanged = true
      }
      if row != items[i] {
        loading.removeValue(forKey: id)?.cancel()
        failures[id] = nil
        if i + 1 < items.count && items[i].role == .diff { changed.insert(i + 1) }
      }
      let refreshPreview =
        row.role == .diff && row.state == .completed && row.needsBody
        && items[i].state != .completed && !items[i].needsBody
      items[i] = row
      if refreshPreview { load(row) }
      if visible[i] != nil { changed.insert(i) }
    }
    if effectiveToolCallVisibility == .zen {
      updateZenAnswers()
      groupingChanged = true
    }
    if groupingChanged {
      regroup()
      groupingChanged = false
    }
    pending.removeAll(keepingCapacity: true)
    reportActivity()
    if query.isEmpty { refresh(follow: follow) } else { indexMatches() }
    revealDestinationMessage()
    contentChanged?()
  }
  func scrollToMessage(_ id: String) {
    guard let index = indices[id], offsets.indices.contains(index) else { return }
    let top = min(offsets[index], max(0, (offsets.last ?? 0) - contentSize.height))
    contentView.scroll(to: NSPoint(x: 0, y: top))
    reflectScrolledClipView(contentView)
    refresh(follow: false)
  }

  func scrollToEnd() {
    refresh(follow: true)
  }
  func scrollToStart() {
    contentView.scroll(to: .zero)
    reflectScrolledClipView(contentView)
  }
  func answered(_ id: String, _ value: String?) {
    answers[id] = value
    invalidate(id)
  }
  private func invalidate(_ id: String) {
    guard let i = indices[id] else { return }
    visible.removeValue(forKey: i)?.removeFromSuperview()
    refresh(follow: following)
  }
  @objc private func scrolled() {
    if followResize == nil && contentSize.width == lastWidth && contentSize.height == lastHeight {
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
  private func refresh(follow: Bool) {
    let w = contentSize.width
    let h = contentSize.height
    guard !rendering, w > 100, h > 0 else { return }
    rendering = true
    defer { rendering = false }
    let anchor = index(contentView.bounds.minY)
    let distance = contentView.bounds.minY - offsets[anchor]
    // Keep the reader's first line stable as estimates give way to measured heights.
    for _ in 0..<max(5, Int(h / 24) + 2) {
      let end = max(0, (offsets.last ?? 0) - h)
      let top = follow ? end : min(end, max(0, offsets[anchor] + distance))
      let first = index(top)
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
        let row: MessageRow
        if let existing = visible[i], !changed.contains(i) {
          row = existing
        } else {
          row = visible[i] ?? reuse.popLast() ?? MessageRow()
          changed.remove(i)
          visible[i] = row
          let item = displayItem(at: i)
          let id = item.id
          let proposal = proposedEdit(at: i)
          if let proposal, failures[proposal.id] == nil { load(proposal) }
          let open = detailIsOpen(item) || matchingDetails.contains(id)
          if open, failures[id] == nil { load(items[i]) }
          row.thread = thread
          row.openWeb = openWeb
          row.openLink = openLink
          row.remote = remote
          let menu = NSMenu()
          if item.role == .user || item.role == .assistant {
            menu.chatAction("Copy Message") { [weak row] in row?.copyMessage() }
          }
          #if !FOX_STORE
            if item.role == .user, item.state != .queued, let rewind {
              let source = item
              menu.chatAction("Edit from here…") { rewind(source) }
            }
          #endif
          row.menu = menu.items.isEmpty ? nil : menu
          let current = selectedMatch.map { matches[$0] }
          row.searchQuery = query
          row.selectedOccurrence = current?.id == id ? current?.occurrence : nil
          let previous = i > 0 ? items[i - 1].role : nil
          let gap: CGFloat =
            i == 0
            ? 12
            : item.role == .user ? 12 : item.role == .assistant && previous != .assistant ? 16 : 0
          let height = row.bind(
            item, width: w, style: style, open: open, answer: answers[id],
            agent: agent, agentLogo: agentLogo, root: root, proposal: proposal,
            groupCount: groupSizes[i], showGroup: groupIsOpen(i),
            insideGroup: indentedRows.contains(i),
            toggleGroup: { [weak self] in self?.toggleGroup(id) },
            failure: failures[proposal?.id ?? id],
            toggle: { [weak self] in self?.toggle(id) },
            respond: { [weak self] value in self?.answer?(id, value) }, topGap: gap)
          if height != heights[i] {
            heights[i] = height
            dirty = dirty ?? i
          }
        }
        sheet.put(row, 0, y, w, heights[i])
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
      sheet.setFrameSize(NSSize(width: w, height: max(h, offsets.last ?? 0)))
      if abs(contentView.bounds.minY - top) > 0.1 {
        contentView.scroll(to: NSPoint(x: 0, y: top))
        reflectScrolledClipView(contentView)
      }
      break
    }
  }
}
