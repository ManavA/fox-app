import AppKit
import FoxKit

extension NSWindow {
  var dialogStyle: Style {
    func workspace(in view: NSView) -> Workspace? {
      (view as? Workspace) ?? view.subviews.lazy.compactMap(workspace).first
    }
    return contentView.flatMap(workspace)?.s ?? Style(Preferences())
  }
}

extension NSView {
  func prompt(
    _ title: String, _ hint: String, _ initial: String = "", submit: String = "Save",
    done: @escaping (String) -> Void
  ) {
    guard let window else { return }
    GeneralDialog.question(window.dialogStyle, title: title, message: hint, initial: initial, action: submit, done: done)
      .dialog.present(on: window)
  }
}

extension Workspace {
  func dispatch(_ command: FoxCommand, then: (() -> Void)? = nil) {
    guard facts(for: command.subject ?? hereID).connected else { return }
    let chat = noticeChat
    report("", in: chat)
    Task {
      do {
        try await server.send(command)
        then?()
      } catch { report(error.localizedDescription, in: chat) }
    }
  }
  func addProject() {
    guard here.connected else { return }
    if hereServer is RemoteServer, live { showProjectPanel() } else { addProjectFolder() }
  }

  func addProjectFolder() {
    guard here.connected else { return }
    if let remote = hereServer as? RemoteServer, live {
      Task { [weak self] in
        let preferences = try? await remote.hostPreferences()
        guard let self, (hereServer as? RemoteServer) === remote else { return }
        let base = preferences?.addProjectBaseDirectory ?? ""
        let start = base.isEmpty ? "~/" : base
        #if !FOX_STORE
          if let setup = owner?.root.localSetup { setup.openProject(startingAt: start); return }
        #endif
        let suffix = start.hasSuffix("/") || start.hasSuffix("\\") ? "" : start.contains("\\") ? "\\" : "/"
        browseServerFolders(remote, initial: start + suffix)
      }
      return
    }
    #if !FOX_STORE
      if let setup = owner?.root.localSetup { setup.openProject(); return }
    #endif
    if let remote = hereServer as? any ServerFolderReader {
      browseServerFolders(remote)
      return
    }
    prompt("Add Project", "Enter an existing folder on the connected server.", "~/", submit: "Add")
    { [weak self] value in
      guard let self else { return }
      Task {
        do {
          let path = value.hasSuffix("/") ? String(value.dropLast()) : value
          let entries = try await hereServer.folders(path)
          guard
            let folder = entries.first(where: {
              $0.fullPath == path
                || ($0.name == (path as NSString).lastPathComponent && path.hasPrefix("~/"))
            })
          else {
            report("Folder not found. Enter the full server path.")
            return
          }
          let id = UUID().uuidString
          dispatch(.newProject(id: id, title: folder.name, path: folder.fullPath)) {
            self.openAddedProject(id)
          }
        } catch { report(error.localizedDescription) }
      }
    }
  }
  func browseServerFolders(_ remote: any ServerFolderReader, initial: String = "~/",
    register: ((String) -> Void)? = nil, choiceTitle: String = "Add",
    allowCreation: Bool = false, relativeTo: String? = nil
  ) {
    overlay = false
    palette?.removeFromSuperview()
    let view = Palette(s, [], allowCreation ? "Local folder" : "Browse Server Folders")
    view.field.stringValue = initial
    view.dismiss = { [weak self] in self?.hidePalette() }
    view.search = { [weak self, weak view] input in
      guard let view else { return }
      view.searchTask?.cancel()
      view.showResults([], empty: "Loading folders…")
      view.searchTask = Task { [weak self, weak view] in
        do {
          try await Task.sleep(for: .milliseconds(120))
          let path = input.trimmingCharacters(in: .whitespacesAndNewlines)
          var query = path.isEmpty ? "~/" : path
          if allowCreation && !query.hasPrefix("~") && !query.hasPrefix("/") && !query.hasPrefix("\\")
            && query.range(of: #"^[A-Za-z]:[/\\]"#, options: .regularExpression) == nil {
            guard let relativeTo else {
              view?.showResults([], empty: "Relative paths require an active project.")
              return
            }
            let separator = relativeTo.hasPrefix("/") ? "/" : "\\"
            query = relativeTo + separator + query
          }
          let directoryQuery = query == "~" || query.hasSuffix("/") || query.hasSuffix("\\")
          let result: ServerFolders
          let targetQuery: String
          do {
            result = try await remote.browseFolders(query)
            targetQuery = query
          } catch where allowCreation && directoryQuery && query != "~" {
            guard !Task.isCancelled else { return }
            let withoutTrailingSeparator = query.replacingOccurrences(of: #"[\\/]+$"#, with: "", options: .regularExpression)
            guard !withoutTrailingSeparator.isEmpty, withoutTrailingSeparator != "~" else { throw error }
            result = try await remote.browseFolders(withoutTrailingSeparator)
            targetQuery = withoutTrailingSeparator
          }
          guard !Task.isCancelled else { return }
          let parent = result.parentPath
          let separator = parent.hasPrefix("/") ? "/" : "\\"
          let insideDirectory = targetQuery == "~" || targetQuery.hasSuffix("/") || targetQuery.hasSuffix("\\")
          var actions = [Command]()
          if let target = result.projectFolder(for: targetQuery, allowCreation: allowCreation),
            register != nil && !allowCreation || DraftProjectDialog.isProjectFolder(target.path) {
            let mode = target.creates ? "Create & Add" : choiceTitle
            let subtitle = allowCreation ? target.path : ""
            actions.append(Command("Project", mode + " “" + target.name + "”", subtitle: subtitle) { [weak self] in
              guard let self else { return }
              if let register {
                hidePalette()
                register(target.path)
                return
              }
              openFolder(target.path, named: target.name, on: ComputerID.computer(hereID), createRoot: target.creates)
            })
          }
          if insideDirectory {
            let parts = parent.split(separator: Character(separator))
            if let last = parts.last, parts.count > 1 || separator == "/" {
              let up = String(parent.dropLast(last.count))
              actions.append(Command("Folder", "Enclosing Folder") { [weak self] in
                self?.browseServerFolders(remote, initial: up, register: register, choiceTitle: choiceTitle,
                  allowCreation: allowCreation, relativeTo: relativeTo)
              })
            }
          }
          actions += DraftProjectDialog.shown(result.entries, for: targetQuery).map { folder in
            Command("Folder", folder.name + separator) { [weak self] in
              self?.browseServerFolders(remote, initial: folder.fullPath + separator, register: register, choiceTitle: choiceTitle,
                  allowCreation: allowCreation, relativeTo: relativeTo)
            }
          }
          view?.showResults(actions, empty: "No folders match this path.")
        } catch {
          if !Task.isCancelled { view?.showResults([], empty: error.localizedDescription) }
        }
      }
    }
    palette = view
    addSubview(view)
    view.search?(initial)
    needsLayout = true
    layoutSubtreeIfNeeded()
    window?.makeFirstResponder(view.field)
  }

  func archive(_ chat: Chat) {
    dispatch(.archive(chat.id)) { [weak self] in self?.archived.append(chat.id) }
  }
  func restoreLast() {
    guard let id = archived.last else {
      report("No chats archived in this session.")
      return
    }
    dispatch(.unarchive(id)) { [weak self] in
      self?.archived.removeAll { $0 == id }
      self?.open(id)
    }
  }
  override func swipe(with event: NSEvent) {
    guard event.deltaX != 0 else { return }
    performCommand(event.deltaX > 0 ? "Previous Tab" : "Next Tab")
  }
  override func cancelOperation(_ sender: Any?) {
    if !handleEscape() { super.cancelOperation(sender) }
  }
}

extension ServerFolders {
  func projectFolder(for query: String, allowCreation: Bool) -> (path: String, name: String, creates: Bool)? {
    let separator = parentPath.hasPrefix("/") ? "/" : "\\"
    let separators = separator == "/" ? "/" : "/\\"
    let split: (String) -> [Substring] = { path in path.split { separators.contains($0) } }
    if query == "~" || query.hasSuffix("/") || (separator == "\\" && query.hasSuffix("\\")) {
      return (path: parentPath, name: split(parentPath).last.map(String.init) ?? parentPath, creates: false)
    }
    guard let name = split(query).last.map(String.init) else { return nil }
    if let match = entries.first(where: { $0.name == name }) {
      return (path: match.fullPath, name: match.name, creates: false)
    }
    guard allowCreation, name != ".", name != ".." else { return nil }
    let base = parentPath.hasSuffix(separator) ? parentPath : parentPath + separator
    return (path: base + name, name: name, creates: true)
  }
}

extension ShellState {
  var agentTree: [(Chat, Int)] {
    guard !groups.isEmpty else { return [] }
    let children = Dictionary(uniqueKeysWithValues: groups.map { ($0.id, $0.workerIDs) })
    let rows = Dictionary(uniqueKeysWithValues: chats.map { ($0.id, $0) })
    let workers = Set(groups.flatMap(\.workerIDs))
    var seen = Set<String>()
    var result = [(Chat, Int)]()
    for group in groups where !workers.contains(group.id) {
      var stack = [(group.id, 0)]
      while let (id, depth) = stack.popLast() {
        guard let row = rows[id], seen.insert(id).inserted else { continue }
        result.append((row, depth))
        for child in (children[id] ?? []).reversed() { stack.append((child, depth + 1)) }
      }
    }
    return result
  }
  func team(_ id: String) -> [Chat] {
    let tree = agentTree
    guard let index = tree.firstIndex(where: { $0.0.id == id }),
      let start = tree[...index].lastIndex(where: { $0.1 == 0 })
    else { return [] }
    return [tree[start].0] + tree.dropFirst(start + 1).prefix { $0.1 > 0 }.map { $0.0 }
  }
}
extension FoxCommand {
  /// What names the computer that runs the command.
  var subject: String? {
    switch self {
    case .stop(let id), .archive(let id), .unarchive(let id), .markRead(let id, _), .rename(let id, _): id
    case .closeTerminal(let ref), .renameTerminal(let ref, _): ref.chatID
    default: nil
    }
  }
}
protocol GroupStopper: FoxServer {
  func workGroups() async throws -> WorkGroups
  func stopWorkGroup(_ group: String) async throws
}
extension RemoteServer: GroupStopper {}

extension Workspace {
  func stopTeam(_ team: [Chat], via server: any FoxServer) async {
    let active = team.filter { $0.status == .working || $0.needsYou }
    let ids = Set(team.map { ComputerID.local($0.id) }), here = noticeChat
    report(active.count == 1 ? NativeStrings.text("Stopping 1 agent…") : said("Stopping %1$@ agents…", String(active.count)), in: here)
    var failed = [String](), covered = Set<String>()
    if let server = server as? any GroupStopper {
      do {
        for group in try await server.workGroups().swarms
        where group.stoppedAt == nil && ids.contains(ComputerID.local(group.leadThreadId)) {
          try await server.stopWorkGroup(group.swarmId)
          covered.formUnion(group.workers.compactMap(\.threadId).map(ComputerID.local))
        }
      } catch { failed.append(team.first?.title ?? "") }
    }
    for chat in active where !covered.contains(ComputerID.local(chat.id)) {
      do { try await server.send(.stop(chat.id)) } catch { failed.append(chat.title) }
    }
    report(failed.isEmpty ? said("%1$@ stopped", String(active.count))
      : said("Could not stop %1$@", Set(failed).sorted().joined(separator: ", ")), in: here)
  }

  func stopGroup(_ id: String) {
    let team = shell.team(id)
    guard let window, window.attachedSheet == nil, let lead = team.first else {
      report("Select an agent group first.")
      return
    }
    if let reason = chatWriteBlock(lead.id) { report(reason); return }
    guard mayOperate(lead.id) else { report("Connect to a computer first."); return }
    let computer = computer(for: lead.id)
    let target = computer?.server ?? server
    let place = facts(for: lead.id).name ?? NativeStrings.text("This computer")
    GeneralDialog.ask(s, title: said("Stop “%1$@” and its workers?", lead.title),
      message: ([place] + team.dropFirst().map(\.title)).joined(separator: "\n"), symbol: "stop.fill", hue: .red,
      buttons: [("Cancel", .cancel), ("Stop All", .danger)]) { [weak self] pressed in
      guard let self, pressed == 1 else { return }
      guard self.computer(for: lead.id) === computer, self.mayOperate(lead.id) else {
        self.report(self.chatWriteBlock(lead.id) ?? "Connect to a computer first.")
        return
      }
      Task { await self.stopTeam(team, via: target) }
    }.present(on: window)
  }
}
