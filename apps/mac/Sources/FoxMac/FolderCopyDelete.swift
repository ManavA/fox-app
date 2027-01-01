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
    guard mayOwnFolderCopy(chat), let keeper = folderCopyKeeper(for: chat) else { return nil }
    return await doomedFolder(chat, using: keeper)
  }

  private func doomedFolder(_ chat: Chat, using keeper: any FolderCopyKeeper) async -> DoomedFolder? {
    guard let path = chat.worktreePath,
      let project = shell.projects.first(where: { $0.id == chat.projectID }) else { return nil }
    let sides = Set(shell.chats.filter { $0.sideChatParentID == chat.id }.map(\.id))
    guard let chats = try? await keeper.chatsInFolder(path), chats.allSatisfy({ $0 == chat.id || sides.contains($0) }),
      let state = try? await keeper.checkout(path), state.isRepo else { return nil }
    let automatic = (try? await keeper.removesFolderCopies()) == true
    return DoomedFolder(path: path, project: project.path, branch: state.refName,
      unsaved: state.workingTree.files.count, automatic: automatic)
  }

  func askToDeleteFolderCopy(_ chat: Chat, on window: NSWindow) {
    guard let server = commandServer(for: chat.id), let keeper = folderCopyKeeper(for: chat) else { return }
    GeneralDialog.confirmation(s, title: said("Delete “%1$@”?", chat.title), message: Self.deleteWords(1),
      action: "Delete", destructive: true) { [weak self, weak window] in
      Task { [weak self, weak window] in
        guard let self, let window else { return }
        guard let folder = await doomedFolder(chat, using: keeper) else {
          deleteSidebarChats([chat], using: [chat.id: server])
          return
        }
        folderCopyQuestion(folder) { [weak self] remove in
          if remove {
            self?.deleteChat(chat, with: folder, using: server, keeper: keeper)
          } else {
            self?.deleteSidebarChats([chat], using: [chat.id: server])
          }
        }.present(on: window)
      }
    }.present(on: window)
  }

  func folderCopyQuestion(_ folder: DoomedFolder, answer: @escaping (Bool) -> Void) -> GeneralDialog {
    let canKeep = !folder.automatic || folder.unsaved > 0
    var buttons: [(String, GeneralDialog.Kind)] = [("Cancel", .cancel)]
    if canKeep { buttons.append(("Keep the folder", .plain)) }
    buttons.append(("Delete", .danger))
    return GeneralDialog.ask(s, title: "Delete the folder copy too", message: folder.text,
      symbol: "trash", hue: .red, width: min(420, max(360, bounds.width)), buttons: buttons) { selected in
      if selected == buttons.count - 1 { answer(true) }
      else if selected == 1, canKeep { answer(false) }
    }
  }

  @discardableResult func deleteChat(_ chat: Chat, with folder: DoomedFolder) -> Task<Void, Never> {
    deleteChat(chat, with: folder, using: server(for: chat.id), keeper: folderCopyKeeper(for: chat))
  }

  @discardableResult private func deleteChat(_ chat: Chat, with folder: DoomedFolder,
    using server: any FoxServer, keeper: (any FolderCopyKeeper)?) -> Task<Void, Never> {
    return Task { [weak self] in
      do { try await server.send(.delete(chat.id)) } catch {
        self?.report(error.localizedDescription, in: chat.id)
        return
      }
      guard let keeper else { return }
      do {
        // Another chat can have joined while the question was open.
        guard try await keeper.chatsInFolder(folder.path).allSatisfy({ $0 == chat.id }) else {
          self?.report(NativeStrings.text("Another chat uses the folder copy, so it stays."), in: chat.id)
          return
        }
        try await keeper.removeFolderCopy(folder.path, of: folder.project)
      } catch {
        if folder.automatic, folder.unsaved == 0 { return }
        self?.report(NativeStrings.text("The chat is deleted. Its folder copy stays.") + " " + error.localizedDescription, in: chat.id)
      }
    }
  }
}
