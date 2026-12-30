import AppKit
import FoxKit

enum ProjectSortOrder: String, Codable, CaseIterable {
  case updated = "updated_at"
  case created = "created_at"
  case manual

  var title: String {
    switch self {
    case .updated: "Last user message"
    case .created: "Created at"
    case .manual: "Manual"
    }
  }
}

enum TimestampFormat: String, Codable, CaseIterable {
  case locale
  case twelveHour = "12-hour"
  case twentyFourHour = "24-hour"

  var title: String { self == .locale ? "System default" : rawValue }

  func display(_ date: Date) -> String {
    if self == .locale { return date.formatted() }
    let day = date.formatted(.dateTime.year().month(.abbreviated).day())
    let formatter = DateFormatter()
    formatter.dateFormat = self == .twelveHour ? "h:mm a" : "HH:mm"
    return day + ", " + formatter.string(from: date)
  }
}

extension Workspace {
  var orderedSettingsProjects: [Project] {
    let projects = shell.projects
    let ordered: [Project]
    switch p.sidebarProjectSortOrder ?? (tabs.projectOrder.isEmpty ? .updated : .manual) {
    case .created:
      ordered = projects.sorted { ($0.createdAt ?? .distantPast) > ($1.createdAt ?? .distantPast) }
    case .manual:
      let positions = Dictionary(
        tabs.projectOrder.enumerated().map { ($0.element, $0.offset) },
        uniquingKeysWith: { first, _ in first })
      ordered = projects.sorted { (positions[$0.id] ?? Int.max) < (positions[$1.id] ?? Int.max) }
    case .updated:
      var latest: [String: Date] = [:]
      for chat in shell.chats {
        latest[chat.projectID] = max(latest[chat.projectID] ?? .distantPast, chat.updatedAt)
      }
      ordered = projects.sorted {
        (latest[$0.id] ?? .distantPast) > (latest[$1.id] ?? .distantPast)
      }
    }
    return ordered.filter { $0.pinnedAt != nil } + ordered.filter { $0.pinnedAt == nil }
  }
}

extension SourceList {
  func settingsInboxSections(_ chats: [Chat]) -> [(title: String, chats: [Chat])] {
    let waiting = chats.filter(\.needsYou)
    let pinned = chats.filter { !$0.needsYou && pins.contains($0.id) }
    let inbox = chats.filter { !$0.needsYou && !pins.contains($0.id) }
    if s.sidebarGroupChatsByProject { return [("Needs you", waiting), ("Pinned", pinned)] }
    if s.sidebarAgentsByState {
      return [("Needs you", waiting), ("Pinned", pinned)]
        + ChatStatus.allCases.filter { $0 != .needsYou }.map { state in
          (state.title, inbox.filter { $0.status == state })
        }
    }
    let working = s.sidebarWorkingShelfEnabled ? inbox.filter { $0.status == .working } : []
    let remaining = s.sidebarWorkingShelfEnabled ? inbox.filter { $0.status != .working } : inbox
    return [("Needs you", waiting), ("Pinned", pinned), ("Working", working), ("Chats", remaining)]
  }

  func confirmSettingsUnpin(_ chat: Chat) -> Bool {
    guard let window else { return false }
    let alert = NSAlert()
    alert.messageText = "Unpin “" + chat.title + "”?"
    alert.addButton(withTitle: "Unpin")
    alert.addButton(withTitle: "Cancel")
    alert.beginSheetModal(for: window) { [weak self] response in
      if response == .alertFirstButtonReturn, self?.pins.contains(chat.id) == true {
        self?.togglePin(chat, confirmed: true)
      }
    }
    return true
  }
}

@MainActor
func settingsArchiveButton(_ style: Style, _ chat: Chat, archive: @escaping () -> Void)
  -> ActionButton
{
  let button = style.button("Archive", "archivebox", archive)
  guard style.confirmThreadArchive else { return button }
  var armed = false
  button.run = { [weak button] in
    if armed {
      archive()
      return
    }
    armed = true
    button?.image = NSImage(systemSymbolName: "checkmark", accessibilityDescription: nil)
    button?.toolTip = "Confirm archive “" + chat.title + "”"
    button?.setAccessibilityLabel("Confirm archive")
  }
  button.interaction = { [weak button] hovering, pressed in
    if !hovering && !pressed {
      armed = false
      button?.image = NSImage(systemSymbolName: "archivebox", accessibilityDescription: nil)
      button?.toolTip = "Archive"
      button?.setAccessibilityLabel("Archive")
    }
  }
  return button
}
