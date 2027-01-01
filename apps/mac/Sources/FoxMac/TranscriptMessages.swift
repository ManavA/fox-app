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
    automation && scheduledTaskID == nil ? text.replacing(Self.schedulePrefix, with: "") : text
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

  @MainActor var promptLink: String? {
    Workspace.palettePromptLink(promptText.trimmingCharacters(in: .whitespacesAndNewlines), repositoryKey: nil, provider: nil, model: nil)?
      .absoluteString
  }
}

extension MessageRow {
  func saveAttachment(_ file: FoxKit.Attachment, data: Data) { savePicture(data, name: file.name) }

  func savePicture(_ data: Data, name: String) {
    guard let window else { return }
    let panel = NSSavePanel()
    panel.appearance = effectiveAppearance
    panel.nameFieldStringValue = (name as NSString).lastPathComponent
    panel.beginSheetModal(for: window) { result in
      guard result == .OK, let url = panel.url else { return }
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
    let excerpt = String(message.text.prefix(1200)).split(
      separator: "\n", omittingEmptySubsequences: false
    )
    .map { "> " + $0 }.joined(separator: "\n")
    let old = conversation.editor.string
    let prefix = old.isEmpty ? "" : old + "\n\n"
    conversation.editor.string = prefix + excerpt + "\n\n"
    conversation.editor.setSelectedRange(
      NSRange(location: conversation.editor.string.utf16.count, length: 0))
    conversation.editor.didChangeText()
    conversation.window?.makeFirstResponder(conversation.editor)
  }

  func savePlan(path: String, markdown: String) {
    guard let conversation, let remote = conversation.server as? RemoteServer else { return }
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
