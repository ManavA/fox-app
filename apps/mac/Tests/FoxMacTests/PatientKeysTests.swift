import AppKit
import CryptoKit
import FoxKit
import Testing
import os

@testable import FoxMac

private struct Refused: Error {}

private final class FakeKeychain: WorkspaceKeyStore {
  struct State {
    var entries = [String: Data]()
    var refuses = false
    var asked = 0
    var removed = [String]()
  }
  let state = OSAllocatedUnfairLock(initialState: State())
  let wait: TimeInterval
  let key = SymmetricKey(size: .bits256)
  init(refuses: Bool = false, wait: TimeInterval = 0, entries: [String: Data] = [:]) {
    self.wait = wait
    state.withLock { $0.refuses = refuses; $0.entries = entries }
  }
  private func open() throws {
    let refuses = state.withLock { $0.asked += 1; return $0.refuses }
    if wait > 0 { Thread.sleep(forTimeInterval: wait) }
    if refuses { throw Refused() }
  }
  func load(base: URL, environmentID: String) async throws -> Data? {
    try open()
    return state.withLock { $0.entries[environmentID] }
  }
  func save(_ value: Data?, base: URL, environmentID: String) async throws {
    state.withLock {
      if value == nil { $0.removed.append(environmentID) }
      $0.entries[environmentID] = value
    }
  }
  func workspaceKey(_ destination: Destination) async throws -> SymmetricKey { try open(); return key }
  func savedWorkspaceKey(_ destination: Destination) throws -> SymmetricKey? { try open(); return key }
}

private let desk = Destination(base: URL(string: "http://127.0.0.1:9")!, environmentID: "desk", local: false)

@MainActor private func eventually(_ what: String, _ test: () -> Bool) async throws {
  for _ in 0..<500 where !test() { try await Task.sleep(for: .milliseconds(20)) }
  #expect(test(), "\(what)")
}

@Test @MainActor func aSlowKeychainIsToldAndTheEndOfTheWaitToo() async throws {
  let keys = PatientKeys(FakeKeychain(wait: 0.6), patience: .milliseconds(100))
  var told = [Bool]()
  keys.whenSlow { told.append($0) }
  let read = Task { try await keys.workspaceKey(desk) }
  try await eventually("told while it waits") { told == [true] }
  _ = try await read.value
  try await eventually("told at the end") { told == [true, false] }

  let quick = PatientKeys(FakeKeychain(), patience: .milliseconds(100))
  var early = [Bool]()
  quick.whenSlow { early.append($0) }
  _ = try await quick.workspaceKey(desk)
  try await Task.sleep(for: .milliseconds(300))
  #expect(early.isEmpty)
}

@Test func oneRefusalCountsForAllEntriesAndRemovesNone() async throws {
  let chain = FakeKeychain(refuses: true, entries: ["desk": Data([1]), "shed": Data([2])])
  let keys = PatientKeys(chain)
  await #expect(throws: (any Error).self) { try await keys.workspaceKey(desk) }
  for id in ["desk", "shed"] {
    await #expect(throws: (any Error).self) { try await keys.load(base: desk.base, environmentID: id) }
    try await keys.save(nil, base: desk.base, environmentID: id)
  }
  #expect(chain.state.withLock { $0.asked } == 1)
  #expect(chain.state.withLock { $0.removed }.isEmpty)
  #expect(keys.lacksSignIn(desk))

  chain.state.withLock { $0.refuses = false }
  try await keys.save(Data([3]), base: desk.base, environmentID: "desk")
  #expect(!keys.lacksSignIn(desk))
  #expect(try await keys.load(base: desk.base, environmentID: "desk") == Data([3]))
}

@Test func theFirstPictureAndTheStartAskOnce() async throws {
  let chain = FakeKeychain(wait: 0.3)
  let keys = PatientKeys(chain)
  let first = Task.detached { try keys.savedWorkspaceKey(desk) }
  try await Task.sleep(for: .milliseconds(100))
  _ = try await keys.workspaceKey(desk)
  _ = try await first.value
  #expect(chain.state.withLock { $0.asked } == 1)
}

@Test func aMissingEntryIsNoSignIn() async throws {
  let keys = PatientKeys(FakeKeychain())
  #expect(!keys.lacksSignIn(desk))
  #expect(try await keys.load(base: desk.base, environmentID: "desk") == nil)
  #expect(keys.lacksSignIn(desk))
}

@Test @MainActor func aComputerWithoutSignInSaysSo() {
  let computer = Computer(desk, name: "Desk")
  computer.state = .needsPairing
  #expect(computer.label == NativeStrings.text("Sign in again"))
}

