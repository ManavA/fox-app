#if !FOX_STORE
  import AppKit
  import FoxKit
  import UniformTypeIdentifiers

  final class ChatMenuItem: NSMenuItem {
    var run: (() -> Void)?
    @objc func invokeChatAction() { run?() }
  }

  extension NSMenu {
    func chatAction(_ title: String, enabled: Bool = true, run: @escaping () -> Void) {
      let item = ChatMenuItem(
        title: title, action: #selector(ChatMenuItem.invokeChatAction), keyEquivalent: "")
      autoenablesItems = false
      item.target = item
      item.run = run
      item.isEnabled = enabled
      addItem(item)
    }
  }

  extension Conversation {
    func showChatActions() {
      transcript.flush()
      let menu = NSMenu()
      menu.chatAction("Export chat…") { [weak self] in self?.exportChat() }
      menu.chatAction(
        transcript.showToolDetails ? "Show less tool output" : "Show more tool output"
      ) {
        [weak self] in
        guard let self else { return }
        transcript.setToolDetails(!transcript.showToolDetails)
      }
      menu.chatAction("Insert file, command or skill…") { [weak self] in self?.chooseContext() }
      if let server = server as? RemoteServer {
        menu.chatAction("Race this task…", enabled: online && !working && !draft.text.isEmpty) {
          [weak self] in self?.raceDraft(server)
        }
        let permissions = NSMenu()
        for (title, value) in Settings.permissionModes + [("Full access", "full-access")] {
          permissions.chatAction(title, enabled: online) { [weak self] in
            guard let self else { return }
            let run = {
              self.changeChat { try await server.configureChat(self.id, permissions: value) }
            }
            if value == "approval-required" {
              run()
            } else {
              confirmChat(
                "Change permissions to \(title.lowercased())?",
                "This sets permissions for agent work in this chat.", action: "Change Permissions",
                run)
            }
          }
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
          menu.chatAction("Rewind last turn…", enabled: online && !working && !draft.sending) {
            [weak self] in self?.rewind(lastPrompt)
          }
        }
      }
      menu.popUp(positioning: nil, at: NSPoint(x: 0, y: chatActions.bounds.height), in: chatActions)
    }

    func editQueued(_ item: ChatMessage) {
      guard online, let run = item.runID else { return }
      prompt("Edit queued message", "The current turn continues while you edit.", item.text) {
        [weak self] text in
        guard let self, transcript.items.contains(where: { $0.runID == run && $0.state == .queued })
        else { return }
        changeChat { try await self.server.send(.editQueued(self.id, runID: run, text: text)) }
      }
    }

    func changeChat(_ action: @escaping () async throws -> Void) {
      guard online, !chatActionPending else { return }
      chatActionPending = true
      Task {
        defer { chatActionPending = false }
        do { try await action() } catch { report?(error.localizedDescription) }
      }
    }

    func confirmChat(_ title: String, _ detail: String, action: String, _ run: @escaping () -> Void)
    {
      guard let window else { return }
      let alert = NSAlert()
      alert.messageText = title
      alert.informativeText = detail
      alert.addButton(withTitle: "Cancel")
      alert.addButton(withTitle: action)
      alert.beginSheetModal(for: window) { if $0 == .alertSecondButtonReturn { run() } }
    }

    func implement(_ plan: ChatMessage) {
      guard let remote = server as? RemoteServer, plan.proposedPlan == true, !plan.streaming,
        online, !working, transcript.items.contains(where: { $0.id == plan.id })
      else { return }
      confirmChat(
        "Implement this plan?", "Fox will start a new turn in normal mode.",
        action: "Implement"
      ) {
        self.changeChat {
          guard !self.working else { return }
          try await remote.configureChat(self.id, interaction: "default")
          try await remote.send(.deliver(self.id, text: "Implement the proposed plan."))
        }
      }
    }

    func rewind(_ message: ChatMessage) {
      guard let provider, provider.supportsConversationRollback != false else {
        report?("This agent cannot rewind the conversation.")
        return
      }
      guard let remote = server as? RemoteServer, let window, online, !working,
        !draft.sending, draft.loadingFiles == 0, !chatActionPending
      else { return }
      changeChat { [self] in
        let plan = try await remote.inspectRewind(chat: id, message: message.id)
        guard online, !working, !draft.sending, draft.loadingFiles == 0,
          transcript.items.contains(where: { $0.id == message.id })
        else { return }
        let alert = NSAlert()
        alert.messageText = "Edit from here?"
        var notice =
          "Rewind the chat to before this message and return your prompt and attachments to the composer."
        if plan.restore == .files {
          notice += "\n\nReverting files also undoes your own edits in this worktree."
        }
        if plan.restore == .repositories {
          notice +=
            "\n\nReverting repositories also undoes your edits in this chat’s repository worktrees. Files in the project folder stay as they are."
        }
        if plan.restore != nil, !plan.submodules.isEmpty {
          notice +=
            "\n\nRewind leaves these submodules as they are: "
            + plan.submodules.joined(separator: ", ")
        }
        if plan.restore != nil, !plan.programs.isEmpty {
          notice +=
            "\n\nReverting files stops these running programs first:\n"
            + plan.programs.prefix(12).map { $0.name + " (" + $0.command + ")" }.joined(
              separator: "\n")
          if plan.programs.count > 12 {
            notice += "\n\nUse “Revert and keep changes” to leave the programs running."
          }
        }
        alert.informativeText = notice
        alert.addButton(withTitle: "Cancel")
        alert.addButton(withTitle: "Revert and keep changes")
        if let restore = plan.restore, plan.programs.count <= 12 {
          alert.addButton(
            withTitle: restore == .files ? "Revert files too" : "Revert repositories too")
        }
        alert.beginSheetModal(for: window) { [weak self] response in
          guard let self,
            response == .alertSecondButtonReturn || response == .alertThirdButtonReturn,
            online, !working, !draft.sending, draft.loadingFiles == 0
          else { return }
          let files = response == .alertThirdButtonReturn
          changeChat { [self] in
            let check = try await remote.inspectRewind(chat: id, message: message.id)
            guard check.scope == plan.scope, check.checkpoint == plan.checkpoint,
              !files || check == plan, online, !working, !draft.sending, draft.loadingFiles == 0
            else {
              report?("The rewind target changed. Open the confirmation again.")
              return
            }
            var restored = [Attachment]()
            guard draft.files.count + message.attachments.count <= 100 else {
              report?("Remove some draft attachments before rewinding.")
              return
            }
            let available = 83_886_080 - draft.files.reduce(0) { $0 + $1.data.count }
            var size = 0
            for attachment in message.attachments {
              guard attachment.sizeBytes <= 52_428_800, attachment.sizeBytes <= available - size
              else {
                report?("Free space in the composer before rewinding the attachments.")
                return
              }
              let data = try await remote.asset([
                "_tag": "attachment", "attachmentId": attachment.id,
              ])
              guard data.count <= available - size else { throw CocoaError(.fileReadTooLarge) }
              size += data.count
              restored.append(.init(name: attachment.name, bytes: data))
            }
            try await remote.rewindChat(id, to: check, restoreFiles: files)
            let merged = [draft.text, message.text].filter { !$0.isEmpty }.joined(separator: "\n\n")
            draft.text = merged
            draft.visible?.editor.string = merged
            append(restored)
            draft.visible?.window?.makeFirstResponder(draft.visible?.editor)
          }
        }
      }
    }

    func chooseContext() {
      prompt(
        "Insert context", "Use @ to find a file or / to find a command or skill.", "@",
        submit: "Find"
      ) {
        [weak self] query in self?.showCompletions(query, range: nil)
      }
    }

    func completeAtCursor() -> Bool {
      let selection = editor.selectedRange()
      guard selection.length == 0 else { return false }
      let prefix = (editor.string as NSString).substring(to: selection.location)
      guard let word = prefix.split(whereSeparator: \.isWhitespace).last.map(String.init),
        prefix.hasSuffix(word), word.hasPrefix("@") || word.hasPrefix("/")
      else { return false }
      let length = (word as NSString).length
      showCompletions(word, range: NSRange(location: selection.location - length, length: length))
      return true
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
          let (verb, subject) = item.activityTitle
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
