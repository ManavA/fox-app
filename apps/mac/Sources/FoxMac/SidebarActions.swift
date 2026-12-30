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
    guard !chats.isEmpty else { return }
    if action == "Copy link" {
      guard let environment = serverInfo?.environmentID, !environment.isEmpty else {
        report("Chat link unavailable")
        return
      }
      let allowed = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-._~")
      let segments = [environment, chats[0].id].compactMap { $0.addingPercentEncoding(withAllowedCharacters: allowed) }
      if segments.count == 2 { SourceList.copy("https://app.t3.codes/threads/" + segments.joined(separator: "/")) }
      return
    }
    guard connected else { return }
    switch action {
    case "New chat in group": newChat(chats.first?.projectID, group: group)
    case "Archive":
      let archive = { [weak self] in
        guard let self else { return }
        runSidebarRequest {
          for chat in chats {
            try await self.server.send(.archive(chat.id))
            self.archived.append(chat.id)
          }
        }
      }
      if p.confirmThreadArchive == true, let window {
        let alert = NSAlert()
        alert.messageText = chats.count == 1 ? "Archive chat “" + chats[0].title + "”?" : "Archive \(chats.count) chats?"
        alert.addButton(withTitle: "Archive")
        alert.addButton(withTitle: "Cancel")
        alert.beginSheetModal(for: window) { if $0 == .alertFirstButtonReturn { archive() } }
      } else { archive() }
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
      let presetActions = sidebar.snoozeChoices().map { preset in
        Command("Snooze", preset.label) { [weak self] in
          self?.applySidebarSnooze(chats, until: preset.date)
        }
      }
      showSidebarChoices(presetActions + [Command("Snooze", "Custom…") { [weak self] in
        self?.showCustomSidebarSnooze(chats)
      }], title: "Snooze")
    case "Wake":
      mutateSidebar("thread.unsnooze", chats: chats)
    case "Settle":
      mutateSidebar("thread.settle", chats: chats)
    case "Unsettle", "Un-settle":
      mutateSidebar("thread.unsettle", chats: chats)
    case "Custom…":
      showCustomSidebarSnooze(chats)
    case "Regenerate title":
      guard let remote = server as? RemoteServer else { return }
      let ids = chats.map(\.id).filter { sidebarRegenerating.insert($0).inserted }
      runSidebarRequest {
        defer { self.sidebarRegenerating.subtract(ids) }
        for id in ids { try await remote.regenerateSidebarTitle(id) }
      }
    case "Move to project…":
      guard let remote = server as? RemoteServer else { return }
      moveChatToProject(chats[0], via: remote)
    case "Turn into project":
      guard let remote = server as? RemoteServer else { return }
      runSidebarRequest {
        try await remote.adoptSidebarChat(chats[0].id)
        self.report("Project created")
      }
    case "Continue on another machine…":
      guard let remote = server as? RemoteServer else { return }
      continueSidebarChat(chats[0], via: remote)
    case "Save as skill…":
      guard let remote = server as? RemoteServer else { return }
      saveChatAsSidebarSkill(chats[0], via: remote)
    case "Delete", "Delete…":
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
    default: break
    }
  }

  func mutateSidebar(_ action: String, chats: [Chat], until: Date? = nil) {
    guard sidebar.canWriteSidebar, sidebarShelfRequest != nil else { return }
    Task { await saveSidebarShelf(action, chats: chats, until: until) }
  }

  func saveSidebarShelf(_ action: String, chats: [Chat], until: Date? = nil) async {
    guard sidebar.canWriteSidebar, let request = sidebarShelfRequest else { return }
    let chats = chats.filter { sidebarParking.insert($0.id).inserted }
    let parked = Set(chats.map(\.id))
    defer { sidebarParking.subtract(parked) }
    let movingToShelf = action == "thread.snooze" || action == "thread.settle"
    let origin = movingToShelf ? current.flatMap { parked.contains($0.id) ? $0 : nil } : nil
    let originTab = tabs.active
    let visible = sidebar.entries.compactMap(\.chat)
    let next: [String]
    if let origin, let index = visible.firstIndex(where: { $0.id == origin.id }) {
      next = (Array(visible.dropFirst(index + 1)) + Array(visible.prefix(index)))
        .filter { !sidebarParking.contains($0.id) && !SourceList.Filter.snoozed.includes($0)
          && !SourceList.Filter.settled.includes($0) }.map(\.id)
    } else {
      next = []
    }
    for chat in chats {
      do {
        try await request(action, chat.id, until)
        if let origin, chat.id == origin.id, tabs.active == originTab, current?.id == origin.id {
          if let target = next.first(where: { id in
            shell.chats.contains { $0.id == id && !SourceList.Filter.snoozed.includes($0)
              && !SourceList.Filter.settled.includes($0) }
          }) {
            open(target)
          } else {
            newChat(origin.projectID)
          }
        }
      } catch {
        report(error.localizedDescription)
      }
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

extension Workspace {
  func applySidebarSnooze(_ chats: [Chat], until: Date) {
    guard until > .now else { report("That snooze time has passed. Choose another time."); return }
    mutateSidebar("thread.snooze", chats: chats, until: until)
  }

  func sidebarProjectMenu(_ project: Project) -> NSMenu {
    let menu = NSMenu()
    menu.appearance = appearance
    menu.chatAction("Open tabs") { [weak self] in self?.openSidebarProjectTabs(project) }
    menu.chatAction("New chat", enabled: sidebar.canWriteSidebar) { [weak self] in self?.newChat(project.id) }
    menu.chatAction("Copy path") { SourceList.copy(project.path) }
    if sidebarProjectPin != nil {
      let pin = project.pinnedAt == nil
      menu.chatAction(pin ? "Pin project" : "Unpin project", enabled: sidebar.canWriteSidebar) { [weak self] in
        guard let self, sidebar.canWriteSidebar, let pinProject = sidebarProjectPin else { return }
        runSidebarRequest { try await pinProject(project.id, pin) }
      }
      menu.items.last?.image = s.symbol(pin ? "pin" : "pin.slash")
    }
    #if !FOX_STORE
      menu.chatAction("Project settings", enabled: owner != nil) { [weak self] in
        self?.owner?.root.openSettings(.projects, project: project.id)
      }
      menu.items.last?.image = s.symbol("gearshape")
    #endif
    return menu
  }

  func openSidebarProjectTabs(_ project: Project) {
    if let tab = ([tabs.active].compactMap { $0 } + Array(tabs.ids.reversed())).first(where: { id in
      guard case .chat(let chat) = tabs.focused(in: id) else { return false }
      return drafts[chat]?.newChat?.projectID == project.id
        || shell.chats.contains { $0.id == chat && $0.projectID == project.id }
    }) {
      selectTab(tab)
    } else if let recent = shell.chats.filter({ $0.projectID == project.id }).max(by: { $0.updatedAt < $1.updatedAt }) {
      open(recent.id)
    } else if sidebar.canWriteSidebar {
      newChat(project.id)
    }
  }

  func showCustomSidebarSnooze(_ chats: [Chat]) {
    guard let window else { return }
    let picker = NSDatePicker()
    picker.datePickerStyle = .textFieldAndStepper
    picker.datePickerElements = [.yearMonthDay, .hourMinute]
    picker.minDate = .now
    picker.dateValue = .now.addingTimeInterval(3600)
    picker.sizeToFit()
    let alert = NSAlert()
    alert.messageText = "Snooze until"
    alert.accessoryView = picker
    alert.addButton(withTitle: "Snooze")
    alert.addButton(withTitle: "Cancel")
    alert.beginSheetModal(for: window) { [weak self] response in
      guard response == .alertFirstButtonReturn, picker.dateValue > .now else { return }
      self?.mutateSidebar("thread.snooze", chats: chats, until: picker.dateValue)
    }
  }
}


extension Workspace {
  func returnSidebarChatToMainWindow(_ chat: Chat) {
    let pane = Pane.chat(chat.id)
    guard let root = owner?.root,
      let child = root.children.first(where: { $0.workspace.tabs.containing(pane) != nil }),
      let source = child.workspace.tabs.containing(pane)
    else { return }
    let workspace = root.workspace
    let other = child.workspace
    if let draft = other.drafts.removeValue(forKey: chat.id) { workspace.drafts[chat.id] = draft }
    if let host = other.panes.removeValue(forKey: pane) ?? other.parked.removeValue(forKey: pane) {
      host.removeFromSuperview()
      workspace.bindPane(host, to: pane)
      workspace.parked[pane] = host
    }
    other.extract(source, pane)
    other.displayTab()
    workspace.open(chat.id)
    if other.tabs.ids.isEmpty { child.main.close() }
    if workspace.live { root.main.makeKeyAndOrderFront(nil) }
  }
}
