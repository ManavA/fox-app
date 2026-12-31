import Foundation
import FoxKit

enum SidebarDrop {
  case settled
  case pinned([Chat], Int)
  case active([Chat], Int)

  static func pinnedOrder(_ rows: [Chat]) -> [Chat] {
    rows.sorted {
      if $0.pinOrderKey != $1.pinOrderKey {
        return ($0.pinOrderKey ?? "~") < ($1.pinOrderKey ?? "~")
      }
      if $0.pinnedAt != $1.pinnedAt {
        return ($0.pinnedAt ?? .distantPast) > ($1.pinnedAt ?? .distantPast)
      }
      return $0.updatedAt > $1.updatedAt
    }
  }

  static func activeKey(_ chat: Chat) -> String {
    if let key = chat.activeOrderKey { return key }
    let anchor = max(chat.createdAt ?? chat.updatedAt, chat.unsettledAt ?? .distantPast)
    let limit = 141_167_095_653_375 // 26^10 - 1
    let milliseconds = max(0, min(Double(limit), anchor.timeIntervalSince1970 * 1000))
    var remaining = limit - Int(milliseconds)
    var bytes = [UInt8](repeating: 97, count: 10)
    for index in bytes.indices.reversed() {
      bytes[index] += UInt8(remaining % 26)
      remaining /= 26
    }
    return "0" + String(decoding: bytes, as: UTF8.self) + "n"
  }

  static func keyBetween(_ before: String?, _ after: String?) -> String? {
    let low = before ?? ""
    let high = after ?? ""
    func valid(_ key: String) -> Bool {
      let digits = key.first == "0" ? key.dropFirst() : key[...]
      return key.isEmpty || !digits.isEmpty && digits.last != "a"
        && digits.utf8.allSatisfy { (97...122).contains($0) }
    }
    guard valid(low), valid(high), high.isEmpty || low < high else { return nil }
    func midpoint(_ a: [UInt8], _ b: [UInt8]) -> String {
      let prefix = b.indices.prefix { (a.indices.contains($0) ? a[$0] : 97) == b[$0] }.count
      if prefix > 0 {
        return String(decoding: b.prefix(prefix), as: UTF8.self)
          + midpoint(Array(a.dropFirst(prefix)), Array(b.dropFirst(prefix)))
      }
      let first = Int(a.first ?? 97)
      let last = Int(b.first ?? 123)
      if last - first > 1 { return String(UnicodeScalar((first + last + 1) / 2)!) }
      if b.count > 1 { return String(UnicodeScalar(last)!) }
      return String(UnicodeScalar(first)!) + midpoint(Array(a.dropFirst()), [])
    }
    if high.first == "0" {
      return "0" + midpoint(Array(low.utf8.dropFirst()), Array(high.utf8.dropFirst()))
    }
    if low.first == "0" { return "0" + midpoint(Array(low.utf8.dropFirst()), []) }
    return midpoint(Array(low.utf8), Array(high.utf8))
  }
}

extension Workspace {
  func moveSidebarChat(_ chat: Chat, to destination: SidebarDrop) async {
    guard mayOperate(chat.id), let request = sidebarShelfRequest else { return }
    if case .settled = destination {
      await saveSidebarShelf("thread.settle", chats: [chat])
      return
    }
    guard let write = sidebarOrderWrite, sidebarParking.insert(chat.id).inserted else { return }
    defer { sidebarParking.remove(chat.id) }
    do {
      switch destination {
      case .settled: break
      case .active(let rows, let index):
        guard (0...rows.count).contains(index) else { return }
        // The rows may stand in another order. The new place is next to the row above it.
        let keys = rows.map(SidebarDrop.activeKey)
        let before = index > 0 ? keys[index - 1] : nil
        let after = keys.filter { before == nil || $0 > before! }.min()
        guard let key = SidebarDrop.keyBetween(before, after) else { return }
        if sidebar.isPinned(chat) {
          try await write("thread.unpin", chat.id, nil)
          presentUnpinUndo(chat)
        }
        if SourceList.Filter.settled.includes(chat) { try await request("thread.unsettle", chat.id, nil) }
        if SourceList.Filter.snoozed.includes(chat) { try await request("thread.unsnooze", chat.id, nil) }
        try await write("thread.active.reorder", chat.id, key)
        if p.list.sort == nil, p.list.takesOrder { changeList { $0.sort = .hand } }
      case .pinned(let rows, let index):
        guard (0...rows.count).contains(index) else { return }
        var before = index > 0 ? rows[index - 1].pinOrderKey : nil
        let after = index < rows.count ? rows[index].pinOrderKey : nil
        let firstUnkeyed = rows.firstIndex { $0.pinOrderKey == nil } ?? rows.count
        if firstUnkeyed < index {
          before = firstUnkeyed > 0 ? rows[firstUnkeyed - 1].pinOrderKey : nil
          for row in rows[firstUnkeyed..<index] {
            guard let key = SidebarDrop.keyBetween(before, nil) else { return }
            try await write("thread.pin.reorder", row.id, key)
            before = key
          }
        }
        guard let key = SidebarDrop.keyBetween(before, after) else { return }
        try await write(sidebar.isPinned(chat) ? "thread.pin.reorder" : "thread.pin", chat.id, key)
      }
    } catch {
      report(error.localizedDescription)
    }
  }
}
