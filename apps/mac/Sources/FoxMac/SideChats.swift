import AppKit
import FoxKit

struct SideChatQuestion: Hashable {
  let source, text: String
}

struct SideChatDelivery {
  let target, message: String
  var confirmed = false
}

extension Workspace {
  /// Why this chat cannot start a side chat, or nil when it can.
  func sideChatRefusal(_ id: String) -> String? {
    guard let chat = shell.chats.first(where: { $0.id == id }) else {
      return NativeStrings.text("Side chats start after the first message.")
    }
    if chat.sideChatParentID != nil { return NativeStrings.text("Side chats cannot start side chats.") }
    if chat.parentID != nil { return NativeStrings.text("Helpers cannot start side chats.") }
    if let reason = chatWriteBlock(id) { return reason }
    guard mayOperate(id), commandServer(for: id) is any ChatExtras else { return waitingWords(for: id) }
    if live, facts(for: id).workspaceCapabilities?.sideChats != true {
      return NativeStrings.text("Update Fox on this computer to use side chats.")
    }
    if chat.resultID == nil, chat.activeRunID == nil, chat.latestUserAuthoredMessageAt == nil {
      return NativeStrings.text("Side chats start after the first message.")
    }
    return nil
  }

  /// The latest side chats of a chat that no pane shows, so that an answer stays in reach.
  func closedSideChats(_ source: String) -> [Chat] {
    Array(shell.chats.filter { $0.sideChatParentID == source && !leaves.contains(.chat($0.id)) && $0.archivedAt == nil }
      .sorted { $0.updatedAt > $1.updatedAt }.prefix(5))
  }

  var sideChatSource: String? { (focused ?? primary)?.id ?? contextChat?.id }

  /// Asks beside a chat that keeps working. A question is sent at once, without one the new box waits.
  @discardableResult
  func startSideChat(from source: String, question: String? = nil) -> Task<Bool, Never>? {
    if let reason = sideChatRefusal(source) { report(reason); return nil }
    let home = owner?.root.workspace ?? self
    guard home.sideChatStarts[source] == nil, let extras = commandServer(for: source) as? any ChatExtras else { return nil }
    let anchor = Pane.chat(source)
    let tab = usesWorkspaceTabs ? tabs.containing(anchor) : nil
    guard usesWorkspaceTabs ? tab != nil : current?.id == source else { return nil }
    let key = question.map { SideChatQuestion(source: source, text: $0) }
    let pending = key.flatMap { home.sideChatDeliveries[$0] }
    let target = pending?.target ?? home.unconfirmedSideChats[source] ?? UUID().uuidString.lowercased()
    let id = ComputerID.join(ComputerID.computer(source), target)
    let model = (home.drafts[source] ?? drafts[source])?.selection
    let task = Task { [weak self, weak home] in
      guard let home else { return false }
      defer { home.sideChatStarts[source] = nil }
      guard let self else { return false }
      func sourceIsOpen() -> Bool {
        if let tab { return usesWorkspaceTabs && tabs.layouts[tab]?.leaves.contains(anchor) == true }
        return !usesWorkspaceTabs && current?.id == source
      }
      guard sourceIsOpen(), mayOperate(source) else { return false }
      do {
        if let pending, let key {
          if !pending.confirmed {
            do {
              guard try await extras.confirmSideChatMessage(chat: target, message: pending.message) else {
                offerSideChatRecovery(key, message: pending.message)
                return false
              }
            } catch {
              offerSideChatRecovery(key, message: pending.message)
              return false
            }
          }
          home.sideChatDeliveries[key]?.confirmed = true
        } else {
          home.unconfirmedSideChats[source] = target
          do {
            try await extras.startSideChat(from: ComputerID.local(source), target: target)
          } catch {
            // A lost answer keeps the target so the next try finds the same chat.
            if error as? FoxClientError != .disconnected { home.unconfirmedSideChats[source] = nil }
            throw error
          }
          guard sourceIsOpen(), chatWriteBlock(source) == nil, mayOperate(source) else { return false }
          home.unconfirmedSideChats[source] = nil
          if let key {
            let attempt = SideChatDelivery(target: target, message: UUID().uuidString.lowercased())
            home.sideChatDeliveries[key] = attempt
            do {
              try await extras.sendSideChatMessage(chat: target, text: key.text, message: attempt.message)
            } catch FoxClientError.rejected(let reason) {
              home.sideChatDeliveries[key] = nil
              home.unconfirmedSideChats[source] = target
              throw FoxClientError.rejected(reason)
            }
            home.sideChatDeliveries[key]?.confirmed = true
          }
        }
      } catch {
        report(error.localizedDescription)
        return false
      }
      guard sourceIsOpen() else { return false }
      let draft = chatDraft(id)
      if let model { draft.selection = model }
      if tabs.containing(.chat(id)) == nil {
        showPanel(.chat(id), beside: anchor, in: tab)
      }
      return true
    }
    home.sideChatStarts[source] = task
    return task
  }

