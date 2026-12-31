import AppKit
import FoxKit
import FoxTerm
import Testing

@testable import FoxMac

@MainActor
struct KeyboardSettingsTests {
  @Test func shippedGroupsAndUnassignedCommands() {
    let groups = KeyboardShortcutRows.groups(config: nil, send: .enter, search: "")
    #expect(groups.map(\.title) == ["Navigation", "Chats", "Message field", "Terminal", "Preview and changes", "Appearance", "Other"])
    #expect(groups.first?.rows.prefix(4).map(\.label) == [
      "Search", "Search", "Open in editor", "Find a file",
    ])
    let matches = KeyboardShortcutRows.groups(config: nil, send: .enter, search: "cite selection")
    #expect(matches.first?.rows.first?.isUnassigned == true)
    #expect(KeyboardShortcutRows.groups(config: nil, send: .enter, search: "trail-map field-notes").isEmpty)
  }

  @Test func oneRowCarriesEveryKeyOfACommand() throws {
    let groups = KeyboardShortcutRows.groups(config: nil, send: .enter, search: "")
    let rows = KeyboardShortcutRows.byCommand(try #require(groups.first).rows)
    #expect(Set(rows.map { $0[0].command }).count == rows.count)
    #expect(rows.first?.map(\.keyMarks) == [["⌘", "K"], ["⇧", "⌘", "P"]])
    #expect(rows.first?.map(\.whenWords) == ["outside a terminal", "in a terminal"])
  }

  @Test func searchFindsTheTechnicalName() {
    for query in ["command palette", "commandPalette.toggle", "Search"] {
      let rows = KeyboardShortcutRows.groups(config: nil, send: .enter, search: query).flatMap(\.rows)
      #expect(rows.contains { $0.command == "commandPalette.toggle" }, "\(query)")
    }
  }

  @Test func terminalPrefixRoundTripsEveryChoice() throws {
    for prefix in TerminalPrefixChoice.allCases {
      var preferences = Preferences()
      preferences.keyboardTerminalPrefix = prefix
      let decoded = try Preferences.decodeSaved(JSONEncoder().encode(preferences))
      #expect(decoded.keyboardTerminalPrefix == prefix)
      #expect(decoded.terminalPrefix == (prefix != .off))
      #expect(decoded.terminalPrefixSpace == (prefix == .controlSpace))
    }
  }

  @Test func prefixChoicesReachTheTerminalKeyHandler() throws {
    for prefix in TerminalPrefixChoice.allCases {
      let style = Style(Preferences())
      let terminal = TerminalView(frame: NSRect(x: 0, y: 0, width: 460, height: 300))
      let host = PaneView(terminal, "Terminal", style)
      var preferences = Preferences()
      preferences.keyboardTerminalPrefix = prefix
      host.configure(style, preferences)
      var actions: [String] = []
      terminal.prefixAction = { actions.append($0); return true }
      let space = prefix == .controlSpace
      let event = try #require(NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: [.control],
        timestamp: 0, windowNumber: 0, context: nil, characters: space ? " " : "b",
        charactersIgnoringModifiers: space ? " " : "b", isARepeat: false, keyCode: space ? 49 : 11))
      let next = try #require(NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: [],
        timestamp: 0, windowNumber: 0, context: nil, characters: "n", charactersIgnoringModifiers: "n",
        isARepeat: false, keyCode: 45))
      terminal.keyDown(with: event)
      terminal.keyDown(with: next)
      #expect(actions == (prefix == .off ? [] : ["n"]))
    }
  }

  @Test func searchFindsMacChordsByGlyphOrName() {
    for query in ["cmd+k", "⌘K", "command k"] {
      let rows = KeyboardShortcutRows.groups(config: nil, send: .enter, search: query).flatMap(\.rows)
      #expect(rows.contains { $0.command == "commandPalette.toggle" })
    }
  }

  @Test func customRulesReplaceOnlyTheirCommandAndCanRestoreIt() throws {
    let config = try JSONDecoder().decode(SettingsKeybindings.self, from: Data("""
      {"keybindings":[{"command":"commandPalette.toggle","shortcut":{
      "key":"k","modKey":true,"metaKey":false,"ctrlKey":false,"altKey":false,"shiftKey":false},
      "whenAst":{"type":"identifier","name":"false"}}]}
      """.utf8))
    let rows = KeyboardShortcutRows.groups(config: config, send: .enter, search: "").flatMap(\.rows)
    let disabled = try #require(rows.first { $0.command == "commandPalette.toggle" })
    #expect(disabled.isUnassigned)
    #expect(disabled.source == .custom)
    #expect(disabled.defaultRule?.shortcut.source == "mod+k")
    #expect(rows.filter { $0.command == disabled.command }.count == 1)
    #expect(rows.contains { $0.command == "filePicker.toggle" && !$0.isUnassigned })
  }
  @Test func conditionExpressionsRoundTripAndRejectIncompleteInput() {
    let source = "terminalFocus && !(composerEmpty || isMac)"
    let expression = KeyboardWhenExpression.parse(source)
    #expect(expression?.expression == source)
    #expect(expression?.matches(["terminalFocus": true]) == true)
    #expect(expression?.matches(["terminalFocus": true, "isMac": true]) == false)
    for invalid in ["terminalFocus &&", "(isMac", "isMac & true", "true false"] {
      #expect(!KeyboardWhenExpression.isValid(invalid))
    }
    #expect(KeyboardWhenExpression.isValid(" "))
    #expect(KeyboardShortcutRows.overlaps("", "terminalFocus"))
    #expect(!KeyboardShortcutRows.overlaps("false", ""))
  }
  @Test func writesSelectedEnvironmentsAndPreservesFailedDraft() async throws {
    let workspace = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
    workspace.connected = true
    workspace.p.favoriteDraftEditor = "cursor"
    let settings = Settings(workspace)
    let trailMap = try KeyboardHostFake()
    let fieldNotes = try KeyboardHostFake()
    settings.keyboardHostFixtures = [
      .init(id: "map", name: "trail-map", server: trailMap, permissions: ["settings:write", "orchestration:operate"]),
      .init(id: "notes", name: "field-notes", server: fieldNotes, permissions: ["settings:write", "orchestration:operate"]),
    ]
    settings.select(.keyboard)
    await settings.hostTask?.value
    settings.beginKeyboardEdit()
    let draft = try #require(settings.keyboardNewDraft)
    draft.command = "chat.citeSelection"
    draft.key = "mod+shift+1"
    draft.when = "isMac"
    settings.saveKeyboardDraft(draft)
    await settings.keyboardMutation?.value
    #expect(await trailMap.actions == [.save("chat.citeSelection", "mod+shift+1", "isMac", replacing: nil)])
    let mapActions = await trailMap.actions
    #expect(await fieldNotes.actions == mapActions)
    #expect(settings.keyboardNewDraft == nil)

    settings.keyboardEnvironment = "notes"
    settings.openSharedKeybindingsFile()
    await settings.keyboardMutation?.value
    #expect(await fieldNotes.actions.last == .open("/sample/trail-map/keybindings.json", "cursor"))
    let row = try #require(KeyboardShortcutRows.groups(config: nil, send: .enter, search: "file picker").first?.rows.first)
    settings.performKeyboardAction("Unassign", row: row)
    await settings.keyboardMutation?.value
    #expect(await fieldNotes.actions.last == .save(row.command, "mod+p", "false", replacing: "mod+p"))
    #expect(await trailMap.actions.count == 1)

    settings.keyboardProject = "trail-map"
    #expect(!settings.keyboardEditable)
    settings.keyboardProject = nil
    await fieldNotes.failWrites()
    settings.beginKeyboardEdit(row)
    let edit = try #require(settings.keyboardDraft)
    edit.key = "alt+f4"
    settings.saveKeyboardDraft(edit)
    await settings.keyboardMutation?.value
    #expect(settings.keyboardDraft === edit)
    #expect(edit.error?.hasPrefix("Unable to save the shortcut") == true)
  }

  @Test func pressedKeysAreSavedAtOnceAndAClashWaitsForTheChoice() async throws {
    let workspace = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
    workspace.connected = true
    let settings = Settings(workspace), host = try KeyboardHostFake()
    settings.keyboardHostFixtures = [.init(id: "map", name: "trail-map", server: host, permissions: ["settings:write"])]
    let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1080, height: 760), styleMask: [.titled], backing: .buffered, defer: true)
    window.isReleasedWhenClosed = false
    window.contentView = settings
    settings.select(.keyboard)
    await settings.hostTask?.value
    func row(_ command: String) throws -> KeyboardShortcutRows.Row {
      try #require(KeyboardShortcutRows.groups(config: nil, send: .enter, search: command).flatMap(\.rows).first { $0.command == command })
    }
    let files = try row("filePicker.toggle"), sidebar = try row("sidebar.toggle")
    settings.beginKeyboardEdit(files, recording: true)
    settings.recordedKeyboard("mod+alt+shift+9", for: try #require(settings.keyboardDraft))
    await settings.keyboardMutation?.value
    #expect(await host.actions == [.save("filePicker.toggle", "mod+alt+shift+9", files.rule?.target.when, replacing: "mod+p")])
    #expect(settings.keyboardDraft == nil)

    settings.undoManager?.undo()
    await settings.keyboardMutation?.value
    #expect(await host.actions.last == .save("filePicker.toggle", "mod+p", files.rule?.target.when, replacing: "mod+alt+shift+9"))

    let taken = try #require(sidebar.rule?.shortcut.source)
    settings.beginKeyboardEdit(files, recording: true)
    let draft = try #require(settings.keyboardDraft)
    settings.recordedKeyboard(taken, for: draft)
    #expect(await host.actions.count == 2)
    #expect(draft.key == "mod+p")
    #expect(draft.clash?.rows.map(\.command) == ["sidebar.toggle"])
    func texts(_ view: NSView) -> [String] {
      [(view as? NSTextField)?.stringValue, (view as? NSButton)?.title].compactMap { $0 } + view.subviews.flatMap(texts)
    }
    #expect(texts(settings).contains("⌘B is used by \(sidebar.label)."))
    #expect(texts(settings).contains("Use here instead"))

    settings.takeKeyboardKeys(draft)
    await settings.keyboardMutation?.value
    #expect(await host.actions.suffix(2) == [
      .save("sidebar.toggle", taken, "false", replacing: taken),
      .save("filePicker.toggle", taken, files.rule?.target.when, replacing: "mod+p"),
    ])
    settings.undoManager?.undo()
    await settings.keyboardMutation?.value
    #expect(await host.actions.suffix(2) == [
      .save("filePicker.toggle", "mod+p", files.rule?.target.when, replacing: taken),
      .save("sidebar.toggle", taken, sidebar.rule?.target.when, replacing: taken),
    ])
  }

  @Test func recentChatsHaveRowsWithoutAKey() {
    let rows = KeyboardShortcutRows.groups(config: nil, send: .enter, search: "recent chat").flatMap(\.rows)
    #expect(rows.map(\.label) == ["Next recent chat", "Previous recent chat"])
    #expect(rows.filter { !$0.isUnassigned }.isEmpty)
  }

  @Test func theRowsBelowTheWindowFollowAtOnce() async throws {
    let settings = Settings(Workspace(FixtureServer(), Preferences(), Tabs(), live: false))
    let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1080, height: 500), styleMask: [.titled], backing: .buffered, defer: true)
    window.isReleasedWhenClosed = false
    window.contentView = settings
    settings.select(.keyboard)
    settings.layoutSubtreeIfNeeded()
    func rows() -> Set<String> {
      func all(_ view: NSView) -> [NSView] { [view] + view.subviews.flatMap(all) }
      return Set(all(settings).compactMap { ($0 as? KeyboardRowSurface)?.identifier?.rawValue })
    }
    let commands = Set(KeyboardShortcutRows.groups(config: settings.keyboardConfig,
      send: settings.workspace.p.effectiveSendShortcut, search: "").flatMap(\.rows).map(\.command))
    #expect(!rows().isEmpty && rows().count < commands.count)
    await settings.keyboardFill?.value
    #expect(rows() == commands)
    window.contentView = nil
  }

  @Test func readOnlyLoadingAndDisconnectedStates() throws {
    let workspace = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
    let settings = Settings(workspace)
    #expect(settings.keyboardAccessMessage == "Connect a computer to change shortcuts.")
    settings.keyboardLoading = true
    #expect(settings.keyboardAccessMessage == "Loading…")
    settings.keyboardLoading = false
    settings.keyboardHostFixtures = [.init(id: "notes", name: "field-notes",
      server: try KeyboardHostFake(), permissions: ["orchestration:read"])]
    #expect(settings.keyboardAccessMessage == "This connection can show shortcuts but cannot change them.")
    settings.keyboardProject = "trail-map"
    #expect(settings.keyboardAccessMessage == "Applies to the whole computer. Select All projects to change it.")
    settings.beginKeyboardEdit()
    #expect(settings.keyboardNewDraft == nil)
  }

  @Test func recorderAndDispatchUseTheSameKeyNames() throws {
    let event = try #require(NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: [.command, .shift],
      timestamp: 0, windowNumber: 0, context: nil, characters: "B", charactersIgnoringModifiers: "B",
      isARepeat: false, keyCode: 11))
    #expect(KeyboardRecorder.recorded(event) == "mod+shift+b")
    let config = try JSONDecoder().decode(SettingsKeybindings.self, from: Data(
      #"{"keybindings":[{"command":"sidebar.toggle","shortcut":{"key":"b","modKey":true,"metaKey":false,"ctrlKey":false,"altKey":false,"shiftKey":true}}]}"#.utf8))
    let application = Application(server: FixtureServer(), live: false)
    defer { application.main.close() }
    let workspace = application.workspace
    workspace.acceptKeybindings(config)
    let previous = workspace.tabs.sidebar
    #expect(workspace.runSharedKeybinding(event))
    #expect(workspace.tabs.sidebar != previous)
  }

  @Test func resetsAndRemovesTheSuppliedRule() async throws {
    let workspace = Workspace(FixtureServer(), Preferences(), Tabs(), live: false)
    workspace.connected = true
    let host = try KeyboardHostFake()
    let settings = Settings(workspace)
    settings.keyboardHostFixtures = [.init(id: "map", name: "trail-map", server: host, permissions: ["settings:write"])]
    settings.select(.keyboard)
    await settings.hostTask?.value
    let config = try JSONDecoder().decode(SettingsKeybindings.self, from: Data(
      #"{"keybindings":[{"command":"filePicker.toggle","shortcut":{"key":"f3","modKey":false,"metaKey":false,"ctrlKey":false,"altKey":false,"shiftKey":false}}]}"#.utf8))
    let row = try #require(KeyboardShortcutRows.groups(config: config, send: .enter, search: "file picker").first?.rows.first)
    #expect(row.actions == ["Reset to default", "Remove"])
    settings.performKeyboardAction("Reset to default", row: row)
    await settings.keyboardMutation?.value
    settings.performKeyboardAction("Remove", row: row)
    await settings.keyboardMutation?.value
    #expect(await host.actions == [
      .save("filePicker.toggle", "mod+p", "!terminalFocus", replacing: "f3"),
      .remove("filePicker.toggle", "f3", nil),
    ])
  }

}

actor KeyboardHostFake: KeyboardSettingsHost {
  enum Action: Equatable {
    case save(String, String, String?, replacing: String?)
    case remove(String, String, String?)
    case open(String, String)
  }
  private let config: SettingsKeybindings
  private(set) var actions: [Action] = []
  var fails = false

  init() throws {
    config = try JSONDecoder().decode(SettingsKeybindings.self, from: Data(
      #"{"keybindings":[],"keybindingsConfigPath":"/sample/trail-map/keybindings.json","availableEditors":["vscode","cursor"]}"#.utf8))
  }

  func settingsKeybindings() async throws -> SettingsKeybindings { config }

  func saveSettingsKeybinding(_ target: SettingsKeybindings.Target, replacing: SettingsKeybindings.Target?) async throws {
    if fails { throw CocoaError(.fileWriteNoPermission) }
    actions.append(.save(target.command, target.key, target.when, replacing: replacing?.key))
  }

  func removeSettingsKeybinding(_ target: SettingsKeybindings.Target) async throws {
    actions.append(.remove(target.command, target.key, target.when))
  }

  func openSettingsKeybindings(_ path: String, editor: String) async throws { actions.append(.open(path, editor)) }
  func failWrites() { fails = true }
}
