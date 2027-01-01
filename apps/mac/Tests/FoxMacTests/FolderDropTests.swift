import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

@MainActor private func stage(_ chats: [Chat]) -> Workspace {
  let w = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
  w.frame = NSRect(x: 0, y: 0, width: 1000, height: 700)
  w.update(.init(projects: [Project(id: "trail", name: "trail-map", path: "/sample/trail-map")], chats: chats))
  w.layoutSubtreeIfNeeded()
  return w
}

private let chats = ["one", "two"].map {
  Chat(id: $0, projectID: "trail", title: $0, status: .idle, updatedAt: .now)
}

private func folder(_ name: String) throws -> URL {
  let url = FileManager.default.temporaryDirectory.appending(path: "fox-drop-\(UUID().uuidString)/\(name)")
  try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
  return url
}

@Test @MainActor func aFolderOverTheSidebarShowsTheHintAndAddsAProject() async throws {
  let w = stage(chats)
  let drop = try #require(w.sidebarDrop)
  let url = try folder("glacier")
  defer { try? FileManager.default.removeItem(at: url.deletingLastPathComponent()) }
  #expect(w.rail.registeredDraggedTypes.contains(.fileURL))
  #expect(drop.hold([url], at: NSPoint(x: 60, y: 300)) == .copy)
  #expect(drop.hint.superview === w.rail)
  #expect(drop.hint.frame == w.rail.bounds.insetBy(dx: 6, dy: 6))
  drop.leave()
  #expect(drop.hint.superview == nil)

  await w.addFolders([url])?.value
  let project = try #require(w.focused?.draft.newChat?.projectID)
  var updates = w.server.shell().makeAsyncIterator()
  let shell = try #require(try await updates.next())
  #expect(shell.projects.first { $0.id == project }?.name == "glacier")
}

@Test @MainActor func aFolderThatIsAProjectOnlyOpens() async throws {
  let w = stage(chats)
  await w.addFolders([URL(filePath: "/sample/trail-map/", directoryHint: .isDirectory)])?.value
  #expect(w.focused?.draft.newChat?.projectID == "trail")
}

@Test @MainActor func aFolderIsRefusedWhileThisComputerIsAway() throws {
  let w = stage(chats)
  let url = try folder("glacier")
  defer { try? FileManager.default.removeItem(at: url.deletingLastPathComponent()) }
  w.connected = false
  let drop = try #require(w.sidebarDrop)
  #expect(drop.hold([url], at: NSPoint(x: 60, y: 300)) == [])
  #expect(drop.hint.label.stringValue == NativeStrings.text("This computer is not connected"))
  #expect(!drop.drop([url], at: NSPoint(x: 60, y: 300)))
}

@Test @MainActor func aFileOverAChatMarksItAndOpensItAfterAShortHold() async throws {
  let w = stage(chats)
  let parent = try folder("files")
  defer { try? FileManager.default.removeItem(at: parent.deletingLastPathComponent()) }
  let file = parent.appending(path: "route.txt")
  try Data("north".utf8).write(to: file)
  w.open("one")
  w.layoutSubtreeIfNeeded()
  let drop = try #require(w.sidebarDrop)
  let row = try #require(w.sidebar.entries.firstIndex { $0.chat?.id == "two" })
  let rect = w.sidebar.table.convert(w.sidebar.table.rect(ofRow: row), to: w.rail)
  let point = NSPoint(x: rect.midX, y: rect.midY)
  #expect(drop.hold([file], at: point) == .copy)
  #expect(drop.mark.superview === w.rail)
  #expect(w.current?.id == "one")
  try await Task.sleep(for: .milliseconds(750))
  #expect(w.current?.id == "two")
  #expect(drop.drop([file], at: point))
  for _ in 0..<100 where w.focused?.draft.files.isEmpty != false { try await Task.sleep(for: .milliseconds(10)) }
  #expect(w.focused?.id == "two")
  #expect(w.focused?.draft.files.map(\.name) == ["route.txt"])
  #expect(drop.hold([file], at: NSPoint(x: 60, y: w.rail.bounds.maxY - 4)) == [])
}

@Test @MainActor func onlyAnEmptyPageAndANewChatTakeFolders() throws {
  let w = stage(chats)
  let url = try folder("glacier")
  defer { try? FileManager.default.removeItem(at: url.deletingLastPathComponent()) }
  let drop = try #require(w.pageDrop)
  let middle = NSPoint(x: w.canvas.bounds.midX, y: w.canvas.bounds.midY)
  w.open("one")
  w.layoutSubtreeIfNeeded()
  #expect(drop.hold([url], at: middle) == [])
  w.startNewChat()
  w.layoutSubtreeIfNeeded()
  #expect(drop.hold([url], at: middle) == .copy)
}

