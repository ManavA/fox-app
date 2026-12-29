import CryptoKit
import Foundation
import Observation

/// Supply a separate 32-byte key per signed-in profile. Discard it on sign-out.
public actor SnapshotCache {
  private let root: URL
  private let key: SymmetricKey
  public let environmentID: String
  public init(directory: URL, environmentID: String, key: Data) throws {
    guard directory.isFileURL, !environmentID.isEmpty, key.count == 32 else {
      throw FoxClientError.invalidEndpoint
    }
    root = directory
    self.environmentID = environmentID
    self.key = SymmetricKey(data: key)
  }
  private func path(_ id: String) -> URL {
    root.appending(path: Data(SHA256.hash(data: Data((environmentID + "\0" + id).utf8))).url64)
  }
  private func read<T: Decodable>(_ id: String) -> T? {
    let file = path(id)
    guard let data = try? Data(contentsOf: file), let box = try? AES.GCM.SealedBox(combined: data),
      let clear = try? AES.GCM.open(
        box, using: key, authenticating: Data(file.lastPathComponent.utf8))
    else { return nil }
    return try? JSONDecoder().decode(T.self, from: clear)
  }
  private func write<T: Encodable>(_ value: T, _ id: String) throws {
    let file = path(id)
    try FileManager.default.createDirectory(
      at: root, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
    let sealed = try AES.GCM.seal(
      JSONEncoder().encode(value), using: key, authenticating: Data(file.lastPathComponent.utf8))
    guard let data = sealed.combined else { throw FoxClientError.invalidFrame }
    let temp = root.appending(path: UUID().uuidString)
    try data.write(to: temp, options: .withoutOverwriting)
    defer { try? FileManager.default.removeItem(at: temp) }
    guard rename(temp.path, file.path) == 0 else { throw CocoaError(.fileWriteUnknown) }
  }
  func shell() -> ShellState? {
    var value: ShellState? = read("shell")
    value?.stale = true
    return value
  }
  func messages(_ id: String) -> [ChatMessage]? { read("chat/" + id) }
  func save(_ state: ShellState) throws { try write(state, "shell") }
  func save(_ rows: [ChatMessage], id: String) throws { try write(rows, "chat/" + id) }
}

@Observable @MainActor public final class MessageViewState: Identifiable {
  public nonisolated let id: String
  public fileprivate(set) var message: ChatMessage
  init(_ value: ChatMessage) {
    id = value.id
    message = value
  }
}

@Observable @MainActor public final class ChatViewState {
  public let id: ChatID
  public private(set) var rows: [MessageViewState] = []
  public private(set) var stale = true
  public private(set) var error: FoxClientError?
  @ObservationIgnored private var byID: [String: MessageViewState] = [:]
  public init(_ id: ChatID) { self.id = id }
  func apply(_ update: ChatUpdate) {
    switch update {
    case .snapshot(let values):
      var index = [String: MessageViewState]()
      index.reserveCapacity(values.count)
      let next = values.compactMap { value -> MessageViewState? in
        if let existing = index[value.id] {
          existing.message = value
          return nil
        }
        let row = byID[value.id] ?? MessageViewState(value)
        if row.message != value { row.message = value }
        index[value.id] = row
        return row
      }
      byID = index
      rows = next
    case .upsert(let value):
      if let row = byID[value.id] {
        row.message = value
      } else {
        let row = MessageViewState(value)
        byID[value.id] = row
        rows.append(row)
      }
    case .remove(let key):
      byID[key] = nil
      rows.removeAll { $0.id == key }
    }
  }
  public func run(_ server: any FoxServer, cache: SnapshotCache? = nil) async {
    stale = true
    error = nil
    let remote = server as? RemoteServer
    if let cache, remote?.expectedID != cache.environmentID {
      apply(.snapshot([]))
      error = .environmentChanged
      return
    }
    if let saved = await cache?.messages(id), !Task.isCancelled { apply(.snapshot(saved)) }
    var save: Task<Void, Never>?
    defer {
      stale = true
      save?.cancel()
    }
    do {
      guard let remote else {
        for try await update in server.chat(id) {
          apply(update)
          if case .snapshot = update { stale = false }
        }
        return
      }
      let events = AsyncThrowingStream<TimelineEvent, Error> { [id] c in
        Task { await remote.link.subscribe(.timeline(id, c)) }
      }
      for try await event in events {
        guard !Task.isCancelled else { return }
        switch event {
        case .change(let update): apply(update)
        case .stale(let flag): stale = flag
        }
        if let cache, !stale, save == nil {
          save = Task {
            try? await Task.sleep(for: .milliseconds(350))
            guard !Task.isCancelled else { return }
            save = nil
            if !stale { try? await cache.save(rows.map(\.message), id: id) }
          }
        }
      }
    } catch {
      if !Task.isCancelled {
        self.error = error as? FoxClientError ?? .disconnected
        if self.error == .environmentChanged || self.error == .needsPairing { apply(.snapshot([])) }
      }
    }
  }
}

@Observable @MainActor public final class ShellViewState {
  public private(set) var shell = ShellState()
  public private(set) var stale = true
  public private(set) var connection: ConnectionState = .connecting
  public init() {}
  public func run(_ server: any FoxServer, cache: SnapshotCache? = nil) async {
    stale = true
    if let cache, (server as? RemoteServer)?.expectedID != cache.environmentID {
      shell = ShellState()
      connection = .failed(FoxClientError.environmentChanged.localizedDescription)
      return
    }
    if let saved = await cache?.shell(), !Task.isCancelled { shell = saved }
    var feed: Task<Void, Never>?
    defer {
      feed?.cancel()
      stale = true
    }
    for await state in server.connection() {
      connection = state
      switch state {
      case .needsPairing, .failed: shell = ShellState()
      default: break
      }
      stale = true
      feed?.cancel()
      guard case .ready(let info) = state else { continue }
      guard cache == nil || cache?.environmentID == info.environmentID else {
        connection = .failed(FoxClientError.environmentChanged.localizedDescription)
        return
      }
      feed = Task {
        do {
          for try await value in server.shell() {
            guard !Task.isCancelled else { return }
            shell = value
            stale = value.stale
            try? await cache?.save(value)
          }
        } catch {
          if !Task.isCancelled {
            stale = true
            connection = .failed(error.localizedDescription)
          }
        }
      }
    }
  }
}
