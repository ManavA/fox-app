import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

@MainActor private func stage(_ shell: ShellState) -> Workspace {
  let w = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
  w.frame = NSRect(x: 0, y: 0, width: 1000, height: 700)
  w.update(shell)
  w.layoutSubtreeIfNeeded()
  return w
}

private let projects = [
  Project(id: "trail", name: "trail-map", path: "/sample/trail-map"),
  Project(id: "sky", name: "night-sky", path: "/sample/night-sky"),
]

private func waiting(_ id: String, _ minutes: Double) -> Chat {
  var chat = Chat(id: id, projectID: "trail", title: id, status: .needsYou, updatedAt: .now)
  chat.requestAt = .now.addingTimeInterval(-minutes * 60)
  return chat
}

@Test @MainActor func newChatOpensTheDraftWithoutAQuestion() throws {
  let w = stage(.init(projects: projects, chats: [
    Chat(id: "old", projectID: "trail", title: "Old", status: .idle, updatedAt: .now.addingTimeInterval(-900)),
    Chat(id: "new", projectID: "sky", title: "New", status: .idle, updatedAt: .now),
  ]))
  #expect(w.lastUsedProject(projects)?.id == "sky")
  w.open("old")
  w.newChatAction.invoke()
  #expect(w.palette == nil)
  #expect(w.focused?.draft.newChat?.projectID == "trail")
}

@Test @MainActor func newChatStaysInsideTheChosenProjects() throws {
  let w = stage(.init(projects: projects, chats: [
    Chat(id: "old", projectID: "trail", title: "Old", status: .idle, updatedAt: .now)
  ]))
  w.open("old")
  w.selectSidebarProject("sky", extending: false)
  w.newChatAction.invoke()
  #expect(w.focused?.draft.newChat?.projectID == "sky")
}

@Test @MainActor func nextVisitsEveryWaitingChatFromTheLongestWait() throws {
  var asleep = waiting("asleep", 90)
  asleep.snoozedUntil = .now.addingTimeInterval(3600)
  asleep.snoozedAt = .now
  let w = stage(.init(projects: projects, chats: [
    waiting("b", 20), waiting("c", 10), asleep, waiting("a", 30),
    Chat(id: "quiet", projectID: "trail", title: "Quiet", status: .idle, updatedAt: .now),
  ]))
  #expect(w.sidebar.attentionChats.map(\.id) == ["a", "b", "c"])
  w.open("quiet")
  var visited = [String]()
  for _ in 0..<4 {
    w.openNextAttention()
    visited.append(try #require(w.current?.id))
  }
  #expect(visited == ["a", "b", "c", "a"])
  w.sidebar.isReachable = { $0 != "b" }
  #expect(w.nextAttention(after: "a")?.id == "c")
}

@Test @MainActor func nextSaysWhenNobodyWaits() async throws {
  let w = stage(.init(projects: projects, chats: []))
  let usual = w.noticeLifetime
  w.openNextAttention()
  #expect(w.chatNotices.values.contains("No agent needs you"))
  #expect(w.noticeLifetime == usual)
}
