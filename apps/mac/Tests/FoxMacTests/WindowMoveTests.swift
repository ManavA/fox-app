import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac
@testable import FoxTerm

@Suite(.serialized) @MainActor struct WindowMoveTests {
  private func windows() throws -> (Application, Application) {
    NSApplication.shared.setActivationPolicy(.prohibited)
    let app = Application(server: FixtureServer(sample: true), live: false)
    let w = app.workspace
    let project = Project(id: "trail", name: "trail-map", path: "/sample/trail-map")
    w.update(.init(projects: [project], chats: ["a", "b", "c", "d"].map {
      Chat(id: $0, projectID: "trail", title: "Chat " + $0, status: .idle, updatedAt: .now)
    }))
    w.tabs = Tabs()
    let away = w.tabs.insert(.pane(.chat("d")))
    w.tabs.insert(.split(UUID(), false, 0.5, .pane(.chat("a")), .pane(.chat("b"))), at: 0)
    w.displayTab()
    app.detach(away, nil)
    let child = try #require(app.children.first)
    app.main.setFrame(NSRect(x: 0, y: 0, width: 1300, height: 800), display: false)
    child.main.setFrame(NSRect(x: 1400, y: 0, width: 900, height: 800), display: false)
    for one in [app, child] { one.workspace.layoutSubtreeIfNeeded() }
    return (app, child)
  }

