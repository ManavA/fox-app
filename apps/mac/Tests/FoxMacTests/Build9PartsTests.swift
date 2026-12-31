import AppKit
import CryptoKit
import FoxKit
import Testing

@testable import FoxKit
@testable import FoxMac

private let page = URL(filePath: #filePath).deletingLastPathComponent().appending(path: "../../../../store").standardized

@Test @MainActor func resourcesComeFromOneBundleAndAMissingOneIsNoStop() {
  #expect(AppResources.url("Lucide", "json", in: "ProjectArtwork") != nil)
  #expect(AppResources.url("Localizable", "xcstrings") != nil)
  #expect(AppResources.url("github", "svg", in: "ProjectArtwork/SourceControl", folders: [URL(filePath: "/nowhere")]) == nil)
}

@Test @MainActor func everyPageAndMenuOpens() throws {
  _ = NSApplication.shared
  let app = Application(server: FixtureServer(), live: false)
  defer { app.main.close() }
  try checkInterface(app)
}

@Test func pagesOfTheStoreEditionHaveNoPlaceholder() throws {
  for name in ["privacy-page.txt", "support-page.txt"] {
    #expect(!(try String(contentsOf: page.appending(path: name), encoding: .utf8)).contains("{{"))
  }
}

@Test @MainActor func aMessageGoesAwayByItselfAndTheConnectionComesFirst() async throws {
  _ = NSApplication.shared
  let app = Application(server: FixtureServer(), live: false)
  defer { app.main.close() }
  let workspace = app.workspace
  workspace.noticeLifetime = .milliseconds(30)
  workspace.report("Not saved.")
  #expect(workspace.warning == "Not saved.")
  workspace.reportConnection("Connection lost.")
  #expect(workspace.warning == "Connection lost.")
  workspace.dismissNotice()
  for _ in 0..<50 where !workspace.warning.isEmpty { try await Task.sleep(for: .milliseconds(10)) }
  #expect(workspace.warning.isEmpty)
}

@Test @MainActor func anUnusedNewChatTakesTheAddedProject() throws {
  _ = NSApplication.shared
  let app = Application(server: FixtureServer(), live: false)
  defer { app.main.close() }
  let workspace = app.workspace
  let first = Project(id: "trail", name: "trail-map", path: "/projects/trail-map")
  let added = Project(id: "notes", name: "field-notes", path: "/projects/field-notes")
  workspace.update(.init(projects: [first, added], chats: []))
  workspace.newChat(first.id)
  let count = workspace.tabs.ids.count
  workspace.openAddedProject(added.id)
  #expect(workspace.tabs.ids.count == count)
  #expect(workspace.focused?.draft.newChat?.projectID == added.id)
  workspace.focused?.draft.text = "Started"
  workspace.openAddedProject(first.id)
  #expect(workspace.tabs.ids.count == count + 1)
}

@Test @MainActor func modelRowsKeepTheirPlace() async throws {
  let provider = try #require(await FixtureServer().providers().first)
  func entry(_ slug: String) throws -> ModelPickerEntry {
    let json = Data("{\"slug\":\"\(slug)\",\"name\":\"\(slug)\"}".utf8)
    return ModelPickerEntry(provider: provider, model: try JSONDecoder().decode(Provider.Model.self, from: json))
  }
  let shown = [ModelPickerSection(id: "current", title: "Current models", entries: [try entry("sol"), try entry("terra")])]
  let next = [ModelPickerSection(id: "favorites", title: "Favourites", entries: [try entry("terra")]),
    ModelPickerSection(id: "current", title: "Current models", entries: [try entry("luna"), try entry("sol")])]
  let result = ModelPickerSection.keeping(shown, updatedBy: next)
  #expect(result.flatMap(\.entries).map(\.model.slug) == ["sol", "terra", "luna"])
}

#if !FOX_STORE
  @Test func threeFailuresInAMinuteEndTheRestarts() {
    var recovery = EngineRecovery()
    let start = ContinuousClock.now
    #expect(recovery.pause(after: start) == 0)
    #expect((recovery.pause(after: start + .seconds(5)) ?? 9999) < 2000)
    #expect(recovery.pause(after: start + .seconds(9)) == nil)
    #expect(recovery.pause(after: start + .seconds(80)) == 0)
  }

  @Test @MainActor func theEndOfAServerFromAnEarlierStartIsSeen() async throws {
    let server = Process()
    server.executableURL = URL(filePath: "/bin/sleep")
    server.arguments = ["30"]
    try server.run()
    let engine = Engine(resources: URL(filePath: "/nowhere"), environment: [:])
    var ended = false
    engine.onExit = { ended = true }
    engine.watchJoined(server.processIdentifier)
    server.terminate()
    for _ in 0..<100 where !ended { try await Task.sleep(for: .milliseconds(10)) }
    #expect(ended)
  }

  @MainActor private final class Copy {
    let process = Process()
    private let output = Pipe()
    private var text = ""

    init(_ folder: URL, version: String, choice: String = "useOpen") throws {
      let products = Bundle(for: BundleAnchor.self).bundleURL.deletingLastPathComponent()
      process.executableURL = products.appending(path: "FoxMac")
      process.arguments = ["--hidden-instance-check", folder.path, version, choice]
      process.standardOutput = output
      fcntl(output.fileHandleForReading.fileDescriptor, F_SETFL, O_NONBLOCK)
      try process.run()
    }

    func says(_ word: String) async throws -> Bool {
      for _ in 0..<1200 {
        var bytes = [UInt8](repeating: 0, count: 4096)
        let count = read(output.fileHandleForReading.fileDescriptor, &bytes, bytes.count)
        if count > 0 { text += String(decoding: bytes.prefix(count), as: UTF8.self) }
        if text.split(separator: "\n").contains(Substring(word)) { return true }
        try await Task.sleep(for: .milliseconds(25))
      }
      Issue.record("Expected \(word), got \(text)")
      return false
    }

    func end() { if process.isRunning { process.terminate() } }
  }

  private final class BundleAnchor {}

  @Test @MainActor func aSecondCopyShowsTheFirstOrAsks() async throws {
    let folder = FileManager.default.temporaryDirectory.resolvingSymlinksInPath()
      .appending(path: "fox-copies-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    let first = try Copy(folder, version: "1")
    defer { first.end() }
    #expect(try await first.says("opened"))

    let second = try Copy(folder, version: "1")
    defer { second.end() }
    #expect(try await second.says("left"))
    #expect(try await first.says("shown"))

    let newer = try Copy(folder, version: "2")
    defer { newer.end() }
    #expect(try await newer.says("question other version"))
    #expect(try await newer.says("left"))

    kill(first.process.processIdentifier, SIGSTOP)
    let third = try Copy(folder, version: "1")
    defer { third.end() }
    #expect(try await third.says("question no answer"))
    #expect(try await third.says("left"))
    kill(first.process.processIdentifier, SIGCONT)

    let replacing = try Copy(folder, version: "2", choice: "replace")
    defer { replacing.end() }
    #expect(try await replacing.says("opened"))
    #expect(try await first.says("quit"))
    first.process.waitUntilExit()
  }
#else
  private actor NoSessions: WorkspaceKeyStore {
    func load(base: URL, environmentID: String) async throws -> Data? { nil }
    func save(_ value: Data?, base: URL, environmentID: String) async throws {}
    func workspaceKey(_ destination: Destination) async throws -> SymmetricKey { SymmetricKey(size: .bits256) }
  }

  @Test @MainActor func theStoreEditionGoesBackToItsLastServer() async throws {
    _ = NSApplication.shared
    let suite = "fix9-\(UUID().uuidString)"
    let defaults = try #require(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    let last = Destination(base: URL(string: "http://127.0.0.1:9")!, environmentID: "environment", local: false)
    defaults.set(try JSONEncoder().encode([last]), forKey: "servers")
    let launcher = Launcher(store: NoSessions(), defaults: defaults)
    launcher.showWelcome()
    launcher.resumeLast()
    #expect(launcher.welcome.reconnecting)
    for _ in 0..<300 where launcher.welcome.reconnecting { try await Task.sleep(for: .milliseconds(20)) }
    #expect(!launcher.welcome.again.isHidden)
    #expect(launcher.welcome.note.stringValue.contains("127.0.0.1:9"))
    launcher.task?.cancel()
  }

  @Test @MainActor func theStoreSelfTestPasses() async throws {
    _ = NSApplication.shared
    try await checkStore()
  }
#endif
