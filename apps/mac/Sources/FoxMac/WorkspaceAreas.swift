import AppKit

/// F6 goes through the parts of the window: the side list, then each pane or the page that lies over them.
extension Workspace {
  enum Area: Equatable { case list, pane(Pane), page }

  var areas: [Area] {
    if usageSheet != nil { return [.page] }
    let list: [Area] = rail.isHidden ? [] : [.list]
    return list + (page != nil ? [.page] : (effectiveZoom.map { [$0] } ?? leaves).map(Area.pane))
  }

  var area: Area? {
    if usageSheet != nil { return .page }
    if let view = window?.firstResponder as? NSView, view === rail || view.isDescendant(of: rail) { return .list }
    return page != nil ? .page : selected.map(Area.pane)
  }

  /// Control and Tab stay with the panes.
  func cycle(_ step: Int) {
    guard let target = selected, let i = leaves.firstIndex(of: target) else { return }
    focus(leaves[(i + step + leaves.count) % leaves.count])
  }

  func cycleAreas(_ step: Int) {
    let all = areas
    guard let area, let index = all.firstIndex(of: area), all.count > 1 else { return }
    switch all[(index + step + all.count) % all.count] {
    case .list: window?.makeFirstResponder(sidebar.table)
    case .pane(let pane): focus(pane)
    case .page: page?.focusSearch()
    }
  }
}
