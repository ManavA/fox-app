import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

actor PromptServer: FoxServer, ProjectSettingsHost {
  private nonisolated let base = AnswerServer()
  private(set) var calls = [(String, [String: JSONValue])]()
  private(set) var prompts: [SavedPrompt]
  private var unreadable = Set<String>()
  init(_ prompts: [SavedPrompt] = []) { self.prompts = prompts }
  func hide(_ name: String) { unreadable.insert(name) }

  nonisolated func connection() -> AsyncStream<ConnectionState> { base.connection() }
  nonisolated func shell() -> AsyncThrowingStream<ShellState, Error> { base.shell() }
  nonisolated func chat(_ id: ChatID) -> AsyncThrowingStream<ChatUpdate, Error> { base.chat(id) }
  func send(_ command: FoxCommand) async throws { try await base.send(command) }
  func providers() async throws -> [Provider] { [] }
  func folders(_ path: String) async throws -> [ServerFolder] { [] }
  nonisolated func terminals() -> AsyncThrowingStream<[TerminalInfo], Error> { base.terminals() }
  nonisolated func terminal(_ ref: TerminalRef, size: TerminalSize) -> any TerminalSession { base.terminal(ref, size: size) }
  func projectSettingsAsset(_ resource: [String: String]) async throws -> Data { Data() }
  func projectRemovalSnapshot() async throws -> ProjectRemovalSnapshot { throw FoxClientError.invalidFrame }

  func projectSettingsRequest(_ method: String, _ input: [String: JSONValue]) async throws -> JSONValue {
    calls.append((method, input))
    switch method {
    case "savedPrompts.list":
      return .array(prompts.map { .object(["place": .string($0.place.rawValue), "name": .string($0.name), "text": .string($0.text)]) })
    case "savedPrompts.save":
      let prompt = input["prompt"], name = prompt?["name"]?.string ?? "", place = SavedPrompt.Place(rawValue: prompt?["place"]?.string ?? "")!
      if unreadable.contains(name) { throw FoxClientError.rejected("A file with this name is there, but it cannot be shown. Choose another name.") }
      if let old = prompts.first(where: { $0.name == name && $0.place == place }), input["replaces"]?.string != old.text {
        return .object(["_tag": .string("Exists"), "text": .string(old.text)])
      }
      prompts.removeAll { $0.name == name && $0.place == place }
      prompts.append(SavedPrompt(place: place, name: name, text: prompt?["text"]?.string ?? ""))
      return .object(["_tag": .string("Saved")])
    case "savedPrompts.remove":
      prompts.removeAll { $0.name == input["name"]?.string && $0.place.rawValue == input["place"]?.string }
      return .null
    default: throw FoxClientError.unknownRequest
    }
  }
}

@Suite(.serialized) @MainActor struct SavedPromptTests {
  private let style = Style(Preferences())
  private let review = SavedPrompt(place: .project, name: "review-file", text: "Review {file} for {what to look for}.")
  private let notes = SavedPrompt(place: .all, name: "release-notes", text: "Write the notes of this release.")

