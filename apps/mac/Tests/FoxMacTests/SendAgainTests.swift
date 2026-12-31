import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

@Suite(.serialized) @MainActor struct SendAgainTests {
  private func plan(_ restore: ChatRewind.Restore? = .files) -> ChatRewind {
    ChatRewind(scope: "scope", checkpoint: "before", restore: restore, submodules: [], programs: [])
  }

  @Test func sendWaitsForTheServerAndFilesStayUnlessTicked() {
    let edit = MessageEdit(LookFixture.user("ask", "Remove the old map", at: 0, run: "one"), changed: 3, style: Style(Preferences()))
    var sent = [(String, Bool)]()
    edit.finish = { sent.append(($0, $1)) }
    edit.text.submit?()
    #expect(sent.isEmpty)
    edit.ready(plan())
    #expect(!edit.files.isHidden)
    #expect(edit.files.title == "Also undo the 3 files changed since then")
    edit.text.string = "Remove only the old legend"
    edit.text.submit?()
    #expect(sent.map(\.0) == ["Remove only the old legend"])
    #expect(sent.map(\.1) == [false])
    edit.text.submit?()
    #expect(sent.count == 1)
  }

  @Test func nothingIsAskedWithoutChangedFilesAndEscapeCloses() {
    let edit = MessageEdit(LookFixture.user("ask", "Explain the map", at: 0, run: "one"), changed: 0, style: Style(Preferences()))
    edit.ready(plan())
    #expect(edit.files.isHidden)
    #expect(edit.send.isEnabled)
    edit.text.string = "  "
    edit.textDidChange(nil)
    #expect(!edit.send.isEnabled)
    var closed = false
    edit.close = { closed = true }
    #expect(edit.textView(edit.text, doCommandBy: #selector(NSResponder.cancelOperation(_:))))
    #expect(closed)
  }

  @Test func theEditTakesThePlaceOfTheMessage() throws {
    let style = Style(Preferences())
    let view = Transcript(style)
    view.frame = NSRect(x: 0, y: 0, width: 1000, height: 600)
    let ask = LookFixture.user("ask", "Explain the map", at: 0, run: "one")
    view.accept(.snapshot([ask]))
    view.flush()
    let edit = MessageEdit(ask, changed: 0, style: style)
    view.editing = edit
    view.flush()
    #expect(edit.isDescendant(of: view))
    #expect(!lookViews(view).contains { !$0.isHiddenOrHasHiddenAncestor && ($0 as? NSTextField)?.stringValue == "Explain the map" })
    let low = edit.frame.height
    edit.text.string = (0..<8).map { "line \($0)" }.joined(separator: "\n")
    edit.textDidChange(Notification(name: NSText.didChangeNotification))
    view.flush()
    #expect(edit.frame.height > low)
    view.editing = nil
    view.flush()
    #expect(!edit.isDescendant(of: view))
    #expect(lookViews(view).contains { !$0.isHiddenOrHasHiddenAncestor && ($0 as? NSTextField)?.stringValue == "Explain the map" })
  }

  @Test func aRaceIsChosenInAnExistingChatToo() throws {
    let window = LookFixture.Window(contentRect: NSRect(x: 0, y: 0, width: 1000, height: 800),
      styleMask: [.titled], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    defer { window.close() }
    let workspace = try LookFixture.workspace(window, Preferences())
    workspace.permissions = ["orchestration:operate", "source-control:write"]
    let chat = try #require(workspace.focused)
    #expect(chat.draft.newChat == nil)
    chat.working = false
    #expect(chat.canConfigureDraftRace, "\(chat.online) \(chat.working) \(chat.place.permissions)")
    chat.draft.raceAgents = [.init(instanceId: "codex", model: "one"), .init(instanceId: "codex", model: "two")]
    chat.refresh()
    chat.needsLayout = true
    chat.layoutSubtreeIfNeeded()
    #expect(chat.draftRaceSummary.stringValue == "Race: one, two")
    #expect(chat.composerToolsMenu().items.first?.title == "Race this task (2)")
  }

  @Test func chosenModelsStandOnTopAndTheFilterTakesWords() {
    let models = ["Alpha One", "Beta Two", "Beta Three"].map {
      Provider.Model(slug: $0.lowercased().replacingOccurrences(of: " ", with: "-"), name: $0, capabilities: nil)
    }
    let provider = Provider(status: "ready", instanceId: "codex", driver: "codex", displayName: "Codex", models: models)
    let options = models.map { DraftRacePicker.Option(provider: provider, model: $0) }
    let chosen = [DraftRaceAgent(instanceId: "codex", model: "beta-three")]
    #expect(DraftRacePicker.order(options, chosen: chosen, query: "").map(\.model.name) == ["Beta Three", "Alpha One", "Beta Two"])
    #expect(DraftRacePicker.order(options, chosen: chosen, query: "two be").map(\.model.name) == ["Beta Two"])
  }
}
