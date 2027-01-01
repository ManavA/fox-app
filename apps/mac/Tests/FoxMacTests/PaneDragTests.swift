import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac
@testable import FoxTerm

@MainActor private final class Stage {
  let w: Workspace
  let window: NSWindow
  let left = Pane.chat("a"), right = Pane.chat("b"), third = Pane.chat("c")
  let home: String, other: String

  init() {
    NSApplication.shared.setActivationPolicy(.prohibited)
    w = Workspace(FixtureServer(sample: true), Preferences(), Tabs(), live: false)
    window = LookFixture.Window(contentRect: NSRect(x: 0, y: 0, width: 1300, height: 800),
      styleMask: [.titled, .fullSizeContentView], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    window.titlebarAppearsTransparent = true
    window.titleVisibility = .hidden
    window.contentView = w
    let project = Project(id: "trail", name: "trail-map", path: "/sample/trail-map")
    w.update(.init(projects: [project], chats: ["a", "b", "c", "d"].map {
      Chat(id: $0, projectID: "trail", title: "Chat " + $0, status: .idle, updatedAt: .now)
    }))
    w.tabs = Tabs()
    other = w.tabs.insert(.pane(.chat("c")))
    home = w.tabs.insert(.split(UUID(), false, 0.5, .pane(.chat("a")), .pane(.chat("b"))), at: 0)
    w.displayTab()
    w.layoutSubtreeIfNeeded()
  }

  func event(_ type: NSEvent.EventType, _ point: NSPoint, flags: NSEvent.ModifierFlags = [], clicks: Int = 1) throws -> NSEvent {
    try #require(NSEvent.mouseEvent(with: type, location: point, modifierFlags: flags,
      timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber, context: nil,
      eventNumber: 0, clickCount: clicks, pressure: 1))
  }

  func send(_ type: NSEvent.EventType, _ point: NSPoint, flags: NSEvent.ModifierFlags = [], clicks: Int = 1) throws {
    let event = try event(type, point, flags: flags, clicks: clicks)
    try #require(event.window === window)
    guard type == .leftMouseDown else { NSApp.sendEvent(event); return }
    // A window that is not on the screen takes no first click, so the view under the pointer gets it here.
    guard w.route(event) != nil, let frame = window.contentView?.superview else { return }
    frame.hitTest(frame.convert(point, from: nil))?.mouseDown(with: event)
  }

  func point(_ side: PaneDrop, of pane: Pane) throws -> NSPoint {
    let host = try #require(w.panes[pane])
    let size = host.bounds.size
    let point: NSPoint = switch side {
    case .left: .init(x: 20, y: size.height / 2)
    case .right: .init(x: size.width - 20, y: size.height / 2)
    case .top: .init(x: size.width / 2, y: 40)
    case .bottom: .init(x: size.width / 2, y: size.height - 20)
    case .swap: .init(x: size.width / 2, y: size.height / 2)
    }
    return host.convert(point, to: nil)
  }

  func header(_ pane: Pane) throws -> NSPoint {
    let header = try #require(w.panes[pane]?.header)
    #expect(!header.isHidden)
    return header.convert(NSPoint(x: 60, y: 14), to: nil)
  }

  func tab(_ id: String) throws -> NSPoint {
    let button = try #require(w.tabCells[id]?.button)
    return button.convert(NSPoint(x: 30, y: 13), to: nil)
  }

  func drag(_ start: NSPoint, _ end: NSPoint, flags: NSEvent.ModifierFlags = []) throws {
    try send(.leftMouseDown, start, flags: flags)
    try send(.leftMouseDragged, NSPoint(x: start.x + 6, y: start.y - 6), flags: flags)
    try send(.leftMouseDragged, end, flags: flags)
    try send(.leftMouseUp, end, flags: flags)
    w.layoutSubtreeIfNeeded()
  }

  func neighbors(_ moved: Pane, _ target: Pane) -> PaneDrop? {
    guard let a = w.panes[moved]?.frame, let b = w.panes[target]?.frame else { return nil }
    func touch(_ first: CGFloat, _ second: CGFloat) -> Bool { abs(second - first - PaneView.gap) < 0.6 }
    if touch(a.maxX, b.minX) { return .left }
    if touch(b.maxX, a.minX) { return .right }
    if touch(a.maxY, b.minY) { return .top }
    if touch(b.maxY, a.minY) { return .bottom }
    return nil
  }
}

private let sides = [PaneDrop.left, .right, .top, .bottom]