  private func stage(_ server: PromptServer, offered: Bool = true, operates: Bool = true) throws -> (Application, Conversation) {
    let app = Application(server: server, live: false)
    app.main.setContentSize(NSSize(width: 1100, height: 700))
    app.workspace.connected = true
    app.workspace.permissions = operates ? ["orchestration:operate"] : []
    app.workspace.workspaceCapabilities = try JSONDecoder().decode(WorkspaceCapabilities.self, from: Data(#"{"savedPrompts":\#(offered)}"#.utf8))
    app.workspace.update(ShellState(projects: [Project(id: "p", name: "trail-map", path: "/sample/trail-map")],
      chats: [Chat(id: "a", projectID: "p", title: "New map", status: .idle, updatedAt: .now)]))
    app.workspace.open("a")
    return (app, try #require(app.workspace.focused))
  }
  private func type(_ chat: Conversation, _ text: String) {
    chat.editor.string = text
    chat.editor.setSelectedRange(NSRange(location: (text as NSString).length, length: 0))
    chat.editor.didChangeText()
  }

  @Test func blanksAreAskedOnceAndCodeBracesStay() {
    func blanks(_ text: String) -> [String] { SavedPrompt(place: .all, name: "x", text: text).blanks }
    #expect(blanks("Compare {file} with {other file}, then {file}.") == ["file", "other file"])
    #expect(blanks("Run ${HOME} and {{ name }} and f{x} and \\{no} and { a: 1 } and {1}") == [])
    #expect(review.filled(["file": "Map.swift"]) == "Review Map.swift for {what to look for}.")
    #expect(SavedPrompt(place: .all, name: "x", text: "{a}{b}").filled(["a": "{b}", "b": "$1"]) == "{b}$1")
  }

  @Test func aTypedNameBecomesAFileName() {
    #expect(SavedPrompt.name("  Fix the tests! ") == "fix-the-tests")
    #expect(SavedPrompt.name("Größe/Prüfen") == "größe-prüfen")
    #expect(SavedPrompt.name("../..") == "")
    #expect(SavedPrompt.name(String(repeating: "ab ", count: 40)).count <= 64 && !SavedPrompt.name(String(repeating: "ab ", count: 40)).hasSuffix("-"))
  }

  @Test func namesComeBeforeTexts() {
    let text = SavedPrompt(place: .all, name: "other", text: "a release")
    #expect(SavedPrompt.matching([text, notes, review], "release") == [notes, text])
  }

  @Test func theSlashMenuPutsAPromptIntoTheMessage() async throws {
    let server = PromptServer([review, notes])
    let (app, chat) = try stage(server)
    defer { withExtendedLifetime(app) {} }
    type(chat, "/notes")
    try await soon("the prompt is offered") { chat.suggestions.values == ["prompt:all:release-notes"] }
    #expect(await server.calls.first?.1 == ["projectId": .string("p")])
    #expect(lookViews(chat).compactMap { $0 as? SuggestionRow }.first?.accessibilityLabel() == "/release-notes, All projects · Write the notes of this release.")
    chat.suggestions.choose?("prompt:all:release-notes")
    #expect(chat.editor.string == "Write the notes of this release." && chat.suggestions.values.isEmpty)
    type(chat, "/")
    try await soon("the list holds a few prompts beside the commands") { chat.suggestions.values.contains("prompt:project:review-file") }
    #expect(chat.suggestions.values.contains("/save-prompt"))
  }

  @Test func anOlderServerOrAWatchingDeviceGetsNone() async throws {
    for (offered, operates) in [(false, true), (true, false)] {
      let server = PromptServer([notes])
      let (app, chat) = try stage(server, offered: offered, operates: operates)
      defer { withExtendedLifetime(app) {} }
      #expect(chat.savedPrompts == nil)
      type(chat, "/")
      try await Task.sleep(for: .milliseconds(80))
      #expect(await server.calls.isEmpty)
      #expect(!chat.suggestions.values.contains { $0.contains("prompt") })
    }
    #expect(try stage(PromptServer()).1.savedPrompts != nil)
  }

  @Test func aPromptKeepsASpaceFromTheTextAroundIt() throws {
    let (app, chat) = try stage(PromptServer())
    defer { withExtendedLifetime(app) {} }
    type(chat, "First this.")
    chat.insertSavedPrompt("Then that.")
    #expect(chat.draft.text == "First this. Then that.")
    chat.editor.setSelectedRange(NSRange(location: 0, length: 0))
    chat.insertSavedPrompt("Now:")
    #expect(chat.draft.text == "Now: First this. Then that.")
  }

  @Test func blanksAreFilledInOneForm() throws {
    var used = ""
    let form = PromptBlanksForm(style, review) { used = $0 }
    try #require(form.fields.map { $0.accessibilityLabel() } == ["file", "what to look for"])
    form.fields[0].stringValue = "Map.swift"
    form.use()
    #expect(used == "Review Map.swift for {what to look for}.")
  }

  @Test func savingAsksBeforeItReplacesAnotherText() async throws {
    let server = PromptServer([notes])
    var saved: SavedPrompt?
    let form = SavePromptForm(style, SavedPrompts(server, project: "p"), text: " New words ", project: "trail-map") { saved = $0 }
    #expect(form.place?.itemTitles == ["Only in trail-map", "In all projects", "In the project's files, to share with Git"])
    await form.save()
    #expect(await server.calls.isEmpty && saved == nil && !form.problem.isEmpty)
    form.name.stringValue = "Release notes"
    form.place?.selectItem(at: 1)
    await form.save()
    #expect(saved == nil && form.problem.contains("Write the notes of this release.") && form.verb == "Replace")
    await form.save()
    #expect(saved == SavedPrompt(place: .all, name: "release-notes", text: "New words"))
    #expect(await server.calls.last?.1["replaces"] == .string(notes.text))
  }

  @Test func anotherNameAsksAgain() async throws {
    let server = PromptServer([notes, SavedPrompt(place: .all, name: "other", text: "Old")])
    var saved: SavedPrompt?
    let form = SavePromptForm(style, SavedPrompts(server, project: nil), text: "New", project: nil) { saved = $0 }
    #expect(form.place == nil)
    form.name.stringValue = "release notes"
    await form.save()
    form.name.stringValue = "other"
    await form.save()
    #expect(saved == nil && form.problem.contains("Old"))
  }

  @Test func aFileThatCannotBeShownIsNeverReplaced() async throws {
    let server = PromptServer()
    await server.hide("plan")
    let form = SavePromptForm(style, SavedPrompts(server, project: "p"), text: "New", project: "trail-map") { _ in Issue.record("saved") }
    form.name.stringValue = "plan"
    await form.save()
    #expect(form.problem == "A file with this name is there, but it cannot be shown. Choose another name." && form.verb == "Save")
  }

  @Test func changingAPromptKeepsItsNameAndPlace() async throws {
    let server = PromptServer([review])
    var saved: SavedPrompt?
    let form = SavePromptForm(style, SavedPrompts(server, project: "p"), text: review.text, project: "trail-map", editing: review) { saved = $0 }
    form.text.string = "Review {file}."
    await form.save()
    #expect(saved == SavedPrompt(place: .project, name: "review-file", text: "Review {file}."))
  }

  @Test func aRemovedPromptCanComeBack() async throws {
    let server = PromptServer([review, notes])
    var used: SavedPrompt?
    let list = PromptList(style, SavedPrompts(server, project: "p"), use: { used = $0 }, edit: { _ in })
    await list.load()
    func press(_ label: String) throws { try #require(lookViews(list).compactMap { $0 as? NSButton }.first { $0.accessibilityLabel() == label }, Comment(rawValue: label)).performClick(nil) }
    try press("Use release-notes")
    #expect(used == notes)
    try press("Remove release-notes")
    try await soon("it is gone") { await server.prompts == [review] }
    try await soon("undo is offered") { lookViews(list).compactMap { $0 as? NSButton }.contains { $0.accessibilityLabel() == "Undo release-notes" } }
    try press("Undo release-notes")
    try await soon("it is back") { await server.prompts.contains(notes) }
  }

  @Test func aSentMessageCanBeSaved() throws {
    for offered in [true, false] {
      let (app, chat) = try stage(PromptServer(), offered: offered)
      defer { withExtendedLifetime(app) {} }
      chat.acceptChatUpdate(.snapshot([ChatMessage(id: "m", role: .user, text: "Write the notes.", createdAt: .now, runID: "r")]))
      app.workspace.layoutSubtreeIfNeeded()
      let rows = lookViews(chat).compactMap { $0 as? MessageRow }
      #expect(!rows.isEmpty)
      #expect(rows.contains { $0.extraActions.contains { $0.0 == "Save as prompt" } } == offered)
    }
  }

  @Test func aLongFormOpensAtItsTopAndStaysThere() throws {
    let form = SettingsForm(style, title: "Long")
    let fields = (0..<14).map { form.field("Field \($0)") }
    form.finish { nil }
    form.dialog.layout()
    let scroll = try #require(fields[0].enclosingScrollView), stack = try #require(scroll.documentView)
    func top() -> CGFloat { stack.bounds.height - scroll.documentVisibleRect.maxY }
    #expect(stack.bounds.height > scroll.bounds.height && abs(top()) < 1)
    stack.scroll(NSPoint(x: 0, y: scroll.documentVisibleRect.minY - 40))
    form.resize(try #require(fields[13].superview), to: 90)
    #expect(abs(top() - 40) < 1)
  }

  @Test func theButtonsOfAListAreWhole() async throws {
    let list = PromptList(style, SavedPrompts(PromptServer([review, notes]), project: "p"), use: { _ in }, edit: { _ in })
    await list.load()
    list.frame = NSRect(x: 0, y: 0, width: 460, height: 110)
    list.layoutSubtreeIfNeeded()
    let history = ScheduleHistoryList([("Started", nil, false, "c")], style: style) { _ in }
    history.frame = NSRect(x: 0, y: 0, width: 460, height: 40)
    history.layoutSubtreeIfNeeded()
    for button in (lookViews(list) + lookViews(history)).compactMap({ $0 as? NSButton }) {
      let clip = try #require(button.enclosingScrollView).contentView
      #expect(clip.convert(clip.bounds, to: nil).insetBy(dx: -0.5, dy: -0.5).contains(button.convert(button.bounds, to: nil)))
      #expect(button.frame.width >= button.intrinsicContentSize.width)
    }
  }
}
