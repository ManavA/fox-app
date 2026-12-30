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
