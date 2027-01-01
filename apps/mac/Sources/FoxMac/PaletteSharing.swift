import AppKit
import FoxKit

extension Workspace {
  func restartPaletteAgent(_ chat: Chat, server: RemoteServer, project: Project?) {
    guard let window else { return }
    GeneralDialog.ask(s, title: "Restart the agent session?",
      message: "Fox keeps this conversation. Your next message starts a new session.", symbol: "arrow.clockwise",
      buttons: [("Cancel", .cancel), ("Restart session", .primary)]) { [weak self] pressed in
      guard pressed == 1 else { return }
      Task { [weak self] in
        guard let self, chatWriteBlock(chat.id) == nil else { return }
        do {
          try await server.restartPaletteSession(for: ComputerID.local(chat.id), provider: chat.model?.instanceId, path: project?.path)
          report("Your next message will restart the agent.", in: chat.id)
        } catch { report(error.localizedDescription, in: chat.id) }
      }
    }.present(on: window)
  }

  func palettePromptLinkActions(_ conversation: Conversation, project: Project?) -> [Command] {
    let text = conversation.editor.promptText.trimmingCharacters(in: .whitespacesAndNewlines)
    guard let link = Self.palettePromptLink(text, repositoryKey: nil, provider: nil, model: nil) else { return [] }
    var actions = [
      Command("Actions", "Copy prompt link", icon: "link") { [weak self] in self?.copyPaletteLink(link) },
    ]
    let model = conversation.draft.selection ?? commandChat?.model
    let driver = facts(for: conversation.id).providers.first { $0.instanceId == model?.instanceId }?.driver
    if let key = project?.repositoryKey,
      let link = Self.palettePromptLink(text, repositoryKey: key, provider: driver, model: model?.model)
    {
      actions.append(Command("Actions", "Copy prompt link with repo and model", icon: "link") { [weak self] in
        self?.copyPaletteLink(link)
      })
    }
    return actions
  }

  static func palettePromptLink(_ text: String, repositoryKey: String?, provider: String?, model: String?) -> URL? {
    guard !text.isEmpty, text.utf16.count <= 8_000 else { return nil }
    let cleaned = text.unicodeScalars.filter {
      $0 == "\n" || $0 == "\t" || (!CharacterSet.controlCharacters.contains($0) && $0 != "\u{FFFC}")
    }
    let prompt = String(String.UnicodeScalarView(cleaned)).trimmingCharacters(in: .whitespacesAndNewlines)
    guard !prompt.isEmpty, var target = URLComponents(string: "fox-app://new") else { return nil }
    var query = [URLQueryItem(name: "prompt", value: prompt)]
    if let repositoryKey {
      guard let repo = webAddress("https://" + repositoryKey), let host = repo.host,
        repo.query == nil, repo.fragment == nil, !repo.path.isEmpty else { return nil }
      let value = host == "github.com" ? String(repo.path.dropFirst()) : repo.absoluteString
      query.append(URLQueryItem(name: "repo", value: value))
    }
    if let provider {
      query.append(URLQueryItem(name: "provider", value: provider))
      if let model { query.append(URLQueryItem(name: "model", value: model)) }
    }
    target.queryItems = query
    target.percentEncodedQuery = target.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
    return target.url
  }

  private func copyPaletteLink(_ url: URL) {
    NSPasteboard.general.clearContents()
    NSPasteboard.general.setString(url.absoluteString, forType: .string)
    report("Prompt link copied.")
  }
}
