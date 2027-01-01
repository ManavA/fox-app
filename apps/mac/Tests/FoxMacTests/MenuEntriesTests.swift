import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac
@testable import FoxTerm

@Suite(.serialized) @MainActor struct MenuEntriesTests {
  @Test func theMenuBarHasTheUsualMacEntries() {
    func systems(_ entries: [MenuEntry]) -> [String: String] {
      entries.reduce(into: [:]) { found, entry in
        switch entry {
        case .system(let title, let action, _, _): found[title] = action
        case .sub(_, let below): found.merge(systems(below)) { $1 }
        default: break
        }
      }
    }
    let edit = systems(MenuEntry.edit)
    #expect(edit["Paste as Text"] == "pasteAsPlainText:" && edit["Delete"] == "delete:")
    #expect(edit["Start Speaking"] == "startSpeaking:" && edit["Stop Speaking"] == "stopSpeaking:")
    for action in edit.values where !["undo:", "redo:"].contains(action) {
      #expect(NSTextView.instancesRespond(to: NSSelectorFromString(action)), "\(action)")
    }
    #expect(systems(MenuEntry.bar.first { $0.title == "Window" }?.entries ?? [])["Bring All to Front"] == "arrangeInFront:")
  }

  @Test func theTerminalMenuLeadsToTheLatestLines() async throws {
    _ = NSApplication.shared
    let view = TerminalView(frame: NSRect(x: 0, y: 0, width: 580, height: 200))
    view.connect(ParityPictures.Screen((1...200).map { "line \($0)" }.joined(separator: "\n")))
    defer { view.disconnect() }
    let click = try #require(NSEvent.mouseEvent(with: .rightMouseDown, location: NSPoint(x: 20, y: 20), modifierFlags: [], timestamp: 0,
      windowNumber: 0, context: nil, eventNumber: 0, clickCount: 1, pressure: 1))
    func latest() -> NSMenuItem? { view.menu(for: click)?.items.first { $0.title == "Jump to latest" } }
    #expect(latest() == nil)
    for _ in 0..<200 where view.isAtLatest {
      try await Task.sleep(for: .milliseconds(10))
      view.scrollHistory(to: 0)
    }
    let item = try #require(latest())
    #expect(item.isEnabled)
    _ = (item.target as? NSObject)?.perform(item.action, with: item)
    #expect(latest() == nil)
  }
}
