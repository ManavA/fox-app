import AppKit
import FoxKit

/// Steps from change to change, and the header that stays while the lines of its file scroll.
extension ChangesInlineDiff {
  /// The first item of every run of changed lines, and the header of a file that is not read yet.
  var changeStarts: [Int] {
    var starts = [Int](), inside = false
    for (index, item) in items.enumerated() {
      switch item {
      case .code(let text, let row):
        let changed = text.isChanged(row)
        if changed, !inside { starts.append(index) }
        inside = changed
      case .header(let file):
        inside = false
        if patches[file.path] == nil, !collapsed.contains(file.path) { starts.append(index) }
      case .comment, .sent, .editor, .note: break
      default: inside = false
      }
    }
    return starts
  }

  @discardableResult func moveChange(_ step: Int) -> Bool {
    let starts = changeStarts
    guard !starts.isEmpty else { return false }
    let view = scroll.contentView.bounds
    let next: Int?
    if let current = changeAt, starts.contains(current), itemTop(current) >= view.minY, itemTop(current) < view.maxY {
      next = step > 0 ? starts.first { $0 > current } : starts.last { $0 < current }
    } else {
      next = step > 0 ? starts.first { itemTop($0) >= view.minY + 32 } : starts.last { itemTop($0) < view.minY + 32 }
    }
    guard let next else { return false }
    changeAt = next
    markCells()
    showItem(next)
    if case .code(let text, let row) = items[next], let line = text.line(row, old: false) ?? text.line(row, old: true) {
      NSAccessibility.post(element: self, notification: .announcementRequested,
        userInfo: [.announcement: (text.path as NSString).lastPathComponent + ", \(line.new ?? line.old ?? 0): " + line.text])
    }
    return true
  }

  /// The lines of the change that the keys went to last.
  func isCurrentChange(_ path: String, _ line: Line?) -> Bool {
    guard let line, line.kind != " ", let changeAt, items.indices.contains(changeAt),
      case .code(let text, let first) = items[changeAt], text.path == path else { return false }
    return text.run(from: first).contains { text.rows[$0].old?.position == line.position || text.rows[$0].new?.position == line.position }
  }

  func firstChange(in path: String) -> Int? {
    rowsOf(path)?.rows.lazy.compactMap { row in
      [row.new, row.old].compactMap { $0 }.first { $0.kind != " " }.map { $0.new ?? $0.old ?? 1 }
    }.first
  }

  /// The file at a point of the window, and its line where there is one.
  func place(at point: NSPoint) -> (path: String, line: Int?)? {
    let spot = scroll.convert(point, from: nil)
    guard !items.isEmpty, scroll.bounds.contains(spot) else { return nil }
    if let pinned = pinnedPath, spot.y < 32 { return (pinned, firstChange(in: pinned)) }
    let inside = doc.convert(point, from: nil)
    guard inside.y >= 0, inside.y < doc.bounds.height else { return nil }
    let index = rowIndex(at: inside.y)
    var line: Int?
    if case .code(let text, let row) = items[index] {
      let old = split && inside.x < doc.bounds.width / 2
      line = (text.line(row, old: old) ?? text.line(row, old: !old)).flatMap { $0.new ?? text.nearestNew(row) }
    }
    for item in items[...index].reversed() {
      if case .header(let file) = item { return (file.path, line ?? firstChange(in: file.path)) }
    }
    return nil
  }
}

extension DiffFileRows {
  func isChanged(_ row: Int) -> Bool { rows[row].old.map { $0.kind != " " } == true || rows[row].new.map { $0.kind != " " } == true }

  func run(from first: Int) -> Range<Int> {
    var end = first
    while end < rows.count, isChanged(end) { end += 1 }
    return first..<max(end, first)
  }

  /// A removed line has no place in the file, so the next line that is there stands for it.
  func nearestNew(_ row: Int) -> Int? {
    rows[row...].lazy.compactMap { $0.new?.new }.first ?? rows[..<row].last { $0.new?.new != nil }?.new?.new
  }
}
