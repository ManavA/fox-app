import AppKit
import FoxKit

/// What goes away with the last chat of a folder copy.
struct DoomedFolder: Equatable {
  let path, project: String
  let branch: String?
  let unsaved: Int
  /// The server removes a clean copy by itself after the last chat.
  let automatic: Bool

  @MainActor var text: String {
    let branchLine = branch.map { NativeStrings.text("The branch {name} stays.").replacing("{name}", with: $0) }
    guard unsaved > 0 else {
      return [NativeStrings.text("Its folder copy goes too."), branchLine].compactMap { $0 }.joined(separator: " ")
    }
    return [NativeStrings.text("Its folder copy goes too."), NativeStrings.counted(unsaved,
      one: "1 uncommitted file will be lost.", many: "{count} uncommitted files will be lost."), branchLine]
      .compactMap { $0 }.joined(separator: " ")
  }
}

extension NativeStrings {
  static func counted(_ count: Int, one: String, many: String) -> String {
    text(count == 1 ? one : many).replacing("{count}", with: String(count))
  }
}

extension Workspace {
  func folderCopyKeeper(for chat: Chat) -> (any FolderCopyKeeper)? {
    folderCopies ?? server(for: chat.id) as? any FolderCopyKeeper
  }

  /// True when the shown chats leave this one alone in its folder copy. The server has the last word.
  func mayOwnFolderCopy(_ chat: Chat) -> Bool {
    guard let path = chat.worktreePath, !path.isEmpty, folderCopyKeeper(for: chat) != nil,
      let project = shell.projects.first(where: { $0.id == chat.projectID }), !isScratch(project), project.path != path,
      !live || facts(for: chat.id).permissions.contains("source-control:write") else { return false }
    return !shell.chats.contains {
      $0.id != chat.id && $0.worktreePath == path && $0.sideChatParentID != chat.id
        && ComputerID.computer($0.id) == ComputerID.computer(chat.id)
    }
  }

  func doomedFolder(_ chat: Chat) async -> DoomedFolder? {
    guard mayOwnFolderCopy(chat), let path = chat.worktreePath, let keeper = folderCopyKeeper(for: chat),
      let project = shell.projects.first(where: { $0.id == chat.projectID }) else { return nil }
    let sides = Set(shell.chats.filter { $0.sideChatParentID == chat.id }.map(\.id))
    guard let chats = try? await keeper.chatsInFolder(path), chats.allSatisfy({ $0 == chat.id || sides.contains($0) }),
      let state = try? await keeper.checkout(path), state.isRepo else { return nil }
    let automatic = (try? await keeper.removesFolderCopies()) == true
    return DoomedFolder(path: path, project: project.path, branch: state.refName,
      unsaved: state.workingTree.files.count, automatic: automatic)
  }

  func askToDeleteFolderCopy(_ chat: Chat, on window: NSWindow) {
    folderCopyQuestion(chat).dialog.present(on: window)
  }

  /// The question at once, and the task that fills in what would be lost.
  func folderCopyQuestion(_ chat: Chat) -> (dialog: GeneralDialog, answer: Task<Void, Never>) {
    let dialog = GeneralDialog(s)
    dialog.note(NativeStrings.text("Delete “{name}”?").replacing("{name}", with: chat.title), heading: true)
    dialog.note("This permanently removes the selected chats.")
    let line = dialog.note("Looking at its folder copy…\n ")
    line.setAccessibilityIdentifier("folder-copy")
    dialog.button("Cancel", footer: true) { [weak dialog] in dialog?.close() }.keyEquivalent = "\u{1b}"
    let keep = dialog.button("Keep the folder", footer: true) { [weak self, weak dialog] in
      dialog?.close()
      self?.deleteSidebarChats([chat])
    }
    var doomed: DoomedFolder?
    let delete = dialog.button("Delete", destructive: true, footer: true) { [weak self, weak dialog] in
      dialog?.close()
      if let doomed { self?.deleteChat(chat, with: doomed) } else { self?.deleteSidebarChats([chat]) }
    }
    keep.isEnabled = false
    delete.isEnabled = false
    dialog.layout()
    let answer = Task { [weak self, weak dialog] in
      let found = await self?.doomedFolder(chat)
      guard let dialog else { return }
      doomed = found
      line.stringValue = found?.text ?? NativeStrings.text("Its folder copy stays.")
      delete.isEnabled = true
      keep.isEnabled = found.map { !$0.automatic || $0.unsaved > 0 } ?? false
      if keep.isEnabled, found?.unsaved ?? 0 > 0 {
        keep.keyEquivalent = "\r"
        dialog.panel.makeFirstResponder(keep)
      }
      dialog.layout()
    }
    return (dialog, answer)
  }

  @discardableResult func deleteChat(_ chat: Chat, with folder: DoomedFolder) -> Task<Void, Never> {
    let server = server(for: chat.id)
    let keeper = folderCopyKeeper(for: chat)
    return Task { [weak self] in
      do { try await server.send(.delete(chat.id)) } catch {
        self?.report(error.localizedDescription)
        return
      }
      guard let keeper else { return }
      do {
        // Another chat can have joined while the question was open.
        guard try await keeper.chatsInFolder(folder.path).allSatisfy({ $0 == chat.id }) else {
          self?.report(NativeStrings.text("Another chat uses the folder copy, so it stays."))
          return
        }
        try await keeper.removeFolderCopy(folder.path, of: folder.project)
      } catch {
        if folder.automatic, folder.unsaved == 0 { return }
        self?.report(NativeStrings.text("The chat is deleted. Its folder copy stays.") + " " + error.localizedDescription)
      }
    }
  }
}
