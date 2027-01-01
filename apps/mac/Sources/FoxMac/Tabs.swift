import Foundation
import FoxKit

enum Pane: Codable, Hashable {
  case chat(String)
  case terminal(String, String)
  case web
  case browser(UUID)
  case dock(WorkspaceSplitSurface, String)
  var isBrowser: Bool {
    switch self {
    case .web, .browser: true
    case .chat, .terminal, .dock: false
    }
  }

  var chatID: String? {
    switch self {
    case .chat(let id), .terminal(let id, _), .dock(_, let id): id
    case .web, .browser: nil
    }
  }
}

indirect enum Layout: Codable, Equatable {
  case pane(Pane)
  case split(UUID, Bool, CGFloat, Layout, Layout)

  static let limit = 12

  var leaves: [Pane] {
    switch self {
    case .pane(let p): [p]
    case .split(_, _, _, let a, let b): a.leaves + b.leaves
    }
  }
  var splitID: UUID? {
    if case .split(let id, _, _, _, _) = self { return id }
    return nil
  }

  static func partition(_ rect: CGRect, down: Bool, ratio: CGFloat) -> (CGRect, CGRect) {
    let length = down ? rect.height : rect.width
    return rect.divided(atDistance: floor(length * ratio), from: down ? .minYEdge : .minXEdge)
  }

  func presentation(in rect: CGRect, focused: Pane?) -> Self {
    let panes = leaves
    if rect.width < Measures.splitContentMinimum, panes.count > 1,
      let first = panes.first, terminalGroup(containing: first) != self,
      panes.contains(where: { (frame(of: $0, in: rect)?.width ?? rect.width) < rect.width }) {
      let shown = focused.flatMap { panes.contains($0) ? $0 : nil } ?? first
      return terminalGroup(containing: shown) ?? .pane(shown)
    }
    guard panes.count > 1,
      !panes.contains(where: { (terminalGroup(containing: $0)?.leaves.count ?? 0) > 1 }),
      panes.contains(where: {
        guard let frame = frame(of: $0, in: rect) else { return false }
        if $0.terminalRef != nil { return false }
        return frame.width < 200 || frame.height < 120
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
    guard leaves.count < Self.limit, !leaves.contains(pane), leaves.contains(target) else { return self }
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
  func replacingGroup(_ group: Self, with replacement: Self) -> Self {
    if self == group { return replacement }
    guard case .split(let id, let down, let ratio, let a, let b) = self else { return self }
    return .split(id, down, ratio, a.replacingGroup(group, with: replacement),
      b.replacingGroup(group, with: replacement))
  }

  func terminalGroup(containing pane: Pane) -> Self? {
    guard pane.terminalRef != nil, leaves.contains(pane) else { return nil }
    if leaves.allSatisfy({ $0.terminalRef != nil && $0.chatID == pane.chatID }) { return self }
    guard case .split(_, _, _, let a, let b) = self else { return nil }
    return a.terminalGroup(containing: pane) ?? b.terminalGroup(containing: pane)
  }

  /// The smallest length along an axis that keeps every pane readable, with the gaps of the cards.
  func least(down: Bool) -> CGFloat {
    switch self {
    case .pane(let pane):
      return PaneView.gap + (pane.isConversation ? (down ? 200 : 320) : (down ? 120 : 240))
    case .split(_, let axis, _, let a, let b):
      let (first, second) = (a.least(down: down), b.least(down: down))
      return axis == down ? first + second : max(first, second)
    }
  }

  static func fraction(_ wanted: CGFloat, _ first: CGFloat, _ second: CGFloat, in length: CGFloat) -> CGFloat {
    guard length > 0 else { return wanted }
    guard first + second <= length else { return first / (first + second) }
    return min(1 - second / length, max(first / length, wanted))
  }

  func equalized() -> Self {
    guard case .split(let id, let down, _, let first, let second) = self else { return self }
    let firstCount = CGFloat(first.leaves.count)
    return .split(id, down, firstCount / CGFloat(leaves.count), first.equalized(), second.equalized())
  }

  func resizing(_ pane: Pane, by delta: CGFloat) -> Self {
    guard case .split(let id, let down, let ratio, let first, let second) = self else { return self }
    if first == .pane(pane) { return resized(id, ratio + delta) }
    if second == .pane(pane) { return resized(id, ratio - delta) }
    return .split(id, down, ratio, first.resizing(pane, by: delta), second.resizing(pane, by: delta))
  }

  func resized(_ id: UUID, _ f: CGFloat) -> Self {
    guard case .split(let key, let axis, let ratio, let a, let b) = self else { return self }
    return .split(
      key, axis, key == id ? min(0.85, max(0.15, f)) : ratio, a.resized(id, f), b.resized(id, f))
  }
}
struct PaneArrangement {
  let ids: [String]
  let active: String?
  let layouts: [String: Layout]
  let focus: [String: Pane]
  let owners: [String: Pane]
  let groups: [Layout]
  let hidden: [String: Layout]
  let surfaces: [Pane]

  var panes: Set<Pane> {
    Set((Array(layouts.values) + groups + Array(hidden.values)).flatMap(\.leaves))
  }

  func sameOrder(as other: Self) -> Bool {
    ids == other.ids && groups == other.groups && surfaces == other.surfaces
      && layouts.mapValues(\.shape) == other.layouts.mapValues(\.shape)
  }
}

extension Layout {
  indirect enum Shape: Equatable {
    case pane(Pane)
    case split(Bool, Shape, Shape)
  }

  var shape: Shape {
    switch self {
    case .pane(let pane): .pane(pane)
    case .split(_, let down, _, let first, let second): .split(down, first.shape, second.shape)
    }
  }
}

struct Tabs: Codable {
  private static let classicSelectionID = "classic-chat"
  private(set) var ids = [String]()
  var active: String?
  var layouts = [String: Layout]()
  private var focus = [String: Pane]()
  private var tabTerminalOwners = [String: Pane]()
  var lastLaunch: String?
  var hiddenTerminalLayouts = [String: Layout]()
  var hiddenTerminalFocus = [String: Pane]()
  var emptyTerminalDocks = Set<String>()
  var emptyTerminalDirectories = [String: String]()
  var hiddenStandaloneTerminals = Set<String>()
  var outputItems = [Pane: String]()
  var terminalListPinned = false
  private var terminalGroupFocus = [Pane: Pane]()
  var inactiveTerminalGroups = [Layout]()
  var terminalSurfaceOrder = [Pane]()
  var terminalRepositoryPins = [String: [TerminalTrackedFolder]]()
  var rememberedTerminalModels = [String: FoxModel]()
  var pinnedWorkspaceSurface: WorkspaceSplitSurface?
  var dockWidths = [String: CGFloat]()
  /// Dividers that a person placed.
  var placedDividers = Set<UUID>()
  var seenResults = Set<Pane>()
  var changesDiffOptions = ChangesDiffOptions()
  var comparisonRefs = [String: String]()
  var terminalLaunchFailures = [Pane: TerminalLaunchFailure]()
  /// The page of each browser pane, so that it comes back after a restart.
  var pageAddresses = [Pane: String]()
  var confirmTerminalClose = true
  var confirmTerminalPaste = true
  var markedUnread = Set<Pane>()
  var unreadTabSubjects = [String: Pane]()
  var mutedTerminals = Set<Pane>()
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
    case expandedSidebarShelves, sidebarProjectScope, sidebarIncludesNoProject, unreadTabs, mutedPanes
    case draftTitles, markedUnread, unreadTabSubjects, mutedTerminals, lastLaunch, hiddenTerminalLayouts, hiddenTerminalFocus, hiddenStandaloneTerminals, outputItems
    case emptyTerminalDocks, emptyTerminalDirectories
    case terminalListPinned, terminalGroupFocus, dockWidths, changesDiffOptions, comparisonRefs, terminalLaunchFailures, pageAddresses
    case confirmTerminalClose, confirmTerminalPaste, inactiveTerminalGroups, terminalSurfaceOrder, terminalRepositoryPins
    case placedDividers, rememberedTerminalModels, pinnedWorkspaceSurface, tabTerminalOwners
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
    hiddenTerminalLayouts = try values.decodeIfPresent([String: Layout].self, forKey: .hiddenTerminalLayouts) ?? [:]
    hiddenStandaloneTerminals = try values.decodeIfPresent(Set<String>.self, forKey: .hiddenStandaloneTerminals) ?? []
    emptyTerminalDocks = (try values.decodeIfPresent(Set<String>.self, forKey: .emptyTerminalDocks) ?? [])
      .filter { if case .pane(let pane) = trees[$0] { pane.terminalRef != nil } else { false } }
    emptyTerminalDirectories = try values.decodeIfPresent([String: String].self, forKey: .emptyTerminalDirectories) ?? [:]
    outputItems = try values.decodeIfPresent([Pane: String].self, forKey: .outputItems) ?? [:]
    hiddenTerminalFocus = try values.decodeIfPresent([String: Pane].self, forKey: .hiddenTerminalFocus) ?? [:]
    terminalListPinned = try values.decodeIfPresent(Bool.self, forKey: .terminalListPinned) ?? false
    terminalGroupFocus = try values.decodeIfPresent([Pane: Pane].self, forKey: .terminalGroupFocus) ?? [:]
    terminalRepositoryPins = try values.decodeIfPresent([String: [TerminalTrackedFolder]].self, forKey: .terminalRepositoryPins) ?? [:]
    terminalSurfaceOrder = try values.decodeIfPresent([Pane].self, forKey: .terminalSurfaceOrder) ?? []
    inactiveTerminalGroups = try values.decodeIfPresent([Layout].self, forKey: .inactiveTerminalGroups) ?? []
    rememberedTerminalModels = try values.decodeIfPresent([String: FoxModel].self, forKey: .rememberedTerminalModels) ?? [:]
    pinnedWorkspaceSurface = try values.decodeIfPresent(WorkspaceSplitSurface.self, forKey: .pinnedWorkspaceSurface)
    dockWidths = try values.decodeIfPresent([String: CGFloat].self, forKey: .dockWidths) ?? [:]
    placedDividers = try values.decodeIfPresent(Set<UUID>.self, forKey: .placedDividers) ?? []
    changesDiffOptions = try values.decodeIfPresent(ChangesDiffOptions.self, forKey: .changesDiffOptions) ?? .init()
    comparisonRefs = try values.decodeIfPresent([String: String].self, forKey: .comparisonRefs) ?? [:]
    // A shell that did not start gets a new try after a restart. An agent waits for the person.
    terminalLaunchFailures = (try values.decodeIfPresent([Pane: TerminalLaunchFailure].self, forKey: .terminalLaunchFailures) ?? [:])
      .filter { $0.key.terminalRef?.agent != nil || $0.value.worktreeFrom != nil }
    pageAddresses = try values.decodeIfPresent([Pane: String].self, forKey: .pageAddresses) ?? [:]
    confirmTerminalClose = try values.decodeIfPresent(Bool.self, forKey: .confirmTerminalClose) ?? true
    confirmTerminalPaste = try values.decodeIfPresent(Bool.self, forKey: .confirmTerminalPaste) ?? true
    lastLaunch = try values.decodeIfPresent(String.self, forKey: .lastLaunch)
    unreadTabSubjects = try values.decodeIfPresent([String: Pane].self, forKey: .unreadTabSubjects) ?? [:]
    markedUnread = try values.decodeIfPresent(Set<Pane>.self, forKey: .markedUnread) ?? []
    mutedTerminals = try values.decodeIfPresent(Set<Pane>.self, forKey: .mutedTerminals) ?? []
    let terminalOwners = try values.decodeIfPresent([String: Pane].self, forKey: .tabTerminalOwners) ?? [:]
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
      tabTerminalOwners[id] = terminalOwners[previous] ?? Self.standaloneTerminal(in: tree)
      if selection == previous { active = id }
    }
    draftTitles = try values.decodeIfPresent([String: String].self, forKey: .draftTitles) ?? [:]
    mutedPanes = try values.decodeIfPresent(Set<Pane>.self, forKey: .mutedPanes) ?? []
    unreadTabs = try values.decodeIfPresent(Set<String>.self, forKey: .unreadTabs) ?? []
    unreadTabs.formIntersection(ids)
    mutedTerminals.formUnion(mutedPanes.filter { $0.terminalRef != nil })
    active = active ?? ids.first
    recentlyClosed = try values.decodeIfPresent([Closed].self, forKey: .recentlyClosed) ?? []
  }

  var arrangement: PaneArrangement {
    get {
      .init(ids: ids, active: active, layouts: layouts, focus: focus, owners: tabTerminalOwners,
        groups: inactiveTerminalGroups, hidden: hiddenTerminalLayouts, surfaces: terminalSurfaceOrder)
    }
    set {
      ids = newValue.ids
      active = newValue.active
      layouts = newValue.layouts
      focus = newValue.focus
      tabTerminalOwners = newValue.owners
      inactiveTerminalGroups = newValue.groups
      hiddenTerminalLayouts = newValue.hidden
      terminalSurfaceOrder = newValue.surfaces
    }
  }

  func containing(_ pane: Pane) -> String? {
    ids.first { layouts[$0]?.leaves.contains(pane) == true }
  }

  private static func standaloneTerminal(in tree: Layout) -> Pane? {
    guard let first = tree.leaves.first, first.terminalRef != nil,
      !tree.leaves.contains(where: { if case .chat = $0 { return true }; return false })
    else { return nil }
    return first
  }

  func terminalOwner(in id: String) -> Pane? { tabTerminalOwners[id] }

  func focused(in id: String) -> Pane? {
    guard let leaves = layouts[id]?.leaves else { return nil }
    if let pane = focus[id], leaves.contains(pane) { return pane }
    return leaves.first
  }

  mutating func remember(_ pane: Pane, in id: String) {
    guard layouts[id]?.leaves.contains(pane) == true else { return }
    focus[id] = pane
    if let first = layouts[id]?.terminalGroup(containing: pane)?.leaves.first {
      terminalGroupFocus[first] = pane
    }
  }

  func focusedTerminal(in group: [Pane]) -> Pane? {
    guard let first = group.first else { return nil }
    return terminalGroupFocus[first].flatMap { group.contains($0) ? $0 : nil } ?? first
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
    tabTerminalOwners[id] = Self.standaloneTerminal(in: layout)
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
    if let terminal = tabTerminalOwners[id], !tree.leaves.contains(terminal),
      !inactiveTerminalGroups.contains(where: { $0.leaves.contains(terminal) })
    {
      tabTerminalOwners[id] = Self.standaloneTerminal(in: tree)
    }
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

  mutating func removeClosedTerminal(_ pane: Pane) {
    recentlyClosed = recentlyClosed.compactMap { closed in
      guard let layout = closed.layout.removing(pane) else { return nil }
      let focus = closed.focused == pane ? layout.leaves.first : closed.focused
      return Closed(id: closed.id, layout: layout, focused: focus, index: closed.index)
    }
  }

  mutating func forgetClosedTab(_ id: String) {
    recentlyClosed.removeAll { $0.id == id }
  }

  mutating func includeClosed(_ tabs: Tabs) {
    recentlyClosed.append(contentsOf: tabs.recentlyClosed)
    recentlyClosed = Array(recentlyClosed.suffix(30))
  }

  mutating func forgetTerminalGroupMember(_ pane: Pane) {
    let group = layouts.values.lazy.compactMap { $0.terminalGroup(containing: pane) }.first
      ?? inactiveTerminalGroups.first { $0.leaves.contains(pane) }
      ?? hiddenTerminalLayouts.values.lazy.compactMap { $0.terminalGroup(containing: pane) }.first
    if let slot = terminalSurfaceOrder.firstIndex(of: pane) {
      if let next = group?.leaves.first(where: { $0 != pane }) {
        terminalSurfaceOrder[slot] = next
      } else {
        terminalSurfaceOrder.remove(at: slot)
      }
    }
    terminalGroupFocus = terminalGroupFocus.filter { $0.key != pane && $0.value != pane }
    inactiveTerminalGroups = inactiveTerminalGroups.compactMap { $0.removing(pane) }
    for id in ids where tabTerminalOwners[id] == pane {
      tabTerminalOwners[id] = layouts[id].flatMap(Self.standaloneTerminal(in:))
    }
  }

  mutating func close(_ id: String, remembering: Bool = false) {
    guard let i = ids.firstIndex(of: id) else { return }
    if remembering, let tree = layouts[id] {
      recentlyClosed.append(.init(id: id, layout: tree, focused: focused(in: id), index: i))
      if recentlyClosed.count > 30 { recentlyClosed.removeFirst() }
    }
    for pane in layouts[id]?.leaves ?? [] { terminalGroupFocus[pane] = nil }
    ids.remove(at: i)
    emptyTerminalDocks.remove(id)
    emptyTerminalDirectories[id] = nil
    layouts[id] = nil
    focus[id] = nil
    unreadTabs.remove(id)
    tabTerminalOwners[id] = nil
    if active == id { active = ids.isEmpty ? nil : ids[min(i, ids.count - 1)] }
  }
}

extension Tabs {
  mutating func renameAll(_ change: (String) -> String?) {
    func panes(_ set: Set<Pane>) -> Set<Pane> { Set(set.compactMap { $0.renaming(change) }) }
    func keyed<Value>(_ table: [Pane: Value]) -> [Pane: Value] {
      Dictionary(table.compactMap { pane, value in pane.renaming(change).map { ($0, value) } },
        uniquingKeysWith: { first, _ in first })
    }
    func named<Value>(_ table: [String: Value]) -> [String: Value] {
      Dictionary(table.compactMap { id, value in change(id).map { ($0, value) } },
        uniquingKeysWith: { first, _ in first })
    }
    for id in ids {
      let focused = focus[id]?.renaming(change)
      let owner = tabTerminalOwners[id]?.renaming(change)
      guard let tree = layouts[id]?.renaming(change) else { close(id); continue }
      layouts[id] = tree
      focus[id] = focused
      tabTerminalOwners[id] = owner
    }
    hiddenTerminalLayouts = hiddenTerminalLayouts.compactMapValues { $0.renaming(change) }
    hiddenTerminalFocus = hiddenTerminalFocus.compactMapValues { $0.renaming(change) }
    inactiveTerminalGroups = inactiveTerminalGroups.compactMap { $0.renaming(change) }
    terminalSurfaceOrder = terminalSurfaceOrder.compactMap { $0.renaming(change) }
    terminalGroupFocus = keyed(terminalGroupFocus).compactMapValues { $0.renaming(change) }
    unreadTabSubjects = unreadTabSubjects.compactMapValues { $0.renaming(change) }
    recentlyClosed = recentlyClosed.compactMap { tab in
      tab.layout.renaming(change).map {
        Closed(id: tab.id, layout: $0, focused: tab.focused?.renaming(change), index: tab.index)
      }
    }
    outputItems = keyed(outputItems)
    terminalLaunchFailures = keyed(terminalLaunchFailures)
    markedUnread = panes(markedUnread)
    mutedTerminals = panes(mutedTerminals)
    mutedPanes = panes(mutedPanes)
    projectOrder = projectOrder.compactMap(change)
    sidebarProjectScope = Set(sidebarProjectScope.compactMap(change))
    comparisonRefs = named(comparisonRefs)
    terminalRepositoryPins = named(terminalRepositoryPins)
    draftTitles = named(draftTitles)
  }

  mutating func rename(_ id: String, to next: String) {
    renameAll { $0 == id ? next : $0 }
  }
}
