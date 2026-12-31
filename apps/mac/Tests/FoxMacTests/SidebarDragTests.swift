import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

@MainActor private func stage(folders: Bool) -> (Workspace, NSWindow) {
  var preferences = Preferences()
  preferences.boringSidebarEnabled = folders
  preferences.sidebarAgentsByState = !folders
  let w = Workspace(FixtureServer(), preferences, Tabs(), live: false)
  let window = LookFixture.Window(contentRect: NSRect(x: 0, y: 0, width: 1000, height: 700),
    styleMask: [.titled, .fullSizeContentView], backing: .buffered, defer: false)
  window.isReleasedWhenClosed = false
  window.contentView = w
  var pinned = Chat(id: "pinned", projectID: "trail", title: "Trail labels", status: .idle, updatedAt: .now)
  pinned.pinnedAt = .now
  w.sidebar.s = Style(preferences, sidebarState: !folders)
  w.update(.init(projects: [Project(id: "trail", name: "trail-map", path: "/sample/trail-map")], chats: [
    pinned,
    Chat(id: "busy", projectID: "trail", title: "Trail distances", status: .working, updatedAt: .now),
    Chat(id: "idle", projectID: "trail", title: "Trail colors", status: .idle, updatedAt: .now),
  ]))
  w.layoutSubtreeIfNeeded()
  return (w, window)
}

@Test(arguments: [true, false]) @MainActor func everyChatRowCarriesItsChatForThePanes(folders: Bool) throws {
  let (w, window) = stage(folders: folders)
  defer { window.close() }
  for id in ["pinned", "busy", "idle"] {
    let row = try #require(w.sidebar.entries.firstIndex { $0.chat?.id == id })
    let item = try #require(w.sidebar.tableView(w.sidebar.table, pasteboardWriterForRow: row) as? NSPasteboardItem)
    #expect(item.string(forType: PaletteBackdrop.chatType) == id)
    #expect(item.string(forType: SourceList.dragType) == "chat:" + id)
  }
  let mask = w.sidebar.table.draggingSession(NSDraggingSession(), sourceOperationMaskFor: .withinApplication)
  #expect(mask.contains([.move, .copy]))
}

@Test @MainActor func aProjectRowIsDraggedByThePointerAndStillOpensWithAClick() throws {
  let (w, window) = stage(folders: true)
  defer { window.close() }
  let row = try #require(w.sidebar.entries.firstIndex { $0.project?.id == "trail" })
  let item = try #require(w.sidebar.tableView(w.sidebar.table, pasteboardWriterForRow: row) as? NSPasteboardItem)
  #expect(item.string(forType: SourceList.projectType) == "trail")
  #expect(item.string(forType: PaletteBackdrop.chatType) == nil)

  let cell = try #require(w.sidebar.table.view(atColumn: 0, row: row, makeIfNecessary: true))
  let button = try #require(cell.subviews.compactMap { $0 as? SidebarAction }.first)
  var drags = 0
  button.dragged = { _ in drags += 1 }
  let start = button.convert(NSPoint(x: 60, y: button.bounds.midY), to: nil)
  let content = try #require(window.contentView?.superview)
  func send(_ type: NSEvent.EventType, _ x: CGFloat) throws {
    let event = try #require(NSEvent.mouseEvent(with: type, location: NSPoint(x: start.x + x, y: start.y),
      modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber,
      context: nil, eventNumber: 0, clickCount: 1, pressure: 1))
    switch type {
    case .leftMouseDown:
      let hit = content.hitTest(content.convert(start, from: nil))
      #expect(hit === button)
      hit?.mouseDown(with: event)
    case .leftMouseDragged: button.mouseDragged(with: event)
    default: button.mouseUp(with: event)
    }
  }
  let open = w.sidebar.opened.contains("trail")
  try send(.leftMouseDown, 0)
  try send(.leftMouseDragged, 2)
  #expect(drags == 0)
  try send(.leftMouseDragged, 9)
  try send(.leftMouseDragged, 20)
  try send(.leftMouseUp, 20)
  #expect(drags == 1)
  #expect(w.sidebar.opened.contains("trail") == open)

  try send(.leftMouseDown, 0)
  try send(.leftMouseUp, 1)
  #expect(drags == 1)
  #expect(w.sidebar.opened.contains("trail") != open)
}

@Test @MainActor func theDragPictureHasTheSizeOfADraggedTab() {
  let style = Style(Preferences())
  #expect(style.dragPicture("A").size == NSSize(width: 70, height: 26))
  #expect(style.dragPicture(String(repeating: "Trail labels ", count: 9)).size == NSSize(width: 176, height: 26))
}
