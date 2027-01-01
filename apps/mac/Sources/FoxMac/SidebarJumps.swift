import AppKit
import FoxKit

extension Workspace {
  /// Opens a draft at once: in the project in front, then the last one used, then the first.
  func startNewChat() {
    let usable = orderedSettingsProjects.filter { $0.archivedAt == nil && mayOperate($0.id) }
    let folders = usable.filter { !isScratch($0) && sidebar.scopeContains($0.id) }
    let scratchHere = facts(for: hereID).scratchRoot != nil && mayOperate(hereID)
    if folders.isEmpty, scratchHere, sidebar.scope != .all, sidebar.scopeContains(nil) {
      emptyScratch.invoke()
      return
    }
    let front = usable.first { $0.id == chromeProject?.id && (isScratch($0) || sidebar.scopeContains($0.id)) }
    if let project = front ?? lastUsedProject(folders) ?? folders.first {
      newChat(project.id)
    } else if mayOperate(hereID) {
      newChat()
    } else if let place = places.first(where: { mayOperate(ComputerID.join($0.id, "chat")) }) {
      newChat(on: place.id)
    }
  }

  func startSidebarChat(usingCurrent _: Bool) { startNewChat() }

  func lastUsedProject(_ projects: [Project]) -> Project? {
    if let computer = root.p.lastComputer, let id = root.p.lastProjects?[computer],
      let project = projects.first(where: { $0.id == id }) { return project }
    let known = Set(projects.map(\.id))
    let newest = shell.chats.filter { known.contains($0.projectID) }
      .max { ($0.latestUserAuthoredMessageAt ?? $0.updatedAt) < ($1.latestUserAuthoredMessageAt ?? $1.updatedAt) }
    return projects.first { $0.id == newest?.projectID }
  }

  /// The waiting chat after this one. The longest wait comes first and the last leads to the first.
  func nextAttention(after id: String?) -> Chat? {
    let waiting = sidebar.attentionChats
    guard let index = waiting.firstIndex(where: { $0.id == id }) else { return waiting.first }
    return waiting[(index + 1) % waiting.count]
  }

  func openNextAttention() {
    guard let next = nextAttention(after: current?.id) else {
      reportBriefly(NativeStrings.text("No agent needs you"))
      return
    }
    open(next.id)
  }

  func reportBriefly(_ text: String) {
    let usual = noticeLifetime
    noticeLifetime = .seconds(2)
    report(text)
    noticeLifetime = usual
  }
}

extension Chat {
  var waitingSince: Date { need?.since ?? requestAt ?? resultAt ?? updatedAt }
}

extension Sequence where Element == Chat {
  var longestWaitFirst: [Chat] {
    sorted { ($0.waitingSince, $0.id) < ($1.waitingSince, $1.id) }
  }
}
