import AppKit
import Testing

@testable import FoxKit
@testable import FoxMac

/// The examples come from the shared code of the other clients, with their words.
@Suite(.serialized) @MainActor struct StepWordsTests {
  struct Examples: Decodable {
    struct Chat: Decodable { let rows: [WireItem]; let words: [String: [String?]] }
    struct Group: Decodable { let rows: [WireItem]; let words: String }
    struct Live: Decodable { let step: ActivityStep?; let words: String? }
    struct Mask: Decodable { let row: WireItem; let input: JSONValue }
    let chats: [Chat]
    let groups: [Group]
    let live: [Live]
    let masks: [Mask]
  }
  static let examples: Examples = {
    let file = URL(filePath: #filePath).deletingLastPathComponent().appending(path: "computer-steps.json")
    return try! JSONDecoder().decode(Examples.self, from: Data(contentsOf: file))
  }()

  private func rows(_ items: [WireItem], state: RowState? = nil) -> [ChatMessage] {
    var reader = ComputerStepReader()
    return items.compactMap { item in
      var row = item.row
      row?.computerStep = reader.read(item)
      if let state { row?.state = state }
      return row
    }
  }

  /// The other clients write keys in words. A Mac shows their signs.
  private static func withSigns(_ words: String) -> String {
    words.replacing(/(?:(?:Control|Command|Shift)-)+\w+/) { StepWords.keys(String($0.output)) }
  }

  @Test func editingActivityNamesTheFileWhenKnown() {
    func edit(_ name: String) -> ChatMessage {
      ChatMessage(id: "change", role: .diff, text: "", createdAt: Date(), state: .running,
        detail: .diff(path: name, patch: nil))
    }
    #expect(edit("").presentActivity == "Editing a file")
    #expect(edit("").rowTitle.verb == "Editing a file")
    #expect(edit("Sources/Map.swift").presentActivity == "Editing Map.swift")
  }

  @Test func terminalAndEditLabelsUseTheSelectedLanguage() {
    NativeStrings.choice = "de"
    defer { NativeStrings.choice = nil }
    #expect(StepWords.words(.fox(tool: "t3_terminal_type", about: nil), .done) == "Im Terminal eingegeben")
    #expect(StepWords.words(.fox(tool: "t3_terminal_wait", about: nil), .running) == "Wartet auf das Terminal")
    let edit = ChatMessage(id: "edit", role: .diff, text: "", createdAt: Date(), state: .running,
      detail: .diff(path: "Map.swift", patch: nil))
    #expect(edit.rowTitle.verb == "Bearbeitet Map.swift")
  }

  @Test(.enabled(if: ProcessInfo.processInfo.environment["FOX_TERMINAL_STEP_PICTURES"] != nil))
  func drawTerminalAndEditSteps() throws {
    let root = URL(filePath: try #require(ProcessInfo.processInfo.environment["FOX_TERMINAL_STEP_PICTURES"]))
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    NSApplication.shared.setActivationPolicy(.prohibited)
    defer { NativeStrings.choice = nil }
    for (mode, width, language) in [(Mode.light, 900.0, "en"), (.dark, 900.0, "en"), (.dark, 500.0, "de")] {
      NativeStrings.choice = language
      var preferences = Preferences()
      preferences.mode = mode
      let window = LookFixture.Window(contentRect: NSRect(x: 0, y: 0, width: width, height: 640),
        styleMask: [.titled, .fullSizeContentView], backing: .buffered, defer: false)
      window.isReleasedWhenClosed = false
      defer { window.close() }
      let workspace = try LookFixture.workspace(window, preferences)
      let chat = try #require(workspace.focused)
      chat.working = true
      let transcript = chat.transcript
      transcript.setChatDetail(.normal)
      let prompt = LookFixture.user("prompt", "Check Git and update the map.", run: "turn")
      let began = LookFixture.start
      var type = ChatMessage(id: "type", role: .tool, text: "", createdAt: began.addingTimeInterval(1),
        runID: "turn", state: .completed, detail: .tool(input: "git status --short", output: "sent", exitCode: nil))
      type.stepLine = .fox(tool: "t3_terminal_type", about: "git status --short")
      var wait = ChatMessage(id: "wait", role: .tool, text: "", createdAt: began.addingTimeInterval(2),
        runID: "turn", state: .completed, detail: .tool(input: nil, output: " M Map.swift", exitCode: nil))
      wait.stepLine = .fox(tool: "t3_terminal_wait", about: "git status --short")
      let edit = ChatMessage(id: "edit", role: .diff, text: "", createdAt: began.addingTimeInterval(3),
        runID: "turn", state: .running, detail: .diff(path: "Map.swift", patch: nil))
      chat.acceptChatUpdate(.snapshot([prompt, type, wait, edit]))
      chat.refresh()
      workspace.layoutSubtreeIfNeeded()
      transcript.scrollToEnd()
      let bitmap = try #require(workspace.bitmapImageRepForCachingDisplay(in: workspace.bounds))
      workspace.cacheDisplay(in: workspace.bounds, to: bitmap)
      let file = root.appending(path: "steps-\(language)-\(mode.rawValue)-\(Int(width)).png")
      try #require(bitmap.representation(using: .png, properties: [:])).write(to: file)
    }
  }

  @Test func stepsSayTheSameWordsAsTheOtherClients() {
    for (index, chat) in Self.examples.chats.enumerated() {
      for (name, words) in chat.words {
        let shown = rows(chat.rows, state: RowState(rawValue: name)).map(\.stepWords)
        let words = words.map { $0.map(Self.withSigns) }
        #expect(shown == words, "example \(index), \(name): \(shown) is not \(words)")
      }
    }
  }

  @Test func closedGroupsSayTheSameWordsAsTheOtherClients() {
    for group in Self.examples.groups {
      #expect(ChatMessage.workSummary(rows(group.rows)[...]) == group.words)
    }
  }

  @Test func workingChatsSayTheSameWordsAsTheOtherClients() {
    for line in Self.examples.live { #expect(line.step.flatMap(StepWords.words) == line.words) }
  }

  @Test func typedTextStaysOutOfTheDetails() {
    for mask in Self.examples.masks {
      #expect(ComputerStepReader.withoutTyped(mask.row).input == mask.input)
    }
  }

  @Test func everyLanguageHasTheWords() {
    defer { NativeStrings.choice = nil }
    for language in NativeStrings.languages {
      NativeStrings.choice = language
      for chat in Self.examples.chats {
        for words in rows(chat.rows).compactMap(\.stepWords) {
          #expect(!words.contains("%") && !words.contains("#few") && !words.contains("(null)"), "\(language): \(words)")
        }
      }
    }
    NativeStrings.choice = "pl"
    func typed(_ count: Int) -> String? {
      StepWords.words(ComputerStep(actions: [.init(.type, place: .init(.app, "Notes"), count: count)], place: .init(.app, "Notes")), .done)
    }
    #expect([1, 3, 12, 25].map(typed) == [
      "Wpisano 1 znak w Notes", "Wpisano 3 znaki w Notes", "Wpisano 12 znaków w Notes", "Wpisano 25 znaków w Notes",
    ])
  }

  private func item(_ id: String, _ code: String, status: String = "completed", output: String = "[]", run: String = "r") throws -> WireItem {
    let code = String(decoding: try JSONEncoder().encode(code), as: UTF8.self)
    return try JSONDecoder().decode(WireItem.self, from: Data("""
      {"id":"\(id)","runId":"\(run)","type":"dynamic_tool","toolName":"cua_repl.js","title":"Computer use","toolSurface":"computer",
       "toolSource":{"key":"computer-use","name":"Computer Use","kind":"computer"},"status":"\(status)",
       "input":{"code":\(code)},"output":\(output),"startedAt":"2026-04-01T10:00:00Z"}
      """.utf8))
  }

  @Test func aRepeatedUpdateReadsTheStepFromTheSamePlace() throws {
    var reader = ComputerStepReader()
    _ = reader.read(try item("a", "const pad = await cua.getApp('Notes');"))
    let first = reader.read(try item("b", "await pad.click('Save')", status: "running"))
    _ = reader.read(try item("c", "globalThis.pad = await cua.getApp('Mail');"))
    #expect(first?.place?.name == "Notes")
    #expect(reader.read(try item("b", "await pad.click('Save')")) == first)
    #expect(reader.read(try item("d", "await pad.click('Send')"))?.place?.name == "Mail")
  }

  @Test func picturesLeaveTheOutputAndAreCounted() throws {
    let row = try #require(item("a", "await sky.get_app_state('Notes')",
      output: #"[{"type":"text","text":"window"},{"type":"image","mimeType":"image/png"},{"type":"image","mimeType":"image/tiff"}]"#).row)
    #expect(row.stepPictures == 1)
    guard case .tool(let script, let output?, _) = row.detail else { return #expect(Bool(false)) }
    #expect(script == "await sky.get_app_state('Notes')")
    #expect(output.contains("window") && !output.contains("image/png"))
  }

  private func words(_ view: NSView) -> [String] {
    lookViews(view).filter { !$0.isHiddenOrHasHiddenAncestor }.compactMap {
      ($0 as? NSButton)?.title ?? ($0 as? NSTextField)?.stringValue ?? ($0 as? NSTextView)?.string
    }
  }

  @Test func anOpenedStepKeepsItsScriptBehindDetailsUnlessItFailed() throws {
    for (status, open) in [("completed", false), ("failed", true)] {
      let view = Transcript(Style(Preferences()))
      view.frame = NSRect(x: 0, y: 0, width: 900, height: 600)
      view.setChatDetail(.normal)
      view.accept(.snapshot([LookFixture.user("ask", "Save it", run: "r")]
        + rows([try item("a", "await sky.click({app:'Notes', label:'Save'})", status: status, output: "\"done\"")])))
      if !view.detailIsOpen(view.items[1]) { view.toggle("a") }
      view.flush()
      view.layoutSubtreeIfNeeded()
      let shown = words(view)
      #expect(shown.contains(open ? "Failed · Clicking Save in Notes" : "Clicked Save in Notes"))
      #expect(shown.contains(open ? "Hide details" : "Details"), "\(shown)")
      #expect(shown.contains { $0.contains("sky.click") } == open)
    }
  }

  @Test func onlyAStepWithAPictureStartsOpen() throws {
    let view = Transcript(Style(Preferences()))
    view.setChatDetail(.normal)
    let plain = try #require(rows([try item("a", "await sky.click({app:'Notes', label:'Save'})")]).first)
    let seen = try #require(rows([try item("b", "await sky.screenshot({app:'Notes'})",
      output: #"[{"type":"image","mimeType":"image/png"}]"#)]).first)
    #expect(!view.detailIsOpen(plain))
    #expect(view.detailIsOpen(seen))
  }

  @Test func aLoadedBodyKeepsThePlaceOfItsStep() async throws {
    let view = Transcript(Style(Preferences()))
    view.frame = NSRect(x: 0, y: 0, width: 900, height: 600)
    let last = try item("b", "await pad.click('Save')")
    var listed = rows([try item("a", "const pad = await cua.getApp('Notes');"), last])
    listed[1].outputOmitted = true
    view.fetch = { _ in last.row }
    view.accept(.snapshot([LookFixture.user("ask", "Save it", run: "r")] + listed))
    view.flush()
    view.toggle("b")
    await view.waitForDetail("b")
    #expect(view.items.last?.needsBody == false)
    #expect(view.items.last?.stepWords == "Clicked Save in Notes")
  }

  @Test func theRunningStepReachesTheStatusLine() throws {
    let view = Transcript(Style(Preferences()))
    view.frame = NSRect(x: 0, y: 0, width: 900, height: 600)
    var told = [TranscriptActivity?]()
    view.activity = { told.append($0) }
    let ask = LookFixture.user("ask", "Save it", run: "r")
    view.accept(.snapshot([ask] + rows([try item("a", "await sky.click({app:'Notes', label:'Save'})", status: "running")])))
    view.flush()
    view.accept(.snapshot([ask] + rows([try item("a", "await sky.click({app:'Notes', label:'Save'})")])))
    view.flush()
    #expect(told == [.step("Clicking Save in Notes"), nil])
  }

  @Test func theSidebarSaysWhatAClosedChatDoes() async throws {
    let lines = LiveLines()
    var shown = [String: String]()
    lines.changed = { shown = $0 }
    let step = #""step":{"kind":"computer","place":"Notes","actions":[{"kind":"click","app":"Notes","target":"Save"}]}"#
    let frame = try JSONDecoder().decode([ActivityLine].self, from: Data("""
      [{"threadId":"a","kind":"tool","text":"cua_repl.js",\(step),"at":"2026-04-01T10:00:00Z"},
       {"threadId":"b","kind":"tool","text":"mcp__t3-code__pull_request_merge","at":"2026-04-01T10:00:00Z"},
       {"threadId":"c","kind":"edit","text":"src/a.ts","at":"2026-04-01T10:00:00Z"},
       {"threadId":"d","kind":"tool","text":"Lookup","at":"2026-04-01T10:00:00Z"}]
      """.utf8))
    lines.accept(frame, "")
    for _ in 0..<40 where shown.isEmpty { try await Task.sleep(for: .milliseconds(50)) }
    #expect(shown == ["a": "Clicking Save in Notes", "b": "Merging a pull request", "c": "Editing a.ts", "d": "Lookup"], "\(shown)")
  }
}
