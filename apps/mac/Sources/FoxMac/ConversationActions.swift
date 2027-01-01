import AppKit

final class ChatMenuItem: NSMenuItem {
  var run: (() -> Void)?
  var detail: String?
  var rowActions: NSMenu?
  var pinAction: ChatMenuItem?
  var pinned = false
  @objc func invokeChatAction() { run?() }
}

extension NSMenu {
  @MainActor func chatAction(_ title: String, enabled: Bool = true, run: @escaping () -> Void) {
    let item = ChatMenuItem(
      title: NativeStrings.text(title), action: #selector(ChatMenuItem.invokeChatAction), keyEquivalent: "")
    autoenablesItems = false
    item.target = item
    item.run = run
    item.isEnabled = enabled
    addItem(item)
  }
}


#if !FOX_STORE
  import FoxKit
  import UniformTypeIdentifiers

  extension Conversation {
    func showChatActions() {
      chatActionsMenu().popUp(positioning: nil, at: NSPoint(x: 0, y: chatActions.bounds.height), in: chatActions)
    }

    func chatActionsMenu() -> NSMenu {
      transcript.flush()
      let menu = NSMenu()
      menu.chatAction("Mark as Unread", enabled: online) { [weak self] in self?.markUnread?() }
      menu.chatAction("Export chat…") { [weak self] in self?.exportChat() }
      if let workspace {
        menu.addItem(withTitle: NativeStrings.text("Chat detail"), action: nil, keyEquivalent: "").submenu = workspace.chatDetailMenu()
      }
      menu.chatAction("Insert file, command or skill…") { [weak self] in self?.chooseContext() }
      if let server = server as? RemoteServer {
        let permissions = NSMenu()
        for index in availableDraftPermissions {
          let value = NewChatChoices.permissions[index], reason = draftPermissionDenial(index)
          permissions.chatAction(NewChatChoices.permissionNames[index], enabled: online && reason == nil) { [weak self] in
            guard let self else { return }
            changeChat { try await server.configureChat(self.id, permissions: value) }
          }
          permissions.items.last?.state = existingCheckout?.runtimeMode == value ? .on : .off
          if let reason { permissions.items.last?.subtitle(reason) }
        }
        menu.addItem(withTitle: "Permissions", action: nil, keyEquivalent: "").submenu = permissions
        menu.chatAction("Plan mode", enabled: online) { [weak self] in
          guard let self else { return }
          changeChat { try await server.configureChat(self.id, interaction: "plan") }
        }
        menu.chatAction("Normal mode", enabled: online) { [weak self] in
          guard let self else { return }
          changeChat { try await server.configureChat(self.id, interaction: "default") }
        }
        let queue = transcript.items.filter {
          $0.state == .queued && $0.role == .user && $0.runID != nil
        }
        if !queue.isEmpty {
          let queued = NSMenu()
          for entry in queue {
            guard let run = entry.runID else { continue }
            let summary = String(entry.text.prefix(55)).replacingOccurrences(of: "\n", with: " ")
            let actions = NSMenu()
            actions.chatAction("Edit…", enabled: online) { [weak self] in self?.editQueued(entry) }
            actions.chatAction("Run now", enabled: online) { [weak self] in
              guard let self else { return }
              changeChat { try await server.queuedChatAction("start", chat: self.id, run: run) }
            }
            actions.chatAction("Remove", enabled: online) { [weak self] in
              guard let self else { return }
              confirmChat("Remove queued message?", summary, action: "Remove") {
                self.changeChat {
                  try await server.queuedChatAction("cancel", chat: self.id, run: run)
                }
              }
            }
            queued.addItem(
              withTitle: summary.isEmpty ? "Queued attachment" : summary, action: nil,
              keyEquivalent: ""
            ).submenu = actions
          }
          menu.addItem(withTitle: "Queue", action: nil, keyEquivalent: "").submenu = queued
        }
        if let plan = transcript.items.last(where: { $0.proposedPlan == true && !$0.streaming }) {
          menu.chatAction("Implement proposed plan…", enabled: online && !working) { [weak self] in
            self?.implement(plan)
          }
        }
        if let lastPrompt = transcript.items.last(where: { $0.role == .user && $0.state != .queued }
        ) {
          menu.chatAction("Undo last turn…", enabled: online && !working && !draft.sending) {
            [weak self] in self?.rewind(lastPrompt)
          }
        }
      }
      return menu
    }

    func editQueued(_ item: ChatMessage) {
      guard online, let run = item.runID else { return }
      prompt("Edit queued message", "The current turn continues while you edit.", item.text) {
        [weak self] text in
        guard let self, transcript.items.contains(where: { $0.runID == run && $0.state == .queued })
        else { return }
        changeChat { try await self.server.send(.editQueued(self.id, runID: run, text: text, expected: item.text)) }
      }
    }

