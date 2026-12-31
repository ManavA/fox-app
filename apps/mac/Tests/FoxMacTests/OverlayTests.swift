import AppKit
@testable import FoxKit
import Testing

@testable import FoxMac

@MainActor @Suite(.serialized) struct OverlayTests {
  private let project = Project(id: "trail", name: "trail-map", path: "/Users/sam/code/trail-map")

  private func panel(_ change: (inout DraftProjectDialogActions) -> Void = { _ in }, machines: [String] = []) -> DraftProjectDialog {
    var actions = DraftProjectDialogActions(root: { "/Users/sam/code" }, create: { [project] _ in (project, nil) },
      clone: { [project] _, _, _ in project }, pick: { _, _ in })
    change(&actions)
    let dialog = DraftProjectDialog(style: Style(Preferences()), actions: actions, root: "/Users/sam/code",
      machines: machines.map { .init(label: $0, actions: actions) })
    dialog.frame.size = NSSize(width: 900, height: 700)
    dialog.layoutSubtreeIfNeeded()
    return dialog
  }

  private func type(_ text: String, in dialog: DraftProjectDialog) async {
    dialog.field.stringValue = text
    dialog.controlTextDidChange(Notification(name: NSControl.textDidChangeNotification, object: dialog.field))
    await dialog.foldersListed()
  }

