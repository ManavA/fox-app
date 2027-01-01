import AppKit
import FoxKit

extension ChatMessage {
  @MainActor private static let schedulePrefix =
    /^\[Triggered by schedule task: [^\r\n]+\]\r?\n\r?\n/
  @MainActor private static let scheduleID =
    /^scheduled-task-message:(.+):[0-9]+:(?:scheduled|manual)$/

  @MainActor var automationID: String? {
    if let scheduledTaskID { return scheduledTaskID }
    guard text.firstMatch(of: Self.schedulePrefix) != nil else { return nil }
    return id.firstMatch(of: Self.scheduleID).map { String($0.1) }
  }

  @MainActor var automation: Bool { automationID != nil }

  @MainActor var promptText: String {
    let instruction = Workspace.commanderPrompt
    if text.hasPrefix(instruction) { return String(text.dropFirst(instruction.count)) }
    return automation && scheduledTaskID == nil ? text.replacing(Self.schedulePrefix, with: "") : text
  }

  var deliveryLabel: String? {
    if sending == true { return "Sending…" }
    let steer = inputIntent == "steer" || inputIntent == "promoted_queued_to_steer"
    if deliveryState == .failed { return "Not sent" }
    if deliveryState == .cancelled {
      return steer ? "Steer · stopped before confirmation" : "Cancelled"
    }
    guard steer else { return nil }
    if deliveryState == .pending { return "Steer · waiting to be read" }
    return inputIntent == "promoted_queued_to_steer" ? "Steer · promoted from queue" : "Steer"
  }

  /// What a steer status means, in a sentence.
  var deliveryHelp: String? {
    guard sending != true, deliveryState != .failed, inputIntent == "steer" || inputIntent == "promoted_queued_to_steer" else { return nil }
    switch deliveryState {
    case .pending:
      return "Waiting for the agent to read this. It reads steers between steps, after a running command finishes."
    case .cancelled: return "Stopped before the agent confirmed reading this. It may not have been delivered."
    default:
      return inputIntent == "steer" ? "Steered the active turn" : "Originally queued, then promoted to steer the active turn"
    }
  }

  /// The first line of a thought, for the closed row.
  @MainActor var thoughtLine: String? {
    guard case .thinking = detail else { return nil }
    let line = TranscriptSpeech.spoken(text.replacing("<think>", with: "")).split(whereSeparator: \.isNewline).first.map(String.init)
    return line?.isEmpty == false ? line : nil
  }

  @MainActor var localCopyNote: String? {
    guard retryPreparation == true, let localBaseRef else { return nil }
    let name = ["refs/heads/", "refs/remotes/"].first(where: localBaseRef.hasPrefix).map { String(localBaseRef.dropFirst($0.count)) } ?? localBaseRef
    return said("This computer has a copy of %1$@. It may be older than the branch on the remote.", name)
  }

  @MainActor var promptLink: String? {
    Workspace.palettePromptLink(promptText.trimmingCharacters(in: .whitespacesAndNewlines), repositoryKey: nil, provider: nil, model: nil)?
      .absoluteString
  }
}

/// Where copied words go and how a place for a file is asked. A test takes both over.
@MainActor enum Handover {
  static var board = NSPasteboard.general
  static var place: (NSSavePanel, NSWindow, @escaping (URL) -> Void) -> Void = { panel, window, done in
    panel.beginSheetModal(for: window) { if $0 == .OK, let url = panel.url { done(url) } }
  }
}

extension MessageRow {
  func saveAttachment(_ file: FoxKit.Attachment, data: Data) { savePicture(data, name: file.name) }

  func savePicture(_ data: Data, name: String) {
    guard let window else { return }
    let panel = NSSavePanel()
    panel.appearance = effectiveAppearance
    panel.nameFieldStringValue = (name as NSString).lastPathComponent
    Handover.place(panel, window) { url in
      do { try data.write(to: url, options: .atomic) } catch { window.presentError(error) }
    }
  }
}

extension Transcript {
  var conversation: Conversation? {
    sequence(first: superview, next: { $0?.superview }).compactMap { $0 as? Conversation }.first
  }

  func openAutomation(_ id: String) {
    guard let conversation, let owner = conversation.workspace?.owner else { return }
    let environment = conversation.place.destination?.environmentID
    let target = "scheduled-task:" + id
    guard let host = conversation.server as? any ProjectSettingsHost else {
      owner.openSettings(.scheduling, target: target, environment: environment)
      return
    }
    Task { [weak owner, weak conversation] in
      do {
        let answer = try await host.projectSettingsRequest("scheduledTasks.subscribe", [:])
        if let tasks = answer["tasks"]?.elements, !tasks.contains(where: { $0["id"]?.string == id }) {
          conversation?.report?(NativeStrings.text("This automation is no longer available."))
          return
        }
        owner?.openSettings(.scheduling, target: target, environment: environment)
      } catch {
        conversation?.report?(NativeStrings.text("Could not load scheduled tasks") + ": " + settingsRefusal(error))
      }
    }
  }
}

extension Transcript {
  func forkResponse(_ message: ChatMessage) {
    guard let conversation, let remote = conversation.server as? RemoteServer,
      let run = message.runID, conversation.online, !copying
    else { return }
    copying = true
    conversation.report?(NativeStrings.text("Copying chat…"))
    let target = UUID().uuidString
    let chat = conversation.id
    Task { [weak self, weak conversation] in
      defer { self?.copying = false }
      do {
        try await remote.forkResponse(chat: chat, run: run, target: target)
        conversation?.report?("")
        conversation?.workspace?.open(target)
      } catch { conversation?.report?(error.localizedDescription) }
    }
  }

  func replyToResponse(_ message: ChatMessage) {
    guard let conversation else { return }
    var excerpt = String(message.text.prefix(1200))
    if excerpt.count < message.text.count {
      excerpt = excerpt.replacing(/\s\S*$/, with: "") + "…"
    }
    excerpt = excerpt.split(separator: "\n", omittingEmptySubsequences: false).map { "> " + $0 }.joined(separator: "\n")
    let old = conversation.editor.promptText
    let prefix = old.isEmpty ? "" : old + "\n\n"
    conversation.editor.setPrompt(prefix + excerpt + "\n\n", style: conversation.s)
    conversation.editor.setSelectedRange(
      NSRange(location: conversation.editor.string.utf16.count, length: 0))
    conversation.editor.didChangeText()
    conversation.window?.makeFirstResponder(conversation.editor)
  }

  func savePlan(path: String, markdown: String) {
    guard let conversation, let remote = conversation.server as? RemoteServer,
      conversation.workspaceWriteBlock == nil else { return }
    let chat = conversation.id
    Task { [weak conversation] in
      do {
        guard let cwd = await remote.directory(chat) else {
          throw FoxClientError.rejected("Folder unavailable")
        }
        let saved = try await remote.saveTranscriptPlan(cwd: cwd, path: path, markdown: markdown)
        conversation?.report?("Plan saved to " + saved)
      } catch { conversation?.report?(error.localizedDescription) }
    }
  }
}