    func confirmChat(_ title: String, _ detail: String, action: String, _ run: @escaping () -> Void)
    {
      guard let window else { return }
      GeneralDialog.ask(s, title: title, message: detail, buttons: [("Cancel", .cancel), (action, .danger)]) {
        if $0 == 1 { run() }
      }.present(on: window)
    }

    func implement(_ plan: ChatMessage) { implementComposerPlan(plan) }

    func chooseContext() {
      prompt(
        "Insert context", "Use @ to find a file or / to find a command or skill.", "@",
        submit: "Find"
      ) {
        [weak self] query in self?.showCompletions(query, range: nil)
      }
    }

    private func showCompletions(_ query: String, range: NSRange?) {
      let needle = String(query.dropFirst())
      let snapshot = editor.string
      completionTask?.cancel()
      completionTask = Task { [weak self] in
        guard let self else { return }
        let choices: [String]
        if query.hasPrefix("@"), let remote = server as? RemoteServer {
          do { choices = try await remote.chatFileNames(needle, chat: id).map { "@" + $0 } } catch {
            if !Task.isCancelled { report?("Files are unavailable.") }
            return
          }
        } else if query.hasPrefix("/") {
          let commands = (provider?.slashCommands ?? []).map { "/" + $0.name }
          let skills = (provider?.skills ?? []).map { "/" + $0.name }
          let saved: [String]
          if let remote = server as? RemoteServer {
            saved = (try? await remote.settingsSkills())?.map { "/" + $0.name } ?? []
          } else {
            saved = []
          }
          choices = Set(commands + skills + saved).sorted().filter { $0.hasPrefix(query) }
        } else {
          report?("Start with @ or /.")
          return
        }
        guard !Task.isCancelled, editor.string == snapshot, let window, window.isVisible else {
          return
        }
        let menu = NSMenu()
        for text in choices.prefix(18) {
          menu.chatAction(text) { [weak self] in
            guard let self, editor.string == snapshot else { return }
            let insertion = range ?? editor.selectedRange()
            if editor.shouldChangeText(in: insertion, replacementString: text + " ") {
              editor.replaceCharacters(in: insertion, with: text + " ")
              editor.setSelectedRange(
                NSRange(location: insertion.location + (text as NSString).length + 1, length: 0))
              editor.didChangeText()
            }
            window.makeFirstResponder(editor)
          }
        }
        if menu.items.isEmpty {
          report?("No matching files, commands or skills.")
          return
        }
        menu.popUp(
          positioning: nil, at: NSPoint(x: 8, y: chatActions.bounds.height), in: chatActions)
      }
    }

    func exportChat() {
      guard let window else { return }
      transcript.flush()
      let markdown = Self.exportMarkdown(transcript.items)
      let panel = NSSavePanel()
      panel.allowedContentTypes = [UTType(filenameExtension: "md") ?? .plainText]
      panel.nameFieldStringValue = "Fox chat.md"
      panel.beginSheetModal(for: window) { [weak self] response in
        if response == .OK, let url = panel.url {
          do { try Data(markdown.utf8).write(to: url, options: .atomic) } catch {
            self?.report?("Fox could not export this chat.")
          }
        }
      }
    }

    static func exportMarkdown(_ messages: [ChatMessage]) -> String {
      messages.map { item in
        let heading: String
        switch item.role {
        case .user: heading = item.state == .queued ? "Queued message" : "You"
        case .assistant: heading = "Agent"
        case .tool, .diff:
          let (verb, subject) = item.rowTitle
          heading = [verb, subject].compactMap { $0 }.joined(separator: " ")
        case .system: heading = "Fox"
        case .question: heading = "Question"
        }
        let attachments = item.attachments.map { "Attachment: " + $0.name }.joined(separator: "\n")
        return ["## " + heading, item.displayText, attachments].filter { !$0.isEmpty }
          .joined(separator: "\n\n")
      }.joined(separator: "\n\n") + "\n"
    }
  }
#endif

import FoxKit

/// What an undo takes back, in words.
struct UndoWords: Equatable {
  let title, detail: String
  let choices: [Choice]
  enum Choice: String { case both = "Undo chat and files", chat = "Undo chat only", only = "Undo chat" }

  static func files(from message: ChatMessage, in items: [ChatMessage]) -> [String] {
    var names = [String]()
    for item in items[(items.firstIndex { $0.id == message.id } ?? items.count)...] {
      guard case .diff(let path, _) = item.detail, item.state == .completed || item.state == .failed else { continue }
      let name = (path as NSString).lastPathComponent
      if !names.contains(name) { names.append(name) }
    }
    return names
  }

