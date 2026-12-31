import Foundation

extension Layout {
  private enum Chain { case none, open, closed }

  /// How many equal parts a side of a split needs: panes side by side in the same direction each count.
  private func parts(down: Bool) -> Int {
    guard case .split(_, let axis, _, let a, let b) = self else { return 1 }
    let (first, second) = (a.parts(down: down), b.parts(down: down))
    return axis == down ? first + second : max(first, second)
  }

  private func keeps(_ placed: Set<UUID>, down: Bool) -> Bool {
    guard case .split(let id, let axis, _, let a, let b) = self, axis == down else { return false }
    return placed.contains(id) || a.keeps(placed, down: down) || b.keeps(placed, down: down)
  }

  /// Shares the room evenly in the row or column that got or lost a pane. A divider that a person placed stays,
  /// and so do the dividers around it. Side panels keep the width they have.
  func balanced(around pane: Pane, down: Bool, keeping placed: Set<UUID>) -> Self {
    func walk(_ tree: Self) -> (Self, Chain) {
      guard case .split(let id, let axis, let ratio, let a, let b) = tree, tree.leaves.contains(pane) else {
        return (tree, .none)
      }
      let inFirst = a.leaves.contains(pane)
      let (inner, chain) = walk(inFirst ? a : b)
      let (first, second) = inFirst ? (inner, b) : (a, inner)
      guard axis == down, chain != .closed else {
        return (.split(id, axis, ratio, first, second), chain == .none ? .none : .closed)
      }
      let fixed = tree.keeps(placed, down: down) || tree.leaves.contains { $0.dockSurface != nil || $0.isBrowser }
      let share = CGFloat(first.parts(down: down)) / CGFloat(first.parts(down: down) + second.parts(down: down))
      return (.split(id, axis, fixed ? ratio : share, first, second), .open)
    }
    return walk(self).0
  }

  /// The direction of the split that holds a pane, and a pane beside it.
  func neighbor(of pane: Pane) -> (down: Bool, pane: Pane)? {
    guard case .split(_, let down, _, let a, let b) = self else { return nil }
    if a == .pane(pane) { return b.leaves.first.map { (down, $0) } }
    if b == .pane(pane) { return a.leaves.last.map { (down, $0) } }
    return a.neighbor(of: pane) ?? b.neighbor(of: pane)
  }

  var dividers: Set<UUID> {
    guard case .split(let id, _, _, let a, let b) = self else { return [] }
    return a.dividers.union(b.dividers).union([id])
  }

  /// The dividers that differ between two states of the same layout.
  func moved(since former: Self) -> Set<UUID> {
    guard case .split(let id, _, let ratio, let a, let b) = self,
      case .split(let other, _, let before, let c, let d) = former, id == other else { return [] }
    return a.moved(since: c).union(b.moved(since: d)).union(ratio == before ? [] : [id])
  }
}
