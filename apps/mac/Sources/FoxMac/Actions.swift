import AppKit
import FoxKit

extension NSView {
  func prompt(
    _ title: String, _ hint: String, _ initial: String = "", submit: String = "Save",
    done: @escaping (String) -> Void
  ) {
    guard let window else { return }
    let panel = NSAlert()
    panel.messageText = title
    panel.informativeText = hint
    let field = NSTextField(string: initial)
    field.frame = NSRect(x: 0, y: 0, width: 350, height: 26)
    field.setAccessibilityLabel(title)
    panel.accessoryView = field
    panel.addButton(withTitle: submit)
    panel.addButton(withTitle: "Cancel")
    panel.window.initialFirstResponder = field
    panel.beginSheetModal(for: window) { response in
      let value = field.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
      if response == .alertFirstButtonReturn && !value.isEmpty { done(value) }
    }
  }
}

extension Workspace {
  func dispatch(_ command: FoxCommand, then: (() -> Void)? = nil) {
    guard connected else { return }
    report("")
    Task {
      do {
        try await server.send(command)
        then?()
      } catch { report(error.localizedDescription) }
    }
  }
  func addProject() {
    guard connected else { return }
    #if !FOX_STORE
      if let setup = owner?.root.localSetup { setup.openProject(); return }
    #endif
    prompt("Add Project", "Enter an existing folder on the connected server.", "~/", submit: "Add")
    { [weak self] value in
      guard let self else { return }
      Task {
        do {
          let path = value.hasSuffix("/") ? String(value.dropLast()) : value
          let entries = try await server.folders(path)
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
            self.newChat(id)
          }
        } catch { report(error.localizedDescription) }
      }
    }
  }
  func rename(_ chat: Chat) {
    prompt("Rename Chat", "Choose a name for this conversation.", chat.title, submit: "Rename") {
      [weak self] value in
      self?.dispatch(.rename(chat.id, title: value))
    }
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
    if palette != nil {
      hidePalette()
    } else if overlay {
      toggleSidebar()
    } else if zoomed != nil {
      toggleZoom(selected)
    } else if focused?.editor.string.isEmpty == true && focused?.working == true {
      focused?.stopRun()
    }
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
extension Workspace {
  func stopGroup(_ id: String) {
    let team = shell.team(id)
    guard connected, let window, let lead = team.first else {
      report("Select an agent group first.")
      return
    }
    let alert = NSAlert()
    alert.messageText = "Stop " + lead.title + " and its workers?"
    alert.informativeText = team.dropFirst().map(\.title).joined(separator: "\n")
    alert.addButton(withTitle: "Cancel")
    alert.addButton(withTitle: "Stop All")
    alert.beginSheetModal(for: window) { [weak self] result in
      guard let self, result == .alertSecondButtonReturn, connected else { return }
      Task {
        var failed = [String]()
        for chat in team where chat.status == .working || chat.needsYou {
          guard
            shell.chats.contains(where: { $0.id == chat.id && $0.activeRunID == chat.activeRunID })
          else {
            failed.append(chat.title)
            continue
          }
          do { try await server.send(.stop(chat.id)) } catch { failed.append(chat.title) }
        }
        if !failed.isEmpty { report("Could not stop " + failed.joined(separator: ", ")) }
      }
    }
  }
}
