import AppKit
import FoxKit

/// A tab as it was left. The chat outlives its tab, so Back can open it again at the same message.
struct TabVisit: Equatable {
  let tab: String
  var chat: String?
  var message: String?
}

extension Workspace {
  func openArchived(_ chat: SavedChat) {
    owner?.root.archivedPaletteChats[chat.id] = chat.title
    open(chat.id)
  }

  /// The list of archived chats, asked at most twice a minute.
  func archivedForSearch() async -> [SavedChat] {
    if let recent = archivedSearch, recent.at.timeIntervalSinceNow > -30 { return recent.chats }
    let places = [nil] + computers.map { Optional(ComputerID.any($0.id)) }
    var chats = [SavedChat]()
    for id in places where facts(for: id).connected {
      guard let remote = server(for: id) as? RemoteServer else { continue }
      chats += (try? await remote.archivedChats()) ?? []
    }
    archivedSearch = (.now, chats)
    return chats
  }

  private func visit(_ tab: String) -> TabVisit {
    let pane = tabSubject(tab)
    guard case .chat(let chat)? = pane else { return TabVisit(tab: tab) }
    let view = pane.flatMap { panes[$0]?.content as? Conversation }
    return TabVisit(tab: tab, chat: chat, message: view?.transcript.readingMessage)
  }

  func rememberPreviousTab(_ previous: String?) {
    guard !navigatingHistory, let previous, previous != tabs.active else { return }
    backStack.append(visit(previous))
    if backStack.count > 100 { backStack.removeFirst() }
    forwardStack.removeAll()
  }

  func canNavigateHistory(_ direction: Int) -> Bool {
    (direction < 0 ? backStack : forwardStack).contains { tabs.layouts[$0.tab] != nil || $0.chat != nil }
  }

  func navigateHistory(_ direction: Int) {
    guard let target = direction < 0 ? backStack.popLast() : forwardStack.popLast() else { return }
    if tabs.layouts[target.tab] != nil {
      leave(direction)
      navigatingHistory = true
      selectTab(target.tab)
      navigatingHistory = false
      return
    }
    guard let chat = target.chat else { return navigateHistory(direction) }
    if shell.chats.contains(where: { $0.id == chat }) || isArchived(chat) { return reopen(target, chat, direction) }
    let lookup = archiveLookup ?? { [weak self] chat in
      guard let remote = await self?.server(for: chat) as? RemoteServer else { return [] }
      return try await remote.archivedChats()
    }
    let start = tabs.active
    Task { [weak self] in
      let found: SavedChat?
      do { found = try await lookup(chat).first { $0.id == chat } } catch {
        guard let self else { return }
        if direction < 0 { backStack.append(target) } else { forwardStack.append(target) }
        report(error.localizedDescription)
        return
      }
      guard let self, tabs.active == start else { return }
      guard let found else { navigateHistory(direction); needsLayout = true; return }
      owner?.root.archivedPaletteChats[chat] = found.title
      reopen(target, chat, direction)
    }
  }

  private func leave(_ direction: Int) {
    guard let active = tabs.active else { return }
    if direction < 0 { forwardStack.append(visit(active)) } else { backStack.append(visit(active)) }
  }

  private func reopen(_ target: TabVisit, _ chat: String, _ direction: Int) {
    leave(direction)
    navigatingHistory = true
    open(chat)
    navigatingHistory = false
    if let message = target.message { (panes[.chat(chat)]?.content as? Conversation)?.transcript.revealMessage(message) }
  }
}
