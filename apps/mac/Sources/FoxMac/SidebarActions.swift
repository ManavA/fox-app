import AppKit
import FoxKit

struct SidebarUndo {
  enum Kind: Equatable { case done, archived, snoozed, unpinned, removed(String) }
  static let time = 10
  let kind: Kind
  let targets: Set<String>
  let operations: [@MainActor () async throws -> Void]
}

extension Workspace {
  var sidebarUndoLabel: String? {
    sidebarUndo.map { notice in
      let count = notice.operations.count
      return switch notice.kind {
      case .done: NativeStrings.counted(count, one: "Chat marked as done", many: "{count} chats marked as done")
      case .archived: NativeStrings.counted(count, one: "Chat archived", many: "{count} chats archived")
      case .snoozed: NativeStrings.counted(count, one: "Chat snoozed", many: "{count} chats snoozed")
      case .unpinned: NativeStrings.counted(count, one: "Chat unpinned", many: "{count} chats unpinned")
      case .removed(let project): said("%1$@ removed from the list. The files stay.", Self.shortName(project))
      }
    }
  }

  /// The line without the word on the files, for a place too narrow for both.
  var sidebarUndoShortLabel: String? {
    guard case .removed(let project) = sidebarUndo?.kind else { return nil }
    return said("%1$@ removed from the list", Self.shortName(project))
  }

  private static func shortName(_ name: String) -> String { name.count > 28 ? name.prefix(27) + "…" : name }

  var sidebarUndoBlock: String? {
    sidebarUndo?.targets.lazy.compactMap { self.chatWriteBlock($0) }.first
  }

  func presentSidebarUndo(_ kind: SidebarUndo.Kind, targets: Set<String> = [],
    operations: [@MainActor () async throws -> Void]
  ) {
    guard !operations.isEmpty else { return }
    hideMoveNotice(atOnce: true)
    sidebarUndoExpiry?.cancel()
    let earlier = sidebarUndo.flatMap { $0.kind == kind ? $0 : nil }
    sidebarUndo = SidebarUndo(kind: kind, targets: targets.union(earlier?.targets ?? []),
      operations: (earlier?.operations ?? []) + operations)
    sidebarUndoExpiry = Task { [weak self] in
      try? await Task.sleep(for: .seconds(SidebarUndo.time))
      if !Task.isCancelled { self?.sidebarUndo = nil }
    }
  }

  func presentUnpinUndo(_ chat: Chat, local: Bool = false) {
    presentSidebarUndo(.unpinned, targets: [chat.id], operations: [{ [weak self] in
      guard let self else { return }
      if local {
        sidebar.pins.insert(chat.id)
        updateSidebar()
        changed?()
      } else {
        if let request = sidebarOrderWrite { try await request("thread.pin", chat.id, chat.pinOrderKey) }
        else if let pin = sidebar.sharedPin { try await pin(chat, true) }
        if let until = chat.snoozedUntil, until > .now {
          try await sidebarShelfRequest?("thread.snooze", chat.id, until)
        }
      }
    }])
  }

  func undoSidebarSettle(_ chat: Chat) async throws {
    if let restore = sidebarRestoreSettle {
      try await restore(chat.id, chat.unsettledAt)
    } else {
      try await sidebarShelfRequest?("thread.unsettle", chat.id, nil)
    }
    if let key = chat.activeOrderKey {
      try await sidebarOrderWrite?("thread.active.reorder", chat.id, key)
    }
    if chat.pinnedAt != nil {
      try await sidebarOrderWrite?("thread.pin", chat.id, chat.pinOrderKey)
    }
    if let until = chat.snoozedUntil, until > .now {
      try await sidebarShelfRequest?("thread.snooze", chat.id, until)
    }
  }

  func undoSidebarAction() async {
    guard let notice = sidebarUndo else { return }
    if let reason = sidebarUndoBlock { report(reason); return }
    sidebarUndo = nil
    sidebarUndoExpiry?.cancel()
    for operation in notice.operations.reversed() {
      do { try await operation() }
      catch { report(error.localizedDescription) }
    }
  }

  func resetOlderSidebarPage() {
    sidebarOlderTask?.cancel()
    sidebarOlderTask = nil
    sidebarOlderCursors = [:]
    sidebarOlderDone = []
    sidebar.olderSettledLoading = false
    sidebar.olderSettledFailed = false
    sidebar.olderSettledExhausted = false
  }

