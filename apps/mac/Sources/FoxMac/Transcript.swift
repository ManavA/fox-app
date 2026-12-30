import AppKit
import FoxKit

final class Transcript: OverlayScroll {
  var thread: String?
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
      invalidate(id)
    }
  }
  func toggle(_ id: String) {
    guard let i = indices[id] else { return }
    expanded.formSymmetricDifference([id])
    if expanded.contains(id) { load(items[i]) }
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
  private var groupSizes = [Int: Int]()
  private var indentedRows = Set<Int>()
  #if !FOX_STORE
    var rewind: ((ChatMessage) -> Void)?
    private(set) var showToolDetails = false
    func setToolDetails(_ enabled: Bool) {
      showToolDetails = enabled
      for i in items.indices where items[i].role == .tool || items[i].role == .diff {
        if enabled { expanded.insert(items[i].id) } else { expanded.remove(items[i].id) }
        changed.insert(i)
      }
      if enabled {
        openedGroups.formUnion(groupSizes.keys.map { items[$0].id })
      } else {
        openedGroups.removeAll()
      }
      regroup()
      refresh(follow: following)
    }
  #endif
  private var openedGroups = Set<String>()
  private func quiet(_ item: ChatMessage) -> Bool {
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
      for j in i..<(i + count) where heights[j] == 0 { heights[j] = ActivityRow.minimumHeight }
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
      if openedGroups.contains(items[i].id) {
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
    }
  }
  private func resetRows() {
    for row in visible.values { row.removeFromSuperview() }
    visible.removeAll()
    changed.removeAll()
    heights = items.map { $0.role == .tool ? ActivityRow.minimumHeight : 64 }
    offsets = Array(repeating: 0, count: items.count + 1)
    groupSizes.removeAll()
    indentedRows.removeAll()
    regroup()
  }
  private func reindex(_ start: Int) {
    for i in start..<items.count { offsets[i + 1] = offsets[i] + heights[i] }
  }
  func accept(_ change: ChatUpdate) {
    switch change {
    case .snapshot(let rows):
      let follow = items.isEmpty || following
      pending.removeAll()
      for task in loading.values { task.cancel() }
      loading.removeAll()
      failures.removeAll()
      items = rows
      reportActivity()
      indices.removeAll()
      for (i, row) in rows.enumerated() { indices[row.id] = i }
      resetRows()
      refresh(follow: follow)
    case .remove(let id):
      pending[id] = nil
      loading.removeValue(forKey: id)?.cancel()
      failures[id] = nil
      guard let i = indices.removeValue(forKey: id) else { return }
      let follow = following
      items.remove(at: i)
      reportActivity()
      for n in i..<items.count { indices[items[n].id] = n }
      resetRows()
      refresh(follow: follow)
    case .upsert(let row):
      if indices[row.id] == nil {
        if quiet(row) { groupingChanged = true }
        indices[row.id] = items.count
        items.append(row)
        heights.append(60)
        offsets.append((offsets.last ?? 0) + 60)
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
    let follow = following
    for (id, row) in pending {
      guard let i = indices[id] else { continue }
      if quiet(row) != quiet(items[i]) { groupingChanged = true }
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
    if groupingChanged {
      regroup()
      groupingChanged = false
    }
    pending.removeAll(keepingCapacity: true)
    reportActivity()
    refresh(follow: follow)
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
          var item = items[i]
          if let root, !root.isEmpty {
            if item.role == .tool {
              item.text = item.text.replacingOccurrences(of: root + "/", with: "")
            }
            if case .diff(let path, let patch) = item.detail, path.hasPrefix(root + "/") {
              item.detail = .diff(path: String(path.dropFirst(root.count + 1)), patch: patch)
            }
          }
          let id = item.id
          let proposal = proposedEdit(at: i)
          if let proposal, failures[proposal.id] == nil { load(proposal) }
          if expanded.contains(id), failures[id] == nil { load(items[i]) }
          row.thread = thread
          row.openWeb = openWeb
          row.remote = remote
          #if !FOX_STORE
            row.menu = nil
            if item.role == .user, item.state != .queued, let rewind {
              let source = item
              let menu = NSMenu()
              menu.chatAction("Edit from here…") { rewind(source) }
              row.menu = menu
            }
          #endif
          let previous = i > 0 ? items[i - 1].role : nil
          let gap: CGFloat =
            i == 0
            ? 12
            : item.role == .user ? 12 : item.role == .assistant && previous != .assistant ? 16 : 0
          let height = row.bind(
            item, width: w, style: style, open: expanded.contains(id), answer: answers[id],
            agent: agent, agentLogo: agentLogo, root: root, proposal: proposal,
            groupCount: groupSizes[i], showGroup: openedGroups.contains(id),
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