  @MainActor init(_ message: ChatMessage, in items: [ChatMessage], plan: ChatRewind) {
    let start = items.firstIndex { $0.id == message.id } ?? items.count
    let later = items[start...]
    let turns = later.count { $0.role == .user && $0.state != .queued && $0.inputIntent != "steer" } - 1
    title = turns < 1 ? NativeStrings.text("Undo this turn?")
      : turns == 1 ? NativeStrings.text("Undo this turn and the one after it?")
      : NativeStrings.text("Undo this turn and the %@ after it?", String(turns))
    let names = Self.files(from: message, in: items)
    let restores = plan.restore != nil
    var lines = [String]()
    if !names.isEmpty {
      let shown = names.prefix(6).joined(separator: ", ")
        + (names.count > 6 ? NativeStrings.text(" and %@ more", String(names.count - 6)) : "")
      lines.append(names.count == 1 ? NativeStrings.text("1 file changed: %@.", shown)
        : NativeStrings.text("%@ files changed: %@.", String(names.count), shown))
    }
    if restores {
      lines.append(NativeStrings.text("Undoing files also takes back your own edits since then."))
      if plan.restore == .repositories {
        lines.append(NativeStrings.text("Files in the project folder stay as they are."))
      }
      if !plan.submodules.isEmpty {
        lines.append(NativeStrings.text("These submodules stay as they are: %@.", plan.submodules.joined(separator: ", ")))
      }
      if !plan.programs.isEmpty {
        lines.append(NativeStrings.text("Undoing files stops these programs: %@.",
          plan.programs.prefix(12).map { $0.name + " (" + $0.command + ")" }.joined(separator: ", ")))
      }
      if plan.programs.count > 12 { lines.append(NativeStrings.text("Too many programs run here to undo the files.")) }
    } else if !names.isEmpty {
      lines.append(NativeStrings.text("The files stay as they are."))
    }
    lines.append(NativeStrings.text("Your message goes back to the composer."))
    detail = lines.joined(separator: "\n")
    choices = restores && plan.programs.count <= 12 ? [.chat, .both] : restores ? [.chat] : [.only]
  }
}

extension Conversation {
  func rewind(_ message: ChatMessage) {
    guard let provider, provider.supportsConversationRollback != false else {
      report?("This agent cannot undo turns of the chat.")
      return
    }
    guard let remote = server as? RemoteServer, window != nil, canRewind, !chatActionPending else { return }
    changeChat { [self] in
      let plan = try await remote.inspectRewind(chat: id, message: message.id)
      guard canRewind, transcript.items.contains(where: { $0.id == message.id }) else { return }
      let words = UndoWords(message, in: transcript.items, plan: plan)
      ask(words.title, words.detail, choices: words.choices.map { choice in
        (choice.rawValue, { [weak self] in self?.rewind(message, to: plan, files: choice == .both, remote: remote) })
      })
    }
  }

  var canRewind: Bool { online && !working && !draft.sending && draft.loadingFiles == 0 }

  private func rewind(_ message: ChatMessage, to plan: ChatRewind, files: Bool, remote: RemoteServer) {
    guard canRewind else { return }
    changeChat { [self] in
      let check = try await remote.inspectRewind(chat: id, message: message.id)
      guard check.scope == plan.scope, check.checkpoint == plan.checkpoint, !files || check == plan, canRewind else {
        report?("The chat changed in the meantime. Choose Undo from here again.")
        return
      }
      guard draft.files.count + message.attachments.count <= 100 else {
        report?("Remove some attachments from the composer first.")
        return
      }
      var restored = [Attachment]()
      let available = 83_886_080 - draft.files.reduce(0) { $0 + $1.data.count }
      var size = 0
      for attachment in message.attachments {
        guard attachment.sizeBytes <= 52_428_800, attachment.sizeBytes <= available - size else {
          report?("The attachments of this message need more room in the composer. Remove some first.")
          return
        }
        let data = try await remote.asset(["_tag": "attachment", "attachmentId": attachment.id])
        guard data.count <= available - size else { throw CocoaError(.fileReadTooLarge) }
        size += data.count
        restored.append(.init(name: attachment.name, bytes: data))
      }
      try await remote.rewindChat(id, to: check, restoreFiles: files)
      (draft.visible ?? self).insertPrompt(message.text)
      append(restored)
    }
  }

  func changeChat(_ action: @escaping () async throws -> Void) {
    guard online, !chatActionPending else { return }
    chatActionPending = true
    Task {
      defer { chatActionPending = false }
      do {
        try await action()
        report?("")
      } catch { report?(error.localizedDescription) }
    }
  }
}