  /// Older chats come one computer at a time, the one that this window opened with first.
  private func nextOlderShelf(on requested: String? = nil) -> (computer: String, shelf: OlderSettledShelf, projects: [String]?)? {
    let candidates = requested.map { [$0] } ?? ([""] + computers.map(\.id))
    for computer in candidates where !sidebarOlderDone.contains(computer) {
      let sample = ComputerID.any(computer.isEmpty ? nil : computer)
      guard facts(for: sample).connected, let shelf = olderShelf(for: sample) else { continue }
      let projects = sidebar.scope == .all ? nil : shelf.counts.map(\.projectId).filter { id in
        sidebar.scopeContains(shell.projects.first { $0.id == id }.map(isScratch) == true ? nil : id)
      }
      if projects?.isEmpty != true { return (computer, shelf, projects) }
    }
    return nil
  }

  func loadOlderSidebarChats(on requested: String? = nil) async {
    defer { if !Task.isCancelled { sidebarOlderTask = nil } }
    guard !sidebar.olderSettledLoading, let read = sidebarOlderRead,
      let source = nextOlderShelf(on: requested) else { return }
    let (computer, shelf, projects) = source
    sidebar.olderSettledLoading = true
    updateSidebar()
    do {
      let remote = computer.isEmpty ? nil : self.computers.first { $0.id == computer }?.server
      let load = remote.map { remote in
        { try await remote.olderSidebarChats(shelf: $0, before: $1, projectIDs: $2, limit: $3) }
      } ?? read
      let page = try await load(shelf, sidebarOlderCursors[computer] ?? OlderSettledCursor(settledAt: shelf.before), projects, 6)
      guard !Task.isCancelled, olderShelf(for: ComputerID.any(computer.isEmpty ? nil : computer)) == shelf else { return }
      sidebarOlderCursors[computer] = page.next
      if page.next == nil { sidebarOlderDone.insert(computer) }
      sidebar.olderSettledExhausted = nextOlderShelf() == nil
      sidebar.olderSettledLoading = false
      sidebar.olderSettledFailed = false
      var updated = shell
      var known = Set(updated.chats.map(\.id))
      for chat in page.chats where known.insert(chat.id).inserted { updated.chats.append(chat) }
      update(updated)
      sidebar.showLoadedSettled(page.chats.count, computerID: requested)
    } catch {
      guard !Task.isCancelled else { return }
      sidebar.olderSettledLoading = false
      sidebar.olderSettledFailed = true
      updateSidebar()
    }
  }

