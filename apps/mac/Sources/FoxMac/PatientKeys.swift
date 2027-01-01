import CryptoKit
import FoxKit
import Foundation
import os

let keychainAsks = "macOS asks for permission to open your keychain."
let keychainAdvice = "Enter your Mac password and choose Always Allow. If you choose Deny, Fox does not keep drafts and tabs this time."

/// macOS can ask the person before it opens an entry. One refusal counts for all entries until Fox saves a new sign-in.
final class PatientKeys: WorkspaceKeyStore {
  private struct State {
    var refused = false
    var closed = Set<String>()
    var missing = Set<String>()
    var keys = [String: SymmetricKey]()
    var last: Task<Void, Never>?
    var slow = 0
  }
  private let store: any WorkspaceKeyStore
  private let patience: Duration
  private let state = OSAllocatedUnfairLock(initialState: State())
  private let early = DispatchGroup()
  private let changed = OSAllocatedUnfairLock<(@MainActor @Sendable (Bool) -> Void)?>(initialState: nil)

  init(_ store: any WorkspaceKeyStore, patience: Duration = .seconds(3)) {
    self.store = store
    self.patience = patience
  }

  var waits: Bool { state.withLock { $0.slow > 0 } }

  func whenSlow(_ run: @escaping @MainActor @Sendable (Bool) -> Void) { changed.withLock { $0 = run } }

  func lacksSignIn(_ destination: Destination) -> Bool {
    let account = Self.account(destination.base, destination.environmentID)
    return state.withLock { $0.closed.contains(account) || $0.missing.contains(account) }
  }

  func load(base: URL, environmentID: String) async throws -> Data? {
    let account = Self.account(base, environmentID)
    do {
      let data = try await ask { try await $0.load(base: base, environmentID: environmentID) }
      state.withLock { if data == nil { $0.missing.insert(account) } else { $0.missing.remove(account) } }
      return data
    } catch {
      state.withLock { _ = $0.closed.insert(account) }
      throw error
    }
  }

  /// A connection without a sign-in removes its entry. An entry that Fox could not read stays.
  func save(_ value: Data?, base: URL, environmentID: String) async throws {
    let account = Self.account(base, environmentID)
    if value == nil, state.withLock({ $0.closed.contains(account) }) { return }
    try await store.save(value, base: base, environmentID: environmentID)
    guard value != nil else { return }
    state.withLock {
      $0.refused = false
      $0.closed.remove(account)
      $0.missing.remove(account)
    }
  }

  func workspaceKey(_ destination: Destination) async throws -> SymmetricKey {
    let key = try await ask { [self] store in
      if let known = state.withLock({ $0.keys[destination.key] }) { return known }
      return try await store.workspaceKey(destination)
    }
    state.withLock { $0.keys[destination.key] = key }
    return key
  }

  func savedWorkspaceKey(_ destination: Destination) throws -> SymmetricKey? {
    early.enter()
    let watch = watchTime()
    defer {
      finish(watch)
      early.leave()
    }
    do {
      let key = try store.savedWorkspaceKey(destination)
      if let key { state.withLock { $0.keys[destination.key] = key } }
      return key
    } catch {
      state.withLock { $0.refused = true }
      throw error
    }
  }

  private static func account(_ base: URL, _ id: String) -> String { base.absoluteString + "#" + id }

  private func ask<Value: Sendable>(_ read: @escaping @Sendable (any WorkspaceKeyStore) async throws -> Value) async throws -> Value {
    let turn = state.withLock { state in
      let before = state.last
      let turn = Task.detached(priority: .userInitiated) { [self] () throws -> Value in
        await before?.value
        await withCheckedContinuation { next in early.notify(queue: .global(qos: .userInitiated)) { next.resume() } }
        guard !self.state.withLock({ $0.refused }) else { throw FoxClientError.needsPairing }
        let watch = watchTime()
        defer { finish(watch) }
        do { return try await read(store) } catch {
          self.state.withLock { $0.refused = true }
          throw error
        }
      }
      state.last = Task.detached { _ = await turn.result }
      return turn
    }
    return try await turn.value
  }

  private final class Watch: Sendable {
    let told = OSAllocatedUnfairLock(initialState: (ended: false, slow: false))
  }

  private func watchTime() -> Watch {
    let watch = Watch()
    Task.detached { [self, patience] in
      try? await Task.sleep(for: patience)
      let slow = watch.told.withLock { told in
        guard !told.ended else { return false }
        told.slow = true
        return true
      }
      if slow { tell(1) }
    }
    return watch
  }

  private func finish(_ watch: Watch) {
    let slow = watch.told.withLock { told in
      told.ended = true
      return told.slow
    }
    if slow { tell(-1) }
  }

  private func tell(_ change: Int) {
    state.withLock { $0.slow += change }
    Task { @MainActor [self] in changed.withLock { $0 }?(state.withLock { $0.slow > 0 }) }
  }
}