@MainActor private final class Carried: NSObject, @MainActor NSDraggingInfo {
  let draggingPasteboard: NSPasteboard
  var draggingLocation: NSPoint
  var draggingDestinationWindow: NSWindow? { nil }
  var draggingSourceOperationMask: NSDragOperation { [.move, .copy] }
  var draggedImageLocation: NSPoint { draggingLocation }
  var draggedImage: NSImage? { nil }
  var draggingSource: Any? { nil }
  var draggingSequenceNumber: Int { 1 }
  var draggingFormation: NSDraggingFormation = .none
  var animatesToDestination = false
  var numberOfValidItemsForDrop = 1
  var springLoadingHighlight: NSSpringLoadingHighlight { .none }
  init(_ type: NSPasteboard.PasteboardType, _ value: String, at point: NSPoint) {
    draggingLocation = point
    let board = NSPasteboard.withUniqueName()
    board.setString(value, forType: type)
    draggingPasteboard = board
    super.init()
  }
  func slideDraggedImage(to screenPoint: NSPoint) {}
  func enumerateDraggingItems(options enumOpts: NSDraggingItemEnumerationOptions, for view: NSView?,
    classes classArray: [AnyClass], searchOptions: [NSPasteboard.ReadingOptionKey: Any],
    using block: (NSDraggingItem, Int, UnsafeMutablePointer<ObjCBool>) -> Void) {}
  func resetSpringLoading() {}
}

