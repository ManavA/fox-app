import AppKit
import FoxKit

extension SourceList {
  var isRenaming: Bool { renaming?.field.currentEditor() != nil }

  /// Edits the title of a row in its place. False when the row is not in the list.
  @discardableResult func beginRename(_ id: String) -> Bool {
    guard window != nil, let row = entries.firstIndex(where: { $0.chat?.id == id }), let chat = entries[row].chat else { return false }
    table.scrollRowToVisible(row)
    let field = WorkspaceNameField(chat.title, label: NativeStrings.text("Chat name"), style: s, returnFocus: table) { [weak self] name in
      let name = String(name.trimmingCharacters(in: .whitespacesAndNewlines).prefix(128)).trimmingCharacters(in: .whitespacesAndNewlines)
      guard let self, !name.isEmpty, name != chat.title else { return }
      pendingNames[id] = (chat.title, name)
      update(shell, active)
      saveName?(chat, name)
    }
    renaming?.field.removeFromSuperview()
    renaming = (id, field)
    table.addSubview(field)
    placeRename()
    field.begin()
    return true
  }

  /// The list draws its rows anew while someone types, so the field belongs to the table and follows its row.
  func placeRename() {
    guard let renaming else { return }
    guard renaming.field.superview === table else { self.renaming = nil; return }
    guard let row = entries.firstIndex(where: { $0.chat?.id == renaming.id }) else {
      window?.makeFirstResponder(table)
      return
    }
    let rect = table.rect(ofRow: row)
    let name = (table.view(atColumn: 0, row: row, makeIfNecessary: true) as? NSTableCellView).flatMap(nameFrame)
      ?? rect.insetBy(dx: SidebarAction.projectLabelX, dy: 4)
    let height: CGFloat = 20
    renaming.field.frame = NSRect(x: name.minX - 4, y: floor(name.midY - height / 2), width: rect.maxX - name.minX - 4, height: height)
    renaming.field.wantsLayer = true
    renaming.field.layer?.zPosition = 2
  }

  /// The new name shows at once and stays until the server sends it or refuses it.
  func withPendingNames(_ shell: ShellState) -> ShellState {
    guard !pendingNames.isEmpty else { return shell }
    var shell = shell
    for index in shell.chats.indices {
      let id = shell.chats[index].id
      guard let pending = pendingNames[id] else { continue }
      if [pending.old, pending.new].contains(shell.chats[index].title) { shell.chats[index].title = pending.new }
      else { pendingNames[id] = nil }
    }
    return shell
  }
}

extension Workspace {
  /// In the row when it can be seen, else on the tab.
  func rename(_ chat: Chat) {
    if let reason = chatWriteBlock(chat.id) { report(reason); return }
    if !sidebarFolded, page == nil, sidebar.beginRename(chat.id) { return }
    if let tab = tabs.containing(.chat(chat.id)), tabSubject(tab) == .chat(chat.id), canPerform(.rename, on: tab) {
      if tab != tabs.active { selectTab(tab) }
      layoutSubtreeIfNeeded()
      perform(.rename, on: tab)
      return
    }
    prompt("Rename Chat", "Choose a name for this conversation.", chat.title, submit: "Rename") {
      [weak self] value in self?.saveName(chat, value)
    }
  }

  func saveName(_ chat: Chat, _ name: String) {
    if let reason = chatWriteBlock(chat.id) { report(reason); return }
    guard mayOperate(chat.id), let server = commandServer(for: chat.id) else { return }
    report("", in: chat.id)
    Task { [weak self] in
      do {
        try await server.send(.rename(chat.id, title: name))
        try? await Task.sleep(for: .seconds(5))
      } catch { self?.report(error.localizedDescription, in: chat.id) }
      guard let self, sidebar.pendingNames[chat.id]?.new == name else { return }
      sidebar.pendingNames[chat.id] = nil
      sidebar.update(shell, sidebar.active)
    }
  }
}
