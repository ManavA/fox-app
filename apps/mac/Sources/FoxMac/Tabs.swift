import Foundation

enum Pane: Codable, Hashable {
  case chat(String)
  case terminal(String, String)
  case web
  case browser(UUID)
  var isBrowser: Bool {
    switch self {
    case .web, .browser: true
    case .chat, .terminal: false
    }
  }

  var chatID: String? {
    switch self {
    case .chat(let id), .terminal(let id, _): id
    case .web, .browser: nil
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
  static func partition(_ rect: CGRect, down: Bool, ratio: CGFloat) -> (CGRect, CGRect) {
    let length = down ? rect.height : rect.width
    return rect.divided(atDistance: floor(length * ratio), from: down ? .minYEdge : .minXEdge)
  }

  func presentation(in rect: CGRect, focused: Pane?) -> Self {
    let panes = leaves
    guard panes.count > 1,
      panes.contains(where: {
        guard let frame = frame(of: $0, in: rect) else { return false }
        return frame.width < 300 || frame.height < 190
      }),
      let first = panes.first
    else { return self }
    return .pane(focused.flatMap { panes.contains($0) ? $0 : nil } ?? first)
  }

  func frame(of pane: Pane, in rect: CGRect) -> CGRect? {
    switch self {
    case .pane(let value): return value == pane ? rect : nil
    case .split(_, let down, let ratio, let first, let second):
      let (a, b) = Self.partition(rect, down: down, ratio: ratio)
      return first.frame(of: pane, in: a) ?? second.frame(of: pane, in: b)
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
  private static let classicSelectionID = "classic-chat"
  private(set) var ids = [String]()
  var active: String?
  var layouts = [String: Layout]()
  private var focus = [String: Pane]()
  struct Closed: Codable {
    let id: String
    let layout: Layout
    let focused: Pane?
    let index: Int
  }
  private(set) var recentlyClosed = [Closed]()
  var layout: Layout? { active.flatMap { layouts[$0] } }
  var sideWidth: CGFloat = Measures.sidebarWidth
  var sidebar = true
  var projectOrder = [String]()
  var unreadTabs = Set<String>()
  var draftTitles = [String: String]()
  var mutedPanes = Set<Pane>()
  var expandedSidebarShelves = Set<String>()
  var sidebarProjectScope = Set<String>()
  var sidebarIncludesNoProject = false

  init() {}

  private enum CodingKeys: String, CodingKey {
    case ids, active, layouts, focus, sideWidth, sidebar, recentlyClosed, projectOrder
    case expandedSidebarShelves, sidebarProjectScope, sidebarIncludesNoProject, unreadTabs, draftTitles, mutedPanes
  }

  init(from decoder: Decoder) throws {
    let values = try decoder.container(keyedBy: CodingKeys.self)
    let order = try values.decode([String].self, forKey: .ids)
    let selection = try values.decodeIfPresent(String.self, forKey: .active)
    let trees = try values.decodeIfPresent([String: Layout].self, forKey: .layouts) ?? [:]
    sideWidth = try values.decodeIfPresent(CGFloat.self, forKey: .sideWidth) ?? Measures.sidebarWidth
    sidebar = try values.decodeIfPresent(Bool.self, forKey: .sidebar) ?? true
    projectOrder = try values.decodeIfPresent([String].self, forKey: .projectOrder) ?? []
    expandedSidebarShelves = try values.decodeIfPresent(Set<String>.self, forKey: .expandedSidebarShelves) ?? []
    sidebarProjectScope = try values.decodeIfPresent(Set<String>.self, forKey: .sidebarProjectScope) ?? []
    sidebarIncludesNoProject = try values.decodeIfPresent(Bool.self, forKey: .sidebarIncludesNoProject) ?? false
    let savedFocus = try values.decodeIfPresent([String: Pane].self, forKey: .focus)
    for previous in order {
      let id = savedFocus == nil ? UUID().uuidString : previous
      ids.append(id)
      let tree = trees[previous] ?? .pane(.chat(previous))
      if savedFocus == nil, tree.leaves.contains(.web) {
        layouts[id] = tree.replacing(.web, with: .pane(.browser(UUID())))
      } else {
        layouts[id] = tree
        focus[id] = savedFocus?[previous]
      }
      if selection == previous { active = id }
    }
    draftTitles = try values.decodeIfPresent([String: String].self, forKey: .draftTitles) ?? [:]
    mutedPanes = try values.decodeIfPresent(Set<Pane>.self, forKey: .mutedPanes) ?? []
    unreadTabs = try values.decodeIfPresent(Set<String>.self, forKey: .unreadTabs) ?? []
    unreadTabs.formIntersection(ids)
    active = active ?? ids.first
    recentlyClosed = try values.decodeIfPresent([Closed].self, forKey: .recentlyClosed) ?? []
  }

  func containing(_ pane: Pane) -> String? {
    ids.first { layouts[$0]?.leaves.contains(pane) == true }
  }

  func focused(in id: String) -> Pane? {
    guard let leaves = layouts[id]?.leaves else { return nil }
    if let pane = focus[id], leaves.contains(pane) { return pane }
    return leaves.first
  }

  mutating func remember(_ pane: Pane, in id: String) {
    guard layouts[id]?.leaves.contains(pane) == true else { return }
    focus[id] = pane
  }

  mutating func openClassicChat(_ chat: String) {
    if containing(.chat(chat)) != nil {
      open(chat)
    } else if layouts[Self.classicSelectionID] != nil {
      replace(Self.classicSelectionID, with: .pane(.chat(chat)))
      active = Self.classicSelectionID
    } else {
      insert(.pane(.chat(chat)), id: Self.classicSelectionID)
    }
  }

  mutating func promoteClassicChat() {
    let classic = Self.classicSelectionID
    guard let index = ids.firstIndex(of: classic), let tree = layouts.removeValue(forKey: classic) else { return }
    let tab = UUID().uuidString
    ids[index] = tab
    layouts[tab] = tree
    focus[tab] = focus.removeValue(forKey: classic)
    if unreadTabs.remove(classic) != nil { unreadTabs.insert(tab) }
    if active == classic { active = tab }
  }

  @discardableResult
  mutating func open(_ chat: String) -> String {
    let pane = Pane.chat(chat)
    if let id = containing(pane) {
      active = id
      remember(pane, in: id)
      return id
    }
    return insert(.pane(pane))
  }

  @discardableResult
  mutating func insert(
    _ layout: Layout, at index: Int? = nil, id: String = UUID().uuidString, focused: Pane? = nil
  ) -> String {
    ids.insert(id, at: min(ids.count, max(0, index ?? ids.count)))
    layouts[id] = layout
    if let focused { remember(focused, in: id) }
    active = id
    return id
  }

  mutating func move(_ id: String, to index: Int) {
    guard let old = ids.firstIndex(of: id) else { return }
    ids.remove(at: old)
    ids.insert(id, at: max(0, min(index, ids.count)))
  }

  mutating func replace(_ id: String, with tree: Layout) {
    layouts[id] = tree
    focus[id] = focused(in: id)
  }

  @discardableResult
  mutating func reopen(available: (Pane) -> Bool) -> String? {
    while let closed = recentlyClosed.popLast() {
      var tree: Layout? = closed.layout
      for pane in closed.layout.leaves where !available(pane) || containing(pane) != nil {
        tree = tree?.removing(pane)
      }
      if let tree {
        return insert(tree, at: closed.index, id: closed.id, focused: closed.focused)
      }
    }
    return nil
  }

  mutating func includeClosed(_ tabs: Tabs) {
    recentlyClosed.append(contentsOf: tabs.recentlyClosed)
    recentlyClosed = Array(recentlyClosed.suffix(30))
  }

  mutating func close(_ id: String, remembering: Bool = false) {
    guard let i = ids.firstIndex(of: id) else { return }
    if remembering, let tree = layouts[id] {
      recentlyClosed.append(.init(id: id, layout: tree, focused: focused(in: id), index: i))
      if recentlyClosed.count > 30 { recentlyClosed.removeFirst() }
    }
    ids.remove(at: i)
    layouts[id] = nil
    focus[id] = nil
    unreadTabs.remove(id)
    if active == id { active = ids.isEmpty ? nil : ids[min(i, ids.count - 1)] }
  }
}
