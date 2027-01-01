import AppKit
import CryptoKit
import FoxKit
import OSLog

// What the window showed at the last quit, sealed with the workspace key. The first frame of the next start is drawn from it.
struct LastScreen: Codable {
  struct Model: Codable, Equatable {
    var common: String
    var traits: [String]
    var title, driver: String
    var vendor: String?
    var instanceID: String? = nil
  }
  struct Screen: Codable {
    var rows, requests: [ChatMessage]
    var model: Model?
    var checkout: ComposerCheckout?
    var status: Checkout?
    var changes: Int?
    var reading: [Transcript.ReadingMark]?
  }
  var shell: ShellState
  var chats: [String: Screen]
  var machine: String
  var permissions: Set<String>
  static let rowLimit = 40
  static let readingLimit = 200

  @MainActor init(_ w: Workspace, machine: String) {
    shell = w.ownShell
    self.machine = machine
    permissions = w.permissions
    chats = [:]
    for case let chat as Conversation in w.leaves.compactMap({ w.panes[$0]?.content })
    where chat.transcript.receivedInitialSnapshot && chat.draft.newChat == nil {
      chats[chat.id] = Screen(chat, changes: w.changeCounts[chat.id])
    }
  }

  static var folder: URL? {
    guard let id = Bundle.main.bundleIdentifier, id.hasPrefix("com.foxapp") else { return nil }
    return FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first?
      .appending(path: id).appending(path: "last-screen")
  }

  static func file(_ destination: Destination, in folder: URL) -> URL {
    let name = SHA256.hash(data: Data(destination.key.utf8)).map { String(format: "%02x", $0) }.joined()
    return folder.appending(path: name)
  }

  func write(to file: URL, key: SymmetricKey) throws {
    guard let data = try AES.GCM.seal(JSONEncoder().encode(self), using: key).combined else {
      throw FoxClientError.invalidFrame
    }
    try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true,
      attributes: [.posixPermissions: 0o700])
    try data.write(to: file, options: .atomic)
  }

  static func read(_ file: URL, key: SymmetricKey) -> LastScreen? {
    guard let data = try? Data(contentsOf: file), let box = try? AES.GCM.SealedBox(combined: data),
      let clear = try? AES.GCM.open(box, using: key)
    else { return nil }
    return try? JSONDecoder().decode(Self.self, from: clear)
  }

  // The key store may ask the person. The first frame does not wait for that.
  static func load(_ destination: Destination, store: any WorkspaceKeyStore, patience: DispatchTimeInterval = .milliseconds(150))
    -> (SymmetricKey, LastScreen)?
  {
    guard let folder else { return nil }
    let result = OSAllocatedUnfairLock<(SymmetricKey, LastScreen)?>(initialState: nil)
    let done = DispatchSemaphore(value: 0)
    let file = file(destination, in: folder)
    guard FileManager.default.fileExists(atPath: file.path) else { return nil }
    DispatchQueue.global(qos: .userInteractive).async {
      if let key = try? store.savedWorkspaceKey(destination), let screen = read(file, key: key) {
        result.withLock { $0 = (key, screen) }
      }
      done.signal()
    }
    return done.wait(timeout: .now() + patience) == .success ? result.withLock { $0 } : nil
  }

  static func chats(_ destination: Destination, in folder: URL) -> URL { file(destination, in: folder).appendingPathExtension("chats") }

  static func forget(_ destination: Destination) {
    guard let folder else { return }
    try? FileManager.default.removeItem(at: file(destination, in: folder))
    try? FileManager.default.removeItem(at: chats(destination, in: folder))
  }
}

// Holds the place of the server until it answers.
struct WaitingServer: FoxServer {
  func connection() -> AsyncStream<ConnectionState> { AsyncStream { _ in } }
  func shell() -> AsyncThrowingStream<ShellState, Error> { AsyncThrowingStream { _ in } }
  func chat(_ id: ChatID) -> AsyncThrowingStream<ChatUpdate, Error> { AsyncThrowingStream { _ in } }
  func send(_ command: FoxCommand) async throws { throw FoxClientError.disconnected }
  func providers() async throws -> [Provider] { [] }
  func folders(_ partialPath: String) async throws -> [ServerFolder] { [] }
  func terminals() -> AsyncThrowingStream<[TerminalInfo], Error> { AsyncThrowingStream { _ in } }
  func terminal(_ ref: TerminalRef, size: TerminalSize) -> any TerminalSession { WaitingTerminal() }
}

