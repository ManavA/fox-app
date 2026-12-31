import AppKit
import CryptoKit
import FoxKit

// The last screen of each chat, in memory and sealed on disk, so that a chat opens complete.
@MainActor final class ChatShelf {
  private var screens = [String: LastScreen.Screen]()
  private var order = [String]()
  private var missing = Set<String>()
  private let folder: URL?
  private let key: SymmetricKey?
  private var filling: Task<Void, Never>?
  static let limit = 200

  init(folder: URL? = nil, key: SymmetricKey? = nil) {
    self.folder = folder
    self.key = key
  }

  private static func hash(_ text: String) -> String {
    SHA256.hash(data: Data(text.utf8)).map { String(format: "%02x", $0) }.joined()
  }
  private static func prefix(_ computer: String) -> String { hash(computer).prefix(16) + "-" }

  private func file(_ chat: String) -> URL? {
    folder?.appending(path: (ComputerID.computer(chat).map(Self.prefix) ?? "") + Self.hash(chat))
  }

  subscript(chat: String) -> LastScreen.Screen? {
    if let screen = screens[chat] { return screen }
    guard !missing.contains(chat), let key, let file = file(chat), let data = try? Data(contentsOf: file),
      let box = try? AES.GCM.SealedBox(combined: data), let clear = try? AES.GCM.open(box, using: key),
      let screen = try? JSONDecoder().decode(LastScreen.Screen.self, from: clear)
    else {
      missing.insert(chat)
      return nil
    }
    remember(chat, screen)
    return screen
  }

  func keep(_ chat: String, _ screen: LastScreen.Screen) {
    remember(chat, screen)
    guard let key, let file = file(chat) else { return }
    Task.detached(priority: .utility) {
      guard let data = try? AES.GCM.seal(JSONEncoder().encode(screen), using: key).combined else { return }
      try? FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true,
        attributes: [.posixPermissions: 0o700])
      try? data.write(to: file, options: .atomic)
    }
  }

  func forget(_ chat: String) {
    screens[chat] = nil
    order.removeAll { $0 == chat }
    if let file = file(chat) { try? FileManager.default.removeItem(at: file) }
  }

  func forget(computer: String) {
    order.removeAll { ComputerID.computer($0) == computer }
    screens = screens.filter { ComputerID.computer($0.key) != computer }
    guard let folder else { return }
    let files = (try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)) ?? []
    for file in files where file.lastPathComponent.hasPrefix(Self.prefix(computer)) {
      try? FileManager.default.removeItem(at: file)
    }
  }

  private func remember(_ chat: String, _ screen: LastScreen.Screen) {
    missing.remove(chat)
    order.removeAll { $0 == chat }
    order.append(chat)
    screens[chat] = screen
    if order.count > Self.limit { screens[order.removeFirst()] = nil }
  }

  // Fetches the screens of tabs that were not opened yet, one after the other.
  func fill(_ chats: [String], from server: @escaping @MainActor (String) -> RemoteServer?) {
    filling?.cancel()
    filling = Task { [weak self] in
      try? await Task.sleep(for: .seconds(2))
      for chat in chats {
        guard let self, !Task.isCancelled else { return }
        guard self[chat] == nil, let remote = server(chat) else { continue }
        do {
          for try await change in remote.chat(chat) {
            guard case .snapshot(let rows) = change else { continue }
            let checkout = try? await remote.composerCheckout(chat)
            var status: Checkout?
            var count: Int?
            if let path = await remote.directory(chat) {
              status = try? await remote.checkout(path)
              count = (try? await remote.branchChanges(path))?.files
            }
            guard !Task.isCancelled else { return }
            keep(chat, .init(rows: Array(rows.suffix(LastScreen.rowLimit)), requests: [], checkout: checkout, status: status,
              changes: count))
            break
          }
        } catch { continue }
      }
    }
  }

  func stop() { filling?.cancel() }
}

extension Workspace {
  var shelf: ChatShelf? { owner?.root.shelf }

  func shelve(_ host: PaneView) {
    guard let chat = host.content as? Conversation, chat.transcript.receivedInitialSnapshot, chat.draft.newChat == nil,
      !chat.checkoutIsRemembered || chat.existingCheckout != nil
    else { return }
    shelf?.keep(chat.id, .init(chat, changes: changeCounts[chat.id]))
    lastScreen?.chats[chat.id] = nil
  }

  func fillShelf() {
    let opened = Set(panes.keys).union(parked.keys)
    shelf?.fill(tabs.ids.flatMap { tabs.layouts[$0]?.leaves ?? [] }.compactMap { pane in
      guard case .chat(let id) = pane, !opened.contains(pane), drafts[id]?.newChat == nil else { return nil }
      return id
    }, from: { [weak self] id in
      guard let self, facts(for: id).connected else { return nil }
      return server(for: id) as? RemoteServer
    })
  }
}

extension LastScreen.Screen {
  @MainActor init(_ chat: Conversation, changes: Int?) {
    let items = chat.transcript.items
    let marks = chat.transcript.following ? [] : chat.transcript.readingMarks().filter(\.visible)
    let place = marks.first.flatMap { mark in items.firstIndex { $0.id == mark.id } } ?? items.count
    let start = max(0, min(place, items.count - LastScreen.rowLimit))
    self.init(rows: Array(items[start...].prefix(LastScreen.readingLimit)), requests: chat.pendingComposerRequests,
      model: chat.shownModel, checkout: chat.existingCheckout, status: chat.checkoutStatus, changes: changes,
      reading: marks.isEmpty ? nil : marks)
  }
}
