import AppKit
import FoxKit

extension ChatLink {
  static let scheme = "fox-app", host = "chat"

  static func handles(_ url: URL) -> Bool { url.scheme == scheme && url.host == host }

  static func address(environment: String, chat: String) -> String? {
    let allowed = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-._~")
    let parts = [environment, chat].compactMap { $0.addingPercentEncoding(withAllowedCharacters: allowed) }
    guard parts.count == 2, parts.allSatisfy({ !$0.isEmpty }) else { return nil }
    return "\(scheme)://\(host)/" + parts.joined(separator: "/")
  }

  init?(address url: URL) {
    let parts = url.path(percentEncoded: true).split(separator: "/").compactMap { String($0).removingPercentEncoding }
    guard Self.handles(url), parts.count == 2 else { return nil }
    self = .chat(parts[1], environment: parts[0])
  }
}

extension Workspace {
  func chatLink(_ chat: Chat) -> String? {
    guard let environment = facts(for: chat.id).serverInfo?.environmentID else { return nil }
    return ChatLink.address(environment: environment, chat: ComputerID.local(chat.id))
  }

  static func readsLink(_ url: URL) -> Bool { DraftLink.handles(url) || ChatLink.handles(url) }

  /// The one reader for links to Fox: a chat, or a prompt for a new one.
  func openLink(_ url: URL) {
    guard case .chat(let id, let environment)? = ChatLink(address: url) else { return openDraftLink(url) }
    guard let link = linkedChat(id, environment: environment, from: "") else { return }
    open(link)
    window?.makeKeyAndOrderFront(nil)
  }
}