@Test(arguments: sides) @MainActor func aHeaderMovesItsPaneToEachSide(_ side: PaneDrop) throws {
  let stage = Stage()
  defer { stage.window.close() }
  let w = stage.w
  w.tabs.replace(stage.home, with: .split(UUID(), false, 0.4, .pane(stage.left),
    .split(UUID(), true, 0.5, .pane(stage.right), .pane(.chat("d")))))
  w.displayTab()
  w.layoutSubtreeIfNeeded()
  let views = [stage.left, stage.right, .chat("d")].map { w.panes[$0] }
  let before = w.tabs.arrangement
  try stage.drag(try stage.header(stage.left), try stage.point(side, of: .chat("d")))
  #expect(stage.neighbors(stage.left, .chat("d")) == side)
  #expect(w.selected == stage.left && w.tabs.active == stage.home)
  for (pane, view) in zip([stage.left, stage.right, .chat("d")], views) { #expect(w.panes[pane] === view) }
  #expect(w.canUndoMove)
  w.undoMove()
  #expect(w.tabs.arrangement.sameOrder(as: before) && !w.canUndoMove)
}

@Test @MainActor func theMiddleChangesPlaces() throws {
  let stage = Stage()
  defer { stage.window.close() }
  let w = stage.w
  try stage.send(.leftMouseDown, try stage.header(stage.left))
  try stage.send(.leftMouseDragged, try stage.point(.swap, of: stage.right))
  #expect((w.dropHighlight.subviews.first as? NSTextField)?.stringValue == "Change places")
  try stage.send(.leftMouseUp, try stage.point(.swap, of: stage.right))
  #expect(w.tabs.layout?.leaves == [stage.right, stage.left])
}

@Test(arguments: sides + [.swap]) @MainActor func aTabMovesIntoThePanesBesideIt(_ side: PaneDrop) throws {
  let stage = Stage()
  defer { stage.window.close() }
  let w = stage.w
  try stage.drag(try stage.tab(stage.other), try stage.point(side, of: stage.right))
  #expect(w.tabs.active == stage.home && w.tabs.layout?.leaves.contains(stage.third) == true)
  if side == .swap {
    #expect(w.tabs.layouts[stage.other]?.leaves == [stage.right])
  } else {
    #expect(stage.neighbors(stage.third, stage.right) == side)
    #expect(w.tabs.ids == [stage.home])
  }
}

@Test @MainActor func theOpenTabCanBeDroppedIntoItsNeighbor() throws {
  let stage = Stage()
  defer { stage.window.close() }
  let w = stage.w
  w.selectTab(stage.other)
  w.layoutSubtreeIfNeeded()
  let start = try stage.tab(stage.other)
  try stage.send(.leftMouseDown, start)
  try stage.send(.leftMouseDragged, NSPoint(x: start.x, y: start.y - 300))
  #expect(w.tabs.active == stage.home)
  try stage.send(.leftMouseUp, try stage.point(.right, of: stage.right))
  w.layoutSubtreeIfNeeded()
  #expect(stage.neighbors(stage.third, stage.right) == .right)
}

@Test @MainActor func theTabStripGivesAPaneItsOwnTab() throws {
  let stage = Stage()
  defer { stage.window.close() }
  let w = stage.w
  let end = try stage.tab(stage.other)
  try stage.drag(try stage.header(stage.right), NSPoint(x: end.x - 20, y: end.y))
  #expect(w.tabs.ids.count == 3 && w.tabs.ids[1] == w.tabs.active)
  #expect(w.tabs.layout?.leaves == [stage.right])
}

@Test @MainActor func commandDragMovesAPaneFromAnywhereInIt() throws {
  let stage = Stage()
  defer { stage.window.close() }
  let w = stage.w
  let host = try #require(w.panes[stage.left])
  let inside = host.convert(NSPoint(x: host.bounds.midX, y: host.bounds.midY), to: nil)
  try stage.drag(inside, try stage.point(.bottom, of: stage.right), flags: .command)
  #expect(stage.neighbors(stage.left, stage.right) == .bottom)
}

@Test(arguments: ["d", "b"], sides + [.swap])
@MainActor func aChatRowOpensWhereItIsDropped(_ chat: String, _ side: PaneDrop) throws {
  let stage = Stage()
  defer { stage.window.close() }
  let w = stage.w
  let moved = Pane.chat(chat)
  let known = w.tabs.containing(moved) != nil
  let before = w.tabs.arrangement
  let info = Carried(PaletteBackdrop.chatType, chat, at: try stage.point(side, of: stage.left))
  #expect(w.draggingEntered(info) == .copy || (known && side == .right))
  #expect(w.dragPreview.isHidden)
  #expect(w.performDragOperation(info))
  w.layoutSubtreeIfNeeded()
  #expect(w.tabs.active == stage.home)
  if side == .swap {
    #expect(known ? w.tabs.layout?.leaves == [stage.right, stage.left] : w.tabs.layout?.leaves == [moved, stage.right])
    #expect(w.tabs.containing(stage.left) != nil)
  } else {
    #expect(stage.neighbors(moved, stage.left) == side)
  }
  if !(known && side == .right) {
    w.undoMove()
    #expect(w.tabs.arrangement.sameOrder(as: before))
  }
}

@Test @MainActor func aProjectRowOpensANewChatWhereItIsDropped() throws {
  let stage = Stage()
  defer { stage.window.close() }
  let w = stage.w
  let info = Carried(SourceList.projectType, "trail", at: try stage.point(.top, of: stage.left))
  #expect(w.draggingEntered(info) == .copy)
  #expect(w.performDragOperation(info))
  w.layoutSubtreeIfNeeded()
  let draft = try #require(w.selected)
  #expect(w.tabs.active == stage.home && w.tabs.ids.count == 2)
  #expect(w.drafts[draft.chatID ?? ""]?.newChat?.projectID == "trail")
  #expect(stage.neighbors(draft, stage.left) == .top)
}

@Test @MainActor func aChatRowOnTheTabStripGetsItsOwnTab() throws {
  let stage = Stage()
  defer { stage.window.close() }
  let w = stage.w
  let end = try stage.tab(stage.other)
  let info = Carried(PaletteBackdrop.chatType, "d", at: NSPoint(x: end.x - 20, y: end.y))
  #expect(w.draggingEntered(info) == .copy)
  #expect(w.performDragOperation(info))
  #expect(w.tabs.ids.count == 3 && w.tabs.layouts[w.tabs.ids[1]]?.leaves == [.chat("d")])
}

@Test @MainActor func restingOnATabOpensItAndEscapeGoesBack() throws {
  let stage = Stage()
  defer { stage.window.close() }
  let w = stage.w
  try stage.send(.leftMouseDown, try stage.header(stage.left))
  let over = try stage.tab(stage.other)
  try stage.send(.leftMouseDragged, over)
  let since = try #require(w.dragSession?.dwell?.since)
  w.trackDrag(at: over, now: since + 0.6)
  #expect(w.tabs.active == stage.other && w.dragSession != nil)
  let escape = try workspaceKey(53, window: stage.window)
  #expect(w.route(escape) == nil)
  #expect(w.dragSession == nil && w.tabs.active == stage.home && !w.canUndoMove)
  #expect(w.tabs.layout?.leaves == [stage.left, stage.right])
}

@Test @MainActor func thePlaceOfOriginAndRefusedPlacesChangeNothing() throws {
  let stage = Stage()
  defer { stage.window.close() }
  let w = stage.w
  let before = w.tabs.arrangement
  let header = try stage.header(stage.left)
  try stage.drag(header, try stage.point(.swap, of: stage.left))
  try stage.drag(header, try stage.point(.left, of: stage.right))
  try stage.drag(header, w.rail.convert(NSPoint(x: 40, y: 300), to: nil))
  #expect(w.tabs.arrangement.sameOrder(as: before) && !w.canUndoMove)
  try stage.send(.leftMouseDown, header)
  try stage.send(.leftMouseDragged, w.rail.convert(NSPoint(x: 40, y: 300), to: nil))
  #expect(w.dragSession?.drop == .refused("Not here"))
  w.cancelDrag()
}

@Test @MainActor func aDoubleClickOnTheHeaderZoomsAndGoesBack() throws {
  let stage = Stage()
  defer { stage.window.close() }
  let w = stage.w
  for zoomed in [true, false] {
    let point = try stage.header(stage.left)
    try stage.send(.leftMouseDown, point)
    try stage.send(.leftMouseUp, point)
    try stage.send(.leftMouseDown, point, clicks: 2)
    try stage.send(.leftMouseUp, point, clicks: 2)
    w.layoutSubtreeIfNeeded()
    #expect(w.panes[stage.right]?.isHidden == zoomed)
    #expect(w.panes[stage.left]?.header.isHidden == false)
  }
}

@Test @MainActor func commandZTakesTheMoveBackUntilTextIsTyped() throws {
  let stage = Stage()
  defer { stage.window.close() }
  let w = stage.w
  func key(_ text: String, _ flags: NSEvent.ModifierFlags = []) throws -> NSEvent {
    try #require(NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: flags, timestamp: 0,
      windowNumber: stage.window.windowNumber, context: nil, characters: text, charactersIgnoringModifiers: text,
      isARepeat: false, keyCode: 6))
  }
  try stage.drag(try stage.header(stage.left), try stage.point(.swap, of: stage.right))
  w.focus(stage.left)
  #expect(w.moveNotice.superview === w.canvas)
  #expect(w.route(try key("z", .command)) == nil)
  #expect(w.tabs.layout?.leaves == [stage.left, stage.right])
  try stage.drag(try stage.header(stage.left), try stage.point(.swap, of: stage.right))
  w.focus(stage.left)
  _ = w.route(try key("x"))
  #expect(w.route(try key("z", .command)) != nil)
  #expect(w.tabs.layout?.leaves == [stage.right, stage.left])
}