struct WaitingTerminal: TerminalSession {
  func events() -> AsyncThrowingStream<TerminalEvent, Error> { AsyncThrowingStream { _ in } }
  func write(_ bytes: Data) async throws { throw FoxClientError.disconnected }
  func resize(_ size: TerminalSize) async throws {}
}

extension Workspace {
  func recall(_ screen: LastScreen) {
    lastScreen = screen
    permissions = screen.permissions
    status.stringValue = screen.machine
    awaitsAgents = true
    for (id, saved) in screen.chats { changeCounts[id] = saved.changes }
    var shell = screen.shell
    shell.stale = true
    update(shell)
  }

  func recallChat(_ view: Conversation) {
    guard view.draft.newChat == nil, let saved = lastScreen?.chats[view.id] ?? shelf?[view.id] else { return }
    if changeCounts[view.id] == nil { changeCounts[view.id] = saved.changes }
    view.recall(saved)
  }
}

extension Workspace {
  // The place of the caret in the message field, kept when the connected workspace takes over.
  var composerPlace: NSRange? {
    get { focused.flatMap { window?.firstResponder === $0.editor ? $0.editor.selectedRange() : nil } }
    set {
      layoutSubtreeIfNeeded()
      guard let newValue, let editor = focused?.editor, newValue.upperBound <= editor.string.utf16.count else { return }
      window?.makeFirstResponder(editor)
      editor.setSelectedRange(newValue)
    }
  }
}

extension Conversation {
  var shownModel: LastScreen.Model? {
    guard let provider, let selection = draft.selection, let model = provider.pickerModel(selection.model) else {
      return rememberedModel
    }
    let speed = model.speed(selection)
    return .init(common: model.triggerName(driver: provider.driver),
      traits: [model.effort(selection), speed].compactMap { $0 },
      title: provider.title, driver: provider.driver, vendor: provider.vendor, instanceID: provider.instanceId)
  }

  func recall(_ saved: LastScreen.Screen) {
    rememberedModel = saved.model
    existingCheckout = saved.checkout
    checkoutStatus = saved.status
    checkoutIsRemembered = true
    pendingComposerRequests = saved.requests
    hasSnapshot = true
    if !transcript.carriesTail, transcript.carriedMarks.isEmpty { transcript.carriedMarks = saved.reading ?? [] }
    transcript.accept(.snapshot(saved.rows))
    refresh()
  }
}

extension Application {
  func saveLastScreen(in folder: URL? = LastScreen.folder) {
    guard let folder, let destination, let workspaceKey, parent == nil, !waiting, !discardsHomeHistory else { return }
    guard workspace.p.restore else { return LastScreen.forget(destination) }
    guard workspace.hasShell, !workspace.ownShell.stale else { return }
    workspace.panes.values.forEach(workspace.shelve)
    try? LastScreen(workspace, machine: workspace.status.stringValue)
      .write(to: LastScreen.file(destination, in: folder), key: workspaceKey)
  }

  func placeWindow() {
    main.setContentSize(NSSize(width: 1230, height: 820))
    main.center()
    #if !FOX_STORE
      if workspace.p.restore { main.setFrameUsingName("FoxWorkspace") }
    #endif
    placed = true
  }
}

// Times of the start, for the log category "frames" while FoxFrameMeter is set.
@MainActor enum StartClock {
  private(set) static var firstFrame: Double?
  private(set) static var live: Double?

  static func sinceStart() -> Double {
    var info = kinfo_proc()
    var size = MemoryLayout<kinfo_proc>.stride
    var name: [Int32] = [CTL_KERN, KERN_PROC, KERN_PROC_PID, getpid()]
    guard sysctl(&name, 4, &info, &size, nil, 0) == 0 else { return 0 }
    let start = info.kp_proc.p_starttime
    return Date.now.timeIntervalSince1970 - Double(start.tv_sec) - Double(start.tv_usec) / 1e6
  }

  static func drewFirstFrame() {
    guard firstFrame == nil else { return }
    firstFrame = sinceStart()
    note("start to first frame", firstFrame ?? 0)
  }

  static func wentLive() {
    guard live == nil, let firstFrame else { return }
    live = sinceStart()
    note("first frame to live content", (live ?? 0) - firstFrame)
  }

  private static func note(_ what: String, _ seconds: Double) {
    guard FrameMeter.shared != nil else { return }
    Logger(subsystem: "com.foxapp", category: "frames").notice("\(what, privacy: .public) \(seconds * 1000, format: .fixed(precision: 0)) ms")
  }
}