  private func offerSideChatRecovery(_ key: SideChatQuestion, message: String) {
    guard let window, window.isVisible, window.attachedSheet == nil else {
      report(NativeStrings.text("Could not confirm the side chat message."))
      return
    }
    sideChatRecovery(key, message: message).present(on: window)
  }

  func sideChatRecovery(_ key: SideChatQuestion, message: String) -> GeneralDialog {
    GeneralDialog.ask(s, title: "Forget this send attempt?",
      message: "Your question may already have arrived. Check the side chat before you send it again.",
      symbol: "exclamationmark.triangle", hue: .orange, buttons: [("Cancel", .cancel), ("Forget", .danger)]) { [weak home = root] answer in
      guard answer == 1, let home, home.sideChatDeliveries[key]?.message == message,
        home.sideChatDeliveries[key]?.confirmed == false else { return }
      home.sideChatDeliveries[key] = nil
    }
  }

  /// A side chat without any question goes away with its pane. The server keeps one that was used.
  func discardUnusedSideChat(_ pane: Pane) {
    guard case .chat(let id) = pane, let chat = shell.chats.first(where: { $0.id == id }), chat.sideChatParentID != nil,
      chat.resultID == nil, chat.activeRunID == nil, chat.latestUserAuthoredMessageAt == nil,
      chatWriteBlock(id) == nil, mayOperate(id), let extras = commandServer(for: id) as? any ChatExtras else { return }
    let home = owner?.root.workspace ?? self
    guard !home.sideChatDeliveries.contains(where: { entry in
      ComputerID.join(ComputerID.computer(entry.key.source), entry.value.target) == id
    }) else { return }
    let draft = home.drafts[id] ?? drafts[id]
    guard draft?.text.isEmpty != false, draft?.files.isEmpty != false,
      (draft?.loadingFiles ?? 0) == 0, draft?.sending != true else { return }
    Task { try? await extras.discardUnusedSideChat(ComputerID.local(id)) }
  }

  func sideChatCommand(_ group: String) -> Command? {
    guard let source = sideChatSource, shell.chats.contains(where: { $0.id == source }) else { return nil }
    let tab = tabs.containing(.chat(source))
    var command = Command(group, NativeStrings.text("Side chat"), icon: "bubble.left.and.bubble.right",
      searchTerms: "side chat question ask beside btw new") { [weak self] in
      guard let self, !usesWorkspaceTabs || tabs.containing(.chat(source)) == tab else { return }
      startSideChat(from: source)
    }
    command.writeBlock = { [weak self] in self?.sideChatRefusal(source) }
    return command
  }
}

extension Conversation {
  /// The question after /side, or nil when the text is something else.
  static func sideQuestion(_ text: String) -> String? {
    let text = text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard text.lowercased().hasPrefix("/side") else { return nil }
    let rest = text.dropFirst(5)
    guard rest.isEmpty || rest.first?.isWhitespace == true else { return nil }
    return rest.trimmingCharacters(in: .whitespacesAndNewlines)
  }

  var maySideChat: Bool { workspace?.sideChatRefusal(id) == nil }

  /// Returns true when the text is a side question. The words stay in the box until the side chat exists.
  func askAside() -> Bool {
    guard let question = Self.sideQuestion(draft.text), draft.newChat == nil,
      draft.files.isEmpty, draft.loadingFiles == 0, let workspace else { return false }
    let written = draft.text
    guard let start = workspace.startSideChat(from: id, question: question.isEmpty ? nil : question) else { return true }
    dismissSuggestions()
    Task {
      guard await start.value, draft.text == written, draft.files.isEmpty, draft.loadingFiles == 0 else { return }
      if !question.isEmpty { workspace.root.sideChatDeliveries[SideChatQuestion(source: id, text: question)] = nil }
      (draft.visible ?? self).replaceComposerPrompt("")
      draft.visible?.refresh()
    }
    return true
  }
}
