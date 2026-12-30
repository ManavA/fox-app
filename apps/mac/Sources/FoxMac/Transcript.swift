import AppKit
import FoxKit

final class Transcript: NSScrollView {
  var root: String?
  let sheet = Surface()
  let style: Style
  private(set) var items = [ChatMessage]()
  private var indices = [String: Int]()
  private var heights = [CGFloat]()
  private var offsets: [CGFloat] = [0]
  private var visible = [Int: MessageRow]()
  private var changed = Set<Int>()
  private var expanded = Set<String>()
  var answers = [String: String]()
  var answer: ((String, String) -> Void)?
  private var rendering = false
  private var lastWidth: CGFloat = 0
  private var lastHeight: CGFloat = 0
  private var pending = [String: ChatMessage]()
  private var flushTask: Task<Void, Never>?
  var mounted: Int { visible.count }
  init(_ style: Style) {
    self.style = style
    super.init(frame: .zero)
    drawsBackground = false
    hasVerticalScroller = true
    scrollerStyle = .overlay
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
    heights = items.map { $0.role == .tool ? 36 : 64 }
    offsets = Array(repeating: 0, count: items.count + 1)
    reindex(0)
  }
  private func reindex(_ start: Int) {
    for i in start..<items.count { offsets[i + 1] = offsets[i] + heights[i] }
  }
  func accept(_ change: ChatUpdate) {
    switch change {
    case .snapshot(let rows):
      let follow = items.isEmpty || following
      pending.removeAll()
      items = rows
      indices.removeAll()
      for (i, row) in rows.enumerated() { indices[row.id] = i }
      resetRows()
      refresh(follow: follow)
    case .remove(let id):
      pending[id] = nil
      guard let i = indices.removeValue(forKey: id) else { return }
      let follow = following
      items.remove(at: i)
      for n in i..<items.count { indices[items[n].id] = n }
      resetRows()
      refresh(follow: follow)
    case .upsert(let row):
      if indices[row.id] == nil {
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
      items[i] = row
      if visible[i] != nil { changed.insert(i) }
    }
    pending.removeAll(keepingCapacity: true)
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
          let height = row.bind(
            item, width: w, style: style, open: expanded.contains(id), answer: answers[id],
            toggle: { [weak self] in
              self?.expanded.formSymmetricDifference([id])
              self?.invalidate(id)
            }, respond: { [weak self] value in self?.answer?(id, value) })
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
