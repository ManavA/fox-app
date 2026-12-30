import Foundation

enum Pane: Codable, Hashable {
  case chat(String)
  case terminal(String, String)
  case web
  var chatID: String? {
    switch self {
    case .chat(let id), .terminal(let id, _): id
    case .web: nil
    }
  }
}

indirect enum Layout: Codable, Equatable {
  case pane(Pane)
  case split(UUID, Bool, CGFloat, Layout, Layout)

  var leaves: [Pane] {
    switch self {
    case .pane(let p): [p]
    case .split(_, _, _, let a, let b): a.leaves + b.leaves
    }
  }
  func adding(_ pane: Pane, beside target: Pane, down: Bool) -> Self {
    guard leaves.count < 4, !leaves.contains(pane), leaves.contains(target) else { return self }
    switch self {
    case .pane: return .split(UUID(), down, 0.5, self, .pane(pane))
    case .split(let key, let axis, let ratio, let a, let b):
      return .split(
        key, axis, ratio, a.adding(pane, beside: target, down: down),
        b.adding(pane, beside: target, down: down))
    }
  }
  func removing(_ pane: Pane) -> Self? {
    switch self {
    case .pane(let p): return p == pane ? nil : self
    case .split(let key, let axis, let ratio, let a, let b):
      guard let first = a.removing(pane) else { return b }
      guard let last = b.removing(pane) else { return a }
      return .split(key, axis, ratio, first, last)
    }
  }
  func resized(_ id: UUID, _ f: CGFloat) -> Self {
    guard case .split(let key, let axis, let ratio, let a, let b) = self else { return self }
    return .split(
      key, axis, key == id ? min(0.85, max(0.15, f)) : ratio, a.resized(id, f), b.resized(id, f))
  }
}
struct Tabs: Codable {
  var ids = [String]()
  var active: String?
  var layouts = [String: Layout]()
  var layout: Layout? { active.flatMap { layouts[$0] } }
  var sideWidth: CGFloat = 288
  var sidebar = true
  mutating func open(_ id: String) {
    if !ids.contains(id) { ids.append(id) }
    active = id
    if layouts[id] == nil { layouts[id] = .pane(.chat(id)) }
  }
  mutating func move(_ id: String, to index: Int) {
    guard let old = ids.firstIndex(of: id) else { return }
    ids.remove(at: old)
    ids.insert(id, at: max(0, min(index, ids.count)))
  }
  mutating func close(_ id: String) {
    guard let i = ids.firstIndex(of: id) else { return }
    ids.remove(at: i)
    layouts[id] = nil
    if active == id { active = ids.isEmpty ? nil : ids[min(i, ids.count - 1)] }
  }
}