@MainActor private func liveDropApplication(_ defaults: UserDefaults) -> Application {
  let app = Application(server: FixtureServer(), destination: Destination(
    base: URL(filePath: "/"), environmentID: "local-drop", local: true), defaults: defaults)
  #if FOX_STORE_ENGINE
    app.folderAccess = FolderAccess(defaults, ports: .init(save: { Data($0.path.utf8) }))
  #endif
  app.workspace.permissions = ["orchestration:operate"]
  app.workspace.update(.init())
  app.workspace.layoutSubtreeIfNeeded()
  return app
}

@Test @MainActor func aLiveSidebarFolderDropAddsOneProjectWithoutAProjectPanel() async throws {
  let suite = "fox-drop-\(UUID().uuidString)"
  let defaults = try #require(UserDefaults(suiteName: suite))
  let app = liveDropApplication(defaults)
  defer { app.saveTask?.cancel(); defaults.removePersistentDomain(forName: suite) }
  let w = app.workspace
  let drop = try #require(w.sidebarDrop)
  let url = try folder("glacier")
  defer { try? FileManager.default.removeItem(at: url.deletingLastPathComponent()) }

  #expect(drop.drop([url], at: NSPoint(x: 60, y: 300)))
  #expect(w.projectPanel == nil)
  for _ in 0..<100 where w.focused?.draft.newChat?.projectID == nil {
    try await Task.sleep(for: .milliseconds(10))
  }
  var updates = w.server.shell().makeAsyncIterator()
  let shell = try #require(try await updates.next())
  #expect(shell.projects.filter { $0.path == url.path }.map(\.name) == ["glacier"])
  let selected = try #require(w.focused?.draft.newChat?.projectID)
  #expect(selected == shell.projects.first { $0.path == url.path }?.id)
  #if FOX_STORE_ENGINE
    #expect(app.folderAccess.folders == [url])
  #endif
}

@Test @MainActor func aLiveEmptyCanvasDropAddsAllFoldersAndOpensTheLast() async throws {
  let suite = "fox-drop-\(UUID().uuidString)"
  let defaults = try #require(UserDefaults(suiteName: suite))
  let app = liveDropApplication(defaults)
  defer { app.saveTask?.cancel(); defaults.removePersistentDomain(forName: suite) }
  let w = app.workspace
  let drop = try #require(w.pageDrop)
  #expect(w.leaves.isEmpty)
  let first = try folder("glacier")
  defer { try? FileManager.default.removeItem(at: first.deletingLastPathComponent()) }
  let last = try folder(#"tundra\maps"#)
  defer { try? FileManager.default.removeItem(at: last.deletingLastPathComponent()) }

  #expect(drop.drop([first, last], at: NSPoint(x: w.canvas.bounds.midX, y: w.canvas.bounds.midY)))
  #expect(w.projectPanel == nil)
  for _ in 0..<100 where w.focused?.draft.newChat?.projectID == nil {
    try await Task.sleep(for: .milliseconds(10))
  }
  var updates = w.server.shell().makeAsyncIterator()
  let shell = try #require(try await updates.next())
  #expect(shell.projects.filter { [first.path, last.path].contains($0.path) }.map(\.name).sorted() == ["glacier", #"tundra\maps"#])
  let selected = try #require(w.focused?.draft.newChat?.projectID)
  #expect(selected == shell.projects.first { $0.path == last.path }?.id)
  #if FOX_STORE_ENGINE
    #expect(app.folderAccess.folders == [first, last])
  #endif
}

#if !FOX_STORE || FOX_STORE_ENGINE
  @Test @MainActor func aFolderIsRefusedWhenTheDockWorkspaceGoesStale() throws {
    let suite = "fox-dock-drop-\(UUID().uuidString)"
    let defaults = try #require(UserDefaults(suiteName: suite))
    let app = liveDropApplication(defaults)
    defer { app.saveTask?.cancel(); defaults.removePersistentDomain(forName: suite) }
    var stale = app.workspace.shell
    stale.markStale()
    app.homeShell = stale
    app.workspace.update(stale)
    let launcher = Launcher()
    launcher.app = app
    let url = try folder("glacier")
    defer { try? FileManager.default.removeItem(at: url.deletingLastPathComponent()) }

    launcher.application(NSApplication.shared, open: [url])
    #expect(app.workspace.chatNotices[app.workspace.noticeChat] == NativeStrings.text("This computer is not connected"))
  }
#endif
