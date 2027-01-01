import AppKit
import Testing
import UserNotifications
@testable import FoxKit
@testable import FoxMac

@MainActor @Suite(.serialized) struct MenuCommandTests {
  private func press(_ key: String, _ code: UInt16, in window: NSWindow) -> NSEvent {
    NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: [], timestamp: 0, windowNumber: window.windowNumber,
      context: nil, characters: key, charactersIgnoringModifiers: key, isARepeat: false, keyCode: code)!
  }

  private func stage() -> (app: Application, workspace: Workspace) {
    let app = Application(server: FixtureServer(sample: true), live: false)
    let w = app.workspace
    w.frame = NSRect(x: 0, y: 0, width: 1100, height: 700)
    w.connected = true
    w.update(ShellState(projects: [Project(id: "p", name: "trail-map", path: "/sample/trail-map")],
      chats: ["a", "b"].map { Chat(id: $0, projectID: "p", title: "Chat " + $0, status: .done, updatedAt: .now) }))
    w.open("a")
    w.layoutSubtreeIfNeeded()
    return (app, w)
  }

  @Test func returnNeverRunsADangerousQuestion() {
    var ran = 0
    let dialog = GeneralDialog(Style(Preferences()), language: nil)
    dialog.note("Delete this chat?", heading: true)
    dialog.button("Cancel", footer: true) { ran -= 1 }
    let delete = dialog.button("Delete", primary: true, destructive: true, footer: true) { ran += 10 }
    dialog.layout()
    #expect(delete.keyEquivalent == "")
    let panel = dialog.panel
    #expect(panel.performKeyEquivalent(with: press("\r", 36, in: panel)))
    #expect(ran == -1)
    #expect(panel.initialFirstResponder === panel.safe)
    #expect(panel.safe?.title == NativeStrings.text("Cancel") && panel.safe?.acceptsFirstResponder == true)
  }

  @Test func returnStillConfirmsAHarmlessQuestion() {
    var ran = 0
    let dialog = GeneralDialog(Style(Preferences()), language: nil)
    dialog.button("Cancel", footer: true) { ran -= 1 }
    dialog.button("Save", primary: true, footer: true) { ran += 10 }
    dialog.layout()
    _ = dialog.panel.performKeyEquivalent(with: press("\r", 36, in: dialog.panel))
    #expect(ran == 10)
  }

  @Test func theSearchPanelFindsEveryCommandThatCanRun() {
    let (app, w) = stage()
    w.showPalette()
    let view = w.palette!
    for command in w.commands where app.menuState(command.title).enabled && app.mayRun(command.group, command.title) {
      let title = command.title
      if Workspace.keyOnlyCommands.contains(title) || title.hasPrefix("Select Tab ") { continue }
      let shown = app.menuState(title).title ?? title
      view.field.stringValue = NativeStrings.text(shown)
      view.search?(view.field.stringValue)
      let found = view.choices.map(\.title)
      #expect(found.contains(shown) || Workspace.paletteTwins[title]?.contains(where: found.contains) == true, "\(title)")
    }
  }

  @Test(arguments: ["Pull requests", "Issues", "Workflows", "Usage"]) func pagesAreOnTheFirstLevelOfTheSearch(name: String) {
    let (_, w) = stage()
    w.showPalette()
    w.palette?.search?(name)
    #expect(w.palette?.choices.contains { $0.title == name && $0.next == nil } == true)
  }

  @Test func noCommandStandsTwiceInTheSearch() {
    let (_, w) = stage()
    w.showPalette()
    for phrase in ["pane", "chat", "settings", "split", "terminal", "find"] {
      w.palette?.search?(phrase)
      let titles = (w.palette?.choices ?? []).filter { $0.group == "Actions" }.map(\.title)
      #expect(Set(titles).count == titles.count, "\(phrase): \(titles)")
    }
  }

  @Test func aTerminalIsFoundByItsName() throws {
    let (_, w) = stage()
    let info = try JSONDecoder().decode(TerminalInfo.self, from: Data(#"{"threadId":"c","terminalId":"t","cwd":"/work","status":"running","label":"Night build"}"#.utf8))
    w.terminals = [info]
    w.showPalette()
    w.palette?.search?("night")
    let row = w.palette?.choices.first { $0.group == "Terminals" }
    #expect(row?.title == "Night build")
    w.terminals = []
    row?.run()
    #expect(w.warning.contains(NativeStrings.text("The terminal has ended.")))
  }

  @Test func f6GoesToTheSideListToo() throws {
    let (app, w) = stage()
    #expect(w.areas.first == .list)
    #expect(app.menuState("Next Pane").enabled == (w.areas.count > 1))
    let pane = w.area
    #expect(pane != .list && pane != nil)
    for _ in 1..<w.areas.count { w.cycleAreas(1) }
    w.cycleAreas(1)
    #expect(w.area == pane)
    while w.area != .list, w.areas.count > 1 { w.cycleAreas(-1); if w.area == pane { break } }
    let view = try #require(w.window?.firstResponder as? NSView)
    #expect(view.isDescendant(of: w.rail))
  }

  @Test func withoutNotificationsTheAlertStandsInTheWindow() {
    let (_, w) = stage()
    w.showAlert(.init(id: "1", chat: "a", title: "Fix the build", text: "Needs your approval"))
    #expect(w.warning.contains("Fix the build") && w.warning.contains("Needs your approval"))
    #expect(w.alertActions.map(\.title) == [NativeStrings.text("Open chat")])
    w.showAlert(.init(id: "2", chat: "b", title: "Write the notes", text: "Finished"))
    #expect(w.warning.hasPrefix(said("%1$@ chats have updates", "2")))
    #expect(w.warning.contains("Fix the build") && w.warning.contains("Write the notes"))
    #expect(w.alertActions.map(\.title) == [NativeStrings.text("Open alerts")])
    w.report("The file is too large.")
    #expect(w.warning == "The file is too large.")
    w.dismissNotice()
    #expect(w.warning.hasPrefix(said("%1$@ chats have updates", "2")))
    #expect(w.warning.contains("Fix the build") && w.warning.contains("Write the notes"))
    w.dropAlert("1")
    #expect(w.warning.contains("Write the notes"))
    w.dropAlert("2")
    #expect(w.warning.isEmpty)
  }

  @Test func aNewWarningDoesNotHideOneThatJustCame() {
    #expect(Workspace.joined("First", "Second", after: 0.3) == "First\nSecond")
    #expect(Workspace.joined("First", "Second", after: 5) == "Second")
    #expect(Workspace.joined("Stopping…", "3 stopped", after: 0.1) == "3 stopped")
    #expect(Workspace.joined(nil, "Second", after: nil) == "Second")
    #expect(Workspace.joined("A\nB\nC", "D", after: 0.1) == "B\nC\nD")
  }

  @Test func theGuideHasEveryPageInTheOrderOfItsFirstPage() {
    let guide = HelpGuide.shared
    #expect(guide.pages.count > 60)
    #expect(guide.pages.first?.id == "README" && guide.pages.dropFirst().first?.id == "install")
    #expect(guide.page("cursor") == nil && guide.page("custom-frontends") == nil)
    for page in guide.pages {
      for link in page.text.matches(of: /\]\(\.\/([\w-]+)\.md/) where String(link.1) != "custom-frontends" {
        #expect(guide.page(String(link.1)) != nil, "\(page.id) \(link.1)")
      }
    }
  }

  @Test func aLinkToAPageThatIsLeftOutIsPlainText() throws {
    let guide = HelpGuide.shared, page = try #require(guide.page("appearance"))
    let words = HelpView.words(page, guide: guide, style: Style(Preferences()))
    words.enumerateAttribute(.link, in: NSRange(location: 0, length: words.length)) { value, _, _ in
      if let link = value as? String, let id = HelpGuide.target(link)?.page { #expect(guide.page(id) != nil, "\(id)") }
    }
  }

  @Test func theGuideFindsTitlesFirst() {
    let found = HelpGuide.shared.search("scheduled tasks")
    #expect(found.first?.page.id == "scheduled-tasks" && found.first?.line == nil)
    #expect(HelpGuide.shared.search("xqzzy").isEmpty)
  }

  @Test func aLinkInTheGuideOpensItsPartInside() throws {
    let window = HelpWindow(Style(Preferences()))
    let view = window.guide
    #expect(view.page?.id == "README")
    let words = try #require(view.text.textStorage)
    var links = [String]()
    words.enumerateAttribute(.link, in: NSRange(location: 0, length: words.length)) { value, _, _ in
      if let value = value as? String { links.append(value) }
    }
    #expect(links.contains("./thread-sidebar.md#start-without-a-project"))
    _ = view.textView(view.text, clickedOnLink: "./thread-sidebar.md#start-without-a-project", at: 0)
    #expect(view.page?.id == "thread-sidebar")
    #expect(view.place(of: "start-without-a-project") != nil)
    view.back()
    #expect(view.page?.id == "README")
  }

  @Test(.enabled(if: ProcessInfo.processInfo.environment["FOX_MENU_GUIDE_PACKAGE"] != nil))
  func thePackagedGuideOpensItsPagesAndSectionLinks() throws {
    let root = URL(filePath: try #require(ProcessInfo.processInfo.environment["FOX_MENU_GUIDE_PACKAGE"]))
    let bundle = root.appending(path: "Fox_FoxMac.bundle")
    let readme = try #require(AppResources.url("README", "md", in: "Guide", folders: [bundle]))
    let folder = readme.deletingLastPathComponent()
    #expect(folder.path.hasPrefix(root.path + "/"))
    let guide = HelpGuide(folder: folder)
    #expect(guide.pages.count > 60)
    #expect(FileManager.default.fileExists(atPath: folder.appending(path: "images/how-it-works.svg").path))
    #expect(FileManager.default.fileExists(atPath: folder.appending(path: "images/right-panel.webp").path))
    let view = HelpView(Style(Preferences()), guide: guide)
    #expect(view.page?.id == "README")
    let destination = "./thread-sidebar.md#start-without-a-project"
    let words = try #require(view.text.textStorage)
    var found = false
    words.enumerateAttribute(.link, in: NSRange(location: 0, length: words.length)) { value, _, _ in
      if value as? String == destination { found = true }
    }
    #expect(found)
    _ = view.textView(view.text, clickedOnLink: destination, at: 0)
    #expect(view.page?.id == "thread-sidebar" && view.place(of: "start-without-a-project") != nil)
  }

  @Test func theGuideAndPortPromptsUseTheChosenLanguage() {
    let old = NativeStrings.choice
    defer { NativeStrings.choice = old }
    for language in NativeStrings.languages where language != "en" {
      NativeStrings.choice = language
      for key in ["The guide is in English.", "Search forwarded ports…", "The preview tunnel is unavailable on this computer."] {
        #expect(NativeStrings.text(key) != key, "\(language)")
      }
    }
  }

  @Test func helpOpensThePageAboutWhatIsOpen() {
    for id in [HelpGuide.id(page: .pulls, usage: false, settings: nil), HelpGuide.id(page: .workflows, usage: false, settings: nil),
      HelpGuide.id(page: nil, usage: true, settings: nil)] + Settings.Page.allCases.map({ HelpGuide.id(page: nil, usage: false, settings: $0) }) {
      #expect(HelpGuide.shared.page(id) != nil, "\(id)")
    }
    #expect(HelpGuide.id(page: .workflows, usage: false, settings: nil) == "workflows")
  }
}
