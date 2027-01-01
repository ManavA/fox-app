import AppKit
import Foundation
import Testing
import WebKit

@testable import FoxKit
@testable import FoxMac

@MainActor private func every<V: NSView>(_ type: V.Type, in view: NSView) -> [V] {
  (view as? V).map { [$0] } ?? [] + view.subviews.flatMap { every(type, in: $0) }
}

private func command(_ id: String, _ text: String, _ exit: Int) -> ChatMessage {
  ChatMessage(id: id, role: .tool, text: text, createdAt: .now, isCommand: true, state: exit == 0 ? .completed : .failed,
    detail: .tool(input: text, output: "", exitCode: exit))
}

@Suite(.serialized) @MainActor struct GuiRound23Tests {
  #if !FOX_STORE
    @Test func anAddressOfThisComputerOpensAndNeverReachesASearchEngine() {
      let style = Style(Preferences())
      for (typed, opened) in [
        ("localhost:8788", "http://localhost:8788"), ("localhost", "http://localhost"),
        ("LOCALHOST:3000/x", "http://LOCALHOST:3000/x"),
        ("127.0.0.1:5173", "http://127.0.0.1:5173"), ("0.0.0.0:80/", "http://0.0.0.0:80/"),
        ("[::1]:9000", "http://[::1]:9000"), ("192.168.1.20:8080", "http://192.168.1.20:8080"),
        ("10.0.0.4", "http://10.0.0.4"), ("172.20.1.1", "http://172.20.1.1"),
        ("my-mac.local:8080", "http://my-mac.local:8080"), ("app.localhost:3000", "http://app.localhost:3000"),
        ("devbox:8080", "http://devbox:8080"), ("example.com", "https://example.com"),
        ("example.com:8443/a", "https://example.com:8443/a"), ("8.8.8.8", "https://8.8.8.8"),
      ] {
        #expect(style.browserSearchURL(typed)?.absoluteString == opened)
      }
      #expect(style.browserSearchURL("localhost refused to connect")?.host == "duckduckgo.com")
      #expect(style.browserSearchURL("note: 5 things")?.host == "duckduckgo.com")
      #expect(style.browserSearchURL("swift")?.host == "duckduckgo.com")
    }
  #endif

  @Test func theLastRunOfTheTestsDecides() {
    var proof = TranscriptProof()
    proof.record(command("one", "node --test", 1))
    proof.record(command("two", "npm test", 0))
    #expect(proof.failed == false)
    proof.record(command("lint", "npm run lint", 1))
    #expect(proof.failed == true)
    proof.record(command("lint again", "npm run lint", 0))
    #expect(proof.failed == false)
    proof.record(command("three", "node --test", 1))
    #expect(proof.failed == true)
  }

  @Test func aCommandOfSeveralLinesStaysInItsRow() throws {
    var proof = TranscriptProof()
    let long = "cd /sample\nnode --test <<'END'\none\ntwo\nEND"
    proof.record(command("one", long, 0))
    let card = proof.view(style: Style(Preferences()), width: 600, expanded: true, toggle: {})
    let row = try #require(every(ProofRow.self, in: card).last)
    row.layoutSubtreeIfNeeded()
    #expect(row.toolTip == long)
    for label in every(NSTextField.self, in: row) where !label.stringValue.isEmpty {
      #expect(row.bounds.contains(label.frame) && !label.stringValue.contains("\n"))
    }
  }

  private func step(_ json: String) throws -> ChatMessage {
    try #require(JSONDecoder().decode(WireItem.self, from: Data(json.utf8)).row)
  }

