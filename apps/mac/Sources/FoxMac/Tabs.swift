import Foundation

enum Pane: Codable, Equatable {
  case chat(String)
  case terminal, web
}
struct Tabs: Codable {
  var ids = [String]()
  var active: String?
  var panels = [String: Pane]()
  var sideWidth: CGFloat = 288
  var fraction: CGFloat = 0.55
  var sidebar = true
  mutating func open(_ id: String) {
    if !ids.contains(id) { ids.append(id) }
    active = id
  }
  mutating func move(_ id: String, to index: Int) {
    guard let old = ids.firstIndex(of: id) else { return }
    ids.remove(at: old)
    ids.insert(id, at: max(0, min(index, ids.count)))
  }
  mutating func close(_ id: String) {
    guard let i = ids.firstIndex(of: id) else { return }
    ids.remove(at: i)
    panels[id] = nil
    if active == id { active = ids.isEmpty ? nil : ids[min(i, ids.count - 1)] }
  }
}
