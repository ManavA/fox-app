import AppKit
import FoxKit

extension Workspace {
  var sidebarActionChats: [Chat] {
    let selection = sidebar.selectedChats
    if window?.firstResponder === sidebar.table, !selection.isEmpty { return selection }
    return contextChat.map { [$0] } ?? []
  }

  func moveProject(_ source: String, before destination: String) {
    guard source != destination, shell.projects.contains(where: { $0.id == source }) else { return }
    var order = orderedSettingsProjects.map(\.id)
    order.removeAll { $0 == source }
    guard let index = order.firstIndex(of: destination) else { return }
    order.insert(source, at: index)
    tabs.projectOrder = order
    p.sidebarProjectSortOrder = .manual
    updateSidebar()
    changed?()
  }

  func setSidebarGroup(_ chats: [Chat], group: NamedChatGroup?) {
    guard connected, let remote = server as? RemoteServer else { return }
    Task {
      do {
        for chat in chats where chat.namedGroup != group {
          try await remote.groupChat(chat.id, group: group, expected: chat.namedGroup)
        }
      } catch { report(error.localizedDescription) }
    }
  }

  func performSidebarAction(_ action: String, chats: [Chat], group: NamedChatGroup? = nil) {
    guard !chats.isEmpty, connected else { return }
    switch action {
    case "Archive":
      let apply = { [weak self] in
        guard let self else { return }
        if chats.count == 1 {
          archive(chats[0])
          return
        }
        Task {
          do {
            for chat in chats {
              try await server.send(.archive(chat.id))
              archived.append(chat.id)
            }
          } catch { report(error.localizedDescription) }
        }
      }
      if p.confirmThreadArchive == true {
        guard let window else { return }
        let alert = NSAlert()
        alert.messageText = chats.count == 1 ? "Archive “" + chats[0].title + "”?" : "Archive \(chats.count) chats?"
        alert.addButton(withTitle: "Cancel")
        alert.addButton(withTitle: "Archive")
        alert.beginSheetModal(for: window) { if $0 == .alertSecondButtonReturn { apply() } }
      } else {
        apply()
      }
    case "Mark as Read", "Mark read":
      Task {
        do {
          for chat in chats { try await server.send(.markRead(chat.id, true)) }
        } catch { report(error.localizedDescription) }
      }
    case "New Group…", "New group…", "Rename Group…", "Rename group…":
      let group = ["Rename Group…", "Rename group…"].contains(action) ? group : nil
      prompt(action, "Choose a name for this group.", group?.name ?? "") { [weak self] name in
        guard let self else { return }
        let clean = name.unicodeScalars.filter { !CharacterSet.controlCharacters.contains($0) }
        let title = String(String.UnicodeScalarView(clean).prefix(80))
        guard !title.isEmpty else { return }
        setSidebarGroup(chats, group: .init(id: group?.id ?? UUID().uuidString, name: title, icon: group?.icon))
      }
    case "Add to Group…", "Add to group…", "Move to group…":
      let groups = Dictionary(shell.chats.compactMap(\.namedGroup).map { ($0.id, $0) },
        uniquingKeysWith: { first, _ in first })
      let actions = groups.values.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
        .map { group in
          Command("Group", group.name) { [weak self] in self?.setSidebarGroup(chats, group: group) }
        }
      let create = Command("Group", "New Group…") { [weak self] in
        self?.performSidebarAction("New Group…", chats: chats)
      }
      showSidebarChoices([create] + actions, title: "Add to Group")
    case "Dissolve Group", "Dissolve group", "Remove from Group", "Remove from group":
      setSidebarGroup(chats, group: nil)
    case "Snooze…", "Snooze":
      showSidebarChoices(SourceList.snoozePresets.map { preset in
        Command("Snooze", preset.title) { [weak self] in
          self?.performSidebarAction(preset.title, chats: chats)
        }
      }, title: "Snooze")
    case "Wake":
      mutateSidebar("thread.unsnooze", chats: chats)
    case "Settle":
      mutateSidebar("thread.settle", chats: chats)
    case "Unsettle", "Un-settle":
      mutateSidebar("thread.unsettle", chats: chats)
    case "Delete…":
      if p.confirmThreadDelete == false {
        mutateSidebar("thread.delete", chats: chats)
        return
      }
      guard let window else { return }
      let alert = NSAlert()
      alert.alertStyle = .warning
      alert.messageText = chats.count == 1 ? "Delete “" + chats[0].title + "”?" : "Delete \(chats.count) chats?"
      alert.informativeText = "This permanently removes the selected chats."
      alert.addButton(withTitle: "Cancel")
      alert.addButton(withTitle: "Delete").hasDestructiveAction = true
      alert.beginSheetModal(for: window) { [weak self] result in
        if result == .alertSecondButtonReturn { self?.mutateSidebar("thread.delete", chats: chats) }
      }
    default:
      if let preset = SourceList.snoozePresets.first(where: { $0.title == action }) {
        mutateSidebar("thread.snooze", chats: chats, until: Date().addingTimeInterval(preset.delay))
      }
    }
  }

  private func mutateSidebar(_ action: String, chats: [Chat], until: Date? = nil) {
    guard let remote = server as? RemoteServer else { return }
    Task {
      do {
        for chat in chats { try await remote.mutateSidebar(action, chat: chat.id, until: until) }
      } catch { report(error.localizedDescription) }
    }
  }

  private func showSidebarChoices(_ actions: [Command], title: String) {
    palette?.removeFromSuperview()
    let view = Palette(s, actions, title)
    view.dismiss = { [weak self] in self?.hidePalette() }
    palette = view
    addSubview(view)
    needsLayout = true
    layoutSubtreeIfNeeded()
    window?.makeFirstResponder(view.field)
  }
}
