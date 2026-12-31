import AppKit
import FoxKit

extension Workspace {
  func restartPaletteAgent(_ chat: Chat, server: RemoteServer, project: Project?) {
    guard let window else { return }
    let alert = NSAlert()
    alert.messageText = "Restart the agent session?"
    alert.informativeText = "Fox keeps this conversation. Your next message starts a new session."
    alert.addButton(withTitle: "Restart session")
    alert.addButton(withTitle: "Cancel")
    alert.beginSheetModal(for: window) { [weak self] response in
      guard response == .alertFirstButtonReturn else { return }
      Task { [weak self] in
        do {
          try await server.restartPaletteSession(for: chat.id, provider: chat.model?.instanceId, path: project?.path)
          self?.report("Your next message will restart the agent.")
        } catch { self?.report(error.localizedDescription) }
      }
    }
  }

  func palettePromptLinkActions(_ conversation: Conversation, project: Project?) -> [Command] {
    let text = conversation.editor.string.trimmingCharacters(in: .whitespacesAndNewlines)
    guard let link = Self.palettePromptLink(text, repositoryKey: nil, provider: nil, model: nil) else { return [] }
    var actions = [
      Command("Actions", "Copy prompt link", icon: "link") { [weak self] in self?.copyPaletteLink(link) },
    ]
    let model = conversation.draft.selection ?? contextChat?.model
    let driver = here.providers.first { $0.instanceId == model?.instanceId }?.driver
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
    guard !prompt.isEmpty, var target = URLComponents(string: "https://app.t3.codes/new") else { return nil }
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