  private func enter(_ dialog: DraftProjectDialog) {
    _ = dialog.control(dialog.field, textView: NSTextView(), doCommandBy: #selector(NSResponder.insertNewline(_:)))
  }

  @Test func returnOpensTheFolderPanelFirst() async throws {
    var asked = 0
    var picked: Project?
    var closed = false
    let dialog = panel {
      $0.chooseFolder = { done in asked += 1; done("/Users/sam/code/trail-map") }
      $0.add = { path in Project(id: "new", name: "trail-map", path: path) }
      $0.pick = { project, _ in picked = project }
    }
    dialog.dismiss = { closed = true }
    #expect(dialog.rowTitles == ["Open a folder…", "Clone from GitHub or an address…", "New empty project…"])
    enter(dialog)
    try await settle { closed }
    #expect(asked == 1 && picked?.path == "/Users/sam/code/trail-map")
  }

  @Test func foundFoldersAreAddedWithOneClickAndHomeIsNeverShown() async throws {
    var added = [String]()
    let dialog = panel {
      $0.found = { ["/Users/sam/code/atlas", "/Users/sam", "/", "/home/sam/"].map { .init(title: "found", path: $0) } }
      $0.add = { path in added.append(path); return Project(id: "a", name: "atlas", path: path) }
    }
    try await settle { dialog.rowTitles.contains("found") }
    #expect(dialog.rowTitles.filter { $0 == "found" }.count == 1)
    let row = try #require(pageViews(dialog).compactMap { $0 as? OverlayAction }.first { $0.row.title.stringValue == "found" })
    #expect(row.row.detail.stringValue == "~/code/atlas")
    row.invoke()
    try await settle { !added.isEmpty }
    #expect(added == ["/Users/sam/code/atlas"])
  }

  @Test func typedPathsHideHiddenFoldersAndNeverOfferHome() async {
    var added = [String]()
    let dialog = panel {
      $0.folders = { query in
        let parent = query.hasPrefix("~/code") ? "/Users/sam/code" : "/Users/sam"
        return ServerFolders(parentPath: parent, entries: [".agents", ".android", "code"].map { .init(name: $0, fullPath: parent + "/" + $0) })
      }
      $0.add = { path in added.append(path); return Project(id: "a", name: "a", path: path) }
    }
    await type("~/", in: dialog)
    #expect(dialog.rowTitles == ["code"])
    await type("~", in: dialog)
    #expect(dialog.rowTitles == ["code"])
    await type("~/.a", in: dialog)
    #expect(dialog.rowTitles.contains(".agents"))
    await type("~/code/", in: dialog)
    #expect(dialog.rowTitles == ["Add “code”", "code"])
    #expect(added.isEmpty)
    #expect(dialog.addFolder("/Users/sam") == nil)
    #expect(added.isEmpty)
  }

  @Test func rowsShowTheirWholeTitlesAndKeys() throws {
    let row = OverlayRow("Open settings", keys: "⌘,", style: Style(Preferences()))
    row.frame = NSRect(x: 0, y: 0, width: 468, height: 28)
    row.layoutSubtreeIfNeeded()
    for label in row.subviews.compactMap({ $0 as? NSTextField }) where !label.isHidden {
      #expect(!(try #require(label.cell).expansionFrame(withFrame: label.bounds, in: label) != .zero), "\(label.stringValue)")
    }
  }

  @Test func aChatRowKeepsItsProjectAtTheRight() {
    let row = OverlayRow("Offline map size", detail: "Trail Atlas", style: Style(Preferences()), aside: true)
    row.frame = NSRect(x: 0, y: 0, width: 468, height: 28)
    row.layoutSubtreeIfNeeded()
    #expect(row.detail.frame.maxX == 458 && row.detail.frame.minX > row.title.frame.maxX + 40)
  }

  @Test func anAddressOffersToCloneAndWordsFilter() async {
    let dialog = panel(machines: ["This computer", "Studio"])
    await type("https://github.com/sample/field-notes", in: dialog)
    #expect(dialog.rowTitles == ["Clone “https://github.com/sample/field-notes”"])
    enter(dialog)
    #expect(dialog.field.stringValue == "/Users/sam/code/field-notes")
    dialog.goBack()
    dialog.goBack()
    #expect(dialog.step == .start)
    await type("another", in: dialog)
    #expect(dialog.rowTitles == ["On another computer…", "New project “another”"])
  }

  @Test func kindsOfInput() {
    for path in ["/", "/a", "~", "~/a", "./a", "../a", "..", #"C:\a"#, #"\\host\a"#] {
      #expect(DraftProjectDialog.Input(path) == .folder, "\(path)")
    }
    for address in ["sample/trail", "git@example.com:a/b.git", "https://example.com/a/b", "gh repo clone a/b"] {
      #expect(DraftProjectDialog.Input(address) == .address, "\(address)")
    }
    for words in ["", "trail", "two words"] { #expect(DraftProjectDialog.Input(words) == .words, "\(words)") }
    for path in ["/", "~", "~/", "/Users", "/Users/sam", "/home/sam/", "/root", "C:\\", #"C:\Users\sam"#] {
      #expect(!DraftProjectDialog.isProjectFolder(path), "\(path)")
    }
    for path in ["/Users/sam/code", "/srv/app", "/root/app", #"C:\code"#] {
      #expect(DraftProjectDialog.isProjectFolder(path), "\(path)")
    }
  }

  @Test func palettePlacesThinRowsAndShowsPlainKeys() throws {
    let stage = Surface(frame: NSRect(x: 0, y: 0, width: 1100, height: 700))
    let palette = Palette(Style(Preferences()), [
      Command("Actions", "New chat", "n") {}, Command("Actions", "Open settings", ",") {},
    ], "Search")
    var edited: String?
    palette.canChangeShortcut = { $0.title == "New chat" }
    palette.changeShortcut = { edited = $0.title }
    stage.addSubview(palette)
    palette.place(in: stage, width: 900, leading: 0)
    palette.layoutSubtreeIfNeeded()
    #expect(palette.tableView(palette.table, heightOfRow: 1) == Overlay.rowHeight(Style(Preferences())))
    let words = pageViews(palette).compactMap { ($0 as? NSTextField)?.stringValue }
    #expect(words.contains("⌘N"))
    let hint = try #require(pageButton(palette, "Change shortcut"))
    hint.invoke()
    #expect(edited == "New chat")
    let style = Style(Preferences())
    #expect(style.overlayChosenInk.contrast(with: style.overlayChosen) >= 4.5)
    #expect(style.overlayMuted.contrast(with: style.overlaySurface) >= 4.5)
  }

  @Test func overlayInksStayReadableInEveryLook() {
    for look in Look.allCases {
      for mode in [Mode.light, .dark] {
        var preferences = Preferences()
        preferences.look = look
        preferences.mode = mode
        let style = Style(preferences)
        #expect(style.overlayChosenInk.contrast(with: style.overlayChosen) >= 4.5, "\(look) \(mode)")
        #expect(style.overlayChosen.contrast(with: style.overlaySurface) >= 1.8, "\(look) \(mode)")
        #expect(style.overlayMuted.contrast(with: style.overlaySurface) >= 4.5, "\(look) \(mode)")
        #expect(style.text.contrast(with: style.overlaySurface) >= 4.5, "\(look) \(mode)")
        if style.dark { #expect(style.overlaySurface.contrast(with: style.canvas) >= 1.1, "\(look) \(mode)") }
      }
    }
  }

  @Test func overlayPanelsKeepThinScrollers() {
    let palette = Palette(Style(Preferences()), [Command("Actions", "One") {}], "Search")
    palette.scroll.scrollerStyle = .legacy
    #expect(palette.scroll.scrollerStyle == .overlay)
  }

  @Test func pickerShowsReadyAgentsAndSearchOnlyForManyModels() throws {
    func providers(_ count: Int) throws -> [Provider] {
      let models = (0..<count).map { #"{"slug":"m\#($0)","name":"M\#($0)"}"# }.joined(separator: ",")
      return try JSONDecoder().decode([Provider].self, from: Data("""
        [{"instanceId":"a","driver":"codex","models":[\(models)]},{"instanceId":"b","driver":"claudeAgent","models":[{"slug":"x","name":"X"}]},
         {"instanceId":"off","driver":"cursor","auth":{"status":"unauthenticated"},"models":[]}]
        """.utf8))
    }
    func picker(_ count: Int) throws -> ComposerModelPicker {
      ComposerModelPicker(baseCatalog: try providers(count), style: Style(Preferences()), online: true, favorites: [], recent: [],
        selection: FoxModel(instanceId: "a", model: "m0"), close: {}, choose: { _ in }, setUp: {},
        saveFavorites: { _, _ in }, saveDefault: { _, _ in }, savedOptions: { _, _ in nil })
    }
    #expect(try picker(4).shownAgents.map(\.instanceId) == ["a", "b"])
    #expect(try !picker(11).showsSearch)
    #expect(try picker(12).showsSearch)
    #expect(try picker(12).initialHeight >= 8 * 28 + 100)
  }

  @Test func questionsAnswerReturnAndEscape() throws {
    var done = 0
    let dialog = GeneralDialog.confirmation(Style(Preferences()), title: "Delete “Trail”?", message: "It is gone.",
      action: "Delete", destructive: true) { done += 1 }
    let buttons = pageViews(try #require(dialog.panel.contentView)).compactMap { $0 as? ActionButton }
    #expect(buttons.map(\.title) == ["Cancel", "Delete"])
    #expect(buttons.map(\.keyEquivalent) == ["\u{1b}", "\r"])
    buttons[1].invoke()
    #expect(done == 1)
    var name: String?
    let question = GeneralDialog.question(Style(Preferences()), title: "Rename Chat", message: "", initial: "Trail", action: "Rename") { name = $0 }
    question.field.stringValue = "  "
    let content = try #require(question.dialog.panel.contentView)
    let rename = try #require(pageButton(content, "Rename"))
    rename.invoke()
    #expect(name == nil)
    question.field.stringValue = " Ridge "
    rename.invoke()
    #expect(name == "Ridge")
  }

  @Test func paletteStartsWithWaitingAndRecentChatsAndLateResultsKeepTheRow() throws {
    let workspace = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
    workspace.connected = true
    let chats = (0..<12).map { index in
      Chat(id: "c\(index)", projectID: "trail", title: "Chat \(index)", status: index == 9 ? .needsYou : .idle,
        updatedAt: Date(timeIntervalSince1970: Double(1000 - index)))
    }
    workspace.update(ShellState(projects: [project], chats: chats))
    workspace.showCommandPalette()
    let palette = try #require(workspace.palette)
    #expect(palette.choices.first?.title == "Chat 9" && palette.choices.first?.group == "Needs you")
    #expect(palette.choices.filter { $0.group == "Recent chats" }.count == 6)
    #expect(palette.choices.filter { $0.group == "Actions" }.count <= 5)
    palette.search?("theme")
    #expect(palette.choices.contains { $0.title == "Change dark theme" })
    palette.select(2)
    let row = palette.choices[2].title
    palette.append([Command("In messages", "Late") {}], empty: "")
    #expect(palette.choices[palette.table.selectedRow].title == row)
    #expect(palette.choices.last?.title == "Late")
  }

  @Test func paletteOffersAmountAndStyleOfTheConversation() throws {
    var preferences = Preferences()
    preferences.chatDetail = .brief
    preferences.appLook = .terminal
    let workspace = Workspace(FixtureServer(), preferences, Tabs(), live: false)
    let levels: [Palette.Level] = workspace.conversationLookActions.compactMap { $0.next?() }
    try #require(levels.count == 2)
    #expect(levels[0].commands.map(\.title) == ["Answer first", "Every step", "Full output"].map { NativeStrings.text($0) })
    #expect(levels[0].commands.map(\.checked) == [true, false, false])
    #expect(levels[1].commands.count == 3 && levels[1].commands.map(\.checked) == [false, false, true])
  }
}