@Test @MainActor func eightPanesStayVisibleAndSurviveSaving() throws {
  let stage = Stage()
  defer { stage.window.close() }
  let w = stage.w
  let panes = (0..<8).map { Pane.terminal("a", "term-\($0)") }
  func column(_ slice: ArraySlice<Pane>) -> Layout {
    .split(UUID(), true, 0.5, .pane(slice.first!), .pane(slice.last!))
  }
  let columns = [panes[0..<2], panes[2..<4], panes[4..<6], panes[6..<8]].map(column)
  let tree = Layout.split(UUID(), false, 0.5, .split(UUID(), false, 0.5, columns[0], columns[1]),
    .split(UUID(), false, 0.5, columns[2], columns[3]))
  w.tabs.replace(stage.home, with: tree)
  w.displayTab()
  w.layoutSubtreeIfNeeded()
  #expect(panes.allSatisfy { w.panes[$0]?.isHidden == false && w.panes[$0]?.header.isHidden == false })
  try stage.drag(try stage.header(panes[0]), try stage.point(.top, of: panes[7]))
  #expect(stage.neighbors(panes[0], panes[7]) == .top)
  let saved = try JSONDecoder().decode(Tabs.self, from: JSONEncoder().encode(w.tabs))
  #expect(saved.layouts[stage.home] == w.tabs.layouts[stage.home])
}

@Test @MainActor func filesGoToTheChatUnderThePointer() async throws {
  let stage = Stage()
  defer { stage.window.close() }
  let host = try #require(stage.w.panes[stage.right])
  let file = FileManager.default.temporaryDirectory.appending(path: "pane-\(UUID().uuidString).txt")
  try "trail".write(to: file, atomically: true, encoding: .utf8)
  defer { try? FileManager.default.removeItem(at: file) }
  let info = Carried(.fileURL, file.absoluteString, at: try stage.point(.top, of: stage.right))
  #expect(host.registeredDraggedTypes.contains(.fileURL) && host.draggingEntered(info) == .copy)
  #expect(host.performDragOperation(info))
  let chat = try #require(host.content as? Conversation)
  for _ in 0..<100 where chat.draft.loadingFiles > 0 { try await Task.sleep(for: .milliseconds(20)) }
  #expect(chat.draft.files.count == 1 && stage.w.selected == stage.right)
}

@Test @MainActor func headersOnHoverLeaveTheRoomToThePaneAndStillDrag() throws {
  let stage = Stage()
  defer { stage.window.close() }
  let w = stage.w
  let host = try #require(w.panes[stage.left])
  let usual = host.content.frame.height
  w.p.paneHeadersOnHover = true
  w.needsLayout = true
  w.layoutSubtreeIfNeeded()
  host.layoutSubtreeIfNeeded()
  #expect(host.header.isHidden && host.content.frame.height == usual + PaneView.headerHeight)
  host.updateTrackingAreas()
  #expect(host.trackingAreas.contains { $0.owner === host && $0.rect.height == PaneView.headerHeight })
  host.touchHeader(true)
  host.layoutSubtreeIfNeeded()
  #expect(!host.header.isHidden && host.content.frame.height == usual + PaneView.headerHeight)
  try stage.drag(try stage.header(stage.left), try stage.point(.bottom, of: stage.right))
  #expect(stage.neighbors(stage.left, stage.right) == .bottom)
}

@Test @MainActor func onePaneAloneHasNoHeader() throws {
  let stage = Stage()
  defer { stage.window.close() }
  stage.w.selectTab(stage.other)
  stage.w.layoutSubtreeIfNeeded()
  #expect(stage.w.panes[stage.third]?.header.isHidden == true)
}

@Test @MainActor func terminalPaneKeepsItsFrameWhenSettingsChange() throws {
  var preferences = Preferences()
  preferences.appLook = .terminal
  let style = Style(preferences)
  let host = PaneView(TerminalView(), "Shell", style)
  host.pane = .terminal("chat", "one")
  host.framed = true
  host.configure(style, preferences)
  #expect(host.layer?.borderWidth == 1)
  let plain = Style(Preferences())
  host.configure(plain, Preferences())
  #expect(host.layer?.cornerRadius == plain.corner(10))
  #expect(host.layer?.borderWidth == 0)
}