#if !FOX_STORE
  @Test @MainActor func theStartPageNamesTheKeychainAndARefusalStartsHere() async throws {
    _ = NSApplication.shared
    let empty = FileManager.default.temporaryDirectory.appending(path: "keys-\(UUID().uuidString)")
    let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 620, height: 510), styleMask: [.titled],
      backing: .buffered, defer: true)
    window.isReleasedWhenClosed = false
    let launcher = Launcher(store: FakeKeychain(refuses: true), window: window)
    launcher.engine = Engine(resources: empty, environment: ["HOME": empty.path])
    launcher.keychainWaits(true)
    let asks = NativeStrings.text("macOS asks for permission to open your keychain.")
    #expect(launcher.welcome.note.stringValue.hasPrefix(asks))
    #expect(launcher.welcome.note.stringValue.contains("Always Allow"))
    launcher.keychainWaits(false)
    #expect(launcher.welcome.note.stringValue == Welcome.introduction)

    #expect(await launcher.keyForStart(desk) == nil)
    _ = try? await launcher.store.load(base: desk.base, environmentID: desk.environmentID)
    #expect(launcher.startsHere(after: .needsPairing, previous: desk, link: nil))
    #expect(!launcher.startsHere(after: .needsPairing, previous: desk, link: desk.base))
    #expect(!launcher.startsHere(after: .waiting(retryAt: .now), previous: desk, link: nil))
  }

  @Test @MainActor func theWaitForTheKeychainCanBeLeft() async throws {
    _ = NSApplication.shared
    let empty = FileManager.default.temporaryDirectory.appending(path: "keys-\(UUID().uuidString)")
    let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 620, height: 510), styleMask: [.titled],
      backing: .buffered, defer: true)
    window.isReleasedWhenClosed = false
    let launcher = Launcher(store: FakeKeychain(), window: window)
    launcher.engine = Engine(resources: empty, environment: ["HOME": empty.path])
    let page = launcher.welcome
    page.frame = NSRect(x: 0, y: 0, width: 500, height: 430)
    page.starting = true
    launcher.keychainWaits(true)
    page.layoutSubtreeIfNeeded()
    #expect(!page.pair.isHidden)
    let room = page.note.sizeThatFits(NSSize(width: page.note.frame.width, height: .greatestFiniteMagnitude)).height
    #expect(room <= page.note.frame.height)
    launcher.askForLink()
    #expect(page.pairing && !page.note.stringValue.contains("Always Allow"))
    launcher.connect(local: false, previous: desk)
    #expect(page.note.stringValue.contains("Always Allow"))
    launcher.task?.cancel()
    launcher.showWelcome()
    page.layoutSubtreeIfNeeded()
    #expect(!page.local.isHidden)
  }
#else
  @Test @MainActor func theWaitForTheKeychainCanBeLeft() async throws {
    _ = NSApplication.shared
    let suite = "keys-\(UUID().uuidString)"
    let defaults = try #require(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    defaults.set(try JSONEncoder().encode([desk]), forKey: "servers")
    let launcher = Launcher(store: FakeKeychain(), defaults: defaults)
    launcher.main.isReleasedWhenClosed = false
    launcher.welcome.cancel.run = { launcher.showWelcome() }
    launcher.welcome.frame = NSRect(x: 0, y: 0, width: 500, height: 610)
    launcher.welcome.showReconnecting(desk)
    launcher.welcome.showKeychainWait(true, desk)
    launcher.welcome.layoutSubtreeIfNeeded()
    #expect(!launcher.welcome.cancel.isHidden && !launcher.welcome.instructions.isHidden)
    #expect(launcher.welcome.instructions.frame.maxY <= launcher.welcome.cancel.frame.minY)
    launcher.welcome.cancel.invoke()
    launcher.welcome.layoutSubtreeIfNeeded()
    #expect(!launcher.welcome.reconnecting && !launcher.welcome.submit.isHidden && launcher.welcome.note.stringValue.isEmpty)
  }

  @Test @MainActor func theStorePageNamesTheKeychain() {
    let text = NativeStrings.text("macOS asks for permission to open your keychain.")
    let welcome = StoreWelcome()
    welcome.frame = NSRect(x: 0, y: 0, width: 500, height: 610)
    welcome.showReconnecting(desk)
    welcome.layoutSubtreeIfNeeded()
    let before = welcome.heading.stringValue, font = welcome.heading.font
    welcome.showKeychainWait(true, desk)
    welcome.layoutSubtreeIfNeeded()
    #expect(welcome.heading.stringValue == text)
    #expect(welcome.heading.intrinsicContentSize.width <= welcome.heading.frame.width)
    #expect(welcome.instructions.stringValue.contains("Always Allow"))
    welcome.showKeychainWait(false, desk)
    welcome.layoutSubtreeIfNeeded()
    #expect(welcome.instructions.isHidden)
    #expect(welcome.heading.stringValue == before && welcome.heading.font?.pointSize == font?.pointSize)

    welcome.reset([])
    welcome.showKeychainWait(true, nil)
    #expect(welcome.note.stringValue.hasPrefix(text) && welcome.note.stringValue.contains("Always Allow"))
  }
#endif
