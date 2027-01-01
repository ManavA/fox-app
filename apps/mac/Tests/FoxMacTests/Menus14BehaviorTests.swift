import AppKit
import Testing
@testable import FoxKit
@testable import FoxMac

@MainActor @Suite(.serialized) struct Menus14BehaviorTests {
  private final class FullScreenWindow: NSWindow {
    var toggledFullScreen = false
    override func toggleFullScreen(_ sender: Any?) { toggledFullScreen = true }
  }

  private func stage(server: any FoxServer = FixtureServer(sample: true), window: NSWindow? = nil)
    -> (Application, Workspace) {
    NSApplication.shared.setActivationPolicy(.prohibited)
    let app = Application(server: server, live: false, window: window)
    let w = app.workspace
    w.frame = NSRect(x: 0, y: 0, width: 1100, height: 700)
    w.connected = true
    w.update(ShellState(projects: [Project(id: "p", name: "Example", path: "/sample")],
      chats: ["a", "b", "c"].map { Chat(id: $0, projectID: "p", title: "Chat " + $0, status: .done, updatedAt: .now) }))
    w.open("a")
    w.layoutSubtreeIfNeeded()
    return (app, w)
  }

  @Test func anAlertGetsTimeOnlyWhenTheNoticeCanShowIt() {
    let (app, w) = stage()
    w.reportConnection("Reconnecting")
    w.showAlert(.init(id: "1", chat: "b", title: "Task finished", text: "Tests passed"))
    #expect(w.warning == "Reconnecting")
    #expect(w.alertTimer == nil)
    w.dismissNotice()
    #expect(w.alertTimer != nil)
    w.report("A chat notice")
    #expect(w.alertTimer == nil)
    w.dismissNotice()
    #expect(w.alertTimer != nil)
    withExtendedLifetime(app) {}
  }

  @Test func groupedAlertsOpenTheChatsWithUpdates() throws {
    let (app, w) = stage()
    w.showAlert(.init(id: "1", chat: "b", title: "Fix the build", text: "Finished"))
    w.showAlert(.init(id: "2", chat: "c", title: "Write the notes", text: "Finished"))
    #expect(w.warning.contains("Fix the build"))
    #expect(w.warning.contains("Write the notes"))
    app.attention.showNeeds = { _ in }
    w.layoutSubtreeIfNeeded()
    let button = try #require(w.notice.actions.first { $0.title == NativeStrings.text("Open alerts") })
    button.performClick(nil)
    let picker = try #require(w.palette)
    #expect(Set(picker.choices.compactMap(\.chatID)) == ["b", "c"])
    let row = try #require(picker.choices.firstIndex { $0.chatID == "c" })
    picker.select(row)
    picker.performSelection()
    #expect(w.focused?.id == "c")
  }

  @Test func focusCommandsStayInsideUsage() throws {
    let (app, w) = stage()
    w.openUsage(places: { [] })
    let sheet = try #require(w.usageSheet)
    #expect(!app.menuState("Next Pane").enabled)
    w.commands.first { $0.title == "Next Pane" }?.run()
    w.commands.first { $0.title == "Previous Pane" }?.run()
    #expect(!w.runKeyboardCommand("workspace.focusNext"))
    #expect(!w.runKeyboardCommand("workspace.focusPrevious"))
    let view = try #require(app.main.firstResponder as? NSView)
    #expect(view === sheet || view.isDescendant(of: sheet))
  }

  @Test func fullScreenCanRunFromSearch() throws {
    NSApplication.shared.setActivationPolicy(.prohibited)
    let window = FullScreenWindow(contentRect: NSRect(x: 0, y: 0, width: 1100, height: 700),
      styleMask: [.titled, .resizable], backing: .buffered, defer: false)
    let (app, w) = stage(window: window)
    w.showPalette()
    w.palette?.search?("Enter Full Screen")
    let picker = try #require(w.palette)
    let row = try #require(picker.choices.firstIndex { $0.title == NativeStrings.text("Enter Full Screen") && $0.next == nil })
    picker.select(row)
    picker.performSelection()
    #expect(window.toggledFullScreen)
    withExtendedLifetime(app) {}
  }

  @Test func searchOffersSteeringOnlyWithAnActiveRun() async throws {
    let server = AnswerServer()
    let (app, w) = stage(server: server)
    let chat = try #require(w.focused)
    chat.queuedComposerItems = [ChatMessage(id: "queued", role: .user, text: "Next", createdAt: .now, runID: "queued", state: .queued)]
    w.showPalette()
    w.palette?.search?("Steer Queued Message")
    #expect(w.palette?.choices.contains { $0.title == "Steer Queued Message" } == false)
    w.hidePalette()
    chat.activeRunID = "running"
    w.showPalette()
    w.palette?.search?("Steer Queued Message")
    let picker = try #require(w.palette)
    let row = try #require(picker.choices.firstIndex { $0.title == "Steer Queued Message" })
    picker.select(row)
    picker.performSelection()
    try await soon("steered from search") {
      await server.sent.contains { if case .steerQueued("a", "queued", "running") = $0 { true } else { false } }
    }
    withExtendedLifetime(app) {}
  }

  @Test func aFocusedPromptCanBeCopiedBeforeTheFirstAnswer() throws {
    let (app, w) = stage()
    let transcript = try #require(w.focused?.transcript)
    var copied: String?
    transcript.clipboardWriter = { copied = $0.string(forType: .string); return true }
    transcript.accept(.snapshot([ChatMessage(id: "prompt", role: .user, text: "Read the notes", createdAt: .now)]))
    w.layoutSubtreeIfNeeded()
    func descendants(_ view: NSView) -> [NSView] { [view] + view.subviews.flatMap(descendants) }
    let button = try #require(descendants(transcript).compactMap { $0 as? ActionButton }.first { $0.accessibilityLabel() == "Copy prompt" })
    #expect(app.main.makeFirstResponder(button))
    #expect(app.menuState("Copy Message").enabled)
    w.showPalette()
    w.palette?.search?("Copy Message")
    let picker = try #require(w.palette)
    let row = try #require(picker.choices.firstIndex { $0.title == "Copy Message" })
    picker.select(row)
    picker.performSelection()
    #expect(copied == "Read the notes")
  }
}