@Test @MainActor func theDividerAndTheTitleBarFollowThePointerAfterADrag() throws {
  let stage = Stage()
  let place = Pointer.place
  defer { Pointer.place = place; stage.window.close() }
  let w = stage.w
  let divider = try #require(w.handles.values.first)
  let start = divider.convert(NSPoint(x: 4, y: 300), to: nil)
  let away = NSPoint(x: start.x + 300, y: start.y)
  Pointer.place = { _ in start }
  divider.lookForPointer()
  #expect(divider.highlighted)
  Pointer.place = { _ in away }
  divider.mouseDown(with: try stage.event(.leftMouseDown, start, clicks: 2))
  w.layoutSubtreeIfNeeded()
  #expect(!divider.highlighted)
  Pointer.place = { _ in start }
  divider.lookForPointer()
  try stage.send(.leftMouseDown, try stage.header(stage.left))
  try stage.send(.leftMouseDragged, try stage.point(.bottom, of: stage.right))
  #expect(!divider.highlighted && !w.panes.values.contains { $0.close.alphaValue > 0 })
  Pointer.place = { _ in away }
  try stage.send(.leftMouseUp, try stage.point(.bottom, of: stage.right))
  w.layoutSubtreeIfNeeded()
  #expect(!Pointer.carries && !w.handles.values.contains(where: \.highlighted))
}

@Test @MainActor func theLabelStaysWhereItWasTaken() throws {
  let stage = Stage()
  defer { stage.window.close() }
  let w = stage.w
  let start = try stage.header(stage.left)
  let end = try stage.point(.swap, of: stage.right)
  try stage.send(.leftMouseDown, start)
  try stage.send(.leftMouseDragged, end)
  let pointer = w.dragPreview.convert(end, from: nil)
  #expect(abs(pointer.x - 60) < 1 && abs(pointer.y - 14) < 1)
  try stage.send(.leftMouseUp, end)
}

@Test @MainActor func theMoveNoticeSitsInsideTheActivePane() throws {
  let stage = Stage()
  defer { stage.window.close() }
  let w = stage.w
  try stage.drag(try stage.header(stage.left), try stage.point(.right, of: stage.right))
  let host = try #require(w.panes[stage.left])
  #expect(w.moveNotice.superview != nil && host.frame.contains(w.moveNotice.frame))
  #expect(w.moveNotice.layer?.borderWidth == 0)
}

@Test @MainActor func aZoomedPaneSaysHowManyPanesThereAre() throws {
  let stage = Stage()
  defer { stage.window.close() }
  let w = stage.w
  w.toggleZoom(stage.right)
  w.layoutSubtreeIfNeeded()
  let host = try #require(w.panes[stage.right])
  host.layoutSubtreeIfNeeded()
  #expect(!host.position.isHidden && host.position.stringValue == "2 of 2")
  #expect(host.zoom.alphaValue == 1 && host.position.frame.maxX <= host.zoom.frame.minX)
  w.toggleZoom(stage.right)
  w.layoutSubtreeIfNeeded()
  host.layoutSubtreeIfNeeded()
  #expect(host.position.isHidden)
}

