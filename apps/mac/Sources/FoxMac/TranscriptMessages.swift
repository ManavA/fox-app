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
    let prompt = promptText.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !prompt.isEmpty, prompt.utf16.count <= 8_000 else { return nil }
    var url = URLComponents()
    url.scheme = "https"
    url.host = "app.t3.codes"
    url.path = "/new"
    url.queryItems = [URLQueryItem(name: "prompt", value: prompt)]
    return url.url?.absoluteString
  }
}

extension MessageRow {
  func saveAttachment(_ file: FoxKit.Attachment, data: Data) {
    guard let window else { return }
    let panel = NSSavePanel()
    panel.appearance = effectiveAppearance
    panel.nameFieldStringValue = (file.name as NSString).lastPathComponent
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
    #if FOX_STORE
      guard let destination = conversation?.place.destination,
        var link = URLComponents(
          url: destination.base.appending(path: "settings/scheduled-tasks"),
          resolvingAgainstBaseURL: false)
      else { return }
      link.queryItems = [
        URLQueryItem(name: "environmentId", value: destination.environmentID),
        URLQueryItem(name: "taskId", value: id),
      ]
      if let url = link.url { NSWorkspace.shared.open(url) }
    #else
      guard let conversation, let owner = conversation.workspace?.owner,
        let remote = conversation.server as? RemoteServer
      else { return }
      Task { [weak owner, weak conversation] in
        do {
          guard let schedule = try await remote.schedules().first(where: { $0.id == id }) else {
            conversation?.report?("This automation is no longer available.")
            return
          }
          owner?.openSettings(.scheduling, target: schedule.title)
        } catch {
          conversation?.report?("Could not open automation: " + error.localizedDescription)
        }
      }
    #endif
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
