import AppKit
import FoxKit
import Testing
@testable import FoxMac

struct DraftCase: Sendable, CustomTestStringConvertible {
  let transport: String
  let problem: String?
  var testDescription: String { transport }
}

extension SettingsRowTests {
  nonisolated static let drafts = [
    DraftCase(transport: #"{"type":"http","url":"https://tiles.example/mcp"}"#, problem: nil),
    DraftCase(transport: #"{"type":"http","url":"${TILES}/mcp"}"#, problem: nil),
    DraftCase(transport: #"{"type":"http","url":"https://tiles.example:${PORT}/mcp"}"#, problem: nil),
    DraftCase(transport: #"{"type":"http","url":"tiles.example"}"#, problem: "Enter an address that starts with http:// or https://."),
    DraftCase(transport: #"{"type":"stdio","command":""}"#, problem: "Enter the command Fox should run."),
    DraftCase(transport: #"{"type":"stdio","command":"tiles","env":[{"name":"A KEY","value":"1"}]}"#, problem: "Give every entry a name without spaces."),
    DraftCase(transport: #"{"type":"stdio","command":"tiles","env":[{"name":"KEY","value":"1"},{"name":"KEY","value":"2"}]}"#, problem: "KEY is there twice."),
    DraftCase(transport: #"{"type":"stdio","command":"tiles","env":[{"name":"KEY","value":"1"},{"name":"key","value":"2"}]}"#, problem: nil),
    DraftCase(transport: #"{"type":"http","url":"https://a.example","headers":[{"name":"Key","value":"1"},{"name":"key","value":"2"}]}"#, problem: "key is there twice."),
    DraftCase(transport: #"{"type":"stdio","command":"tiles","env":[{"name":"KEY","value":"","sensitive":true}]}"#, problem: "Enter a value for KEY, or remove it."),
    DraftCase(transport: #"{"type":"stdio","command":"tiles","env":[{"name":"KEY","value":"","sensitive":true,"valueRedacted":true}]}"#, problem: nil),
  ]

  @Test(arguments: drafts) func aServerSaysWhatIsWrongWithIt(_ row: DraftCase) throws {
    #expect(ToolDraft("tiles", try Self.json(row.transport)).problem(taken: []) == row.problem)
  }

  @Test func aServerNeedsANameOfItsOwn() throws {
    let address = try Self.json(#"{"type":"http","url":"https://a.example"}"#)
    #expect(ToolDraft("Tiles", address).problem(taken: [])?.hasPrefix("Start the name") == true)
    #expect(ToolDraft("tiles", address).problem(taken: ["tiles"]) == "Fox already has a server with this name.")
    var draft = ToolDraft("tiles", address)
    draft.issuer = "https://a.example"
    #expect(draft.problem(taken: []) == "Enter the client ID.")
  }

  private func field(_ label: String, _ window: NSWindow) throws -> NSTextField {
    try #require(try sheet(window).compactMap { $0 as? NSTextField }.first { $0.isEditable && $0.accessibilityLabel() == label }, Comment(rawValue: label))
  }

  @Test func aServerIsAddedWithASecretHeader() async throws {
    let fixture = try toolsFixture(Self.projectServers)
    try await windowed(fixture) { window in
      await fixture.open(.tools)
      try fixture.press("Add server MCP")
      try field("Name", window).stringValue = "weather"
      try field("URL or command", window).stringValue = "weather.example"
      try answer("Add server", in: window)
      #expect(try sheet(window).contains { ($0 as? NSTextField)?.stringValue == "Enter an address that starts with http:// or https://." })
      try field("URL or command", window).stringValue = "https://weather.example/mcp"
      try answer("Add header", in: window)
      try field("Name 1", window).stringValue = "X-Key"
      let value = try field("Value 1", window)
      #expect(value is NSSecureTextField, "A new header is a secret until the person says it is not.")
      value.stringValue = "ridge"
      #expect(await patches(fixture).isEmpty)
      await fixture.host.failNext("server.updateSettings")
      try answer("Add server", in: window)
      try await wait("The reason did not show.") { try sheet(window).contains { ($0 as? NSTextField)?.stringValue == "Write failed" } }
      #expect(try field("Value 1", window).stringValue == "ridge", "A failed save keeps what was typed.")
      try answer("Add server", in: window)
      try await wait("The form stayed.") { window.attachedSheet == nil }
      #expect(await patches(fixture).last == (try Self.json("""
        {"mcpServers":{"weather":{"enabled":true,"transport":{"type":"http","url":"https://weather.example/mcp",
        "headers":[{"name":"X-Key","value":"ridge","sensitive":true}]}}}}
        """)))
    }
  }

  nonisolated static let command = """
    {"enabled":false,"eager":false,"transport":{"type":"stdio","command":"tiles","args":["--depth","two words"],
    "env":[{"name":"KEY","value":"","sensitive":true,"valueRedacted":true},{"name":"LEVEL","value":"3","sensitive":false}]}}
    """

  @Test func anEditKeepsTheSecretAndTheSwitch() async throws {
    let fixture = try toolsFixture(#"{"projectSettingsOverrides":{"trail-map":{"mcpServers":{"map-tiles":\#(Self.command)}}}}"#)
    try await windowed(fixture) { window in
      await fixture.open(.tools)
      try fixture.press("Edit map-tiles, trail-map")
      #expect(try field("Value 1", window).placeholderString == "Saved")
      #expect(try sheet(window).contains { ($0 as? NSTextField)?.accessibilityLabel() == "Name" && ($0 as? NSTextField)?.isEditable == true } == false)
      try field("Name 1", window).stringValue = "TILES_KEY"
      try field("Value 2", window).stringValue = "4"
      try answer("Save", in: window)
      try await wait("The form stayed.") { window.attachedSheet == nil }
      #expect(await patches(fixture).last == (try Self.json("""
        {"setProjectMcpServer":{"projectId":"trail-map","name":"map-tiles","server":{"enabled":false,"eager":false,
        "transport":{"type":"stdio","command":"tiles","args":["--depth","two words"],"env":[
        {"name":"TILES_KEY","value":"","sensitive":true,"valueRedacted":true,"storedAs":{"server":"map-tiles","variable":"KEY"}},
        {"name":"LEVEL","value":"4","sensitive":false}]}}}}
        """)))
      #expect(await fixture.host.requests("mcpGateway.signOut").isEmpty)
    }
  }

  @Test(arguments: [true, false]) func aNewAddressSignsOutOfTheOldOne(_ moves: Bool) async throws {
    let fixture = try toolsFixture(Self.projectServers)
    try await windowed(fixture) { window in
      await fixture.open(.tools)
      try fixture.press("Edit documentation")
      if moves {
        try field("URL or command", window).stringValue = "https://new.example/mcp"
        try answer("Save", in: window)
        #expect(await fixture.host.requests("mcpGateway.signOut").isEmpty)
        #expect(try sheet(window).compactMap { ($0 as? NSTextField)?.stringValue }
          .contains("Sign out of documentation on Studio Mac?"))
        try #require(try sheet(window).compactMap { $0 as? NSButton }
          .first { $0.title == "Sign out" && !$0.isHiddenOrHasHiddenAncestor }).performClick(nil)
      }
      try answer("Save", in: window)
      try await wait("The form stayed.") { window.attachedSheet == nil }
      #expect(await fixture.host.requests("mcpGateway.signOut") == (moves ? [["server": .string("documentation"), "removingFrom": .null]] : []))
      let sent = await patches(fixture).last?["mcpServers"]?["documentation"]?["transport"]?["url"]?.string
      #expect(moves == (sent == "https://new.example/mcp") && sent != nil)
    }
  }

  @Test func anEditDoesNotBringBackARemovedServer() async throws {
    let fixture = try toolsFixture(Self.projectServers)
    try await windowed(fixture) { window in
      await fixture.open(.tools)
      try fixture.press("Edit documentation")
      _ = try await fixture.host.projectSettingsRequest("server.updateSettings", ["patch": Self.json(#"{"mcpServers":{}}"#)])
      let count = await patches(fixture).count
      try answer("Save", in: window)
      try await wait("The reason did not show.") { try sheet(window).contains { ($0 as? NSTextField)?.stringValue == "This server was removed on another device." } }
      #expect(await patches(fixture).count == count)
    }
  }

  @Test(arguments: [true, false]) func toolEditorRefusesConcurrentChanges(_ adding: Bool) async throws {
    let fixture = try toolsFixture(Self.projectServers)
    try await windowed(fixture) { window in
      await fixture.open(.tools)
      let name = adding ? "weather" : "documentation"
      try fixture.press(adding ? "Add server MCP" : "Edit documentation")
      if adding { try field("Name", window).stringValue = name }
      try field("URL or command", window).stringValue = "https://mine.example/mcp"
      let concurrent = try Self.json("""
        {"mcpServers":{"\(name)":{"enabled":true,"transport":{"type":"http","url":"https://other.example/mcp"}}}}
        """)
      _ = try await fixture.host.projectSettingsRequest("server.updateSettings", ["patch": concurrent])
      let count = await patches(fixture).count
      try answer(adding ? "Add server" : "Save", in: window)
      if !adding {
        try #require(try sheet(window).compactMap { $0 as? NSButton }
          .first { $0.title == "Sign out" && !$0.isHiddenOrHasHiddenAncestor }).performClick(nil)
        try answer("Save", in: window)
      }
      try await wait("The conflict did not show.") {
        guard window.attachedSheet != nil else { return true }
        return try sheet(window).contains { ($0 as? NSTextField)?.stringValue ==
          (adding ? "Fox already has a server with this name." : "This server changed. Reopen it to edit.") }
      }
      #expect(window.attachedSheet != nil)
      #expect(await fixture.host.requests("mcpGateway.signOut").isEmpty)
      #expect(await patches(fixture).count == count)
    }
  }

  @Test(arguments: ["https://user@example.test/mcp", "https://example.test/mcp?key=sample",
    "https://example.test/mcp#sample", "${ORIGIN}/mcp?key=sample"])
  func toolEditorRejectsCredentialsInAddresses(_ address: String) {
    var draft = ToolDraft("tiles")
    draft.target = address
    #expect(draft.problem(taken: []) == "Use an address without a user, password, query or fragment.")
  }

  @Test func toolEditorHidesPrivatePartsOfSavedAddresses() async throws {
    let config = #"{"mcpServers":{"documentation":{"enabled":true,"transport":{"type":"http","url":"https://docs.example/mcp?key=fixture"}}}}"#
    let fixture = try toolsFixture(config)
    try await windowed(fixture) { window in
      await fixture.open(.tools)
      #expect(fixture.texts.contains("Address hidden"))
      #expect(!fixture.texts.contains { $0.contains("key=fixture") })
      try fixture.press("Edit documentation")
      let target = try field("URL or command", window)
      #expect(target.stringValue.isEmpty && target.placeholderString == "Address hidden")
      try answer("Save", in: window)
      #expect(await patches(fixture).isEmpty)
    }
  }

  @Test func aToolSwitchDoesNotSendLegacyCredentialsBack() async throws {
    let raw = #"{"mcpServers":{"documentation":{"enabled":true,"transport":{"type":"http","url":"https://docs.example/mcp?key=fixture"}}}}"#
    let fixture = try toolsFixture(raw)
    await fixture.open(.tools)
    try fixture.press("documentation")
    await fixture.settings.hostState.write?.value
    let writes = await patches(fixture)
    #expect(writes.isEmpty)
    #expect(fixture.settings.notice.stringValue.contains("Use an address without a user, password, query or fragment."))
    let safe = try toolsFixture(#"{"mcpServers":{"documentation":{"enabled":true,"transport":{"type":"http","url":"https://docs.example/mcp","headers":[{"name":"X-Key","value":"fixture","sensitive":true}]}}}}"#)
    await safe.open(.tools)
    try safe.press("documentation")
    await safe.settings.hostState.write?.value
    let header = await patches(safe).last?["mcpServers"]?["documentation"]?["transport"]?["headers"]?.elements.first
    #expect(header?["value"]?.string == "")
    #expect(header?["valueRedacted"]?.bool == true)
  }

  @Test func toolEditorClearsSecretFieldsWhenChangingServerType() async throws {
    let config = #"{"mcpServers":{"documentation":{"enabled":true,"transport":{"type":"http","url":"https://docs.example/mcp","headers":[{"name":"X-Key","value":"","sensitive":true,"valueRedacted":true}]}}}}"#
    let fixture = try toolsFixture(config)
    try await windowed(fixture) { window in
      await fixture.open(.tools)
      try fixture.press("Edit documentation")
      #expect(try field("Value 1", window).placeholderString == "Saved")
      let kind = try #require(try sheet(window).compactMap { $0 as? Choice }.first { $0.accessibilityLabel() == "Type" })
      kind.selectItem(at: 1)
      kind.change()
      #expect(try sheet(window).compactMap { $0 as? NSTextField }.first { $0.accessibilityLabel() == "Value 1" } == nil)
      try field("URL or command", window).stringValue = "tiles"
      try answer("Save", in: window)
      try allowSavedSecretRemoval(in: window, naming: "X-Key")
      #expect(await patches(fixture).isEmpty)
      try answer("Save", in: window)
      try await wait("The form stayed.") { window.attachedSheet == nil }
      let sent = await patches(fixture).last?["mcpServers"]?["documentation"]?["transport"]
      #expect(sent?["type"] == .string("stdio"))
      #expect(sent?["env"] == .array([]) && sent?["headers"] == nil)
    }
  }

  @Test func toolEditorReleasesCancelledSecretFields() async throws {
    let fixture = try toolsFixture(Self.projectServers)
    try await windowed(fixture) { window in
      await fixture.open(.tools)
      try fixture.press("Add server MCP")
      try answer("Add header", in: window)
      weak var secret = try field("Value 1", window)
      secret?.stringValue = "fixture value"
      try answer("Cancel", in: window)
      try await wait("The closed editor kept a secret field.") { secret == nil || secret?.stringValue == "" }
      #expect(secret == nil || secret?.stringValue == "")
    }
  }

  @Test func toolEditorKeepsEachCommandArgument() async throws {
    let command = Self.command.replacing(#""--depth","two words""#, with: #""--depth","","two\nlines""#)
    let fixture = try toolsFixture(#"{"projectSettingsOverrides":{"trail-map":{"mcpServers":{"map-tiles":\#(command)}}}}"#)
    try await windowed(fixture) { window in
      await fixture.open(.tools)
      try fixture.press("Edit map-tiles, trail-map")
      let arguments = try sheet(window).compactMap { $0 as? NSTextView }.filter {
        $0.accessibilityLabel()?.hasPrefix("Argument ") == true
      }
      #expect(arguments.map(\.string) == ["--depth", "", "two\nlines"])
      try #require(arguments.first).string = "--height"
      try answer("Save", in: window)
      try await wait("The form stayed.") { window.attachedSheet == nil }
      #expect(await patches(fixture).last?["setProjectMcpServer"]?["server"]?["transport"]?["args"]?.elements ==
        [.string("--height"), .string(""), .string("two\nlines")])
    }
  }

  @Test func toolEditorCanReturnToAutomaticSignIn() async throws {
    let config = #"{"mcpServers":{"documentation":{"enabled":true,"transport":{"type":"http","url":"https://docs.example/mcp","oauth":{"clientId":"sample","clientSecret":{"value":"","sensitive":true,"valueRedacted":true}}}}}}"#
    let fixture = try toolsFixture(config)
    try await windowed(fixture) { window in
      await fixture.open(.tools)
      try fixture.press("Edit documentation")
      #expect(try field("Client secret", window).placeholderString == "Saved")
      let mode = try sheet(window).compactMap { $0 as? Choice }.first { $0.accessibilityLabel() == "Sign-in method" }
      #expect(mode != nil)
      mode?.selectItem(at: 0)
      mode?.change()
      try answer("Save", in: window)
      try allowSavedSecretRemoval(in: window, naming: "Client secret")
      #expect(await patches(fixture).isEmpty)
      try answer("Save", in: window)
      try await wait("The form stayed.") { window.attachedSheet == nil }
      #expect(await patches(fixture).last?["mcpServers"]?["documentation"]?["transport"]?["oauth"] == nil)
    }
  }

  @Test func removingASavedHeaderNeedsNamedConsent() async throws {
    let config = #"{"mcpServers":{"documentation":{"enabled":true,"transport":{"type":"http","url":"https://docs.example/mcp","headers":[{"name":"X-Key","value":"","sensitive":true,"valueRedacted":true}]}}}}"#
    let fixture = try toolsFixture(config)
    try await windowed(fixture) { window in
      await fixture.open(.tools)
      try fixture.press("Edit documentation")
      try #require(try sheet(window).compactMap { $0 as? NSButton }
        .first { $0.accessibilityLabel() == "Remove X-Key" }).performClick(nil)
      try answer("Save", in: window)
      try allowSavedSecretRemoval(in: window, naming: "X-Key")
      #expect(await patches(fixture).isEmpty)
      try answer("Save", in: window)
      try await wait("The form stayed.") { window.attachedSheet == nil }
      #expect(await patches(fixture).last?["mcpServers"]?["documentation"]?["transport"]?["headers"] == .array([]))
    }
  }

  private func allowSavedSecretRemoval(in window: NSWindow, naming entry: String) throws {
    #expect(try sheet(window).compactMap { ($0 as? NSTextField)?.stringValue }
      .contains { $0.hasPrefix("Remove saved secrets from documentation on Studio Mac?") && $0.contains(entry) })
    try #require(try sheet(window).compactMap { $0 as? NSButton }
      .first { $0.title == "Remove saved secrets" && !$0.isHiddenOrHasHiddenAncestor }).performClick(nil)
  }

  @Test func toolEditorSendsTheSignInSecretExactlyAsTyped() async throws {
    let fixture = try toolsFixture(Self.projectServers)
    try await windowed(fixture) { window in
      await fixture.open(.tools)
      try fixture.press("Edit documentation")
      let mode = try #require(try sheet(window).compactMap { $0 as? Choice }.first { $0.accessibilityLabel() == "Sign-in method" })
      mode.selectItem(at: 1)
      mode.change()
      try field("Client ID", window).stringValue = "sample"
      try field("Client secret", window).stringValue = " padded "
      try answer("Save", in: window)
      try await wait("The form stayed.") { window.attachedSheet == nil }
      let matches = await patches(fixture).last?["mcpServers"]?["documentation"]?["transport"]?["oauth"]?["clientSecret"]?["value"]?.string == " padded "
      #expect(matches)
    }
  }

  @Test func toolEditorRechecksTheLockBeforeRemoving() async throws {
    let fixture = try toolsFixture(Self.projectServers)
    try await windowed(fixture) { window in
      await fixture.open(.tools)
      try fixture.press("Remove documentation")
      #expect(try sheet(window).contains { ($0 as? NSTextField)?.stringValue.contains("Studio Mac") == true })
      await fixture.host.answer("managedPolicy", with: try Self.json(#"{"organization":"Trail Club","lockedSettings":["mcpServers.documentation"]}"#))
      try answer("Remove", in: window)
      await fixture.settings.hostState.write?.value
      #expect(await fixture.host.requests("mcpGateway.signOut").isEmpty)
      #expect(await patches(fixture).isEmpty)
    }
  }

  private func storage(_ database: String, report: String? = nil) throws -> SettingsPagesFixture {
    var changes = ["environment": try Self.json(#"{"environmentId":"current","label":"Studio Mac","capabilities":{"databaseStorage":true}}"#),
      "server.getDatabaseStorage": try Self.json(database)]
    if let report { changes["server.getStorageCleanupReport"] = try Self.json(report) }
    let fixture = try SettingsPagesFixture(changes: changes)
    fixture.workspace.permissions.insert("environment:maintain")
    return fixture
  }
  nonisolated static let roomy = """
    {"databaseBytes":6442450944,"reclaimableBytes":2147483648,"incrementalVacuumEnabled":false,"compactCommand":"fox compact","canReclaim":true,
    "safetyCopies":{"count":5,"bytes":5000000000,"oldCount":2,"oldBytes":2000000000}}
    """

  @Test(arguments: [("Give back… database", "Restart and give back", "server.reclaimDatabaseSpace", ["2.15 GB", "about 2 min", "Running agents stop"]),
    ("Remove old copies… Fox", "Remove", "server.removeOldSafetyCopies", ["2 old copies", "2 GB", "cannot be brought back"])])
  func spaceIsGivenBackOnlyAfterTheQuestion(_ button: String, _ verb: String, _ request: String, _ told: [String]) async throws {
    let fixture = try storage(Self.roomy)
    try await windowed(fixture) { window in
      await fixture.open(.maintenance)
      for answers in ["Cancel", verb] {
        try fixture.press(button)
        let words = try sheet(window).compactMap { ($0 as? NSTextField)?.stringValue }.joined(separator: "\n")
        for part in told { #expect(words.contains(part), "\\(part) is not in \\(words)") }
        try answer(answers, in: window)
        await fixture.settings.hostState.write?.value
        #expect(await fixture.host.requests(request).count == (answers == verb ? 1 : 0))
      }
    }
  }

  @Test func aPriorReclaimFailureDoesNotEndANewRequest() async throws {
    let fixture = try storage(Self.roomy.replacing(#""canReclaim":true"#, with: #""canReclaim":true,"reclaimFailure":"The disk was full""#))
    try await windowed(fixture) { window in
      await fixture.open(.maintenance)
      let reads = await fixture.host.requests("server.getDatabaseStorage").count
      try fixture.press("Give back… database")
      try answer("Restart and give back", in: window)
      await fixture.settings.hostState.write?.value
      try await wait("There was no subsequent storage read.") {
        await fixture.host.requests("server.getDatabaseStorage").count > reads
      }
      try await Task.sleep(for: .milliseconds(60))
      let giveBack = try #require(fixture.views(NSButton.self).first { $0.accessibilityLabel() == "Give back… database" })
      #expect(!giveBack.isEnabled)
      #expect(fixture.texts.contains("Restarting Fox…"))
      try await Task.sleep(for: .seconds(2))
      #expect(await fixture.host.requests("server.getDatabaseStorage").count > reads + 1)
      fixture.settings.hostState.reclaimingDatabase["current"] = .init(previousFailure: "The disk was full",
        until: .distantPast, accepted: true)
      await fixture.host.failNext("server.getDatabaseStorage")
      fixture.settings.loadHostPage(try fixture.rows, forced: true)
      try await wait("A failed read kept an expired request pending.") {
        fixture.settings.hostState.reclaimingDatabase["current"] == nil
      }
    }
  }

  @Test func aDatabaseThatCannotShrinkByItselfOffersTheCommand() async throws {
    let stuck = try storage(Self.roomy.replacing(#""canReclaim":true"#, with: #""canReclaim":false,"reclaimFailure":"The disk was full""#))
    await stuck.open(.maintenance)
    SourceList.board = .withUniqueName()
    defer { SourceList.board = .general }
    try stuck.press("Copy command database")
    #expect(SourceList.board.string(forType: .string) == "fox compact")
    #expect(stuck.texts.contains("The last attempt failed: The disk was full"))
    let small = try storage(#"{"databaseBytes":4096,"reclaimableBytes":1024,"canReclaim":true,"compactCommand":"fox compact"}"#)
    await small.open(.maintenance)
    #expect(small.texts.contains("Database"))
    #expect(!small.views(NSButton.self).contains { $0.accessibilityLabel() == "Give back… database" || $0.accessibilityLabel() == "Copy command database" })
    let old = try SettingsPagesFixture()
    await old.open(.maintenance)
    #expect(!old.texts.contains("Space of Fox"))
  }

  @Test func theLastCleanupSaysWhatItRemovedAndWhy() async throws {
    let fixture = try storage(Self.roomy, report: """
      {"counts":{"removed":1,"kept":0,"failed":1},"bytesFreed":3000000,"finishedAt":"2026-12-30T04:00:00Z","omittedCount":7,"entries":[
      {"kind":"worktree","outcome":"removed","reason":"Merged","path":"/sample/copies/summit-photos","threadTitle":"Summit photos","bytes":3000000,"bytesFreed":3000000},
      {"kind":"logs","outcome":"failed","reason":"The file is in use","path":null,"threadTitle":null,"bytes":null}]}
      """)
    await fixture.open(.maintenance)
    #expect(fixture.texts.contains("1 removed, 0 kept, 1 failed") && !fixture.texts.contains("summit-photos"))
    try fixture.press("Show what was removed")
    for text in ["summit-photos", "Merged", "Old logs", "The file is in use", "7 more"] { #expect(fixture.texts.contains(text), Comment(rawValue: text)) }
    #expect(fixture.texts.contains { $0.contains("Summit photos") } && fixture.texts.contains { $0.contains("3 MB") })
    try fixture.press("Hide what was removed")
    #expect(!fixture.texts.contains("summit-photos"))
  }

  @Test func aFailureShowsItsCauseAndCopiesItsID() async throws {
    let fixture = try SettingsPagesFixture(changes: ["server.getTraceDiagnostics": try Self.json("""
      {"failureCount":3,"slowSpanCount":1,"slowSpanThresholdMs":1000,"partialFailure":{"_tag":"Some","value":true},"error":{"_tag":"Some","value":{"message":"One file was skipped"}},
      "latestFailures":[{"name":"git.fetch","cause":"The remote did not answer","durationMs":250,"endedAt":"2026-12-30T04:00:00Z","traceId":"trace-7","spanId":"s"}],
      "slowestSpans":[{"name":"index.build","durationMs":4500,"endedAt":"2026-12-30T04:00:00Z","traceId":"trace-9","spanId":"s"}]}
      """)])
    SourceList.board = .withUniqueName()
    defer { SourceList.board = .general }
    await fixture.open(.diagnostics)
    #expect(fixture.texts.contains { $0.hasPrefix("3 failed, 1 took longer than") } && fixture.texts.contains("Some trace files could not be read."))
    #expect(!fixture.texts.contains("git.fetch"))
    fixture.settings.hostState.open.formUnion(["Latest failures", "Slowest steps"].map { Settings.Page.diagnostics.rawValue + "|" + $0 })
    fixture.settings.redrawHostPage()
    #expect(fixture.texts.contains { $0.hasPrefix("The remote did not answer") } && fixture.texts.contains("index.build"))
    try fixture.press("Copy ID git.fetch")
    #expect(SourceList.board.string(forType: .string) == "trace-7")
  }

  @Test func aSkillChangeIsTriedKeptOrLeft() async throws {
    func view(_ entry: String, _ more: String = "") throws -> JSONValue {
      try Self.json(#"{"mode":"ask","lessons":[],"tests":{"allowed":true}\#(more),"entries":[{"id":"9","name":"route-check","summary":"Test both ways",\#(entry)}]}"#)
    }
    let waiting = #""status":"waiting","examSize":8"#
    let fixture = try SettingsPagesFixture(changes: ["skillLearning.view": try view(waiting)])
    await fixture.open(.learning)
    try fixture.press("Try it route-check: Test both ways")
    await fixture.settings.hostState.write?.value
    #expect(await fixture.host.requests("skillLearning.act").last == ["id": .string("9"), "action": .string("try")])

    let running = try SettingsPagesFixture(changes: ["skillLearning.view": try view(waiting, #","requestedId":"9""#)])
    await running.open(.learning)
    #expect(try #require(running.views(NSButton.self).first { $0.accessibilityLabel()?.hasPrefix("Try it") == true }).isEnabled == false)

    let tested = try SettingsPagesFixture(changes: ["skillLearning.view": try view(
      #""status":"ready","verdict":"proven","testedOn":"past","candidate":7,"baseline":4,"total":8"#)])
    await tested.open(.learning)
    let words = tested.texts.joined(separator: "\n")
    for line in ["Passed", "Tested on past work: 7 of 8", "Without it: 4 of 8"] { #expect(words.contains(line), Comment(rawValue: line)) }
    #expect(!tested.views(NSButton.self).contains { $0.accessibilityLabel()?.hasPrefix("Try it") == true })
    try tested.press("Use it route-check: Test both ways")
    await tested.settings.hostState.write?.value
    #expect(await tested.host.requests("skillLearning.act").last == ["id": .string("9"), "action": .string("keep")])
  }

  @Test func anOwnModelIsAddedToWhatTheComputerHoldsNow() async throws {
    let fixture = try SettingsPagesFixture()
    await fixture.open(.agents)
    fixture.settings.hostState.provider = "codex"
    fixture.settings.redrawHostPage()
    let field = try #require(fixture.views(SettingsField.self).first { $0.accessibilityLabel() == "Add custom model" })
    #expect(!field.accepts("gpt-5.4") && field.accepts("trail-1"))
    _ = try await fixture.host.projectSettingsRequest("server.updateSettings", ["patch": Self.json(
      #"{"providerInstances":{"codex":{"driver":"codex","enabled":true,"config":{"binaryPath":"codex","customModels":["from-the-laptop"]}}}}"#)])
    try act(.type("trail-1"), "Add custom model", in: fixture)
    await fixture.settings.hostState.write?.value
    let sent = await fixture.host.requests("server.updateSettings").last?["providerInstanceMutation"]?["instance"]?["config"]
    #expect(sent?["customModels"] == .array([.string("from-the-laptop"), .string("trail-1")]))
    #expect(sent?["binaryPath"] == .string("codex"))
  }

  @Test func anAgentUpdatesToTheOfferedVersion() async throws {
    let fixture = try SettingsPagesFixture(changes: ["providers": try Self.json("""
      [{"instanceId":"codex","driver":"codex","displayName":"Codex","installed":true,"enabled":true,"models":[],
      "versionAdvisory":{"canUpdate":true,"status":"behind_latest","latestVersion":"0.190.0"}}]
      """)])
    await fixture.open(.agents)
    fixture.settings.hostState.provider = "codex"
    fixture.settings.redrawHostPage()
    #expect(fixture.texts.contains("0.190.0"))
    try fixture.press("Update Codex")
    await fixture.settings.hostState.write?.value
    #expect(await fixture.host.requests("server.updateProvider").last == ["provider": .string("codex"), "instanceId": .string("codex"), "targetVersion": .string("0.190.0")])
  }

  @Test func theTimeBetweenLooksForCommitsSavesInMilliseconds() async throws {
    let fixture = try SettingsPagesFixture()
    await fixture.open(.maintenance)
    fixture.settings.hostState.open.insert(Settings.Page.maintenance.rawValue + "|Advanced")
    fixture.settings.redrawHostPage()
    try act(.type("90"), "Look for new commits every", in: fixture)
    await fixture.settings.hostState.write?.value
    let sent = try #require(await patches(fixture).last?["backgroundActivity"])
    #expect(sent["overrides"]?["automaticGitFetchInterval"] == .number(90_000) && sent["profile"] == .string("custom"))
  }

  @Test func theFocusedFieldKeepsItsTextInPlace() async throws {
    let fixture = try SettingsPagesFixture(settings: Self.json(#"{"mcpServers":{"documentation":{"enabled":true,"transport":{"type":"http","url":"https://docs.example/mcp"}}}}"#).fields)
    try await windowed(fixture) { window in
      await fixture.open(.tools)
      try fixture.press("Edit documentation")
      let panel = try #require(window.attachedSheet)
      let editor = try #require(panel.firstResponder as? NSTextView), field = try #require(editor.delegate as? NSTextField)
      #expect(field.stringValue == "https://docs.example/mcp")
      let text = try #require(editor.superview).convert(editor.superview!.bounds, to: field)
      #expect(text.minX >= 9 && text.minY >= 3 && text.maxX <= field.bounds.width - 9, "\(text)")
      window.endSheet(panel)
    }
  }

  @Test func sizesFollowTheLanguage() async throws {
    defer { NativeStrings.choice = nil }
    NativeStrings.choice = "de"
    var preferences = Preferences()
    preferences.language = "de"
    let fixture = try SettingsPagesFixture(preferences, changes: [
      "environment": Self.json(#"{"environmentId":"current","label":"Studio Mac","capabilities":{"databaseStorage":true}}"#),
      "server.getDatabaseStorage": Self.json(Self.roomy),
    ])
    await fixture.open(.maintenance)
    #expect(fixture.texts.contains { $0.contains("2,15\u{a0}GB") || $0.contains("2,15 GB") }, "\(fixture.texts)")
  }

  @Test(.enabled(if: ProcessInfo.processInfo.environment["FOX_SIDE_PICTURES"] != nil)) func picturesOfTheForms() async throws {
    let root = URL(filePath: try #require(ProcessInfo.processInfo.environment["FOX_SIDE_PICTURES"]), directoryHint: .isDirectory)
    let toolsOnly = ProcessInfo.processInfo.environment["FOX_SIDE_TOOLS_ONLY"] != nil
    defer { NativeStrings.choice = nil }
    for look in toolsOnly ? ["light", "dark", "de"] : ["light", "dark", "terminal", "de"] {
      var preferences = Preferences()
      preferences.mode = look == "light" ? .light : .dark
      if look == "terminal" { preferences.appLook = .terminal }
      if look == "de" { preferences.language = "de" }
      NativeStrings.choice = preferences.language
      let folder = root.appending(path: look, directoryHint: .isDirectory)
      try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
      @MainActor func save(_ view: NSView, _ name: String) throws {
        view.layoutSubtreeIfNeeded()
        let bitmap = try #require(view.bitmapImageRepForCachingDisplay(in: view.bounds))
        view.cacheDisplay(in: view.bounds, to: bitmap)
        try #require(bitmap.representation(using: .png, properties: [:])).write(to: folder.appending(path: name + ".png"))
      }
      let servers = try Self.json(#"{"mcpServers":{"documentation":{"enabled":true,"transport":{"type":"http","url":"https://docs.example/mcp","headers":[{"name":"X-Key","value":"","sensitive":true,"valueRedacted":true},{"name":"X-Level","value":"3","sensitive":false}],"oauth":{"clientId":"trail-map"}}}},"projectSettingsOverrides":{"trail-map":{"mcpServers":{"map-tiles":\#(Self.command)}}}}"#).fields
      let fixture = try SettingsPagesFixture(preferences, changes: [
        "environment": try Self.json(#"{"environmentId":"current","label":"Studio Mac","capabilities":{"projectMcpServerEdits":true,"databaseStorage":true}}"#),
        "server.getDatabaseStorage": try Self.json(Self.roomy),
        "server.getProcessDiagnostics": try processes(14),
      ], settings: servers)
      try await windowed(fixture) { window in
        @MainActor func shoot(_ name: String) throws {
          let panel = try #require(window.attachedSheet)
          try save(try #require(panel.contentView), name)
          window.endSheet(panel)
        }
        @MainActor func press(_ prefix: String) throws {
          let start = NativeStrings.text(prefix) + " ", buttons = fixture.views(NSButton.self)
          try #require(buttons.first { $0.accessibilityLabel()?.hasPrefix(start) == true }, Comment(rawValue: prefix)).performClick(nil)
        }
        if look == "de" { window.setContentSize(NSSize(width: 500, height: 580)) }
        await fixture.open(.tools)
        try press("Add server")
        try shoot("server-add")
        for (name, file) in [("documentation", "server-edit"), ("map-tiles, trail-map", "server-edit-command")] {
          try fixture.press(NativeStrings.text("Edit") + " " + name)
          try shoot(file)
        }
        try fixture.press(NativeStrings.text("Edit") + " documentation")
        let kind = try #require(try sheet(window).compactMap { $0 as? Choice }
          .first { $0.accessibilityLabel() == NativeStrings.text("Type") })
        kind.selectItem(at: 1)
        kind.change()
        try field(NativeStrings.text("URL or command"), window).stringValue = "tiles"
        try answer(NativeStrings.text("Save"), in: window)
        try shoot("server-secret-removal")
        if toolsOnly { return }
        fixture.workspace.permissions.insert("environment:maintain")
        await fixture.open(.maintenance)
        try press("Give back…")
        try shoot("database")
        try press("Remove old copies…")
        try shoot("copies")
        await fixture.open(.diagnostics)
        try press("End…")
        try shoot("end")
      }
      if toolsOnly { continue }
      let server = try await ComputerServer("computer-a", "Studio")
      defer { server.stop() }
      let client = try server.client()
      for (name, chat) in [("linked", "far"), ("linked-problem", "gone")] {
        let view = LinkedChatView(Style(preferences), client, chat: chat, environment: "cabin", place: "Cabin", helper: "Studio")
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 520, height: 320), styleMask: .borderless, backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = view
        window.appearance = Style(preferences).appearance
        try await wait("The chat did not come.") { chat == "far" ? !view.transcript.items.isEmpty : view.note.stringValue.contains("expired") }
        try await Task.sleep(for: .milliseconds(300))
        try save(view, name)
        window.close()
      }
    }
  }
}
