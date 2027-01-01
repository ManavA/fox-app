import AppKit
import FoxKit

extension Workspace {
  /// Why this chat cannot start a side chat, or nil when it can.
  func sideChatRefusal(_ id: String) -> String? {
    guard let chat = shell.chats.first(where: { $0.id == id }) else {
      return NativeStrings.text("Side chats start after the first message.")
    }
    if chat.sideChatParentID != nil { return NativeStrings.text("Side chats cannot start side chats.") }
    if chat.parentID != nil { return NativeStrings.text("Helpers cannot start side chats.") }
    guard mayOperate(id), server(for: id) is any ChatExtras else { return waitingWords(for: id) }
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
    let server = server(for: source)
    guard sideChatStarts[source] == nil, let extras = server as? any ChatExtras else { return nil }
    let target = unconfirmedSideChats[source] ?? UUID().uuidString.lowercased()
    unconfirmedSideChats[source] = target
    let id = ComputerID.join(ComputerID.computer(source), target)
    let model = (owner?.root.workspace.drafts[source] ?? drafts[source])?.selection
    let task = Task { [weak self] in
      defer { self?.sideChatStarts[source] = nil }
      do {
        try await extras.startSideChat(from: ComputerID.local(source), target: target)
      } catch {
        // A lost answer keeps the target, so that the next try finds the same chat.
        if error as? FoxClientError != .disconnected { self?.unconfirmedSideChats[source] = nil }
        self?.report(error.localizedDescription)
        return false
      }
      self?.unconfirmedSideChats[source] = nil
      guard let self else { return true }
      let draft = chatDraft(id)
      if let model { draft.selection = model }
      if let question {
        do { try await server.send(.deliver(id, text: question)) } catch {
          draft.text = question
          report(error.localizedDescription)
        }
      }
      showPanel(.chat(id), beside: leaves.contains(.chat(source)) ? .chat(source) : nil)
      return true
    }
    sideChatStarts[source] = task
    return task
  }

  /// A side chat without any question goes away with its pane. The server keeps one that was used.
  func discardUnusedSideChat(_ pane: Pane) {
    guard case .chat(let id) = pane, let chat = shell.chats.first(where: { $0.id == id }), chat.sideChatParentID != nil,
      chat.resultID == nil, chat.activeRunID == nil, chat.latestUserAuthoredMessageAt == nil,
      let extras = server(for: id) as? any ChatExtras else { return }
    let draft = owner?.root.workspace.drafts[id] ?? drafts[id]
    guard draft?.text.isEmpty != false, draft?.files.isEmpty != false, draft?.sending != true else { return }
    Task { try? await extras.discardUnusedSideChat(ComputerID.local(id)) }
  }

  func sideChatCommand(_ group: String) -> Command? {
    guard let source = sideChatSource, sideChatRefusal(source) == nil else { return nil }
    return Command(group, NativeStrings.text("Side chat"), icon: "bubble.left.and.bubble.right",
      searchTerms: "side chat question ask beside btw new") { [weak self] in self?.startSideChat(from: source) }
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
    guard let question = Self.sideQuestion(draft.text), draft.newChat == nil, draft.files.isEmpty, let workspace else { return false }
    let written = draft.text
    guard let start = workspace.startSideChat(from: id, question: question.isEmpty ? nil : question) else { return true }
    dismissSuggestions()
    Task {
      guard await start.value, draft.text == written else { return }
      (draft.visible ?? self).replaceComposerPrompt("")
      draft.visible?.refresh()
    }
    return true
  }
}