  var sidebarActionChats: [Chat] {
    guard owner?.cover == nil else { return [] }
    return commandChat.map { [$0] } ?? []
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

  func setSidebarGroup(_ chats: [Chat], group: NamedChatGroup?, using captured: [String: any FoxServer]? = nil) {
    let servers = captured ?? sidebarServers(for: chats)
    Task {
      do {
        for chat in chats {
          guard let remote = servers[chat.id] as? RemoteServer else { continue }
          let group = group.map {
            NamedChatGroup(id: ComputerID.join(ComputerID.computer(chat.id), ComputerID.local($0.id)), name: $0.name, icon: $0.icon)
          }
          guard chat.namedGroup != group else { continue }
          try await remote.groupChat(chat.id, group: group, expected: chat.namedGroup)
        }
      } catch { report(error.localizedDescription) }
    }
  }

  func performSidebarAction(
    _ action: String, chats: [Chat], group: NamedChatGroup? = nil, archiveConfirmed: Bool = false
  ) {
    guard !chats.isEmpty else { return }
    if action == "Copy link" {
      guard let link = chatLink(chats[0]) else { return }
      SourceList.copy(link)
      return
    }
    if let reason = chats.lazy.compactMap({ self.chatWriteBlock($0.id) }).first {
      report(reason)
      return
    }
    if let offline = chats.first(where: { !facts(for: $0.id).connected }) {
      if hasSeveralComputers { report((facts(for: offline.id).name ?? "This computer") + " is not connected.") }
      return
    }
    let servers = sidebarServers(for: chats)
    switch action {
    case "New chat in group": newChat(chats.first?.projectID, group: group)
    case "Archive":
      let archive = { [weak self] in
        guard let self else { return }
        runSidebarRequest {
          var operations: [@MainActor () async throws -> Void] = []
          var targets = Set<String>()
          defer { self.presentSidebarUndo(.archived, targets: targets, operations: operations) }
          let moveOn = self.wayOn(from: chats)
          for chat in chats {
            guard let server = servers[chat.id] else { continue }
            try await server.send(.archive(chat.id))
            self.archived.append(chat.id)
            targets.insert(chat.id)
            let left = moveOn(chat.id)
            operations.append { [weak self] in
              guard let self else { return }
              try await server.send(.unarchive(chat.id))
              archived.removeAll { $0 == chat.id }
              if left { open(chat.id) }
            }
          }
        }
      }
      if p.confirmThreadArchive == true, !archiveConfirmed {
        guard let window else { return }
        let title = chats.count == 1 ? said("Archive “%1$@”?", chats[0].title) : said("Archive %1$@ chats?", String(chats.count))
        GeneralDialog.confirmation(s, title: title, message: "", action: "Archive", perform: archive)
          .present(on: window)
      } else { archive() }
    case "Mark as Read", "Mark read":
      Task {
        do {
          for chat in chats {
            if let server = servers[chat.id] { try await server.send(.markRead(chat.id, true)) }
          }
        } catch { report(error.localizedDescription) }
      }
    case "New Group…", "New group…", "Rename Group…", "Rename group…":
      let group = ["Rename Group…", "Rename group…"].contains(action) ? group : nil
      prompt(action, "Choose a name for this group.", group?.name ?? "") { [weak self] name in
        guard let self else { return }
        let clean = name.unicodeScalars.filter { !CharacterSet.controlCharacters.contains($0) }
        let title = String(String.UnicodeScalarView(clean).prefix(80))
        guard !title.isEmpty else { return }
        setSidebarGroup(chats, group: .init(id: group?.id ?? UUID().uuidString, name: title, icon: group?.icon), using: servers)
      }
    case "Add to Group…", "Add to group…", "Move to group…":
      let groups = Dictionary(shell.chats.compactMap(\.namedGroup).map { ($0.id, $0) },
        uniquingKeysWith: { first, _ in first })
      let actions = groups.values.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
        .map { group in
          Command("Group", group.name) { [weak self] in self?.setSidebarGroup(chats, group: group, using: servers) }
        }
      let create = Command("Group", "New Group…") { [weak self] in
        self?.performSidebarAction("New Group…", chats: chats)
      }
      showSidebarChoices([create] + actions, title: "Add to Group")
    case "Dissolve Group", "Dissolve group", "Remove from Group", "Remove from group":
      setSidebarGroup(chats, group: nil, using: servers)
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
    case "Mark done":
      mutateSidebar("thread.settle", chats: chats)
    case "Not done", "Not done":
      mutateSidebar("thread.unsettle", chats: chats)
    case "Custom…":
      showCustomSidebarSnooze(chats)
    case "Regenerate title":
      let targets = chats.compactMap { chat -> (String, RemoteServer)? in
        guard let remote = servers[chat.id] as? RemoteServer, sidebarRegenerating.insert(chat.id).inserted else { return nil }
        return (chat.id, remote)
      }
      runSidebarRequest {
        defer { self.sidebarRegenerating.subtract(targets.map { $0.0 }) }
        for (id, remote) in targets { try await remote.regenerateSidebarTitle(id) }
      }
    case "Move to project…":
      guard let remote = servers[chats[0].id] as? RemoteServer else { return }
      moveChatToProject(chats[0], via: remote)
    case "Turn into project":
      guard let remote = servers[chats[0].id] as? RemoteServer else { return }
      runSidebarRequest {
        try await remote.adoptSidebarChat(chats[0].id)
        self.report("Project created")
      }
    case "Continue on another computer…":
      guard let remote = servers[chats[0].id] as? RemoteServer else { return }
      continueSidebarChat(chats[0], via: remote)
    case "Open in program", "Continue in Fox view": toggleProgram(of: chats[0].id)
    case "Save as skill…":
      guard let remote = servers[chats[0].id] as? RemoteServer else { return }
      saveChatAsSidebarSkill(chats[0], via: remote)
    case "Delete", "Delete…":
      if let window, chats.count == 1, mayOwnFolderCopy(chats[0]) {
        askToDeleteFolderCopy(chats[0], on: window)
        return
      }
      if p.confirmThreadDelete == false {
        deleteSidebarChats(chats, using: servers)
        return
      }
      guard let window else { return }
      let title = chats.count == 1 ? said("Delete “%1$@”?", chats[0].title) : said("Delete %1$@ chats?", String(chats.count))
      GeneralDialog.confirmation(s, title: title, message: Self.deleteWords(chats.count),
        action: "Delete", destructive: true) { [weak self] in self?.deleteSidebarChats(chats, using: servers) }
        .present(on: window)
    default: break
    }
  }

  func mutateSidebar(_ action: String, chats: [Chat], until: Date? = nil) {
    guard chats.allSatisfy({ mayOperate($0.id) }), sidebarShelfRequest != nil else { return }
    Task { await saveSidebarShelf(action, chats: chats, until: until) }
  }

  /// Opens the next chat of the list once the open one is put away. The answer says whether it moved.
  private func wayOn(from chats: [Chat]) -> (String) -> Bool {
    let leaving = Set(chats.map(\.id)), originTab = tabs.active
    let visible = sidebar.entries.compactMap(\.chat)
    guard let origin = current, leaving.contains(origin.id),
      let index = visible.firstIndex(where: { $0.id == origin.id }) ?? visible.indices.last
    else { return { _ in false } }
    let next = (visible.dropFirst(index + 1) + visible.prefix(index)).map(\.id).filter { !leaving.contains($0) }
    return { [weak self] id in
      guard let self, id == origin.id, tabs.active == originTab, current?.id == id else { return false }
      let target = next.first { id in
        !self.sidebarParking.contains(id) && self.shell.chats.contains {
          $0.id == id && !SourceList.Filter.snoozed.includes($0) && !SourceList.Filter.settled.includes($0)
        }
      }
      if let target { open(target) } else { newChat(origin.projectID) }
      return true
    }
  }

  func saveSidebarShelf(_ action: String, chats: [Chat], until: Date? = nil) async {
    guard chats.allSatisfy({ mayOperate($0.id) }), let request = sidebarShelfRequest else { return }
    let chats = chats.filter { sidebarParking.insert($0.id).inserted }
    let parked = Set(chats.map(\.id))
    defer { sidebarParking.subtract(parked) }
    let movingToShelf = action == "thread.snooze" || action == "thread.settle"
    let moveOn = wayOn(from: movingToShelf ? chats : [])
    var undo: [@MainActor () async throws -> Void] = []
    var targets = Set<String>()
    for chat in chats {
      do {
        try await request(action, chat.id, until)
        if action == "thread.settle" {
          targets.insert(chat.id)
          undo.append { [weak self] in try await self?.undoSidebarSettle(chat) }
        } else if action == "thread.snooze" {
          targets.insert(chat.id)
          undo.append {
            if let previous = chat.snoozedUntil, previous > .now {
              try await request("thread.snooze", chat.id, previous)
            } else {
              try await request("thread.unsnooze", chat.id, nil)
            }
          }
        }
        _ = moveOn(chat.id)
      } catch {
        report(error.localizedDescription)
      }
    }
    presentSidebarUndo(action == "thread.settle" ? .done : .snoozed, targets: targets, operations: undo)
  }

  static func deleteWords(_ count: Int) -> String {
    NativeStrings.counted(count, one: "This deletes the chat for good.", many: "This deletes {count} chats for good.")
  }

  private func sidebarServers(for chats: [Chat]) -> [String: any FoxServer] {
    chats.reduce(into: [:]) { $0[$1.id] = commandServer(for: $1.id) }
  }

  func deleteSidebarChats(_ chats: [Chat], using servers: [String: any FoxServer]) {
    Task {
      for chat in chats {
        guard let server = servers[chat.id] else { continue }
        do { try await server.send(.delete(chat.id)) }
        catch { report(error.localizedDescription, in: chat.id); return }
      }
    }
  }

  func showSidebarChoices(_ actions: [Command], title: String) {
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
    menu.chatAction("New chat", enabled: mayOperate(project.id)) { [weak self] in self?.newChat(project.id) }
    menu.chatAction(NativeStrings.text("Open terminal"), enabled: mayOperate(project.id)
      && facts(for: project.id).permissions.contains("terminal:operate")) { [weak self] in self?.openProjectTerminal(project) }
    if facts(for: project.id).destination?.local != false, ComputerID.computer(project.id) == nil {
      menu.chatAction(NativeStrings.text("Show in Finder")) { Outside.showInFinder([URL(filePath: project.path)]) }
    }
    menu.chatAction("Copy path") { SourceList.copy(project.path) }
    if sidebarProjectPin != nil {
      let pin = project.pinnedAt == nil
      menu.chatAction(pin ? "Pin project" : "Unpin project", enabled: mayOperate(project.id)) { [weak self] in
        guard let self, mayOperate(project.id), let pinProject = sidebarProjectPin else { return }
        runSidebarRequest { try await pinProject(project.id, pin) }
      }
      menu.items.last?.image = s.symbol(pin ? "pin" : "pin.slash")
    }
    menu.chatAction("Project settings", enabled: owner != nil) { [weak self] in
      self?.showSidebarProjectSettings(project)
    }
    menu.items.last?.image = s.symbol("gearshape")
    if projectChange(project) != nil {
      menu.addItem(.separator())
      menu.chatAction(NativeStrings.text("Remove from the list"), enabled: mayOperate(project.id)) { [weak self] in self?.removeFromList(project) }
      menu.items.last?.toolTip = NativeStrings.text("Chats and files stay. Add the folder again to bring it back.")
    }
    return menu
  }

  private func projectChange(_ project: Project) -> (([String: JSONValue]) async throws -> Void)? {
    if let sidebarProjectChange { return sidebarProjectChange }
    guard let remote = server(for: project.id) as? RemoteServer else { return nil }
    return { try await remote.changeProject($0) }
  }

  /// Hides the project. Its chats and its folder stay.
  func removeFromList(_ project: Project) {
    guard let change = projectChange(project) else { return }
    runSidebarRequest {
      try await change(ProjectSettingsValues.command("project.update", project: ComputerID.local(project.id), fields: ["archived": .bool(true)]))
      self.markRemoved(project.id, true)
      self.presentSidebarUndo(.removed(project.name), operations: [{ [weak self] in try await self?.bringBack(project.id) }])
    }
  }

  /// Lists a removed project again, with its chats.
  func bringBack(_ id: String) async throws {
    guard let project = shell.projects.first(where: { $0.id == id }), project.archivedAt != nil else { return }
    guard let change = projectChange(project) else { throw FoxClientError.rejected("The project is unavailable.") }
    try await change(ProjectSettingsValues.command("project.update", project: ComputerID.local(id), fields: ["archived": .bool(false)]))
    markRemoved(id, false)
  }

  private func markRemoved(_ id: String, _ removed: Bool) {
    guard let index = shell.projects.firstIndex(where: { $0.id == id }),
      (shell.projects[index].archivedAt != nil) != removed else { return }
    var state = shell
    state.projects[index].archivedAt = removed ? .now : nil
    update(state)
  }

  /// The project of this folder. A removed one counts too, the listed one comes first.
  func project(at path: String, on computer: String?) -> Project? {
    let wanted = folderKey(path, on: computer)
    let same = shell.projects.filter { ComputerID.computer($0.id) == computer && folderKey($0.path, on: computer) == wanted }
    return same.first { $0.archivedAt == nil } ?? same.first
  }

  private func folderKey(_ path: String, on computer: String?) -> String {
    let full = computer == nil ? (path as NSString).expandingTildeInPath : path
    let clean = full.count > 1 && (full.hasSuffix("/") || full.hasSuffix("\\")) ? String(full.dropLast()) : full
    return clean.contains("\\") ? clean.lowercased() : clean
  }

  /// Adding the folder of a removed project brings that project back. The server allows one project for a folder.
  func listedProject(at path: String, on computer: String?) async throws -> Project? {
    guard let known = project(at: path, on: computer) else { return nil }
    try await bringBack(known.id)
    return shell.projects.first { $0.id == known.id } ?? known
  }

  func addProject(at path: String, named name: String, on computer: String? = nil, createRoot: Bool? = nil,
    server: any FoxServer) async throws -> String {
    if let known = try await listedProject(at: path, on: computer) { return known.id }
    let id = ComputerID.join(computer, UUID().uuidString)
    try await server.send(.newProject(id: id, title: name, path: path, createRoot: createRoot))
    return id
  }

  private func openProjectTerminal(_ project: Project) {
    closePage(focusing: false)
    launchWorkspaceTerminal(project, kind: "terminal", agent: nil, model: nil)
  }

  private func showSidebarProjectSettings(_ project: Project) {
    #if FOX_STORE
      guard let window, window.attachedSheet == nil else { return }
      let canRename = mayOperate(project.id) && server is RemoteServer
      let form = SettingsForm(s, title: "Project settings", verb: canRename ? "Save" : "Done", language: p.language)
      form.note(project.path)
      let name = canRename ? form.field("Project name", value: project.name) : nil
      if name == nil { form.note(project.name) }
      if let web = facts(for: project.id).destination.map({ Self.sidebarProjectWebURL(project, destination: $0) }) {
        form.dialog.button("Open Project Settings in Browser") { [weak form] in
          form?.dismiss()
          Outside.open(web)
        }
      }
      form.present(on: window) { [weak self] in
        guard let self, let name, mayOperate(project.id), let remote = server as? RemoteServer else { return nil }
        let title = name.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !title.isEmpty, title != project.name else { return nil }
        runSidebarRequest { try await remote.updatePaletteProject(project.id, title: title) }
        return nil
      }
    #else
      owner?.root.openSettings(.projects, project: project.id)
    #endif
  }

  static func sidebarProjectWebURL(_ project: Project, destination: Destination) -> URL {
    let path = project.path.trimmingCharacters(in: .whitespacesAndNewlines)
    let root = path.drop(while: { $0 == "/" }).isEmpty ? path : String(path.reversed().drop(while: { $0 == "/" }).reversed())
    let key = project.repositoryKey ?? destination.environmentID + ":" + root
    // A route key can contain a colon and forward slashes, so encode it as one segment.
    let unreserved = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-._~")
    var components = URLComponents(url: destination.base.appending(path: "projects"), resolvingAgainstBaseURL: false)!
    components.percentEncodedPath += "/" + (key.addingPercentEncoding(withAllowedCharacters: unreserved) ?? "")
    return components.url!
  }

  func openSidebarProjectTabs(_ project: Project) {
    if let tab = ([tabs.active].compactMap { $0 } + Array(tabs.ids.reversed())).first(where: { id in
      guard case .chat(let chat) = tabActionTarget(id) else { return false }
      return drafts[chat]?.newChat?.projectID == project.id
        || shell.chats.contains { $0.id == chat && $0.projectID == project.id }
    }) {
      selectTab(tab)
    } else if let recent = shell.chats.filter({ $0.projectID == project.id }).max(by: { $0.updatedAt < $1.updatedAt }) {
      open(recent.id)
    } else if mayOperate(project.id) {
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
    picker.isBezeled = false
    picker.drawsBackground = false
    picker.font = s.soft(14)
    picker.textColor = s.text
    picker.setAccessibilityLabel(NativeStrings.text("Snooze until"))
    let dialog = GeneralDialog.ask(s, title: "Snooze until", symbol: "moon.zzz",
      buttons: [("Cancel", .cancel), ("Snooze", .primary)]) { [weak self] pressed in
      guard pressed == 1, picker.dateValue > .now else { return }
      self?.mutateSidebar("thread.snooze", chats: chats, until: picker.dateValue)
    }
    dialog.add(picker, height: ceil(picker.fittingSize.height), width: ceil(picker.fittingSize.width))
    dialog.present(on: window)
  }
}


extension Workspace {
  func leaveWindow() {
    guard let child = owner, child.parent != nil else { return }
    for id in tabs.layouts.values.flatMap(\.leaves).compactMap({ if case .chat(let id) = $0 { id } else { nil } }) {
      returnChatToMainWindow(id)
    }
    if !tabs.ids.isEmpty {
      tabs.ids.reversed().forEach { tabs.close($0, remembering: true) }
      child.main.close()
    }
  }

  func returnSidebarChatToMainWindow(_ chat: Chat) { returnChatToMainWindow(chat.id) }

  func returnChatToMainWindow(_ id: String) {
    let pane = Pane.chat(id)
    guard let root = owner?.root,
      let child = root.children.first(where: { $0.workspace.tabs.containing(pane) != nil }),
      let source = child.workspace.tabs.containing(pane)
    else { return }
    let workspace = root.workspace
    let other = child.workspace
    if let draft = other.drafts.removeValue(forKey: id) { workspace.drafts[id] = draft }
    if let host = other.panes.removeValue(forKey: pane) ?? other.parked.removeValue(forKey: pane) {
      host.removeFromSuperview()
      workspace.bindPane(host, to: pane)
      workspace.parked[pane] = host
    }
    other.extract(source, pane)
    other.displayTab()
    workspace.open(id)
    if other.tabs.ids.isEmpty { child.main.close() }
    if workspace.live { root.main.makeKeyAndOrderFront(nil) }
  }
}