  @Test func aFailedStepSpeaksInWords() throws {
    for output in [
      #"{"_meta":{"io.modelcontextprotocol/x":1},"content":[{"type":"text","text":"Calculator has no open window."}],"isError":true}"#,
      #"{"_meta":{},"isError":true,"content":[{"type":"text","text":"{\"done\":0,\"failed\":{\"code\":\"not_found\",\"message\":\"Calculator has no open window.\"}}"}]}"#,
      #"{"_meta":{},"isError":true,"structuredContent":{"error":{"message":"Calculator has no open window."}},"content":[]}"#,
    ] {
      let row = try step(#"{"id":"s","type":"dynamic_tool","status":"failed","toolName":"mcp__fox__computer_act","input":{},"output":\#(output)}"#)
      guard case .tool(_, let shown?, _) = row.detail else { Issue.record("no output"); continue }
      #expect(shown == "Calculator has no open window.")
    }
    let fine = try step(#"{"id":"s","type":"dynamic_tool","status":"completed","toolName":"lookup","input":{},"output":{"_meta":{"io.modelcontextprotocol/x":1},"content":[{"type":"text","text":"Found"}]}}"#)
    guard case .tool(_, let shown?, _) = fine.detail else { Issue.record("no output"); return }
    #expect(!shown.contains("_meta") && shown.contains("Found"))
  }

  @Test func onlyTheLastAnswerOfARunCarriesItsResult() throws {
    var first = ChatMessage(id: "first", role: .assistant, text: "I look first.", createdAt: LookFixture.start, runID: "run")
    first.runState = "completed"
    var last = ChatMessage(id: "last", role: .assistant, text: "Done.", createdAt: LookFixture.start.addingTimeInterval(9), runID: "run")
    last.runState = "completed"
    last.runCompletedAt = last.createdAt
    var edit = ChatMessage(id: "edit", role: .diff, text: "a.js", createdAt: LookFixture.start.addingTimeInterval(4),
      state: .completed, detail: .diff(path: "a.js", patch: nil))
    edit.runID = "run"
    let transcript = Transcript(Style(Preferences()))
    transcript.frame = NSRect(x: 0, y: 0, width: 800, height: 900)
    transcript.setChatDetail(.everything)
    transcript.accept(.snapshot([LookFixture.user("ask", "Do it", at: -1, run: "run"), first, edit, last]))
    transcript.flush()
    #expect(every(ProofRow.self, in: transcript).count == 1)
  }

  @Test func projectsAreCountedAsProjects() {
    #expect(SourceList.Entry(name: "Projects", count: 1, agentSection: true).accessibilityName == "Projects, 1 project")
    #expect(SourceList.Entry(name: "Projects", count: 3, agentSection: true).accessibilityName == "Projects, 3 projects")
    #expect(SourceList.Entry(name: "Working", count: 1, agentSection: true).accessibilityName == "Working, 1 chat")
  }

  @Test func anIdleShellIsNoWork() {
    func terminal(_ busy: Bool?) -> TerminalInfo {
      TerminalInfo(threadId: "a", terminalId: "term-1", cwd: "/sample", label: "Terminal 1", status: "running", hasRunningSubprocess: busy)
    }
    func work(_ busy: Bool?) -> QuitWork { QuitWork(chats: [], terminals: [terminal(busy)], known: true, controlsComputer: false) }
    #expect(work(false).isEmpty)
    #expect(work(true).terminals == ["Terminal 1"] && work(nil).terminals == ["Terminal 1"])
  }

  @Test func keysAreTheSignsOfAMac() {
    #expect(StepWords.keys("Ctrl/Cmd-Q") == "⌘Q" && StepWords.keys("Command-Shift-S") == "⇧⌘S")
    #expect(StepWords.keys("Control-Option-Left") == "⌃⌥Left" && StepWords.keys("Return") == "Return")
  }

  @Test func aNewChatKeepsTheThinkingLevelToo() throws {
    var p = Preferences()
    (p.agent, p.model) = ("claude", "sonnet")
    p.rememberedModelOptions = [FoxModel.pickerKey("claude", "sonnet"): [ModelSetting("effort", .choice("low"))]]
    #expect(p.modelOptions(agent: "claude", model: "sonnet")?.count == 1)
    var facts = ComputerFacts()
    facts.providers = [try JSONDecoder().decode(Provider.self, from: Data(#"""
      {"instanceId":"claude","driver":"claudeAgent","enabled":true,"installed":true,"status":"ready","auth":{"status":"authenticated"},
       "checkedAt":"2026-12-01T00:00:00Z","models":[{"slug":"sonnet","name":"Sonnet","isCustom":false,"capabilities":null}]}
      """#.utf8))]
    #expect(facts.defaultModel(p)?.options == p.modelOptions(agent: "claude", model: "sonnet"))
  }

  @Test func anUpdateIsOfferedOnlyWhenThereIsOne() {
    func offer(_ status: String) -> String? {
      Settings.updateOffer(.object(["versionAdvisory": .object(["status": .string(status), "canUpdate": .bool(true),
        "currentVersion": .string("0.180.0"), "latestVersion": .string("0.180.0")])]))
    }
    #expect(offer("current") == nil && offer("unknown") == nil && offer("behind_latest") == "0.180.0")
  }

  #if !FOX_STORE
    @Test(.timeLimit(.minutes(1))) func anAddressThatDoesNotAnswerSaysSo() async throws {
      let browser = Browser(Style(Preferences()))
      browser.frame = NSRect(x: 0, y: 0, width: 600, height: 400)
      browser.address.stringValue = "http://127.0.0.1:8789/"
      browser.loadPage()
      for _ in 0..<300 where browser.empty.isHidden { try await Task.sleep(for: .milliseconds(20)) }
      browser.layoutSubtreeIfNeeded()
      #expect(browser.empty.stringValue == "The server at 127.0.0.1:8789 is off")
      #expect(browser.tryAgain.isHidden == false && browser.bounds.contains(browser.tryAgain.frame))
      #expect(browser.page?.isHidden == true)
      browser.tryAgain.invoke()
      #expect(browser.empty.isHidden && browser.tryAgain.isHidden)
    }

    @Test func aNarrowBrowserKeepsItsAddressAndItsWords() {
      let browser = Browser(Style(Preferences()))
      browser.frame = NSRect(x: 0, y: 0, width: 300, height: 500)
      browser.empty.stringValue = NativeStrings.text("Servers this chat starts show up here.")
      browser.layoutSubtreeIfNeeded()
      #expect(browser.address.frame.width >= 160)
      #expect(browser.empty.cell!.cellSize(forBounds: NSRect(x: 0, y: 0, width: browser.empty.frame.width, height: 1000)).height
        <= browser.empty.frame.height)
    }
  #endif

  @Test func theServerHearsThatAPersonIsAtFox() throws {
    var here = (visible: true, active: true, idle: 3.0), sent = [ClientActivity]()
    let report = ActivityReport(state: { here }) { sent.append($0) }
    report.start()
    defer { report.stop() }
    report.report()
    here = (true, false, 500)
    NotificationCenter.default.post(name: NSApplication.didResignActiveNotification, object: nil)
    #expect(sent.map(\.focused) == [true, false] && sent.map(\.recentlyInteracted) == [true, false])
    #expect(sent.map(\.appState) == ["active", "inactive"])
    let wire = try JSONDecoder().decode(JSONValue.self, from: JSONEncoder().encode(sent[0]))
    #expect(wire["clientKind"]?.string == "desktop-renderer" && wire["ttlMs"]?.number == 120_000)
    #expect(wire["scopes"]?.elements.first?["type"]?.string == "provider-status")
    #expect(wire["observedAt"]?.string?.hasSuffix("Z") == true)
  }
}

#if FOX_STORE
@MainActor private final class QuietProjectSettings: SettingsWindow {
  private(set) var presented = false
  override func present(over parent: NSWindow) { presented = true }
}

@MainActor private final class StoreBrowserRequest: WKWebView {
  private(set) var requested: [URL] = []
  override func load(_ request: URLRequest) -> WKNavigation? {
    if let url = request.url { requested.append(url) }
    return nil
  }
}

@Test @MainActor func storeProjectMenuOpensItsNativeProjectSettings() throws {
  let app = Application(server: FixtureServer(), live: false)
  defer { app.main.close() }
  let workspace = app.workspace
  app.main.contentView = NSView()
  let project = Project(id: "trail", name: "Trail Map", path: "/sample/trail-map",
    repositoryKey: "example.com/sample/trail-map")
  let other = Project(id: "notes", name: "Notes", path: "/sample/notes")
  app.homeShell = .init(projects: [other, project])
  app.mergeComputers()
  let settings = QuietProjectSettings(workspace)
  defer { settings.close() }
  app.preferences = settings
  let item = try #require(workspace.sidebarProjectMenu(project).item(withTitle: "Project settings") as? ChatMenuItem)
  item.invokeChatAction()
  #expect(settings.presented)
  #expect(settings.settings.page == .projects)
  #expect(settings.settings.projectSettings.group == project.repositoryKey)
}

@Test @MainActor func storeBrowserAcceptsSearchTermsAndKeepsLocalAddressesLocal() throws {
  var preferences = Preferences()
  preferences.browserSearchEngine = .duckduckgo
  let browser = Browser(Style(preferences))
  browser.allowsChatPreview = true
  let probe = StoreBrowserRequest(frame: .zero, configuration: WKWebViewConfiguration())
  browser.page = probe
  browser.address.stringValue = "mountain trail signs"
  browser.loadPage()
  let search = try #require(probe.requested.last)
  #expect(search.host == "duckduckgo.com" && search.scheme == "https")
  #expect(URLComponents(url: search, resolvingAgainstBaseURL: false)?.queryItems?.first?.value == "mountain trail signs")

  browser.address.stringValue = "http://localhost:5173"
  browser.loadPage()
  #expect(probe.requested.last?.absoluteString == "http://localhost:5173")
  browser.address.stringValue = "file:///sample/notes.txt"
  browser.loadPage()
  #expect(probe.requested.count == 2)
}
#endif
