import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

@MainActor func sideStage(_ chats: [Chat], width: CGFloat = 1000) -> (Workspace, NSWindow) {
  let w = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
  let window = LookFixture.Window(contentRect: NSRect(x: 0, y: 0, width: width, height: 700),
    styleMask: [.titled, .fullSizeContentView, .resizable], backing: .buffered, defer: false)
  window.isReleasedWhenClosed = false
  window.contentView = w
  w.permissions = ["orchestration:operate", "orchestration:read", "terminal:operate", "terminal:read"]
  w.connected = true
  w.update(.init(projects: [Project(id: "trail", name: "trail-map", path: "/sample/trail-map")], chats: chats))
  w.layoutSubtreeIfNeeded()
  return (w, window)
}

func sideChat(_ id: String, _ title: String, _ status: ChatStatus = .idle, ago: TimeInterval = 0) -> Chat {
  Chat(id: id, projectID: "trail", title: title, status: status, updatedAt: .now.addingTimeInterval(-ago))
}

@Test @MainActor func aSidebarNameIsEditedInItsRow() throws {
  let (w, window) = sideStage([sideChat("a", "First"), sideChat("b", "Second", ago: 60)])
  defer { window.close() }
  var saved = [String]()
  w.sidebar.saveName = { saved.append($0.id + " " + $1) }
  let commit = #selector(NSResponder.insertNewline(_:)), cancel = #selector(NSResponder.cancelOperation(_:))
  func edit(_ id: String, _ text: String, _ end: Selector) throws {
    w.rename(try #require(w.shell.chats.first { $0.id == id }))
    let field = try #require(w.sidebar.renaming?.field)
    let editor = try #require(field.currentEditor() as? NSTextView)
    #expect(editor.selectedRange().length == (field.stringValue as NSString).length)
    editor.string = text
    field.stringValue = text
    #expect(field.control(field, textView: editor, doCommandBy: end))
    #expect(field.superview == nil)
  }
  try edit("b", "Better", commit)
  #expect(saved == ["b Better"])
  #expect(w.sidebar.entries.first { $0.chat?.id == "b" }?.chat?.title == "Better")
  w.update(w.shell)
  #expect(w.sidebar.entries.first { $0.chat?.id == "b" }?.chat?.title == "Better")
  w.sidebar.beginRename("a")
  #expect(w.sidebar.isRenaming)
  try edit("a", "Other", cancel)
  #expect(!w.sidebar.isRenaming)
  try edit("a", "   ", commit)
  #expect(saved == ["b Better"])
  #expect(w.sidebar.entries.first { $0.chat?.id == "a" }?.chat?.title == "First")
}

@Test @MainActor func aSidebarNameFieldFollowsItsRowWhileTheListChanges() throws {
  let (w, window) = sideStage([sideChat("a", "First"), sideChat("b", "Second", ago: 60)])
  defer { window.close() }
  var saved = [String]()
  w.sidebar.saveName = { saved.append($0.id + " " + $1) }
  w.sidebar.beginRename("b")
  let field = try #require(w.sidebar.renaming?.field), before = field.frame
  #expect(field.cell?.wraps == false && field.cell?.isScrollable == true)
  field.stringValue = "Half"
  var shell = w.shell
  shell.chats.append(sideChat("c", "Third"))
  w.update(shell)
  w.layoutSubtreeIfNeeded()
  w.sidebar.placeRename()
  #expect(field.superview === w.sidebar.table && field.frame.minY > before.minY)
  let row = try #require(w.sidebar.entries.firstIndex { $0.chat?.id == "b" })
  #expect(w.sidebar.table.rect(ofRow: row).contains(field.frame))
  window.makeFirstResponder(w.sidebar.table)
  #expect(saved == ["b Half"])
}

@Test @MainActor func aSidebarNameIsEditedOnTheTabWhenTheListIsClosed() throws {
  let (w, window) = sideStage([sideChat("a", "First")])
  defer { window.close() }
  w.open("a")
  w.toggleSidebar()
  w.layoutSubtreeIfNeeded()
  w.rename(w.shell.chats[0])
  let field = foxViews(w).compactMap { $0 as? NSTextField }.first { $0.accessibilityLabel() == "Tab name" }
  #expect(w.sidebar.renaming == nil && field?.stringValue == "First" && field?.currentEditor() != nil)
  #expect(field?.currentEditor()?.selectedRange.length == 5)
}