  private func drag(_ pane: Pane, from: Application, to: Application, over target: Pane, drop: Bool = true) throws {
    let w = from.workspace, other = to.workspace
    let number = WorkspaceDrag.windowNumber
    defer { WorkspaceDrag.windowNumber = number }
    WorkspaceDrag.windowNumber = { _ in to.main.windowNumber }
    let host = try #require(other.panes[target])
    let screen = to.main.convertPoint(toScreen: host.convert(NSPoint(x: host.bounds.width - 20, y: host.bounds.height / 2), to: nil))
    let end = from.main.convertPoint(fromScreen: screen)
    let start = try #require(w.panes[pane]).convert(NSPoint(x: 60, y: 14), to: nil)
    w.beginDrag(tab: try #require(w.tabs.containing(pane)), pane: pane, at: start)
    w.trackDrag(at: end)
    #expect(other.dragSession != nil && !other.dropHighlight.isHidden && w.dragPreview.isHidden)
    if drop { w.endDrag(at: end) } else { w.cancelDrag() }
    #expect(other.dragSession == nil && w.dragSession == nil && !Pointer.carries)
  }

  @Test func aPaneMovesIntoAnotherWindowAndBack() throws {
    let (app, child) = try windows()
    defer { child.main.close(); app.main.close() }
    let w = app.workspace, other = child.workspace
    let view = try #require(w.panes[.chat("a")])
    let before = w.tabs.arrangement
    try drag(.chat("a"), from: app, to: child, over: .chat("d"), drop: false)
    #expect(w.tabs.arrangement.sameOrder(as: before) && other.leaves == [.chat("d")])
    try drag(.chat("a"), from: app, to: child, over: .chat("d"))
    #expect(w.leaves == [.chat("b")] && other.leaves == [.chat("d"), .chat("a")])
    #expect(other.panes[.chat("a")] === view)
    other.undoMove()
    #expect(w.tabs.arrangement.sameOrder(as: before) && other.leaves == [.chat("d")])
    #expect(w.panes[.chat("a")] === view)
  }

  @Test func theLastTabOfAWindowComesHomeAndClosesIt() throws {
    let (app, child) = try windows()
    defer { app.main.close() }
    child.moveToMainWindow(try #require(child.workspace.tabs.active))
    #expect(app.children.isEmpty && app.workspace.leaves == [.chat("d")])
  }

  @Test func closingAWindowPutsItsTabsBackAndKeepsTheTabInFront() throws {
    let (app, child) = try windows()
    defer { app.main.close() }
    let w = app.workspace, shown = try #require(w.tabs.active)
    let view = try #require(child.workspace.panes[.chat("d")])
    try #require(child.workspace.drafts["d"]).text = "Not sent yet"
    child.workspace.newChat("trail")
    #expect(child.workspace.tabs.ids.count == 2)
    #expect(child.windowShouldClose(child.main))
    child.main.close()
    let back = try #require(w.tabs.containing(.chat("d")))
    #expect(app.children.isEmpty && w.tabs.active == shown && w.tabs.ids.count == 2)
    #expect(w.drafts["d"]?.text == "Not sent yet")
    w.selectTab(back)
    #expect(w.panes[.chat("d")] === view)
  }

  @Test func theMenuOfASecondWindowMovesItsTabBack() throws {
    let (app, child) = try windows()
    defer { app.main.close() }
    #expect(!app.workspace.commands.contains { $0.title == "Move to main window" })
    let command = try #require(child.workspace.commands.first { $0.title == "Move to main window" })
    command.run()
    #expect(app.children.isEmpty && app.workspace.leaves == [.chat("d")])
  }

  @Test func aRowLetGoOutsideOpensAWindow() throws {
    let (app, child) = try windows()
    let number = WorkspaceDrag.windowNumber
    defer { WorkspaceDrag.windowNumber = number; app.children.forEach { $0.main.close() }; app.main.close(); _ = child }
    WorkspaceDrag.windowNumber = { _ in .min }
    let board = NSPasteboard.withUniqueName()
    board.setString("c", forType: PaletteBackdrop.chatType)
    let active = app.workspace.tabs.active
    app.workspace.rowDragEnded(board, at: NSPoint(x: 40, y: 900), .copy)
    #expect(app.children.count == 1)
    app.workspace.rowDragEnded(board, at: NSPoint(x: 40, y: 900), [])
    #expect(app.children.count == 2 && app.children.last?.workspace.leaves == [.chat("c")])
    #expect(app.workspace.tabs.active == active && app.workspace.tabs.containing(.chat("c")) == nil)
  }
}

@Suite(.serialized) @MainActor struct PaneKeyTests {
  private func stage(_ tree: Layout, tabs: [Pane] = [], width: CGFloat = 1300) -> (Workspace, NSWindow) {
    NSApplication.shared.setActivationPolicy(.prohibited)
    let w = Workspace(FixtureServer(sample: true), Preferences(), Tabs(), live: false)
    let window = LookFixture.Window(contentRect: NSRect(x: 0, y: 0, width: width, height: 800),
      styleMask: [.titled, .fullSizeContentView], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    window.contentView = w
    w.update(.init(projects: [Project(id: "trail", name: "trail-map", path: "/sample/trail-map")],
      chats: (0..<24).map { Chat(id: "c\($0)", projectID: "trail", title: "Chat number \($0)", status: .idle, updatedAt: .now) }))
    w.tabs = Tabs()
    for pane in tabs { w.tabs.insert(.pane(pane)) }
    w.tabs.insert(tree, at: 0)
    w.displayTab()
    w.layoutSubtreeIfNeeded()
    return (w, window)
  }

  @Test func focusAndSwapWorkFromAChat() throws {
    let shell = Pane.terminal("c0", "one")
    let (w, window) = stage(.split(UUID(), false, 0.3, .pane(.chat("c0")), .split(UUID(), true, 0.7, .pane(shell), .pane(.chat("c1")))))
    defer { window.close() }
    w.focus(.chat("c0"))
    #expect(w.runKeyboardCommand("terminal.focusRight") && w.selected != .chat("c0"))
    #expect(w.runKeyboardCommand("terminal.focusLeft") && w.selected == .chat("c0"))
    #expect(w.runKeyboardCommand("terminal.swapPane") && w.leaves == [shell, .chat("c0"), .chat("c1")])
    #expect(w.canUndoMove)
    #expect(w.runKeyboardCommand("terminal.balancePanes"))
    w.layoutSubtreeIfNeeded()
    guard case .split(_, _, let ratio, _, _) = w.tabs.layout else { Issue.record("No split"); return }
    #expect(abs(ratio - 1.0 / 3) < 0.01)
    #expect(w.runKeyboardCommand("terminal.movePaneToTab") && w.leaves == [.chat("c0")])
  }

  @Test func manyTabsScrollInsteadOfDisappearing() throws {
    let (w, window) = stage(.pane(.chat("c0")), tabs: (1..<24).map { .chat("c\($0)") })
    defer { window.close() }
    #expect(!w.bar.isHidden && w.compactTabs.isHidden)
    #expect(w.tabCells.values.allSatisfy { !$0.isHidden && $0.frame.width >= Measures.tabMinimumWidth - Measures.tabGap })
    #expect(w.bar.cut.right && !w.bar.cut.left && w.bar.layer?.mask != nil)
    w.selectTab(try #require(w.tabs.ids.last))
    w.layoutSubtreeIfNeeded()
    #expect(w.bar.cut.left && !w.bar.cut.right)
    let cell = try #require(w.tabCells[w.tabs.ids.last ?? ""])
    #expect(cell.visibleRect.width >= cell.bounds.width - 1)
  }

  @Test func aDividerStopsAtTheSmallestSize() throws {
    let shell = Pane.terminal("c0", "one")
    let (w, window) = stage(.split(UUID(), false, 0.5, .pane(.chat("c1")), .pane(shell)))
    defer { window.close() }
    let divider = try #require(w.handles.values.first)
    divider.resize?(0.01)
    w.layoutSubtreeIfNeeded()
    #expect(try #require(w.panes[.chat("c1")]).frame.width >= 319)
    divider.resize?(0.99)
    w.layoutSubtreeIfNeeded()
    #expect(try #require(w.panes[shell]).frame.width >= 239)
  }

  @Test func theLaunchMenuIsThereAtOnceAndTheTerminalToo() async throws {
    let (w, window) = stage(.pane(.chat("c0")))
    defer { window.close() }
    w.showWorkspaceLaunchMenu()
    #expect(w.workspaceMenu != nil)
    w.workspaceMenu?.dismiss()
    let project = try #require(w.workspaceLaunchProject)
    let task = w.launchWorkspaceTerminal(project, kind: "terminal", agent: nil, model: nil)
    let pane = try #require(w.selected)
    let ref = try #require(pane.terminalRef)
    #expect(w.openingTerminals.contains(ref))
    await task?.value
    #expect(w.selected == pane && w.openingTerminals.isEmpty && w.panes[pane]?.content is TerminalView)
  }

  @Test func recentChatsOpenThePreviousOneAndListOnHold() throws {
    let (w, window) = stage(.pane(.chat("c0")), tabs: [.chat("c1")])
    defer { window.close() }
    w.focus(.chat("c0"))
    let rows = w.recentChatRows()
    #expect(rows.count == 8 && rows.first?.id == "c0")
    w.stepRecentChats(1, held: .control)
    w.stepRecentChats(1, held: .control)
    #expect(w.recentRun?.view.index == 2 && w.selected == .chat("c0"))
    w.finishRecentChats(opening: false)
    #expect(w.recentRun == nil && w.selected == .chat("c0"))
    w.stepRecentChats(1, held: .control)
    w.finishRecentChats(opening: true)
    #expect(w.selected == .chat(rows[1].id))
  }
}

@Test @MainActor func anUnknownPrefixKeyKeepsTheHint() throws {
  let style = Style(Preferences())
  let terminal = TerminalView(frame: NSRect(x: 0, y: 0, width: 460, height: 300))
  let host = PaneView(terminal, "Terminal", style)
  host.frame = NSRect(x: 0, y: 0, width: 460, height: 300)
  var preferences = Preferences()
  preferences.keyboardTerminalPrefix = .controlB
  host.configure(style, preferences)
  var actions = [String]()
  terminal.prefixAction = { actions.append($0); return $0 != "y" }
  func press(_ key: String, _ code: UInt16, _ flags: NSEvent.ModifierFlags = []) throws {
    terminal.keyDown(with: try #require(NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: flags, timestamp: 0,
      windowNumber: 0, context: nil, characters: key, charactersIgnoringModifiers: key, isARepeat: false, keyCode: code)))
  }
  try press("b", 11, .control)
  try press("y", 16)
  #expect(host.prefixMiss == "y")
  try press("\u{F702}", 123)
  #expect(actions == ["y", "left"] && host.prefixMiss == nil)
}
