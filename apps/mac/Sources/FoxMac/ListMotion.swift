import AppKit

@MainActor struct ListFlight {
  private let rows: [String: (frame: CGRect, cell: NSView, running: [String: CAAnimation])]
  private let order: [String]

  init?(_ list: SourceList) {
    guard Motion.runs(in: list), !list.entries.isEmpty else { return nil }
    order = list.entries.motionKeys
    let visible = list.table.rows(in: list.table.visibleRect)
    guard visible.length > 0 else { return nil }
    var rows = [String: (CGRect, NSView, [String: CAAnimation])]()
    for row in visible.location..<NSMaxRange(visible) where order.indices.contains(row) {
      guard let cell = list.table.view(atColumn: 0, row: row, makeIfNecessary: false) else { continue }
      let layer = list.table.rowView(atRow: row, makeIfNecessary: false)?.layer
      let running = (layer?.animationKeys() ?? []).filter { $0.hasPrefix("motion.") }.compactMap { key in
        layer?.animation(forKey: key).map { (key, $0) }
      }
      rows[order[row]] = (list.table.rect(ofRow: row), cell, Dictionary(uniqueKeysWithValues: running))
    }
    self.rows = rows
  }

  func land(_ list: SourceList) {
    let keys = list.entries.motionKeys
    guard keys != order || rows.values.contains(where: { !$0.running.isEmpty }), let parent = list.table.layer else { return }
    list.table.layoutSubtreeIfNeeded()
    let visible = list.table.rows(in: list.table.visibleRect)
    let present = Set(keys)
    if visible.length > 0 {
      for row in visible.location..<NSMaxRange(visible) where keys.indices.contains(row) {
        guard let view = list.table.rowView(atRow: row, makeIfNecessary: true) else { continue }
        view.wantsLayer = true
        guard let layer = view.layer else { continue }
        let frame = list.table.rect(ofRow: row)
        if let old = rows[keys[row]] {
          // A reload in the middle of a movement makes new row views. They take the movement over.
          for (key, animation) in old.running { layer.add(animation, forKey: key) }
          Motion.slide(layer, by: CGPoint(x: 0, y: old.frame.minY - frame.minY))
        } else if !order.contains(keys[row]) { Motion.fadeIn(view) }
      }
    }
    for (key, row) in rows where !present.contains(key) {
      guard let layer = row.cell.layer else { continue }
      let ghost = CALayer()
      ghost.frame = row.frame
      ghost.zPosition = -1
      ghost.addSublayer(layer)
      parent.addSublayer(ghost)
      Motion.fadeOut(ghost)
    }
  }
}

extension SourceList.Entry {
  var motionKey: String {
    if let chat { return "chat:" + chat.id }
    if let computer { return "computer:" + computer.id }
    if let project { return "project:" + project.id }
    if let group { return "group:" + group.id }
    if let terminalTab { return "terminal:" + terminalTab }
    if let fold { return "fold:" + fold }
    if let sectionKey { return "section:" + sectionKey }
    if let computerID { return "computer-row:" + computerID + ":" + name }
    return shelfSpacer ? "spacer" : "row:" + name
  }
}

extension [SourceList.Entry] {
  var motionKeys: [String] {
    var seen = [String: Int]()
    return map { entry in
      let key = entry.motionKey
      let count = seen[key, default: 0]
      seen[key] = count + 1
      return count == 0 ? key : key + "#\(count)"
    }
  }
}