@Test @MainActor func aTerminalKeepsItsRowInTheSideListInsideASplit() throws {
  let stage = Stage()
  defer { stage.window.close() }
  let w = stage.w
  let shell = Pane.terminal("free-shell", "term-1")
  let tab = w.tabs.insert(.pane(shell))
  w.displayTab()
  w.updateSidebar()
  #expect(w.sidebar.entries.contains { $0.terminalTab == tab })
  w.selectTab(stage.home)
  w.recordMove(from: w.tabs.arrangement) { w.merge(tab, shell, .pane(shell), stage.home, stage.left, .bottom) }
  w.layoutSubtreeIfNeeded()
  let row = try #require(w.sidebar.entries.first { $0.terminalTab != nil })
  #expect(row.terminalShown && w.listedTerminal == row.terminalTab)
  w.selectTab(stage.other)
  w.updateSidebar()
  #expect(w.sidebar.entries.first { $0.terminalTab != nil }?.terminalShown == false)
  w.openListedTerminal(try #require(row.terminalTab))
  #expect(w.tabs.active == stage.home && w.selected == shell)
}

@Test @MainActor func aSignedOutAgentStaysInThePlusMenu() throws {
  let stage = Stage()
  defer { stage.window.close() }
  let w = stage.w
  func agent(_ status: String, _ auth: String) throws -> Provider {
    try JSONDecoder().decode(Provider.self, from: Data("""
      {"instanceId":"codex","driver":"codex","displayName":"Codex","status":"\(status)","installed":true,
      "enabled":true,"models":[],"auth":{"status":"\(auth)"}}
      """.utf8))
  }
  w.connected = true
  w.providers = [try agent("warning", "unauthenticated")]
  let signIn = try #require(w.workspaceLaunchMenu().item(withTitle: "Codex"))
  #expect(signIn.badge?.stringValue == (w.canSignIn("codex", for: "trail") ? "Sign in" : "Signed out") && signIn.dragSource == nil)
  w.providers = [try agent("error", "unknown")]
  let codex = try #require(w.workspaceLaunchMenu().item(withTitle: "Codex"))
  #expect(codex.badge == nil && codex.dragSource != nil)
}

@Test @MainActor func anOpenPlusMenuFillsItselfWhenTheServerKnowsTheModels() throws {
  let app = Application(server: FixtureServer(), live: false)
  defer { app.main.close() }
  let w = app.workspace
  w.update(.init(projects: [Project(id: "trail", name: "trail-map", path: "/sample/trail-map")], chats: []))
  app.main.setFrame(NSRect(x: 0, y: 0, width: 1100, height: 760), display: false)
  w.layoutSubtreeIfNeeded()
  func codex(_ fields: String) throws -> [Provider] {
    try JSONDecoder().decode([Provider].self, from: Data("""
      [{"instanceId":"codex","driver":"codex","displayName":"Codex","enabled":true,\(fields)}]
      """.utf8))
  }
  w.connected = true
  w.providers = try codex(#""status":"warning","installed":false,"models":[],"auth":{"status":"unknown"}"#)
  w.showWorkspaceLaunchMenu()
  let menu = try #require(w.workspaceMenu)
  func rows() -> [String] {
    menu.subviews.compactMap { ($0 as? ActionButton)?.accessibilityLabel() }
  }
  #expect(!rows().contains("Codex"))
  let height = menu.frame.height
  app.acceptProviders(try codex(
    #""status":"ready","installed":true,"models":[{"slug":"one","name":"One"}],"auth":{"status":"authenticated"}"#))
  #expect(w.workspaceMenu === menu && rows().contains("Codex"))
  #expect(menu.frame.height > height && w.bounds.contains(menu.frame))
  #expect(w.window?.firstResponder === menu)
  #expect(w.workspaceLaunchMenu().item(withTitle: "Codex")?.badge == nil)
}

@Test func providerUpdatesReadTheServerEvents() throws {
  func read(_ json: String) throws -> ProviderUpdate {
    try JSONDecoder().decode(ProviderUpdate.self, from: Data(json.utf8))
  }
  let list = #"{"providers":[{"instanceId":"codex","driver":"codex","models":[]}]}"#
  guard case .providers(let first) = try read(#"{"type":"snapshot","config":\#(list)}"#),
    case .providers(let next) = try read(#"{"type":"providerStatuses","payload":\#(list)}"#),
    case .settings(let settings) = try read(
      #"{"type":"settingsUpdated","payload":{"settings":{"defaultModelSelection":{"instanceId":"codex","model":"one"}}}}"#),
    case .other = try read(#"{"type":"keybindingsUpdated","payload":{"issues":[]}}"#)
  else { Issue.record("An event was not read"); return }
  #expect(first.offersSame(as: next) && settings.defaultModelSelection?.model == "one")
}

@Test @MainActor func aMenuRowOpensWhereItIsDropped() throws {
  let stage = Stage()
  defer { stage.window.close() }
  let w = stage.w
  let source = try #require(w.workspaceLaunchMenu().item(withTitle: "Terminal")?.dragSource)
  let start = NSPoint(x: 500, y: 700)
  w.beginDrag(source, at: start)
  let end = try stage.point(.bottom, of: stage.right)
  w.trackDrag(at: NSPoint(x: 510, y: 690))
  w.trackDrag(at: end)
  w.endDrag(at: end)
  w.layoutSubtreeIfNeeded()
  let pane = try #require(w.leaves.first { $0.terminalRef != nil })
  #expect(stage.neighbors(pane, stage.right) == .bottom && w.tabs.active == stage.home)
}

private enum CopyScript {
  nonisolated(unsafe) static var failures = 0
  nonisolated(unsafe) static var names: [String] = []
}

extension FixtureServer: FolderCopyHost {
  public func createWorktree(_ cwd: String, _ name: String, newRef: String?) async throws -> String {
    CopyScript.names.append(newRef ?? name)
    if CopyScript.failures > 0 {
      CopyScript.failures -= 1
      throw FoxClientError.rejected("No room for the copy.")
    }
    return "/sample/copies/one"
  }
}

@Test @MainActor func aFailedFolderCopySaysWhyAndIsMadeAgain() async throws {
  let server = FixtureServer()
  let app = Application(server: server, live: false)
  defer { app.main.close() }
  let w = app.workspace
  let project = Project(id: "trail", name: "trail-map", path: "/sample/trail-map")
  w.update(.init(projects: [project], chats: []))
  w.connected = true
  w.permissions = ["terminal:operate", "source-control:write"]
  (CopyScript.failures, CopyScript.names) = (2, [])
  let open = w.launchWorkspaceTerminal(project, kind: "terminal", agent: nil, model: nil, worktreeFrom: "main")
  let pane = try #require(w.selected)
  #expect(w.panes[pane] != nil)
  await open?.value
  let first = try #require(w.tabs.terminalLaunchFailures[pane])
  #expect(!first.message.isEmpty && first.worktree == nil && first.worktreeFrom == "main")
  #expect(w.selected == pane && w.leaves == [pane])
  await w.retryTerminalLaunch(pane)?.value
  #expect(w.tabs.terminalLaunchFailures[pane]?.worktreeFrom == "main")
  await w.retryTerminalLaunch(pane)?.value
  #expect(w.tabs.terminalLaunchFailures[pane] == nil && w.selected == pane)
  #expect(CopyScript.names == Array(repeating: "terminal/" + pane.chatID!, count: 3))
  for try await tabs in await server.terminals() {
    #expect(tabs.first { $0.ref == pane.terminalRef }?.cwd == "/sample/copies/one")
    break
  }
}

@Test @MainActor func theMovedNoticeLeavesTheMessageBoxFree() throws {
  let stage = Stage()
  defer { stage.window.close() }
  let w = stage.w
  for size in [NSSize(width: 1280, height: 800), NSSize(width: 760, height: 520)] {
    stage.window.setContentSize(size)
    w.layoutSubtreeIfNeeded()
    w.recordMove(from: w.tabs.arrangement) {
      w.tabs.replace(stage.home, with: w.tabs.layouts[stage.home]!.swapping(stage.left, stage.right))
    }
    w.displayTab()
    w.focus(stage.left)
    w.layoutSubtreeIfNeeded()
    let chat = try #require(w.panes[stage.left]?.content as? Conversation)
    let notice = w.moveNotice.convert(w.moveNotice.bounds, to: chat)
    #expect(w.moveNotice.superview != nil && chat.bounds.contains(notice))
    for view in chat.subviews where !view.isHidden && view !== chat.transcript && view.frame.height > 0 {
      #expect(!view.frame.intersects(notice), "\(type(of: view)) \(view.frame) under \(notice)")
    }
  }
}

@Test func aNewPaneSharesTheRoomButLeavesPlacedDividers() throws {
  func ratios(_ tree: Layout) -> [CGFloat] {
    guard case .split(_, _, let ratio, let a, let b) = tree else { return [] }
    return [ratio] + ratios(a) + ratios(b)
  }
  let a = Pane.chat("a"), b = Pane.chat("b"), c = Pane.chat("c"), d = Pane.chat("d")
  let outer = UUID(), inner = UUID()
  let row = Layout.split(outer, false, 0.5, .pane(a), .split(inner, false, 0.5, .pane(b), .pane(c)))
  let even = row.balanced(around: c, down: false, keeping: [])
  #expect(abs(ratios(even)[0] - 1 / 3.0) < 0.001 && ratios(even)[1] == 0.5)
  let placed = Layout.split(outer, false, 0.7, .pane(a), .split(inner, false, 0.2, .pane(b), .pane(c)))
  #expect(ratios(placed.balanced(around: c, down: false, keeping: [outer])) == [0.7, 0.5])
  #expect(ratios(placed.balanced(around: c, down: false, keeping: [inner])) == [0.7, 0.2])
  let column = Layout.split(outer, false, 0.7, .pane(a),
    .split(UUID(), true, 0.5, .pane(b), .split(inner, true, 0.5, .pane(c), .pane(d))))
  let down = ratios(column.balanced(around: d, down: true, keeping: []))
  #expect(down[0] == 0.7 && abs(down[1] - 1 / 3.0) < 0.001)
  let side = Layout.split(outer, false, 0.7, .split(inner, false, 0.3, .pane(a), .pane(b)), .pane(.dock(.changes, "a")))
  #expect(ratios(side.balanced(around: b, down: false, keeping: [])) == [0.7, 0.5])
}

@Test @MainActor func aClosedPaneGivesItsRoomToAllBesideIt() throws {
  let stage = Stage()
  defer { stage.window.close() }
  let w = stage.w
  let first = UUID(), second = UUID()
  w.tabs.replace(stage.home, with: .split(first, false, 1 / 3.0, .pane(stage.left),
    .split(second, false, 0.5, .pane(stage.right), .pane(.chat("d")))))
  w.displayTab()
  w.closePane(.chat("d"))
  guard case .split(_, _, let share, _, _) = w.tabs.layout else { Issue.record("No split is left"); return }
  #expect(share == 0.5)
}

@Test @MainActor func theCompactMenuShowsWhoNeedsYouFirst() throws {
  let stage = Stage()
  defer { stage.window.close() }
  let w = stage.w
  let last = w.tabs.insert(.pane(.chat("d")))
  w.tabs.active = stage.home
  w.update(.init(projects: w.shell.projects, chats: ["a", "b", "c", "d"].map {
    Chat(id: $0, projectID: "trail", title: "Chat " + $0, status: $0 == "d" ? .needsYou : .idle, updatedAt: .now)
  }))
  let rows = w.compactTabMenu().items.prefix(3)
  #expect(rows.map(\.title) == ["Chat d", "Chat a", "Chat c"] && w.tabs.ids.last == last)
  #expect(rows.first?.stateWords == NativeStrings.text("Needs you") && rows.allSatisfy { $0.image != nil })
}

@Test @MainActor func aStoppedAgentOffersToContinueItsConversation() throws {
  let stage = Stage()
  defer { stage.window.close() }
  let w = stage.w
  let ref = TerminalRef(chatID: "a", agent: .claude)
  let pane = Pane.terminal(ref.chatID, ref.terminalID)
  func button(_ continues: Bool) throws -> String? {
    w.tabs.terminalLaunchFailures[pane] = nil
    w.connected = true
    w.terminals = try JSONDecoder().decode([TerminalInfo].self, from: JSONSerialization.data(withJSONObject: [[
      "threadId": "a", "terminalId": ref.terminalID, "cwd": "/sample/trail-map", "label": "Claude",
      "status": "exited", "nativeSessionAvailable": continues]]))
    if w.tabs.containing(pane) == nil { w.showPanel(pane) }
    w.offerTerminalRecovery(pane, message: "Process exited (0)")
    let panel = try #require(w.panes[pane]?.content as? TerminalLaunchPanel)
    return panel.subviews.compactMap { ($0 as? ActionButton)?.title }.first
  }
  #expect(try button(true) == NativeStrings.text("Continue conversation"))
  #expect(try button(false) == NativeStrings.text("Try again"))
}

@Test @MainActor func openingAgentSettingsKeepsTheCurrentChat() throws {
  let app = Application(server: FixtureServer(sample: true), live: false)
  defer { app.main.close() }
  let w = app.workspace
  w.update(.init(projects: [Project(id: "trail", name: "trail-map", path: "/sample/trail-map")],
    chats: [Chat(id: "a", projectID: "trail", title: "Chat a", status: .idle, updatedAt: .now)]))
  w.tabs = Tabs()
  w.tabs.insert(.pane(.chat("a")))
  w.displayTab()
  w.focus(.chat("a"))
  let content = app.main.contentView
  let chat = try #require(w.panes[.chat("a")]?.content as? Conversation)
  chat.openAgentSettings?("codex")
  let settings = try #require(app.preferences as? SettingsWindow)
  defer { settings.close() }
  #expect(settings.settings.page == .agents && settings.settings.hostState.provider == "codex")
  #expect(app.main.contentView === content && w.selected == .chat("a") && w.tabs.ids.count == 1)
}

@Test @MainActor func aSplitTabKeepsTheNameOfItsFirstChat() throws {
  let stage = Stage()
  defer { stage.window.close() }
  let w = stage.w
  let shell = Pane.terminal("a", "term-1")
  w.tabs.replace(stage.home, with: .split(UUID(), false, 0.5, .pane(shell), .split(UUID(), false, 0.5,
    .pane(stage.right), .pane(stage.left))))
  w.displayTab()
  for pane in [shell, stage.left, stage.right] {
    w.focus(pane)
    w.layoutSubtreeIfNeeded()
    #expect(w.tabCells[stage.home]?.title.stringValue == "Chat b")
  }
}

@Test @MainActor func tabsGrowButDoNotShrinkUnderThePointer() throws {
  let stage = Stage()
  let place = Pointer.place
  defer { Pointer.place = place; stage.window.close() }
  let w = stage.w
  let plain = w.tabs.ids.map(w.tabExtent)
  w.selectTab(stage.other)
  w.layoutSubtreeIfNeeded()
  #expect(w.tabs.ids.map(w.tabExtent) == plain)
  Pointer.place = { [weak w] _ in w?.convert(NSPoint(x: 500, y: 12), to: nil) ?? .zero }
  func name(_ title: String) {
    w.update(.init(projects: w.shell.projects, chats: ["a", "b", "c", "d"].map {
      Chat(id: $0, projectID: "trail", title: title + $0, status: .idle, updatedAt: .now)
    }))
    w.rebuildStrip()
    w.layoutSubtreeIfNeeded()
  }
  name("A much longer name for chat ")
  let wide = w.newTab.frame
  #expect(w.tabs.ids.allSatisfy { w.tabExtent($0) > (plain.max() ?? 0) })
  name("Chat ")
  #expect(w.newTab.frame == wide)
  Pointer.place = { _ in NSPoint(x: 500, y: 100) }
  w.needsLayout = true
  w.layoutSubtreeIfNeeded()
  #expect(w.newTab.frame.minX < wide.minX)
}

@Test @MainActor func aWindowForATerminalIsLowAndHasNoSideListButton() throws {
  let app = Application(server: FixtureServer(sample: true), live: false)
  let w = app.workspace
  w.update(.init(projects: [Project(id: "trail", name: "trail-map", path: "/sample/trail-map")],
    chats: [Chat(id: "a", projectID: "trail", title: "Chat a", status: .idle, updatedAt: .now)]))
  w.tabs = Tabs()
  let shell = Pane.terminal("a", "term-1")
  let home = w.tabs.insert(.split(UUID(), false, 0.5, .pane(.chat("a")), .pane(shell)))
  w.displayTab()
  app.detach(home, shell)
  let child = try #require(app.children.first)
  defer { child.main.close(); app.main.close() }
  child.workspace.layoutSubtreeIfNeeded()
  #expect(child.main.contentView?.frame.size == NSSize(width: 720, height: 480))
  #expect(child.workspace.toggle.isHidden && !w.toggle.isHidden)
}
