import AppKit
@testable import FoxKit
import Testing
import FoxTerm

@testable import FoxMac

private actor GroupServer: GroupStopper {
  let base = FixtureServer()
  private(set) var calls = [String]()

  func workGroups() throws -> WorkGroups {
    try JSONDecoder().decode(WorkGroups.self, from: Data(#"""
      {"running":2,"limit":4,"swarms":[
        {"swarmId":"g","title":"Labels","leadThreadId":"lead","environmentId":"here","workers":[
          {"workerId":"w1","title":"One","environmentId":"here","state":"running","threadId":"one"},
          {"workerId":"w2","title":"Two","environmentId":"here","state":"queued"}]},
        {"swarmId":"old","title":"Old","leadThreadId":"lead","environmentId":"here","stoppedAt":"2026-01-01T00:00:00Z","workers":[]},
        {"swarmId":"other","title":"Other","leadThreadId":"else","environmentId":"here","workers":[]}]}
      """#.utf8))
  }
  func stopWorkGroup(_ group: String) { calls.append("group " + group) }
  func send(_ command: FoxCommand) { if case .stop(let id) = command { calls.append("chat " + id) } }
  nonisolated func connection() -> AsyncStream<ConnectionState> { base.connection() }
  nonisolated func shell() -> AsyncThrowingStream<ShellState, Error> { base.shell() }
  nonisolated func chat(_ id: ChatID) -> AsyncThrowingStream<ChatUpdate, Error> { base.chat(id) }
  func providers() async throws -> [Provider] { try await base.providers() }
  func folders(_ partialPath: String) async throws -> [ServerFolder] { try await base.folders(partialPath) }
  nonisolated func terminals() -> AsyncThrowingStream<[TerminalInfo], Error> { base.terminals() }
  nonisolated func terminal(_ ref: TerminalRef, size: TerminalSize) -> any TerminalSession { base.terminal(ref, size: size) }
}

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
      $0.chooseFolder = { _, done in asked += 1; done("/Users/sam/code/trail-map") }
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
    var added = [String](), scans = 0
    let dialog = panel {
      $0.found = { scans += 1; return ["/Users/sam/code/atlas", "/Users/sam", "/", "/home/sam/"].map { .init(title: "found", path: $0) } }
      $0.add = { path in added.append(path); return Project(id: "a", name: "atlas", path: path) }
    }
    #expect(scans == 0)
    try #require(pageViews(dialog).compactMap { $0 as? OverlayAction }.first { $0.row.title.stringValue == "Find projects used with agents…" }).invoke()
    try await settle { dialog.rowTitles.contains("found") }
    #expect(scans == 1)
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

  @Test func anAddressClonesWithOneReturn() async throws {
    var cloned: [String] = []
    let dialog = panel {
      $0.clone = { url, path, _ in cloned += [url, path]; return Project(id: "a", name: "a", path: path) }
    }
    await type("https://example.com/a/trail.git", in: dialog)
    #expect(dialog.rowTitles == ["Clone “https://example.com/a/trail.git”", "Clone to another folder…"])
    let rows = pageViews(dialog).compactMap { $0 as? OverlayAction }
    rows[0].invoke()
    try await settle { cloned.count == 2 }
    #expect(cloned.last?.hasSuffix("/trail") == true)
    let other = panel { $0.clone = { _, _, _ in cloned.append("again"); throw FoxClientError.rejected("No") } }
    await type("https://example.com/a/ridge.git", in: other)
    pageViews(other).compactMap { $0 as? OverlayAction }.first { $0.row.title.stringValue == "Clone to another folder…" }?.invoke()
    #expect(other.step == .destination("https://example.com/a/ridge.git") && cloned.count == 2)
  }

  @Test func onlyPinnedProjectsAndTheRowInHandShowAPin() throws {
    let rows = ["a", "b", "c"].map { DraftProjectRow(id: $0, title: $0, path: "/" + $0, computer: "Mac", pinned: $0 == "b") }
    let picker = DraftProjectPicker(Style(Preferences()), rows: rows, selected: "c", select: { _ in }, pin: { _ in nil },
      create: { _ in }, open: {}, scratch: nil)
    _ = picker.view
    let shown = picker.visibleRows.indices.filter { picker.marks[$0]?.pin.alphaValue == 1 }.map { picker.visibleRows[$0].id }
    #expect(shown == ["c", "b"])
  }

  @Test func aRunningCloneStaysOpenAndEscapeStopsIt() async throws {
    let (stops, stop) = AsyncStream.makeStream(of: Void.self)
    var picked = 0, closed = false
    let dialog = panel {
      $0.clone = { _, _, dialog in
        dialog.cloneStarted { stop.yield() }
        dialog.cloneProgress("Receiving objects")
        for await _ in stops { break }
        throw FoxClientError.rejected("The clone was cancelled.")
      }
      $0.pick = { _, _ in picked += 1 }
    }
    dialog.dismiss = { closed = true }
    dialog.open(.destination("https://example.com/a/trail.git"), input: "/Users/sam/code/trail")
    let running = try #require(dialog.runPrimary())
    func words() -> [String] { pageViews(dialog).compactMap { ($0 as? NSTextField)?.stringValue } }
    try await settle { words().contains("Receiving objects") }
    #expect(!closed)
    dialog.goBack()
    await running.value
    #expect(words().contains { $0.contains("The clone was cancelled.") })
    #expect(picked == 0 && !closed)
    #expect(dialog.field.stringValue == "/Users/sam/code/trail")
  }

  @Test func anAddressOffersToCloneAndWordsFilter() async {
    let dialog = panel(machines: ["This computer", "Studio"])
    await type("https://github.com/sample/field-notes", in: dialog)
    #expect(dialog.rowTitles == ["Clone “https://github.com/sample/field-notes”", "Clone to another folder…"])
    dialog.choosePlace(for: dialog.field.stringValue)
    #expect(dialog.field.stringValue == "/Users/sam/code/field-notes")
    dialog.goBack()
    dialog.goBack()
    #expect(dialog.step == .start)
    await type("another", in: dialog)
    #expect(dialog.rowTitles == ["On another computer…", "New project “another”"])
  }

  @Test func aChosenRowPutsAPlateBehindTheProjectMark() {
    let style = Style(Preferences(), offscreen: true)
    let row = SidebarAction("field-notes", nil, style) {}
    let mark = ProjectMark.image("field-notes", style: style)
    row.icon.image = mark
    row.lightOverlay(true, style: style)
    #expect(row.icon.plate == style.overlaySurface && row.icon.image !== mark)
    row.lightOverlay(false, style: style)
    #expect(row.icon.plate == nil && row.icon.image === mark)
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
    palette.canChangeShortcut = { $0.title == "New chat" }
    stage.addSubview(palette)
    palette.place(in: stage, width: 900, leading: 0)
    palette.layoutSubtreeIfNeeded()
    #expect(palette.tableView(palette.table, heightOfRow: 1) == Overlay.rowHeight(Style(Preferences())))
    let words = pageViews(palette).compactMap { ($0 as? NSTextField)?.stringValue }
    #expect(words.contains("⌘N"))
    let hint = try #require(pageButton(palette, "Change shortcut"))
    hint.invoke()
    #expect(palette.recording == 0)
    #expect(pageViews(palette).contains { ($0 as? NSTextField)?.stringValue == "Press shortcut" })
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

  @Test func aQuestionAnswersOnceWithThePressedButton() throws {
    let style = Style(Preferences())
    var answers: [Int?] = []
    func ask() -> GeneralDialog {
      GeneralDialog.ask(style, title: "Close 2 terminals?", buttons: [("Cancel", .cancel), ("Keep", .plain), ("Close", .danger)]) {
        answers.append($0)
      }
    }
    let dialog = ask()
    #expect(dialog.answers.map(\.keyEquivalent) == ["\u{1b}", "", ""])
    dialog.answers[2].invoke()
    dialog.answers[1].invoke()
    ask().close()
    #expect(answers == [2, nil])
  }

  @Test func noKeyAllowsAccess() throws {
    let style = Style(Preferences())
    var answers: [Bool] = []
    for dialog in [
      GeneralDialog.consent(style, title: "Connect to studio?", message: "http://studio:3773", allow: "Allow and Connect") { answers.append($0) },
      EngineAnswers.approval(style) { answers.append($0) },
    ].compactMap({ $0 }) {
      #expect(dialog.answers.map(\.keyEquivalent) == ["\u{1b}", ""])
      dialog.answers[0].invoke()
    }
    #expect(answers.allSatisfy { !$0 } && !answers.isEmpty)
    let allowed = GeneralDialog.consent(style, title: "Connect to studio?", message: "", allow: "Allow and Connect") { answers.append($0) }
    allowed.answers[1].invoke()
    #expect(answers.last == true)
  }

  @Test func aRiskyPasteAsksBeforeItRuns() throws {
    var answers: [TerminalView.PasteAnswer] = []
    let text = (1...34).map { "line \($0): trail-map" }.joined(separator: "\n")
    for index in 0..<3 {
      let dialog = GeneralDialog.paste(Style(Preferences()), text: text, canEdit: true) { answers.append($0) }
      let content = try #require(dialog.panel.contentView)
      let preview = try #require(pageViews(content).compactMap { $0 as? NSTextView }.first { $0.string == text })
      #expect(!preview.isEditable && preview.enclosingScrollView?.hasVerticalScroller == true)
      dialog.answers[index].invoke()
    }
    #expect(answers == [.cancel, .edit, .paste])
  }

  @Test func noSystemAlertIsLeft() throws {
    let folder = URL(filePath: #filePath).deletingLastPathComponent().appending(path: "../../Sources")
    let files = try #require(FileManager.default.enumerator(at: folder, includingPropertiesForKeys: nil)).compactMap { $0 as? URL }
      .filter { $0.pathExtension == "swift" }
    #expect(files.count > 100)
    for file in files { #expect(try !String(contentsOf: file, encoding: .utf8).contains("NSAlert("), "\(file.lastPathComponent)") }
  }

  @Test func aTranslatedChatMenuStillActs() throws {
    NativeStrings.choice = "de"
    defer { NativeStrings.choice = nil }
    let list = SourceList(Style(Preferences()))
    let chat = Chat(id: "a", projectID: "trail", title: "Trail", status: .idle, updatedAt: .now)
    var renamed: String?
    list.rename = { renamed = $0.id }
    list.update(ShellState(projects: [project], chats: [chat]), nil)
    let row = try #require(list.entries.firstIndex { $0.chat?.id == "a" })
    let item = try #require(list.contextMenu(row).items.first { $0.title == "Umbenennen …" })
    _ = item.target?.perform(item.action, with: item)
    #expect(renamed == "a")
  }

  @Test func questionsAnswerReturnAndEscape() throws {
    var done = 0
    let dialog = GeneralDialog.confirmation(Style(Preferences()), title: "Delete “Trail”?", message: "It is gone.",
      action: "Delete", destructive: true) { done += 1 }
    let buttons = pageViews(try #require(dialog.panel.contentView)).compactMap { $0 as? ActionButton }
    #expect(buttons.map(\.title) == ["Cancel", "Delete"])
    #expect(buttons.map(\.keyEquivalent) == ["\u{1b}", ""])
    #expect(dialog.panel.safe === buttons[0])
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

  @Test func aValueIsOfferedByItsNameAndActionsStandAboveSettings() throws {
    let workspace = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
    workspace.connected = true
    workspace.showCommandPalette()
    let palette = try #require(workspace.palette)
    for (words, title) in [("answer first", "Text: Answer first"), ("monospace", "Style: Monospace"), ("nord", "Theme: Nord")] {
      palette.search?(words)
      #expect(palette.choices.first?.title == title, "\(words): \(palette.choices.map(\.title))")
      #expect(palette.choices.first?.next == nil)
    }
    palette.search?("style")
    let groups = palette.choices.map(\.group)
    #expect(try #require(groups.firstIndex(of: "Actions")) < (groups.firstIndex(of: "Settings") ?? .max))
  }

  @Test func commandKReturnsToTheFirstLevelBeforeItCloses() throws {
    let palette = Palette(Style(Preferences()), [Command("Actions", "Change theme", next: {
      Palette.Level(prompt: "Search themes", commands: [Command("", "Nord")])
    })], "Search")
    var closed = false
    palette.dismiss = { closed = true }
    palette.performSelection()
    palette.field.stringValue = "no"
    #expect(palette.choices.map(\.title) == ["Nord"])
    #expect(palette.returnToStart())
    #expect(palette.choices.map(\.title) == ["Change theme"] && palette.field.stringValue.isEmpty)
    #expect(!palette.returnToStart() && !closed)
  }

  @Test func aNoticeTakesTheColoursOfANewTheme() throws {
    var light = Preferences()
    light.mode = .light
    var dark = Preferences()
    dark.mode = .dark
    let notice = WorkspaceNotice(Style(dark, offscreen: true)) {}
    var tries = 0
    notice.offer([("Try again", { tries += 1 })])
    let next = Style(light, offscreen: true)
    notice.apply(next)
    let button = try #require(notice.actions.first)
    #expect(notice.actions.count == 1 && button.contentTintColor == next.softAccentInk)
    button.invoke()
    #expect(tries == 1)
  }

  @Test func everyAgentsSpeedChoiceIsFound() throws {
    let cases: [(json: String, labels: [String])] = [
      (#"{"id":"serviceTier","label":"Service Tier","type":"select","currentValue":"default","options":[{"id":"default","label":"Standard","isDefault":true},{"id":"priority","label":"Fast","description":"1.5x speed, more usage"},{"id":"ultrafast","label":"Ultrafast","description":"Even faster, more expensive"}]}"#, ["Standard", "Fast", "Ultrafast"]),
      (#"{"id":"fastMode","label":"Fast Mode","type":"boolean"}"#, ["Standard", "Fast"]),
      (#"{"id":"fast","label":"Fast","type":"select","options":[{"id":"false","label":"Off"},{"id":"true","label":"Fast"}]}"#, ["Standard", "Fast"]),
      (#"{"id":"speed","label":"Speed","type":"select","options":[{"id":"standard","label":"Standard"},{"id":"fast","label":"Fast"}]}"#, ["Standard", "Fast"]),
    ]
    for item in cases {
      let model = try JSONDecoder().decode(Provider.Model.self,
        from: Data(#"{"slug":"m","name":"M","capabilities":{"optionDescriptors":[\#(item.json)]}}"#.utf8))
      let option = try #require(model.speedOption)
      let plain = FoxModel(instanceId: "a", model: "m")
      #expect(option.pickerValues.map(\.label) == item.labels)
      #expect(option.pickerValues.map(\.isStandardSpeed) == item.labels.map { $0 == "Standard" })
      #expect(model.speed(plain) == nil)
      #expect(model.speed(plain.setting(option.id, to: option.pickerValues[1].value)) == "Fast")
    }
    let none = try JSONDecoder().decode(Provider.Model.self, from: Data(#"{"slug":"m","name":"M"}"#.utf8))
    #expect(none.speedOption == nil && none.speedWords(FoxModel(instanceId: "a", model: "m")) == "Standard")
  }

  @Test func aLateModelListKeepsThePickerOpenAndCommandKFindsSpeed() throws {
    func list(_ options: String) throws -> [Provider] {
      try JSONDecoder().decode([Provider].self, from: Data(
        #"[{"instanceId":"codex","driver":"codex","displayName":"Codex","models":[{"slug":"m","name":"M","capabilities":{"optionDescriptors":[\#(options)]}}]}]"#.utf8))
    }
    let workspace = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
    let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1100, height: 760), styleMask: [.borderless], backing: .buffered, defer: true)
    window.isReleasedWhenClosed = false
    window.contentView = workspace
    defer { window.close() }
    workspace.connected = true
    workspace.update(ShellState(projects: [project], chats: []))
    workspace.newChat()
    let chat = try #require(workspace.focused)
    chat.online = true
    chat.configureModels(try list(""), FoxModel(instanceId: "codex", model: "m"))
    #expect(workspace.speedAction?.next == nil && workspace.speedAction?.subtitle == "Standard only")
    chat.showModelMenu()
    #expect(chat.modelPopover?.isShown == true)
    chat.configureModels(try list(#"{"id":"serviceTier","label":"Service Tier","type":"select","options":[{"id":"default","label":"Standard"},{"id":"fast","label":"Fast"}]}"#), nil)
    #expect(chat.modelPopover?.isShown == true)
    chat.modelPopover?.close()
    workspace.showCommandPalette()
    let palette = try #require(workspace.palette)
    palette.search?("speed")
    #expect(palette.choices.first?.title == "Speed")
    palette.search?("fast")
    let fast = try #require(palette.choices.first { $0.title == "Speed: Fast" })
    fast.run()
    #expect(chat.draft.selection?.options == [ModelSetting("serviceTier", .choice("fast"))])
    #expect(chat.modelControl.accessibilityValue() as? String == "Codex · M · Speed: Fast")
  }

  @Test func anotherAgentTakesItsFirstReadyModel() throws {
    let provider = try JSONDecoder().decode(Provider.self, from: Data(#"""
      {"instanceId":"claude","driver":"claudeAgent","displayName":"Claude","models":[
        {"slug":"old","name":"Old","isLegacy":true},{"slug":"opus","name":"Opus"}]}
      """#.utf8))
    #expect(ModelPickerCatalog.continuation(with: provider) == FoxModel(instanceId: "claude", model: "opus"))
  }

  @Test func protectedFoldersAreKnownByTheirPath() {
    #expect(["/Volumes/Disk/app", "/Users/sam/Documents/app", "/Users/sam/Desktop", "/Users/sam/Downloads/x"].allSatisfy(ProjectPlace.needsConsent))
    #expect(!["/Users/sam/code/Documents", "/Users/sam/Documentation", "/home/sam/Documents"].contains(where: ProjectPlace.needsConsent))
  }

  @Test func theBranchPanelMarksOneRowWithTheSharedColour() throws {
    let style = Style(Preferences(), offscreen: true)
    let refs = try JSONDecoder().decode([Branch].self,
      from: Data(#"[{"name":"main","current":true},{"name":"feature","current":false,"worktreePath":"/sample"}]"#.utf8))
    let picker = DraftBranchPicker(style, current: "main", selected: nil, state: .ready(refs), choose: { _ in },
      retry: {}, create: { _ in })
    picker.view.layoutSubtreeIfNeeded()
    func all(_ view: NSView) -> [NSView] { [view] + view.subviews.flatMap(all) }
    let rows = all(picker.view).compactMap { $0 as? SidebarAction }
    let lit = rows.filter { $0.layer?.backgroundColor == style.overlayChosen.cgColor }
    #expect(rows.count == 2 && lit.count == 1)
    #expect(lit.first?.label.textColor == style.overlayChosenInk)
    let words = all(picker.view).compactMap { ($0 as? NSTextField)?.stringValue }
    #expect(words.contains("folder copy"))
  }

  @Test func aShortcutIsRecordedInItsRow() async throws {
    let stage = Surface(frame: NSRect(x: 0, y: 0, width: 1100, height: 700))
    let palette = Palette(Style(Preferences()), [Command("Actions", "New chat", "n") {}], "Search")
    var asked = [String](), answer: (keys: String?, problem: String?) = (nil, "Used by Mute")
    palette.canChangeShortcut = { _ in true }
    palette.changeShortcut = { item, key in asked.append(item.title + " " + key); return answer }
    stage.addSubview(palette)
    palette.place(in: stage, width: 900, leading: 0)
    palette.layoutSubtreeIfNeeded()
    func press(_ letter: String, code: UInt16, _ flags: NSEvent.ModifierFlags) throws {
      try #require(pageButton(palette, "Change shortcut")).invoke()
      palette.recorded(try #require(NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: flags, timestamp: 0,
        windowNumber: 0, context: nil, characters: letter, charactersIgnoringModifiers: letter, isARepeat: false, keyCode: code)))
    }
    func shows(_ text: String) -> Bool {
      palette.layoutSubtreeIfNeeded()
      return pageViews(palette).contains { ($0 as? NSTextField)?.stringValue == text }
    }
    try press("\u{1b}", code: 53, [])
    #expect(palette.recording == nil && asked.isEmpty && shows("⌘N"))
    try press("m", code: 46, [.command, .shift])
    try await settle { shows("Used by Mute") }
    #expect(asked == ["New chat mod+shift+m"])
    answer = ("⌘J", nil)
    try press("j", code: 38, .command)
    try await settle { shows("⌘J") }
    #expect(shows("⌘J"))
  }

  @Test func plainMenusAreRealOnesAndDraggableRowsKeepTheirPanel() throws {
    let w = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
    w.frame.size = NSSize(width: 900, height: 600)
    let plain = NSMenu()
    plain.chatAction("Rename") {}
    plain.addItem(withTitle: "Locked", action: nil, keyEquivalent: "").isEnabled = false
    w.showWorkspaceMenu(plain, at: w.newTab, trailing: false)
    #expect(w.shownMenu === plain && w.workspaceMenu == nil && !plain.autoenablesItems)
    let rich = NSMenu()
    rich.chatAction("Terminal") {}
    rich.items[0].dragSource = DragSource(title: "Terminal", symbol: "terminal") { nil }
    rich.chatAction("Chat") {}
    w.showWorkspaceMenu(rich, at: w.newTab, trailing: false)
    let panel = try #require(w.workspaceMenu)
    let rows = pageViews(panel).compactMap { $0 as? TerminalDockButton }
    #expect(rows.count == 2 && rows[0].source != nil)
    rows[0].interaction?(true, false)
    #expect(rows[0].layer?.backgroundColor == w.s.overlayChosen.cgColor)
    rows[1].interaction?(true, false)
    #expect(rows[0].layer?.backgroundColor != w.s.overlayChosen.cgColor)
    #expect(rows[1].layer?.backgroundColor == w.s.overlayChosen.cgColor)
  }

  @Test func searchFindsInitialsAndSmallTypos() {
    #expect(PaletteMatch.rank("Fix the distance function", "fix the distance function") == 0)
    #expect(PaletteMatch.rank("Fix the distance function", "fix") == 1)
    #expect(PaletteMatch.rank("Fix the distance function", "dist") == 2)
    #expect(PaletteMatch.rank("Fix the distance function", "stance") == 3)
    #expect(PaletteMatch.rank("Fix the distance function", "trail", also: ["trail-map"]) == 4)
    #expect(PaletteMatch.rank("Fix the distance function", "ftd") == 5)
    #expect(PaletteMatch.rank("Fix the distance function", "dsitance") == 6)
    #expect(PaletteMatch.rank("Fix the distance function", "distamce") == 6)
    #expect(PaletteMatch.rank("Fix the distance function", "invoice") == nil)
    #expect(PaletteMatch.rank("Fix the distance function", "xe") == nil)
    let title = "Fix the distance function"
    #expect(PaletteMatch.ranges(title, "dist").map { String(title[$0]) } == ["dist"])
    #expect(PaletteMatch.ranges(title, "ftd").map { String(title[$0]) } == ["F", "t", "d"])
  }

  @Test func resultsKeepEachGroupTogether() {
    let found = Palette.ranked([
      Command("Chats", "Round the map"), Command("Actions", "Open map"), Command("Chats", "Map legend"), Command("Actions", "Remap"),
    ], for: "map")
    #expect(found.map(\.title) == ["Map legend", "Round the map", "Open map", "Remap"])
    #expect(found.map(\.group) == ["Chats", "Chats", "Actions", "Actions"])
  }

  @Test func stoppingAGroupAlsoStopsWaitingWorkers() async {
    let w = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
    func chat(_ id: String, _ status: ChatStatus) -> Chat {
      Chat(id: id, projectID: project.id, title: id, status: status, updatedAt: .now)
    }
    let team = [chat("lead", .working), chat("one", .working), chat("side", .working), chat("done", .idle)]
    w.update(.init(projects: [project], chats: team))
    let server = GroupServer()
    await w.stopTeam(team, via: server)
    #expect(await server.calls == ["group g", "chat lead", "chat side"])
    #expect(w.warning == "3 stopped")
  }
}

#if !FOX_STORE
  @MainActor @Suite(.serialized) struct ImportDialogTests {
    private func candidate(_ name: String, chats: Int, days: Double, imported: Bool = false) throws -> AgentImportCandidate {
      let date = Date.now.addingTimeInterval(-days * 86_400).ISO8601Format()
      return try JSONDecoder().decode(AgentImportCandidate.self, from: Data(
        #"{"path":"/code/\#(name)","title":"\#(name)","sources":["codex"],"lastActiveAt":"\#(date)","threadCount":\#(chats),"alreadyImported":\#(imported)}"#.utf8))
    }

    private func made(_ found: [AgentImportCandidate], importing: @escaping (AgentImportCandidate) async throws -> Int = { $0.threadCount }) -> ImportDialog {
      ImportDialog(Style(Preferences(), offscreen: true), actions: .init(scan: { AgentImportScan(found) }, importProject: importing,
        readExport: { _ in [.object(["id": .string("a"), "title": .string("Trail names")]), .object(["id": .string("b"), "title": .string("Hut list")])] },
        known: { _ in ["b"] }, importWeb: { _, _ in }))
    }

    @Test func oneImportBringsAllTickedProjects() async throws {
      var brought = [String]()
      let dialog = made([try candidate("atlas", chats: 12, days: 2), try candidate("notes", chats: 3, days: 60),
        try candidate("old", chats: 9, days: 1, imported: true)]) { brought.append($0.title); return $0.threadCount }
      dialog.scan()
      await dialog.work?.value
      #expect(dialog.rows.count == 3 && dialog.ticked == ["/code/atlas", "/code/notes"])
      dialog.choose(.month)
      #expect(dialog.rows.count == 2 && dialog.ticked == ["/code/atlas"])
      dialog.choose(.all)
      dialog.toggleAll()
      #expect(dialog.ticked.isEmpty)
      dialog.toggleAll()
      dialog.run()
      #expect(dialog.status == "Chat 1 of 15")
      await dialog.work?.value
      #expect(brought == ["atlas", "notes"] && dialog.status == "15 chats are in the sidebar now.")
    }

    @Test func stopEndsAfterTheProjectAtHand() async throws {
      var brought = [String](), dialog: ImportDialog?
      dialog = made([try candidate("atlas", chats: 2, days: 2), try candidate("notes", chats: 3, days: 3)]) {
        brought.append($0.title)
        dialog?.run()
        return $0.threadCount
      }
      dialog?.scan()
      await dialog?.work?.value
      dialog?.run()
      await dialog?.work?.value
      #expect(brought == ["atlas"] && dialog?.status == "2 chats are in the sidebar now.")
    }

    @Test func aWebsiteExportListsItsChats() async throws {
      let dialog = made([])
      dialog.open(URL(filePath: "/tmp/export.zip"))
      await dialog.work?.value
      #expect(dialog.rows.map(\.isEnabled) == [true, false] && dialog.ticked == ["a"])
      dialog.find("hut")
      #expect(dialog.rows.count == 1)
    }
  }
#endif

@MainActor enum EngineAnswers {
  static func approval(_ style: Style, _ answer: @escaping (Bool) -> Void) -> GeneralDialog? {
    #if FOX_STORE
      nil
    #else
      EngineComputerChannel.approvalPrompt(style, superAgent: false, answer: answer)
    #endif
  }
}
