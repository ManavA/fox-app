import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

@MainActor @Suite(.serialized) struct Proof14LedgerTests {
  private func remote() throws -> RemoteServer {
    try RemoteServer(base: #require(URL(string: "http://127.0.0.1:1")), credential: .stored,
      model: .init(instanceId: "fixture", model: "fixture"))
  }

  private func emptyWorkspace(live: Bool) throws -> Workspace {
    let language = NativeStrings.choice
    let mask = ScreenMask.on
    defer {
      NativeStrings.choice = language
      ScreenMask.on = mask
    }
    let workspace = Workspace(try remote(), Preferences(), Tabs(), live: live)
    workspace.permissions = ["orchestration:operate"]
    workspace.scratchRoot = "/scratch"
    workspace.update(.init())
    workspace.setFrameSize(NSSize(width: 1000, height: 700))
    workspace.layout()
    return workspace
  }

  private func action(_ title: String, in view: NSView) throws -> ActionButton {
    try #require(allViews(view).compactMap { $0 as? ActionButton }
      .first { $0.title == title && !$0.isHiddenOrHasHiddenAncestor })
  }

  @Test func addProjectOpensOnePanelForFoldersAndNewProjects() throws {
    let workspace = try emptyWorkspace(live: true)
    try action("Add project", in: workspace.canvas).performClick(nil)
    let panel = try #require(workspace.projectPanel)
    #expect(panel.rowTitles.contains("Open a folder…"))
    #expect(panel.rowTitles.contains("New empty project…"))
  }

  @Test func emptyWorkspaceStartsPreparingAProjectlessDraft() throws {
    let workspace = try emptyWorkspace(live: false)
    try action("Chat without a project", in: workspace.canvas).performClick(nil)
    let draft = try #require(workspace.focused)
    let request = try #require(draft.scratchTask)
    request.cancel()
    #expect(draft.draftFeedbackHeading.stringValue == "Opening draft…")
  }

  #if !FOX_STORE
    @Test func emptyWorkspaceOpensTheImporter() throws {
      let workspace = try emptyWorkspace(live: true)
      let window = RecordingSheetWindow(contentRect: workspace.bounds, styleMask: [.titled],
        backing: .buffered, defer: false)
      window.isReleasedWhenClosed = false
      window.contentView = workspace
      defer { window.finishSheet(); window.close() }
      workspace.layout()
      try action("Import", in: workspace.canvas).performClick(nil)
      let importer = try #require(workspace.importDialog)
      #expect(window.presented === importer.dialog.panel)
    }
  #endif

  @Test func fileAndThemeModesNameTheirSearchFields() throws {
    let workspace = Workspace(try remote(), Preferences(), Tabs(), live: false)
    let project = Project(id: "project", name: "Project", path: "/project")
    let chat = Chat(id: "chat", projectID: project.id, title: "Chat", status: .idle, updatedAt: .now)
    workspace.update(.init(projects: [project], chats: [chat]))
    workspace.open(chat.id)
    let commands = workspace.commandPaletteActions()
    let theme = try #require(commands.first { $0.title == "Change theme" })
    let palette = Palette(workspace.s, [theme], "Search commands")
    palette.performSelection()
    #expect(palette.field.placeholderString == "Search themes")
    try #require(commands.first { $0.title == "Go to file" }).run()
    defer { workspace.hidePalette() }
    #expect(workspace.palette?.field.placeholderString == "Search files…")
  }

  @Test func paletteZoomsTheSelectedPaneAndRestoresIt() throws {
    let app = Application(server: FixtureServer(), live: false)
    let workspace = app.workspace
    let project = Project(id: "project", name: "Project", path: "/project")
    let chat = Chat(id: "chat", projectID: project.id, title: "Chat", status: .idle, updatedAt: .now)
    workspace.update(.init(projects: [project], chats: [chat]))
    workspace.open(chat.id)
    workspace.showPanel(.terminal(chat.id, "term-1"))
    let pane = try #require(workspace.selected)
    let original = workspace.tabs.layout
    let zoom = try #require(workspace.commandPaletteActions().first { $0.title == "Zoom pane" })
    zoom.run()
    #expect(workspace.effectiveZoom == pane)
    zoom.run()
    #expect(workspace.effectiveZoom == nil && workspace.tabs.layout == original)
  }
}

#if !FOX_STORE
  @MainActor private final class RecordingSheetWindow: NSWindow {
    private(set) var presented: NSWindow?
    private var completion: ((NSApplication.ModalResponse) -> Void)?

    override func beginSheet(_ sheetWindow: NSWindow,
      completionHandler handler: ((NSApplication.ModalResponse) -> Void)? = nil)
    {
      presented = sheetWindow
      completion = handler
    }

    func finishSheet() {
      completion?(.cancel)
      completion = nil
      presented = nil
    }
  }
#endif
