import FoxKit
import Foundation

enum SidebarOrganization: String, Codable, CaseIterable {
  case status, project, date, list

  var title: String {
    switch self {
    case .status: "Status"
    case .project: "Project"
    case .date: "Date"
    case .list: "One list"
    }
  }
  var sorts: [SidebarSort] { self == .date ? [.activity, .created, .name] : SidebarSort.allCases }
}

enum SidebarSort: String, Codable, CaseIterable {
  case activity, created, name, hand

  var title: String {
    switch self {
    case .activity: "Last activity"
    case .created: "Created"
    case .name: "Name"
    case .hand: "By hand"
    }
  }
}

/// What the View menu of the side list has set. Without a value the list keeps its own order.
struct SidebarView: Codable, Equatable, Sendable {
  var organize = SidebarOrganization.status
  var sort: SidebarSort?
  var hidesFinished = false, hidesHelpers = false, hidesEmptyProjects = false, oneLine = false

  var groupsByComputer: Bool?
  var computerOrder: [String]?

  func groupsComputers(known: Int) -> Bool { groupsByComputer ?? (known >= 2) }

  init() {}
  init(from decoder: any Decoder) throws {
    let values = try decoder.container(keyedBy: CodingKeys.self)
    organize = (try? values.decode(SidebarOrganization.self, forKey: .organize)) ?? .status
    sort = try? values.decode(SidebarSort.self, forKey: .sort)
    hidesFinished = (try? values.decode(Bool.self, forKey: .hidesFinished)) ?? false
    hidesHelpers = (try? values.decode(Bool.self, forKey: .hidesHelpers)) ?? false
    hidesEmptyProjects = (try? values.decode(Bool.self, forKey: .hidesEmptyProjects)) ?? false
    oneLine = (try? values.decode(Bool.self, forKey: .oneLine)) ?? false
    groupsByComputer = try? values.decode(Bool.self, forKey: .groupsByComputer)
    computerOrder = try? values.decode([String].self, forKey: .computerOrder)
  }

  func sort(for chats: [Chat]) -> SidebarSort {
    if let sort, organize.sorts.contains(sort) { return sort }
    return sort == nil && organize == .project && chats.contains { $0.activeOrderKey != nil } ? .hand : .activity
  }

  /// A drag may set the order only when the person has not chosen another one.
  var takesOrder: Bool { organize.sorts.contains(.hand) && (sort == nil || sort == .hand) }
}

extension Preferences {
  var list: SidebarView {
    get { sidebarView ?? SidebarView() }
    set {
      var value = newValue
      if value.sort == .activity, value.organize != .project { value.sort = nil }
      sidebarView = value == SidebarView() ? nil : value
    }
  }
  var listOrganize: SidebarOrganization? { get { list.organize } set { list.organize = newValue ?? .status } }
  var listSort: SidebarSort? { get { list.sort } set { list.sort = newValue } }
  var listFinished: Bool? { get { !list.hidesFinished } set { list.hidesFinished = newValue == false } }
  var listHelpers: Bool? { get { !list.hidesHelpers } set { list.hidesHelpers = newValue == false } }
  var listEmptyProjects: Bool? { get { !list.hidesEmptyProjects } set { list.hidesEmptyProjects = newValue == false } }
  var listTwoLines: Bool? { get { !list.oneLine } set { list.oneLine = newValue == false } }
}

/// Keeps the sorted order between updates, so that a changed chat moves alone.
struct SidebarOrder {
  enum Key: Equatable {
    case newest(Date)
    case text(String)
    case name(String)

    static func of(_ chat: Chat, _ sort: SidebarSort) -> Key {
      switch sort {
      case .activity: .newest(chat.updatedAt)
      case .created: .newest(chat.createdAt ?? chat.updatedAt)
      case .name: .name(chat.title)
      case .hand: .text(SidebarDrop.activeKey(chat))
      }
    }
    func compare(_ other: Key) -> ComparisonResult {
      switch (self, other) {
      case (.newest(let a), .newest(let b)): a == b ? .orderedSame : a > b ? .orderedAscending : .orderedDescending
      case (.text(let a), .text(let b)): a == b ? .orderedSame : a < b ? .orderedAscending : .orderedDescending
      case (.name(let a), .name(let b)): a.localizedStandardCompare(b)
      default: .orderedSame
      }
    }
  }

  private var ids = [ChatID]()
  private var keys = [ChatID: Key]()
  private var kind = ""
  private(set) var fullSorts = 0

  mutating func sorted(_ chats: [Chat], _ kind: String, key: (Chat) -> Key) -> [Chat] {
    let byID = Dictionary(chats.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
    let next = byID.mapValues(key)
    let moved = chats.map(\.id).filter { keys[$0] != next[$0] }
    func before(_ a: ChatID, _ b: ChatID) -> Bool {
      guard let left = next[a], let right = next[b] else { return false }
      let result = left.compare(right)
      return result == .orderedSame ? a < b : result == .orderedAscending
    }
    if kind != self.kind || moved.count > 12 {
      fullSorts += 1
      ids = byID.keys.sorted(by: before)
    } else {
      let changed = Set(moved)
      if !changed.isEmpty || ids.count != next.count { ids.removeAll { next[$0] == nil || changed.contains($0) } }
      for id in changed {
        var low = 0, high = ids.count
        while low < high {
          let middle = (low + high) / 2
          if before(ids[middle], id) { low = middle + 1 } else { high = middle }
        }
        ids.insert(id, at: low)
      }
    }
    self.kind = kind
    keys = next
    return ids.compactMap { byID[$0] }
  }
}

enum SidebarDays {
  static func groups(_ chats: [Chat], now: Date, calendar: Calendar) -> [(title: String, chats: [Chat])] {
    let today = calendar.startOfDay(for: now)
    func start(_ back: Int) -> Date { calendar.date(byAdding: .day, value: -back, to: today) ?? today }
    let yesterday = start(1), week = start(7)
    let grouped = Dictionary(grouping: chats) { chat in
      chat.updatedAt >= today ? "Today" : chat.updatedAt >= yesterday ? "Yesterday"
        : chat.updatedAt >= week ? "Last 7 days" : "Older"
    }
    return ["Today", "Yesterday", "Last 7 days", "Older"].compactMap { title in grouped[title].map { (title, $0) } }
  }

  static func midnight(after now: Date, calendar: Calendar) -> Date? {
    calendar.date(byAdding: .day, value: 1, to: calendar.startOfDay(for: now))
  }
}
